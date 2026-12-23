import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('real GPT-6.2 Sol connection and two-turn reading conversation', async () => {
  test.skip(process.env.ZHIJI_TEST_REAL_CODEX_CHAT !== '1', 'Requires a signed-in local Codex account')
  test.setTimeout(300_000)
  const directory = mkdtempSync(join(tmpdir(), 'zhiji-live-codex-'))
  const source = join(directory, 'synthetic-reading.txt')
  writeFileSync(source, '本次测试的虚构实验中，青色样本共有 19 个，橙色样本共有 8 个。', 'utf8')
  const executablePath = process.env.ZHIJI_EXECUTABLE
  const app = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : ['.']), '--skip-background', `--user-data-dir=${directory}`],
    env: { ...process.env, NODE_ENV: 'test', ZHIJI_AI_PROVIDER: 'codex', ZHIJI_AI_API_KEY: '' }
  })

  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '设置', exact: true }).click()
    const settings = await page.evaluate(() => window.zhiji.getSettings())
    expect(settings.codexModel).toBe('gpt-6.2-sol')
    await page.getByRole('option', { name: 'GPT-6.2-Sol', exact: true }).waitFor({ state: 'attached', timeout: 25_000 })
    await page.getByRole('button', { name: '测试连接' }).click()
    await expect(page.locator('.settings-feedback')).toContainText('Codex 已连接：gpt-6.2-sol', { timeout: 90_000 })
    console.log('Connection:', await page.locator('.settings-feedback').innerText())

    await page.getByRole('button', { name: '首页', exact: true }).click()
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, source)
    await page.getByRole('button', { name: '图片或 PDF' }).click()
    const composer = page.getByPlaceholder('问一个具体问题…')
    await expect(composer).toBeVisible()
    await composer.fill('根据当前材料，青色样本共有多少个？请简短回答。')
    await composer.press('Enter')
    await expect(page.locator('.assistant-explanation-content').last()).toContainText('19', { timeout: 90_000 })
    await expect(page.getByRole('button', { name: '停止回答' })).toHaveCount(0)
    await expect(page.locator('.chat-model-label').last()).toHaveText('gpt-6.2-sol')
    console.log('Turn 1:', await page.locator('.assistant-explanation-content').last().innerText())

    await composer.fill('把你上一条回答的数字加 2，只输出计算结果。')
    await composer.press('Enter')
    await expect(page.locator('.assistant-explanation-content')).toHaveCount(2, { timeout: 90_000 })
    await expect(page.locator('.assistant-explanation-content').last()).toContainText('21', { timeout: 90_000 })
    await expect(page.getByRole('button', { name: '停止回答' })).toHaveCount(0)
    await expect(page.locator('.chat-model-label').last()).toHaveText('gpt-6.2-sol')
    console.log('Turn 2:', await page.locator('.assistant-explanation-content').last().innerText())

    const verification = await page.evaluate(() => window.zhiji.testAiConnection())
    console.log('Post-chat model verification:', verification)
    expect(verification).toMatchObject({ ok: true })
    expect(verification.message).toContain('gpt-6.2-sol')
  } finally {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
