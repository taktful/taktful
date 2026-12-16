import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, test, vi } from 'vitest';
import {
  at,
  createPlayer,
  createProgram,
  drawTarget,
  fromTo,
  loop,
  repeat,
  reverse,
  seq,
  to,
  type Playback,
  type ResetHandle,
} from '../src/index.ts';
import type { Channel } from '../src/channels.ts';
import { nextUp } from '../src/clock.ts';
import { steadyAt, type Item } from '../src/evaluate.ts';
import { BASELINE, type Placement } from '../src/model.ts';
import { steadySwitch, type Program } from '../src/program.ts';
import { formatValue } from '../src/values.ts';
import type { Writer } from '../src/writer.ts';
import { FakeClock } from './support/fake-clock.ts';
import { rng } from './support/helpers.ts';
import { snapshot } from './support/live.ts';
import {
  boundaries,
  genDeep,
  genProgram,
  int,
  pick,
  sampleTimes,
  shuffle,
  world,
} from './support/gen.ts';

// Issue 1, item 183: a write samples again only the channels that can have
// changed since the last one, and at rest does not call the writer. A
// channel whose started placements no longer change keeps its value until
// another placement starts; a write that calls the writer gives it the
// whole sample. The writes with and without the skip leave the same page
// and the same record. `LETGO_N` scales the fuzzes.

const N = Number(process.env.LETGO_N ?? 300);

/** Runs `fn` with the steady skip on or off. */
function steady<T>(on: boolean, fn: () => T): T {
  const saved = steadySwitch.on;
  steadySwitch.on = on;
  try {
    return fn();
  } finally {
    steadySwitch.on = saved;
  }
}

const nextDown = (x: number) => -nextUp(-x);

const placements = (program: Program) =>
  program.core.entries.filter((e): e is Placement => e.kind === 'place');

/** A placement's stack on a channel at T, its values read. */
function shown(program: Program, P: Placement, chan: Channel, T: number) {
  return JSON.stringify(
    program.core.evaluator.placementItems(P, chan, T).map((it: Item) => {
      const v = it.value();
      return [
        it.part?.id ?? null,
        it.sentinel,
        it.compose,
        it.fwd,
        it.bwd,
        it.needs,
        it.out?.() ?? false,
        v === BASELINE ? 'baseline' : formatValue(v),
      ];
    })
  );
}

/** What the writer counts as written, by target and declaration. */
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

describe('steady times: a stack no longer changes after them (item 183)', () => {
  test('wherever T > steadyAt(P, c), the placement stack is the one at every later time: random programs with controls, near every boundary', () => {
    const r = rng(20261210);
    let fired = 0;
    for (let n = 0; n < N * 2; n++) {
      const seed = Math.floor(r() * 1e9);
      const { program, times } = genProgram(rng(seed), world());
      const ts = sampleTimes(r, program, times);
      for (const P of placements(program)) {
        const bs: number[] = [...ts];
        boundaries(P.root, (t) => P.at + t, bs);
        if (P.control) bs.push(P.control.at);
        for (const chan of P.chans) bs.push(steadyAt(P, chan));
        const all = new Set<number>();
        for (const b of bs)
          for (const d of [0, -1e-9, 1e-9, -0.001, 0.001, 1, 1e6])
            if (Number.isFinite(b + d)) all.add(b + d);
        for (const b of bs)
          if (Number.isFinite(b)) all.add(nextUp(b)).add(nextDown(b));
        const sorted = [...all].filter((T) => T >= P.at).sort((a, b) => a - b);
        for (const chan of P.chans) {
          const S = steadyAt(P, chan);
          const after = sorted.filter((T) => T > S);
          if (after.length < 2) continue;
          const first = shown(program, P, chan, after[0]!);
          for (const T of after.slice(1)) {
            fired++;
            const s = shown(program, P, chan, T);
            if (s !== first)
              throw new Error(
                `seed ${seed}, steady at ${S}: at ${after[0]} ${first}, at ${T} ${s}`
              );
          }
        }
      }
    }
    expect(fired).toBeGreaterThan(20 * N);
  }, 120_000);

  test('large magnitudes: deep trees at large S, checked 1, 2, 4 ... 4096 ulps past every boundary and the steady time', () => {
    let fired = 0;
    for (let n = 0; n < N * 2; n++) {
      const r = rng(9100 + n);
      const box = { x: 0 };
      const program = createProgram();
      try {
        const anim = genDeep(r, box, int(r, 1, 8));
        const S = pick(r, [0, 0, 1, 2 ** 20, 1e7, 2 ** 30, 3.7e6, 1e7 + 0.3]);
        program.place(anim, { at: S });
      } catch (e) {
        if (e instanceof Error && 'code' in e) continue;
        throw e;
      }
      const P = program.core.entries[0] as Placement;
      const chan = [...P.chans][0]!;
      const bs: number[] = [];
      boundaries(P.root, (t) => P.at + t, bs);
      bs.push(P.at + P.duration, steadyAt(P, chan));
      const ts = new Set<number>();
      for (const b of bs) {
        if (!Number.isFinite(b)) continue;
        // 1, 2, 4, ... 4096 ulps past it.
        for (let i = 1, y = nextUp(b); i <= 4096; i++, y = nextUp(y))
          if ((i & (i - 1)) === 0) ts.add(y);
        ts.add(b + 1).add(b + 1e6);
      }
      const S = steadyAt(P, chan);
      const after = [...ts]
        .filter((T) => T >= P.at && T > S && Number.isFinite(T))
        .sort((a, b) => a - b);
      if (after.length < 2) continue;
      const first = shown(program, P, chan, after[0]!);
      for (const T of after.slice(1)) {
        fired++;
        const s = shown(program, P, chan, T);
        if (s !== first)
          throw new Error(
            `seed ${9100 + n}, steady at ${S}: at ${after[0]} ${first}, at ${T} ${s}`
          );
      }
    }
    expect(fired).toBeGreaterThan(10 * N);
  }, 120_000);

  test('a loop never holds, a released one holds from its release, and a fill holds from its end', () => {
    const o = { x: 0, y: 0 };
    const program = createProgram();
    const a = program.place(loop(to(o, { x: 10, duration: 100 })), { at: 0 });
    const b = program.place(to(o, { y: 10, duration: 100 }), { at: 50 });
    const [P, Q] = placements(program) as [Placement, Placement];
    const x = [...P.chans][0]!;
    const y = [...Q.chans][0]!;
    expect(steadyAt(P, x)).toBe(Infinity);
    expect(steadyAt(Q, y)).toBeGreaterThanOrEqual(150);
    expect(steadyAt(Q, y)).toBeLessThan(150.001);
    program.release(a, { at: 400 });
    expect(steadyAt(P, x)).toBe(400);
    void b;
  });

  /** Writes `o` at each time, with the skip and without it. */
  function written(make: (o: { x: number }) => Program, ts: number[]) {
    return [true, false].map((on) =>
      steady(on, () => {
        const o = { x: 0 };
        const program = make(o);
        return ts.map((T) => {
          program.write(T);
          return o.x;
        });
      })
    );
  }

  test('a start time and a duration whose sum rounds: the double after S + e is at the end exactly, so it does not hold yet', () => {
    // fl(T - S) is e itself at T = nextUp(fl(S + e)): the track, with no
    // fill, still shows its end there and nothing after.
    const S = 1.7898959659337612;
    const e = 2.0826481745795125;
    const T = nextUp(S + e);
    expect(T - S).toBe(e);
    const [on, off] = written(
      (o) => {
        const p = createProgram();
        p.place(to(o, { x: 10, duration: e, fill: 'none', ease: 'linear' }), {
          at: S,
        });
        return p;
      },
      [T, T + 1]
    );
    expect(off).toEqual([10, 0]);
    expect(on).toEqual(off);
  });

  test('object keyframes hold their value to the keyframes’ end, with no fill: it holds from there, not from the segment’s end', () => {
    const [on, off] = written(
      (o) => {
        const p = createProgram();
        p.place(
          to(o, {
            duration: 1000,
            fill: 'none',
            keyframes: [{ x: 100, duration: 500 }, { duration: 500 }],
          }),
          { at: 0 }
        );
        return p;
      },
      [600, 700, 1100]
    );
    expect(off).toEqual([100, 100, 0]);
    expect(on).toEqual(off);
  });

  test('a start cut inside an offset: before the cut nothing shows, after it the end; it holds only past both', () => {
    // The tween ends before the cut, so the child holds from 30, but the
    // node shows the frozen stack (nothing, with no backward fill) before
    // its own 0, which is 100 here.
    const [on, off] = written(
      (o) => {
        const p = createProgram();
        p.place(
          at(100, at(-50, to(o, { x: 10, duration: 30, fill: 'forwards' }))),
          { at: 0 }
        );
        return p;
      },
      [85, 90, 150]
    );
    expect(off).toEqual([0, 0, 10]);
    expect(on).toEqual(off);
  });
});

describe('writes with the steady skip equal writes without it (item 183)', () => {
  test('random programs, frames forward with repeats, a step back, invalidates and restores: the same page and record', () => {
    const r = rng(48151623);
    for (let n = 0; n < N; n++) {
      const seed = Math.floor(r() * 1e9);
      const runs = [true, false].map((on) =>
        steady(on, () => {
          const w = world();
          const ids = new Map<object, string>([
            [w.A, 'A'],
            [w.B, 'B'],
          ]);
          const { program, times } = genProgram(rng(seed), w);
          const rr = rng(seed + 1);
          const ts = sampleTimes(rr, program, times).sort((a, b) => a - b);
          // Some times twice, and one step back.
          const order: number[] = [];
          for (const T of ts) {
            order.push(T);
            if (rr() < 0.1) order.push(T);
          }
          if (order.length > 3)
            order.splice(int(rr, 1, order.length - 1), 0, ts[0]!);
          const out: string[] = [];
          for (const T of order) {
            const u = rr();
            if (u < 0.05) program.restore();
            else if (u < 0.1) program.invalidate(pick(rr, [w.A, w.B]));
            else if (u < 0.15) (w.A as { x: unknown }).x = 'edited';
            program.write(T);
            out.push(
              `${T} ${snapshot([w.A, w.B])} ${recordOf(program.core.writer, ids)} ${JSON.stringify(program.check().map((v) => v.channel))}`
            );
          }
          return out;
        })
      );
      expect(runs[0], `seed ${seed}`).toEqual(runs[1]);
    }
  }, 120_000);

  test('shuffled frames: the same page and record', () => {
    const r = rng(2718);
    for (let n = 0; n < N; n++) {
      const seed = Math.floor(r() * 1e9);
      const runs = [true, false].map((on) =>
        steady(on, () => {
          const w = world();
          const { program, times } = genProgram(rng(seed), w);
          const ts = shuffle(
            rng(seed + 2),
            sampleTimes(rng(seed + 1), program, times)
          );
          return ts.map((T) => {
            program.write(T);
            return snapshot([w.A, w.B]);
          });
        })
      );
      expect(runs[0], `seed ${seed}`).toEqual(runs[1]);
    }
  }, 120_000);

  /**
   * A player resting with tweens finished on plain objects, elements and a
   * target that draws itself, through outside edits, invalidate, a new
   * placement, a release, a detach and a return, a reset and a dispose:
   * after every frame, the page, the record, `check()` and the draws.
   */
  function restingRun(on: boolean): string[] {
    return steady(on, () => {
      const clock = new FakeClock();
      const draws: string[] = [];
      const player = createPlayer({ clock });
      const objs = Array.from({ length: 6 }, () => ({ x: 0, y: 0 }));
      const els = Array.from({ length: 3 }, () => {
        const el = document.createElement('div');
        el.style.opacity = '1';
        document.body.append(el);
        return el;
      });
      const drawer = {
        x: 0,
        [drawTarget]() {
          draws.push(`draw ${drawer.x}`);
        },
      };
      const targets: object[] = [...objs, ...els, drawer];
      const ids = new Map<object, string>(targets.map((t, i) => [t, `t${i}`]));
      const out: string[] = [];
      let t = 0;
      const frame = (k = 1) => {
        for (let i = 0; i < k; i++) {
          t += 16;
          clock.advance(t);
          clock.tick(t);
          out.push(
            `${t} ${snapshot([...objs, ...els])} ${drawer.x} ${recordOf(player.core.writer, ids)} ${JSON.stringify(player.check().map((v) => v.channel))} ${draws.join(',')}`
          );
          draws.length = 0;
        }
      };
      const played: Playback[] = [];
      for (const o of objs)
        played.push(player.play(to(o, { x: 100, y: 50, duration: 200 })));
      for (const el of els)
        played.push(
          player.play(to(el, { x: 100, opacity: 0.5, duration: 200 }))
        );
      played.push(player.play(to(drawer, { x: 5, duration: 200 })));
      frame(20);
      // An outside edit the writer does not see, then one it is told of.
      els[0]!.style.opacity = '0.9';
      objs[0]!.x = -1;
      frame(3);
      player.invalidate(els[0]!);
      player.invalidate(objs[0]!);
      frame(3);
      // A new placement on one object, at rest elsewhere.
      player.play(to(objs[1]!, { x: 0, duration: 100 }));
      frame(10);
      // A release lets go of a finished tween's fill.
      played[2]!.release();
      frame(3);
      // A detached element goes back to its baseline; back in the page it
      // shows it until it is invalidated.
      els[1]!.remove();
      frame(3);
      document.body.append(els[1]!);
      frame(3);
      player.invalidate(els[1]!);
      frame(3);
      // A command inside the frame window, put back after it.
      clock.frameOnly(t + 16);
      t += 16;
      played[3]!.cancel();
      player.play(to(objs[4]!, { y: 0, duration: 50 }));
      clock.paint();
      frame(6);
      player.reset();
      frame(3);
      player.play(fromTo(objs[5]!, { x: 1 }, { x: 2, duration: 32 }));
      frame(5);
      player.dispose();
      for (const el of els) el.remove();
      out.push(`${snapshot([...objs, ...els])} ${drawer.x}`);
      return out;
    });
  }

  test('a resting player: what the writes leave equals what full writes leave, through edits, invalidate, a placement, a release, a detach, a window command, a reset and a dispose', () => {
    const a = restingRun(true);
    const b = restingRun(false);
    expect(a).toEqual(b);
  });

  test('frames through a repeat, a reverse and a seq that ends: the same values as full writes', () => {
    const runs = [true, false].map((on) =>
      steady(on, () => {
        const o = { x: 0, y: 0, z: 0 };
        const program = createProgram();
        program.place(
          repeat(to(o, { x: 10, duration: 30 }), {
            iterations: 2.5,
            yoyo: true,
          }),
          { at: 0 }
        );
        program.place(reverse(to(o, { y: 5, duration: 40 })), { at: 20 });
        program.place(
          seq(to(o, { z: 1, duration: 10 }), to(o, { z: 2, duration: 10 })),
          { at: 60 }
        );
        const s: string[] = [];
        for (let T = 0; T < 200; T += 0.5) {
          program.write(T);
          s.push(JSON.stringify(o));
        }
        return s;
      })
    );
    expect(runs[0]).toEqual(runs[1]);
  });
});

describe('a frame with resting and moving targets (item 188)', () => {
  test('a player keeps the resting declarations in place and skips both writer passes until detach or invalidate', () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const el = document.createElement('div');
    el.setAttribute('data-v', '0');
    document.body.append(el);
    const moving = { x: 0 };
    player.play(to(moving, { x: 100, duration: 1000, ease: 'linear' }));
    player.play(to(el, { 'attr:data-v': 5, duration: 100 }));
    const frame = (t: number) => {
      clock.advance(t);
      clock.tick(t);
    };
    frame(180);
    const writer = player.core.writer;
    const write = writer.write.bind(writer);
    const declarations: unknown[] = [];
    let visits = 0;
    writer.write = (desired, ...args) => {
      const m = desired.get(el);
      if (!m) return write(desired, ...args);
      declarations.push(m.values().next().value);
      const check = vi.spyOn(m, 'has');
      const assign = vi.spyOn(m, Symbol.iterator);
      try {
        write(desired, ...args);
        visits += check.mock.calls.length + assign.mock.calls.length;
      } finally {
        check.mockRestore();
        assign.mockRestore();
      }
    };
    frame(200);
    visits = 0;
    frame(210);
    expect(declarations).toHaveLength(2);
    expect(declarations[1]).toBe(declarations[0]);
    expect(visits).toBe(0);
    el.remove();
    frame(220);
    expect(el.getAttribute('data-v')).toBe('0');
    document.body.append(el);
    frame(230);
    expect(el.getAttribute('data-v')).toBe('0');
    player.invalidate(el);
    frame(240);
    expect(el.getAttribute('data-v')).toBe('5');
    el.setAttribute('data-v', 'outside');
    player.invalidate(el);
    frame(250);
    expect(el.getAttribute('data-v')).toBe('5');
    expect(moving.x).toBe(25);
    expect(player.check()).toEqual([]);
    player.dispose();
    el.remove();
  });

  test('a transform-only target moves ahead of the next target when its first attribute starts', () => {
    const program = createProgram();
    const a = document.createElement('div');
    const b = document.createElement('div');
    document.body.append(a, b);
    for (const el of [a, b]) el.setAttribute('data-v', '0');
    program.place(to(a, { x: 10, duration: 100 }), { at: 0 });
    program.place(to(b, { 'attr:data-v': 100, duration: 1000 }), { at: 0 });
    program.place(to(a, { 'attr:data-v': 100, duration: 100 }), { at: 300 });
    program.write(200);
    program.write(210);
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { attributes: true, subtree: true });
    for (const time of [320, 330]) {
      program.write(time);
      expect(
        observer.takeRecords().map((r) => (r.target === a ? 'a' : 'b'))
      ).toEqual(['a', 'b']);
    }
    observer.disconnect();
    a.remove();
    b.remove();
  });

  test('a detached last target with no recorded value loses its turn even if a setter invalidates it', () => {
    const program = createProgram();
    const el = document.createElement('div');
    el.setAttribute('data-v', '0');
    document.body.append(el);
    let armed = false;
    const moving = {
      get x() {
        return 0;
      },
      set x(_n: number) {
        if (armed) program.invalidate(el);
      },
    };
    program.place(to(moving, { x: 100, duration: 1000 }), { at: 0 });
    program.place(to(el, { 'attr:data-v': 5, duration: 100, fill: 'none' }), {
      at: 0,
    });
    program.write(200);
    el.remove();
    el.setAttribute('data-v', 'outside');
    armed = true;
    program.write(210);
    expect(el.getAttribute('data-v')).toBe('outside');
  });

  test('a nested write leaves earlier targets alone and later targets get their turn in full write order', () => {
    const run = (on: boolean) =>
      steady(on, () => {
        const program = createProgram();
        const log: string[] = [];
        let armed = false;
        const box = (name: string) => {
          let value = 0;
          return {
            get x() {
              return value;
            },
            set x(n: number) {
              value = n;
              log.push(name + n);
              if (armed && name === 'B') {
                armed = false;
                program.write(50);
              }
            },
          };
        };
        for (const name of ['A', 'B', 'C', 'D'])
          program.place(
            to(box(name), {
              x: 100,
              duration: name === 'B' ? 1000 : 100,
              ease: 'linear',
            }),
            { at: 0 }
          );
        program.write(200);
        log.length = 0;
        armed = true;
        program.write(210);
        return log;
      });
    const full = run(false);
    expect(full).toEqual(['B21', 'A50', 'B5', 'C50', 'D50', 'C100', 'D100']);
    expect(run(true)).toEqual(full);
  });

  test('a resting setter invalidated by the mover throws once, the write finishes and the next frame retries', () => {
    const log: string[] = [];
    const program = createProgram({ draw: () => log.push('draw') });
    let armed = false;
    let value = 0;
    const held = {
      get x() {
        return value;
      },
      set x(n: number) {
        log.push('held');
        if (armed) throw new Error('held setter');
        value = n;
      },
    };
    const moving = {
      get x() {
        return 0;
      },
      set x(_n: number) {
        if (armed) program.invalidate(held);
      },
    };
    const last = { x: 0 };
    for (const target of [moving, held, last])
      program.place(
        to(target, {
          x: 100,
          duration: target === held ? 100 : 1000,
          ease: 'linear',
        }),
        { at: 0 }
      );
    program.write(200);
    log.length = 0;
    armed = true;
    expect(() => program.write(210)).toThrow('held setter');
    expect(last.x).toBe(21);
    expect(log).toEqual(['held', 'draw']);
    armed = false;
    program.write(220);
    expect(log).toEqual(['held', 'draw', 'held', 'draw']);
  });

  test('a resting CSS sum still checks which form the page accepts', () => {
    const program = createProgram();
    const el = document.createElement('div');
    el.style.opacity = '0.2';
    document.body.append(el);
    program.place(to(el, { opacity: 0.5, compose: 'add', duration: 100 }), {
      at: 0,
    });
    program.place(to({ x: 0 }, { x: 100, duration: 1000 }), { at: 0 });
    program.write(200);
    expect(el.style.opacity).toBe('0.7');
    vi.stubGlobal('CSS', { supports: () => false });
    try {
      program.write(210);
      expect(el.style.opacity).toBe('0.2');
    } finally {
      vi.unstubAllGlobals();
      el.remove();
    }
  });

  test('a frame with everything at rest skips the counter’s format', () => {
    const program = createProgram();
    const el = document.createElement('span');
    el.textContent = '0';
    document.body.append(el);
    const format = vi.fn(String);
    program.place(to(el, { text: { to: 20, format }, duration: 100 }), {
      at: 0,
    });
    program.write(200);
    expect(format).toHaveBeenCalledWith(20);
    format.mockClear();
    program.write(210);
    expect(format).not.toHaveBeenCalled();
    el.remove();
  });

  test('a resting text counter still runs its formatter before the writer skips any target', () => {
    const program = createProgram();
    const el = document.createElement('span');
    el.textContent = '0';
    document.body.append(el);
    const held = { x: 0 };
    let armed = false;
    const format = (n: number) => {
      if (armed) {
        armed = false;
        held.x = -1;
        program.invalidate(held);
      }
      return String(n);
    };
    program.place(to(held, { x: 10, duration: 100 }), { at: 0 });
    program.place(to(el, { text: { to: 20, format }, duration: 100 }), {
      at: 0,
    });
    program.place(to({ x: 0 }, { x: 100, duration: 1000 }), { at: 0 });
    program.write(200);
    armed = true;
    program.write(210);
    expect(armed).toBe(false);
    expect(held.x).toBe(10);
    expect(el.textContent).toBe('20');
    el.remove();
  });
});

describe('commands run during a write: the skip leaves what a full write leaves (item 183)', () => {
  /** Runs `fn` with the skip on and off; both must give the same. */
  function both(fn: () => unknown[]): unknown[] {
    const on = steady(true, fn);
    const off = steady(false, fn);
    expect(on).toEqual(off);
    return on;
  }

  test('a setter invalidates a held target it changes: this write and the next leave it as full writes do', () => {
    const program = createProgram();
    const held = { x: 0 };
    let value = 0;
    let armed = false;
    const moving = {
      get x() {
        return value;
      },
      set x(next: number) {
        value = next;
        if (armed) {
          held.x = 999;
          program.invalidate(held);
        }
      },
    };
    program.place(to(moving, { x: 100, duration: 1000, ease: 'linear' }), {
      at: 0,
    });
    program.place(to(held, { x: 10, duration: 100, ease: 'linear' }), {
      at: 0,
    });
    program.write(200);
    program.write(210);
    armed = true;
    program.write(220);
    const immediate = held.x;
    armed = false;
    program.write(230);
    expect({
      immediate,
      next: held.x,
      check: program.check().map((v) => v.channel),
    }).toEqual({ immediate: 10, next: 10, check: [] });
  });

  /**
   * Two objects, the first written before the second: a setter on one, once
   * armed, runs `act` on the program and the other target. Frames from 200
   * to 300; what each leaves, the record and check().
   */
  function setterRun(
    order: 'moving first' | 'held first',
    act: (program: Program, held: { x: number }) => void,
    duration = 1000
  ): unknown[] {
    const program = createProgram();
    const held = { x: 0 };
    let value = 0;
    let armed = 0;
    const moving = {
      get x() {
        return value;
      },
      set x(next: number) {
        value = next;
        if (armed > 0) {
          armed--;
          act(program, held);
        }
      },
    };
    const ids = new Map<object, string>([
      [held, 'held'],
      [moving, 'moving'],
    ]);
    const placeMoving = () =>
      program.place(to(moving, { x: 100, duration, ease: 'linear' }), {
        at: 0,
      });
    const placeHeld = () =>
      program.place(to(held, { x: 10, duration: 100, ease: 'linear' }), {
        at: 0,
      });
    if (order === 'moving first') {
      placeMoving();
      placeHeld();
    } else {
      placeHeld();
      placeMoving();
    }
    const out: unknown[] = [];
    for (let T = 200; T <= 300; T += 10) {
      if (T === 220) armed = 1;
      program.write(T);
      out.push(
        `${T} ${held.x} ${value} ${recordOf(program.core.writer, ids)} ${JSON.stringify(program.check().map((v) => v.channel))}`
      );
    }
    return out;
  }

  for (const order of ['moving first', 'held first'] as const) {
    test(`${order}: a setter edits and invalidates the held target`, () => {
      both(() =>
        setterRun(order, (program, held) => {
          held.x = 999;
          program.invalidate(held);
        })
      );
    });

    test(`${order}: a setter restores the program`, () => {
      both(() => setterRun(order, (program) => program.restore()));
    });

    test(`${order}: a setter writes the program at another time`, () => {
      both(() => setterRun(order, (program) => program.write(50)));
    });

    test(`${order}: a setter places an animation on the held target`, () => {
      both(() =>
        setterRun(order, (program, held) => {
          program.place(to(held, { x: 20, duration: 10 }), { at: 400 });
        })
      );
    });

    // The setter runs at the moving target's last change: the next frame
    // finds every target at rest.
    test(`${order}: a setter at the last change edits and invalidates the held target`, () => {
      both(() =>
        setterRun(
          order,
          (program, held) => {
            held.x = 999;
            program.invalidate(held);
          },
          215
        )
      );
    });

    test(`${order}: a setter at the last change restores the program`, () => {
      both(() => setterRun(order, (program) => program.restore(), 215));
    });

    test(`${order}: a setter at the last change writes the program at another time`, () => {
      both(() => setterRun(order, (program) => program.write(50), 215));
    });

    test(`${order}: a setter edits the held target without telling the program`, () => {
      both(() =>
        setterRun(order, (_program, held) => {
          held.x = 999;
        })
      );
    });
  }

  test('a setter at the last change invalidates an element back in the page that writes no longer visit: the next frame writes it', () => {
    const out = both(() => {
      const program = createProgram();
      const el = document.createElement('div');
      el.style.opacity = '1';
      document.body.append(el);
      let value = 0;
      let armed = false;
      const moving = {
        get x() {
          return value;
        },
        set x(next: number) {
          value = next;
          if (!armed) return;
          armed = false;
          program.invalidate(el);
        },
      };
      program.place(to(el, { opacity: 0.5, duration: 100 }), { at: 0 });
      program.place(to(moving, { x: 100, duration: 215, ease: 'linear' }), {
        at: 0,
      });
      const res: unknown[] = [];
      for (let T = 200; T <= 300; T += 10) {
        if (T === 210) el.remove();
        if (T === 220) {
          document.body.append(el);
          armed = true;
        }
        program.write(T);
        res.push(
          `${T} ${el.style.opacity} ${JSON.stringify(program.check().map((v) => v.channel))}`
        );
      }
      el.remove();
      return res;
    });
    expect(out[3]).toBe('230 0.5 []');
  });

  test('a target that draws itself edits and invalidates a held target in its draw', () => {
    both(() => {
      const program = createProgram();
      const held = { x: 0 };
      let armed = false;
      const drawer = {
        x: 0,
        [drawTarget]() {
          if (!armed) return;
          armed = false;
          held.x = 999;
          program.invalidate(held);
        },
      };
      program.place(to(held, { x: 10, duration: 100 }), { at: 0 });
      program.place(to(drawer, { x: 100, duration: 1000 }), { at: 0 });
      const out: unknown[] = [];
      for (let T = 200; T <= 300; T += 10) {
        if (T === 220) armed = true;
        program.write(T);
        out.push(`${T} ${held.x} ${JSON.stringify(program.check())}`);
      }
      return out;
    });
  });

  /**
   * A held object and a custom element, written in that order, at rest; at
   * 220 the element is taken out of the page, and putting its attribute
   * back while the write samples runs `act` once. `place` places the held
   * object's first animations (one tween to 10 by default), `later` more
   * after the element's; with `moving`, a third target after the element
   * is still moving.
   */
  let defined = 0;
  function reactionRun(
    act: (program: Program, held: { x: number }) => void,
    {
      place = (program, held) => {
        program.place(to(held, { x: 10, duration: 100 }), { at: 0 });
      },
      later,
      moving,
    }: {
      place?: (program: Program, held: { x: number }) => void;
      later?: (program: Program, held: { x: number }) => void;
      moving?: boolean;
    } = {}
  ): unknown[] {
    const program = createProgram();
    const held = { x: 0 };
    const mover = { x: 0 };
    let armed = false;
    const name = `tempo-steady-${defined++}`;
    customElements.define(
      name,
      class extends HTMLElement {
        static observedAttributes = ['data-v'];
        attributeChangedCallback() {
          if (!armed) return;
          armed = false;
          act(program, held);
        }
      }
    );
    const el = document.createElement(name);
    el.setAttribute('data-v', '0');
    document.body.append(el);
    place(program, held);
    program.place(to(el, { 'attr:data-v': 5, duration: 100 }), { at: 0 });
    later?.(program, held);
    if (moving)
      program.place(to(mover, { x: 100, duration: 1000, ease: 'linear' }), {
        at: 0,
      });
    const res: unknown[] = [];
    for (let T = 200; T <= 300; T += 10) {
      if (T === 220) {
        armed = true;
        el.remove();
      }
      program.write(T);
      res.push(
        `${T} ${held.x}${moving ? ` ${mover.x}` : ''} ${el.getAttribute('data-v')} ${JSON.stringify(program.check().map((v) => v.channel))}`
      );
    }
    return res;
  }

  test('an element taken out of the page runs code that invalidates a held target while the write samples, every target at rest', () => {
    const out = both(() =>
      reactionRun((program, held) => {
        held.x = 999;
        program.invalidate(held);
      })
    );
    expect(out[2]).toBe('220 10 0 []');
  });

  test('an element taken out of the page runs code that places an animation while the write samples, every target at rest', () => {
    const out = both(() =>
      reactionRun((program, held) => {
        program.place(to(held, { x: 20, duration: 10 }), { at: 400 });
      })
    );
    expect(out[2]).toBe('220 10 0 []');
  });

  // A write run by the reaction replaces kept values of the held target in
  // the same map: the outer write must take the values it read, not reread
  // them later.
  for (const at of [-10, 50, 150, 250, 5000]) {
    test(`an element taken out of the page runs code that writes the program at ${at} while the write samples, every target at rest`, () => {
      const out = both(() => reactionRun((program) => program.write(at)));
      expect(out[2]).toBe('220 10 0 []');
    });

    test(`an element taken out of the page runs code that writes the program at ${at} while the write samples, a target after it still moving`, () => {
      const out = both(() =>
        reactionRun((program) => program.write(at), { moving: true })
      );
      expect(out[2]).toBe('220 10 22 0 []');
    });
  }

  test('an element taken out of the page runs code that writes the program at 50 while the write samples, the held value from the second of two tweens', () => {
    const out = both(() =>
      reactionRun((program) => program.write(50), {
        place: (program, held) => {
          program.place(to(held, { x: 5, duration: 10, ease: 'linear' }), {
            at: 0,
          });
        },
        later: (program, held) => {
          program.place(to(held, { x: 10, duration: 10, ease: 'linear' }), {
            at: 100,
          });
        },
      })
    );
    expect(out[2]).toBe('220 10 0 []');
  });

  for (const moving of [false, true]) {
    const after = moving ? 'a target after it still moving' : 'at rest';
    test(`an element taken out of the page runs code that restores the program while the write samples, ${after}`, () => {
      both(() => reactionRun((program) => program.restore(), { moving }));
    });

    test(`an element taken out of the page runs code that truncates the program while the write samples, ${after}`, () => {
      both(() => reactionRun((program) => program.truncate(), { moving }));
    });

    test(`an element taken out of the page runs code that truncates the program to a reset while the write samples, ${after}`, () => {
      let reset: ResetHandle | undefined;
      const out = both(() =>
        reactionRun((program) => program.truncate(reset!), {
          moving,
          place: (program, held) => {
            reset = program.reset({ at: 0 });
            program.place(to(held, { x: 10, duration: 100 }), { at: 0 });
          },
        })
      );
      expect(out[2]).toMatch(/^220 10 /);
    });
  }

  /**
   * A held object, an element and a moving object, written in that order;
   * at `T0` the element's `isConnected` getter runs `act` once while the
   * write samples.
   */
  function getterRun(
    act: (program: Program, held: { x: number }) => void,
    T0: number
  ): unknown[] {
    const program = createProgram();
    const held = { x: 0 };
    const mover = { x: 0 };
    const el = document.createElement('div');
    el.setAttribute('data-v', '0');
    document.body.append(el);
    let armed = false;
    Object.defineProperty(el, 'isConnected', {
      get() {
        if (armed) {
          armed = false;
          act(program, held);
        }
        return true;
      },
    });
    program.place(to(held, { x: 10, duration: 100 }), { at: 0 });
    program.place(to(el, { 'attr:data-v': 5, duration: 100 }), { at: 0 });
    program.place(to(mover, { x: 100, duration: 250, ease: 'linear' }), {
      at: 0,
    });
    const res: unknown[] = [];
    for (let T = 200; T <= 300; T += 10) {
      if (T === T0) armed = true;
      program.write(T);
      res.push(
        `${T} ${held.x} ${mover.x} ${el.getAttribute('data-v')} ${JSON.stringify(program.check().map((v) => v.channel))}`
      );
    }
    el.remove();
    return res;
  }

  test('a write inside a resting frame leaves the outer sample intact (item 189)', () => {
    // At 290 the write has already sampled the first object at rest. A
    // shared map would replace its 10 with the value from the nested write.
    const out = getterRun((program, held) => {
      program.write(50);
      expect(held.x).toBeLessThan(10);
    }, 290);
    expect(out[9]).toBe('290 10 100 5 []');
  });

  test('after a resting frame, a write writes the targets in the order a fresh sample does (item 189)', () => {
    const order = (rest: boolean) => {
      const all = ['A', 'B', 'C', 'D'].map<HTMLElement>((id) => {
        const el = document.createElement('div');
        el.id = id;
        el.setAttribute('data-v', '0');
        document.body.append(el);
        return el;
      });
      const [a, b, c, d] = all as [
        HTMLElement,
        HTMLElement,
        HTMLElement,
        HTMLElement,
      ];
      const program = createProgram();
      for (const t of [a, b, c])
        program.place(to(t, { 'attr:data-v': 5, duration: 100 }), { at: 0 });
      program.place(to(d, { 'attr:data-v': 5, duration: 100 }), { at: 300 });
      program.place(to(b, { 'attr:data-v': 9, duration: 100 }), { at: 300 });
      program.place(to(c, { 'attr:data-v': 9, duration: 100 }), { at: 300 });
      program.write(100);
      // B and C go dormant, then wake at the end of the awake targets,
      // after D, whose channel starts only at 300. Two old keys follow
      // the first mismatch, so all of them must go, not only the first.
      b.remove();
      c.remove();
      program.write(110);
      document.body.append(b, c);
      program.invalidate(b);
      program.invalidate(c);
      program.write(200);
      if (rest) program.write(210);
      const observer = new MutationObserver(() => {});
      observer.observe(document.body, { attributes: true, subtree: true });
      program.write(350);
      const written = observer
        .takeRecords()
        .map((r) => (r.target as HTMLElement).id);
      observer.disconnect();
      for (const el of all) el.remove();
      return written;
    };
    expect(order(false)).toEqual(['D', 'B', 'C']);
    expect(order(true)).toEqual(['D', 'B', 'C']);
  });

  for (const remove of [[0, 2], [2]]) {
    test(`the resting sample drops detached elements at ${remove.join(' and ')} (item 189)`, () => {
      const program = createProgram();
      const els = Array.from({ length: 3 }, () => {
        const el = document.createElement('div');
        el.setAttribute('data-v', '0');
        document.body.append(el);
        return el;
      });
      program.place(to(els, { 'attr:data-v': 5, duration: 100 }), { at: 0 });
      program.write(200);
      program.write(210);
      for (const i of remove) els[i]!.remove();
      program.write(220);
      expect(els.map((el) => el.getAttribute('data-v'))).toEqual(
        els.map((_, i) => (remove.includes(i) ? '0' : '5'))
      );
      for (const el of els) el.remove();
    });
  }

  // 220: the mover still moves; 260: every target at rest.
  for (const T0 of [220, 260]) {
    test(`an isConnected getter at ${T0} writes the program at another time while the write samples`, () => {
      both(() => getterRun((program) => program.write(50), T0));
    });

    test(`an isConnected getter at ${T0} edits and invalidates the held target while the write samples`, () => {
      both(() =>
        getterRun((program, held) => {
          held.x = 999;
          program.invalidate(held);
        }, T0)
      );
    });

    test(`an isConnected getter at ${T0} restores and truncates the program while the write samples`, () => {
      both(() =>
        getterRun((program) => {
          program.restore();
          program.truncate();
        }, T0)
      );
    });

    test(`an isConnected getter at ${T0} places an animation on the held target while the write samples`, () => {
      both(() =>
        getterRun((program, held) => {
          program.place(to(held, { x: 20, duration: 10 }), { at: 400 });
        }, T0)
      );
    });
  }

  // Both settings share the sampler, so this checks the full write's result.
  let tags = 0;
  for (const on of [true, false]) {
    test(`an isConnected getter restores, resets and invalidates while the write samples: a channel the reset dropped is not sampled, as in a full write (skip ${on ? 'on' : 'off'})`, () => {
      const res = steady(on, () => {
        const program = createProgram();
        const reset = program.reset({ at: 0 });
        const held = { x: 0 };
        let armed = false;
        let recording = false;
        const writes: string[] = [];
        const tag = `steady-first-at-${tags++}`;
        customElements.define(
          tag,
          class extends HTMLElement {
            static observedAttributes = ['data-v'];
            attributeChangedCallback(_n: string, _o: string, value: string) {
              if (!recording) return;
              writes.push(`data-v=${value}`);
              held.x = 999;
            }
          }
        );
        const el = document.createElement(tag);
        el.setAttribute('data-v', '0');
        document.body.append(el);
        Object.defineProperty(el, 'isConnected', {
          get() {
            if (armed) {
              armed = false;
              program.restore();
              program.truncate(reset);
              program.invalidate(el);
            }
            return true;
          },
        });
        program.place(to(held, { x: 10, duration: 100 }), { at: 0 });
        program.place(to(el, { 'attr:data-v': 5, duration: 100 }), { at: 0 });
        program.write(200);
        program.write(210);
        armed = recording = true;
        program.write(220);
        el.remove();
        return { writes, x: held.x };
      });
      expect(res).toEqual({ writes: ['data-v=0'], x: 10 });
    });
  }

  /**
   * Element `a`, then element `b` whose isConnected getter at 260 runs
   * `act` once while the write samples; optionally a mover after them.
   */
  function pairRun(
    act: (program: Program, a: HTMLElement) => void,
    moving: boolean
  ): unknown[] {
    const program = createProgram();
    const a = document.createElement('div');
    const b = document.createElement('div');
    a.setAttribute('data-v', '0');
    b.setAttribute('data-v', '0');
    document.body.append(a, b);
    const mover = { x: 0 };
    let armed = false;
    Object.defineProperty(b, 'isConnected', {
      get() {
        if (armed) {
          armed = false;
          act(program, a);
        }
        return true;
      },
    });
    program.place(to(a, { 'attr:data-v': 5, duration: 100 }), { at: 0 });
    program.place(to(b, { 'attr:data-v': 7, duration: 100 }), { at: 0 });
    if (moving)
      program.place(to(mover, { x: 100, duration: 1000, ease: 'linear' }), {
        at: 0,
      });
    const res: unknown[] = [];
    for (let T = 200; T <= 300; T += 10) {
      if (T === 260) armed = true;
      program.write(T);
      res.push(
        `${T} a=${a.getAttribute('data-v')} b=${b.getAttribute('data-v')} m=${mover.x} ${JSON.stringify(program.check().map((v) => v.channel))}`
      );
    }
    a.remove();
    b.remove();
    return res;
  }

  for (const moving of [false, true]) {
    for (const at of [5000, 250, 150, 50, -10]) {
      test(`an isConnected getter takes out an element the write already sampled and writes the program at ${at}${moving ? ', a target still moving' : ', every target at rest'}`, () => {
        both(() =>
          pairRun((program, a) => {
            a.remove();
            program.write(at);
          }, moving)
        );
      });
    }

    test(`an isConnected getter places an animation, already started, on a target the write visits later${moving ? ', a target still moving' : ', every target at rest'}`, () => {
      const res = both(() => {
        const program = createProgram();
        const b = document.createElement('div');
        b.setAttribute('data-v', '0');
        document.body.append(b);
        const c = { x: 0, y: 0 };
        let armed = false;
        Object.defineProperty(b, 'isConnected', {
          get() {
            if (armed) {
              armed = false;
              program.place(to(c, { y: 50, duration: 10 }), { at: 100 });
            }
            return true;
          },
        });
        program.place(to(b, { 'attr:data-v': 7, duration: 100 }), { at: 0 });
        program.place(to(c, { x: 10, duration: moving ? 1000 : 100 }), {
          at: 0,
        });
        const out: unknown[] = [];
        for (let T = 200; T <= 300; T += 10) {
          if (T === 260) armed = true;
          program.write(T);
          out.push(`${T} ${c.x} ${c.y}`);
        }
        b.remove();
        return out;
      });
      expect(res[6]).toMatch(/ 50$/);
    });
  }
});

describe('the kept values do not keep targets (item 183)', () => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;

  test('a program written, restored and truncated keeps no former target', async () => {
    const make = (on: boolean) =>
      steady(on, () => {
        const program = createProgram();
        const ref = (() => {
          const target = { x: 0 };
          program.place(to(target, { x: 10, duration: 10 }), { at: 0 });
          program.write(100);
          program.restore();
          program.truncate();
          return new WeakRef(target);
        })();
        return { program, ref };
      });
    const on = make(true);
    const off = make(false);
    for (let i = 0; i < 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      gc();
    }
    expect(on.program.core.entries.length).toBe(0);
    expect(off.program.core.entries.length).toBe(0);
    expect(off.ref.deref()).toBeUndefined();
    expect(on.ref.deref()).toBeUndefined();
  });

  test('a program truncated keeps no former target it wrote nothing on', async () => {
    // A released tween shows the baseline: the writer counts nothing as
    // written on its target, and only the kept values could hold it.
    const make = (on: boolean) =>
      steady(on, () => {
        const program = createProgram();
        const ref = (() => {
          const target = { x: 0 };
          const p = program.place(to(target, { x: 10, duration: 100 }), {
            at: 0,
          });
          program.release(p, { at: 150 });
          program.write(200);
          program.write(220);
          program.truncate();
          return new WeakRef(target);
        })();
        return { program, ref };
      });
    const on = make(true);
    const off = make(false);
    for (let i = 0; i < 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      gc();
    }
    expect(off.ref.deref()).toBeUndefined();
    expect(on.ref.deref()).toBeUndefined();
  });

  test('a program restored and truncated by a target’s isConnected getter while a write samples keeps no former target', async () => {
    // The write goes on sampling the target it was reading: what it samples
    // after the truncate is not kept.
    const make = (on: boolean) =>
      steady(on, () => {
        const program = createProgram();
        const ref = (() => {
          const target = document.createElement('div');
          target.setAttribute('data-v', '0');
          document.body.append(target);
          let armed = false;
          Object.defineProperty(target, 'isConnected', {
            get() {
              if (armed) {
                armed = false;
                program.restore();
                program.truncate();
              }
              return true;
            },
          });
          program.place(to(target, { 'attr:data-v': 5, duration: 100 }), {
            at: 0,
          });
          program.write(200);
          program.write(210);
          armed = true;
          program.write(220);
          target.remove();
          return new WeakRef(target);
        })();
        return { program, ref };
      });
    const on = make(true);
    const off = make(false);
    for (let i = 0; i < 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      gc();
    }
    expect(on.program.core.entries.length).toBe(0);
    expect(off.ref.deref()).toBeUndefined();
    expect(on.ref.deref()).toBeUndefined();
  });
});
