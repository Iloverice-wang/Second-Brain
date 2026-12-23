import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { KnowledgeBodyView } from './KnowledgeBodyView'

describe('KnowledgeBodyView', () => {
  it('renders inline and display formulas with KaTeX instead of exposing Markdown syntax', () => {
    const html = renderToStaticMarkup(
      <KnowledgeBodyView body={'损失为 $L=-\\log p(y)$。\n\n$$\nA_t^\\tau=\\tau A_t+(1-\\tau)\\epsilon\n$$'} />
    )

    expect(html).toContain('class="katex"')
    expect(html).toContain('class="katex-display"')
    expect(html).toContain('<math')
    expect(html).not.toContain('$$')
  })

  it('renders a local source image instead of displaying its Markdown address as text', () => {
    const html = renderToStaticMarkup(
      <KnowledgeBodyView body={'![架构图](zhiji-asset://source/source-1/page.png#crop=0,0,100,50,200,200)'} />
    )

    expect(html).toContain('<figure')
    expect(html).toContain('src="zhiji-asset://source/source-1/page.png"')
    expect(html).not.toContain('![架构图]')
  })
})
