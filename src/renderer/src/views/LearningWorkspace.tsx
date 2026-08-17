import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Bold,
  BookOpen,
  Check,
  CheckCircle2,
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
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  StopCircle,
  Underline,
  Eraser,
  X
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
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
import { mergeKnowledgeMarkdown, toKnowledgeMarkdown } from '../../../shared/knowledge-body'
import { errorMessage, formatDate, highlightKnowledgeTerms, platformLabel } from '../utils'
import { KnowledgeBodyView } from '../components/KnowledgeBodyView'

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
const defaultAiPaneWidth = 378
const minimumAiPaneWidth = 280
const maximumAiPaneWidth = 720
const minimumSourcePaneWidth = 520
const aiPaneWidthStorageKey = 'zhiji:learning-ai-pane-width'

const escapePaperText = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')

const paperTranslationHtml = (value: string): string => {
  const pattern = /(\[(?:\d+[a-z]?(?:\s*[,;–—-]\s*\d+[a-z]?)*|[^\]]*?\b(?:19|20)\d{2}[a-z]?)\]|\((?:[^()]|\([^()]*\)){0,90}\b(?:19|20)\d{2}[a-z]?(?:[^()]|\([^()]*\)){0,40}\)|https?:\/\/\S+|doi:\s*\S+)/giu
  let cursor = 0
  let html = ''
  for (const match of value.matchAll(pattern)) {
    const index = match.index ?? 0
    html += escapePaperText(value.slice(cursor, index))
    html += `<span class="paper-inline-citation">${escapePaperText(match[0])}</span>`
    cursor = index + match[0].length
  }
  return html + escapePaperText(value.slice(cursor))
}

interface PaperVisualSlice {
  label: string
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
  block?: PaperReadingBlock & { chineseHtml: string }
  visual?: PaperVisualSlice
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

const paperHeading = (value: string): boolean => {
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text || text.length > 110) return false
  return /^(?:abstract|introduction|background|related work|method(?:ology)?|approach|experiments?|results?|discussion|conclusion|limitations?|acknowledg(?:e)?ments?|references|appendix|supplementary material)$/i.test(text) ||
    /^\d+(?:\.\d+)*\.?\s+[A-Z][^.!?]{0,90}$/u.test(text)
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
  .filter((line) => /^(?:figure|fig\.|table|algorithm)\s*\d+[.:]?\s+/i.test(line))
  .map((line) => line.slice(0, 220))

const inferPaperVisualSlices = (
  page: PaperLayoutPage,
  blocks: PaperReadingBlock[],
  labels: string[]
): PaperVisualSlice[] => {
  if (!labels.length) return []
  const top = page.height * 0.065
  const bottom = page.height * 0.93
  const intervals = blocks
    .map((block) => ({ start: Math.max(top, block.y - 5), end: Math.min(bottom, block.y + block.height + 5) }))
    .filter((entry) => entry.end > entry.start)
    .sort((left, right) => left.start - right.start)
  const merged: Array<{ start: number; end: number }> = []
  for (const interval of intervals) {
    const previous = merged.at(-1)
    if (previous && interval.start <= previous.end + 5) previous.end = Math.max(previous.end, interval.end)
    else merged.push({ ...interval })
  }
  const gaps: Array<{ start: number; end: number; score: number }> = []
  let cursor = top
  for (const interval of merged) {
    if (interval.start - cursor >= page.height * 0.075) {
      gaps.push({ start: cursor, end: interval.start, score: interval.start - cursor })
    }
    cursor = Math.max(cursor, interval.end)
  }
  if (bottom - cursor >= page.height * 0.075) gaps.push({ start: cursor, end: bottom, score: bottom - cursor })
  const selected = gaps
    .sort((left, right) => right.score - left.score)
    .slice(0, labels.length)
    .sort((left, right) => left.start - right.start)
  if (!selected.length) {
    return [{ label: labels[0], x: 0, y: 0, width: page.width, height: page.height }]
  }
  return selected.map((gap, index) => ({
    label: labels[index] ?? `原论文第 ${page.pageNumber} 页图表`,
    x: page.width * 0.045,
    y: Math.max(0, gap.start - 8),
    width: page.width * 0.91,
    height: Math.min(page.height - gap.start, gap.end - gap.start + 16)
  }))
}

function PaperVisualFigure({ sourceId, page, visual }: { sourceId: string; page: PaperLayoutPage; visual: PaperVisualSlice }) {
  const asset = page.imageAsset.split('/').map(encodeURIComponent).join('/')
  return (
    <figure className="paper-visual-figure">
      <div className="paper-visual-crop" style={{ aspectRatio: `${visual.width} / ${visual.height}` }}>
        <img
          src={`zhiji-asset://source/${sourceId}/${asset}`}
          alt={visual.label}
          style={{
            width: `${(page.width / visual.width) * 100}%`,
            left: `${(-visual.x / visual.width) * 100}%`,
            top: `${(-visual.y / visual.height) * 100}%`
          }}
        />
      </div>
      <figcaption>{visual.label}</figcaption>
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

type PaperAnnotationKind = 'highlight-yellow' | 'highlight-green' | 'underline-red' | 'bold' | 'note'

interface PaperAnnotation {
  id: string
  kind: PaperAnnotationKind
  quote: string
  snapshot: ReaderSelectionSnapshot
  blockIndex: number | null
  note: string | null
  createdAt: string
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

const textBoundaryAtPoint = (x: number, y: number, root: HTMLElement | null): TextBoundary | null => {
  if (!root) return null
  const position = document.caretPositionFromPoint?.(x, y)
  if (position?.offsetNode && root.contains(position.offsetNode)) {
    return { node: position.offsetNode, offset: position.offset }
  }
  const legacyDocument = document as Document & { caretRangeFromPoint?: (left: number, top: number) => Range | null }
  const range = legacyDocument.caretRangeFromPoint?.(x, y)
  if (!range || !root.contains(range.startContainer)) return null
  return { node: range.startContainer, offset: range.startOffset }
}

const rangeBetween = (first: TextBoundary, second: TextBoundary): Range | null => {
  const firstBeforeSecond = first.node === second.node
    ? first.offset <= second.offset
    : Boolean(first.node.compareDocumentPosition(second.node) & Node.DOCUMENT_POSITION_FOLLOWING)
  const start = firstBeforeSecond ? first : second
  const end = firstBeforeSecond ? second : first
  try {
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return range
  } catch {
    return null
  }
}

const paperReadingRevision = (reading: PaperReadingData | null): string => reading
  ? JSON.stringify([
      reading.sourceId,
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
  aliases: [],
  relationTitles: canonicalDraftRelationTitles(draft.relationTitles, cards, draft.suggestedExistingCardId)
})

interface KnowledgeMarkdownEditorProps {
  body: string
  onChange: (body: string) => void
  compact?: boolean
}

function KnowledgeMarkdownEditor({ body, onChange, compact = false }: KnowledgeMarkdownEditorProps) {
  return (
    <label className={`field knowledge-markdown-editor${compact ? ' compact' : ''}`}>
      <span>知识正文</span>
      <textarea
        rows={compact ? 7 : 12}
        value={toKnowledgeMarkdown(body)}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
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
  const [selectedText, setSelectedText] = useState('')
  const [streamingId, setStreamingId] = useState<string | null>(null)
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
  const [paperAnnotations, setPaperAnnotations] = useState<PaperAnnotation[]>([])
  const [annotationNoteOpen, setAnnotationNoteOpen] = useState(false)
  const [annotationNote, setAnnotationNote] = useState('')
  const workspaceRef = useRef<HTMLDivElement>(null)
  const sourceStageRef = useRef<HTMLElement>(null)
  const browserHostRef = useRef<HTMLDivElement>(null)
  const readerRef = useRef<HTMLDivElement>(null)
  const readerSelectionRef = useRef('')
  const readerSelectionGestureRef = useRef(false)
  const readerSelectionLockedRef = useRef(false)
  const readerSelectionStartRef = useRef<TextBoundary | null>(null)
  const readerSelectionSnapshotRef = useRef<ReaderSelectionSnapshot | null>(null)
  const readerSelectionRestoringRef = useRef(false)
  const deferredPaperReadingRef = useRef<PaperReadingData | null | undefined>(undefined)
  const paperReadingRevisionRef = useRef('')
  const deferredSourceAnalysisRef = useRef<SourceKnowledgeDrafts | undefined>(undefined)
  const sourceAnalysisRevisionRef = useRef('')
  const deferredSourceDetailRef = useRef<SourceDetail | undefined>(undefined)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const pendingInteractionRef = useRef<{ question: string; selectedText: string | null } | null>(null)
  const streamingAnswerRef = useRef('')
  const analysisRequestedRef = useRef<string | null>(null)
  const autoArchiveRequestedRef = useRef<string | null>(null)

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

  const restoreLockedReaderSelection = useCallback((): void => {
    if (!readerSelectionLockedRef.current || readerSelectionRestoringRef.current) return
    const root = readerRef.current
    const snapshot = readerSelectionSnapshotRef.current
    if (!root || !snapshot || selectedTextInside(root) === snapshot.text) return
    const range = restoreReaderRange(root, snapshot)
    if (!range) return
    readerSelectionRestoringRef.current = true
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    window.queueMicrotask(() => {
      readerSelectionRestoringRef.current = false
    })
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
          : detail.kind === 'web' && detail.url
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
    readerSelectionRestoringRef.current = false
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
    const loadPaper = async (): Promise<void> => {
      const reading = await window.zhiji.getPaperReading(source.id)
      if (disposed) return
      receivePaperReading(reading)
    }
    void loadPaper().catch((error) => notify(errorMessage(error), 'error'))
    const timer = window.setInterval(() => void loadPaper().catch(() => undefined), 1400)
    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [source?.id, source?.platform, notify, receivePaperReading])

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
      flushDeferredReaderUpdates()
    }
    document.addEventListener('pointerdown', releaseSelectionLock, true)
    return () => document.removeEventListener('pointerdown', releaseSelectionLock, true)
  }, [flushDeferredReaderUpdates])

  useLayoutEffect(() => {
    restoreLockedReaderSelection()
  })

  useLayoutEffect(() => {
    const root = readerRef.current
    const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistryLike } | undefined)?.highlights
    const HighlightClass = (window as unknown as { Highlight?: HighlightConstructorLike }).Highlight
    const names: Record<PaperAnnotationKind, string> = {
      'highlight-yellow': 'zhiji-paper-yellow',
      'highlight-green': 'zhiji-paper-green',
      'underline-red': 'zhiji-paper-red-underline',
      bold: 'zhiji-paper-bold',
      note: 'zhiji-paper-note'
    }
    const allNames = Object.values(names)
    allNames.forEach((name) => registry?.delete(name))
    if (!root || viewMode !== 'chinese' || !registry || !HighlightClass) return
    const grouped = new Map<PaperAnnotationKind, Range[]>()
    for (const annotation of paperAnnotations) {
      const range = restoreReaderRange(root, annotation.snapshot)
      if (!range) continue
      grouped.set(annotation.kind, [...(grouped.get(annotation.kind) ?? []), range])
    }
    for (const [kind, ranges] of grouped) registry.set(names[kind], new HighlightClass(...ranges))
    return () => allNames.forEach((name) => registry.delete(name))
  }, [paperAnnotations, paperReading, viewMode])

  useEffect(() => {
    let frame = 0
    const preserveLockedSelection = (): void => {
      if (!readerSelectionLockedRef.current || readerSelectionRestoringRef.current) return
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(restoreLockedReaderSelection)
    }
    document.addEventListener('selectionchange', preserveLockedSelection)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', preserveLockedSelection)
    }
  }, [restoreLockedReaderSelection])

  useEffect(() => {
    if (!source || source.status !== 'ready' || !source.content.trim()) return
    let disposed = false
    const loadAnalysis = async (): Promise<void> => {
      const result = await window.zhiji.getSourceKnowledgeDrafts(source.id)
      if (disposed) return
      receiveSourceAnalysis(result)
      if (result.suggestedTitle && result.suggestedTitle !== source.title) {
        const refreshed = await window.zhiji.getSource(source.id)
        if (!disposed && refreshed) receiveSourceDetail(refreshed)
      }
      if (result.status === 'idle' && analysisRequestedRef.current !== source.id) {
        analysisRequestedRef.current = source.id
        void window.zhiji.refreshSourceKnowledgeDrafts({ sourceId: source.id, limit: 6 }).catch(() => undefined)
      }
    }
    void loadAnalysis().catch(() => undefined)
    const timer = window.setInterval(() => void loadAnalysis().catch(() => undefined), 1800)
    return () => {
      disposed = true
      window.clearInterval(timer)
    }
  }, [source?.id, source?.status, source?.content, source?.title, receiveSourceAnalysis, receiveSourceDetail])

  useEffect(() => {
    const webOriginalMode = source?.platform !== 'paper' && viewMode === 'original' && Boolean(source?.url)
    if (!source || !webOriginalMode) {
      void window.zhiji.hideBrowser()
      return
    }
    void window.zhiji
      .showBrowser(source.id, 'english')
      .then(async (state) => {
        setBrowserState(state)
        if (source.status !== 'pending' || autoArchiveRequestedRef.current === source.id) return
        autoArchiveRequestedRef.current = source.id
        setArchiving(true)
        await new Promise((resolve) => window.setTimeout(resolve, source.platform === 'wechat' ? 500 : 1400))
        try {
          const archived = await window.zhiji.archiveCurrentSource(source.id)
          setSource(archived)
          notify('已自动保存原文，AI 正在后台整理标题和知识候选', 'success')
        } catch (error) {
          notify(`自动归档未完成：${errorMessage(error)}。页面准备好后可点“重新归档”。`, 'neutral')
        } finally {
          setArchiving(false)
        }
      })
      .catch((error) => notify(errorMessage(error), 'error'))
    return () => {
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
    const unsubscribe = window.zhiji.onChatEvent((event: ChatEvent) => {
      if (!streamingId || event.conversationId !== streamingId) return
      if (event.type === 'chunk' && event.content) {
        streamingAnswerRef.current += event.content
        setMessages((current) =>
          current.map((message) =>
            message.id === event.conversationId
              ? { ...message, content: `${message.content}${event.content}` }
              : message
          )
        )
      }
      if (event.type === 'done') {
        const interaction = pendingInteractionRef.current
        const answer = streamingAnswerRef.current
        setStreamingId(null)
        pendingInteractionRef.current = null
        streamingAnswerRef.current = ''
        if (source && interaction && answer.trim()) {
          void window.zhiji.refreshSourceKnowledgeDrafts({
            sourceId: source.id,
            limit: 6,
            interaction: { ...interaction, answer }
          }).catch(() => undefined)
        }
      }
      if (event.type === 'error') {
        setStreamingId(null)
        setMessages((current) =>
          current.map((message) =>
            message.id === event.conversationId
              ? { ...message, content: event.message || 'AI 回答失败，请稍后再试。' }
              : message
          )
        )
      }
    })
    return unsubscribe
  }, [source, streamingId])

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
    return paperReading.pages.map((page) => {
      const pageText = pageTexts.get(page.pageNumber) ?? ''
      const normalizedPage = normalizePaperSearchText(pageText)
      const blocks = paperReading.blocks.filter((block) => block.pageNumber === page.pageNumber)
      const items: StructuredPaperItem[] = []
      pageText.split(/\n+/).map((line) => line.trim()).filter(paperHeading).forEach((heading, index) => {
        const order = normalizedPage.indexOf(normalizePaperSearchText(heading))
        items.push({ kind: 'heading', key: `heading-${page.pageNumber}-${index}`, heading, order: order >= 0 ? order : index })
      })
      for (const block of blocks) {
        const needle = normalizePaperSearchText(block.english).slice(0, 64)
        const found = needle ? normalizedPage.indexOf(needle) : -1
        const translated = block.chinese
          ? highlightKnowledgeTerms(`<p>${paperTranslationHtml(block.chinese)}</p>`, terms)
          : ''
        items.push({
          kind: 'paragraph',
          key: `paragraph-${block.index}`,
          order: found >= 0 ? found : 10_000 + block.index,
          block: { ...block, chineseHtml: translated }
        })
      }
      const labels = paperVisualLabels(pageText)
      inferPaperVisualSlices(page, blocks, labels).forEach((visual, index) => {
        const found = normalizedPage.indexOf(normalizePaperSearchText(visual.label).slice(0, 64))
        items.push({
          kind: 'visual',
          key: `visual-${page.pageNumber}-${index}`,
          order: found >= 0 ? found : 20_000 + index,
          visual
        })
      })
      return { page, items: items.sort((left, right) => left.order - right.order) }
    })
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

  const currentPaperAnnotationSelection = (): { snapshot: ReaderSelectionSnapshot; quote: string; blockIndex: number | null } | null => {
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
    return {
      snapshot,
      quote,
      blockIndex: parsedBlockIndex !== null && Number.isFinite(parsedBlockIndex) ? parsedBlockIndex : null
    }
  }

  const finishPaperAnnotation = (): void => {
    readerSelectionRef.current = ''
    readerSelectionLockedRef.current = false
    readerSelectionSnapshotRef.current = null
    window.getSelection()?.removeAllRanges()
    flushDeferredReaderUpdates()
  }

  const addPaperAnnotation = (kind: PaperAnnotationKind, note: string | null = null): void => {
    const selection = currentPaperAnnotationSelection()
    if (!selection) return
    const annotation: PaperAnnotation = {
      id: crypto.randomUUID(),
      kind,
      quote: selection.quote,
      snapshot: selection.snapshot,
      blockIndex: selection.blockIndex,
      note: note?.trim() || null,
      createdAt: new Date().toISOString()
    }
    updatePaperAnnotations([...paperAnnotations, annotation])
    setAnnotationNoteOpen(false)
    setAnnotationNote('')
    finishPaperAnnotation()
    notify(kind === 'note' ? '批注已保存到本地' : '标注已保存到本地', 'success')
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
    readerSelectionGestureRef.current = true
    readerSelectionStartRef.current = textBoundaryAtPoint(event.clientX, event.clientY, readerRef.current)
  }

  const settleReaderSelection = (text: string, range: Range | null = null): void => {
    readerSelectionGestureRef.current = false
    readerSelectionStartRef.current = null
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

  const finishReaderSelection = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.target instanceof Element && event.target.closest('[data-selection-action]')) return
    const start = readerSelectionStartRef.current
    const end = textBoundaryAtPoint(event.clientX, event.clientY, readerRef.current)
    const coordinateRange = start && end ? rangeBetween(start, end) : null
    const coordinateText = coordinateRange?.toString().trim() ?? ''
    if (coordinateRange && coordinateText) {
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(coordinateRange)
    }
    const selection = window.getSelection()
    const activeRange = coordinateRange ?? (selection?.rangeCount ? selection.getRangeAt(0) : null)
    settleReaderSelection(coordinateText || selectedTextInside(readerRef.current), activeRange)
  }

  const beginKeyboardSelection = (): void => {
    readerSelectionRef.current = ''
    readerSelectionLockedRef.current = false
    readerSelectionSnapshotRef.current = null
    readerSelectionGestureRef.current = true
  }

  const finishKeyboardSelection = (): void => {
    const selection = window.getSelection()
    settleReaderSelection(
      selectedTextInside(readerRef.current),
      selection?.rangeCount ? selection.getRangeAt(0) : null
    )
  }

  const cancelReaderSelection = (): void => {
    const selection = window.getSelection()
    settleReaderSelection(
      selectedTextInside(readerRef.current),
      selection?.rangeCount ? selection.getRangeAt(0) : null
    )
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
    flushDeferredReaderUpdates()
    setSelectedText(text.slice(0, 12000))
    if (!text) notify('先在正文里选中一段文字', 'neutral')
    else notify('已引用正文，可直接发送给 AI 解释', 'success')
    return text
  }

  const sendQuestion = async (): Promise<void> => {
    const typedQuestion = question.trim()
    const quotedText = selectedText.trim()
    if (!source || (!typedQuestion && !quotedText) || streamingId) return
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
    setStreamingId(conversationId)
    streamingAnswerRef.current = ''
    const request = {
      conversationId,
      sourceId: source.id,
      question: effectiveQuestion,
      selectedText: quotedText || null
    }
    pendingInteractionRef.current = { question: request.question, selectedText: request.selectedText }
    setQuestion('')
    setSelectedText('')
    await window.zhiji.sendChat(request)
  }

  const stopChat = async (): Promise<void> => {
    if (!streamingId) return
    await window.zhiji.cancelChat(streamingId)
    setStreamingId(null)
    streamingAnswerRef.current = ''
    pendingInteractionRef.current = null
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
      const candidates = await Promise.all(drafts.map(async (entry): Promise<CompletionCandidate> => {
        let nextDraft = entry
        if (entry.suggestedExistingCardId) {
          const existing = await window.zhiji.getCard(entry.suggestedExistingCardId)
          if (existing && !entry.body.includes(existing.body)) {
            nextDraft = { ...entry, body: mergeKnowledgeMarkdown(existing.body, entry.body) }
          }
        }
        return {
          id: `explanation-${crypto.randomUUID()}`,
          draft: nextDraft,
          decision: nextDraft.suggestedExistingCardId ? 'supplement' : 'create',
          selected: true,
          expanded: drafts.length === 1
        }
      }))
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
      const saved: KnowledgeCard[] = []
      for (const candidate of selected) {
        saved.push(await window.zhiji.saveCardDraft({
          decision: candidate.decision,
          cardId: candidate.decision === 'supplement' ? candidate.draft.suggestedExistingCardId ?? undefined : undefined,
          draft: sanitizeDraft(candidate.draft, libraryCards)
        }))
      }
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
      const candidates = await Promise.all(result.drafts
        .filter((entry) => !entry.suggestedExistingCardId || !sessionIds.has(entry.suggestedExistingCardId))
        .map(async (entry, index): Promise<CompletionCandidate> => {
          let nextDraft = entry
          if (entry.suggestedExistingCardId) {
            const existing = await window.zhiji.getCard(entry.suggestedExistingCardId)
            if (existing && !entry.body.includes(existing.body)) {
              nextDraft = { ...entry, body: mergeKnowledgeMarkdown(existing.body, entry.body) }
            }
          }
          return {
            id: `${source.id}-${index}-${crypto.randomUUID()}`,
            draft: nextDraft,
            decision: nextDraft.suggestedExistingCardId ? 'supplement' : 'create',
            selected: true,
            expanded: false
          }
        }))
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
    if (!source) return
    setCompleting(true)
    try {
      const savedCardIds = includeSelected ? [...completionIds] : []
      for (const candidate of includeSelected ? completionCandidates.filter((entry) => entry.selected) : []) {
        const card = await window.zhiji.saveCardDraft({
          decision: candidate.decision,
          cardId: candidate.decision === 'supplement' ? candidate.draft.suggestedExistingCardId ?? undefined : undefined,
          draft: sanitizeDraft(candidate.draft, libraryCards)
        })
        savedCardIds.push(card.id)
      }
      const uniqueCardIds = [...new Set(savedCardIds)]
      await window.zhiji.completeLearning({ sourceId: source.id, cardIds: uniqueCardIds })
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
              <button className="icon-button" onClick={onBack} title="回到首页"><ArrowLeft size={17} /></button>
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
                : sourceAnalysis?.status === 'ready'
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
              <button className="icon-button" disabled={!browserState.canGoBack || !browserModeVisible} onClick={() => void window.zhiji.browserBack().then(setBrowserState)}><ChevronLeft size={17} /></button>
              <button className="icon-button" disabled={!browserState.canGoForward || !browserModeVisible} onClick={() => void window.zhiji.browserForward().then(setBrowserState)}><ChevronRight size={17} /></button>
              <button className="icon-button" disabled={!browserModeVisible} onClick={() => void window.zhiji.browserReload().then(setBrowserState)}><RefreshCw className={browserState.loading ? 'spin' : ''} size={15} /></button>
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
                          src={`zhiji-asset://source/${source.id}/${page.imageAsset.split('/').map(encodeURIComponent).join('/')}`}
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
                    <div className="paper-annotation-toolbar" data-selection-action data-reader-exclude>
                      <span className="paper-annotation-label"><Highlighter size={14} /> 标注</span>
                      <div className="paper-annotation-actions">
                        <button type="button" className="annotation-yellow" title="黄色高亮" aria-label="黄色高亮选中文字" onClick={() => addPaperAnnotation('highlight-yellow')}><span />黄</button>
                        <button type="button" className="annotation-green" title="绿色高亮" aria-label="绿色高亮选中文字" onClick={() => addPaperAnnotation('highlight-green')}><span />绿</button>
                        <button type="button" className="annotation-red" title="红色下划线" aria-label="给选中文字加红色下划线" onClick={() => addPaperAnnotation('underline-red')}><Underline size={13} />红线</button>
                        <button type="button" title="加粗" aria-label="加粗选中文字" onClick={() => addPaperAnnotation('bold')}><Bold size={13} />加粗</button>
                        <button type="button" className={annotationNoteOpen ? 'is-active' : ''} title="添加文字批注" aria-label="给选中文字添加批注" onClick={() => setAnnotationNoteOpen((current) => !current)}><MessageSquareText size={13} />批注</button>
                        <button type="button" title="清除选中范围的标注" aria-label="清除选中范围的标注" onClick={clearPaperAnnotationsInSelection}><Eraser size={13} />清除</button>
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
                                setAnnotationNoteOpen(false)
                                setAnnotationNote('')
                              }
                            }}
                            placeholder="写下你的理解…"
                            aria-label="批注文字"
                          />
                          <button type="button" className="button ghost compact" onClick={() => addPaperAnnotation('note', annotationNote)} disabled={!annotationNote.trim()}>保存批注</button>
                        </div>
                      ) : null}
                    </div>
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
                            if (item.kind === 'heading' && item.heading) return <h2 key={item.key}>{item.heading}</h2>
                            if (item.kind === 'visual' && item.visual) {
                              return <PaperVisualFigure key={item.key} sourceId={source.id} page={page} visual={item.visual} />
                            }
                            const block = item.block
                            if (!block) return null
                            return (
                              <section
                                key={item.key}
                                className={`paper-translated-paragraph ${block.status}`}
                                data-page={block.pageNumber}
                                data-block-index={block.index}
                              >
                                {block.chineseHtml ? (
                                  <div dangerouslySetInnerHTML={{ __html: block.chineseHtml }} />
                                ) : (
                                  <div className="paper-translation-placeholder">
                                    {block.status === 'failed'
                                      ? `第 ${block.index + 1} 段暂未译出，请在上方继续翻译。`
                                      : block.status === 'translating'
                                        ? <><LoaderCircle className="spin" size={15} /> 正在翻译第 {block.index + 1} 段…</>
                                    : `第 ${block.index + 1} 段等待翻译…`}
                                  </div>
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
                          <small>{candidate.decision === 'supplement' ? `补充已有卡「${candidate.draft.suggestedExistingCardTitle}」` : '新建知识卡'} · {Math.round(candidate.draft.confidence * 100)}% 可信</small>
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
                        <label className="field"><span>知识点名称</span><input value={candidate.draft.title} onChange={(event) => setCompletionCandidates((current) => current.map((entry) => entry.id === candidate.id ? { ...entry, draft: { ...entry.draft, title: event.target.value } } : entry))} /></label>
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
            <span>陪读 AI</span>
          </button>
        ) : (
          <>
            <header className="ai-pane-header">
              <span className="ai-avatar"><Sparkles size={17} /></span>
              <div><strong>陪读 AI</strong><small>{source.platform === 'paper' ? '当前论文 + 你的第二大脑' : '当前文章 + 你的第二大脑'}</small></div>
              <button
                type="button"
                className="icon-button quiet pane-toggle-button"
                aria-label="收起陪读 AI"
                aria-expanded="true"
                title="收起陪读 AI"
                onClick={() => setAiPaneCollapsed(true)}
              ><PanelRightClose size={16} /></button>
            </header>

        {explanationCandidates ? (
          <div className="explanation-candidate-panel page-scroll">
            <div className="draft-editor-header">
              <div><p className="eyebrow">由你确认</p><h2>从讲解中提取知识点</h2></div>
              <button className="icon-button" aria-label="关闭知识点候选" onClick={() => setExplanationCandidates(null)}><X size={16} /></button>
            </div>
            <p className="explanation-candidate-note">AI 已把讲解拆成独立概念。每张卡只解释自己的知识点，只写入你勾选的内容。</p>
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
                    </button>
                    <button
                      className="candidate-main"
                      onClick={() => setExplanationCandidates((current) => current?.map((entry) => entry.id === candidate.id ? { ...entry, expanded: !entry.expanded } : entry) ?? null)}
                    >
                      <span>
                        <strong>{candidate.draft.title}</strong>
                        <small>{candidate.decision === 'supplement' ? `补充已有卡「${candidate.draft.suggestedExistingCardTitle}」` : '新建知识卡'} · {Math.round(candidate.draft.confidence * 100)}% 可信</small>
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
                      <label className="field"><span>知识点名称</span><input value={candidate.draft.title} onChange={(event) => setExplanationCandidates((current) => current?.map((entry) => entry.id === candidate.id ? { ...entry, draft: { ...entry.draft, title: event.target.value } } : entry) ?? null)} /></label>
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
                写入 {explanationCandidates.filter((candidate) => candidate.selected).length} 个知识点
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="chat-stream page-scroll">
              {messages.length === 0 && (
                <div className="ai-welcome">
                  <MessageCircleQuestion size={25} />
                  <h2>先按自己的节奏读</h2>
                  <p>遇到不懂的概念直接问我。我会同时查看当前文章和你以前学过的内容。</p>
                  <div className="prompt-starters">
                    <button onClick={() => setQuestion('用直观例子解释这段内容的核心机制')}>用例子解释机制</button>
                    <button onClick={() => setQuestion('它和我以前学过的哪些知识有关？')}>联系以前的知识</button>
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
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
                        </div>
                      ) : <span className="typing-dots"><i /><i /><i /></span>}
                      {message.content && message.id !== streamingId ? (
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
                              title={assistantSelection?.messageId === message.id ? '把选中的讲解整理为知识卡' : '先在上方讲解中拖选文字'}
                              disabled={assistantSelection?.messageId !== message.id || Boolean(draftPreparing)}
                              onClick={() => void prepareDraft(message, assistantSelection?.messageId === message.id ? assistantSelection.text : '', 'selection')}
                            >
                              {draftPreparing?.messageId === message.id && draftPreparing.mode === 'selection' ? <LoaderCircle className="spin" size={14} /> : <Highlighter size={14} />}
                              从选中提取
                            </button>
                            <button
                              className="save-explanation"
                              disabled={Boolean(draftPreparing)}
                              onClick={() => void prepareDraft(message, message.content, 'full')}
                            >
                              {draftPreparing?.messageId === message.id && draftPreparing.mode === 'full' ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}
                              从整段提取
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
                  <button onClick={() => setSelectedText('')}><X size={13} /></button>
                </div>
              )}
              <textarea
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    void sendQuestion()
                  }
                }}
                placeholder={selectedText ? '直接发送引用，或补充你的问题…' : '问一个具体问题…'}
                rows={3}
              />
              <div className="composer-actions">
                <button data-selection-action className="text-button" onClick={() => void captureSelection()}><Highlighter size={14} /> 引用正文</button>
                {streamingId ? (
                  <button className="send-button stop" onClick={() => void stopChat()}><StopCircle size={17} /></button>
                ) : (
                  <button
                    className="send-button"
                    onClick={() => void sendQuestion()}
                    disabled={!question.trim() && !selectedText.trim()}
                    aria-label={selectedText && !question.trim() ? '发送引用并解释' : '发送问题'}
                    title={selectedText && !question.trim() ? '发送引用并让 AI 解释' : '发送'}
                  >
                    <Send size={17} />
                  </button>
                )}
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
