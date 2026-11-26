import { createPlayer, timeline, type Playback } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const box = within(stage).one('.box');
  const player = createPlayer();
  player.on('marker', (m) =>
    log(
      `${m.name} ${JSON.stringify(m.data)} at ${m.time.toFixed(1)}` +
        (m.count > 1 ? `, crossed ${m.count} times` : '') +
        (m.skipped ? ', skipped' : '')
    )
  );
  let pb: Playback | undefined;

  return {
    controls: {
      Play: () => {
        pb = player.play(
          timeline({ defaults: { duration: 1000, ease: 'linear' } })
            .to(box, { x: 200 })
            .marker('half', { lap: 1 })
            .to(box, { x: 400 })
            .marker('end', { lap: 2 })
        );
      },
      // finish() reports what it jumps over, with skipped: true.
      Finish: () => pb?.finish(),
    },
    dispose: () => player.dispose(),
  };
}
