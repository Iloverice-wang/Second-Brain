export interface KnowledgeBodySections {
  gist: string
  mechanism: string[]
  boundary: string
  structured: boolean
}

const GIST_HEADING = '10 秒抓住'
const MECHANISM_HEADING = '机制链'
const BOUNDARY_HEADING = '别用错'

const clean = (value: string): string => value.replace(/\r\n?/g, '\n').trim()

const bareMathAfterColon = (value: string): string => value.replace(
  /([：:]\s*)([^。；;\n]{3,140})(?=[。；;])/gu,
  (match, prefix: string, candidate: string) => {
    const expression = candidate.trim()
    if (!/[=≈≃≤≥≠<>]/u.test(expression)) return match
    if (/[$`]|\p{Script=Han}/u.test(expression)) return match
    if (!/^[\p{L}\p{N}_{}^+\-*/=<>≤≥≈≃≠|.,()[\]\\\s]+$/u.test(expression)) return match
    return `${prefix}$${expression}$`
  }
)

export const normalizeKnowledgeMath = (value: string): string => bareMathAfterColon(value
  .replace(/\\{1,2}\[([\s\S]*?)\\{1,2}\]/gu, (_match, latex: string) => `\n\n$$\n${latex.trim()}\n$$\n\n`)
  .replace(/\\{1,2}\(([\s\S]*?)\\{1,2}\)/gu, (_match, latex: string) => `$${latex.trim()}$`))
  .replace(/\n{3,}/gu, '\n\n')
  .trim()

const uniqueLines = (values: string[]): string[] => {
  const seen = new Set<string>()
  return values.flatMap((value) => {
    const normalized = clean(value).replace(/^\s*(?:\d+[.)、]|[-*•])\s*/, '')
    if (!normalized) return []
    const key = normalized.toLocaleLowerCase()
    if (seen.has(key)) return []
    seen.add(key)
    return [normalized]
  })
}

const legacySections = (body: string): KnowledgeBodySections => {
  const paragraphs = clean(body).split(/\n\s*\n+/).map(clean).filter(Boolean)
  const first = paragraphs.shift() ?? ''
  const sentence = first.match(/^([\s\S]{1,160}?[。！？.!?](?:[”’」』])?)/u)
  const gist = sentence?.[1]?.trim() || first
  const firstRemainder = sentence ? first.slice(sentence[0].length).trim() : ''
  return {
    gist,
    mechanism: uniqueLines([firstRemainder, ...paragraphs]),
    boundary: '',
    structured: false
  }
}

export const parseKnowledgeBody = (body: string): KnowledgeBodySections => {
  const normalized = clean(body)
  if (!normalized) return { gist: '', mechanism: [], boundary: '', structured: true }

  const headings = [GIST_HEADING, MECHANISM_HEADING, BOUNDARY_HEADING]
  if (!headings.every((heading) => normalized.includes(heading))) return legacySections(normalized)

  const gistStart = normalized.indexOf(GIST_HEADING) + GIST_HEADING.length
  const mechanismHeading = normalized.indexOf(MECHANISM_HEADING, gistStart)
  const mechanismStart = mechanismHeading + MECHANISM_HEADING.length
  const boundaryHeading = normalized.indexOf(BOUNDARY_HEADING, mechanismStart)
  if (mechanismHeading < 0 || boundaryHeading < 0) return legacySections(normalized)

  const mechanismText = normalized.slice(mechanismStart, boundaryHeading).trim()
  return {
    gist: normalized.slice(gistStart, mechanismHeading).trim(),
    mechanism: uniqueLines(mechanismText.split(/\n+/)),
    boundary: normalized.slice(boundaryHeading + BOUNDARY_HEADING.length).trim(),
    structured: true
  }
}

export const formatKnowledgeBody = (
  sections: Pick<KnowledgeBodySections, 'gist' | 'mechanism' | 'boundary'>
): string => {
  const mechanism = uniqueLines(sections.mechanism)
  return [
    GIST_HEADING,
    clean(sections.gist),
    '',
    MECHANISM_HEADING,
    mechanism.map((item, index) => `${index + 1}. ${item}`).join('\n'),
    '',
    BOUNDARY_HEADING,
    clean(sections.boundary)
  ].join('\n').trim()
}

export const mergeKnowledgeBodies = (existingBody: string, incomingBody: string): string => {
  const existing = parseKnowledgeBody(existingBody)
  const incoming = parseKnowledgeBody(incomingBody)
  const boundary = uniqueLines([existing.boundary, incoming.boundary]).join('\n')
  return formatKnowledgeBody({
    gist: incoming.gist || existing.gist,
    mechanism: uniqueLines([
      ...existing.mechanism,
      ...incoming.mechanism
    ]),
    boundary
  })
}

export const toKnowledgeMarkdown = (body: string): string => {
  const sections = parseKnowledgeBody(body)
  if (!sections.structured) return normalizeKnowledgeMath(body.trim())
  return normalizeKnowledgeMath([
    sections.gist,
    sections.mechanism.length > 1
      ? sections.mechanism.map((item, index) => `${index + 1}. ${item}`).join('\n')
      : sections.mechanism[0] ?? '',
    sections.boundary
  ].filter(Boolean).join('\n\n').trim())
}

export const mergeKnowledgeMarkdown = (existingBody: string, incomingBody: string): string => {
  const existing = toKnowledgeMarkdown(existingBody)
  const incoming = toKnowledgeMarkdown(incomingBody)
  if (!existing) return incoming
  if (!incoming || existing.includes(incoming)) return existing
  if (incoming.includes(existing)) return incoming
  return `${existing}\n\n${incoming}`
}
