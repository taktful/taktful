// The text box with no animation library: CSS transitions, started by a
// class and wrapped by cssTransition(). The stylesheet is the rest state.
import { collectRefs, cssTransition, html, ografElement } from '@taktful/core';
import { defineGraphic } from '@taktful/schema';
import base from '../snippets/engines/manifest.ts';
import look from '../snippets/engines/style.css?inline';

// Non-real time would need a seek() of its own.
const descriptor = defineGraphic({
  ...base,
  id: 'text-box-css',
  supportsNonRealTime: false,
});

const styles = `${look}
.box { opacity: 0; translate: -40px 0; transition: opacity 400ms, translate 400ms ease-in; }
.box.on { opacity: 1; translate: 0 0; transition-duration: 500ms; transition-timing-function: ease-out; }`;

export default ografElement(descriptor, {
  styles,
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

export const updates = [{ text: 'Updated' }, { text: 'One text box' }];
