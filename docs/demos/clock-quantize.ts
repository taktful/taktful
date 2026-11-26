import { createPlayer, defaultClock, quantize, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">display rate</span><div class="box a"></div></div>
    <div class="row"><span class="label">10 fps grid</span><div class="box teal b"></div></div>
  </div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const $ = within(stage);
  const smooth = createPlayer();
  // Frames get times on a 10 fps grid; now() is rounded down to it.
  const stepped = createPlayer({
    clock: quantize(defaultClock(), { rate: [10, 1] }),
  });

  return {
    controls: {
      Play: () => {
        smooth.play(
          to($.one('.a'), { x: 400, duration: 1500, ease: 'inOutSine' })
        );
        const pb = stepped.play(
          to($.one('.b'), { x: 400, duration: 1500, ease: 'inOutSine' })
        );
        log(`the stepped one starts at ${pb.at} ms, a grid time`);
      },
      Back: () => {
        smooth.play(to($.one('.a'), { x: 0, duration: 400 }));
        stepped.play(to($.one('.b'), { x: 0, duration: 400 }));
      },
    },
    dispose: () => {
      smooth.dispose();
      stepped.dispose();
    },
  };
}
