import { preloadImage } from 'taktful';
import { chain, waapiElement } from '@taktful/waapi-adapter';
import tokens from '../shared/tokens.css?inline';
import styles from './style.css?inline';
import descriptor from './manifest.ts';

const easeOut = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const easeIn = 'cubic-bezier(0.6, 0, 0.8, 0.2)';

/**
 * A graphic without an animation library, on the Web Animations API. The
 * hooks are those of any graphic, and return what `element.animate()`
 * returns.
 *
 * `rest()` gives the rest state as inline styles, so an animation needs
 * only the state it goes to: it starts from what is shown. An animation
 * fills forwards unless it says otherwise, and every reset cancels them,
 * back to the rest state.
 */
export default waapiElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const image = document.createElement('img');
    image.alt = '';
    graphic.stage.append(image);

    return {
      prepare: (data, signal) =>
        preloadImage(graphic.assetUrl(data.image), { signal }),

      render(data) {
        image.className = `logo ${data.corner}`;
        image.style.setProperty('--size', `${data.size}px`);
        const src = graphic.assetUrl(data.image);
        if (image.getAttribute('src') !== src) image.setAttribute('src', src);
      },

      rest: () => [
        [image, { opacity: 0, transform: 'scale(0.6) rotate(-8deg)' }],
      ],

      // In two beats: it fades in, small and tilted, then turns upright as
      // it grows. chain() starts the turn when the fade ends, here 100 ms
      // before (the gap), by adding to its delay: 300 + 400 - 100, the
      // 600 ms the manifest declares. Until its turn the transform is the
      // rest state's.
      take: (_step, data) =>
        chain(
          [
            image.animate([{ opacity: data.opacity }], {
              duration: 300,
              easing: 'ease-out',
            }),
            image.animate([{ transform: 'none' }], {
              duration: 400,
              easing: easeOut,
            }),
          ],
          -100
        ),

      takeout: () =>
        image.animate([{ opacity: 0, transform: 'scale(0.8)' }], {
          duration: 400,
          easing: easeIn,
        }),

      // Only the opacity changed: animate it in place. Otherwise out and in.
      update: (prev, next) =>
        prev.image === next.image &&
        prev.corner === next.corner &&
        prev.size === next.size
          ? { in: () => image.animate([{ opacity: next.opacity }], 300) }
          : undefined,

      actions: {
        // No fill: when it ends, the on-air state shows again underneath.
        pulse: () =>
          image.animate(
            [
              { transform: 'none' },
              { transform: 'scale(1.18)' },
              { transform: 'none' },
            ],
            { duration: 600, easing: 'ease-in-out', fill: 'none' }
          ),
      },
    };
  },
});
