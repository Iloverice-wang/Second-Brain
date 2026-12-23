// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { highlightKnowledgeTerms } from './utils'

describe('highlightKnowledgeTerms', () => {
  it('highlights each knowledge card only once across translated blocks and bilingual terms', () => {
    const seen = new Set<string>()
    const terms = [{
      id: 'speculative-decoding',
      title: 'Speculative Decoding',
      aliases: ['推测解码', '投机解码', '投机采样']
    }]

    const first = highlightKnowledgeTerms('<p>推测解码可以减少目标模型的调用次数。</p>', terms, seen)
    const second = highlightKnowledgeTerms('<p>后文再次讨论 Speculative Decoding 和投机采样。</p>', terms, seen)

    expect(first).toContain('<mark class="knowledge-mark" data-card-id="speculative-decoding">推测解码</mark>')
    expect(second).not.toContain('<mark')
  })

  it('highlights two different cards in the same paragraph once each', () => {
    const html = highlightKnowledgeTerms('<p>DSpark 使用推测解码生成草稿。</p>', [
      { id: 'dspark', title: 'DSpark', aliases: [] },
      { id: 'sd', title: 'Speculative Decoding', aliases: ['推测解码'] }
    ])

    expect(html.match(/<mark/g)).toHaveLength(2)
  })
})
