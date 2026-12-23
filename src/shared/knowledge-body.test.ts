import { describe, expect, it } from 'vitest'
import {
  formatKnowledgeBody,
  mergeKnowledgeBodies,
  mergeKnowledgeMarkdown,
  normalizeKnowledgeMath,
  parseKnowledgeBody,
  toKnowledgeMarkdown
} from './knowledge-body'
import { knowledgeImageUrl, parseKnowledgeImageUrl } from './knowledge-media'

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

  it('presents legacy cards as ordinary Markdown and keeps new Markdown unchanged', () => {
    const legacy = formatKnowledgeBody({
      gist: 'KV Cache 复用历史键值。',
      mechanism: ['保存历史 token 的 K/V', '只计算新增 token'],
      boundary: '会增加显存占用。'
    })
    expect(toKnowledgeMarkdown(legacy)).toBe('KV Cache 复用历史键值。\n\n1. 保存历史 token 的 K/V\n2. 只计算新增 token\n\n会增加显存占用。')

    const markdown = 'Transformer 使用多头注意力。\n\n![Transformer 架构](zhiji-asset://source/source-1/transformer.png)'
    expect(toKnowledgeMarkdown(markdown)).toBe(markdown)
    expect(mergeKnowledgeMarkdown('已有解释。', '新的补充。')).toBe('已有解释。\n\n新的补充。')
    expect(mergeKnowledgeMarkdown('已有解释。', '已有解释。\n\n新的补充。')).toBe('已有解释。\n\n新的补充。')
  })

  it('round-trips a cropped local paper figure URL', () => {
    const url = knowledgeImageUrl('zhiji-asset://source/source-1/page-4.png', {
      x: 12.5,
      y: 100,
      width: 500,
      height: 240,
      pageWidth: 612,
      pageHeight: 792
    })
    expect(parseKnowledgeImageUrl(url)).toEqual({
      assetUrl: 'zhiji-asset://source/source-1/page-4.png',
      crop: { x: 12.5, y: 100, width: 500, height: 240, pageWidth: 612, pageHeight: 792 }
    })
  })

  it('normalizes legacy academic math delimiters for Markdown rendering', () => {
    expect(normalizeKnowledgeMath('损失为 \\(L=-\\log p(y)\\)。\\[A_t=\\epsilon\\]')).toBe(
      '损失为 $L=-\\log p(y)$。\n\n$$\nA_t=\\epsilon\n$$'
    )
    expect(normalizeKnowledgeMath('交叉熵为：L = -log p(y_true)。')).toBe(
      '交叉熵为：$L = -log p(y_true)$。'
    )
    expect(normalizeKnowledgeMath('说明：this is ordinary English text。')).toBe(
      '说明：this is ordinary English text。'
    )
  })
})
