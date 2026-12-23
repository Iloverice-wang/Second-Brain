import { fileURLToPath } from 'node:url'
import { app } from 'electron'
import type { WebContents } from 'electron'
import { Readability } from '@mozilla/readability'
import { JSDOM } from 'jsdom'
import sanitizeHtml from 'sanitize-html'
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { once } from 'node:events'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type {
  ImportResult,
  PaperSearchResult,
  Source,
  SourceDetail,
  SourcePlatform
} from '../shared/types'
import { ZhijiDatabase } from './database'
import { OcrService } from './ocr'
import { extractPaperLayout } from './paper-layout'
import { resolveArchivedAsset } from './local-asset-path'

export interface XiaohongshuNote {
  title: string
  author: string | null
  description: string
  publishedAt: string | null
  imageUrls: string[]
}

export interface DouyinVideoNote {
  title: string
  author: string | null
  description: string
  publishedAt: string | null
  coverUrl: string | null
  videoUrl: string | null
  subtitles: string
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

const urlsFromValue = (value: unknown, depth = 0): string[] => {
  if (depth > 5 || value === null || value === undefined) return []
  if (typeof value === 'string') return /^https?:\/\//i.test(value) ? [value.replaceAll('&amp;', '&')] : []
  if (Array.isArray(value)) return value.flatMap((item) => urlsFromValue(item, depth + 1))
  const record = recordValue(value)
  if (!record) return []
  const preferred = ['urlList', 'url_list', 'uri', 'url', 'src', 'playAddr', 'play_addr', 'downloadAddr', 'download_addr']
  const urls = preferred.flatMap((key) => urlsFromValue(record[key], depth + 1))
  return urls.length ? urls : Object.values(record).flatMap((item) => urlsFromValue(item, depth + 1))
}

const findBestDouyinRecord = (roots: unknown[], targetId?: string): JsonRecord | null => {
  let best: { record: JsonRecord; score: number } | null = null
  const seen = new Set<object>()
  let visited = 0
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value as object) || visited > 80_000) return
    seen.add(value as object)
    visited += 1
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    const record = value as JsonRecord
    const id = firstText(record, ['awemeId', 'aweme_id', 'itemId', 'item_id'])
    if (targetId && id && id !== targetId) return
    const description = firstText(record, ['desc', 'description', 'title', 'content'])
    const author = recordValue(record.author) || recordValue(record.user)
    const video = recordValue(record.video) || recordValue(record.videoInfo) || recordValue(record.video_info)
    const playUrls = urlsFromValue(video?.playAddr ?? video?.play_addr ?? record.playAddr ?? record.play_addr)
    const coverUrls = urlsFromValue(video?.cover ?? video?.originCover ?? record.cover)
    const score =
      (id && id === targetId ? 100 : id ? 10 : 0) +
      (description ? 8 : 0) +
      (author ? 5 : 0) +
      (playUrls.length ? 15 : 0) +
      (coverUrls.length ? 4 : 0) +
      (video ? 6 : 0)
    if ((id || video || playUrls.length) && score > (best?.score ?? 0)) best = { record, score }
    Object.values(record).forEach(visit)
  }
  roots.forEach(visit)
  return best ? (best as { record: JsonRecord; score: number }).record : null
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

const findBestNoteRecord = (roots: unknown[], targetId?: string): JsonRecord | null => {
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
    const id = firstText(record, ['noteId', 'note_id'])
    if (targetId && id && id !== targetId) return
    const images = imageUrlsFromRecord(record)
    const title = firstText(record, ['title', 'noteTitle', 'headline'])
    const description = firstText(record, ['desc', 'description', 'content', 'noteDesc'])
    const authorRecord = recordValue(record.user) || recordValue(record.author)
    const author = firstText(authorRecord, ['nickname', 'nickName', 'name'])
    const score = Math.min(images.length, 30) * 10 + (description ? 8 : 0) + (title ? 5 : 0) +
      (author ? 3 : 0) + (id && id === targetId ? 500 : id ? 4 : 0)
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
  const best = findBestNoteRecord(roots, new URL(pageUrl).pathname.match(/\/(?:explore|discovery\/item)\/([\w-]+)/)?.[1])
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
  const title = rawTitle.replace(/\s*[-|_]\s*(?:小红书|rednote).*$/i, '').trim() || '小红书图文笔记'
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
        hostname.endsWith('.rednotecdn.com') ||
        hostname === 'xiaohongshu.com' ||
        hostname.endsWith('.xiaohongshu.com'))
    )
  } catch {
    return false
  }
}

export const extractDouyinVideoFromHtml = (html: string, pageUrl: string): DouyinVideoNote => {
  const dom = new JSDOM(html, { url: pageUrl })
  const document = dom.window.document
  const roots: unknown[] = []
  document.querySelectorAll('script').forEach((script) => {
    const text = script.textContent ?? ''
    roots.push(...parseEmbeddedJson(text))
    const id = script.id || ''
    if (/RENDER_DATA|SIGI_STATE|ROUTER_DATA|SSR_HYDRATED_DATA/i.test(id)) {
      for (const candidate of [text, (() => { try { return decodeURIComponent(text) } catch { return '' } })()]) {
        try {
          roots.push(JSON.parse(candidate))
        } catch {
          // Continue with other embedded state blocks and DOM metadata.
        }
      }
    }
  })
  const url = new URL(pageUrl)
  const best = findBestDouyinRecord(roots, url.searchParams.get('modal_id') || url.pathname.match(/\/video\/(\d+)/)?.[1])
  const meta = (property: string): string =>
    document.querySelector<HTMLMetaElement>(`meta[property="${property}"], meta[name="${property}"]`)?.content?.trim() ?? ''
  const authorRecord = recordValue(best?.author) || recordValue(best?.user)
  const videoRecord = recordValue(best?.video) || recordValue(best?.videoInfo) || recordValue(best?.video_info)
  const heading = textValue(document.querySelector('[data-e2e="detail-video-info"] h1, [data-e2e="video-detail"] h1')?.textContent)
  const video = document.querySelector<HTMLVideoElement>('[data-e2e="video-detail"] video')
  const description =
    firstText(best, ['desc', 'description', 'title', 'content']) || heading || meta('og:description') || meta('description')
  const titleCandidate = meta('og:title') || description || document.title || '抖音视频'
  const title = titleCandidate.replace(/\s*[-|_]\s*抖音.*$/i, '').trim().slice(0, 120) || '抖音视频'
  const author =
    firstText(authorRecord, ['nickname', 'nickName', 'name', 'uniqueId', 'unique_id']) ||
    meta('description').match(/ - (.{1,50})于\d{8}发布在抖音/u)?.[1] ||
    meta('article:author') ||
    null
  const coverUrls = [
    ...urlsFromValue(videoRecord?.cover),
    ...urlsFromValue(videoRecord?.originCover ?? videoRecord?.origin_cover),
    ...urlsFromValue(videoRecord?.dynamicCover ?? videoRecord?.dynamic_cover),
    video?.poster || '', meta('og:image')
  ].filter(Boolean)
  const videoUrls = [
    ...urlsFromValue(videoRecord?.playAddr ?? videoRecord?.play_addr),
    ...urlsFromValue(videoRecord?.downloadAddr ?? videoRecord?.download_addr),
    ...urlsFromValue(best?.playAddr ?? best?.play_addr),
    meta('og:video:url'),
    meta('og:video'),
    video?.src || '',
    ...(video ? Array.from(video.querySelectorAll('source[src]') as NodeListOf<Element>, node => node.getAttribute('src') ?? '') : [])
  ].filter(Boolean)
  const subtitles = extractDouyinSubtitles(best)
  return {
    title,
    author,
    description,
    publishedAt: normalizePublishedAt(
      best?.createTime ?? best?.create_time ?? best?.publishTime ?? best?.publish_time ?? meta('article:published_time')
    ),
    coverUrl: coverUrls[0] ?? null,
    videoUrl: videoUrls.find(isAllowedDouyinMediaUrl) ?? null,
    subtitles
  }
}

const extractDouyinSubtitles = (record: JsonRecord | null): string => {
  if (!record) return ''
  const values: string[] = []
  const seen = new Set<object>()
  let visited = 0
  const visit = (value: unknown, key = ''): void => {
    if (visited > 20_000 || value === null || value === undefined) return
    if (typeof value === 'string') {
      if (/subtitle|caption|utterance|transcript|text/i.test(key) && !/^https?:\/\//i.test(value)) {
        const text = textValue(value)
        if (text.length > 1) values.push(text)
      }
      return
    }
    if (typeof value !== 'object' || seen.has(value as object)) return
    seen.add(value as object)
    visited += 1
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, key))
      return
    }
    Object.entries(value as JsonRecord).forEach(([childKey, child]) => visit(child, childKey))
  }
  visit(record)
  return [...new Set(values)].join('\n')
}

const isAllowedDouyinMediaUrl = (value: string): boolean => {
  try {
    const url = new URL(value)
    const hostname = url.hostname.toLocaleLowerCase()
    if (process.env.NODE_ENV === 'test' && hostname.endsWith('.localhost')) return true
    const allowedSuffixes = [
      '.douyin.com',
      '.douyinpic.com',
      '.douyinvod.com',
      '.douyincdn.com',
      '.zjcdn.com',
      '.byteimg.com',
      '.bytecdn.cn',
      '.bytedance.com',
      '.bdxiguastatic.com',
      '.tos-cn-ve-15.com'
    ]
    return url.protocol === 'https:' && allowedSuffixes.some((suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix))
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
  if (/(^|\.)(xiaohongshu\.com|rednote\.com|xhslink\.(com|cn))$/.test(hostname)) return 'xiaohongshu'
  if (/(^|\.)(douyin|iesdouyin)\.com$/.test(hostname)) return 'douyin'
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
    if (!/^[a-zA-Z0-9_-]+$/.test(sourceId)) return null
    return resolveArchivedAsset(this.sourceRoot, `${sourceId}/${assetPath}`)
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
            ? '视频会在点击“保存视频”后尝试保存文案、封面、原视频和页面字幕；如页面要求登录，请先完成登录。'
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
      let liveRaw = ''
      try {
        liveRaw = await contents.executeJavaScriptInIsolatedWorld(1002, [
          { code: 'document.documentElement.outerHTML' }
        ]) as string
      } catch {
        liveRaw = ''
      }
      const social = ['douyin', 'xiaohongshu', 'wechat'].includes(source.platform)
      // Social pages have hundreds of unrelated media assets. Persist the rendered
      // document, then localize only the selected item's images/video below.
      if (social && liveRaw) writeFileSync(originalPath, liveRaw, 'utf8')
      else await contents.savePage(originalPath, 'HTMLComplete')
      await this.captureFullPage(contents, screenshotPath)
      const raw = liveRaw || readFileSync(originalPath, 'utf8')
      const pageUrl = contents.getURL() || source.url || 'https://invalid.local/'
      const location = new URL(pageUrl)
      if (social && platformFromUrl(pageUrl) !== source.platform) {
        throw new Error('页面已跳离原平台，请返回分享的内容再保存。')
      }
      if (source.platform === 'xiaohongshu') {
        if (/website-login|\/login|\/error|\/captcha/i.test(location.pathname) || /<title[^>]*>\s*安全限制/u.test(raw)) {
          throw new Error('小红书暂时限制访问此笔记。请在原网页检查是否需要登录，或换一条有效分享链接。')
        }
        if (!/\/(?:explore|discovery\/item|item)\/[\w-]+/i.test(location.pathname) && !location.searchParams.get('note_id')) {
          throw new Error('分享链接没有打开具体笔记。请从小红书笔记页重新复制分享链接。')
        }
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
      if (source.platform === 'douyin') {
        const videoId = (url: URL) => url.pathname.match(/\/video\/(\d+)/)?.[1] || url.searchParams.get('modal_id')
        const expected = source.url && videoId(new URL(source.url))
        if (expected && expected !== videoId(location)) {
          throw new Error('抖音跳转到了其他视频。为避免知识卡引用错误，未保存推荐内容。')
        }
        if (!/\/video\/\d+/.test(location.pathname) && !location.searchParams.get('modal_id')) {
          throw new Error('当前不是抖音视频详情页，请先在原网页打开分享的视频。')
        }
        return await this.archiveDouyinSource({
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
      this.prepareLazyImages(dom.window.document, pageUrl)
      dom.window.document.querySelectorAll('script, style, noscript, template').forEach((element) => element.remove())
      const wxBody = source.platform === 'wechat' ? dom.window.document.querySelector('#js_content') : null
      const parsed = new Readability(dom.window.document.cloneNode(true) as Document, {
        keepClasses: false,
        charThreshold: 120
      }).parse()
      const fallbackText = dom.window.document.body?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
      const title = (wxBody && dom.window.document.querySelector('#activity-name')?.textContent?.trim()) ||
        parsed?.title?.trim() || dom.window.document.title.trim() || source.title
      const text = wxBody?.textContent?.trim() || parsed?.textContent?.trim() || fallbackText
      if (source.platform === 'wechat' && !wxBody && (text.length < 600 &&
          /环境异常|完成验证后|访问过于频繁|该内容已被|内容已删除|请在微信客户端|安全验证|扫码登录|^PC Tab$/i.test(`${title} ${text}`.trim()))) {
        throw new Error('公众号未返回正文，请在原网页完成验证并打开文章，再重新归档。')
      }
      if (!text && !dom.window.document.querySelector('article img, #js_content img')) {
        throw new Error('页面尚未加载出正文，请等内容显示后重新归档。')
      }
      const cleaned = this.cleanArticleHtml(wxBody?.innerHTML || parsed?.content || dom.window.document.body?.innerHTML || '', sourceId)
      const localized = await this.localizeArticleImages(
        cleaned,
        sourceId,
        pageUrl,
        (url, init) => contents.session.fetch(url, init)
      )
      const articleDocument = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${this.escapeHtml(title)}</title></head><body><article>${localized}</article></body></html>`
      writeFileSync(articlePath, articleDocument, 'utf8')
      writeFileSync(textPath, text, 'utf8')
      this.database.updateSource(sourceId, {
        title,
        author: parsed?.byline || null,
        publishedAt: parsed?.publishedTime || null,
        archivedHtmlPath: articlePath,
        textPath,
        screenshotPath: existsSync(screenshotPath) ? screenshotPath : null,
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
      this.database.updateSource(sourceId, { status: source.status === 'ready' ? 'ready' : 'failed', error: message })
      throw error
    }
  }

  private async archiveDouyinSource(input: {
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
    const note = extractDouyinVideoFromHtml(input.raw, input.pageUrl)
    if (/^PC Tab$/i.test(note.description) || /^PC Tab$/i.test(note.title)) {
      throw new Error('视频文案还没有加载，请等原网页显示视频详情后重试。')
    }
    const mediaDirectory = join(input.directory, 'media')
    mkdirSync(mediaDirectory, { recursive: true })
    const fetcher: typeof fetch = (url, init) => input.contents.session.fetch(url, init)
    const coverFilename = note.coverUrl
      ? await this.downloadDouyinMedia(note.coverUrl, mediaDirectory, 'cover', fetcher, 'image')
      : null
    const videoFilename = note.videoUrl
      ? await this.downloadDouyinMedia(note.videoUrl, mediaDirectory, 'video', fetcher, 'video')
      : null
    const blockedText = `${note.title} ${note.description}`
    if (/验证码|安全验证|请完成下列验证|登录后查看/i.test(blockedText) && !videoFilename) {
      throw new Error('当前保存到的是抖音登录或验证页面。请先完成验证并打开目标视频，再点击“保存视频”。')
    }
    if (!note.description && !note.author && !coverFilename && !videoFilename) {
      throw new Error('没有从抖音页面提取到视频信息。请等待视频完整显示；如页面要求登录，请先登录后重新保存。')
    }

    const topics = [...new Set(note.description.match(/#[^#\s，。！？、]+/g) ?? [])]
    const transcript = note.subtitles.trim()
    const paragraphs = [
      note.description
        ? `<section><h2>视频文案</h2><p data-source-anchor="0">${this.escapeHtml(note.description).replaceAll('\n', '<br>')}</p></section>`
        : '',
      topics.length
        ? `<section><h2>话题</h2><p>${topics.map((topic) => `<span>${this.escapeHtml(topic)}</span>`).join(' ')}</p></section>`
        : '',
      transcript
        ? `<section><h2>页面字幕</h2>${this.textToHtml(transcript)}</section>`
        : '<p class="source-notice">页面未提供可保存的字幕，AI 只能根据已提取的文字整理知识。</p>',
      videoFilename
        ? `<figure><video controls preload="metadata" poster="${coverFilename ? `zhiji-asset://source/${input.source.id}/media/${coverFilename}` : ''}" src="zhiji-asset://source/${input.source.id}/media/${videoFilename}"></video><figcaption>本地保存的视频</figcaption></figure>`
        : coverFilename
          ? `<figure><img src="zhiji-asset://source/${input.source.id}/media/${coverFilename}" alt="${this.escapeHtml(note.title)}封面"><figcaption>视频封面；原视频受平台限制未能下载</figcaption></figure>`
          : '<p class="source-notice">原视频受平台限制未能下载，已保留原链接和页面快照。</p>'
    ].filter(Boolean)
    const articleDocument = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${this.escapeHtml(note.title)}</title></head><body><article>${paragraphs.join('')}</article></body></html>`
    const indexedText = [
      note.title,
      note.author ? `作者：${note.author}` : '',
      note.description === note.title ? '' : note.description,
      topics.length ? `话题：${topics.join(' ')}` : '',
      transcript ? `字幕：\n${transcript}` : ''
    ].filter(Boolean).join('\n\n')
    writeFileSync(input.articlePath, articleDocument, 'utf8')
    writeFileSync(input.textPath, indexedText, 'utf8')
    this.database.updateSource(input.source.id, {
      title: note.title,
      author: note.author,
      publishedAt: note.publishedAt,
      archivedHtmlPath: input.articlePath,
      textPath: input.textPath,
      screenshotPath: existsSync(input.screenshotPath) ? input.screenshotPath : null,
      originalPath: input.originalPath,
      excerpt: note.description.slice(0, 220) || (videoFilename ? '视频已保存到本地' : '已保存视频页面快照'),
      wordCount: countWords(indexedText),
      status: 'ready',
      error: null,
      content: indexedText
    })
    return this.database.getSourceDetail(input.source.id) as SourceDetail
  }

  private async downloadDouyinMedia(
    mediaUrl: string,
    destinationDirectory: string,
    basenameWithoutExtension: string,
    fetcher: typeof fetch,
    expected: 'image' | 'video'
  ): Promise<string | null> {
    try {
      if (!isAllowedDouyinMediaUrl(mediaUrl)) return null
      const response = await fetcher(mediaUrl, {
        redirect: 'follow',
        headers: {
          accept: expected === 'video' ? 'video/mp4,video/*;q=0.9,*/*;q=0.5' : 'image/avif,image/webp,image/*,*/*;q=0.5',
        },
        signal: AbortSignal.timeout(expected === 'video' ? 35000 : 10000)
      })
      if (!response.ok || !response.body) return null
      const contentLength = Number(response.headers.get('content-length') || 0)
      const maximumBytes = expected === 'video' ? 500 * 1024 * 1024 : 25 * 1024 * 1024
      if (contentLength > maximumBytes) return null
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLocaleLowerCase() ?? ''
      if (type && !type.startsWith(`${expected}/`) && !(expected === 'video' && type === 'application/octet-stream')) return null
      const extension = expected === 'video'
        ? type.includes('webm') ? '.webm' : '.mp4'
        : ({ 'image/png': '.png', 'image/webp': '.webp', 'image/avif': '.avif', 'image/gif': '.gif' } as Record<string, string>)[type] ?? '.jpg'
      const filename = `${basenameWithoutExtension}${extension}`
      const destination = join(destinationDirectory, filename)
      const partial = `${destination}.partial`
      const output = createWriteStream(partial, { flags: 'w', mode: 0o600 })
      let total = 0
      const reader = response.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
          if (total > maximumBytes) {
            await reader.cancel()
            throw new Error('媒体文件超过本地归档大小限制')
          }
          if (!output.write(Buffer.from(value))) await once(output, 'drain')
        }
        output.end()
        await once(output, 'finish')
        renameSync(partial, destination)
        return filename
      } catch {
        output.destroy()
        if (existsSync(partial)) unlinkSync(partial)
        return null
      }
    } catch {
      return null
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
        (url, init) => input.contents.session.fetch(url, init)
      )
      if (local) localImages.push(local)
    }
    const imageTexts: string[] = []
    for (const filename of localImages.slice(0, 12)) {
      if (!this.ocr.available()) {
        imageTexts.push('')
        continue
      }
      try {
        const result = await this.ocr.recognize(join(imagesDirectory, filename))
        imageTexts.push(result.text.replace(/\s+/g, ' ').trim().slice(0, 1_200))
      } catch {
        imageTexts.push('')
      }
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
        `<figure${imageTexts[index] ? ` data-image-text="${this.escapeHtml(imageTexts[index])}"` : ''}><img src="zhiji-asset://source/${input.source.id}/images/${encodeURIComponent(filename)}" alt="${this.escapeHtml(note.title)}，图片 ${index + 1}" loading="lazy"><figcaption>图片 ${index + 1} / ${localImages.length}</figcaption></figure>`
    )
    const articleDocument = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${this.escapeHtml(note.title)}</title></head><body><article>${bodyParts.join('')}${figures.join('')}</article></body></html>`
    const indexedText = [note.title, note.author ? `作者：${note.author}` : '', description,
      ...imageTexts.map((text, index) => text ? `图 ${index + 1} 识别文字：${text}` : '')
    ].filter(Boolean).join('\n\n')
    writeFileSync(input.articlePath, articleDocument, 'utf8')
    writeFileSync(input.textPath, indexedText, 'utf8')
    this.database.updateSource(input.source.id, {
      title: note.title,
      author: note.author,
      publishedAt: note.publishedAt,
      archivedHtmlPath: input.articlePath,
      textPath: input.textPath,
      screenshotPath: existsSync(input.screenshotPath) ? input.screenshotPath : null,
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
    fetcher: typeof fetch = fetch
  ): Promise<string | null> {
    try {
      if (!isAllowedXiaohongshuImageUrl(imageUrl)) return null
      const response = await fetcher(imageUrl, {
        redirect: 'follow',
        headers: {
          accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(12000)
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

  async importPaperPdf(paper: PaperSearchResult, bytes: Uint8Array): Promise<ImportResult> {
    const source = this.database.createSource({
      kind: 'pdf',
      platform: 'paper',
      title: paper.title,
      url: paper.provider === 'local' ? undefined : paper.landingUrl
    })
    const directory = this.sourceDirectory(source.id)
    const pdfPath = join(directory, 'paper.pdf')
    writeFileSync(pdfPath, bytes)

    try {
      const layout = await extractPaperLayout(pdfPath, directory, 2, {
        ocrPage: this.ocr.available() ? (imagePath) => this.ocr.recognize(imagePath) : undefined
      })
      if (!layout.blocks.length) throw new Error('没有识别到可翻译的论文正文；纯扫描论文暂不支持版面翻译')

      const text = layout.text
      const html = this.textToHtml(text)
      const textPath = join(directory, 'article.txt')
      const articlePath = join(directory, 'article.html')
      writeFileSync(textPath, text, 'utf8')
      writeFileSync(articlePath, html, 'utf8')
      this.database.updateSource(source.id, {
        author: paper.authors.join(', ') || null,
        publishedAt: paper.year ? `${paper.year}-01-01T00:00:00.000Z` : null,
        archivedHtmlPath: articlePath,
        textPath,
        originalPath: pdfPath,
        excerpt: paper.abstract?.replace(/\s+/g, ' ').slice(0, 360) ?? text.replace(/\s+/g, ' ').slice(0, 360),
        wordCount: countWords(text),
        status: 'ready',
        content: text
      })
      this.database.savePaper({ sourceId: source.id, paper, pages: layout.pages, blocks: layout.blocks })
      return { source: this.database.getSource(source.id) as Source }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.database.updateSource(source.id, { status: 'failed', error: message, originalPath: pdfPath })
      return { source: this.database.getSource(source.id) as Source, warning: message }
    }
  }

  async preparePaperLayout(sourceId: string): Promise<void> {
    const source = this.database.getSource(sourceId)
    if (!source || source.platform !== 'paper' || !source.originalPath) {
      throw new Error('没有找到论文原始 PDF')
    }
    const directory = this.sourceDirectory(sourceId)
    // Never discard a working page cache just because the layout engine needs an upgrade.
    const staging = mkdtempSync(join(directory, '.layout-'))
    let layout: Awaited<ReturnType<typeof extractPaperLayout>>
    try {
      layout = await extractPaperLayout(source.originalPath, staging, 2, {
        ocrPage: this.ocr.available() ? (imagePath) => this.ocr.recognize(imagePath) : undefined
      })
      if (!layout.blocks.length) throw new Error('没有识别到可翻译的论文正文；请检查 PDF 是否损坏或是否允许文本识别')
      const previous = this.database.getPaperReading(sourceId)
      if (previous?.blocks.some((block) => block.chinese)) {
        writeFileSync(join(directory, `${Date.now()}-previous-layout.json`), JSON.stringify(previous))
      }
      mkdirSync(join(directory, 'paper-pages'), { recursive: true })
      for (const page of layout.pages) {
        renameSync(join(staging, page.imageAsset), join(directory, page.imageAsset))
      }
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
    const textPath = join(directory, 'article.txt')
    const articlePath = join(directory, 'article.html')
    writeFileSync(textPath, layout.text, 'utf8')
    writeFileSync(articlePath, this.textToHtml(layout.text), 'utf8')
    for (const generated of ['translated.pdf', 'translated.html']) {
      const path = join(directory, generated)
      if (existsSync(path)) renameSync(path, join(directory, `${Date.now()}-previous-${generated}`))
    }
    this.database.updateSource(sourceId, {
      archivedHtmlPath: articlePath,
      textPath,
      excerpt: source.excerpt ?? layout.text.replace(/\s+/g, ' ').slice(0, 360),
      wordCount: countWords(layout.text),
      status: 'ready',
      error: null,
      content: layout.text
    })
    this.database.replacePaperLayout({ sourceId, pages: layout.pages, blocks: layout.blocks })
  }

  private async extractPdfText(filePath: string): Promise<string> {
    const pages = await this.extractPdfPages(filePath)
    return pages.map((page) => `第 ${page.pageNumber} 页\n${page.text}`).join('\n\n')
  }

  async extractPdfPages(filePath: string): Promise<Array<{ pageNumber: number; text: string }>> {
    const bytes = new Uint8Array(readFileSync(filePath))
    const task = getDocument({ data: bytes, disableFontFace: true, useSystemFonts: true })
    const pdf = await task.promise
    const pages: Array<{ pageNumber: number; text: string }> = []
    try {
      for (let pageIndex = 1; pageIndex <= pdf.numPages; pageIndex += 1) {
        const page = await pdf.getPage(pageIndex)
        const content = await page.getTextContent()
        const lines: string[] = []
        let line = ''
        let y: number | null = null
        const flush = (): void => {
          const normalized = line.replace(/\s+/g, ' ').trim()
          if (normalized) lines.push(normalized)
          line = ''
          y = null
        }
        for (const rawItem of content.items) {
          if (!('str' in rawItem)) continue
          const item = rawItem as { str: string; hasEOL?: boolean; transform?: number[] }
          const value = item.str.replace(/\s+/g, ' ').trim()
          const nextY = Array.isArray(item.transform) ? Number(item.transform[5]) : null
          if (line && y !== null && nextY !== null && Math.abs(nextY - y) > 2.5) flush()
          if (value) {
            if (!line) line = value
            else if (line.endsWith('-') || /^[,.;:!?%)\]}]/.test(value)) line += value
            else line += ` ${value}`
          }
          if (nextY !== null && Number.isFinite(nextY)) y = nextY
          if (item.hasEOL) flush()
        }
        flush()
        const text = lines
          .join('\n')
          .replace(/([A-Za-z])-\n([a-z])/g, '$1-$2')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
        pages.push({ pageNumber: pageIndex, text })
      }
    } finally {
      await task.destroy()
    }
    return pages
  }

  private async captureFullPage(contents: WebContents, screenshotPath: string): Promise<void> {
    // A hidden or busy Chromium surface can stall screenshot capture on Windows.
    // Keep HTML/text archiving usable even when a page cannot be captured.
    const bounded = async <T>(operation: Promise<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          operation,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('页面截图超时')), 6_000)
          })
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    let attachedHere = false
    try {
      if (!contents.debugger.isAttached()) {
        contents.debugger.attach('1.3')
        attachedHere = true
      }
      const result = (await bounded(contents.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        fromSurface: true
      }))) as { data: string }
      writeFileSync(screenshotPath, Buffer.from(result.data, 'base64'))
    } catch {
      try {
        const image = await bounded(contents.capturePage(undefined, { stayHidden: true, stayAwake: true }))
        if (!image.isEmpty()) writeFileSync(screenshotPath, image.toPNG())
      } catch {
        // The source still retains its original document and extracted content.
      }
    } finally {
      if (attachedHere && contents.debugger.isAttached()) contents.debugger.detach()
    }
  }

  private prepareLazyImages(document: Document, pageUrl: string): void {
    document.querySelectorAll<HTMLImageElement>('img').forEach((image) => {
      const candidates = [
        image.getAttribute('data-src'),
        image.getAttribute('data-original'),
        image.getAttribute('data-lazy-src'),
        image.getAttribute('data-actualsrc'),
        image.getAttribute('src')
      ]
      const candidate = candidates.find((value) => value && !/^data:image\/svg\+xml/i.test(value))
      if (!candidate) return
      try {
        image.setAttribute('src', new URL(candidate, pageUrl).href)
      } catch {
        // Keep the browser-provided value when it cannot be resolved as a URL.
      }
    })
  }

  private async localizeArticleImages(
    html: string,
    sourceId: string,
    pageUrl: string,
    fetcher: typeof fetch
  ): Promise<string> {
    const dom = new JSDOM(`<main>${html}</main>`, { url: pageUrl })
    const images = Array.from(dom.window.document.querySelectorAll('main img')) as HTMLImageElement[]
    const directory = join(this.sourceDirectory(sourceId), 'images')
    mkdirSync(directory, { recursive: true })
    const targets = new Map<string, HTMLImageElement[]>()
    for (const image of images.slice(0, 60)) {
      const current = image.getAttribute('src')?.trim() ?? ''
      if (!/^https?:\/\//i.test(current)) continue
      targets.set(current, [...(targets.get(current) ?? []), image])
    }
    const entries = [...targets]
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < entries.length) {
        const index = next++
        const [url, tags] = entries[index]
        const local = await this.downloadArticleImage(url, directory, index + 1, fetcher)
        if (!local) continue
        for (const image of tags) {
          image.setAttribute('src', `zhiji-asset://source/${sourceId}/images/${encodeURIComponent(local)}`)
          image.removeAttribute('srcset')
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, entries.length) }, worker))
    return dom.window.document.querySelector('main')?.innerHTML ?? html
  }

  private async downloadArticleImage(
    imageUrl: string,
    destinationDirectory: string,
    sequence: number,
    fetcher: typeof fetch
  ): Promise<string | null> {
    try {
      const url = new URL(imageUrl)
      const hostname = url.hostname.toLocaleLowerCase()
      const localTestHost = process.env.NODE_ENV === 'test' && ['127.0.0.1', 'localhost'].includes(hostname)
      if (!localTestHost && url.protocol !== 'https:') return null
      if (!localTestHost && /^(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(hostname)) return null
      const response = await fetcher(url.href, {
        redirect: 'follow',
        headers: {
          accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
        signal: AbortSignal.timeout(12000)
      })
      if (!response.ok) return null
      const maximumBytes = 25 * 1024 * 1024
      const contentLength = Number(response.headers.get('content-length') || 0)
      if (contentLength > maximumBytes) return null
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLocaleLowerCase() ?? ''
      if (type && !type.startsWith('image/')) return null
      const bytes = Buffer.from(await response.arrayBuffer())
      if (!bytes.length || bytes.length > maximumBytes) return null
      const extension = ({
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/webp': '.webp',
        'image/avif': '.avif',
        'image/gif': '.gif',
        'image/svg+xml': '.svg'
      } as Record<string, string>)[type] ?? '.jpg'
      const filename = `${String(sequence).padStart(2, '0')}${extension}`
      writeFileSync(join(destinationDirectory, filename), bytes)
      return filename
    } catch {
      return null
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
          localPath = fileURLToPath(current)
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
