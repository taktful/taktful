import { createPlayer, to } from '@taktful/tempo';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const box = stage.querySelector<HTMLElement>('.box')!;
  const player = createPlayer();
  player.play(to(box, { x: 200, opacity: 0.4, duration: 600 }));

  return {
    controls: {
      // Not allowed: the player owns opacity now.
      'Host writes opacity': () => {
        box.style.opacity = '1';
        log('host set opacity to 1');
      },
      'check()': () => {
        const found = player.check();
        for (const v of found)
          log(
            `${v.channel}: wrote ${String(v.expected)}, found ${String(v.actual)}`
          );
        if (found.length === 0) log('no violations');
      },
      'invalidate()': () => {
        player.invalidate(box);
        player.write();
        log(`rewritten: opacity ${box.style.opacity}`);
      },
    },
    dispose: () => player.dispose(),
  };
}
