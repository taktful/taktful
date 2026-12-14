import { preloadImage } from '@taktful/core';
import { tempoElement } from '@taktful/tempo-adapter';
import { timeline } from '@taktful/tempo';
import descriptor from './manifest.ts';

/**
 * A frame that fades in and out, with the data's image and code in it when
 * there are. `prepare()` preloads them; `render()` makes a new `<img>` for
 * each every time, as wide as the frame and as high as its natural size
 * gives, so an image not yet loaded is 0 px high.
 */
export default tempoElement(descriptor, {
  styles: `.frame { position: absolute; top: 96px; left: 96px; width: 320px; opacity: 0; }
.frame img { display: block; width: 100%; }`,
  url: import.meta.url,
  setup(graphic) {
    const frame = document.createElement('div');
    frame.className = 'frame';
    graphic.stage.append(frame);
    /** The data's paths shown, in order. */
    const paths = (data: { image?: string; code?: string }) =>
      [data.image, data.code].filter((path): path is string => Boolean(path));
    return {
      prepare: async (data, signal) => {
        // With preload off, only the image in the stage loads the URL.
        if (!data.preload) return;
        await Promise.all(
          paths(data).map((path) =>
            preloadImage(graphic.assetUrl(path), {
              signal,
              budget: graphic.loadBudget,
            })
          )
        );
      },
      render(data) {
        frame.replaceChildren(
          ...paths(data).map((path) => {
            const img = document.createElement('img');
            img.src = graphic.assetUrl(path);
            return img;
          })
        );
      },
      take: () =>
        timeline().to(frame, { opacity: 1, duration: 500, ease: 'linear' }),
      takeout: () =>
        timeline().to(frame, { opacity: 0, duration: 400, ease: 'linear' }),
    };
  },
});
