import { createPlayer, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `
  <div class="row"><div class="box"></div><div class="box"></div><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const boxes = within(stage).all('.box');
  const player = createPlayer();

  return {
    controls: {
      Play: () => {
        const pb = player.play(
          to(boxes, {
            y: -40,
            backgroundColor: '#3ed6b5',
            duration: 600,
            stagger: 300,
          })
        );
        pb.finished.then(({ outcome }) => log(`playback: ${outcome}`));
      },
      // Back to the stylesheet's look; running playbacks are cancelled.
      Reset: () => player.reset(),
    },
    dispose: () => player.dispose(),
  };
}
