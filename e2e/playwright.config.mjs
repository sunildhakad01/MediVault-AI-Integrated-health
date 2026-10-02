// Browser E2E (brief Phase 3 gate: no token in any web storage). Runs against
// the dev stack (compose.dev.yml): web on :3000, API on :3002, Mailpit on :8025.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  workers: 1,
  reporter: [['list']],
  outputDir: '../test-results/e2e',
  use: {
    baseURL: process.env.E2E_WEB_URL || 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
