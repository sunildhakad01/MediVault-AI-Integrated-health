// Browser E2E (brief Phase 3 gate: no token in any web storage). Runs against
// the dev stack (compose.dev.yml): web on :3000, API on :3002, Mailpit on :8025.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  workers: 1,
  // The HTML report is one self-contained file (V1 evidence: copied to docs/validation/reports/e2e-<date>.html).
  reporter: [['list'], ['html', { outputFolder: '../test-results/e2e-html', open: 'never' }], ['json', { outputFile: '../test-results/e2e-results.json' }]],
  outputDir: '../test-results/e2e',
  use: {
    baseURL: process.env.E2E_WEB_URL || 'http://localhost:3000',
    trace: 'retain-on-failure',
    // Colour transitions off (`motion-reduce:transition-none`): axe measures the colours a screen
    // settles on, not a button half-way through its 150 ms fade (N-89).
    reducedMotion: 'reduce',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
