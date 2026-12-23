import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'

const protectedCodePattern = /(```[\s\S]*?```|`[^`\n]*`)/gu

const normalizeMathSegment = (value: string): string => value
  .replace(/\\\[([\s\S]*?)\\\]/gu, (_match, latex: string) => `$$\n${latex.trim()}\n$$`)
  .replace(/\\\(([\s\S]*?)\\\)/gu, (_match, latex: string) => `$${latex.trim()}$`)
  .replace(
    /(^|\n)(\\begin\{(equation\*?|align\*?|aligned|gather\*?|multline\*?)\}[\s\S]*?\\end\{\3\})(?=\n|$)/gu,
    (_match, prefix: string, latex: string) => `${prefix}$$\n${latex.trim()}\n$$`
  )

/**
 * Codex commonly emits standard LaTeX delimiters \(...\) and \[...\].
 * remark-math intentionally recognizes dollar delimiters instead, so normalize
 * only prose segments while preserving literal examples inside code spans.
 */
export const normalizeAssistantMarkdown = (value: string): string => value
  .split(protectedCodePattern)
  .map((segment, index) => index % 2 === 1 ? segment : normalizeMathSegment(segment))
  .join('')

export function AssistantMarkdown({ children }: { children: string }): React.JSX.Element {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}>
      {normalizeAssistantMarkdown(children)}
    </ReactMarkdown>
  )
}
