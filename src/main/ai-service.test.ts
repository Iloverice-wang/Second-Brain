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

import { AiService, ApiKeyStore, canonicalRelationTitles, protectAcademicCitations, repairJsonLatexEscapes, restoreAcademicCitations } from './ai-service'
import { ZhijiDatabase } from './database'
import { findCodexExecutable, LocalCodexRunner } from './codex-provider'
import type { ChatEvent, KnowledgeCardSummary } from '../shared/types'

it('detects nested Mac CLI binaries and skips directories or non-executables', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zhiji-cli-'))
  try {
    const mac = join(dir, 'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS')
    mkdirSync(mac, { recursive: true })
    const cli = join(mac, 'codex')
    writeFileSync(cli, '', { mode: 0o700 })
    const invalid = join(dir, 'invalid')
    if (process.platform !== 'win32') writeFileSync(invalid, '', { mode: 0o600 })
    expect(findCodexExecutable([], [dir, invalid])).toBeUndefined()
    expect(findCodexExecutable([dir], [])).toBe(cli)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it.runIf(process.env.ZHIJI_TEST_LOCAL_CODEX === '1')('checks the installed Codex with a synthetic prompt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zhiji-real-ai-'))
  try {
    expect(findCodexExecutable()).toBeTruthy()
    const answer = await new LocalCodexRunner(dir).run(
      [{ role: 'user', content: '仅将 machine learning 翻译为四个简体汉字，不要输出其他内容' }],
      { model: 'auto', reasoningEffort: 'low', speed: 'standard' }, AbortSignal.timeout(45_000)
    )
    expect(answer).toContain('机器学习')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 50000)

it('restores repeated identical citations without leaving internal placeholders behind', () => {
  const protectedText = protectAcademicCitations('Method [15] extends prior work [15], [26].')
  const aiText = `方法 [15] 扩展了已有工作 ${protectedText.citations[1]?.marker}, ${protectedText.citations[2]?.marker}。`
  const restored = restoreAcademicCitations(aiText, protectedText.citations)
  expect(restored).toBe('方法 [15] 扩展了已有工作 [15], [26]。')
  expect(restored).not.toContain('ZHIJI_CITATION')
})

it('repairs LaTeX backslashes before JSON parsing can turn them into control characters', () => {
  const raw = String.raw`{"translations":[{"index":0,"chinese":"令 \tau、\theta 与 \text{memory} 保持不变。"}]}`
  const parsed = JSON.parse(repairJsonLatexEscapes(raw)) as {
    translations: Array<{ chinese: string }>
  }
  expect(parsed.translations[0]?.chinese).toContain('\\tau')
  expect(parsed.translations[0]?.chinese).toContain('\\theta')
  expect(parsed.translations[0]?.chinese).toContain('\\text')
  expect(parsed.translations[0]?.chinese).not.toContain('\t')
})

it('requires real evidence for generated relations, including short acronyms', () => {
  const cards = [
    { id: 'ar', title: '自回归解码', aliases: ['AR'], learningCount: 1 },
    { id: 'vit', title: 'Vision Transformer', aliases: ['ViT'], learningCount: 1 },
    { id: 'kv', title: 'KV Cache', aliases: ['键值缓存'], learningCount: 1 }
  ] as KnowledgeCardSummary[]

  expect(canonicalRelationTitles(['自回归解码'], cards, null, 'The architecture uses a decoder.')).toEqual([])
  expect(canonicalRelationTitles(['自回归解码'], cards, null, 'AR decoding generates one token at a time.')).toEqual(['自回归解码'])
  expect(canonicalRelationTitles(['Vision Transformer'], cards, null, 'We use a Vision Transformer encoder.')).toEqual(['Vision Transformer'])
  expect(canonicalRelationTitles(['KV Cache'], cards, null, 'This paper introduces a vision encoder.')).toEqual([])
})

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
        response.write(`data: ${JSON.stringify({ id: 'chat-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'CUDA Graph 能减少 kernel launch 固定开销。' }, finish_reason: null }] })}\n\n`)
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
          content = userContent.includes('Vision Transformer')
            ? JSON.stringify({ cards: [
              { title: 'Vision Transformer（ViT）', matchingTerms: ['Vision Transformer', 'ViT'], body: 'Vision Transformer 将图像切分为 patch token，再通过自注意力建模视觉关系。', imageUrl: '', relationTitles: ['KV Cache'], confidence: 0.92 }
            ] })
            : JSON.stringify({ cards: [
              { title: 'CUDA Graph', matchingTerms: ['CUDA 计算图'], body: 'CUDA Graph 记录并复用 GPU 操作图，从而减少重复提交开销。', imageUrl: approvedImageUrl, relationTitles: ['Kernel Launch'], confidence: 0.95 },
              { title: 'Kernel Launch 开销', matchingTerms: ['内核启动开销'], body: 'Kernel Launch 开销是 CPU 向 GPU 逐个提交内核时产生的固定调度成本。', imageUrl: '', relationTitles: ['CUDA Graph'], confidence: 0.9 }
            ] })
        } else if (serialized.includes('候选知识卡')) {
          content = JSON.stringify({ suggestedTitle: 'CUDA Graph：降低推理调度开销', cards: [
            { title: 'CUDA Graph', matchingTerms: ['CUDA 计算图'], body: 'CUDA Graph 会记录并复用 GPU 操作图，降低重复提交开销。', imageUrl: approvedImageUrl, relationTitles: ['Kernel Launch'], sourceQuote: 'CUDA Graph 会记录一组 GPU 操作。', confidence: 0.94 },
            { title: 'Kernel Launch 开销', matchingTerms: ['内核启动开销'], body: '逐个发射 Kernel 会带来固定调度开销。', relationTitles: ['CUDA Graph'], sourceQuote: '降低重复提交开销', confidence: 0.88 }
          ] })
        } else {
          content = JSON.stringify({ title: 'CUDA Graph', matchingTerms: ['CUDA 计算图', 'CUDA Graph'], body: '记录并复用 GPU 操作图，降低重复提交开销。\n\n![外部图片](https://example.com/not-allowed.png)', imageUrl: approvedImageUrl, relationTitles: ['Kernel Launch'], confidence: 0.96 })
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

  it('connects to loopback without reading a cloud key', async () => {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Local model did not start')
    const store = new ApiKeyStore(join(directory, 'secrets.json'))
    const get = vi.spyOn(store, 'get')
    const ai = new AiService(database, store)
    ai.saveSettings({ ...database.getSettings(), provider: 'api', model: 'test-model', baseUrl: `http://127.0.0.1:${address.port}` })
    expect(ai.isConfigured()).toBe(true)
    expect((await ai.testConnection()).ok).toBe(true)
    expect(get).not.toHaveBeenCalled()
    expect(() => ai.saveSettings({ ...database.getSettings(), baseUrl: 'http://localhost.example.org' })).toThrow(/HTTPS/)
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
      provider: 'api',
      codexModel: 'gpt-5.5',
      codexReasoningEffort: 'medium',
      codexSpeed: 'standard',
      baseUrl: `http://localhost:${address.port}`,
      model: 'test-model',
      reviewDailyTarget: 3,
      relatedKnowledgeLimit: 3
    })

    await expect(ai.testConnection()).resolves.toEqual({ ok: true, message: '连接成功，已找到 test-model' })
    const events: ChatEvent[] = []
    await ai.streamChat(
      {
        conversationId: 'conversation-1',
        sourceId: source.id,
        question: '为什么能降低开销？',
        selectedText: 'CUDA Graph 会记录一组 GPU 操作。',
        history: [
          { role: 'user', content: '我们刚才讨论的机制叫什么？' },
          { role: 'assistant', content: '它叫 CUDA Graph。' }
        ]
      },
      (event) => events.push(event)
    )
    expect(events.find((event) => event.type === 'error')).toBeUndefined()
    expect(events.map((event) => event.type)).toEqual(['start', 'chunk', 'done'])
    expect(events.find((event) => event.type === 'chunk')?.content).toContain('CUDA Graph 能减少')
    const chatPayload = JSON.stringify(requests.at(-1))
    expect(chatPayload).toContain('我们刚才讨论的机制叫什么')
    expect(chatPayload).toContain('它叫 CUDA Graph')
    expect(chatPayload).toContain('<knowledge_library_index>')
    expect(chatPayload).not.toContain('回答适合被用户选择一段并保存为知识卡')

    const draft = await ai.createCardDraft({
      sourceId: source.id,
      selectedText: 'CUDA Graph 会记录一组 GPU 操作。',
      question: '它解决什么问题？'
    })
    expect(draft).toMatchObject({ title: 'CUDA Graph', aliases: ['CUDA 计算图'], relationTitles: [], confidence: 0.96 })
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

    database.saveCardDraft({
      decision: 'create',
      draft: {
        title: 'KV Cache', aliases: ['键值缓存'], body: 'KV Cache 是 Transformer 自回归解码中的缓存机制。',
        relationTitles: [], sourceId: source.id, anchor: null,
        suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
      }
    })
    const vitDrafts = await ai.createExplanationKnowledgeDrafts({
      sourceId: source.id,
      explanation: 'Vision Transformer 将图像切成 patch，并通过全局自注意力编码视觉关系。',
      question: 'Vision Transformer 是什么？',
      selectedText: 'We use a Vision Transformer encoder.'
    })
    expect(vitDrafts).toHaveLength(1)
    expect(vitDrafts[0]).toMatchObject({
      title: 'Vision Transformer（ViT）',
      suggestedExistingCardId: null,
      suggestedExistingCardTitle: null,
      relationTitles: []
    })
    expect(vitDrafts[0]?.body).not.toContain('KV Cache')
    expect(JSON.stringify(requests.at(-1))).not.toContain('KV Cache')
    expect(vitDrafts[0]?.anchor).toBeNull()

    const beforeRequests = requests.length
    const [sourceDrafts, repeated] = await Promise.all([
      ai.createSourceKnowledgeDrafts({ sourceId: source.id, limit: 6 }),
      ai.createSourceKnowledgeDrafts({ sourceId: source.id, limit: 6 })
    ])
    expect(repeated).toEqual(sourceDrafts)
    expect(requests.length - beforeRequests).toBe(1)
    expect(sourceDrafts.drafts).toHaveLength(2)
    expect(sourceDrafts).toMatchObject({ status: 'ready', suggestedTitle: 'CUDA Graph：降低推理调度开销' })
    expect(sourceDrafts.drafts[0]).toMatchObject({ title: 'CUDA Graph', sourceId: source.id })
    expect(sourceDrafts.drafts[0].anchor?.quote).toContain('CUDA Graph')
    expect(sourceDrafts.drafts[1].anchor).toBeNull()
    database.saveSourceAnalysis({ ...sourceDrafts, drafts: sourceDrafts.drafts.map((draft) =>
      ({ ...draft, anchor: { quote: '并不存在的引文', prefix: '', suffix: '' } })) })
    expect(ai.getSourceKnowledgeDrafts(source.id).drafts.every((draft) => draft.anchor === null)).toBe(true)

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

    const generated = await ai.createCardDraft({ sourceId: source.id, selectedText: '这是回答整理的内容，未在原文出现' })
    expect(generated.anchor).toBeNull()
    const card = database.saveCardDraft({ decision: 'create', draft: { ...draft, body: '固定形状下可复用操作图' } })
    const second = database.createSource({ kind: 'text', platform: 'local', title: '动态批次实验' })
    database.updateSource(second.id, { status: 'ready', content: 'CUDA Graph 在变化的形状下需要重新捕获。' })
    const saved = database.saveCardDraft({ decision: 'supplement', cardId: card.id, draft: {
      ...draft, sourceId: second.id, anchor: null, body: '变化形状下的限制'
    } })
    await ai.refineKnowledgeCard({ cardId: card.id })
    const refinement = JSON.stringify(requests.at(-1))
    expect(refinement).toContain('确认笔记：固定形状下可复用操作图')
    expect(refinement).toContain('确认笔记：变化形状下的限制')
    expect(refinement).toContain('存在分歧时写明各自的条件')
    expect(database.getCard(card.id)?.body).toBe(saved.body)
  })

  it('routes AI work through the selected Codex model, reasoning and speed', async () => {
    const run = vi.fn(async () => '这是严谨的中文译文。')
    const ai = new AiService(
      database,
      new ApiKeyStore(join(directory, 'unused-secrets.json')),
      undefined,
      { run }
    )
    const current = database.getSettings()
    ai.saveSettings({
      ...current,
      provider: 'codex',
      codexModel: 'gpt-5.5',
      codexReasoningEffort: 'medium',
      codexSpeed: 'standard'
    })

    await expect(ai.translateAcademicText('A rigorous result.')).resolves.toBe('这是严谨的中文译文。')
    expect(run).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ role: 'user', content: 'A rigorous result.' })]),
      { model: 'gpt-5.5', reasoningEffort: 'medium', speed: 'standard' },
      undefined
    )

    run.mockResolvedValueOnce('{"translations":[{"index":2,"chinese":"损失为 \\(L(\\theta)=1.47 \\times x\\)。"}]}')
    await expect(ai.translateAcademicParagraphs([{
      index: 2,
      text: 'The loss is L(theta) = 1.47 times x.'
    }])).resolves.toEqual([{
      index: 2,
      chinese: '损失为 \\(L(\\theta)=1.47 \\times x\\)。'
    }])

    run.mockClear()
    run
      .mockResolvedValueOnce('{"translations":[')
      .mockResolvedValueOnce('{"translations":[')
      .mockResolvedValueOnce('{"translations":[')
      .mockResolvedValueOnce('DEL ZHIJI_CITATION_0000 能更准确地遵循语言指令。')
    await expect(ai.translateAcademicParagraphs([{
      index: 40,
      text: 'DEL (Zarch et al., 2025) follows language commands more accurately.'
    }])).resolves.toEqual([{
      index: 40,
      chinese: 'DEL (Zarch et al., 2025) 能更准确地遵循语言指令。'
    }])
    expect(run).toHaveBeenCalledTimes(4)
    run.mockClear()
    run.mockRejectedValueOnce(new Error('429 Too Many Requests'))
    await expect(ai.translateAcademicParagraphs([{ index: 1, text: 'A sentence.' }])).rejects.toThrow('429')
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('reports the effective Codex model when a chat falls back to the local default', async () => {
    const run = vi.fn(async (_messages, _settings, _signal, onModelResolved) => {
      onModelResolved?.('auto')
      return '这是备用模型回答。'
    })
    const ai = new AiService(database, new ApiKeyStore(join(directory, 'unused-secrets.json')), undefined, { run })
    ai.saveSettings({ ...database.getSettings(), provider: 'codex', codexModel: 'gpt-6.2-sol' })
    const events: ChatEvent[] = []
    await ai.streamChat({ conversationId: 'fallback', sourceId: null, question: '你好', selectedText: null }, event => events.push(event))
    expect(events.at(-1)).toMatchObject({ type: 'done', modelLabel: '本机默认模型（gpt-6.2-sol 不可用）' })
  })

  it('keeps a replacement chat cancellable after the previous request finishes', async () => {
    const pending: Array<{ signal: AbortSignal; finish: (answer: string) => void }> = []
    const run = vi.fn((_messages, _settings, signal: AbortSignal) =>
      new Promise<string>(finish => pending.push({ signal, finish })))
    const ai = new AiService(database, new ApiKeyStore(join(directory, 'unused-secrets.json')), undefined, { run })
    ai.saveSettings({ ...database.getSettings(), provider: 'codex' })
    const request = { conversationId: 'reused-id', sourceId: null, question: '你好', selectedText: null }
    const events: ChatEvent[] = []
    const old = ai.streamChat(request, event => events.push(event))
    const current = ai.streamChat(request, event => events.push(event))
    expect(pending[0].signal.aborted).toBe(true)
    pending[0].finish('已取消的回答')
    await old
    ai.cancelChat(request.conversationId)
    expect(pending[1].signal.aborted).toBe(true)
    pending[1].finish('第二条已取消的回答')
    await current
    expect(events.map(event => event.type)).toEqual(['start', 'start'])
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
      provider: 'api',
      codexModel: 'gpt-5.5',
      codexReasoningEffort: 'medium',
      codexSpeed: 'standard',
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
