import { waapiElement } from '@taktful/waapi-adapter';
import descriptor from './manifest.ts';

/** The text fades in over 100 ms per character, and out in 200 ms. */
export default waapiElement(descriptor, {
  styles: '.reel { position: absolute; top: 96px; left: 96px; }',
  url: import.meta.url,
  setup(graphic) {
    const reel = document.createElement('div');
    reel.className = 'reel';
    graphic.stage.append(reel);
    let length = 0;
    return {
      render(data) {
        reel.textContent = data.text;
        length = data.text.length;
      },
      rest: () => [[reel, { opacity: 0 }]],
      take: () => reel.animate([{ opacity: 1 }], 100 * length),
      takeout: () => reel.animate([{ opacity: 0 }], 200),
    };
  },
});
