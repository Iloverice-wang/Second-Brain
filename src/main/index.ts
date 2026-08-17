import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol,
  session,
  shell
} from 'electron'
import { join, extname } from 'node:path'
import { closeSync, createReadStream, existsSync, openSync, readSync, rmSync, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import type { ChatRequest, ImportResult, KnowledgeCardDraft, PaperSearchResult } from '../shared/types'
import type { IpcMainInvokeEvent } from 'electron'
import { ZhijiDatabase } from './database'
import { SourceService } from './source-service'
import { OcrService } from './ocr'
import { AiService, ApiKeyStore } from './ai-service'
import { BrowserController } from './browser-controller'
import { BackupService } from './backup-service'
import { WeixinInboxService } from './weixin-service'
import { PaperService } from './paper-service'

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'zhiji-asset',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
  }
])

const isDevelopmentEdition = ['zhiji-development', '知迹开发版'].includes(app.getName())
if (isDevelopmentEdition) {
  app.setPath('userData', join(app.getPath('appData'), 'zhiji-development'))
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) app.quit()

let mainWindow: BrowserWindow | null = null
let database: ZhijiDatabase | null = null
let sources: SourceService | null = null
let ai: AiService | null = null
let browser: BrowserController | null = null
let backup: BackupService | null = null
let weixin: WeixinInboxService | null = null
let papers: PaperService | null = null

const mimeForPath = (path: string): string => {
  const extension = extname(path).toLocaleLowerCase()
  const known = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.avif': 'image/avif',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.pdf': 'application/pdf',
      '.html': 'text/html; charset=utf-8',
      '.txt': 'text/plain; charset=utf-8',
      '.mp4': 'video/mp4',
      '.webm': 'video/webm'
    }[extension]
  if (known) return known
  try {
    const descriptor = openSync(path, 'r')
    const header = Buffer.alloc(12)
    try {
      readSync(descriptor, header, 0, header.length, 0)
    } finally {
      closeSync(descriptor)
    }
    if (header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
    if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return 'image/jpeg'
    if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
    if (['GIF87a', 'GIF89a'].includes(header.toString('ascii', 0, 6))) return 'image/gif'
  } catch {
    // Fall through to a generic binary response.
  }
  return 'application/octet-stream'
}

const isExternalHttpUrl = (value: string): boolean => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

const requireServices = () => {
  if (!database || !sources || !ai || !browser || !backup || !weixin || !papers || !mainWindow) {
    throw new Error('应用服务尚未初始化')
  }
  return { database, sources, ai, browser, backup, weixin, papers, mainWindow }
}

const createWindow = (): void => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show()
    mainWindow.focus()
    return
  }
  void app.dock?.show()
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    show: true,
    title: isDevelopmentEdition ? '知迹开发版' : '知迹',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: '#f5f2ea',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      spellcheck: true
    }
  })

  browser = new BrowserController(mainWindow)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalHttpUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL()
    if (url === current) return
    event.preventDefault()
    if (isExternalHttpUrl(url)) void shell.openExternal(url)
  })
  mainWindow.once('close', () => browser?.destroy())
  mainWindow.on('closed', () => {
    browser = null
    mainWindow = null
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const registerProtocol = (): void => {
  const handleAsset = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (url.hostname !== 'source' || !sources) return new Response('Not found', { status: 404 })
    const [, sourceId, ...parts] = url.pathname.split('/')
    const assetPath = sources.resolveAsset(sourceId, parts.join('/'))
    if (!assetPath) return new Response('Not found', { status: 404 })
    const size = statSync(assetPath).size
    const range = request.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/)
    const headers: Record<string, string> = {
      'content-type': mimeForPath(assetPath),
      'cache-control': 'private, max-age=3600',
      'accept-ranges': 'bytes'
    }
    if (range) {
      const start = range[1] ? Number(range[1]) : 0
      const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) {
        return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
      }
      headers['content-range'] = `bytes ${start}-${end}/${size}`
      headers['content-length'] = String(end - start + 1)
      return new Response(Readable.toWeb(createReadStream(assetPath, { start, end })) as ReadableStream, {
        status: 206,
        headers
      })
    }
    headers['content-length'] = String(size)
    return new Response(Readable.toWeb(createReadStream(assetPath)) as ReadableStream, { status: 200, headers })
  }
  protocol.handle('zhiji-asset', handleAsset)
  session.fromPartition('persist:source-browser').protocol.handle('zhiji-asset', handleAsset)
}

const registerIpc = (): void => {
  const handle = (
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown
  ): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        throw new Error('拒绝来自非主界面的请求')
      }
      return listener(event, ...args)
    })
  }

  handle('dashboard:get', () => requireServices().database.getDashboard())
  handle('inbox:list', () => requireServices().database.listInbox())
  handle('inbox:start', (_event, id: string) => {
    const services = requireServices()
    const item = services.database.getInboxItem(id)
    if (!item || item.status !== 'waiting') throw new Error('这条待学习内容已被处理')
    const result = services.sources.createWebSource(item.url)
    services.database.openInboxItem(id, result.source.id)
    services.mainWindow.webContents.send('inbox:changed', services.database.countInbox())
    return result
  })
  handle('inbox:dismiss', (_event, id: string) => {
    const services = requireServices()
    services.database.dismissInboxItem(id)
    services.mainWindow.webContents.send('inbox:changed', services.database.countInbox())
  })
  handle('sources:list', () => requireServices().database.listSources())
  handle('sources:get', (_event, id: string) => requireServices().database.getSourceDetail(id))
  handle('sources:create-web', (_event, url: string) => requireServices().sources.createWebSource(url))
  handle('sources:import-files', async () => {
    const services = requireServices()
    const result = await dialog.showOpenDialog(services.mainWindow, {
      title: '导入信息源',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '支持的内容', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'heic', 'tiff', 'txt', 'md'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (result.canceled) return []
    const imports: ImportResult[] = []
    for (const path of result.filePaths) imports.push(await services.sources.importFile(path))
    return imports
  })
  handle('papers:search', (_event, query: string) => requireServices().papers.search(query))
  handle('papers:import', (_event, paper: PaperSearchResult) => requireServices().papers.importPaper(paper))
  handle('papers:get-reading', (_event, sourceId: string) => requireServices().papers.getReading(sourceId))
  handle('papers:retry-translation', (_event, sourceId: string) =>
    requireServices().papers.retryTranslation(sourceId)
  )
  handle('sources:archive-current', async (_event, sourceId: string) => {
    const services = requireServices()
    await services.browser.waitUntilReady()
    const contents = services.browser.webContents()
    if (!contents) throw new Error('原始网页尚未打开')
    const archived = await services.sources.archiveWebSource(sourceId, contents)
    services.ai.startSourceKnowledgeDrafts(sourceId)
    return archived
  })
  handle('sources:remove', (_event, id: string) => {
    const services = requireServices()
    services.database.removeSource(id)
    const directory = join(services.sources.sourceRoot, id)
    if (existsSync(directory)) rmSync(directory, { recursive: true, force: true })
  })

  handle('cards:list', () => requireServices().database.listCards())
  handle('cards:get', (_event, id: string) => requireServices().database.getCard(id))
  handle(
    'cards:create-draft',
    (_event, input: { sourceId: string; selectedText: string; question?: string }) =>
      requireServices().ai.createCardDraft(input)
  )
  handle(
    'cards:create-explanation-drafts',
    (_event, input: { sourceId: string; explanation: string; question?: string; selectedText?: string | null; limit?: number }) =>
      requireServices().ai.createExplanationKnowledgeDrafts(input)
  )
  handle(
    'cards:create-source-drafts',
    (_event, input: { sourceId: string; limit?: number }) =>
      requireServices().ai.createSourceKnowledgeDrafts(input)
  )
  handle('cards:get-source-drafts', (_event, sourceId: string) =>
    requireServices().ai.getSourceKnowledgeDrafts(sourceId)
  )
  handle(
    'cards:refresh-source-drafts',
    (_event, input: { sourceId: string; limit?: number; interaction?: { question: string; answer: string; selectedText?: string | null } }) =>
      requireServices().ai.refreshSourceKnowledgeDrafts(input)
  )
  handle(
    'cards:save-draft',
    (
      _event,
      input: { decision: 'create' | 'supplement'; cardId?: string; draft: KnowledgeCardDraft }
    ) => requireServices().database.saveCardDraft(input)
  )
  handle(
    'learning:complete',
    (_event, input: { sourceId: string; cardIds: string[] }) =>
      requireServices().database.completeLearning(input.sourceId, input.cardIds)
  )
  handle('search:run', (_event, query: string) => requireServices().database.search(query))
  handle('reviews:queue', (_event, limit?: number) =>
    requireServices().database.getReviewQueue(limit ?? requireServices().ai.getSettings().reviewDailyTarget)
  )
  handle('reviews:submit', (_event, input) => requireServices().database.submitReview(input))

  handle('settings:get', () => requireServices().ai.getSettings())
  handle('settings:save', (_event, input) => {
    const services = requireServices()
    const result = services.ai.saveSettings(input)
    void services.papers.resumeTranslations()
    return result
  })
  handle('settings:test-ai', () => requireServices().ai.testConnection())
  handle('weixin:status', () => requireServices().weixin.status())
  handle('weixin:start-pairing', () => requireServices().weixin.startPairing())
  handle('weixin:pairing', () => requireServices().weixin.pairingStatus())
  handle('weixin:cancel-pairing', () => requireServices().weixin.cancelPairing())
  handle('weixin:disconnect', () => requireServices().weixin.disconnect())

  handle('ai:chat', (event, input: ChatRequest) => {
    const services = requireServices()
    void services.ai.streamChat(input, (chatEvent) => {
      if (!event.sender.isDestroyed()) event.sender.send('ai:chat-event', chatEvent)
    })
  })
  handle('ai:cancel', (_event, conversationId: string) =>
    requireServices().ai.cancelChat(conversationId)
  )

  handle('browser:show', async (_event, sourceId: string, paperLanguage: 'english' | 'chinese' = 'english') => {
    const services = requireServices()
    const source = services.database.getSource(sourceId)
    if (!source) throw new Error('信息源不存在')
    const paperPath = source.platform === 'paper' && paperLanguage === 'chinese'
      ? services.papers.translatedPdfPath(sourceId)
      : null
    if (source.platform === 'paper' && paperLanguage === 'chinese' && !paperPath) {
      throw new Error('中文 PDF 还在生成，请稍后再试')
    }
    return services.browser.show(source, paperPath)
  })
  handle('browser:hide', () => requireServices().browser.hide())
  handle('browser:back', () => requireServices().browser.back())
  handle('browser:forward', () => requireServices().browser.forward())
  handle('browser:reload', () => requireServices().browser.reload())
  handle('browser:state', () => requireServices().browser.state())
  handle('browser:selection', () => requireServices().browser.selection())
  handle('browser:set-bounds', (_event, bounds) => requireServices().browser.setBounds(bounds))

  handle('backup:export', async () => {
    const services = requireServices()
    const result = await dialog.showSaveDialog(services.mainWindow, {
      title: '导出知迹备份',
      defaultPath: `知迹备份-${new Date().toISOString().slice(0, 10)}.zhiji-backup`,
      filters: [{ name: '知迹备份', extensions: ['zhiji-backup'] }]
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    await services.backup.exportTo(result.filePath)
    return { canceled: false, path: result.filePath }
  })
  handle('backup:import', async () => {
    const services = requireServices()
    const result = await dialog.showOpenDialog(services.mainWindow, {
      title: '选择知迹备份',
      properties: ['openFile'],
      filters: [{ name: '知迹备份', extensions: ['zhiji-backup'] }]
    })
    if (result.canceled || !result.filePaths[0]) return { canceled: true }

    const recoveryPath = join(app.getPath('userData'), `before-import-${Date.now()}.zhiji-backup`)
    await services.backup.exportTo(recoveryPath)
    const staged = await services.backup.stageImport(result.filePaths[0])
    services.database.close()
    database = null
    BackupService.installStagedBackup({
      staged,
      databasePath: join(app.getPath('userData'), 'zhiji.sqlite'),
      sourcesPath: services.sources.sourceRoot
    })
    app.relaunch()
    app.exit(0)
    return { canceled: false, path: result.filePaths[0] }
  })
  handle('data:reveal', () => shell.openPath(app.getPath('userData')))
}

app.whenReady().then(async () => {
  const databasePath = join(app.getPath('userData'), 'zhiji.sqlite')
  database = new ZhijiDatabase(databasePath)
  const ocr = new OcrService()
  sources = new SourceService(database, ocr)
  ai = new AiService(database, new ApiKeyStore(), ocr)
  papers = new PaperService(database, sources, ai)
  backup = new BackupService(database, sources.sourceRoot)
  weixin = new WeixinInboxService(database, (count) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('inbox:changed', count)
  })
  registerProtocol()
  registerIpc()
  const openedAtLogin = app.getLoginItemSettings().wasOpenedAtLogin
  if (process.argv.includes('--background') || (openedAtLogin && !process.argv.includes('--force-ui'))) void app.dock?.hide()
  else createWindow()
  const resumeBackgroundServices = (): void => {
    void papers?.resumeTranslations()
    weixin?.start()
  }
  if (!process.argv.includes('--skip-background')) {
    if (mainWindow) {
      mainWindow.webContents.once('did-finish-load', () => setTimeout(resumeBackgroundServices, 3_000))
    } else {
      resumeBackgroundServices()
    }
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
}).catch((error) => {
  const message = error instanceof Error ? error.stack || error.message : String(error)
  console.error('知迹启动失败', message)
  dialog.showErrorBox('知迹启动失败', message)
  app.quit()
})

app.on('second-instance', () => createWindow())

app.on('before-quit', () => {
  weixin?.stop()
  weixin = null
  papers = null
  database?.close()
  database = null
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || !weixin?.status().configured) app.quit()
  else void app.dock?.hide()
})
