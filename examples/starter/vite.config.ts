import { taktful } from 'taktful/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  // Finds the graphics: every directory in src/ with a manifest.ts.
  plugins: [taktful()],
  server: { port: 4410 },
});
