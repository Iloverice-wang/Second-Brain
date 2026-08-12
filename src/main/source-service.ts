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
  const normalized = /^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`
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
        platform === 'xiaohongshu' || platform === 'douyin'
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
      const raw = readFileSync(originalPath, 'utf8')
      const pageUrl = contents.getURL() || source.url || 'https://invalid.local/'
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
