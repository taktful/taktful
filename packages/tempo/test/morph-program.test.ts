import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  at,
  createPlayer,
  createProgram,
  delay,
  type Player,
  formatValue,
  from,
  fromTo,
  loop,
  par,
  reverse,
  repeat,
  seq,
  set,
  speed,
  to,
  type Program,
  type Value,
  warp,
} from '../src/index.ts';
import {
  morph,
  morphPlan,
  type Morph,
  type MorphOptions,
} from '../src/path.ts';
import {
  BASELINE,
  morphKey,
  type MorphSpec,
  type Placement,
} from '../src/model.ts';
import { heldPastBound } from '../src/evaluate.ts';
import { Reference } from './support/reference.ts';
import { FakeClock } from './support/fake-clock.ts';
import { leastMs } from './support/cpu-clock.ts';
import { frameAt, pairOf } from './support/morph-helpers.ts';

// Morph (§5.12) in programs and players: the fit decided from the ends
// whatever was sampled before, captures, the cache, idle work, warnings,
// overflow and how its values are written.

afterEach(() => {
  document.body.innerHTML = '';
});

const lin = { ease: 'linear' } as const;
const A = 'M0 0 L100 0 L100 100 L0 100 Z';
const B = 'M0 0 L100 0 L0 100 Z';
const D = 'M100 100 L0 100 L0 0 L100 0 Z';
/** A row for A and D that takes each corner to the opposite one. */
const HALF_TURN: MorphOptions['match'] = [
  [
    [0, 0],
    [1, 1],
    [2, 2],
    [3, 3],
  ],
];

/** A morph whose pairings are counted. */
function counted(options: MorphOptions = {}): [Morph, { pairs: number }] {
  const spec = (morph(options) as unknown as Record<symbol, MorphSpec>)[
    morphKey
  ]!;
  const n = { pairs: 0 };
  const wrapped: MorphSpec = {
    bind: (slot) => {
      const b = spec.bind(slot);
      return {
        ...b,
        pair: (c) => {
          n.pairs++;
          return b.pair(c);
        },
      };
    },
  };
  return [{ [morphKey]: wrapped } as unknown as Morph, n];
}

/** The written string of a plain object's `d` at T, on the library and the reference, which must agree. */
function d(p: Program, T: number, t: object): string {
  const v = p.sample(T).get(t)?.get('d');
  const ref = new Reference(p.core).sample(T);
  const chan = [...ref.keys()].find((c) => c.target === t && c.name === 'd');
  const rv = chan ? ref.get(chan) : undefined;
  if (v === undefined || v === 'baseline') {
    expect(rv === undefined || rv === BASELINE).toBe(true);
    return 'baseline';
  }
  expect(formatValue(rv as Value)).toBe(formatValue(v));
  return formatValue(v);
}

function warnings(): { list: string[]; onWarning: (m: string) => void } {
  const list: string[] = [];
  return { list, onWarning: (m) => list.push(m) };
}

describe('the fit is decided from the ends (P-U1)', () => {
  test("Astra's two histories and a fresh program show the point (50, 50)", () => {
    const pins = { ...morphPlan(A, D), match: HALF_TURN };
    const run = (history: 'between' | 'none' | 'fresh') => {
      const target = { d: A };
      const w = warnings();
      const p = createProgram({ onWarning: w.onWarning });
      const morphing = () =>
        p.place(
          delay(
            to(target, {
              d: { to: D, morph: morph(pins) },
              duration: 1000,
              ...lin,
            }),
            1000
          ),
          { at: 0 }
        );
      if (history === 'fresh') {
        // The entries the releases leave: the morph alone over the baseline.
        morphing();
      } else {
        const lower = p.place(set(target, { d: B }), { at: 0 });
        const cover = p.place(set(target, { d: A }), { at: 0 });
        morphing();
        p.release(cover, { at: 100 });
        // Between the releases the capture is the triangle, a misfit.
        if (history === 'between') p.sample(1500);
        p.release(lower, { at: 200 });
      }
      const frame = d(p, 1500, target);
      p.write(1500);
      return { frame, warnings: w.list };
    };
    const between = run('between');
    const none = run('none');
    const fresh = run('fresh');
    expect(between.frame).toBe(fresh.frame);
    expect(none.frame).toBe(fresh.frame);
    expect(fresh.frame).toMatch(/^M50 50(C50 50 50 50 50 50){4}Z$/);
    // The drop was seen only where the triangle was sampled.
    expect(between.warnings).toHaveLength(1);
    expect(between.warnings[0]).toMatch(
      /pins are dropped.*segment counts differ/
    );
    expect(none.warnings).toEqual([]);
    expect(fresh.warnings).toEqual([]);
  });

  test("Fable's rewind shows the plan's frame, and so does export from the checkpoint", () => {
    const reg = (n: number, r: number) =>
      'M' +
      Array.from({ length: n }, (_, i) => {
        const a = (2 * Math.PI * i) / n;
        return `${(100 + r * Math.cos(a)).toFixed(3)} ${(100 + r * Math.sin(a)).toFixed(3)}`;
      }).join(' L') +
      ' Z';
    const OCT = reg(8, 60);
    const SQ = 'M40 40 L160 40 L160 160 L40 160 Z';
    const STAR =
      'M' +
      Array.from({ length: 10 }, (_, i) => {
        const a = -Math.PI / 2 + (Math.PI * i) / 5;
        const r = i % 2 ? 30 : 80;
        return `${(100 + r * Math.cos(a)).toFixed(3)} ${(100 + r * Math.sin(a)).toFixed(3)}`;
      }).join(' L') +
      ' Z';
    const auto = morphPlan(SQ, STAR);
    // Each place of the square meets the opposite side of the star.
    const pins = {
      ...auto,
      match: [
        auto.match[0]!.map(([f, t]): [number, number] => [f, (t + 5) % 10]),
      ],
    };
    const build = () => {
      const target = { d: SQ };
      const p = createProgram({ onWarning: () => {} });
      p.place(set(target, { d: OCT }), { at: 0 });
      const cover = p.place(set(target, { d: SQ }), { at: 0 });
      p.place(
        delay(
          to(target, {
            d: { to: STAR, morph: morph(pins) },
            duration: 1000,
            ...lin,
          }),
          1000
        ),
        { at: 0 }
      );
      return { p, target, cover };
    };
    const fresh = build();
    const rewound = build();
    const mark = rewound.p.mark();
    rewound.p.release(rewound.cover, { at: 200 });
    rewound.p.write(1500); // the octagon capture misfits: the pins drop
    expect(rewound.target.d).toBe(frameAt(pairOf(OCT, STAR).pg, 0.5));
    rewound.p.rewind(mark);
    expect(d(rewound.p, 1500, rewound.target)).toBe(
      d(fresh.p, 1500, fresh.target)
    );
    expect(d(fresh.p, 1500, fresh.target)).toBe(
      frameAt(pairOf(SQ, STAR, pins).pg, 0.5)
    );
    // Export from the checkpoint: every frame written equals a fresh program's.
    for (let T = 900; T <= 2100; T += 40) {
      rewound.p.write(T);
      fresh.p.write(T);
      expect(rewound.target.d).toBe(fresh.target.d);
    }
  });

  test("a cached pairing whose key matches gives a fresh pairing's frames, when the capture comes back", () => {
    const pins = { ...morphPlan(A, D), match: HALF_TURN };
    const target = { d: A };
    const [m, n] = counted(pins);
    const p = createProgram({ onWarning: () => {} });
    const lower = p.place(set(target, { d: B }), { at: 0 });
    const cover = p.place(set(target, { d: A }), { at: 0 });
    p.place(
      delay(
        to(target, { d: { to: D, morph: m }, duration: 1000, ...lin }),
        1000
      ),
      {
        at: 0,
      }
    );
    const before = p.sample(1500).get(target)!.get('d');
    expect(n.pairs).toBe(1);
    p.release(cover, { at: 100 });
    const tri = formatValue(p.sample(1500).get(target)!.get('d') as Value);
    expect(n.pairs).toBe(2);
    expect(tri).toBe(frameAt(pairOf(B, D).pg, 0.5));
    p.release(lower, { at: 200 });
    expect(formatValue(p.sample(1500).get(target)!.get('d') as Value)).toBe(
      formatValue(before as Value)
    );
    // The cache keeps the latest pairing, the triangle's: back to the
    // square it pairs a third time, then hits.
    expect(n.pairs).toBe(3);
    p.sample(1600);
    p.sample(1700);
    expect(n.pairs).toBe(3);
  });

  test('a held capture taken again with an equal value hits the cache (Fable N2)', () => {
    const t = { d: A };
    const p = createProgram();
    const bottom = p.place(set(t, { d: D }), { at: 0 });
    p.place(
      fromTo(
        t,
        { d: A },
        { d: { to: B, morph: morph() }, duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    const [m, n] = counted();
    p.place(
      delay(to(t, { d: { to: D, morph: m }, duration: 1000, ...lin }), 500),
      { at: 0 }
    );
    const P = p.core.entries.at(-1) as Placement;
    const part = P.morphParts[0]!;
    const at = (T: number) =>
      formatValue(p.sample(T).get(t)!.get('d') as Value);
    const first = at(750);
    expect(n.pairs).toBe(1);
    const held = P.captures.get(part)!.value;
    expect(held.type).toBe('path');
    // Released under the lower morph: the capture is dropped, and taken
    // again it is an equal held value, a new object.
    p.release(bottom, { at: 100 });
    expect(P.captures.has(part)).toBe(false);
    expect(at(750)).toBe(first);
    const again = P.captures.get(part)!.value;
    expect(again).not.toBe(held);
    expect(n.pairs).toBe(1);
  });
});

describe('when pairing happens (§4.12)', () => {
  test("a track's own check never pairs it; a capture that reads it does (Astra's overlap)", () => {
    const t = { d: A };
    const [m, n] = counted();
    const p = createProgram();
    p.place(
      fromTo(t, { d: A }, { d: { to: B, morph: m }, duration: 1000, ...lin }),
      {
        at: 0,
      }
    );
    expect(n.pairs).toBe(0);
    p.place(to(t, { d: { to: D, morph: morph() }, duration: 1000, ...lin }), {
      at: 500,
    });
    expect(n.pairs).toBe(1);
    // The capture is the morph's held value at half way.
    expect(d(p, 500, t)).toBe(frameAt(pairOf(A, B).pg, 0.5));
    for (const T of [750, 1000, 1499, 1500]) d(p, T, t);
  });

  test('the ends do not pair; the first value between them does', () => {
    const t = { d: A };
    const [m, n] = counted();
    const p = createProgram();
    p.place(
      fromTo(t, { d: A }, { d: { to: B, morph: m }, duration: 1000, ...lin }),
      {
        at: 0,
      }
    );
    p.sample(0);
    p.sample(1000);
    p.sample(2000);
    expect(n.pairs).toBe(0);
    p.sample(1);
    expect(n.pairs).toBe(1);
    p.sample(999);
    expect(n.pairs).toBe(1);
  });

  test('a virtual run after a finish pairs an earlier morph, with the same frames (Astra, Sol)', () => {
    // A finished placement whose second tween captures the first morph at
    // the finish, in the virtual run.
    const t = { d: A };
    const p = createProgram();
    const P = p.place(
      seq(
        fromTo(
          t,
          { d: A },
          { d: { to: B, morph: morph() }, duration: 1000, ...lin }
        ),
        to(t, { d: { to: D, morph: morph() }, duration: 1000, ...lin })
      ),
      { at: 0 }
    );
    p.finish(P, { at: 500 });
    for (const T of [0, 250, 499, 500, 750, 1500, 2500]) d(p, T, t);
    // A fractional repeat freezes the morph between its ends.
    const u = { d: A };
    const q = createProgram();
    q.place(
      repeat(
        fromTo(
          u,
          { d: A },
          { d: { to: B, morph: morph() }, duration: 1000, ...lin }
        ),
        { iterations: 1.5 }
      ),
      { at: 0 }
    );
    q.place(to(u, { d: { to: D, morph: morph() }, duration: 1000, ...lin }), {
      at: 2000,
    });
    expect(d(q, 1800, u)).toBe(frameAt(pairOf(A, B).pg, 0.5));
    for (const T of [2000, 2500, 3000]) d(q, T, u);
  });
});

describe('the cache', () => {
  test('a capture that differs from the last past the sixth decimal pairs again', () => {
    const t = { d: A };
    const p = createProgram();
    const first = p.place(
      fromTo(
        t,
        { d: A },
        { d: { to: B, morph: morph() }, duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    const [m, n] = counted();
    p.place(
      delay(to(t, { d: { to: D, morph: m }, duration: 1000, ...lin }), 500),
      {
        at: 0,
      }
    );
    const at = (T: number) =>
      formatValue(p.sample(T).get(t)!.get('d') as Value);
    at(1000);
    expect(n.pairs).toBe(1);
    // Frozen a hair before half way: the capture moves by about 1e-8.
    p.cancel(first, { at: 499.9999999 });
    const moved = at(1000);
    expect(n.pairs).toBe(2);
    const fresh = createProgram();
    const f1 = fresh.place(
      fromTo(
        t,
        { d: A },
        { d: { to: B, morph: morph() }, duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    fresh.place(
      delay(
        to(t, { d: { to: D, morph: morph() }, duration: 1000, ...lin }),
        500
      ),
      {
        at: 0,
      }
    );
    fresh.cancel(f1, { at: 499.9999999 });
    expect(formatValue(fresh.sample(1000).get(t)!.get('d') as Value)).toBe(
      moved
    );
  });
});

describe('failures after bind', () => {
  test('a capture that fails the check gives a discrete track and one warning, in to()', () => {
    const t = { d: A };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    p.place(set(t, { d: 'not a path' }), { at: 0 });
    const cover = p.place(set(t, { d: A }), { at: 0 });
    p.place(
      delay(
        to(t, { d: { to: B, morph: morph() }, duration: 1000, ...lin }),
        1000
      ),
      {
        at: 0,
      }
    );
    p.release(cover, { at: 100 });
    expect(d(p, 1400, t)).toBe('not a path');
    expect(d(p, 1600, t)).toBe(B);
    p.write(1400);
    p.write(1600);
    expect(w.list).toHaveLength(1);
    expect(w.list[0]).toMatch(
      /the morph's check fails on the captured end.*discrete/
    );
  });

  test('in from(), from the authored source to the captured destination', () => {
    const t = { d: A };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    const big =
      'M0 0' +
      Array.from({ length: 1001 }, (_, i) => ` L${i} ${i % 3}`).join('');
    p.place(set(t, { d: big }), { at: 0 });
    const cover = p.place(set(t, { d: A }), { at: 0 });
    p.place(
      delay(
        from(t, { d: { from: B, morph: morph() }, duration: 1000, ...lin }),
        1000
      ),
      {
        at: 0,
      }
    );
    p.release(cover, { at: 100 });
    expect(d(p, 1400, t)).toBe(B);
    expect(d(p, 1600, t)).toBe(big);
    p.write(1600);
    expect(w.list).toHaveLength(1);
    expect(w.list[0]).toMatch(/over the cap/);
  });

  test('a capture that fails at bind is a bind error suggesting a from value', () => {
    const t = { d: 'not a path' };
    expect(() =>
      createProgram().place(to(t, { d: { to: B, morph: morph() } }), { at: 0 })
    ).toThrow(/captured start does not morph.*give a from value/);
  });

  test('a stale plan on two authored ends drops with one warning, at bind', () => {
    const t = { d: B };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    p.place(
      fromTo(
        t,
        { d: B },
        { d: { to: D, morph: morph(morphPlan(A, D)) }, duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    expect(w.list).toHaveLength(1);
    expect(w.list[0]).toMatch(/pins are dropped.*segment counts differ/);
    p.write(250);
    p.write(500);
    expect(w.list).toHaveLength(1);
    expect(d(p, 500, t)).toBe(frameAt(pairOf(B, D).pg, 0.5));
  });

  test('a stale plan drops with one warning after a control changes the capture', () => {
    const t = { d: A };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    p.place(set(t, { d: B }), { at: 0 });
    const cover = p.place(set(t, { d: A }), { at: 0 });
    p.place(
      delay(
        to(t, {
          d: { to: D, morph: morph(morphPlan(A, D)) },
          duration: 1000,
          ...lin,
        }),
        1000
      ),
      { at: 0 }
    );
    expect(w.list).toEqual([]);
    p.release(cover, { at: 100 });
    p.write(1500);
    p.write(1600);
    expect(w.list).toHaveLength(1);
    expect(w.list[0]).toMatch(/pins are dropped.*segment counts differ/);
    expect(d(p, 1500, t)).toBe(frameAt(pairOf(B, D).pg, 0.5));
  });

  test('a drop does not hide a later failure: each is reported once (Opus S1, Fable S3)', () => {
    const t = { d: A };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    p.place(set(t, { d: 'not a path' }), { at: 0 });
    const cover = p.place(set(t, { d: B }), { at: 0 });
    p.place(
      delay(
        to(t, {
          d: { to: D, morph: morph(morphPlan(A, D)) },
          duration: 1000,
          ...lin,
        }),
        1000
      ),
      { at: 0 }
    );
    // The triangle under the cover drops the pins, at bind.
    expect(w.list).toHaveLength(1);
    expect(w.list[0]).toMatch(/pins are dropped/);
    p.release(cover, { at: 100 });
    p.write(1400);
    p.write(1600);
    expect(d(p, 1400, t)).toBe('not a path');
    expect(w.list).toHaveLength(2);
    expect(w.list[1]).toMatch(
      /the morph's check fails on the captured end.*discrete/
    );
    // Each once: the cover's drop again, then the failure again, adds none.
    p.write(1450);
    expect(w.list).toHaveLength(2);
  });

  test('a stale plan on a captured end drops with one warning, at bind', () => {
    const t = { d: B };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    p.place(to(t, { d: { to: D, morph: morph(morphPlan(A, D)) }, ...lin }), {
      at: 0,
    });
    expect(w.list).toHaveLength(1);
    expect(w.list[0]).toMatch(/pins are dropped.*segment counts differ/);
    expect(d(p, 250, t)).toBe(frameAt(pairOf(B, D).pg, 0.5));
  });
});

describe("a plain tween over a morph's held value (Astra, Sol; Opus N4, Fable N5)", () => {
  const P0 = 'M0 0C10 0 20 0 30 0';
  const P20 = 'M0 20C10 20 20 20 30 20';
  const P30 = 'M0 30C10 30 20 30 30 30';
  // The plain tween's end: it moves 40 in 1000 ms, the morph 20, so the two
  // differ wherever the plain tween runs.
  const P50 = 'M0 50C10 50 20 50 30 50';
  const lower = (t: object) =>
    fromTo(
      t,
      { d: P0 },
      { d: { to: P20, morph: morph() }, duration: 1000, ...lin }
    );

  test('at bind it interpolates from the held value, which has the written structure', () => {
    const t = { d: P0 };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    p.place(lower(t), { at: 0 });
    p.place(to(t, { d: P50, duration: 1000, ...lin }), { at: 500 });
    expect(d(p, 500, t)).toBe('M0 10C10 10 20 10 30 10');
    // Half way from 10 to 50; the morph alone would be at 20.
    expect(d(p, 1000, t)).toBe(P30);
    expect(d(p, 1500, t)).toBe(P50);
    p.write(1000);
    expect(w.list).toEqual([]);
  });

  test('on recapture after a control it passes through the values between', () => {
    const t = { d: P0 };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    const below = p.place(lower(t), { at: 0 });
    p.place(delay(to(t, { d: P30, duration: 1000, ...lin }), 1000), { at: 0 });
    p.cancel(below, { at: 500 });
    expect(
      [1000, 1250, 1500, 1750, 2000].map((T) => d(p, T, t).split('C')[0])
    ).toEqual(['M0 10', 'M0 15', 'M0 20', 'M0 25', 'M0 30']);
    p.write(1250);
    expect(w.list).toEqual([]);
  });

  test('its unrounded numbers, a negative first number and CSS path() too', () => {
    // The held value at a third is unrounded: 20/3 is written 6.6667.
    const t = { d: P0 };
    const p = createProgram();
    p.place(lower(t), { at: 0 });
    p.place(to(t, { d: P30, duration: 1000, ...lin }), { at: 1000 / 3 });
    const third = p.core.entries.at(-1) as Placement;
    const rec = [...third.captures.values()][0]!;
    expect(rec.value.type).toBe('path');
    // Half way from 20/3 to 30 is 55/3, exactly as from the unrounded value.
    const y = (20 / 3 + (30 - 20 / 3) * 0.5).toFixed(4).replace(/0+$/, '');
    expect(d(p, 1000 / 3 + 500, t)).toBe(`M0 ${y}C10 ${y} 20 ${y} 30 ${y}`);
    // A first number that changes sign: M-15 and M5 have one structure.
    const u = { d: 'M-20 0C-10 0 0 0 10 0' };
    const q = createProgram();
    q.place(
      fromTo(
        u,
        { d: 'M-20 0C-10 0 0 0 10 0' },
        {
          d: { to: 'M0 0C10 0 20 0 30 0', morph: morph() },
          duration: 1000,
          ...lin,
        }
      ),
      { at: 0 }
    );
    q.place(to(u, { d: 'M5 0C15 0 25 0 35 0', duration: 1000, ...lin }), {
      at: 250,
    });
    expect(d(q, 250, u)).toBe('M-15 0C-5 0 5 0 15 0');
    expect(d(q, 750, u)).toBe('M-5 0C5 0 15 0 25 0');
    // On CSS the held value is matched with its path().
    const el = document.createElement('div');
    document.body.append(el);
    const r = createProgram();
    r.place(
      fromTo(
        el,
        { clipPath: `path("${P0}")` },
        {
          clipPath: { to: `path("${P20}")`, morph: morph() },
          duration: 1000,
          ...lin,
        }
      ),
      { at: 0 }
    );
    r.place(to(el, { clipPath: `path("${P50}")`, duration: 1000, ...lin }), {
      at: 500,
    });
    r.write(1000);
    // Half way from 10 to 50; the morph alone would be at 20.
    expect(el.style.getPropertyValue('clip-path')).toBe(`path("${P30}")`);
  });

  test('a plain end spelt otherwise matches it: separators, commas, compact decimals, quotes (#1, morph impl moot rounds 2–4, Opus, Fable)', () => {
    // The held value is spelt `M0 10C10 10 20 10 30 10`; each end below
    // was a bind error, its tokens differing in spelling alone.
    for (const end of [
      'M0 50 C10 50 20 50 30 50',
      'M0,50C10,50,20,50,30,50',
      'M 0 50 C 10 50 20 50 30 50',
      'M0 50C10 50 20 50 30 50',
    ]) {
      const t = { d: P0 };
      const w = warnings();
      const p = createProgram({ onWarning: w.onWarning });
      p.place(lower(t), { at: 0 });
      p.place(to(t, { d: end, duration: 1000, ...lin }), { at: 500 });
      // Half way from 10 to 50, written as a morph is.
      expect([end, d(p, 1000, t)]).toEqual([end, P30]);
      expect(d(p, 1500, t)).toBe(end);
      p.write(1000);
      expect(w.list).toEqual([]);
    }
    // Compact decimals: the held value at a quarter is M0 0.5C0 0.5 …
    const u = { d: 'M0 0C0 0 0 0 0 0' };
    const q = createProgram();
    q.place(
      fromTo(
        u,
        { d: 'M0 0C0 0 0 0 0 0' },
        {
          d: { to: 'M0 2C0 2 0 2 0 2', morph: morph() },
          duration: 1000,
          ...lin,
        }
      ),
      { at: 0 }
    );
    q.place(to(u, { d: 'M0 1.5C.5.5.5.5.5.5', duration: 1000, ...lin }), {
      at: 250,
    });
    expect(d(q, 750, u)).toBe('M0 1C0.25 0.5 0.25 0.5 0.25 0.5');
  });

  test('a capture whose text became path data between ends that are not matches path data (Sol, round 2)', () => {
    // `M0 2e39` is not path data (past ±1e38); the value half way, `M0 0`,
    // is, and a to() of path data captures it.
    const t = { d: 'M0 2e39' };
    const p = createProgram();
    p.place(
      fromTo(t, { d: 'M0 2e39' }, { d: 'M0 -2e39', duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(to(t, { d: 'M0 20', duration: 1000, ...lin }), { at: 500 });
    expect(d(p, 1000, t)).toBe('M0 10');
  });

  test('a point with no digit after it is no part of a number, between the ends too (Astra, moot round 1)', () => {
    // CSS reads `M0 4.` as the word, 4 and a `.`: half way to `M0 8.` it
    // is `M0 6.`, no path data, so it does not match path data. (Before,
    // `4.` was a number and the value half way `M0 6`, which did.)
    const t = { d: 'M0 4.' };
    const p = createProgram();
    p.place(fromTo(t, { d: 'M0 4.' }, { d: 'M0 8.', duration: 1000, ...lin }), {
      at: 0,
    });
    expect(d(p, 500, t)).toBe('M0 6.');
    expect(() =>
      p.place(to(t, { d: 'M0 20', duration: 1000, ...lin }), { at: 500 })
    ).toThrow(
      /: the first is written like path data but does not parse as it; /
    );
  });

  test('a capture whose text is path data matches path data however its ends were spelt (Sol, round 3)', () => {
    for (const [a, b, end, half] of [
      ['M0,2e39', 'M0,-2e39', 'M0,20', 'M0 10'],
      ['M0 0 L1 2e39', 'M0 0 L1 -2e39', 'M0 0L1 20', 'M0 0L1 10'],
      ['M0 0 1 2e39', 'M0 0 1 -2e39', 'M0 0 L1 20', 'M0 0L1 10'],
    ] as const) {
      const t = { d: a };
      const p = createProgram();
      p.place(fromTo(t, { d: a }, { d: b, duration: 1000, ...lin }), {
        at: 0,
      });
      p.place(to(t, { d: end, duration: 1000, ...lin }), { at: 500 });
      expect([a, d(p, 1000, t)]).toEqual([a, half]);
    }
  });

  test('a capture of path data does not match a value that is not (Opus, Sol, round 3)', () => {
    for (const [a, b, end] of [
      ['M5 0', 'M15 0', 'M10 1px'],
      ['M5 0', 'M15 0', 'M10 1e39'],
      ['M0,0', 'M0,0', 'M0 20px'],
      ['M0,0', 'M0,0', 'M0 8.'],
    ] as const) {
      const t = { d: a };
      const p = createProgram();
      p.place(fromTo(t, { d: a }, { d: b, duration: 1000, ...lin }), {
        at: 0,
      });
      expect(
        () => p.place(to(t, { d: end, duration: 1000, ...lin }), { at: 500 }),
        end
      ).toThrow(/is written like path data but does not parse as it/);
    }
  });

  test('a capture read again keeps its unrounded numbers (Sol, round 4)', () => {
    const t = { d: 'M0 0.00004 0 2e39' };
    const p = createProgram();
    p.place(
      fromTo(
        t,
        { d: 'M0 0.00004 0 2e39' },
        { d: 'M0 0.00004 0 -2e39', duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    p.place(to(t, { d: 'M0 0.00008 0 20', duration: 1000, ...lin }), {
      at: 500,
    });
    // Half way from 4e-5 to 8e-5 is 6e-5, written 0.0001; from the
    // capture's text, rounded to 0, it would be 4e-5, written 0.
    expect(d(p, 1000, t)).toBe('M0 0.0001L0 10');
    // A text whose start is a word as CSS reads it: `M0e-` is an ident
    // (§5.3.3), so the capture's text, `M0e- 0 0 A…`, is no path data and
    // does not match path data (with path data reading `M0` as a command,
    // its numbers were restored to other places: Sol, path round 5).
    const u = { d: 'M0e-.0000004 0 A0 0 0 0 0.5 4' };
    const q = createProgram();
    q.place(
      fromTo(
        u,
        { d: 'M0e-.0000004 0 A0 0 0 0 0.5 4' },
        { d: 'M0e-.0000004 0 A0 0 0 0 0.5 8', duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    expect(() =>
      q.place(
        to(u, { d: 'M0 0.000001 A0 0 0 0 0 .5 20', duration: 1000, ...lin }),
        { at: 500 }
      )
    ).toThrow(/does not match/);
  });

  test('an overshoot past ±1e38 is no path data (Sol, round 4)', () => {
    const t = { d: 'M0 0' };
    const p = createProgram();
    p.place(
      fromTo(
        t,
        { d: 'M0 0' },
        {
          d: 'M0 1e37',
          duration: 1000,
          // 50 half way, ending at 1.
          ease: (q: number) => (q === 1 ? 1 : q * 100),
        }
      ),
      { at: 0 }
    );
    // The capture at 500 is M0 5e+38.
    expect(() =>
      p.place(to(t, { d: 'M0,0', duration: 1000, ...lin }), { at: 500 })
    ).toThrow(/does not match/);
  });

  test('an overshoot past ±1e38 makes the whole value no path data, so it matches what it matched before (Sol, round 5)', () => {
    const ease = (q: number) => (q === 1 ? 1 : q * 100);
    const t = { d: 'M0 0' };
    const p = createProgram();
    p.place(fromTo(t, { d: 'M0 0' }, { d: 'M0 1e37', duration: 1000, ease }), {
      at: 0,
    });
    // M0 5e+38 to M0 6e38, neither path data: tweens, as on aa9dd97.
    p.place(to(t, { d: 'M0 6e38', duration: 1000, ...lin }), { at: 500 });
    expect(d(p, 1000, t)).toBe('M0 5.5e+38');
    // Two path()s, the first past the bound: that one is named, and
    // morph() (which takes one path) is not suggested.
    const u = { d: 'path("M0 0") path("M0 0")' };
    const q = createProgram();
    q.place(
      fromTo(
        u,
        { d: 'path("M0 0") path("M0 0")' },
        { d: 'path("M0 1e37") path("M0 0")', duration: 1000, ease }
      ),
      { at: 0 }
    );
    expect(() =>
      q.place(
        to(u, { d: 'path("M0 0") path("M0 0")', duration: 1000, ...lin }),
        { at: 500 }
      )
    ).toThrow(
      /: the first's 1st path\(\) is written like path data but does not parse as it; set switch to make it discrete$/
    );
  });

  test('a capture read again keeps the flags its text gives (Sol, Opus, round 5)', () => {
    // The flags were 4e-7 and 0.9999996 between the ends, written 0 and 1.
    for (const [a, b, end, half] of [
      [
        'M0 0 A5 5 0 0.0000004 1 10 2e39',
        'M0 0 A5 5 0 0.0000004 1 10 -2e39',
        'M0 0 A5 5 0 0 1 10 20',
        'M0 0A5 5 0 0 1 10 10',
      ],
      [
        'M0 0A5 5 0 0.9999992 1 1 2e39',
        'M0 0A5 5 0 1 1 1 -2e39',
        'M0 0A5 5 0 1 1 1 20',
        'M0 0A5 5 0 1 1 1 10',
      ],
    ] as const) {
      const t = { d: a };
      const p = createProgram();
      p.place(fromTo(t, { d: a }, { d: b, duration: 1000, ...lin }), {
        at: 0,
      });
      p.place(to(t, { d: end, duration: 1000, ...lin }), { at: 500 });
      expect(d(p, 1000, t)).toBe(half);
    }
  });

  test('an overshoot capture whose tokens differ from its text matches as its text does (Sol, round 6)', () => {
    const ease = (q: number) => (q === 1 ? 1 : q * 100);
    // The capture at 500 is M0 5e+38L50 50: it holds the command L where
    // its text, no path data, reads 5e+38L, a number with the unit L.
    for (const [end, half] of [
      ['M0 5e+38L50 50', 'M0 5e+38L50 50'],
      ['M0 6e+38L50 50', 'M0 5.5e+38L50 50'],
    ] as const) {
      const t = { d: 'M0 0L0 0' };
      const p = createProgram();
      p.place(
        fromTo(
          t,
          { d: 'M0 0L0 0' },
          { d: 'M0 1e37L1 1', duration: 1000, ease }
        ),
        { at: 0 }
      );
      p.place(to(t, { d: end, duration: 1000, ...lin }), { at: 500 });
      expect(d(p, 1000, t)).toBe(half);
    }
  });

  test('an overshoot capture read again keeps its arc flags (Sol, Opus, round 6)', () => {
    const ease = (q: number) => (q === 1 ? 1 : q * 100);
    const capture = () => {
      const t = { d: 'M0 0A5 5 0 0 0 1 2' };
      const p = createProgram();
      p.place(
        fromTo(
          t,
          { d: 'M0 0A5 5 0 0 0 1 2' },
          { d: 'M0 1e37A5 5 0 0 0 1 2', duration: 1000, ease }
        ),
        { at: 0 }
      );
      return [t, p] as const;
    };
    // The capture at 500, M0 5e+38A5 5 0 0 0 1 2: its own text binds, and
    // an end with equal flags tweens, as on aa9dd97.
    for (const [end, half] of [
      ['M0 5e+38A5 5 0 0 0 1 2', 'M0 5e+38A5 5 0 0 0 1 2'],
      ['M0 6e+38A5 5 0 0 0 1 2', 'M0 5.5e+38A5 5 0 0 0 1 2'],
    ] as const) {
      const [t, p] = capture();
      p.place(to(t, { d: end, duration: 1000, ...lin }), { at: 500 });
      expect(d(p, 1000, t)).toBe(half);
    }
    // Flags that differ are refused, with the reason.
    const [t, p] = capture();
    expect(() =>
      p.place(to(t, { d: 'M0 6e+38A5 5 0 1 1 1 2', duration: 1000, ...lin }), {
        at: 500,
      })
    ).toThrow(
      /: their arc flags differ, and a flag does not interpolate; set switch to make it discrete$/
    );
  });

  test('a value between an overshoot capture and an end keeps its arc flags, whichever end holds them (Sol, Astra, moot round 1)', () => {
    const ease = (q: number) => (q === 1 ? 1 : q * 100);
    const capture = () => {
      const t = { d: 'M0 0A5 5 0 0 0 1 2' };
      const p = createProgram();
      p.place(
        fromTo(
          t,
          { d: 'M0 0A5 5 0 0 0 1 2' },
          { d: 'M0 1e37A5 5 0 0 0 1 2', duration: 1000, ease }
        ),
        { at: 0 }
      );
      return [t, p] as const;
    };
    const differ =
      /: their arc flags differ, and a flag does not interpolate; set switch to make it discrete$/;
    // The capture at 500 as the end of a from(): its text, past ±1e38, holds
    // no flags, the capture read again does. Half way it is written with
    // flags of 0 (as both ends are), and they stay flags: a to() with
    // others is refused, where main tweened them and wrote 0.5 0.5.
    {
      const [t, p] = capture();
      p.place(
        from(t, { d: 'M0 6e+38A5 5 0 0 0 1 2', duration: 1000, ...lin }),
        {
          at: 500,
        }
      );
      expect(d(p, 1000, t)).toBe('M0 5.5e+38A5 5 0 0 0 1 2');
      expect(() =>
        p.place(
          to(t, { d: 'M0 6e+38A5 5 0 1 1 1 2', duration: 1000, ...lin }),
          {
            at: 1000,
          }
        )
      ).toThrow(differ);
    }
    // The capture as the start of a to(), the same.
    {
      const [t, p] = capture();
      p.place(to(t, { d: 'M0 6e+38A5 5 0 0 0 1 2', duration: 1000, ...lin }), {
        at: 500,
      });
      expect(d(p, 1000, t)).toBe('M0 5.5e+38A5 5 0 0 0 1 2');
      expect(() =>
        p.place(
          to(t, { d: 'M0 6e+38A5 5 0 1 1 1 2', duration: 1000, ...lin }),
          {
            at: 1000,
          }
        )
      ).toThrow(differ);
    }
  });

  test('flags that differ in a value of several path()s name which (Astra, moot round 1)', () => {
    const t = { d: '' };
    expect(() =>
      createProgram().place(
        fromTo(
          t,
          { d: 'path("M0 0") path("M0 0A5 5 0 0 0 1 2")' },
          { d: 'path("M0 0") path("M0 0A5 5 0 0 1 1 2")', duration: 1000 }
        ),
        { at: 0 }
      )
    ).toThrow(
      /: their 2nd path\(\)'s arc flags differ, and a flag does not interpolate; set switch to make it discrete$/
    );
  });

  test('a capture whose tokens differ from its text matches as its text does, outside path data too (Opus, round 6)', () => {
    // inset.5px → inset.9px is written inset 0.7px half way; a to() of
    // inset 0.9px binds to it, as the page's text would.
    const t = { v: 'inset.5px' };
    const p = createProgram();
    p.place(
      fromTo(t, { v: 'inset.5px' }, { v: 'inset.9px', duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(to(t, { v: 'inset 0.9px', duration: 1000, ...lin }), { at: 500 });
    p.write(1000);
    expect(t.v).toBe('inset 0.8px');
  });

  test("on CSS, a from() of Chromium's spelling of path() over it (el.style.clipPath)", () => {
    // Chromium reads `path("M-10 -10C…")` back as `path("M -10 -10 C …")`
    // (158 and 115, measured), and an author who builds a tween from
    // el.style.clipPath gets that spelling; e2e/morph.spec.ts checks it in
    // the browser.
    const el = document.createElement('div');
    document.body.append(el);
    const r = createProgram();
    r.place(
      fromTo(
        el,
        { clipPath: `path("${P0}")` },
        {
          clipPath: { to: `path("${P20}")`, morph: morph() },
          duration: 1000,
          ...lin,
        }
      ),
      { at: 0 }
    );
    r.place(
      from(el, {
        clipPath: "path('M 0 50 C 10 50 20 50 30 50')",
        duration: 1000,
        ...lin,
      }),
      { at: 500 }
    );
    r.write(500);
    expect(el.style.getPropertyValue('clip-path')).toBe(
      "path('M 0 50 C 10 50 20 50 30 50')"
    );
    // Half way from 50 to the held value captured at 500, 10.
    r.write(1000);
    expect(el.style.getPropertyValue('clip-path')).toBe(`path("${P30}")`);
  });

  test('another structure is a bind error whose hint names morph() and switch', () => {
    const t = { d: P0 };
    const p = createProgram();
    p.place(lower(t), { at: 0 });
    expect(() =>
      p.place(to(t, { d: 'M0 30L30 30', duration: 1000 }), { at: 500 })
    ).toThrow(
      /captured value "M0 10C10 10 20 10 30 10" does not match "M0 30L30 30": segment 2 of their path data is C at one end and L at the other; give it morph\(\) from tempo\/path to morph any two paths, or set switch/
    );
    // A plain path tween's capture, which has no text, is a path too.
    const u = { d: P0 };
    const q = createProgram();
    q.place(fromTo(u, { d: P0 }, { d: P20, duration: 1000, ...lin }), {
      at: 0,
    });
    expect(() =>
      q.place(to(u, { d: 'M0 30L30 30', duration: 1000 }), { at: 500 })
    ).toThrow(
      /captured value "M0 10C10 10 20 10 30 10" does not match "M0 30L30 30": segment 2 of their path data is C at one end and L at the other; give it morph\(\)/
    );
    // So is one written with a space after each command, as Inkscape
    // writes (Opus, Sol, Fable).
    for (const [a, b] of [
      ['M 0 0 L 10 10', 'M 0 20 L 10 30'],
      ['M 0,0 L 10,10', 'M 0,20 L 10,30'],
      ['m 0 0 l 10 10', 'm 0 20 l 10 30'],
    ]) {
      const w = { d: a };
      const r = createProgram();
      r.place(fromTo(w, { d: a }, { d: b, duration: 1000, ...lin }), {
        at: 0,
      });
      expect(() =>
        r.place(to(w, { d: 'M0 30L30 30L40 40', duration: 1000 }), {
          at: 500,
        })
      ).toThrow(
        /captured value "[^"]*" does not match[^;]*; give it morph\(\)/
      );
    }
    expect(() =>
      createProgram().place(
        fromTo({ d: P0 }, { d: P0 }, { d: 'M0 30L30 30' }),
        { at: 0 }
      )
    ).toThrow(/endpoints do not match.*give it morph\(\).*or set switch/);
    // Not paths: switch alone.
    expect(() =>
      createProgram().place(
        fromTo({ v: '1 2' }, { v: '1 2' }, { v: '1 2 3' }),
        { at: 0 }
      )
    ).toThrow(/endpoints do not match[^;]*; set switch/);
    // Text starting with m that is not path data: switch alone.
    for (const [a, b] of [
      ['matrix(1, 0, 0, 1, 0, 0)', 'matrix(1, 0, 0, 1, 0, 0) rotate(5deg)'],
      ['max(1px, 2px)', 'max(1px, 2px, 3px)'],
      ['minmax(10px, 1fr)', 'minmax(10px, 1fr) 20px'],
      ['max 5', 'max 5 6'],
    ]) {
      expect(() =>
        createProgram().place(fromTo({ v: a }, { v: a }, { v: b }), {
          at: 0,
        })
      ).toThrow(/endpoints do not match[^;]*; set switch/);
    }
    const el = document.createElement('div');
    el.style.transform = 'matrix(1, 0, 0, 1, 0, 0)';
    document.body.append(el);
    expect(() =>
      createProgram().place(
        to(el, { transform: 'matrix(1, 0, 0, 1, 0, 0) rotate(5deg)' }),
        { at: 0 }
      )
    ).toThrow(/does not match[^;]*; set switch/);
  });

  describe('past the path grammar’s bound of 1e38 (round 4, Opus)', () => {
    // An overshoot of 100 at half way carries 1e37 to 5e38.
    const over = (x: number) => (x >= 1 ? 1 : x * 100);
    const lowerTo = (t: object, from: string, big: string, duration = 1000) =>
      fromTo(
        t,
        { d: from },
        { d: { to: big, morph: morph() }, duration, ease: over }
      );
    const BOUND =
      /the captured value "M(?:-5e\+38|0) 5e\+38C10 5e\+38 20 5e\+38 30 -?5e\+38" has a number past ±1e38, the path grammar's bound, so it is not path data to tween; give it morph\(\) from tempo\/path to morph any two paths, or set switch to make it discrete/;

    test('a held value past it is a bind error that names the bound, whether or not its tokens match', () => {
      // A sign after a command: its text read as no path data split M-5e+38
      // into "M-" and a number, and the error said the structures differ.
      const a = 'M-10 0C10 0 20 0 30 0';
      const t = { d: a };
      const p = createProgram();
      p.place(lowerTo(t, a, 'M-1e37 1e37C10 1e37 20 1e37 30 1e37'), { at: 0 });
      expect(() =>
        p.place(to(t, { d: a, duration: 1000, ...lin }), { at: 500 })
      ).toThrow(BOUND);
      // No sign after a command: the tokens matched, and it bound.
      const b = 'M0 0C10 0 20 0 30 -10';
      const u = { d: b };
      const q = createProgram();
      q.place(lowerTo(u, b, 'M0 1e37C10 1e37 20 1e37 30 -1e37'), { at: 0 });
      expect(() =>
        q.place(to(u, { d: b, duration: 1000, ...lin }), { at: 500 })
      ).toThrow(BOUND);
      // A from() whose captured end is past it.
      const v = { d: b };
      const r = createProgram();
      r.place(lowerTo(v, b, 'M0 1e37C10 1e37 20 1e37 30 -1e37'), { at: 0 });
      expect(() =>
        r.place(from(v, { d: b, duration: 1000, ...lin }), { at: 500 })
      ).toThrow(BOUND);
    });

    test('the hint suggests morph() only where the other end is a path too', () => {
      const b = 'M0 0C10 0 20 0 30 -10';
      const t = { d: b };
      const p = createProgram();
      p.place(lowerTo(t, b, 'M0 1e37C10 1e37 20 1e37 30 -1e37'), { at: 0 });
      expect(() =>
        p.place(to(t, { d: 5, duration: 1000, ...lin }), { at: 500 })
      ).toThrow(
        /the captured value "M0 5e\+38C10 5e\+38 20 5e\+38 30 -5e\+38" has a number past ±1e38, the path grammar's bound, so it is not path data to tween; set switch to make it discrete$/
      );
    });

    test('each number is tested as written, at 6 decimals, on both sides of the bound (Sol)', () => {
      const bits = new BigUint64Array(new Float64Array([1e38]).buffer)[0]!;
      const step = (by: bigint) =>
        new Float64Array(new BigUint64Array([bits + by]).buffer)[0]!;
      expect(step(-1n)).toBe(9.999999999999998e37);
      const held = (n: number): Value => ({
        type: 'path',
        css: null,
        subpaths: [
          { segs: [[0, 0, n, 0, 0, 0, 0, 0]], z: false, closed: false },
        ],
      });
      const rows: [number, boolean][] = [
        [1e38, false],
        [-1e38, false],
        [step(-1n), false],
        [-step(-1n), false],
        [step(1n), true],
        [-step(1n), true],
        [5e38, true],
        [-5e38, true],
      ];
      for (const [n, past] of rows)
        expect([n, heldPastBound(held(n))]).toEqual([n, past]);
      // A held value at -1e38 converts for a plain tween, as one at 1e38.
      const b = 'M0 0C10 0 20 0 30 0';
      const t = { d: b };
      const p = createProgram();
      p.place(lowerTo(t, b, 'M0 -2e36C10 -2e36 20 -2e36 30 -2e36'), {
        at: 0,
      });
      p.place(to(t, { d: b, duration: 1000, ...lin }), { at: 500 });
      expect(d(p, 1000, t)).toBe('M0 -5e+37C10 -5e+37 20 -5e+37 30 -5e+37');
    });

    test('on CSS too, where the path() string is then one opaque token', () => {
      // Its text is no path data, so its quoted string is one token, and
      // the error said the structures differ.
      const b = 'M0 0C10 0 20 0 30 -10';
      const el = document.createElement('div');
      document.body.append(el);
      const p = createProgram();
      p.place(
        fromTo(
          el,
          { clipPath: `path("${b}")` },
          {
            clipPath: {
              to: 'path("M0 1e37C10 1e37 20 1e37 30 -1e37")',
              morph: morph(),
            },
            duration: 1000,
            ease: over,
          }
        ),
        { at: 0 }
      );
      expect(() =>
        p.place(to(el, { clipPath: `path("${b}")`, duration: 1000, ...lin }), {
          at: 500,
        })
      ).toThrow(
        /clipPath: the captured value "path\(\\"M0 5e\+38C10 5e\+38 20 5e\+38 30 -5e\+38\\"\)" has a number past ±1e38, the path grammar's bound/
      );
    });

    test('a held value at the bound converts, and switch takes one past it', () => {
      // 2e36 at 50 is 1e38, the bound itself.
      const b = 'M0 0C10 0 20 0 30 0';
      const t = { d: b };
      const p = createProgram();
      p.place(lowerTo(t, b, 'M0 2e36C10 2e36 20 2e36 30 2e36'), { at: 0 });
      p.place(to(t, { d: b, duration: 1000, ...lin }), { at: 500 });
      expect(d(p, 1000, t)).toBe('M0 5e+37C10 5e+37 20 5e+37 30 5e+37');
      const u = { d: b };
      const q = createProgram();
      q.place(lowerTo(u, b, 'M0 1e37C10 1e37 20 1e37 30 1e37'), { at: 0 });
      q.place(to(u, { d: { to: b, switch: 0.5 }, duration: 1000, ...lin }), {
        at: 500,
      });
      expect(d(q, 900, u)).toBe('M0 5e+38C10 5e+38 20 5e+38 30 5e+38');
      expect(d(q, 1000, u)).toBe(b);
    });

    test('after bind it makes the track discrete with one warning, though its tokens match', () => {
      const b = 'M0 0C10 0 20 0 30 -10';
      const t = { d: b };
      const w = warnings();
      const p = createProgram({ onWarning: w.onWarning });
      p.place(lowerTo(t, b, 'M0 1e37C10 1e37 20 1e37 30 -1e37', 2000), {
        at: 0,
      });
      const cover = p.place(set(t, { d: b }), { at: 0 });
      p.place(delay(to(t, { d: b, duration: 1000, ...lin }), 1000), {
        at: 0,
      });
      // The capture at 1000 is the morph's held value at half way, 5e38.
      p.release(cover, { at: 100 });
      const held = 'M0 5e+38C10 5e+38 20 5e+38 30 -5e+38';
      const warning =
        "object d: the captured value has a number past ±1e38, the path grammar's bound, so it is not path data to tween and the track is discrete";
      // At its start the capture is taken, and found not to match then.
      p.write(1000);
      expect(w.list).toEqual([warning]);
      // Interpolated, 1400 gave 3e38 and 1600 2e38.
      expect(d(p, 1400, t)).toBe(held);
      expect(d(p, 1600, t)).toBe(b);
      p.write(1400);
      p.write(1600);
      expect(w.list).toEqual([warning]);
    });
  });
});

describe('long values in bind errors (Fable)', () => {
  /** A path of `n` cubic segments at height y. */
  const long = (n: number, y: number) => {
    let s = `M0 ${y}`;
    for (let i = 0; i < n; i++)
      s += `C${i} ${y} ${i + 0.25} ${y} ${i + 1} ${y}`;
    return s;
  };
  const cut = (e: unknown) => {
    const m = (e as Error).message;
    expect(m.length).toBeLessThan(1000);
    expect(m).toContain('…"');
    return m;
  };

  test('a 400-segment held value is shown cut, with an ellipsis', () => {
    const t = { d: long(400, 0) };
    const p = createProgram();
    p.place(
      fromTo(
        t,
        { d: t.d },
        { d: { to: long(400, 20), morph: morph() }, duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    let error: unknown;
    try {
      p.place(to(t, { d: 'M0 30L30 30', duration: 1000 }), { at: 500 });
    } catch (e) {
      error = e;
    }
    expect(cut(error)).toMatch(
      /the captured value "M0 10C0 10 0\.25 10 1 10C.*…" does not match "M0 30L30 30": segment 2 of their path data is C at one end and L at the other; give it morph\(\)/
    );
  });

  test('so are authored ends', () => {
    let error: unknown;
    try {
      createProgram().place(
        fromTo({ d: '' }, { d: long(400, 0) }, { d: 'M0 30L30 30' }),
        { at: 0 }
      );
    } catch (e) {
      error = e;
    }
    expect(cut(error)).toMatch(
      /the endpoints do not match \("M0 0C0 0 0\.25 0 1 0C.*…" and "M0 30L30 30"\)/
    );
  });
});

describe('progress past the ends', () => {
  const two = 'M0 0 L10 0 L10 10 Z M50 50 L60 50 L60 60 Z';
  const one = 'M0 0 L20 0 L20 20 Z';
  test('partner-less subpaths are left out at and past their point end under outBack and inBack', () => {
    const t = { d: two };
    const p = createProgram();
    p.place(
      fromTo(
        t,
        { d: two },
        { d: { to: one, morph: morph() }, duration: 1000, ease: 'outBack' }
      ),
      { at: 0 }
    );
    // outBack passes 1 well before the end.
    expect(d(p, 800, t).match(/M/g)!.length).toBe(1);
    expect(d(p, 100, t).match(/M/g)!.length).toBe(2);
    const u = { d: one };
    const q = createProgram();
    q.place(
      fromTo(
        u,
        { d: one },
        { d: { to: two, morph: morph() }, duration: 1000, ease: 'inBack' }
      ),
      { at: 0 }
    );
    expect(d(q, 200, u).match(/M/g)!.length).toBe(1);
    expect(d(q, 900, u).match(/M/g)!.length).toBe(2);
  });

  test('outside an eased progress of ±1e150 the track is left out, with one warning (P-U7)', () => {
    const huge = (p: number) =>
      p > 0 && p < 1 ? (p < 0.5 ? 1e151 : 1e150) : p;
    const t = { d: A };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    p.place(set(t, { d: D }), { at: 0 });
    p.place(
      fromTo(
        t,
        { d: A },
        { d: { to: B, morph: morph() }, duration: 1000, ease: huge }
      ),
      {
        at: 0,
      }
    );
    expect(d(p, 100, t)).toBe(D);
    expect(d(p, 700, t)).not.toMatch(/Infinity|NaN/);
    expect(d(p, 700, t)).toMatch(/^M/);
    p.write(100);
    p.write(200);
    expect(w.list).toHaveLength(1);
    expect(w.list[0]).toMatch(/outside ±1e150/);
  });

  test('a track whose check failed after bind warns its failure there, once, and is discrete (morph impl moot round 1, Fable)', () => {
    // 1e200 from 0.4 to 0.6 of the way.
    const spike = (x: number) => (x >= 1 ? 1 : x > 0.4 && x < 0.6 ? 1e200 : x);
    const t = { d: A };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    p.place(set(t, { d: 'not a path' }), { at: 0 });
    const cover = p.place(set(t, { d: A }), { at: 0 });
    p.place(
      delay(
        to(t, { d: { to: B, morph: morph() }, duration: 1000, ease: spike }),
        1000
      ),
      { at: 0 }
    );
    p.release(cover, { at: 100 });
    // First sampled inside the spike: the overflow warning came first, and
    // the failure's never.
    expect(d(p, 1500, t)).toBe(B);
    p.write(1500);
    expect(d(p, 1300, t)).toBe('not a path');
    p.write(1300);
    p.write(1700);
    expect(w.list).toHaveLength(1);
    expect(w.list[0]).toMatch(
      /the morph's check fails on the captured end.*discrete/
    );
  });

  test('a track whose check passed is still left out there, with the overflow warning', () => {
    const spike = (x: number) => (x >= 1 ? 1 : x > 0.4 && x < 0.6 ? 1e200 : x);
    const t = { d: A };
    const w = warnings();
    const p = createProgram({ onWarning: w.onWarning });
    p.place(set(t, { d: D }), { at: 0 });
    p.place(
      delay(
        to(t, { d: { to: B, morph: morph() }, duration: 1000, ease: spike }),
        1000
      ),
      { at: 0 }
    );
    expect(d(p, 1500, t)).toBe(D);
    p.write(1500);
    p.write(1300);
    expect(w.list).toHaveLength(1);
    expect(w.list[0]).toMatch(/outside ±1e150/);
  });

  describe('a capture is read only where the composition reaches the track (round 1 review, Sol, Opus)', () => {
    // 1e200 from 0.4 to 0.6 of the way.
    const spike = (x: number) => (x >= 1 ? 1 : x > 0.4 && x < 0.6 ? 1e200 : x);
    const OVERFLOW =
      'object d: the morph is at an eased progress outside ±1e150, so the track is left out there';

    test('a quiet bound asks only what is present: a fractional repeat frozen in the spike can be placed', () => {
      // Past the end cut at 500 the copy is frozen in the spike. Deciding
      // the overflow while building the stack read the capture there, and
      // place() threw "a quiet bound read a capture".
      const t = { d: A };
      const w = warnings();
      const p = createProgram({ onWarning: w.onWarning });
      p.place(
        repeat(
          to(t, {
            d: { to: B, morph: morph() },
            duration: 1000,
            ease: spike,
          }),
          { iterations: 0.5 }
        ),
        { at: 0 }
      );
      expect(d(p, 250, t)).not.toBe('baseline');
      // Left out there for good: the check on the capture passed.
      expect(d(p, 800, t)).toBe('baseline');
      p.write(250);
      p.write(800);
      expect(w.list).toEqual([OVERFLOW]);
    });

    test('a track above a capture is not asked: two captured morphs in the spike at their moment', () => {
      // Both capture at the start cut, inside the spike. B's capture reads
      // the stack below it, where C is left out, so it captures D, as with
      // no C at all. Reading C's capture while building that stack read
      // B's too, above it: a capture cycle, B captured the baseline A (22.5
      // at 250, not 25), and the reference threw.
      const a = 'M0 0L10 0L10 10Z';
      const b = 'M0 0L20 0L20 20Z';
      const c = 'M0 0L30 0L30 30Z';
      const dd = 'M0 0L40 0L40 40Z';
      const place = (withC: boolean) => {
        const t = { d: a };
        const w = warnings();
        const p = createProgram({ onWarning: w.onWarning });
        p.place(set(t, { d: dd }), { at: 0 });
        const tween = (to_: string) =>
          to(t, {
            d: { to: to_, morph: morph() },
            duration: 1000,
            ease: spike,
          });
        p.place(at(-500, withC ? par(tween(c), tween(b)) : tween(b)), {
          at: 0,
        });
        return { p, t, w };
      };
      const both = place(true);
      const alone = place(false);
      expect(d(both.p, 250, both.t)).toBe(
        'M0 0C8.3333 0 16.6667 0 25 0C25 8.3333 25 16.6667 25 25C16.6667 16.6667 8.3333 8.3333 0 0Z'
      );
      expect(d(both.p, 250, both.t)).toBe(d(alone.p, 250, alone.t));
      // In the spike both are left out, each with its own warning.
      expect(d(both.p, 0, both.t)).toBe(dd);
      both.p.write(0);
      both.p.write(250);
      expect(both.w.list).toEqual([OVERFLOW, OVERFLOW]);
    });

    test('before a start cut a track in the spike is left out unread, with no warning (Opus)', () => {
      // The cut at 1500 of the delayed tween is its local 500, in the
      // spike; its capture is taken there, at 500 in the program.
      const t = { d: A };
      const w = warnings();
      const p = createProgram({ onWarning: w.onWarning });
      p.place(set(t, { d: A }), { at: 0 });
      p.place(
        seq(
          set({ y: 0 }, { y: 1 }),
          delay(
            at(
              -1500,
              delay(
                to(t, {
                  d: { to: B, morph: morph() },
                  duration: 1000,
                  ease: spike,
                }),
                1000
              )
            ),
            500
          )
        ),
        { at: 0 }
      );
      // The set's A, as written.
      const a = d(p, 0, t);
      expect(a).toBe(A);
      expect(d(p, 250, t)).toBe(a);
      p.write(0);
      p.write(250);
      expect(w.list).toEqual([]);
      // Inside the spike, from the capture's moment: left out, warned once.
      expect(d(p, 500, t)).toBe(a);
      expect(d(p, 550, t)).toBe(a);
      p.write(500);
      p.write(550);
      expect(w.list).toEqual([OVERFLOW]);
      // Past it the morph plays.
      expect(d(p, 800, t)).not.toBe(a);
    });
  });
});

describe('writing on CSS', () => {
  const svgPath = () => {
    const host = document.createElement('div');
    host.innerHTML = `<svg><path d="${A}"></path></svg>`;
    document.body.append(host);
    return host.querySelector('path')!;
  };

  test("clip-path writes inside the to value's path(), with its rule and box", () => {
    const el = document.createElement('div');
    document.body.append(el);
    const p = createProgram();
    p.place(
      fromTo(
        el,
        { clipPath: `path(evenodd, '${A}') view-box` },
        {
          clipPath: { to: `view-box path(evenodd, "${B}")`, morph: morph() },
          duration: 1000,
          ...lin,
        }
      ),
      { at: 0 }
    );
    p.write(500);
    expect(el.style.getPropertyValue('clip-path')).toBe(
      `view-box path(evenodd, "${frameAt(pairOf(A, B, { fillRule: 'evenodd' }).pg, 0.5)}")`
    );
  });

  test('ends whose rules or boxes differ, a fillRule that disagrees, and polygon() are bind errors', () => {
    const el = document.createElement('div');
    document.body.append(el);
    const place = (fromV: string, toV: string, o: MorphOptions = {}) =>
      createProgram().place(
        fromTo(
          el,
          { clipPath: fromV },
          { clipPath: { to: toV, morph: morph(o) } }
        ),
        { at: 0 }
      );
    expect(() => place(`path(evenodd, "${A}")`, `path("${B}")`)).toThrow(
      /fill rules differ/
    );
    expect(() => place(`path("${A}") view-box`, `path("${B}")`)).toThrow(
      /geometry boxes differ/
    );
    expect(() =>
      place(`path("${A}") border-box`, `path("${B}")`)
    ).not.toThrow();
    expect(() =>
      place(`path("${A}")`, `path("${B}")`, { fillRule: 'none' })
    ).toThrow(/fillRule 'none' disagrees/);
    expect(() => place(`polygon(0 0, 10px 0, 0 10px)`, `path("${B}")`)).toThrow(
      /is not a path\(\) value/
    );
  });

  test('offset-path morphs with keep, one subpath each', () => {
    const el = document.createElement('div');
    document.body.append(el);
    const place = (fromV: string, toV: string, o: MorphOptions = {}) =>
      createProgram().place(
        fromTo(
          el,
          { offsetPath: fromV },
          { offsetPath: { to: toV, morph: morph(o) } }
        ),
        { at: 0 }
      );
    expect(() =>
      place(`path("${A}")`, `path("${B}")`, { orient: 'auto' })
    ).toThrow(/orient: 'auto' on offset-path/);
    expect(() => place(`path("${A} M300 0 L310 0")`, `path("${B}")`)).toThrow(
      /offset-path takes one subpath/
    );
    // offset-path's <coord-box> has no margin-box; clip-path's has (Opus N5).
    expect(() =>
      place(`path("${A}") margin-box`, `path("${B}") margin-box`)
    ).toThrow(/has margin-box, which offset-path's <coord-box> does not take/);
    expect(() =>
      place(`path("${A}") border-box`, `path("${B}") border-box`)
    ).not.toThrow();
    expect(() =>
      createProgram().place(
        fromTo(
          el,
          { clipPath: `path("${A}") margin-box` },
          { clipPath: { to: `path("${B}") margin-box`, morph: morph() } }
        ),
        { at: 0 }
      )
    ).not.toThrow();
    const p = createProgram();
    p.place(
      fromTo(
        el,
        { offsetPath: `path("M0 0 L100 0")` },
        {
          offsetPath: { to: `path("M100 50 L0 50")`, morph: morph() },
          duration: 1000,
          ...lin,
        }
      ),
      { at: 0 }
    );
    p.write(500);
    // Under keep nothing is reversed: the line turns end over end.
    expect(el.style.getPropertyValue('offset-path')).toBe(
      'path("M50 25C50 25 50 25 50 25")'
    );
  });

  test('a CSS morph at overshoot frames is written without a page check, and its capture is not beyond', () => {
    const el = svgPath();
    const p = createProgram();
    p.place(
      fromTo(
        el,
        { d: `path("${A}")` },
        {
          d: { to: `path("${B}")`, morph: morph() },
          duration: 1000,
          ease: 'outBack',
        }
      ),
      { at: 0 }
    );
    // happy-dom gives a new CSS object on each read, so an assignment to
    // CSS.supports never reaches tempo: the global is stubbed whole (issue
    // 1, item 134). A path tween without a morph, at the same frames, shows
    // the stub is read: its frames beyond its ends are checked.
    const css = globalThis.CSS as unknown as {
      supports: (p: string, v: string) => boolean;
    };
    const checked: string[] = [];
    vi.stubGlobal('CSS', {
      supports: (prop: string, v: string) => {
        checked.push(v);
        return css.supports(prop, v);
      },
    });
    let plain: string[];
    try {
      for (let T = 600; T <= 950; T += 50) p.write(T);
      const morphed = checked.splice(0);
      const q = createProgram();
      q.place(
        fromTo(
          svgPath(),
          { d: `path("${A}")` },
          { d: `path("${D}")`, duration: 1000, ease: 'outBack' }
        ),
        { at: 0 }
      );
      checked.length = 0;
      for (let T = 600; T <= 950; T += 50) q.write(T);
      plain = checked.splice(0);
      expect(morphed).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(plain.length).toBeGreaterThan(0);
    expect(el.style.getPropertyValue('d')).toMatch(/^path\("M/);
    p.place(to(el, { d: { to: `path("${A}")`, morph: morph() } }), { at: 960 });
    const P = p.core.entries.at(-1) as Placement;
    const rec = [...P.captures.values()][0]!;
    expect(rec.beyond).toBeUndefined();
    expect(rec.value.type).toBe('path');
  });

  test('attr:d writes the frame, the ends as given', () => {
    const el = svgPath();
    const p = createProgram();
    p.place(
      to(el, { 'attr:d': { to: B, morph: morph() }, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.write(500);
    expect(el.getAttribute('d')).toBe(frameAt(pairOf(A, B).pg, 0.5));
    p.write(1000);
    expect(el.getAttribute('d')).toBe(B);
  });
});

describe('idle work', () => {
  class IdleClock extends FakeClock {
    requests: ((remaining: () => number) => void)[] = [];
    cancelled = 0;
    idle(cb: (remaining: () => number) => void): () => void {
      this.requests.push(cb);
      return () => {
        this.cancelled++;
        this.requests = this.requests.filter((r) => r !== cb);
      };
    }
    runIdle(ms: number): void {
      const cbs = this.requests;
      this.requests = [];
      for (const cb of cbs) cb(() => ms);
    }
  }

  test("dispose(): a throw from the clock's idle cancellation cuts none of the rest short (issue 1, item 201)", async () => {
    const clock = new IdleClock();
    const cancel = clock.idle.bind(clock);
    clock.idle = (cb) => {
      const stop = cancel(cb);
      return () => {
        stop();
        throw new Error('from the idle cancellation');
      };
    };
    const player = createPlayer({ clock });
    const t = { d: A };
    const pb = player.play(
      delay(
        fromTo(t, { d: A }, { d: { to: B, morph: morph() }, duration: 1000 }),
        500
      )
    );
    expect(clock.requests).toHaveLength(1);
    const out: string[] = [];
    void pb.finished.then(({ outcome }) => out.push(outcome));
    expect(() => player.dispose()).toThrow('from the idle cancellation');
    expect(clock.requests).toHaveLength(0);
    expect(() => player.write()).toThrow('the player is disposed');
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(out).toEqual(['cancelled']);
  });

  test('pairs ahead in an idle period, and the frames are the same', () => {
    const clock = new IdleClock();
    const player = createPlayer({ clock });
    const t = { d: A };
    const [m, n] = counted();
    player.play(
      delay(
        fromTo(t, { d: A }, { d: { to: B, morph: m }, duration: 1000, ...lin }),
        500
      )
    );
    expect(clock.requests).toHaveLength(1);
    clock.runIdle(0.01); // too short for the estimate: asks again
    expect(n.pairs).toBe(0);
    expect(clock.requests).toHaveLength(1);
    clock.runIdle(50);
    expect(n.pairs).toBe(1);
    expect(clock.requests).toHaveLength(0);
    clock.advance(1000);
    clock.tick();
    expect(n.pairs).toBe(1); // the frame reused the idle pairing
    expect(t.d).toBe(frameAt(pairOf(A, B).pg, 0.5));
    player.dispose();
  });

  test('a part with an unstored capture is not paired at idle, and idle work never warns', () => {
    const clock = new IdleClock();
    const w = warnings();
    const player = createPlayer({ clock });
    player.on('warning', w.onWarning);
    const t = { d: A };
    // A path below, so a capture computed at idle would pair, and with a
    // stale plan drop the pins with a warning.
    const TRI = 'M0 0 L50 0 L0 50 Z';
    player.play(set(t, { d: TRI }));
    const cover = player.play(set(t, { d: A }));
    const [m, n] = counted(morphPlan(A, B));
    const pb = player.play(
      delay(to(t, { d: { to: B, morph: m }, duration: 1000, ...lin }), 1000)
    );
    const P = pb.placement;
    const part = P.morphParts[0]!;
    expect(P.captures.has(part)).toBe(true);
    clock.advance(100);
    // A control drops the stored capture: it reads the triangle at its
    // moment now, so idle work leaves it to the sample.
    cover.release();
    expect(P.captures.has(part)).toBe(false);
    clock.advance(200);
    player.play(set({ x: 0 }, { x: 1 }));
    clock.runIdle(50);
    clock.runIdle(50);
    expect(n.pairs).toBe(0);
    expect(P.captures.has(part)).toBe(false);
    // A write delivers what was recorded.
    clock.advance(400);
    clock.tick();
    expect(w.list).toEqual([]);
    player.dispose();
  });

  test('a clock without idle gets none, and dispose cancels the request', () => {
    const plain = new FakeClock();
    const player = createPlayer({ clock: plain });
    const [m, n] = counted();
    const t = { d: A };
    player.play(
      delay(
        fromTo(t, { d: A }, { d: { to: B, morph: m }, duration: 1000, ...lin }),
        500
      )
    );
    expect(n.pairs).toBe(0);
    player.dispose();
    const clock = new IdleClock();
    const p2 = createPlayer({ clock });
    p2.play(
      delay(
        fromTo(
          { d: A },
          { d: A },
          { d: { to: B, morph: morph() }, duration: 1000 }
        ),
        500
      )
    );
    expect(clock.requests).toHaveLength(1);
    p2.dispose();
    expect(clock.cancelled).toBe(1);
  });

  const poly = (n: number, r: number) =>
    'M' +
    Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n;
      return `${(100 + r * Math.cos(a)).toFixed(3)} ${(100 + r * Math.sin(a)).toFixed(3)}`;
    }).join(' L') +
    ' Z';

  test('a morph whose estimate never fits does not hold up a later one, and idle work stops asking for it after three periods (Fable S1)', () => {
    const clock = new IdleClock();
    const player = createPlayer({ clock });
    const [big, nb] = counted();
    const [small, ns] = counted();
    const t = { d: poly(700, 50) };
    const u = { d: A };
    // 700 written segments: 17.5 ms, more than the 12 ms periods give.
    player.play(
      delay(
        fromTo(
          t,
          { d: poly(700, 50) },
          { d: { to: poly(700, 80), morph: big }, duration: 1000, ...lin }
        ),
        500
      )
    );
    player.play(
      delay(
        fromTo(
          u,
          { d: A },
          { d: { to: B, morph: small }, duration: 1000, ...lin }
        ),
        600
      )
    );
    expect(clock.requests).toHaveLength(1);
    clock.runIdle(12);
    expect([nb.pairs, ns.pairs]).toEqual([0, 1]);
    let periods = 1;
    while (clock.requests.length > 0 && periods < 100) {
      clock.runIdle(12);
      periods++;
    }
    expect(periods).toBe(3);
    expect(nb.pairs).toBe(0);
    // Its first sample pairs it.
    clock.advance(1000);
    clock.tick();
    expect(nb.pairs).toBe(1);
    player.dispose();
  });

  /** A player with one 700-segment morph (17.5 ms) placed ahead. */
  function bigAhead() {
    const clock = new IdleClock();
    const player = createPlayer({ clock });
    const [big, n] = counted();
    player.play(
      delay(
        fromTo(
          { d: poly(700, 50) },
          { d: poly(700, 50) },
          { d: { to: poly(700, 80), morph: big }, duration: 1000, ...lin }
        ),
        5000
      )
    );
    /** Idle periods of `ms` until idle work stops asking, at most 100. */
    const periods = (ms: number) => {
      let k = 0;
      while (clock.requests.length > 0 && k < 100) {
        clock.runIdle(ms);
        k++;
      }
      return k;
    };
    return { clock, player, n, periods };
  }

  test('a command clears the misses: idle work asks for the morph for three more periods (Opus, Fable)', () => {
    const { clock, player, n, periods } = bigAhead();
    expect(periods(12)).toBe(3);
    // A play, a control and an update each ask again.
    const other = player.play(
      fromTo({ x: 0 }, { x: 0 }, { x: 1, duration: 100 })
    );
    expect(clock.requests).toHaveLength(1);
    expect(periods(12)).toBe(3);
    other.finish();
    expect(clock.requests).toHaveLength(1);
    expect(periods(12)).toBe(3);
    player.update();
    expect(clock.requests).toHaveLength(1);
    expect(periods(12)).toBe(3);
    // Without a command, a sample does not ask again.
    clock.advance(100);
    clock.tick();
    expect(clock.requests).toHaveLength(0);
    // A period long enough after a command pairs it.
    player.update();
    clock.runIdle(50);
    expect(n.pairs).toBe(1);
    expect(clock.requests).toHaveLength(0);
    player.dispose();
  });

  test('a period too short for most pairings is not held against a morph (Opus, Fable)', () => {
    const { clock, player, n } = bigAhead();
    // 2 ms periods, under the 5 ms that count: idle work keeps asking.
    for (let i = 0; i < 10; i++) clock.runIdle(2);
    expect(clock.requests).toHaveLength(1);
    expect(n.pairs).toBe(0);
    clock.runIdle(50);
    expect(n.pairs).toBe(1);
    expect(clock.requests).toHaveLength(0);
    // From 5 ms a period counts.
    const again = bigAhead();
    expect(again.periods(5)).toBe(3);
    expect(again.n.pairs).toBe(0);
    again.player.dispose();
    player.dispose();
  });

  test('idle work pairs the morph that plays first, under reverse by its start in playback order (Opus N3)', () => {
    const clock = new IdleClock();
    const player = createPlayer({ clock });
    const [m1, n1] = counted();
    const [m2, n2] = counted();
    const t = { d: A };
    const u = { d: A };
    // Reversed, the long morph plays over [0, 1000] and the short over [800, 900].
    player.play(
      delay(
        reverse(
          par(
            fromTo(
              t,
              { d: A },
              { d: { to: B, morph: m1 }, duration: 1000, ...lin }
            ),
            delay(
              fromTo(
                u,
                { d: A },
                { d: { to: D, morph: m2 }, duration: 100, ...lin }
              ),
              100
            )
          )
        ),
        500
      )
    );
    clock.runIdle(50);
    expect([n1.pairs, n2.pairs]).toEqual([1, 0]);
    clock.runIdle(50);
    expect([n1.pairs, n2.pairs]).toEqual([1, 1]);
    expect(clock.requests).toHaveLength(0);
    player.dispose();
  });

  test('idle work skips a zero-length morph and one already past', () => {
    const clock = new IdleClock();
    const player = createPlayer({ clock });
    const [m0, n0] = counted();
    player.play(
      delay(
        fromTo({ d: A }, { d: A }, { d: { to: B, morph: m0 }, duration: 0 }),
        500
      )
    );
    expect(clock.requests).toHaveLength(0);
    const [m1, n1] = counted();
    const t = { d: A };
    player.play(
      delay(
        fromTo(t, { d: A }, { d: { to: B, morph: m1 }, duration: 100, ...lin }),
        100
      )
    );
    expect(clock.requests).toHaveLength(1);
    clock.advance(1000);
    clock.tick();
    expect(t.d).toBe(B);
    clock.runIdle(50);
    expect([n0.pairs, n1.pairs]).toEqual([0, 0]);
    expect(clock.requests).toHaveLength(0);
    player.dispose();
  });

  describe('through a repeat, by when each copy plays (Astra, Sol)', () => {
    /** Two 1000 ms morphs in a seq, each on its own target, logging pairs. */
    function placed(
      wrap: (
        a: ReturnType<typeof fromTo>,
        b: ReturnType<typeof fromTo>
      ) => Parameters<Program['place']>[0],
      at = 0
    ) {
      const log: string[] = [];
      const track = (name: string) => {
        const spec = (morph() as unknown as Record<symbol, MorphSpec>)[
          morphKey
        ]!;
        const logged: MorphSpec = {
          bind: (slot) => {
            const b = spec.bind(slot);
            return {
              ...b,
              pair: (c) => {
                log.push(name);
                return b.pair(c);
              },
            };
          },
        };
        return fromTo(
          { d: A },
          { d: A },
          {
            d: { to: B, morph: { [morphKey]: logged } as unknown as Morph },
            duration: 1000,
            ...lin,
          }
        );
      };
      const p = createProgram();
      p.place(wrap(track('A'), track('B')), { at });
      return { p, log };
    }

    test('reverse(repeat(seq(A, B), 2)): B plays first, from 0 (Astra)', () => {
      const { p, log } = placed((a, b) =>
        reverse(repeat(seq(a, b), { iterations: 2 }))
      );
      expect(p.core.idleMorph(-Infinity, () => true)).toBe(true);
      expect(log).toEqual(['B']);
      p.core.idleMorph(-Infinity, () => true);
      expect(log).toEqual(['B', 'A']);
    });

    test('placed at 500, measured from 0 (Sol)', () => {
      const { p, log } = placed(
        (a, b) => reverse(repeat(seq(a, b), { iterations: 2 })),
        500
      );
      p.core.idleMorph(0, () => true);
      expect(log).toEqual(['B']);
    });

    test('a fractional last copy: B, half cut, ends last (iterations 1.75)', () => {
      // Copy 1 is cut at 1500: A plays [2000, 3000], B [3000, 3500].
      const { p, log } = placed((a, b) =>
        reverse(repeat(seq(a, b), { iterations: 1.75 }))
      );
      p.core.idleMorph(-Infinity, () => true);
      expect(log).toEqual(['B']);
    });

    test('yoyo: the backward copy plays B first, and its cut leaves out A (iterations 1.5)', () => {
      // Copy 1 plays backward, cut at 1000: B over [2000, 3000], A not at all.
      const { p, log } = placed((a, b) =>
        reverse(repeat(seq(a, b), { iterations: 1.5, yoyo: true }))
      );
      p.core.idleMorph(-Infinity, () => true);
      expect(log).toEqual(['B']);
    });

    test('a track the last copy cuts off before it starts is not idle work', () => {
      // B starts at 1000, where the only copy is cut.
      const { p, log } = placed((a, b) =>
        repeat(seq(a, b), { iterations: 0.5 })
      );
      expect(p.core.idleMorph(-Infinity, () => true)).toBe(false);
      expect(log).toEqual(['A']);
      expect(p.core.idleMorph(-Infinity, () => true)).toBe(false);
      expect(log).toEqual(['A']);
    });
  });

  describe('through nested repeats, by the copies, not their hull (Astra, Sol, Fable)', () => {
    /** A morph track of `ms` beside a 0 → 1 tween on `num`, logging pairs. */
    function track(name: string, ms: number, log: string[], num = { x: 0 }) {
      const spec = (morph() as unknown as Record<symbol, MorphSpec>)[morphKey]!;
      const logged: MorphSpec = {
        bind: (slot) => {
          const b = spec.bind(slot);
          return {
            ...b,
            pair: (c) => {
              log.push(name);
              return b.pair(c);
            },
          };
        },
      };
      return par(
        fromTo(
          { d: A },
          { d: A },
          {
            d: { to: B, morph: { [morphKey]: logged } as unknown as Morph },
            duration: ms,
            ...lin,
          }
        ),
        fromTo(num, { x: 0 }, { x: 1, duration: ms, ...lin })
      );
    }
    type Anim = Parameters<Program['place']>[0];
    /** Idle work's pairs at `now`, until none is left. */
    function idle(build: (log: string[]) => Anim, now: number): string[] {
      const log: string[] = [];
      const p = createProgram();
      p.place(build(log), { at: 0 });
      while (p.core.idleMorph(now, () => true));
      p.core.idleMorph(now, () => true);
      return log;
    }

    test('reverse(repeat(repeat(seq(A, B), 2), 1.5)): B plays first, by sampling and at idle (Astra, Sol)', () => {
      // The inner repeat plays A, B, A, B over 4000; the outer copy 1 is
      // cut at 2000, after A, B. Reversed, B plays first.
      const build = (log: string[]) =>
        reverse(
          repeat(
            repeat(seq(track('A', 1000, log), track('B', 1000, log)), {
              iterations: 2,
            }),
            { iterations: 1.5 }
          )
        );
      const log: string[] = [];
      const p = createProgram();
      p.place(build(log), { at: 0 });
      p.sample(100);
      expect(log).toEqual(['B']);
      expect(idle(build, -Infinity)).toEqual(['B', 'A']);
    });

    test('the outer cut inside the inner repeat: iterations 0.375 (Sol)', () => {
      // Cut at 1500: A over [0, 1000], B over [1000, 1500]; reversed, B first.
      const build = (log: string[]) =>
        reverse(
          repeat(
            repeat(seq(track('A', 1000, log), track('B', 1000, log)), {
              iterations: 2,
            }),
            { iterations: 0.375 }
          )
        );
      expect(idle(build, -Infinity)).toEqual(['B', 'A']);
    });

    test('a track the outer cut leaves stopped is not a candidate (Astra)', () => {
      // A last plays over [4000, 5000], B over [5000, 6000].
      const build = (log: string[]) =>
        repeat(
          repeat(seq(track('A', 1000, log), track('B', 1000, log)), {
            iterations: 2,
          }),
          { iterations: 1.5 }
        );
      expect(idle(build, 5500)).toEqual(['B']);
    });

    test('yoyo and a gap outside, a fractional repeat inside: t1 plays first (Fable)', () => {
      // t1 plays from 0, t0 from 75.
      const build = (log: string[]) =>
        reverse(
          repeat(
            repeat(seq(track('t0', 100, log), track('t1', 300, log)), {
              iterations: 1.75,
            }),
            { iterations: 2.25, yoyo: true, gap: 70 }
          )
        );
      expect(idle(build, -Infinity)).toEqual(['t1', 't0']);
    });

    test('a stopped track in a backward cut copy is not a candidate (Fable)', () => {
      // The outer copy 1 plays the inner one backward from 3250, cut at
      // 1625 of it: t1 over [3250, 3600], t0 [3600, 3900], t2
      // [3900, 4400], t1 [4400, 4875]. So t0 stops at 3900.
      const build = (log: string[]) =>
        repeat(
          repeat(
            seq(
              track('t0', 300, log),
              track('t1', 500, log),
              track('t2', 500, log)
            ),
            { iterations: 2.5 }
          ),
          { iterations: 1.5, yoyo: true }
        );
      expect(idle(build, 3850).sort()).toEqual(['t0', 't1', 't2']);
      expect(idle(build, 4000).sort()).toEqual(['t1', 't2']);
      expect(idle(build, 4500)).toEqual(['t1']);
    });

    test('a track wholly before a start cut does not play', () => {
      // at(-1500): A over [-1500, -500] is cut off, B plays over [0, 500].
      const build = (log: string[]) =>
        at(-1500, seq(track('A', 1000, log), track('B', 1000, log)));
      expect(idle(build, -Infinity)).toEqual(['B']);
      // Under a reverse or a yoyo each half of the cut is needed: the last
      // moment A plays, and the first (Fable).
      const reversed = (log: string[]) =>
        reverse(at(-1500, seq(track('A', 1000, log), track('B', 1000, log))));
      expect(idle(reversed, -Infinity)).toEqual(['B']);
      const yoyo = (log: string[]) =>
        delay(
          repeat(
            delay(
              seq(at(-400, track('A', 300, log)), track('B', 300, log)),
              400
            ),
            { iterations: 3, yoyo: true, gap: 70 }
          ),
          50
        );
      expect(idle(yoyo, -Infinity)).toEqual(['B']);
    });

    test('warp keeps a track that never plays out of idle work (Opus)', () => {
      const build = (log: string[]) =>
        warp(
          repeat(seq(track('A', 1000, log), track('B', 1000, log)), {
            iterations: 0.5,
          }),
          1000,
          'linear'
        );
      expect(idle(build, -Infinity)).toEqual(['A']);
    });

    test('a looped morph that plays again soon is offered before a repeat that started first but plays again later', () => {
      // Y plays over [800, 1000] in each 1000 ms copy, so first at 800 and
      // next at 5800 after 5000.5; X over [1150, 1250] in each 400 ms copy
      // of a loop, so first at 1150 and next at 5150.
      const build = (log: string[]) =>
        par(
          repeat(delay(track('Y', 200, log), 800), { iterations: 10 }),
          delay(loop(delay(track('X', 100, log), 300)), 850)
        );
      expect(idle(build, -Infinity)).toEqual(['Y', 'X']);
      expect(idle(build, 5000.5)).toEqual(['X', 'Y']);
      // While X plays (5150 to 5250), it is next; at 5700 Y is (5800,
      // X at 5950).
      expect(idle(build, 5200)).toEqual(['X', 'Y']);
      expect(idle(build, 5700)).toEqual(['Y', 'X']);
    });

    /** Six 1000 ms morph tracks in a seq warped onto 1500 ms, cut by 700 ms. */
    function sixWarped(ease: 'linear' | 'outQuad') {
      return (log: string[], nums: { x: number }[] = []) =>
        at(
          -700,
          warp(
            seq(
              ...Array.from({ length: 6 }, (_, i) => {
                const num = { x: 0 };
                nums.push(num);
                return track(`t${i}`, 1000, log, num);
              })
            ),
            1500,
            ease
          )
        );
    }

    /** The tracks whose number moves when the placement is sampled. */
    function moving(build: ReturnType<typeof sixWarped>): number[] {
      const nums: { x: number }[] = [];
      const p = createProgram();
      const h = p.place(build([], nums), { at: 0 });
      const seen = new Set<number>();
      let before = nums.map((n) => n.x);
      for (let t = 0.5; t < h.duration; t += 1) {
        p.write(t);
        nums.forEach((n, i) => {
          if (n.x !== before[i] && n.x > 0 && n.x < 1) seen.add(i);
        });
        before = nums.map((n) => n.x);
      }
      return [...seen].sort();
    }

    test("a start cut over a warp leaves out the tracks the warp's ease has passed by the cut (Fable)", () => {
      // outQuad reaches 4296 ms of the 6000 by 700 ms: t4 and t5 play.
      const quad = sixWarped('outQuad');
      expect(moving(quad)).toEqual([4, 5]);
      expect(idle(quad, -Infinity)).toEqual(['t4', 't5']);
      // Linear, 2800 ms by the cut: t2 from its middle, then t3 to t5.
      const linear = sixWarped('linear');
      expect(moving(linear)).toEqual([2, 3, 4, 5]);
      expect(idle(linear, -Infinity)).toEqual(['t2', 't3', 't4', 't5']);
      // In placement time t5 plays over [about 380, 800] under outQuad.
      expect(idle(quad, 500)).toEqual(['t5']);
    });

    test('nested repeats around a track that never plays: the walk does not branch twice per level (Astra, Sol)', () => {
      // repeat(seq(A, B), 0.5) cuts B off; each two-copy repeat around it
      // looked in a copy and then the next, so the scan doubled per level
      // (Astra: 189 ms at 20 levels; Sol: 2.8 s at 24). A bound, not a
      // timing assertion: generous for a shared machine.
      const nest = (levels: number) => (log: string[]) => {
        let node: Anim = repeat(
          seq(track('A', 1000, log), track('B', 1000, log)),
          { iterations: 0.5 }
        );
        for (let i = 0; i < levels; i++) node = repeat(node, { iterations: 2 });
        return node;
      };
      // The least CPU time of up to three walks (issue 1, item 218).
      for (const levels of [20, 24]) {
        const ms = leastMs(
          () => expect(idle(nest(levels), -Infinity)).toEqual(['A']),
          250
        );
        expect(ms).toBeLessThan(250);
      }
    });

    test.each([
      ['', false],
      [', through warps and start cuts', true],
    ])(
      "random trees%s: idle work pairs the tracks that play, in the order they start and by the next start after now, and none stopped (as Fable's probe)",
      (_, cuts) => {
        // Each morph track has a 0 → 1 tween of its length beside it: a track
        // plays where its number moves at the same rate over three samples
        // (through a warp's ease, about the same rate).
        let seed = 2026;
        const rnd = () =>
          (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
        const pick = <T>(xs: readonly T[]) =>
          xs[Math.floor(rnd() * xs.length)]!;
        const tree = (log: string[], nums: { x: number }[]) => {
          let n = 0;
          const node = (depth: number): Anim => {
            // A start cut or a warp in about a third of the inner nodes.
            if (cuts && depth > 0 && rnd() < 0.3) {
              const child = node(depth - 1);
              const d = child.duration;
              if (!(d > 0) || !Number.isFinite(d)) return child;
              if (rnd() < 0.5) {
                const cut = pick([50, 130, 400]);
                return cut < d ? at(-cut, child) : child;
              }
              return warp(
                child,
                Math.round(d * pick([0.75, 1, 1.5, 2])),
                pick(['linear', 'inQuad', 'outQuad', 'inOutSine'] as const)
              );
            }
            const r = rnd();
            if (depth <= 0 || r < 0.22) {
              const num = { x: 0 };
              nums.push(num);
              return track(`t${n++}`, pick([100, 200, 300, 500]), log, num);
            }
            if (r < 0.42)
              return seq(
                ...Array.from({ length: 2 + Math.floor(rnd() * 2) }, () =>
                  node(depth - 1)
                )
              );
            if (r < 0.52) return par(node(depth - 1), node(depth - 1));
            if (r < 0.6) return delay(node(depth - 1), pick([50, 130, 400]));
            if (r < 0.67) return speed(node(depth - 1), pick([0.5, 2, 1.25]));
            if (r < 0.77) return reverse(node(depth - 1));
            const child = node(depth - 1);
            return repeat(child, {
              iterations: pick([2, 1.5, 2.5, 0.5, 1.75, 2.25, 0.3, 3.1]),
              yoyo: rnd() < 0.5,
              gap: pick([0, 0, 70]),
            });
          };
          return node(4);
        };
        const STEP = 1.3;
        // Under a warp's ease the rate is near 0 at an end, where the
        // samples see a track move a few steps late or stop a few early.
        const lag = cuts ? 3 * STEP : 0;
        // And it counts a part step at each end as moving.
        const edge = cuts ? STEP : 0;
        let checked = 0;
        for (let k = 0; k < 60; k++) {
          const s0 = seed;
          const nums: { x: number }[] = [];
          const root = tree([], nums);
          const after = seed;
          if (nums.length > 8) continue;
          const p = createProgram();
          const h = p.place(root, { at: 0 });
          if (!(h.duration <= 8000)) continue;
          const first = new Map<number, number>();
          const last = new Map<number, number>();
          // Each track's sample times where it was seen moving.
          const seenAt = new Map<number, number[]>();
          const h1: number[] = [];
          const h2: number[] = [];
          for (let t = 0.0123; t < h.duration + 20; t += STEP) {
            p.write(t);
            nums.forEach((num, i) => {
              const x = num.x;
              const x1 = h1[i];
              const x2 = h2[i];
              if (x1 !== undefined && x2 !== undefined) {
                const d1 = x1 - x2;
                const d2 = x - x1;
                const same = cuts
                  ? Math.sign(d1) === Math.sign(d2) &&
                    Math.max(Math.abs(d1), Math.abs(d2)) <=
                      2 * Math.min(Math.abs(d1), Math.abs(d2))
                  : Math.abs(d1 - d2) < 1e-9;
                if (d1 !== 0 && d2 !== 0 && same) {
                  if (!first.has(i)) first.set(i, t - 2 * STEP);
                  last.set(i, t);
                  let ts = seenAt.get(i);
                  if (!ts) seenAt.set(i, (ts = []));
                  ts.push(t);
                }
              }
              h2[i] = x1!;
              h1[i] = x;
            });
          }
          const pairs = (now: number) =>
            idle((log) => {
              seed = s0;
              return tree(log, []);
            }, now).map((name) => Number(name.slice(1)));
          const order = pairs(-Infinity);
          seed = after;
          expect([...order].sort()).toEqual([...first.keys()].sort());
          for (let i = 1; i < order.length; i++)
            expect(first.get(order[i - 1]!)!).toBeLessThanOrEqual(
              first.get(order[i]!)! + lag
            );
          for (const frac of [0.3, 0.6, 0.85]) {
            const now = Math.round(h.duration * frac) + 0.5;
            const ordered = pairs(now);
            const got = new Set(ordered);
            seed = after;
            // By the next moment each plays at or after now, as sampled.
            const next = (i: number) => {
              const t = seenAt.get(i)!.find((t) => t >= now)!;
              return Math.max(now, t - 2 * STEP);
            };
            const known = ordered.filter((i) => last.get(i)! >= now);
            for (let j = 1; j < known.length; j++)
              expect(next(known[j - 1]!)).toBeLessThanOrEqual(
                next(known[j]!) + 2 * STEP + lag
              );
            nums.forEach((_, i) => {
              const L = last.get(i);
              if (L === undefined) expect(got.has(i)).toBe(false);
              else if (now < L - edge) expect(got.has(i)).toBe(true);
              else if (now >= L + STEP + lag) expect(got.has(i)).toBe(false);
            });
          }
          checked++;
        }
        expect(checked).toBeGreaterThan(30);
      }
    );
  });
});

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
const collect = async () => {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    gc();
  }
};

describe('placements with a morph are freed as others are (Sol, Opus, Fable)', () => {
  // Placed in sync helpers, so no handle stays in the async test's frame.
  function playOne(player: Player, morphs: boolean): WeakRef<object> {
    const target = { d: A };
    player.play(
      fromTo(
        target,
        { d: A },
        morphs
          ? { d: { to: B, morph: morph() }, duration: 100 }
          : { d: { to: B, switch: 0.5 }, duration: 100 }
      )
    );
    return new WeakRef(target);
  }
  function placeOne(p: Program, i: number, morphs: boolean): WeakRef<object> {
    const target = { d: A };
    p.place(
      fromTo(
        target,
        { d: A },
        morphs
          ? { d: { to: B, morph: morph() }, duration: 100 }
          : { d: { to: B, switch: 0.5 }, duration: 100 }
      ),
      { at: i * 200 }
    );
    p.sample(i * 200 + 50);
    return new WeakRef(target);
  }

  for (const morphs of [false, true])
    test(`a player on a clock without idle, a reset after each of 100 ${morphs ? 'morphs' : 'plain tweens'}: at most the last target alive after GC`, async () => {
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      const refs: WeakRef<object>[] = [];
      let t = 0;
      for (let i = 0; i < 100; i++) {
        refs.push(playOne(player, morphs));
        clock.moveTo((t += 50));
        clock.tick(t);
        clock.moveTo((t += 100));
        clock.tick(t);
        player.reset();
      }
      await collect();
      expect(refs.filter((r) => r.deref()).length).toBeLessThanOrEqual(1);
      player.dispose();
    });

  for (const morphs of [false, true])
    test(`a player on a clock without idle, 100 ${morphs ? 'morphs' : 'plain tweens'} each released and compacted: at most the last placement alive after GC (the channels stay bound in the period, so their targets do)`, async () => {
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      const refs: WeakRef<object>[] = [];
      let t = 0;
      const cycle = () => {
        const target = { d: A };
        const pb = player.play(
          fromTo(
            target,
            { d: A },
            morphs
              ? { d: { to: B, morph: morph() }, duration: 100 }
              : { d: { to: B, switch: 0.5 }, duration: 100 }
          )
        );
        clock.moveTo((t += 60));
        clock.tick(t);
        pb.release();
        clock.moveTo((t += 60));
        clock.tick(t);
        return new WeakRef(pb.placement);
      };
      for (let i = 0; i < 100; i++) refs.push(cycle());
      clock.moveTo((t += 60));
      clock.tick(t);
      expect(player.core.entries.length).toBe(0);
      await collect();
      expect(refs.filter((r) => r.deref()).length).toBeLessThanOrEqual(1);
      player.dispose();
    });

  for (const morphs of [false, true])
    test(`a program with dropBefore after each reset, 100 ${morphs ? 'morphs' : 'plain tweens'}: no target alive after GC`, async () => {
      const p = createProgram();
      const refs: WeakRef<object>[] = [];
      for (let i = 0; i < 100; i++) {
        refs.push(placeOne(p, i, morphs));
        p.dropBefore(p.reset({ at: i * 200 + 150 }));
      }
      await collect();
      expect(refs.filter((r) => r.deref()).length).toBe(0);
    });
});
