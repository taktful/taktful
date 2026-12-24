import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Unit tests only: e2e/ holds Playwright specs, run by `pnpm test:e2e`.
export default defineConfig({
  resolve: {
    alias: {
      // The plugin's own module; a test of the harness mocks it.
      'virtual:taktful/graphics': fileURLToPath(
        new URL('./test/harness/no-graphics.ts', import.meta.url)
      ),
    },
  },
  test: { include: ['test/**/*.test.ts'] },
});
