const normalizeIdentityText = (value: string): string => value
  .normalize('NFKC')
  .replace(/[‐‑‒–—]/g, '-')
  .replace(/\s+/g, ' ')
  .trim()
  .toLocaleLowerCase()

const trailingAcronymPattern = /\s*\(([A-Za-z][A-Za-z0-9+._/-]{1,11})\)\s*$/u

const isAcronym = (value: string): boolean =>
  [...value].filter((character) => /[A-Z]/u.test(character)).length >= 2

export const knowledgeIdentityKeys = (value: string): string[] => {
  const normalized = normalizeIdentityText(value)
  if (!normalized) return []
  const raw = value.normalize('NFKC').replace(/[‐‑‒–—]/g, '-').replace(/\s+/g, ' ').trim()
  const match = raw.match(trailingAcronymPattern)
  if (!match || !isAcronym(match[1] ?? '')) return [normalized]
  const base = normalizeIdentityText(raw.slice(0, match.index))
  return base && base !== normalized ? [normalized, base] : [normalized]
}

export const knowledgeIdentityMatches = (left: string, right: string): boolean => {
  const rightKeys = new Set(knowledgeIdentityKeys(right))
  return knowledgeIdentityKeys(left).some((key) => rightKeys.has(key))
}

const escapedRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const evidenceMatcher = (evidence: string) => {
  const normalizedEvidence = normalizeIdentityText(evidence)
  return (term: string) => knowledgeIdentityKeys(term).some((key) => {
    if (key.length < 2) return false
    if (!normalizedEvidence.includes(key)) return false
    if (/\p{Script=Han}/u.test(key)) return true
    const pattern = new RegExp(`(?:^|[^a-z0-9_])${escapedRegex(key)}(?:$|[^a-z0-9_])`, 'iu')
    return pattern.test(normalizedEvidence)
  })
}

export const knowledgeEvidenceContains = (evidence: string, term: string): boolean => evidenceMatcher(evidence)(term)
