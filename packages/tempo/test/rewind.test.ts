import { describe, expect, test } from 'vitest';
import { createProgram, type Mark, type Program } from '../src/program.ts';
import {
  createPlayer,
  fromTo,
  hold,
  marker,
  par,
  seq,
  set,
  to,
  type Animation,
  type Placed,
} from '../src/index.ts';
import { FakeClock } from './support/fake-clock.ts';
import { TempoError } from '../src/errors.ts';
import { countSearches, rng } from './support/helpers.ts';
import { snapshot } from './support/live.ts';
import { genAnim, int, key, pick, sampleTimes, world } from './support/gen.ts';

// program.mark() and program.rewind(mark) (§5.7, §6). A program
// rewound to a mark, then appended to, samples and writes as one that never
// had the entries the rewind dropped.

type W = ReturnType<typeof world>;
type R = () => number;

/**
 * Appends `n` random entries from `r`, at times from `t`; the last time.
 * With `markers`, some placements end in a marker.
 */
function append(
  r: R,
  w: W,
  program: Program,
  placed: Placed[],
  t: number,
  n: number,
  resets: boolean,
  markers = false
): number {
  for (let i = 0; i < n; i++) {
    t += pick(r, [0, 0, 40, 100, 250]);
    const what = pick(r, [
      'place',
      'place',
      'place',
      ...(markers ? (['mplace'] as const) : []),
      'finish',
      'cancel',
      'release',
      ...(resets ? (['reset'] as const) : []),
    ] as const);
    // The same draws whatever the program does, so two programs stay in step.
    let anim;
    try {
      anim = genAnim(r, w, 3);
    } catch (e) {
      if (!(e instanceof TempoError)) throw e;
    }
    const which = r();
    try {
      if (what === 'place') {
        if (anim) placed.push(program.place(anim, { at: t }));
      } else if (what === 'mplace') {
        if (anim) {
          placed.push(program.place(seq(anim, marker('m')), { at: t }));
        }
      } else if (what === 'reset') program.reset({ at: t });
      else if (placed.length)
        program[what](placed[Math.floor(which * placed.length)]!, { at: t });
    } catch (e) {
      if (!(e instanceof TempoError) && !/bind|build/.test(String(e))) throw e;
    }
  }
  return t;
}

describe('rewind (§5.7)', () => {
  test('a program rewound to a mark and appended to equals one that never had the dropped entries: samples, captures and writes, in any order', () => {
    const r = rng(20261115);
    let compared = 0;
    for (let n = 0; n < 400; n++) {
      const seed = Math.floor(r() * 1e9);
      const resets = n % 2 === 0;
      const prefixN = int(rng(seed), 1, 6);
      // A: prefix, mark, a stretch it then drops (written at times in it, so
      // the writer has written channels the rewind drops), rewind, the tail.
      const wa = world();
      const a = createProgram();
      const placedA: Placed[] = [];
      const ra = rng(seed);
      int(ra, 1, 6);
      let t = append(ra, wa, a, placedA, 0, prefixN, resets);
      const mark = a.mark();
      const kept = placedA.length;
      const rd = rng(seed + 1);
      const tDrop = append(rd, wa, a, placedA, t, int(rd, 1, 6), resets);
      for (const T of [t, (t + tDrop) / 2, tDrop, tDrop + 500]) a.write(T);
      a.rewind(mark);
      placedA.length = kept;
      const tailA = append(rng(seed + 2), wa, a, placedA, t, 5, resets);
      // B: prefix and tail only.
      const wb = world();
      const b = createProgram();
      const placedB: Placed[] = [];
      const rb = rng(seed);
      int(rb, 1, 6);
      append(rb, wb, b, placedB, 0, prefixN, resets);
      const tailB = append(rng(seed + 2), wb, b, placedB, t, 5, resets);
      expect(tailA).toBe(tailB);
      expect(a.core.entries.length).toBe(b.core.entries.length);
      const times = sampleTimes(rng(seed + 3), b, [0, t, tailB]);
      for (const T of times) {
        expect(key(a.core.sampleChannels(T))).toEqual(
          key(b.core.sampleChannels(T))
        );
      }
      // Writes, backward then forward: the targets show the same.
      for (const T of [...times].reverse().concat(times)) {
        a.write(T);
        b.write(T);
        expect(snapshot([wa.A, wa.B])).toBe(snapshot([wb.A, wb.B]));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(5000);
  }, 120_000);

  // Implementation review round 4 (Opus): the indexes a rewind leaves, in
  // their order, not only what the program samples and writes.
  test("a program rewound to a mark and appended to holds the indexes of one that never had the dropped entries: each period's placements, byTarget (keys and channel order), firstAt, byChan, withMarkers, awake and dormant, and targets()", () => {
    const shape = (p: Program, w: W) => {
      const n = (o: object) => (o === w.A ? 'A' : o === w.B ? 'B' : '?');
      return p.core.periods.map((per) => ({
        at: per.at,
        placements: per.placements.map((P) => P.index),
        byTarget: [...per.byTarget].map(([t, cs]) => [
          n(t),
          cs.map((c) => c.name),
        ]),
        firstAt: [...per.firstAt].map(([c, at]) => [n(c.target), c.name, at]),
        byChan: [...per.byChan].map(([c, l]) => [
          n(c.target),
          c.name,
          l.map((P) => P.index),
        ]),
        withMarkers: per.withMarkers.map((P) => P.index),
        awake: [...per.awake].map(n),
        dormant: [...per.dormant].map(n),
        targets: p.targets().map(n),
      }));
    };
    const r = rng(424242);
    const seen = { dropped: 0, markers: 0, periods: 0 };
    for (let k = 0; k < 600; k++) {
      const seed = Math.floor(r() * 1e9);
      const prefixN = int(rng(seed), 1, 8);
      // A: prefix, mark, a stretch it then drops, rewind, the tail.
      const wa = world();
      const a = createProgram();
      const placedA: Placed[] = [];
      const ra = rng(seed);
      int(ra, 1, 8);
      const t = append(ra, wa, a, placedA, 0, prefixN, true, true);
      const mark = a.mark();
      const kept = placedA.length;
      const rd = rng(seed + 1);
      append(rd, wa, a, placedA, t, int(rd, 1, 10), true, true);
      const before = a.core.entries.length;
      if (a.core.periods.some((per) => per.withMarkers.length)) seen.markers++;
      a.rewind(mark);
      seen.dropped += before - a.core.entries.length;
      if (a.core.periods.length > 1) seen.periods++;
      placedA.length = kept;
      append(rng(seed + 2), wa, a, placedA, t, 4, true, true);
      // B: prefix and tail only.
      const wb = world();
      const b = createProgram();
      const placedB: Placed[] = [];
      const rb = rng(seed);
      int(rb, 1, 8);
      append(rb, wb, b, placedB, 0, prefixN, true, true);
      append(rng(seed + 2), wb, b, placedB, t, 4, true, true);
      expect(shape(a, wa), `seed ${seed}`).toEqual(shape(b, wb));
    }
    // The seeds reach what the indexes are for: entries dropped, markers
    // placed, rewinds that keep more than one period.
    expect(seen.dropped, JSON.stringify(seen)).toBeGreaterThan(1000);
    expect(seen.markers, JSON.stringify(seen)).toBeGreaterThan(100);
    expect(seen.periods, JSON.stringify(seen)).toBeGreaterThan(100);
  }, 120_000);

  test('update() renders between the mark and the tail: targets out of the page, values a render sets before a bind, a render that reads the program (DOM, inPage)', () => {
    const r = rng(20261116);
    let compared = 0;
    type Data = { shown: boolean[]; width: number[] };
    type Op =
      | { kind: 'render'; data: Data }
      | {
          kind: 'place';
          el: number;
          prop: 'opacity' | 'width';
          to: number;
          d: number;
        }
      | { kind: 'finish' | 'release' | 'cancel'; which: number };
    const genOp = (rr: R): Op => {
      const k = pick(rr, [
        'render',
        'render',
        'place',
        'place',
        'place',
        'finish',
        'release',
        'cancel',
      ] as const);
      if (k === 'render')
        return {
          kind: 'render',
          data: {
            shown: [0, 1, 2, 3].map(() => rr() < 0.65),
            width: [0, 1, 2, 3].map(() => pick(rr, [10, 20, 30])),
          },
        };
      if (k === 'place')
        return {
          kind: 'place',
          el: int(rr, 0, 3),
          prop: pick(rr, ['opacity', 'opacity', 'width'] as const),
          to: pick(rr, [0, 0.5, 1, 40, 80]),
          d: pick(rr, [0, 100, 300]),
        };
      return { kind: k, which: rr() };
    };
    /** A stage of four elements, a program, and how to run an op at t. */
    const setup = () => {
      const stage = document.createElement('div');
      document.body.append(stage);
      const els = [0, 1, 2, 3].map((i) => {
        const e = document.createElement('i');
        e.dataset.i = String(i);
        return e;
      });
      stage.append(...els);
      const program = createProgram();
      const placed: Placed[] = [];
      // A render from its data alone: which elements are in the page, a
      // width on those no entry binds yet (read as their baseline at the
      // first bind), and what the program shows on each (a read).
      const renderOf = (d: Data) => () => {
        stage.replaceChildren(...els.filter((_, i) => d.shown[i]));
        const bound = new Set(program.targets());
        els.forEach((e, i) => {
          if (!bound.has(e)) e.style.width = `${d.width[i]}px`;
        });
        stage.dataset.seen = els.map((e) => e.style.opacity || '-').join(',');
      };
      const run = (op: Op, t: number, inPage?: ReadonlySet<object>) => {
        if (op.kind === 'render') {
          program.update(t, renderOf(op.data), inPage ? { inPage } : undefined);
        } else if (op.kind === 'place') {
          const el = els[op.el]!;
          const value = op.prop === 'width' ? `${op.to}px` : op.to;
          try {
            placed.push(
              program.place(
                fromTo(
                  el,
                  { [op.prop]: op.prop === 'width' ? '5px' : 0 },
                  { [op.prop]: value, duration: op.d, ease: 'linear' }
                ),
                { at: t }
              )
            );
          } catch (e) {
            if (!(e instanceof TempoError)) throw e;
          }
        } else if (placed.length) {
          program[op.kind](placed[Math.floor(op.which * placed.length)]!, {
            at: t,
          });
        }
      };
      const shot = () =>
        snapshot(els) +
        els.map((e) => (e.isConnected ? 'in' : 'out')).join(',') +
        (stage.dataset.seen ?? '');
      return { stage, els, program, placed, run, shot };
    };
    for (let n = 0; n < 300; n++) {
      const seed = Math.floor(r() * 1e9);
      const ops = (s: number, count: number) => {
        const rr = rng(s);
        return Array.from({ length: count }, () => genOp(rr));
      };
      const prefix = ops(seed, int(rng(seed + 9), 1, 6));
      const stretch = ops(seed + 1, int(rng(seed + 8), 1, 8));
      // The tail starts with the candidate's render, as an on-air one does.
      const tail = [
        {
          kind: 'render',
          data: { shown: [true, false, true, true], width: [20, 10, 30, 10] },
        } as Op,
        ...ops(seed + 2, 6),
      ];
      const times = (from: number, list: Op[]) =>
        list.map((_, i) => from + 50 * i);
      // A: prefix, mark (and the targets in the page), the stretch written
      // and dropped, rewind, the tail whose first render's write reaches
      // the targets that were in the page at the mark.
      const a = setup();
      prefix.forEach((op, i) => a.run(op, times(0, prefix)[i]!));
      const t = 50 * prefix.length;
      const mark = a.program.mark();
      const inPage = new Set(
        a.program.targets().filter((x) => (x as Element).isConnected)
      );
      const kept = a.placed.length;
      stretch.forEach((op, i) => {
        a.run(op, times(t, stretch)[i]!);
        a.program.write(times(t, stretch)[i]! + 20);
      });
      a.program.rewind(mark);
      a.placed.length = kept;
      tail.forEach((op, i) =>
        a.run(op, times(t, tail)[i]!, i === 0 ? inPage : undefined)
      );
      // B: prefix and tail only.
      const b = setup();
      prefix.forEach((op, i) => b.run(op, times(0, prefix)[i]!));
      tail.forEach((op, i) => b.run(op, times(t, tail)[i]!));
      const end = t + 50 * tail.length + 400;
      const samples = sampleTimes(rng(seed + 3), b.program, [0, t, end]);
      for (const T of [...samples].reverse().concat(samples)) {
        a.program.write(T);
        b.program.write(T);
        expect(a.shot(), `seed ${seed} at ${T}`).toBe(b.shot());
        compared++;
      }
      a.stage.remove();
      b.stage.remove();
    }
    // Negative controls, run by hand: the tail's first render without
    // `inPage`, or rewind() without its restore, each fail a seed.
    expect(compared).toBeGreaterThan(3000);
  }, 120_000);

  test('a mark a truncate, another rewind or a dropBefore passed is refused', () => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(to(o, { x: 1, duration: 10 }), { at: 0 });
    const m1 = p.mark();
    p.place(to(o, { x: 2, duration: 10 }), { at: 10 });
    const m2 = p.mark();
    p.rewind(m1);
    expect(() => p.rewind(m2)).toThrow(/passed this mark/);
    p.place(to(o, { x: 3, duration: 10 }), { at: 10 });
    expect(() => p.rewind(m2)).toThrow(/passed this mark/);
    p.rewind(m1);
    expect(p.core.entries).toHaveLength(1);
    const r = p.reset({ at: 20 });
    p.place(to(o, { x: 4, duration: 10 }), { at: 30 });
    const m3 = p.mark();
    p.truncate(r);
    expect(() => p.rewind(m3)).toThrow(/passed this mark/);
    // A mark of another program.
    expect(() => createProgram().rewind(m1)).toThrow(/not a mark/);
  });

  test('dropBefore: a mark of one or more entries taken before it is refused, the mark of 0 entries is not and makes the first period again', () => {
    const o = { x: 0 };
    const p = createProgram();
    const m0 = p.mark();
    expect(m0.entries).toBe(0);
    p.place(to(o, { x: 1, duration: 10 }), { at: 0 });
    const r = p.reset({ at: 20 });
    p.place(to(o, { x: 2, duration: 10 }), { at: 30 });
    const before = p.mark();
    expect(p.core.periods).toHaveLength(2);
    p.dropBefore(r);
    // The program is the one that starts at r: r and what follows.
    expect(p.core.entries).toHaveLength(2);
    expect(p.core.periods).toHaveLength(1);
    // A mark that counts the same entries, taken before the drop.
    expect(before.entries).toBe(3);
    p.place(to(o, { x: 3, duration: 10 }), { at: 40 });
    expect(p.core.entries).toHaveLength(3);
    expect(() => p.rewind(before)).toThrow(/passed this mark/);
    // A mark taken after the drop works.
    const after = p.mark();
    p.place(to(o, { x: 4, duration: 10 }), { at: 50 });
    p.rewind(after);
    expect(p.core.entries).toHaveLength(3);
    // The mark of 0 entries: restore() and truncate().
    p.write(60);
    expect(o.x).toBe(3);
    p.rewind(m0);
    expect(p.core.entries).toHaveLength(0);
    expect(p.core.periods).toHaveLength(1);
    expect(p.core.periods[0]!.at).toBe(-Infinity);
    expect(o.x).toBe(0);
    // And the program works from there.
    p.place(to(o, { x: 5, duration: 10 }), { at: 0 });
    p.write(10);
    expect(o.x).toBe(5);
    expect(() => p.dropBefore(r)).toThrow(/unknown reset/);
    // A drop that removes nothing (the reset is the first entry) still
    // passes the marks taken before it: Core counts the drops.
    const q = createProgram();
    const first = q.reset({ at: 0 });
    q.place(to(o, { x: 1, duration: 10 }), { at: 0 });
    const kept = q.mark();
    q.dropBefore(first);
    expect(q.core.entries).toHaveLength(2);
    expect(() => q.rewind(kept)).toThrow(/passed this mark/);
  });

  test('a channel first bound after the mark is put back by the next write, and its baseline read again', () => {
    const o = { x: 5 };
    const p = createProgram();
    p.place(to(o, { x: 6, duration: 10 }), { at: 0 });
    const m = p.mark();
    const q = { y: 1 } as { y: number };
    p.place(to(q, { y: 100, duration: 100, ease: 'linear' }), { at: 20 });
    p.write(70);
    expect(q.y).not.toBe(1);
    p.rewind(m);
    p.write(70);
    expect(q.y).toBe(1);
    q.y = 3; // a render before the next bind
    p.place(to(q, { y: 13, duration: 100, ease: 'linear' }), { at: 20 });
    p.write(70);
    expect(q.y).toBe(8);
  });

  test('rewind() puts back a channel written on a target out of the page', () => {
    const stage = document.createElement('div');
    document.body.append(stage);
    const el = document.createElement('i');
    stage.append(el);
    const p = createProgram();
    p.place(to({ x: 0 }, { x: 1, duration: 10 }), { at: 0 });
    const m = p.mark();
    p.place(
      fromTo(el, { opacity: 0 }, { opacity: 1, duration: 100, ease: 'linear' }),
      {
        at: 0,
      }
    );
    p.write(50);
    expect(el.style.opacity).toBe('0.5');
    el.remove();
    p.rewind(m);
    expect(el.style.opacity).toBe('');
    expect(el.getAttribute('style')).toBeNull();
    stage.remove();
  });

  test('a control after the mark on a kept placement comes off, with its quiet index', () => {
    const o = { x: 0 };
    const p = createProgram();
    const a = p.place(
      fromTo(o, { x: 0 }, { x: 100, duration: 1000, ease: 'linear' }),
      {
        at: 0,
      }
    );
    const m = p.mark();
    p.finish(a, { at: 200 });
    p.write(500);
    expect(o.x).toBe(100);
    const P = p.core.entries[0] as { control: unknown };
    expect(P.control).not.toBeNull();
    p.rewind(m);
    expect(P.control).toBeNull();
    p.write(500);
    expect(o.x).toBe(50);
    // Its quiet times are a placement's with no control again: a cancel now
    // is taken as on a fresh program.
    p.cancel(a, { at: 600 });
    const fresh = createProgram();
    const o2 = { x: 0 };
    const b = fresh.place(
      fromTo(o2, { x: 0 }, { x: 100, duration: 1000, ease: 'linear' }),
      {
        at: 0,
      }
    );
    fresh.cancel(b, { at: 600 });
    for (const T of [0, 300, 599, 600, 900, 1200]) {
      p.write(T);
      fresh.write(T);
      expect(o.x, `at ${T}`).toBe(o2.x);
    }
    expect([...p.core.periods[0]!.quiet.values()]).toEqual([
      ...fresh.core.periods[0]!.quiet.values(),
    ]);
  });

  test('a reset after the mark takes its period', () => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(fromTo(o, { x: 0 }, { x: 100, duration: 1000, ease: 'linear' }), {
      at: 0,
    });
    const m = p.mark();
    p.reset({ at: 100 });
    p.place(to(o, { x: 7, duration: 10 }), { at: 200 });
    expect(p.core.periods).toHaveLength(2);
    p.write(500);
    expect(o.x).toBe(7);
    p.rewind(m);
    expect(p.core.periods).toHaveLength(1);
    p.write(500);
    expect(o.x).toBe(50);
  });

  test('a capture with a moment before the mark is kept, one at or after it taken again', () => {
    /** Two programs: one rewound past a stretch, one that never had it. */
    const build = (stretch: boolean) => {
      const o = { x: 0 };
      const p = createProgram();
      p.place(fromTo(o, { x: 0 }, { x: 100, duration: 1000, ease: 'linear' }), {
        at: 0,
      });
      // Captures x at 300 (30).
      p.place(to(o, { x: 50, duration: 400, ease: 'linear' }), { at: 300 });
      p.write(500);
      const m = p.mark();
      if (stretch) {
        // A placement after the mark that a later capture would read.
        p.place(fromTo(o, { x: 900 }, { x: 900, duration: 400 }), { at: 600 });
        p.place(to(o, { x: 0, duration: 400, ease: 'linear' }), { at: 700 });
        p.write(800);
        p.write(1200);
        p.rewind(m);
      }
      // Captures at 700 again, over what the program holds now.
      p.place(to(o, { x: 0, duration: 400, ease: 'linear' }), { at: 700 });
      return { o, p };
    };
    const a = build(true);
    const b = build(false);
    for (const T of [1200, 0, 299, 300, 500, 700, 800, 1000, 1100, 1400, 650]) {
      a.p.write(T);
      b.p.write(T);
      expect(a.o.x, `at ${T}`).toBe(b.o.x);
    }
    a.p.write(800);
    expect(a.o.x).toBe(37.5);
  });

  test('targets() lists the targets bound in the current period in the order first bound, the kept ones first after a rewind', () => {
    const [a, b, c] = [{ v: 0 }, { v: 0 }, { v: 0 }];
    const p = createProgram();
    p.place(to(a, { v: 1, duration: 10 }), { at: 0 });
    const m = p.mark();
    p.place(to(b, { v: 1, duration: 10 }), { at: 10 });
    p.place(to([a, c], { v: 1, duration: 10 }), { at: 20 });
    expect(p.targets()).toEqual([a, b, c]);
    p.rewind(m);
    expect(p.targets()).toEqual([a]);
    p.place(to(c, { v: 1, duration: 10 }), { at: 10 });
    expect(p.targets()).toEqual([a, c]);
    p.reset({ at: 30 });
    expect(p.targets()).toEqual([]);
  });

  test('update(t, render, { inPage }): the first write counts exactly inPage as in the page, for the first write only', () => {
    const stage = document.createElement('div');
    document.body.append(stage);
    const out = document.createElement('i');
    const kept = document.createElement('b');
    stage.append(kept);
    const p = createProgram();
    const anim = (el: Element) =>
      fromTo(el, { opacity: 0 }, { opacity: 1, duration: 100, ease: 'linear' });
    stage.append(out);
    p.place(anim(out), { at: 0 });
    p.place(anim(kept), { at: 0 });
    p.write(50);
    out.remove();
    p.write(60);
    expect(out.style.opacity).toBe('');
    // `out` is out of the page and counted in it; `kept` is in it and not.
    const seen: string[] = [];
    p.update(
      70,
      () => {
        seen.push(out.style.opacity, kept.style.opacity);
      },
      { inPage: new Set([out]) }
    );
    expect(seen).toEqual(['0.7', '']);
    // The second write is as without it: `out` is skipped and put back,
    // `kept` (in the page) written.
    expect(out.style.opacity).toBe('');
    expect(kept.style.opacity).toBe('0.7');
    // The next update is plain again.
    seen.length = 0;
    p.update(80, () => {
      seen.push(out.style.opacity, kept.style.opacity);
    });
    expect(seen).toEqual(['', '0.8']);
    stage.remove();
  });

  test('a player has no inPage', () => {
    const player = createPlayer({ clock: new FakeClock() });
    expect(() =>
      (player.update as (r: () => void, o: unknown) => unknown)(() => {}, {
        inPage: new Set(),
      })
    ).toThrow(/manual program/);
    expect('mark' in player).toBe(false);
    expect('rewind' in player).toBe(false);
    expect('targets' in player).toBe(false);
    expect('dropBefore' in player).toBe(false);
    player.dispose();
  });
});

// A rewind drops its placements newest first, and each search of the
// period's indexes for one starts from the end, so dropping N placements
// costs N entries, not N² (§5.6; on-air review round 3: Astra, Sol).
describe('the cost of a rewind', () => {
  const sizes = [64, 128, 256];

  test('N dropped marker placements behind one kept placement: the marker lists searched grow with N, not N²', () => {
    for (const n of sizes) {
      const p = createProgram();
      p.place(hold(1), { at: 0 });
      const m = p.mark();
      for (let i = 0; i < n; i++) p.place(marker('m'), { at: i + 1 });
      const counter = countSearches(
        new Set(p.core.periods.map((x) => x.withMarkers))
      );
      try {
        p.rewind(m);
      } finally {
        counter.restore();
      }
      expect(counter.visited).toBeLessThanOrEqual(n);
      expect(p.core.period.withMarkers).toHaveLength(0);
    }
  });

  test('N dropped marker-free placements behind N kept marker placements: no marker list is searched', () => {
    for (const n of sizes) {
      const p = createProgram();
      for (let i = 0; i < n; i++) p.place(marker('m'), { at: i });
      const m = p.mark();
      for (let i = 0; i < n; i++) p.place(hold(1), { at: n + i });
      const counter = countSearches(
        new Set(p.core.periods.map((x) => x.withMarkers))
      );
      try {
        p.rewind(m);
      } finally {
        counter.restore();
      }
      expect(counter.visited).toBe(0);
      expect(p.core.period.withMarkers).toHaveLength(n);
    }
  });

  test('N dropped marker placements behind N kept ones: the marker lists searched grow with N, not N²', () => {
    for (const n of sizes) {
      const p = createProgram();
      for (let i = 0; i < n; i++) p.place(marker('m'), { at: i });
      const m = p.mark();
      for (let i = 0; i < n; i++) p.place(marker('m'), { at: n + i });
      const counter = countSearches(
        new Set(p.core.periods.map((x) => x.withMarkers))
      );
      try {
        p.rewind(m);
      } finally {
        counter.restore();
      }
      expect(counter.visited).toBeLessThanOrEqual(n);
      expect(p.core.period.withMarkers).toHaveLength(n);
    }
  });

  test('N dropped placements that each bind 3 new channels on one target, behind N kept channels on it: the target lists searched grow with the channels unbound, not their square', () => {
    for (const n of sizes) {
      const p = createProgram();
      const box: Record<string, number> = {};
      for (let i = 0; i < n; i++) {
        for (const k of ['k', 'a', 'b', 'c']) box[`${k}${i}`] = 0;
      }
      for (let i = 0; i < n; i++) {
        p.place(to(box, { [`k${i}`]: 1, duration: 10 }), { at: i });
      }
      const m = p.mark();
      for (let i = 0; i < n; i++) {
        p.place(
          to(box, {
            [`a${i}`]: 1,
            [`b${i}`]: 1,
            [`c${i}`]: 1,
            duration: 10,
          }),
          { at: n + i }
        );
      }
      const lists = new Set<unknown[]>(p.core.period.byTarget.values());
      const counter = countSearches(lists);
      try {
        p.rewind(m);
      } finally {
        counter.restore();
      }
      expect(counter.visited).toBeLessThanOrEqual(3 * n);
      expect(p.core.period.byTarget.get(box)).toHaveLength(n);
    }
  });
});

// On-air review round 3 (Fable): truncateTo's sweep of the unstored queue
// sweeps only the current period. A rewind that drops many placements with
// queued captures must leave the kept period's queue swept, whichever
// period is the kept one, and the program must draw as one that never had
// the dropped entries.
describe("the rewind sweeps the kept period's unstored queue", () => {
  const delayed = (box: object, x: number) =>
    to(box, { x, duration: 100, delay: 1e9, fill: 'none' });

  type Case = {
    name: string;
    /** Resets before the mark's period. */
    before: number;
    /** A reset right before the mark's placement. */
    resetAtMark: boolean;
    /** Resets after the dropped placements, each with placements of its own. */
    after: number;
  };

  const cases: Case[] = [
    { name: 'first period kept', before: 0, resetAtMark: false, after: 0 },
    { name: 'a later period kept', before: 3, resetAtMark: true, after: 0 },
    {
      name: 'kept period, then resets dropped',
      before: 3,
      resetAtMark: true,
      after: 5,
    },
    {
      name: 'first period kept, resets dropped',
      before: 0,
      resetAtMark: false,
      after: 5,
    },
    { name: '100 periods before', before: 100, resetAtMark: true, after: 2 },
  ];

  for (const c of cases) {
    test(`200 dropped placements with queued captures: the queue's stale count is exact, the queue swept, and the frames those of a program that never had them (${c.name})`, () => {
      const out: string[] = [];
      for (const variant of ['rewound', 'never'] as const) {
        const box = { x: 0 };
        const other = { x: 0 };
        const program = createProgram();
        const core = program.core;
        let t = 0;
        for (let i = 0; i < c.before; i++) {
          program.place(to(other, { x: i, duration: 10 }), { at: (t += 20) });
          program.reset({ at: (t += 20) });
        }
        if (c.resetAtMark && c.before === 0) program.reset({ at: (t += 20) });
        program.place(delayed(box, 1), { at: (t += 20) });
        const mark = program.mark();
        const periodKept = core.period;
        if (variant === 'rewound') {
          let u = t;
          for (let i = 0; i < 200; i++)
            program.place(delayed(box, 2 + i), { at: (u += 1) });
          for (let i = 0; i < c.after; i++) {
            program.reset({ at: (u += 5) });
            for (let k = 0; k < 20; k++)
              program.place(delayed(box, 500 + k), { at: (u += 1) });
          }
          program.write(u);
          expect(core.periods.length).toBe(
            1 + c.before + (c.resetAtMark && c.before === 0 ? 1 : 0) + c.after
          );
          program.rewind(mark);
          expect(core.period).toBe(periodKept);
          const items = core.period.unstored.items;
          const stale = items.filter((e) => core.entries[e.P.index] !== e.P);
          // The count is exact, and the queue swept: at most 64 stale
          // entries or fewer than half.
          expect(core.period.unstoredStale).toBe(stale.length);
          expect(stale.length <= 64 || stale.length * 2 < items.length).toBe(
            true
          );
        }
        program.place(to(box, { x: 50, duration: 100 }), { at: t + 1000 });
        const frames = [t, t + 1000, t + 1050, t + 1100, t + 5000].map((T) => {
          program.write(T);
          return `${T - t}:${box.x},${other.x}`;
        });
        out.push(frames.join(' '));
      }
      expect(out[0]).toBe(out[1]);
    });
  }
});

// Issue 1, item 319: the last entry before a mark can be earlier than one
// before it, when the first write of place() appended a later one. A rewind
// puts the program's last time back to the one it had at the mark, not to
// the last kept entry's.
describe("the program's last time after a rewind (item 319)", () => {
  const early = (what: string, at: number, last: number) =>
    expect.objectContaining({
      code: 'time',
      message: `${what}: at ${at} is before the last entry's at ${last}; entries are appended in time order`,
    });

  /**
   * A place at 0, then one at 50 whose first write appends `kind` at 200,
   * with a mark before and after it.
   */
  function pair(kind: 'reset' | 'place', onSet?: () => void) {
    let armed = false;
    const program = createProgram({
      draw: () => {
        if (!armed) return;
        armed = false;
        if (kind === 'reset') program.reset({ at: 200 });
        else program.place(set({ y: 0 }, { y: 1 }), { at: 200 });
      },
    });
    let x = 0;
    const box = {
      get x() {
        return x;
      },
      set x(v: number) {
        x = v;
        onSet?.();
      },
    };
    program.place(set({ y: 0 }, { y: 1 }), { at: 0 });
    const before = program.mark();
    armed = true;
    program.place(set(box, { x: 100 }), { at: 50 });
    expect(program.core.entries.map((e) => [e.kind, e.at])).toEqual([
      ['place', 0],
      [kind, 200],
      ['place', 50],
    ]);
    return { program, before, after: program.mark() };
  }

  test.each(['reset', 'place'] as const)(
    'a %s at 200 before the last kept entry, at 50: 200 again, and the time before it once that goes too',
    (kind) => {
      const { program, before, after } = pair(kind);
      program.reset({ at: 350 });
      program.rewind(after);
      expect(() => program.reset({ at: 80 })).toThrow(early('reset', 80, 200));
      program.reset({ at: 200 });
      program.rewind(before);
      program.reset({ at: 10 });
      expect(program.core.entries.map((e) => [e.kind, e.at])).toEqual([
        ['place', 0],
        ['reset', 10],
      ]);
    }
  );

  test("a reset from a setter in the rewind's put-back is held to the mark's last time, and sets the next", () => {
    let nested = false;
    let error: unknown;
    const { program, after } = pair('reset', () => {
      if (!nested) return;
      nested = false;
      try {
        program.reset({ at: 80 });
      } catch (e) {
        error = e;
      }
      program.reset({ at: 250 });
    });
    program.reset({ at: 350 });
    program.write(300);
    nested = true;
    program.rewind(after);
    expect(nested).toBe(false);
    expect(error).toEqual(early('reset', 80, 200));
    expect(() => program.reset({ at: 220 })).toThrow(early('reset', 220, 250));
  });
});

// A first write whose user code places later than the placement it belongs to
// leaves a placement that starts before an earlier entry on the same channel.
// A rewind past it puts back the channel's first time and order mark: they
// used to stay, so the channel showed its baseline from the dropped start.
describe('a rewind past a placement that starts before an earlier entry on its channel (item 322)', () => {
  /**
   * Places at `times` in turn, each from the first write of the one before
   * it, so the entries are in the opposite order. `marks[n]` is the mark
   * with `n` entries.
   */
  function nested(times: readonly number[]) {
    const box = { x: 0 };
    let depth = 0;
    const program: Program = createProgram({ draw: () => place() });
    const marks: Mark[] = [program.mark()];
    const place = () => {
      const at = times[depth];
      if (at === undefined) return;
      depth++;
      program.place(set(box, { x: at }), { at });
      marks.push(program.mark());
    };
    place();
    expect(program.core.entries.map((e) => e.at)).toEqual([...times].reverse());
    const state = () => {
      const { entries, lastAt, period } = program.core;
      return {
        entries: entries.map((e) => e.at),
        lastAt,
        firstAt: [...period.firstAt.values()],
        unordered: period.unordered.size > 0,
      };
    };
    return { program, box, marks, state };
  }

  test('a set at 50 whose first draw places the same property at 200 and marks: nothing has started at 100', () => {
    const { program, box, marks, state } = nested([50, 200]);
    expect(program.sample(100).has(box)).toBe(true);
    program.rewind(marks[1]!);
    expect(state()).toEqual({
      entries: [200],
      lastAt: 200,
      firstAt: [200],
      unordered: false,
    });
    expect(program.sample(100).has(box)).toBe(false);
    // The property is the host's until 200, so its write is no violation.
    program.write(100);
    box.x = 7;
    expect(program.check()).toEqual([]);
    program.write(200);
    expect(box.x).toBe(200);
  });

  test('a channel already unordered before the dropped placement stays so, with its own first time', () => {
    const { program, box, marks, state } = nested([50, 200, 300]);
    program.rewind(marks[2]!);
    expect(state()).toEqual({
      entries: [300, 200],
      lastAt: 300,
      firstAt: [200],
      unordered: true,
    });
    expect(program.sample(100).has(box)).toBe(false);
    // The later entry shows from its start on, also at 300.
    expect(program.sample(250).get(box)?.get('x')).toMatchObject({ n: 200 });
    expect(program.sample(350).get(box)?.get('x')).toMatchObject({ n: 200 });
  });

  test('a rewind that drops several, all at once or one at a time: the first time and the order mark of the entries left', () => {
    const times = [50, 100, 150, 200];
    const left = [
      { entries: [200], lastAt: 200, firstAt: [200], unordered: false },
      { entries: [200, 150], lastAt: 200, firstAt: [150], unordered: true },
      {
        entries: [200, 150, 100],
        lastAt: 200,
        firstAt: [100],
        unordered: true,
      },
    ];
    for (const n of [1, 2, 3]) {
      const { program, box, marks, state } = nested(times);
      program.rewind(marks[n]!);
      expect(state()).toEqual(left[n - 1]);
      expect(program.sample(75).has(box)).toBe(false);
    }
    const { program, marks, state } = nested(times);
    for (const n of [3, 2, 1]) {
      program.rewind(marks[n]!);
      expect(state()).toEqual(left[n - 1]);
    }
  });

  test('random programs whose first writes place, reset and mark: after each rewind, the indexes and samples of a program given only the entries left', () => {
    interface Target {
      x: number;
      y: number;
    }
    type Make = (targets: readonly Target[]) => Animation;
    /** An entry as it was appended, to append to another program. */
    type Logged =
      | { at: number; reset: true }
      | { at: number; reset: false; make: Make; keys: string[] };
    const NAMES = ['a', 'b', 'c'];
    const TIMES = Array.from({ length: 40 }, (_, i) => i * 50 - 25);
    const targetsOf = (): Target[] => NAMES.map(() => ({ x: 0, y: 0 }));

    const genPlace = (r: R): { make: Make; keys: string[] } => {
      const tracks = Array.from({ length: int(r, 1, 3) }, () => ({
        i: int(r, 0, 2),
        key: pick(r, ['x', 'y'] as const),
        value: pick(r, [int(r, 1, 50), `+=${int(r, 1, 5)}`]),
        duration: pick(r, [0, 50, 150]),
      }));
      const marked = r() < 0.3;
      return {
        make: (targets) =>
          par(
            ...tracks.map(({ i, key, value, duration }) =>
              duration === 0 && typeof value === 'number'
                ? set(targets[i]!, { [key]: value })
                : to(targets[i]!, { [key]: value, duration, ease: 'linear' })
            ),
            ...(marked ? [marker('m')] : [])
          ),
        keys: tracks.map(({ i, key }) => `${NAMES[i]}.${key}`),
      };
    };

    const shape = (p: Program, targets: readonly object[]) => {
      const { core } = p;
      const name = (t: object) => NAMES[targets.indexOf(t as Target)];
      return {
        entries: core.entries.map((e) => [e.kind, e.at, e.index]),
        lastAt: core.lastAt,
        periods: core.periods.map((per) => ({
          at: per.at,
          placements: per.placements.map((P) => P.index),
          byChan: [...per.byChan].map(([c, l]) => [
            name(c.target),
            c.name,
            l.map((P) => P.index),
            per.firstAt.get(c),
            per.unordered.has(c),
          ]),
          sizes: [per.firstAt.size, per.unordered.size],
          byTarget: [...per.byTarget].map(([t, cs]) => [
            name(t),
            cs.map((c) => c.name),
          ]),
          awake: [...per.awake].map(name),
          withMarkers: per.withMarkers.map((P) => P.index),
        })),
        samples: TIMES.map((T) =>
          [...p.sample(T)].map(([t, m]) => [name(t), [...m]])
        ),
      };
    };

    const r = rng(322);
    const seen = { rewinds: 0, early: 0, several: 0 };
    for (let k = 0; k < 300; k++) {
      const seed = Math.floor(r() * 1e9);
      const ra = rng(seed);
      const targets = targetsOf();
      let log: Logged[] = [];
      let marks: Mark[] = [];
      let depth = 0;
      const place = (at: number) => {
        const { make, keys } = genPlace(ra);
        program.place(make(targets), { at });
        log.push({ at, reset: false, make, keys });
      };
      const mark = () => {
        if (log.length > 0 && ra() < 0.6) marks.push(program.mark());
      };
      // User code of the first write: it may append later entries, whose
      // own first writes may too, and mark before and after them.
      const program: Program = createProgram({
        draw: () => {
          if (depth === 0 || depth > 4 || ra() < 0.15) return;
          depth++;
          mark();
          const at = Math.max(program.core.lastAt, 0) + int(ra, 0, 4) * 50;
          if (ra() < 0.08) {
            log.push({ at, reset: true });
            program.reset({ at });
          } else place(at);
          mark();
          depth--;
        },
      });
      for (let step = 0; step < 10; step++) {
        if (marks.length === 0 || ra() < 0.75) {
          depth = 1;
          place(Math.max(program.core.lastAt, 0) + int(ra, 0, 2) * 50);
          depth = 0;
          mark();
          continue;
        }
        const n = int(ra, 0, marks.length - 1);
        const target = marks[n]!;
        const dropped = log.slice(target.entries);
        program.rewind(target);
        marks = marks.slice(0, n + 1);
        log = log.slice(0, target.entries);
        // Another program, given the entries left in their order. Core's own
        // place() takes a time before the last entry's.
        const others = targetsOf();
        const other = createProgram();
        for (const e of log) {
          if (e.reset) other.core.reset(e.at);
          else other.core.place(e.make(others), e.at, () => {});
        }
        expect(shape(program, targets), `seed ${seed}, step ${step}`).toEqual(
          shape(other, others)
        );
        seen.rewinds++;
        // Per property, the dropped placements that start before one left in
        // their period: the last one left, up to the first dropped reset.
        const early = new Map<string, number>();
        const kept = log.slice(log.findLastIndex((e) => e.reset) + 1);
        for (const e of dropped) {
          if (e.reset) break;
          for (const key of new Set(e.keys)) {
            if (
              kept.some((q) => !q.reset && q.at > e.at && q.keys.includes(key))
            )
              early.set(key, (early.get(key) ?? 0) + 1);
          }
        }
        if (early.size > 0) seen.early++;
        if ([...early.values()].some((c) => c > 1)) seen.several++;
      }
    }
    // The seeds reach what the restore is for.
    expect(seen.rewinds, JSON.stringify(seen)).toBeGreaterThan(300);
    expect(seen.early, JSON.stringify(seen)).toBeGreaterThan(50);
    expect(seen.several, JSON.stringify(seen)).toBeGreaterThan(10);
  });
});
