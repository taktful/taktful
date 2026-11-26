import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The tempo docs. Demos import the library by its package name, which
// resolves to the source, so the site always shows the library as it is.
const src = (path: string) =>
  fileURLToPath(new URL(`../src/${path}`, import.meta.url));
const html = fileURLToPath(new URL('../../html/src/index.ts', import.meta.url));

export default defineConfig({
  base: './',
  resolve: {
    // The docs import by the published names, @taktful/*; here they are the
    // workspace's packages, from source.
    alias: [
      { find: /^@taktful\/tempo$/, replacement: src('index.ts') },
      { find: '@taktful/tempo/split', replacement: src('split.ts') },
      { find: '@taktful/tempo/shader', replacement: src('shader.ts') },
      { find: '@taktful/tempo/ease', replacement: src('ease-factories.ts') },
      { find: '@taktful/tempo/path', replacement: src('path.ts') },
      { find: '@taktful/tempo/text', replacement: src('text.ts') },
      { find: '@taktful/tempo/motion', replacement: src('motion.ts') },
      { find: /^@taktful\/html$/, replacement: html },
    ],
  },
  // Reachable by tailnet name when served with --host.
  server: { allowedHosts: ['.ts.net'] },
  build: { outDir: 'dist', emptyOutDir: true },
});
