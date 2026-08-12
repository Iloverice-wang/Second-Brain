import { app } from 'electron'
import type { WebContents } from 'electron'
import { Readability } from '@mozilla/readability'
import { JSDOM } from 'jsdom'
import sanitizeHtml from 'sanitize-html'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { ImportResult, Source, SourceDetail, SourcePlatform } from '../shared/types'
import { ZhijiDatabase } from './database'
import { OcrService } from './ocr'

export interface XiaohongshuNote {
  title: string
  author: string | null
  description: string
  publishedAt: string | null
  imageUrls: string[]
}

type JsonRecord = Record<string, unknown>

const textValue = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/\\n/g, '\n').replace(/\s+/g, ' ').trim() : ''

const recordValue = (value: unknown): JsonRecord | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null

const firstText = (record: JsonRecord | null, keys: string[]): string => {
  if (!record) return ''
  for (const key of keys) {
    const value = textValue(record[key])
    if (value) return value
  }
  return ''
}

const imageUrlFromValue = (value: unknown): string => {
  if (typeof value === 'string' && /^https?:\/\//i.test(value)) return value.replaceAll('&amp;', '&')
  const record = recordValue(value)
  if (!record) return ''
  const direct = firstText(record, [
    'urlDefault',
    'urlOriginal',
    'originalUrl',
    'urlPre',
    'url',
    'src'
  ])
  if (direct) return direct
  for (const key of ['urlInfoList', 'url_info_list', 'infoList', 'imageScene', 'stream']) {
    const nested = record[key]
    const items = Array.isArray(nested) ? nested : nested ? [nested] : []
    for (const item of items) {
      const url = imageUrlFromValue(item)
      if (url) return url
    }
  }
  return ''
}

const imageUrlsFromRecord = (record: JsonRecord | null): string[] => {
  if (!record) return []
  const collections = ['imageList', 'images', 'image_list', 'imageListInfo']
  const urls: string[] = []
  for (const key of collections) {
    const value = record[key]
    const items = Array.isArray(value) ? value : value ? [value] : []
    for (const item of items) {
      const url = imageUrlFromValue(item)
      if (url) urls.push(url)
    }
  }
  return urls
}

const parseEmbeddedJson = (text: string): unknown[] => {
  const values: unknown[] = []
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      values.push(JSON.parse(trimmed))
    } catch {
      // Some state scripts are JavaScript assignments rather than strict JSON.
    }
  }
  for (const marker of ['__INITIAL_STATE__', '__INITIAL_SSR_STATE__']) {
    const markerIndex = text.indexOf(marker)
    if (markerIndex < 0) continue
    const start = text.indexOf('{', markerIndex)
    if (start < 0) continue
    let depth = 0
    let quote = ''
    let escaped = false
    for (let index = start; index < text.length; index += 1) {
      const character = text[index]
      if (quote) {
        if (escaped) escaped = false
        else if (character === '\\') escaped = true
        else if (character === quote) quote = ''
        continue
      }
      if (character === '"' || character === "'") {
        quote = character
        continue
      }
      if (character === '{') depth += 1
      if (character === '}') depth -= 1
      if (depth !== 0) continue
      const candidate = text.slice(start, index + 1).replace(/:\s*undefined(?=\s*[,}])/g, ':null')
      try {
        values.push(JSON.parse(candidate))
      } catch {
        // Ignore an incompatible state format and continue with DOM metadata.
      }
      break
    }
  }
  return values
}

const findBestNoteRecord = (roots: unknown[]): JsonRecord | null => {
  let best: { record: JsonRecord; score: number } | null = null
  const seen = new Set<object>()
  let visited = 0
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value as object) || visited > 50_000) return
    seen.add(value as object)
    visited += 1
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    const record = value as JsonRecord
    const images = imageUrlsFromRecord(record)
    const title = firstText(record, ['title', 'noteTitle', 'headline'])
    const description = firstText(record, ['desc', 'description', 'content', 'noteDesc'])
    const authorRecord = recordValue(record.user) || recordValue(record.author)
    const author = firstText(authorRecord, ['nickname', 'nickName', 'name'])
    const score = images.length * 10 + (description ? 8 : 0) + (title ? 5 : 0) + (author ? 3 : 0) + (record.noteId || record.note_id ? 4 : 0)
    if (score > (best?.score ?? 0)) best = { record, score }
    Object.values(record).forEach(visit)
  }
  roots.forEach(visit)
  return best ? (best as { record: JsonRecord; score: number }).record : null
}

const normalizePublishedAt = (value: unknown): string | null => {
  if (typeof value === 'number' || (typeof value === 'string' && /^\d{10,13}$/.test(value))) {
    const number = Number(value)
    const date = new Date(number < 10_000_000_000 ? number * 1000 : number)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  if (typeof value === 'string' && value.trim()) {
    const date = new Date(value)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  return null
}

export const extractXiaohongshuNoteFromHtml = (html: string, pageUrl: string): XiaohongshuNote => {
  const dom = new JSDOM(html, { url: pageUrl })
  const document = dom.window.document
  const meta = (property: string): string =>
    document.querySelector<HTMLMetaElement>(`meta[property="${property}"], meta[name="${property}"]`)?.content?.trim() ?? ''
  const roots: unknown[] = []
  document.querySelectorAll('script').forEach((script) => roots.push(...parseEmbeddedJson(script.textContent ?? '')))
  const best = findBestNoteRecord(roots)
  const authorRecord = recordValue(best?.user) || recordValue(best?.author)
  const domText = (selectors: string): string =>
    textValue(document.querySelector<HTMLElement>(selectors)?.textContent)

  const stateImages = imageUrlsFromRecord(best)
  const domImages = Array.from(
    document.querySelectorAll(
      '#noteContainer img, .note-content img, .swiper-slide img, .carousel-container img, [class*="note-slider"] img, [class*="media-container"] img'
    ) as NodeListOf<HTMLImageElement>
  )
    .map((image) => image.getAttribute('data-src') || image.getAttribute('src') || image.getAttribute('data-original') || '')
    .filter((url) => /^https?:\/\//i.test(url))
  const metaImages = [meta('og:image'), meta('twitter:image')].filter(Boolean)
  const imageUrls = [...new Set([...stateImages, ...domImages, ...metaImages].map((url) => url.replaceAll('&amp;', '&')))]

  const rawTitle =
    firstText(best, ['title', 'noteTitle', 'headline']) ||
    domText('#detail-title, .note-content .title, [class*="note-content"] [class*="title"]') ||
    meta('og:title') ||
    document.title
  const title = rawTitle.replace(/\s*[-|_]\s*小红书.*$/i, '').trim() || '小红书图文笔记'
  const description =
    firstText(best, ['desc', 'description', 'content', 'noteDesc']) ||
    domText('#detail-desc, .note-content .desc, [class*="note-content"] [class*="desc"]') ||
    meta('og:description') ||
    meta('description')
  const author =
    firstText(authorRecord, ['nickname', 'nickName', 'name']) ||
    domText('.author-wrapper .username, .author-container .name, [class*="author"] [class*="name"]') ||
    meta('article:author') ||
    null
  const publishedAt = normalizePublishedAt(
    best?.time ?? best?.publishTime ?? best?.publish_time ?? best?.createTime ?? meta('article:published_time')
  )

  return { title, author, description, publishedAt, imageUrls }
}

const isAllowedXiaohongshuImageUrl = (value: string): boolean => {
  try {
    const url = new URL(value)
    const hostname = url.hostname.toLocaleLowerCase()
    if (process.env.NODE_ENV === 'test' && hostname.endsWith('.localhost')) return true
    return (
      url.protocol === 'https:' &&
      (hostname === 'xhscdn.com' ||
        hostname.endsWith('.xhscdn.com') ||
        hostname === 'xiaohongshu.com' ||
        hostname.endsWith('.xiaohongshu.com'))
    )
  } catch {
    return false
  }
}

const countWords = (text: string): number => {
  const chinese = text.match(/[\u3400-\u9FFF]/g)?.length ?? 0
  const other = text.replace(/[\u3400-\u9FFF]/g, ' ').match(/[\p{L}\p{N}_+-]+/gu)?.length ?? 0
  return chinese + other
}

export const platformFromUrl = (url: string): SourcePlatform => {
  const hostname = new URL(url).hostname.toLocaleLowerCase()
  if (hostname === 'mp.weixin.qq.com' || hostname.endsWith('.weixin.qq.com')) return 'wechat'
  if (hostname.includes('xiaohongshu.com') || hostname === 'xhslink.com') return 'xiaohongshu'
  if (hostname.includes('douyin.com')) return 'douyin'
  return 'web'
}

const assertRemoteUrl = (input: string): URL => {
  const sharedUrl = input.match(/https?:\/\/[^\s，。！？、<>]+/i)?.[0]?.replace(/[)）\]】]+$/, '')
  const candidate = sharedUrl || input.trim()
  const normalized = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`
  const url = new URL(normalized)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('只支持 http 或 https 链接')
  return url
}

export class SourceService {
  readonly sourceRoot: string

  constructor(
    private database: ZhijiDatabase,
    private ocr: OcrService,
    sourceRoot = join(app.getPath('userData'), 'sources')
  ) {
    this.sourceRoot = sourceRoot
    mkdirSync(sourceRoot, { recursive: true })
  }

  sourceDirectory(sourceId: string): string {
    const directory = join(this.sourceRoot, sourceId)
    mkdirSync(directory, { recursive: true })
    return directory
  }

  resolveAsset(sourceId: string, assetPath: string): string | null {
    const root = resolve(this.sourceRoot, sourceId)
    const target = resolve(root, decodeURIComponent(assetPath).replace(/^\/+/, ''))
    if (target !== root && !target.startsWith(`${root}${sep}`)) return null
    return existsSync(target) ? target : null
  }

  createWebSource(input: string): ImportResult {
    const url = assertRemoteUrl(input)
    const platform = platformFromUrl(url.href)
    const source = this.database.createSource({
      kind: 'web',
      platform,
      title: url.hostname,
      url: url.href
    })
    return {
      source,
      warning:
        platform === 'xiaohongshu'
          ? '图文笔记会在点击“保存离线版”后提取正文和图片；如页面要求登录，请先在原网页完成登录。'
          : platform === 'douyin'
            ? '第一版会保留链接和页面快照；如果正文无法提取，请补充截图。'
            : undefined
    }
  }

  async archiveWebSource(sourceId: string, contents: WebContents): Promise<SourceDetail> {
    const source = this.database.getSource(sourceId)
    if (!source || source.kind !== 'web') throw new Error('没有找到要归档的网页')
    const directory = this.sourceDirectory(sourceId)
    const originalPath = join(directory, 'original.html')
    const articlePath = join(directory, 'article.html')
    const textPath = join(directory, 'article.txt')
    const screenshotPath = join(directory, 'page.png')

    try {
      await contents.savePage(originalPath, 'HTMLComplete')
      await this.captureFullPage(contents, screenshotPath)
      const savedRaw = readFileSync(originalPath, 'utf8')
      let liveRaw = ''
      try {
        liveRaw = await contents.executeJavaScriptInIsolatedWorld(1002, [
          { code: 'document.documentElement.outerHTML' }
        ]) as string
      } catch {
        liveRaw = ''
      }
      const raw = liveRaw.length > savedRaw.length ? liveRaw : savedRaw
      const pageUrl = contents.getURL() || source.url || 'https://invalid.local/'
      if (source.platform === 'xiaohongshu') {
        return await this.archiveXiaohongshuSource({
          source,
          contents,
          raw,
          pageUrl,
          directory,
          originalPath,
          articlePath,
          textPath,
          screenshotPath
        })
      }
      const dom = new JSDOM(raw, { url: pageUrl })
      const parsed = new Readability(dom.window.document.cloneNode(true) as Document, {
        keepClasses: false,
        charThreshold: 120
      }).parse()
      const fallbackText = dom.window.document.body?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
      const title = parsed?.title?.trim() || dom.window.document.title.trim() || source.title
      const text = parsed?.textContent?.trim() || fallbackText
      const cleaned = this.cleanArticleHtml(parsed?.content || dom.window.document.body?.innerHTML || '', sourceId)
      const articleDocument = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${this.escapeHtml(title)}</title></head><body><article>${cleaned}</article></body></html>`
      writeFileSync(articlePath, articleDocument, 'utf8')
      writeFileSync(textPath, text, 'utf8')
      this.database.updateSource(sourceId, {
        title,
        author: parsed?.byline || null,
        publishedAt: parsed?.publishedTime || null,
        archivedHtmlPath: articlePath,
        textPath,
        screenshotPath,
        originalPath,
        excerpt: (parsed?.excerpt || text).replace(/\s+/g, ' ').slice(0, 220),
        wordCount: countWords(text),
        status: 'ready',
        error: null,
        content: text
      })
      return this.database.getSourceDetail(sourceId) as SourceDetail
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.database.updateSource(sourceId, { status: 'failed', error: message })
      throw error
    }
  }

  private async archiveXiaohongshuSource(input: {
    source: Source
    contents: WebContents
    raw: string
    pageUrl: string
    directory: string
    originalPath: string
    articlePath: string
    textPath: string
    screenshotPath: string
  }): Promise<SourceDetail> {
    const note = extractXiaohongshuNoteFromHtml(input.raw, input.pageUrl)
    const imagesDirectory = join(input.directory, 'images')
    mkdirSync(imagesDirectory, { recursive: true })
    const localImages: string[] = []
    for (const [index, imageUrl] of note.imageUrls.slice(0, 30).entries()) {
      const local = await this.downloadImage(
        imageUrl,
        imagesDirectory,
        index + 1,
        input.pageUrl,
        (url, init) => input.contents.session.fetch(url, init)
      )
      if (local) localImages.push(local)
    }

    const description = note.description.replace(/\s*#([^#\s]+)#?/g, ' #$1').trim()
    const looksBlocked = /登录|验证码|扫码|安全验证|打开小红书/i.test(description) && description.length < 120
    if (!description && localImages.length === 0) {
      throw new Error('没有从小红书页面提取到正文或图片。请先在原网页完成登录，确认笔记内容已显示，再点击“保存离线版”。')
    }
    if (looksBlocked && localImages.length === 0) {
      throw new Error('当前保存到的是小红书登录或验证页面。请先完成登录并打开目标笔记，再重新归档。')
    }

    const bodyParts = description
      ? description.split(/\n{2,}/).map((paragraph, index) => `<p data-source-anchor="${index}">${this.escapeHtml(paragraph).replaceAll('\n', '<br>')}</p>`)
      : ['<p>这篇图文笔记没有提取到独立正文，请结合下方图片阅读。</p>']
    const figures = localImages.map(
      (filename, index) =>
        `<figure><img src="zhiji-asset://source/${input.source.id}/images/${encodeURIComponent(filename)}" alt="${this.escapeHtml(note.title)}，图片 ${index + 1}" loading="lazy"><figcaption>图片 ${index + 1} / ${localImages.length}</figcaption></figure>`
    )
    const articleDocument = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${this.escapeHtml(note.title)}</title></head><body><article>${bodyParts.join('')}${figures.join('')}</article></body></html>`
    const indexedText = [note.title, note.author ? `作者：${note.author}` : '', description].filter(Boolean).join('\n\n')
    writeFileSync(input.articlePath, articleDocument, 'utf8')
    writeFileSync(input.textPath, indexedText, 'utf8')
    this.database.updateSource(input.source.id, {
      title: note.title,
      author: note.author,
      publishedAt: note.publishedAt,
      archivedHtmlPath: input.articlePath,
      textPath: input.textPath,
      screenshotPath: input.screenshotPath,
      originalPath: input.originalPath,
      excerpt: description.slice(0, 220) || `已保存 ${localImages.length} 张图片`,
      wordCount: countWords(indexedText),
      status: 'ready',
      error: null,
      content: indexedText
    })
    return this.database.getSourceDetail(input.source.id) as SourceDetail
  }

  private async downloadImage(
    imageUrl: string,
    destinationDirectory: string,
    sequence: number,
    referer: string,
    fetcher: typeof fetch = fetch
  ): Promise<string | null> {
    try {
      if (!isAllowedXiaohongshuImageUrl(imageUrl)) return null
      const response = await fetcher(imageUrl, {
        redirect: 'follow',
        headers: {
          accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          referer,
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130 Safari/537.36'
        },
        signal: AbortSignal.timeout(20_000)
      })
      if (!response.ok) return null
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLocaleLowerCase() ?? ''
      if (type && !type.startsWith('image/')) return null
      const extension =
        ({
          'image/jpeg': '.jpg',
          'image/png': '.png',
          'image/webp': '.webp',
          'image/avif': '.avif',
          'image/gif': '.gif'
        } as Record<string, string>)[type] ?? '.jpg'
      const filename = `${String(sequence).padStart(2, '0')}${extension}`
      writeFileSync(join(destinationDirectory, filename), Buffer.from(await response.arrayBuffer()))
      return filename
    } catch {
      return null
    }
  }

  async importFile(filePath: string): Promise<ImportResult> {
    const extension = extname(filePath).toLocaleLowerCase()
    const kind: Source['kind'] = extension === '.pdf' ? 'pdf' : this.isImage(extension) ? 'image' : 'text'
    const source = this.database.createSource({
      kind,
      platform: 'local',
      title: basename(filePath, extension),
      originalPath: filePath
    })
    const directory = this.sourceDirectory(source.id)
    const archivedOriginal = join(directory, `original${extension || '.txt'}`)
    copyFileSync(filePath, archivedOriginal)

    try {
      let text = ''
      let html = ''
      let warning: string | undefined
      if (kind === 'pdf') {
        text = await this.extractPdfText(archivedOriginal)
        html = this.textToHtml(text)
      } else if (kind === 'image') {
        if (this.ocr.available()) {
          const result = await this.ocr.recognize(archivedOriginal)
          text = result.text
        } else {
          warning = '图片已保存，但本地 OCR 组件尚未构建。'
        }
        html = `<figure><img src="zhiji-asset://source/${source.id}/${encodeURIComponent(basename(archivedOriginal))}" alt="${this.escapeHtml(source.title)}"></figure>${this.textToHtml(text)}`
      } else {
        text = readFileSync(archivedOriginal, 'utf8')
        html = this.textToHtml(text)
      }

      const textPath = join(directory, 'article.txt')
      const articlePath = join(directory, 'article.html')
      writeFileSync(textPath, text, 'utf8')
      writeFileSync(articlePath, html, 'utf8')
      this.database.updateSource(source.id, {
        archivedHtmlPath: articlePath,
        textPath,
        originalPath: archivedOriginal,
        screenshotPath: kind === 'image' ? archivedOriginal : null,
        excerpt: text.replace(/\s+/g, ' ').slice(0, 220),
        wordCount: countWords(text),
        status: 'ready',
        content: text
      })
      return { source: this.database.getSource(source.id) as Source, warning }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.database.updateSource(source.id, { status: 'failed', error: message })
      return { source: this.database.getSource(source.id) as Source, warning: message }
    }
  }

  private async extractPdfText(filePath: string): Promise<string> {
    const bytes = new Uint8Array(readFileSync(filePath))
    const task = getDocument({ data: bytes, disableFontFace: true, useSystemFonts: true })
    const pdf = await task.promise
    const pages: string[] = []
    for (let pageIndex = 1; pageIndex <= pdf.numPages; pageIndex += 1) {
      const page = await pdf.getPage(pageIndex)
      const content = await page.getTextContent()
      const text = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      pages.push(`第 ${pageIndex} 页\n${text}`)
    }
    await task.destroy()
    return pages.join('\n\n')
  }

  private async captureFullPage(contents: WebContents, screenshotPath: string): Promise<void> {
    let attachedHere = false
    try {
      if (!contents.debugger.isAttached()) {
        contents.debugger.attach('1.3')
        attachedHere = true
      }
      const result = (await contents.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        fromSurface: true
      })) as { data: string }
      writeFileSync(screenshotPath, Buffer.from(result.data, 'base64'))
    } catch {
      const image = await contents.capturePage()
      writeFileSync(screenshotPath, image.toPNG())
    } finally {
      if (attachedHere && contents.debugger.isAttached()) contents.debugger.detach()
    }
  }

  private cleanArticleHtml(input: string, sourceId: string): string {
    const clean = sanitizeHtml(input, {
      allowedTags: sanitizeHtml.defaults.allowedTags.concat([
        'img',
        'figure',
        'figcaption',
        'video',
        'source',
        'details',
        'summary',
        'mark'
      ]),
      allowedAttributes: {
        a: ['href', 'title'],
        img: ['src', 'alt', 'title', 'width', 'height'],
        video: ['controls', 'poster'],
        source: ['src', 'type'],
        '*': ['lang']
      },
      allowedSchemes: ['http', 'https', 'data', 'file'],
      transformTags: {
        a: sanitizeHtml.simpleTransform('a', { rel: 'noreferrer noopener', target: '_blank' })
      }
    })
    const dom = new JSDOM(`<main>${clean}</main>`)
    dom.window.document.querySelectorAll('img, source').forEach((element) => {
      const attribute = element.tagName === 'IMG' ? 'src' : 'src'
      const current = element.getAttribute(attribute)
      if (!current) return
      let localPath: string | null = null
      if (current.startsWith('file://')) {
        try {
          localPath = decodeURIComponent(new URL(current).pathname)
        } catch {
          localPath = null
        }
      } else if (!/^https?:|^data:/i.test(current)) {
        localPath = resolve(this.sourceDirectory(sourceId), current)
      }
      if (localPath && existsSync(localPath)) {
        const asset = relative(this.sourceDirectory(sourceId), localPath).split(sep).map(encodeURIComponent).join('/')
        element.setAttribute(attribute, `zhiji-asset://source/${sourceId}/${asset}`)
      }
    })
    dom.window.document.querySelectorAll('h1, h2, h3, h4, p, pre, blockquote').forEach((element, index) => {
      element.setAttribute('data-source-anchor', String(index))
    })
    return dom.window.document.querySelector('main')?.innerHTML ?? clean
  }

  private textToHtml(text: string): string {
    if (!text.trim()) return '<p>没有识别到可索引的文字。</p>'
    return text
      .split(/\n{2,}/)
      .map((paragraph, index) =>
        `<p data-source-anchor="${index}">${this.escapeHtml(paragraph).replaceAll('\n', '<br>')}</p>`
      )
      .join('')
  }

  private isImage(extension: string): boolean {
    return ['.png', '.jpg', '.jpeg', '.webp', '.heic', '.tiff', '.bmp', '.gif'].includes(extension)
  }

  private escapeHtml(value: string): string {
    return value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;')
  }
}
