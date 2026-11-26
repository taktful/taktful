import { createPlayer, to, type Clock } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const box = within(stage).one('.box');

  // A clock driven by hand, as a test would drive one.
  let now = 0;
  const frames = new Set<(t: number) => void>();
  const timers = new Set<{ at: number; cb: () => void }>();
  const clock: Clock = {
    now: () => now,
    frame(cb) {
      frames.add(cb);
      return () => frames.delete(cb);
    },
    timeout(at, cb) {
      const timer = { at, cb };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const timer of [...timers]) {
      if (timer.at > now) continue;
      timers.delete(timer);
      timer.cb();
    }
    for (const cb of frames) cb(now);
  };

  const player = createPlayer({ clock });
  player.on('frame', ({ time }) =>
    log(`frame at ${time}: ${(box as HTMLElement).style.translate || 'none'}`)
  );

  return {
    controls: {
      'Play at 0': () => {
        player.play(to(box, { x: 400, duration: 1000, ease: 'linear' }));
      },
      '+100 ms': () => advance(100),
      '+250 ms': () => advance(250),
    },
    dispose: () => player.dispose(),
  };
}
