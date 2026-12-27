# @taktful/gsap-adapter

OGraf graphics animated with GSAP: the hooks return GSAP timelines, played live and drawn frame by frame for export.

## Install

Its peer dependencies are `gsap`, and `@taktful/core` and `@taktful/schema` at the same version as the adapter:

```sh
npm install @taktful/gsap-adapter @taktful/core @taktful/schema gsap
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
import { gsapElement } from '@taktful/gsap-adapter';
import { gsap } from 'gsap';
import descriptor from './manifest.ts';

export default gsapElement(descriptor, {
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
      rest: () => [[box, { autoAlpha: 0, x: -40 }]],
      take: () =>
        gsap.timeline().to(box, { autoAlpha: 1, x: 0, duration: 0.5 }),
      takeout: () =>
        gsap.timeline().to(box, { autoAlpha: 0, x: 40, duration: 0.4 }),
    };
  },
});
```

[`@taktful/vite`](https://www.npmjs.com/package/@taktful/vite) builds the folder a renderer opens.

## Docs

- [GSAP graphics](https://taktful.github.io/taktful/#/gsap)
- [Setup and hooks](https://taktful.github.io/taktful/#/hooks)
- [Choosing an engine](https://taktful.github.io/taktful/#/engines)
