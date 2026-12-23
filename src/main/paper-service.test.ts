import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiService } from './ai-service'
import { ZhijiDatabase } from './database'
import { PaperService } from './paper-service'
import type { SourceService } from './source-service'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('PaperService', () => {
  it('adds local support without losing an older library’s translated arXiv paper', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-legacy-'))
    directories.push(directory)
    const path = join(directory, 'test.sqlite')
    new ZhijiDatabase(path).close()
    const legacy = new DatabaseSync(path)
    const schema = legacy.prepare("SELECT sql FROM sqlite_master WHERE name = 'paper_metadata'").get()
    legacy.exec('DROP TABLE paper_metadata')
    legacy.exec(String(schema?.sql).replace(", 'local'", ''))
    legacy.close()
    const db = new ZhijiDatabase(path)
    const service = new PaperService(db, {} as SourceService, {} as AiService)
    const [paper] = await service.search('2504.05598v2')
    const old = db.createSource({ title: 'Earlier', kind: 'pdf', platform: 'paper' })
    db.savePaper({ sourceId: old.id, paper, blocks: [{ pageNumber: 1, english: 'A prior result.' }] })
    db.setPaperBlockTranslation({ sourceId: old.id, index: 0, status: 'ready', chinese: '已有成果。', error: null })
    const local = db.createSource({ title: 'New', kind: 'pdf', platform: 'paper' })
    db.savePaper({ sourceId: local.id, paper: { ...paper, provider: 'local', providerId: 'local:example', arxivId: null },
      blocks: [{ pageNumber: 1, english: 'New paper.' }] })
    expect(db.getPaperReading(old.id)?.blocks[0].chinese).toBe('已有成果。')
    expect(db.getPaperReading(local.id)?.blocks[0].english).toBe('New paper.')
    expect(db.integrityCheck()).toBe(true)
    db.close()
  })

  it.runIf(process.env.ZHIJI_TEST_PAPER_NETWORK === '1')('queries public paper metadata online', async () => {
    const service = new PaperService({} as ZhijiDatabase, {} as SourceService, {} as AiService)
    const results = await service.search('Attention Is All You Need')
    expect(results[0]?.title.toLowerCase().trim()).toBe('attention is all you need')
  }, 60_000)

  it('accepts exact arXiv versions without contacting rate-limited search services', async () => {
    const fetcher = vi.fn()
    const service = new PaperService({} as ZhijiDatabase, {} as SourceService, {} as AiService, fetcher)
    for (const query of ['2504.05598v2', 'arXiv:2504.05598v2', 'https://arxiv.org/pdf/2504.05598v2.pdf']) {
      expect((await service.search(query))[0]?.pdfUrl).toBe('https://arxiv.org/pdf/2504.05598v2')
    }
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('falls back to the official arXiv Atom feed when OpenAlex is unavailable', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-arxiv-'))
    directories.push(directory)
    const database = new ZhijiDatabase(join(directory, 'test.sqlite'))
    const atom = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <id>http://arxiv.org/abs/2504.05598v2</id>
          <published>2025-04-08T00:00:00Z</published>
          <title>DEL: Context-Aware Dynamic Exit Layer for Efficient Self-Speculative Decoding</title>
          <summary>DEL adaptively selects an exit layer.</summary>
          <author><name>Hossein Entezari Zarch</name></author>
          <link title="pdf" href="http://arxiv.org/pdf/2504.05598v2" type="application/pdf" />
        </entry>
      </feed>`
    const fetcher = vi.fn(async (input: string | URL | Request) =>
      String(input).includes('openalex')
        ? new Response('unavailable', { status: 503 })
        : new Response(atom, { headers: { 'content-type': 'application/atom+xml' } })
    ) as unknown as typeof fetch
    const service = new PaperService(
      database,
      {} as SourceService,
      {} as AiService,
      fetcher
    )

    const papers = await service.search('DEL speculative decoding')
    const request = vi.mocked(fetcher).mock.calls.find(([url]) => String(url).includes('/api/query'))
    expect(new URL(String(request?.[0])).searchParams.get('search_query')).toBe('ti:"DEL speculative decoding"')
    expect(papers).toHaveLength(1)
    expect(papers[0]).toMatchObject({
      provider: 'arxiv',
      providerId: 'arxiv:2504.05598v2',
      arxivId: '2504.05598v2',
      pdfUrl: 'https://arxiv.org/pdf/2504.05598v2',
      authors: ['Hossein Entezari Zarch']
    })
    database.close()
  })

  it('falls back to the official arXiv search page when both APIs are rate limited', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-arxiv-web-'))
    directories.push(directory)
    const database = new ZhijiDatabase(join(directory, 'test.sqlite'))
    const html = `<!doctype html><html><body><ol>
      <li class="arxiv-result">
        <p class="list-title"><a href="https://arxiv.org/abs/2608.30935">arXiv:2608.30935</a>
          <a href="https://arxiv.org/pdf/2608.30935">pdf</a></p>
        <p class="title is-5"><span>LightNav</span>-0: Eliciting VLM Spatial Intelligence</p>
        <p class="authors"><span>Authors:</span><a>Shaoan Wang</a><a>Aocheng Luo</a></p>
        <p class="abstract"><span class="abstract-full">A compact generalist embodied navigation model. △ Less</span></p>
        <p class="is-size-7"><span>Submitted</span> 31 August, 2026;</p>
      </li>
    </ol></body></html>`
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('openalex')) return new Response('', { status: 429, headers: { 'retry-after': '60' } })
      if (url.includes('/api/query')) return new Response('', { status: 429 })
      if (url.includes('/search/')) return new Response(html, { headers: { 'content-type': 'text/html' } })
      return new Response('', { status: 404 })
    }) as unknown as typeof fetch
    const service = new PaperService(database, {} as SourceService, {} as AiService, fetcher)

    const papers = await service.search('LightNav')
    expect(papers).toHaveLength(1)
    expect(papers[0]).toMatchObject({
      provider: 'arxiv',
      providerId: 'arxiv:2608.30935',
      title: 'LightNav-0: Eliciting VLM Spatial Intelligence',
      authors: ['Shaoan Wang', 'Aocheng Luo'],
      year: 2026,
      pdfUrl: 'https://arxiv.org/pdf/2608.30935'
    })
    expect(fetcher).toHaveBeenCalledTimes(3)

    await service.search('LightNav')
    expect(fetcher).toHaveBeenCalledTimes(3)
    database.close()
  })

  it('ranks the exact paper, imports its open PDF, and persists resumable translations', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-paper-'))
    directories.push(directory)
    const database = new ZhijiDatabase(join(directory, 'test.sqlite'))
    const openAlexPayload = {
      results: [
        {
          id: 'https://openalex.org/W1',
          display_name: 'Dynamic thermal simulation in historical buildings',
          publication_year: 2019,
          authorships: [{ author: { display_name: 'Someone Else' } }],
          primary_location: { landing_page_url: 'https://example.org/unrelated', source: { display_name: 'Journal' } },
          best_oa_location: null,
          open_access: { is_oa: false },
          doi: 'https://doi.org/10.1/unrelated',
          abstract_inverted_index: null,
          cited_by_count: 100
        },
        {
          id: 'https://openalex.org/W4416528980',
          display_name: 'DEL: Context-Aware Dynamic Exit Layer for Efficient Self-Speculative Decoding',
          publication_year: 2025,
          authorships: [
            { author: { display_name: 'Hossein Entezari Zarch' } },
            { author: { display_name: 'Lei Gao' } }
          ],
          primary_location: {
            landing_page_url: 'http://arxiv.org/abs/2504.05598',
            source: { display_name: 'arXiv' }
          },
          best_oa_location: { pdf_url: 'https://arxiv.org/pdf/2504.05598' },
          open_access: { is_oa: true },
          doi: 'https://doi.org/10.48550/arxiv.2504.05598',
          abstract_inverted_index: { DEL: [0], accelerates: [1], decoding: [2] },
          cited_by_count: 0
        }
      ]
    }
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('api.openalex.org')) {
        return new Response(JSON.stringify(openAlexPayload), {
          headers: { 'content-type': 'application/json' }
        })
      }
      if (url.includes('export.arxiv.org')) {
        return new Response('<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>', {
          headers: { 'content-type': 'application/atom+xml' }
        })
      }
      if (url.includes('arxiv.org/pdf')) {
        return new Response(Buffer.from('%PDF-1.4 fake-test-pdf'), {
          headers: { 'content-type': 'application/pdf' }
        })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch
    const ai = {
      isConfigured: () => true,
      startSourceKnowledgeDrafts: vi.fn(),
      translateAcademicParagraphs: vi.fn(async (paragraphs: Array<{ index: number; text: string }>) =>
        paragraphs.map((paragraph) => ({ index: paragraph.index, chinese: `严谨译文：${paragraph.text}` }))
      )
    } as unknown as AiService
    const sources = {
      importPaperPdf: vi.fn(async (paper, bytes) => {
        expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-')
        const source = database.createSource({
          kind: 'pdf',
          platform: 'paper',
          title: paper.title,
          url: paper.landingUrl
        })
        database.updateSource(source.id, { status: 'ready', content: 'English source text' })
        database.savePaper({
          sourceId: source.id,
          paper,
          pages: [{ pageNumber: 1, width: 612, height: 792, imageAsset: 'paper-pages/page-001.png' }],
          blocks: [{ pageNumber: 1, english: 'English source text' }]
        })
        return { source: database.getSource(source.id)! }
      }),
      sourceDirectory: vi.fn(() => directory)
    } as unknown as SourceService
    const service = new PaperService(database, sources, ai, fetcher)

    const results = await service.search('DEL Context-Aware Dynamic Exit Layer')
    expect(results[0]).toMatchObject({
      providerId: 'https://openalex.org/W4416528980',
      arxivId: '2504.05598',
      openAccess: true
    })
    expect(results[0]?.pdfUrl).toBe('https://arxiv.org/pdf/2504.05598')

    const imported = await service.importPaper(results[0])
    expect(imported.source.platform).toBe('paper')
    await vi.waitFor(
      async () => expect((await service.getReading(imported.source.id))?.translationStatus).toBe('ready'),
      { timeout: 3_000 }
    )
    expect((await service.getReading(imported.source.id))?.blocks[0]?.chinese).toContain('严谨译文')
    expect(database.search('谨译')[0]).toMatchObject({ id: imported.source.id, metadata: '论文译文' })
    expect(ai.translateAcademicParagraphs).toHaveBeenCalledWith([{ index: 0, text: 'English source text', kind: 'paragraph' }])
    expect(ai.startSourceKnowledgeDrafts).toHaveBeenCalledWith(imported.source.id)
    database.close()
  })

  it.each([
    ['temporary provider failure', 2],
    ['429 Too Many Requests', 1]
  ] as const)('handles %s and waits for an explicit retry', async (failure, attempts) => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-paper-retry-'))
    directories.push(directory)
    const database = new ZhijiDatabase(join(directory, 'test.sqlite'))
    const source = database.createSource({
      kind: 'pdf',
      platform: 'paper',
      title: 'A resumable paper',
      url: 'https://arxiv.org/abs/2601.00001'
    })
    database.updateSource(source.id, { status: 'ready', content: 'First paragraph\n\nSecond paragraph' })
    database.savePaper({
      sourceId: source.id,
      paper: {
        provider: 'arxiv',
        providerId: 'arxiv:2601.00001',
        title: 'A resumable paper',
        authors: ['Researcher'],
        year: 2026,
        venue: 'arXiv',
        abstract: null,
        landingUrl: 'https://arxiv.org/abs/2601.00001',
        pdfUrl: 'https://arxiv.org/pdf/2601.00001',
        doi: null,
        arxivId: '2601.00001',
        citationCount: 0,
        openAccess: true
      },
      pages: [{ pageNumber: 1, width: 612, height: 792, imageAsset: 'paper-pages/page-001.png' }],
      blocks: [
        { pageNumber: 1, english: 'First paragraph' },
        { pageNumber: 1, english: 'Second paragraph' }
      ]
    })
    const translateAcademicParagraphs = vi
      .fn()
      .mockRejectedValueOnce(new Error(failure))
    const ai = {
      isConfigured: () => true,
      translateAcademicParagraphs
    } as unknown as AiService
    const sources = {
      sourceDirectory: vi.fn(() => directory)
    } as unknown as SourceService
    const service = new PaperService(database, sources, ai)

    service.startTranslation(source.id)
    await vi.waitFor(
      () => expect(database.getPaperReading(source.id)?.translationStatus).toBe('failed'),
      { timeout: 1_000 }
    )
    expect(database.getPaperReading(source.id)?.blocks[0]?.status).toBe('failed')
    expect(database.getPaperReading(source.id)?.blocks[1]?.status).toBe(attempts === 1 ? 'idle' : 'failed')

    await service.getReading(source.id)
    await service.getReading(source.id)
    await new Promise((resolve) => setTimeout(resolve, 650))
    expect(translateAcademicParagraphs).toHaveBeenCalledTimes(attempts)

    translateAcademicParagraphs.mockImplementation(async (paragraphs: Array<{ index: number; text: string }>) =>
      paragraphs.map((paragraph) => ({ index: paragraph.index, chinese: `译文：${paragraph.text}` }))
    )
    await service.retryTranslation(source.id)
    await vi.waitFor(
      () => expect(database.getPaperReading(source.id)?.translationStatus).toBe('ready'),
      { timeout: 2_000 }
    )
    expect(translateAcademicParagraphs.mock.calls.slice(attempts).map(([paragraphs]) => paragraphs)).toEqual([
      [{ index: 0, text: 'First paragraph', kind: 'paragraph' }],
      [{ index: 1, text: 'Second paragraph', kind: 'paragraph' }]
    ])
    database.close()
  })
})
