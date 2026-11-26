import { createPlayer, from, loop, to, type Playback } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `
  <div class="row">
    <div class="plate">Live from the count</div>
    <div class="dot" style="background: var(--tally)"></div>
  </div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const $ = within(stage);
  const plate = $.one('.plate');
  const dot = $.one('.dot');
  const player = createPlayer();
  let takes = 0;

  return {
    controls: {
      Take: () => {
        const id = ++takes;
        player.reset();
        const take = player.play(
          from([plate, dot], {
            x: -300,
            opacity: 0,
            duration: 700,
            ease: 'outCubic',
          })
        );
        log(`take ends at ${take.end.toFixed(1)}`);

        // Exactly at the take's end, however late the frame is.
        let pulse: Playback | undefined;
        player.after(take, (t) => {
          pulse = player.play(
            loop(to(dot, { scale: 1.6, duration: 400 }), { yoyo: true })
          );
          log(`pulse placed at ${t.toFixed(1)}`);
        });

        // An auto-out 2.5 s later. An after cannot be cancelled, so a newer
        // take makes this one do nothing.
        player.after(take.end + 2500, (t) => {
          if (id !== takes) return;
          pulse?.release();
          player.play(to([plate, dot], { opacity: 0, duration: 400 }));
          log(`auto-out at ${t.toFixed(1)}`);
        });
      },
    },
    dispose: () => player.dispose(),
  };
}
