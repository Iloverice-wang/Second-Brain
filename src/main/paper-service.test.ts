import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
      hasApiKey: () => true,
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
    expect(ai.translateAcademicParagraphs).toHaveBeenCalledWith([{ index: 0, text: 'English source text' }])
    expect(ai.startSourceKnowledgeDrafts).toHaveBeenCalledWith(imported.source.id)
    database.close()
  })

  it('pauses on the exact failed paragraph until the reader explicitly retries', async () => {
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
      .mockRejectedValueOnce(new Error('temporary provider failure'))
    const ai = {
      hasApiKey: () => true,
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

    await service.getReading(source.id)
    await service.getReading(source.id)
    await new Promise((resolve) => setTimeout(resolve, 650))
    expect(translateAcademicParagraphs).toHaveBeenCalledTimes(1)

    translateAcademicParagraphs.mockImplementation(async (paragraphs: Array<{ index: number; text: string }>) =>
      paragraphs.map((paragraph) => ({ index: paragraph.index, chinese: `译文：${paragraph.text}` }))
    )
    await service.retryTranslation(source.id)
    await vi.waitFor(
      () => expect(database.getPaperReading(source.id)?.translationStatus).toBe('ready'),
      { timeout: 2_000 }
    )
    expect(translateAcademicParagraphs.mock.calls.slice(1).map(([paragraphs]) => paragraphs)).toEqual([
      [{ index: 0, text: 'First paragraph' }],
      [{ index: 1, text: 'Second paragraph' }]
    ])
    database.close()
  })
})
