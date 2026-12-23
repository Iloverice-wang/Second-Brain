import { JSDOM } from 'jsdom'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import type { ImportResult, PaperReadingData, PaperSearchResult } from '../shared/types'
import { AiService } from './ai-service'
import { ZhijiDatabase } from './database'
import { SourceService } from './source-service'
import { isTranslationProviderUnavailable } from '../shared/paper-translation'

type Fetcher = typeof fetch
type JsonRecord = Record<string, unknown>

const record = (value: unknown): JsonRecord | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null

const stringValue = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

const httpsUrl = (value: unknown): string | null => {
  const input = stringValue(value)
  if (!input) return null
  try {
    const url = new URL(input)
    const localTestUrl = process.env.NODE_ENV === 'test' &&
      url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    if (url.protocol === 'http:' && !localTestUrl) url.protocol = 'https:'
    return url.protocol === 'https:' || localTestUrl ? url.href : null
  } catch {
    return null
  }
}

const normalizeTitle = (value: string): string =>
  value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

const queryTokens = (value: string): string[] =>
  normalizeTitle(value).split(/\s+/).filter(Boolean)

const titleScore = (title: string, query: string): number => {
  const normalizedTitle = normalizeTitle(title)
  const normalizedQuery = normalizeTitle(query)
  if (!normalizedTitle || !normalizedQuery) return 0
  let score = normalizedTitle === normalizedQuery ? 240 : normalizedTitle.includes(normalizedQuery) ? 120 : 0
  const words = new Set(normalizedTitle.split(/\s+/))
  for (const token of queryTokens(query)) {
    if (words.has(token)) score += token.length <= 3 ? 18 : 12
    else if (token.length > 3 && normalizedTitle.includes(token)) score += 5
  }
  if (normalizedTitle.startsWith(normalizedQuery)) score += 30
  return score
}

const arxivIdFrom = (...values: Array<string | null>): string | null => {
  for (const value of values) {
    if (!value) continue
    const match = value.match(/(?:arxiv[.:/]|\/(?:abs|pdf)\/)(\d{4}\.\d{4,5}(?:v\d+)?)/i)
    if (match?.[1]) return match[1]
  }
  return null
}

const abstractFromInvertedIndex = (value: unknown): string | null => {
  const index = record(value)
  if (!index) return null
  const positions: Array<{ word: string; index: number }> = []
  for (const [word, rawPositions] of Object.entries(index)) {
    if (!Array.isArray(rawPositions)) continue
    for (const position of rawPositions) {
      if (Number.isInteger(position)) positions.push({ word, index: Number(position) })
    }
  }
  const abstract = positions.sort((a, b) => a.index - b.index).map((entry) => entry.word).join(' ').trim()
  return abstract || null
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const citationTokens = (value: string): string[] =>
  [...value.matchAll(/\[(?:\d+[a-z]?(?:\s*[,;–—-]\s*\d+[a-z]?)+|\d+[a-z]?)\]|\((?:[^()]|\([^()]*\)){0,90}\b(?:19|20)\d{2}[a-z]?(?:[^()]|\([^()]*\)){0,40}\)|https?:\/\/\S+|doi:\s*\S+/giu)]
    .map((match) => match[0])

export class PaperService {
  private readonly searchCache = new Map<string, PaperSearchResult>()
  private readonly imports = new Map<string, Promise<ImportResult>>()
  private readonly paperSearchCache = new Map<string, { expiresAt: number; papers: PaperSearchResult[] }>()
  private readonly paperSearches = new Map<string, Promise<PaperSearchResult[]>>()
  private openAlexRetryAt = 0
  private readonly translationJobs = new Map<string, Promise<void>>()
  private readonly layoutJobs = new Map<string, Promise<void>>()
  private readonly translationTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private database: ZhijiDatabase,
    private sources: SourceService,
    private ai: AiService,
    private fetcher: Fetcher = fetch
  ) {}

  async search(query: string): Promise<PaperSearchResult[]> {
    const input = query.trim()
    if (input.length < 2) throw new Error('至少输入两个字符再搜索论文')
    const direct = input.match(/^(?:(?:https?:\/\/)?(?:www\.)?arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?(?:[?#].*)?$/i)
    if (direct) {
      const id = direct[1].toLowerCase()
      const paper: PaperSearchResult = {
        provider: 'arxiv', providerId: `arxiv:${id}`, arxivId: id, title: `arXiv:${id}`,
        authors: [], year: null, venue: 'arXiv', abstract: null, citationCount: 0, doi: null,
        landingUrl: `https://arxiv.org/abs/${id}`, pdfUrl: `https://arxiv.org/pdf/${id}`, openAccess: true
      }
      this.searchCache.set(paper.providerId, paper)
      return [paper]
    }
    const cacheKey = normalizeTitle(input)
    const cached = this.paperSearchCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) return cached.papers
    const active = this.paperSearches.get(cacheKey)
    if (active) return active
    const request = this.performSearch(input, cached?.papers).finally(() => {
      this.paperSearches.delete(cacheKey)
    })
    this.paperSearches.set(cacheKey, request)
    return request
  }

  private async performSearch(input: string, stalePapers?: PaperSearchResult[]): Promise<PaperSearchResult[]> {
    const searches = await Promise.allSettled([
      this.searchOpenAlex(input),
      this.searchArxiv(input)
    ])
    const merged = new Map<string, PaperSearchResult>()
    for (const result of searches) {
      if (result.status !== 'fulfilled') continue
      for (const paper of result.value) {
        const key = paper.arxivId ? `arxiv:${paper.arxivId.replace(/v\d+$/i, '')}` : normalizeTitle(paper.title)
        const current = merged.get(key)
        if (!current || (!current.pdfUrl && paper.pdfUrl) || paper.provider === 'openalex') {
          merged.set(key, current ? {
            ...paper,
            abstract: paper.abstract || current.abstract,
            pdfUrl: paper.pdfUrl || current.pdfUrl,
            arxivId: paper.arxivId || current.arxivId
          } : paper)
        }
      }
    }
    const papers = [...merged.values()]
      .sort((a, b) =>
        titleScore(b.title, input) - titleScore(a.title, input) ||
        Number(Boolean(b.pdfUrl)) - Number(Boolean(a.pdfUrl)) ||
        b.citationCount - a.citationCount
      )
      .slice(0, 10)
    if (!papers.length) {
      const failures = searches.filter((entry) => entry.status === 'rejected') as PromiseRejectedResult[]
      if (failures.length === searches.length) {
        if (stalePapers?.length) return stalePapers
        throw new Error('论文搜索服务正在限流，请稍后重试，或直接导入已下载的 PDF')
      }
    }
    for (const paper of papers) this.searchCache.set(paper.providerId, paper)
    this.paperSearchCache.set(normalizeTitle(input), {
      expiresAt: Date.now() + (papers.length ? 10 * 60_000 : 90_000),
      papers
    })
    return papers
  }

  async importLocalPaper(path: string): Promise<ImportResult> {
    const bytes = await readFile(path)
    if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new Error('文件不是有效的 PDF')
    const providerId = 'local:' + createHash('sha256').update(bytes).digest('hex')
    const paper: PaperSearchResult = {
      provider: 'local', providerId, title: basename(path).replace(/\.pdf$/i, ''), authors: [],
      year: null, venue: '本地论文', abstract: null, landingUrl: '', pdfUrl: null,
      doi: null, arxivId: null, citationCount: 0, openAccess: false
    }
    return this.once(providerId, async () => {
      const existing = this.database.findPaperSource(providerId)
      if (existing) return { source: existing, warning: '已打开相同的本地论文' }
      return this.savePaper(paper, bytes)
    })
  }

  private once(id: string, start: () => Promise<ImportResult>): Promise<ImportResult> {
    const pending = this.imports.get(id)
    if (pending) return pending
    const job = start().finally(() => this.imports.delete(id))
    this.imports.set(id, job)
    return job
  }

  async importPaper(input: PaperSearchResult): Promise<ImportResult> {
    const paper = this.searchCache.get(input.providerId)
    if (!paper) throw new Error('这条论文结果已经过期，请重新搜索后再下载')
    return this.once(paper.arxivId || paper.doi || paper.providerId, () => this.downloadPaper(paper))
  }

  private async downloadPaper(paper: PaperSearchResult): Promise<ImportResult> {
    const existing = this.database.findPaperSource(paper.providerId, paper.arxivId, paper.doi)
    if (existing) return { source: existing, warning: '这篇论文已经在第二大脑中，已直接为你打开' }
    if (!paper.pdfUrl) throw new Error('没有找到这篇论文的开放 PDF，可以改为手动导入本地 PDF')

    const maximumSize = 80 * 1024 * 1024
    const arxivId = paper.arxivId ?? arxivIdFrom(paper.pdfUrl, paper.landingUrl)
    const downloadUrls = [...new Set([
      paper.pdfUrl,
      arxivId ? `https://arxiv.org/pdf/${arxivId}` : null,
      arxivId ? `https://export.arxiv.org/pdf/${arxivId}` : null
    ].filter((value): value is string => Boolean(value)))]
    let bytes: Uint8Array | null = null
    let lastError = '开放 PDF 下载失败'

    for (const url of downloadUrls) {
      try {
        const response = await this.fetcher(url, {
          headers: {
            accept: 'application/pdf',
            'user-agent': 'Zhiji/0.1 academic-reader (local personal research)'
          },
          redirect: 'follow',
          signal: AbortSignal.timeout(45_000)
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const declaredSize = Number(response.headers.get('content-length') ?? 0)
        if (declaredSize > maximumSize) throw new Error('PDF 超过 80 MB，请先下载到本地后再手动导入')
        if (!response.body) throw new Error('未收到 PDF 内容')
        const reader = response.body.getReader()
        const chunks: Buffer[] = []
        let size = 0
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          size += chunk.value.length
          if (size > maximumSize) {
            await reader.cancel()
            throw new Error('PDF 超过 80 MB，请先下载到本地后再手动导入')
          }
          chunks.push(Buffer.from(chunk.value.buffer, chunk.value.byteOffset, chunk.value.byteLength))
        }
        const candidate = Buffer.concat(chunks, size)
        const signature = new TextDecoder('ascii').decode(candidate.slice(0, 5))
        if (signature !== '%PDF-') throw new Error('返回内容不是有效 PDF')
        bytes = candidate
        break
      } catch (error) {
        lastError = errorMessage(error)
      }
    }
    if (!bytes) throw new Error(`开放 PDF 下载失败：${lastError}`)

    return this.savePaper(paper, bytes)
  }

  private async savePaper(paper: PaperSearchResult, bytes: Uint8Array): Promise<ImportResult> {
    const result = await this.sources.importPaperPdf(paper, bytes)
    if (result.source.status === 'ready') {
      this.ai.startSourceKnowledgeDrafts(result.source.id)
      this.scheduleTranslation(result.source.id)
    }
    return result
  }

  async getReading(sourceId: string): Promise<PaperReadingData | null> {
    if (!this.database.hasPaper(sourceId)) return null
    await this.ensureLayout(sourceId)
    const reading = this.readingWithPdfState(sourceId)
    if (reading && ['idle', 'translating'].includes(reading.translationStatus)) {
      this.scheduleTranslation(sourceId)
    }
    return reading
  }

  async retryTranslation(sourceId: string): Promise<PaperReadingData | null> {
    if (!this.database.hasPaper(sourceId)) return null
    await this.ensureLayout(sourceId)
    this.database.resetFailedPaperBlocks(sourceId)
    this.scheduleTranslation(sourceId)
    return this.readingWithPdfState(sourceId)
  }

  async resumeTranslations(): Promise<void> {
    for (const sourceId of this.database.listPapersNeedingTranslation()) {
      try {
        await this.ensureLayout(sourceId)
        this.scheduleTranslation(sourceId)
      } catch (error) {
        this.database.setPaperTranslationStatus(sourceId, 'failed', errorMessage(error))
      }
    }
  }

  startTranslation(sourceId: string): void {
    if (this.translationJobs.has(sourceId)) return
    const job = this.translate(sourceId).finally(() => this.translationJobs.delete(sourceId))
    this.translationJobs.set(sourceId, job)
    void job.catch(() => undefined)
  }

  private scheduleTranslation(sourceId: string, delay = 500): void {
    if (this.translationJobs.has(sourceId) || this.translationTimers.has(sourceId)) return
    const timer = setTimeout(() => {
      this.translationTimers.delete(sourceId)
      this.startTranslation(sourceId)
    }, delay)
    this.translationTimers.set(sourceId, timer)
  }

  private async translate(sourceId: string): Promise<void> {
    try {
      await this.ensureLayout(sourceId)
    } catch (error) {
      this.database.setPaperTranslationStatus(sourceId, 'failed', errorMessage(error))
      return
    }
    const paper = this.readingWithPdfState(sourceId)
    if (!paper || paper.translationStatus === 'ready') return
    if (!this.ai.isConfigured()) {
      this.database.setPaperTranslationStatus(sourceId, 'waiting-ai', '学术翻译需要 AI，请先在设置中连接 Codex 或配置 API')
      return
    }
    this.database.setPaperTranslationStatus(sourceId, 'translating')
    const pending = paper.blocks.filter((block) => block.status !== 'ready')
    let firstFailure: { index: number; message: string } | null = null
    for (const block of pending) {
      try {
        this.database.setPaperBlockTranslation({ sourceId, index: block.index, status: 'translating', error: null })
        const translations = await this.ai.translateAcademicParagraphs(
          [{ index: block.index, text: block.english, kind: block.kind }]
        )
        const translation = translations[0]
        if (!translation || translation.index !== block.index) throw new Error('AI 没有返回当前论文段落')
        const missingCitation = citationTokens(block.english)
          .find((citation) => !translation.chinese.includes(citation))
        if (missingCitation) {
          throw new Error(`AI 改动了原文引用 ${missingCitation}，已拒绝写入并等待重试`)
        }
        this.database.setPaperBlockTranslation({
          sourceId,
          index: block.index,
          chinese: translation.chinese,
          status: 'ready',
          error: null
        })
      } catch (error) {
        const message = errorMessage(error)
        this.database.setPaperBlockTranslation({
          sourceId,
          index: block.index,
          status: 'failed',
          error: message
        })
        if (isTranslationProviderUnavailable(error)) {
          this.database.setPaperTranslationStatus(sourceId, 'failed', `翻译已暂停：${message}。请检查 AI 连接或稍后继续，已完成的译文会保留。`)
          return
        }
        firstFailure ??= { index: block.index, message }
      }
    }
    if (firstFailure) {
      this.database.setPaperTranslationStatus(
        sourceId,
        'failed',
        `第 ${firstFailure.index + 1} 段翻译失败：${firstFailure.message}；其余段落已继续处理`
      )
    } else {
      this.database.setPaperTranslationStatus(sourceId, 'ready')
    }
  }

  translatedPdfPath(sourceId: string): string | null {
    const path = join(this.sources.sourceDirectory(sourceId), 'translated.pdf')
    return existsSync(path) ? path : null
  }

  private readingWithPdfState(sourceId: string): PaperReadingData | null {
    const reading = this.database.getPaperReading(sourceId)
    if (!reading) return null
    return { ...reading, translatedPdfReady: Boolean(this.translatedPdfPath(sourceId)) }
  }

  private async ensureLayout(sourceId: string): Promise<void> {
    if (this.database.hasPaperLayout(sourceId)) return
    const existing = this.layoutJobs.get(sourceId)
    if (existing) return existing
    const job = this.sources.preparePaperLayout(sourceId).finally(() => this.layoutJobs.delete(sourceId))
    this.layoutJobs.set(sourceId, job)
    return job
  }

  private async searchOpenAlex(query: string): Promise<PaperSearchResult[]> {
    if (this.openAlexRetryAt > Date.now()) throw new Error('OpenAlex 仍在限流冷却期')
    const baseUrl = process.env.ZHIJI_OPENALEX_BASE_URL || 'https://api.openalex.org'
    const url = new URL('/works', baseUrl)
    url.searchParams.set('search', query)
    url.searchParams.set('per-page', '12')
    url.searchParams.set('select', [
      'id', 'display_name', 'publication_year', 'authorships', 'primary_location',
      'best_oa_location', 'open_access', 'doi', 'abstract_inverted_index', 'cited_by_count'
    ].join(','))
    const response = await this.fetcher(url, {
      headers: { accept: 'application/json', 'user-agent': 'Zhiji/0.1 academic-reader' },
      signal: AbortSignal.timeout(20_000)
    })
    if (!response.ok) {
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('retry-after') ?? 0)
        this.openAlexRetryAt = Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1_000
          : 15 * 60_000)
      }
      throw new Error(`OpenAlex 返回 HTTP ${response.status}`)
    }
    const payload = record(await response.json())
    const results = Array.isArray(payload?.results) ? payload.results : []
    return results.flatMap((raw): PaperSearchResult[] => {
      const work = record(raw)
      const title = stringValue(work?.display_name)
      const providerId = stringValue(work?.id)
      if (!title || !providerId) return []
      const authorships = Array.isArray(work?.authorships) ? work.authorships : []
      const authors = authorships
        .map((value) => stringValue(record(record(value)?.author)?.display_name))
        .filter(Boolean)
      const primary = record(work?.primary_location)
      const best = record(work?.best_oa_location)
      const landingUrl = httpsUrl(primary?.landing_page_url) || httpsUrl(best?.landing_page_url)
      if (!landingUrl) return []
      let pdfUrl = httpsUrl(best?.pdf_url) || httpsUrl(primary?.pdf_url)
      const doi = httpsUrl(work?.doi)
      const arxivId = arxivIdFrom(landingUrl, pdfUrl, doi)
      if (!pdfUrl && arxivId) pdfUrl = `https://arxiv.org/pdf/${arxivId}`
      const venue = stringValue(record(primary?.source)?.display_name) || null
      return [{
        provider: 'openalex',
        providerId,
        title,
        authors,
        year: Number.isInteger(work?.publication_year) ? Number(work?.publication_year) : null,
        venue,
        abstract: abstractFromInvertedIndex(work?.abstract_inverted_index),
        landingUrl,
        pdfUrl,
        doi,
        arxivId,
        citationCount: Number.isFinite(work?.cited_by_count) ? Number(work?.cited_by_count) : 0,
        openAccess: Boolean(record(work?.open_access)?.is_oa || pdfUrl)
      }]
    })
  }

  private async searchArxiv(query: string): Promise<PaperSearchResult[]> {
    try {
      const results = await this.searchArxivAtom(query)
      if (results.length || !/\s/u.test(query)) return results
      // A multi-keyword query need not be an exact title. Keep broad search as a fallback.
      return this.searchArxivWeb(query)
    } catch {
      return this.searchArxivWeb(query)
    }
  }

  private async searchArxivAtom(query: string): Promise<PaperSearchResult[]> {
    const baseUrl = process.env.ZHIJI_ARXIV_BASE_URL || 'https://export.arxiv.org'
    const url = new URL('/api/query', baseUrl)
    const phrase = query.replace(/["“”]/gu, '').replace(/\s+/gu, ' ').trim()
    url.searchParams.set('search_query', phrase.includes(' ') ? `ti:"${phrase}"` : `all:${phrase}`)
    url.searchParams.set('start', '0')
    url.searchParams.set('max_results', '10')
    const response = await this.fetcher(url, {
      headers: { accept: 'application/atom+xml', 'user-agent': 'Zhiji/0.1 academic-reader' },
      signal: AbortSignal.timeout(20_000)
    })
    if (!response.ok) throw new Error(`arXiv 返回 HTTP ${response.status}`)
    const xml = await response.text()
    const document = new JSDOM(xml, { contentType: 'text/xml' }).window.document
    return [...document.querySelectorAll('entry')].flatMap((entry): PaperSearchResult[] => {
      const title = entry.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
      const landingUrl = httpsUrl(entry.querySelector('id')?.textContent)
      if (!title || !landingUrl) return []
      const arxivId = arxivIdFrom(landingUrl)
      if (!arxivId) return []
      const authors = [...entry.querySelectorAll('author > name')]
        .map((author) => author.textContent?.trim() ?? '')
        .filter(Boolean)
      const pdfLink = [...entry.querySelectorAll('link')]
        .find((link) => link.getAttribute('title') === 'pdf' || link.getAttribute('type') === 'application/pdf')
      const published = entry.querySelector('published')?.textContent ?? ''
      const year = Number(published.slice(0, 4))
      return [{
        provider: 'arxiv',
        providerId: `arxiv:${arxivId}`,
        title,
        authors,
        year: Number.isInteger(year) && year > 1900 ? year : null,
        venue: 'arXiv',
        abstract: entry.querySelector('summary')?.textContent?.replace(/\s+/g, ' ').trim() || null,
        landingUrl,
        pdfUrl: httpsUrl(pdfLink?.getAttribute('href')) || `https://arxiv.org/pdf/${arxivId}`,
        doi: null,
        arxivId,
        citationCount: 0,
        openAccess: true
      }]
    })
  }

  private async searchArxivWeb(query: string): Promise<PaperSearchResult[]> {
    const baseUrl = process.env.ZHIJI_ARXIV_WEB_BASE_URL ||
      process.env.ZHIJI_ARXIV_BASE_URL || 'https://arxiv.org'
    const url = new URL('/search/', baseUrl)
    url.searchParams.set('query', query)
    url.searchParams.set('searchtype', 'all')
    url.searchParams.set('abstracts', 'show')
    url.searchParams.set('order', '-announced_date_first')
    url.searchParams.set('size', '25')
    const response = await this.fetcher(url, {
      headers: { accept: 'text/html', 'user-agent': 'Zhiji/0.1 academic-reader' },
      signal: AbortSignal.timeout(20_000)
    })
    if (!response.ok) throw new Error(`arXiv 网页搜索返回 HTTP ${response.status}`)
    const document = new JSDOM(await response.text()).window.document
    return [...document.querySelectorAll('li.arxiv-result')].flatMap((entry): PaperSearchResult[] => {
      const title = entry.querySelector('.title.is-5')?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
      const landingLink = entry.querySelector<HTMLAnchorElement>('.list-title a[href*="/abs/"]')
      const landingUrl = httpsUrl(landingLink?.href)
      const arxivId = arxivIdFrom(landingUrl)
      if (!title || !landingUrl || !arxivId) return []
      const authors = [...entry.querySelectorAll<HTMLAnchorElement>('.authors a')]
        .map((author) => author.textContent?.trim() ?? '')
        .filter(Boolean)
      const pdfLink = entry.querySelector<HTMLAnchorElement>('.list-title a[href*="/pdf/"]')
      const submitted = [...entry.querySelectorAll('p.is-size-7')]
        .map((paragraph) => paragraph.textContent ?? '')
        .find((value) => /Submitted/i.test(value)) ?? ''
      const year = Number(submitted.match(/\b((?:19|20)\d{2})\b/)?.[1] ?? 0)
      const abstract = entry.querySelector('.abstract-full')?.textContent
        ?.replace(/[\u25b3\u25bd]\s*(?:More|Less)\s*$/i, '')
        .replace(/\s+/g, ' ')
        .trim() || null
      return [{
        provider: 'arxiv',
        providerId: `arxiv:${arxivId}`,
        title,
        authors,
        year: year > 1900 ? year : null,
        venue: 'arXiv',
        abstract,
        landingUrl,
        pdfUrl: httpsUrl(pdfLink?.href) || `https://arxiv.org/pdf/${arxivId}`,
        doi: null,
        arxivId,
        citationCount: 0,
        openAccess: true
      }]
    })
  }
}
