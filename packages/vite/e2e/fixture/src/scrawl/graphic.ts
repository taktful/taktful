import { tempoElement } from '@taktful/tempo-adapter';
import { timeline } from '@taktful/tempo';
import descriptor from './manifest.ts';

/**
 * The ticket's box, whose take writes the box's width itself, outside the
 * animation it returns: issue 1, item 52's case.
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
      take: () => {
        (graphic.stage.firstElementChild as HTMLElement).style.width = 'auto';
        return timeline().to(box, {
          opacity: 1,
          duration: 500,
          ease: 'linear',
        });
      },
      takeout: () =>
        timeline().to(box, { opacity: 0, duration: 400, ease: 'linear' }),
    };
  },
});
