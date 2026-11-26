import { createPlayer, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">inline style</span><div class="box a" style="opacity: 1"></div></div>
    <div class="row"><span class="label">stylesheet</span><div class="box teal b"></div></div>
  </div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const $ = within(stage);
  const player = createPlayer({ strict: true });

  // A to() captures its start, so strict wants an inline baseline.
  const fade = (box: Element | null) => {
    try {
      player.play(to(box, { opacity: 0.2, duration: 600 }));
      log('placed');
    } catch (e) {
      log((e as Error).message);
    }
  };

  return {
    controls: {
      'Fade the inline one': () => fade($.one('.a')),
      'Fade the stylesheet one': () => fade($.one('.b')),
    },
    dispose: () => player.dispose(),
  };
}
