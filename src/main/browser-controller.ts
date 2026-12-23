import { BrowserWindow, WebContentsView, session } from 'electron'
import type { Rectangle } from 'electron'
import { basename } from 'node:path'
import type { BrowserState, Source } from '../shared/types'

const isSafeNavigation = (value: string): boolean => {
  try {
    return ['http:', 'https:', 'zhiji-asset:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

export class BrowserController {
  private view: WebContentsView | null = null
  private visible = false
  private loadingUrl: string | null = null
  private loadPromise: Promise<void> | null = null
  private currentSourceId: string | null = null
  private rendererBounds: Rectangle = { x: 260, y: 96, width: 760, height: 700 }
  private zoomFactor = 1

  constructor(
    private window: BrowserWindow,
    private onZoomShortcut?: (scale: number) => void
  ) {
    const sourceSession = session.fromPartition('persist:source-browser')
    sourceSession.setPermissionCheckHandler(() => false)
    sourceSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  }

  private ensureView(): WebContentsView {
    if (this.view) return this.view
    const view = new WebContentsView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        partition: 'persist:source-browser',
        backgroundThrottling: process.env.NODE_ENV !== 'test',
        spellcheck: true
      }
    })
    view.setBackgroundColor('#f4f1e9')
    // Automated archive tests can load real video pages in a hidden window.
    if (process.env.NODE_ENV === 'test') view.webContents.setAudioMuted(true)
    view.webContents.setZoomFactor(this.zoomFactor)
    view.setBounds(this.scaledBounds())
    view.setVisible(false)
    view.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || (!input.meta && !input.control)) return
      const key = input.key.toLocaleLowerCase()
      let next: number | null = null
      if (key === '+' || key === '=' || input.code === 'NumpadAdd') next = this.zoomFactor + 0.1
      else if (key === '-' || key === '_' || input.code === 'NumpadSubtract') next = this.zoomFactor - 0.1
      else if (key === '0' || input.code === 'Numpad0') next = 1
      if (next === null) return
      event.preventDefault()
      this.onZoomShortcut?.(next)
    })
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (isSafeNavigation(url)) void view.webContents.loadURL(url)
      return { action: 'deny' }
    })
    view.webContents.on('will-navigate', (event, url) => {
      if (!isSafeNavigation(url)) event.preventDefault()
    })
    const publish = (): void => {
      if (!this.window.isDestroyed()) this.window.webContents.send('browser:state-changed', this.state())
    }
    view.webContents.on('did-start-loading', publish)
    view.webContents.on('did-stop-loading', publish)
    view.webContents.on('did-navigate', publish)
    view.webContents.on('did-navigate-in-page', publish)
    view.webContents.on('render-process-gone', publish)
    this.window.contentView.addChildView(view)
    this.view = view
    return view
  }

  async show(source: Source, paperPath?: string | null): Promise<BrowserState> {
    const localPaperPath = paperPath || source.originalPath
    const targetUrl = source.platform === 'paper' && localPaperPath
      ? `zhiji-asset://source/${source.id}/${encodeURIComponent(basename(localPaperPath))}`
      : source.url
    if (!targetUrl) throw new Error('这个信息源没有可打开的原始内容')
    // A pending archive must never start reading the WebContents of a different
    // source after the user switches articles. Each source gets its own view.
    if (this.currentSourceId && this.currentSourceId !== source.id) this.destroy()
    const view = this.ensureView()
    if (this.currentSourceId !== source.id || !view.webContents.getURL()) {
      this.currentSourceId = source.id
      if (!this.loadPromise || this.loadingUrl !== targetUrl) {
        this.loadingUrl = targetUrl
        // Video playback and trackers can keep did-stop-loading pending indefinitely.
        // Only wait for the main document. The renderer waits for the shared item.
        const contents = view.webContents
        const ready = new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            clearTimeout(timer)
            contents.off('dom-ready', loaded)
          }
          const loaded = () => { cleanup(); resolve() }
          const timer = setTimeout(() => {
            cleanup()
            reject(new Error('网页加载超时，请检查网络后刷新原网页'))
          }, 25000)
          contents.once('dom-ready', loaded)
          contents.loadURL(targetUrl).then(loaded, error => { cleanup(); reject(error) })
        })
        this.loadPromise = ready.finally(() => {
          if (this.view !== view || this.loadingUrl !== targetUrl) return
          this.loadPromise = null
          this.loadingUrl = null
        })
      }
    }
    view.setBounds(this.scaledBounds())
    view.setVisible(true)
    this.visible = true
    if (this.loadPromise) await this.loadPromise
    return this.state()
  }

  hide(): void {
    this.visible = false
    this.view?.setVisible(false)
  }

  setBounds(input: Rectangle): void {
    this.rendererBounds = {
      x: Math.max(0, Math.round(input.x)),
      y: Math.max(0, Math.round(input.y)),
      width: Math.max(100, Math.round(input.width)),
      height: Math.max(100, Math.round(input.height))
    }
    if (this.visible) this.view?.setBounds(this.scaledBounds())
  }

  setZoomFactor(value: number): void {
    this.zoomFactor = Math.max(0.9, Math.min(value, 1.4))
    this.view?.webContents.setZoomFactor(this.zoomFactor)
    if (this.visible) this.view?.setBounds(this.scaledBounds())
  }

  private scaledBounds(): Rectangle {
    return {
      x: Math.round(this.rendererBounds.x * this.zoomFactor),
      y: Math.round(this.rendererBounds.y * this.zoomFactor),
      width: Math.max(100, Math.round(this.rendererBounds.width * this.zoomFactor)),
      height: Math.max(100, Math.round(this.rendererBounds.height * this.zoomFactor))
    }
  }

  state(): BrowserState {
    return {
      visible: this.visible,
      url: this.view?.webContents.getURL() ?? '',
      canGoBack: this.view?.webContents.navigationHistory.canGoBack() ?? false,
      canGoForward: this.view?.webContents.navigationHistory.canGoForward() ?? false,
      loading: this.view?.webContents.isLoading() ?? false
    }
  }

  back(): BrowserState {
    const history = this.view?.webContents.navigationHistory
    if (history?.canGoBack()) history.goBack()
    return this.state()
  }

  forward(): BrowserState {
    const history = this.view?.webContents.navigationHistory
    if (history?.canGoForward()) history.goForward()
    return this.state()
  }

  reload(): BrowserState {
    this.view?.webContents.reload()
    return this.state()
  }

  async selection(): Promise<string> {
    if (!this.view) return ''
    const result = await this.view.webContents.executeJavaScriptInIsolatedWorld(1001, [
      {
        code: `(() => {
          const selection = window.getSelection();
          return selection ? selection.toString().trim().slice(0, 12000) : '';
        })()`
      }
    ])
    return typeof result === 'string' ? result : ''
  }

  async waitUntilReady(sourceId: string): Promise<void> {
    if (this.loadPromise) await this.loadPromise
    if (this.currentSourceId !== sourceId) throw new Error('已切换信息源，请回到原网页再归档')
  }

  webContents() {
    return this.view?.webContents ?? null
  }

  destroy(): void {
    if (this.view) {
      this.window.contentView.removeChildView(this.view)
      if (!this.view.webContents.isDestroyed()) this.view.webContents.close({ waitForBeforeUnload: false })
      this.view = null
    }
    this.currentSourceId = null
    this.loadingUrl = null
    this.loadPromise = null
    this.visible = false
  }
}
