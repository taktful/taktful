// The text box as GSAP timelines. rest() lists GSAP vars, set at every
// reset: off air, where the take starts from.
import { collectRefs, html } from '@taktful/core';
import { gsapElement } from '@taktful/gsap-adapter';
import { gsap } from 'gsap';
import descriptor from '../snippets/engines/manifest.ts';
import styles from '../snippets/engines/style.css?inline';

export default gsapElement(descriptor, {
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
      rest: () => [[box, { autoAlpha: 0, x: -40 }]],
      take: () =>
        gsap.timeline().to(box, {
          autoAlpha: 1,
          x: 0,
          duration: 0.5,
          ease: 'power4.out',
        }),
      takeout: () =>
        gsap.timeline().to(box, {
          autoAlpha: 0,
          x: 40,
          duration: 0.4,
          ease: 'power4.in',
        }),
    };
  },
});

export const updates = [{ text: 'Updated' }, { text: 'One text box' }];
