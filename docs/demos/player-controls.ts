import {
  createPlayer,
  fromTo,
  loop,
  to,
  type Animation,
  type Playback,
} from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const box = within(stage).one('.box');
  const player = createPlayer();
  let pb: Playback | null = null;

  const play = (name: string, anim: Animation) => {
    const mine = player.play(anim);
    mine.finished.then(({ outcome }) => log(`${name} finished: ${outcome}`));
    pb = mine;
  };
  const control = (kind: 'finish' | 'cancel' | 'release') => {
    if (!pb) return;
    pb[kind]();
    log(`${kind}(): state ${pb.state}, end ${pb.end.toFixed(1)}`);
  };

  return {
    controls: {
      Play: () =>
        play(
          'slide',
          to(box, { x: 400, rotate: 180, duration: 3000, ease: 'linear' })
        ),
      Finish: () => control('finish'),
      Cancel: () => control('cancel'),
      Release: () => control('release'),
      'Play loop': () =>
        play(
          'loop',
          loop(fromTo(box, { scale: 1 }, { scale: 1.4, duration: 400 }), {
            yoyo: true,
          })
        ),
    },
    dispose: () => player.dispose(),
  };
}
