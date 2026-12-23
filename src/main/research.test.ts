import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ZhijiDatabase } from './database'
import { reviewPrompt } from './research'
import { evidenceMatcher } from '../shared/knowledge-identity'

describe('research notebook', () => {
  let dir: string, db: ZhijiDatabase, sourceId: string
  const source = (title: string) => {
    const { id } = db.createSource({ kind: 'text', platform: 'local', title })
    db.updateSource(id, { status: 'ready' })
    return id
  }
  const make = (title: string, body = '学习笔记', aliases: string[] = [], cardId?: string) =>
    db.saveCardDraft({ decision: cardId ? 'supplement' : 'create', cardId, draft: {
      title, body, aliases, sourceId, anchor: { quote: body }, suggestedExistingCardId: null,
      suggestedExistingCardTitle: null, confidence: 1, relationTitles: []
    } })
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zhiji-research-'))
    db = new ZhijiDatabase(join(dir, 'local.sqlite'))
    sourceId = source('论文甲')
  })
  afterEach(() => {
    vi.useRealTimers()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  it('preserves separate notes, repeated excerpts and snapshots after source removal', () => {
    const a = make('视觉编码', '原始理解')
    sourceId = source('论文乙')
    make(a.title, '不同分辨率', [], a.id)
    make(a.title, '另一种条件', [], a.id)
    expect(db.cardResearch(a.id).versions).toMatchObject([
      { contribution: '另一种条件', sourceTitle: '论文乙', quote: '另一种条件' },
      { contribution: '不同分辨率', sourceTitle: '论文乙', quote: '不同分辨率' },
      { sourceTitle: '论文甲', body: '原始理解' }
    ])
    db.removeSource(sourceId)
    expect(db.cardResearch(a.id).versions[0]).toMatchObject({ contribution: '另一种条件', sourceId: null, quote: null })
    expect(db.getCard(a.id)?.sourceCount).toBe(1)
  })
  it('migrates old revisions without inventing sources', () => {
    const a = make('旧知识')
    db.close()
    const path = join(dir, 'local.sqlite')
    const legacy = new DatabaseSync(path)
    legacy.exec('DROP TABLE revision_notes; DROP TABLE reading_recency; DROP TABLE relation_notes')
    legacy.close()
    db = new ZhijiDatabase(path)
    expect(db.cardResearch(a.id).versions[0]).toMatchObject({ kind: 'legacy', body: '学习笔记', sourceId: null })
  })
  it.each([
    ['方法乙在方法甲基础上改进。', 'evolves_from', false],
    ['Method B builds on Method A.', 'evolves_from', false],
    ['方法甲是方法乙的前置知识。', 'depends_on', true],
    ['方法甲与方法乙的区别在于感受野。', 'compares', false],
    ['方法甲使用方法乙。', 'uses', false]
  ])('interprets %s without auto-linking', (text, type, flipped) => {
    const a = make('方法甲', text, ['Method A'])
    const b = make('方法乙', '第二种方法', ['Method B'])
    const hint = db.cardResearch(a.id).hints[0]
    const aFirst = text.startsWith('方法甲') && !flipped
    expect(hint).toMatchObject({ type, from: aFirst ? a.id : b.id, to: aFirst ? b.id : a.id, evidence: text, sourceId })
    expect(db.getCard(a.id)?.relations).toHaveLength(0)
    db.editRelation({ cardId: hint.from, otherId: hint.to, type: hint.type, evidence: text, sourceId, expectedEdgeId: null })
    expect(db.getCard(hint.to)?.relations[0]).toMatchObject({ direction: 'incoming', evidence: text })
    expect(db.cardResearch(a.id).hints).toHaveLength(0)
    expect(() => db.editRelation({ cardId: a.id, otherId: b.id, type: 'related', expectedEdgeId: null })).toThrow(/变化/)
  })
  it.each(['ViT 不依赖 KV Cache。', 'ViT uses KV Cache?', 'ViT 和 KV Cache。', 'ViT may use KV Cache.', 'ViT uses KV CacheX.'])('rejects %s', (text) => {
    const a = make('Vision Transformer', text, ['ViT'])
    make('KV Cache')
    expect(db.cardResearch(a.id).hints).toEqual([])
  })
  it('respects aliases, collisions, and explicit links', () => {
    const a = make('投机解码', 'SD uses LM.', ['SD'])
    const b = make('语言模型', '模型', ['LM'])
    expect(db.cardResearch(a.id).hints).toHaveLength(1)
    make('另一概念', '重名', ['LM'])
    expect(db.cardResearch(a.id).hints).toHaveLength(0)
    db.editRelation({ cardId: a.id, otherId: b.id, type: 'compares' })
    expect(db.getCard(a.id)?.relations[0].relationType).toEqual('compares')
  })
  it('finds shortest confirmed paths through cycles and preserves incoming edge direction', () => {
    const a = make('草稿'), b = make('解码'), c = make('验证'), d = make('孤立卡')
    db.editRelation({ cardId: b.id, otherId: a.id, type: 'uses' })
    db.editRelation({ cardId: b.id, otherId: c.id, type: 'depends_on', evidence: '核对依据' })
    expect(db.connectionPath(a.id,c.id)).toMatchObject([
      { id: a.id, via: null }, { id: b.id, via: { type: 'uses', incoming: true } },
      { id: c.id, via: { incoming: false, evidence: '核对依据' } }
    ])
    db.editRelation({ cardId: a.id, otherId: c.id, type: 'compares' })
    expect(db.connectionPath(a.id,c.id)).toHaveLength(2)
    expect(db.connectionPath(a.id,d.id)).toEqual([])
    expect(db.connectionPath(c.id,c.id)).toHaveLength(1)
  })
  it('detects a research focus from distinct readings, not repeated opens or a shared domain alone', () => {
    const a = make('DSpark')
    const b = make('DFlash')
    make('KV Cache')
    db.recordReading(sourceId)
    db.recordReading(sourceId)
    db.completeLearning(sourceId, [a.id])
    expect(db.getDashboard().studySteps.filter(s => s.kind === '研究方向')).toEqual([])
    sourceId = source('另一篇推测解码论文')
    make(a.title, '方法补充', [], a.id)
    db.recordReading(sourceId)
    expect(db.getDashboard().studySteps.find(s => s.kind === '研究方向')).toMatchObject({ cardId: b.id, reason: expect.stringContaining('投机解码') })
    db.completeLearning(sourceId, [b.id])
    expect(db.getDashboard().studySteps.filter(s => s.kind === '研究方向')).toEqual([])
  })
  it('keeps English word boundaries within Chinese paragraphs', () => {
    expect(evidenceMatcher('采用ViT提特征')('ViT')).toBe(true)
    expect(evidenceMatcher('stageViT和ViT2')('ViT')).toBe(false)
  })
  it('asks in the confirmed direction, repeats weak questions and rotates after recall', () => {
    const base = make('基础方案'), next = make('改良方案')
    db.editRelation({ cardId: next.id, otherId: base.id, type: 'evolves_from' })
    const card = db.getCard(next.id)!
    const question = reviewPrompt(card)
    expect(question).toContain('相比原来的「基础方案」')
    expect(reviewPrompt(db.getCard(base.id)!)).toContain('「改良方案」在它的基础上')
    expect(reviewPrompt(card, { question, remembered: false })).toEqual(question)
    expect(reviewPrompt(card, { question, remembered: true })).not.toEqual(question)
  })
  it('uses reading, prerequisites and latest self-rating without changing the schedule', () => {
    vi.useFakeTimers()
    const base = make('基础')
    sourceId = source('论文乙')
    const topic = make('新方法')
    db.editRelation({ cardId: topic.id, otherId: base.id, type: 'depends_on' })
    expect(db.getDashboard().studySteps).toEqual([])
    db.recordReading(sourceId)
    expect(db.getDashboard().studySteps).toMatchObject([{ cardId: topic.id, kind: '近期阅读' }, { cardId: base.id, kind: '前置' }])
    expect(db.getReviewQueue()).toEqual([])
    db.completeLearning(sourceId, [topic.id])
    for (const rating of ['forgot','remembered'] as const) {
      vi.setSystemTime(new Date(db.getCard(topic.id)!.nextReviewAt!))
      const [item] = db.getReviewQueue()
      db.submitReview({ cardId: topic.id, question: item.question, answer: '', dueAt: item.dueAt, rating })
      expect(db.getDashboard().studySteps.some(s => s.kind === '巩固')).toBe(rating === 'forgot')
    }
    vi.setSystemTime(new Date(Date.now() + 31 * 86400000))
    expect(db.getDashboard().studySteps).toEqual([])
  })
})
