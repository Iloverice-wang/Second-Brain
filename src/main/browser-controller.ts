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
  private bounds: Rectangle = { x: 260, y: 96, width: 760, height: 700 }

  constructor(private window: BrowserWindow) {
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
        spellcheck: true
      }
    })
    view.setBackgroundColor('#f4f1e9')
    view.setBounds(this.bounds)
    view.setVisible(false)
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
    const view = this.ensureView()
    if (view.webContents.getURL() !== targetUrl) {
      if (!this.loadPromise || this.loadingUrl !== targetUrl) {
        this.loadingUrl = targetUrl
        this.loadPromise = view.webContents.loadURL(targetUrl).finally(() => {
          this.loadPromise = null
          this.loadingUrl = null
        })
      }
      await this.loadPromise
    }
    view.setBounds(this.bounds)
    view.setVisible(true)
    this.visible = true
    return this.state()
  }

  hide(): void {
    this.visible = false
    this.view?.setVisible(false)
  }

  setBounds(input: Rectangle): void {
    const bounds = {
      x: Math.max(0, Math.round(input.x)),
      y: Math.max(0, Math.round(input.y)),
      width: Math.max(100, Math.round(input.width)),
      height: Math.max(100, Math.round(input.height))
    }
    this.bounds = bounds
    if (this.visible) this.view?.setBounds(bounds)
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

  async waitUntilReady(): Promise<void> {
    if (this.loadPromise) await this.loadPromise
    const contents = this.view?.webContents
    if (!contents || !contents.isLoading()) return
    await new Promise<void>((resolve) => contents.once('did-stop-loading', () => resolve()))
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
  }
}
