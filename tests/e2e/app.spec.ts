import { test, expect, _electron as electron } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ZhijiDatabase } from '../../src/main/database'
import { DatabaseSync } from 'node:sqlite'

import { makeTextPdf } from './fixture-pdf'
import { DEFAULT_CODEX_MODEL } from '../../src/shared/types'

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
    env: { ...process.env, NODE_ENV: 'test', ZHIJI_AI_PROVIDER: 'api' }
  })

  try {
    const page = await electronApp.firstWindow()
    await expect(page).toHaveTitle('知迹')
    await expect(page.getByRole('heading', { name: '今天想弄懂什么？' })).toBeVisible()

    await page.getByLabel('信息源链接').fill(`http://127.0.0.1:${address.port}/article`)
    await page.getByRole('button', { name: '打开', exact: true }).click()
    await expect(page.getByRole('button', { name: '保存离线版' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText(/已自动保存原文/)).toBeVisible({ timeout: 20_000 })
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
    const knowledgeLayout = await page.evaluate(() => {
      const map = document.querySelector('.knowledge-atlas-main')?.getBoundingClientRect()
      const domains = document.querySelector('.knowledge-domain-nav')?.getBoundingClientRect()
      const detail = document.querySelector('.card-detail')?.getBoundingClientRect()
      const body = document.querySelector('.card-detail .knowledge-markdown')
      if (!map || !domains || !detail || !body) throw new Error('知识地图三栏布局未出现')
      return {
        mapWidth: map.width,
        domainWidth: domains.width,
        detailWidth: detail.width,
        bodyFontSize: window.getComputedStyle(body).fontSize
      }
    })
    expect(knowledgeLayout.domainWidth).toBeLessThan(220)
    expect(knowledgeLayout.mapWidth).toBeGreaterThan(430)
    expect(knowledgeLayout.detailWidth).toBeGreaterThan(320)
    expect(Number.parseFloat(knowledgeLayout.bodyFontSize)).toBeGreaterThanOrEqual(13)
    expect(knowledgeLayout.bodyFontSize).toBe('16px')
    await page.getByRole('button', { name: '专注阅读' }).click()
    const readingBody = page.locator('.card-detail .knowledge-markdown')
    await page.getByRole('button', { name: '放大知识卡字号' }).click()
    await expect(readingBody).toHaveCSS('font-size', '20px')
    await page.keyboard.press('Escape')
    await expect(readingBody).toHaveCSS('font-size', '16px')
    await page.getByRole('button', { name: '专注阅读' }).click()
    await expect(readingBody).toHaveCSS('font-size', '20px')
    await page.getByRole('button', { name: '恢复默认字号' }).click()
    await expect(readingBody).toHaveCSS('font-size', '18px')
    await page.getByRole('button', { name: '返回版图' }).click()
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'knowledge-atlas.png'), fullPage: true })
    await page.locator('.provenance-section button').click()
    await expect(page.getByRole('button', { name: '阅读模式' })).toHaveClass(/is-active/)
    await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString() ?? ''), { timeout: 5_000 }).toContain('CUDA Graph 会把一组 GPU 操作记录成可重复提交的图')

    const readerArticle = page.locator('.reader-article')
    const crossNodeQuote = await readerArticle.evaluate((article) => {
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT)
      const nodes: Text[] = []
      let combined = ''
      let current = walker.nextNode()
      while (current) {
        nodes.push(current as Text)
        combined += current.nodeValue ?? ''
        current = walker.nextNode()
      }
      const quoteStart = combined.indexOf('Graph 会把')
      const quoteEnd = combined.indexOf('CPU 调度') + 'CPU 调度'.length
      if (quoteStart < 0 || quoteEnd <= quoteStart) throw new Error('Cross-node selection quote was not found')
      const boundary = (position: number): { node: Text; offset: number } => {
        let cursor = 0
        for (const node of nodes) {
          const length = node.nodeValue?.length ?? 0
          if (position <= cursor + length) return { node, offset: position - cursor }
          cursor += length
        }
        throw new Error('Selection boundary was not found')
      }
      const start = boundary(quoteStart)
      const end = boundary(quoteEnd)
      const firstCharacter = document.createRange()
      firstCharacter.setStart(start.node, start.offset)
      firstCharacter.setEnd(start.node, start.offset + 1)
      const lastCharacter = document.createRange()
      lastCharacter.setStart(end.node, Math.max(0, end.offset - 1))
      lastCharacter.setEnd(end.node, end.offset)
      const firstRect = firstCharacter.getBoundingClientRect()
      const lastRect = lastCharacter.getBoundingClientRect()
      article.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, composed: true, pointerId: 2, pointerType: 'mouse', button: 0, isPrimary: true,
        clientX: firstRect.left + 1, clientY: firstRect.top + firstRect.height / 2
      }))
      const corruptedRange = document.createRange()
      corruptedRange.setStart(nodes[0], 0)
      corruptedRange.setEnd(end.node, end.offset)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(corruptedRange)
      article.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true, composed: true, pointerId: 2, pointerType: 'mouse', button: 0, isPrimary: true,
        clientX: lastRect.right - 1, clientY: lastRect.top + lastRect.height / 2
      }))
      return window.getSelection()?.toString().trim() ?? ''
    })
    await page.waitForTimeout(2_200)
    await readerArticle.evaluate((article) => {
      const paragraphs = article.querySelectorAll('p')
      const firstWalker = document.createTreeWalker(paragraphs[0], NodeFilter.SHOW_TEXT)
      const firstText = firstWalker.nextNode()
      const lastWalker = document.createTreeWalker(paragraphs[1], NodeFilter.SHOW_TEXT)
      let endText: Text | null = null
      let endOffset = 0
      let current = lastWalker.nextNode()
      while (current) {
        const node = current as Text
        const index = (node.nodeValue ?? '').indexOf('CPU 调度')
        if (index >= 0) {
          endText = node
          endOffset = index + 'CPU 调度'.length
          break
        }
        current = lastWalker.nextNode()
      }
      if (!(firstText instanceof Text) || !endText) throw new Error('Corrupted selection boundaries were not found')
      const corruptedRange = document.createRange()
      corruptedRange.setStart(firstText, 0)
      corruptedRange.setEnd(endText, endOffset)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(corruptedRange)
    })
    await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString().trim())).toBe(crossNodeQuote)
    await page.getByRole('button', { name: '引用选中' }).click()
    await expect(page.locator('.selection-context span')).toHaveText(crossNodeQuote)

    await page.getByRole('button', { name: '首页', exact: true }).click()
    await expect(page.getByText('CUDA Graph', { exact: true })).toBeVisible()
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'home.png'), fullPage: true })
  } finally {
    await electronApp.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('imports local PDFs through the file picker and retains readable text when AI is unavailable', async () => {
  const dir = join(process.cwd(), 'test-results', 'local-pdf')
  mkdirSync(dir, { recursive: true })
  const pdf = join(dir, 'Local paper.pdf')
  writeFileSync(pdf, makeTextPdf('Local paper shows a complete paragraph even when the academic translation is unavailable.'))
  const client = await electron.launch({
    args: ['.', `--user-data-dir=${dir}`],
    env: { ...process.env, NODE_ENV: 'test', ZHIJI_AI_API_KEY: '', ZHIJI_AI_PROVIDER: 'api' }
  })
  try {
    await client.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, pdf)
    const page = await client.firstWindow()
    await page.getByRole('button', { name: '导入论文 PDF' }).click()
    await page.getByRole('button', { name: '中文', exact: true }).click()
    await expect(page.getByText('等待连接 AI', { exact: true })).toBeVisible()
    await expect(page.locator('.paper-translated-paragraph p[lang="en"]').first()).toContainText('Local paper shows')
    const again = await page.evaluate(() => window.zhiji.importLocalPaper())
    expect(again?.warning).toContain('相同')
    expect(await page.evaluate(() => window.zhiji.listSources())).toHaveLength(1)
  } finally {
    await client.close()
  }
})

test('retains a learned card across sessions and schedules the next review only once', async () => {
  mkdirSync(join(process.cwd(), 'test-results'), { recursive: true })
  const directory = mkdtempSync(join(process.cwd(), 'test-results', 'review-example-'))
  const path = join(directory, 'zhiji.sqlite')
  const db = new ZhijiDatabase(path)
  const source = db.createSource({ kind: 'text', platform: 'local', title: '图像编码笔记' })
  const card = db.saveCardDraft({ decision: 'create', draft: {
    sourceId: source.id, title: 'Vision Transformer', aliases: ['ViT'], body: '图像分块并投影为向量序列。',
    relationTitles: [], suggestedExistingCardId: null, suggestedExistingCardTitle: null, anchor: null, confidence: 1
  } })
  db.completeLearning(source.id, [card.id])
  expect(db.getReviewQueue()).toHaveLength(0)
  db.close()
  const fixture = new DatabaseSync(path)
  fixture.prepare('UPDATE knowledge_cards SET next_review_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 86400000).toISOString(), card.id)
  fixture.prepare('INSERT INTO reviews(id,card_id,rating,question,answer,reviewed_at,next_review_at) VALUES(?,?,?,?,?,?,?)')
    .run('past', card.id, 'forgot', 'ViT 是什么？', '上次只记得图像分块', new Date(Date.now() - 2 * 86400000).toISOString(), new Date(Date.now() - 86400000).toISOString())
  fixture.close()
  const client = await electron.launch({
    args: ['.', `--user-data-dir=${directory}`],
    env: { ...process.env, NODE_ENV: 'test', ZHIJI_AI_PROVIDER: 'api', ZHIJI_AI_API_KEY: '' }
  })
  try {
    const page = await client.firstWindow()
    await page.getByRole('button', { name: '复习', exact: true }).click()
    await expect(page.locator('.review-card-title')).toHaveText('Vision Transformer')
    await expect(page.getByText('图像分块并投影为向量序列。')).toHaveCount(0)
    await expect(page.getByText('上次只记得图像分块')).toHaveCount(0)
    await page.getByRole('textbox').fill('图像分成 patch')
    await page.getByRole('textbox').press('Control+Enter')
    await page.getByText(/上次作答/).click()
    await expect(page.getByText('上次只记得图像分块')).toBeVisible()
    await expect(page.getByText('4 天后')).toBeVisible()
    await expect(page.locator('.review-answer')).toContainText('图像分块并投影')
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'daily-review.png') })
    await page.getByRole('button', { name: /记住了/ }).click()
    await expect(page.getByText(/本轮已复习 1 张/)).toBeVisible()
    await expect(page.locator('.review-receipt')).toContainText('再复习')
    await page.locator('.review-receipt button').click()
    await expect(page.locator('.card-detail')).toContainText('Vision Transformer')
    expect(await page.evaluate(() => window.zhiji.getReviewQueue())).toHaveLength(0)
  } finally {
    await client.close()
  }
  const after = new DatabaseSync(path, { readOnly: true })
  expect(after.prepare('SELECT rating,answer FROM reviews ORDER BY reviewed_at DESC').all()).toMatchObject([
    { rating: 'remembered', answer: '图像分成 patch' }, { rating: 'forgot', answer: '上次只记得图像分块' }
  ])
  after.close()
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

test('keeps an existing API Key untouched when saving other settings', async () => {
  const dataDirectory = join(process.cwd(), 'test-results', 'electron-settings-data')
  rmSync(dataDirectory, { recursive: true, force: true })
  mkdirSync(dataDirectory, { recursive: true })
  const electronApp = await electron.launch({
    args: ['.', `--user-data-dir=${dataDirectory}`],
    env: { ...process.env, NODE_ENV: 'test', ZHIJI_AI_PROVIDER: 'codex', ZHIJI_AI_API_KEY: 'existing-test-key' }
  })

  try {
    const page = await electronApp.firstWindow()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const zoom = page.getByRole('group', { name: '界面缩放比例' })
    await expect(zoom).toBeVisible()
    await expect(zoom.getByRole('status')).toHaveText('100%')
    const widthBeforeZoom = await page.evaluate(() => window.innerWidth)
    await page.getByRole('button', { name: '放大界面' }).click()
    await expect(zoom.getByRole('status')).toHaveText('110%')
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThan(widthBeforeZoom)
    await page.getByRole('button', { name: '还原' }).click()
    await expect(zoom.getByRole('status')).toHaveText('100%')
    await expect(page.getByRole('tab', { name: /Codex/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByLabel('模型')).toHaveValue(DEFAULT_CODEX_MODEL)
    await expect(page.getByLabel('推理强度')).toHaveValue('medium')
    await expect(page.getByRole('radio', { name: '标准' })).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('tab', { name: /API/ }).click()
    await expect(page.getByText('由系统加密保存在本机，切换到 Codex 也不会删除。')).toBeVisible()
    await expect(page.locator('input[type="password"]')).toHaveCount(0)

    await page.getByRole('button', { name: '保存设置' }).click()
    await expect(page.getByText('设置已保存，继续使用现有 API Key')).toBeVisible()
    await expect(page.locator('input[type="password"]')).toHaveCount(0)

    await page.getByRole('button', { name: '更换 API Key' }).click()
    await expect(page.locator('input[type="password"]')).toHaveAttribute('autocomplete', 'new-password')
    await page.getByRole('button', { name: '取消更换，沿用现有 Key' }).click()
    await expect(page.locator('input[type="password"]')).toHaveCount(0)
  } finally {
    await electronApp.close()
  }
})

test('filters information sources with a compact platform sidebar', async () => {
  const dataDirectory = join(process.cwd(), 'test-results', 'electron-source-categories-data')
  rmSync(dataDirectory, { recursive: true, force: true })
  mkdirSync(dataDirectory, { recursive: true })
  const database = new ZhijiDatabase(join(dataDirectory, 'zhiji.sqlite'))
  database.createSource({ kind: 'pdf', platform: 'paper', title: 'DEL 论文' })
  database.createSource({ kind: 'web', platform: 'wechat', title: '投机解码公众号文章' })
  database.createSource({ kind: 'web', platform: 'xiaohongshu', title: 'KV Cache 小红书笔记' })
  database.createSource({ kind: 'web', platform: 'web', title: '历史小红书链接', url: 'http://xhslink.cn/o/example' })
  database.createSource({ kind: 'web', platform: 'douyin', title: 'CUDA Graph 抖音讲解' })
  database.close()

  const electronApp = await electron.launch({
    args: ['.', `--user-data-dir=${dataDirectory}`],
    env: { ...process.env, NODE_ENV: 'test' }
  })

  try {
    const page = await electronApp.firstWindow()
    await page.getByRole('button', { name: '知识库', exact: true }).click()
    await page.getByRole('button', { name: /信息源/ }).click()
    const categoryNavigation = page.getByRole('navigation', { name: '信息源分类' })
    await expect(categoryNavigation).toBeVisible()
    for (const label of ['学术论文', '微信公众号', '小红书', '抖音']) {
      await expect(categoryNavigation.getByRole('button', { name: new RegExp(label) })).toBeVisible()
    }
    await expect(page.getByText('DEL 论文')).toBeVisible()
    await expect(page.getByText('投机解码公众号文章')).toHaveCount(0)

    await categoryNavigation.getByRole('button', { name: /小红书/ }).click()
    await expect(page.getByText('KV Cache 小红书笔记')).toBeVisible()
    await expect(page.getByText('历史小红书链接')).toBeVisible()
    await expect(page.locator('.library-source-row')).toHaveCount(2)
  } finally {
    await electronApp.close()
  }
})

test('offers whole-source knowledge candidates before completing a read', async () => {
  const dataDirectory = join(process.cwd(), 'test-results', 'electron-organize-data')
  rmSync(dataDirectory, { recursive: true, force: true })
  mkdirSync(dataDirectory, { recursive: true })
  const database = new ZhijiDatabase(join(dataDirectory, 'zhiji.sqlite'))
  const source = database.createSource({ kind: 'text', platform: 'local', title: '投机解码学习材料' })
  const sourceDirectory = join(dataDirectory, 'sources', source.id)
  mkdirSync(sourceDirectory, { recursive: true })
  const textPath = join(sourceDirectory, 'article.txt')
  const articlePath = join(sourceDirectory, 'article.html')
  const sourceText = '并行草稿生成会在一次前向中预测多个候选 Token。P-EAGLE、DFlash 和 DSpark 采用不同方式构建并行草稿。'
  writeFileSync(textPath, sourceText, 'utf8')
  writeFileSync(articlePath, '<p>并行草稿生成会在一次前向中预测多个候选 Token。</p><p>P-EAGLE、DFlash 和 DSpark 采用不同方式构建并行草稿。</p>', 'utf8')
  database.updateSource(source.id, {
    status: 'ready',
    textPath,
    archivedHtmlPath: articlePath,
    content: sourceText
  })
  database.saveCardDraft({
    decision: 'create',
    draft: {
      title: '投机解码', aliases: [], body: '使用草稿模型提出候选，再由目标模型验证。', relationTitles: [], sourceId: source.id,
      anchor: null, suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
    }
  })
  database.saveSettings({ ...database.getSettings(), provider: 'api' })
  database.close()

  let cardDraftRequest = ''
  let chatRequest = ''
  const mockServer = createServer(async (request, response) => {
    if (request.method !== 'POST') return void response.writeHead(404).end()
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const requestBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      stream?: boolean
      messages?: Array<{ role?: string; content?: string }>
    }
    if (requestBody.stream) {
      chatRequest = requestBody.messages?.find((message) => message.role === 'user')?.content ?? ''
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write(`data: ${JSON.stringify({ id: 'reading-chat', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: '草稿模型提出多个候选，目标模型并行验证这些候选。可写成 \\(p(y\\mid x)\\)。整段末尾不应被保存。' }, finish_reason: null }] })}\n\n`)
      response.end('data: [DONE]\n\n')
      return
    }
    const systemContent = requestBody.messages?.find((message) => message.role === 'system')?.content ?? ''
    if (systemContent.includes('讲解知识点提取器')) {
      cardDraftRequest = requestBody.messages?.find((message) => message.role === 'user')?.content ?? ''
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        id: 'selected-draft', object: 'chat.completion', created: 0, model: 'test-model',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ cards: [
          { title: '候选并行验证', body: '候选并行验证是指目标模型在一次前向计算中同时检验多个草稿候选。', relationTitles: ['投机解码'], confidence: 0.93 },
          { title: '草稿模型', body: '草稿模型用更低成本提出候选 Token，候选必须再由目标模型验证。', relationTitles: ['投机解码'], confidence: 0.89 }
        ] }) } }]
      }))
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({
      id: 'knowledge-drafts', object: 'chat.completion', created: 0, model: 'test-model',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ suggestedTitle: '投机解码中的并行草稿生成', cards: [
        { title: '并行草稿生成', matchingTerms: ['Parallel Drafting'], body: '并行草稿生成会在一次前向中预测多个候选 Token。\n\n候选仍需目标模型验证，不能直接当作最终输出。', relationTitles: ['投机解码'], sourceQuote: '并行草稿生成会在一次前向中预测多个候选 Token。', confidence: 0.95 },
        { title: 'P-EAGLE', body: 'P-EAGLE 是一种并行草稿生成方法，构建的候选需要交给目标模型验证。', relationTitles: ['并行草稿生成'], sourceQuote: 'P-EAGLE、DFlash 和 DSpark', confidence: 0.84 }
      ] }) } }]
    }))
  })
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
  const address = mockServer.address()
  if (!address || typeof address === 'string') throw new Error('Mock AI server did not start')

  const electronApp = await electron.launch({
    args: ['.', `--user-data-dir=${dataDirectory}`],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      ZHIJI_AI_API_KEY: 'test-key',
      ZHIJI_AI_PROVIDER: 'api',
      ZHIJI_AI_BASE_URL: `http://localhost:${address.port}`,
      ZHIJI_AI_MODEL: 'test-model'
    }
  })

  try {
    const page = await electronApp.firstWindow()
    await page.getByRole('button', { name: '知识库', exact: true }).click()
    await page.locator('.library-source-row .row-main').first().click()
    await expect(page.getByRole('heading', { name: '投机解码中的并行草稿生成' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: '查看 2 个候选' })).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.ai-pane-toolbar')).toBeVisible()
    await expect(page.locator('.ai-pane').getByText('陪读 AI', { exact: true })).toHaveCount(0)
    await expect(page.locator('.ai-pane').getByText(/普通对话 · 当前/)).toHaveCount(0)

    const sourceWidthBeforeCollapse = await page.locator('.source-stage').evaluate((element) => element.getBoundingClientRect().width)
    await page.getByRole('button', { name: '收起旧知识' }).click()
    await expect(page.locator('.learning-workspace')).toHaveClass(/is-memory-collapsed/)
    await page.getByRole('button', { name: '收起陪读 AI' }).click()
    await expect(page.locator('.learning-workspace')).toHaveClass(/is-ai-collapsed/)
    const sourceWidthWithBothCollapsed = await page.locator('.source-stage').evaluate((element) => element.getBoundingClientRect().width)
    expect(sourceWidthWithBothCollapsed / sourceWidthBeforeCollapse).toBeGreaterThan(1.4)
    await page.getByRole('button', { name: '展开旧知识' }).click()
    await page.getByRole('button', { name: '展开陪读 AI' }).click()
    await expect(page.locator('.learning-workspace')).not.toHaveClass(/is-memory-collapsed|is-ai-collapsed/)

    const aiPaneWidthBeforeResize = await page.locator('.ai-pane').evaluate((element) => element.getBoundingClientRect().width)
    const divider = page.getByRole('separator', { name: '调整阅读区和陪读 AI 宽度' })
    const dividerBox = await divider.boundingBox()
    if (!dividerBox) throw new Error('AI pane divider was not visible')
    await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + dividerBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(dividerBox.x - 72, dividerBox.y + dividerBox.height / 2, { steps: 5 })
    await page.mouse.up()
    const aiPaneWidthAfterResize = await page.locator('.ai-pane').evaluate((element) => element.getBoundingClientRect().width)
    const sourceWidthAfterResize = await page.locator('.source-stage').evaluate((element) => element.getBoundingClientRect().width)
    expect(aiPaneWidthAfterResize).toBeGreaterThan(aiPaneWidthBeforeResize + 50)
    expect(sourceWidthAfterResize).toBeGreaterThanOrEqual(519)

    const directQuote = '并行草稿生成会在一次前向中预测多个候选 Token。'
    await page.locator('.reader-article p').first().evaluate((paragraph) => {
      const range = document.createRange()
      range.selectNodeContents(paragraph)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    })
    await page.getByRole('button', { name: '引用正文' }).click()
    await expect(page.getByText('已引用正文，可直接发送给 AI 解释')).toHaveCount(0)
    await expect(page.locator('.selection-context')).toContainText(directQuote)
    await expect(page.getByPlaceholder('直接发送引用，或补充你的问题…')).toBeVisible()
    const directSend = page.getByRole('button', { name: '发送引用并解释' })
    await expect(directSend).toBeEnabled()
    await directSend.click()
    const quotedQuestion = page.locator('.chat-message.user').last()
    await expect(quotedQuestion).toContainText(directQuote)
    await expect(quotedQuestion).toContainText('请解释这段引用，帮助我理解。')
    await expect(page.locator('.assistant-explanation-content').last()).toContainText('目标模型并行验证这些候选', { timeout: 10_000 })
    expect(chatRequest).toContain(directQuote)
    expect(chatRequest).toContain('请解释这段引用')

    await page.getByPlaceholder('问一个具体问题…').fill('候选是怎样验证的？')
    await page.getByPlaceholder('问一个具体问题…').press('Enter')
    const activeAssistantMessage = page.locator('.chat-message.assistant').last()
    const explanation = activeAssistantMessage.locator('.assistant-explanation-content')
    await expect(explanation).toContainText('目标模型并行验证这些候选', { timeout: 10_000 })
    await expect(explanation.locator('.katex')).toBeVisible()
    await expect.poll(async () => explanation.evaluate((element) => window.getComputedStyle(element.closest('.assistant-message-body') as Element).fontSize)).toBe('14.5px')
    const saveSelected = activeAssistantMessage.getByRole('button', { name: '整理选中内容', exact: true })
    await expect(saveSelected).toBeDisabled()
    await explanation.evaluate((element) => {
      const node = element.querySelector('p')?.firstChild
      if (!(node instanceof Text)) throw new Error('Assistant explanation text was not found')
      const value = node.nodeValue ?? ''
      const start = value.indexOf('目标模型并行验证这些候选')
      if (start < 0) throw new Error('Expected explanation phrase was not found')
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + '目标模型并行验证这些候选'.length)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'mouse', isPrimary: true }))
    })
    await expect(activeAssistantMessage.locator('.assistant-selection-preview')).toContainText('目标模型并行验证这些候选')
    await expect(saveSelected).toBeEnabled()
    await saveSelected.click()
    await expect(page.getByRole('heading', { name: '整理为知识卡' })).toBeVisible({ timeout: 10_000 })
    expect(cardDraftRequest).toContain('目标模型并行验证这些候选')
    expect(cardDraftRequest).not.toContain('整段末尾不应被保存')
    const explanationCandidates = page.locator('.explanation-candidate-list .knowledge-candidate')
    await expect(explanationCandidates).toHaveCount(2)
    await expect(page.getByRole('button', { name: '请选择知识点' })).toBeDisabled()
    await expect(explanationCandidates.nth(0)).toContainText('候选并行验证')
    await expect(explanationCandidates.nth(1)).toContainText('草稿模型')
    await explanationCandidates.nth(0).locator('.candidate-main').click()
    await expect(explanationCandidates.nth(0).locator('.knowledge-markdown-preview')).toContainText('候选并行验证是指')
    await explanationCandidates.nth(0).getByRole('button', { name: '编辑正文' }).click()
    await expect(explanationCandidates.nth(0).locator('textarea')).toHaveValue(/\u5019\u9009\u5e76\u884c\u9a8c\u8bc1\u662f\u6307/)
    await explanationCandidates.nth(1).locator('.candidate-check').click()
    await expect(page.getByRole('button', { name: '写入 1 个知识点' })).toBeEnabled()
    await page.getByRole('button', { name: '写入 1 个知识点' }).click()
    await expect(page.getByText('已写入 1 个独立知识点')).toBeVisible()

    await page.getByRole('button', { name: '查看 2 个候选' }).click()
    await expect(page.getByRole('heading', { name: '整理这次学到的知识' })).toBeVisible()
    await expect(page.getByText('并行草稿生成', { exact: true })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('P-EAGLE', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '确认写入 3 个知识点' })).toBeEnabled()
    await page.getByRole('button', { name: '取消全选' }).click()
    await expect(page.getByRole('button', { name: '确认写入 1 个知识点' })).toBeEnabled()
    await page.getByRole('button', { name: '全选候选' }).click()
    const firstCandidate = page.locator('.knowledge-candidate').first()
    await firstCandidate.locator('.candidate-main').click()
    await expect(firstCandidate.locator('blockquote')).toContainText(directQuote)
    await expect(firstCandidate.getByText('知识正文', { exact: true })).toBeVisible()
    await expect(firstCandidate.locator('.knowledge-markdown-preview')).toContainText('并行草稿生成会在一次前向中预测多个候选 Token。')
    await expect(firstCandidate.getByRole('button', { name: '投机解码', exact: true })).toBeVisible()
    await expect(firstCandidate.getByText('只能连接你已经拥有的知识卡')).toHaveCount(0)
    await expect(firstCandidate.getByText('将保留本篇来源')).toHaveCount(0)
    await page.getByRole('button', { name: '确认写入 3 个知识点' }).click()
    await expect(page.getByText('本次学习完成，记录了 3 个知识点')).toBeVisible()
    const result = await page.evaluate(async () => ({ cards: await window.zhiji.listCards(), dashboard: await window.zhiji.dashboard() }))
    expect(result.cards).toHaveLength(4)
    expect(result.cards.find(card => card.title === '并行草稿生成')?.aliases).toContain('Parallel Drafting')
    expect(result.dashboard.stats.learningCount).toBe(3)
    await page.getByRole('button', { name: '知识库', exact: true }).click()
    await page.getByRole('button', { name: /知识卡 4/ }).click()
    await page.locator('.library-card-row').filter({
      has: page.locator('.card-title-line strong').filter({ hasText: /^并行草稿生成$/ })
    }).click()
    await expect(page.locator('.card-detail')).toContainText('并行草稿生成会在一次前向中预测多个候选 Token。')
    await expect(page.locator('.card-detail').getByText('10 秒抓住', { exact: true })).toHaveCount(0)
    const relatedCard = page.locator('.card-detail').getByRole('button', { name: '投机解码', exact: true })
    await expect(relatedCard).toBeVisible()
    await relatedCard.click()
    await expect(page.locator('.card-detail h2')).toHaveText('投机解码')
    await page.getByRole('button', { name: '专注图谱', exact: true }).click()
    await expect(page.getByRole('button', { name: '退出专注', exact: true })).toBeVisible()
    await expect(page.locator('.atlas-card-detail')).toBeHidden()
    const focusedMap = await page.locator('.knowledge-neighborhood').boundingBox()
    expect(focusedMap?.width ?? 0).toBeGreaterThan(1_000)
    expect(focusedMap?.height ?? 0).toBeGreaterThan(650)
    await page.getByRole('button', { name: '退出专注', exact: true }).click()
  } finally {
    await electronApp.close()
    await new Promise<void>((resolve) => mockServer.close(() => resolve()))
  }
})

test('keeps a dense ten-neighbor knowledge garden readable', async () => {
  const dataDirectory = join(process.cwd(), 'test-results', 'electron-dense-map-data')
  rmSync(dataDirectory, { recursive: true, force: true })
  mkdirSync(dataDirectory, { recursive: true })
  const database = new ZhijiDatabase(join(dataDirectory, 'zhiji.sqlite'))
  const source = database.createSource({ kind: 'text', platform: 'local', title: '推理解码知识图谱样本' })
  const relatedTitles = [
    '草稿模型',
    '并行验证',
    'Token 接受率',
    'KV Cache',
    'CUDA Graph',
    'Suffix Decay',
    'Causal Correction',
    'P-EAGLE',
    'DSpark',
    'Jacobi 不动点迭代'
  ]
  relatedTitles.forEach((title) => {
    database.saveCardDraft({
      decision: 'create',
      draft: {
        title,
        aliases: [],
        body: `${title} 是推理解码知识网络中的一个可追溯概念。`,
        relationTitles: [],
        sourceId: source.id,
        anchor: null,
        suggestedExistingCardId: null,
        suggestedExistingCardTitle: null,
        confidence: 1
      }
    })
  })
  database.saveCardDraft({
    decision: 'create',
    draft: {
      title: '自回归解码',
      aliases: [],
      body: '自回归解码按顺序生成 Token，并与草稿、验证、缓存和调度机制形成直接关系。',
      relationTitles: relatedTitles,
      sourceId: source.id,
      anchor: null,
      suggestedExistingCardId: null,
      suggestedExistingCardTitle: null,
      confidence: 1
    }
  })
  database.saveSettings({ ...database.getSettings(), provider: 'api' })
  database.close()

  const electronApp = await electron.launch({
    args: ['.', `--user-data-dir=${dataDirectory}`],
    env: { ...process.env, NODE_ENV: 'test', ZHIJI_AI_PROVIDER: 'api' }
  })

  try {
    const page = await electronApp.firstWindow()
    await page.setViewportSize({ width: 1680, height: 1050 })
    await page.getByRole('button', { name: '知识库', exact: true }).click()
    await page.getByPlaceholder('搜索知识与来源').fill('自回归解码')
    await page.getByRole('button', { name: /知识卡 11/ }).click()
    await page.locator('.library-card-row').filter({ hasText: '自回归解码' }).click()
    await expect(page.locator('.relation-map-item')).toHaveCount(10)
    await expect(page.locator('.knowledge-neighborhood')).toHaveClass(/relation-density-dense/)

    const layout = await page.locator('.knowledge-neighborhood').evaluate((map) => {
      const mapBox = map.getBoundingClientRect()
      const current = map.querySelector<HTMLElement>('.current-map-node')?.getBoundingClientRect()
      const nodes = Array.from(map.querySelectorAll<HTMLElement>('.relation-map-item > button')).map((node) => node.getBoundingClientRect())
      const overlaps = nodes.flatMap((first, index) => nodes.slice(index + 1).flatMap((second, offset) => {
        const width = Math.max(0, Math.min(first.right, second.right) - Math.max(first.left, second.left))
        const height = Math.max(0, Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top))
        return width * height > 1 ? [`${index}-${index + offset + 1}`] : []
      }))
      const currentOverlaps = current ? nodes.filter((node) => {
        const width = Math.max(0, Math.min(current.right, node.right) - Math.max(current.left, node.left))
        const height = Math.max(0, Math.min(current.bottom, node.bottom) - Math.max(current.top, node.top))
        return width * height > 1
      }).length : -1
      const outside = nodes.filter((node) => node.left < mapBox.left || node.right > mapBox.right || node.top < mapBox.top || node.bottom > mapBox.bottom).length
      return { overlaps, currentOverlaps, outside, width: mapBox.width, height: mapBox.height }
    })
    expect(layout.overlaps).toEqual([])
    expect(layout.currentOverlaps).toBe(0)
    expect(layout.outside).toBe(0)
    expect(layout.height).toBeGreaterThanOrEqual(700)
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'knowledge-map-dense.png'), fullPage: true })
    await page.getByRole('button', { name: '编辑关联' }).click()
    await page.getByLabel('关联到知识卡').selectOption({ label: 'KV Cache' })
    await page.getByLabel('关系类型').selectOption('uses')
    await page.getByRole('button', { name: '替换关系' }).click()
    await expect(page.locator('.relation-edge-label').filter({ hasText: '使用' })).toHaveCount(1)
    await expect(page.locator('.relation-map-item')).toHaveCount(10)

    await page.getByRole('button', { name: '专注图谱', exact: true }).click()
    await expect(page.locator('.atlas-card-detail')).toBeHidden()
    await expect(page.locator('.relation-map-item')).toHaveCount(10)
    const focused = await page.locator('.knowledge-neighborhood').boundingBox()
    expect(focused?.width ?? 0).toBeGreaterThan(1_100)
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'knowledge-map-dense-focused.png'), fullPage: true })
    await page.getByRole('button', { name: '退出专注' }).click()
    // Hold the model response until the user has navigated to a different card.
    const revision = await page.evaluate(async () => {
      const target = (await window.zhiji.listCards()).find((card) => card.title === '自回归解码')!
      return (await window.zhiji.getCard(target.id))!.revisionCount
    })
    await electronApp.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('cards:refine')
      ipcMain.handle('cards:refine', (_, { cardId }) => new Promise((resolve) => {
        ipcMain.once('test-release-refinement', (baseRevision) =>
          resolve({ cardId, baseRevision, body: '延迟返回的自回归草稿。', relationTitles: ['待核对的概念'], confidence: 1 }))
      }))
    })
    await page.getByRole('button', { name: 'AI 深化' }).click()
    await expect(page.getByText('正在深化')).toBeVisible()
    const follow = (title: string) => page.locator('.relation-map-item').filter({ hasText: title }).getByRole('button').click()
    await follow('草稿模型')
    await expect(page.locator('.card-detail > h2')).toHaveText('草稿模型')
    expect(await electronApp.evaluate(({ ipcMain }, base) => ipcMain.emit('test-release-refinement', base), revision)).toBe(true)
    await expect(page.getByRole('button', { name: 'AI 深化' })).toBeEnabled()
    await expect(page.locator('.knowledge-refinement-preview')).toHaveCount(0)
    await follow('自回归解码')
    await expect(page.locator('.knowledge-refinement-preview')).toContainText('延迟返回的自回归草稿')
    await page.getByRole('button', { name: '移除建议关联 待核对的概念' }).click()
    await expect(page.locator('.refinement-links')).toHaveCount(0)
    await page.getByRole('button', { name: '采用草稿' }).click()
    await expect(page.locator('.knowledge-refinement-preview')).toHaveCount(0)
    await expect(page.locator('.card-detail')).toContainText('延迟返回的自回归草稿')
  } finally {
    await electronApp.close()
  }
})

test('searches, downloads, and reads an open paper as a clean English PDF and structured Chinese translation', async () => {
  const dataDirectory = join(process.cwd(), 'test-results', 'electron-paper-data')
  rmSync(dataDirectory, { recursive: true, force: true })
  mkdirSync(dataDirectory, { recursive: true })
  const pdf = makeTextPdf('DEL dynamically selects the exit layer and speculation length for self-speculative decoding.')

  const server = createServer(async (request, response) => {
    const host = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    if (request.method === 'GET' && request.url?.startsWith('/works')) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ results: [{
        id: 'https://openalex.org/W4416528980',
        display_name: 'DEL: Context-Aware Dynamic Exit Layer for Efficient Self-Speculative Decoding',
        publication_year: 2025,
        authorships: [{ author: { display_name: 'Hossein Entezari Zarch' } }, { author: { display_name: 'Lei Gao' } }],
        primary_location: { landing_page_url: `${host}/paper`, source: { display_name: 'COLM' } },
        best_oa_location: { pdf_url: `${host}/paper.pdf` },
        open_access: { is_oa: true },
        doi: 'https://doi.org/10.48550/arxiv.2504.05598',
        abstract_inverted_index: { DEL: [0], dynamically: [1], selects: [2], configuration: [3] },
        cited_by_count: 0
      }] }))
      return
    }
    if (request.method === 'GET' && request.url?.startsWith('/api/query')) {
      response.writeHead(200, { 'content-type': 'application/atom+xml' })
      response.end('<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>')
      return
    }
    if (request.method === 'GET' && request.url === '/paper.pdf') {
      response.writeHead(200, { 'content-type': 'application/pdf', 'content-length': String(pdf.byteLength) })
      response.end(pdf)
      return
    }
    if (request.method === 'POST' && request.url?.includes('/chat/completions')) {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages?: Array<{ role?: string; content?: string }> }
      const system = body.messages?.[0]?.content ?? ''
      const user = body.messages?.find((message) => message.role === 'user')?.content ?? ''
      const translationInput = system.includes('专业学术译者') ? JSON.parse(user) as {
        paragraphs?: Array<{ index: number; kind?: string; text: string }>
      } : null
      const content = translationInput
        ? JSON.stringify({ translations: (translationInput.paragraphs ?? []).map((paragraph) => ({
            index: paragraph.index,
            chinese: paragraph.kind === 'caption'
              ? '表 1：动态退出层策略对比。'
              : 'DEL 会为自投机解码动态选择退出层与推测长度。'
          })) })
        : JSON.stringify({ suggestedTitle: '不应替换论文原题', cards: [{
            title: '动态退出层', aliases: ['Dynamic Exit Layer', 'DEL'],
            body: '根据当前上下文动态选择用于起草的退出层。', relationTitles: ['投机解码'],
            sourceQuote: 'DEL dynamically selects the exit layer', confidence: 0.96
          }] })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        id: 'paper-ai', object: 'chat.completion', created: 0, model: 'test-model',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }]
      }))
      return
    }
    response.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Paper test server did not start')

  const electronApp = await electron.launch({
    args: ['.', `--user-data-dir=${dataDirectory}`],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      ZHIJI_OPENALEX_BASE_URL: `http://127.0.0.1:${address.port}`,
      ZHIJI_ARXIV_BASE_URL: `http://127.0.0.1:${address.port}`,
      ZHIJI_AI_API_KEY: 'test-key',
      ZHIJI_AI_PROVIDER: 'api',
      ZHIJI_AI_BASE_URL: `http://localhost:${address.port}`,
      ZHIJI_AI_MODEL: 'test-model'
    }
  })

  try {
    const page = await electronApp.firstWindow()
    await page.getByLabel('搜索论文').fill('Speculative Decoding DEL')
    await page.getByRole('button', { name: '搜索论文' }).click()
    await expect(page.getByRole('heading', { name: /DEL: Context-Aware Dynamic Exit Layer/ })).toBeVisible()
    await page.getByRole('button', { name: '下载并阅读' }).click()
    await expect(page.getByRole('button', { name: '英文', exact: true })).toHaveClass(/is-active/, { timeout: 15_000 })
    await expect(page.getByRole('button', { name: '中英对照' })).toHaveCount(0)
    const source = (await page.evaluate(() => window.zhiji.listSources()))[0]
    expect(source.title).toContain('DEL: Context-Aware')
    await expect.poll(async () => page.evaluate(
      (sourceId) => window.zhiji.getPaperReading(sourceId).then((value) => value?.pages.length),
      source.id
    ), { timeout: 20_000 }).toBe(1)
    await expect(page.locator('.translated-paper-page')).toHaveCount(1, { timeout: 15_000 })
    await expect(page.locator('.original-paper-text-block').filter({ hasText: 'DEL dynamically selects the exit layer' })).toBeVisible()
    await expect.poll(async () => page.evaluate(() => window.zhiji.browserState())).toMatchObject({ visible: false })

    await expect.poll(async () => page.evaluate(
      (sourceId) => window.zhiji.getPaperReading(sourceId).then((value) => value?.translationStatus),
      source.id
    ), { timeout: 20_000 }).toBe('ready')
    const reading = await page.evaluate((sourceId) => window.zhiji.getPaperReading(sourceId), source.id)
    expect(reading?.translationStatus).toBe('ready')
    expect(reading?.completedBlocks).toBe(reading?.totalBlocks)
    expect(reading?.pages).toHaveLength(1)

    await page.getByRole('button', { name: '中文', exact: true }).click()
    await expect(page.locator('.paper-translated-paragraph')).toContainText('DEL 会为自投机解码动态选择退出层与推测长度。')
    await expect.poll(async () => page.locator('.paper-translated-paragraph p').first().evaluate((element) => window.getComputedStyle(element).textIndent)).toBe('32px')
    await expect(page.locator('.paper-visual-figure')).toHaveCount(1)
    await page.getByRole('button', { name: '查看原页 · 1' }).click()
    await expect(page.locator('.paper-visual-crop img')).toHaveCSS('left', '0px')
    await page.getByRole('button', { name: '返回图表' }).click()
    await expect.poll(async () => page.locator('.paper-visual-figure img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect(page.locator('.translated-paper-page')).toHaveCount(0)
    await expect.poll(async () => page.evaluate(() => window.zhiji.browserState())).toMatchObject({ visible: false })

    const translatedParagraph = page.locator('.paper-translated-paragraph').first()
    await translatedParagraph.scrollIntoViewIfNeeded()
    await translatedParagraph.evaluate((element) => {
      const text = element.querySelector('p')?.firstChild
      if (!(text instanceof Text)) throw new Error('Translated paragraph text node was not found')
      const value = text.nodeValue ?? ''
      const quote = '自投机解码动态选择退出层'
      const start = value.indexOf(quote)
      const firstCharacter = document.createRange()
      firstCharacter.setStart(text, start)
      firstCharacter.setEnd(text, start + 1)
      const lastCharacter = document.createRange()
      lastCharacter.setStart(text, start + quote.length - 1)
      lastCharacter.setEnd(text, start + quote.length)
      const firstRect = firstCharacter.getBoundingClientRect()
      const lastRect = lastCharacter.getBoundingClientRect()
      element.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        composed: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        isPrimary: true,
        clientX: firstRect.left + 1,
        clientY: firstRect.top + firstRect.height / 2
      }))
      const selection = window.getSelection()
      const corruptedRange = document.createRange()
      corruptedRange.setStart(text, 0)
      corruptedRange.setEnd(text, start + quote.length)
      selection?.removeAllRanges()
      selection?.addRange(corruptedRange)
      element.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        composed: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        isPrimary: true,
        clientX: lastRect.right - 1,
        clientY: lastRect.top + lastRect.height / 2
      }))
      element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true, button: 0 }))
    })
    await page.waitForTimeout(4_000)
    await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString().trim())).toBe('自投机解码动态选择退出层')
    await page.getByRole('button', { name: '引用选中' }).click()
    await expect(page.locator('.selection-context span')).toHaveText('自投机解码动态选择退出层')

    const highlightDrag = await translatedParagraph.evaluate((element) => {
      const text = element.querySelector('p')?.firstChild
      if (!(text instanceof Text)) throw new Error('Translated paragraph text node was not found')
      const quote = '自投机解码动态选择退出层'
      const start = (text.nodeValue ?? '').indexOf(quote)
      const first = document.createRange()
      first.setStart(text, start)
      first.setEnd(text, start + 1)
      const last = document.createRange()
      last.setStart(text, start + quote.length - 1)
      last.setEnd(text, start + quote.length)
      const firstRect = first.getBoundingClientRect()
      const lastRect = last.getBoundingClientRect()
      return { startX: firstRect.left + 1, startY: firstRect.top + firstRect.height / 2, endX: lastRect.right - 1, endY: lastRect.top + lastRect.height / 2 }
    })
    await page.mouse.move(highlightDrag.startX, highlightDrag.startY)
    await page.mouse.down()
    await page.mouse.move(highlightDrag.endX, highlightDrag.endY, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString().trim())).toBe('自投机解码动态选择退出层')
    const floatingToolbar = page.getByRole('toolbar', { name: '选中文字标注工具' })
    await expect(floatingToolbar).toBeVisible()
    const floatingBox = await floatingToolbar.boundingBox()
    expect(floatingBox).not.toBeNull()
    expect(Math.abs((floatingBox?.x ?? 0) + (floatingBox?.width ?? 0) / 2 - highlightDrag.endX)).toBeLessThan(70)
    await expect(page.locator('.paper-annotation-toolbar')).toHaveCount(0)
    await page.getByRole('button', { name: '黄色高亮选中文字' }).click()
    await expect.poll(async () => page.evaluate((sourceId) => {
      const value = window.localStorage.getItem(`zhiji:paper-annotations:${sourceId}`)
      return value ? JSON.parse(value).length : 0
    }, source.id)).toBe(1)
    await expect.poll(async () => page.evaluate(() => CSS.highlights.has('zhiji-paper-highlight-standard-yellow'))).toBe(true)
    await expect(floatingToolbar).toHaveCount(0)

    // Translation polling can replace paragraph DOM nodes after an annotation is saved.
    // The persisted annotation must be re-anchored to the replacement text instead of
    // keeping a Range whose containers have become disconnected.
    await translatedParagraph.evaluate((element) => {
      const paragraph = element.querySelector('p')
      if (!paragraph) throw new Error('Translated paragraph was not found')
      paragraph.innerHTML = paragraph.innerHTML
    })
    await expect.poll(async () => page.evaluate(() => {
      const highlight = CSS.highlights.get('zhiji-paper-highlight-standard-yellow')
      if (!highlight || highlight.size !== 1) return false
      let connected = true
      highlight.forEach((range) => {
        connected = connected && range.startContainer.isConnected && range.endContainer.isConnected
      })
      return connected
    })).toBe(true)
    await page.waitForTimeout(1_800)
    await expect.poll(async () => page.evaluate(() => {
      const highlight = CSS.highlights.get('zhiji-paper-highlight-standard-yellow')
      return Boolean(highlight && highlight.size === 1)
    })).toBe(true)

    const colorDrag = await translatedParagraph.evaluate((element) => {
      const text = element.querySelector('p')?.firstChild
      if (!(text instanceof Text)) throw new Error('Translated paragraph text node was not found')
      const quote = 'DEL 会为'
      const start = (text.nodeValue ?? '').indexOf(quote)
      const first = document.createRange()
      first.setStart(text, start)
      first.setEnd(text, start + 1)
      const last = document.createRange()
      last.setStart(text, start + quote.length - 1)
      last.setEnd(text, start + quote.length)
      const firstRect = first.getBoundingClientRect()
      const lastRect = last.getBoundingClientRect()
      return { startX: firstRect.left + 1, startY: firstRect.top + firstRect.height / 2, endX: lastRect.right - 1, endY: lastRect.top + lastRect.height / 2 }
    })
    await page.mouse.move(colorDrag.startX, colorDrag.startY)
    await page.mouse.down()
    await page.mouse.move(colorDrag.endX, colorDrag.endY, { steps: 4 })
    await page.mouse.up()
    await expect(floatingToolbar).toBeVisible()
    await page.waitForTimeout(2_600)
    await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString().trim())).toBe('DEL 会为')
    await page.getByRole('button', { name: '选择下划线颜色' }).click()
    await expect(page.getByRole('menuitemradio')).toHaveCount(70)
    const underlinePaletteBox = await page.getByRole('menu', { name: '下划线颜色' }).boundingBox()
    const readerBox = await page.locator('.paper-structured-reader').boundingBox()
    expect(underlinePaletteBox).not.toBeNull()
    expect(readerBox).not.toBeNull()
    expect((underlinePaletteBox?.x ?? 0) + 1).toBeGreaterThanOrEqual(readerBox?.x ?? 0)
    expect((underlinePaletteBox?.x ?? 0) + (underlinePaletteBox?.width ?? 0) - 1).toBeLessThanOrEqual((readerBox?.x ?? 0) + (readerBox?.width ?? 0))
    await page.getByRole('button', { name: '选择下划线颜色' }).click()
    await page.getByRole('button', { name: '选择涂鸦颜色' }).click()
    await expect(page.getByRole('menuitemradio')).toHaveCount(70)
    const highlightPaletteLayout = await page.getByRole('menu', { name: '涂鸦颜色' }).evaluate((palette) => {
      const boundary = palette.getBoundingClientRect()
      const options = Array.from(palette.querySelectorAll<HTMLElement>('.annotation-color-option'))
      const overflow = options.flatMap((option, index) => {
        const box = option.getBoundingClientRect()
        return box.left < boundary.left || box.right > boundary.right
          ? [{ index, left: box.left, right: box.right }]
          : []
      })
      const sample = options.at(-1)
      const grid = sample?.parentElement?.getBoundingClientRect()
      const computed = sample ? window.getComputedStyle(sample) : null
      return {
        boundary: { left: boundary.left, right: boundary.right, width: boundary.width },
        grid: grid ? { left: grid.left, right: grid.right, width: grid.width } : null,
        sample: computed ? { width: computed.width, minWidth: computed.minWidth, padding: computed.padding } : null,
        overflow
      }
    })
    expect(highlightPaletteLayout.overflow).toEqual([])
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'paper-floating-color-palette.png'), fullPage: true })
    await page.getByRole('menuitemradio', { name: '蓝色涂鸦笔', exact: true }).click()
    await expect.poll(async () => page.evaluate((sourceId) => {
      const value = window.localStorage.getItem(`zhiji:paper-annotations:${sourceId}`)
      return value ? JSON.parse(value).length : 0
    }, source.id)).toBe(2)
    await expect.poll(async () => page.evaluate(() => CSS.highlights.has('zhiji-paper-highlight-standard-blue'))).toBe(true)

    const noteDrag = await translatedParagraph.evaluate((element) => {
      const text = element.querySelector('p')?.firstChild
      if (!(text instanceof Text)) throw new Error('Translated paragraph text node was not found')
      const quote = '退出层与推测长度'
      const start = (text.nodeValue ?? '').indexOf(quote)
      const first = document.createRange()
      first.setStart(text, start)
      first.setEnd(text, start + 1)
      const last = document.createRange()
      last.setStart(text, start + quote.length - 1)
      last.setEnd(text, start + quote.length)
      const firstRect = first.getBoundingClientRect()
      const lastRect = last.getBoundingClientRect()
      return { startX: firstRect.left + 1, startY: firstRect.top + firstRect.height / 2, endX: lastRect.right - 1, endY: lastRect.top + lastRect.height / 2 }
    })
    await page.mouse.move(noteDrag.startX, noteDrag.startY)
    await page.mouse.down()
    await page.mouse.move(noteDrag.endX, noteDrag.endY, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => page.evaluate(() => window.getSelection()?.toString().trim())).toBe('退出层与推测长度')
    await page.getByRole('button', { name: '给选中文字添加批注' }).click()
    await page.getByLabel('批注文字').fill('这里是 DEL 的核心动态决策。')
    await page.getByLabel('批注文字').press('Enter')
    await expect(page.locator('.paper-inline-note')).toContainText('这里是 DEL 的核心动态决策。')
    await expect.poll(async () => page.evaluate((sourceId) => {
      const value = window.localStorage.getItem(`zhiji:paper-annotations:${sourceId}`)
      return value ? JSON.parse(value).length : 0
    }, source.id)).toBe(3)
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'paper-chinese-annotations.png'), fullPage: true })

    await page.getByRole('button', { name: '英文', exact: true }).click()
    await expect(page.locator('.original-paper-text-block').filter({ hasText: 'DEL dynamically selects the exit layer' })).toBeVisible()
    await page.screenshot({ path: join(process.cwd(), 'test-results', 'paper-pdf-modes.png'), fullPage: true })
  } finally {
    await electronApp.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
