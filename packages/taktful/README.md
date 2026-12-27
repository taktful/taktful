# taktful

TypeScript for writing OGraf graphics: the HTML graphics an OGraf renderer loads and drives. You write a `setup()` that builds the graphic's DOM and returns its animations. taktful writes the rest of the component: the OGraf actions, steps, updates, `skipAnimation` and rendering frame by frame for video export. A Vite plugin builds the folder a renderer opens, and Playwright helpers test it.

This package re-exports the `@taktful/*` packages that a graphic animated with tempo uses.

## Install

A new project, with one graphic, a dev server, a build and tests:

```sh
npm create taktful my-graphics
```

In a project of your own:

```sh
npm install --save-dev taktful vite @playwright/test
```

## Example

A graphic is a folder under `src/` with a manifest and an element:

```ts
// src/text-box/manifest.ts
import { defineGraphic, gdd } from 'taktful/schema';

export default defineGraphic({
  id: 'text-box',
  name: 'Text box',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({
    text: gdd.singleLine({ label: 'Text', default: 'Hello' }),
  }),
  actionDurations: [
    { type: 'playAction', duration: 500 },
    { type: 'stopAction', duration: 400 },
    { type: 'updateAction', duration: 900 },
  ],
});
```

```ts
// src/text-box/graphic.ts
import { collectRefs, html, tempoElement, timeline } from 'taktful';
import descriptor from './manifest.ts';

export default tempoElement(descriptor, {
  styles: `.box { opacity: 0; translate: -40px 0; }`,
  url: import.meta.url,
  setup(graphic) {
    const { box } = collectRefs(html`<div data-ref="box" class="box"></div>`, {
      box: HTMLDivElement,
    });
    graphic.stage.append(box);
    return {
      render(data) {
        box.textContent = data.text;
      },
      take: () => timeline().to(box, { opacity: 1, x: 0, duration: 500 }),
      takeout: () => timeline().to(box, { opacity: 0, x: 40, duration: 400 }),
    };
  },
});
```

The plugin finds the graphics. `npx vite` serves them, and `npx vite build` writes the folder a renderer opens:

```ts
// vite.config.ts
import { taktful } from 'taktful/vite';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [taktful()] });
```

## Docs

- [Your first graphic](https://taktful.github.io/taktful/#/first-graphic)
- [Setup and hooks](https://taktful.github.io/taktful/#/hooks)
- [Testing graphics](https://taktful.github.io/taktful/#/testing)
- [Packages and entries](https://taktful.github.io/taktful/#/packages)
- [Changes](https://taktful.github.io/taktful/#/changes)
