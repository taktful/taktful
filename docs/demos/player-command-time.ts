import { createPlayer, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const box = within(stage).one('.box');
  const player = createPlayer();

  const step = (label: string, at?: number) => {
    try {
      const pb = player.play(to(box, { x: '+=40', duration: 300 }), { at });
      log(`${label}: placed at ${pb.at.toFixed(3)}`);
    } catch (e) {
      log(`${label}: ${(e as Error).message}`);
    }
  };

  return {
    controls: {
      'Play now': () => step('now'),
      'Play 50 ms ago': () => step('50 ms ago', performance.now() - 50),
      'Play 50 ms ahead': () => step('50 ms ahead', performance.now() + 50),
    },
    dispose: () => player.dispose(),
  };
}
