import { taktful } from 'taktful/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [taktful()],
  server: { port: 4420 },
});
