import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:5173'

export default defineConfig({
  testDir: './tests/smoke',
  retries: 0,
  use: {
    baseURL,
    browserName: 'chromium',
    trace: 'retain-on-failure',
    video:
      process.env.IW_REVIEW_VIDEO === '1'
        ? { mode: 'on', size: { width: 1440, height: 900 } }
        : 'off',
  },
  webServer: {
    command: 'node scripts/dev.mts',
    url: `${baseURL}/api/health`,
    timeout: 30_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
    env: { LOG_LEVEL: 'silent', INFINITE_WORLDS_BROWSER_TEST: '1' },
  },
})
