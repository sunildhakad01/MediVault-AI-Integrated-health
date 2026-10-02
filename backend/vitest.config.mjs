import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{js,ts}'],
    // Each file gets its own process so require-cache mocks never leak between files.
    pool: 'forks',
    isolate: true,
  },
});
