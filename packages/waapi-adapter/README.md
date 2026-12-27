# @taktful/waapi-adapter

OGraf graphics animated with the Web Animations API: the hooks return what `element.animate()` returns, played live and drawn frame by frame for export. No animation library is loaded.

## Install

Its peer dependencies are `@taktful/core` and `@taktful/schema`, at the same version as the adapter:

```sh
npm install @taktful/waapi-adapter @taktful/core @taktful/schema
```

## Example

```ts
// src/text-box/manifest.ts
import { defineGraphic, gdd } from '@taktful/schema';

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
import { collectRefs, html } from '@taktful/core';
import { waapiElement } from '@taktful/waapi-adapter';
import descriptor from './manifest.ts';

export default waapiElement(descriptor, {
  styles: `.box { background: #fff; }`,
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
      // Off air: where the take starts.
      rest: () => [[box, { opacity: 0, transform: 'translateX(-40px)' }]],
      take: () =>
        box.animate([{ opacity: 1, transform: 'none' }], { duration: 500 }),
      takeout: () => box.animate([{ opacity: 0 }], { duration: 400 }),
    };
  },
});
```

[`@taktful/vite`](https://www.npmjs.com/package/@taktful/vite) builds the folder a renderer opens.

## Docs

- [Web Animations graphics](https://taktful.github.io/taktful/#/waapi)
- [Setup and hooks](https://taktful.github.io/taktful/#/hooks)
- [Choosing an engine](https://taktful.github.io/taktful/#/engines)
