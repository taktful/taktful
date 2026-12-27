# @taktful/core

The part of taktful every OGraf graphic uses, whatever animates it: the custom element, the action queue, the graphic's data and steps, and non-real-time rendering.

A graphic animated with tempo gets it from [`taktful`](https://www.npmjs.com/package/taktful). Install it by itself for a graphic with no animation library, with GSAP or Web Animations (through their adapters), or to write an adapter for another library.

## Install

```sh
npm install @taktful/core @taktful/schema
```

## Example

A text box animated with CSS transitions:

```ts
// src/text-box/manifest.ts
import { defineGraphic, gdd } from '@taktful/schema';

export default defineGraphic({
  id: 'text-box',
  name: 'Text box',
  stepCount: 1,
  supportsNonRealTime: false,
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
import { collectRefs, cssTransition, html, ografElement } from '@taktful/core';
import descriptor from './manifest.ts';

export default ografElement(descriptor, {
  styles: `
    .box { opacity: 0; transition: opacity 400ms; }
    .box.on { opacity: 1; transition-duration: 500ms; }
  `,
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
      take: () => cssTransition(box, () => box.classList.add('on')),
      takeout: () => cssTransition(box, () => box.classList.remove('on')),
    };
  },
});
```

[`@taktful/vite`](https://www.npmjs.com/package/@taktful/vite) builds the folder a renderer opens.

## Docs

- [No animation library](https://taktful.github.io/taktful/#/no-library)
- [Setup and hooks](https://taktful.github.io/taktful/#/hooks)
- [Non-real time](https://taktful.github.io/taktful/#/non-real-time)
- [An element of your own](https://taktful.github.io/taktful/#/own-element)
- [Writing an adapter](https://taktful.github.io/taktful/#/adapters)
