import { createPlayer, type TempoError } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="plate">rendered 0 times</div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const plate = within(stage).one('.plate')!;
  const player = createPlayer();
  let n = 0;
  const render = () => (plate.textContent = `rendered ${++n} times`);

  return {
    controls: {
      // This rAF callback runs after the player's, inside the frame window.
      'update() from rAF': () =>
        requestAnimationFrame(() => {
          try {
            player.update(render);
          } catch (e) {
            log(`${(e as TempoError).code}: ${(e as Error).message}`);
          }
        }),
      'Through outside()': () =>
        requestAnimationFrame(() => {
          void player.outside(() => {
            const { time } = player.update(render);
            log(`update ran at ${time.toFixed(1)}, after the paint`);
          });
        }),
    },
    dispose: () => player.dispose(),
  };
}
