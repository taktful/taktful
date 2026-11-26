import { createPlayer, timeline } from '@taktful/tempo';
import type { Live } from '../src/harness.ts';

export const html = `<div class="big">0</div><div class="readout"></div>`;

export default function (stage: HTMLElement): Live {
  const big = stage.querySelector('.big')!;
  const readout = stage.querySelector('.readout')!;
  // Any object with numeric properties is a target.
  const gauge = { value: 0, angle: 0 };

  // The player calls draw after each frame's writes: render from the object.
  const player = createPlayer({
    draw: () => {
      big.textContent = gauge.value.toFixed(1);
      readout.textContent = JSON.stringify(gauge);
    },
  });

  return {
    controls: {
      Play: () => {
        player.play(
          timeline().to(gauge, { value: 99.9, angle: 360, duration: 1500 })
        );
      },
      Reset: () => player.reset(),
    },
    dispose: () => player.dispose(),
  };
}
