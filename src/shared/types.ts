export type SourceKind = 'web' | 'image' | 'pdf' | 'text'
export type SourcePlatform = 'wechat' | 'xiaohongshu' | 'douyin' | 'paper' | 'web' | 'local'
export type SourceStatus = 'pending' | 'ready' | 'failed'
export type CardDecision = 'create' | 'supplement'
export type ReviewRating = 'forgot' | 'fuzzy' | 'remembered'
export const relationNames = {
  related: '相关概念', depends_on: '依赖', evolves_from: '演进自', uses: '使用', solves: '解决', compares: '对照', part_of: '属于'
} as const
export interface RelationEdit {
  cardId: string
  otherId: string
  type: keyof typeof relationNames | null
  evidence?: string
  sourceId?: string
  expectedEdgeId?: string | null
}

export interface CardVersion {
  id: string
  kind: 'create' | 'supplement' | 'refine' | 'legacy'
  body: string
  contribution: string | null
  sourceId: string | null
  sourceTitle: string | null
  quote: string | null
  createdAt: string
}

export interface EdgeHint {
  from: string
  to: string
  otherTitle: string
  type: NonNullable<RelationEdit['type']>
  evidence: string
  sourceId?: string
  sourceTitle?: string
  edgeId: string | null
}

export interface CardResearch {
  versions: CardVersion[]
  hints: EdgeHint[]
}

export type KnowledgePathStep = {
  id: string
  title: string
  via: { type: NonNullable<RelationEdit['type']>; incoming: boolean; evidence: string | null } | null
}

export interface StudyStep {
  cardId: string
  title: string
  kind: '巩固' | '前置' | '对照' | '延伸' | '近期阅读' | '研究方向'
  reason: string
}

export interface Source {
  id: string
  kind: SourceKind
  platform: SourcePlatform
  title: string
  url: string | null
  author: string | null
  publishedAt: string | null
  archivedHtmlPath: string | null
  textPath: string | null
  screenshotPath: string | null
  originalPath: string | null
  excerpt: string | null
  wordCount: number
  status: SourceStatus
  error: string | null
  createdAt: string
  updatedAt: string
}

export interface SourceDetail extends Source {
  content: string
  html: string
  relatedCards: KnowledgeCardSummary[]
}

export interface SourceAnchor {
  quote: string
  prefix?: string
  suffix?: string
}

export interface CardSource {
  sourceId: string
  sourceTitle: string
  sourceUrl: string | null
  platform: SourcePlatform
  quote: string | null
  prefix: string | null
  suffix: string | null
  firstLearnedAt: string
  lastLearnedAt: string
  mentionCount: number
}

export interface CardRelation {
  id: string
  cardId: string
  title: string
  relationType: string
  weight: number
  direction: 'incoming' | 'outgoing'
  evidence?: string
  evidenceSourceId?: string
}

export interface KnowledgeCardSummary {
  id: string
  title: string
  aliases: string[]
  summary: string
  knowledgePath: string[]
  learningCount: number
  sourceCount: number
  relationCount: number
  nextReviewAt: string | null
  updatedAt: string
}

export interface KnowledgeCard extends KnowledgeCardSummary {
  body: string
  createdAt: string
  sources: CardSource[]
  relations: CardRelation[]
  revisionCount: number
}

export interface KnowledgeCardDraft {
  title: string
  aliases: string[]
  body: string
  relationTitles: string[]
  sourceId: string
  anchor: SourceAnchor | null
  suggestedExistingCardId: string | null
  suggestedExistingCardTitle: string | null
  confidence: number
}

export interface CardBatch {
  sourceId: string
  changes: { decision: CardDecision; cardId?: string; draft: KnowledgeCardDraft }[]
  // Omit for a chat save; [] means finish reading even if no cards were picked.
  completeWith?: string[]
}

export interface KnowledgeCardRefinement {
  cardId: string
  baseRevision: number
  body: string
  relationTitles: string[]
  confidence: number
}

export interface SourceKnowledgeDrafts {
  sourceId: string
  suggestedTitle: string | null
  status: SourceAnalysisStatus
  error: string | null
  updatedAt: string
  drafts: KnowledgeCardDraft[]
}

export type SourceAnalysisStatus = 'idle' | 'waiting-ai' | 'analyzing' | 'ready' | 'failed'

export interface LearningSession {
  id: string
  sourceId: string
  startedAt: string
  completedAt: string | null
}

export interface ReviewItem {
  card: KnowledgeCard
  question: string
  dueAt: string
  intervals: Record<ReviewRating, number>
  previous?: { question: string; answer: string; rating: ReviewRating; reviewedAt: string }
}

export interface SearchResult {
  entityType: 'card' | 'source'
  id: string
  title: string
  excerpt: string
  score: number
  metadata: string
}

export interface DashboardData {
  studySteps: StudyStep[]
  recentSources: Source[]
  recentCards: KnowledgeCardSummary[]
  dueReviews: KnowledgeCardSummary[]
  inboxCount: number
  stats: {
    sourceCount: number
    cardCount: number
    learningCount: number
  }
}

export type InboxItemStatus = 'waiting' | 'opened' | 'dismissed'

export interface InboxItem {
  id: string
  url: string
  platform: SourcePlatform
  rawText: string
  status: InboxItemStatus
  sourceId: string | null
  receivedAt: string
  openedAt: string | null
}

export type WeixinConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'paused'
  | 'error'

export interface WeixinStatus {
  configured: boolean
  state: WeixinConnectionState
  accountHint: string | null
  lastReceivedAt: string | null
  lastError: string | null
  launchAtLogin: boolean
}

export type WeixinPairingState = 'idle' | 'waiting' | 'scanned' | 'connected' | 'error'

export interface WeixinPairing {
  state: WeixinPairingState
  qrDataUrl: string | null
  message: string | null
}

export type AiProvider = 'codex' | 'api'
export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh'
export const DEFAULT_CODEX_MODEL = 'gpt-6.2-sol'
export interface CodexModelOption {
  id: string
  displayName: string
  isDefault: boolean
}
export type CodexSpeed = 'standard' | 'fast'

export interface AiSettings {
  uiScale: number
  provider: AiProvider
  codexModel: string
  codexReasoningEffort: CodexReasoningEffort
  codexSpeed: CodexSpeed
  baseUrl: string
  model: string
  hasApiKey: boolean
  reviewDailyTarget: number
  relatedKnowledgeLimit: number
}

export interface AiContextCard {
  id: string
  title: string
  body: string
  sourceCount: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  status?: 'error' | 'stopped'
  modelLabel?: string
  quotedText?: string | null
  citations?: Array<{
    type: 'current-source' | 'memory' | 'model'
    label: string
  }>
  createdAt: string
}

export interface ChatRequest {
  conversationId: string
  sourceId: string | null
  question: string
  selectedText: string | null
  history?: Array<{
    role: 'user' | 'assistant'
    content: string
    quotedText?: string | null
  }>
}

export interface ChatEvent {
  conversationId: string
  type: 'start' | 'chunk' | 'done' | 'error'
  content?: string
  message?: string
  modelLabel?: string
}

export interface ImportResult {
  source: Source
  warning?: string
}

export type PaperProvider = 'openalex' | 'arxiv' | 'local'

export interface PaperSearchResult {
  provider: PaperProvider
  providerId: string
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  abstract: string | null
  landingUrl: string
  pdfUrl: string | null
  doi: string | null
  arxivId: string | null
  citationCount: number
  openAccess: boolean
}

export type PaperTranslationStatus =
  | 'idle'
  | 'waiting-ai'
  | 'translating'
  | 'ready'
  | 'failed'

export interface PaperReadingBlock {
  index: number
  pageNumber: number
  kind: 'paragraph' | 'equation' | 'caption'
  english: string
  chinese: string | null
  x: number
  y: number
  width: number
  height: number
  fontSize: number
  lineHeight: number
  backgroundColor: string
  textColor: string
  status: 'idle' | 'translating' | 'ready' | 'failed'
  error: string | null
  /** Stable reading-order position emitted by the PDF layout pass. */
  sourceOrder?: number
}

export interface PaperPageHeading {
  text: string
  level: 2 | 3
  x: number
  y: number
  width: number
  height: number
  sourceOrder: number
}

export interface PaperPageVisual {
  label: string
  kind: 'figure' | 'table' | 'algorithm'
  x: number
  y: number
  width: number
  height: number
  sourceOrder: number
  hideCaption?: boolean
  disableAutoTrim?: boolean
  embeddedText?: boolean
  inkAnchor?: 'top' | 'bottom'
}

export interface PaperPageCoverage {
  eligibleCharacters: number
  emittedCharacters: number
  recoveredCharacters: number
  ratio: number
  usedOcr: boolean
  warnings: string[]
}

export interface PaperLayoutPage {
  pageNumber: number
  width: number
  height: number
  imageAsset: string
  headings?: PaperPageHeading[]
  visuals?: PaperPageVisual[]
  coverage?: PaperPageCoverage
}

export interface PaperReadingData {
  sourceId: string
  layoutVersion?: number
  provider: PaperProvider
  providerId: string
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  abstract: string | null
  landingUrl: string
  pdfUrl: string | null
  doi: string | null
  arxivId: string | null
  citationCount: number
  translationStatus: PaperTranslationStatus
  translationError: string | null
  completedBlocks: number
  totalBlocks: number
  translatedPdfReady: boolean
  pages: PaperLayoutPage[]
  blocks: PaperReadingBlock[]
}

export interface BackupResult {
  canceled: boolean
  path?: string
}

export interface BrowserState {
  visible: boolean
  url: string
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
}

export interface ZhijiApi {
  dashboard(): Promise<DashboardData>
  listInbox(): Promise<InboxItem[]>
  startInboxItem(id: string): Promise<ImportResult>
  dismissInboxItem(id: string): Promise<void>
  onInboxChanged(callback: (count: number) => void): () => void
  listSources(): Promise<Source[]>
  getSource(id: string): Promise<SourceDetail | null>
  createWebSource(url: string): Promise<ImportResult>
  importFiles(): Promise<ImportResult[]>
  importLocalPaper(): Promise<ImportResult | null>
  searchPapers(query: string): Promise<PaperSearchResult[]>
  importPaper(paper: PaperSearchResult): Promise<ImportResult>
  getPaperReading(sourceId: string): Promise<PaperReadingData | null>
  retryPaperTranslation(sourceId: string): Promise<PaperReadingData | null>
  archiveCurrentSource(sourceId: string): Promise<SourceDetail>
  removeSource(id: string): Promise<void>
  listCards(): Promise<KnowledgeCardSummary[]>
  getCard(id: string): Promise<KnowledgeCard | null>
  cardResearch(id: string): Promise<CardResearch>
  connectionPath(from: string, to: string): Promise<KnowledgePathStep[]>
  recordReading(id: string): Promise<void>
  updateCardKnowledgePath(input: { cardId: string; knowledgePath: string[] }): Promise<KnowledgeCard>
  refineKnowledgeCard(input: { cardId: string }): Promise<KnowledgeCardRefinement>
  applyKnowledgeCardRefinement(input: KnowledgeCardRefinement): Promise<KnowledgeCard>
  createCardDraft(input: {
    sourceId: string
    selectedText: string
    question?: string
  }): Promise<KnowledgeCardDraft>
  createExplanationKnowledgeDrafts(input: {
    sourceId: string
    explanation: string
    question?: string
    selectedText?: string | null
    limit?: number
  }): Promise<KnowledgeCardDraft[]>
  createSourceKnowledgeDrafts(input: {
    sourceId: string
    limit?: number
  }): Promise<SourceKnowledgeDrafts>
  getSourceKnowledgeDrafts(sourceId: string): Promise<SourceKnowledgeDrafts>
  refreshSourceKnowledgeDrafts(input: {
    sourceId: string
    limit?: number
    interaction?: { question: string; answer: string; selectedText?: string | null }
  }): Promise<SourceKnowledgeDrafts>
  editRelation(input: RelationEdit): Promise<KnowledgeCard>
  saveCardDraft(input: {
    decision: CardDecision
    cardId?: string
    draft: KnowledgeCardDraft
  }): Promise<KnowledgeCard>
  completeLearning(input: { sourceId: string; cardIds: string[] }): Promise<void>
  confirmCards(input: CardBatch): Promise<KnowledgeCard[]>
  search(query: string): Promise<SearchResult[]>
  getReviewQueue(limit?: number): Promise<ReviewItem[]>
  submitReview(input: {
    cardId: string
    dueAt: string
    rating: ReviewRating
    answer: string
    question: string
  }): Promise<ReviewItem | null>
  getSettings(): Promise<AiSettings>
  listCodexModels(): Promise<CodexModelOption[]>
  setUiScale(scale: number): Promise<number>
  onUiScaleChanged(callback: (scale: number) => void): () => void
  saveSettings(input: {
    provider: AiProvider
    codexModel: string
    codexReasoningEffort: CodexReasoningEffort
    codexSpeed: CodexSpeed
    baseUrl: string
    model: string
    apiKey?: string
    reviewDailyTarget: number
    relatedKnowledgeLimit: number
  }): Promise<AiSettings>
  testAiConnection(): Promise<{ ok: boolean; message: string }>
  getWeixinStatus(): Promise<WeixinStatus>
  startWeixinPairing(): Promise<WeixinPairing>
  getWeixinPairing(): Promise<WeixinPairing>
  cancelWeixinPairing(): Promise<void>
  disconnectWeixin(): Promise<void>
  sendChat(input: ChatRequest): Promise<void>
  cancelChat(conversationId: string): Promise<void>
  transcribeSpeech(audio: Uint8Array): Promise<string>
  onChatEvent(callback: (event: ChatEvent) => void): () => void
  showBrowser(sourceId: string, paperLanguage?: 'english' | 'chinese'): Promise<BrowserState>
  hideBrowser(): Promise<void>
  browserBack(): Promise<BrowserState>
  browserForward(): Promise<BrowserState>
  browserReload(): Promise<BrowserState>
  browserState(): Promise<BrowserState>
  browserSelection(): Promise<string>
  setBrowserBounds(bounds: { x: number; y: number; width: number; height: number }): Promise<void>
  exportBackup(): Promise<BackupResult>
  importBackup(): Promise<BackupResult>
  revealDataFolder(): Promise<void>
  platform: string
}
