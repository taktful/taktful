import { collectRefs, html, UnsupportedError } from '@taktful/core';
import { gsapElement } from '@taktful/gsap-adapter';
import { gsap } from 'gsap';
import descriptor from './manifest.ts';

const styles = `
  .box { position: absolute; top: 54px; left: 96px; padding: 16px 24px;
    background: #111; color: #fff; font: 600 40px/1.2 sans-serif; }
`;

/**
 * A count in a box that refuses a new count on air (issue 1, item 167).
 * The count 2 is refused with the render type in the message, so live's
 * refusal and export's differ.
 */
export default gsapElement(descriptor, {
  styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(html`<div data-ref="box" class="box"></div>`, {
      box: HTMLDivElement,
    });
    graphic.stage.append(refs.box);
    return {
      render(data) {
        refs.box.textContent = String(data.count);
      },
      rest: () => [[refs.box, { opacity: 0 }]],
      take: () => gsap.timeline().to(refs.box, { opacity: 1, duration: 0.3 }),
      takeout: () =>
        gsap.timeline().to(refs.box, { opacity: 0, duration: 0.2 }),
      update: (prev, next) => {
        if (next.count === prev.count) return {};
        throw new UnsupportedError(
          next.count === 2
            ? `No new count on air (${graphic.renderType})`
            : 'No new count on air'
        );
      },
    };
  },
});
