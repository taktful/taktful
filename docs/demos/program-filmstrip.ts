import { createProgram, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { Live } from '../src/harness.ts';

export const html = `
  <div class="frame" style="position: relative; width: 180px; height: 70px; overflow: hidden">
    <div class="plate" style="position: absolute; left: 10px; top: 14px">Result</div>
  </div>
  <div class="strip" style="display: flex; gap: 6px; flex-wrap: wrap; margin-top: 12px"></div>`;

export default function (stage: HTMLElement): Live {
  const $ = within(stage);
  const frame = $.one('.frame')!;
  const strip = $.one('.strip')!;

  // An export places with explicit times and draws any frame, in any order.
  const program = createProgram();
  program.place(
    timeline()
      .from($.one('.plate'), { x: -160, duration: 600, ease: 'outCubic' })
      .to($.one('.plate'), { backgroundColor: '#3ed6b5', duration: 300 }),
    { at: 0 }
  );

  return {
    controls: {
      'Render frames': () => {
        strip.replaceChildren();
        // Every 150 ms, backwards to show that order does not matter.
        for (let t = 900; t >= 0; t -= 150) {
          program.write(t);
          const shot = frame.cloneNode(true) as HTMLElement;
          shot.title = `${t} ms`;
          shot.style.outline = '1px solid #2a2e34';
          strip.prepend(shot);
        }
      },
    },
    dispose: () => program.restore(),
  };
}
