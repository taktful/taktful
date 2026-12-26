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
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/connect.ts'],
    // One for plugin.test.ts, which takes as long as the other files after
    // one another, and one for those: with more, they slow its imports of
    // manifests towards the plugin's own limit of 10 s (issue 1, item 301).
    maxWorkers: 2,
    // Limits for a loaded machine, where tests of well under a second alone
    // went past the default 5 s, and Vite's file watcher takes seconds to
    // report an edit (issue 1, items 99 and 301). Nothing waits for them but
    // a test that fails.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    expect: { poll: { timeout: 60_000 } },
  },
});
