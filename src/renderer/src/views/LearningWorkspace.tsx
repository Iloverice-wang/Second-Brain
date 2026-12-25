import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Bold,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  ExternalLink,
  FileDown,
  GripVertical,
  Highlighter,
  Link2,
  Languages,
  LoaderCircle,
  MessageCircleQuestion,
  MessageSquareText,
  Mic,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Square,
  StopCircle,
  Underline,
  Eraser,
  X
} from 'lucide-react'
import { createPortal } from 'react-dom'
import katex from 'katex'
import type {
  BrowserState,
  CardDecision,
  ChatEvent,
  ChatMessage,
  KnowledgeCard,
  KnowledgeCardDraft,
  KnowledgeCardSummary,
  PaperLayoutPage,
  PaperReadingData,
  PaperReadingBlock,
  Source,
  SourceDetail,
  SourceKnowledgeDrafts
} from '../../../shared/types'
import { toKnowledgeMarkdown } from '../../../shared/knowledge-body'
import { renameKnowledgeDraft } from '../../../shared/knowledge-draft'
import { errorMessage, formatDate, highlightKnowledgeTerms, platformLabel } from '../utils'
import { KnowledgeBodyView } from '../components/KnowledgeBodyView'
import { AssistantMarkdown } from '../components/AssistantMarkdown'
import { appendSpeechTranscript, encodeMonoWav } from '../speech-input'
import { isWebWorkspace, sourceAssetTransport } from '../asset-transport'

interface Props {
  sourceId: string
  initialQuote: string | null
  onOpenSource: (source: Source | string, quote?: string | null) => void
  onOpenCard: (card: KnowledgeCard | string) => void
  onBack: () => void
  onOpenSettings: () => void
  notify: (message: string, tone?: 'neutral' | 'success' | 'error') => void
}

const emptyBrowserState: BrowserState = {
  visible: false,
  url: '',
  canGoBack: false,
  canGoForward: false,
  loading: false
}

interface CompletionCandidate {
  id: string
  draft: KnowledgeCardDraft
  decision: CardDecision
  selected: boolean
  expanded: boolean
}

type ReadingViewMode = 'original' | 'reader' | 'chinese'

const implicitSelectionQuestion = '请解释这段引用，帮助我理解。'
const defaultAiPaneWidth = 408
const minimumAiPaneWidth = 320
const maximumAiPaneWidth = 720
const minimumSourcePaneWidth = 520
const aiPaneWidthStorageKey = 'zhiji:learning-ai-pane-width'
const maximumSpeechRecordingMs = 120_000

type SpeechInputState = 'idle' | 'requesting' | 'recording' | 'transcribing'

interface ActiveSpeechRecording {
  stream: MediaStream
  context: AudioContext
  source: MediaStreamAudioSourceNode
  processor: ScriptProcessorNode
  chunks: Float32Array[]
  sampleRate: number
  startedAt: number
}

const escapePaperText = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')

const citationPattern = /(\[(?:\d+[a-z]?(?:\s*[,;–—-]\s*\d+[a-z]?)*|[^\]]*?\b(?:19|20)\d{2}[a-z]?)\]|\((?:[^()]|\([^()]*\)){0,90}\b(?:19|20)\d{2}[a-z]?(?:[^()]|\([^()]*\)){0,40}\)|https?:\/\/\S+|doi:\s*\S+)/giu

const citationPaperHtml = (value: string): string => {
  let cursor = 0
  let html = ''
  for (const match of value.matchAll(citationPattern)) {
    const index = match.index ?? 0
    html += escapePaperText(value.slice(cursor, index))
    html += `<span class="paper-inline-citation">${escapePaperText(match[0])}</span>`
    cursor = index + match[0].length
  }
  return html + escapePaperText(value.slice(cursor))
}

export const paperTranslationHtml = (value: string): string => {
  const mathPattern = /(\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$|(?<!\$)\$(?!\$)[^\n$]+?(?<!\$)\$(?!\$))/gu
  let cursor = 0
  let html = ''
  for (const match of value.matchAll(mathPattern)) {
    const index = match.index ?? 0
    html += citationPaperHtml(value.slice(cursor, index))
    const token = match[0]
    const display = token.startsWith('\\[') || token.startsWith('$$')
    const latex = token.startsWith('\\')
      ? token.slice(2, -2)
      : token.slice(display ? 2 : 1, display ? -2 : -1)
    html += katex.renderToString(latex.trim(), {
      displayMode: display,
      throwOnError: false,
      strict: 'ignore',
      output: 'htmlAndMathml'
    })
    cursor = index + token.length
  }
  return html + citationPaperHtml(value.slice(cursor))
}

export const paperEquationHtml = (value: string): string => {
  const trimmed = value.trim()
  const display = trimmed.match(/^(?:\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$)$/u)
  const inline = trimmed.match(/^\\\(([\s\S]*?)\\\)$/u)
  const latex = (display?.[1] ?? display?.[2] ?? inline?.[1] ?? trimmed).trim()
  return katex.renderToString(latex, {
    displayMode: true,
    throwOnError: false,
    strict: 'ignore',
    output: 'htmlAndMathml'
  })
}

export const paperBlockGapBefore = (
  previous: PaperReadingBlock | null,
  current: PaperReadingBlock,
  pageWidth: number
): number => {
  if (!previous) return current.kind === 'equation' ? 18 : 0
  const overlap = Math.max(0, Math.min(previous.x + previous.width, current.x + current.width) - Math.max(previous.x, current.x))
  const sameLane = overlap / Math.max(1, Math.min(previous.width, current.width)) >= 0.42 ||
    Math.abs((previous.x + previous.width / 2) - (current.x + current.width / 2)) <= pageWidth * 0.13
  if (!sameLane || current.y <= previous.y) return current.kind === 'equation' ? 22 : 12
  const physicalGap = current.y - (previous.y + previous.height)
  const baseLine = Math.max(previous.lineHeight, current.lineHeight, 1)
  if (physicalGap <= baseLine * 0.65) return current.kind === 'equation' ? 14 : 0
  if (physicalGap <= baseLine * 1.35) return current.kind === 'equation' ? 20 : 10
  return Math.min(44, Math.max(current.kind === 'equation' ? 24 : 18, Math.round(physicalGap * 1.25)))
}

export interface PaperVisualSlice {
  label: string
  kind?: 'figure' | 'table' | 'algorithm'
  sourceOrder?: number
  captionHtml?: string
  hideCaption?: boolean
  disableAutoTrim?: boolean
  embeddedText?: boolean
  inkAnchor?: 'top' | 'bottom'
  x: number
  y: number
  width: number
  height: number
}

export interface PaperPixelBounds {
  x: number
  y: number
  width: number
  height: number
}

interface StructuredPaperItem {
  kind: 'heading' | 'paragraph' | 'visual'
  order: number
  key: string
  heading?: string
  headingLevel?: 2 | 3
  block?: PaperReadingBlock & { chineseHtml: string; runInHeading?: string }
  visual?: PaperVisualSlice
  gapBefore?: number
  continuation?: boolean
  equationContinuation?: boolean
}

interface StructuredPaperPage {
  page: PaperLayoutPage
  items: StructuredPaperItem[]
}

const normalizePaperSearchText = (value: string): string => value
  .replace(/-\s+/g, '')
  .toLocaleLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim()

export const shouldRenderPaperPageHeading = (
  pageNumber: number,
  heading: string,
  documentTitle: string
): boolean => {
  if (pageNumber !== 1) return true
  const normalizedHeading = normalizePaperSearchText(heading)
  const normalizedTitle = normalizePaperSearchText(documentTitle)
  return !normalizedTitle || normalizedHeading !== normalizedTitle
}

export const paperTitleHeadingIndexes = (
  pageNumber: number,
  headings: Array<{ text: string }>,
  documentTitle: string
): Set<number> => {
  const matches = new Set<number>()
  if (pageNumber !== 1) return matches
  const normalizedTitle = normalizePaperSearchText(documentTitle)
  if (!normalizedTitle) return matches
  const structuralStart = headings.findIndex((heading) =>
    /^(?:abstract|(?:\d+(?:\.\d+)*)\.?\s+introduction)$/iu.test(heading.text.replace(/\s+/gu, ' ').trim())
  )
  const limit = structuralStart >= 0 ? structuralStart : headings.length
  for (let start = 0; start < limit; start += 1) {
    let combined = ''
    for (let end = start; end < limit; end += 1) {
      combined = `${combined} ${headings[end].text}`.trim()
      const normalizedCombined = normalizePaperSearchText(combined)
      if (normalizedCombined === normalizedTitle) {
        for (let index = start; index <= end; index += 1) matches.add(index)
        return matches
      }
      if (!normalizedTitle.startsWith(normalizedCombined)) break
    }
  }
  return matches
}

export interface PaperHeadingInfo {
  text: string
  level: 2 | 3
}

const repairPdfSmallCaps = (value: string): string => value
  .replace(/\b([A-Z])\s+(?=[A-Z]{2,}\b)/g, '$1')
  .replace(/\s+/g, ' ')
  .trim()

export const paperHeadingInfo = (value: string): PaperHeadingInfo | null => {
  const raw = value.replace(/\s+/g, ' ').trim()
  if (!raw || raw.length > 130) return null
  const text = repairPdfSmallCaps(raw)
  if (/^(?:abstract|introduction|background|related work|method(?:ology)?|approach|experiments?|results?|discussion|conclusion|limitations?|acknowledg(?:e)?ments?|references|appendix|supplementary material)$/i.test(text)) {
    return { text, level: 2 }
  }
  const romanNumbered = text.match(/^([IVXLCDM]+)\.\s+([^.!?,;]{2,110})$/u)
  if (romanNumbered) return { text, level: 2 }
  const numbered = text.match(/^(\d+(?:\.\d+)*)\.?\s+(\p{L}[^.!?,;]{1,109})$/u)
  if (numbered) {
    const marker = numbered[1]
    const title = numbered[2]
    // Affiliation lines and chart ticks often begin with a number too. A real
    // section label does not contain another standalone numeric marker.
    if (/(?:^|\s)\d+(?:\s|$)/u.test(title)) return null
    // Quantities extracted from figures/abstracts (for example
    // "3.6 million navigation data samples") are prose, not subsection
    // markers. Numbered English headings start with a title-cased word.
    if (/^\p{Ll}/u.test(title)) return null
    return { text, level: /^\d+\.\d+/u.test(marker) ? 3 : 2 }
  }
  if (/^[A-Z](?:\.\d+)*\.\s+[^.!?]{2,110}$/u.test(text)) {
    return { text, level: 3 }
  }
  return null
}

const paperRunInMinorWords = new Set([
  'a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'the', 'to', 'via', 'with'
])

export const paperRunInHeading = (value: string): string | null => {
  const text = repairPdfSmallCaps(value.replace(/\s+/g, ' ').trim())
  const match = text.match(/^([A-Z][^.]{2,78}\.)\s+\S/u)
  if (!match) return null
  const heading = match[1]
  const words = heading.slice(0, -1).split(/\s+/u).filter(Boolean)
  if (words.length < 2 || words.length > 10) return null
  const significant = words.filter((word) => !paperRunInMinorWords.has(word.toLocaleLowerCase()))
  const titleLike = significant.filter((word) => /^[A-Z0-9Α-Ω][\p{L}\p{N}'’+\-–—]*$/u.test(word))
  if (!significant.length || titleLike.length / significant.length < 0.72) return null
  return heading
}

export const stripTranslatedRunInHeading = (value: string): string => {
  const text = value.trim()
  const match = text.match(/^([^，,；;!?！？\n]{2,60}?[。.:：])\s*([\s\S]{20,})$/u)
  return match ? match[2].trimStart() : text
}

export const translatedPaperRunInHeading = (value: string): string | null => {
  const text = value.trim()
  const match = text.match(/^([^，,；;!?！？\n]{2,60}?)[。.:：]\s*[\s\S]{20,}$/u)
  return match?.[1]?.trim() || null
}

export const paperRunInHeadingLabel = (englishHeading: string, translatedText: string): string => {
  const english = englishHeading.replace(/[。.:：]\s*$/u, '').trim()
  const translated = translatedPaperRunInHeading(translatedText)
  if (!translated || normalizePaperSearchText(translated) === normalizePaperSearchText(english)) return english
  return `${translated}（${english}）`
}

export const paperBlocksContinueSentence = (
  previous: PaperReadingBlock,
  current: PaperReadingBlock
): boolean => (previous.pageNumber === current.pageNumber || current.pageNumber === previous.pageNumber + 1) &&
  previous.kind === 'paragraph' &&
  current.kind === 'paragraph' &&
  !/[.!?。！？]$/u.test(previous.english.trim().replace(/['"”’)}]+$/u, '')) &&
  /^[a-z]/u.test(current.english.trim())

export const paperBlockDocumentOrders = (
  blocks: PaperReadingBlock[],
  pageText: string
): Map<number, number> => {
  const ordered = [...blocks].sort((left, right) => left.index - right.index)
  const normalizedPage = normalizePaperSearchText(pageText)
  const exact = ordered.map((block) => {
    const needle = normalizePaperSearchText(block.english).slice(0, 64)
    return needle ? normalizedPage.indexOf(needle) : -1
  })
  const result = new Map<number, number>()
  for (let position = 0; position < ordered.length; position += 1) {
    if ((exact[position] ?? -1) >= 0) {
      result.set(ordered[position].index, exact[position])
      continue
    }
    let previous = position - 1
    while (previous >= 0 && (exact[previous] ?? -1) < 0) previous -= 1
    let next = position + 1
    while (next < ordered.length && (exact[next] ?? -1) < 0) next += 1
    if (previous >= 0 && next < ordered.length) {
      const progress = (position - previous) / (next - previous)
      result.set(ordered[position].index, exact[previous] + (exact[next] - exact[previous]) * progress)
    } else if (previous >= 0) {
      result.set(ordered[position].index, exact[previous] + (position - previous) / 100)
    } else if (next < ordered.length) {
      result.set(ordered[position].index, exact[next] - (next - position) / 100)
    } else {
      result.set(ordered[position].index, position)
    }
  }
  return result
}

const paperPageTexts = (content: string): Map<number, string> => {
  const pages = new Map<number, string>()
  for (const match of content.matchAll(/\[Page\s+(\d+)\]\s*\n([\s\S]*?)(?=\n\s*\n\[Page\s+\d+\]|$)/g)) {
    pages.set(Number(match[1]), match[2]?.trim() ?? '')
  }
  return pages
}

const paperVisualLabels = (pageText: string): string[] => pageText
  .split(/\n+/)
  .map((line) => line.replace(/\s+/g, ' ').trim())
  .filter((line) => /^(?:figure|fig\.|table|algorithm)\s*(?:\d+|[IVXLCDM]+)[.:]?\s+/iu.test(line))
  .map((line) => line.slice(0, 220))

export const paperBlockLooksLikeTable = (block: PaperReadingBlock): boolean => {
  if (block.kind !== 'paragraph') return false
  const text = block.english.replace(/\s+/g, ' ').trim()
  const symbolCells = (text.match(/(?:✓|✔|✗|×|(?:^|\s)[-–—](?=\s|$))/gu) ?? []).length
  const numericCells = (text.match(/\b\d+(?:\.\d+)?%?/gu) ?? []).length
  const tableCues = (text.match(/\b(?:method|success rate|average|avg\.?|frequency|token count|horizon|input|data|spatial|object|goal|long)\b/giu) ?? []).length
  const trainingTableCues = (text.match(/\b(?:stages?|data|tokens?|sequence length|training|image caption|knowledge|ocr|vqa|video|grounding|agent|pre-training|vit|llm)\b/giu) ?? []).length
  const proseSentences = (text.match(/[.!?](?=\s|$)/gu) ?? []).length
  const wordCount = text.split(/\s+/u).length
  // Citations are common in ordinary Related Work prose, especially when PDF
  // extraction collapses a whole column into one paragraph. They are not table
  // evidence. Repeated cell-like marks are; tables without them are located from
  // their caption geometry below instead of guessing from prose.
  if (proseSentences >= 2 && wordCount >= 40) return false
  return symbolCells >= 3 ||
    (numericCells >= 8 && (tableCues >= 2 || (proseSentences === 0 && wordCount <= 34))) ||
    (proseSentences === 0 && trainingTableCues >= 3 && wordCount <= 22)
}

export const paperBlockCoveredByVisual = (
  block: Pick<PaperReadingBlock, 'x' | 'y' | 'width' | 'height'>,
  visual: PaperVisualSlice
): boolean => {
  const centerX = block.x + block.width / 2
  const centerY = block.y + block.height / 2
  return centerX >= visual.x && centerX <= visual.x + visual.width &&
    centerY >= visual.y && centerY <= visual.y + visual.height
}

const paperVisualIdentity = (value: string): string | null => {
  const match = value.trim().match(/^(figure|fig\.|table|algorithm|listing)\s*([\dIVXLCDM]+)/iu)
  if (!match) return null
  const kind = /^fig/iu.test(match[1]) ? 'figure' : match[1].toLocaleLowerCase()
  return `${kind}:${match[2].toLocaleUpperCase()}`
}

export const uniquePaperCaptionBlocks = (blocks: PaperReadingBlock[]): PaperReadingBlock[] => {
  const identities = new Set<string>()
  return blocks
    .filter((block) => block.kind === 'caption')
    .sort((left, right) => left.index - right.index)
    .filter((block) => {
      const identity = paperVisualIdentity(block.english)
      if (!identity) return false
      if (identities.has(identity)) return false
      identities.add(identity)
      return true
    })
}

export const paperVisualInkBounds = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  anchor?: 'top' | 'bottom'
): PaperPixelBounds | null => {
  if (width < 12 || height < 12 || pixels.length < width * height * 4) return null
  const rowInk = new Uint32Array(height)
  const columnInk = new Uint32Array(width)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      if (pixels[offset + 3] <= 32) continue
      const red = pixels[offset] ?? 255
      const green = pixels[offset + 1] ?? 255
      const blue = pixels[offset + 2] ?? 255
      const darkest = Math.min(red, green, blue)
      const lightest = Math.max(red, green, blue)
      const visibleInk = darkest < 244 || (lightest - darkest > 15 && darkest < 251)
      if (!visibleInk) continue
      rowInk[y] += 1
      columnInk[x] += 1
    }
  }
  const minimumRowInk = Math.max(2, Math.floor(width * 0.0025))
  const minimumColumnInk = Math.max(2, Math.floor(height * 0.0025))
  let activeRows = Array.from(rowInk, (count, index) => count >= minimumRowInk ? index : -1).filter((index) => index >= 0)
  if (anchor && activeRows.length) {
    // Table rows often have wider blank bands than figure internals. Treat
    // those rows as one visual, while still separating prose/headings that sit
    // noticeably farther from the figure or table.
    const gapLimit = Math.max(8, Math.min(18, Math.round(height * 0.09)))
    const bands: Array<{ start: number; end: number; ink: number }> = []
    for (const row of activeRows) {
      const previous = bands.at(-1)
      if (previous && row - previous.end <= gapLimit) {
        previous.end = row
        previous.ink += rowInk[row] ?? 0
      } else {
        bands.push({ start: row, end: row, ink: rowInk[row] ?? 0 })
      }
    }
    const substantial = bands.filter((band) => {
      const bandHeight = band.end - band.start + 1
      return bandHeight >= height * 0.045 || (bandHeight >= 3 && band.ink >= width * 0.7)
    })
    const selected = anchor === 'bottom' ? substantial.at(-1) : substantial[0]
    if (selected) {
      activeRows = activeRows.filter((row) => row >= selected.start && row <= selected.end)
      columnInk.fill(0)
      for (const y of activeRows) {
        for (let x = 0; x < width; x += 1) {
          const offset = (y * width + x) * 4
          if (pixels[offset + 3] <= 32) continue
          const red = pixels[offset] ?? 255
          const green = pixels[offset + 1] ?? 255
          const blue = pixels[offset + 2] ?? 255
          const darkest = Math.min(red, green, blue)
          const lightest = Math.max(red, green, blue)
          if (darkest < 244 || (lightest - darkest > 15 && darkest < 251)) columnInk[x] += 1
        }
      }
    }
  }
  const activeColumns = Array.from(columnInk, (count, index) => count >= minimumColumnInk ? index : -1).filter((index) => index >= 0)
  if (!activeRows.length || !activeColumns.length) return null
  const padding = Math.max(3, Math.round(Math.min(width, height) * 0.012))
  const x = Math.max(0, (activeColumns[0] ?? 0) - padding)
  const y = Math.max(0, (activeRows[0] ?? 0) - padding)
  const right = Math.min(width, (activeColumns.at(-1) ?? width - 1) + padding + 1)
  const bottom = Math.min(height, (activeRows.at(-1) ?? height - 1) + padding + 1)
  if (right - x < width * 0.08 || bottom - y < height * 0.05) return null
  return { x, y, width: right - x, height: bottom - y }
}

export const paperTableBottomRule = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number
): number | null => {
  if (width < 8 || height < 8 || pixels.length < width * height * 4) return null
  const ruleRows: number[] = []
  for (let y = 0; y < height; y += 1) {
    let longestRun = 0
    let currentRun = 0
    let darkPixels = 0
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      const dark = pixels[offset + 3] > 32 && pixels[offset] + pixels[offset + 1] + pixels[offset + 2] < 570
      if (dark) {
        darkPixels += 1
        currentRun += 1
        longestRun = Math.max(longestRun, currentRun)
      } else {
        currentRun = 0
      }
    }
    if (longestRun >= width * 0.42 && darkPixels >= width * 0.36) ruleRows.push(y)
  }
  if (!ruleRows.length) return null
  const bottom = ruleRows.at(-1) ?? 0
  // A top border alone is not enough evidence. Academic tables have at least
  // one separator/bottom rule well inside the proposed crop.
  if (bottom < height * 0.28) return null
  return Math.min(height, bottom + 4)
}

export const inferPaperVisualSlices = (
  page: PaperLayoutPage,
  blocks: PaperReadingBlock[],
  labels: string[]
): PaperVisualSlice[] => {
  if (!labels.length) return []
  const top = page.height * 0.06
  const bottom = page.height * 0.93
  const margin = page.width * 0.045
  const gutter = page.width * 0.018
  const columnWidth = (page.width - margin * 2 - gutter) / 2
  const tableBlocks = blocks.filter(paperBlockLooksLikeTable).sort((left, right) => left.y - right.y)
  const captionBlocks = uniquePaperCaptionBlocks(blocks).sort((left, right) => left.y - right.y)
  const usedTableBlocks = new Set<number>()
  const usedLabels = new Set<number>()

  const visualAdjacentToCaption = (
    caption: PaperReadingBlock,
    label: string,
    kind: 'figure' | 'table' | 'algorithm'
  ): PaperVisualSlice | null => {
    // Captions are a reliable anchor, but venues disagree about table-caption
    // placement and figures vary greatly in height. Build both adjacent free
    // regions from the actual PDF text geometry instead of assuming a fixed
    // direction or aspect ratio. The raster pass below trims their whitespace.
    const xPadding = page.width * 0.014
    let x = Math.max(margin, caption.x - xPadding)
    let right = Math.min(page.width - margin, caption.x + caption.width + xPadding)
    const captionBottom = caption.y + caption.height
    if (kind === 'algorithm') {
      const laneCenter = caption.x + caption.width / 2
      const laneLeft = laneCenter < page.width / 2 ? margin : page.width / 2 + gutter / 2
      const laneRight = laneCenter < page.width / 2 ? page.width / 2 - gutter / 2 : page.width - margin
      const nextBlock = blocks
        .filter((block) => block.index !== caption.index && block.y >= captionBottom && block.x + block.width / 2 >= laneLeft && block.x + block.width / 2 <= laneRight)
        .sort((left, rightBlock) => left.y - rightBlock.y)[0]
      const end = Math.min(bottom, (nextBlock?.y ?? bottom) - page.height * 0.012)
      if (end - caption.y < page.height * 0.08) return null
      return {
        label,
        hideCaption: true,
        disableAutoTrim: true,
        x: laneLeft,
        y: Math.max(top, caption.y - page.height * 0.008),
        width: laneRight - laneLeft,
        height: end - Math.max(top, caption.y - page.height * 0.008)
      }
    }
    const initiallyOverlapsLane = (block: PaperReadingBlock): boolean => {
      const overlap = Math.max(0, Math.min(right, block.x + block.width) - Math.max(x, block.x))
      return overlap / Math.max(1, Math.min(right - x, block.width)) >= 0.24
    }
    const nearbyTableAnchor = kind === 'table'
      ? tableBlocks
        .filter(initiallyOverlapsLane)
        .map((block) => {
          const center = block.y + block.height / 2
          const blockSide = center < caption.y ? 'above' as const : 'below' as const
          const distance = blockSide === 'above' ? caption.y - (block.y + block.height) : block.y - captionBottom
          return { block, blockSide, distance: Math.max(0, distance) }
        })
        .filter((entry) => entry.distance <= page.height * 0.18)
        .sort((left, rightBlock) => left.distance - rightBlock.distance)[0]
      : undefined
    // Extracted table cells give us a second geometric signal. Union their
    // horizontal extent with the caption lane so the outer columns cannot be
    // clipped when a caption is narrower than its table.
    if (nearbyTableAnchor) {
      x = Math.max(margin, Math.min(x, nearbyTableAnchor.block.x - xPadding))
      right = Math.min(page.width - margin, Math.max(right, nearbyTableAnchor.block.x + nearbyTableAnchor.block.width + xPadding))
    }
    const overlapsLane = (block: PaperReadingBlock): boolean => {
      const overlap = Math.max(0, Math.min(right, block.x + block.width) - Math.max(x, block.x))
      return overlap / Math.max(1, Math.min(right - x, block.width)) >= 0.24
    }
    const blockers = blocks.filter((block) =>
      block.index !== caption.index && !paperBlockLooksLikeTable(block) && overlapsLane(block)
    )
    const nearestAbove = blockers
      .filter((block) => block.y + block.height <= caption.y + page.height * 0.006)
      .sort((left, rightBlock) => (rightBlock.y + rightBlock.height) - (left.y + left.height))[0]
    const nearestBelow = blockers
      .filter((block) => block.y >= captionBottom - page.height * 0.006)
      .sort((left, rightBlock) => left.y - rightBlock.y)[0]
    // Leave only a hairline gap at the caption boundary. Larger padding clipped
    // bottom legends such as Figure 4's “Inference Efficiency” label and Figure
    // 5's panel names. Raster segmentation removes any remaining caption ink.
    const edgePadding = Math.max(1, page.height * 0.002)
    const above = {
      start: Math.max(top, (nearestAbove ? nearestAbove.y + nearestAbove.height : top) + edgePadding),
      end: Math.max(top, caption.y - edgePadding)
    }
    const below = {
      start: Math.min(bottom, captionBottom + edgePadding),
      end: Math.min(bottom, (nearestBelow?.y ?? bottom) - edgePadding)
    }
    const aboveHeight = above.end - above.start
    const belowHeight = below.end - below.start
    const minimumHeight = page.height * 0.035

    let side: 'above' | 'below' = 'above'
    if (kind === 'table') {
      side = nearbyTableAnchor?.blockSide ?? (aboveHeight >= belowHeight ? 'above' : 'below')
    } else if (aboveHeight < minimumHeight && belowHeight >= minimumHeight) {
      side = 'below'
    }

    let selected = side === 'above' ? above : below
    if (selected.end - selected.start < minimumHeight) {
      const alternative = side === 'above' ? below : above
      if (alternative.end - alternative.start < minimumHeight) return null
      selected = alternative
    }
    return {
      label,
      inkAnchor: side === 'above' ? 'bottom' : 'top',
      x,
      y: selected.start,
      width: right - x,
      height: selected.end - selected.start
    }
  }

  const captionFigureVisuals = labels.flatMap((label, labelIndex): PaperVisualSlice[] => {
    if (!/^(?:figure|fig\.)\s*(?:\d+|[IVXLCDM]+)\b/iu.test(label)) return []
    const normalizedLabel = normalizePaperSearchText(label).slice(0, 72)
    const caption = captionBlocks.find((block) => normalizePaperSearchText(block.english).startsWith(normalizedLabel))
    if (!caption) return []
    const visual = visualAdjacentToCaption(caption, label, 'figure')
    if (!visual) return []
    usedLabels.add(labelIndex)
    return [visual]
  })

  const captionTableVisuals = labels.flatMap((label, labelIndex): PaperVisualSlice[] => {
    if (!/^table\s*(?:\d+|[IVXLCDM]+)\b/iu.test(label)) return []
    const normalizedLabel = normalizePaperSearchText(label).slice(0, 72)
    const caption = captionBlocks.find((block) => normalizePaperSearchText(block.english).startsWith(normalizedLabel))
    if (!caption) return []
    const visual = visualAdjacentToCaption(caption, label, 'table')
    if (!visual) return []
    usedLabels.add(labelIndex)
    return [visual]
  })

  const captionAlgorithmVisuals = labels.flatMap((label, labelIndex): PaperVisualSlice[] => {
    if (!/^algorithm\s*(?:\d+|[IVXLCDM]+)\b/iu.test(label)) return []
    const normalizedLabel = normalizePaperSearchText(label).slice(0, 72)
    const caption = captionBlocks.find((block) => normalizePaperSearchText(block.english).startsWith(normalizedLabel))
    if (!caption) return []
    const visual = visualAdjacentToCaption(caption, label, 'algorithm')
    if (!visual) return []
    usedLabels.add(labelIndex)
    return [visual]
  })

  const legacyTableVisuals = labels.flatMap((label, labelIndex): PaperVisualSlice[] => {
    if (usedLabels.has(labelIndex) || !/^table\s*(?:\d+|[IVXLCDM]+)\b/iu.test(label)) return []
    const blockIndex = tableBlocks.findIndex((_block, index) => !usedTableBlocks.has(index))
    if (blockIndex < 0) return []
    const block = tableBlocks[blockIndex]
    usedTableBlocks.add(blockIndex)
    usedLabels.add(labelIndex)
    const x = Math.max(margin, block.x - page.width * 0.012)
    const right = Math.min(page.width - margin, block.x + block.width + page.width * 0.012)
    const y = Math.max(top, block.y - page.height * 0.085)
    const end = Math.min(bottom, block.y + block.height + page.height * 0.012)
    return [{ label, hideCaption: true, x, y, width: right - x, height: Math.max(1, end - y) }]
  })
  const remainingLabels = labels.filter((_label, index) => !usedLabels.has(index))
  const layoutBlocks = blocks.filter((block) => !paperBlockLooksLikeTable(block))
  const lanes = [
    { x: margin, width: page.width - margin * 2, lane: 'full' },
    { x: margin, width: columnWidth, lane: 'left' },
    { x: margin + columnWidth + gutter, width: columnWidth, lane: 'right' }
  ]
  const gaps = lanes.flatMap((lane) => {
    const laneRight = lane.x + lane.width
    const intervals = layoutBlocks
      .filter((block) => {
        const overlap = Math.max(0, Math.min(laneRight, block.x + block.width) - Math.max(lane.x, block.x))
        return overlap / Math.max(1, Math.min(lane.width, block.width)) >= 0.55
      })
      .map((block) => ({ start: Math.max(top, block.y - 5), end: Math.min(bottom, block.y + block.height + 5) }))
      .filter((entry) => entry.end > entry.start)
      .sort((left, right) => left.start - right.start)
    const merged: Array<{ start: number; end: number }> = []
    for (const interval of intervals) {
      const previous = merged.at(-1)
      if (previous && interval.start <= previous.end + 5) previous.end = Math.max(previous.end, interval.end)
      else merged.push({ ...interval })
    }
    const candidates: Array<{ start: number; end: number; x: number; width: number; score: number; lane: string }> = []
    let cursor = top
    for (const interval of merged) {
      const height = interval.start - cursor
      if (height >= page.height * 0.075 && height <= page.height * 0.42) {
        candidates.push({ ...lane, start: cursor, end: interval.start, score: height * lane.width })
      }
      cursor = Math.max(cursor, interval.end)
    }
    const tailHeight = bottom - cursor
    if (tailHeight >= page.height * 0.075 && tailHeight <= page.height * 0.42) {
      candidates.push({ ...lane, start: cursor, end: bottom, score: tailHeight * lane.width })
    }
    return candidates
  })
  const selected = gaps
    .sort((left, right) => right.score - left.score)
    .filter((candidate, index, all) => !all.slice(0, index).some((kept) => {
      const xOverlap = Math.max(0, Math.min(candidate.x + candidate.width, kept.x + kept.width) - Math.max(candidate.x, kept.x))
      const yOverlap = Math.max(0, Math.min(candidate.end, kept.end) - Math.max(candidate.start, kept.start))
      const overlapArea = xOverlap * yOverlap
      const candidateArea = candidate.width * (candidate.end - candidate.start)
      return overlapArea / Math.max(1, candidateArea) > 0.72
    }))
    .slice(0, remainingLabels.length)
    .sort((left, right) => left.start - right.start)
  // Never fall back to a whole PDF page. A missed figure is recoverable; copying
  // an entire page duplicates untranslated body text in the Chinese reader.
  if (!selected.length) return [...captionFigureVisuals, ...captionTableVisuals, ...captionAlgorithmVisuals, ...legacyTableVisuals].sort((left, right) => left.y - right.y)
  const inferred = selected.map((gap, index) => ({
    label: remainingLabels[index] ?? `原论文第 ${page.pageNumber} 页图表`,
    x: gap.x,
    y: Math.max(0, gap.start - 8),
    width: gap.width,
    height: Math.min(page.height - gap.start, gap.end - gap.start + 16)
  }))
  return [...captionFigureVisuals, ...captionTableVisuals, ...captionAlgorithmVisuals, ...legacyTableVisuals, ...inferred].sort((left, right) => left.y - right.y)
}

function PaperVisualFigure({
  sourceId,
  page,
  visual,
  layoutVersion
}: {
  sourceId: string
  page: PaperLayoutPage
  visual: PaperVisualSlice
  layoutVersion: number
}) {
  const asset = page.imageAsset.split('/').map(encodeURIComponent).join('/')
  const cropKey = `${sourceId}:${layoutVersion}:${page.pageNumber}:${visual.label}:${visual.x}:${visual.y}:${visual.width}:${visual.height}`
  const [detectedCrop, setDetectedCrop] = useState<{ key: string; bounds: PaperPixelBounds } | null>(null)
  const [fullPage, setFullPage] = useState(false)
  const crop = fullPage ? { x: 0, y: 0, width: page.width, height: page.height } :
    detectedCrop?.key === cropKey ? detectedCrop.bounds : visual

  const refineVisualCrop = (image: HTMLImageElement): void => {
    if (visual.disableAutoTrim) return
    if (!image.naturalWidth || !image.naturalHeight) return
    const scaleX = image.naturalWidth / page.width
    const scaleY = image.naturalHeight / page.height
    const sourceX = Math.max(0, Math.floor(visual.x * scaleX))
    const sourceY = Math.max(0, Math.floor(visual.y * scaleY))
    const sourceWidth = Math.min(image.naturalWidth - sourceX, Math.max(1, Math.ceil(visual.width * scaleX)))
    const sourceHeight = Math.min(image.naturalHeight - sourceY, Math.max(1, Math.ceil(visual.height * scaleY)))
    const canvas = document.createElement('canvas')
    canvas.width = sourceWidth
    canvas.height = sourceHeight
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return
    try {
      context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, sourceWidth, sourceHeight)
      const ink = paperVisualInkBounds(
        context.getImageData(0, 0, sourceWidth, sourceHeight).data,
        sourceWidth,
        sourceHeight,
        visual.inkAnchor
      )
      if (!ink) return
      setDetectedCrop({
        key: cropKey,
        bounds: {
          x: visual.x + ink.x / scaleX,
          y: visual.y + ink.y / scaleY,
          width: Math.min(visual.width, ink.width / scaleX),
          height: Math.min(visual.height, ink.height / scaleY)
        }
      })
    } catch {
      // Keep the complete geometry crop when canvas sampling is unavailable.
    }
  }
  return (
    <figure className="paper-visual-figure">
      <button type="button" data-reader-exclude className="text-button" aria-pressed={fullPage}
        onClick={() => setFullPage(!fullPage)}>
        {fullPage ? '返回图表' : `查看原页 · ${page.pageNumber}`}
      </button>
      <div className="paper-visual-crop" style={{ aspectRatio: `${crop.width} / ${crop.height}` }}>
        <img
          src={sourceAssetTransport(`zhiji-asset://source/${sourceId}/${asset}?v=${layoutVersion}`)}
          alt={visual.label}
          crossOrigin="anonymous"
          onLoad={(event) => refineVisualCrop(event.currentTarget)}
          style={{
            width: `${(page.width / crop.width) * 100}%`,
            left: `${(-crop.x / crop.width) * 100}%`,
            top: `${(-crop.y / crop.height) * 100}%`
          }}
        />
      </div>
      {!visual.hideCaption ? (
        <figcaption
          className={visual.captionHtml ? 'translated' : undefined}
          {...(visual.captionHtml
            ? { dangerouslySetInnerHTML: { __html: visual.captionHtml } }
            : { children: visual.label })}
        />
      ) : null}
    </figure>
  )
}

function OriginalPaperBlockView({
  block,
  pageWidth,
  pageHeight
}: {
  block: PaperReadingBlock
  pageWidth: number
  pageHeight: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const fit = (): void => {
      const page = element.offsetParent as HTMLElement | null
      if (!page) return
      element.style.fontSize = `${block.fontSize * (page.clientWidth / pageWidth)}px`
    }
    fit()
    const observer = new ResizeObserver(fit)
    if (element.offsetParent) observer.observe(element.offsetParent)
    return () => observer.disconnect()
  }, [block.fontSize, pageWidth])
  const lineRatio = Math.max(1.05, Math.min(1.55, block.lineHeight / Math.max(1, block.fontSize)))
  return (
    <div
      ref={ref}
      className="original-paper-text-block"
      style={{
        left: `${(block.x / pageWidth) * 100}%`,
        top: `${(block.y / pageHeight) * 100}%`,
        width: `${(block.width / pageWidth) * 100}%`,
        height: `${(block.height / pageHeight) * 100}%`,
        lineHeight: lineRatio
      }}
    >
      {block.english}
    </div>
  )
}

const findTextRange = (root: HTMLElement, quote: string): Range | null => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Array<{ node: Text; start: number; end: number }> = []
  let text = ''
  let current = walker.nextNode()
  while (current) {
    const node = current as Text
    const value = node.nodeValue ?? ''
    nodes.push({ node, start: text.length, end: text.length + value.length })
    text += value
    current = walker.nextNode()
  }

  let start = text.indexOf(quote)
  let end = start >= 0 ? start + quote.length : -1
  if (start < 0) {
    const normalizeWithMap = (value: string): { value: string; positions: number[] } => {
      let normalized = ''
      const positions: number[] = []
      let previousWasSpace = false
      for (let index = 0; index < value.length; index += 1) {
        const isSpace = /\s/.test(value[index])
        if (isSpace && previousWasSpace) continue
        normalized += isSpace ? ' ' : value[index]
        positions.push(index)
        previousWasSpace = isSpace
      }
      return { value: normalized, positions }
    }
    const normalizedText = normalizeWithMap(text)
    const normalizedQuote = quote.replace(/\s+/g, ' ').trim()
    const normalizedStart = normalizedText.value.indexOf(normalizedQuote)
    if (normalizedStart >= 0) {
      start = normalizedText.positions[normalizedStart]
      const mappedEnd = normalizedText.positions[normalizedStart + normalizedQuote.length - 1]
      end = (mappedEnd ?? start) + 1
    }
  }
  if (start < 0 || end <= start) return null

  const startEntry = nodes.find((entry) => start >= entry.start && start < entry.end)
  const endEntry = nodes.find((entry) => end > entry.start && end <= entry.end)
  if (!startEntry || !endEntry) return null
  const range = document.createRange()
  range.setStart(startEntry.node, start - startEntry.start)
  range.setEnd(endEntry.node, end - endEntry.start)
  return range
}

const selectedTextInside = (root: HTMLElement | null): string => {
  const selection = window.getSelection()
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return ''
  if (!selection.anchorNode || !selection.focusNode) return ''
  if (!root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return ''
  return selection.toString().trim()
}

interface TextBoundary {
  node: Node
  offset: number
}

interface ReaderSelectionSnapshot {
  text: string
  indexedText: string
  start: number
  end: number
  prefix: string
  suffix: string
}

type PaperAnnotationColor = 'yellow' | 'orange' | 'pink' | 'red' | 'green' | 'cyan' | 'blue' | 'gray'
type PaperHighlightKind = `highlight-${PaperAnnotationColor}`
type PaperUnderlineKind = `underline-${PaperAnnotationColor}`
type PaperAnnotationKind = PaperHighlightKind | PaperUnderlineKind | 'bold' | 'note'

interface PaperAnnotationColorOption {
  id: string
  label: string
  color: string
}

const paperThemeColorColumns = [
  { id: 'paper', label: '纸色', chroma: 0.008, hue: 88 },
  { id: 'ink', label: '墨色', chroma: 0.014, hue: 156 },
  { id: 'sand', label: '沙色', chroma: 0.04, hue: 88 },
  { id: 'navy', label: '藏青', chroma: 0.105, hue: 255 },
  { id: 'blue', label: '蓝色', chroma: 0.115, hue: 245 },
  { id: 'red', label: '红色', chroma: 0.13, hue: 29 },
  { id: 'green', label: '绿色', chroma: 0.11, hue: 145 },
  { id: 'purple', label: '紫色', chroma: 0.1, hue: 310 },
  { id: 'cyan', label: '青色', chroma: 0.1, hue: 210 },
  { id: 'orange', label: '橙色', chroma: 0.12, hue: 60 }
] as const

const paperThemeColorRows = [
  { label: '极浅', lightness: 96, chroma: 0.24 },
  { label: '浅', lightness: 89, chroma: 0.38 },
  { label: '柔和', lightness: 78, chroma: 0.58 },
  { label: '标准', lightness: 66, chroma: 0.82 },
  { label: '深', lightness: 51, chroma: 1 },
  { label: '极深', lightness: 34, chroma: 0.72 }
] as const

const paperThemeAnnotationColors: PaperAnnotationColorOption[] = paperThemeColorRows.flatMap((row, rowIndex) => (
  paperThemeColorColumns.map((column) => ({
    id: `theme-${column.id}-${rowIndex}`,
    label: `${row.label}${column.label}`,
    color: `oklch(${row.lightness}% ${(column.chroma * row.chroma).toFixed(3)} ${column.hue})`
  }))
))

const paperStandardAnnotationColors: PaperAnnotationColorOption[] = [
  { id: 'standard-red', label: '红色', color: 'oklch(53% 0.19 29)' },
  { id: 'standard-coral', label: '珊瑚红', color: 'oklch(60% 0.18 25)' },
  { id: 'standard-orange', label: '橙色', color: 'oklch(67% 0.17 60)' },
  { id: 'standard-yellow', label: '黄色', color: 'oklch(88% 0.16 96)' },
  { id: 'standard-lime', label: '青柠色', color: 'oklch(76% 0.17 130)' },
  { id: 'standard-green', label: '绿色', color: 'oklch(62% 0.17 150)' },
  { id: 'standard-cyan', label: '青色', color: 'oklch(70% 0.14 210)' },
  { id: 'standard-blue', label: '蓝色', color: 'oklch(57% 0.17 250)' },
  { id: 'standard-navy', label: '深蓝色', color: 'oklch(39% 0.13 260)' },
  { id: 'standard-purple', label: '紫色', color: 'oklch(52% 0.16 310)' }
]

const paperAnnotationColors = [...paperThemeAnnotationColors, ...paperStandardAnnotationColors]
const legacyPaperAnnotationColorIds: Record<PaperAnnotationColor, string> = {
  yellow: 'standard-yellow',
  orange: 'standard-orange',
  pink: 'theme-red-1',
  red: 'standard-red',
  green: 'standard-green',
  cyan: 'standard-cyan',
  blue: 'standard-blue',
  gray: 'theme-ink-3'
}
const paperAnnotationColor = (id: string): PaperAnnotationColorOption => (
  paperAnnotationColors.find((color) => color.id === id)
    ?? paperAnnotationColors.find((color) => color.id === legacyPaperAnnotationColorIds[id as PaperAnnotationColor])
    ?? paperStandardAnnotationColors[3]
)

const paperAnnotationHighlightName = (colorId: string): string => `zhiji-paper-highlight-${colorId}`
const paperAnnotationUnderlineName = (colorId: string): string => `zhiji-paper-underline-${colorId}`

interface PaperAnnotation {
  id: string
  kind: PaperAnnotationKind
  colorId?: string
  quote: string
  snapshot: ReaderSelectionSnapshot
  blockIndex: number | null
  blockSnapshot?: ReaderSelectionSnapshot | null
  note: string | null
  createdAt: string
}

interface FloatingPaperAnnotationPosition {
  left: number
  top: number
  placement: 'above' | 'below'
  paletteWidth: number
}

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void
  delete(name: string): void
}

interface HighlightConstructorLike {
  new (...ranges: Range[]): unknown
}

const paperAnnotationStorageKey = (sourceId: string): string => `zhiji:paper-annotations:${sourceId}`

const loadPaperAnnotations = (sourceId: string): PaperAnnotation[] => {
  try {
    const stored = window.localStorage.getItem(paperAnnotationStorageKey(sourceId))
    if (!stored) return []
    const parsed = JSON.parse(stored) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((value): value is PaperAnnotation => {
      if (!value || typeof value !== 'object') return false
      const annotation = value as Partial<PaperAnnotation>
      return typeof annotation.id === 'string'
        && typeof annotation.kind === 'string'
        && typeof annotation.quote === 'string'
        && Boolean(annotation.snapshot)
    })
  } catch {
    return []
  }
}

interface ReaderTextIndex {
  text: string
  nodes: Array<{ node: Text; start: number; end: number }>
}

const readerTextIndex = (root: HTMLElement): ReaderTextIndex => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement?.closest('[data-reader-exclude]')
      ? NodeFilter.FILTER_REJECT
      : NodeFilter.FILTER_ACCEPT
  })
  const nodes: ReaderTextIndex['nodes'] = []
  let text = ''
  let current = walker.nextNode()
  while (current) {
    const node = current as Text
    const value = node.nodeValue ?? ''
    nodes.push({ node, start: text.length, end: text.length + value.length })
    text += value
    current = walker.nextNode()
  }
  return { text, nodes }
}

const rangeFromReaderOffsets = (root: HTMLElement, start: number, end: number): Range | null => {
  const index = readerTextIndex(root)
  const startEntry = index.nodes.find((entry) => start >= entry.start && start < entry.end)
  const endEntry = index.nodes.find((entry) => end > entry.start && end <= entry.end)
  if (!startEntry || !endEntry || end <= start) return null
  try {
    const range = document.createRange()
    range.setStart(startEntry.node, start - startEntry.start)
    range.setEnd(endEntry.node, end - endEntry.start)
    return range
  } catch {
    return null
  }
}

const snapshotReaderRange = (root: HTMLElement, range: Range): ReaderSelectionSnapshot | null => {
  const index = readerTextIndex(root)
  const startEntry = index.nodes.find((entry) => entry.node === range.startContainer)
  const endEntry = index.nodes.find((entry) => entry.node === range.endContainer)
  if (!startEntry || !endEntry) return null
  const rawText = range.toString()
  const text = rawText.trim()
  if (!text) return null
  const start = startEntry.start + range.startOffset
  const end = endEntry.start + range.endOffset
  const indexedText = index.text.slice(start, end)
  if (!indexedText || end <= start) return null
  return {
    text,
    indexedText,
    start,
    end,
    prefix: index.text.slice(Math.max(0, start - 48), start),
    suffix: index.text.slice(end, end + 48)
  }
}

const restoreReaderRange = (root: HTMLElement, snapshot: ReaderSelectionSnapshot): Range | null => {
  const index = readerTextIndex(root)
  let start = snapshot.start
  let end = snapshot.end
  if (index.text.slice(start, end) !== snapshot.indexedText) {
    const context = `${snapshot.prefix}${snapshot.indexedText}${snapshot.suffix}`
    const contextStart = context ? index.text.indexOf(context) : -1
    if (contextStart >= 0) {
      start = contextStart + snapshot.prefix.length
    } else {
      const candidates: number[] = []
      let cursor = index.text.indexOf(snapshot.indexedText)
      while (cursor >= 0) {
        candidates.push(cursor)
        cursor = index.text.indexOf(snapshot.indexedText, cursor + 1)
      }
      if (!candidates.length) return null
      start = candidates.sort((left, right) => Math.abs(left - snapshot.start) - Math.abs(right - snapshot.start))[0]
    }
    end = start + snapshot.indexedText.length
  }
  return rangeFromReaderOffsets(root, start, end)
}

const rangeFromReaderQuote = (root: HTMLElement, quote: string): Range | null => {
  const indexedQuote = quote.trim()
  if (!indexedQuote) return null
  const index = readerTextIndex(root)
  const start = index.text.indexOf(indexedQuote)
  return start >= 0 ? rangeFromReaderOffsets(root, start, start + indexedQuote.length) : null
}

const restorePaperAnnotationRange = (root: HTMLElement, annotation: PaperAnnotation): Range | null => {
  const block = annotation.blockIndex === null
    ? null
    : Array.from(root.querySelectorAll<HTMLElement>('[data-block-index]'))
        .find((element) => Number(element.dataset.blockIndex) === annotation.blockIndex) ?? null

  if (block) {
    const blockRange = annotation.blockSnapshot
      ? restoreReaderRange(block, annotation.blockSnapshot)
      : null
    if (blockRange) return blockRange
    const quoteRange = rangeFromReaderQuote(block, annotation.snapshot.indexedText)
      ?? rangeFromReaderQuote(block, annotation.quote)
    if (quoteRange) return quoteRange
  }

  return restoreReaderRange(root, annotation.snapshot)
    ?? rangeFromReaderQuote(root, annotation.snapshot.indexedText)
    ?? rangeFromReaderQuote(root, annotation.quote)
}

const paperAnnotationRegistryNames = [
  ...paperAnnotationColors.map((color) => paperAnnotationHighlightName(color.id)),
  ...paperAnnotationColors.map((color) => paperAnnotationUnderlineName(color.id)),
  'zhiji-paper-bold',
  'zhiji-paper-note'
]

const clearPaperAnnotationHighlights = (): void => {
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistryLike } | undefined)?.highlights
  paperAnnotationRegistryNames.forEach((name) => registry?.delete(name))
}

const syncPaperAnnotationHighlights = (root: HTMLElement, annotations: PaperAnnotation[]): void => {
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistryLike } | undefined)?.highlights
  const HighlightClass = (window as unknown as { Highlight?: HighlightConstructorLike }).Highlight
  clearPaperAnnotationHighlights()
  if (!registry || !HighlightClass) return

  const grouped = new Map<string, Range[]>()
  for (const annotation of annotations) {
    const range = restorePaperAnnotationRange(root, annotation)
    if (!range) continue
    const legacyColor = annotation.kind.includes('-') ? annotation.kind.split('-').at(-1) as PaperAnnotationColor : null
    const colorId = paperAnnotationColor(annotation.colorId ?? (legacyColor ? legacyPaperAnnotationColorIds[legacyColor] : 'standard-yellow')).id
    const name = annotation.kind.startsWith('highlight-')
      ? paperAnnotationHighlightName(colorId)
      : annotation.kind.startsWith('underline-')
        ? paperAnnotationUnderlineName(colorId)
        : annotation.kind === 'bold'
          ? 'zhiji-paper-bold'
          : 'zhiji-paper-note'
    grouped.set(name, [...(grouped.get(name) ?? []), range])
  }
  for (const [name, ranges] of grouped) registry.set(name, new HighlightClass(...ranges))
}

const textBoundaryAtPoint = (x: number, y: number, root: HTMLElement | null): TextBoundary | null => {
  if (!root) return null
  const position = document.caretPositionFromPoint?.(x, y)
  if (position?.offsetNode instanceof Text && root.contains(position.offsetNode)) {
    return { node: position.offsetNode, offset: position.offset }
  }
  const legacyDocument = document as Document & { caretRangeFromPoint?: (left: number, top: number) => Range | null }
  const range = legacyDocument.caretRangeFromPoint?.(x, y)
  if (!range || !(range.startContainer instanceof Text) || !root.contains(range.startContainer)) return null
  return { node: range.startContainer, offset: range.startOffset }
}

const paperReadingRevision = (reading: PaperReadingData | null): string => reading
  ? JSON.stringify([
      reading.sourceId,
      reading.layoutVersion,
      reading.translationStatus,
      reading.translationError,
      reading.completedBlocks,
      reading.totalBlocks,
      reading.blocks.map((block) => [block.index, block.status, block.chinese, block.error])
    ])
  : 'null'

const sourceAnalysisRevision = (analysis: SourceKnowledgeDrafts): string => JSON.stringify([
  analysis.sourceId,
  analysis.updatedAt,
  analysis.status,
  analysis.suggestedTitle,
  analysis.error,
  analysis.drafts.length
])

const canonicalDraftRelationTitles = (
  titles: string[],
  cards: KnowledgeCardSummary[],
  excludedCardId?: string | null
): string[] => {
  const requested = new Set(titles.map((title) => title.trim().toLocaleLowerCase()))
  return cards
    .filter((card) => card.id !== excludedCardId && requested.has(card.title.trim().toLocaleLowerCase()))
    .map((card) => card.title)
}

const draftReady = (draft: KnowledgeCardDraft): boolean =>
  Boolean(draft.title.trim() && toKnowledgeMarkdown(draft.body).trim())

const sanitizeDraft = (draft: KnowledgeCardDraft, cards: KnowledgeCardSummary[]): KnowledgeCardDraft => ({
  ...draft,
  relationTitles: canonicalDraftRelationTitles(draft.relationTitles, cards, draft.suggestedExistingCardId)
})

const cardChange = (candidate: CompletionCandidate, cards: KnowledgeCardSummary[]) => ({
  decision: candidate.decision,
  cardId: candidate.decision === 'supplement' ? candidate.draft.suggestedExistingCardId ?? undefined : undefined,
  draft: sanitizeDraft(candidate.draft, cards)
})

const renameCandidate = (candidate: CompletionCandidate, title: string): CompletionCandidate => {
  const draft = renameKnowledgeDraft(candidate.draft, title)
  return {
    ...candidate,
    draft,
    decision: draft.suggestedExistingCardId ? candidate.decision : 'create'
  }
}

interface KnowledgeMarkdownEditorProps {
  body: string
  onChange: (body: string) => void
  compact?: boolean
}

function KnowledgeMarkdownEditor({ body, onChange, compact = false }: KnowledgeMarkdownEditorProps) {
  const normalizedBody = toKnowledgeMarkdown(body)
  const [editing, setEditing] = useState(() => !normalizedBody)
  return (
    <div className={`field knowledge-markdown-editor${compact ? ' compact' : ''}`}>
      <div className="knowledge-markdown-editor-heading">
        <span>知识正文</span>
        <button type="button" onClick={() => setEditing((current) => !current)}>
          {editing ? '完成编辑' : '编辑正文'}
        </button>
      </div>
      {editing ? (
        <textarea
          aria-label="知识正文 Markdown"
          rows={compact ? 7 : 12}
          value={normalizedBody}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <div className="knowledge-markdown-preview">
          <KnowledgeBodyView body={normalizedBody} compact={compact} />
        </div>
      )}
    </div>
  )
}

interface AutomaticRelationsProps {
  titles: string[]
  cards: KnowledgeCardSummary[]
  excludedCardId?: string | null
  onOpenCard: (card: KnowledgeCard | string) => void
}

function AutomaticRelations({ titles, cards, excludedCardId, onOpenCard }: AutomaticRelationsProps) {
  const selectedTitles = canonicalDraftRelationTitles(titles, cards, excludedCardId)
  const selected = selectedTitles.flatMap((title) => {
    const card = cards.find((entry) => entry.title === title)
    return card ? [card] : []
  })
  if (selected.length === 0) return null
  return (
    <section className="automatic-relations">
      <h3>关联知识</h3>
      <div className="relation-chips">
        {selected.map((card) => (
          <button key={card.id} type="button" onClick={() => onOpenCard(card.id)}>
            {card.title}
          </button>
        ))}
      </div>
    </section>
  )
}

function CandidateMergeNotice({ candidate, onOpenCard }: {
  candidate: CompletionCandidate
  onOpenCard: (card: KnowledgeCard | string) => void
}) {
  const cardId = candidate.draft.suggestedExistingCardId
  const cardTitle = candidate.draft.suggestedExistingCardTitle
  if (!cardId || !cardTitle) return null
  return (
    <div className="candidate-merge-notice" role="status">
      <span>
        {candidate.decision === 'supplement'
          ? <>下方只显示本次新增内容，保存后追加到「{cardTitle}」。</>
          : <>将另建「{candidate.draft.title}」，不会改动已有卡「{cardTitle}」。</>}
      </span>
      <button type="button" onClick={() => onOpenCard(cardId)}>查看已有卡</button>
    </div>
  )
}

export function LearningWorkspace({ sourceId, initialQuote, onOpenCard, onBack, onOpenSettings, notify }: Props) {
  const [source, setSource] = useState<SourceDetail | null>(null)
  const [viewMode, setViewMode] = useState<ReadingViewMode>('reader')
  const [memoryPaneCollapsed, setMemoryPaneCollapsed] = useState(false)
  const [aiPaneCollapsed, setAiPaneCollapsed] = useState(false)
  const [aiPaneWidth, setAiPaneWidth] = useState(() => {
    const stored = Number(window.localStorage.getItem(aiPaneWidthStorageKey))
    return Number.isFinite(stored)
      ? Math.min(maximumAiPaneWidth, Math.max(minimumAiPaneWidth, stored))
      : defaultAiPaneWidth
  })
  const [aiPaneResizing, setAiPaneResizing] = useState(false)
  const [browserState, setBrowserState] = useState<BrowserState>(emptyBrowserState)
  const [archiving, setArchiving] = useState(false)
  const [selectedCard, setSelectedCard] = useState<KnowledgeCard | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [question, setQuestion] = useState('')
  const [speechInputState, setSpeechInputState] = useState<SpeechInputState>('idle')
  const [selectedText, setSelectedText] = useState('')
  const [streamingId, setStreamingId] = useState<string | null>(null)
  const activeChatRef = useRef<string | null>(null)
  const [explanationCandidates, setExplanationCandidates] = useState<CompletionCandidate[] | null>(null)
  const [assistantSelection, setAssistantSelection] = useState<{ messageId: string; text: string } | null>(null)
  const [draftPreparing, setDraftPreparing] = useState<{ messageId: string; mode: 'selection' | 'full' } | null>(null)
  const [explanationSaving, setExplanationSaving] = useState(false)
  const [sessionCards, setSessionCards] = useState<KnowledgeCard[]>([])
  const [libraryCards, setLibraryCards] = useState<KnowledgeCardSummary[]>([])
  const [completing, setCompleting] = useState(false)
  const [completionOpen, setCompletionOpen] = useState(false)
  const [completionIds, setCompletionIds] = useState<Set<string>>(new Set())
  const [completionCandidates, setCompletionCandidates] = useState<CompletionCandidate[]>([])
  const [organizing, setOrganizing] = useState(false)
  const [organizeAttempted, setOrganizeAttempted] = useState(false)
  const [organizeError, setOrganizeError] = useState<string | null>(null)
  const [sourceAnalysis, setSourceAnalysis] = useState<SourceKnowledgeDrafts | null>(null)
  const [paperReading, setPaperReading] = useState<PaperReadingData | null>(null)
  const [translationAttempt, setTranslationAttempt] = useState(0)
  const [paperAnnotations, setPaperAnnotations] = useState<PaperAnnotation[]>([])
  const [floatingAnnotationPosition, setFloatingAnnotationPosition] = useState<FloatingPaperAnnotationPosition | null>(null)
  const [highlightColor, setHighlightColor] = useState('standard-yellow')
  const [underlineColor, setUnderlineColor] = useState('standard-red')
  const [annotationPalette, setAnnotationPalette] = useState<'highlight' | 'underline' | null>(null)
  const [annotationNoteOpen, setAnnotationNoteOpen] = useState(false)
  const [annotationNote, setAnnotationNote] = useState('')
  const workspaceRef = useRef<HTMLDivElement>(null)
  const sourceStageRef = useRef<HTMLElement>(null)
  const browserHostRef = useRef<HTMLDivElement>(null)
  const readerRef = useRef<HTMLDivElement>(null)
  const readerSelectionRef = useRef('')
  const readerSelectionGestureRef = useRef(false)
  const readerSelectionLockedRef = useRef(false)
  const readerSelectionStartRef = useRef<number | null>(null)
  const readerSelectionSnapshotRef = useRef<ReaderSelectionSnapshot | null>(null)
  const readerSelectionGenerationRef = useRef(0)
  const deferredPaperReadingRef = useRef<PaperReadingData | null | undefined>(undefined)
  const paperReadingRevisionRef = useRef('')
  const paperAnnotationsRef = useRef<PaperAnnotation[]>([])
  const deferredSourceAnalysisRef = useRef<SourceKnowledgeDrafts | undefined>(undefined)
  const sourceAnalysisRevisionRef = useRef('')
  const deferredSourceDetailRef = useRef<SourceDetail | undefined>(undefined)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const analysisRequestedRef = useRef<string | null>(null)
  const autoArchiveRequestedRef = useRef<string | null>(null)
  const speechRecordingRef = useRef<ActiveSpeechRecording | null>(null)
  const speechTimeoutRef = useRef<number | null>(null)

  paperAnnotationsRef.current = paperAnnotations

  const clearSpeechTimeout = useCallback((): void => {
    if (speechTimeoutRef.current === null) return
    window.clearTimeout(speechTimeoutRef.current)
    speechTimeoutRef.current = null
  }, [])

  const releaseSpeechRecording = useCallback(async (recording: ActiveSpeechRecording): Promise<void> => {
    recording.processor.onaudioprocess = null
    recording.source.disconnect()
    recording.processor.disconnect()
    for (const track of recording.stream.getTracks()) track.stop()
    if (recording.context.state !== 'closed') await recording.context.close().catch(() => undefined)
  }, [])

  const stopSpeechInput = useCallback(async (shouldTranscribe = true): Promise<void> => {
    const recording = speechRecordingRef.current
    if (!recording) return
    speechRecordingRef.current = null
    clearSpeechTimeout()
    if (shouldTranscribe) setSpeechInputState('transcribing')
    await releaseSpeechRecording(recording)
    if (!shouldTranscribe) {
      setSpeechInputState('idle')
      return
    }

    const sampleCount = recording.chunks.reduce((total, chunk) => total + chunk.length, 0)
    if (performance.now() - recording.startedAt < 350 || sampleCount < recording.sampleRate * 0.25) {
      setSpeechInputState('idle')
      notify('录音太短，请说完后再停止', 'neutral')
      return
    }

    try {
      const wav = encodeMonoWav(recording.chunks, recording.sampleRate)
      const transcript = await window.zhiji.transcribeSpeech(new Uint8Array(wav))
      setQuestion((current) => appendSpeechTranscript(current, transcript))
      notify('语音已转成文字，你可以确认后发送', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setSpeechInputState('idle')
    }
  }, [clearSpeechTimeout, notify, releaseSpeechRecording])

  const startSpeechInput = useCallback(async (): Promise<void> => {
    if (speechRecordingRef.current || speechInputState !== 'idle') return
    if (!navigator.mediaDevices?.getUserMedia) {
      notify('当前系统不支持麦克风输入', 'error')
      return
    }
    setSpeechInputState('requesting')
    let stream: MediaStream | null = null
    let context: AudioContext | null = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      })
      context = new AudioContext({ latencyHint: 'interactive' })
      await context.resume()
      const sourceNode = context.createMediaStreamSource(stream)
      const processor = context.createScriptProcessor(4096, 1, 1)
      const chunks: Float32Array[] = []
      processor.onaudioprocess = (event) => {
        chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)))
      }
      sourceNode.connect(processor)
      processor.connect(context.destination)
      speechRecordingRef.current = {
        stream,
        context,
        source: sourceNode,
        processor,
        chunks,
        sampleRate: context.sampleRate,
        startedAt: performance.now()
      }
      setSpeechInputState('recording')
      speechTimeoutRef.current = window.setTimeout(() => {
        void stopSpeechInput(true)
      }, maximumSpeechRecordingMs)
    } catch (error) {
      for (const track of stream?.getTracks() ?? []) track.stop()
      if (context && context.state !== 'closed') await context.close().catch(() => undefined)
      setSpeechInputState('idle')
      const denied = error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name)
      notify(
        denied
          ? '需要麦克风权限，请在“系统设置 → 隐私与安全性 → 麦克风”中允许Second Brain。'
          : errorMessage(error),
        'error'
      )
    }
  }, [notify, speechInputState, stopSpeechInput])

  const toggleSpeechInput = (): void => {
    if (speechRecordingRef.current) void stopSpeechInput(true)
    else void startSpeechInput()
  }

  const commitPaperReading = useCallback((reading: PaperReadingData | null): void => {
    const revision = paperReadingRevision(reading)
    if (revision === paperReadingRevisionRef.current) return
    paperReadingRevisionRef.current = revision
    setPaperReading(reading)
  }, [])

  const receivePaperReading = useCallback((reading: PaperReadingData | null): void => {
    if (readerSelectionGestureRef.current || readerSelectionLockedRef.current) {
      deferredPaperReadingRef.current = reading
      return
    }
    commitPaperReading(reading)
  }, [commitPaperReading])

  const commitSourceAnalysis = useCallback((analysis: SourceKnowledgeDrafts): void => {
    const revision = sourceAnalysisRevision(analysis)
    if (revision === sourceAnalysisRevisionRef.current) return
    sourceAnalysisRevisionRef.current = revision
    setSourceAnalysis(analysis)
  }, [])

  const receiveSourceAnalysis = useCallback((analysis: SourceKnowledgeDrafts): void => {
    if (readerSelectionGestureRef.current || readerSelectionLockedRef.current) {
      deferredSourceAnalysisRef.current = analysis
      return
    }
    commitSourceAnalysis(analysis)
  }, [commitSourceAnalysis])

  const receiveSourceDetail = useCallback((detail: SourceDetail): void => {
    if (readerSelectionGestureRef.current || readerSelectionLockedRef.current) {
      deferredSourceDetailRef.current = detail
      return
    }
    setSource(detail)
  }, [])

  const flushDeferredReaderUpdates = useCallback((): void => {
    const deferred = deferredPaperReadingRef.current
    deferredPaperReadingRef.current = undefined
    if (deferred !== undefined) commitPaperReading(deferred)
    const deferredAnalysis = deferredSourceAnalysisRef.current
    deferredSourceAnalysisRef.current = undefined
    if (deferredAnalysis) commitSourceAnalysis(deferredAnalysis)
    const deferredSource = deferredSourceDetailRef.current
    deferredSourceDetailRef.current = undefined
    if (deferredSource) setSource(deferredSource)
  }, [commitPaperReading, commitSourceAnalysis])

  const restoreLockedReaderSelection = useCallback((
    generation: number,
    snapshot: ReaderSelectionSnapshot | null
  ): void => {
    if (!readerSelectionLockedRef.current || !snapshot) return
    if (readerSelectionGenerationRef.current !== generation) return
    if (readerSelectionSnapshotRef.current !== snapshot) return
    const root = readerRef.current
    if (!root) return
    const currentSelection = window.getSelection()
    if (
      currentSelection
      && !currentSelection.isCollapsed
      && currentSelection.anchorNode
      && !root.contains(currentSelection.anchorNode)
    ) return
    if (selectedTextInside(root) === snapshot.text) return
    const range = restoreReaderRange(root, snapshot)
    if (!range) return
    currentSelection?.removeAllRanges()
    currentSelection?.addRange(range)
  }, [])

  const loadSource = useCallback(async () => {
    const [detail, cards] = await Promise.all([
      window.zhiji.getSource(sourceId),
      window.zhiji.listCards()
    ])
    if (!detail) throw new Error('信息源不存在')
    setSource(detail)
    setLibraryCards(cards)
    setViewMode(
      initialQuote && detail.html
        ? 'reader'
        : detail.platform === 'paper'
          ? 'original'
          : detail.kind === 'web' && detail.url && !(isWebWorkspace() && detail.html)
            ? 'original'
            : 'reader'
    )
    setMessages([])
    setExplanationCandidates(null)
    setSessionCards([])
    setCompletionCandidates([])
    setOrganizeAttempted(false)
    setOrganizeError(null)
    setSourceAnalysis(null)
    setPaperReading(null)
    readerSelectionRef.current = ''
    readerSelectionGestureRef.current = false
    readerSelectionLockedRef.current = false
    readerSelectionStartRef.current = null
    readerSelectionSnapshotRef.current = null
    readerSelectionGenerationRef.current += 1
    deferredPaperReadingRef.current = undefined
    paperReadingRevisionRef.current = ''
    deferredSourceAnalysisRef.current = undefined
    sourceAnalysisRevisionRef.current = ''
    deferredSourceDetailRef.current = undefined
    analysisRequestedRef.current = null
  }, [initialQuote, sourceId])

  useEffect(() => {
    void loadSource().catch((error) => notify(errorMessage(error), 'error'))
  }, [loadSource, notify])

  useEffect(() => () => {
    const recording = speechRecordingRef.current
    speechRecordingRef.current = null
    clearSpeechTimeout()
    if (recording) void releaseSpeechRecording(recording)
  }, [sourceId, clearSpeechTimeout, releaseSpeechRecording])

  useEffect(() => {
    window.localStorage.setItem(aiPaneWidthStorageKey, String(Math.round(aiPaneWidth)))
  }, [aiPaneWidth])

  useEffect(() => {
    if (!source || source.platform !== 'paper') {
      setPaperAnnotations([])
      return
    }
    setPaperAnnotations(loadPaperAnnotations(source.id))
    setAnnotationNoteOpen(false)
    setAnnotationNote('')
  }, [source?.id, source?.platform])

  useEffect(() => {
    if (!source || source.platform !== 'paper') {
      setPaperReading(null)
      return
    }
    let disposed = false
    let timer: number | undefined
    const loadPaper = async (): Promise<void> => {
      const reading = await window.zhiji.getPaperReading(source.id)
      if (disposed) return
      receivePaperReading(reading)
      if (reading && ['idle', 'translating'].includes(reading.translationStatus)) {
        timer = window.setTimeout(poll, 1400)
      }
    }
    const poll = (): void => {
      void loadPaper().catch((error) => { if (!disposed) notify(errorMessage(error), 'error') })
    }
    poll()
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [source?.id, source?.platform, notify, receivePaperReading, translationAttempt])

  useEffect(() => {
    const releaseSelectionLock = (event: PointerEvent): void => {
      if (!readerSelectionLockedRef.current) return
      const target = event.target
      if (!(target instanceof Node)) return
      if (readerRef.current?.contains(target)) return
      if (target instanceof Element && target.closest('[data-selection-action]')) return
      readerSelectionRef.current = ''
      readerSelectionLockedRef.current = false
      readerSelectionSnapshotRef.current = null
      readerSelectionGenerationRef.current += 1
      setFloatingAnnotationPosition(null)
      setAnnotationPalette(null)
      setAnnotationNoteOpen(false)
      flushDeferredReaderUpdates()
    }
    document.addEventListener('pointerdown', releaseSelectionLock, true)
    return () => document.removeEventListener('pointerdown', releaseSelectionLock, true)
  }, [flushDeferredReaderUpdates])

  useEffect(() => {
    if (!floatingAnnotationPosition && !annotationPalette) return
    const handleAnnotationKeys = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setAnnotationPalette(null)
      setFloatingAnnotationPosition(null)
      setAnnotationNoteOpen(false)
      setAnnotationNote('')
      readerSelectionRef.current = ''
      readerSelectionLockedRef.current = false
      readerSelectionSnapshotRef.current = null
      readerSelectionGenerationRef.current += 1
      window.getSelection()?.removeAllRanges()
      flushDeferredReaderUpdates()
    }
    const closeAnnotationPalette = (event: PointerEvent): void => {
      if (!annotationPalette) return
      const target = event.target
      if (target instanceof Element && target.closest('.paper-floating-annotation-toolbar')) return
      setAnnotationPalette(null)
    }
    document.addEventListener('keydown', handleAnnotationKeys)
    document.addEventListener('pointerdown', closeAnnotationPalette, true)
    return () => {
      document.removeEventListener('keydown', handleAnnotationKeys)
      document.removeEventListener('pointerdown', closeAnnotationPalette, true)
    }
  }, [annotationPalette, floatingAnnotationPosition, flushDeferredReaderUpdates])

  useEffect(() => {
    const style = document.createElement('style')
    style.dataset.zhijiPaperAnnotationColors = 'true'
    style.textContent = paperAnnotationColors.map((color) => `
      ::highlight(${paperAnnotationHighlightName(color.id)}) {
        background-color: color-mix(in srgb, ${color.color} 46%, transparent);
      }
      ::highlight(${paperAnnotationUnderlineName(color.id)}) {
        text-decoration: underline 2px ${color.color};
        text-underline-offset: 3px;
      }
    `).join('\n')
    document.head.appendChild(style)
    return () => style.remove()
  }, [])

  useLayoutEffect(() => {
    restoreLockedReaderSelection(
      readerSelectionGenerationRef.current,
      readerSelectionSnapshotRef.current
    )
  })

  useLayoutEffect(() => {
    const root = readerRef.current
    if (!root || viewMode !== 'chinese') {
      clearPaperAnnotationHighlights()
      return
    }
    syncPaperAnnotationHighlights(root, paperAnnotationsRef.current)
  }, [paperAnnotations, paperReading, viewMode])

  useLayoutEffect(() => {
    const root = readerRef.current
    if (!root || viewMode !== 'chinese') return
    let frame = 0
    const resync = (): void => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        if (readerRef.current === root) syncPaperAnnotationHighlights(root, paperAnnotationsRef.current)
      })
    }
    const observer = new MutationObserver(resync)
    observer.observe(root, { childList: true, characterData: true, subtree: true })
    return () => {
      observer.disconnect()
      window.cancelAnimationFrame(frame)
      clearPaperAnnotationHighlights()
    }
  }, [source?.id, viewMode])

  useEffect(() => {
    let frame = 0
    const preserveCommittedSelection = (): void => {
      if (!readerSelectionLockedRef.current) return
      const generation = readerSelectionGenerationRef.current
      const snapshot = readerSelectionSnapshotRef.current
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => restoreLockedReaderSelection(generation, snapshot))
    }
    document.addEventListener('selectionchange', preserveCommittedSelection)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', preserveCommittedSelection)
    }
  }, [restoreLockedReaderSelection])

  useEffect(() => {
    if (!source || source.status !== 'ready' || !source.content.trim()) return
    let disposed = false
    let timer: number | undefined
    const loadAnalysis = async (): Promise<void> => {
      const result = await window.zhiji.getSourceKnowledgeDrafts(source.id)
      if (disposed) return
      receiveSourceAnalysis(result)
      if (result.suggestedTitle && result.suggestedTitle !== source.title) {
        const refreshed = await window.zhiji.getSource(source.id)
        if (!disposed && refreshed) receiveSourceDetail(refreshed)
      }
      if (disposed) return
      if (result.status === 'idle' && analysisRequestedRef.current !== source.id) {
        analysisRequestedRef.current = source.id
        const updated = await window.zhiji.refreshSourceKnowledgeDrafts({ sourceId: source.id, limit: 6 })
        if (!disposed) receiveSourceAnalysis(updated)
        if (disposed) return
        if (updated.status !== 'analyzing') {
          if (updated.suggestedTitle && updated.suggestedTitle !== source.title) {
            const refreshed = await window.zhiji.getSource(source.id)
            if (!disposed && refreshed) receiveSourceDetail(refreshed)
          }
          return
        }
      } else if (result.status !== 'analyzing') {
        return
      }
      timer = window.setTimeout(poll, 1800)
    }
    const poll = (): void => {
      void loadAnalysis().catch((error) => { if (!disposed) notify(errorMessage(error), 'error') })
    }
    poll()
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [source?.id, source?.status, source?.content, source?.title, receiveSourceAnalysis, receiveSourceDetail, notify])

  useEffect(() => {
    const webOriginalMode = source?.platform !== 'paper' && viewMode === 'original' && Boolean(source?.url)
    if (!source || !webOriginalMode) {
      void window.zhiji.hideBrowser()
      return
    }
    let disposed = false
    void window.zhiji
      .showBrowser(source.id, 'english')
      .then(async (state) => {
        if (disposed) return
        setBrowserState(state)
        if (source.status !== 'pending' || autoArchiveRequestedRef.current === source.id) return
        autoArchiveRequestedRef.current = source.id
        setArchiving(true)
        await new Promise((resolve) => window.setTimeout(resolve, source.platform === 'wechat' ? 500 : 1400))
        if (disposed) return
        try {
          const archived = await window.zhiji.archiveCurrentSource(source.id)
          if (disposed) return
          setSource(archived)
          notify('已自动保存原文，AI 正在后台整理标题和知识候选', 'success')
        } catch (error) {
          if (disposed) return
          const latest = await window.zhiji.getSource(source.id).catch(() => null)
          if (disposed) return
          if (latest) setSource(latest)
          notify(`自动归档未完成：${errorMessage(error)}。页面准备好后可点“保存离线版”或重新归档。`, 'neutral')
        } finally {
          if (!disposed) setArchiving(false)
        }
      })
      .catch((error) => { if (!disposed) notify(errorMessage(error), 'error') })
    return () => {
      disposed = true
      setArchiving(false)
      void window.zhiji.hideBrowser()
    }
  }, [source, viewMode, notify])

  useEffect(() => {
    if (source?.platform === 'paper' || viewMode !== 'original' || !browserHostRef.current) return
    const element = browserHostRef.current
    const update = (): void => {
      const rect = element.getBoundingClientRect()
      void window.zhiji.setBrowserBounds({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height
      })
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [viewMode, source])

  useEffect(() => {
    return () => {
      const id = activeChatRef.current
      activeChatRef.current = null
      if (id) void window.zhiji.cancelChat(id).catch(() => {})
      setStreamingId(null)
    }
  }, [sourceId])

  useEffect(() => {
    const unsubscribe = window.zhiji.onChatEvent((event: ChatEvent) => {
      if (event.conversationId !== activeChatRef.current) return
      if (event.type === 'chunk' && event.content) {
        setMessages((current) =>
          current.map((message) =>
            message.id === event.conversationId
              ? { ...message, content: `${message.content}${event.content}` }
              : message
          )
        )
      }
      if (event.type === 'done') {
        activeChatRef.current = null
        setMessages(current => current.map(message => message.id === event.conversationId
          ? { ...message, modelLabel: event.modelLabel }
          : message))
        setStreamingId(null)
      }
      if (event.type === 'error') {
        activeChatRef.current = null
        setStreamingId(null)
        setMessages((current) =>
          current.map((message) =>
            message.id === event.conversationId
              ? { ...message, status: 'error', content: event.message || 'AI 回答失败，请稍后再试。' }
              : message
          )
        )
      }
    })
    return unsubscribe
  }, [])

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })
  }, [messages])

  const readerHtml = useMemo(() => {
    if (!source) return ''
    return highlightKnowledgeTerms(
      source.html,
      source.relatedCards.map((card) => ({ id: card.id, title: card.title, aliases: card.aliases }))
    )
  }, [source])

  const originalPaperBlocksByPage = useMemo(() => {
    const grouped = new Map<number, PaperReadingBlock[]>()
    for (const block of paperReading?.blocks ?? []) {
      const entries = grouped.get(block.pageNumber) ?? []
      entries.push(block)
      grouped.set(block.pageNumber, entries)
    }
    return grouped
  }, [paperReading])

  const structuredPaperPages = useMemo((): StructuredPaperPage[] => {
    if (!source || !paperReading) return []
    const pageTexts = paperPageTexts(source.content)
    const terms = source.relatedCards.map((card) => ({ id: card.id, title: card.title, aliases: card.aliases }))
    const highlightedCardIds = new Set<string>()
    // Reference entries are removed geometrically during layout extraction.
    // Do not discard an entire page here: a page may contain tables and the
    // conclusion above “References”, and appendices can resume after the
    // reference section on later pages.
    const pages = paperReading.pages.filter((page) =>
      paperReading.blocks.some((block) => block.pageNumber === page.pageNumber) ||
      Boolean(page.headings?.length) ||
      Boolean(page.visuals?.length)
    ).map((page) => {
      const pageText = pageTexts.get(page.pageNumber) ?? ''
      const normalizedPage = normalizePaperSearchText(pageText)
      const blocks = paperReading.blocks.filter((block) => block.pageNumber === page.pageNumber)
      const blockOrders = paperBlockDocumentOrders(blocks, pageText)
      for (const block of blocks) {
        if (Number.isFinite(block.sourceOrder)) blockOrders.set(block.index, block.sourceOrder as number)
      }
      // PDF prose can begin with a visual reference (for example,
      // "Fig. 3. Notably ..."). Older imports classified those sentences as
      // captions. Keep only the first genuine caption for each numbered visual
      // and let duplicate references remain readable body paragraphs.
      const captionBlocks = uniquePaperCaptionBlocks(blocks)
      const labels = [...captionBlocks.map((block) => block.english), ...paperVisualLabels(pageText)]
        .filter((label, index, all) => {
          const identity = paperVisualIdentity(label)
          return identity
            ? all.findIndex((candidate) => paperVisualIdentity(candidate) === identity) === index
            : all.findIndex((candidate) => normalizePaperSearchText(candidate) === normalizePaperSearchText(label)) === index
        })
      const visuals: PaperVisualSlice[] = page.visuals?.length
        ? page.visuals.map((visual) => ({ ...visual }))
        : inferPaperVisualSlices(page, blocks, labels)
      const captions = visuals.map((visual) => {
        if (visual.hideCaption) return undefined
        const identity = paperVisualIdentity(visual.label)
        return identity ? captionBlocks.find((block) => paperVisualIdentity(block.english) === identity) : undefined
      })
      const captionBlockIndexes = new Set(captions.map((block) => block?.index))
      const items: StructuredPaperItem[] = []
      if (page.headings?.length) {
        const titleHeadingIndexes = paperTitleHeadingIndexes(page.pageNumber, page.headings, paperReading.title)
        page.headings.forEach((heading, index) => {
          // The document header already owns the paper title. PDF extraction
          // commonly finds the same title again on page 1; rendering it twice
          // creates a false hierarchy and can separate Abstract from its body.
          if (titleHeadingIndexes.has(index) || !shouldRenderPaperPageHeading(page.pageNumber, heading.text, paperReading.title)) return
          if (visuals.some((visual) => visual.embeddedText && paperBlockCoveredByVisual(heading, visual))) return
          items.push({
            kind: 'heading',
            key: `heading-${page.pageNumber}-${index}`,
            heading: heading.text,
            headingLevel: heading.level,
            order: Number.isFinite(heading.sourceOrder) ? heading.sourceOrder : index
          })
        })
      } else if (!page.headings || !visuals.some((visual) => visual.embeddedText)) {
        // A geometry-aware pass can legitimately find zero headings. Re-reading
        // flattened table cells as plain text promotes labels like "Method".
        pageText.split(/\n+/).map((line) => line.trim()).forEach((line, index) => {
          const heading = paperHeadingInfo(line)
          if (!heading || !shouldRenderPaperPageHeading(page.pageNumber, heading.text, paperReading.title)) return
          const order = normalizedPage.indexOf(normalizePaperSearchText(line))
          items.push({
            kind: 'heading',
            key: `heading-${page.pageNumber}-${index}`,
            heading: heading.text,
            headingLevel: heading.level,
            order: order >= 0 ? order : index
          })
        })
      }
      for (const block of blocks) {
        if (
          captionBlockIndexes.has(block.index) ||
          visuals.some((visual) => (visual.embeddedText || (visual.kind === 'table' && paperBlockLooksLikeTable(block))) &&
            paperBlockCoveredByVisual(block, visual))
        ) continue
        const translated = block.chinese
          ? block.kind === 'equation'
            ? paperEquationHtml(block.chinese)
            : `<p>${paperTranslationHtml(block.chinese)}</p>`
          : ''
        items.push({
          kind: 'paragraph',
          key: `paragraph-${block.index}`,
          order: blockOrders.get(block.index) ?? block.index,
          block: { ...block, chineseHtml: translated }
        })
      }
      visuals.forEach((visual, index) => {
        const captionBlock = captions[index]
        if (captionBlock?.chinese) {
          visual.captionHtml = paperTranslationHtml(captionBlock.chinese)
        } else if (captionBlock) {
          visual.label = captionBlock.english
        }
        const found = Number.isFinite(visual.sourceOrder)
          ? visual.sourceOrder as number
          : captionBlock
            ? blockOrders.get(captionBlock.index) ?? -1
            : normalizedPage.indexOf(normalizePaperSearchText(visual.label).slice(0, 64))
        items.push({
          kind: 'visual',
          key: `visual-${page.pageNumber}-${index}`,
          order: found >= 0 ? found : 20_000 + index,
          visual
        })
      })
      const sortedItems = items.sort((left, right) => left.order - right.order)
      const mergedItems: StructuredPaperItem[] = []
      for (const item of sortedItems) {
        const previous = mergedItems.at(-1)
        if (
          previous?.kind === 'paragraph' && previous.block?.chinese &&
          item.kind === 'paragraph' && item.block?.chinese &&
          paperBlocksContinueSentence(previous.block, item.block)
        ) {
          const left = previous.block.chinese.trimEnd()
          const right = item.block.chinese.trimStart()
          const separator = /[\p{Script=Han}。！？；：，、]$/u.test(left) && /^[A-Za-z]/u.test(right) ? ' ' : ''
          const combinedChinese = `${left}${separator}${right}`
          previous.block = {
            ...previous.block,
            english: `${previous.block.english.trimEnd()} ${item.block.english.trimStart()}`,
            chinese: combinedChinese,
            chineseHtml: `<p>${paperTranslationHtml(combinedChinese)}</p>`,
            height: previous.block.height + item.block.height
          }
          continue
        }
        mergedItems.push(item)
      }
      for (const item of mergedItems) {
        if (item.kind === 'paragraph' && item.block?.chineseHtml) {
          const runInHeading = paperRunInHeading(item.block.english)
          if (runInHeading && item.block.chinese) {
            const translatedBody = stripTranslatedRunInHeading(item.block.chinese)
            const headingLabel = paperRunInHeadingLabel(runInHeading, item.block.chinese)
            item.block.runInHeading = headingLabel
            item.block.chineseHtml = `<p><strong class="paper-run-in-heading">${escapePaperText(headingLabel)}</strong> ${paperTranslationHtml(translatedBody)}</p>`
          }
          item.block.chineseHtml = highlightKnowledgeTerms(item.block.chineseHtml, terms, highlightedCardIds)
        } else if (item.kind === 'visual' && item.visual?.captionHtml) {
          item.visual.captionHtml = highlightKnowledgeTerms(item.visual.captionHtml, terms, highlightedCardIds)
        }
      }
      let previousBlock: PaperReadingBlock | null = null
      for (const item of mergedItems) {
        if (item.kind !== 'paragraph' || !item.block) {
          previousBlock = null
          continue
        }
        item.continuation = Boolean(previousBlock && paperBlocksContinueSentence(previousBlock, item.block))
        item.equationContinuation = Boolean(previousBlock && previousBlock.kind === 'equation' && item.block.kind === 'equation')
        item.gapBefore = item.continuation || item.equationContinuation
          ? 0
          : paperBlockGapBefore(previousBlock, item.block, page.width)
        previousBlock = item.block
      }
      return { page, items: mergedItems }
    })
    for (let index = 1; index < pages.length; index += 1) {
      const previous = [...pages[index - 1].items].reverse().find((item) => item.kind === 'paragraph' && item.block)?.block
      const current = pages[index].items.find((item) => item.kind === 'paragraph' && item.block)
      if (!previous || !current?.block || !paperBlocksContinueSentence(previous, current.block)) continue
      current.continuation = true
      current.gapBefore = 0
    }
    return pages
  }, [paperReading, source])

  useEffect(() => {
    if (!initialQuote || viewMode !== 'reader' || !readerRef.current || !readerHtml) return
    const frame = window.requestAnimationFrame(() => {
      const root = readerRef.current
      if (!root) return
      const range = findTextRange(root, initialQuote)
      if (!range) {
        notify('已打开来源，但旧摘录在当前离线正文中未能精确定位', 'neutral')
        return
      }
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      range.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      notify('已跳到这张知识卡对应的原文位置', 'success')
    })
    return () => window.cancelAnimationFrame(frame)
  }, [initialQuote, notify, readerHtml, viewMode])

  const openRelatedCard = async (id: string): Promise<void> => {
    try {
      const card = await window.zhiji.getCard(id)
      setSelectedCard(card)
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const archive = async (): Promise<void> => {
    if (!source) return
    setArchiving(true)
    try {
      const next = await window.zhiji.archiveCurrentSource(source.id)
      setSource(next)
      notify('正文、图片和页面快照已保存到本地', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setArchiving(false)
    }
  }

  const retryPaperTranslation = async (): Promise<void> => {
    if (!source || source.platform !== 'paper') return
    try {
      const reading = await window.zhiji.retryPaperTranslation(source.id)
      receivePaperReading(reading)
      setTranslationAttempt((attempt) => attempt + 1)
      notify('已继续后台翻译，会从未完成的段落接着处理', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const availableAiPaneWidth = (): number => {
    const workspace = workspaceRef.current?.getBoundingClientRect()
    const stage = sourceStageRef.current?.getBoundingClientRect()
    if (!workspace || !stage) return maximumAiPaneWidth
    return Math.max(minimumAiPaneWidth, Math.min(maximumAiPaneWidth, workspace.right - stage.left - minimumSourcePaneWidth))
  }

  const resizeAiPaneBy = (delta: number): void => {
    setAiPaneWidth((current) => Math.min(availableAiPaneWidth(), Math.max(minimumAiPaneWidth, current + delta)))
  }

  const moveAiPaneDivider = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const workspace = workspaceRef.current?.getBoundingClientRect()
    if (!workspace) return
    const width = workspace.right - event.clientX
    setAiPaneWidth(Math.min(availableAiPaneWidth(), Math.max(minimumAiPaneWidth, width)))
  }

  const finishAiPaneResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    setAiPaneResizing(false)
  }

  const updatePaperAnnotations = (next: PaperAnnotation[]): void => {
    if (!source || source.platform !== 'paper') return
    setPaperAnnotations(next)
    window.localStorage.setItem(paperAnnotationStorageKey(source.id), JSON.stringify(next))
  }

  const currentPaperAnnotationSelection = (): {
    snapshot: ReaderSelectionSnapshot
    quote: string
    blockIndex: number | null
    blockSnapshot: ReaderSelectionSnapshot | null
  } | null => {
    const root = readerRef.current
    const snapshot = readerSelectionSnapshotRef.current
    const quote = readerSelectionRef.current || selectedTextInside(root)
    if (!root || !snapshot || !quote) {
      notify('先在中文译文中选中一段文字', 'neutral')
      return null
    }
    const range = restoreReaderRange(root, snapshot)
    const startElement = range?.startContainer instanceof Element
      ? range.startContainer
      : range?.startContainer.parentElement
    const block = startElement?.closest<HTMLElement>('[data-block-index]')
    const parsedBlockIndex = block?.dataset.blockIndex ? Number(block.dataset.blockIndex) : null
    const blockSnapshot = block && range && block.contains(range.endContainer)
      ? snapshotReaderRange(block, range)
      : null
    return {
      snapshot,
      quote,
      blockIndex: parsedBlockIndex !== null && Number.isFinite(parsedBlockIndex) ? parsedBlockIndex : null,
      blockSnapshot
    }
  }

  const finishPaperAnnotation = (): void => {
    readerSelectionRef.current = ''
    readerSelectionLockedRef.current = false
    readerSelectionSnapshotRef.current = null
    readerSelectionGenerationRef.current += 1
    setFloatingAnnotationPosition(null)
    setAnnotationPalette(null)
    window.getSelection()?.removeAllRanges()
    flushDeferredReaderUpdates()
  }

  const addPaperAnnotation = (kind: PaperAnnotationKind, note: string | null = null, colorId?: string): void => {
    const selection = currentPaperAnnotationSelection()
    if (!selection) return
    const annotation: PaperAnnotation = {
      id: crypto.randomUUID(),
      kind,
      ...(colorId ? { colorId } : {}),
      quote: selection.quote,
      snapshot: selection.snapshot,
      blockIndex: selection.blockIndex,
      blockSnapshot: selection.blockSnapshot,
      note: note?.trim() || null,
      createdAt: new Date().toISOString()
    }
    updatePaperAnnotations([...paperAnnotations, annotation])
    setAnnotationNoteOpen(false)
    setAnnotationNote('')
    finishPaperAnnotation()
    notify(kind === 'note' ? '批注已保存到本地' : '标注已保存到本地', 'success')
  }

  const choosePaperAnnotationColor = (tool: 'highlight' | 'underline', color: string): void => {
    if (tool === 'highlight') setHighlightColor(color)
    else setUnderlineColor(color)
    addPaperAnnotation(tool === 'highlight' ? 'highlight-yellow' : 'underline-red', null, color)
  }

  const clearPaperAnnotationsInSelection = (): void => {
    const selection = currentPaperAnnotationSelection()
    if (!selection) return
    const next = paperAnnotations.filter((annotation) => (
      annotation.snapshot.end <= selection.snapshot.start || annotation.snapshot.start >= selection.snapshot.end
    ))
    updatePaperAnnotations(next)
    finishPaperAnnotation()
    notify(next.length === paperAnnotations.length ? '选中范围没有已保存的标注' : '已清除选中范围的标注', 'success')
  }

  const removePaperAnnotation = (annotationId: string): void => {
    updatePaperAnnotations(paperAnnotations.filter((annotation) => annotation.id !== annotationId))
  }

  const beginReaderSelection = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    if (event.target instanceof Element && event.target.closest('[data-selection-action]')) return
    readerSelectionRef.current = ''
    readerSelectionLockedRef.current = false
    readerSelectionSnapshotRef.current = null
    readerSelectionGenerationRef.current += 1
    setFloatingAnnotationPosition(null)
    setAnnotationPalette(null)
    setAnnotationNoteOpen(false)
    setAnnotationNote('')
    readerSelectionGestureRef.current = true
    const root = readerRef.current
    const boundary = textBoundaryAtPoint(event.clientX, event.clientY, root)
    const entry = root && boundary ? readerTextIndex(root).nodes.find(item => item.node === boundary.node) : null
    readerSelectionStartRef.current = entry && boundary ? entry.start + boundary.offset : null
  }

  const settleReaderSelection = (text: string, range: Range | null = null): void => {
    readerSelectionGestureRef.current = false
    readerSelectionStartRef.current = null
    readerSelectionGenerationRef.current += 1
    if (text) {
      readerSelectionRef.current = text.slice(0, 12000)
      const root = readerRef.current
      const activeRange = range ?? (window.getSelection()?.rangeCount ? window.getSelection()?.getRangeAt(0) ?? null : null)
      readerSelectionSnapshotRef.current = root && activeRange ? snapshotReaderRange(root, activeRange) : null
      readerSelectionLockedRef.current = true
      return
    }
    readerSelectionSnapshotRef.current = null
    readerSelectionLockedRef.current = false
    flushDeferredReaderUpdates()
  }

  const showFloatingAnnotationToolbar = (clientX: number, clientY: number): void => {
    const reader = readerRef.current?.getBoundingClientRect()
    const stage = sourceStageRef.current?.getBoundingClientRect()
    const boundaryLeft = Math.max(12, reader?.left ?? stage?.left ?? 12)
    const boundaryRight = Math.min(window.innerWidth - 12, reader?.right ?? stage?.right ?? window.innerWidth - 12)
    const availableWidth = Math.max(220, boundaryRight - boundaryLeft)
    const paletteWidth = Math.min(322, Math.max(220, availableWidth - 24))
    const horizontalInset = Math.min(paletteWidth / 2 + 12, availableWidth / 2)
    const left = Math.min(boundaryRight - horizontalInset, Math.max(boundaryLeft + horizontalInset, clientX))
    const placement = clientY > window.innerHeight * 0.56 ? 'above' : 'below'
    setFloatingAnnotationPosition({
      left,
      top: Math.min(window.innerHeight - 44, Math.max(44, clientY)),
      placement,
      paletteWidth
    })
  }

  const finishReaderSelection = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.target instanceof Element && event.target.closest('[data-selection-action]')) return
    const start = readerSelectionStartRef.current
    const root = readerRef.current
    const boundary = textBoundaryAtPoint(event.clientX, event.clientY, root)
    const entry = root && boundary ? readerTextIndex(root).nodes.find(item => item.node === boundary.node) : null
    const end = entry && boundary ? entry.start + boundary.offset : null
    // React may replace paragraph text nodes while a drag is in progress.
    // Store offsets in the reader text rather than retaining detached nodes.
    const coordinateRange = root && start !== null && end !== null
      ? rangeFromReaderOffsets(root, Math.min(start, end), Math.max(start, end))
      : null
    const coordinateText = coordinateRange?.toString().trim() ?? ''
    if (coordinateRange && coordinateText) {
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(coordinateRange)
    }
    const selection = window.getSelection()
    const activeRange = coordinateText && coordinateRange
      ? coordinateRange
      : (selection?.rangeCount ? selection.getRangeAt(0) : null)
    const text = coordinateText || selectedTextInside(readerRef.current)
    settleReaderSelection(text, activeRange)
    if (text) showFloatingAnnotationToolbar(event.clientX, event.clientY)
  }

  const beginKeyboardSelection = (): void => {
    readerSelectionRef.current = ''
    readerSelectionLockedRef.current = false
    readerSelectionSnapshotRef.current = null
    readerSelectionGenerationRef.current += 1
    readerSelectionGestureRef.current = true
  }

  const finishKeyboardSelection = (): void => {
    const selection = window.getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    const text = selectedTextInside(readerRef.current)
    settleReaderSelection(text, range)
    const rects = range ? Array.from(range.getClientRects()) : []
    const endRect = rects.at(-1)
    if (text && endRect) showFloatingAnnotationToolbar(endRect.right, endRect.bottom)
  }

  const cancelReaderSelection = (): void => {
    const selection = window.getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    const text = selectedTextInside(readerRef.current)
    settleReaderSelection(text, range)
    const rects = range ? Array.from(range.getClientRects()) : []
    const endRect = rects.at(-1)
    if (text && endRect) showFloatingAnnotationToolbar(endRect.right, endRect.bottom)
  }

  const captureSelection = async (): Promise<string> => {
    let text = ''
    if (source?.platform !== 'paper' && viewMode === 'original') {
      text = await window.zhiji.browserSelection()
    } else {
      text = readerSelectionRef.current || selectedTextInside(readerRef.current)
    }
    readerSelectionRef.current = ''
    readerSelectionLockedRef.current = false
    readerSelectionSnapshotRef.current = null
    readerSelectionGenerationRef.current += 1
    setFloatingAnnotationPosition(null)
    setAnnotationPalette(null)
    flushDeferredReaderUpdates()
    setSelectedText(text.slice(0, 12000))
    if (!text) notify('先在正文里选中一段文字', 'neutral')
    return text
  }

  const sendQuestion = async (): Promise<void> => {
    const typedQuestion = question.trim()
    const quotedText = selectedText.trim()
    if (!source || (!typedQuestion && !quotedText) || activeChatRef.current || speechInputState !== 'idle') return
    const effectiveQuestion = typedQuestion || implicitSelectionQuestion
    const conversationId = crypto.randomUUID()
    const createdAt = new Date().toISOString()
    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: effectiveQuestion,
      quotedText: quotedText || null,
      createdAt
    }
    const assistantMessage: ChatMessage = {
      id: conversationId,
      role: 'assistant',
      content: '',
      createdAt
    }
    setMessages((current) => [...current, userMessage, assistantMessage])
    activeChatRef.current = conversationId
    setStreamingId(conversationId)
    const request = {
      conversationId,
      sourceId: source.id,
      question: effectiveQuestion,
      selectedText: quotedText || null,
      history: messages
        .filter((message) => message.content.trim() && !message.status)
        .map((message) => ({
          role: message.role,
          content: message.content,
          quotedText: message.quotedText ?? null
        }))
    }
    setQuestion('')
    setSelectedText('')
    try {
      await window.zhiji.sendChat(request)
    } catch (error) {
      if (activeChatRef.current !== conversationId) return
      activeChatRef.current = null
      setStreamingId(null)
      setMessages(current => current.map(message => message.id === conversationId
        ? { ...message, content: errorMessage(error), status: 'error' }
        : message))
    }
  }

  const stopChat = async (): Promise<void> => {
    const id = activeChatRef.current
    if (!id) return
    activeChatRef.current = null
    setStreamingId(null)
    setMessages(current => current.map(message => message.id === id
      ? { ...message, status: 'stopped' }
      : message))
    await window.zhiji.cancelChat(id).catch(error => notify(errorMessage(error), 'error'))
  }

  const rememberAssistantSelection = (messageId: string, element: HTMLElement): void => {
    const text = selectedTextInside(element).slice(0, 12000)
    if (text) setAssistantSelection({ messageId, text })
  }

  const prepareDraft = async (message: ChatMessage, text: string, mode: 'selection' | 'full'): Promise<void> => {
    if (!source) return
    const selected = text.trim()
    if (!selected || draftPreparing) return
    setDraftPreparing({ messageId: message.id, mode })
    try {
      const messageIndex = messages.findIndex((entry) => entry.id === message.id)
      const questionMessage = messageIndex > 0
        ? messages.slice(0, messageIndex).reverse().find((entry) => entry.role === 'user')
        : undefined
      const drafts = await window.zhiji.createExplanationKnowledgeDrafts({
        sourceId: source.id,
        explanation: selected,
        question: questionMessage?.content,
        selectedText: questionMessage?.quotedText ?? null,
        limit: 4
      })
      const candidates = drafts.map((entry): CompletionCandidate => {
        return {
          id: `explanation-${crypto.randomUUID()}`,
          draft: entry,
          decision: entry.suggestedExistingCardId ? 'supplement' : 'create',
          selected: false,
          expanded: drafts.length === 1
        }
      })
      if (!candidates.length) {
        notify('这段讲解里没有识别到可独立保存的知识点', 'neutral')
        return
      }
      setAssistantSelection(null)
      setExplanationCandidates(candidates)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setDraftPreparing(null)
    }
  }

  const saveExplanationCandidates = async (): Promise<void> => {
    if (!explanationCandidates) return
    const selected = explanationCandidates.filter((candidate) => candidate.selected)
    if (!selected.length || selected.some((candidate) => !draftReady(candidate.draft))) return
    setExplanationSaving(true)
    try {
      const saved = await window.zhiji.confirmCards({ sourceId, changes: selected.map(candidate => cardChange(candidate, libraryCards)) })
      setSessionCards((current) => {
        const savedIds = new Set(saved.map((card) => card.id))
        return [...saved, ...current.filter((card) => !savedIds.has(card.id))]
      })
      setLibraryCards(await window.zhiji.listCards())
      setExplanationCandidates(null)
      const refreshed = await window.zhiji.getSource(sourceId)
      if (refreshed) setSource(refreshed)
      notify(`已写入 ${saved.length} 个独立知识点`, 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setExplanationSaving(false)
    }
  }

  const organizeSourceKnowledge = async (): Promise<void> => {
    if (!source || organizing) return
    if (source.status !== 'ready' || !source.content.trim()) {
      setOrganizeError('先点击右上角“保存离线版”，AI 才能依据完整的本地正文整理知识点。')
      setOrganizeAttempted(true)
      return
    }
    setOrganizing(true)
    setOrganizeError(null)
    setOrganizeAttempted(true)
    try {
      let result = await window.zhiji.getSourceKnowledgeDrafts(source.id)
      if (result.status !== 'ready') {
        result = await window.zhiji.refreshSourceKnowledgeDrafts({ sourceId: source.id, limit: 6 })
      }
      if (result.status === 'waiting-ai' || result.status === 'failed') {
        throw new Error(result.error || '暂时无法整理知识点')
      }
      const sessionIds = new Set(sessionCards.map((card) => card.id))
      const candidates = result.drafts
        .filter((entry) => !entry.suggestedExistingCardId || !sessionIds.has(entry.suggestedExistingCardId))
        .map((entry, index): CompletionCandidate => {
          return {
            id: `${source.id}-${index}-${crypto.randomUUID()}`,
            draft: entry,
            decision: entry.suggestedExistingCardId ? 'supplement' : 'create',
            selected: true,
            expanded: false
          }
        })
      setCompletionCandidates(candidates)
      setSourceAnalysis(result)
    } catch (error) {
      setOrganizeError(errorMessage(error))
    } finally {
      setOrganizing(false)
    }
  }

  const showCompletion = (): void => {
    setCompletionIds(new Set(sessionCards.map((card) => card.id)))
    setCompletionOpen(true)
    if (viewMode === 'original' && source?.html && source.platform !== 'paper') {
      setViewMode('reader')
    }
    if (!organizeAttempted) void organizeSourceKnowledge()
  }

  const completeLearning = async (includeSelected = true): Promise<void> => {
    if (!source || completing) return
    setCompleting(true)
    try {
      const completeWith = includeSelected ? [...completionIds] : []
      const changes = includeSelected ? completionCandidates.filter(entry => entry.selected).map(entry => cardChange(entry, libraryCards)) : []
      const saved = await window.zhiji.confirmCards({ sourceId: source.id, changes, completeWith })
      const uniqueCardIds = [...new Set([...completeWith, ...saved.map(card => card.id)])]
      setCompletionOpen(false)
      setSessionCards([])
      setCompletionCandidates([])
      setOrganizeAttempted(false)
      const refreshed = await window.zhiji.getSource(source.id)
      if (refreshed) setSource(refreshed)
      notify(uniqueCardIds.length ? `本次学习完成，记录了 ${uniqueCardIds.length} 个知识点` : '已记录本次阅读，没有生成知识卡', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setCompleting(false)
    }
  }

  const selectedKnowledgeCount = completionIds.size + completionCandidates.filter((entry) => entry.selected).length
  const paperProgress = paperReading?.totalBlocks
    ? Math.round((paperReading.completedBlocks / paperReading.totalBlocks) * 100)
    : 0
  const browserModeVisible = source?.platform !== 'paper' && viewMode === 'original'
  const workspaceClassName = [
    'learning-workspace',
    memoryPaneCollapsed ? 'is-memory-collapsed' : '',
    aiPaneCollapsed ? 'is-ai-collapsed' : ''
  ].filter(Boolean).join(' ')

  if (!source) {
    return <div className="center-empty"><LoaderCircle className="spin" size={28} /><p>正在打开学习现场…</p></div>
  }

  return (
    <div
      ref={workspaceRef}
      className={workspaceClassName}
      style={{ '--ai-pane-width': `${aiPaneWidth}px` } as CSSProperties}
    >
      <aside className={`memory-context-pane${memoryPaneCollapsed ? ' is-collapsed' : ''}`}>
        {memoryPaneCollapsed ? (
          <button
            type="button"
            className="collapsed-pane-control"
            aria-label="展开旧知识"
            aria-expanded="false"
            title="展开旧知识"
            onClick={() => setMemoryPaneCollapsed(false)}
          >
            <PanelLeftOpen size={17} />
            <span>旧知识</span>
          </button>
        ) : (
          <>
            <div className="context-pane-header">
              <button className="icon-button" onClick={onBack} aria-label="回到首页" title="回到首页"><ArrowLeft size={17} /></button>
              <div>
                <small>本篇关联</small>
                <strong>{source.relatedCards.length} 个旧知识</strong>
              </div>
              <button
                type="button"
                className="icon-button quiet pane-toggle-button"
                aria-label="收起旧知识"
                aria-expanded="true"
                title="收起旧知识"
                onClick={() => setMemoryPaneCollapsed(true)}
              ><PanelLeftClose size={16} /></button>
            </div>
            <div className="context-source-meta">
              <span>{platformLabel(source.platform)}</span>
              <p>{source.title}</p>
              <small>{source.wordCount ? `${source.wordCount.toLocaleString()} 字` : '尚未提取正文'} · {formatDate(source.createdAt)}</small>
            </div>
            <div className="related-memory-list">
              {source.relatedCards.map((card, index) => (
                <button key={card.id} onClick={() => void openRelatedCard(card.id)}>
                  <span className="relation-node">{index + 1}</span>
                  <span>
                    <strong>{card.title}</strong>
                    <small>学过 {card.learningCount} 次 · {card.sourceCount} 来源</small>
                  </span>
                </button>
              ))}
              {source.relatedCards.length === 0 && (
                <div className="context-empty">
                  <Link2 size={21} />
                  <p>归档正文后，相关旧知识会出现在这里。</p>
                </div>
              )}
            </div>
            <button className="finish-learning-button" onClick={showCompletion}>
              <Sparkles size={17} />
              {sourceAnalysis?.status === 'analyzing'
                ? 'AI 正在整理…'
                : sourceAnalysis?.status === 'ready' && sourceAnalysis.drafts.length
                  ? `查看 ${sourceAnalysis.drafts.length} 个候选`
                  : '整理并完成'}
            </button>
          </>
        )}
      </aside>

      <section ref={sourceStageRef} className="source-stage">
        <header className="source-toolbar">
          {source.platform === 'paper' ? <div /> : (
            <div className="browser-controls">
              <button className="icon-button" aria-label="后退" title="后退" disabled={!browserState.canGoBack || !browserModeVisible} onClick={() => void window.zhiji.browserBack().then(setBrowserState)}><ChevronLeft size={17} /></button>
              <button className="icon-button" aria-label="前进" title="前进" disabled={!browserState.canGoForward || !browserModeVisible} onClick={() => void window.zhiji.browserForward().then(setBrowserState)}><ChevronRight size={17} /></button>
              <button className="icon-button" aria-label="刷新原网页" title="刷新原网页" disabled={!browserModeVisible} onClick={() => void window.zhiji.browserReload().then(setBrowserState)}><RefreshCw className={browserState.loading ? 'spin' : ''} size={15} /></button>
            </div>
          )}
          <div className="source-view-switch">
            {source.platform === 'paper' ? (
              <>
                <button className={viewMode === 'original' ? 'is-active' : ''} onClick={() => setViewMode('original')}>英文</button>
                <button className={viewMode === 'chinese' ? 'is-active' : ''} onClick={() => setViewMode('chinese')}>中文</button>
              </>
            ) : (
              <>
                {source.kind === 'web' && source.url ? (
                  <button className={viewMode === 'original' ? 'is-active' : ''} onClick={() => setViewMode('original')}>原网页</button>
                ) : null}
                <button className={viewMode === 'reader' ? 'is-active' : ''} disabled={!source.html} onClick={() => setViewMode('reader')}>阅读模式</button>
              </>
            )}
          </div>
          <div className="source-toolbar-actions">
            {source.platform === 'paper' && viewMode === 'chinese' && paperReading ? (
              <span className={`paper-translation-compact ${paperReading.translationStatus}`}>
                <Languages size={14} />
                {paperReading.translationStatus === 'ready'
                  ? '译文完成'
                  : paperReading.translationStatus === 'failed'
                    ? '翻译中断'
                    : `${paperProgress}%`}
              </span>
            ) : null}
            <button data-selection-action className="button ghost compact" onClick={() => void captureSelection()}><Highlighter size={15} /> 引用选中</button>
            {source.kind === 'web' && (
              <button className="button ghost compact" onClick={() => void archive()} disabled={archiving}>
                {archiving ? <LoaderCircle className="spin" size={15} /> : <FileDown size={15} />}
                {source.status === 'ready' ? '重新归档' : source.platform === 'xiaohongshu' ? '保存图文' : source.platform === 'douyin' ? '保存视频' : '保存离线版'}
              </button>
            )}
          </div>
        </header>

        <div className="source-content-shell">
          {browserModeVisible ? (
            <div ref={browserHostRef} className="browser-host">
              <div className="browser-underlay"><ExternalLink size={20} /><p>原网页正在独立安全容器中显示</p></div>
            </div>
          ) : source.platform === 'paper' ? (
            viewMode === 'original' ? (
              <div
                ref={readerRef}
                className="translated-paper-scroll page-scroll"
                onPointerDown={beginReaderSelection}
                onPointerUp={finishReaderSelection}
                onPointerCancel={cancelReaderSelection}
                onKeyDown={beginKeyboardSelection}
                onKeyUp={finishKeyboardSelection}
              >
                {paperReading ? (
                  <div className="translated-paper-pages">
                    {paperReading.pages.map((page) => (
                      <section
                        key={page.pageNumber}
                        className="translated-paper-page"
                        style={{ aspectRatio: `${page.width} / ${page.height}` }}
                        aria-label={`论文第 ${page.pageNumber} 页`}
                      >
                        <img
                          src={sourceAssetTransport(`zhiji-asset://source/${source.id}/${page.imageAsset.split('/').map(encodeURIComponent).join('/')}?v=${paperReading.layoutVersion ?? 1}`)}
                          alt=""
                        />
                        {(originalPaperBlocksByPage.get(page.pageNumber) ?? []).map((block) => (
                          <OriginalPaperBlockView
                            key={block.index}
                            block={block}
                            pageWidth={page.width}
                            pageHeight={page.height}
                          />
                        ))}
                      </section>
                    ))}
                  </div>
                ) : (
                  <div className="center-empty reader-empty"><LoaderCircle className="spin" size={24} /><p>正在识别原 PDF 版面…</p></div>
                )}
              </div>
            ) : (
              <div
                ref={readerRef}
                className="paper-structured-reader page-scroll"
                onPointerDown={beginReaderSelection}
                onPointerUp={finishReaderSelection}
                onPointerCancel={cancelReaderSelection}
                onKeyDown={beginKeyboardSelection}
                onKeyUp={finishKeyboardSelection}
                onClick={(event) => {
                  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-card-id]')
                  if (target?.dataset.cardId) void openRelatedCard(target.dataset.cardId)
                }}
              >
                {paperReading ? (
                  <article className="paper-structured-document">
                    <header className="paper-structured-header">
                      <p>学术论文{paperReading.venue ? ` · ${paperReading.venue}` : ''}{paperReading.year ? ` · ${paperReading.year}` : ''}</p>
                      <h1>{paperReading.title}</h1>
                      <span>{paperReading.authors.join(' · ')}</span>
                    </header>
                    {createPortal(floatingAnnotationPosition ? (
                      <div
                        className={`paper-floating-annotation-toolbar is-${floatingAnnotationPosition.placement}`}
                        style={{
                          left: floatingAnnotationPosition.left,
                          top: floatingAnnotationPosition.top,
                          '--annotation-palette-width': `${floatingAnnotationPosition.paletteWidth}px`
                        } as CSSProperties}
                        role="toolbar"
                        aria-label="选中文字标注工具"
                        data-selection-action
                        data-reader-exclude
                      >
                        <div className="paper-annotation-actions">
                          <div className="annotation-tool-split">
                            <button
                              type="button"
                              className="annotation-tool-main"
                              title={`${paperAnnotationColor(highlightColor).label}涂鸦笔`}
                              aria-label={`${paperAnnotationColor(highlightColor).label}高亮选中文字`}
                              onClick={() => addPaperAnnotation('highlight-yellow', null, highlightColor)}
                            >
                              <Highlighter size={15} />
                              <span className="annotation-current-color" style={{ '--annotation-color': paperAnnotationColor(highlightColor).color } as CSSProperties} />
                            </button>
                            <button
                              type="button"
                              className="annotation-palette-trigger"
                              title="选择涂鸦颜色"
                              aria-label="选择涂鸦颜色"
                              aria-expanded={annotationPalette === 'highlight'}
                              onClick={() => setAnnotationPalette((current) => current === 'highlight' ? null : 'highlight')}
                            ><ChevronDown size={12} /></button>
                            {annotationPalette === 'highlight' ? (
                              <div className="annotation-color-palette" role="menu" aria-label="涂鸦颜色">
                                <strong>主题颜色</strong>
                                <div className="annotation-theme-colors">
                                  {paperThemeAnnotationColors.map((color) => (
                                    <button
                                      key={color.id}
                                      type="button"
                                      role="menuitemradio"
                                      aria-checked={highlightColor === color.id}
                                      aria-label={`${color.label}涂鸦笔`}
                                      title={color.label}
                                      className="annotation-color-option"
                                      style={{ '--annotation-color': color.color } as CSSProperties}
                                      onClick={() => choosePaperAnnotationColor('highlight', color.id)}
                                    ><span />{highlightColor === color.id ? <Check size={11} /> : null}</button>
                                  ))}
                                </div>
                                <strong>标准颜色</strong>
                                <div className="annotation-standard-colors">
                                  {paperStandardAnnotationColors.map((color) => (
                                    <button
                                      key={color.id}
                                      type="button"
                                      role="menuitemradio"
                                      aria-checked={highlightColor === color.id}
                                      aria-label={`${color.label}涂鸦笔`}
                                      title={color.label}
                                      className="annotation-color-option"
                                      style={{ '--annotation-color': color.color } as CSSProperties}
                                      onClick={() => choosePaperAnnotationColor('highlight', color.id)}
                                    ><span />{highlightColor === color.id ? <Check size={11} /> : null}</button>
                                  ))}
                                </div>
                              </div>
                            ) : null}
                          </div>
                          <div className="annotation-tool-split">
                            <button
                              type="button"
                              className="annotation-tool-main"
                              title={`${paperAnnotationColor(underlineColor).label}下划线`}
                              aria-label={`给选中文字加${paperAnnotationColor(underlineColor).label}下划线`}
                              onClick={() => addPaperAnnotation('underline-red', null, underlineColor)}
                            >
                              <Underline size={15} />
                              <span className="annotation-current-line" style={{ '--annotation-color': paperAnnotationColor(underlineColor).color } as CSSProperties} />
                            </button>
                            <button
                              type="button"
                              className="annotation-palette-trigger"
                              title="选择下划线颜色"
                              aria-label="选择下划线颜色"
                              aria-expanded={annotationPalette === 'underline'}
                              onClick={() => setAnnotationPalette((current) => current === 'underline' ? null : 'underline')}
                            ><ChevronDown size={12} /></button>
                            {annotationPalette === 'underline' ? (
                              <div className="annotation-color-palette" role="menu" aria-label="下划线颜色">
                                <strong>主题颜色</strong>
                                <div className="annotation-theme-colors">
                                  {paperThemeAnnotationColors.map((color) => (
                                    <button
                                      key={color.id}
                                      type="button"
                                      role="menuitemradio"
                                      aria-checked={underlineColor === color.id}
                                      aria-label={`${color.label}下划线`}
                                      title={color.label}
                                      className="annotation-color-option is-line"
                                      style={{ '--annotation-color': color.color } as CSSProperties}
                                      onClick={() => choosePaperAnnotationColor('underline', color.id)}
                                    ><span />{underlineColor === color.id ? <Check size={11} /> : null}</button>
                                  ))}
                                </div>
                                <strong>标准颜色</strong>
                                <div className="annotation-standard-colors">
                                  {paperStandardAnnotationColors.map((color) => (
                                    <button
                                      key={color.id}
                                      type="button"
                                      role="menuitemradio"
                                      aria-checked={underlineColor === color.id}
                                      aria-label={`${color.label}下划线`}
                                      title={color.label}
                                      className="annotation-color-option is-line"
                                      style={{ '--annotation-color': color.color } as CSSProperties}
                                      onClick={() => choosePaperAnnotationColor('underline', color.id)}
                                    ><span />{underlineColor === color.id ? <Check size={11} /> : null}</button>
                                  ))}
                                </div>
                              </div>
                            ) : null}
                          </div>
                          <button type="button" title="加粗" aria-label="加粗选中文字" onClick={() => addPaperAnnotation('bold')}><Bold size={15} /></button>
                          <button type="button" className={annotationNoteOpen ? 'is-active' : ''} title="添加文字批注" aria-label="给选中文字添加批注" onClick={() => setAnnotationNoteOpen((current) => !current)}><MessageSquareText size={15} /></button>
                          <button type="button" title="清除选中范围的标注" aria-label="清除选中范围的标注" onClick={clearPaperAnnotationsInSelection}><Eraser size={15} /></button>
                        </div>
                        {annotationNoteOpen ? (
                          <div className="paper-annotation-note-editor">
                            <input
                              autoFocus
                              value={annotationNote}
                              onChange={(event) => setAnnotationNote(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' && annotationNote.trim()) addPaperAnnotation('note', annotationNote)
                                if (event.key === 'Escape') {
                                  event.stopPropagation()
                                  setAnnotationNoteOpen(false)
                                  setAnnotationNote('')
                                }
                              }}
                              placeholder="写下你的理解…"
                              aria-label="批注文字"
                            />
                            <button type="button" className="button ghost compact" onClick={() => addPaperAnnotation('note', annotationNote)} disabled={!annotationNote.trim()}>保存</button>
                          </div>
                        ) : null}
                      </div>
                    ) : null, document.body)}
                    {paperReading.translationStatus !== 'ready' ? (
                      <div className={`paper-translation-banner structured ${paperReading.translationStatus}`}>
                        <span className="paper-translation-symbol"><Languages size={17} /></span>
                        <span>
                          <strong>
                            {paperReading.translationStatus === 'failed'
                              ? '逐段翻译已暂停'
                              : paperReading.translationStatus === 'waiting-ai'
                                ? '等待连接 AI'
                                : '正在逐段生成学术译文'}
                          </strong>
                          <small>
                            已完成 {paperReading.completedBlocks}/{paperReading.totalBlocks} 段 · {paperProgress}%
                            {paperReading.translationError ? ` · ${paperReading.translationError}` : ' · 每完成一段都会立即保存到本地'}
                          </small>
                        </span>
                        {['failed', 'waiting-ai'].includes(paperReading.translationStatus) ? (
                          <button className="button ghost compact" onClick={() => void retryPaperTranslation()}>
                            <RotateCcw size={14} /> 继续翻译
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                    <div className="paper-structured-pages">
                      {structuredPaperPages.map(({ page, items }) => (
                        <section key={page.pageNumber} className="paper-structured-page" aria-label={`中文译文第 ${page.pageNumber} 页`}>
                          <span className="paper-structured-page-label">PAGE {page.pageNumber}</span>
                          {items.map((item) => {
                            if (item.kind === 'heading' && item.heading) {
                              return item.headingLevel === 3
                                ? <h3 key={item.key}>{item.heading}</h3>
                                : <h2 key={item.key}>{item.heading}</h2>
                            }
                            if (item.kind === 'visual' && item.visual) {
                              return <PaperVisualFigure
                                key={item.key}
                                sourceId={source.id}
                                page={page}
                                visual={item.visual}
                                layoutVersion={paperReading.layoutVersion ?? 1}
                              />
                            }
                            const block = item.block
                            if (!block) return null
                            return (
                              <section
                                key={item.key}
                                className={`paper-translated-paragraph ${block.kind} ${block.status}${block.runInHeading ? ' has-run-in-heading' : ''}${item.continuation ? ' sentence-continuation' : ''}${item.equationContinuation ? ' equation-continuation' : ''}`}
                                data-page={block.pageNumber}
                                data-block-index={block.index}
                                style={{ '--paper-gap-before': `${item.gapBefore ?? 0}px` } as CSSProperties}
                              >
                                {block.chineseHtml ? (
                                  <div dangerouslySetInnerHTML={{ __html: block.chineseHtml }} />
                                ) : (
                                  <>
                                  <div className="paper-translation-placeholder" data-reader-exclude>
                                    {block.status === 'failed'
                                      ? `第 ${block.index + 1} 段暂未译出，请在上方继续翻译。`
                                      : block.status === 'translating'
                                        ? <><LoaderCircle className="spin" size={15} /> 正在翻译第 {block.index + 1} 段…</>
                                    : `第 ${block.index + 1} 段等待翻译…`}
                                  </div>
                                  <p lang="en" style={{ overflowWrap: 'anywhere' }}>{block.english}</p>
                                  </>
                                )}
                                {paperAnnotations.filter((annotation) => annotation.kind === 'note' && annotation.blockIndex === block.index).map((annotation) => (
                                  <aside key={annotation.id} className="paper-inline-note" data-selection-action data-reader-exclude>
                                    <MessageSquareText size={13} />
                                    <span><q>{annotation.quote}</q><strong>{annotation.note}</strong></span>
                                    <button type="button" aria-label="删除这条批注" title="删除批注" onClick={() => removePaperAnnotation(annotation.id)}><X size={12} /></button>
                                  </aside>
                                ))}
                              </section>
                            )
                          })}
                        </section>
                      ))}
                    </div>
                  </article>
                ) : (
                  <div className="center-empty reader-empty"><LoaderCircle className="spin" size={24} /><p>正在整理论文段落…</p></div>
                )}
              </div>
            )
          ) : (
            <div
              ref={readerRef}
              className="reader-content page-scroll"
              onPointerDown={beginReaderSelection}
              onPointerUp={finishReaderSelection}
              onPointerCancel={cancelReaderSelection}
              onKeyDown={beginKeyboardSelection}
              onKeyUp={finishKeyboardSelection}
              onClick={(event) => {
                const target = (event.target as HTMLElement).closest<HTMLElement>('[data-card-id]')
                if (target?.dataset.cardId) void openRelatedCard(target.dataset.cardId)
              }}
            >
              <header className="reader-article-header">
                <p>{platformLabel(source.platform)} · {source.author || '作者未记录'}</p>
                <h1>{source.title}</h1>
                {source.excerpt ? <blockquote>{source.excerpt}</blockquote> : null}
              </header>
              {readerHtml ? (
                <div className="reader-article" dangerouslySetInnerHTML={{ __html: readerHtml }} />
              ) : (
                <div className="center-empty reader-empty">
                  <BookOpen size={27} />
                  <h2>还没有可阅读的离线正文</h2>
                  <p>回到原网页，点击“保存离线版”。</p>
                </div>
              )}
            </div>
          )}

          {selectedCard && (
            <aside className="knowledge-popover" aria-label={`${selectedCard.title} 知识卡`}>
              <button className="popover-close" onClick={() => setSelectedCard(null)}><X size={15} /></button>
              <p className="eyebrow">以前学过 {selectedCard.learningCount} 次</p>
              <h2>{selectedCard.title}</h2>
              <KnowledgeBodyView body={selectedCard.body} compact />
              <div className="knowledge-popover-footer">
                <span>{selectedCard.sourceCount} 个来源</span>
                <button onClick={() => onOpenCard(selectedCard)}>打开完整知识卡 <ArrowRight size={14} /></button>
              </div>
            </aside>
          )}

          {completionOpen && (
            <aside className="completion-panel">
              <div className="completion-heading">
                <div>
                  <p className="eyebrow">由你确认</p>
                  <h2>整理这次学到的知识</h2>
                </div>
                <button className="icon-button" onClick={() => setCompletionOpen(false)}><X size={17} /></button>
              </div>
              <p className="completion-note">AI 只提出候选。只有你勾选并确认的内容才会写进第二大脑。</p>
              <div className="completion-list knowledge-candidate-list">
                {sessionCards.map((card) => {
                  const checked = completionIds.has(card.id)
                  return (
                    <button
                      key={card.id}
                      className={checked ? 'is-checked' : ''}
                      onClick={() => setCompletionIds((current) => {
                        const next = new Set(current)
                        if (next.has(card.id)) next.delete(card.id)
                        else next.add(card.id)
                        return next
                      })}
                    >
                      {checked ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                      <span><strong>{card.title}</strong><small>你在陪读对话中保存 · 目前学过 {card.learningCount} 次</small></span>
                    </button>
                  )
                })}
                {organizing && (
                  <div className="organizing-state">
                    <LoaderCircle className="spin" size={19} />
                    <span><strong>正在通读本篇并整理候选…</strong><small>会识别 3–6 个可长期复用的原子知识点</small></span>
                  </div>
                )}
                {!organizing && organizeError && (
                  <div className="organize-message is-error">
                    <MessageCircleQuestion size={18} />
                    <span><strong>暂时无法自动整理</strong><small>{organizeError}</small></span>
                    {organizeError.includes('API Key') ? (
                      <button className="button ghost compact" onClick={onOpenSettings}>去设置</button>
                    ) : (
                      <button className="button ghost compact" onClick={() => void organizeSourceKnowledge()}>重试</button>
                    )}
                  </div>
                )}
                {!organizing && !organizeError && organizeAttempted && completionCandidates.length === 0 && sessionCards.length === 0 && (
                  <div className="organize-message">
                    <CheckCircle2 size={18} />
                    <span><strong>没有可靠的候选知识点</strong><small>你仍可以只记录“这篇我读过”，不会创建空知识卡。</small></span>
                  </div>
                )}
                {completionCandidates.length > 1 && (
                  <div className="candidate-selection-bar">
                    <span>已选 {completionCandidates.filter(item => item.selected).length} / {completionCandidates.length}</span>
                    <button type="button" className="text-button" disabled={completing}
                      onClick={() => setCompletionCandidates(items => {
                        const selected = !items.every(item => item.selected)
                        return items.map(item => ({ ...item, selected }))
                      })}>
                      {completionCandidates.every(item => item.selected) ? '取消全选' : '全选候选'}
                    </button>
                  </div>
                )}
                {completionCandidates.map((candidate) => (
                  <article key={candidate.id} className={`knowledge-candidate${candidate.selected ? ' is-selected' : ''}`}>
                    <div className="candidate-summary">
                      <button
                        className="candidate-check"
                        aria-label={candidate.selected ? `取消选择 ${candidate.draft.title}` : `选择 ${candidate.draft.title}`}
                        onClick={() => setCompletionCandidates((current) => current.map((entry) => entry.id === candidate.id ? { ...entry, selected: !entry.selected } : entry))}
                      >
                        {candidate.selected ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                      </button>
                      <button
                        className="candidate-main"
                        onClick={() => setCompletionCandidates((current) => current.map((entry) => entry.id === candidate.id ? { ...entry, expanded: !entry.expanded } : entry))}
                      >
                        <span>
                          <strong>{candidate.draft.title}</strong>
                          <small>{candidate.decision === 'supplement' ? `补充已有卡「${candidate.draft.suggestedExistingCardTitle}」` : '新建知识卡'} · {candidate.draft.anchor?.quote ? '查看原文摘录' : '无原文定位，请核对'}</small>
                        </span>
                        <ChevronRight className={candidate.expanded ? 'is-rotated' : ''} size={16} />
                      </button>
                    </div>
                    {candidate.expanded && (
                      <div className="candidate-editor">
                        {candidate.draft.suggestedExistingCardId && (
                          <div className="decision-switch candidate-decision">
                            <button className={candidate.decision === 'supplement' ? 'is-active' : ''} onClick={() => setCompletionCandidates((current) => current.map((entry) => entry.id === candidate.id ? { ...entry, decision: 'supplement' } : entry))}>补充已有</button>
                            <button className={candidate.decision === 'create' ? 'is-active' : ''} onClick={() => setCompletionCandidates((current) => current.map((entry) => entry.id === candidate.id ? { ...entry, decision: 'create' } : entry))}>另建新卡</button>
                          </div>
                        )}
                        <CandidateMergeNotice candidate={candidate} onOpenCard={onOpenCard} />
                        {candidate.draft.anchor?.quote && <blockquote><strong>原文摘录</strong>{candidate.draft.anchor.quote}</blockquote>}
                        {candidate.draft.aliases.length > 0 && <small>检索别名：{candidate.draft.aliases.join('、')}</small>}
                        <label className="field"><span>知识点名称</span><input value={candidate.draft.title} onChange={(event) => setCompletionCandidates((current) => current.map((entry) => entry.id === candidate.id ? renameCandidate(entry, event.target.value) : entry))} /></label>
                        <KnowledgeMarkdownEditor
                          compact
                          body={candidate.draft.body}
                          onChange={(body) => setCompletionCandidates((current) => current.map((entry) => entry.id === candidate.id ? { ...entry, draft: { ...entry.draft, body } } : entry))}
                        />
                        <AutomaticRelations
                          titles={candidate.draft.relationTitles}
                          cards={libraryCards}
                          excludedCardId={candidate.draft.suggestedExistingCardId}
                          onOpenCard={onOpenCard}
                        />
                      </div>
                    )}
                  </article>
                ))}
              </div>
              <div className="completion-actions">
                <button className="button ghost" onClick={() => void completeLearning(false)} disabled={completing || organizing}>只记录读过</button>
                <button
                  className="button primary"
                  onClick={() => void completeLearning()}
                  disabled={completing || organizing || selectedKnowledgeCount === 0 || completionCandidates.some((entry) => entry.selected && !draftReady(entry.draft))}
                >
                {completing ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}
                  确认写入 {selectedKnowledgeCount} 个知识点
                </button>
              </div>
            </aside>
          )}
        </div>
      </section>

      <aside className={`ai-pane${aiPaneCollapsed ? ' is-collapsed' : ''}`}>
        {!aiPaneCollapsed ? (
          <div
            className={`ai-pane-resizer${aiPaneResizing ? ' is-resizing' : ''}`}
            role="separator"
            aria-label="调整阅读区和陪读 AI 宽度"
            aria-orientation="vertical"
            aria-valuemin={minimumAiPaneWidth}
            aria-valuemax={Math.round(availableAiPaneWidth())}
            aria-valuenow={Math.round(aiPaneWidth)}
            tabIndex={0}
            title="拖动调整阅读区和陪读 AI 宽度"
            onPointerDown={(event) => {
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              setAiPaneResizing(true)
            }}
            onPointerMove={moveAiPaneDivider}
            onPointerUp={finishAiPaneResize}
            onPointerCancel={finishAiPaneResize}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft') {
                event.preventDefault()
                resizeAiPaneBy(24)
              }
              if (event.key === 'ArrowRight') {
                event.preventDefault()
                resizeAiPaneBy(-24)
              }
            }}
          >
            <GripVertical size={14} />
          </div>
        ) : null}
        {aiPaneCollapsed ? (
          <button
            type="button"
            className="collapsed-pane-control"
            aria-label="展开陪读 AI"
            aria-expanded="false"
            title="展开陪读 AI"
            onClick={() => setAiPaneCollapsed(false)}
          >
            <PanelRightOpen size={17} />
          </button>
        ) : (
          <>
            <div className="ai-pane-toolbar">
              <button
                type="button"
                className="icon-button quiet pane-toggle-button"
                aria-label="收起陪读 AI"
                aria-expanded="true"
                title="收起陪读 AI"
                onClick={() => setAiPaneCollapsed(true)}
              ><PanelRightClose size={16} /></button>
            </div>

        {explanationCandidates ? (
          <div className="explanation-candidate-panel page-scroll">
            <div className="draft-editor-header">
              <div><p className="eyebrow">独立于普通对话 · 由你确认</p><h2>整理为知识卡</h2></div>
              <button className="icon-button" aria-label="关闭知识点候选" onClick={() => setExplanationCandidates(null)}><X size={16} /></button>
            </div>
            <p className="explanation-candidate-note">AI 已从你指定的回答中识别独立概念。每张卡只解释自己的知识点，只写入你勾选的内容。</p>
            <div className="knowledge-candidate-list explanation-candidate-list">
              {explanationCandidates.map((candidate) => (
                <article key={candidate.id} className={`knowledge-candidate${candidate.selected ? ' is-selected' : ''}`}>
                  <div className="candidate-summary">
                    <button
                      className="candidate-check"
                      aria-label={candidate.selected ? `取消选择 ${candidate.draft.title}` : `选择 ${candidate.draft.title}`}
                      onClick={() => setExplanationCandidates((current) => current?.map((entry) => entry.id === candidate.id ? { ...entry, selected: !entry.selected } : entry) ?? null)}
                    >
                      {candidate.selected ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                      <span>{candidate.selected ? '已选' : '选择'}</span>
                    </button>
                    <button
                      className="candidate-main"
                      onClick={() => setExplanationCandidates((current) => current?.map((entry) => entry.id === candidate.id ? { ...entry, expanded: !entry.expanded } : entry) ?? null)}
                    >
                      <span>
                        <strong>{candidate.draft.title}</strong>
                        <small>{candidate.decision === 'supplement' ? `补充已有卡「${candidate.draft.suggestedExistingCardTitle}」` : '新建知识卡'} · 来自对话</small>
                      </span>
                      <ChevronRight className={candidate.expanded ? 'is-rotated' : ''} size={16} />
                    </button>
                  </div>
                  {candidate.expanded ? (
                    <div className="candidate-editor">
                      {candidate.draft.suggestedExistingCardId ? (
                        <div className="decision-switch candidate-decision">
                          <button className={candidate.decision === 'supplement' ? 'is-active' : ''} onClick={() => setExplanationCandidates((current) => current?.map((entry) => entry.id === candidate.id ? { ...entry, decision: 'supplement' } : entry) ?? null)}>补充已有</button>
                          <button className={candidate.decision === 'create' ? 'is-active' : ''} onClick={() => setExplanationCandidates((current) => current?.map((entry) => entry.id === candidate.id ? { ...entry, decision: 'create' } : entry) ?? null)}>另建新卡</button>
                        </div>
                      ) : null}
                      <CandidateMergeNotice candidate={candidate} onOpenCard={onOpenCard} />
                      <label className="field"><span>知识点名称</span><input value={candidate.draft.title} onChange={(event) => setExplanationCandidates((current) => current?.map((entry) => entry.id === candidate.id ? renameCandidate(entry, event.target.value) : entry) ?? null)} /></label>
                      <KnowledgeMarkdownEditor compact body={candidate.draft.body} onChange={(body) => setExplanationCandidates((current) => current?.map((entry) => entry.id === candidate.id ? { ...entry, draft: { ...entry.draft, body } } : entry) ?? null)} />
                      <AutomaticRelations
                        titles={candidate.draft.relationTitles}
                        cards={libraryCards}
                        excludedCardId={candidate.draft.suggestedExistingCardId}
                        onOpenCard={onOpenCard}
                      />
                    </div>
                  ) : null}
                </article>
              ))}
            </div>
            <div className="explanation-candidate-actions">
              <button type="button" className="button ghost" onClick={() => setExplanationCandidates(null)} disabled={explanationSaving}>返回对话</button>
              <button
                type="button"
                className="button primary"
                onClick={() => void saveExplanationCandidates()}
                disabled={explanationSaving || !explanationCandidates.some((candidate) => candidate.selected) || explanationCandidates.some((candidate) => candidate.selected && !draftReady(candidate.draft))}
              >
                {explanationSaving ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}
                {explanationCandidates.some((candidate) => candidate.selected)
                  ? `写入 ${explanationCandidates.filter((candidate) => candidate.selected).length} 个知识点`
                  : '请选择知识点'}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="chat-stream page-scroll">
              {messages.length === 0 && (
                <div className="ai-welcome">
                  <MessageCircleQuestion size={25} />
                  <h2>像平常聊天一样问我</h2>
                  <p>我会结合当前文章、完整对话和你的知识库回答。只有你主动点击时，回答才会被整理成知识卡。</p>
                  <div className="prompt-starters">
                    <button type="button" onClick={() => setQuestion('用直观例子解释这段内容的核心机制')}>用例子解释机制</button>
                    <button type="button" onClick={() => setQuestion('它和我以前学过的哪些知识有关？')}>联系以前的知识</button>
                  </div>
                </div>
              )}
              {messages.map((message) => (
                <div key={message.id} className={`chat-message ${message.role}`}>
                  {message.role === 'assistant' ? (
                    <div className="assistant-message-body" data-message-id={message.id}>
                      {message.content ? (
                        <div
                          className="assistant-explanation-content"
                          onPointerUp={(event) => rememberAssistantSelection(message.id, event.currentTarget)}
                        >
                          <AssistantMarkdown>{message.content}</AssistantMarkdown>
                        </div>
                      ) : message.status === 'stopped' ? null : <span className="typing-dots"><i /><i /><i /></span>}
                      {message.status === 'stopped' ? <small className="chat-model-label" role="status">已停止回答</small> : null}
                      {message.modelLabel && !message.status ? <small className="chat-model-label">{message.modelLabel}</small> : null}
                      {message.content && message.id !== streamingId && !message.status ? (
                        <div className="save-explanation-area">
                          {assistantSelection?.messageId === message.id ? (
                            <div className="assistant-selection-preview">
                              <Highlighter size={13} />
                              <span>{assistantSelection.text.slice(0, 100)}{assistantSelection.text.length > 100 ? '…' : ''}</span>
                              <button type="button" aria-label="清除选中内容" onClick={() => setAssistantSelection(null)}><X size={13} /></button>
                            </div>
                          ) : null}
                          <div className="save-explanation-actions">
                            <button
                              className="save-explanation"
                              title={assistantSelection?.messageId === message.id ? '只整理你选中的回答内容' : '先在上方回答中拖选文字'}
                              disabled={assistantSelection?.messageId !== message.id || Boolean(draftPreparing)}
                              onClick={() => void prepareDraft(message, assistantSelection?.messageId === message.id ? assistantSelection.text : '', 'selection')}
                            >
                              {draftPreparing?.messageId === message.id && draftPreparing.mode === 'selection' ? <LoaderCircle className="spin" size={14} /> : <Highlighter size={14} />}
                              整理选中内容
                            </button>
                            <button
                              className="save-explanation"
                              disabled={Boolean(draftPreparing)}
                              onClick={() => void prepareDraft(message, message.content, 'full')}
                            >
                              {draftPreparing?.messageId === message.id && draftPreparing.mode === 'full' ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}
                              整理本次问答
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="user-message-body">
                      {message.quotedText ? (
                        <blockquote className="chat-quoted-source">
                          <Highlighter size={13} />
                          <span>{message.quotedText}</span>
                        </blockquote>
                      ) : null}
                      <p>{message.content}</p>
                    </div>
                  )}
                </div>
              ))}
              <div ref={chatEndRef} />
            </div>

            <div className="chat-composer">
              {selectedText && (
                <div className="selection-context">
                  <Highlighter size={14} />
                  <span>{selectedText.slice(0, 120)}{selectedText.length > 120 ? '…' : ''}</span>
                  <button type="button" aria-label="清除引用正文" title="清除引用正文" onClick={() => setSelectedText('')}><X size={13} /></button>
                </div>
              )}
              <textarea
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && speechInputState === 'idle') {
                    event.preventDefault()
                    void sendQuestion()
                  }
                }}
                placeholder={
                  speechInputState === 'recording'
                    ? '正在听，请说话…'
                    : speechInputState === 'transcribing'
                      ? '正在把语音转成文字…'
                      : selectedText
                        ? '直接发送引用，或补充你的问题…'
                        : '问一个具体问题…'
                }
                rows={3}
              />
              <div className="composer-actions">
                <div className="composer-context-actions">
                  <button type="button" data-selection-action className="text-button" onClick={() => void captureSelection()}><Highlighter size={14} /> 引用正文</button>
                  <span className={`speech-status ${speechInputState}`} aria-live="polite">
                    {speechInputState === 'recording' ? <><i />正在听</> : speechInputState === 'transcribing' ? '正在转写…' : ''}
                  </span>
                </div>
                <div className="composer-submit-actions">
                  <button
                    type="button"
                    className={`speech-button ${speechInputState}`}
                    onClick={toggleSpeechInput}
                    disabled={speechInputState === 'requesting' || speechInputState === 'transcribing'}
                    aria-label={speechInputState === 'recording' ? '停止录音并转成文字' : '语音输入'}
                    aria-pressed={speechInputState === 'recording'}
                    title={speechInputState === 'recording' ? '停止录音' : '语音输入'}
                  >
                    {speechInputState === 'recording'
                      ? <Square size={13} fill="currentColor" />
                      : speechInputState === 'requesting' || speechInputState === 'transcribing'
                        ? <LoaderCircle className="spin" size={16} />
                        : <Mic size={17} />}
                  </button>
                  {streamingId ? (
                    <button className="send-button stop" onClick={() => void stopChat()} aria-label="停止回答"><StopCircle size={17} /></button>
                  ) : (
                    <button
                      className="send-button"
                      onClick={() => void sendQuestion()}
                      disabled={speechInputState !== 'idle' || (!question.trim() && !selectedText.trim())}
                      aria-label={selectedText && !question.trim() ? '发送引用并解释' : '发送问题'}
                      title={selectedText && !question.trim() ? '发送引用并让 AI 解释' : '发送'}
                    >
                      <Send size={17} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
          </>
        )}
      </aside>
    </div>
  )
}
