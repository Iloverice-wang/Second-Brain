import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ZhijiDatabase } from './database'
import type { KnowledgeCardDraft } from '../shared/types'

describe('ZhijiDatabase', () => {
  let directory: string
  let database: ZhijiDatabase

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'zhiji-db-'))
    database = new ZhijiDatabase(join(directory, 'test.sqlite'))
  })

  afterEach(() => {
    vi.useRealTimers()
    database.close()
    rmSync(directory, { recursive: true, force: true })
  })

  it('commits confirmed drafts, their index and learning record as one unit', () => {
    const { id: sourceId } = database.createSource({ kind: 'text', platform: 'local', title: '复习' })
    const draft: KnowledgeCardDraft = {
      title: '视觉编码器', body: '把图像转换成向量序列。', aliases: ['Vision Encoder'], sourceId,
      relationTitles: [], anchor: null, suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
    }
    const change = { decision: 'create' as const, draft }
    expect(() => database.confirmCards({ sourceId, changes: [change, { ...change, draft: { ...draft, body: '' } }], completeWith: [] })).toThrow()
    expect(database.listCards()).toHaveLength(0)
    expect(database.search('Vision Encoder')).toHaveLength(0)
    expect(() => database.confirmCards({ sourceId, changes: [change], completeWith: ['missing-card'] })).toThrow()
    expect(database.listCards()).toHaveLength(0)
    const [saved] = database.confirmCards({ sourceId, changes: [change], completeWith: [] })
    expect(database.getCard(saved.id)?.learningCount).toBe(1)
    expect(database.search('Vision Encoder')[0].id).toBe(saved.id)
  })

  it('stores one evolving card with sources and explicit learning counts', () => {
    const firstSource = database.createSource({
      kind: 'web',
      platform: 'wechat',
      title: '第一次认识 CUDA Graph',
      url: 'https://example.com/first'
    })
    const secondSource = database.createSource({
      kind: 'pdf',
      platform: 'local',
      title: '推理系统论文',
      originalPath: '/tmp/paper.pdf'
    })
    const draft: KnowledgeCardDraft = {
      title: 'CUDA Graph',
      aliases: [],
      body: 'CUDA Graph 会记录并复用一组 GPU 操作，从而降低重复提交开销。',
      relationTitles: [],
      sourceId: firstSource.id,
      anchor: { quote: 'CUDA Graph 降低 CPU launch overhead' },
      suggestedExistingCardId: null,
      suggestedExistingCardTitle: null,
      confidence: 0.98
    }
    const card = database.saveCardDraft({ decision: 'create', draft })
    database.completeLearning(firstSource.id, [card.id])

    const supplemented = database.saveCardDraft({
      decision: 'supplement',
      cardId: card.id,
      draft: {
        ...draft,
        sourceId: secondSource.id,
        body: `${draft.body}\n\n它也能减少推理服务中的 CPU 调度抖动。`
      }
    })
    database.completeLearning(secondSource.id, [card.id])

    expect(supplemented.sourceCount).toBe(2)
    expect(supplemented.knowledgePath).toEqual(['人工智能', '大模型推理', '推理基础设施'])
    expect(database.getCard(card.id)?.learningCount).toBe(2)
    expect(database.getCard(card.id)?.revisionCount).toBe(2)
    expect(database.suggestExistingCard('CUDA Graph', [])?.id).toBe(card.id)
  })

  it('lets a learner confirm and change a card knowledge address without touching its content', () => {
    const source = database.createSource({ kind: 'text', platform: 'local', title: '随手笔记' })
    const card = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: '尚未分类的想法', aliases: [], body: '正文保持不变。', relationTitles: [], sourceId: source.id,
        anchor: null, suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
      }
    })

    expect(card.knowledgePath).toEqual(['待整理'])
    const moved = database.updateCardKnowledgePath({
      cardId: card.id,
      knowledgePath: ['具身智能', '机器人学习', '感知与控制']
    })

    expect(moved.knowledgePath).toEqual(['具身智能', '机器人学习', '感知与控制'])
    expect(moved.body).toBe('正文保持不变。')
    expect(moved.sourceCount).toBe(1)
  })

  it('stores bilingual matching terms invisibly and merges them when a card is supplemented', () => {
    const source = database.createSource({ kind: 'text', platform: 'local', title: '推测解码笔记' })
    const card = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: 'Speculative Decoding',
        aliases: ['推测解码', '投机解码'],
        body: '使用草稿模型提出候选 token，再由目标模型验证。',
        relationTitles: [],
        sourceId: source.id,
        anchor: null,
        suggestedExistingCardId: null,
        suggestedExistingCardTitle: null,
        confidence: 1
      }
    })
    const supplemented = database.saveCardDraft({
      decision: 'supplement',
      cardId: card.id,
      draft: {
        ...card,
        aliases: ['投机采样', 'Speculative Decoding'],
        body: `${card.body}\n\n也称投机采样。`,
        sourceId: source.id,
        relationTitles: [],
        anchor: null,
        suggestedExistingCardId: card.id,
        suggestedExistingCardTitle: card.title,
        confidence: 1
      }
    })

    expect(supplemented.aliases).toEqual(['推测解码', '投机解码', '投机采样'])
    expect(database.suggestExistingCard('投机采样', [])?.id).toBe(card.id)
  })

  it('never suggests merging concepts merely because their bodies share a broad term', () => {
    const source = database.createSource({ kind: 'text', platform: 'local', title: '推理笔记' })
    const kvCache = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: 'KV Cache', aliases: ['键值缓存'],
        body: 'KV Cache 是 Transformer 自回归解码中的缓存机制。',
        relationTitles: [], sourceId: source.id, anchor: null,
        suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
      }
    })

    expect(database.suggestExistingCard('Vision Transformer（ViT）', ['Vision Transformer', 'ViT'])).toBeNull()
    expect(database.suggestExistingCard('KV Cache', [])?.id).toBe(kvCache.id)
    expect(database.suggestExistingCard('键值缓存', [])?.id).toBe(kvCache.id)
  })

  it('matches harmless typography variants without broadening concept identity', () => {
    const source = database.createSource({ kind: 'text', platform: 'local', title: '视觉模型笔记' })
    const vit = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: 'Vision Transformer', aliases: ['ViT'], body: '把图像表示为 patch token 序列。',
        relationTitles: [], sourceId: source.id, anchor: null,
        suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
      }
    })
    const drafter = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: 'Block-parallel Drafter', aliases: [], body: '一次产生多个草稿 token。',
        relationTitles: [], sourceId: source.id, anchor: null,
        suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
      }
    })

    expect(database.suggestExistingCard('Vision Transformer（ViT）', [])?.id).toBe(vit.id)
    expect(database.suggestExistingCard('Vision Transformer (ViT)', [])?.id).toBe(vit.id)
    expect(database.suggestExistingCard('Block–parallel  Drafter', [])?.id).toBe(drafter.id)
    expect(database.suggestExistingCard('Transformer', [])).toBeNull()
  })

  it('merges正文 only after supplement is confirmed and preserves the existing card title', () => {
    const source = database.createSource({ kind: 'text', platform: 'local', title: '概念笔记' })
    const card = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: 'Vision Transformer', aliases: ['ViT'], body: 'ViT 将图像切分为 patch token。',
        relationTitles: [], sourceId: source.id, anchor: null,
        suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
      }
    })
    const supplemented = database.saveCardDraft({
      decision: 'supplement',
      cardId: card.id,
      draft: {
        title: '视觉 Transformer', aliases: ['Vision Transformer'], body: '全局自注意力用于建模 patch 之间的关系。',
        relationTitles: [], sourceId: source.id, anchor: null,
        suggestedExistingCardId: card.id, suggestedExistingCardTitle: card.title, confidence: 1
      }
    })

    expect(supplemented.title).toBe('Vision Transformer')
    expect(supplemented.body).toContain('ViT 将图像切分为 patch token。')
    expect(supplemented.body).toContain('全局自注意力')
  })

  it('creates relations only to exact cards that already exist', () => {
    const source = database.createSource({ kind: 'text', platform: 'local', title: 'MoE 笔记' })
    const moe = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: 'MoE', aliases: [], body: '混合专家模型。', relationTitles: [], sourceId: source.id,
        anchor: null, suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
      }
    })
    const expertFlow = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: 'Expert Flow', aliases: [], body: '专家流调度。', relationTitles: ['MoE', 'Transformer'], sourceId: source.id,
        anchor: null, suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
      }
    })

    expect(database.getCard(expertFlow.id)?.relations.map((relation) => relation.cardId)).toEqual([moe.id])
    expect(database.getCard(expertFlow.id)?.relationCount).toBe(1)
    database.editRelation({ cardId: moe.id, otherId: expertFlow.id, type: 'uses' })
    database.applyKnowledgeCardRefinement({
      cardId: expertFlow.id, baseRevision: expertFlow.revisionCount, body: 'Expert Flow 调度专家之间的通信。', relationTitles: ['MoE'], confidence: 0.9
    })
    expect(database.getCard(expertFlow.id)?.relationCount).toBe(1)
    expect(database.getCard(expertFlow.id)?.relations).toMatchObject([{ direction: 'incoming', relationType: 'uses' }])
    expect(database.search('合专家')).toContainEqual(expect.objectContaining({ id: moe.id }))
    expect(() => database.editRelation({ cardId: moe.id, otherId: moe.id, type: 'uses' })).toThrow()
    database.editRelation({ cardId: expertFlow.id, otherId: moe.id, type: null })
    expect(database.getCard(moe.id)?.relationCount).toBe(0)
  })

  it('applies an AI refinement without changing learning evidence', () => {
    const source = database.createSource({ kind: 'text', platform: 'local', title: '推理解码笔记' })
    const draftModel = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: '草稿模型', aliases: [], body: '为目标模型提出候选 token。', relationTitles: [], sourceId: source.id,
        anchor: null, suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
      }
    })
    const decoding = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: '推测解码', aliases: [], body: '旧正文。', relationTitles: [], sourceId: source.id,
        anchor: null, suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
      }
    })
    database.completeLearning(source.id, [decoding.id])
    const before = database.getCard(decoding.id)

    const refined = database.applyKnowledgeCardRefinement({
      cardId: decoding.id,
      baseRevision: decoding.revisionCount,
      body: '推测解码先由草稿模型提出候选，再由目标模型并行验证；它用更少的目标模型前向传播换取相同分布的输出。',
      relationTitles: ['草稿模型', '不存在的知识卡'],
      confidence: 0.92
    })

    expect(refined.body).toContain('并行验证')
    expect(refined.revisionCount).toBe((before?.revisionCount ?? 0) + 1)
    expect(refined.sourceCount).toBe(before?.sourceCount)
    expect(refined.learningCount).toBe(before?.learningCount)
    expect(refined.relations.map((relation) => relation.cardId)).toEqual([draftModel.id])
    expect(() => database.applyKnowledgeCardRefinement({
      cardId: decoding.id, baseRevision: decoding.revisionCount, body: '过期草稿', confidence: 1, relationTitles: []
    })).toThrow(/已更新/)
    expect(database.getCard(decoding.id)?.body).toBe(refined.body)
  })

  it('indexes cards and sources for full text search', () => {
    const source = database.createSource({
      kind: 'text',
      platform: 'local',
      title: 'MoE 推理笔记'
    })
    database.updateSource(source.id, {
      status: 'ready',
      content: 'Expert Flow 通过更好的专家流调度提升 MoE 推理效率。'
    })
    const card = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: 'Expert Flow',
        aliases: [],
        body: '一个面向专家并行负载与通信流的推理优化方法。',
        relationTitles: ['MoE'],
        sourceId: source.id,
        anchor: null,
        suggestedExistingCardId: null,
        suggestedExistingCardTitle: null,
        confidence: 0.9
      }
    })

    const results = database.search('专家 推理')
    expect(results.some((result) => result.id === source.id)).toBe(true)
    expect(database.search('Expert Flow').some((result) => result.id === card.id)).toBe(true)
  })

  it('limits related knowledge to the user setting', () => {
    const source = database.createSource({ kind: 'text', platform: 'local', title: 'GPU 笔记' })
    for (const title of ['CUDA Graph', 'CUDA Kernel', 'CUDA Stream', 'CUDA Event']) {
      database.saveCardDraft({
        decision: 'create',
        draft: {
          title,
          aliases: [],
          body: `${title} 的知识正文`,
          relationTitles: [],
          sourceId: source.id,
          anchor: null,
          suggestedExistingCardId: null,
          suggestedExistingCardTitle: null,
          confidence: 1
        }
      })
    }
    database.saveSettings({
      ...database.getSettings(),
      relatedKnowledgeLimit: 2
    })
    const textPath = join(directory, 'gpu.txt')
    writeFileSync(textPath, 'CUDA Graph、CUDA Kernel、CUDA Stream 和 CUDA Event 都与调度有关。', 'utf8')
    database.updateSource(source.id, {
      status: 'ready',
      textPath,
      content: 'CUDA Graph、CUDA Kernel、CUDA Stream 和 CUDA Event 都与调度有关。'
    })
    expect(database.getSourceDetail(source.id)?.relatedCards).toHaveLength(2)
  })

  it('persists and clamps the global interface scale', () => {
    expect(database.getSettings().uiScale).toBe(1)
    expect(database.saveUiScale(1.3)).toBe(1.3)
    expect(database.getSettings().uiScale).toBe(1.3)
    expect(database.saveUiScale(2)).toBe(1.4)
    expect(database.saveUiScale(0.2)).toBe(0.9)
  })

  it('limits reviews across reopens until the next local calendar day', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 10, 4, 22, 55))
    const source = database.createSource({ kind: 'text', platform: 'local', title: '论文笔记' })
    database.saveSettings({ ...database.getSettings(), reviewDailyTarget: 1 })
    const cards = ['编码器', '解码器'].map((title) => database.saveCardDraft({ decision: 'create', draft: {
      sourceId: source.id, title, aliases: [], body: '模型结构', relationTitles: [], anchor: null,
      suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
    } }))
    database.completeLearning(source.id, cards.map((card) => card.id))
    vi.setSystemTime(new Date(2026, 10, 5, 0, 1))
    const [item] = database.getReviewQueue()
    database.submitReview({ cardId: item.card.id, question: item.question, dueAt: item.dueAt, rating: 'forgot', answer: '' })
    database.close()
    database = new ZhijiDatabase(join(directory, 'test.sqlite'))
    expect(database.getDashboard().dueReviews).toHaveLength(0)
    vi.setSystemTime(new Date(2026, 10, 6, 0, 1))
    expect(database.getDashboard().dueReviews).toHaveLength(1)
  })

  it('schedules active review from user ratings', () => {
    const source = database.createSource({
      kind: 'text',
      platform: 'local',
      title: 'MTP'
    })
    const card = database.saveCardDraft({
      decision: 'create',
      draft: {
        title: 'MTP',
        aliases: ['Multi-Token Prediction'],
        body: '一次预测多个未来 token 的训练或推理策略。',
        relationTitles: [],
        sourceId: source.id,
        anchor: null,
        suggestedExistingCardId: null,
        suggestedExistingCardTitle: null,
        confidence: 0.8
      }
    })
    database.completeLearning(source.id, [card.id])

    vi.useFakeTimers()
    expect(database.getReviewQueue()).toHaveLength(0)
    vi.setSystemTime(new Date(Date.now() + 86400000))
    const dueAt = database.getReviewQueue()[0].dueAt
    const reviewed = database.submitReview({
      cardId: card.id,
      dueAt,
      rating: 'remembered',
      answer: '一次预测多个 token。',
      question: '什么是 MTP？'
    })
    expect(reviewed?.card.nextReviewAt).toBeTruthy()
    expect(() => database.submitReview({ cardId: card.id, dueAt, rating: 'forgot', answer: '', question: '' })).toThrow(/已更新/)
    expect(new Date(reviewed?.dueAt ?? 0).getTime()).toBeGreaterThan(Date.now())
    vi.setSystemTime(new Date(reviewed!.dueAt))
    const [next] = database.getReviewQueue()
    expect(next.intervals).toEqual({ forgot: 1, fuzzy: 6, remembered: 10 })
    expect(next.previous).toMatchObject({ rating: 'remembered', answer: '一次预测多个 token。', question: '什么是 MTP？' })
  })

  it('keeps WeChat deliveries in a deduplicated waiting inbox', () => {
    const first = database.addInboxItem({
      messageId: 'wx-100:0',
      url: 'https://mp.weixin.qq.com/s/example',
      platform: 'wechat',
      rawText: '一篇文章 https://mp.weixin.qq.com/s/example'
    })
    const duplicate = database.addInboxItem({
      messageId: 'wx-101:0',
      url: 'https://mp.weixin.qq.com/s/example',
      platform: 'wechat',
      rawText: '重复分享'
    })

    expect(first.inserted).toBe(true)
    expect(duplicate.inserted).toBe(false)
    expect(database.countInbox()).toBe(1)
    expect(database.listInbox()[0]?.rawText).toContain('一篇文章')

    const source = database.createSource({
      kind: 'web',
      platform: 'wechat',
      title: 'mp.weixin.qq.com',
      url: first.item.url
    })
    database.openInboxItem(first.item.id, source.id)
    expect(database.countInbox()).toBe(0)
    expect(database.getInboxItem(first.item.id)?.sourceId).toBe(source.id)
  })
})
