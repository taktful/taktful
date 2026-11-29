import {
  fromTo,
  html,
  preloadImage,
  steps,
  tempoElement,
  timeline,
} from 'taktful';
import { defineGraphic, gdd } from 'taktful/schema';
import sheetUrl from './spinner.png?url';

// A 12-frame loop as one image, its frames side by side, 64 px each. A
// tween steps the image along behind a 64 px window: exact in export, as
// any tween is, with no video to keep in time.
const FRAMES = 12;
const WIDTH = 64;

const descriptor = defineGraphic({
  id: 'spinner',
  name: 'Spinner',
  supportsNonRealTime: true,
  schema: gdd.object({}),
});

export default tempoElement(descriptor, {
  styles: `.window { width: ${WIDTH}px; overflow: hidden; opacity: 0; }`,
  url: import.meta.url,
  setup(graphic) {
    const sheet = html`<img src=${sheetUrl} alt="" />`;
    const box = html`<div class="window">${sheet}</div>`;
    graphic.stage.append(box);
    return {
      // The sheet decoded before the first take or export frame.
      build: async () =>
        void (await preloadImage(sheetUrl, { budget: graphic.loadBudget })),
      take: () => timeline().to(box, { opacity: 1, duration: 200 }),
      // From the first frame to the last, each shown for 40 ms: 'none'
      // gives both ends a step of their own.
      whileOnAir: () =>
        fromTo(
          sheet,
          { x: 0 },
          {
            x: -(FRAMES - 1) * WIDTH,
            duration: FRAMES * 40,
            ease: steps(FRAMES, 'none'),
            iterations: Infinity,
          }
        ),
      takeout: () => timeline().to(box, { opacity: 0, duration: 200 }),
    };
  },
});
