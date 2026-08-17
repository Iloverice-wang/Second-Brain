import { createServer, type Server } from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8')
  }
}))

import { AiService, ApiKeyStore } from './ai-service'
import { ZhijiDatabase } from './database'
import type { ChatEvent } from '../shared/types'

describe('AiService OpenAI-compatible integration', () => {
  let directory: string
  let database: ZhijiDatabase
  let server: Server
  let approvedImageUrl: string
  let invalidTranslationResponses: number
  const requests: Array<Record<string, unknown>> = []

  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'zhiji-ai-'))
    database = new ZhijiDatabase(join(directory, 'test.sqlite'))
    approvedImageUrl = ''
    invalidTranslationResponses = 0
    requests.length = 0
    server = createServer(async (request, response) => {
      if (request.method === 'GET' && request.url === '/models') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ object: 'list', data: [{ id: 'test-model', object: 'model', created: 0, owned_by: 'local' }] }))
        return
      }
      if (request.method !== 'POST' || request.url !== '/chat/completions') {
        response.writeHead(404).end()
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
      requests.push(body)
      if (body.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(`data: ${JSON.stringify({ id: 'chat-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: '【当前来源】CUDA Graph 能减少 kernel launch 固定开销。' }, finish_reason: null }] })}\n\n`)
        response.end('data: [DONE]\n\n')
      } else {
        const serialized = JSON.stringify(body)
        const messages = Array.isArray(body.messages) ? body.messages as Array<{ role?: string; content?: string }> : []
        const systemContent = messages.find((message) => message.role === 'system')?.content ?? ''
        const userContent = messages.find((message) => message.role === 'user')?.content ?? ''
        let content: string
        if (systemContent.includes('专业学术译者')) {
          if (invalidTranslationResponses > 0) {
            invalidTranslationResponses -= 1
            content = '{"translations":['
          } else {
            const payload = JSON.parse(userContent) as { paragraphs: Array<{ index: number; text: string }> }
            content = JSON.stringify({
              translations: payload.paragraphs.map((paragraph) => ({
                index: paragraph.index,
                chinese: `DEL ${paragraph.text.match(/ZHIJI_CITATION_\d+/g)?.join(' 与 ') ?? ''} 提出了动态退出策略。`
              }))
            })
          }
        } else if (systemContent.includes('讲解知识点提取器')) {
          content = JSON.stringify({ cards: [
            { title: 'CUDA Graph', body: 'CUDA Graph 记录并复用 GPU 操作图，从而减少重复提交开销。', imageUrl: approvedImageUrl, relationTitles: ['Kernel Launch'], confidence: 0.95 },
            { title: 'Kernel Launch 开销', body: 'Kernel Launch 开销是 CPU 向 GPU 逐个提交内核时产生的固定调度成本。', imageUrl: '', relationTitles: ['CUDA Graph'], confidence: 0.9 }
          ] })
        } else if (serialized.includes('候选知识卡')) {
          content = JSON.stringify({ suggestedTitle: 'CUDA Graph：降低推理调度开销', cards: [
            { title: 'CUDA Graph', body: 'CUDA Graph 会记录并复用 GPU 操作图，降低重复提交开销。', imageUrl: approvedImageUrl, relationTitles: ['Kernel Launch'], sourceQuote: 'CUDA Graph 会记录一组 GPU 操作。', confidence: 0.94 },
            { title: 'Kernel Launch 开销', body: '逐个发射 Kernel 会带来固定调度开销。', relationTitles: ['CUDA Graph'], sourceQuote: '降低重复提交开销', confidence: 0.88 }
          ] })
        } else {
          content = JSON.stringify({ title: 'CUDA Graph', body: '记录并复用 GPU 操作图，降低重复提交开销。\n\n![外部图片](https://example.com/not-allowed.png)', imageUrl: approvedImageUrl, relationTitles: ['Kernel Launch'], confidence: 0.96 })
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({
          id: 'chat-2',
          object: 'chat.completion',
          created: 0,
          model: 'test-model',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }]
        }))
      }
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  })

  afterEach(async () => {
    database.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(directory, { recursive: true, force: true })
  })

  it('streams contextual answers and creates a structured card draft', async () => {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Mock AI server did not start')
    const source = database.createSource({ kind: 'text', platform: 'local', title: '推理调度文章' })
    const sourceDirectory = join(directory, 'sources', source.id)
    mkdirSync(sourceDirectory, { recursive: true })
    const textPath = join(sourceDirectory, 'article.txt')
    const articlePath = join(sourceDirectory, 'article.html')
    writeFileSync(textPath, 'CUDA Graph 会记录一组 GPU 操作。', 'utf8')
    approvedImageUrl = `zhiji-asset://source/${source.id}/cuda-graph.png`
    writeFileSync(articlePath, `<p>CUDA Graph 会记录一组 GPU 操作。</p><figure><img src="${approvedImageUrl}" alt="CUDA Graph 流程"><figcaption>CUDA Graph 流程</figcaption></figure>`, 'utf8')
    database.updateSource(source.id, { status: 'ready', textPath, archivedHtmlPath: articlePath, content: 'CUDA Graph 会记录一组 GPU 操作。' })
    const keyStore = new ApiKeyStore(join(directory, 'secrets.json'))
    keyStore.set('test-key')
    const ai = new AiService(database, keyStore)
    ai.saveSettings({
      baseUrl: `http://localhost:${address.port}`,
      model: 'test-model',
      reviewDailyTarget: 3,
      relatedKnowledgeLimit: 3
    })

    await expect(ai.testConnection()).resolves.toEqual({ ok: true, message: '连接成功，已找到 test-model' })
    const events: ChatEvent[] = []
    await ai.streamChat(
      { conversationId: 'conversation-1', sourceId: source.id, question: '为什么能降低开销？', selectedText: 'CUDA Graph 会记录一组 GPU 操作。' },
      (event) => events.push(event)
    )
    expect(events.map((event) => event.type)).toEqual(['start', 'chunk', 'done'])
    expect(events.find((event) => event.type === 'chunk')?.content).toContain('【当前来源】')

    const draft = await ai.createCardDraft({
      sourceId: source.id,
      selectedText: 'CUDA Graph 会记录一组 GPU 操作。',
      question: '它解决什么问题？'
    })
    expect(draft).toMatchObject({ title: 'CUDA Graph', aliases: [], relationTitles: [], confidence: 0.96 })
    expect(draft.body).toContain('记录并复用 GPU 操作图')
    expect(draft.body).toContain(approvedImageUrl)
    expect(draft.body).not.toContain('not-allowed.png')
    expect(draft.anchor?.quote).toContain('CUDA Graph')
    expect(JSON.stringify(requests)).toContain('推理调度文章')

    const explanationDrafts = await ai.createExplanationKnowledgeDrafts({
      sourceId: source.id,
      explanation: '这里没看懂。CUDA Graph 可以减少 Kernel Launch 开销，两者是不同概念。',
      question: '这里没看懂',
      selectedText: 'CUDA Graph 会记录一组 GPU 操作。'
    })
    expect(explanationDrafts.map((entry) => entry.title)).toEqual(['CUDA Graph', 'Kernel Launch 开销'])
    expect(explanationDrafts[0]?.body).toContain('记录并复用 GPU 操作图')
    expect(explanationDrafts[1]?.body).toContain('固定调度成本')
    expect(explanationDrafts.every((entry) => !entry.body.includes('这里没看懂'))).toBe(true)

    const sourceDrafts = await ai.createSourceKnowledgeDrafts({ sourceId: source.id, limit: 6 })
    expect(sourceDrafts.drafts).toHaveLength(2)
    expect(sourceDrafts).toMatchObject({ status: 'ready', suggestedTitle: 'CUDA Graph：降低推理调度开销' })
    expect(sourceDrafts.drafts[0]).toMatchObject({ title: 'CUDA Graph', sourceId: source.id })
    expect(sourceDrafts.drafts[0].anchor?.quote).toContain('CUDA Graph')

    invalidTranslationResponses = 1
    const translationRequestsBefore = requests.length
    const translation = await ai.translateAcademicParagraphs([{
      index: 6,
      text: 'DEL (Zarch et al., 2025) improves decoding over prior work [12].'
    }])
    expect(translation).toEqual([{
      index: 6,
      chinese: 'DEL (Zarch et al., 2025) 与 [12] 提出了动态退出策略。'
    }])
    const translationRequest = requests.at(-1)
    expect(JSON.stringify(translationRequest)).not.toContain('(Zarch et al., 2025)')
    expect(JSON.stringify(translationRequest)).toContain('ZHIJI_CITATION_0000')
    expect(requests.length - translationRequestsBefore).toBe(2)
  })

  it('recovers architecture images from legacy Xiaohongshu sources stored as web pages', async () => {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Mock AI server did not start')
    const source = database.createSource({
      kind: 'web',
      platform: 'web',
      title: 'DSpark 论文方法',
      url: 'https://www.xiaohongshu.com/explore/dspark'
    })
    const sourceDirectory = join(directory, 'sources', source.id)
    const originalFiles = join(sourceDirectory, 'original_files')
    mkdirSync(originalFiles, { recursive: true })
    const textPath = join(sourceDirectory, 'article.txt')
    const articlePath = join(sourceDirectory, 'article.html')
    const originalPath = join(sourceDirectory, 'original.html')
    const filename = 'dspark-architecture'
    writeFileSync(textPath, 'DSpark 使用并行块与顺序块。', 'utf8')
    writeFileSync(articlePath, '<p>DSpark 使用并行块与顺序块。</p>', 'utf8')
    writeFileSync(originalPath, `<meta property="og:image" content="https://sns-webpic-qc.xhscdn.com/${filename}">`, 'utf8')
    writeFileSync(join(originalFiles, filename), 'fake image', 'utf8')
    approvedImageUrl = `zhiji-asset://source/${source.id}/original_files/${filename}`
    database.updateSource(source.id, {
      status: 'ready',
      textPath,
      archivedHtmlPath: articlePath,
      originalPath,
      content: 'DSpark 使用并行块与顺序块。'
    })
    const keyStore = new ApiKeyStore(join(directory, 'legacy-secrets.json'))
    keyStore.set('test-key')
    const recognize = vi.fn(async () => ({
      text: 'DSpark Hardware-Aware Prefix Scheduler Parallel Block Sequential Block',
      lines: []
    }))
    const ai = new AiService(database, keyStore, { available: () => true, recognize } as never)
    ai.saveSettings({
      baseUrl: `http://localhost:${address.port}`,
      model: 'test-model',
      reviewDailyTarget: 3,
      relatedKnowledgeLimit: 3
    })

    const draft = await ai.createCardDraft({ sourceId: source.id, selectedText: 'DSpark' })

    expect(draft.body).toContain(approvedImageUrl)
    expect(recognize).toHaveBeenCalledWith(join(originalFiles, filename))
    expect(JSON.stringify(requests.at(-1))).toContain('Hardware-Aware Prefix Scheduler')
  })
})
