import { createPlayer, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const box = within(stage).one('.box');
  const player = createPlayer();

  const play = () => {
    try {
      const pb = player.play(to(box, { x: '+=150', duration: 2000 }));
      pb.finished.then(({ outcome }) => log(`finished: ${outcome}`));
    } catch (e) {
      log((e as Error).message);
    }
  };

  return {
    controls: {
      Play: play,
      Dispose: () => {
        player.dispose();
        log('disposed: the box stays where it is');
      },
      'Play again': play,
    },
    dispose: () => player.dispose(),
  };
}
