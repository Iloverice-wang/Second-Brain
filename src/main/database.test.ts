import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
    database.close()
    rmSync(directory, { recursive: true, force: true })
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
    expect(database.getCard(card.id)?.learningCount).toBe(2)
    expect(database.getCard(card.id)?.revisionCount).toBe(2)
    expect(database.suggestExistingCard('CUDA Graph', [])?.id).toBe(card.id)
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

    const reviewed = database.submitReview({
      cardId: card.id,
      rating: 'remembered',
      answer: '一次预测多个 token。',
      question: '什么是 MTP？'
    })
    expect(reviewed?.card.nextReviewAt).toBeTruthy()
    expect(new Date(reviewed?.dueAt ?? 0).getTime()).toBeGreaterThan(Date.now())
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
