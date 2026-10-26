import { randomBytes } from 'node:crypto';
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
    // A throwaway key-encryption key per run: the test process derives CSRF tokens and seals
    // fixtures with it, and must never fall back to a developer's backend/.env key.
    // Request lines would flood the output (thousands of requests); failures still log.
    env: { ...ISOLATED_ENV, MV_RATE_LIMITS: 'off', MV_KEK: randomBytes(32).toString('base64'), LOG_LEVEL: 'fatal' },
  },
});
