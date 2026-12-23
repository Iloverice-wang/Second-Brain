import { describe, expect, it } from 'vitest'
import { isPaperReferencesHeading, paperPageStartsReferences, paperReferenceStartPage } from './paper-sections'

describe('paper reference section detection', () => {
  it('recognizes normal, letter-spaced, numbered, and bibliography headings', () => {
    expect(isPaperReferencesHeading('References')).toBe(true)
    expect(isPaperReferencesHeading('R EFERENCES')).toBe(true)
    expect(isPaperReferencesHeading('6. References')).toBe(true)
    expect(isPaperReferencesHeading('B I B L I O G R A P H Y')).toBe(true)
  })

  it('falls back to the first numbered reference entries when the heading was not extracted', () => {
    expect(paperPageStartsReferences([
      '[1] First Author. First paper.',
      '[2] Second Author. Second paper.'
    ])).toBe(true)
  })

  it('returns the page where references begin', () => {
    const content = `[Page 1]\nIntroduction\nBody text.\n\n[Page 12]\nR EFERENCES\n[1] First paper.\n\n[Page 13]\n[2] Second paper.`
    expect(paperReferenceStartPage(content)).toBe(12)
  })
})
