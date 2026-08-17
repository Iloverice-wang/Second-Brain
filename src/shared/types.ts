export type SourceKind = 'web' | 'image' | 'pdf' | 'text'
export type SourcePlatform = 'wechat' | 'xiaohongshu' | 'douyin' | 'paper' | 'web' | 'local'
export type SourceStatus = 'pending' | 'ready' | 'failed'
export type CardDecision = 'create' | 'supplement'
export type ReviewRating = 'forgot' | 'fuzzy' | 'remembered'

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
}

export interface KnowledgeCardSummary {
  id: string
  title: string
  aliases: string[]
  summary: string
  learningCount: number
  sourceCount: number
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

export interface AiSettings {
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
}

export interface ChatEvent {
  conversationId: string
  type: 'start' | 'chunk' | 'done' | 'error'
  content?: string
  message?: string
}

export interface ImportResult {
  source: Source
  warning?: string
}

export type PaperProvider = 'openalex' | 'arxiv'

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
}

export interface PaperLayoutPage {
  pageNumber: number
  width: number
  height: number
  imageAsset: string
}

export interface PaperReadingData {
  sourceId: string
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
  searchPapers(query: string): Promise<PaperSearchResult[]>
  importPaper(paper: PaperSearchResult): Promise<ImportResult>
  getPaperReading(sourceId: string): Promise<PaperReadingData | null>
  retryPaperTranslation(sourceId: string): Promise<PaperReadingData | null>
  archiveCurrentSource(sourceId: string): Promise<SourceDetail>
  removeSource(id: string): Promise<void>
  listCards(): Promise<KnowledgeCardSummary[]>
  getCard(id: string): Promise<KnowledgeCard | null>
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
  saveCardDraft(input: {
    decision: CardDecision
    cardId?: string
    draft: KnowledgeCardDraft
  }): Promise<KnowledgeCard>
  completeLearning(input: { sourceId: string; cardIds: string[] }): Promise<void>
  search(query: string): Promise<SearchResult[]>
  getReviewQueue(limit?: number): Promise<ReviewItem[]>
  submitReview(input: {
    cardId: string
    rating: ReviewRating
    answer: string
    question: string
  }): Promise<ReviewItem | null>
  getSettings(): Promise<AiSettings>
  saveSettings(input: {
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
  platform: 'darwin'
}
