import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { taktful } from '../../src/index.ts';

const sibling = (path: string) =>
  fileURLToPath(new URL(`../../../${path}`, import.meta.url));

// The project the package's own e2e tests run against: the dev harness on
// `vite dev`, the conformance suite on the built folder. The tempo graphics
// import the tempo adapter and tempo (spool and bobbin its media target),
// which this package does not depend on: aliased here (and in
// tsconfig.json's paths), so the plugin's own test projects, in this
// package's folder, do not resolve them.
export default defineConfig({
  plugins: [taktful()],
  resolve: {
    alias: [
      {
        find: /^@taktful\/tempo-adapter$/,
        replacement: sibling('tempo-adapter/src/index.ts'),
      },
      { find: /^@taktful\/tempo$/, replacement: sibling('tempo/src/index.ts') },
      {
        find: /^@taktful\/tempo\/media$/,
        replacement: sibling('tempo/src/media.ts'),
      },
    ],
  },
});
