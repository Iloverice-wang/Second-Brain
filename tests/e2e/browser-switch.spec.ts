import { test, expect, _electron as electron } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('switching a loading source cannot archive the new page under the old source', async () => {
  const server = createServer((request, response) => {
    const isFirst = request.url === '/first'
    const send = () => {
      if (response.destroyed) return
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html><html><head><title>${isFirst ? 'First' : 'Second'}</title></head><body><article><h1>${isFirst ? 'First' : 'Second'}</h1><p>${isFirst ? '这是第一份资料的内容，不应进入第二份资料。' : '这是第二份独立资料的正文，用于确认快速切换来源时归档的内容仍归属于正确的信息源。'}</p></article></body></html>`)
    }
    if (isFirst) setTimeout(send, 1500)
    else send()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  const directory = mkdtempSync(join(tmpdir(), 'zhiji-source-switch-'))
  const app = await electron.launch({
    args: ['.', '--skip-background', `--user-data-dir=${directory}`],
    env: { ...process.env, NODE_ENV: 'test', ZHIJI_AI_PROVIDER: 'api', ZHIJI_AI_API_KEY: '' }
  })
  try {
    const page = await app.firstWindow()
    const result = await page.evaluate(async (base) => {
      const first = (await window.zhiji.createWebSource(`${base}/first`)).source
      const second = (await window.zhiji.createWebSource(`${base}/second`)).source
      const pending = window.zhiji.showBrowser(first.id).catch(() => null)
      await new Promise(resolve => setTimeout(resolve, 150))
      await window.zhiji.showBrowser(second.id)
      await pending
      const staleError = await window.zhiji.archiveCurrentSource(first.id).then(() => '', error => String(error))
      const archived = await window.zhiji.archiveCurrentSource(second.id)
      return { staleError, archivedId: archived.id, expectedId: second.id, content: archived.content }
    }, `http://127.0.0.1:${port}`)
    expect(result.staleError).toContain('已切换信息源')
    expect(result.archivedId).toBe(result.expectedId)
    expect(result.content).toContain('第二份独立资料')
    expect(result.content).not.toContain('第一份资料的内容')
  } finally {
    await app.close()
    server.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
