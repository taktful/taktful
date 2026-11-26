import { createPlayer, fromTo } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="plate">Election night</div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const plate = within(stage).one('.plate');
  const player = createPlayer();

  return {
    controls: {
      Play: () => {
        const pb = player.play(
          fromTo(
            plate,
            { x: -300, opacity: 0 },
            { x: 0, opacity: 1, duration: 800, ease: 'outCubic' }
          )
        );
        log(
          `at ${pb.at.toFixed(1)}, duration ${pb.duration}, end ${pb.end.toFixed(1)}`
        );
      },
    },
    dispose: () => player.dispose(),
  };
}
