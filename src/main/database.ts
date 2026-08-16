import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  AiSettings,
  DashboardData,
  InboxItem,
  KnowledgeCard,
  KnowledgeCardDraft,
  KnowledgeCardSummary,
  PaperLayoutPage,
  PaperReadingBlock,
  PaperReadingData,
  PaperSearchResult,
  PaperTranslationStatus,
  ReviewItem,
  ReviewRating,
  SearchResult,
  Source,
  SourceAnalysisStatus,
  SourceDetail,
  SourceKnowledgeDrafts,
  SourcePlatform
} from '../shared/types'
import { toKnowledgeMarkdown } from '../shared/knowledge-body'

type SqlValue = string | number | bigint | null | Uint8Array
type Row = Record<string, SqlValue>

const now = (): string => new Date().toISOString()

const addDays = (date: Date, days: number): string => {
  const next = new Date(date)
  next.setUTCDate(next.getUTCDate() + days)
  return next.toISOString()
}

const stringValue = (value: SqlValue | undefined): string => String(value ?? '')
const nullableString = (value: SqlValue | undefined): string | null =>
  value === null || value === undefined || value === '' ? null : String(value)
const numberValue = (value: SqlValue | undefined): number => Number(value ?? 0)

const parseJsonArray = (value: SqlValue | undefined): string[] => {
  try {
    const parsed = JSON.parse(String(value ?? '[]'))
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : []
  } catch {
    return []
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
        provider TEXT NOT NULL CHECK (provider IN ('openalex', 'arxiv')),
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
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paper_blocks (
        source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
        block_index INTEGER NOT NULL,
        page_number INTEGER NOT NULL,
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
      CREATE INDEX IF NOT EXISTS idx_card_sources_card ON card_sources(card_id);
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

    const defaults: Record<string, string> = {
      ai_base_url: process.env.ZHIJI_AI_BASE_URL || 'https://api.deepseek.com',
      ai_model: process.env.ZHIJI_AI_MODEL || 'deepseek-v4-flash',
      review_daily_target: '3'
    }
    const insert = this.db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)')
    for (const [key, value] of Object.entries(defaults)) insert.run(key, value)
  }

  private transaction<T>(work: () => T): T {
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
      learningCount: numberValue(row.learning_count),
      sourceCount: numberValue(row.source_count),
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

  savePaper(input: {
    sourceId: string
    paper: PaperSearchResult
    pages?: PaperLayoutPage[]
    blocks: Array<{
      pageNumber: number
      english: string
      x?: number
      y?: number
      width?: number
      height?: number
      fontSize?: number
      lineHeight?: number
      backgroundColor?: string
      textColor?: string
    }>
  }): PaperReadingData {
    const timestamp = now()
    this.transaction(() => {
      this.db.prepare(
        `INSERT INTO paper_metadata(
          source_id, provider, provider_id, authors_json, year, venue, abstract, landing_url,
          pdf_url, doi, arxiv_id, citation_count, translation_status, translation_error,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', NULL, ?, ?)`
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
        timestamp,
        timestamp
      )
      const insertBlock = this.db.prepare(
        `INSERT INTO paper_blocks(
          source_id, block_index, page_number, english, chinese, status, error, updated_at,
          x, y, width, height, font_size, line_height, background_color, text_color
        ) VALUES (?, ?, ?, ?, NULL, 'idle', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      input.blocks.forEach((block, index) => {
        insertBlock.run(
          input.sourceId, index, block.pageNumber, block.english, timestamp,
          block.x ?? 0, block.y ?? 0, block.width ?? 0, block.height ?? 0,
          block.fontSize ?? 9.5, block.lineHeight ?? 11.4,
          block.backgroundColor ?? '#ffffff', block.textColor ?? '#171a18'
        )
      })
      const insertPage = this.db.prepare(
        'INSERT INTO paper_pages(source_id, page_number, width, height, image_asset) VALUES (?, ?, ?, ?, ?)'
      )
      for (const page of input.pages ?? []) {
        insertPage.run(input.sourceId, page.pageNumber, page.width, page.height, page.imageAsset)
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
        imageAsset: stringValue(page.image_asset)
      })),
      blocks: blocks.map((block): PaperReadingBlock => ({
        index: numberValue(block.block_index),
        pageNumber: numberValue(block.page_number),
        english: stringValue(block.english),
        chinese: nullableString(block.chinese),
        x: numberValue(block.x),
        y: numberValue(block.y),
        width: numberValue(block.width),
        height: numberValue(block.height),
        fontSize: numberValue(block.font_size),
        lineHeight: numberValue(block.line_height),
        backgroundColor: stringValue(block.background_color) || '#ffffff',
        textColor: stringValue(block.text_color) || '#171a18',
        status: stringValue(block.status) as PaperReadingBlock['status'],
        error: nullableString(block.error)
      }))
    }
  }

  hasPaperLayout(sourceId: string): boolean {
    const row = this.db.prepare(
      'SELECT COUNT(*) AS count FROM paper_pages WHERE source_id = ?'
    ).get(sourceId) as Row | undefined
    return numberValue(row?.count) > 0
  }

  replacePaperLayout(input: {
    sourceId: string
    pages: PaperLayoutPage[]
    blocks: Array<Omit<PaperReadingBlock, 'index' | 'chinese' | 'status' | 'error'>>
  }): PaperReadingData {
    const timestamp = now()
    this.transaction(() => {
      this.db.prepare('DELETE FROM paper_pages WHERE source_id = ?').run(input.sourceId)
      this.db.prepare('DELETE FROM paper_blocks WHERE source_id = ?').run(input.sourceId)
      const insertPage = this.db.prepare(
        'INSERT INTO paper_pages(source_id, page_number, width, height, image_asset) VALUES (?, ?, ?, ?, ?)'
      )
      for (const page of input.pages) {
        insertPage.run(input.sourceId, page.pageNumber, page.width, page.height, page.imageAsset)
      }
      const insertBlock = this.db.prepare(
        `INSERT INTO paper_blocks(
          source_id, block_index, page_number, english, chinese, status, error, updated_at,
          x, y, width, height, font_size, line_height, background_color, text_color
        ) VALUES (?, ?, ?, ?, NULL, 'idle', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      input.blocks.forEach((block, index) => {
        insertBlock.run(
          input.sourceId, index, block.pageNumber, block.english, timestamp,
          block.x, block.y, block.width, block.height, block.fontSize, block.lineHeight,
          block.backgroundColor, block.textColor
        )
      })
      this.db.prepare(
        `UPDATE paper_metadata
         SET translation_status = 'idle', translation_error = NULL, updated_at = ?
         WHERE source_id = ?`
      ).run(timestamp, input.sourceId)
    })
    return this.getPaperReading(input.sourceId) as PaperReadingData
  }

  listPapersNeedingTranslation(): string[] {
    const rows = this.db.prepare(
      "SELECT source_id FROM paper_metadata WHERE translation_status IN ('idle', 'waiting-ai', 'translating') ORDER BY updated_at"
    ).all() as Row[]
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
      input.chinese === undefined ? nullableString(current.chinese) : input.chinese,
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
          (SELECT COUNT(*) FROM card_sources cs WHERE cs.card_id = c.id) AS source_count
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
        `SELECT cr.id, cr.to_card_id AS card_id, c.title, cr.relation_type, cr.weight
        FROM card_relations cr JOIN knowledge_cards c ON c.id = cr.to_card_id
        WHERE cr.from_card_id = ?
        UNION ALL
        SELECT cr.id, cr.from_card_id AS card_id, c.title, cr.relation_type, cr.weight
        FROM card_relations cr JOIN knowledge_cards c ON c.id = cr.from_card_id
        WHERE cr.to_card_id = ?
        ORDER BY weight DESC`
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
        weight: numberValue(relation.weight)
      }))
    }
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

  suggestExistingCard(title: string, aliases: string[]): KnowledgeCardSummary | null {
    const exactTerms = [title, ...aliases].map((term) => term.trim().toLocaleLowerCase()).filter(Boolean)
    const cards = this.listCards(1000)
    const exact = cards.find((card) =>
      [card.title, ...card.aliases].some((term) => exactTerms.includes(term.toLocaleLowerCase()))
    )
    if (exact) return exact
    return this.getRelevantCards([title, ...aliases].join(' '), 1)[0] ?? null
  }

  saveCardDraft(input: {
    decision: 'create' | 'supplement'
    cardId?: string
    draft: KnowledgeCardDraft
  }): KnowledgeCard {
    const timestamp = now()
    let cardId = input.cardId
    let aliasesForIndex: string[] = []
    const relatedCardsByTitle = new Map(
      this.listCards(1000).map((card) => [card.title.trim().toLocaleLowerCase(), card] as const)
    )
    this.transaction(() => {
      if (input.decision === 'supplement') {
        if (!cardId) throw new Error('补充知识卡时缺少卡片 ID')
        const existing = this.getCard(cardId)
        if (!existing) throw new Error('要补充的知识卡不存在')
        aliasesForIndex = existing.aliases
        this.db
          .prepare(
            'UPDATE knowledge_cards SET title = ?, body = ?, updated_at = ? WHERE id = ?'
          )
          .run(
            input.draft.title,
            input.draft.body,
            timestamp,
            cardId
          )
      } else {
        cardId = crypto.randomUUID()
        this.db
          .prepare(
            `INSERT INTO knowledge_cards(
              id, title, aliases_json, body, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(
            cardId,
            input.draft.title,
            '[]',
            input.draft.body,
            timestamp,
            timestamp
          )
      }

      this.db
        .prepare('INSERT INTO card_revisions(id, card_id, body, created_at) VALUES (?, ?, ?, ?)')
        .run(crypto.randomUUID(), cardId as string, input.draft.body, timestamp)
      this.db.prepare('DELETE FROM card_fts WHERE card_id = ?').run(cardId as string)
      this.db
        .prepare('INSERT INTO card_fts(card_id, title, aliases, body) VALUES (?, ?, ?, ?)')
        .run(
          cardId as string,
          input.draft.title,
          aliasesForIndex.join(' '),
          input.draft.body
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
        this.db
          .prepare(
            `INSERT OR IGNORE INTO card_relations(
              id, from_card_id, to_card_id, relation_type, weight, created_at
            ) VALUES (?, ?, ?, 'related', 0.6, ?)`
          )
          .run(crypto.randomUUID(), cardId as string, related.id, timestamp)
      }
    })
    return this.getCard(cardId as string) as KnowledgeCard
  }

  completeLearning(sourceId: string, cardIds: string[]): void {
    const timestamp = now()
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
          .run(addDays(new Date(), 1), timestamp, cardId)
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
    return results.sort((a, b) => b.score - a.score).slice(0, limit)
  }

  getReviewQueue(limit = 3): ReviewItem[] {
    const rows = this.db
      .prepare(
        `SELECT id FROM knowledge_cards
         WHERE next_review_at IS NOT NULL AND next_review_at <= ?
         ORDER BY next_review_at ASC LIMIT ?`
      )
      .all(now(), limit) as Row[]
    return rows
      .map((row) => this.getCard(stringValue(row.id)))
      .filter((card): card is KnowledgeCard => Boolean(card))
      .map((card) => ({
        card,
        question: `请先不看答案，说明「${card.title}」是什么，以及它为什么重要。`,
        dueAt: card.nextReviewAt ?? now()
      }))
  }

  submitReview(input: {
    cardId: string
    rating: ReviewRating
    answer: string
    question: string
  }): ReviewItem | null {
    const card = this.getCard(input.cardId)
    if (!card) throw new Error('知识卡不存在')
    const row = this.db
      .prepare('SELECT interval_days, ease_factor FROM knowledge_cards WHERE id = ?')
      .get(input.cardId) as Row
    const previous = numberValue(row.interval_days)
    let interval: number
    if (input.rating === 'forgot') interval = 1
    else if (input.rating === 'fuzzy') interval = Math.max(2, Math.round(Math.max(previous, 1) * 1.5))
    else interval = Math.max(4, Math.round(Math.max(previous, 1) * 2.5))
    interval = Math.min(interval, 180)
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
      dueAt: nextReviewAt
    }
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
      baseUrl: settings.ai_base_url || 'https://api.deepseek.com',
      model: settings.ai_model || 'deepseek-v4-flash',
      hasApiKey: false,
      reviewDailyTarget: Number(settings.review_daily_target || 3),
      relatedKnowledgeLimit: Number(settings.related_knowledge_limit || 3)
    }
  }

  saveSettings(input: Pick<AiSettings, 'baseUrl' | 'model' | 'reviewDailyTarget' | 'relatedKnowledgeLimit'>): AiSettings {
    const upsert = this.db.prepare(
      'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    this.transaction(() => {
      upsert.run('ai_base_url', input.baseUrl)
      upsert.run('ai_model', input.model)
      upsert.run('review_daily_target', String(Math.max(1, Math.min(input.reviewDailyTarget, 30))))
      upsert.run('related_knowledge_limit', String(Math.max(1, Math.min(input.relatedKnowledgeLimit, 12))))
    })
    return this.getSettings()
  }

  vacuumInto(path: string): void {
    const escaped = path.replaceAll("'", "''")
    this.db.exec(`VACUUM INTO '${escaped}'`)
  }
}
