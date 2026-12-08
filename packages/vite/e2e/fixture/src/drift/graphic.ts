import { tempoElement } from '@taktful/tempo-adapter';
import { UnsupportedError } from '@taktful/core';
import { timeline } from '@taktful/tempo';
import descriptor from './manifest.ts';

/**
 * A count in a box with a slow, linear take, which refuses a new count
 * while the take is under way, read from the frame (issue 1, item 167).
 * The take lasts `takeMs`.
 * The fixture's vite config aliases the adapter and tempo, as for the
 * ticket.
 */
export default tempoElement(descriptor, {
  styles: `.box { position: absolute; top: 96px; left: 96px; opacity: 0; }`,
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    box.className = 'box';
    graphic.stage.append(box);
    let takeMs = 0;
    return {
      render(data) {
        box.textContent = String(data.count);
        takeMs = data.takeMs;
      },
      take: () =>
        timeline().to(box, { opacity: 1, duration: takeMs, ease: 'linear' }),
      takeout: () =>
        timeline().to(box, { opacity: 0, duration: 200, ease: 'linear' }),
      update: (prev, next) => {
        if (
          next.count !== prev.count &&
          Number(getComputedStyle(box).opacity) < 0.9
        ) {
          throw new UnsupportedError('Take still in progress');
        }
        return {};
      },
    };
  },
});
