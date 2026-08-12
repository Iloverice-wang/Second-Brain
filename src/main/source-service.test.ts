import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

import { extractXiaohongshuNoteFromHtml, platformFromUrl } from './source-service'
import { SourceService } from './source-service'
import { ZhijiDatabase } from './database'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('source platform detection', () => {
  it('recognizes the supported Chinese source platforms', () => {
    expect(platformFromUrl('https://mp.weixin.qq.com/s/example')).toBe('wechat')
    expect(platformFromUrl('https://www.xiaohongshu.com/explore/example')).toBe('xiaohongshu')
    expect(platformFromUrl('https://www.douyin.com/video/example')).toBe('douyin')
    expect(platformFromUrl('https://example.com/article')).toBe('web')
  })

  it('accepts the full share text copied from Xiaohongshu', () => {
    const root = mkdtempSync(join(tmpdir(), 'zhiji-share-text-'))
    directories.push(root)
    const database = new ZhijiDatabase(join(root, 'test.sqlite'))
    const service = new SourceService(database, { available: () => false } as never, join(root, 'sources'))
    const result = service.createWebSource('用户发布了一篇小红书笔记，快来看吧！ https://xhslink.com/a/abc123 复制后打开小红书')
    expect(result.source.url).toBe('https://xhslink.com/a/abc123')
    expect(result.source.platform).toBe('xiaohongshu')
    database.close()
  })
})

describe('Xiaohongshu note extraction', () => {
  it('extracts title, author, body, date, and ordered images from embedded state', () => {
    const html = `<!doctype html><html><head>
      <title>页面标题 - 小红书</title>
      <meta property="og:image" content="https://img.example/fallback.jpg">
      </head><body><script>
      window.__INITIAL_STATE__={"note":{"noteDetailMap":{"abc":{"note":{"noteId":"abc","title":"MoE 推理学习笔记","desc":"Expert Flow 的核心是改善专家流调度。 #机器学习","time":1710000000000,"user":{"nickname":"系统小李"},"imageList":[{"urlDefault":"https://sns-img-qc.xhscdn.com/1.webp"},{"urlInfoList":[{"url":"https://sns-img-qc.xhscdn.com/2.jpg"}]}]}}}}};
      </script></body></html>`
    const note = extractXiaohongshuNoteFromHtml(html, 'https://www.xiaohongshu.com/explore/abc')
    expect(note.title).toBe('MoE 推理学习笔记')
    expect(note.author).toBe('系统小李')
    expect(note.description).toContain('Expert Flow')
    expect(note.publishedAt).toBe('2024-03-09T16:00:00.000Z')
    expect(note.imageUrls).toEqual([
      'https://sns-img-qc.xhscdn.com/1.webp',
      'https://sns-img-qc.xhscdn.com/2.jpg',
      'https://img.example/fallback.jpg'
    ])
  })

  it('falls back to Open Graph and visible note DOM', () => {
    const html = `<!doctype html><html><head>
      <meta property="og:title" content="一篇公开的小红书笔记 - 小红书">
      <meta property="og:description" content="这是公开正文">
      <meta property="og:image" content="https://img.example/cover.jpg">
      </head><body><main id="noteContainer"><div class="author-wrapper"><span class="username">作者甲</span></div><img src="https://img.example/body.jpg"></main></body></html>`
    const note = extractXiaohongshuNoteFromHtml(html, 'https://www.xiaohongshu.com/explore/def')
    expect(note).toMatchObject({
      title: '一篇公开的小红书笔记',
      author: '作者甲',
      description: '这是公开正文'
    })
    expect(note.imageUrls).toEqual(['https://img.example/body.jpg', 'https://img.example/cover.jpg'])
  })

  it('archives the note body and downloaded images into a durable reader document', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zhiji-xhs-'))
    directories.push(root)
    const database = new ZhijiDatabase(join(root, 'test.sqlite'))
    const service = new SourceService(
      database,
      { available: () => false } as never,
      join(root, 'sources')
    )
    const imported = service.createWebSource('https://www.xiaohongshu.com/explore/abc')
    const html = `<!doctype html><html><body><script>
      window.__INITIAL_STATE__={"note":{"noteDetailMap":{"abc":{"note":{"noteId":"abc","title":"三张图学 MoE","desc":"正文会进入全文搜索。","user":{"nickname":"学习者"},"imageList":[{"urlDefault":"https://one.localhost/1.jpg"},{"urlDefault":"https://two.localhost/2.webp"}]}}}}};
      </script></body></html>`
    const contents = {
      savePage: vi.fn(async (path: string) => {
        await import('node:fs/promises').then((fs) => fs.writeFile(path, html, 'utf8'))
      }),
      capturePage: vi.fn(async () => ({ toPNG: () => Buffer.from('png') })),
      debugger: {
        isAttached: () => false,
        attach: vi.fn(() => { throw new Error('Use capturePage fallback') }),
        detach: vi.fn(),
        sendCommand: vi.fn()
      },
      executeJavaScriptInIsolatedWorld: vi.fn(async () => html),
      getURL: () => imported.source.url,
      session: {
        fetch: vi.fn(async (url: string) =>
          new Response(Buffer.from(`binary:${url}`), {
            status: 200,
            headers: { 'content-type': url.endsWith('.webp') ? 'image/webp' : 'image/jpeg' }
          })
        )
      }
    }

    const archived = await service.archiveWebSource(imported.source.id, contents as never)
    expect(archived).toMatchObject({
      title: '三张图学 MoE',
      author: '学习者',
      platform: 'xiaohongshu',
      status: 'ready'
    })
    expect(archived.content).toContain('正文会进入全文搜索')
    expect(archived.html).toContain(`zhiji-asset://source/${imported.source.id}/images/01.jpg`)
    expect(archived.html).toContain(`zhiji-asset://source/${imported.source.id}/images/02.webp`)
    expect(readFileSync(join(root, 'sources', imported.source.id, 'images', '01.jpg'), 'utf8')).toContain('one.localhost/1.jpg')
    expect(database.search('正文')).toEqual(expect.arrayContaining([expect.objectContaining({ id: imported.source.id })]))
    database.close()
  })
})
