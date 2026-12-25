import { defineConfig, devices } from '@playwright/test';

const contactApiPort = 3001;
const sitePort = 5173;
const e2eKey = process.env.RESEND_API_KEY ?? 're_e2e_test_key';
const e2eInbox = process.env.CONTACT_INBOX_EMAIL ?? 'inbox@example.com';
const e2eFrom = process.env.RESEND_FROM_EMAIL ?? 'from@example.com';

export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'e2e/artifacts/playwright-report' }],
    ['json', { outputFile: 'e2e/artifacts/test-results.json' }],
  ],
  outputDir: 'e2e/artifacts/test-output',
  use: {
    baseURL: `http://127.0.0.1:${sitePort}`,
    trace: 'on-first-retry',
    screenshot: 'on',
    storageState: { cookies: [], origins: [] },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'bun run dev:api',
      url: `http://127.0.0.1:${contactApiPort}/api/contact/status`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...process.env,
        PORT: String(contactApiPort),
        RESEND_API_KEY: e2eKey,
        CONTACT_INBOX_EMAIL: e2eInbox,
        RESEND_FROM_EMAIL: e2eFrom,
      },
    },
    {
      // Built Worker + prerendered assets so `html_handling: drop-trailing-slash`
      // and `not_found_handling: 404-page` can serve `/contact` during E2E.
      command: `bun run build && bunx wrangler dev --ip 127.0.0.1 --port ${sitePort} --show-interactive-dev-session=false --var RESEND_API_KEY:${e2eKey} --var CONTACT_INBOX_EMAIL:${e2eInbox} --var RESEND_FROM_EMAIL:${e2eFrom}`,
      url: `http://127.0.0.1:${sitePort}`,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      env: {
        ...process.env,
        RESEND_API_KEY: e2eKey,
        CONTACT_INBOX_EMAIL: e2eInbox,
        RESEND_FROM_EMAIL: e2eFrom,
      },
    },
  ],
});
