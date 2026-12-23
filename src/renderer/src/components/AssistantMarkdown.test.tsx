import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AssistantMarkdown, normalizeAssistantMarkdown } from './AssistantMarkdown'

describe('assistant mathematical Markdown', () => {
  it('renders the delimiter style returned by Codex as KaTeX', () => {
    const answer = String.raw`公式 (5)：

\[
[\hat q_\tau^v,\hat P_\tau^v]
=E_{\text{mem}}([q_{\text{mem}},P_\tau^v])
\]

其中 \(q_{\text{mem}}\) 是查询 token。`
    const html = renderToStaticMarkup(<AssistantMarkdown>{answer}</AssistantMarkdown>)

    expect(html).toContain('class="katex-display"')
    expect(html).toContain('class="katex"')
    expect(html).toContain('<mover accent="true">')
    expect(html).toContain('mem')
    expect(html).not.toContain('\\[')
  })

  it('does not rewrite literal LaTeX examples inside code spans', () => {
    const input = String.raw`行内公式 \(x_t\)，代码示例是 \`\(x_t\)\`.`
    const normalized = normalizeAssistantMarkdown(input)

    expect(normalized).toContain('$x_t$')
    expect(normalized).toContain(String.raw`\`\(x_t\)\``)
  })
})
