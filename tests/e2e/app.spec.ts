import { test, expect, _electron as electron } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ZhijiDatabase } from '../../src/main/database'

test('imports, archives, reads, and remembers a local article', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html>
      <html lang="zh-CN">
        <head><title>CUDA Graph 与推理调度</title></head>
        <body>
          <article>
            <h1>CUDA Graph 与推理调度</h1>
            <p>CUDA Graph 会把一组 GPU 操作记录成可重复提交的图，从而减少 CPU 逐个发射 kernel 的开销。</p>
            <h2>为什么对推理重要</h2>
            <p>在小批量、低延迟推理中，CPU 调度和 kernel launch 开销可能变得明显。复用图可以降低这部分固定成本。</p>
          </article>
        </body>
      </html>`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test server did not start')

  const dataDirectory = join(process.cwd(), 'test-results', 'electron-user-data')
  rmSync(dataDirectory, { recursive: true, force: true })
  mkdirSync(dataDirectory, { recursive: true })
  const executablePath = process.env.ZHIJI_EXECUTABLE
  const electronApp = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : ['.']), `--user-data-dir=${dataDirectory}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })

  try {
    const page = await electronApp.firstWindow()
    await expect(page).toHaveTitle('知迹')
    await expect(page.getByRole('heading', { name: '今天想弄懂什么？' })).toBeVisible()

    await page.getByLabel('信息源链接').fill(`http://127.0.0.1:${address.port}/article`)
    await page.getByRole('button', { name: '打开', exact: true }).click()
    await expect(page.getByRole('button', { name: '保存离线版' })).toBeVisible({ timeout: 15_000 })

    await page.getByRole('button', { name: '保存离线版' }).click()
    await expect(page.getByText('正文、图片和页面快照已保存到本地')).toBeVisible({ timeout: 20_000 })
    await page.getByRole('button', { name: '阅读模式' }).click()
    await expect(page.locator('.reader-article')).toContainText('CUDA Graph 会把一组 GPU 操作记录成可重复提交的图')

    const result = await page.evaluate(async () => {
      const source = (await window.zhiji.listSources())[0]
      const draft = await window.zhiji.createCardDraft({
        sourceId: source.id,
        selectedText: 'CUDA Graph 会把一组 GPU 操作记录成可重复提交的图，从而减少 CPU 逐个发射 kernel 的开销。'
      })
      draft.title = 'CUDA Graph'
      const card = await window.zhiji.saveCardDraft({ decision: 'create', draft })
      await window.zhiji.completeLearning({ sourceId: source.id, cardIds: [card.id] })
      return { sourceId: source.id, cardId: card.id }
    })
    expect(result.sourceId).toBeTruthy()
    expect(result.cardId).toBeTruthy()

    await page.getByRole('button', { name: '知识库', exact: true }).click()
    await page.getByRole('button', { name: /知识卡 1/ }).click()
    await page.getByRole('button', { name: /CUDA Graph/ }).first().click()
    await expect(page.locator('.card-detail')).toContainText('来源轨迹')
    await page.locator('.provenance-section button').click()
    await expect(page.getByRole('button', { name: '阅读模式' })).toHaveClass(/is-active/)
    await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString() ?? ''), { timeout: 5_000 }).toContain('CUDA Graph 会把一组 GPU 操作记录成可重复提交的图')

    await page.getByRole('button', { name: '首页', exact: true }).click()
    await expect(page.getByText('CUDA Graph', { exact: true })).toBeVisible()
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'home.png'), fullPage: true })
  } finally {
    await electronApp.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('shows phone deliveries in a quiet waiting inbox', async () => {
  const dataDirectory = join(process.cwd(), 'test-results', 'electron-inbox-data')
  rmSync(dataDirectory, { recursive: true, force: true })
  mkdirSync(dataDirectory, { recursive: true })
  const database = new ZhijiDatabase(join(dataDirectory, 'zhiji.sqlite'))
  database.addInboxItem({
    messageId: 'wx-inbox-1',
    url: 'https://mp.weixin.qq.com/s/example-article',
    platform: 'wechat',
    rawText: '一篇关于高效 MoE 推理的文章 https://mp.weixin.qq.com/s/example-article'
  })
  database.addInboxItem({
    messageId: 'wx-inbox-2',
    url: 'https://www.xiaohongshu.com/explore/example-note',
    platform: 'xiaohongshu',
    rawText: '收藏一篇 CUDA Graph 笔记 https://www.xiaohongshu.com/explore/example-note'
  })
  database.close()

  const electronApp = await electron.launch({
    args: ['.', `--user-data-dir=${dataDirectory}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })

  try {
    const page = await electronApp.firstWindow()
    const inboxNav = page.getByRole('button', { name: /待学习 2 条待学习/ })
    await expect(page.getByLabel('2 条待学习')).toBeVisible()
    await inboxNav.click()
    await expect(page.getByRole('heading', { name: '待学习', exact: true })).toBeVisible()
    await expect(page.getByText('一篇关于高效 MoE 推理的文章')).toBeVisible()
    await expect(page.getByText('收藏一篇 CUDA Graph 笔记')).toBeVisible()
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'inbox.png'), fullPage: true })

    await page.getByRole('button', { name: '设置', exact: true }).click()
    await expect(page.getByRole('heading', { name: '微信投递箱' })).toBeVisible()
    await expect(page.getByRole('button', { name: '获取绑定二维码' })).toBeVisible()
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'settings-weixin.png'), fullPage: true })
  } finally {
    await electronApp.close()
  }
})
