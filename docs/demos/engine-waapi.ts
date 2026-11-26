// The text box as Web Animations: each hook returns what element.animate()
// returns. rest() is inline styles, applied at every reset after the
// animations are cancelled.
import { collectRefs, cssEase, html } from '@taktful/core';
import { waapiElement } from '@taktful/waapi-adapter';
import descriptor from '../snippets/engines/manifest.ts';
import styles from '../snippets/engines/style.css?inline';

export default waapiElement(descriptor, {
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
      rest: () => [[box, { opacity: 0, transform: 'translateX(-40px)' }]],
      // From what is shown, the rest state, to this.
      take: () =>
        box.animate([{ opacity: 1, transform: 'none' }], {
          duration: 500,
          easing: cssEase['power4.out'],
        }),
      takeout: () =>
        box.animate([{ opacity: 0, transform: 'translateX(40px)' }], {
          duration: 400,
          easing: cssEase['power4.in'],
        }),
    };
  },
});

export const updates = [{ text: 'Updated' }, { text: 'One text box' }];
