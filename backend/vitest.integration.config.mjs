import { defineConfig } from 'vitest/config';

// Integration tests start disposable PostgreSQL containers (Docker required).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.{js,ts}'],
    pool: 'forks',
    testTimeout: 60_000,
    hookTimeout: 300_000,
    // The global limiter would throttle suites that issue thousands of requests;
    // api-correctness.test.ts switches it back on to test it.
    env: { MV_RATE_LIMITS: 'off' },
  },
});
