import { defineConfig } from 'vite';

// The taktful docs. Demos import the packages by their names, which resolve
// to the workspace's source, so the site always shows the code as it is.
export default defineConfig({
  base: './',
  // Reachable by tailnet name when served with --host.
  server: { allowedHosts: ['.ts.net'] },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // Every page's HTML is in the main chunk, since the filter searches the
    // section titles of all of them: over Vite's 500 kB once the site
    // covers all of taktful (about 150 kB gzipped).
    chunkSizeWarningLimit: 1000,
  },
});
