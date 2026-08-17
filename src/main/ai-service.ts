import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { JSDOM } from 'jsdom'
import OpenAI from 'openai'
import type {
  AiSettings,
  ChatEvent,
  ChatRequest,
  KnowledgeCardDraft,
  KnowledgeCardSummary,
  SourceAnchor,
  SourceDetail,
  SourceKnowledgeDrafts
} from '../shared/types'
import { formatKnowledgeBody, toKnowledgeMarkdown } from '../shared/knowledge-body'
import { knowledgeImageUrl } from '../shared/knowledge-media'
import { ZhijiDatabase } from './database'
import { OcrService } from './ocr'

interface DraftPayload {
  title?: unknown
  gist?: unknown
  mechanism?: unknown
  boundary?: unknown
  body?: unknown
  imageUrl?: unknown
  relationTitles?: unknown
  confidence?: unknown
}

interface SourceDraftPayload {
  cards?: unknown
  suggestedTitle?: unknown
}

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, value))

interface KnowledgeImageCandidate {
  label: string
  url: string
}

const sanitizeKnowledgeMarkdown = (body: string, imageCandidates: KnowledgeImageCandidate[]): string => {
  const allowed = new Set(imageCandidates.map((candidate) => candidate.url))
  return body.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g, (markdown, _alt, url) =>
    allowed.has(url) ? markdown : ''
  ).replace(/\n{3,}/g, '\n\n').trim()
}

const knowledgeBodyFromPayload = (
  payload: Record<string, unknown>,
  fallback: string,
  imageCandidates: KnowledgeImageCandidate[] = []
): string => {
  const markdownBody = typeof payload.body === 'string' && payload.body.trim() ? payload.body.trim() : ''
  const requestedImageUrl = typeof payload.imageUrl === 'string' ? payload.imageUrl.trim() : ''
  const selectedImage = requestedImageUrl
    ? imageCandidates.find((candidate) => candidate.url === requestedImageUrl)
    : undefined
  if (markdownBody) {
    const sanitized = sanitizeKnowledgeMarkdown(toKnowledgeMarkdown(markdownBody), imageCandidates)
    if (!selectedImage || sanitized.includes(selectedImage.url)) return sanitized
    return `${sanitized}\n\n![${selectedImage.label.slice(0, 120)}](${selectedImage.url})`
  }
  const gist = typeof payload.gist === 'string' ? payload.gist.trim() : ''
  const mechanism = Array.isArray(payload.mechanism)
    ? payload.mechanism
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 4)
    : []
  const boundary = typeof payload.boundary === 'string' ? payload.boundary.trim() : ''
  if (gist || mechanism.length || boundary) {
    return toKnowledgeMarkdown(formatKnowledgeBody({ gist: gist || fallback, mechanism, boundary }))
  }
  const legacyBody = fallback
  if (!legacyBody.trim()) return ''
  return toKnowledgeMarkdown(legacyBody)
}

const paperPageTexts = (content: string): Map<number, string> => {
  const pages = new Map<number, string>()
  for (const match of content.matchAll(/\[Page\s+(\d+)\]\s*\n([\s\S]*?)(?=\n\s*\n\[Page\s+\d+\]|$)/g)) {
    pages.set(Number(match[1]), match[2]?.trim() ?? '')
  }
  return pages
}

const paperVisualLabels = (pageText: string): string[] => pageText
  .split(/\n+/)
  .map((line) => line.replace(/\s+/g, ' ').trim())
  .filter((line) => /^(?:figure|fig\.|table|algorithm)\s*\d+[.:]?\s+/i.test(line))
  .map((line) => line.slice(0, 220))

const canonicalRelationTitles = (
  value: unknown,
  existingCards: KnowledgeCardSummary[],
  excludedCardId?: string | null
): string[] => {
  if (!Array.isArray(value)) return []
  const byTitle = new Map(
    existingCards
      .filter((card) => card.id !== excludedCardId)
      .map((card) => [card.title.trim().toLocaleLowerCase(), card.title] as const)
  )
  return [...new Set(value.flatMap((item) => {
    if (typeof item !== 'string') return []
    const canonical = byTitle.get(item.trim().toLocaleLowerCase())
    return canonical ? [canonical] : []
  }))].slice(0, 8)
}

const academicCitationPattern = /\[(?:\d+[a-z]?(?:\s*[,;–—-]\s*\d+[a-z]?)+|\d+[a-z]?)\]|\((?:[^()]|\([^()]*\)){0,90}\b(?:19|20)\d{2}[a-z]?(?:[^()]|\([^()]*\)){0,40}\)|https?:\/\/\S+|doi:\s*\S+/giu

interface ProtectedAcademicText {
  text: string
  citations: Array<{ marker: string; original: string }>
}

const protectAcademicCitations = (value: string): ProtectedAcademicText => {
  const citations: ProtectedAcademicText['citations'] = []
  const text = value.replace(academicCitationPattern, (original) => {
    const marker = `ZHIJI_CITATION_${String(citations.length).padStart(4, '0')}`
    citations.push({ marker, original })
    return marker
  })
  return { text, citations }
}

const restoreAcademicCitations = (
  value: string,
  citations: ProtectedAcademicText['citations']
): string => {
  let restored = value
  for (const citation of citations) {
    if (restored.includes(citation.original)) continue
    const flexibleMarker = citation.marker
      .split('_')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\s_-]*')
    const markerPattern = new RegExp(flexibleMarker, 'giu')
    if (!markerPattern.test(restored)) {
      throw new Error(`AI 没有保留引用占位符 ${citation.marker}`)
    }
    restored = restored.replace(markerPattern, citation.original)
  }
  return restored
}

export class ApiKeyStore {
  private readonly path: string

  constructor(path = join(app.getPath('userData'), 'secrets.json')) {
    this.path = path
  }

  has(): boolean {
    return Boolean(process.env.ZHIJI_AI_API_KEY || existsSync(this.path))
  }

  get(): string | null {
    if (process.env.ZHIJI_AI_API_KEY) return process.env.ZHIJI_AI_API_KEY
    if (!existsSync(this.path) || !safeStorage.isEncryptionAvailable()) return null
    try {
      const payload = JSON.parse(readFileSync(this.path, 'utf8')) as { apiKey?: string }
      if (!payload.apiKey) return null
      return safeStorage.decryptString(Buffer.from(payload.apiKey, 'base64'))
    } catch {
      return null
    }
  }

  set(apiKey: string): void {
    const trimmed = apiKey.trim()
    if (!trimmed) return
    if (this.get() === trimmed) return
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('macOS 钥匙串暂时不可用，已有 API Key 未被修改。请解锁“登录”钥匙串后再更换 Key')
    }
    const encrypted = safeStorage.encryptString(trimmed)
    writeFileSync(this.path, JSON.stringify({ apiKey: encrypted.toString('base64') }), {
      encoding: 'utf8',
      mode: 0o600
    })
  }
}

export class AiService {
  private controllers = new Map<string, AbortController>()
  private analysisJobs = new Map<string, Promise<SourceKnowledgeDrafts>>()
  private imageTextCache = new Map<string, Promise<string>>()

  constructor(
    private database: ZhijiDatabase,
    private keyStore: ApiKeyStore,
    private ocr?: OcrService
  ) {}

  getSettings(): AiSettings {
    return { ...this.database.getSettings(), hasApiKey: this.keyStore.has() }
  }

  hasApiKey(): boolean {
    return this.keyStore.has()
  }

  private localAssetPath(source: SourceDetail, url: string): string | null {
    const prefix = `zhiji-asset://source/${source.id}/`
    if (!url.startsWith(prefix)) return null
    const root = source.archivedHtmlPath ? dirname(source.archivedHtmlPath) : source.originalPath ? dirname(source.originalPath) : null
    if (!root) return null
    const relativePath = decodeURIComponent(url.slice(prefix.length))
    if (!relativePath || relativePath.split('/').includes('..')) return null
    const path = join(root, relativePath)
    return existsSync(path) ? path : null
  }

  private imageText(path: string | null): Promise<string> {
    if (!path || !this.ocr?.available()) return Promise.resolve('')
    const cached = this.imageTextCache.get(path)
    if (cached) return cached
    const pending = this.ocr.recognize(path)
      .then((result) => result.text.replace(/\s+/g, ' ').trim().slice(0, 1_200))
      .catch(() => '')
    this.imageTextCache.set(path, pending)
    return pending
  }

  private async legacyXiaohongshuImages(source: SourceDetail): Promise<KnowledgeImageCandidate[]> {
    if (!source.originalPath || !existsSync(source.originalPath)) return []
    try {
      const raw = readFileSync(source.originalPath, 'utf8')
      const looksLikeXiaohongshu = source.platform === 'xiaohongshu' ||
        source.url?.includes('xiaohongshu.com') ||
        raw.includes('og:xhs:') ||
        /["']imageList["']\s*:/.test(raw)
      if (!looksLikeXiaohongshu) return []
      const dom = new JSDOM(raw, { url: source.url ?? 'https://www.xiaohongshu.com/' })
      const metas = Array.from(dom.window.document.querySelectorAll('meta[property="og:image"]')) as unknown as Array<{
        getAttribute: (name: string) => string | null
      }>
      const remoteUrls = metas
        .map((meta) => meta.getAttribute('content')?.trim() ?? '')
        .filter(Boolean)
      const originalFiles = join(dirname(source.originalPath), 'original_files')
      const candidates: KnowledgeImageCandidate[] = []
      for (const [index, remoteUrl] of [...new Set(remoteUrls)].slice(0, 12).entries()) {
        let filename = ''
        try {
          filename = basename(new URL(remoteUrl).pathname)
        } catch {
          continue
        }
        const localPath = join(originalFiles, filename)
        if (!filename || !existsSync(localPath)) continue
        const imageText = await this.imageText(localPath)
        const label = imageText || `小红书原图 ${index + 1}`
        candidates.push({
          label: label.slice(0, 1_200),
          url: `zhiji-asset://source/${source.id}/original_files/${encodeURIComponent(filename)}`
        })
      }
      return candidates
    } catch {
      return []
    }
  }

  private async knowledgeImageCandidates(source: SourceDetail): Promise<KnowledgeImageCandidate[]> {
    const candidates: KnowledgeImageCandidate[] = []
    const seen = new Set<string>()
    if (source.html) {
      const dom = new JSDOM(`<main>${source.html}</main>`)
      const images = Array.from(dom.window.document.querySelectorAll('img')) as unknown as Array<{
        getAttribute: (name: string) => string | null
        closest: (selector: string) => {
          querySelector: (selector: string) => { textContent: string | null } | null
          getAttribute: (name: string) => string | null
        } | null
      }>
      for (const [index, image] of images.entries()) {
        const url = image.getAttribute('src')?.trim() ?? ''
        if (!url.startsWith(`zhiji-asset://source/${source.id}/`) || seen.has(url)) continue
        const figure = image.closest('figure')
        const visibleLabel = figure?.querySelector('figcaption')?.textContent?.trim() ||
          image.getAttribute('alt')?.trim() || image.getAttribute('title')?.trim() || `来源图片 ${index + 1}`
        const embeddedText = figure?.getAttribute?.('data-image-text')?.trim() ?? ''
        const recognizedText = embeddedText || await this.imageText(this.localAssetPath(source, url))
        const label = [visibleLabel, recognizedText].filter(Boolean).join('；')
        seen.add(url)
        candidates.push({ label: label.slice(0, 1_200), url })
      }
    }

    if (candidates.length === 0) {
      for (const candidate of await this.legacyXiaohongshuImages(source)) {
        if (seen.has(candidate.url)) continue
        seen.add(candidate.url)
        candidates.push(candidate)
      }
    }

    if (source.platform === 'paper') {
      const reading = this.database.getPaperReading(source.id)
      const pageTexts = paperPageTexts(source.content)
      for (const page of reading?.pages ?? []) {
        const labels = paperVisualLabels(pageTexts.get(page.pageNumber) ?? '')
        if (!labels.length) continue
        const top = page.height * 0.065
        const bottom = page.height * 0.93
        const intervals = (reading?.blocks ?? [])
          .filter((block) => block.pageNumber === page.pageNumber)
          .map((block) => ({ start: Math.max(top, block.y - 5), end: Math.min(bottom, block.y + block.height + 5) }))
          .filter((entry) => entry.end > entry.start)
          .sort((left, right) => left.start - right.start)
        const merged: Array<{ start: number; end: number }> = []
        for (const interval of intervals) {
          const previous = merged.at(-1)
          if (previous && interval.start <= previous.end + 5) previous.end = Math.max(previous.end, interval.end)
          else merged.push({ ...interval })
        }
        const gaps: Array<{ start: number; end: number; score: number }> = []
        let cursor = top
        for (const interval of merged) {
          if (interval.start - cursor >= page.height * 0.075) {
            gaps.push({ start: cursor, end: interval.start, score: interval.start - cursor })
          }
          cursor = Math.max(cursor, interval.end)
        }
        if (bottom - cursor >= page.height * 0.075) gaps.push({ start: cursor, end: bottom, score: bottom - cursor })
        const selected = gaps
          .sort((left, right) => right.score - left.score)
          .slice(0, labels.length)
          .sort((left, right) => left.start - right.start)
        const asset = page.imageAsset.split('/').map(encodeURIComponent).join('/')
        const assetUrl = `zhiji-asset://source/${source.id}/${asset}`
        selected.forEach((gap, index) => {
          const url = knowledgeImageUrl(assetUrl, {
            x: page.width * 0.045,
            y: Math.max(0, gap.start - 8),
            width: page.width * 0.91,
            height: Math.min(page.height - gap.start, gap.end - gap.start + 16),
            pageWidth: page.width,
            pageHeight: page.height
          })
          if (seen.has(url)) return
          seen.add(url)
          candidates.push({ label: labels[index] ?? `原论文第 ${page.pageNumber} 页图表`, url })
        })
      }
    }
    return candidates.slice(0, 16)
  }

  saveSettings(input: {
    baseUrl: string
    model: string
    apiKey?: string
    reviewDailyTarget: number
    relatedKnowledgeLimit: number
  }): AiSettings {
    const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
    if (!/^https:\/\//i.test(baseUrl) && !/^http:\/\/localhost(?::\d+)?/i.test(baseUrl)) {
      throw new Error('AI 接口地址必须使用 HTTPS；本机 localhost 服务可以使用 HTTP')
    }
    if (!input.model.trim()) throw new Error('请填写模型名称')
    if (input.apiKey?.trim()) this.keyStore.set(input.apiKey)
    this.database.saveSettings({
      baseUrl,
      model: input.model.trim(),
      reviewDailyTarget: input.reviewDailyTarget,
      relatedKnowledgeLimit: input.relatedKnowledgeLimit
    })
    return this.getSettings()
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      const client = this.client()
      const models = await client.models.list()
      const configured = this.getSettings().model
      const available = models.data.some((model) => model.id === configured)
      return {
        ok: true,
        message: available ? `连接成功，已找到 ${configured}` : `连接成功；当前模型列表中未看到 ${configured}`
      }
    } catch (error) {
      return { ok: false, message: this.errorMessage(error) }
    }
  }

  async streamChat(request: ChatRequest, emit: (event: ChatEvent) => void): Promise<void> {
    const controller = new AbortController()
    this.controllers.get(request.conversationId)?.abort()
    this.controllers.set(request.conversationId, controller)
    emit({ conversationId: request.conversationId, type: 'start' })

    try {
      const source = request.sourceId ? this.database.getSource(request.sourceId) : null
      const chunks = request.sourceId
        ? this.database.getRelevantSourceChunks(request.sourceId, request.question, 5)
        : []
      const cards = this.database.getRelevantCards(
        `${request.question} ${request.selectedText ?? ''}`,
        6
      )
      const sourceContext = chunks.length
        ? chunks.map((chunk, index) => `[当前来源片段 ${index + 1}]\n${chunk}`).join('\n\n')
        : '[当前来源] 暂无可提取正文。'
      const memoryContext = cards.length
        ? cards
            .map(
              (card) =>
                `[已有记忆: ${card.title}]\n${card.body}\n来源数：${card.sourceCount}，学习次数：${card.learningCount}`
            )
            .join('\n\n')
        : '[已有记忆] 没有检索到相关知识卡。'

      const stream = await this.client().chat.completions.create(
        {
          model: this.getSettings().model,
          stream: true,
          messages: [
            {
              role: 'system',
              content: `你是“知迹”里的陪读助手。用户自己阅读，你只在被问到时解释，不替用户做整篇总结。

回答规则：
1. 优先依据当前来源回答，并在对应段落开头标记【当前来源】。
2. 使用已有知识卡建立联系时标记【已有记忆：知识点名】，明确为什么相关。
3. 超出提供材料、来自通用知识的内容必须标记【模型补充】。
4. 不确定时直说，不编造来源、论文结论或具体数字。
5. 使用清楚的中文；英文术语首次出现时保留英文原词。
6. 回答适合被用户选择一段并保存为知识卡，避免空话。

当前信息源：${source?.title ?? '未选择'}

${sourceContext}

${memoryContext}`
            },
            {
              role: 'user',
              content: request.selectedText
                ? `我选中了下面这段内容：\n\n${request.selectedText}\n\n我的问题：${request.question}`
                : request.question
            }
          ]
        },
        { signal: controller.signal }
      )

      for await (const chunk of stream) {
        if (controller.signal.aborted) break
        const content = chunk.choices[0]?.delta?.content
        if (content) emit({ conversationId: request.conversationId, type: 'chunk', content })
      }
      if (!controller.signal.aborted) emit({ conversationId: request.conversationId, type: 'done' })
    } catch (error) {
      if (!controller.signal.aborted) {
        emit({ conversationId: request.conversationId, type: 'error', message: this.errorMessage(error) })
      }
    } finally {
      this.controllers.delete(request.conversationId)
    }
  }

  cancelChat(conversationId: string): void {
    this.controllers.get(conversationId)?.abort()
    this.controllers.delete(conversationId)
  }

  async translateAcademicText(text: string): Promise<string> {
    const input = text.trim()
    if (!input) return ''
    const completion = await this.client().chat.completions.create({
      model: this.getSettings().model,
      messages: [
        {
          role: 'system',
          content: `你是严谨的英文学术论文译者。把给定论文原文完整翻译为简体中文，只输出译文。

翻译要求：
1. 不总结、不省略、不扩写，不改变作者结论的强弱和限定条件。
2. 首次出现的关键术语使用“中文（English）”，后续可使用一致的中文译名；模型名、算法名和缩写保留原文。
3. 数学公式、变量、代码、引用编号、图表编号、章节编号和专有名词保持准确。
4. 保留原文的分段与标题层级；不要添加译者说明、Markdown 围栏或额外开场白。
5. 原文存在提取噪声时，只做最小限度的断行修复；不猜测缺失内容。`
        },
        { role: 'user', content: input }
      ]
    })
    const translated = completion.choices[0]?.message?.content?.trim()
    if (!translated) throw new Error('AI 没有返回论文译文')
    return translated
  }

  async translateAcademicParagraphs(
    paragraphs: Array<{ index: number; text: string }>
  ): Promise<Array<{ index: number; chinese: string }>> {
    if (!paragraphs.length) return []
    const protectedByIndex = new Map(
      paragraphs.map((paragraph) => [paragraph.index, protectAcademicCitations(paragraph.text)])
    )
    const protectedParagraphs = paragraphs.map((paragraph) => ({
      index: paragraph.index,
      text: protectedByIndex.get(paragraph.index)?.text ?? paragraph.text
    }))
    const messages = [
      {
        role: 'system' as const,
        content: `你是计算机科学与人工智能领域的专业学术译者。输入是从英文学术论文中精确筛选出的“正文段落”，标题、作者、章节标题、图表、公式、脚注和参考文献不会交给你。请逐段翻译为准确、自然、严谨的简体中文。

必须遵守：
1. 不总结、不省略、不扩写，不改变论断强弱、条件、因果关系或实验结论。
2. 使用学术界通行的专业术语并在所有段落中保持术语一致；模型名、算法名、数据集名、缩写、变量、公式、代码和单位保留原文。
3. 文中引用必须逐字保留，包括方括号编号、作者—年份引用、URL、DOI、图表编号和章节编号；不得翻译作者名或改变引用顺序。
4. ZHIJI_CITATION_0000 这类大写占位符代表由程序保护的原文引用，必须原样保留，不得翻译、删除、改写或调序。
5. 不添加“译文”“注”等说明，不添加 Markdown，不重复英文原文。
6. 每个输入 index 必须恰好返回一次，不能合并或拆分段落。

只输出以下 JSON：
{"translations":[{"index":0,"chinese":"对应的中文正文"}]}`
      },
      { role: 'user' as const, content: JSON.stringify({ paragraphs: protectedParagraphs }) }
    ]
    let lastError: Error = new Error('AI 返回的论文译文格式不正确')
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const completion = await this.client().chat.completions.create({
          model: this.getSettings().model,
          response_format: { type: 'json_object' },
          messages
        })
        const content = completion.choices[0]?.message?.content?.trim()
        if (!content) throw new Error('AI 没有返回论文译文')
        const withoutFence = content
          .replace(/^\s*```(?:json)?\s*/iu, '')
          .replace(/\s*```\s*$/u, '')
          .trim()
        const firstBrace = withoutFence.indexOf('{')
        const lastBrace = withoutFence.lastIndexOf('}')
        const candidates = [withoutFence]
        if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(withoutFence.slice(firstBrace, lastBrace + 1))
        let payload: { translations?: unknown } | null = null
        for (const candidate of [...new Set(candidates)]) {
          try {
            payload = JSON.parse(candidate) as { translations?: unknown }
            break
          } catch {
            // Try the next normalized representation before asking the model again.
          }
        }
        if (!payload && paragraphs.length === 1 && !withoutFence.startsWith('{') && !withoutFence.startsWith('[')) {
          payload = { translations: [{ index: paragraphs[0].index, chinese: withoutFence }] }
        }
        if (!payload) throw new Error('AI 返回的论文译文格式不正确')
        if (!Array.isArray(payload.translations)) throw new Error('AI 返回的论文译文缺少段落列表')
        const translations = payload.translations.flatMap((value): Array<{ index: number; chinese: string }> => {
          if (!value || typeof value !== 'object') return []
          const entry = value as { index?: unknown; chinese?: unknown }
          if (!Number.isInteger(entry.index) || typeof entry.chinese !== 'string' || !entry.chinese.trim()) return []
          const index = Number(entry.index)
          const protectedParagraph = protectedByIndex.get(index)
          const chinese = protectedParagraph
            ? restoreAcademicCitations(entry.chinese.trim(), protectedParagraph.citations)
            : entry.chinese.trim()
          return [{ index, chinese }]
        })
        const expected = new Set(paragraphs.map((paragraph) => paragraph.index))
        if (translations.length !== expected.size || translations.some((entry) => !expected.has(entry.index))) {
          throw new Error('AI 没有完整返回所有论文段落')
        }
        return translations
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
      }
    }
    throw new Error(`${lastError.message}，已自动重试 3 次`)
  }

  async createCardDraft(input: {
    sourceId: string
    selectedText: string
    question?: string
  }): Promise<KnowledgeCardDraft> {
    const source = this.database.getSourceDetail(input.sourceId)
    if (!source) throw new Error('当前信息源不存在')
    const selectedText = input.selectedText.trim()
    if (!selectedText) throw new Error('请先选择一段值得保存的讲解')
    const anchor = this.anchorForText(source.id, selectedText)

    if (!this.keyStore.has()) return this.fallbackDraft(input.sourceId, selectedText, anchor)

    const existingCards = this.database.listCards(200)
    const imageCandidates = await this.knowledgeImageCandidates(source)

    const completion = await this.client().chat.completions.create({
      model: this.getSettings().model,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `把用户选择的讲解整理为一张中文知识卡草稿。只输出 JSON：
{
  "title": "唯一、具体的知识点名称",
  "body": "可独立阅读的 Markdown 知识正文",
  "imageUrl": "最匹配的候选图片完整 url；不需要图片时为空字符串",
  "relationTitles": ["只能逐字选择已有知识卡的标题"],
  "confidence": 0到1之间的数字
}
不要虚构来源或知识。body 应根据概念本身选择最自然的表达：简单概念用一到数段文字即可；只有确有结构时才使用标题、列表、表格或公式。不要套用固定模板。若知识点是论文提出的具名模型、方法或系统，并且候选中存在它的架构图、模块图或执行流程图，imageUrl 必须选择最匹配的一张；KV Cache 等没有专属来源图的通用概念保持为空。图片 URL 必须逐字来自候选列表，正文中无需重复写图片 Markdown，系统会按 imageUrl 插入。relationTitles 只能从用户消息给出的已有知识卡标题中选择；没有直接关联就返回空数组。`
        },
        {
          role: 'user',
          content: `来源：${source.title}
用户问题：${input.question ?? '未记录'}
已有知识卡（关系只能从 title 中选择）：
${JSON.stringify(existingCards.map((card) => ({ title: card.title, summary: card.summary })))}
可用的本地来源图片（按需选用，不能改写 url）：
${JSON.stringify(imageCandidates)}
选择内容：
${selectedText}`
        }
      ]
    })
    const payload = this.parseDraft(completion.choices[0]?.message?.content ?? '{}')
    const title = typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : '未命名知识点'
    const existing = this.database.suggestExistingCard(title, [])
    return {
      title,
      aliases: [],
      body: knowledgeBodyFromPayload(payload as Record<string, unknown>, selectedText, imageCandidates),
      relationTitles: canonicalRelationTitles(payload.relationTitles, existingCards, existing?.id),
      sourceId: input.sourceId,
      anchor,
      suggestedExistingCardId: existing?.id ?? null,
      suggestedExistingCardTitle: existing?.title ?? null,
      confidence: clamp(Number(payload.confidence ?? 0.75), 0, 1)
    }
  }

  async createExplanationKnowledgeDrafts(input: {
    sourceId: string
    explanation: string
    question?: string
    selectedText?: string | null
    limit?: number
  }): Promise<KnowledgeCardDraft[]> {
    const source = this.database.getSourceDetail(input.sourceId)
    if (!source) throw new Error('当前信息源不存在')
    const explanation = input.explanation.trim()
    if (!explanation) throw new Error('请先选择一段值得整理的讲解')
    if (!this.keyStore.has()) throw new Error('提取知识点需要 AI，请先在设置中配置 API Key')
    const limit = Math.round(clamp(Number(input.limit ?? 4), 1, 6))
    const existingCards = this.database.listCards(120)
    const imageCandidates = await this.knowledgeImageCandidates(source)
    const completion = await this.client().chat.completions.create({
      model: this.getSettings().model,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `你是“知迹”的讲解知识点提取器。用户保存的是一段 AI 讲解，这段讲解可能回答了一个具体问题，它本身不是知识卡。请从中识别可长期复用的独立知识点，再为每个知识点分别生成候选卡。

只输出 JSON：
{
  "cards": [
    {
      "title": "唯一、稳定、具体的知识点名称",
      "body": "只解释这一个知识点的 Markdown 正文",
      "imageUrl": "最匹配的候选图片 url，不需要时为空字符串",
      "relationTitles": ["只能逐字选择已有知识卡的标题"],
      "confidence": 0到1之间的数字
    }
  ]
}

必须遵守：
1. 最多输出 ${limit} 张，宁缺毋滥；如果讲解中没有独立、可复用的知识点，cards 返回空数组。
2. 一张卡只解释一个知识点。不要把整个问题、整段问答或“这里为什么”当成知识点。
3. title 必须是术语、方法、机制、系统或稳定概念的名称，不能是句子、问题或文章小标题。
4. body 必须能脱离本次对话独立阅读，开头直接定义该知识点，随后解释其机制、作用或必要边界。
5. 可以用最多一句话说明引出该概念的上下文，但不要保留“你问到”“这段”“上文”“AI 认为”等对话痕迹。
6. 讲解中同时出现两个必须分开理解的概念时，拆成两张；同一概念的定义、机制和例子应留在同一张。
7. 不得补写讲解和当前来源无法支持的结论。
8. body 使用自然、准确的 Markdown，简单概念不必强行套标题或列表。
9. 具名论文方法或系统如果有对应架构图，imageUrl 选最匹配的本地候选图；通用概念没有专属图时留空。
10. relationTitles 只能从已有知识卡标题中选择，不得创造关系卡。`
        },
        {
          role: 'user',
          content: `当前来源：${source.title}
用户选中的原文：${input.selectedText?.trim() || '无'}
用户问题：${input.question?.trim() || '无'}

已有知识卡（用于统一命名和识别重复）：
${JSON.stringify(existingCards)}

可用的本地来源图片（按需选用，不能改写 url）：
${JSON.stringify(imageCandidates)}

待拆分的 AI 讲解：
${explanation.slice(0, 18_000)}`
        }
      ]
    })
    const payload = this.parseSourceDrafts(completion.choices[0]?.message?.content ?? '{}')
    const rawCards = Array.isArray(payload.cards) ? payload.cards : []
    const seenTitles = new Set<string>()
    return rawCards.flatMap((value): KnowledgeCardDraft[] => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return []
      const card = value as Record<string, unknown>
      const title = typeof card.title === 'string' ? card.title.trim().slice(0, 100) : ''
      const body = knowledgeBodyFromPayload(card, '', imageCandidates)
      const canonicalTitle = title.toLocaleLowerCase()
      if (!title || !body || seenTitles.has(canonicalTitle)) return []
      seenTitles.add(canonicalTitle)
      const existing = this.database.suggestExistingCard(title, [])
      return [{
        title,
        aliases: [],
        body,
        relationTitles: canonicalRelationTitles(card.relationTitles, existingCards, existing?.id),
        sourceId: source.id,
        anchor: this.anchorForText(source.id, input.selectedText?.trim() || title),
        suggestedExistingCardId: existing?.id ?? null,
        suggestedExistingCardTitle: existing?.title ?? null,
        confidence: clamp(Number(card.confidence ?? 0.75), 0, 1)
      }]
    }).slice(0, limit)
  }

  async createSourceKnowledgeDrafts(input: {
    sourceId: string
    limit?: number
  }): Promise<SourceKnowledgeDrafts> {
    return this.refreshSourceKnowledgeDrafts(input)
  }

  async refreshSourceKnowledgeDrafts(input: {
    sourceId: string
    limit?: number
    interaction?: { question: string; answer: string; selectedText?: string | null }
  }): Promise<SourceKnowledgeDrafts> {
    const previousJob = this.analysisJobs.get(input.sourceId)
    const job = (previousJob ? previousJob.catch(() => this.database.getSourceAnalysis(input.sourceId)) : Promise.resolve())
      .then(() => this.generateSourceKnowledgeDrafts(input))
    this.analysisJobs.set(input.sourceId, job)
    try {
      return await job
    } catch (error) {
      const current = this.database.getSourceAnalysis(input.sourceId)
      this.database.saveSourceAnalysis({
        ...current,
        sourceId: input.sourceId,
        status: 'failed',
        error: this.errorMessage(error),
        updatedAt: new Date().toISOString()
      })
      throw error
    } finally {
      if (this.analysisJobs.get(input.sourceId) === job) this.analysisJobs.delete(input.sourceId)
    }
  }

  private async generateSourceKnowledgeDrafts(input: {
    sourceId: string
    limit?: number
    interaction?: { question: string; answer: string; selectedText?: string | null }
  }): Promise<SourceKnowledgeDrafts> {
    const source = this.database.getSourceDetail(input.sourceId)
    if (!source) throw new Error('当前信息源不存在')
    if (source.status !== 'ready' || !source.content.trim()) {
      throw new Error('请先保存离线版，再让 AI 整理整篇知识点')
    }
    if (!this.keyStore.has()) {
      return this.database.saveSourceAnalysis({
        ...this.database.getSourceAnalysis(source.id),
        sourceId: source.id,
        status: 'waiting-ai',
        error: '整理整篇知识点需要 AI，请先在设置中配置 API Key',
        updatedAt: new Date().toISOString()
      })
    }

    const limit = Math.round(clamp(Number(input.limit ?? 6), 3, 10))
    const previous = this.database.getSourceAnalysis(source.id)
    this.database.saveSourceAnalysis({
      ...previous,
      sourceId: source.id,
      status: 'analyzing',
      error: null,
      updatedAt: new Date().toISOString()
    })
    const existingCards = this.database.listCards(120)
    const imageCandidates = await this.knowledgeImageCandidates(source)
    const sourceContent = source.content.slice(0, 60_000)
    const previousDrafts = previous.drafts.map((draft) => ({
      ...draft,
      body: draft.body.slice(0, 4_000)
    }))
    const completion = await this.client().chat.completions.create({
      model: this.getSettings().model,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `你是“知迹”的知识整理助手。用户已经完整读过一篇来源，现在需要你提出候选知识卡，由用户最终确认。

只输出 JSON：
{
  "suggestedTitle": "适合知识库检索的中文内容标题",
  "cards": [
    {
      "title": "唯一、具体、可长期复用的原子知识点名称",
      "body": "可独立阅读的 Markdown 知识正文",
      "imageUrl": "最匹配的候选图片完整 url；不需要图片时为空字符串",
      "relationTitles": ["只能逐字选择已有知识卡的标题"],
      "sourceQuote": "能在原文中逐字找到、最能支撑这张卡的短摘录",
      "confidence": 0到1之间的数字
    }
  ]
}

整理规则：
1. 最多输出 ${limit} 张，宁缺毋滥；不要把文章摘要、作者观点清单或章节标题当成知识卡。
2. 一张卡只讲一个可以在未来其他来源中再次出现的知识点。
3. 只使用来源明确支持的内容；来源没说的结论不要补写。
4. 名称优先使用稳定术语，如 P-EAGLE、并行草稿生成，而不是“本文介绍的方法”。
5. sourceQuote 必须来自原文，控制在 15 到 180 字；不要改写。
6. 如果候选与已有卡相同，title 优先沿用已有卡名称；系统会在下一步建议合并。
7. 对纯图片或视频来源，只依据已保存的文案、字幕和 OCR 文本整理。
8. body 使用自然、准确的 Markdown。简单概念用一到数段文字即可；只有内容确有结构时才使用标题、列表、表格或公式，不要给所有卡套同一种模板。
9. 若知识点是论文提出的具名模型、方法或系统，并且候选中存在它的架构图、模块图或执行流程图，imageUrl 必须选择最匹配的一张；KV Cache 等没有专属来源图的通用概念保持为空。图片 URL 必须逐字来自候选列表，正文中无需重复写图片 Markdown，系统会按 imageUrl 插入。
10. relationTitles 只能从“已有知识卡”的 title 中逐字选择；没有直接关联就返回空数组，绝不能创造不存在的卡。
11. suggestedTitle 用于知识库检索：原题若已准确、具体就原样保留；只有域名、平台后缀、夸张口语或无法说明主题时才改写。不要在末尾添加“小红书”“微信公众号”“抖音”。`
        },
        {
          role: 'user',
          content: `来源标题：${source.title}
来源平台：${source.platform}

已有知识卡（用于统一命名和识别重复）：
${JSON.stringify(existingCards)}

可用的本地来源图片（按需选用，不能改写 url）：
${JSON.stringify(imageCandidates)}

此前已生成的本篇候选（更新时尽量保留稳定名称）：
${JSON.stringify(previousDrafts)}

${input.interaction ? `本次阅读互动（把有价值的新理解合并进相关候选，不要仅因提问就强行新建卡）：\n选中文字：${input.interaction.selectedText ?? '无'}\n问题：${input.interaction.question}\nAI 讲解：${input.interaction.answer}` : '这是首次后台整理。'}

已归档全文：
${sourceContent}`
        }
      ]
    })

    const payload = this.parseSourceDrafts(completion.choices[0]?.message?.content ?? '{}')
    const rawCards = Array.isArray(payload.cards) ? payload.cards : []
    const seenTitles = new Set<string>()
    const drafts = rawCards.flatMap((value): KnowledgeCardDraft[] => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return []
      const card = value as Record<string, unknown>
      const title = typeof card.title === 'string' ? card.title.trim().slice(0, 100) : ''
      const body = knowledgeBodyFromPayload(card, '', imageCandidates)
      if (!title || !body || seenTitles.has(title.toLocaleLowerCase())) return []
      seenTitles.add(title.toLocaleLowerCase())
      const quoteInput = typeof card.sourceQuote === 'string' ? card.sourceQuote.trim() : ''
      const anchor = this.anchorForText(source.id, quoteInput || title)
      const existing = this.database.suggestExistingCard(title, [])
      return [{
        title,
        aliases: [],
        body,
        relationTitles: canonicalRelationTitles(card.relationTitles, existingCards, existing?.id),
        sourceId: source.id,
        anchor,
        suggestedExistingCardId: existing?.id ?? null,
        suggestedExistingCardTitle: existing?.title ?? null,
        confidence: clamp(Number(card.confidence ?? 0.75), 0, 1)
      }]
    }).slice(0, limit)

    const suggestedTitle = this.normalizeSuggestedTitle(payload.suggestedTitle, source.title)
    const result = this.database.saveSourceAnalysis({
      sourceId: source.id,
      suggestedTitle,
      status: 'ready',
      error: null,
      updatedAt: new Date().toISOString(),
      drafts
    })
    if (source.platform !== 'paper' && suggestedTitle && suggestedTitle !== source.title) {
      this.database.updateSource(source.id, { title: suggestedTitle, content: source.content })
    }
    return result
  }

  getSourceKnowledgeDrafts(sourceId: string): SourceKnowledgeDrafts {
    return this.database.getSourceAnalysis(sourceId)
  }

  startSourceKnowledgeDrafts(sourceId: string, limit = 6): void {
    const source = this.database.getSourceDetail(sourceId)
    if (!source || source.status !== 'ready' || !source.content.trim()) return
    const current = this.database.getSourceAnalysis(sourceId)
    if (current.status === 'analyzing' || current.status === 'ready' || this.analysisJobs.has(sourceId)) return
    void this.refreshSourceKnowledgeDrafts({ sourceId, limit }).catch(() => undefined)
  }

  resumeSourceKnowledgeDrafts(): void {
    for (const source of this.database.listSources(200)) {
      const analysis = this.database.getSourceAnalysis(source.id)
      if (source.status === 'ready' && ['idle', 'waiting-ai', 'failed'].includes(analysis.status)) {
        this.startSourceKnowledgeDrafts(source.id)
      }
    }
  }

  private client(): OpenAI {
    const key = this.keyStore.get()
    if (!key) throw new Error('尚未配置 API Key，请先在设置中连接 DeepSeek 或其他兼容服务')
    return new OpenAI({
      apiKey: key,
      baseURL: this.configuredBaseUrl(),
      timeout: 90_000,
      maxRetries: 1
    })
  }

  private configuredBaseUrl(): string {
    return process.env.NODE_ENV === 'test' && process.env.ZHIJI_AI_BASE_URL
      ? process.env.ZHIJI_AI_BASE_URL
      : this.getSettings().baseUrl
  }

  private normalizeSuggestedTitle(value: unknown, originalTitle: string): string | null {
    if (typeof value !== 'string') return null
    const cleaned = value
      .replace(/\s*[-|_]\s*(小红书|微信公众号|微信公众平台|抖音).*$/i, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100)
    if (!cleaned || /^(mp\.weixin\.qq\.com|v\.douyin\.com|www\.xiaohongshu\.com)$/i.test(cleaned)) return null
    return cleaned === originalTitle ? originalTitle : cleaned
  }

  private anchorForText(sourceId: string, selectedText: string): SourceAnchor {
    const detail = this.database.getSourceDetail(sourceId)
    const content = detail?.content ?? ''
    const firstLine = selectedText.replace(/\s+/g, ' ').trim().slice(0, 500)
    const index = content.indexOf(firstLine)
    if (index < 0) return { quote: firstLine }
    return {
      quote: firstLine,
      prefix: content.slice(Math.max(0, index - 80), index),
      suffix: content.slice(index + firstLine.length, index + firstLine.length + 80)
    }
  }

  private fallbackDraft(sourceId: string, selectedText: string, anchor: SourceAnchor): KnowledgeCardDraft {
    const firstLine = selectedText.split('\n').find((line) => line.trim())?.trim() ?? '未命名知识点'
    const title = firstLine.replace(/^#+\s*/, '').replace(/[。.!！：:].*$/u, '').slice(0, 60)
    const existing = this.database.suggestExistingCard(title, [])
    return {
      title,
      aliases: [],
      body: toKnowledgeMarkdown(selectedText),
      relationTitles: [],
      sourceId,
      anchor,
      suggestedExistingCardId: existing?.id ?? null,
      suggestedExistingCardTitle: existing?.title ?? null,
      confidence: 0.4
    }
  }

  private parseDraft(content: string): DraftPayload {
    const normalized = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    try {
      return JSON.parse(normalized) as DraftPayload
    } catch {
      const match = normalized.match(/\{[\s\S]*\}/)
      if (!match) return {}
      try {
        return JSON.parse(match[0]) as DraftPayload
      } catch {
        return {}
      }
    }
  }

  private parseSourceDrafts(content: string): SourceDraftPayload {
    return this.parseDraft(content) as SourceDraftPayload
  }

  private errorMessage(error: unknown): string {
    if (error instanceof OpenAI.APIError) {
      if (error.status === 401) return 'API Key 无效，请检查设置'
      if (error.status === 402) return 'API 账户余额不足'
      if (error.status === 429) return '请求过于频繁，请稍后再试'
      return `AI 接口错误（${error.status ?? '未知状态'}）：${error.message}`
    }
    return error instanceof Error ? error.message : String(error)
  }
}
