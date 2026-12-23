import { test, expect, _electron as electron } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { makeTextPdf } from './fixture-pdf'
import { join } from 'node:path'

test('course edition: launch, browse, follow a link, review and restart in an isolated library', async () => {
  mkdirSync('test-results', { recursive: true })
  const directory = mkdtempSync(join(process.cwd(), 'test-results', 'course-'))
  const executablePath = process.env.ZHIJI_COURSE_EXECUTABLE
  const launch = () => electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : ['.', '--course-demo']), '--skip-background', `--user-data-dir=${directory}`],
    env: { ...process.env, NODE_ENV: 'test', ZHIJI_AI_PROVIDER: 'api', ZHIJI_AI_API_KEY: '' }
  })
  const first = await launch()
  try {
    expect(await first.evaluate(({ app }) => app.getPath('userData'))).toBe(directory)
    const page = await first.firstWindow()
    await expect(page.getByText('课程示例 · 投机解码为什么能加速？', { exact: true })).toBeVisible()
    await page.screenshot({ path: 'test-results/course-home.png', scale: 'css' })
    const state = await page.evaluate(async () => {
      const cards = await window.zhiji.listCards()
      return [cards.length, cards.find((card) => card.title === '投机解码')?.relationCount,
        (await window.zhiji.getReviewQueue()).length]
    })
    expect(state).toEqual([11, 10, 1])
    await expect(page.locator('.study-next')).toContainText('对照')
    await page.getByLabel('搜索第二大脑').fill('Speculative Decoding')
    await page.locator('.search-result-row').filter({ hasText: '知识卡' }).first().click()
    await expect(page.locator('.relation-map-item')).toHaveCount(10)
    const bounds = await page.locator('.relation-map-item').evaluateAll((nodes) =>
      nodes.every((node) => node.getBoundingClientRect().bottom <= window.innerHeight))
    expect(bounds).toBe(true)
    await page.screenshot({ path: 'test-results/course-map.png', scale: 'css' })
    await page.getByLabel('筛选关系').selectOption('对照')
    await expect(page.locator('.relation-map-item')).toHaveCount(2)
    await page.getByLabel('筛选关系').selectOption('')
    await expect(page.locator('.edge-suggestions')).toContainText('投机解码依赖因果注意力')
    await page.getByRole('button', { name: '更新关系', exact: true }).click()
    await expect(page.locator('.edge-suggestions')).toHaveCount(0)
    await expect(page.locator('.knowledge-pathway-list')).toContainText('依据：投机解码依赖因果注意力')
    await page.setViewportSize({ width: 1100, height: 740 })
    await page.getByRole('button', { name: '来源对照 2' }).click()
    await expect(page.locator('.source-comparison article')).toHaveCount(2)
    await expect(page.locator('.atlas-card-detail').evaluate(el => el.scrollWidth <= el.clientWidth)).resolves.toBe(true)
    await page.getByRole('button', { name: '修订 2' }).click()
    await page.locator('.version-list summary').last().click()
    await expect(page.locator('.version-list details').last()).not.toContainText('投机解码依赖因果注意力')
    await page.setViewportSize({ width: 1480, height: 940 })
    await page.getByRole('button', { name: '来源对照 2' }).click()
    await page.getByRole('button', { name: '专注阅读' }).click()
    await page.locator('.source-comparison summary').first().click()
    await page.locator('.atlas-card-detail').evaluate(el => el.scrollTo(0,0))
    await page.screenshot({ path: 'test-results/course-compare.png', scale: 'css' })
    await page.getByRole('button', { name: '正文', exact: true }).click()
    await page.getByRole('button', { name: '放大知识卡字号' }).click()
    await expect(page.locator('.knowledge-pathway-copy small').first()).toHaveCSS('font-size', '16.4px')
    await expect(page.locator('.atlas-card-detail')).toBeVisible()
    await page.screenshot({ path: 'test-results/course-reading.png', scale: 'css' })
    await page.locator('.knowledge-pathway-list button').last().click()
    await expect(page.locator('.card-detail > h2')).not.toHaveText('投机解码')
    await expect.poll(() => page.locator('.card-detail').evaluate((el) => el.scrollTop)).toBe(0)
    await page.keyboard.press('Escape')
    await page.locator('.relation-map-item').filter({ hasText: '投机解码' }).getByRole('button').click()
    await page.locator('.relation-map-item').filter({ hasText: '草稿模型' }).getByRole('button').click()
    await expect(page.locator('.atlas-context-header h2')).toHaveText('草稿模型')
    await page.getByRole('button', { name: '查路径' }).click()
    await page.getByLabel('搜索路径终点').fill('causal')
    await page.getByLabel('路径终点', { exact: true }).selectOption({ label: '因果注意力' })
    await expect(page.locator('.connection-finder li')).toHaveCount(3)
    await expect(page.locator('.connection-finder')).toContainText('投机解码依赖因果注意力')
    await page.screenshot({ path: 'test-results/course-path.png', scale: 'css' })
    await page.locator('.connection-finder li button').last().click()
    await expect(page.locator('.card-detail > h2')).toHaveText('因果注意力')
    await page.getByRole('button', { name: '复习', exact: true }).click()
    await page.getByRole('button', { name: '看知识卡', exact: true }).click()
    await page.screenshot({ path: 'test-results/course-review.png', scale: 'css' })
    await page.getByRole('button', { name: /有些模糊/ }).click()
    await expect(page.getByText(/本轮已复习 1 张/)).toBeVisible()
    await page.screenshot({ path: 'test-results/course-receipt.png', scale: 'css' })
  } finally {
    await first.close()
  }
  const second = await launch()
  try {
    const page = await second.firstWindow()
    expect(await page.evaluate(() => window.zhiji.listCards())).toHaveLength(11)
    expect(await page.evaluate(() => window.zhiji.getReviewQueue())).toHaveLength(0)
    await expect(page.locator('.study-next')).toContainText('有些模糊')
    await expect(page.locator('.study-next')).toContainText('前置')
    await page.screenshot({ path: 'test-results/course-steps.png', scale: 'css' })
    await page.locator('.study-next button').first().click()
    await expect(page.locator('.card-detail > h2')).toHaveText('投机解码')
    await expect(page.locator('.knowledge-pathway-list')).toContainText('依据：投机解码依赖因果注意力')
    await page.getByRole('button', { name: '首页', exact: true }).click()
    const pdf = join(directory, 'Course.pdf')
    writeFileSync(pdf, makeTextPdf('This course paper verifies that the packaged reader can process local research documents.'))
    await second.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, pdf)
    await page.getByRole('button', { name: '导入论文 PDF' }).click()
    await page.getByRole('button', { name: '中文', exact: true }).click()
    await expect(page.locator('.paper-translated-paragraph p[lang="en"]').first()).toContainText('This course paper')
    await expect(page.getByText('等待连接 AI', { exact: true })).toBeVisible()
    await expect(page.locator('.toast')).toHaveCount(0)
    const table = await page.locator('.paper-visual-crop').evaluate((element) => {
      const box = element.getBoundingClientRect()
      const image = element.querySelector('img')!.getBoundingClientRect()
      return [(box.left - image.left) * 612 / image.width, (box.right - image.left) * 612 / image.width]
    })
    expect(table[0]).toBeLessThanOrEqual(72)
    expect(table[1]).toBeGreaterThanOrEqual(540)
    await expect(page.getByRole('heading', { name: 'Method', exact: true })).toHaveCount(0)
    await page.screenshot({ path: 'test-results/course-paper.png', scale: 'css' })
  } finally {
    await second.close()
  }
})
