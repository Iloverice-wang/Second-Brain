import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  timeout: process.platform === 'win32' ? 180_000 : 30_000,
  ...(process.platform === 'win32' ? { workers: 1 } : {}),
  fullyParallel: false,
  reporter: 'list',
  use: {
    trace: 'retain-on-failure'
  }
})
