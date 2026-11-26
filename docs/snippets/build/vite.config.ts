import { taktful } from 'taktful/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    taktful({
      // The graphics' folders, when not every folder under src/ with a
      // manifest.ts is one.
      graphics: ['src/lower-third', 'src/ticker'],
      // Two npm packages in one chunk: a renderer fetches one file for them.
      chunks: { merge: [['marked', 'dompurify']] },
    }),
  ],
  server: { port: 4420 },
});
