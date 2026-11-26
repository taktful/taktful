import type { Playback } from '../../src/index.ts';
import { genAnim, int, pick, world } from './gen.ts';
import { rng } from './helpers.ts';
import { live, type LiveRun } from './live.ts';

/** A live run of random commands between irregular frames (§6.4). */

export function randomRun(seed: number) {
  const r = rng(seed);
  const w = world();
  const load = () => {
    Object.assign(w.A, { x: 0, y: 0 });
    Object.assign(w.B, { x: 10, y: -5 });
  };
  const targets = () => [w.A, w.B];
  const run: LiveRun = live(targets);
  const { clock, player } = run;
  const playing: Playback[] = [];
  let t = 0;
  const tryPlay = (depth: number) => {
    try {
      playing.push(player.play(genAnim(r, w, depth)));
    } catch (e) {
      if (!(e instanceof Error && 'code' in e)) throw e;
    }
  };
  for (let step = 0; step < 25; step++) {
    const roll = r();
    if (roll < 0.35) {
      t += r() < 0.1 ? int(r, 2000, 4000) : int(r, 5, 40);
      clock.advance(t);
      // Sometimes a frame stamped before the last command.
      clock.tick(r() < 0.2 ? Math.max(0, t - int(r, 1, 20)) : t);
    } else if (roll < 0.6) {
      tryPlay(2);
    } else if (roll < 0.8 && playing.length) {
      pick(r, playing)[pick(r, ['finish', 'cancel', 'release'] as const)]();
    } else if (roll < 0.85) {
      player.reset();
    } else if (playing.length) {
      void player.after(pick(r, playing), () => tryPlay(1));
    }
  }
  for (let k = 0; k < 5; k++) {
    t += int(r, 10, 300);
    clock.advance(t);
    clock.tick();
  }
  player.dispose();
  return { run, load, targets };
}
