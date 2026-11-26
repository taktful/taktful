import { createPlayer, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const box = within(stage).one('.box');
  const player = createPlayer();

  const play = (name: string, x: number) => {
    // A later placement beats an earlier one on the channels both write.
    const pb = player.play(
      timeline().to(box, { x, duration: 2000, ease: 'inOutSine' })
    );
    pb.finished.then(({ outcome }) => log(`${name}: ${outcome}`));
  };

  return {
    controls: {
      Right: () => play('right', 400),
      Left: () => play('left', 0),
    },
    dispose: () => player.dispose(),
  };
}
