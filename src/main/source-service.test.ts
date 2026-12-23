import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

import { extractDouyinVideoFromHtml, extractXiaohongshuNoteFromHtml, platformFromUrl } from './source-service'
import { SourceService } from './source-service'
import { ZhijiDatabase } from './database'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

it('serves nested Unicode archive files and rejects malformed or escaping asset paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'zhiji-asset-path-'))
  directories.push(root)
  const database = new ZhijiDatabase(join(root, 'test.sqlite'))
  try {
    const service = new SourceService(database, { available: () => false } as never, join(root, 'sources'))
    const source = database.createSource({ kind: 'text', platform: 'local', title: '路径测试' })
    const sourceDir = service.sourceDirectory(source.id)
    mkdirSync(join(sourceDir, '图片'))
    const image = join(sourceDir, '图片', '示例 图.png')
    writeFileSync(image, 'fixture')
    writeFileSync(join(root, 'outside.txt'), 'outside')
    expect(service.resolveAsset(source.id, '图片/%E7%A4%BA%E4%BE%8B%20%E5%9B%BE.png')).toBe(realpathSync(image))
    for (const path of ['%ZZ', '../../outside.txt', '..%5C..%5Coutside.txt', 'C%3A%5Coutside.txt', '图片', '图片/示例%20图.png%3Asecret']) {
      expect(service.resolveAsset(source.id, path)).toBeNull()
    }
    expect(service.resolveAsset('..', 'outside.txt')).toBeNull()
  } finally {
    database.close()
  }
})

it('preserves the previous page and article when a layout upgrade fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'zhiji-layout-'))
  directories.push(root)
  const database = new ZhijiDatabase(join(root, 'test.sqlite'))
  const service = new SourceService(database, { available: () => false } as never, join(root, 'sources'))
  const source = database.createSource({ kind: 'pdf', platform: 'paper', title: 'Fixture' })
  const directory = service.sourceDirectory(source.id)
  mkdirSync(join(directory, 'paper-pages'))
  const cached = join(directory, 'paper-pages/page-001.png')
  writeFileSync(cached, 'cached page')
  writeFileSync(join(directory, 'article.txt'), 'cached text')
  database.updateSource(source.id, { originalPath: join(directory, 'absent.pdf') })
  await expect(service.preparePaperLayout(source.id)).rejects.toThrow()
  expect(readFileSync(cached, 'utf8')).toBe('cached page')
  expect(readFileSync(join(directory, 'article.txt'), 'utf8')).toBe('cached text')
  expect(readdirSync(directory).some((name) => name.startsWith('.layout-'))).toBe(false)
  database.close()
})

describe('source platform detection', () => {
  it('prefers the shared item over richer recommended posts', () => {
    const xhs = JSON.stringify([
      { noteId: 'other', desc: '推荐笔记', imageList: ['https://example.com/a.jpg'] },
      { noteId: 'exact', desc: '分享笔记' }
    ])
    const dy = JSON.stringify([
      { awemeId: '998', desc: '推荐视频', video: { playAddr: 'https://example.com/movie.mp4' } },
      { awemeId: '123', desc: '目标视频' }
    ])
    expect(extractXiaohongshuNoteFromHtml(`<script>${xhs}</script>`, 'https://www.xiaohongshu.com/explore/exact').description).toBe('分享笔记')
    expect(extractDouyinVideoFromHtml(`<script>${dy}</script>`, 'https://www.douyin.com/video/123').description).toBe('目标视频')
  })
  it('recognizes the supported Chinese source platforms', () => {
    expect(platformFromUrl('https://mp.weixin.qq.com/s/example')).toBe('wechat')
    expect(platformFromUrl('https://www.xiaohongshu.com/explore/example')).toBe('xiaohongshu')
    expect(platformFromUrl('https://www.douyin.com/video/example')).toBe('douyin')
    expect(platformFromUrl('https://example.com/article')).toBe('web')
    expect(platformFromUrl('https://douyin.com.example.com/video')).toBe('web')
    expect(platformFromUrl('https://www.xhslink.com/a/note')).toBe('xiaohongshu')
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

  it('accepts the full share text copied from Douyin', () => {
    const root = mkdtempSync(join(tmpdir(), 'zhiji-douyin-share-'))
    directories.push(root)
    const database = new ZhijiDatabase(join(root, 'test.sqlite'))
    const service = new SourceService(database, { available: () => false } as never, join(root, 'sources'))
    const result = service.createWebSource('7.21 复制打开抖音，看看【知识博主的作品】MTP 是什么 https://v.douyin.com/abc123/ 03/15')
    expect(result.source.url).toBe('https://v.douyin.com/abc123/')
    expect(result.source.platform).toBe('douyin')
    database.close()
  })
})

describe('generic web article archive', () => {
  it('downloads lazy-loaded article images for the local reader', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zhiji-web-images-'))
    directories.push(root)
    const database = new ZhijiDatabase(join(root, 'test.sqlite'))
    const service = new SourceService(database, { available: () => false } as never, join(root, 'sources'))
    const imported = service.createWebSource('https://example.com/article')
    const html = `<!doctype html><html><head><title>图文文章</title></head><body><article><h1>图文文章</h1><p>这是一段足够长的正文，用来验证通用网页可以保存图片并在阅读模式中显示。正文内容会继续展开，以满足正文提取的最低长度要求。</p><img alt="架构图" src="data:image/svg+xml,placeholder" data-src="http://127.0.0.1/diagram.png"></article></body></html>`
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
        fetch: vi.fn(async () => new Response(Buffer.from('diagram-bytes'), {
          status: 200,
          headers: { 'content-type': 'image/png' }
        }))
      }
    }

    const archived = await service.archiveWebSource(imported.source.id, contents as never)
    expect(archived.html).toContain(`zhiji-asset://source/${imported.source.id}/images/01.png`)
    expect(archived.html).not.toContain('data:image/svg+xml,placeholder')
    expect(readFileSync(join(root, 'sources', imported.source.id, 'images', '01.png'), 'utf8')).toBe('diagram-bytes')
    database.close()
  })

  it('keeps every lazy-loaded image in a WeChat-style article', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zhiji-wechat-images-'))
    directories.push(root)
    const database = new ZhijiDatabase(join(root, 'test.sqlite'))
    const service = new SourceService(database, { available: () => false } as never, join(root, 'sources'))
    const imported = service.createWebSource('https://mp.weixin.qq.com/s/example')
    const paragraph = '并行草稿生成可以把草稿阶段压缩成一次前向传播，从而减少逐 Token 生成的固定开销。'.repeat(5)
    const html = `<!doctype html><html><head><title>微信公众号图文</title></head><body><article><h1>微信公众号图文</h1><p>${paragraph}</p><img alt="图一" data-src="https://mmbiz.qpic.cn/a/640?wx_fmt=png" src="data:image/svg+xml,placeholder"><img alt="图二" data-src="https://mmbiz.qpic.cn/b/640?wx_fmt=jpeg" src="data:image/svg+xml,placeholder"></article></body></html>`
    const contents = {
      savePage: vi.fn(async (path: string) => {
        await import('node:fs/promises').then((fs) => fs.writeFile(path, html, 'utf8'))
      }),
      capturePage: vi.fn(async () => ({ toPNG: () => Buffer.from('png') })),
      debugger: { isAttached: () => false, attach: vi.fn(() => { throw new Error('fallback') }), detach: vi.fn(), sendCommand: vi.fn() },
      executeJavaScriptInIsolatedWorld: vi.fn(async () => html),
      getURL: () => imported.source.url,
      session: {
        fetch: vi.fn(async (url: string) => new Response(Buffer.from(`image:${url}`), {
          status: 200,
          headers: { 'content-type': url.includes('jpeg') ? 'image/jpeg' : 'image/png' }
        }))
      }
    }

    const archived = await service.archiveWebSource(imported.source.id, contents as never)
    expect(archived.html.match(/zhiji-asset:\/\/source\//g)).toHaveLength(2)
    expect(archived.html).not.toContain('mmbiz.qpic.cn')
    expect(readdirSync(join(root, 'sources', imported.source.id, 'images')).sort()).toEqual(['01.png', '02.jpg'])
    const blocked = '<html><body>当前环境异常，请完成验证后继续访问</body></html>'
    contents.savePage.mockImplementation(async (path: string) => {
      await import('node:fs/promises').then((fs) => fs.writeFile(path, blocked))
    })
    contents.executeJavaScriptInIsolatedWorld.mockResolvedValue(blocked)
    await expect(service.archiveWebSource(imported.source.id, contents as never)).rejects.toThrow(/公众号未返回正文/)
    expect(database.getSourceDetail(imported.source.id)?.content).toContain('并行草稿生成')
    database.close()
  })
})

describe('Douyin video extraction', () => {
  it('rejects a redirect to a recommended video even if the player is populated', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zhiji-wrong-video-'))
    directories.push(root)
    const db = new ZhijiDatabase(join(root, 'test.sqlite'))
    const service = new SourceService(db, { available: () => false } as never, join(root, 'sources'))
    const { source } = service.createWebSource('https://www.douyin.com/video/123')
    const contents = {
      getURL: () => 'https://www.douyin.com/jingxuan?modal_id=456',
      executeJavaScriptInIsolatedWorld: async () => '<h1>推荐内容</h1>',
      capturePage: async () => ({ toPNG: () => Buffer.from('png') })
    }
    await expect(service.archiveWebSource(source.id, contents as never)).rejects.toThrow(/其他视频/)
    expect(db.getSource(source.id)?.status).toBe('failed')
    db.close()
  })

  it('uses the detail heading instead of unrelated page configuration', () => {
    const html = '<script>{"title":"PC Tab"}</script><main data-e2e="video-detail"><h1>模型训练</h1><video><source src="https://v5.zjcdn.com/a.mp4"></video></main>'
    expect(extractDouyinVideoFromHtml(html, 'https://www.douyin.com/video/123')).toMatchObject({
      description: '模型训练', videoUrl: 'https://v5.zjcdn.com/a.mp4'
    })
  })

  it('extracts description, author, cover, video, publish time, and captions', () => {
    const state = {
      aweme_detail: {
        aweme_id: '123456789',
        desc: '用一分钟讲清楚 MTP #机器学习 #推理优化',
        create_time: 1710000000,
        author: { nickname: '系统知识站' },
        video: {
          cover: { url_list: ['https://p3.douyinpic.com/cover.jpg'] },
          play_addr: { url_list: ['https://v3.douyinvod.com/video.mp4'] }
        },
        subtitle_list: [{ text: 'MTP 是多 Token 预测。' }, { text: '它可以提高推理阶段的并行度。' }]
      }
    }
    const html = `<!doctype html><html><head><meta property="og:title" content="抖音视频"></head><body><script id="RENDER_DATA">${encodeURIComponent(JSON.stringify(state))}</script></body></html>`
    const note = extractDouyinVideoFromHtml(html, 'https://www.douyin.com/video/123456789')
    expect(note).toMatchObject({
      title: '抖音视频',
      author: '系统知识站',
      description: '用一分钟讲清楚 MTP #机器学习 #推理优化',
      publishedAt: '2024-03-09T16:00:00.000Z',
      coverUrl: 'https://p3.douyinpic.com/cover.jpg',
      videoUrl: 'https://v3.douyinvod.com/video.mp4'
    })
    expect(note.subtitles).toContain('MTP 是多 Token 预测')
  })

  it('archives the video and makes its caption searchable', async () => {
    const root = mkdtempSync(join(tmpdir(), 'zhiji-douyin-'))
    directories.push(root)
    const database = new ZhijiDatabase(join(root, 'test.sqlite'))
    const service = new SourceService(database, { available: () => false } as never, join(root, 'sources'))
    const imported = service.createWebSource('https://www.douyin.com/video/123456789')
    const state = {
      awemeDetail: {
        awemeId: '123456789',
        desc: 'MTP 推理解码知识 #机器学习',
        createTime: 1710000000000,
        author: { nickname: '推理研究所' },
        video: {
          cover: { urlList: ['https://cover.localhost/cover.jpg'] },
          playAddr: { urlList: ['https://video.localhost/video.mp4'] }
        },
        caption: { text: 'MTP 允许一次预测多个后续 Token。' }
      }
    }
    const html = `<!doctype html><html><body><script>${JSON.stringify(state)}</script></body></html>`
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
            headers: { 'content-type': url.includes('video') ? 'video/mp4' : 'image/jpeg' }
          })
        )
      }
    }
    const archived = await service.archiveWebSource(imported.source.id, contents as never)
    expect(archived).toMatchObject({ title: 'MTP 推理解码知识 #机器学习', author: '推理研究所', status: 'ready' })
    expect(archived.html).toContain(`zhiji-asset://source/${imported.source.id}/media/video.mp4`)
    expect(archived.html).toContain('页面字幕')
    expect(archived.content).toContain('MTP 允许一次预测多个后续 Token')
    expect(readFileSync(join(root, 'sources', imported.source.id, 'media', 'video.mp4'), 'utf8')).toContain('video.localhost')
    expect(database.search('MTP')).toEqual(expect.arrayContaining([expect.objectContaining({ id: imported.source.id })]))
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
    const recognize = vi.fn(async (path: string) => ({
      text: path.includes('02.webp') ? 'DSpark Parallel Block Sequential Block architecture' : 'MoE overview',
      lines: []
    }))
    const service = new SourceService(database, { available: () => true, recognize } as never, join(root, 'sources'))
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
    expect(database.search('DSpark')[0].id).toBe(imported.source.id)
    expect(database.search('全文搜索')[0].id).toBe(imported.source.id)
    expect(archived.html).toContain(`zhiji-asset://source/${imported.source.id}/images/01.jpg`)
    expect(archived.html).toContain(`zhiji-asset://source/${imported.source.id}/images/02.webp`)
    expect(archived.html).toContain('data-image-text="DSpark Parallel Block Sequential Block architecture"')
    expect(recognize).toHaveBeenCalledTimes(2)
    expect(readFileSync(join(root, 'sources', imported.source.id, 'images', '01.jpg'), 'utf8')).toContain('one.localhost/1.jpg')
    expect(database.search('正文')).toEqual(expect.arrayContaining([expect.objectContaining({ id: imported.source.id })]))
    database.close()
  })
})
