import { taktful } from '@taktful/vite';
import { defineConfig } from 'vite';

// A project with no tempo graphic: the plugin from @taktful/vite.
export default defineConfig({
  plugins: [taktful()],
});
