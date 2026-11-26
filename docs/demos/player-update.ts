import { createPlayer, fromTo } from '@taktful/tempo';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="plate">Ada Lovelace</div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const plate = stage.querySelector<HTMLElement>('.plate')!;
  const player = createPlayer();
  const names = ['Ada Lovelace', 'Grace Hopper', 'Alan Turing'];
  let n = 0;

  return {
    controls: {
      // A button press can land inside the frame window: enter through outside().
      'Next name': () =>
        player.outside(() => {
          const { time } = player.update(() => {
            plate.textContent = names[++n % names.length]!;
          });
          // The update's animation, placed at the time its render ran.
          player.play(
            fromTo(
              plate,
              { backgroundColor: '#3ed6b5' },
              { backgroundColor: '#ffb000', duration: 700 }
            ),
            { at: time }
          );
          log(`rendered at ${time.toFixed(1)}`);
        }),
      'A render that breaks the rule': () =>
        player.outside(() => {
          const { check } = player.update(() => {
            plate.style.backgroundColor = 'red';
          });
          for (const v of check)
            log(
              `violation: ${v.channel} was ${String(v.expected)}, the render set ${String(v.actual)}`
            );
          log(`${check.length} violation(s); the second write put it back`);
        }),
    },
    dispose: () => player.dispose(),
  };
}
