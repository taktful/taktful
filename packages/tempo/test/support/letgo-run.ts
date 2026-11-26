import {
  at,
  createProgram,
  fromTo,
  marker,
  par,
  reverse,
  seq,
  timeline,
  to,
  warp,
  type Animation,
  type Playback,
} from '../../src/index.ts';
import { nextUp } from '../../src/clock.ts';
import type { Placement } from '../../src/model.ts';
import { genAnim, int, pick, world } from './gen.ts';
import { rng } from './helpers.ts';
import { live, type LiveRun } from './live.ts';

/** Placements that let go (§5.4.6, §5.7): shared cases and a live run. */

/** A tween from 50 to 100 that lets go at its end. */
export const lg = (b: object, d: number) =>
  fromTo(b, { x: 50 }, { x: 100, duration: d, fill: 'none', ease: 'linear' });

/** One placement at S on a fresh program, with its placement and channel. */
export function placedAt(make: (b: object) => Animation, S = 0) {
  const box = { x: 0 };
  const program = createProgram();
  const h = program.place(make(box), { at: S });
  const P = program.core.entries[0] as Placement;
  return { box, program, h, P, chan: [...P.chans][0]! };
}

const A24 = 2 ** 24;

/** Offsets whose sum rounds past the end while the descent lands on it. */
export const ONE_ULP = {
  o1: 45.31097995934491,
  o2: 221.69168694070018,
  e: 285.53264768400845,
};

/**
 * §6 item 19's directed cases, each placed at 0: past the end plus a
 * relative margin, the evaluator still lands on a track's end at `T`.
 * Round 1's bound skipped all but the last.
 */
export const DIRECTED: {
  name: string;
  make: (b: object) => Animation;
  T: number;
  legacySkips: boolean;
}[] = [
  {
    name: 'at(-1e7, at(1e7, x)), x of 0.5 ms',
    make: (b) => at(-1e7, at(1e7, lg(b, 0.5))),
    T: 0.5 + 3e-10,
    legacySkips: true,
  },
  {
    name: 'at(-2^24, at(2^24, x)), x of 1 ms',
    make: (b) => at(-A24, at(A24, lg(b, 1))),
    T: 1 + 2 ** -30,
    legacySkips: true,
  },
  {
    name: 'warp(x, 1), x of 1e7 ms',
    make: (b) => warp(lg(b, 1e7), 1, 'linear'),
    T: 1 + 3e-10,
    legacySkips: true,
  },
  {
    name: 'warp(x, 1), x of 2^24 ms',
    make: (b) => warp(lg(b, A24), 1, 'linear'),
    T: 1 + 2 ** -30,
    legacySkips: true,
  },
  {
    name: 'reverse(at(-2^24, at(2^24, x)))',
    make: (b) => reverse(at(-A24, at(A24, lg(b, 1)))),
    T: 1 + 2 ** -30,
    legacySkips: true,
  },
  {
    // The inner pad of an offset: fl(T - o) is exactly 1, where the track
    // still shows, though T is past nextUp(o + 1).
    name: 'at(-(1 - 2^-30), x), x of 1 ms',
    make: (b) => at(-(1 - 2 ** -30), lg(b, 1)),
    T: nextUp(nextUp(2 ** -30)),
    legacySkips: false,
  },
  {
    name: 'at(o1, at(o2, x)), one ulp past o1 + (o2 + e)',
    make: (b) => at(ONE_ULP.o1, at(ONE_ULP.o2, lg(b, ONE_ULP.e))),
    T: nextUp(ONE_ULP.o1 + (ONE_ULP.o2 + ONE_ULP.e)),
    legacySkips: false,
  },
];

/**
 * A random live run that mostly lets go (§6 item 20): commands between
 * irregular frames, stalls and early stamps, with `fill: 'none'`,
 * `'backwards'` and `add` tweens, controls, resets, writes and `after`.
 * `spent` counts the placements dropped as spent: gone from the program in
 * the current period, not released.
 */
export function letGoRun(seed: number) {
  const r = rng(seed);
  const w = world();
  const { A, B } = w;
  const load = () => {
    Object.assign(A, { x: 0, y: 0 });
    Object.assign(B, { x: 10, y: -5 });
  };
  const targets = () => [A, B];
  const run: LiveRun = live(targets);
  const { clock, player } = run;
  const core = player.core;
  const playing: Playback[] = [];
  const counted = new WeakSet<Playback>();
  let spent = 0;
  const countSpent = () => {
    for (const pb of playing) {
      if (counted.has(pb)) continue;
      const P = pb.placement;
      if (P.period !== core.period) counted.add(pb);
      else if (!core.entries.includes(P)) {
        counted.add(pb);
        if (!pb.released) spent++;
      }
    }
  };
  const tween = () => {
    const t = pick(r, [A, B]);
    const prop = pick(r, ['x', 'y']);
    const v = () => int(r, -100, 100);
    const opts = {
      duration: pick(r, [0, 20, 60, 150]),
      delay: pick(r, [0, 0, 30]),
    };
    switch (pick(r, ['none', 'none', 'back', 'add', 'to', 'take'] as const)) {
      case 'none':
        return to(t, { [prop]: v(), ...opts, fill: 'none' });
      case 'back':
        return fromTo(
          t,
          { [prop]: v() },
          { [prop]: v(), ...opts, fill: 'backwards' }
        );
      case 'add':
        return to(t, { [prop]: v(), compose: 'add', ...opts, fill: 'none' });
      case 'to':
        return to(t, { [prop]: v(), ...opts });
      case 'take':
        return fromTo(t, { [prop]: v() }, { [prop]: v(), ...opts });
    }
  };
  const anim = () => {
    const roll = r();
    if (roll < 0.4) return tween();
    if (roll < 0.6) return par(tween(), tween(), tween());
    if (roll < 0.75) return seq(tween(), marker('m'), tween());
    if (roll < 0.85) return timeline().add(tween()).add(tween(), '<+=10');
    // Now and then something from the general generator.
    return genAnim(r, w, 2);
  };
  const tryPlay = () => {
    try {
      playing.push(player.play(anim()));
    } catch (e) {
      if (!(e instanceof Error && 'code' in e)) throw e;
    }
  };
  let t = 0;
  for (let step = 0; step < 60; step++) {
    const roll = r();
    if (roll < 0.4) {
      t += r() < 0.15 ? int(r, 200, 800) : int(r, 5, 40);
      clock.advance(t);
      // Sometimes a frame stamped before the last command.
      clock.tick(r() < 0.2 ? Math.max(0, t - int(r, 1, 20)) : t);
    } else if (roll < 0.7) {
      tryPlay();
    } else if (roll < 0.82 && playing.length) {
      pick(r, playing)[pick(r, ['finish', 'cancel', 'release'] as const)]();
    } else if (roll < 0.85) {
      player.reset();
    } else if (roll < 0.9) {
      player.write();
    } else if (playing.length) {
      void player.after(pick(r, playing), tryPlay);
    }
    countSpent();
  }
  for (let k = 0; k < 5; k++) {
    t += int(r, 10, 300);
    clock.advance(t);
    clock.tick();
    countSpent();
  }
  player.dispose();
  return { run, load, targets, spent };
}
