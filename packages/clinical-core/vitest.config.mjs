import { defineConfig } from 'vitest/config';

// Gate 9: 100 % branch coverage on calc/** (brief §6 Phase 9, V4). Golden values come from
// brief §8.2 / §8.4 only.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/index.ts', 'src/**/types.ts'],
      reporter: ['text-summary', 'json-summary'],
      reportsDirectory: 'coverage',
      thresholds: {
        'src/calc/**': { branches: 100, functions: 100, lines: 100, statements: 100 },
        'src/rx/**': { branches: 95, functions: 100, lines: 100, statements: 100 },
      },
    },
  },
});
