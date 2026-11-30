import { tempoElement } from '@taktful/tempo-adapter';
import { timeline } from '@taktful/tempo';
import descriptor from './manifest.ts';

/**
 * A box the take fades in, whose render sets an inline margin when `x` is
 * set and clears it otherwise. Export renders a later update's data first,
 * so its box has `style=""` from the start, where live's has no attribute.
 */
export default tempoElement(descriptor, {
  styles: `.box { position: absolute; top: 96px; left: 96px; opacity: 0;
    width: 64px; height: 64px; background: red; }`,
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    box.className = 'box';
    box.id = 'a';
    graphic.stage.append(box);
    return {
      render(data) {
        box.style.marginTop = data.x ? '1px' : '';
      },
      take: () =>
        timeline().to(box, { opacity: 1, duration: 400, ease: 'linear' }),
      takeout: () =>
        timeline().to(box, { opacity: 0, duration: 300, ease: 'linear' }),
    };
  },
});
