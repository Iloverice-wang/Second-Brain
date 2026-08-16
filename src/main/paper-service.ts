import { JSDOM } from 'jsdom'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ImportResult, PaperReadingData, PaperSearchResult } from '../shared/types'
import { AiService } from './ai-service'
import { ZhijiDatabase } from './database'
import { SourceService } from './source-service'
import { generateTranslatedPaperPdf } from './paper-pdf'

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
      if (failures.length === searches.length) throw new Error(`论文检索暂时不可用：${errorMessage(failures[0]?.reason)}`)
    }
    for (const paper of papers) this.searchCache.set(paper.providerId, paper)
    return papers
  }

  async importPaper(input: PaperSearchResult): Promise<ImportResult> {
    const paper = this.searchCache.get(input.providerId)
    if (!paper) throw new Error('这条论文结果已经过期，请重新搜索后再下载')
    const existing = this.database.findPaperSource(paper.providerId, paper.arxivId, paper.doi)
    if (existing) return { source: existing, warning: '这篇论文已经在第二大脑中，已直接为你打开' }
    if (!paper.pdfUrl) throw new Error('没有找到这篇论文的开放 PDF，可以改为手动导入本地 PDF')

    const response = await this.fetcher(paper.pdfUrl, {
      headers: {
        accept: 'application/pdf',
        'user-agent': 'Zhiji/0.1 academic-reader (local personal research)'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(90_000)
    })
    if (!response.ok) throw new Error(`开放 PDF 下载失败（HTTP ${response.status}）`)
    const declaredSize = Number(response.headers.get('content-length') ?? 0)
    const maximumSize = 80 * 1024 * 1024
    if (declaredSize > maximumSize) throw new Error('PDF 超过 80 MB，请先下载到本地后再手动导入')
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > maximumSize) throw new Error('PDF 超过 80 MB，请先下载到本地后再手动导入')
    const signature = new TextDecoder('ascii').decode(bytes.slice(0, 5))
    if (signature !== '%PDF-') throw new Error('下载结果不是有效 PDF，可能需要登录或论文未开放获取')

    const result = await this.sources.importPaperPdf(paper, bytes)
    if (result.source.status === 'ready') {
      this.ai.startSourceKnowledgeDrafts(result.source.id)
      this.scheduleTranslation(result.source.id)
    }
    return result
  }

  async getReading(sourceId: string): Promise<PaperReadingData | null> {
    if (!this.database.getPaperReading(sourceId)) return null
    await this.ensureLayout(sourceId)
    const reading = this.readingWithPdfState(sourceId)
    if (reading && (reading.translationStatus !== 'ready' || !reading.translatedPdfReady)) {
      this.scheduleTranslation(sourceId)
    }
    return reading
  }

  async retryTranslation(sourceId: string): Promise<PaperReadingData | null> {
    if (!this.database.getPaperReading(sourceId)) return null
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
    if (!paper || (paper.translationStatus === 'ready' && paper.translatedPdfReady)) return
    if (!this.ai.hasApiKey()) {
      this.database.setPaperTranslationStatus(sourceId, 'waiting-ai', '学术翻译需要 AI，请先在设置中配置 API Key')
      return
    }
    this.database.setPaperTranslationStatus(sourceId, 'translating')
    const pending = this.database.getPaperBlocksNeedingTranslation(sourceId)
    const batches: typeof pending[] = []
    let batch: typeof pending = []
    let characters = 0
    for (const block of pending) {
      if (batch.length && (batch.length >= 3 || characters + block.english.length > 4_200)) {
        batches.push(batch)
        batch = []
        characters = 0
      }
      batch.push(block)
      characters += block.english.length
    }
    if (batch.length) batches.push(batch)

    for (const entries of batches) {
      try {
        for (const block of entries) {
          this.database.setPaperBlockTranslation({ sourceId, index: block.index, status: 'translating', error: null })
        }
        const translations = await this.ai.translateAcademicParagraphs(
          entries.map((block) => ({ index: block.index, text: block.english }))
        )
        for (const translation of translations) {
          const original = entries.find((block) => block.index === translation.index)
          const missingCitation = original && citationTokens(original.english)
            .find((citation) => !translation.chinese.includes(citation))
          if (missingCitation) {
            throw new Error(`AI 改动了原文引用 ${missingCitation}，已拒绝写入并等待重试`)
          }
          this.database.setPaperBlockTranslation({
            sourceId,
            index: translation.index,
            chinese: translation.chinese,
            status: 'ready',
            error: null
          })
        }
      } catch (error) {
        const message = errorMessage(error)
        for (const block of entries) {
          this.database.setPaperBlockTranslation({
            sourceId,
            index: block.index,
            status: 'failed',
            error: message
          })
        }
        this.database.setPaperTranslationStatus(sourceId, 'failed', message)
        return
      }
    }
    try {
      const reading = this.database.getPaperReading(sourceId)
      if (!reading) return
      await generateTranslatedPaperPdf(reading, this.sources.sourceDirectory(sourceId))
      this.database.setPaperTranslationStatus(sourceId, 'ready')
    } catch (error) {
      this.database.setPaperTranslationStatus(sourceId, 'failed', `中文 PDF 生成失败：${errorMessage(error)}`)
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
    if (!response.ok) throw new Error(`OpenAlex 返回 HTTP ${response.status}`)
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
    const baseUrl = process.env.ZHIJI_ARXIV_BASE_URL || 'https://export.arxiv.org'
    const url = new URL('/api/query', baseUrl)
    url.searchParams.set('search_query', `all:${query}`)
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
}
