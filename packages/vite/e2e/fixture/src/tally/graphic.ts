import { collectRefs, html, UnsupportedError } from '@taktful/core';
import { gsapElement } from '@taktful/gsap-adapter';
import { gsap } from 'gsap';
import descriptor from './manifest.ts';

const styles = `
  .box { position: absolute; top: 54px; left: 96px; padding: 16px 24px;
    background: #111; color: #fff; font: 600 40px/1.2 sans-serif; }
`;

/**
 * A count in a box with a fixed update duration that refuses an odd count
 * on air (issue 1, item 169): the declared 300 ms is timed with data it
 * takes, while the refused data covers the refusal in non-real time.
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
        if (next.count % 2 === 1) {
          throw new UnsupportedError('No odd count on air');
        }
        return {
          in: () =>
            gsap
              .timeline()
              .fromTo(
                refs.box,
                { opacity: 0.5 },
                { opacity: 1, duration: 0.3 }
              ),
        };
      },
    };
  },
});
