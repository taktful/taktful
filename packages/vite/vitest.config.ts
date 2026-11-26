import { defineConfig } from 'vitest/config';

// Unit tests only: e2e/ holds Playwright specs, run by `pnpm test:e2e`.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'] },
});
