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

  player.on('error', (e) => log(`error: ${(e as Error).message}`));
  player.on('warning', (message) => log(`warning: ${message}`));

  return {
    controls: {
      // NaN between 0.5 and 0.6: the box drops back to its baseline there.
      'Play a flawed ease': () => {
        const pb = player.play(
          to(box, {
            x: 400,
            duration: 1500,
            ease: (p) => (p > 0.5 && p < 0.6 ? NaN : p),
          })
        );
        // 'frame' comes after every frame, playing or not. This listens
        // until the playback has settled, so the readout is written only
        // while something plays.
        let frames = 0;
        const off = player.on('frame', ({ time, gap }) => {
          frames++;
          readout.textContent = `frame ${frames} at ${time.toFixed(1)} ms, gap ${gap.toFixed(1)} ms`;
        });
        void pb.finished.then(off);
      },
      'Break draw': () => (broken = true),
      'Mend draw': () => (broken = false),
    },
    dispose: () => player.dispose(),
  };
}
