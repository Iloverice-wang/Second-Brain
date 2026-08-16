import { describe, expect, it } from 'vitest'
import { formatKnowledgeBody, mergeKnowledgeBodies, parseKnowledgeBody } from './knowledge-body'

describe('knowledge body format', () => {
  it('round-trips the three memory layers', () => {
    const body = formatKnowledgeBody({
      gist: 'KV Cache 复用已经计算过的注意力键值。',
      mechanism: ['保存历史 token 的 K/V', '新 token 只计算新增部分'],
      boundary: '它减少重复计算，但会占用显存。'
    })

    expect(parseKnowledgeBody(body)).toMatchObject({
      gist: 'KV Cache 复用已经计算过的注意力键值。',
      mechanism: ['保存历史 token 的 K/V', '新 token 只计算新增部分'],
      boundary: '它减少重复计算，但会占用显存。',
      structured: true
    })
  })

  it('merges supplements without restoring a long free-form body', () => {
    const existing = formatKnowledgeBody({ gist: '旧核心。', mechanism: ['旧步骤'], boundary: '旧边界。' })
    const incoming = formatKnowledgeBody({ gist: '新核心。', mechanism: ['新步骤'], boundary: '新边界。' })
    const merged = parseKnowledgeBody(mergeKnowledgeBodies(existing, incoming))

    expect(merged.gist).toBe('新核心。')
    expect(merged.mechanism).toContain('旧步骤')
    expect(merged.mechanism).toContain('新步骤')
    expect(merged.boundary).toContain('旧边界。')
    expect(merged.boundary).toContain('新边界。')
  })
})
