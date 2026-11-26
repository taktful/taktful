import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The e2e page. `vitest` resolves to a shim, so the page-writing test files
// run unchanged in Chromium (runner.html).
export default defineConfig({
  resolve: {
    alias: {
      vitest: fileURLToPath(new URL('./vitest-shim.ts', import.meta.url)),
    },
  },
});
