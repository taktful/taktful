import { waapiElement } from '@taktful/waapi-adapter';
import descriptor from './manifest.ts';

/** The animation-fill-mode of each box, also its class. */
const fills = ['none', 'forwards', 'backwards', 'both'] as const;

/**
 * Four boxes at opacity 1, and a take that starts a CSS animation on each
 * (opacity 0.25 to 0.75, after a delay of 1 s) and returns them, the same
 * but for its `animation-fill-mode`. The CSS's fill shows in the opacity:
 * 0.25 in the delay with a backwards fill, 0.75 after the end with a
 * forwards fill, else 1. Each box keeps what the take returned for it as
 * `returned`, for the test to read once a finished one without a forwards
 * fill has dropped out of `getAnimations()`. The takeout takes the class
 * off, which ends them.
 */
export default waapiElement(descriptor, {
  styles: `
    .box { opacity: 1; }
    .box.on { animation: fade 200ms linear 1s; }
    ${fills.map((fill) => `.box.on.${fill} { animation-fill-mode: ${fill}; }`).join('\n')}
    @keyframes fade { from { opacity: 0.25; } to { opacity: 0.75; } }
  `,
  url: import.meta.url,
  setup(graphic) {
    const boxes = fills.map((fill) => {
      const box = document.createElement('div');
      box.className = `box ${fill}`;
      box.textContent = fill;
      return box;
    });
    graphic.stage.append(...boxes);
    return {
      take: () => {
        // Off and on again, with a style read between: started anew.
        for (const box of boxes) box.classList.remove('on');
        void graphic.stage.offsetWidth;
        for (const box of boxes) box.classList.add('on');
        return boxes.flatMap(
          (box) =>
            Object.assign(box, { returned: box.getAnimations() }).returned
        );
      },
      takeout: () => {
        for (const box of boxes) box.classList.remove('on');
        return [];
      },
    };
  },
});
