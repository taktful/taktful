import { createPlayer, hold, loop, marker, seq, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="dot"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const dot = within(stage).one('.dot');
  const player = createPlayer();
  player.on('marker', (m) => log(`${m.name} × ${m.count}`));
  player.play(
    loop(
      seq(
        to(dot, { x: 300, duration: 100, ease: 'linear' }),
        to(dot, { x: 0, duration: 100, ease: 'linear' }),
        marker('tick'),
        hold(300)
      )
    )
  );

  return {
    controls: {
      // A stall: the next frame crosses several ticks, reported once.
      'Block for 1.5 s': () => {
        const until = performance.now() + 1500;
        while (performance.now() < until);
      },
    },
    dispose: () => player.dispose(),
  };
}
