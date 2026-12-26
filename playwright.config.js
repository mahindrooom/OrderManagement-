// T-022: browser test of a full night. Run with `npm run test:browser` after `npm --prefix client run build`.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test/browser',
  timeout: 120_000,
  retries: 0,
  workers: 1, // one shared server and clock: specs run one after another
  reporter: [['list'], ...(process.env.GITHUB_ACTIONS ? [['github']] : [])], // failures also show on the run's page
  // Windows Smart App Control blocks Playwright's unsigned Chromium, so on Windows use the installed (signed) Edge; CI on Linux uses Chromium.
  use: { baseURL: 'http://127.0.0.1:4173', trace: 'retain-on-failure', screenshot: 'only-on-failure', ...(process.platform === 'win32' ? { channel: 'msedge' } : {}) },
  webServer: { command: 'node test/browser/server.js', url: 'http://127.0.0.1:4173/api/health', reuseExistingServer: false, timeout: 60_000 },
});
