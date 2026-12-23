import type { SourcePlatform } from '../../shared/types'

export const formatDate = (value: string | null, includeTime = false): string => {
  if (!value) return '未记录'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'short',
    day: 'numeric',
    ...(includeTime ? { hour: '2-digit', minute: '2-digit' } : {})
  }).format(date)
}

export const platformLabel = (platform: SourcePlatform): string =>
  ({
    wechat: '微信公众号',
    xiaohongshu: '小红书',
    douyin: '抖音',
    paper: '学术论文',
    web: '网页',
    local: '本地文件'
  })[platform]

export const extractBodyHtml = (html: string): string => {
  if (!html) return ''
  const document = new DOMParser().parseFromString(html, 'text/html')
  return document.body?.innerHTML || html
}

export const highlightKnowledgeTerms = (
  html: string,
  terms: Array<{ id: string; title: string; aliases: string[] }>,
  highlightedCardIds: Set<string> = new Set<string>()
): string => {
  if (!html || terms.length === 0) return extractBodyHtml(html)
  const document = new DOMParser().parseFromString(html, 'text/html')
  const termList = terms
    .flatMap((term) => [term.title, ...term.aliases].map((label) => ({ id: term.id, label })))
    .filter((term) => term.label.length >= 2)
    .sort((a, b) => b.label.length - a.label.length)
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  let current = walker.nextNode()
  while (current) {
    const parent = current.parentElement
    if (parent && !['SCRIPT', 'STYLE', 'MARK', 'CODE', 'PRE'].includes(parent.tagName)) nodes.push(current as Text)
    current = walker.nextNode()
  }
  for (const node of nodes) {
    const value = node.nodeValue ?? ''
    const lower = value.toLocaleLowerCase()
    const firstMatchByCard = new Map<string, { id: string; label: string; index: number }>()
    for (const term of termList) {
      if (highlightedCardIds.has(term.id)) continue
      const index = lower.indexOf(term.label.toLocaleLowerCase())
      if (index < 0) continue
      const previous = firstMatchByCard.get(term.id)
      if (!previous || index < previous.index || (index === previous.index && term.label.length > previous.label.length)) {
        firstMatchByCard.set(term.id, { ...term, index })
      }
    }
    const matches = [...firstMatchByCard.values()]
      .sort((left, right) => left.index - right.index || right.label.length - left.label.length)
      .filter((match, index, all) => {
        const previous = all[index - 1]
        return !previous || match.index >= previous.index + previous.label.length
      })
    if (!matches.length) continue
    const fragment = document.createDocumentFragment()
    let cursor = 0
    for (const match of matches) {
      fragment.append(value.slice(cursor, match.index))
      const mark = document.createElement('mark')
      mark.className = 'knowledge-mark'
      mark.dataset.cardId = match.id
      mark.textContent = value.slice(match.index, match.index + match.label.length)
      fragment.append(mark)
      highlightedCardIds.add(match.id)
      cursor = match.index + match.label.length
    }
    fragment.append(value.slice(cursor))
    node.replaceWith(fragment)
  }
  return document.body.innerHTML
}

export const errorMessage = (error: unknown): string => {
  if (error instanceof Error || typeof error === 'string') {
    const message = typeof error === 'string' ? error : error.message
    return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  }
  return '发生了未知错误'
}
