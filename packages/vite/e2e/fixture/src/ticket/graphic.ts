import { tempoElement } from '@taktful/tempo-adapter';
import { timeline } from '@taktful/tempo';
import descriptor from './manifest.ts';

/**
 * The starter's text box as it was on core and the tempo adapter
 * (`a45a0c7c`), smaller: a box that fades in and out, linear, so a frame's
 * opacity follows from its time. The fixture's vite config aliases the
 * adapter and tempo, which this package does not depend on, so the
 * plugin's own test projects do not see them.
 */
export default tempoElement(descriptor, {
  styles: `.box { position: absolute; top: 96px; left: 96px; opacity: 0; }`,
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    box.className = 'box';
    graphic.stage.append(box);
    return {
      render(data) {
        box.textContent = data.text;
      },
      take: () =>
        timeline().to(box, { opacity: 1, duration: 500, ease: 'linear' }),
      takeout: () =>
        timeline().to(box, { opacity: 0, duration: 400, ease: 'linear' }),
    };
  },
});
