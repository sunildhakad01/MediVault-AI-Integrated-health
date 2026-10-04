import { defineConfig } from 'vitest/config';
import { ISOLATED_ENV } from './tests/helpers/isolated-env.mjs';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{js,ts}'],
    exclude: ['tests/integration/**', 'node_modules/**'],
    // Each file gets its own process so require-cache mocks never leak between files.
    pool: 'forks',
    isolate: true,
    env: ISOLATED_ENV,
  },
});
