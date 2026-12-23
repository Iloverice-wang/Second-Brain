import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Opt in per platform. No test server, account cookies, trace recording or production profile.
test.use({ trace: 'off' })
for (const platform of ['wechat', 'douyin', 'xiaohongshu']) {
  const url = process.env['ZHIJI_LIVE_' + platform.toUpperCase()]
  const useAi = process.env.ZHIJI_LIVE_AI === '1'
  if (!url) continue
  test(`real ${platform} share to reader and confirmed cards`, async () => {
    test.setTimeout(240000)
    const profile = mkdtempSync(join(tmpdir(), 'zhiji-social-'))
    const app = await electron.launch({
      args: ['.', '--skip-background', '--lang=zh-CN', '--user-data-dir=' + profile],
      env: { ...process.env, NODE_ENV: 'test', ZHIJI_AI_PROVIDER: useAi ? 'codex' : 'api', ZHIJI_AI_API_KEY: '' }
    })
    try {
      const page = await app.firstWindow()
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible() || w.isFocused()))).toBe(false)
      await page.getByLabel('信息源链接').fill(url!)
      await page.getByRole('button', { name: '打开', exact: true }).click()
      const source = async () => page.evaluate(async () => {
        const item = (await window.zhiji.listSources())[0]
        if (!item) return null
        const detail = await window.zhiji.getSource(item.id)
        return { id: item.id, status: item.status, platform: item.platform, error: item.error,
          title: item.title.slice(0, 55), chars: detail?.content.length, sample: detail?.content.slice(0, 85),
          images: detail?.html.match(/<img[^>]*zhiji-asset:/g)?.length ?? 0, video: detail?.html.includes('<video') }
      })
      try {
        await expect.poll(async () => (await source())?.status, { timeout: 85000, intervals: [500, 1500] }).toMatch(/ready|failed/)
      } finally {
        console.log(platform, await source(), await app.evaluate(({ webContents }) =>
          webContents.getAllWebContents().filter(w => !w.getURL().startsWith('file:')).map(w => ({
            url: w.getURL().split('?')[0].slice(0,100), title: w.getTitle().slice(0,60), loading: w.isLoading()
          }))))
      }
      const item = (await source())!
      expect(item.platform).toBe(platform)
      expect(item.status).toBe('ready')
      expect(item.title).not.toMatch(/PC Tab|global lifestyle hub|安全限制/i)
      expect(item.chars).toBeGreaterThan(30)
      await page.getByRole('button', { name: '阅读模式' }).click()
      await expect(page.locator('.reader-article')).toBeVisible()
      const media = await page.locator('.reader-article').evaluate(el => ({
        local: el.querySelectorAll('img[src^="zhiji-asset:"]').length,
        remote: el.querySelectorAll('img[src^="http"]').length,
        video: el.querySelectorAll('video[src^="zhiji-asset:"]').length
      }))
      console.log(platform, media)
      if (!useAi) return
      const analysis = () => page.evaluate(id => window.zhiji.getSourceKnowledgeDrafts(id), item.id)
      await expect.poll(async () => (await analysis()).status, { timeout: 145000, intervals: [2000] }).toMatch(/ready|failed|waiting-ai/)
      const result = await analysis()
      console.log(platform, result.status, result.error?.slice(0,150), result.drafts.map(d => d.title))
      expect(result.status).toBe('ready')
      expect(result.drafts.length).toBeGreaterThan(0)
      expect(await page.evaluate(() => window.zhiji.listCards())).toHaveLength(0)
      await page.getByRole('button', { name: /查看 \d+ 个候选/ }).click({ timeout: 10000 })
      await page.getByRole('button', { name: /确认写入 \d+ 个知识点/ }).click({ timeout: 10000 })
      await expect.poll(() => page.evaluate(async () => (await window.zhiji.listCards()).length)).toBeGreaterThan(0)
      const saved = await page.evaluate(async () => {
        const card = await window.zhiji.getCard((await window.zhiji.listCards())[0].id)
        return { title: card!.title, length: card!.body.length, excerpt: card!.body.slice(0,60),
          hits: (await window.zhiji.search(card!.title)).some(r => r.id === card!.id),
          source: card!.sources[0]?.sourceId, learned: card!.learningCount, due: !!card!.nextReviewAt }
      })
      console.log(platform, saved)
      expect(saved).toMatchObject({ hits: true, source: item.id, learned: 1, due: true })
    } finally {
      await app.close()
      rmSync(profile, { recursive: true, force: true })
    }
  })
}
