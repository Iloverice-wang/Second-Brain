import { DOMMatrix, ImageData, Path2D, createCanvas, loadImage } from '@napi-rs/canvas'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { OPS, Util, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PaperLayoutPage, PaperPageHeading, PaperPageVisual } from '../shared/types'
import { isPaperReferencesHeading, paperPageStartsReferences } from '../shared/paper-sections'

Object.assign(globalThis, { DOMMatrix, ImageData, Path2D })

export interface ExtractedPaperBlock {
  pageNumber: number
  kind: 'paragraph' | 'equation' | 'caption'
  english: string
  x: number
  y: number
  width: number
  height: number
  fontSize: number
  lineHeight: number
  backgroundColor: string
  textColor: string
  sourceOrder?: number
}

export interface PaperLayoutResult {
  pages: PaperLayoutPage[]
  blocks: ExtractedPaperBlock[]
  text: string
}

interface TextLine {
  text: string
  x: number
  y: number
  width: number
  height: number
  fontSize: number
  fontName: string
  vertical: boolean
  sourceOrder?: number
}

interface Paragraph {
  lines: TextLine[]
  kind: 'paragraph' | 'equation' | 'caption'
}

interface PaperOcrLine {
  text: string
  confidence: number
  x: number
  y: number
  width: number
  height: number
}

export interface PaperLayoutOptions {
  ocrPage?: (imagePath: string) => Promise<{ lines: PaperOcrLine[] }>
}

const popplerExecutableCandidates = (): string[] => [
  process.env.ZHIJI_PDFTOPPM,
  ...(process.platform === 'win32' ? [] : [
    '/opt/homebrew/bin/pdftoppm',
    '/usr/local/bin/pdftoppm',
    '/usr/bin/pdftoppm'
  ]),
  'pdftoppm'
].filter((candidate): candidate is string => Boolean(candidate))

export const popplerPageFileName = (prefix: string, pageNumber: number, pageCount: number): string =>
  `${prefix}-${String(pageNumber).padStart(String(pageCount).length, '0')}.png`

const runRenderer = promisify(execFile)
const renderPaperPagesWithPoppler = async (
  pdfPath: string,
  imageDirectory: string,
  pageCount: number,
  renderScale: number
): Promise<Set<number>> => {
  const renderedPages = new Set<number>()
  const prefix = join(imageDirectory, '.poppler-page')
  const outputPaths = Array.from({ length: pageCount }, (_, index) =>
    popplerPageFileName(prefix, index + 1, pageCount)
  )

  for (const executable of popplerExecutableCandidates()) {
    try {
      await runRenderer(executable, [
        '-png',
        '-r', String(Math.max(72, Math.round(renderScale * 72))),
        '-f', '1',
        '-l', String(pageCount),
        pdfPath,
        prefix
      ], { timeout: 180_000, maxBuffer: 1024 * 1024, windowsHide: true })
      if (!outputPaths.every((path) => existsSync(path))) throw new Error('Poppler did not render every page')
      for (let index = 0; index < outputPaths.length; index += 1) {
        const pageNumber = index + 1
        const destination = join(imageDirectory, `page-${String(pageNumber).padStart(3, '0')}.png`)
        renameSync(outputPaths[index], destination)
        renderedPages.add(pageNumber)
      }
      return renderedPages
    } catch {
      for (const path of outputPaths) rmSync(path, { force: true })
    }
  }
  return renderedPages
}

const median = (values: number[]): number => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

const joinText = (left: string, right: string): string => {
  if (!left) return right
  if (!right) return left
  if (left.endsWith('-') && /^[a-z]/.test(right)) return `${left.slice(0, -1)}${right}`
  if (/^[,.;:!?%)\]}]/.test(right) || /[(\[{/]$/.test(left)) return `${left}${right}`
  return `${left} ${right}`
}

const paragraphText = (lines: TextLine[]): string =>
  lines.reduce((value, line) => joinText(value, line.text), '').replace(/\s+/g, ' ').trim()

const visualCaptionPattern = /^(?:figure|fig\.|table|algorithm|listing)\s*(?:\d+|[IVXLCDM]+)\s*([|.:])?\s*/iu

export const lineLooksLikeVisualCaption = (text: string): boolean => {
  const value = text.replace(/\s+/g, ' ').trim()
  const match = value.match(visualCaptionPattern)
  if (!match) return false
  const remainder = value.slice(match[0].length).trim()
  // IEEE and several ACM templates put the identifier ("TABLE I",
  // "FIGURE 2") on its own line and the descriptive title immediately below.
  // Keeping that marker as the caption anchor is essential: otherwise the
  // following table/figure is neither preserved nor excluded from prose.
  if (!remainder) return true
  // A sentence can mention several numbered visuals before its predicate,
  // for example "Table 1 and Figure 1 present ...". The first identifier is
  // not a caption anchor; treating it as one drops the sentence and invents a
  // visual on a page that may contain no table or figure at all.
  if (/^(?:and|&|,\s*and)\s+(?:figure|fig\.|table|algorithm|listing)\s*(?:\d+|[IVXLCDM]+)\s+(?:demonstrates?|exhibits?|shows?|presents?|reports?|compares?|summari[sz]es?|lists?|provides?|gives?|illustrates?|indicates?|reveals?)\b/iu.test(remainder)) {
    return false
  }
  // A sentence such as "Fig. 3. Notably, ..." is a prose reference, not a
  // second caption. Real captions start by naming/describing the visual.
  if (/^(?:notably|however|therefore|thus|hence|where|we|this|these|those|thanks\s+to|due\s+to|because)\b(?:\s|,)/iu.test(remainder)) {
    return false
  }
  // Without a caption separator, a leading verb is almost always a body
  // sentence referring to a visual ("Table 3 demonstrates ..."), not the
  // visual's own caption.
  if (!match[1] && /^(?:demonstrates?|exhibits?|shows?|presents?|reports?|compares?|summari[sz]es?|lists?|provides?|gives?|illustrates?|indicates?|reveals?)\b/iu.test(remainder)) {
    return false
  }
  // A comma after the table/figure number introduces ordinary prose
  // ("Table 4, we selected ..."), not a caption. Treating it as a caption
  // creates a second fake visual and removes the sentence from translation.
  if (!match[1] && /^,\s*/u.test(remainder)) return false
  return true
}

export const lineLooksLikeHeading = (text: string): boolean => {
  const value = text.replace(/\s+/g, ' ').trim()
  if (!value) return true
  return /^(?:abstract|introduction|background|related work|method(?:ology)?|approach|experiments?|results?|discussion|conclusion|limitations?|acknowledg(?:e)?ments?|references|appendix|supplementary material)$/i.test(value) ||
    /^\d+(?:\.\d+)*\.?\s+[A-Z][^.!?,;]{0,110}$/u.test(value) ||
    /^[A-Z](?:\.\d+)*\.\s+[A-Z][^.!?,;]{0,110}$/u.test(value)
}

const normalizePdfHeading = (value: string): string => value
  .replace(/\b([A-Z])\s+(?=[A-Z]{2,}\b)/gu, '$1')
  .replace(/\s+/gu, ' ')
  .trim()

const fontLooksEmphasized = (fontName: string): boolean =>
  /(?:bold|black|heavy|demi|semi|medi|medium)/iu.test(fontName)

/**
 * Headings are detected from typography and geometry first, with numbering and
 * wording used only as supporting evidence. This handles venue-specific small
 * caps, unnumbered headings, Roman numerals, and lettered subsections without
 * promoting ordinary quantities such as “3.6 million ...” to headings.
 */
export const paperHeadingFromLine = (
  line: TextLine,
  bodyFont: number,
  pageWidth: number
): PaperPageHeading | null => {
  const text = normalizePdfHeading(line.text)
  if (!text || text.length > 150 || line.vertical) return null
  if (lineLooksLikeVisualCaption(text) || /[.!?]\s*$/u.test(text)) return null
  // Author affiliation markers are frequently rendered in bold and centered
  // on the first page, making lines such as "1 Peking University" look just
  // like numbered section headings. Organisation suffixes are much stronger
  // evidence that this is front matter, not document structure.
  if (/^\d{1,3}\s+(?=.{2,125}$).*(?:university|college|school|department|faculty|institute|laborator(?:y|ies)|\blabs?\b|research\s+(?:center|centre)|academy|corporation|\binc\.?$|\bltd\.?$)/iu.test(text)) return null
  const wordCount = text.split(/\s+/u).length
  if (wordCount > 18) return null
  const bold = fontLooksEmphasized(line.fontName)
  const enlarged = line.fontSize >= bodyFont * 1.13
  const stronglyEnlarged = line.fontSize >= bodyFont * 1.34
  const centered = Math.abs(line.x + line.width / 2 - pageWidth / 2) <= pageWidth * 0.15
  const romanCandidate = text.match(/^([IVXLCDM]+)\.\s+(.{2,125})$/u)
  // Acronyms such as "LLM." are made entirely of Roman-numeral letters but
  // are not section numbers. Only accept canonical Roman numerals.
  const roman = romanCandidate &&
    /^M{0,4}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/u.test(romanCandidate[1])
    ? romanCandidate
    : null
  const numeric = text.match(/^(\d+(?:\.\d+)*)\.?\s+(.{2,125})$/u)
  const lettered = text.match(/^([A-Z])(?:\.(\d+(?:\.\d+)*))?\.?\s+(.{2,125})$/u)
  const named = /^(?:abstract|introduction|background|related works?|method(?:ology)?|approach|experiments?|results?|discussion|conclusion|limitations?|acknowledg(?:e)?ments?|appendix|supplementary material)$/iu.test(text)
  const upperLetters = (text.match(/[A-Z]/gu) ?? []).length
  const lowerLetters = (text.match(/[a-z]/gu) ?? []).length
  const smallCaps = upperLetters >= 4 && upperLetters > lowerLetters * 1.25
  const titleCaseWords = (text.match(/(?:^|\s)[A-Z][\p{L}\p{N}'’+\-]*/gu) ?? []).length
  const titleLike = titleCaseWords >= Math.max(1, Math.ceil(wordCount * 0.45))

  if (numeric) {
    const marker = numeric[1]
    const title = numeric[2]
    // Decimal quantities are common at the beginning of prose. Require visual
    // heading evidence instead of accepting the marker alone.
    if (/^\p{Ll}/u.test(title)) return null
    const titleNumbers = (title.match(/(?:^|\s)\d+(?:\.\d+)?%?(?=\s|$)/gu) ?? []).length
    const titleLetters = (title.match(/[A-Za-z]{3,}/gu) ?? []).length
    const proseCues = (title.match(/\b(?:the|and|of|to|with|for|from|we|our|this|these|that|is|are|was|were|which|while|particularly)\b/giu) ?? []).length
    // Benchmark rows such as "70.1 Chen et al. ... 68.3 69.1" resemble a
    // deep numeric section marker after PDF line reconstruction. They are
    // table cells, not section headings. Requiring a textual title and
    // rejecting metric-dense remainders prevents both bogus headings and
    // prematurely clipped table crops.
    if (titleLetters === 0 || titleNumbers >= 3 || (/\bet\s+al\./iu.test(title) && titleNumbers >= 2)) return null
    // A wrapped prose line can start with a decimal model name such as
    // "3.5 Sonnet, particularly ..." and span almost the full page, which
    // makes it appear geometrically centered. The early prose comma is a
    // stronger signal than that accidental centering.
    if (!bold && !enlarged && !smallCaps &&
      /^[A-Z][A-Za-z0-9+_.-]{1,24},\s+(?:particularly|while|which|where|and|but)\b/iu.test(title)) return null
    // Deep subsection markers such as 4.2.2 are strong structural evidence on
    // their own. Some camera-ready PDFs flatten their font metadata, making
    // these headings indistinguishable from body text typographically.
    const multiLevelSection = marker.includes('.') && line.x <= pageWidth * 0.28
    if (multiLevelSection && !bold && !enlarged && !smallCaps && !centered &&
      (title.split(/\s+/u).length > 9 || proseCues >= 3)) return null
    // Plain table cells frequently begin with a reference/sample number and a
    // capitalized description. A numbered heading must still carry at least
    // one typographic or geometric heading signal.
    if (!multiLevelSection && !bold && !enlarged && !smallCaps && !centered) return null
    return {
      text,
      level: marker.includes('.') ? 3 : 2,
      x: line.x, y: line.y, width: line.width, height: line.height,
      sourceOrder: line.sourceOrder ?? 0
    }
  }
  if (lettered) {
    const explicitMarker = text.startsWith(`${lettered[1]}.`)
    if (!explicitMarker && !bold && !enlarged) return null
    if (!bold && !enlarged && !titleLike) return null
    return {
      text, level: 3, x: line.x, y: line.y, width: line.width, height: line.height,
      sourceOrder: line.sourceOrder ?? 0
    }
  }
  if (roman || named) {
    // A table column can literally be named "Method", "Results" or
    // "Limitations". Wording alone is not a heading; typography/placement
    // must agree as well.
    if (!bold && !enlarged && !smallCaps && !centered) return null
    return {
      text, level: 2, x: line.x, y: line.y, width: line.width, height: line.height,
      sourceOrder: line.sourceOrder ?? 0
    }
  }
  if ((stronglyEnlarged || (bold && enlarged) || (centered && enlarged && smallCaps)) && titleLike) {
    return {
      text, level: stronglyEnlarged ? 2 : 3,
      x: line.x, y: line.y, width: line.width, height: line.height,
      sourceOrder: line.sourceOrder ?? 0
    }
  }
  return null
}

const lineLooksLikeEquation = (line: TextLine, bodyFont: number): boolean => {
  const text = line.text.replace(/\s+/g, ' ').trim()
  if (!text || text.length > 280 || line.vertical) return false
  if (lineLooksLikeVisualCaption(text)) return false
  if (line.fontSize < bodyFont * 0.58 || line.fontSize > bodyFont * 1.55) return false
  const operators = (text.match(/[=<>∈∉∼≈≠≤≥±×÷∑∏√∞_^|{}]/g) ?? []).length
  const greek = (text.match(/[α-ωΑ-Ωϵεθτδλμσπ]/g) ?? []).length
  const indexedVariables = (text.match(/\b[A-Za-z]\s+(?:[A-Za-z0-9]|[α-ωΑ-Ω])\b/g) ?? []).length
  return operators >= 1 || greek >= 2 || indexedVariables >= 3
}

const textHasTrailingEquationNumber = (text: string): boolean =>
  /\(\s*\d+[a-z]?\s*\)\s*$/iu.test(text.replace(/\s+/g, ' ').trim())

const lineLooksLikeStandaloneEquation = (line: TextLine, bodyFont: number, pageWidth: number): boolean => {
  if (!lineLooksLikeEquation(line, bodyFont)) return false
  const text = line.text.replace(/\s+/g, ' ').trim()
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(text)) return false
  if (/(?:https?:\/\/|www\.|\S+@\S+)/iu.test(text)) return false
  if (/^\s*(?:\d+\s*:|(?:input|output|require|ensure|for|while|if|else|return)\b)/iu.test(text)) return false
  if (/:\s*$/u.test(text)) return false
  // A formula followed by a prose apposition is still part of the sentence,
  // not a display equation (for example: "x_1 = [...], a random noise").
  if (/,\s+(?:a|an|the|where|which|with|and|or|is|are|denotes?|represents?)\b/iu.test(text)) return false
  if ((text.match(/[%×]/gu) ?? []).length >= 3) return false

  const operators = (text.match(/[=<>∈∉∼≈≠≤≥±×÷∑∏∫√∞_^|{}]/gu) ?? []).length
  const mathematicalCharacters = (text.match(/\p{Math}/gu) ?? []).length
  const equationNumber = textHasTrailingEquationNumber(text)
  const proseWords = (text.match(/[A-Za-z]{4,}/gu) ?? []).length
  const proseCue = /\b(?:and|by|constant|for|formally|in practice|let|the|tokens?|where|denotes?|represents?|respectively|such that|we|this|these|those|is|are|was|were|has|have|can|when|with|using|across|during)\b/iu.test(text)
  const formulaStructure = equationNumber || /=/u.test(text) || /[∑∏∫√]/u.test(text) ||
    (operators >= 2 && mathematicalCharacters >= 3)
  const center = line.x + line.width / 2
  const laneCenters = [pageWidth * 0.25, pageWidth * 0.5, pageWidth * 0.75]
  const visuallyCentered = laneCenters.some((laneCenter) => Math.abs(center - laneCenter) <= pageWidth * 0.12)
  const compact = line.width <= pageWidth * 0.82 && text.length <= 220
  return compact && visuallyCentered && formulaStructure && proseWords <= 2 && !proseCue
}

const lineCanContinueStandaloneEquation = (line: TextLine, bodyFont: number): boolean => {
  const text = line.text.replace(/\s+/g, ' ').trim()
  if (!text || text.length > 220 || line.vertical) return false
  if (line.fontSize < bodyFont * 0.58 || line.fontSize > bodyFont * 1.55) return false
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(text) || /(?:https?:\/\/|www\.|\S+@\S+)/iu.test(text)) return false
  if (/^\s*(?:\d+\s*:|(?:input|output|require|ensure|for|while|if|else|return)\b)/iu.test(text)) return false
  if ((text.match(/[%×]/gu) ?? []).length >= 3) return false
  const proseWords = (text.match(/[A-Za-z]{4,}/gu) ?? []).length
  const proseCue = /\b(?:and|by|constant|for|formally|in practice|let|the|tokens?|where|denotes?|represents?|respectively|such that|we|this|these|those|is|are|was|were|has|have|can|when|with|using|across|during)\b/iu.test(text)
  const formulaSignals = (text.match(/[=<>∈∉∼≈≠≤≥±×÷∑∏∫√∞_^|{}→←′·α-ωΑ-Ω]/gu) ?? []).length +
    (text.match(/\p{Math}/gu) ?? []).length
  const strongAssignment = /=/u.test(text) && formulaSignals >= 3 && proseWords <= 8
  return !proseCue && (strongAssignment || (proseWords <= 2 && (formulaSignals >= 2 || (text.length <= 28 && formulaSignals >= 1))))
}

const lineCanBeNumberedEquationFragment = (line: TextLine, bodyFont: number): boolean => {
  const text = line.text.replace(/\s+/g, ' ').trim()
  if (!text || text.length > 190 || line.vertical) return false
  if (line.fontSize < bodyFont * 0.52 || line.fontSize > bodyFont * 1.55) return false
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(text) || /(?:https?:\/\/|www\.|\S+@\S+)/iu.test(text)) return false
  if (lineLooksLikeVisualCaption(text) || lineLooksLikeHeading(text)) return false
  if (/[.!?]\s*$/u.test(text) && !textHasTrailingEquationNumber(text)) return false
  const proseWords = (text.match(/[A-Za-z]{4,}/gu) ?? []).length
  const proseCue = /\b(?:and|by|for|from|the|to|where|which|we|this|these|those|is|are|was|were|has|have|can|when|with|using|trained?|encoded?|embeddings?|coefficients?|objective|loss)\b/iu.test(text)
  if (proseCue && proseWords > 2) return false
  const formulaSignals = (text.match(/[=<>∈∉∼≈≠≤≥±×÷∑∏∫√∞_^|{}→←′·α-ωΑ-Ω]/gu) ?? []).length +
    (text.match(/\p{Math}/gu) ?? []).length
  const compactMathFragment = text.length <= 18 && /^(?:\d+(?:\.\d+)?|[A-Za-zΑ-Ωα-ω]+|or|[()[\]{},.;:+*\/-])+$/u.test(text)
  return proseWords <= 10 && (formulaSignals >= 1 || compactMathFragment)
}

const lineIsEquationNumber = (line: TextLine): boolean => {
  const text = line.text.replace(/\s+/g, ' ').trim()
  return text.length <= 18 && /(?:^|[.,;:]\s*)\(\s*\d+[a-z]?\s*\)\s*$/iu.test(text)
}

const lineHasNumberedEquation = (line: TextLine): boolean => {
  const text = line.text.replace(/\s+/g, ' ').trim()
  if (!textHasTrailingEquationNumber(text)) return false
  if (lineLooksLikeVisualCaption(text)) return false
  if (/^\s*(?:\d+\s*:|(?:input|output|require|ensure|for|while|if|else|return)\b)/iu.test(text)) return false
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(text)) return false
  if (/^subject\s+to\b/iu.test(text) && /[=<>∈∉∼≈≠≤≥±×÷→←τ]/u.test(text)) return true
  const proseWords = (text.match(/[A-Za-z]{4,}/gu) ?? []).length
  // PDF extraction often appends a display equation number to the end of a
  // full prose sentence. Do not let that number turn the whole sentence into
  // an equation block and erase its translation.
  if (proseWords > 4) return false
  const formulaSignals = (text.match(/[=<>∈∉∼≈≠≤≥±×÷∑∏∫√∞_^|{}→←′·α-ωΑ-Ω]/gu) ?? []).length +
    (text.match(/\p{Math}/gu) ?? []).length
  const proseCue = /\b(?:and|by|constant|for|formally|given|input|video|encode[ds]?|into|latent|chunk|resulting|specifically|in practice|let|the|tokens?|where|which|denotes?|represents?|respectively|such that|we|this|these|those|is|are|was|were|has|have|can|when|with|using|across|during)\b/iu.test(text)
  return proseWords <= 2 || (!proseCue && formulaSignals >= 3)
}

const equationClustersFor = (lines: TextLine[], bodyFont: number, pageWidth: number): Map<TextLine, TextLine[]> => {
  const anchors = lines.filter((line) =>
    lineLooksLikeStandaloneEquation(line, bodyFont, pageWidth) || lineIsEquationNumber(line) || lineHasNumberedEquation(line)
  )
  const numberedAnchors = anchors.filter((line) => lineIsEquationNumber(line) || lineHasNumberedEquation(line))
  const rawClusters = anchors.map((anchor) => {
    const anchorCenterX = anchor.x + anchor.width / 2
    const anchorCenterY = anchor.y + anchor.height / 2
    const numberedAnchor = lineIsEquationNumber(anchor) || lineHasNumberedEquation(anchor)
    const beforeWindow = bodyFont * (numberedAnchor ? 5.8 : 1.7)
    const afterWindow = bodyFont * (numberedAnchor ? 5.8 : 1.7)
    const horizontalWindow = pageWidth * (numberedAnchor ? 0.46 : 0.27)
    return new Set(lines.filter((line) => {
      const centerX = line.x + line.width / 2
      const centerY = line.y + line.height / 2
      const sameFormulaBand = centerY >= anchorCenterY - beforeWindow && centerY <= anchorCenterY + afterWindow
      const horizontallyRelated = Math.abs(centerX - anchorCenterX) <= horizontalWindow
      const sameColumnLane = (centerX <= pageWidth / 2) === (anchorCenterX <= pageWidth / 2)
      const spansMostOfPage = line.width >= pageWidth * 0.52
      const crossLaneMathFragment = line.text.replace(/\s+/g, ' ').trim().length <= 32 &&
        lineCanBeNumberedEquationFragment(line, bodyFont)
      const closestNumberedAnchor = numberedAnchors
        .map((candidate) => ({ candidate, distance: Math.abs(centerY - (candidate.y + candidate.height / 2)) }))
        .sort((left, right) => left.distance - right.distance)[0]?.candidate
      const belongsToAnchor = !numberedAnchors.includes(anchor) || line === anchor || closestNumberedAnchor === anchor
      return sameFormulaBand &&
        belongsToAnchor &&
        (sameColumnLane || spansMostOfPage || crossLaneMathFragment || lineIsEquationNumber(line)) &&
        (horizontallyRelated || lineIsEquationNumber(line)) &&
        (lineIsEquationNumber(line) || lineHasNumberedEquation(line) || lineCanContinueStandaloneEquation(line, bodyFont) ||
          (numberedAnchor && lineCanBeNumberedEquationFragment(line, bodyFont)))
    }))
  }).filter((cluster) => cluster.size > 0)

  for (let left = 0; left < rawClusters.length; left += 1) {
    for (let right = rawClusters.length - 1; right > left; right -= 1) {
      if (![...rawClusters[left]].some((line) => rawClusters[right].has(line))) continue
      const leftNumbers = new Set([...rawClusters[left]].flatMap((line) =>
        [...line.text.matchAll(/\(\s*(\d+[a-z]?)\s*\)\s*$/giu)].map((match) => match[1])
      ))
      const rightNumbers = new Set([...rawClusters[right]].flatMap((line) =>
        [...line.text.matchAll(/\(\s*(\d+[a-z]?)\s*\)\s*$/giu)].map((match) => match[1])
      ))
      if (leftNumbers.size && rightNumbers.size && ![...leftNumbers].some((number) => rightNumbers.has(number))) continue
      for (const line of rawClusters[right]) rawClusters[left].add(line)
      rawClusters.splice(right, 1)
    }
  }

  const result = new Map<TextLine, TextLine[]>()
  for (const cluster of rawClusters) {
    const ordered = lines.filter((line) => cluster.has(line))
    for (const line of ordered) result.set(line, ordered)
  }
  return result
}

const captionClustersFor = (lines: TextLine[], bodyFont: number): Map<TextLine, TextLine[]> => {
  const result = new Map<TextLine, TextLine[]>()
  for (let index = 0; index < lines.length; index += 1) {
    const anchor = lines[index]
    if (!lineLooksLikeVisualCaption(anchor.text)) continue
    const cluster = [anchor]
    if (/^(?:algorithm|listing)\b/iu.test(anchor.text.trim())) {
      result.set(anchor, cluster)
      continue
    }
    let previous = anchor
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor]
      const compact = line.text.replace(/\s+/gu, ' ').trim()
      const headerCues = (compact.match(/\b(?:model|method|dataset|tokens?|speedup|params?|gflops|latency|components?|average|avg\.?|score|rate)\b/giu) ?? []).length
      const tableHeaderAfterCompleteCaption = /[.!?]\s*$/u.test(previous.text.trim()) &&
        !/[.!?]\s*$/u.test(compact) && headerCues >= 2 && compact.split(/\s+/u).length <= 12
      if (tableHeaderAfterCompleteCaption || (/[.!?]\s*$/u.test(previous.text.trim()) && lineLooksLikeTableRow(line))) break
      const gap = line.y - previous.y
      const sameColumn = Math.abs(line.x - anchor.x) <= bodyFont * 3.2
      const anchorCenter = anchor.x + anchor.width / 2
      const lineCenter = line.x + line.width / 2
      const centeredContinuation = Math.abs(lineCenter - anchorCenter) <= bodyFont * 4.8
      const horizontalOverlap = Math.min(anchor.x + anchor.width, line.x + line.width) - Math.max(anchor.x, line.x)
      const sharesCaptionLane = sameColumn || centeredContinuation || horizontalOverlap >= Math.min(anchor.width, line.width) * 0.72
      const captionSized = line.fontSize >= bodyFont * 0.72 && line.fontSize <= bodyFont * 1.2
      if (gap < bodyFont * 0.55 || gap > bodyFont * 1.62 || !sharesCaptionLane || !captionSized ||
        line.vertical || lineLooksLikeHeading(line.text) || lineLooksLikeVisualCaption(line.text)) break
      cluster.push(line)
      previous = line
    }
    for (const line of cluster) result.set(line, cluster)
    index += cluster.length - 1
  }
  return result
}

interface AlgorithmRegion {
  x: number
  right: number
  y: number
  bottom: number
  label?: string
  sourceOrder?: number
  preserveVisual?: boolean
}

const algorithmRegionsFor = (lines: TextLine[], bodyFont: number, pageWidth: number, pageHeight: number): AlgorithmRegion[] => {
  const margin = pageWidth * 0.04
  const labelledAlgorithms = lines
    .filter((line) => /^algorithm\s*(?:\d+|[IVXLCDM]+)\b/iu.test(line.text.trim()))
    .map((anchor) => {
      const leftColumn = anchor.x + anchor.width / 2 < pageWidth / 2
      const laneLeft = leftColumn ? margin : pageWidth / 2
      const laneRight = leftColumn ? pageWidth / 2 : pageWidth - margin
      const spatial = lines
        .filter((line) => {
          const center = line.x + line.width / 2
          return !line.vertical && line.y >= anchor.y - bodyFont * 0.4 && center >= laneLeft && center <= laneRight
        })
        .sort((left, right) => left.y - right.y || left.x - right.x)
      let bottom = anchor.y + anchor.height
      for (const line of spatial) {
        if (line === anchor || line.y < anchor.y) continue
        const gap = line.y - bottom
        if (gap > bodyFont * 3.1) break
        bottom = Math.max(bottom, line.y + line.height)
      }
      return {
        x: laneLeft,
        right: laneRight,
        y: Math.max(0, anchor.y - bodyFont * 0.6),
        bottom: Math.min(pageHeight, bottom + bodyFont * 1.1),
        label: anchor.text.trim(),
        sourceOrder: anchor.sourceOrder ?? 0
      }
    })

  // Some papers typeset a complete HTML/XML/JSON example as a boxed listing
  // without an "Algorithm" or "Listing" caption. Preserve that box as an
  // original visual instead of translating individual tags as broken maths.
  const codeExamples = lines
    .filter((line) => /^(?:[\w.-]+\s+)?(?:html|xml|json|yaml|code|markup)\s+(?:format|example)$/iu.test(line.text.trim()))
    .flatMap((anchor): AlgorithmRegion[] => {
      const candidates = lines
        .filter((line) => !line.vertical && line.y >= anchor.y - bodyFont * 0.4)
        .sort((left, right) => left.y - right.y || left.x - right.x)
      const closingIndex = candidates.findIndex((line) =>
        line !== anchor && /(?:<\/html>\s*<\/body>|<\/body>\s*<\/html>|```\s*$|\bend\s+(?:code|listing)\b)/iu.test(line.text)
      )
      if (closingIndex < 0) return []
      const closing = candidates[closingIndex]
      const inside = candidates.filter((line) => line.y <= closing.y + closing.height + bodyFont * 0.4)
      if (inside.length < 4) return []
      return [{
        x: Math.max(margin, Math.min(...inside.map((line) => line.x)) - bodyFont * 1.4),
        right: Math.min(pageWidth - margin, Math.max(...inside.map((line) => line.x + line.width)) + bodyFont * 1.4),
        y: Math.max(0, anchor.y - bodyFont * 0.8),
        bottom: Math.min(pageHeight, closing.y + closing.height + bodyFont * 1.2),
        label: anchor.text.trim(),
        sourceOrder: anchor.sourceOrder ?? 0,
        preserveVisual: true
      }]
    })

  return [...labelledAlgorithms, ...codeExamples]
}

export const paragraphLooksLikeTable = (paragraph: Paragraph): boolean => {
  const rows = paragraph.lines.map((line) => line.text.replace(/\s+/g, ' ').trim()).filter(Boolean)
  if (!rows.length) return false
  const symbolCells = rows.reduce(
    (count, row) => count + (row.match(/(?:✓|✔|✗|×|(?:^|\s)[-–—](?=\s|$))/gu) ?? []).length,
    0
  )
  const numericCells = rows.reduce(
    (count, row) => count + (row.match(/(?:^|\s)\d+(?:\.\d+)?%?(?=\s|$)/gu) ?? []).length,
    0
  )
  const numericRows = rows.filter((row) =>
    (row.match(/(?:^|\s)\d+(?:\.\d+)?%?(?=\s|$)/gu) ?? []).length >= 3
  ).length
  const tableCues = rows.reduce(
    (count, row) => count + (row.match(/\b(?:method|model|input|output|success|rate|average|avg\.?|score|latency|throughput|data|task)\b/giu) ?? []).length,
    0
  )
  const cellLikeRows = rows.filter((row) => row.length <= 72 && row.split(/\s+/u).length <= 9).length
  const sentenceRows = rows.filter((row) => /[.!?]\s*$/u.test(row)).length
  const compactCellGrid = cellLikeRows / rows.length >= 0.7 && sentenceRows <= 1
  // Some PDFs flatten a complete configuration row into one long text line.
  // Requiring three extracted rows lets that line escape into translated prose
  // and then makes it clip the original table crop.
  if (rows.length < 3) {
    return sentenceRows === 0 && (symbolCells >= 3 || numericCells >= 8) &&
      (tableCues >= 1 || /\b(?:attention block|hidden size|layers?|heads?|channel|vocabulary|trained tokens?)\b/iu.test(rows.join(' ')))
  }
  return ((symbolCells >= 3 || numericRows >= 3) && compactCellGrid) || (
    rows.length >= 4 &&
    numericCells >= 7 &&
    tableCues >= 2 &&
    cellLikeRows / rows.length >= 0.7 &&
    sentenceRows <= 1
  )
}

const paragraphIsBodyProse = (paragraph: Paragraph): boolean => {
  const text = paragraphText(paragraph.lines)
  if (text.length < 24 || text.split(/\s+/).length < 4) return false
  if (paragraphLooksLikeTable(paragraph)) return false
  if (lineLooksLikeHeading(text)) return false
  if (lineLooksLikeVisualCaption(text) || /^(?:equation|theorem|lemma|proof|appendix)\s*(?:\d+|[IVXLCDM]+|[A-Z])[.:-]?/iu.test(text)) return false
  if (/^(?:arXiv:|©|copyright|preprint|proceedings of|correspondence to|author\s*\(|\*?equal contribution)/i.test(text)) return false
  const letters = (text.match(/[A-Za-z]/g) ?? []).length
  // Mathematically dense prose is still prose. Symbol-density thresholds
  // discarded legitimate method descriptions containing tensor shapes and
  // inline formulas; tables and algorithms are already filtered structurally.
  if (letters < 16) return false
  const prosePunctuation = (text.match(/[.,;:!?]/g) ?? []).length
  const proseCues = (text.match(/\b(?:the|and|of|to|with|for|from|we|our|this|these|that|is|are|was|were|can|using|which|where)\b/giu) ?? []).length
  // Page and column continuations often end without punctuation. Sufficiently
  // long grammatical text remains body prose even when the sentence completes
  // on the next page/column.
  return prosePunctuation > 0 || (text.split(/\s+/u).length >= 8 && proseCues >= 2)
}

const bodyFontFor = (lines: TextLine[]): number => {
  const weighted = new Map<number, number>()
  for (const line of lines) {
    if (line.vertical || line.fontSize < 7 || line.fontSize > 12.8 || line.text.length < 20) continue
    const bucket = Math.round(line.fontSize * 2) / 2
    // Dense tables often contain far more glyphs than the surrounding prose
    // and previously made their smaller font look like the page's body font.
    // Sentence punctuation and prose connectives are much stronger evidence
    // for the reading font than raw character count.
    const proseWeight = /[.!?]\s*$/u.test(line.text)
      ? 4.2
      : /\b(?:the|and|of|to|with|for|from|we|our)\b/iu.test(line.text) ? 1.8 : 0.7
    weighted.set(bucket, (weighted.get(bucket) ?? 0) + Math.min(line.text.length, 160) * proseWeight)
  }
  const best = [...weighted.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  return best ?? (median(lines.filter((line) => !line.vertical).map((line) => line.fontSize)) || 9.5)
}

const canFollow = (paragraph: Paragraph, line: TextLine, bodyFont: number): boolean => {
  const first = paragraph.lines[0]
  const previous = paragraph.lines.at(-1)
  if (!first || !previous) return false
  const gap = line.y - previous.y
  const localFont = Math.max(bodyFont, previous.fontSize, line.fontSize)
  if (gap < localFont * 0.5 || gap > localFont * 1.58) return false
  if (Math.abs(line.fontSize - previous.fontSize) > bodyFont * 0.24) return false
  const sameColumn = Math.abs(line.x - first.x) <= bodyFont * 2.1
  const hangingIndent = first.x > line.x && first.x - line.x <= bodyFont * 2.1
  if (!sameColumn && !hangingIndent) return false
  const previousShort = previous.width < Math.max(first.width, line.width) * 0.72
  const visiblyIndented = line.x - Math.min(first.x, previous.x) > bodyFont * 0.72
  if (paragraph.lines.length > 1 && previousShort && (visiblyIndented || gap > bodyFont * 1.04)) return false
  return true
}

const sampleBackground = (
  data: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  scale: number,
  rect: { x: number; y: number; width: number; height: number }
): string => {
  const points = [
    [rect.x + 1, rect.y + 1],
    [rect.x + rect.width - 1, rect.y + 1],
    [rect.x + 1, rect.y + rect.height - 1],
    [rect.x + rect.width - 1, rect.y + rect.height - 1],
    [rect.x + rect.width / 2, rect.y + rect.height / 2]
  ]
  const colors = new Map<string, number>()
  for (const [rawX, rawY] of points) {
    const x = Math.max(0, Math.min(canvasWidth - 1, Math.round(rawX * scale)))
    const y = Math.max(0, Math.min(canvasHeight - 1, Math.round(rawY * scale)))
    const offset = (y * canvasWidth + x) * 4
    const values = [data[offset], data[offset + 1], data[offset + 2]].map((value) =>
      Math.max(0, Math.min(255, Math.round((value ?? 255) / 8) * 8))
    )
    const key = `#${values.map((value) => value.toString(16).padStart(2, '0')).join('')}`
    colors.set(key, (colors.get(key) ?? 0) + 1)
  }
  return [...colors.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '#ffffff'
}

export const extractPaperLines = async (page: Awaited<ReturnType<Awaited<ReturnType<typeof getDocument>['promise']>['getPage']>>): Promise<TextLine[]> => {
  const viewport = page.getViewport({ scale: 1 })
  const content = await page.getTextContent()
  const lines: TextLine[] = []
  let fragments: Array<TextLine & { right: number }> = []

  const flush = (): void => {
    if (!fragments.length) return
    const sorted = [...fragments].sort((a, b) => a.x - b.x)
    // PDF text streams may interleave the left and right columns at an equal
    // baseline. Treating every same-baseline fragment as one line silently
    // fuses two paragraphs across the gutter. Split only at a genuinely large
    // horizontal gap; normal word spacing and fragmented formula glyphs remain
    // together.
    const groups: typeof sorted[] = []
    let group: typeof sorted = []
    for (const fragment of sorted) {
      const previous = group.at(-1)
      const gap = previous ? fragment.x - previous.right : 0
      const splitGap = Math.max(viewport.width * 0.045, Math.max(fragment.fontSize, previous?.fontSize ?? 0) * 5.2)
      if (previous && gap > splitGap) {
        groups.push(group)
        group = []
      }
      group.push(fragment)
    }
    if (group.length) groups.push(group)

    for (const visualLine of groups) {
      const text = visualLine.reduce((value, fragment) => joinText(value, fragment.text), '')
      const x = Math.min(...visualLine.map((fragment) => fragment.x))
      const right = Math.max(...visualLine.map((fragment) => fragment.right))
      // Superscripts, subscripts, and boxed token labels often outnumber the
      // baseline glyph fragments in ML papers. Use the largest glyph size on a
      // visual line so those smaller math fragments cannot demote real body text.
      const fontSize = Math.max(...visualLine.map((fragment) => fragment.fontSize))
      const baseline = median(visualLine.map((fragment) => fragment.y + fragment.fontSize * 0.82))
      const representative = [...visualLine].sort((left, rightFragment) =>
        Number(fontLooksEmphasized(rightFragment.fontName)) - Number(fontLooksEmphasized(left.fontName)) ||
        rightFragment.text.length - left.text.length
      )[0]
      lines.push({
        text: text.trim(),
        x,
        y: baseline - fontSize * 0.84,
        width: Math.max(1, right - x),
        height: fontSize * 1.18,
        fontSize,
        fontName: representative?.fontName ?? '',
        vertical: visualLine.some((fragment) => fragment.vertical),
        sourceOrder: lines.length
      })
    }
    fragments = []
  }

  for (const raw of content.items) {
    if (!('str' in raw) || !Array.isArray(raw.transform)) continue
    const item = raw as typeof raw & { str: string; width: number; height: number; fontName: string; hasEOL?: boolean; transform: number[] }
    // TeX delimiter glyphs sometimes surface as raw C0 controls (for example
    // U+0010/U+0011 around an inline fraction). Besides rendering as garbage,
    // control-only lines split one prose paragraph into several translation
    // blocks. Removing the non-printing delimiters preserves the mathematical
    // operands and keeps the surrounding sentence together.
    const text = item.str.replace(/[\u0000-\u001F\u007F]/gu, '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    const transform = Util.transform(viewport.transform, item.transform)
    const fontSize = Math.max(1, Math.hypot(transform[2], transform[3]))
    const vertical = Math.abs(transform[1]) > Math.abs(transform[0]) * 0.7
    const x = transform[4]
    const baseline = transform[5]
    const y = baseline - fontSize * 0.84
    if (fragments.length) {
      const previousBaseline = fragments[0].y + fragments[0].fontSize * 0.82
      const scriptAwareTolerance = Math.max(2, Math.max(fontSize, fragments[0].fontSize) * 0.6)
      // PDF text streams place subscripts and superscripts on slightly different
      // baselines. Keep them in the same visual line so equations do not shatter
      // into one-character pseudo paragraphs.
      if (Math.abs(previousBaseline - baseline) > scriptAwareTolerance) flush()
    }
    const width = Math.max(item.width || 0, fontSize * Math.max(0.35, text.length * 0.28))
    fragments.push({
      text,
      x,
      y,
      width,
      right: x + width,
      height: Math.max(fontSize, item.height || 0),
      fontSize,
      fontName: item.fontName ?? '',
      vertical
    })
    // `hasEOL` is also emitted between pieces of one displayed equation in
    // several arXiv PDFs. Baseline distance is the reliable line boundary.
  }
  flush()
  return lines.filter((line) => line.text)
}

const ocrLinesToPaperLines = (
  rawLines: PaperOcrLine[],
  pageWidth: number,
  pageHeight: number
): TextLine[] => rawLines
  .filter((line) => line.confidence >= 0.22 && line.text.trim())
  .map((line, index): TextLine => {
    const height = Math.max(5, line.height * pageHeight)
    return {
      text: line.text.replace(/\s+/gu, ' ').trim(),
      x: Math.max(0, line.x * pageWidth),
      y: Math.max(0, (1 - line.y - line.height) * pageHeight),
      width: Math.max(1, line.width * pageWidth),
      height,
      fontSize: Math.max(5, height * 0.78),
      fontName: 'VisionOCR',
      vertical: false,
      sourceOrder: index
    }
  })

const lineInContentArea = (line: TextLine, pageHeight: number): boolean =>
  !line.vertical &&
  line.y > Math.max(28, pageHeight * 0.035) &&
  line.y + line.height < pageHeight - Math.max(30, pageHeight * 0.038)

const lineLooksLikePageFurniture = (line: TextLine, pageWidth: number): boolean => {
  const text = line.text.replace(/\s+/gu, ' ').trim()
  if (!text) return true
  if (/^(?:arXiv:|©|copyright|preprint|proceedings of|correspondence to|equal contribution|\*equal contribution)/iu.test(text)) return true
  if (/^(?:page\s*)?\d{1,3}$/iu.test(text) && (line.x < pageWidth * 0.12 || line.x > pageWidth * 0.82)) return true
  if (/(?:https?:\/\/|www\.|\S+@\S+)/iu.test(text) && text.length < 180) return true
  return false
}

const lineLooksLikeTableRow = (line: TextLine): boolean => {
  const text = line.text.replace(/\s+/gu, ' ').trim()
  const numbers = (text.match(/(?:^|\s)\d+(?:\.\d+)?%?(?=\s|$)/gu) ?? []).length
  const marks = (text.match(/(?:✓|✔|✗|×|(?:^|\s)[-–—](?=\s|$))/gu) ?? []).length
  const metricArrows = (text.match(/[↑↓]/gu) ?? []).length
  const sentence = /[.!?]\s*$/u.test(text)
  const tokens = text.split(/\s+/u).filter(Boolean)
  const cellTokens = tokens.filter((token) =>
    /^(?:[A-Z][A-Z0-9_-]{1,12}|[A-Z][a-z]+(?:-[A-Z][a-z]+)+|\d+(?:\.\d+)?%?|[-–—✓✔✗×↑↓])$/u.test(token)
  ).length
  const cellGrid = tokens.length >= 5 && cellTokens / tokens.length >= 0.55
  return !sentence && (numbers >= 3 || marks >= 3 || metricArrows >= 2 || cellGrid)
}

const lineIsEligibleProse = (
  line: TextLine,
  bodyFont: number,
  pageWidth: number,
  pageHeight: number,
  headingLines: Set<TextLine>,
  captionLines: Set<TextLine>,
  algorithmRegions: AlgorithmRegion[]
): boolean => {
  if (!lineInContentArea(line, pageHeight) || headingLines.has(line) || captionLines.has(line)) return false
  if (lineLooksLikePageFurniture(line, pageWidth) || lineLooksLikeTableRow(line) || lineIsEquationNumber(line)) return false
  if (line.fontSize < bodyFont * 0.68 || line.fontSize > bodyFont * 1.48) return false
  const centerX = line.x + line.width / 2
  const centerY = line.y + line.height / 2
  if (algorithmRegions.some((region) => centerX >= region.x && centerX <= region.right && centerY >= region.y && centerY <= region.bottom)) return false
  const text = line.text.replace(/\s+/gu, ' ').trim()
  const letters = (text.match(/[A-Za-z]/gu) ?? []).length
  const words = (text.match(/[A-Za-z]{2,}/gu) ?? []).length
  return letters >= 10 && words >= 3
}

const rectInkDensity = (
  pixels: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  renderScale: number,
  rect: { x: number; y: number; width: number; height: number }
): number => {
  const left = Math.max(0, Math.floor(rect.x * renderScale))
  const top = Math.max(0, Math.floor(rect.y * renderScale))
  const right = Math.min(canvasWidth, Math.ceil((rect.x + rect.width) * renderScale))
  const bottom = Math.min(canvasHeight, Math.ceil((rect.y + rect.height) * renderScale))
  if (right <= left || bottom <= top) return 0
  const stride = Math.max(1, Math.round(renderScale * 2))
  let ink = 0
  let sampled = 0
  for (let y = top; y < bottom; y += stride) {
    for (let x = left; x < right; x += stride) {
      const offset = (y * canvasWidth + x) * 4
      const red = pixels[offset] ?? 255
      const green = pixels[offset + 1] ?? 255
      const blue = pixels[offset + 2] ?? 255
      if (Math.min(red, green, blue) < 226 || Math.max(red, green, blue) - Math.min(red, green, blue) > 20) ink += 1
      sampled += 1
    }
  }
  return ink / Math.max(1, sampled)
}

const rectHorizontalRuleScore = (
  pixels: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  renderScale: number,
  rect: { x: number; y: number; width: number; height: number }
): number => {
  const left = Math.max(0, Math.floor(rect.x * renderScale))
  const top = Math.max(0, Math.floor(rect.y * renderScale))
  const right = Math.min(canvasWidth, Math.ceil((rect.x + rect.width) * renderScale))
  const bottom = Math.min(canvasHeight, Math.ceil((rect.y + rect.height) * renderScale))
  const width = right - left
  if (width < 20 || bottom - top < 12) return 0
  const ruleRows: Array<{ y: number; run: number }> = []
  for (let y = top; y < bottom; y += 1) {
    let longest = 0
    let current = 0
    for (let x = left; x < right; x += 1) {
      const offset = (y * canvasWidth + x) * 4
      const dark = (pixels[offset + 3] ?? 0) > 32 &&
        (pixels[offset] ?? 255) + (pixels[offset + 1] ?? 255) + (pixels[offset + 2] ?? 255) < 570
      if (dark) {
        current += 1
        longest = Math.max(longest, current)
      } else {
        current = 0
      }
    }
    if (longest >= width * 0.34) ruleRows.push({ y, run: longest })
  }
  if (!ruleRows.length) return 0
  let bands = 0
  let previousY = Number.NEGATIVE_INFINITY
  let longestTotal = 0
  for (const row of ruleRows) {
    if (row.y > previousY + Math.max(1, Math.round(renderScale * 1.5))) bands += 1
    previousY = row.y
    longestTotal += row.run / width
  }
  return bands * 2 + longestTotal / Math.max(1, ruleRows.length)
}

interface VisualBounds {
  x: number
  y: number
  width: number
  height: number
}

interface ProjectionCluster {
  start: number
  end: number
  mass: number
}

const bridgedProjectionClusters = (
  values: number[],
  minimumActivity: number,
  maximumGap: number
): ProjectionCluster[] => {
  const active = values.map((value) => value >= minimumActivity)
  let cursor = 0
  while (cursor < active.length) {
    if (active[cursor]) {
      cursor += 1
      continue
    }
    let end = cursor
    while (end < active.length && !active[end]) end += 1
    if (cursor > 0 && end < active.length && end - cursor <= maximumGap) {
      for (let index = cursor; index < end; index += 1) active[index] = true
    }
    cursor = end
  }

  const result: ProjectionCluster[] = []
  cursor = 0
  while (cursor < active.length) {
    if (!active[cursor]) {
      cursor += 1
      continue
    }
    let end = cursor + 1
    while (end < active.length && active[end]) end += 1
    result.push({
      start: cursor,
      end,
      mass: values.slice(cursor, end).reduce((sum, value) => sum + value, 0)
    })
    cursor = end
  }
  return result
}

/**
 * Tighten a caption-derived figure region against the rendered page without
 * sacrificing disconnected panels. Column templates are only approximate:
 * diagrams routinely extend into the gutter, while a neighbouring figure can
 * leak a few pixels into the nominal lane. We therefore inspect a slightly
 * expanded inner edge, group nearby ink components, and keep the component
 * closest to the caption for a single-column figure. Full-width figures retain
 * every substantial component so legends and separated panels remain intact.
 */
export const refineFigureBoundsFromPixels = (
  page: Pick<PaperLayoutPage, 'width' | 'height'>,
  bounds: VisualBounds,
  captionCenterX: number,
  fullLane: boolean,
  pixels: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number
): VisualBounds => {
  if (canvasWidth < 24 || canvasHeight < 24 || pixels.length < canvasWidth * canvasHeight * 4) return bounds
  const scaleX = canvasWidth / Math.max(1, page.width)
  const scaleY = canvasHeight / Math.max(1, page.height)
  const innerExpansion = fullLane ? 0 : page.width * 0.065
  const leftLane = bounds.x + bounds.width / 2 < page.width / 2
  const expandedX = Math.max(0, bounds.x - (!fullLane && !leftLane ? innerExpansion : 0))
  const expandedRight = Math.min(page.width, bounds.x + bounds.width + (!fullLane && leftLane ? innerExpansion : 0))
  const pixelLeft = Math.max(0, Math.floor(expandedX * scaleX))
  const pixelRight = Math.min(canvasWidth, Math.ceil(expandedRight * scaleX))
  const pixelTop = Math.max(0, Math.floor(bounds.y * scaleY))
  const pixelBottom = Math.min(canvasHeight, Math.ceil((bounds.y + bounds.height) * scaleY))
  if (pixelRight - pixelLeft < 8 || pixelBottom - pixelTop < 8) return bounds

  const isInk = (x: number, y: number): boolean => {
    const offset = (y * canvasWidth + x) * 4
    if ((pixels[offset + 3] ?? 0) <= 32) return false
    const red = pixels[offset] ?? 255
    const green = pixels[offset + 1] ?? 255
    const blue = pixels[offset + 2] ?? 255
    return Math.min(red, green, blue) < 226 || Math.max(red, green, blue) - Math.min(red, green, blue) > 20
  }

  const columnInk = Array.from({ length: pixelRight - pixelLeft }, () => 0)
  for (let x = pixelLeft; x < pixelRight; x += 1) {
    let count = 0
    for (let y = pixelTop; y < pixelBottom; y += 1) if (isInk(x, y)) count += 1
    columnInk[x - pixelLeft] = count
  }
  const totalInk = columnInk.reduce((sum, value) => sum + value, 0)
  if (totalInk < 24) return bounds
  const clusters = bridgedProjectionClusters(
    columnInk,
    Math.max(2, Math.round((pixelBottom - pixelTop) * 0.0025)),
    Math.max(3, Math.round(page.width * scaleX * 0.035))
  )
  const largestMass = Math.max(0, ...clusters.map((cluster) => cluster.mass))
  const substantial = clusters.filter((cluster) =>
    cluster.end - cluster.start >= Math.max(3, Math.round(scaleX * 1.5)) &&
    cluster.mass >= Math.max(12, totalInk * 0.012, largestMass * 0.025)
  )
  if (!substantial.length) return bounds

  const captionPixelX = captionCenterX * scaleX - pixelLeft
  const kept = fullLane
    ? substantial
    : [[...substantial].sort((left, right) =>
      Math.abs((left.start + left.end) / 2 - captionPixelX) -
      Math.abs((right.start + right.end) / 2 - captionPixelX)
    )[0]]
  const keptLeft = pixelLeft + Math.min(...kept.map((cluster) => cluster.start))
  const keptRight = pixelLeft + Math.max(...kept.map((cluster) => cluster.end))

  const rowInk = Array.from({ length: pixelBottom - pixelTop }, () => 0)
  for (let y = pixelTop; y < pixelBottom; y += 1) {
    let count = 0
    for (let x = keptLeft; x < keptRight; x += 1) if (isInk(x, y)) count += 1
    rowInk[y - pixelTop] = count
  }
  const rowTotal = rowInk.reduce((sum, value) => sum + value, 0)
  const rowClusters = bridgedProjectionClusters(
    rowInk,
    Math.max(2, Math.round((keptRight - keptLeft) * 0.002)),
    Math.max(3, Math.round(page.height * scaleY * 0.02))
  )
  const largestRowMass = Math.max(0, ...rowClusters.map((cluster) => cluster.mass))
  const substantialRows = rowClusters.filter((cluster) =>
    cluster.end - cluster.start >= Math.max(2, Math.round(scaleY)) &&
    cluster.mass >= Math.max(8, rowTotal * 0.008, largestRowMass * 0.018)
  )
  if (!substantialRows.length) return bounds

  const paddingX = Math.max(2, page.width * 0.007) * scaleX
  const paddingY = Math.max(2, page.height * 0.005) * scaleY
  const refinedLeft = Math.max(0, keptLeft - paddingX)
  const refinedRight = Math.min(canvasWidth, keptRight + paddingX)
  const refinedTop = Math.max(0, pixelTop + Math.min(...substantialRows.map((cluster) => cluster.start)) - paddingY)
  const refinedBottom = Math.min(canvasHeight, pixelTop + Math.max(...substantialRows.map((cluster) => cluster.end)) + paddingY)
  if (refinedRight - refinedLeft < 8 || refinedBottom - refinedTop < 8) return bounds
  return {
    x: refinedLeft / scaleX,
    y: refinedTop / scaleY,
    width: (refinedRight - refinedLeft) / scaleX,
    height: (refinedBottom - refinedTop) / scaleY
  }
}

export const refineTableBoundsFromPixels = (
  page: Pick<PaperLayoutPage, 'width' | 'height'>,
  bounds: VisualBounds,
  pixels: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number
): VisualBounds => {
  if (canvasWidth < 24 || canvasHeight < 24 || pixels.length < canvasWidth * canvasHeight * 4) return bounds
  const scaleX = canvasWidth / Math.max(1, page.width)
  const scaleY = canvasHeight / Math.max(1, page.height)
  const left = Math.max(0, Math.floor(bounds.x * scaleX))
  const top = Math.max(0, Math.floor(bounds.y * scaleY))
  const right = Math.min(canvasWidth, Math.ceil((bounds.x + bounds.width) * scaleX))
  const bottom = Math.min(canvasHeight, Math.ceil((bounds.y + bounds.height) * scaleY))
  const width = right - left
  if (width < 24 || bottom - top < 16) return bounds

  const rows: Array<{ y: number; start: number; end: number; run: number }> = []
  const darkAt = (x: number, y: number): boolean => {
    const offset = (y * canvasWidth + x) * 4
    return pixels[offset + 3] > 32 && pixels[offset] + pixels[offset + 1] + pixels[offset + 2] < 570
  }
  for (let y = top; y < bottom; y += 1) {
    let bestStart = left
    let bestEnd = left
    let currentStart = left
    let current = 0
    let best = 0
    for (let x = left; x < right; x += 1) {
      if (darkAt(x, y)) {
        if (current === 0) currentStart = x
        current += 1
        if (current > best) {
          best = current
          bestStart = currentStart
          bestEnd = x + 1
        }
      } else {
        current = 0
      }
    }
    if (best >= width * 0.28) rows.push({ y, start: bestStart, end: bestEnd, run: best })
  }
  if (!rows.length) return bounds
  const bands: Array<{ top: number; bottom: number; start: number; end: number; run: number }> = []
  for (const row of rows) {
    const previous = bands.at(-1)
    if (previous && row.y <= previous.bottom + Math.max(1, Math.round(scaleY * 1.5))) {
      previous.bottom = row.y
      if (row.run > previous.run) Object.assign(previous, { start: row.start, end: row.end, run: row.run })
    } else {
      bands.push({ top: row.y, bottom: row.y, start: row.start, end: row.end, run: row.run })
    }
  }
  if (bands.length < 2) return bounds
  // A short caption can sit in one column even when the table spans both.
  // Follow continuous rules through the inferred gutter, but only widen if
  // two distinct bands corroborate it. Never jump across a white gutter.
  const crossing = bands.map(({ start, end, top, bottom }) => {
    let x0 = start
    let x1 = end
    for (let y = top; y <= bottom; y++) {
      let l = start
      let r = end
      if (l === left && darkAt(l, y)) while (l > 0 && darkAt(l - 1, y)) l--
      if (r === right && darkAt(r - 1, y)) while (r < canvasWidth && darkAt(r, y)) r++
      x0 = Math.min(x0, l)
      x1 = Math.max(x1, r)
    }
    return { start: x0, end: x1 }
  })
  const leftEdges = crossing.map((band) => band.start).sort((a, b) => a - b)
  const rightEdges = crossing.map((band) => band.end).sort((a, b) => b - a)
  const horizontalPadding = Math.max(2, page.width * 0.007) * scaleX
  const refinedLeft = Math.max(0, Math.min(leftEdges[1], ...bands.map((band) => band.start)) - horizontalPadding)
  const refinedRight = Math.min(canvasWidth, Math.max(rightEdges[1], ...bands.map((band) => band.end)) + horizontalPadding)
  // Horizontal rules are reliable for locating the table's left and right
  // edges, but they are not a safe vertical boundary. PDF antialiasing can
  // make a header or bottom rule too fragmented to pass the run threshold;
  // using the first/last detected rule then silently drops headers or rows.
  // Keep the caption-derived vertical extent intact and only remove lateral
  // whitespace. Completeness takes precedence over a marginally tighter crop.
  if (refinedRight - refinedLeft < 16) return bounds
  return {
    x: refinedLeft / scaleX,
    y: bounds.y,
    width: (refinedRight - refinedLeft) / scaleX,
    height: bounds.height
  }
}

const extractedBlockLooksLikeTableCells = (block: ExtractedPaperBlock): boolean => {
  if (block.kind === 'caption') return false
  const text = block.english.replace(/\s+/gu, ' ').trim()
  if (!text || /[.!?]\s*$/u.test(text)) return false
  const numericCells = (text.match(/(?:^|\s|[,{])\d+(?:\.\d+)?(?:%|[TBMK])?(?=\s|$|[,}])/gu) ?? []).length
  const ratioCells = (text.match(/\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)+/gu) ?? []).length
  const marks = (text.match(/(?:✓|✔|✗|×|(?:^|\s)[-–—](?=\s|$))/gu) ?? []).length
  const configurationCues = (text.match(/\b(?:configuration|hidden size|layers?|heads?|intermediate size|patch size|window size|attention block|channel|vocabulary|trained tokens?|vision transformer|language model|merger)\b/giu) ?? []).length
  const trainingTableCues = (text.match(/\b(?:stages?|data|tokens?|sequence length|training|image caption|knowledge|ocr|vqa|video|grounding|agent|pre-training|vit|llm)\b/giu) ?? []).length
  const taskGroupCues = (text.match(/\b(?:general|mathematics|science|coding|alignment|ocr-related|video|visual|grounding|understanding|parsing|comprehensive)\s+(?:&\s+\w+\s+)?tasks?\b/giu) ?? []).length
  const modelNames = (text.match(/\b(?:qwen(?:2(?:\.5)?|-vl)?|llama|gemini|gpt-?4o?|claude|internvl|molmo|grounding[- ]dino|aguv(?:i|is)|tinyvla|robomamba|deer-vla)\b/giu) ?? []).length
  const words = text.split(/\s+/u).length
  return numericCells >= 3 || ratioCells >= 2 || marks >= 3 || taskGroupCues >= 1 || modelNames >= 3 ||
    (configurationCues >= 2 && words <= 24) ||
    (!/[.!?]\s*$/u.test(text) && trainingTableCues >= 3 && words <= 22)
}

/**
 * Some papers place an image, prompt and generated text inside one bordered
 * example panel, with the numbered caption inside that same panel. In that
 * layout the caption is not a boundary: cropping immediately above it keeps
 * only the photograph and sends the rest of the panel through translation as
 * false body prose. Detect the enclosing raster border and preserve the whole
 * panel as one visual instead.
 */
export const boxedVisualAroundCaption = (
  page: PaperLayoutPage,
  caption: ExtractedPaperBlock,
  pixels: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  laneLeft: number,
  laneRight: number
): Pick<PaperPageVisual, 'x' | 'y' | 'width' | 'height'> | null => {
  if (canvasWidth < 24 || canvasHeight < 24 || pixels.length < canvasWidth * canvasHeight * 4) return null
  const scaleX = canvasWidth / Math.max(1, page.width)
  const scaleY = canvasHeight / Math.max(1, page.height)
  const leftLimit = Math.max(0, Math.floor(laneLeft * scaleX))
  const rightLimit = Math.min(canvasWidth - 1, Math.ceil(laneRight * scaleX))
  const topLimit = Math.max(0, Math.floor(page.height * 0.035 * scaleY))
  const bottomLimit = Math.min(canvasHeight - 1, Math.ceil(page.height * 0.94 * scaleY))
  const captionCenterX = (caption.x + caption.width / 2) * scaleX
  const captionCenterY = (caption.y + caption.height / 2) * scaleY
  const allowedGap = Math.max(1, Math.round(Math.min(scaleX, scaleY)))

  const isInk = (x: number, y: number): boolean => {
    const offset = (y * canvasWidth + x) * 4
    if ((pixels[offset + 3] ?? 0) <= 32) return false
    const red = pixels[offset] ?? 255
    const green = pixels[offset + 1] ?? 255
    const blue = pixels[offset + 2] ?? 255
    return Math.min(red, green, blue) < 205 || Math.max(red, green, blue) - Math.min(red, green, blue) > 34
  }

  interface VerticalStroke { x: number; start: number; end: number }
  const strokes: VerticalStroke[] = []
  for (let x = leftLimit; x <= rightLimit; x += 1) {
    let runStart = -1
    let lastInk = -1
    const runs: Array<{ start: number; end: number }> = []
    for (let y = topLimit; y <= bottomLimit; y += 1) {
      if (isInk(x, y)) {
        if (runStart < 0) runStart = y
        lastInk = y
      } else if (runStart >= 0 && y - lastInk > allowedGap) {
        runs.push({ start: runStart, end: lastInk })
        runStart = -1
        lastInk = -1
      }
    }
    if (runStart >= 0) runs.push({ start: runStart, end: lastInk })
    // One page can stack several boxes on exactly the same left/right border.
    // Select the run enclosing this caption, not merely the longest run in the
    // column (which may belong to a different box farther down the page).
    const enclosing = runs
      .filter((run) => run.start < captionCenterY && run.end > captionCenterY)
      .sort((left, right) => (right.end - right.start) - (left.end - left.start))[0]
    if (enclosing && enclosing.end - enclosing.start >= page.height * scaleY * 0.115) {
      strokes.push({ x, start: enclosing.start, end: enclosing.end })
    }
  }
  if (strokes.length < 2) return null

  const groups: Array<{ left: number; right: number; start: number; end: number }> = []
  for (const stroke of strokes) {
    const previous = groups.at(-1)
    if (previous && stroke.x <= previous.right + 2) {
      previous.right = stroke.x
      previous.start = Math.min(previous.start, stroke.start)
      previous.end = Math.max(previous.end, stroke.end)
    } else {
      groups.push({ left: stroke.x, right: stroke.x, start: stroke.start, end: stroke.end })
    }
  }

  const horizontalCoverage = (left: number, right: number, y: number): number => {
    const radius = Math.max(2, Math.round(scaleY * 2.5))
    let best = 0
    for (let row = Math.max(0, y - radius); row <= Math.min(canvasHeight - 1, y + radius); row += 1) {
      let count = 0
      for (let x = left; x <= right; x += 1) if (isInk(x, row)) count += 1
      best = Math.max(best, count / Math.max(1, right - left + 1))
    }
    return best
  }

  const candidates: Array<{ left: number; right: number; top: number; bottom: number; area: number }> = []
  for (const leftGroup of groups.filter((group) => group.right < captionCenterX)) {
    for (const rightGroup of groups.filter((group) => group.left > captionCenterX)) {
      const left = Math.round((leftGroup.left + leftGroup.right) / 2)
      const right = Math.round((rightGroup.left + rightGroup.right) / 2)
      const width = right - left
      if (width < page.width * scaleX * 0.18 || width > (laneRight - laneLeft) * scaleX * 1.02) continue
      const top = Math.max(leftGroup.start, rightGroup.start)
      const bottom = Math.min(leftGroup.end, rightGroup.end)
      const height = bottom - top
      if (height < page.height * scaleY * 0.115 || height > page.height * scaleY * 0.68) continue
      if (captionCenterY <= top || captionCenterY >= bottom) continue
      if (horizontalCoverage(left, right, top) < 0.48 || horizontalCoverage(left, right, bottom) < 0.48) continue
      candidates.push({ left, right, top, bottom, area: width * height })
    }
  }
  const selected = candidates.sort((left, right) => left.area - right.area)[0]
  if (!selected) return null
  const paddingX = Math.max(1, 1.5 * scaleX)
  const paddingY = Math.max(1, 1.5 * scaleY)
  const x = Math.max(0, (selected.left - paddingX) / scaleX)
  const y = Math.max(0, (selected.top - paddingY) / scaleY)
  const right = Math.min(page.width, (selected.right + paddingX + 1) / scaleX)
  const bottom = Math.min(page.height, (selected.bottom + paddingY + 1) / scaleY)
  return { x, y, width: right - x, height: bottom - y }
}

export const explicitVisualsForPage = (
  page: PaperLayoutPage,
  pageBlocks: ExtractedPaperBlock[],
  headings: PaperPageHeading[],
  pixels: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  renderScale: number
): PaperPageVisual[] => {
  const captions = pageBlocks.filter((block) => block.kind === 'caption')
  const topLimit = page.height * 0.045
  const bottomLimit = page.height * 0.94
  const margin = page.width * 0.045
  const gutter = page.width * 0.018
  const blockers = [
    ...pageBlocks.filter((block) => block.kind !== 'caption'),
    ...headings
      .filter((heading) => !extractedBlockLooksLikeTableCells({
        ...heading,
        pageNumber: page.pageNumber,
        kind: 'paragraph',
        english: heading.text,
        fontSize: heading.height,
        lineHeight: heading.height,
        backgroundColor: '#fff',
        textColor: '#111'
      }))
      .map((heading) => ({ ...heading, kind: 'heading' as const }))
  ]
  return captions.flatMap((caption): PaperPageVisual[] => {
    const identity = caption.english.trim().match(/^(figure|fig\.|table|algorithm|listing)\s*(\d+|[IVXLCDM]+)/iu)
    if (!identity) return []
    const kind: PaperPageVisual['kind'] = /^table$/iu.test(identity[1])
      ? 'table'
      : /^(?:algorithm|listing)$/iu.test(identity[1]) ? 'algorithm' : 'figure'
    const label = caption.english.slice(0, 320)
    const center = caption.x + caption.width / 2
    const fullLane = caption.width >= page.width * 0.54 ||
      (caption.x < page.width * 0.3 && caption.x + caption.width > page.width * 0.7) ||
      Math.abs(center - page.width / 2) <= page.width * 0.08
    let laneLeft = fullLane ? margin : center < page.width / 2 ? margin : page.width / 2 + gutter / 2
    let laneRight = fullLane ? page.width - margin : center < page.width / 2 ? page.width / 2 - gutter / 2 : page.width - margin
    if (!fullLane) {
      // Side-by-side visuals are not always symmetric. A wide table can extend
      // well into the nominal gutter while its smaller neighbour occupies the
      // remaining space. Split aligned captions at the actual whitespace
      // between them rather than clipping both to equal half-page columns.
      const aligned = captions.filter((candidate) =>
        candidate !== caption &&
        Math.abs((candidate.y + candidate.height / 2) - (caption.y + caption.height / 2)) <= page.height * 0.065
      )
      if (center < page.width / 2) {
        const neighbour = aligned
          .filter((candidate) => candidate.x + candidate.width / 2 > center)
          .sort((left, right) => left.x - right.x)[0]
        if (neighbour) {
          laneRight = Math.min(page.width - margin, (caption.x + caption.width + neighbour.x) / 2)
        } else {
          laneRight = Math.min(page.width - margin, Math.max(laneRight, caption.x + caption.width + page.width * 0.008))
        }
      } else {
        const neighbour = aligned
          .filter((candidate) => candidate.x + candidate.width / 2 < center)
          .sort((left, right) => right.x + right.width - left.x - left.width)[0]
        if (neighbour) {
          laneLeft = Math.max(margin, (neighbour.x + neighbour.width + caption.x) / 2)
        } else {
          laneLeft = Math.max(margin, Math.min(laneLeft, caption.x - page.width * 0.008))
        }
      }
    }
    const boxedVisual = kind === 'figure'
      ? boxedVisualAroundCaption(page, caption, pixels, canvasWidth, canvasHeight, laneLeft, laneRight)
      : null
    if (boxedVisual) {
      return [{
        label,
        kind,
        ...boxedVisual,
        sourceOrder: caption.sourceOrder ?? 0,
        disableAutoTrim: true,
        embeddedText: true
      }]
    }
    const overlapsLane = (block: { x: number; width: number }): boolean => {
      const overlap = Math.max(0, Math.min(laneRight, block.x + block.width) - Math.max(laneLeft, block.x))
      return overlap / Math.max(1, Math.min(laneRight - laneLeft, block.width)) >= 0.26
    }
    const captionBottom = caption.y + caption.height
    const figureBoundaryBlocks = blockers.filter((block) => {
      if (block.kind === 'heading') return true
      if (block.kind !== 'paragraph') return false
      const text = 'english' in block ? block.english.trim() : ''
      if (text.length < 88) return false
      const proseCues = (text.match(/\b(?:the|and|of|to|with|for|from|we|our|this|these|that|is|are|was|were|which|where)\b/giu) ?? []).length
      return /[.!?]\s*$/u.test(text) || proseCues >= 3
    })
    // PDF text extraction may collapse several table cells into an ordinary
    // paragraph (for example Qwen2.5-VL's "Full Attention Block Indexes"
    // row). Such a row is part of the table, not the prose boundary above it.
    // Excluding cell-like blocks here keeps the crop anchored at the actual
    // introductory paragraph and preserves the table's first section.
    const spatialBlockers = kind === 'figure'
      ? figureBoundaryBlocks
      : kind === 'table'
        // Equations and short recovered rows inside a table (for example
        // "Temperature=0") are table content, not crop boundaries. Stop only
        // at a real section heading or substantial prose outside the table.
        ? figureBoundaryBlocks
        : blockers
    const nextCaption = captions
      .filter((candidate) => candidate !== caption && overlapsLane(candidate) && candidate.y >= captionBottom + 1)
      .sort((left, right) => left.y - right.y)[0]
    const nextHeading = headings
      .filter((heading) => overlapsLane(heading) && heading.y >= captionBottom + 1)
      .sort((left, right) => left.y - right.y)[0]
    const nearestAbove = spatialBlockers
      .filter((block) => overlapsLane(block) && block.y + block.height <= caption.y - 1)
      .sort((left, right) => right.y + right.height - left.y - left.height)[0]
    const nearestBelow = spatialBlockers
      .filter((block) => overlapsLane(block) && block.y >= captionBottom + 1)
      .sort((left, right) => left.y - right.y)[0]
    const edge = Math.max(1.5, page.height * 0.002)
    const above = {
      x: laneLeft,
      y: Math.max(topLimit, (nearestAbove?.y ?? topLimit) + (nearestAbove?.height ?? 0) + edge),
      width: laneRight - laneLeft,
      height: 0
    }
    above.height = Math.max(0, caption.y - edge - above.y)
    const below = {
      x: laneLeft,
      y: Math.min(bottomLimit, captionBottom + edge),
      width: laneRight - laneLeft,
      height: Math.max(0, Math.min(bottomLimit, (nearestBelow?.y ?? bottomLimit) - edge) - (captionBottom + edge))
    }
    if (kind === 'table' || kind === 'algorithm') {
      // Table/algorithm text is itself represented by PDF glyphs. Treating
      // those glyphs as a blocking paragraph cuts the crop at its first row.
      // Their true lower boundary is the next caption/section/body paragraph
      // (or page body edge), which preserves the whole multi-row object while
      // preventing a top-captioned table from swallowing later prose.
      const structuralBottom = Math.min(
        bottomLimit,
        nextCaption?.y ?? bottomLimit,
        nextHeading?.y ?? bottomLimit,
        nearestBelow?.y ?? bottomLimit
      )
      below.height = Math.max(0, structuralBottom - edge - below.y)
    }
    const minimumHeight = page.height * (kind === 'algorithm' ? 0.055 : 0.035)
    let candidates = [above, below].filter((rect) => rect.height >= minimumHeight)
    if (!candidates.length) {
      // When vector labels inside a figure make whitespace segmentation
      // ambiguous, reserve a deliberately generous region. A little white
      // space is harmless; a missing panel is not.
      const fallbackHeight = page.height * (kind === 'figure' ? 0.42 : 0.18)
      candidates = kind === 'figure'
        ? [{ x: laneLeft, y: Math.max(topLimit, caption.y - fallbackHeight), width: laneRight - laneLeft, height: Math.min(fallbackHeight, caption.y - topLimit) }]
        : [{ x: laneLeft, y: Math.min(bottomLimit, captionBottom + edge), width: laneRight - laneLeft, height: Math.min(fallbackHeight, bottomLimit - captionBottom - edge) }]
    }
    candidates = candidates.filter((rect) => rect.height >= minimumHeight)
    if (!candidates.length) return []
    const scored = candidates.map((rect) => ({ rect, density: rectInkDensity(pixels, canvasWidth, canvasHeight, renderScale, rect) }))
    const preferred = kind === 'figure' ? above : below
    const preferredEntry = scored.find((entry) => entry.rect === preferred)
    const densest = [...scored].sort((left, right) => right.density - left.density)[0]
    // Respect common caption placement unless the opposite side contains much
    // stronger raster evidence. The complete whitespace-bounded region is kept
    // deliberately: no later auto-trim is allowed to cut off panels or tables.
    const ruled = kind === 'table'
      ? candidates
        .map((rect) => ({ rect, score: rectHorizontalRuleScore(pixels, canvasWidth, canvasHeight, renderScale, rect) }))
        .sort((left, right) => right.score - left.score)[0]
      : null
    const preferredRuleScore = kind === 'table'
      ? rectHorizontalRuleScore(pixels, canvasWidth, canvasHeight, renderScale, preferred)
      : 0
    const selected = preferredRuleScore >= 4
      ? preferred
      : ruled && ruled.score >= 4
        ? ruled.rect
      : preferredEntry && preferredEntry.density >= densest.density * 0.6
        ? preferredEntry.rect
        : densest.rect
    if (selected.height < minimumHeight) return []
    const refined = kind === 'figure'
      ? refineFigureBoundsFromPixels(page, selected, center, fullLane, pixels, canvasWidth, canvasHeight)
      : kind === 'table'
        ? refineTableBoundsFromPixels(page, selected, pixels, canvasWidth, canvasHeight)
        : selected
    return [{
      label,
      kind,
      ...refined,
      sourceOrder: caption.sourceOrder ?? 0,
      hideCaption: kind === 'algorithm',
      disableAutoTrim: true,
      embeddedText: kind === 'table' || kind === 'algorithm',
      inkAnchor: selected === above ? 'bottom' : 'top'
    }]
  }).filter((visual, index, all) => {
    const identity = visual.label.match(/^(?:figure|fig\.|table|algorithm|listing)\s*(?:\d+|[IVXLCDM]+)/iu)?.[0].toLocaleLowerCase()
    return all.findIndex((candidate) => candidate.label.toLocaleLowerCase().startsWith(identity ?? visual.label.toLocaleLowerCase())) === index
  })
}

interface PdfOperatorListLike {
  fnArray: number[]
  argsArray: unknown[]
}

type PdfMatrix = [number, number, number, number, number, number]

const transformedPoint = (matrix: PdfMatrix, x: number, y: number): [number, number] => [
  matrix[0] * x + matrix[2] * y + matrix[4],
  matrix[1] * x + matrix[3] * y + matrix[5]
]

const matrixProduct = (left: PdfMatrix, right: PdfMatrix): PdfMatrix => [
  left[0] * right[0] + left[2] * right[1],
  left[1] * right[0] + left[3] * right[1],
  left[0] * right[2] + left[2] * right[3],
  left[1] * right[2] + left[3] * right[3],
  left[0] * right[4] + left[2] * right[5] + left[4],
  left[1] * right[4] + left[3] * right[5] + left[5]
]

const rectangleOverlapRatio = (
  left: { x: number; y: number; width: number; height: number },
  right: { x: number; y: number; width: number; height: number }
): number => {
  const width = Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x))
  const height = Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y))
  const intersection = width * height
  return intersection / Math.max(1, Math.min(left.width * left.height, right.width * right.height))
}

/**
 * Recover prominent raster figures even when the paper provides no Figure/Table
 * caption. Academic PDFs often place a full-width overview graphic directly
 * below the abstract. Caption-only discovery cannot see it, although the PDF
 * still exposes an exact image placement through its drawing operators.
 */
export const embeddedImageVisualsForPage = (
  page: PaperLayoutPage,
  operatorList: PdfOperatorListLike,
  viewportTransform: PdfMatrix,
  pageBlocks: ExtractedPaperBlock[],
  headings: PaperPageHeading[],
  explicitVisuals: PaperPageVisual[]
): PaperPageVisual[] => {
  const stack: PdfMatrix[] = []
  let current: PdfMatrix = [1, 0, 0, 1, 0, 0]
  const candidates: Array<{ x: number; y: number; width: number; height: number; operatorOrder: number }> = []

  operatorList.fnArray.forEach((operation, operatorOrder) => {
    if (operation === OPS.save) {
      stack.push([...current] as PdfMatrix)
      return
    }
    if (operation === OPS.restore) {
      current = stack.pop() ?? [1, 0, 0, 1, 0, 0]
      return
    }
    if (operation === OPS.transform) {
      const args = operatorList.argsArray[operatorOrder]
      if (Array.isArray(args) && args.length >= 6 && args.slice(0, 6).every((value) => Number.isFinite(value))) {
        current = matrixProduct(current, args.slice(0, 6) as PdfMatrix)
      }
      return
    }
    if (operation !== OPS.paintImageXObject && operation !== OPS.paintInlineImageXObject) return

    const display = matrixProduct(viewportTransform, current)
    const corners = [
      transformedPoint(display, 0, 0),
      transformedPoint(display, 1, 0),
      transformedPoint(display, 0, 1),
      transformedPoint(display, 1, 1)
    ]
    const left = Math.max(0, Math.min(...corners.map(([x]) => x)))
    const top = Math.max(0, Math.min(...corners.map(([, y]) => y)))
    const right = Math.min(page.width, Math.max(...corners.map(([x]) => x)))
    const bottom = Math.min(page.height, Math.max(...corners.map(([, y]) => y)))
    const width = right - left
    const height = bottom - top
    const areaRatio = width * height / Math.max(1, page.width * page.height)

    // Ignore logos, inline icons and scanned whole-page backgrounds. The latter
    // would reproduce untranslated body text in the Chinese reading view.
    if (areaRatio < 0.035 || areaRatio > 0.78) return
    if (width < page.width * 0.22 || height < page.height * 0.075) return
    candidates.push({ x: left, y: top, width, height, operatorOrder })
  })

  return candidates
    .filter((candidate, index, all) =>
      explicitVisuals.every((visual) => rectangleOverlapRatio(candidate, visual) < 0.48) &&
      all.findIndex((other) => rectangleOverlapRatio(candidate, other) >= 0.92) === index
    )
    .map((candidate): PaperPageVisual => {
      const anchors = [...pageBlocks, ...headings]
        .filter((anchor) => anchor.y + anchor.height <= candidate.y + page.height * 0.01)
        .sort((left, right) => right.y + right.height - left.y - left.height)
      const nearest = anchors[0]
      const sourceOrder = Number.isFinite(nearest?.sourceOrder)
        ? (nearest?.sourceOrder as number) + 0.5
        : candidate.operatorOrder + 0.5
      return {
        label: `原论文第 ${page.pageNumber} 页未编号图`,
        kind: 'figure',
        x: candidate.x,
        y: candidate.y,
        width: candidate.width,
        height: candidate.height,
        sourceOrder,
        hideCaption: true,
        disableAutoTrim: true
      }
    })
}

const appendixRestartLine = (lines: TextLine[], pageWidth: number, pageHeight: number): TextLine | null => {
  if (!lines.length) return null
  const bodyFont = bodyFontFor(lines)
  return lines.find((line) => {
    const text = normalizePdfHeading(line.text)
    if (!text || line.vertical || line.y > pageHeight * 0.38) return false
    if (/^(?:appendix|supplementary material)(?:\s|$)/iu.test(text)) return true
    const lettered = text.match(/^([A-Z])(?:\.(\d+(?:\.\d+)*))?\.?\s+([A-Z][^.!?]{2,120})$/u)
    if (!lettered) return false
    const typographicHeading = fontLooksEmphasized(line.fontName) || line.fontSize >= bodyFont * 1.12
    const leftAligned = line.x <= pageWidth * 0.38
    return typographicHeading && leftAligned
  }) ?? null
}

export const extractPaperLayout = async (
  pdfPath: string,
  sourceDirectory: string,
  renderScale = 2,
  options: PaperLayoutOptions = {}
): Promise<PaperLayoutResult> => {
  const imageDirectory = join(sourceDirectory, 'paper-pages')
  mkdirSync(imageDirectory, { recursive: true })
  const task = getDocument({
    data: new Uint8Array(readFileSync(pdfPath)),
    disableFontFace: true,
    useSystemFonts: true
  })
  const pdf = await task.promise
  // pdf.js' Node canvas renderer cannot decode every image format embedded by
  // arXiv (notably JPEG 2000 / JPXDecode). Poppler is used for the visible page
  // bitmap when available, while pdf.js remains responsible for text geometry.
  // This preserves the original PDF and prevents large figures from becoming
  // blank in the English reader. The canvas render remains a portable fallback.
  const popplerRenderedPages = await renderPaperPagesWithPoppler(
    pdfPath,
    imageDirectory,
    pdf.numPages,
    renderScale
  )
  const pages: PaperLayoutPage[] = []
  const blocks: ExtractedPaperBlock[] = []
  const allText: string[] = []
  let inReferences = false

  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1 })
      const rendered = page.getViewport({ scale: renderScale })
      const canvas = createCanvas(Math.ceil(rendered.width), Math.ceil(rendered.height))
      const context = canvas.getContext('2d')
      const fileName = `page-${String(pageNumber).padStart(3, '0')}.png`
      const pageImagePath = join(imageDirectory, fileName)
      if (popplerRenderedPages.has(pageNumber)) {
        const image = await loadImage(pageImagePath)
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
      } else {
        await page.render({ canvas: canvas as never, canvasContext: context as never, viewport: rendered }).promise
        writeFileSync(join(imageDirectory, fileName), canvas.toBuffer('image/png'))
      }
      const pageLayout: PaperLayoutPage = {
        pageNumber,
        width: viewport.width,
        height: viewport.height,
        imageAsset: `paper-pages/${fileName}`,
        headings: [],
        visuals: []
      }
      pages.push(pageLayout)

      let lines = await extractPaperLines(page)
      let usedOcr = false
      const embeddedLetters = lines.reduce((count, line) => count + (line.text.match(/[A-Za-z]/gu) ?? []).length, 0)
      if (embeddedLetters < 80 && options.ocrPage) {
        try {
          const ocr = await options.ocrPage(join(imageDirectory, fileName))
          const recovered = ocrLinesToPaperLines(ocr.lines, viewport.width, viewport.height)
          const recoveredLetters = recovered.reduce((count, line) => count + (line.text.match(/[A-Za-z]/gu) ?? []).length, 0)
          if (recoveredLetters > embeddedLetters * 1.35 && recoveredLetters >= 80) {
            lines = recovered
            usedOcr = true
          }
        } catch {
          // Keep the embedded text layer and expose the low-coverage warning.
        }
      }
      allText.push(`[Page ${pageNumber}]\n${lines.map((line) => line.text).join('\n')}`)
      let entersReferencesAfterPage = false
      const referenceHeading = lines.find((line) => isPaperReferencesHeading(line.text))
      if (inReferences) {
        const appendix = appendixRestartLine(lines, viewport.width, viewport.height)
        if (appendix) {
          lines = lines.filter((line) => line.y + line.height >= appendix.y - 0.5)
          inReferences = false
        } else {
          pageLayout.coverage = {
            eligibleCharacters: 0,
            emittedCharacters: 0,
            recoveredCharacters: 0,
            ratio: 1,
            usedOcr,
            warnings: []
          }
          page.cleanup()
          continue
        }
      } else if (referenceHeading) {
        const appendix = appendixRestartLine(
          lines.filter((line) => line.y > referenceHeading.y + referenceHeading.height),
          viewport.width,
          viewport.height
        )
        const beforeReferences = lines.filter((line) => line.y + line.height < referenceHeading.y - 0.5)
        const afterAppendix = appendix
          ? lines.filter((line) => line.y + line.height >= appendix.y - 0.5)
          : []
        lines = [...beforeReferences, ...afterAppendix]
        entersReferencesAfterPage = !appendix
        if (!lines.length) {
          inReferences = entersReferencesAfterPage
          pageLayout.coverage = {
            eligibleCharacters: 0,
            emittedCharacters: 0,
            recoveredCharacters: 0,
            ratio: 1,
            usedOcr,
            warnings: []
          }
          page.cleanup()
          continue
        }
      } else if (paperPageStartsReferences(lines.map((line) => line.text))) {
        inReferences = true
        pageLayout.coverage = {
          eligibleCharacters: 0,
          emittedCharacters: 0,
          recoveredCharacters: 0,
          ratio: 1,
          usedOcr,
          warnings: []
        }
        page.cleanup()
        continue
      }
      const pageBlockStart = blocks.length
      const bodyFont = bodyFontFor(lines)
      const captionClusters = captionClustersFor(lines, bodyFont)
      const captionLines = new Set(captionClusters.keys())
      const detectedHeadings = lines
        .map((line) => ({ line, heading: paperHeadingFromLine(line, bodyFont, viewport.width) }))
        .filter((entry): entry is { line: TextLine; heading: PaperPageHeading } =>
          Boolean(entry.heading) && !captionLines.has(entry.line)
        )
      const headingLines = new Set(detectedHeadings.map((entry) => entry.line))
      pageLayout.headings = detectedHeadings.map((entry) => entry.heading)
      const equationClusters = equationClustersFor(lines, bodyFont, viewport.width)
      const emittedEquationClusters = new Set<TextLine[]>()
      const algorithmRegions = algorithmRegionsFor(lines, bodyFont, viewport.width, viewport.height)
      const emittedCaptionClusters = new Set<TextLine[]>()
      const paragraphs: Paragraph[] = []
      let current: Paragraph | null = null
      const flush = (): void => {
        if (current?.lines.length) paragraphs.push(current)
        current = null
      }

      for (const line of lines) {
        const captionCluster = captionClusters.get(line)
        if (captionCluster) {
          flush()
          if (!emittedCaptionClusters.has(captionCluster)) {
            paragraphs.push({ lines: captionCluster, kind: 'caption' })
            emittedCaptionClusters.add(captionCluster)
          }
          continue
        }
        const isCandidate = lineInContentArea(line, viewport.height) &&
          line.fontSize >= bodyFont * 0.74 &&
          line.fontSize <= bodyFont * 1.42 &&
          !headingLines.has(line) &&
          !lineLooksLikePageFurniture(line, viewport.width)
        const isEquation = lineInContentArea(line, viewport.height) &&
          lineLooksLikeEquation(line, bodyFont)
        const equationCluster = equationClusters.get(line)
        if (equationCluster) {
          flush()
          if (!emittedEquationClusters.has(equationCluster)) {
            paragraphs.push({ lines: equationCluster, kind: 'equation' })
            emittedEquationClusters.add(equationCluster)
          }
          continue
        }
        if (isEquation && current) {
          current.lines.push(line)
          continue
        }
        if (isEquation && lineCanContinueStandaloneEquation(line, bodyFont)) {
          const previous = paragraphs.at(-1)
          const previousLine = previous?.lines.at(-1)
          if (previous?.kind === 'equation' && previousLine &&
            line.y - (previousLine.y + previousLine.height) <= bodyFont * 2.2) {
            previous.lines.push(line)
            continue
          }
        }
        if (isEquation && !isCandidate) {
          if (current) {
            current.lines.push(line)
          }
          continue
        }
        if (!isCandidate) {
          flush()
          continue
        }
        if (!current || !canFollow(current, line, bodyFont)) {
          flush()
          current = { lines: [line], kind: 'paragraph' }
        } else {
          current.lines.push(line)
        }
      }
      flush()

      // Coverage recovery: every prose-like source line must either belong to
      // an emitted paragraph/equation/caption or be explicitly classified as
      // furniture, heading, table/algorithm content. This second pass recovers
      // page-top continuations, smaller-font body text, and short final lines
      // that the primary paragraph heuristic could not safely join.
      const initiallyAssigned = new Set(paragraphs.flatMap((paragraph) => paragraph.lines))
      const eligibleLines = lines.filter((line) => lineIsEligibleProse(
        line, bodyFont, viewport.width, viewport.height, headingLines, captionLines, algorithmRegions
      ))
      const recoveredLines = new Set<TextLine>()
      let recovered: Paragraph | null = null
      const flushRecovered = (): void => {
        if (!recovered?.lines.length) return
        const text = paragraphText(recovered.lines)
        const words = (text.match(/[A-Za-z]{2,}/gu) ?? []).length
        const sentenceEvidence = /[.!?:;]\s*$/u.test(text) ||
          /\b(?:the|and|of|to|with|for|from|we|our|this|these|is|are|was|were|can|using)\b/iu.test(text)
        if (words >= 4 && (text.length >= 28 || sentenceEvidence)) {
          paragraphs.push(recovered)
          recovered.lines.forEach((line) => recoveredLines.add(line))
        }
        recovered = null
      }
      for (const line of eligibleLines) {
        if (initiallyAssigned.has(line)) {
          flushRecovered()
          continue
        }
        if (!recovered || !canFollow(recovered, line, bodyFont)) {
          flushRecovered()
          recovered = { lines: [line], kind: 'paragraph' }
        } else {
          recovered.lines.push(line)
        }
      }
      flushRecovered()

      const pixelData = context.getImageData(0, 0, canvas.width, canvas.height).data
      const paragraphInsideAlgorithm = (paragraph: Paragraph): boolean => {
        if (paragraph.kind === 'caption') return false
        const centerX = median(paragraph.lines.map((line) => line.x + line.width / 2))
        const centerY = median(paragraph.lines.map((line) => line.y + line.height / 2))
        return algorithmRegions.some((region) =>
          centerX >= region.x && centerX <= region.right && centerY >= region.y && centerY <= region.bottom
        )
      }
      const equationContainsSubstantialProse = (paragraph: Paragraph): boolean => {
        if (paragraph.kind !== 'equation') return false
        const text = paragraphText(paragraph.lines)
        const proseWords = (text.match(/[A-Za-z]{4,}/gu) ?? []).length
        return proseWords >= 5
      }
      const rescuedMixedEquationParagraphs = new Set<Paragraph>()
      for (const paragraph of paragraphs) {
        if (equationContainsSubstantialProse(paragraph)) {
          rescuedMixedEquationParagraphs.add(paragraph)
          paragraph.kind = 'paragraph'
        }
      }
      const firstBodyAnchorY = Math.min(
        ...lines.filter((line) => /^(?:abstract\b|(?:[IVXLCDM]+|\d+(?:\.\d+)*)\.?\s+introduction\b)/iu.test(normalizePdfHeading(line.text)))
          .map((line) => line.y),
        Number.POSITIVE_INFINITY
      )
      const paragraphIsFrontMatter = (paragraph: Paragraph): boolean => {
        if (pageNumber !== 1 || !Number.isFinite(firstBodyAnchorY)) return false
        const bottom = Math.max(...paragraph.lines.map((line) => line.y + line.height))
        const text = paragraphText(paragraph.lines)
        return bottom < firstBodyAnchorY - bodyFont * 0.45 && !/^abstract\b/iu.test(text)
      }
      const equationIsVisualLabels = (paragraph: Paragraph): boolean => {
        if (paragraph.kind !== 'equation') return false
        const text = paragraphText(paragraph.lines)
        if (textHasTrailingEquationNumber(text)) return false
        const numberCount = (text.match(/\b\d+(?:\.\d+)?\b/gu) ?? []).length
        const repeatedAssignments = (text.match(/\b[A-Za-z]+\s*=\s*\d+(?:\.\d+)?/gu) ?? []).length
        const centerY = median(paragraph.lines.map((line) => line.y + line.height / 2))
        const nearbyCaption = paragraphs.find((candidate) => {
          if (candidate.kind !== 'caption') return false
          const caption = paragraphText(candidate.lines)
          if (!/^(?:figure|fig\.|table)(?:\s|:)/iu.test(caption)) return false
          const captionY = Math.min(...candidate.lines.map((line) => line.y))
          return centerY < captionY && captionY - centerY <= viewport.height * 0.48
        })
        if (!nearbyCaption) return false
        if (numberCount >= 3 || repeatedAssignments >= 2) return true

        // Charts frequently expose each axis/legend label as a separate text
        // item ("interval = 1", "interval = 3", ...). Individually they look
        // like equations, but a group of short assignments immediately above
        // one visual caption belongs to the image and must not enter the
        // translation queue.
        const captionY = Math.min(...nearbyCaption.lines.map((line) => line.y))
        const shortAssignment = (candidate: Paragraph): boolean => {
          if (candidate.kind !== 'equation') return false
          const candidateText = paragraphText(candidate.lines)
          if (candidateText.length > 64 || textHasTrailingEquationNumber(candidateText)) return false
          const candidateY = median(candidate.lines.map((line) => line.y + line.height / 2))
          return candidateY < captionY && captionY - candidateY <= viewport.height * 0.48 &&
            /\b[A-Za-z][A-Za-z\s_-]{0,28}=\s*\d+(?:\.\d+)?\b/u.test(candidateText)
        }
        return shortAssignment(paragraph) && paragraphs.filter(shortAssignment).length >= 2
      }
      const emittedParagraphs = paragraphs.filter((paragraph) =>
        !paragraphIsFrontMatter(paragraph) && !paragraphInsideAlgorithm(paragraph) && !equationIsVisualLabels(paragraph) &&
        (paragraph.kind !== 'paragraph' || rescuedMixedEquationParagraphs.has(paragraph) || paragraphIsBodyProse(paragraph))
      )
      for (const paragraph of emittedParagraphs) {
        const x = Math.max(0, Math.min(...paragraph.lines.map((line) => line.x)) - 0.9)
        const y = Math.max(0, Math.min(...paragraph.lines.map((line) => line.y)) - 0.8)
        const right = Math.min(viewport.width, Math.max(...paragraph.lines.map((line) => line.x + line.width)) + 0.9)
        const bottom = Math.min(viewport.height, Math.max(...paragraph.lines.map((line) => line.y + line.height)) + 0.9)
        const fontSize = median(paragraph.lines.map((line) => line.fontSize))
        const gaps = paragraph.lines.slice(1).map((line, index) => line.y - paragraph.lines[index].y)
        const lineHeight = Math.max(fontSize * 1.08, median(gaps) || fontSize * 1.18)
        const rect = { x, y, width: right - x, height: bottom - y }
        blocks.push({
          pageNumber,
          kind: paragraph.kind,
          english: paragraphText(paragraph.lines),
          ...rect,
          fontSize,
          lineHeight,
          backgroundColor: sampleBackground(pixelData, canvas.width, canvas.height, renderScale, rect),
          textColor: '#171a18',
          sourceOrder: Math.min(...paragraph.lines.map((line) => line.sourceOrder ?? Number.MAX_SAFE_INTEGER))
        })
      }

      // A second, geometry-based guard runs after blocks are materialized.
      // It catches charts whose labels were separated into independent PDF
      // text objects too far apart to be grouped during paragraph analysis.
      for (let index = pageBlockStart + 1; index < blocks.length; index += 1) {
        const previous = blocks[index - 1]
        const current = blocks[index]
        if (
          previous.pageNumber === pageNumber && current.pageNumber === pageNumber &&
          previous.kind === 'paragraph' && current.kind === 'paragraph' &&
          /[A-Za-z]-$/u.test(previous.english.trim()) && /^[a-z]/u.test(current.english.trim())
        ) {
          const left = previous.english.trimEnd().slice(0, -1)
          const right = current.english.trimStart()
          const x = Math.min(previous.x, current.x)
          const y = Math.min(previous.y, current.y)
          const rightEdge = Math.max(previous.x + previous.width, current.x + current.width)
          const bottom = Math.max(previous.y + previous.height, current.y + current.height)
          Object.assign(previous, {
            english: `${left}${right}`,
            x,
            y,
            width: rightEdge - x,
            height: bottom - y
          })
          blocks.splice(index, 1)
          index -= 1
        }
      }
      const normalizedPageBlocks = blocks.slice(pageBlockStart)
      const visualCaptions = normalizedPageBlocks.filter((block) =>
        block.kind === 'caption' && /^(?:figure|fig\.|table)(?:\s|:)/iu.test(block.english)
      )
      const labelsByCaption = new Map<ExtractedPaperBlock, ExtractedPaperBlock[]>()
      for (const block of normalizedPageBlocks) {
        if (block.kind !== 'equation' || block.english.length > 64 || textHasTrailingEquationNumber(block.english)) continue
        if (!/\b[A-Za-z][A-Za-z\s_-]{0,28}=\s*\d+(?:\.\d+)?\b/u.test(block.english)) continue
        const caption = visualCaptions
          .filter((candidate) => candidate.y > block.y && candidate.y - block.y <= viewport.height * 0.48)
          .sort((left, right) => left.y - right.y)[0]
        if (!caption) continue
        labelsByCaption.set(caption, [...(labelsByCaption.get(caption) ?? []), block])
      }
      const visualLabelBlocks = new Set(
        [...labelsByCaption.values()].filter((group) => group.length >= 2).flat()
      )
      if (visualLabelBlocks.size) {
        for (let index = blocks.length - 1; index >= pageBlockStart; index -= 1) {
          if (visualLabelBlocks.has(blocks[index])) blocks.splice(index, 1)
        }
      }
      const pageBlocks = blocks.slice(pageBlockStart)
      const explicitVisuals = explicitVisualsForPage(
        pageLayout,
        pageBlocks,
        pageLayout.headings ?? [],
        pixelData,
        canvas.width,
        canvas.height,
        renderScale
      )
      const codeVisuals: PaperPageVisual[] = algorithmRegions
        .filter((region) => region.preserveVisual && region.label)
        .map((region) => ({
          label: region.label as string,
          kind: 'algorithm',
          x: region.x,
          y: region.y,
          width: Math.max(1, region.right - region.x),
          height: Math.max(1, region.bottom - region.y),
          sourceOrder: region.sourceOrder ?? 0,
          hideCaption: true,
          disableAutoTrim: true
        }))
      const anchoredVisuals = [...explicitVisuals, ...codeVisuals]
      let embeddedVisuals: PaperPageVisual[] = []
      try {
        const operatorList = await page.getOperatorList()
        embeddedVisuals = embeddedImageVisualsForPage(
          pageLayout,
          operatorList,
          viewport.transform as PdfMatrix,
          pageBlocks,
          pageLayout.headings ?? [],
          anchoredVisuals
        )
      } catch {
        // Text and caption-based extraction remain usable if a malformed PDF
        // does not expose a readable drawing operator list.
      }
      pageLayout.visuals = [...anchoredVisuals, ...embeddedVisuals].sort((left, right) => left.y - right.y)
      const embeddedTextVisuals = (pageLayout.visuals ?? []).filter((visual) => visual.embeddedText)
      if (embeddedTextVisuals.length) {
        for (let index = blocks.length - 1; index >= pageBlockStart; index -= 1) {
          const block = blocks[index]
          if (block.kind === 'caption') continue
          const centerX = block.x + block.width / 2
          const centerY = block.y + block.height / 2
          if (embeddedTextVisuals.some((visual) =>
            centerX >= visual.x && centerX <= visual.x + visual.width &&
            centerY >= visual.y && centerY <= visual.y + visual.height
          )) blocks.splice(index, 1)
        }
      }
      const finallyEmittedLines = new Set(emittedParagraphs.flatMap((paragraph) => paragraph.lines))
      const intentionallyVisualLines = new Set(paragraphs
        .filter((paragraph) => paragraphInsideAlgorithm(paragraph) || equationIsVisualLabels(paragraph) || paragraphLooksLikeTable(paragraph))
        .flatMap((paragraph) => paragraph.lines))
      const lineCoveredByVisual = (line: TextLine): boolean => {
        const centerX = line.x + line.width / 2
        const centerY = line.y + line.height / 2
        return (pageLayout.visuals ?? []).some((visual) =>
          centerX >= visual.x && centerX <= visual.x + visual.width &&
          centerY >= visual.y && centerY <= visual.y + visual.height
        )
      }
      const firstEmittedBodyY = Math.min(
        ...emittedParagraphs.filter((paragraph) => paragraph.kind === 'paragraph')
          .flatMap((paragraph) => paragraph.lines.map((line) => line.y)),
        Number.POSITIVE_INFINITY
      )
      const auditedEligibleLines = eligibleLines.filter((line) =>
        !lineCoveredByVisual(line) &&
        !intentionallyVisualLines.has(line) &&
        !(pageNumber === 1 && !finallyEmittedLines.has(line) && line.y < firstEmittedBodyY) &&
        !(!finallyEmittedLines.has(line) && line.text.length < 90 && !/[.!?:;]\s*$/u.test(line.text))
      )
      const eligibleCharacters = auditedEligibleLines.reduce((count, line) => count + line.text.length, 0)
      const emittedCharacters = auditedEligibleLines
        .filter((line) => finallyEmittedLines.has(line))
        .reduce((count, line) => count + line.text.length, 0)
      const recoveredCharacters = auditedEligibleLines
        .filter((line) => recoveredLines.has(line) && finallyEmittedLines.has(line))
        .reduce((count, line) => count + line.text.length, 0)
      const ratio = eligibleCharacters ? emittedCharacters / eligibleCharacters : 1
      const warnings: string[] = []
      if (embeddedLetters < 80 && !usedOcr) warnings.push('本页嵌入文字层不足，且本地 OCR 未能补全')
      if (ratio < 0.985) {
        const missed = auditedEligibleLines.filter((line) => !finallyEmittedLines.has(line)).slice(0, 3)
        warnings.push(`正文覆盖率 ${(ratio * 100).toFixed(1)}%；待复核：${missed.map((line) => line.text.slice(0, 72)).join(' / ')}`)
      }
      const captionIdentities = new Set(pageBlocks
        .filter((block) => block.kind === 'caption')
        .map((block) => block.english.match(/^(?:figure|fig\.|table|algorithm|listing)\s*(?:\d+|[IVXLCDM]+)/iu)?.[0].toLocaleLowerCase())
        .filter(Boolean))
      const visualIdentities = new Set((pageLayout.visuals ?? []).map((visual) =>
        visual.label.match(/^(?:figure|fig\.|table|algorithm|listing)\s*(?:\d+|[IVXLCDM]+)/iu)?.[0].toLocaleLowerCase()
      ))
      if ([...captionIdentities].some((identity) => !visualIdentities.has(identity))) {
        warnings.push('至少一个图表标题已识别，但未找到安全的完整图表区域')
      }
      pageLayout.coverage = {
        eligibleCharacters,
        emittedCharacters,
        recoveredCharacters,
        ratio,
        usedOcr,
        warnings
      }
      if (entersReferencesAfterPage) inReferences = true
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }

  return { pages, blocks, text: allText.join('\n\n') }
}
