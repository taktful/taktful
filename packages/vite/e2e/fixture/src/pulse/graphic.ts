import { tempoElement } from '@taktful/tempo-adapter';
import { fromTo } from '@taktful/tempo';
import descriptor from './manifest.ts';

/**
 * A box whose render puts a new span in it for every text, and a loop on
 * air that pulses the span's opacity. An update keeps the loop, so after
 * an update the loop goes on animating a span that is out of the page.
 */
export default tempoElement(descriptor, {
  styles: `.box { position: absolute; top: 96px; left: 96px; }`,
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    box.className = 'box';
    graphic.stage.append(box);
    return {
      render(data) {
        const span = document.createElement('span');
        span.textContent = data.text;
        box.replaceChildren(span);
      },
      whileOnAir: () =>
        fromTo(
          box.firstElementChild!,
          { opacity: 0 },
          { opacity: 1, duration: 400, iterations: Infinity }
        ),
      update: () => ({ whileOnAir: 'keep' as const }),
    };
  },
});
