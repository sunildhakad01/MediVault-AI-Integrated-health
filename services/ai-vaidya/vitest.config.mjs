import { defineConfig } from 'vitest/config';

// Unit tests only. The older scripts in tests/*.test.js are run by hand (`node tests/<file>`):
// several call live providers or the running stack.
export default defineConfig({ test: { include: ['tests/unit/**/*.test.{js,ts}'] } });
