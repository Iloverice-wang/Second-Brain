import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  AiSettings,
  DashboardData,
  CardResearch,
  KnowledgePathStep,
  CardVersion,
  StudyStep,
  InboxItem,
  KnowledgeCard,
  KnowledgeCardDraft,
  KnowledgeCardRefinement,
  KnowledgeCardSummary,
  PaperLayoutPage,
  PaperReadingBlock,
  PaperReadingData,
  PaperSearchResult,
  PaperTranslationStatus,
  ReviewItem,
  CardBatch,
  ReviewRating,
  SearchResult,
  Source,
  SourceAnalysisStatus,
  SourceDetail,
  SourceKnowledgeDrafts,
  SourcePlatform
} from '../shared/types'
import { PAPER_LAYOUT_VERSION } from '../shared/paper-sections'
import { paperTranslationHasControlDamage, repairLatexControlCharacters } from '../shared/paper-translation'
import { mergeKnowledgeMarkdown, toKnowledgeMarkdown } from '../shared/knowledge-body'
import { inferKnowledgePath, normalizeKnowledgePath } from '../shared/knowledge-taxonomy'
import { knowledgeIdentityMatches } from '../shared/knowledge-identity'
import { DEFAULT_CODEX_MODEL, relationNames, type RelationEdit } from '../shared/types'
import { inferEdges, reviewPrompt } from './research'

type SqlValue = string | number | bigint | null | Uint8Array
type Row = Record<string, SqlValue>

const now = (): string => new Date().toISOString()

const addDays = (date: Date, days: number): string => {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next.toISOString()
}

const intervalsFor = (days: number): Record<ReviewRating, number> => ({
  forgot: 1,
  fuzzy: Math.min(180, Math.max(2, Math.round(days * 1.5))),
  remembered: Math.min(180, Math.max(4, Math.round(days * 2.5)))
})

const stringValue = (value: SqlValue | undefined): string => String(value ?? '')
const nullableString = (value: SqlValue | undefined): string | null =>
  value === null || value === undefined || value === '' ? null : String(value)
const numberValue = (value: SqlValue | undefined): number => Number(value ?? 0)

const academicCitationPattern = /\[(?:\d+[a-z]?(?:\s*[,;–—-]\s*\d+[a-z]?)+|\d+[a-z]?)\]|\((?:[^()]|\([^()]*\)){0,90}\b(?:19|20)\d{2}[a-z]?(?:[^()]|\([^()]*\)){0,40}\)|https?:\/\/\S+|doi:\s*\S+/giu

const repairStoredCitationMarkers = (english: string, chinese: string | null): string | null => {
  if (!chinese?.includes('ZHIJI')) return chinese
  const citations = english.match(academicCitationPattern) ?? []
  return chinese.replace(/ZHIJI[\s_-]*CITATION[\s_-]*(\d{1,4})/giu, (marker, rawIndex) =>
    citations[Number(rawIndex)] ?? marker
  )
}

const containsAcademicMath = (value: string): boolean => {
  const operators = (value.match(/[=<>∈∉∼≈≠≤≥±×÷∑∏√∞_^|{}]/g) ?? []).length
  const greek = (value.match(/[α-ωΑ-Ωϵεθτδλμσπ]/g) ?? []).length
  const indexedVariables = (value.match(/\b[A-Za-z]\s+(?:[A-Za-z0-9]|[α-ωΑ-Ω])\b/g) ?? []).length
  return operators >= 1 || greek >= 2 || indexedVariables >= 3
}

const paperTranslationNeedsRepair = (
  english: string,
  kind: PaperReadingBlock['kind'],
  chinese: string | null
): boolean => {
  if (!chinese || paperTranslationHasControlDamage(chinese) || /ZHIJI[\s_-]*CITATION/iu.test(chinese)) return true
  if (kind === 'paragraph') {
    const proseWords = (english.match(/[A-Za-z]{4,}/gu) ?? []).length
    if (proseWords >= 8 && /^\s*(?:\\\[[\s\S]*\\\]|\$\$[\s\S]*\$\$)\s*$/u.test(chinese)) return true
  }
  return containsAcademicMath(english) && !/\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$[^$]+\$/u.test(chinese)
}

const parseJsonArray = (value: SqlValue | undefined): string[] => {
  try {
    const parsed = JSON.parse(String(value ?? '[]'))
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : []
  } catch {
    return []
  }
}

const parseJsonValue = <T>(value: SqlValue | undefined, fallback: T): T => {
  try {
    return JSON.parse(String(value ?? '')) as T
  } catch {
    return fallback
  }
}

const ftsQuery = (input: string): string => {
  const tokens = input
    .trim()
    .split(/[\s，。！？、；：,.!?;:()（）\[\]{}]+/u)
    .map((token) => token.trim())
    .filter(Boolean)
    .slice(0, 12)
  return tokens.map((token) => `"${token.replaceAll('"', '""')}"*`).join(' OR ')
}

export interface SourceArchiveUpdate {
  title?: string
  author?: string | null
  publishedAt?: string | null
  archivedHtmlPath?: string | null
  textPath?: string | null
  screenshotPath?: string | null
  originalPath?: string | null
  excerpt?: string | null
  wordCount?: number
  status?: 'pending' | 'ready' | 'failed'
  error?: string | null
  content?: string
  html?: string
}

export class ZhijiDatabase {
  private db: DatabaseSync
  readonly path: string

  constructor(path: string) {
    this.path = path
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
    this.migrate()
  }

  close(): void {
    this.db.close()
  }

  integrityCheck(): boolean {
    const row = this.db.prepare('PRAGMA integrity_check').get() as Row | undefined
    return row ? Object.values(row).some((value) => value === 'ok') : false
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('web', 'image', 'pdf', 'text')),
        platform TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT,
        author TEXT,
        published_at TEXT,
        archived_html_path TEXT,
        text_path TEXT,
        screenshot_path TEXT,
        original_path TEXT,
        excerpt TEXT,
        word_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS source_chunks (
        id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        UNIQUE(source_id, chunk_index)
      );

      CREATE TABLE IF NOT EXISTS knowledge_cards (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL COLLATE NOCASE UNIQUE,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        knowledge_path_json TEXT NOT NULL DEFAULT '[]',
        body TEXT NOT NULL,
        interval_days INTEGER NOT NULL DEFAULT 0,
        ease_factor REAL NOT NULL DEFAULT 2.5,
        next_review_at TEXT,
        last_review_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS card_revisions (
        id TEXT PRIMARY KEY,
        card_id TEXT NOT NULL REFERENCES knowledge_cards(id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS card_sources (
        id TEXT PRIMARY KEY,
        card_id TEXT NOT NULL REFERENCES knowledge_cards(id) ON DELETE CASCADE,
        source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        quote TEXT,
        prefix TEXT,
        suffix TEXT,
        first_learned_at TEXT NOT NULL,
        last_learned_at TEXT NOT NULL,
        mention_count INTEGER NOT NULL DEFAULT 1,
        UNIQUE(card_id, source_id)
      );

      CREATE TABLE IF NOT EXISTS card_relations (
        id TEXT PRIMARY KEY,
        from_card_id TEXT NOT NULL REFERENCES knowledge_cards(id) ON DELETE CASCADE,
        to_card_id TEXT NOT NULL REFERENCES knowledge_cards(id) ON DELETE CASCADE,
        relation_type TEXT NOT NULL DEFAULT 'related',
        weight REAL NOT NULL DEFAULT 0.5,
        created_at TEXT NOT NULL,
        CHECK(from_card_id <> to_card_id),
        UNIQUE(from_card_id, to_card_id, relation_type)
      );

      CREATE TABLE IF NOT EXISTS learning_sessions (
        id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        started_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS source_analysis_drafts (
        source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
        suggested_title TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        drafts_json TEXT NOT NULL DEFAULT '[]',
        error TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paper_metadata (
        source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
        provider TEXT NOT NULL CHECK (provider IN ('openalex', 'arxiv', 'local')),
        provider_id TEXT NOT NULL UNIQUE,
        authors_json TEXT NOT NULL DEFAULT '[]',
        year INTEGER,
        venue TEXT,
        abstract TEXT,
        landing_url TEXT NOT NULL,
        pdf_url TEXT,
        doi TEXT,
        arxiv_id TEXT,
        citation_count INTEGER NOT NULL DEFAULT 0,
        translation_status TEXT NOT NULL DEFAULT 'idle'
          CHECK (translation_status IN ('idle', 'waiting-ai', 'translating', 'ready', 'failed')),
        translation_error TEXT,
        layout_version INTEGER NOT NULL DEFAULT ${PAPER_LAYOUT_VERSION},
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paper_blocks (
        source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        block_index INTEGER NOT NULL,
        page_number INTEGER NOT NULL,
        block_kind TEXT NOT NULL DEFAULT 'paragraph' CHECK (block_kind IN ('paragraph', 'equation', 'caption')),
        english TEXT NOT NULL,
        chinese TEXT,
        status TEXT NOT NULL DEFAULT 'idle'
          CHECK (status IN ('idle', 'translating', 'ready', 'failed')),
        error TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(source_id, block_index)
      );

      CREATE TABLE IF NOT EXISTS paper_pages (
        source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        page_number INTEGER NOT NULL,
        width REAL NOT NULL,
        height REAL NOT NULL,
        image_asset TEXT NOT NULL,
        headings_json TEXT NOT NULL DEFAULT '[]',
        visuals_json TEXT NOT NULL DEFAULT '[]',
        coverage_json TEXT,
        PRIMARY KEY(source_id, page_number)
      );

      CREATE TABLE IF NOT EXISTS inbox_items (
        id TEXT PRIMARY KEY,
        message_id TEXT UNIQUE,
        url TEXT NOT NULL UNIQUE,
        platform TEXT NOT NULL,
        raw_text TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'opened', 'dismissed')),
        source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
        received_at TEXT NOT NULL,
        opened_at TEXT
      );

      CREATE TABLE IF NOT EXISTS learning_session_cards (
        session_id TEXT NOT NULL REFERENCES learning_sessions(id) ON DELETE CASCADE,
        card_id TEXT NOT NULL REFERENCES knowledge_cards(id) ON DELETE CASCADE,
        learned_at TEXT NOT NULL,
        PRIMARY KEY(session_id, card_id)
      );

      CREATE TABLE IF NOT EXISTS reviews (
        id TEXT PRIMARY KEY,
        card_id TEXT NOT NULL REFERENCES knowledge_cards(id) ON DELETE CASCADE,
        rating TEXT NOT NULL CHECK (rating IN ('forgot', 'fuzzy', 'remembered')),
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        reviewed_at TEXT NOT NULL,
        next_review_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS card_fts USING fts5(
        card_id UNINDEXED,
        title,
        aliases,
        body,
        tokenize = 'unicode61 remove_diacritics 2'
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS source_fts USING fts5(
        source_id UNINDEXED,
        title,
        content,
        tokenize = 'unicode61 remove_diacritics 2'
      );

      CREATE INDEX IF NOT EXISTS idx_sources_created_at ON sources(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_cards_updated_at ON knowledge_cards(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_cards_review ON knowledge_cards(next_review_at);
      CREATE INDEX IF NOT EXISTS idx_reviews_date ON reviews(reviewed_at);
      CREATE INDEX IF NOT EXISTS idx_reviews_card_date ON reviews(card_id, reviewed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_card_sources_card ON card_sources(card_id);
      CREATE INDEX IF NOT EXISTS idx_card_sources_source ON card_sources(source_id, card_id);
      CREATE INDEX IF NOT EXISTS idx_revision_card ON card_revisions(card_id);
      CREATE INDEX IF NOT EXISTS idx_relation_to ON card_relations(to_card_id);
      CREATE TABLE IF NOT EXISTS revision_notes (
        revision_id TEXT PRIMARY KEY REFERENCES card_revisions(id) ON DELETE CASCADE,
        source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
        kind TEXT NOT NULL, contribution TEXT, quote TEXT
      );
      CREATE TABLE IF NOT EXISTS relation_notes (
        relation_id TEXT PRIMARY KEY REFERENCES card_relations(id) ON DELETE CASCADE,
        source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
        evidence TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reading_recency (
        source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
        opened_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_learning_cards_card ON learning_session_cards(card_id);
      CREATE INDEX IF NOT EXISTS idx_inbox_status_received ON inbox_items(status, received_at DESC);
      CREATE INDEX IF NOT EXISTS idx_paper_translation_status ON paper_metadata(translation_status, updated_at);
      CREATE INDEX IF NOT EXISTS idx_paper_blocks_status ON paper_blocks(source_id, status, block_index);
    `)

    const paperBlockColumns = new Set(
      (this.db.prepare('PRAGMA table_info(paper_blocks)').all() as Row[]).map((row) => stringValue(row.name))
    )
    const addPaperBlockColumn = (name: string, declaration: string): void => {
      if (!paperBlockColumns.has(name)) this.db.exec(`ALTER TABLE paper_blocks ADD COLUMN ${name} ${declaration}`)
    }
    addPaperBlockColumn('x', 'REAL NOT NULL DEFAULT 0')
    addPaperBlockColumn('y', 'REAL NOT NULL DEFAULT 0')
    addPaperBlockColumn('width', 'REAL NOT NULL DEFAULT 0')
    addPaperBlockColumn('height', 'REAL NOT NULL DEFAULT 0')
    addPaperBlockColumn('font_size', 'REAL NOT NULL DEFAULT 9.5')
    addPaperBlockColumn('line_height', 'REAL NOT NULL DEFAULT 11.4')
    addPaperBlockColumn('background_color', "TEXT NOT NULL DEFAULT '#ffffff'")
    addPaperBlockColumn('text_color', "TEXT NOT NULL DEFAULT '#171a18'")
    addPaperBlockColumn('block_kind', "TEXT NOT NULL DEFAULT 'paragraph'")
    addPaperBlockColumn('source_order', 'REAL NOT NULL DEFAULT 0')

    const paperPageColumns = new Set(
      (this.db.prepare('PRAGMA table_info(paper_pages)').all() as Row[]).map((row) => stringValue(row.name))
    )
    const addPaperPageColumn = (name: string, declaration: string): void => {
      if (!paperPageColumns.has(name)) this.db.exec(`ALTER TABLE paper_pages ADD COLUMN ${name} ${declaration}`)
    }
    addPaperPageColumn('headings_json', "TEXT NOT NULL DEFAULT '[]'")
    addPaperPageColumn('visuals_json', "TEXT NOT NULL DEFAULT '[]'")
    addPaperPageColumn('coverage_json', 'TEXT')

    const paperMetadataColumns = new Set(
      (this.db.prepare('PRAGMA table_info(paper_metadata)').all() as Row[]).map((row) => stringValue(row.name))
    )
    if (!paperMetadataColumns.has('layout_version')) {
      this.db.exec('ALTER TABLE paper_metadata ADD COLUMN layout_version INTEGER NOT NULL DEFAULT 1')
    }

    const knowledgeCardColumns = new Set(
      (this.db.prepare('PRAGMA table_info(knowledge_cards)').all() as Row[]).map((row) => stringValue(row.name))
    )
    if (!knowledgeCardColumns.has('knowledge_path_json')) {
      this.db.exec("ALTER TABLE knowledge_cards ADD COLUMN knowledge_path_json TEXT NOT NULL DEFAULT '[]'")
    }
    const cardsWithoutAddress = this.db
      .prepare('SELECT id, title, body, knowledge_path_json FROM knowledge_cards')
      .all() as Row[]
    const updateKnowledgePath = this.db.prepare(
      'UPDATE knowledge_cards SET knowledge_path_json = ? WHERE id = ?'
    )
    for (const card of cardsWithoutAddress) {
      const currentPath = parseJsonArray(card.knowledge_path_json)
      const inferredPath = inferKnowledgePath(stringValue(card.title), stringValue(card.body))
      const genericUntitledCard = inferredPath.length === 1 && inferredPath[0] === '待整理' &&
        /未命名|新建知识|^知识点$/u.test(stringValue(card.title))
      if (currentPath.length > 0 && !genericUntitledCard) continue
      updateKnowledgePath.run(
        JSON.stringify(inferredPath),
        stringValue(card.id)
      )
    }

    const defaults: Record<string, string> = {
      ai_provider: process.env.ZHIJI_AI_PROVIDER === 'api' ? 'api' : 'codex',
      codex_model: DEFAULT_CODEX_MODEL,
      codex_reasoning_effort: 'medium',
      codex_speed: 'standard',
      ai_base_url: process.env.ZHIJI_AI_BASE_URL || 'https://api.deepseek.com',
      ai_model: process.env.ZHIJI_AI_MODEL || 'deepseek-v4-flash',
      review_daily_target: '3'
    }
    const insert = this.db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)')
    for (const [key, value] of Object.entries(defaults)) insert.run(key, value)

    const stalePaperTranslations = this.db.prepare(
      "SELECT source_id, block_index, english, chinese FROM paper_blocks WHERE chinese LIKE '%ZHIJI%CITATION%'"
    ).all() as Row[]
    const repairPaperTranslation = this.db.prepare(
      'UPDATE paper_blocks SET chinese = ?, updated_at = ? WHERE source_id = ? AND block_index = ?'
    )
    for (const block of stalePaperTranslations) {
      const chinese = nullableString(block.chinese)
      const repaired = repairStoredCitationMarkers(stringValue(block.english), chinese)
      if (repaired && repaired !== chinese) {
        repairPaperTranslation.run(repaired, now(), stringValue(block.source_id), numberValue(block.block_index))
      }
    }
  }

  private transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private sourceFromRow(row: Row): Source {
    return {
      id: stringValue(row.id),
      kind: stringValue(row.kind) as Source['kind'],
      platform: stringValue(row.platform) as SourcePlatform,
      title: stringValue(row.title),
      url: nullableString(row.url),
      author: nullableString(row.author),
      publishedAt: nullableString(row.published_at),
      archivedHtmlPath: nullableString(row.archived_html_path),
      textPath: nullableString(row.text_path),
      screenshotPath: nullableString(row.screenshot_path),
      originalPath: nullableString(row.original_path),
      excerpt: nullableString(row.excerpt),
      wordCount: numberValue(row.word_count),
      status: stringValue(row.status) as Source['status'],
      error: nullableString(row.error),
      createdAt: stringValue(row.created_at),
      updatedAt: stringValue(row.updated_at)
    }
  }

  private cardSummaryFromRow(row: Row): KnowledgeCardSummary {
    const body = stringValue(row.body)
    const markdown = toKnowledgeMarkdown(body)
    const summary = markdown
      .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[#*_`>~|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    return {
      id: stringValue(row.id),
      title: stringValue(row.title),
      aliases: parseJsonArray(row.aliases_json),
      summary: summary.slice(0, 180),
      knowledgePath: normalizeKnowledgePath(parseJsonArray(row.knowledge_path_json)),
      learningCount: numberValue(row.learning_count),
      sourceCount: numberValue(row.source_count),
      relationCount: numberValue(row.relation_count),
      nextReviewAt: nullableString(row.next_review_at),
      updatedAt: stringValue(row.updated_at)
    }
  }

  createSource(input: {
    kind: Source['kind']
    platform: SourcePlatform
    title: string
    url?: string | null
    originalPath?: string | null
  }): Source {
    const id = crypto.randomUUID()
    const timestamp = now()
    this.db
      .prepare(
        `INSERT INTO sources(
          id, kind, platform, title, url, original_path, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
      )
      .run(
        id,
        input.kind,
        input.platform,
        input.title,
        input.url ?? null,
        input.originalPath ?? null,
        timestamp,
        timestamp
      )
    return this.getSource(id) as Source
  }

  updateSource(id: string, update: SourceArchiveUpdate): void {
    const current = this.getSource(id)
    if (!current) throw new Error('信息源不存在')
    const next = {
      title: update.title ?? current.title,
      author: update.author === undefined ? current.author : update.author,
      publishedAt: update.publishedAt === undefined ? current.publishedAt : update.publishedAt,
      archivedHtmlPath:
        update.archivedHtmlPath === undefined ? current.archivedHtmlPath : update.archivedHtmlPath,
      textPath: update.textPath === undefined ? current.textPath : update.textPath,
      screenshotPath:
        update.screenshotPath === undefined ? current.screenshotPath : update.screenshotPath,
      originalPath: update.originalPath === undefined ? current.originalPath : update.originalPath,
      excerpt: update.excerpt === undefined ? current.excerpt : update.excerpt,
      wordCount: update.wordCount ?? current.wordCount,
      status: update.status ?? current.status,
      error: update.error === undefined ? current.error : update.error
    }
    this.db
      .prepare(
        `UPDATE sources SET
          title = ?, author = ?, published_at = ?, archived_html_path = ?, text_path = ?,
          screenshot_path = ?, original_path = ?, excerpt = ?, word_count = ?, status = ?, error = ?,
          updated_at = ?
        WHERE id = ?`
      )
      .run(
        next.title,
        next.author,
        next.publishedAt,
        next.archivedHtmlPath,
        next.textPath,
        next.screenshotPath,
        next.originalPath,
        next.excerpt,
        next.wordCount,
        next.status,
        next.error,
        now(),
        id
      )

    if (update.content !== undefined) this.indexSource(id, next.title, update.content)
  }

  // Upgrade the legacy provider constraint only on first local paper import.
  // Reuse the existing column definitions (including any added by migrations).
  private enableLocalPapers(): void {
    const row = this.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='paper_metadata'").get() as Row
    const schema = stringValue(row.sql)
    if (schema.includes("'local'")) return
    const extended = schema.replace(/'openalex',\s*'arxiv'/, "'openalex', 'arxiv', 'local'")
    if (extended === schema) throw new Error('当前论文库版本不支持本地 PDF，请先导出备份')
    this.db.exec('ALTER TABLE paper_metadata RENAME TO paper_metadata_legacy')
    this.db.exec(extended)
    this.db.exec(`
      INSERT INTO paper_metadata SELECT * FROM paper_metadata_legacy;
      DROP TABLE paper_metadata_legacy;
      CREATE INDEX idx_paper_translation_status ON paper_metadata(translation_status, updated_at);
    `)
  }

  hasPaper(sourceId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM paper_metadata WHERE source_id = ?').get(sourceId))
  }

  savePaper(input: {
    sourceId: string
    paper: PaperSearchResult
    pages?: PaperLayoutPage[]
    blocks: Array<{
      pageNumber: number
      kind?: PaperReadingBlock['kind']
      english: string
      x?: number
      y?: number
      width?: number
      height?: number
      fontSize?: number
      lineHeight?: number
      backgroundColor?: string
      textColor?: string
      sourceOrder?: number
    }>
  }): PaperReadingData {
    const timestamp = now()
    this.transaction(() => {
      if (input.paper.provider === 'local') this.enableLocalPapers()
      this.db.prepare(
        `INSERT INTO paper_metadata(
          source_id, provider, provider_id, authors_json, year, venue, abstract, landing_url,
          pdf_url, doi, arxiv_id, citation_count, translation_status, translation_error,
          layout_version, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', NULL, ?, ?, ?)`
      ).run(
        input.sourceId,
        input.paper.provider,
        input.paper.providerId,
        JSON.stringify(input.paper.authors),
        input.paper.year,
        input.paper.venue,
        input.paper.abstract,
        input.paper.landingUrl,
        input.paper.pdfUrl,
        input.paper.doi,
        input.paper.arxivId,
        input.paper.citationCount,
        PAPER_LAYOUT_VERSION,
        timestamp,
        timestamp
      )
      const insertBlock = this.db.prepare(
        `INSERT INTO paper_blocks(
          source_id, block_index, page_number, block_kind, english, chinese, status, error, updated_at,
          x, y, width, height, font_size, line_height, background_color, text_color, source_order
        ) VALUES (?, ?, ?, ?, ?, NULL, 'idle', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      input.blocks.forEach((block, index) => {
        insertBlock.run(
          input.sourceId, index, block.pageNumber, block.kind ?? 'paragraph', block.english, timestamp,
          block.x ?? 0, block.y ?? 0, block.width ?? 0, block.height ?? 0,
          block.fontSize ?? 9.5, block.lineHeight ?? 11.4,
          block.backgroundColor ?? '#ffffff', block.textColor ?? '#171a18', block.sourceOrder ?? index
        )
      })
      const insertPage = this.db.prepare(
        `INSERT INTO paper_pages(
          source_id, page_number, width, height, image_asset, headings_json, visuals_json, coverage_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const page of input.pages ?? []) {
        insertPage.run(
          input.sourceId, page.pageNumber, page.width, page.height, page.imageAsset,
          JSON.stringify(page.headings ?? []), JSON.stringify(page.visuals ?? []),
          page.coverage ? JSON.stringify(page.coverage) : null
        )
      }
    })
    return this.getPaperReading(input.sourceId) as PaperReadingData
  }

  findPaperSource(providerId: string, arxivId: string | null = null, doi: string | null = null): Source | null {
    const row = this.db
      .prepare(
        `SELECT source_id FROM paper_metadata
         WHERE provider_id = ?
            OR (? IS NOT NULL AND arxiv_id = ?)
            OR (? IS NOT NULL AND doi = ?)
         LIMIT 1`
      )
      .get(providerId, arxivId, arxivId, doi, doi) as Row | undefined
    return row ? this.getSource(stringValue(row.source_id)) : null
  }

  getPaperReading(sourceId: string): PaperReadingData | null {
    const row = this.db.prepare(
      `SELECT pm.*, s.title,
        (SELECT COUNT(*) FROM paper_blocks pb WHERE pb.source_id = pm.source_id) AS total_blocks,
        (SELECT COUNT(*) FROM paper_blocks pb WHERE pb.source_id = pm.source_id AND pb.status = 'ready') AS completed_blocks
       FROM paper_metadata pm JOIN sources s ON s.id = pm.source_id
       WHERE pm.source_id = ?`
    ).get(sourceId) as Row | undefined
    if (!row) return null
    const blocks = this.db.prepare(
      'SELECT * FROM paper_blocks WHERE source_id = ? ORDER BY block_index'
    ).all(sourceId) as Row[]
    const pages = this.db.prepare(
      'SELECT * FROM paper_pages WHERE source_id = ? ORDER BY page_number'
    ).all(sourceId) as Row[]
    return {
      sourceId,
      layoutVersion: numberValue(row.layout_version) || 1,
      provider: stringValue(row.provider) as PaperReadingData['provider'],
      providerId: stringValue(row.provider_id),
      title: stringValue(row.title),
      authors: parseJsonArray(row.authors_json),
      year: row.year === null || row.year === undefined ? null : numberValue(row.year),
      venue: nullableString(row.venue),
      abstract: nullableString(row.abstract),
      landingUrl: stringValue(row.landing_url),
      pdfUrl: nullableString(row.pdf_url),
      doi: nullableString(row.doi),
      arxivId: nullableString(row.arxiv_id),
      citationCount: numberValue(row.citation_count),
      translationStatus: stringValue(row.translation_status) as PaperTranslationStatus,
      translationError: nullableString(row.translation_error),
      completedBlocks: numberValue(row.completed_blocks),
      totalBlocks: numberValue(row.total_blocks),
      translatedPdfReady: false,
      pages: pages.map((page): PaperLayoutPage => ({
        pageNumber: numberValue(page.page_number),
        width: numberValue(page.width),
        height: numberValue(page.height),
        imageAsset: stringValue(page.image_asset),
        headings: parseJsonValue(page.headings_json, []),
        visuals: parseJsonValue(page.visuals_json, []),
        coverage: parseJsonValue(page.coverage_json, undefined)
      })),
      blocks: blocks.map((block): PaperReadingBlock => ({
        index: numberValue(block.block_index),
        pageNumber: numberValue(block.page_number),
        kind: (stringValue(block.block_kind) || 'paragraph') as PaperReadingBlock['kind'],
        english: stringValue(block.english),
        chinese: repairStoredCitationMarkers(stringValue(block.english), nullableString(block.chinese)),
        x: numberValue(block.x),
        y: numberValue(block.y),
        width: numberValue(block.width),
        height: numberValue(block.height),
        fontSize: numberValue(block.font_size),
        lineHeight: numberValue(block.line_height),
        backgroundColor: stringValue(block.background_color) || '#ffffff',
        textColor: stringValue(block.text_color) || '#171a18',
        status: stringValue(block.status) as PaperReadingBlock['status'],
        error: nullableString(block.error),
        sourceOrder: numberValue(block.source_order)
      }))
    }
  }

  hasPaperLayout(sourceId: string): boolean {
    const row = this.db.prepare(
      `SELECT
        (SELECT COUNT(*) FROM paper_pages WHERE source_id = ?) AS count,
        COALESCE((SELECT layout_version FROM paper_metadata WHERE source_id = ?), 0) AS layout_version`
    ).get(sourceId, sourceId) as Row | undefined
    return numberValue(row?.count) > 0 && numberValue(row?.layout_version) >= PAPER_LAYOUT_VERSION
  }

  replacePaperLayout(input: {
    sourceId: string
    pages: PaperLayoutPage[]
    blocks: Array<Omit<PaperReadingBlock, 'index' | 'chinese' | 'status' | 'error'>>
  }): PaperReadingData {
    const timestamp = now()
    this.transaction(() => {
      const previousBlocks = this.db.prepare(
        'SELECT * FROM paper_blocks WHERE source_id = ? ORDER BY block_index'
      ).all(input.sourceId) as Row[]
      const previousByText = new Map(previousBlocks.map((block) => [
        `${numberValue(block.page_number)}:${stringValue(block.english).replace(/\s+/g, ' ').trim()}`,
        block
      ]))
      this.db.prepare('DELETE FROM paper_pages WHERE source_id = ?').run(input.sourceId)
      this.db.prepare('DELETE FROM paper_blocks WHERE source_id = ?').run(input.sourceId)
      const insertPage = this.db.prepare(
        `INSERT INTO paper_pages(
          source_id, page_number, width, height, image_asset, headings_json, visuals_json, coverage_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const page of input.pages) {
        insertPage.run(
          input.sourceId, page.pageNumber, page.width, page.height, page.imageAsset,
          JSON.stringify(page.headings ?? []), JSON.stringify(page.visuals ?? []),
          page.coverage ? JSON.stringify(page.coverage) : null
        )
      }
      const insertBlock = this.db.prepare(
        `INSERT INTO paper_blocks(
          source_id, block_index, page_number, block_kind, english, chinese, status, error, updated_at,
          x, y, width, height, font_size, line_height, background_color, text_color, source_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      input.blocks.forEach((block, index) => {
        const previous = previousByText.get(`${block.pageNumber}:${block.english.replace(/\s+/g, ' ').trim()}`)
        const previousStatus = previous ? stringValue(previous.status) : 'idle'
        const previousKind = previous ? stringValue(previous.block_kind) : ''
        const preservedChinese = previous ? nullableString(previous.chinese) : null
        const preservedStatus = previousStatus === 'ready' && previousKind === block.kind &&
          preservedChinese && !paperTranslationNeedsRepair(block.english, block.kind, preservedChinese)
          ? 'ready'
          : 'idle'
        insertBlock.run(
          input.sourceId, index, block.pageNumber, block.kind, block.english,
          preservedStatus === 'ready' ? preservedChinese : null,
          preservedStatus,
          null,
          timestamp,
          block.x, block.y, block.width, block.height, block.fontSize, block.lineHeight,
          block.backgroundColor, block.textColor, block.sourceOrder ?? index
        )
      })
      const remainingRow = this.db.prepare(
        "SELECT COUNT(*) AS count FROM paper_blocks WHERE source_id = ? AND status <> 'ready'"
      ).get(input.sourceId) as Row | undefined
      const remaining = numberValue(remainingRow?.count)
      this.db.prepare(
        `UPDATE paper_metadata
         SET translation_status = ?, translation_error = NULL, layout_version = ?, updated_at = ?
         WHERE source_id = ?`
      ).run(remaining > 0 ? 'idle' : 'ready', PAPER_LAYOUT_VERSION, timestamp, input.sourceId)
    })
    return this.getPaperReading(input.sourceId) as PaperReadingData
  }

  listPapersNeedingTranslation(): string[] {
    const rows = this.db.prepare(
      `SELECT source_id FROM paper_metadata
       WHERE layout_version >= ?
         AND translation_status IN ('idle', 'waiting-ai', 'translating')
       ORDER BY updated_at`
    ).all(PAPER_LAYOUT_VERSION) as Row[]
    return rows.map((row) => stringValue(row.source_id))
  }

  getPaperBlocksNeedingTranslation(sourceId: string): PaperReadingBlock[] {
    return (this.getPaperReading(sourceId)?.blocks ?? []).filter((block) => block.status !== 'ready')
  }

  setPaperTranslationStatus(
    sourceId: string,
    status: PaperTranslationStatus,
    error: string | null = null
  ): void {
    this.db.prepare(
      'UPDATE paper_metadata SET translation_status = ?, translation_error = ?, updated_at = ? WHERE source_id = ?'
    ).run(status, error, now(), sourceId)
  }

  setPaperBlockTranslation(input: {
    sourceId: string
    index: number
    status: PaperReadingBlock['status']
    chinese?: string | null
    error?: string | null
  }): void {
    const current = this.db.prepare(
      'SELECT chinese, error FROM paper_blocks WHERE source_id = ? AND block_index = ?'
    ).get(input.sourceId, input.index) as Row | undefined
    if (!current) throw new Error('论文翻译段落不存在')
    this.db.prepare(
      `UPDATE paper_blocks SET chinese = ?, status = ?, error = ?, updated_at = ?
       WHERE source_id = ? AND block_index = ?`
    ).run(
      input.chinese === undefined
        ? nullableString(current.chinese)
        : input.chinese === null
          ? null
          : repairLatexControlCharacters(input.chinese),
      input.status,
      input.error === undefined ? nullableString(current.error) : input.error,
      now(),
      input.sourceId,
      input.index
    )
  }

  resetFailedPaperBlocks(sourceId: string): void {
    this.db.prepare(
      "UPDATE paper_blocks SET status = 'idle', error = NULL, updated_at = ? WHERE source_id = ? AND status = 'failed'"
    ).run(now(), sourceId)
    this.setPaperTranslationStatus(sourceId, 'idle')
  }

  getSourceAnalysis(sourceId: string): SourceKnowledgeDrafts {
    const row = this.db
      .prepare('SELECT * FROM source_analysis_drafts WHERE source_id = ?')
      .get(sourceId) as Row | undefined
    if (!row) {
      return {
        sourceId,
        suggestedTitle: null,
        status: 'idle',
        error: null,
        updatedAt: '',
        drafts: []
      }
    }
    let drafts: KnowledgeCardDraft[] = []
    try {
      const parsed = JSON.parse(stringValue(row.drafts_json))
      if (Array.isArray(parsed)) drafts = parsed as KnowledgeCardDraft[]
    } catch {
      drafts = []
    }
    return {
      sourceId,
      suggestedTitle: nullableString(row.suggested_title),
      status: stringValue(row.status) as SourceAnalysisStatus,
      error: nullableString(row.error),
      updatedAt: stringValue(row.updated_at),
      drafts
    }
  }

  saveSourceAnalysis(input: SourceKnowledgeDrafts): SourceKnowledgeDrafts {
    this.db.prepare(
      `INSERT INTO source_analysis_drafts(source_id, suggested_title, status, drafts_json, error, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id) DO UPDATE SET
         suggested_title = excluded.suggested_title,
         status = excluded.status,
         drafts_json = excluded.drafts_json,
         error = excluded.error,
         updated_at = excluded.updated_at`
    ).run(
      input.sourceId,
      input.suggestedTitle,
      input.status,
      JSON.stringify(input.drafts),
      input.error,
      input.updatedAt || now()
    )
    return this.getSourceAnalysis(input.sourceId)
  }

  private indexSource(sourceId: string, title: string, content: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM source_chunks WHERE source_id = ?').run(sourceId)
      this.db.prepare('DELETE FROM source_fts WHERE source_id = ?').run(sourceId)
      this.db.prepare('INSERT INTO source_fts(source_id, title, content) VALUES (?, ?, ?)').run(
        sourceId,
        title,
        content
      )
      const normalized = content.replace(/\r\n/g, '\n').trim()
      const chunks: string[] = []
      let cursor = 0
      while (cursor < normalized.length) {
        let end = Math.min(cursor + 1600, normalized.length)
        if (end < normalized.length) {
          const boundary = Math.max(
            normalized.lastIndexOf('\n', end),
            normalized.lastIndexOf('。', end),
            normalized.lastIndexOf('. ', end)
          )
          if (boundary > cursor + 700) end = boundary + 1
        }
        chunks.push(normalized.slice(cursor, end).trim())
        cursor = end
      }
      const insert = this.db.prepare(
        'INSERT INTO source_chunks(id, source_id, chunk_index, content) VALUES (?, ?, ?, ?)'
      )
      chunks.filter(Boolean).forEach((chunk, index) =>
        insert.run(crypto.randomUUID(), sourceId, index, chunk)
      )
    })
  }

  listSources(limit = 100): Source[] {
    const rows = this.db
      .prepare('SELECT * FROM sources ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Row[]
    return rows.map((row) => this.sourceFromRow(row))
  }

  addInboxItem(input: {
    messageId?: string | null
    url: string
    platform: SourcePlatform
    rawText: string
    receivedAt?: string
  }): { item: InboxItem; inserted: boolean } {
    const existing = this.db
      .prepare('SELECT * FROM inbox_items WHERE url = ? OR (? IS NOT NULL AND message_id = ?) LIMIT 1')
      .get(input.url, input.messageId ?? null, input.messageId ?? null) as Row | undefined
    if (existing) return { item: this.inboxItemFromRow(existing), inserted: false }
    const id = crypto.randomUUID()
    this.db
      .prepare(
        `INSERT INTO inbox_items(id, message_id, url, platform, raw_text, status, received_at)
         VALUES (?, ?, ?, ?, ?, 'waiting', ?)`
      )
      .run(id, input.messageId ?? null, input.url, input.platform, input.rawText, input.receivedAt ?? now())
    return { item: this.getInboxItem(id) as InboxItem, inserted: true }
  }

  listInbox(): InboxItem[] {
    const rows = this.db
      .prepare("SELECT * FROM inbox_items WHERE status = 'waiting' ORDER BY received_at DESC")
      .all() as Row[]
    return rows.map((row) => this.inboxItemFromRow(row))
  }

  getInboxItem(id: string): InboxItem | null {
    const row = this.db.prepare('SELECT * FROM inbox_items WHERE id = ?').get(id) as Row | undefined
    return row ? this.inboxItemFromRow(row) : null
  }

  countInbox(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM inbox_items WHERE status = 'waiting'")
      .get() as Row
    return numberValue(row.count)
  }

  openInboxItem(id: string, sourceId: string): void {
    this.db
      .prepare("UPDATE inbox_items SET status = 'opened', source_id = ?, opened_at = ? WHERE id = ?")
      .run(sourceId, now(), id)
  }

  dismissInboxItem(id: string): void {
    this.db.prepare("UPDATE inbox_items SET status = 'dismissed' WHERE id = ?").run(id)
  }

  private inboxItemFromRow(row: Row): InboxItem {
    return {
      id: stringValue(row.id),
      url: stringValue(row.url),
      platform: stringValue(row.platform) as SourcePlatform,
      rawText: stringValue(row.raw_text),
      status: stringValue(row.status) as InboxItem['status'],
      sourceId: nullableString(row.source_id),
      receivedAt: stringValue(row.received_at),
      openedAt: nullableString(row.opened_at)
    }
  }

  getSource(id: string): Source | null {
    const row = this.db.prepare('SELECT * FROM sources WHERE id = ?').get(id) as Row | undefined
    return row ? this.sourceFromRow(row) : null
  }

  getSourceDetail(id: string): SourceDetail | null {
    const source = this.getSource(id)
    if (!source) return null
    let content = ''
    let html = ''
    try {
      if (source.textPath) content = readFileSync(source.textPath, 'utf8')
    } catch {
      content = ''
    }
    try {
      if (source.archivedHtmlPath) html = readFileSync(source.archivedHtmlPath, 'utf8')
    } catch {
      html = ''
    }
    return {
      ...source,
      content,
      html,
      relatedCards: this.relatedCardsForText(content, this.getSettings().relatedKnowledgeLimit)
    }
  }

  removeSource(id: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM source_fts WHERE source_id = ?').run(id)
      this.db.prepare('DELETE FROM sources WHERE id = ?').run(id)
    })
  }

  listCards(limit = 200): KnowledgeCardSummary[] {
    const rows = this.db
      .prepare(
        `SELECT c.*,
          (SELECT COUNT(*) FROM learning_session_cards lsc WHERE lsc.card_id = c.id) AS learning_count,
          (SELECT COUNT(*) FROM card_sources cs WHERE cs.card_id = c.id) AS source_count,
          (SELECT COUNT(*) FROM card_relations cr WHERE cr.from_card_id = c.id OR cr.to_card_id = c.id) AS relation_count
        FROM knowledge_cards c
        ORDER BY c.updated_at DESC LIMIT ?`
      )
      .all(limit) as Row[]
    return rows.map((row) => this.cardSummaryFromRow(row))
  }

  getCard(id: string): KnowledgeCard | null {
    const row = this.db
      .prepare(
        `SELECT c.*,
          (SELECT COUNT(*) FROM learning_session_cards lsc WHERE lsc.card_id = c.id) AS learning_count,
          (SELECT COUNT(*) FROM card_sources cs WHERE cs.card_id = c.id) AS source_count,
          (SELECT COUNT(*) FROM card_relations cr WHERE cr.from_card_id = c.id OR cr.to_card_id = c.id) AS relation_count,
          (SELECT COUNT(*) FROM card_revisions cr WHERE cr.card_id = c.id) AS revision_count
        FROM knowledge_cards c WHERE c.id = ?`
      )
      .get(id) as Row | undefined
    if (!row) return null
    const sources = this.db
      .prepare(
        `SELECT cs.*, s.title AS source_title, s.url AS source_url, s.platform
        FROM card_sources cs JOIN sources s ON s.id = cs.source_id
        WHERE cs.card_id = ? ORDER BY cs.last_learned_at DESC`
      )
      .all(id) as Row[]
    const relations = this.db
      .prepare(
        `SELECT cr.id, cr.to_card_id AS card_id, c.title, cr.relation_type, cr.weight, 'outgoing' AS direction, n.evidence, n.source_id
        FROM card_relations cr JOIN knowledge_cards c ON c.id = cr.to_card_id
        LEFT JOIN relation_notes n ON n.relation_id = cr.id
        WHERE cr.from_card_id = ?
        UNION ALL
        SELECT cr.id, cr.from_card_id AS card_id, c.title, cr.relation_type, cr.weight, 'incoming' AS direction, n.evidence, n.source_id
        FROM card_relations cr JOIN knowledge_cards c ON c.id = cr.from_card_id
        LEFT JOIN relation_notes n ON n.relation_id = cr.id
        WHERE cr.to_card_id = ?
        ORDER BY weight DESC, title ASC`
      )
      .all(id, id) as Row[]
    return {
      ...this.cardSummaryFromRow(row),
      body: stringValue(row.body),
      createdAt: stringValue(row.created_at),
      revisionCount: numberValue(row.revision_count),
      sources: sources.map((source) => ({
        sourceId: stringValue(source.source_id),
        sourceTitle: stringValue(source.source_title),
        sourceUrl: nullableString(source.source_url),
        platform: stringValue(source.platform) as SourcePlatform,
        quote: nullableString(source.quote),
        prefix: nullableString(source.prefix),
        suffix: nullableString(source.suffix),
        firstLearnedAt: stringValue(source.first_learned_at),
        lastLearnedAt: stringValue(source.last_learned_at),
        mentionCount: numberValue(source.mention_count)
      })),
      relations: relations.map((relation) => ({
        id: stringValue(relation.id),
        cardId: stringValue(relation.card_id),
        title: stringValue(relation.title),
        relationType: stringValue(relation.relation_type),
        evidence: nullableString(relation.evidence) ?? undefined,
        evidenceSourceId: nullableString(relation.source_id) ?? undefined,
        weight: numberValue(relation.weight),
        direction: stringValue(relation.direction) as 'incoming' | 'outgoing'
      }))
    }
  }

  private saveRevision(cardId: string, body: string, timestamp: string, kind: CardVersion['kind'], draft?: KnowledgeCardDraft): void {
    const revisionId = crypto.randomUUID()
    this.db.prepare('INSERT INTO card_revisions(id, card_id, body, created_at) VALUES (?, ?, ?, ?)')
      .run(revisionId, cardId, body, timestamp)
    this.db.prepare('INSERT INTO revision_notes(revision_id, source_id, kind, contribution, quote) VALUES (?, ?, ?, ?, ?)')
      .run(revisionId, draft?.sourceId ?? null, kind, draft ? toKnowledgeMarkdown(draft.body) : null, draft?.anchor?.quote ?? null)
  }

  connectionPath(from: string, to: string): KnowledgePathStep[] {
    const titles = new Map((this.db.prepare('SELECT id, title FROM knowledge_cards').all() as Row[])
      .map(r => [stringValue(r.id), stringValue(r.title)]))
    if (!titles.has(from) || !titles.has(to)) throw new Error('知识卡不存在')
    const edges = this.db.prepare(`SELECT r.from_card_id, r.to_card_id, r.relation_type, n.evidence
      FROM card_relations r LEFT JOIN relation_notes n ON n.relation_id = r.id
      ORDER BY r.weight DESC, r.rowid`).all() as Row[]
    const graph = new Map<string, KnowledgePathStep[]>()
    for (const row of edges) {
      for (const incoming of [false, true]) {
        const start = stringValue(incoming ? row.to_card_id : row.from_card_id)
        const id = stringValue(incoming ? row.from_card_id : row.to_card_id)
        const neighbors = graph.get(start) ?? []
        neighbors.push({ id, title: titles.get(id)!, via: {
          type: stringValue(row.relation_type) as NonNullable<RelationEdit['type']>,
          incoming, evidence: nullableString(row.evidence)
        } })
        graph.set(start, neighbors)
      }
    }
    const queue = [from]
    const visited = new Map<string, { prev: string; step: KnowledgePathStep }>()
    for (let cursor = 0; cursor < queue.length && !visited.has(to); cursor++) {
      const prev = queue[cursor]
      for (const step of graph.get(prev) ?? []) {
        if (step.id === from || visited.has(step.id)) continue
        visited.set(step.id, { prev, step })
        queue.push(step.id)
      }
    }
    const path: KnowledgePathStep[] = []
    let current = to
    while (current !== from) {
      const link = visited.get(current)
      if (!link) return []
      path.push(link.step)
      current = link.prev
    }
    path.push({ id: from, title: titles.get(from)!, via: null })
    return path.reverse()
  }

  cardVersions(id: string): CardVersion[] {
    const rows = this.db.prepare(`SELECT r.id, r.created_at, r.body, n.kind, n.contribution, n.quote, s.id AS source_id, s.title
      FROM card_revisions r LEFT JOIN revision_notes n ON n.revision_id = r.id
      LEFT JOIN sources s ON s.id = n.source_id WHERE r.card_id = ? ORDER BY r.rowid DESC`).all(id) as Row[]
    return rows.map((row): CardVersion => ({
      id: stringValue(row.id), createdAt: stringValue(row.created_at), body: stringValue(row.body),
      kind: (nullableString(row.kind) ?? 'legacy') as CardVersion['kind'], sourceId: nullableString(row.source_id),
      sourceTitle: nullableString(row.title), contribution: nullableString(row.contribution),
      quote: row.source_id ? nullableString(row.quote) : null
    }))
  }

  cardResearch(id: string): CardResearch {
    const card = this.getCard(id)
    if (!card) throw new Error('知识卡不存在')
    const versions = this.cardVersions(id)
    const concepts = (this.db.prepare('SELECT id, title, aliases_json FROM knowledge_cards').all() as Row[])
      .map(row => ({ id: stringValue(row.id), title: stringValue(row.title), aliases: parseJsonArray(row.aliases_json) }))
    return { versions, hints: inferEdges(card, concepts, versions) }
  }

  updateCardKnowledgePath(input: { cardId: string; knowledgePath: string[] }): KnowledgeCard {
    const card = this.getCard(input.cardId)
    if (!card) throw new Error('知识卡不存在')
    const knowledgePath = normalizeKnowledgePath(input.knowledgePath)
    this.db
      .prepare('UPDATE knowledge_cards SET knowledge_path_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(knowledgePath), now(), input.cardId)
    return this.getCard(input.cardId) as KnowledgeCard
  }

  applyKnowledgeCardRefinement(input: KnowledgeCardRefinement): KnowledgeCard {
    const card = this.getCard(input.cardId)
    if (!card) throw new Error('知识卡不存在')
    if (card.revisionCount !== input.baseRevision) throw new Error('知识卡正文已更新，请重新生成深化草稿')
    const body = toKnowledgeMarkdown(input.body).trim()
    if (!body) throw new Error('深化草稿没有知识正文')
    if (body === card.body.trim()) throw new Error('草稿与现有正文相同，已保留当前版本')
    const timestamp = now()
    const existingByTitle = new Map(
      this.listCards(1000)
        .filter((candidate) => candidate.id !== input.cardId)
        .map((candidate) => [candidate.title.trim().toLocaleLowerCase(), candidate] as const)
    )

    this.transaction(() => {
      this.db
        .prepare('UPDATE knowledge_cards SET body = ?, updated_at = ? WHERE id = ?')
        .run(body, timestamp, input.cardId)
      this.saveRevision(input.cardId, body, timestamp, 'refine')
      this.db.prepare('DELETE FROM card_fts WHERE card_id = ?').run(input.cardId)
      this.db
        .prepare('INSERT INTO card_fts(card_id, title, aliases, body) VALUES (?, ?, ?, ?)')
        .run(input.cardId, card.title, card.aliases.join(' '), body)

      for (const relationTitle of input.relationTitles) {
        const related = existingByTitle.get(relationTitle.trim().toLocaleLowerCase())
        if (!related) continue
        this.linkIfUnrelated(input.cardId, related.id, 0.7, timestamp)
      }
    })
    return this.getCard(input.cardId) as KnowledgeCard
  }

  getRelevantCards(query: string, limit = 6): KnowledgeCard[] {
    const search = ftsQuery(query)
    if (!search) return []
    const rows = this.db
      .prepare(
        `SELECT card_id FROM card_fts WHERE card_fts MATCH ?
         ORDER BY bm25(card_fts, 0.0, 8.0, 4.0, 1.0) LIMIT ?`
      )
      .all(search, limit) as Row[]
    return rows
      .map((row) => this.getCard(stringValue(row.card_id)))
      .filter((card): card is KnowledgeCard => Boolean(card))
  }

  getRelevantSourceChunks(sourceId: string, query: string, limit = 5): string[] {
    const tokens = query
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}_+-]+/u)
      .filter((token) => token.length > 1)
    const chunks = this.db
      .prepare('SELECT content FROM source_chunks WHERE source_id = ? ORDER BY chunk_index')
      .all(sourceId) as Row[]
    if (chunks.length <= limit || tokens.length === 0) {
      return chunks.slice(0, limit).map((row) => stringValue(row.content))
    }
    return chunks
      .map((row) => {
        const content = stringValue(row.content)
        const lower = content.toLocaleLowerCase()
        const score = tokens.reduce((sum, token) => sum + (lower.includes(token) ? 1 : 0), 0)
        return { content, score }
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((row) => row.content)
  }

  private relatedCardsForText(text: string, limit: number): KnowledgeCardSummary[] {
    if (!text) return []
    const lower = text.toLocaleLowerCase()
    return this.listCards(500)
      .map((card) => ({
        card,
        score: [card.title, ...card.aliases].reduce(
          (score, term) => score + (term && lower.includes(term.toLocaleLowerCase()) ? 1 : 0),
          0
        )
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || b.card.learningCount - a.card.learningCount)
      .slice(0, limit)
      .map((entry) => entry.card)
  }

  suggestExistingCard(title: string, _aliases: string[]): KnowledgeCardSummary | null {
    if (!title.trim()) return null
    const cards = this.listCards(1000)
    return cards.find((card) =>
      [card.title, ...card.aliases].some(
        (term) => knowledgeIdentityMatches(title, term)
      )
    )
      ?? null
  }

  confirmCards({ sourceId, changes, completeWith }: CardBatch): KnowledgeCard[] {
    return this.transaction(() => {
      if (!this.getSource(sourceId)) throw new Error('未找到原始资料')
      const saved = changes.map(change => {
        if (change.draft.sourceId !== sourceId) throw new Error('候选卡的来源已变化，请重新整理')
        return this.saveCardDraft(change)
      })
      if (completeWith) this.completeLearning(sourceId, [...completeWith, ...saved.map(card => card.id)])
      return saved
    })
  }

  saveCardDraft(input: {
    decision: 'create' | 'supplement'
    cardId?: string
    draft: KnowledgeCardDraft
  }): KnowledgeCard {
    const timestamp = now()
    let cardId = input.cardId
    let aliasesForIndex: string[] = []
    let titleForIndex = input.draft.title.trim()
    let bodyForIndex = toKnowledgeMarkdown(input.draft.body)
    if (!titleForIndex || !bodyForIndex.trim()) throw new Error('知识卡需要名称和正文')
    const draftAliases = [...new Set(input.draft.aliases
      .map((alias) => alias.replace(/\s+/g, ' ').trim())
      .filter((alias) => alias.length >= 2 && alias.toLocaleLowerCase() !== input.draft.title.trim().toLocaleLowerCase()))]
      .slice(0, 8)
    const relatedCardsByTitle = new Map(
      this.listCards(1000).map((card) => [card.title.trim().toLocaleLowerCase(), card] as const)
    )
    this.transaction(() => {
      if (input.decision === 'supplement') {
        if (!cardId) throw new Error('补充知识卡时缺少卡片 ID')
        const existing = this.getCard(cardId)
        if (!existing) throw new Error('要补充的知识卡不存在')
        titleForIndex = existing.title
        bodyForIndex = mergeKnowledgeMarkdown(existing.body, input.draft.body)
        aliasesForIndex = [...new Set([...existing.aliases, ...draftAliases])].slice(0, 8)
        const knowledgePath = existing.knowledgePath.length > 0
          ? existing.knowledgePath
          : inferKnowledgePath(input.draft.title, input.draft.body)
        this.db
          .prepare(
            'UPDATE knowledge_cards SET title = ?, aliases_json = ?, knowledge_path_json = ?, body = ?, updated_at = ? WHERE id = ?'
          )
          .run(
            titleForIndex,
            JSON.stringify(aliasesForIndex),
            JSON.stringify(knowledgePath),
            bodyForIndex,
            timestamp,
            cardId
          )
      } else {
        cardId = crypto.randomUUID()
        aliasesForIndex = draftAliases
        this.db
          .prepare(
            `INSERT INTO knowledge_cards(
              id, title, aliases_json, knowledge_path_json, body, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            cardId,
            titleForIndex,
            JSON.stringify(aliasesForIndex),
            JSON.stringify(inferKnowledgePath(input.draft.title, input.draft.body)),
            bodyForIndex,
            timestamp,
            timestamp
          )
      }

      this.saveRevision(cardId as string, bodyForIndex, timestamp, input.decision, input.draft)
      this.db.prepare('DELETE FROM card_fts WHERE card_id = ?').run(cardId as string)
      this.db
        .prepare('INSERT INTO card_fts(card_id, title, aliases, body) VALUES (?, ?, ?, ?)')
        .run(
          cardId as string,
          titleForIndex,
          aliasesForIndex.join(' '),
          bodyForIndex
        )

      const existingSource = this.db
        .prepare('SELECT id FROM card_sources WHERE card_id = ? AND source_id = ?')
        .get(cardId as string, input.draft.sourceId) as Row | undefined
      if (existingSource) {
        this.db
          .prepare(
            `UPDATE card_sources SET quote = COALESCE(?, quote), prefix = COALESCE(?, prefix),
             suffix = COALESCE(?, suffix), last_learned_at = ?, mention_count = mention_count + 1
             WHERE id = ?`
          )
          .run(
            input.draft.anchor?.quote ?? null,
            input.draft.anchor?.prefix ?? null,
            input.draft.anchor?.suffix ?? null,
            timestamp,
            existingSource.id
          )
      } else {
        this.db
          .prepare(
            `INSERT INTO card_sources(
              id, card_id, source_id, quote, prefix, suffix, first_learned_at, last_learned_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            crypto.randomUUID(),
            cardId as string,
            input.draft.sourceId,
            input.draft.anchor?.quote ?? null,
            input.draft.anchor?.prefix ?? null,
            input.draft.anchor?.suffix ?? null,
            timestamp,
            timestamp
          )
      }

      for (const relationTitle of input.draft.relationTitles) {
        const related = relatedCardsByTitle.get(relationTitle.trim().toLocaleLowerCase())
        if (!related || related.id === cardId) continue
        this.linkIfUnrelated(cardId as string, related.id, 0.6, timestamp)
      }
    })
    return this.getCard(cardId as string) as KnowledgeCard
  }

  private linkIfUnrelated(from: string, to: string, weight: number, timestamp: string): void {
    if (from === to) return
    // A draft cannot weaken, reverse or duplicate an existing typed relationship.
    this.db.prepare(`INSERT INTO card_relations
      (id, from_card_id, to_card_id, relation_type, weight, created_at)
      SELECT ?, ?, ?, 'related', ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM card_relations WHERE
          (from_card_id = ? AND to_card_id = ?) OR (from_card_id = ? AND to_card_id = ?)
      )`).run(crypto.randomUUID(), from, to, weight, timestamp, from, to, to, from)
  }

  editRelation({ cardId, otherId, type, sourceId, evidence, expectedEdgeId }: RelationEdit): KnowledgeCard {
    if (cardId === otherId || !this.getCard(cardId) || !this.getCard(otherId)) throw new Error('请选择另一张知识卡')
    if (type !== null && !Object.hasOwn(relationNames, type)) throw new Error('未知关系类型')
    this.transaction(() => {
      // One explicit edge per pair; the editor states which end is the subject.
      if (expectedEdgeId !== undefined) {
        const edge = this.db.prepare(`SELECT id FROM card_relations WHERE
          (from_card_id = ? AND to_card_id = ?) OR (from_card_id = ? AND to_card_id = ?)`)
          .get(cardId, otherId, otherId, cardId) as Row | undefined
        if ((edge?.id ?? null) !== expectedEdgeId) throw new Error('关联已变化，请重新查看线索')
      }
      this.db.prepare(`DELETE FROM card_relations WHERE
        (from_card_id = ? AND to_card_id = ?) OR (from_card_id = ? AND to_card_id = ?)`)
        .run(cardId, otherId, otherId, cardId)
      if (!type) return
      const edgeId = crypto.randomUUID()
      this.db.prepare(`INSERT INTO card_relations
        (id, from_card_id, to_card_id, relation_type, weight, created_at) VALUES (?, ?, ?, ?, 1, ?)`)
        .run(edgeId, cardId, otherId, type, now())
      if (evidence?.trim()) this.db.prepare('INSERT INTO relation_notes(relation_id, source_id, evidence) VALUES (?, ?, ?)')
        .run(edgeId, sourceId ?? null, evidence.trim().slice(0, 500))
    })
    return this.getCard(cardId) as KnowledgeCard
  }

  completeLearning(sourceId: string, cardIds: string[], learnedAt = new Date()): void {
    const timestamp = learnedAt.toISOString()
    this.transaction(() => {
      const sessionId = crypto.randomUUID()
      this.db
        .prepare(
          'INSERT INTO learning_sessions(id, source_id, started_at, completed_at) VALUES (?, ?, ?, ?)'
        )
        .run(sessionId, sourceId, timestamp, timestamp)
      const insertLearning = this.db.prepare(
        'INSERT INTO learning_session_cards(session_id, card_id, learned_at) VALUES (?, ?, ?)'
      )
      const insertSource = this.db.prepare(
        `INSERT OR IGNORE INTO card_sources(
          id, card_id, source_id, first_learned_at, last_learned_at
        ) VALUES (?, ?, ?, ?, ?)`
      )
      for (const cardId of [...new Set(cardIds)]) {
        insertLearning.run(sessionId, cardId, timestamp)
        insertSource.run(crypto.randomUUID(), cardId, sourceId, timestamp, timestamp)
        this.db
          .prepare(
            `UPDATE knowledge_cards SET
              next_review_at = COALESCE(next_review_at, ?), updated_at = ? WHERE id = ?`
          )
          .run(addDays(learnedAt, 1), timestamp, cardId)
      }
    })
  }

  search(query: string, limit = 30): SearchResult[] {
    const match = ftsQuery(query)
    if (!match) return []
    const cardRows = this.db
      .prepare(
        `SELECT card_id AS id, title,
          snippet(card_fts, 3, '‹', '›', '…', 22) AS excerpt,
          bm25(card_fts, 0.0, 8.0, 4.0, 1.0) AS rank
         FROM card_fts WHERE card_fts MATCH ? ORDER BY rank LIMIT ?`
      )
      .all(match, limit) as Row[]
    const sourceRows = this.db
      .prepare(
        `SELECT source_id AS id, title,
          snippet(source_fts, 2, '‹', '›', '…', 22) AS excerpt,
          bm25(source_fts, 0.0, 6.0, 1.0) AS rank
         FROM source_fts WHERE source_fts MATCH ? ORDER BY rank LIMIT ?`
      )
      .all(match, limit) as Row[]
    const results: SearchResult[] = [
      ...cardRows.map((row) => ({
        entityType: 'card' as const,
        id: stringValue(row.id),
        title: stringValue(row.title),
        excerpt: stringValue(row.excerpt),
        score: -numberValue(row.rank),
        metadata: '知识卡'
      })),
      ...sourceRows.map((row) => ({
        entityType: 'source' as const,
        id: stringValue(row.id),
        title: stringValue(row.title),
        excerpt: stringValue(row.excerpt),
        score: -numberValue(row.rank),
        metadata: '信息源'
      }))
    ]
    // unicode61 treats a whole Chinese sentence as a token. Supplement prefix
    // hits with literal matches inside sentences and in saved translations.
    const needle = query.trim()
    if (/\p{Script=Han}/u.test(needle)) {
      const extra = this.db.prepare(`
        WITH hits AS (
          SELECT 'card' kind, card_id id, title, title || ' ' || aliases || ' ' || body text FROM card_fts
          UNION ALL SELECT 'source', source_id, title, title || ' ' || content FROM source_fts
          UNION ALL SELECT 'translation', b.source_id, s.title, b.chinese FROM paper_blocks b
            JOIN sources s ON b.source_id = s.id WHERE b.status = 'ready'
        )
        SELECT kind, id, title, substr(text, max(1, instr(text, ?) - 28), 100) excerpt
        FROM hits WHERE instr(text, ?) > 0 GROUP BY kind, id LIMIT ?
      `).all(needle, needle, limit) as Row[]
      for (const row of extra) {
        const entityType = row.kind === 'card' ? 'card' : 'source'
        if (results.some((item) => item.entityType === entityType && item.id === row.id)) continue
        results.push({
          entityType, id: stringValue(row.id), title: stringValue(row.title), excerpt: stringValue(row.excerpt),
          score: stringValue(row.title).includes(needle) ? 1 : 0,
          metadata: row.kind === 'translation' ? '论文译文' : entityType === 'card' ? '知识卡' : '信息源'
        })
      }
    }
    return results.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  private dueRows(limit: number): Row[] {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const tomorrow = new Date(today)
    tomorrow.setDate(today.getDate() + 1)
    const count = this.db.prepare('SELECT COUNT(*) AS total FROM reviews WHERE reviewed_at >= ? AND reviewed_at < ?')
      .get(today.toISOString(), tomorrow.toISOString()) as Row
    const remaining = Math.max(0, this.getSettings().reviewDailyTarget - numberValue(count.total))
    if (!remaining) return []
    return this.db
      .prepare(
        `SELECT id, interval_days FROM knowledge_cards
         WHERE next_review_at IS NOT NULL AND next_review_at < ?
         ORDER BY next_review_at ASC, id LIMIT ?`
      )
      .all(tomorrow.toISOString(), Math.min(remaining, Math.max(0, Math.trunc(limit)))) as Row[]
  }

  getReviewQueue(limit = 3): ReviewItem[] {
    const last = this.db.prepare(`SELECT question, answer, rating, reviewed_at FROM reviews
      WHERE card_id = ? ORDER BY reviewed_at DESC, rowid DESC LIMIT 1`)
    return this.dueRows(limit).flatMap((row): ReviewItem[] => {
      const card = this.getCard(stringValue(row.id))
      if (!card) return []
      const previous = last.get(card.id) as Row | undefined
      return [{
        card,
        intervals: intervalsFor(numberValue(row.interval_days)),
        previous: previous && {
          question: stringValue(previous.question), answer: stringValue(previous.answer),
          rating: stringValue(previous.rating) as ReviewRating, reviewedAt: stringValue(previous.reviewed_at)
        },
        question: reviewPrompt(card, previous && {
          question: stringValue(previous.question), remembered: previous.rating === 'remembered'
        }),
        dueAt: card.nextReviewAt ?? now()
      }]
    })
  }

  submitReview(input: {
    cardId: string
    dueAt: string
    rating: ReviewRating
    answer: string
    question: string
  }): ReviewItem | null {
    const card = this.getCard(input.cardId)
    if (!card) throw new Error('知识卡不存在')
    if (!['forgot', 'fuzzy', 'remembered'].includes(input.rating)) throw new Error('无效复习评分')
    const row = this.dueRows(this.getSettings().reviewDailyTarget).find((item) => item.id === card.id)
    if (!card.nextReviewAt || card.nextReviewAt !== input.dueAt || !row) {
      throw new Error('复习队列已更新，请刷新后继续')
    }
    const interval = intervalsFor(numberValue(row.interval_days))[input.rating]
    const reviewedAt = now()
    const nextReviewAt = addDays(new Date(reviewedAt), interval)
    this.transaction(() => {
      this.db
        .prepare(
          `UPDATE knowledge_cards SET interval_days = ?, last_review_at = ?, next_review_at = ?,
           updated_at = ? WHERE id = ?`
        )
        .run(interval, reviewedAt, nextReviewAt, reviewedAt, input.cardId)
      this.db
        .prepare(
          `INSERT INTO reviews(
            id, card_id, rating, question, answer, reviewed_at, next_review_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          crypto.randomUUID(),
          input.cardId,
          input.rating,
          input.question,
          input.answer,
          reviewedAt,
          nextReviewAt
        )
    })
    return {
      card: this.getCard(input.cardId) as KnowledgeCard,
      question: input.question,
      intervals: intervalsFor(interval),
      dueAt: nextReviewAt
    }
  }

  recordReading(sourceId: string): void {
    this.db.prepare(`INSERT INTO reading_recency(source_id, opened_at) SELECT id, ? FROM sources WHERE id = ?
      ON CONFLICT(source_id) DO UPDATE SET opened_at = excluded.opened_at`).run(now(), sourceId)
  }

  private studySteps(): StudyStep[] {
    const steps: StudyStep[] = []
    const add = (row: Row, kind: StudyStep['kind'], reason: string) => {
      const cardId = stringValue(row.id)
      if (!steps.some(item => item.cardId === cardId)) steps.push({ cardId, title: stringValue(row.title), kind, reason })
    }
    const since = addDays(new Date(), -30)
    const weak = this.db.prepare(`SELECT c.id, c.title, r.rating FROM reviews r JOIN knowledge_cards c ON r.card_id = c.id
      WHERE r.reviewed_at >= ? AND r.rating IN ('forgot','fuzzy') AND r.rowid = (
        SELECT rowid FROM reviews WHERE card_id = r.card_id ORDER BY reviewed_at DESC, rowid DESC LIMIT 1)
      ORDER BY (r.rating = 'forgot') DESC, r.reviewed_at DESC LIMIT 1`).get(since) as Row | undefined
    if (weak) add(weak, '巩固', weak.rating === 'forgot' ? '上次选了「忘记了」，试着复述它解决的问题。' : '上次选了「有些模糊」，找一个具体例子解释它。')

    const recent = this.db.prepare(`WITH activity AS (
        SELECT source_id, opened_at AS t FROM reading_recency WHERE opened_at >= ?
        UNION ALL SELECT source_id, completed_at FROM learning_sessions WHERE completed_at >= ?
      ) SELECT c.id, c.title, s.title AS origin FROM activity a
      JOIN sources s ON a.source_id = s.id JOIN card_sources cs ON cs.source_id = s.id
      JOIN knowledge_cards c ON cs.card_id = c.id
      WHERE s.status = 'ready'
      ORDER BY a.t DESC, (c.next_review_at IS NOT NULL) DESC, cs.last_learned_at DESC LIMIT 1`).get(since, since) as Row | undefined
    const adjacent = this.db.prepare(`SELECT c.id, c.title, e.relation_type, e.from_card_id FROM card_relations e
      JOIN knowledge_cards c ON c.id = CASE WHEN e.from_card_id = ? THEN e.to_card_id ELSE e.from_card_id END
      WHERE (e.from_card_id = ? OR e.to_card_id = ?) AND e.relation_type IN ('depends_on','compares','uses','evolves_from')
      ORDER BY CASE WHEN e.relation_type = 'depends_on' AND e.from_card_id = ? THEN 0
        WHEN e.relation_type = 'evolves_from' THEN 1 WHEN e.relation_type = 'compares' THEN 2 ELSE 3 END,
        (c.next_review_at IS NULL) DESC, c.title`)
    for (const root of [weak, recent]) {
      if (!root) continue
      const title = '「' + stringValue(root.title) + '」'
      if (root === recent) add(root, '近期阅读', '来自《' + stringValue(root.origin) + '》')
      for (const row of adjacent.all(root.id, root.id, root.id, root.id) as Row[]) {
        if (steps.length >= 3) break
        const outgoing = row.from_card_id === root.id
        if (row.relation_type === 'depends_on' && outgoing) add(row, '前置', title + '依赖它，先回顾这个基础。')
        else if (row.relation_type === 'compares') add(row, '对照', '与' + title + '相比，适用条件有什么不同？')
        else if (row.relation_type === 'evolves_from') add(row, '延伸', outgoing ? title + '由它演进而来，改了哪一步？' : '它从' + title + '演进而来，改了哪一步？')
        else if (row.relation_type === 'uses') add(row, '延伸', outgoing ? title + '如何使用它？' : '它如何使用' + title + '？')
        else continue
        break
      }
    }
    if (steps.length < 3) {
      const interests = this.db.prepare(`WITH active AS (
        SELECT source_id FROM reading_recency WHERE opened_at >= ?
        UNION SELECT source_id FROM learning_sessions WHERE completed_at >= ?
      ), topics AS (
        SELECT c.knowledge_path_json AS path, count(DISTINCT a.source_id) AS reads
        FROM active a JOIN sources s ON s.id = a.source_id AND s.status = 'ready'
        JOIN card_sources cs ON cs.source_id = a.source_id JOIN knowledge_cards c ON c.id = cs.card_id
        GROUP BY c.knowledge_path_json HAVING count(DISTINCT a.source_id) >= 2
      ) SELECT c.id, c.title, t.path, t.reads FROM topics t JOIN knowledge_cards c ON c.knowledge_path_json = t.path
      WHERE c.next_review_at IS NULL AND NOT EXISTS (SELECT 1 FROM learning_session_cards l WHERE l.card_id = c.id)
      ORDER BY t.reads DESC, c.updated_at DESC, c.title LIMIT 30`).all(since, since) as Row[]
      for (const row of interests) {
        const path = parseJsonArray(row.path)
        if (path.length < 3 || steps.some(step => step.cardId === row.id)) continue
        add(row, '研究方向', '近 30 天有 ' + row.reads + ' 份资料涉及「' + path[2] + '」，这张卡还没学过。')
        break
      }
    }
    return steps.length === 1 && steps[0].kind === '近期阅读' ? [] : steps.slice(0, 3)
  }

  getDashboard(): DashboardData {
    const statsRow = this.db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM sources) AS source_count,
          (SELECT COUNT(*) FROM knowledge_cards) AS card_count,
          (SELECT COUNT(*) FROM learning_session_cards) AS learning_count`
      )
      .get() as Row
    const target = this.getSettings().reviewDailyTarget
    return {
      studySteps: this.studySteps(),
      recentSources: this.listSources(8),
      recentCards: this.listCards(8),
      dueReviews: this.getReviewQueue(target).map((item) => item.card),
      inboxCount: this.countInbox(),
      stats: {
        sourceCount: numberValue(statsRow.source_count),
        cardCount: numberValue(statsRow.card_count),
        learningCount: numberValue(statsRow.learning_count)
      }
    }
  }

  getSettings(): AiSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Row[]
    const settings = Object.fromEntries(rows.map((row) => [stringValue(row.key), stringValue(row.value)]))
    return {
      uiScale: Math.max(0.9, Math.min(Number(settings.ui_scale || 1), 1.4)),
      provider: settings.ai_provider === 'api' ? 'api' : 'codex',
      codexModel: settings.codex_model || DEFAULT_CODEX_MODEL,
      codexReasoningEffort: ['low', 'medium', 'high', 'xhigh'].includes(settings.codex_reasoning_effort)
        ? settings.codex_reasoning_effort as AiSettings['codexReasoningEffort']
        : 'medium',
      codexSpeed: settings.codex_speed === 'fast' ? 'fast' : 'standard',
      baseUrl: settings.ai_base_url || 'https://api.deepseek.com',
      model: settings.ai_model || 'deepseek-v4-flash',
      hasApiKey: false,
      reviewDailyTarget: Number(settings.review_daily_target || 3),
      relatedKnowledgeLimit: Number(settings.related_knowledge_limit || 3)
    }
  }

  saveUiScale(value: number): number {
    const normalized = Math.round(Math.max(0.9, Math.min(Number(value) || 1, 1.4)) * 10) / 10
    this.db.prepare(
      'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run('ui_scale', String(normalized))
    return normalized
  }

  saveSettings(input: Pick<AiSettings,
    'provider' | 'codexModel' | 'codexReasoningEffort' | 'codexSpeed' |
    'baseUrl' | 'model' | 'reviewDailyTarget' | 'relatedKnowledgeLimit'
  >): AiSettings {
    const upsert = this.db.prepare(
      'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    this.transaction(() => {
      upsert.run('ai_provider', input.provider)
      upsert.run('codex_model', input.codexModel)
      upsert.run('codex_reasoning_effort', input.codexReasoningEffort)
      upsert.run('codex_speed', input.codexSpeed)
      upsert.run('ai_base_url', input.baseUrl)
      upsert.run('ai_model', input.model)
      upsert.run('review_daily_target', String(Math.max(1, Math.min(Math.trunc(input.reviewDailyTarget) || 1, 30))))
      upsert.run('related_knowledge_limit', String(Math.max(1, Math.min(input.relatedKnowledgeLimit, 12))))
    })
    return this.getSettings()
  }

  vacuumInto(path: string): void {
    const escaped = path.replaceAll("'", "''")
    this.db.exec(`VACUUM INTO '${escaped}'`)
  }
}
