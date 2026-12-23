// v16 replaces silent heuristic dropping with page-level coverage accounting,
// persists geometry-derived headings/visuals, and adds OCR fallback for pages
// whose embedded text layer is absent or incomplete.
export const PAPER_LAYOUT_VERSION = 27

const compactSectionHeading = (value: string): string => value
  .normalize('NFKC')
  .replace(/[\s.:：_\-–—]+/g, '')
  .trim()

export const isPaperReferencesHeading = (value: string): boolean =>
  /^(?:\d+(?:\.\d+)*)?(?:references|bibliography)$/iu.test(compactSectionHeading(value))

export const paperPageStartsReferences = (lines: string[]): boolean => {
  if (lines.some(isPaperReferencesHeading)) return true
  const entryNumbers = lines.flatMap((line) => {
    const match = line.trim().match(/^\[(\d{1,3})\]\s+/u)
    return match ? [Number(match[1])] : []
  })
  return entryNumbers.includes(1) && entryNumbers.includes(2)
}

export const paperReferenceStartPage = (content: string): number | null => {
  for (const match of content.matchAll(/\[Page\s+(\d+)\]\s*\n([\s\S]*?)(?=\n\s*\n?\[Page\s+\d+\]|$)/gu)) {
    const pageNumber = Number(match[1])
    const lines = (match[2] ?? '').split(/\n+/u).map((line) => line.trim()).filter(Boolean)
    if (Number.isFinite(pageNumber) && paperPageStartsReferences(lines)) return pageNumber
  }
  return null
}
