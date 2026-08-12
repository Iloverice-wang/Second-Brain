import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import OpenAI from 'openai'
import type {
  AiSettings,
  ChatEvent,
  ChatRequest,
  KnowledgeCardDraft,
  SourceAnchor
} from '../shared/types'
import { ZhijiDatabase } from './database'

interface DraftPayload {
  title?: unknown
  aliases?: unknown
  body?: unknown
  relationTitles?: unknown
  confidence?: unknown
}

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, value))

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
    if (!safeStorage.isEncryptionAvailable()) throw new Error('macOS 钥匙串当前不可用')
    const encrypted = safeStorage.encryptString(trimmed)
    writeFileSync(this.path, JSON.stringify({ apiKey: encrypted.toString('base64') }), {
      encoding: 'utf8',
      mode: 0o600
    })
  }
}

export class AiService {
  private controllers = new Map<string, AbortController>()

  constructor(
    private database: ZhijiDatabase,
    private keyStore: ApiKeyStore
  ) {}

  getSettings(): AiSettings {
    return { ...this.database.getSettings(), hasApiKey: this.keyStore.has() }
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

  async createCardDraft(input: {
    sourceId: string
    selectedText: string
    question?: string
  }): Promise<KnowledgeCardDraft> {
    const source = this.database.getSource(input.sourceId)
    if (!source) throw new Error('当前信息源不存在')
    const selectedText = input.selectedText.trim()
    if (!selectedText) throw new Error('请先选择一段值得保存的讲解')
    const anchor = this.anchorForText(source.id, selectedText)

    if (!this.keyStore.has()) return this.fallbackDraft(input.sourceId, selectedText, anchor)

    const completion = await this.client().chat.completions.create({
      model: this.getSettings().model,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `把用户选择的讲解整理为一张中文知识卡草稿。只输出 JSON：
{
  "title": "唯一、具体的知识点名称",
  "aliases": ["英文全称或常见别名"],
  "body": "Markdown 正文，包含定义、机制、为什么重要和必要边界；不要写用户个人理解",
  "relationTitles": ["正文中直接相关的其他知识点名称"],
  "confidence": 0到1之间的数字
}
不要虚构来源或知识。正文保持凝练，可独立阅读。`
        },
        {
          role: 'user',
          content: `来源：${source.title}\n用户问题：${input.question ?? '未记录'}\n选择内容：\n${selectedText}`
        }
      ]
    })
    const payload = this.parseDraft(completion.choices[0]?.message?.content ?? '{}')
    const title = typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : '未命名知识点'
    const aliases = Array.isArray(payload.aliases)
      ? payload.aliases.filter((alias): alias is string => typeof alias === 'string').map((alias) => alias.trim()).filter(Boolean)
      : []
    const existing = this.database.suggestExistingCard(title, aliases)
    return {
      title,
      aliases: [...new Set(aliases)].slice(0, 8),
      body: typeof payload.body === 'string' && payload.body.trim() ? payload.body.trim() : selectedText,
      relationTitles: Array.isArray(payload.relationTitles)
        ? payload.relationTitles
            .filter((relation): relation is string => typeof relation === 'string')
            .map((relation) => relation.trim())
            .filter(Boolean)
            .slice(0, 12)
        : [],
      sourceId: input.sourceId,
      anchor,
      suggestedExistingCardId: existing?.id ?? null,
      suggestedExistingCardTitle: existing?.title ?? null,
      confidence: clamp(Number(payload.confidence ?? 0.75), 0, 1)
    }
  }

  private client(): OpenAI {
    const key = this.keyStore.get()
    if (!key) throw new Error('尚未配置 API Key，请先在设置中连接 DeepSeek 或其他兼容服务')
    return new OpenAI({ apiKey: key, baseURL: this.getSettings().baseUrl })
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
      body: selectedText,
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
