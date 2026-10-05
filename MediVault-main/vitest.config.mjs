import { defineConfig } from "vitest/config";

// Component/unit tests for the web app (jsdom). Playwright covers full-page behaviour.
export default defineConfig({
  // tsconfig keeps jsx: "preserve" for Next; tests need the automatic runtime.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.{ts,tsx,js,jsx}"],
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true,
  },
});
