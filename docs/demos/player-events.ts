import { createPlayer, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `
  <div class="row"><div class="box"></div></div>
  <div class="readout"></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const $ = within(stage);
  const box = $.one('.box');
  const readout = $.one('.readout')!;
  let broken = false;
  const player = createPlayer({
    draw: () => {
      if (broken) throw new Error('the canvas is gone');
    },
  });

  let frames = 0;
  player.on('frame', ({ time, gap }) => {
    frames++;
    readout.textContent = `frame ${frames} at ${time.toFixed(1)} ms, gap ${gap.toFixed(1)} ms`;
  });
  player.on('error', (e) => log(`error: ${(e as Error).message}`));
  player.on('warning', (message) => log(`warning: ${message}`));

  return {
    controls: {
      // NaN between 0.5 and 0.6: the box drops back to its baseline there.
      'Play a flawed ease': () =>
        player.play(
          to(box, {
            x: 400,
            duration: 1500,
            ease: (p) => (p > 0.5 && p < 0.6 ? NaN : p),
          })
        ),
      'Break draw': () => (broken = true),
      'Mend draw': () => (broken = false),
    },
    dispose: () => player.dispose(),
  };
}
