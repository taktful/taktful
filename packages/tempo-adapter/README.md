# @taktful/tempo-adapter

OGraf graphics animated with [`@taktful/tempo`](https://www.npmjs.com/package/@taktful/tempo): the hooks return tempo timelines, played live and drawn frame by frame for export.

Most projects should install [`taktful`](https://www.npmjs.com/package/taktful) instead, which re-exports this package together with the ones it needs.

## Install

Its peer dependencies are `@taktful/core`, `@taktful/schema` and `@taktful/tempo`, all at the same version as the adapter:

```sh
npm install @taktful/tempo-adapter @taktful/core @taktful/schema @taktful/tempo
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
import { timeline } from '@taktful/tempo';
import { tempoElement } from '@taktful/tempo-adapter';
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

[`@taktful/vite`](https://www.npmjs.com/package/@taktful/vite) builds the folder a renderer opens.

## Docs

- [tempo graphics](https://taktful.github.io/taktful/#/tempo-graphics)
- [Setup and hooks](https://taktful.github.io/taktful/#/hooks)
- [Packages and entries](https://taktful.github.io/taktful/#/packages)
