import { defineConfig } from 'vitest/config';

// Integration tests start disposable PostgreSQL containers (Docker required).
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.{js,ts}'],
    pool: 'forks',
    testTimeout: 60_000,
    hookTimeout: 300_000,
  },
});
