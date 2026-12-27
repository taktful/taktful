# @taktful/vite

The Vite plugin for taktful's OGraf graphics. It builds a project's graphics into one folder that an OGraf renderer opens, and serves a page to run them in while you write them. The package also has Playwright helpers: an OGraf conformance suite, a comparison of live playout with export, screenshots, thumbnails and soak tests.

A project on [`taktful`](https://www.npmjs.com/package/taktful) gets it as `taktful/vite`, and the helpers as `taktful/testing`, `taktful/conformance` and `taktful/soak`.

## Install

Its peer dependencies are `vite`, and `@playwright/test` if you use the test helpers:

```sh
npm install --save-dev @taktful/vite vite @playwright/test
```

## Example

```ts
// vite.config.ts
import { taktful } from '@taktful/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  // Every folder under src/ with a manifest.ts and a graphic.ts.
  plugins: [taktful()],
});
```

`npx vite` serves the graphics, and `npx vite build` writes `dist/`.

## Docs

- [Build and dev server](https://taktful.github.io/taktful/#/build)
- [Testing graphics](https://taktful.github.io/taktful/#/testing)
- [Thumbnails](https://taktful.github.io/taktful/#/thumbnails)
- [Soak tests](https://taktful.github.io/taktful/#/soak)
