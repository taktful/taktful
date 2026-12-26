import { describe, expect, test } from 'vitest';
import {
  createPlayer,
  createProgram,
  fromTo,
  set,
  to,
  type Mark,
  type Placed,
  type Playback,
  type Program,
  type ResetHandle,
} from '../src/index.ts';
import { steadyIndexSwitch, steadySpan } from '../src/evaluate.ts';
import type { Channel } from '../src/channels.ts';
import type { Period } from '../src/model.ts';
import type { Writer } from '../src/writer.ts';
import { cpuMs } from './support/cpu-clock.ts';
import { FakeClock } from './support/fake-clock.ts';
import { genAnim, genTween, int, pick, shuffle, world } from './support/gen.ts';
import { rng } from './support/helpers.ts';
import { snapshot } from './support/live.ts';

// Issue 1, items 196 and 187: a write that composes a channel finds where
// its value holds from the channel's steady index, not by visiting every
// placement on the channel. Many placements on one channel at rising times
// took N²/2 visits over a write after each, and a frame with a command
// visited every placement of every channel. The writes with the index and
// without it (`steadyIndexSwitch`) leave the same page, record and check().
// `LETGO_N` scales the fuzzes.

const N = Number(process.env.LETGO_N ?? 300);

const lin = { ease: 'linear' } as const;

/** Runs `fn` with the index on (from `min` placements) or off. */
function indexed<T>(on: boolean, fn: () => T, min = 1): T {
  const saved = { ...steadyIndexSwitch };
  steadyIndexSwitch.on = on;
  steadyIndexSwitch.min = min;
  try {
    return fn();
  } finally {
    Object.assign(steadyIndexSwitch, saved);
  }
}

function recordOf(writer: Writer, ids: Map<object, string>): string {
  const snap = writer.snapshot();
  writer.dropSnapshot();
  const out: string[] = [];
  for (const [t, m] of snap.record)
    for (const [k, w] of m)
      out.push(
        `${ids.get(t) ?? '?'}.${k}=${typeof w.value === 'symbol' ? 'removed' : String(w.value)}`
      );
  return out.sort().join(' ');
}

/**
 * Each channel's list rises in program order, and in time unless the period
 * has the channel as `unordered`: a composition finds by halving where the
 * placements start that come later. Gives how many lists do not rise in time.
 */
function expectInOrder(periods: readonly Period[], what: string): number {
  let falling = 0;
  for (const { byChan, unordered } of periods)
    for (const [chan, list] of byChan) {
      let rises = true;
      for (let i = 1; i < list.length; i++) {
        const [a, b] = [list[i - 1]!, list[i]!];
        if (a.at > b.at) rises = false;
        if (a.index >= b.index || (!rises && !unordered.has(chan)))
          throw new Error(
            `${what}: ${a.index} at ${a.at} is before ${b.index} at ${b.at}`
          );
      }
      if (!rises) falling++;
    }
  return falling;
}

/**
 * A program whose `draw` can place: what `during(fn)` is given runs in the
 * next draw, which is the next `place()`'s own if that place writes first.
 */
function placingInDraw() {
  let armed: (() => void) | undefined;
  const program = createProgram({
    draw() {
      const fn = armed;
      armed = undefined;
      fn?.();
    },
  });
  return { program, during: (fn: () => void) => void (armed = fn) };
}

/**
 * Has every composition of `program` step over each later placement, in the
 * periods made later too: a reset writes in the one it makes.
 */
function stepOverEach(program: Program): void {
  const { core } = program;
  const { evaluator } = core;
  const all = new Set<Channel>();
  all.has = () => true;
  const compositeKind = evaluator.compositeKind.bind(evaluator);
  evaluator.compositeKind = (...args) => {
    for (const period of core.periods)
      (period as { unordered: Set<Channel> }).unordered = all;
    return compositeKind(...args);
  };
}

/** A rejected command's error, the same with the index and without. */
function attempt(out: string[], fn: () => void): void {
  try {
    fn();
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (!code) throw e;
    out.push(`error ${code}: ${(e as Error).message}`);
  }
}

/**
 * A program with many placements on each of four channels, at times that
 * rise by steps, some zero; with controls, resets, truncates, marks and
 * rewinds among them, and writes at times before, at and after the latest
 * entry. Now and then the draw of a `place()` places a later one first.
 * Each write's page, record and check(). With `stepping`, no write halves.
 */
function programRun(seed: number, stepping = false): string[] {
  const r = rng(seed);
  const w = world();
  const ids = new Map<object, string>([
    [w.A, 'A'],
    [w.B, 'B'],
  ]);
  const { program, during } = placingInDraw();
  if (stepping) stepOverEach(program);
  let placed: Placed[] = [];
  let resets: ResetHandle[] = [];
  const marks: Mark[] = [];
  let t = 0;
  const out: string[] = [];
  const steps = int(r, 60, 220);
  for (let i = 0; i < steps; i++) {
    const u = r();
    if (u < 0.5) {
      t += pick(r, [0, 0, 5, 20, 60, 150]);
      attempt(out, () => {
        const anim = r() < 0.75 ? genTween(r, w) : genAnim(r, w, 2);
        if (r() < 0.05) {
          const later = genTween(r, w);
          const at = t + pick(r, [0, 5, 60, 400]);
          during(() =>
            attempt(out, () => placed.push(program.place(later, { at })))
          );
        }
        placed.push(program.place(anim, { at: t }));
      });
    } else if (u < 0.6) {
      if (placed.length === 0) continue;
      t += pick(r, [0, 10, 40]);
      const kind = pick(r, ['finish', 'cancel', 'release'] as const);
      const p = r() < 0.6 ? placed[placed.length - 1]! : pick(r, placed);
      attempt(out, () => program[kind](p, { at: t }));
    } else if (u < 0.63) {
      t += pick(r, [0, 50]);
      attempt(out, () => resets.push(program.reset({ at: t })));
    } else if (u < 0.66) {
      if (r() < 0.3 || resets.length === 0) {
        program.truncate();
        placed = [];
        resets = [];
        t = 0;
      } else attempt(out, () => program.truncate(pick(r, resets)));
    } else if (u < 0.7) {
      marks.push(program.mark());
    } else if (u < 0.73) {
      if (marks.length === 0) continue;
      attempt(out, () => program.rewind(pick(r, marks)));
    } else {
      const T = Math.max(
        0,
        r() < 0.6 ? t + pick(r, [-200, -60, -5, 0, 0.001, 5, 60, 400]) : r() * t
      );
      program.write(T);
      out.push(
        `${T} ${snapshot([w.A, w.B])} ${recordOf(program.core.writer, ids)} ${JSON.stringify(program.check().map((v) => v.channel))}`
      );
    }
  }
  return out;
}

/**
 * A player with many plays on each channel over frames, controls, a reset
 * now and then: released and spent placements are dropped from the middle
 * and the front of each channel's list, and a reset drops the entries
 * before it. Each frame's page, record and check().
 */
function playerRun(seed: number): string[] {
  const r = rng(seed);
  const w = world();
  const ids = new Map<object, string>([
    [w.A, 'A'],
    [w.B, 'B'],
  ]);
  const clock = new FakeClock();
  const player = createPlayer({ clock });
  const played: Playback[] = [];
  const out: string[] = [];
  let t = 0;
  const frames = int(r, 40, 120);
  for (let f = 0; f < frames; f++) {
    const k = int(r, 0, 4);
    for (let j = 0; j < k; j++) {
      const target = pick(r, [w.A, w.B]);
      const prop = pick(r, ['x', 'y'] as const);
      const duration = pick(r, [0, 16, 50, 200]);
      attempt(out, () => {
        const anim =
          r() < 0.3
            ? genTween(r, w)
            : r() < 0.5
              ? fromTo(target, { [prop]: 0 }, { [prop]: 100, duration, ...lin })
              : to(target, { [prop]: int(r, -50, 50), duration, ...lin });
        played.push(player.play(anim));
      });
    }
    if (played.length && r() < 0.25) {
      const pb = pick(r, played);
      const kind = pick(r, ['finish', 'cancel', 'release'] as const);
      attempt(out, () => pb[kind]());
    }
    if (r() < 0.03) attempt(out, () => player.reset());
    t += 16;
    clock.advance(t);
    clock.tick(t);
    expectInOrder(player.core.periods, `seed ${seed}, frame ${f}`);
    out.push(
      `${t} ${snapshot([w.A, w.B])} ${recordOf(player.core.writer, ids)} ${JSON.stringify(player.check().map((v) => v.channel))} ${player.core.entries.length}`
    );
  }
  player.dispose();
  out.push(snapshot([w.A, w.B]));
  return out;
}

describe('the steady index gives what visiting every placement gives (items 196, 187)', () => {
  test('random programs with many placements per channel, controls, resets, truncates and rewinds: every span the index gives, after about one command in three and at the end, at times around every entry', () => {
    const r = rng(20261211);
    let checked = 0;
    let deep = 0;
    let falling = 0;
    for (let n = 0; n < N; n++) {
      const seed = Math.floor(r() * 1e9);
      // Spans are compared on the program the index keeps as commands
      // come, so its updates on a control, a truncate and a rewind are
      // what is checked.
      indexed(true, () => {
        const rr = rng(seed);
        const w = world();
        const { program, during } = placingInDraw();
        const placed: Placed[] = [];
        const marks: Mark[] = [];
        const resets: ResetHandle[] = [];
        let t = 0;
        const compare = () => {
          falling += expectInOrder(program.core.periods, `seed ${seed}`);
          for (const period of program.core.periods) {
            const ts = new Set<number>([t + 1e6]);
            for (const P of period.placements) {
              ts.add(P.at)
                .add(P.at - 1)
                .add(P.at + 1);
              if (P.control) ts.add(P.control.at);
            }
            for (const [chan, list] of period.byChan) {
              if (list.length > 16) deep++;
              for (const T of ts) {
                const a = steadySpan(period, chan, list, T, 5000);
                const b = indexed(false, () =>
                  steadySpan(period, chan, list, T, 5000)
                );
                checked++;
                if (a.lo !== b.lo || a.hi !== b.hi)
                  throw new Error(
                    `seed ${seed}, T ${T}: index ${a.lo}..${a.hi}, scan ${b.lo}..${b.hi}`
                  );
              }
            }
          }
        };
        const steps = int(rr, 60, 240);
        for (let i = 0; i < steps; i++) {
          const u = rr();
          try {
            if (u < 0.7) {
              t += pick(rr, [0, 0, 5, 20, 60]);
              if (rr() < 0.03) {
                const later = genTween(rr, w);
                const at = t + pick(rr, [5, 60, 400]);
                during(() => placed.push(program.place(later, { at })));
              }
              placed.push(program.place(genTween(rr, w), { at: t }));
            } else if (u < 0.8 && placed.length) {
              t += pick(rr, [0, 10]);
              program[pick(rr, ['finish', 'cancel', 'release'] as const)](
                pick(rr, placed),
                { at: t }
              );
            } else if (u < 0.83) {
              resets.push(program.reset({ at: t }));
            } else if (u < 0.9) {
              marks.push(program.mark());
            } else if (u < 0.93 && marks.length) {
              program.rewind(pick(rr, marks));
            } else if (u < 0.95 && resets.length) {
              program.truncate(pick(rr, resets));
            }
          } catch (e) {
            if (!(e as { code?: string }).code) throw e;
          }
          if (rr() < 0.3) compare();
        }
        compare();
      });
    }
    expect(checked).toBeGreaterThan(1000 * N);
    expect(deep).toBeGreaterThan(3 * N);
    expect(falling).toBeGreaterThan(N);
  }, 120_000);

  test('random programs: writes with the index and without leave the same page, record and check()', () => {
    const r = rng(196187);
    for (let n = 0; n < N; n++) {
      const seed = Math.floor(r() * 1e9);
      const on = indexed(true, () => programRun(seed));
      expect(on, `seed ${seed}`).toEqual(
        indexed(false, () => programRun(seed))
      );
      if (n % 4 === 0)
        expect(on, `seed ${seed}, from 16`).toEqual(
          indexed(true, () => programRun(seed), 16)
        );
      expect(on, `seed ${seed}, stepping`).toEqual(
        indexed(true, () => programRun(seed, true))
      );
    }
  }, 120_000);

  test('a placement at 50 made after one at 100, which the draw of its own place() made: it shows at 60', () => {
    const box = { x: 0 };
    const { program, during } = placingInDraw();
    program.place(set(box, { x: 1 }), { at: 0 });
    during(() => program.place(set(box, { x: 3 }), { at: 100 }));
    program.place(set(box, { x: 2 }), { at: 50 });
    const period = program.core.period;
    expect(period.placements.map((P) => P.at)).toEqual([0, 100, 50]);
    for (const [T, x] of [
      [40, 1],
      [50, 2],
      [60, 2],
      // The latest in program order, not in time, shows.
      [100, 2],
    ] as const) {
      program.write(T);
      expect(box.x, `at ${T}`).toBe(x);
    }
  });

  test('a player dropping released and spent placements and the entries before a reset: frames with the index and without leave the same page, record and check()', () => {
    const r = rng(1871960);
    for (let n = 0; n < Math.ceil(N / 3); n++) {
      const seed = Math.floor(r() * 1e9);
      expect(
        indexed(true, () => playerRun(seed)),
        `seed ${seed}`
      ).toEqual(indexed(false, () => playerRun(seed)));
    }
  }, 120_000);

  test('lists in any order, not only the time order entries come in: the same spans', () => {
    const r = rng(9601);
    let checked = 0;
    for (let n = 0; n < N; n++) {
      const seed = Math.floor(r() * 1e9);
      const rr = rng(seed);
      const box = { x: 0 };
      const program = createProgram();
      const placed: Placed[] = [];
      let t = 0;
      for (let i = int(rr, 16, 90); i > 0; i--) {
        t += pick(rr, [0, 5, 20, 60]);
        const duration = pick(rr, [0, 10, 100, 400]);
        placed.push(
          program.place(to(box, { x: i, duration, ...lin }), { at: t })
        );
        if (rr() < 0.2)
          program[pick(rr, ['finish', 'cancel', 'release'] as const)](
            pick(rr, placed),
            { at: t }
          );
      }
      const period = program.core.period;
      const [chan, sorted] = [...period.byChan][0]!;
      const list = shuffle(rr, [...sorted]);
      // A period of its own, so the index is made from the shuffled list.
      const own = { steady: new Map() } as unknown as typeof period;
      for (const T of [0, ...list.map((P) => P.at + int(rr, -3, 3)), t + 1e3]) {
        const a = indexed(true, () => steadySpan(own, chan, list, T, 9e9));
        const b = indexed(false, () => steadySpan(own, chan, list, T, 9e9));
        checked++;
        expect([a.lo, a.hi], `seed ${seed}, T ${T}`).toEqual([b.lo, b.hi]);
      }
    }
    expect(checked).toBeGreaterThan(20 * N);
    // As its neighbours: it takes about 2 s alone, and ran past 5 s in a
    // full run at a load average of 15 to 31 (item 209).
  }, 120_000);

  test('a control on an early placement, after many later ones, moves the span it gives', () => {
    indexed(true, () => {
      const box = { x: 0 };
      const program = createProgram();
      const first = program.place(to(box, { x: 1, duration: 1000, ...lin }), {
        at: 0,
      });
      for (let i = 1; i < 40; i++)
        program.place(to(box, { x: i + 1, duration: 10, ...lin }), {
          at: i,
        });
      // Still moving at 500: written there, the first tween's value.
      program.write(500);
      const at500 = box.x;
      program.finish(first, { at: 600 });
      program.write(700);
      expect(box.x).toBe(40);
      program.write(500);
      expect(box.x).toBe(at500);
      const period = program.core.period;
      const [chan, list] = [...period.byChan][0]!;
      expect(steadySpan(period, chan, list, 700, Infinity).lo).toBe(600);
      expect(steadySpan(period, chan, list, 500, Infinity).lo).toBe(600);
    });
  });
});

/**
 * n tweens of x, one placement each at rising times, a write after each: the
 * CPU time of all the placements and writes together, in ms. The tweens are
 * made before it starts.
 */
function rising(n: number, work?: { n: number }): number {
  const box = { x: 0 };
  const program = createProgram();
  program.core.steadyWork = work;
  const tweens = Array.from({ length: n }, (_, i) =>
    to(box, { x: i + 1, duration: 10, ...lin })
  );
  const t0 = cpuMs();
  tweens.forEach((tween, i) => {
    program.place(tween, { at: i * 10 });
    program.write(i * 10 + 5);
  });
  return cpuMs() - t0;
}

/**
 * n tweens of x placed at rising times, then a write during each: how often
 * the writes read the channel's list, to compose it and to find where its
 * value holds.
 */
function writesAfter(n: number): number {
  const box = { x: 0 };
  const program = createProgram();
  for (let i = 0; i < n; i++)
    program.place(to(box, { x: i + 1, duration: 10, ...lin }), { at: i * 10 });
  const { byChan } = program.core.period;
  const [chan, list] = [...byChan][0]!;
  let reads = 0;
  byChan.set(
    chan,
    new Proxy(list, {
      get(l, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(l, key);
      },
    })
  );
  for (let i = 0; i < n; i++) {
    program.write(i * 10 + 5);
    expect(box.x).toBeCloseTo(i + 0.5, 9);
  }
  return reads;
}

/**
 * n plays on one object, then frames that each play a tween on another:
 * the steps the frame writes take to find where values hold.
 */
function commandFrames(n: number, frames: number): number {
  const clock = new FakeClock();
  const player = createPlayer({ clock });
  const box = { x: 0 };
  const other = { y: 0 };
  let t = 0;
  for (let i = 0; i < n; i++)
    player.play(to(box, { x: i + 1, duration: 1, ...lin }));
  for (let i = 0; i < 3; i++) {
    t += 16;
    clock.advance(t);
    clock.tick(t);
  }
  const work = { n: 0 };
  player.core.steadyWork = work;
  for (let i = 0; i < frames; i++) {
    player.play(to(other, { y: i, duration: 100, ...lin }));
    t += 16;
    clock.advance(t);
    clock.tick(t);
  }
  player.dispose();
  return work.n;
}

describe('finding where values hold grows with the commands, not the placements (items 196, 187)', () => {
  // Visiting every placement, the write after each of n places took
  // n(n+1)/2 steps: four times the placements, sixteen times the steps.
  test('placements at rising times, a write after each: about linear in steps', () => {
    const steps = (n: number) => {
      const work = { n: 0 };
      rising(n, work);
      return work.n;
    };
    const a = steps(200);
    const b = steps(800);
    expect(a).toBeGreaterThan(0);
    expect(b / a).toBeLessThan(5);
    const c = indexed(false, () => steps(200));
    const d = indexed(false, () => steps(800));
    expect(d / c).toBeGreaterThan(14);
  });

  // Stepping over every placement that starts later, the n writes read the
  // list over n²/2 times: four times the placements, sixteen times the reads.
  test('every placement first, then the writes: the reads grow about as the placements', () => {
    const a = writesAfter(200);
    const b = writesAfter(800);
    expect(a).toBeGreaterThan(200);
    expect(b / a).toBeLessThan(6);
  });

  // A frame with a command composes every channel again; on the one with
  // many placements, the index finds where its value holds in a few steps.
  test('frames with a command on another target: the steps do not grow with the placements on the first', () => {
    const a = commandFrames(100, 40);
    const b = commandFrames(1600, 40);
    expect(a).toBeGreaterThan(0);
    expect(b / a).toBeLessThan(1.5);
    const c = indexed(false, () => commandFrames(100, 40));
    const d = indexed(false, () => commandFrames(1600, 40));
    expect(d / c).toBeGreaterThan(8);
  });

  // The least CPU time of each count, for up to six rounds, until one passes:
  // on a loaded machine a run can take ten times its own time, even on that
  // clock. Three measurements of the short count to one of the long, since a
  // slow short one would hide a visit to every placement. The clock can advance
  // in steps of 4 ms, so a run is timed as a whole, and a measurement repeats
  // it until 20 ms have passed. Sixteen times the placements took 11 to 22
  // times as long with the index and 78 or more without it, so the bound is
  // about twice the one and half the other.
  test('placements at rising times, a write after each: about linear in CPU time', () => {
    const time = (n: number) => {
      let ms = 0;
      let runs = 0;
      while (ms < 20) {
        ms += rising(n);
        runs++;
      }
      return ms / runs;
    };
    let short = Infinity;
    let long = Infinity;
    for (let round = 0; round < 6 && !(long / short < 40); round++) {
      for (let i = 0; i < 3; i++) short = Math.min(short, time(1000));
      long = Math.min(long, time(16_000));
    }
    expect(long / short).toBeLessThan(40);
  }, 300_000);
});
