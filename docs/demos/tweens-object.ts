import { createPlayer, timeline } from '@taktful/tempo';
import type { Live } from '../src/harness.ts';

export const html = `<div class="big">0</div><div class="readout"></div>`;

export default function (stage: HTMLElement): Live {
  const big = stage.querySelector('.big')!;
  const readout = stage.querySelector('.readout')!;
  // Any object with numeric properties is a target.
  const gauge = { value: 0, angle: 0 };

  // The player calls draw after every frame's writes, also when nothing
  // plays: render from the object, and touch the page only when a text
  // changes, so the page does no layout at rest.
  const player = createPlayer({
    draw: () => {
      const value = gauge.value.toFixed(1);
      const json = JSON.stringify(gauge);
      if (big.textContent !== value) big.textContent = value;
      if (readout.textContent !== json) readout.textContent = json;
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
