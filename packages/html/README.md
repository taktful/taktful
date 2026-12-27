# @taktful/html

A tagged template that makes DOM elements, and typed references to what is in them. It has no dependencies and works on any page.

A graphic on [`taktful`](https://www.npmjs.com/package/taktful) gets these names from there.

## Install

```sh
npm install @taktful/html
```

## Example

```ts
import { collectRefs, html, within } from '@taktful/html';

const names = ['Ada', 'Grace'];
const { list, title } = collectRefs(
  html`<section data-ref="list">
    <h2 data-ref="title"></h2>
    ${names.map((name) => html`<p class="name">${name}</p>`)}
  </section>`,
  { list: HTMLElement, title: HTMLHeadingElement }
);
title.textContent = 'Guests';
document.body.append(list);

// Queries inside one element.
const $ = within(list);
$.one('.name')?.classList.add('first');
console.log($.all('.name').length); // 2
```

## Docs

- [Finding targets](https://taktful.github.io/taktful/#/tweens/within)
- [Setup and hooks](https://taktful.github.io/taktful/#/hooks)
