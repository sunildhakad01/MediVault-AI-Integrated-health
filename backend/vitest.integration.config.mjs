import { defineConfig } from 'vitest/config';
import { ISOLATED_ENV } from './tests/helpers/isolated-env.mjs';

// Integration tests start disposable PostgreSQL containers (Docker required).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.{js,ts}'],
    pool: 'forks',
    // Each file starts its own PostgreSQL container; more than two at once starves Docker's
    // port forwarding on a developer machine (connections refused mid-test).
    maxWorkers: 2,
    testTimeout: 60_000,
    hookTimeout: 300_000,
    // The global limiter would throttle suites that issue thousands of requests;
    // api-correctness.test.ts switches it back on to test it.
    // Provider settings are blanked (tests/helpers/isolated-env.mjs).
    env: { ...ISOLATED_ENV, MV_RATE_LIMITS: 'off' },
  },
});
