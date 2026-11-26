import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createProgram,
  formatValue,
  fromTo,
  hash,
  TempoError,
  to,
  type Program,
  type Value,
} from '../src/index.ts';
import { eases } from '../src/ease.ts';
import type { MapFn } from '../src/anim.ts';
import {
  noise,
  physics,
  squash,
  wiggle,
  type WiggleType,
} from '../src/motion.ts';
import { BASELINE } from '../src/model.ts';
import { Reference } from './support/reference.ts';
import { value } from './support/helpers.ts';
import { exportFrames, live } from './support/live.ts';

// §5.3.5's motion helpers (tempo/motion): each map against its formula,
// written out again here; the drafts' edge cases, defaults and build
// errors; `compose: 'add'` over a base value; per-target functions; noise's
// lattice and period; physics at huge t; the baked recipe (FEATURES.md
// §3.13); and live equal to export. The helpers return ordinary value maps,
// so the reference evaluator needs nothing of its own: it is checked
// against the library on each.

afterEach(() => {
  document.body.innerHTML = '';
});

function el(): HTMLElement {
  const e = document.createElement('div');
  document.body.append(e);
  return e;
}

function buildError(fn: () => unknown, pattern: RegExp): void {
  let error: unknown;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(TempoError);
  expect((error as TempoError).code).toBe('build');
  expect((error as Error).message).toMatch(pattern);
}

function bindError(fn: () => unknown, pattern: RegExp): void {
  let error: unknown;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(TempoError);
  expect((error as TempoError).code).toBe('bind');
  expect((error as Error).message).toMatch(pattern);
}

/** The library's value at T, after checking the reference evaluator agrees. */
function both(p: Program, T: number, target: object, ch: string): number {
  const lib = value(p, T, target, ch);
  const ref = new Reference(p.core).sample(T);
  const chan = [...ref.keys()].find(
    (c) => c.target === target && c.name === ch
  );
  const rv = chan ? ref.get(chan)! : undefined;
  expect(rv).toBeDefined();
  expect(rv).not.toBe(BASELINE);
  expect(formatValue(rv as Value)).toBe(
    formatValue(p.sample(T).get(target)!.get(ch) as Value)
  );
  expect(typeof lib).toBe('number');
  return lib as number;
}

const map = (o: { map?: MapFn }): MapFn => o.map!;
const fade = (f: number) => 6 * f ** 5 - 15 * f ** 4 + 10 * f ** 3;
const smooth = (p: number) => 3 * p ** 2 - 2 * p ** 3;
const grid = (n: number) => Array.from({ length: n + 1 }, (_, k) => k / n);

/** §4.5's wiggle, written from the table. */
function wiggleRef(
  a: number,
  w: number,
  type: WiggleType,
  seed = 0
): (p: number) => number {
  const C = (p: number) => Math.sin(Math.PI * w * p);
  const m = (p: number) => {
    const u = w * p - 0.5;
    const k = Math.floor(u);
    const f = u - k;
    const mk = 0.5 + 0.5 * hash(seed, k);
    return mk + (0.5 + 0.5 * hash(seed, k + 1) - mk) * fade(f);
  };
  const f: Record<WiggleType, (p: number) => number> = {
    uniform: (p) => C(p),
    easeOut: (p) => (1 - smooth(p)) * C(p),
    easeInOut: (p) => Math.sin(Math.PI * p) * C(p),
    anticipate: (p) =>
      (1 - smooth(p)) * -Math.sin(Math.PI * w * (1 - (1 - p) ** 3)),
    random: (p) => m(p) * C(p),
  };
  return (p) => a * f[type](p);
}

/** A finite double as `n / 2^e` exactly, `e ≥ 0`. */
function ratio(x: number): [bigint, bigint] {
  let e = 0n;
  while (!Number.isInteger(x)) {
    x *= 2;
    e++;
  }
  return [BigInt(x), e];
}

/** `num / 2^e` (`num ≥ 0`) as a double, within an ulp. */
function toDouble(num: bigint, e: bigint): number {
  const shift = BigInt(Math.max(0, num.toString(2).length - 64));
  return Number(num >> shift) * 2 ** Number(shift - e);
}

/** `sin(π · num/2^e)` with the phase reduced to `[0, ½]` exactly, in BigInt. */
function sinPiExact(num: bigint, e: bigint): number {
  const den = 1n << e;
  let r = ((num % (2n * den)) + 2n * den) % (2n * den);
  let sign = 1;
  if (r >= den) {
    r -= den;
    sign = -1;
  }
  if (2n * r > den) r = den - r;
  return sign * Math.sin(Math.PI * toDouble(r, e));
}

/**
 * §4.5's wiggle at amplitude 1 with every phase exact: `w·p`,
 * `w·(1 − (1 − p)³)` and `'random'`'s `u = w·p − ½` from `p`'s double in
 * BigInt, reduced there, and only the reduced phase rounded.
 */
function wiggleExact(w: number, type: WiggleType, p: number): number {
  const [pn, pe] = ratio(p);
  const W = BigInt(w);
  const den = 1n << pe;
  const carrier = sinPiExact(W * pn, pe);
  switch (type) {
    case 'uniform':
      return carrier;
    case 'easeOut':
      return (1 - p * p * (3 - 2 * p)) * carrier;
    case 'easeInOut':
      return Math.sin(Math.PI * p) * carrier;
    case 'anticipate': {
      const qn = den - pn;
      return (
        -(1 - p * p * (3 - 2 * p)) *
        sinPiExact(W * (den ** 3n - qn ** 3n), 3n * pe)
      );
    }
    case 'random': {
      const un = 2n * W * pn - den; // over 2^(pe + 1)
      const d2 = 2n * den;
      const k = un >= 0n ? un / d2 : -((-un + d2 - 1n) / d2);
      const f = toDouble(un - k * d2, pe + 1n);
      const fd = f * f * f * (f * (f * 6 - 15) + 10);
      const mk = 0.5 + 0.5 * hash(4, Number(k));
      const mk1 = 0.5 + 0.5 * hash(4, Number(k) + 1);
      return (mk + (mk1 - mk) * fd) * carrier;
    }
  }
}

const TYPES: readonly WiggleType[] = [
  'uniform',
  'easeOut',
  'easeInOut',
  'anticipate',
  'random',
];
const optsOf = (type: WiggleType) =>
  type === 'random' ? { type, seed: 4 } : { type };

describe('wiggle', () => {
  test('property options: a map from 0 to 1, linear, add; defaults 10 wiggles, easeOut', () => {
    const o = wiggle({ amplitude: 12 });
    expect(Object.keys(o).sort()).toEqual(
      ['compose', 'ease', 'from', 'map', 'to'].sort()
    );
    expect(o).toMatchObject({ from: 0, to: 1, ease: 'linear', compose: 'add' });
    const ref = wiggleRef(12, 10, 'easeOut');
    for (const p of grid(97).slice(1, -1)) {
      expect(map(o)(p, 0, 1)).toBeCloseTo(ref(p), 12);
    }
  });

  test.each(TYPES)(
    '%s at w = 8 is the formula, in ±amplitude, 0 at the ends',
    (type) => {
      const m = map(wiggle({ amplitude: 3, wiggles: 8, ...optsOf(type) }));
      const ref = wiggleRef(3, 8, type, 4);
      let max = 0;
      for (const p of grid(4000).slice(1, -1)) {
        const v = m(p, 0, 1);
        expect(v).toBeCloseTo(ref(p), 12);
        max = Math.max(max, Math.abs(v));
      }
      expect(max).toBeLessThanOrEqual(3);
      expect(max).toBeGreaterThan(1.5);
      // Pinned: the formula is not 0 at 1 in floating point.
      expect(Object.is(m(0, 0, 1), 0)).toBe(true);
      expect(Object.is(m(1, 0, 1), 0)).toBe(true);
    }
  );

  test('the pin matters: sin(π·8) is not 0 in doubles', () => {
    expect(Math.sin(Math.PI * 8)).not.toBe(0);
    expect(wiggleRef(1, 8, 'uniform')(1)).not.toBe(0);
  });

  test("the carrier's zeros at k/w and its peaks at (k + ½)/w", () => {
    const w = 8;
    const uni = map(wiggle({ amplitude: 1, wiggles: w, type: 'uniform' }));
    for (let k = 1; k < w; k++) expect(uni(k / w, 0, 1)).toBeCloseTo(0, 12);
    for (let k = 0; k < w; k++) {
      expect(uni((k + 0.5) / w, 0, 1)).toBeCloseTo(k % 2 ? -1 : 1, 12);
    }
  });

  test('zeros and peaks stay exact near 2⁵² and 2⁵³ − 1 wiggles: the half-waves are reduced before π multiplies them', () => {
    const at = (w: number, p: number, type: WiggleType = 'uniform') =>
      map(wiggle({ amplitude: 100, wiggles: w, ...optsOf(type) }))(p, 0, 1);
    // w·p whole: a zero. sin(Math.PI·w·p) gave −27.2284 and 98.7.
    expect(at(2 ** 52, 0.5)).toBe(0);
    expect(at(2 ** 53 - 2, 0.5)).toBe(0);
    expect(Math.sin(Math.PI * 2 ** 52 * 0.5) * 100).toBeCloseTo(-27.2284, 4);
    // w·p half-whole: a peak, + where it is ½ modulo 2, − where 1½.
    expect(at(2 ** 52 + 1, 0.5)).toBe(100); // 2⁵¹ + ½
    expect(at(2 ** 52 - 1, 0.5)).toBe(-100); // 2⁵¹ − ½
    expect(at(2 ** 53 - 1, 0.5)).toBe(-100); // 2⁵² − ½
    expect(at(2 ** 53 - 1, 0.25)).toBeCloseTo(-100 * Math.SQRT1_2, 12);
    // w·p not a double: (2⁵³ − 1)·(1/3) rounds to an even whole number, and
    // only what the rounding lost puts the phase at ⅙, by BigInt arithmetic
    // on 1/3's double, 6004799503160661/2⁵⁴: sin(π/6) = ½.
    const third = 1 / 3;
    expect(6004799503160661 / 2 ** 54).toBe(third);
    expect(((2 ** 53 - 1) * third) % 2).toBe(0);
    const num = (2n ** 53n - 1n) * 6004799503160661n;
    expect(Number(num % 2n ** 55n) / 2 ** 54).toBeCloseTo(1 / 6, 15);
    expect(at(2 ** 53 - 1, third)).toBeCloseTo(50, 12);
    // The other types' carriers and envelopes reduce the same way.
    expect(at(2 ** 53 - 1, 0.5, 'easeOut')).toBe(-50);
    expect(at(2 ** 53 - 1, 0.5, 'easeInOut')).toBe(-100);
    // 'anticipate' at p = ½: q = 1 − ⅛, w·q = 7·2⁴⁹ (even) for 2⁵², and
    // 7·2⁵⁰ − ⅞ (1⅛ modulo 2) for 2⁵³ − 1.
    expect(at(2 ** 52, 0.5, 'anticipate')).toBe(0);
    expect(at(2 ** 53 - 1, 0.5, 'anticipate')).toBeCloseTo(
      100 * 0.5 * Math.sin(Math.PI / 8),
      12
    );
    // 'random': at the peak 2⁵² − ½, u = 2⁵² − 1 is whole, so the height
    // is that half-wave's own, and the sign the carrier's.
    expect(at(2 ** 53 - 1, 0.5, 'random')).toBe(
      -100 * (0.5 + 0.5 * hash(4, 2 ** 52 - 1))
    );
    expect(at(2 ** 52 + 1, 0.5, 'random')).toBe(
      100 * (0.5 + 0.5 * hash(4, 2 ** 51))
    );
    // Through a program and write(): the zero at 500 ms.
    const o = { x: 0 };
    const p = createProgram();
    p.place(
      to(o, {
        x: wiggle({ amplitude: 100, wiggles: 2 ** 52, type: 'uniform' }),
        duration: 1000,
      }),
      { at: 0 }
    );
    p.write(500);
    expect(o.x).toBe(0);
  });

  test('the phase is folded before its low part is added: 3 · (1/3) is 1 − 2⁻⁵⁴, not a zero', () => {
    // The exact product of 3 and 1/3's double is 1 − 2⁻⁵⁴; added to
    // hi % 2 = 1 it rounds to 1, a false zero. sin(π·2⁻⁵⁴) = 1.7439e-16.
    const at = (a: number, type: WiggleType) =>
      map(wiggle({ amplitude: a, wiggles: 3, ...optsOf(type) }))(1 / 3, 0, 1);
    expect(at(1e18, 'uniform') / 174.39342490043159).toBeCloseTo(1, 15);
    expect(at(1e17, 'uniform') / 17.439342490043159).toBeCloseTo(1, 15);
    // 'random' the same: u = ½ − 2⁻⁵⁴, k = 0 and f = ½ − 2⁻⁵⁴.
    const f = 0.5 - 2 ** -54;
    const mk = 0.5 + 0.5 * hash(4, 0);
    const mk1 = 0.5 + 0.5 * hash(4, 1);
    expect(at(1e18, 'random')).toBeCloseTo(
      (mk + (mk1 - mk) * fade(f)) * 174.39342490043159,
      12
    );
    expect(at(1e18, 'random')).not.toBe(0);
  });

  test('the fold at exactly ½ with the low part outwards: the sum stays in [−½, ½]', () => {
    // hi % 2 is ½ and lo above 0, so ½ + lo rounded on the grid above ½,
    // twice as coarse, and sinPi folded the rounded value: round 2 gave
    // …514 for …512 (Astra) and …863 for …865 (Opus). By BigInt, 'uniform'
    // is the reduced phase's sine to the bit; p negated gives −½ with
    // lo below 0.
    for (const [w, p] of [
      [2 ** 53 - 1, 0.0631],
      [9007199254740827, 0.4958171849944942],
    ] as const) {
      expect((w * p) % 2).toBe(0.5);
      const [pn, pe] = ratio(p);
      const [hn, he] = ratio(w * p);
      expect(BigInt(w) * pn * (1n << he) > hn * (1n << pe)).toBe(true);
      const m = map(wiggle({ amplitude: 1, wiggles: w, type: 'uniform' }));
      expect(m(p, 0, 1)).toBe(wiggleExact(w, 'uniform', p));
      expect(m(-p, 0, 1)).toBe(wiggleExact(w, 'uniform', -p));
    }
    expect(
      map(wiggle({ amplitude: 1, wiggles: 2 ** 53 - 1, type: 'uniform' }))(
        0.0631,
        0,
        1
      )
    ).toBe(0.9811512743861512);
  });

  test("'anticipate''s cubic is carried exactly enough from p's double for any w", () => {
    // w = 2⁵³ − 1 at p = 0.1: the cubic 1 − (1 − p)³ evaluated exactly,
    // times w and reduced, gives −81.657093438977154; 1 − q·q·q in doubles
    // rounds, which this w turns into a different phase, and gave +73.11.
    const m = map(
      wiggle({ amplitude: 100, wiggles: 2 ** 53 - 1, type: 'anticipate' })
    );
    expect(m(0.1, 0, 1)).toBeCloseTo(-81.657093438977154, 12);
    expect(wiggleExact(2 ** 53 - 1, 'anticipate', 0.1) * 100).toBeCloseTo(
      -81.657093438977154,
      12
    );
    // Round 2 took the exact product of w and the cubic rounded in doubles.
    const q = 1 - 0.1;
    const [cn, ce] = ratio(1 - q * q * q);
    expect(
      -100 * (1 - smooth(0.1)) * sinPiExact(BigInt(2 ** 53 - 1) * cn, ce)
    ).toBeCloseTo(73.11, 2);
  });

  test("'random''s k and f come from the exact product: k = E − 1 and f = ⅔ at (2⁵³ − 1)·⅓", () => {
    // By BigInt, u = (2⁵³ − 1)·(1/3) − ½ has k = E − 1 for the even E
    // the product rounds to, and f = ⅔. Dropping lo from v, or taking k
    // and f from the rounded product, gives 39.620946830837056.
    const m = map(
      wiggle({ amplitude: 100, wiggles: 2 ** 53 - 1, type: 'random', seed: 4 })
    );
    expect(m(1 / 3, 0, 1)).toBe(39.80421180043508);
    expect(wiggleExact(2 ** 53 - 1, 'random', 1 / 3) * 100).toBeCloseTo(
      39.80421180043508,
      12
    );
  });

  test('every type against its phases reduced exactly in BigInt, over 3,000 (w, p) up to 2⁵³ − 1: within 2e-15', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const worst: Partial<Record<WiggleType, number>> = {};
    for (let i = 0; i < 3000; i++) {
      const w = Math.max(1, Math.floor(2 ** (rnd() * 53)) - (i % 3 ? 0 : 1));
      const p = i % 7 === 0 ? 1 / 3 : rnd();
      if (p <= 0 || p >= 1) continue;
      for (const type of TYPES) {
        const v = map(wiggle({ amplitude: 1, wiggles: w, ...optsOf(type) }))(
          p,
          0,
          1
        );
        const d = Math.abs(v - wiggleExact(w, type, p));
        worst[type] = Math.max(worst[type] ?? 0, d);
      }
    }
    // The carrier's phase is exact, so 'uniform' is sin of the reduced
    // phase to the bit; the others carry an envelope's or the cubic's own
    // rounding, a few 2⁻⁵³.
    expect(worst.uniform).toBe(0);
    for (const type of TYPES) expect(worst[type]).toBeLessThan(2e-15);
    // The largest seen for 'anticipate', past 1e-15: 1.33e-15 (Opus) and
    // 2.0e-15 (Astra), 9·2⁻⁵².
    for (const [w, p] of [
      [9007199254740103, 0.04254150420910314],
      [2 ** 53 - 1, 0.0036],
    ] as const) {
      const v = map(wiggle({ amplitude: 1, wiggles: w, type: 'anticipate' }));
      const d = Math.abs(v(p, 0, 1) - wiggleExact(w, 'anticipate', p));
      expect(d).toBeGreaterThan(1e-15);
      expect(d).toBeLessThan(2e-15);
    }
  });

  test("'random' draws each half-wave's height from [½, 1) at the carrier's peaks, which stay put", () => {
    const w = 8;
    const m = map(
      wiggle({ amplitude: 1, wiggles: w, type: 'random', seed: 4 })
    );
    for (let k = 0; k < w; k++) {
      const pk = (k + 0.5) / w;
      const v = m(pk, 0, 1);
      expect(Math.abs(v)).toBeCloseTo(0.5 + 0.5 * hash(4, k), 12);
      expect(Math.sign(v)).toBe(k % 2 ? -1 : 1);
      // fade′(0) = 0: the slope is 0 at the peak.
      const h = 1e-6;
      expect(
        Math.abs((m(pk + h, 0, 1) - m(pk - h, 0, 1)) / (2 * h))
      ).toBeLessThan(1e-4);
    }
    // Another seed, other heights.
    const m5 = map(
      wiggle({ amplitude: 1, wiggles: w, type: 'random', seed: 5 })
    );
    expect(m5(0.5 / w, 0, 1)).not.toBe(m(0.5 / w, 0, 1));
  });

  test("'anticipate' peaks early and close, first −1", () => {
    const w = 8;
    const m = map(wiggle({ amplitude: 1, wiggles: w, type: 'anticipate' }));
    const first = 1 - (1 - 0.5 / w) ** (1 / 3);
    expect(m(first, 0, 1)).toBeCloseTo(-(1 - smooth(first)), 12);
    // The carrier is −1 there; the envelope makes it −0.9986603715.
    expect(m(first, 0, 1)).toBeCloseTo(-0.9986603715, 10);
    const second = 1 - (1 - 1.5 / w) ** (1 / 3);
    expect(m(second, 0, 1)).toBeGreaterThan(0);
    expect(second - first).toBeLessThan(1 / w);
  });

  test("a varying envelope moves 'easeOut''s first peak to 0.0619 from 0.0625 (P9)", () => {
    const m = map(wiggle({ amplitude: 1, wiggles: 8, type: 'easeOut' }));
    let best = 0;
    let at = 0;
    for (let p = 0.05; p < 0.075; p += 1e-6) {
      if (m(p, 0, 1) > best) [best, at] = [m(p, 0, 1), p];
    }
    expect(at).toBeCloseTo(0.0619, 4);
  });

  test("all but 'easeInOut' start at full speed; 'easeInOut' starts from rest", () => {
    const h = 1e-7;
    for (const type of TYPES) {
      const m = map(wiggle({ amplitude: 1, wiggles: 8, ...optsOf(type) }));
      const slope = Math.abs(m(h, 0, 1) / h);
      if (type === 'easeInOut') expect(slope).toBeLessThan(1e-4);
      else expect(slope).toBeGreaterThan(8);
    }
  });

  test('C¹: no corner anywhere, by central differences against one-sided ones', () => {
    for (const type of TYPES) {
      const m = map(wiggle({ amplitude: 1, wiggles: 7, ...optsOf(type) }));
      const h = 1e-6;
      for (const p of grid(350).slice(1, -1)) {
        const left = (m(p, 0, 1) - m(p - h, 0, 1)) / h;
        const right = (m(p + h, 0, 1) - m(p, 0, 1)) / h;
        // h·f″ is up to about 2e-3 here; a corner would differ by O(w).
        expect(Math.abs(left - right)).toBeLessThan(1e-2);
      }
    }
  });

  test('build errors', () => {
    buildError(
      () => wiggle(undefined as never),
      /^wiggle: options must be an object, got undefined/
    );
    buildError(() => wiggle(null as never), /got null/);
    buildError(() => wiggle([] as never), /got an array/);
    buildError(
      () => wiggle({} as never),
      /amplitude must be a finite number, got undefined/
    );
    buildError(
      () => wiggle({ amplitude: NaN }),
      /amplitude must be a finite number, got NaN/
    );
    buildError(() => wiggle({ amplitude: '3' as never }), /got "3"/);
    for (const w of [0, -1, 1.5, NaN, Infinity, 2 ** 53, '3'] as const) {
      buildError(
        () => wiggle({ amplitude: 1, wiggles: w as never }),
        /wiggles must be an integer from 1 to 2\^53 - 1/
      );
    }
    buildError(
      () => wiggle({ amplitude: 1, type: 'shake' as never }),
      /type must be 'uniform', 'easeOut', 'easeInOut', 'anticipate' or 'random', got "shake"/
    );
    buildError(() => wiggle({ amplitude: 1, type: null as never }), /got null/);
    buildError(
      () => wiggle({ amplitude: 1, type: 'random' }),
      /type 'random' needs a seed/
    );
    buildError(
      () => wiggle({ amplitude: 1, type: 'random', seed: NaN }),
      /seed must be a finite number, got NaN/
    );
    buildError(
      () => wiggle({ amplitude: 1, seed: 4 }),
      /seed is only for type 'random', where heights are drawn; type "easeOut" draws nothing/
    );
    buildError(
      () => wiggle({ amplitude: 1, type: 'uniform', seed: 4 }),
      /type "uniform"/
    );
    buildError(
      () => wiggle({ amplitude: 1, amplitud: 2 } as never),
      /unknown option "amplitud"; it takes amplitude, wiggles, type, seed/
    );
    // Only undefined is unset.
    expect(() =>
      wiggle({
        amplitude: 1,
        seed: undefined,
        type: undefined,
        wiggles: undefined,
      })
    ).not.toThrow();
    expect(() => wiggle({ amplitude: 1, wiggles: 2 ** 53 - 1 })).not.toThrow();
  });

  test('options are read once, as own enumerable keys', () => {
    let reads = 0;
    const o = Object.create({ type: 'random' }) as Record<string, unknown>;
    Object.defineProperty(o, 'amplitude', {
      get: () => (reads++, 2),
      enumerable: true,
    });
    const m = map(wiggle(o as never));
    expect(reads).toBe(1);
    // The inherited type is not read: easeOut, no seed needed.
    expect(m(0.3, 0, 1)).toBeCloseTo(wiggleRef(2, 10, 'easeOut')(0.3), 12);
  });

  test('on add tracks: over a base value and over a running replace tween, the base at the ends', () => {
    const o = { x: 100, r: 5 };
    const p = createProgram();
    p.place(
      to(o, {
        x: wiggle({ amplitude: 12, wiggles: 8, type: 'easeOut' }),
        r: wiggle({ amplitude: 2, wiggles: 8, type: 'random', seed: 4 }),
        duration: 600,
      }),
      { at: 0 }
    );
    const wx = wiggleRef(12, 8, 'easeOut');
    const wr = wiggleRef(2, 8, 'random', 4);
    for (const T of [0, 37, 100, 300, 451.5, 599, 600, 700]) {
      const q = Math.min(T / 600, 1);
      const ex = q === 0 || q === 1 ? 100 : 100 + wx(q);
      const er = q === 0 || q === 1 ? 5 : 5 + wr(q);
      expect(both(p, T, o, 'x')).toBeCloseTo(ex, 9);
      expect(both(p, T, o, 'r')).toBeCloseTo(er, 9);
    }
    expect(value(p, 600, o, 'x')).toBe(100);

    // A shake over a move: the move's value plus the wiggle.
    const e = el();
    const q = createProgram();
    q.place(fromTo(e, { x: 0 }, { x: 200, duration: 1000, ease: 'linear' }), {
      at: 0,
    });
    q.place(
      to(e, {
        x: wiggle({ amplitude: 10, wiggles: 4, type: 'uniform' }),
        duration: 400,
      }),
      { at: 300 }
    );
    const wu = wiggleRef(10, 4, 'uniform');
    for (const T of [300, 350, 412.5, 500, 700, 800]) {
      const local = Math.min((T - 300) / 400, 1);
      const shake = local === 0 || local === 1 ? 0 : wu(local);
      expect(both(q, T, e, 'x')).toBeCloseTo((200 * T) / 1000 + shake, 9);
    }
  });

  test('a zero amplitude gives 0, not −0, where the shape is negative', () => {
    const m = map(wiggle({ amplitude: 0, wiggles: 2, type: 'uniform' }));
    expect(Object.is(m(0.75, 0, 1), 0)).toBe(true);
    expect(Object.is(0 * Math.sin(Math.PI * 1.5), -0)).toBe(true);
  });

  test('a per-target amplitude by wrapping the map (§5.3.5)', () => {
    const ts = [{ x: 0 }, { x: 0 }, { x: 0 }];
    const w = wiggle({ amplitude: 10, wiggles: 4, type: 'uniform' });
    const p = createProgram();
    p.place(
      to(ts, {
        x: {
          ...w,
          map: (q: number, i: number, n: number) => (1 + i) * w.map(q, i, n),
        },
        duration: 400,
      }),
      { at: 0 }
    );
    const wu = wiggleRef(10, 4, 'uniform');
    ts.forEach((o, i) => {
      expect(both(p, 50, o, 'x')).toBeCloseTo((1 + i) * wu(0.125), 9);
      expect(both(p, 400, o, 'x')).toBe(0);
    });
  });

  test("an offset on a sum, a factor about 1 on an element's scale (§5.3.5)", () => {
    // On translate, add sums: the offset itself.
    const e = el();
    const p = createProgram();
    const w = wiggle({ amplitude: 0.1, wiggles: 2, type: 'uniform' });
    p.place(
      to(e, {
        x: wiggle({ amplitude: 10, wiggles: 2, type: 'uniform' }),
        scale: {
          ...w,
          map: (q: number, i: number, n: number) => 1 + w.map(q, i, n),
        },
        duration: 100,
      }),
      { at: 0 }
    );
    for (const [T, x, s] of [
      [0, 0, 1],
      [25, 10, 1.1],
      [75, -10, 0.9],
      [100, 0, 1],
    ] as const) {
      expect(both(p, T, e, 'x')).toBeCloseTo(x, 12);
      expect(both(p, T, e, 'scaleX')).toBeCloseTo(s, 12);
      expect(both(p, T, e, 'scaleY')).toBeCloseTo(s, 12);
    }
    p.write(25);
    expect(e.style.scale).toBe('1.1 1.1');
    p.write(100);
    expect(e.style.scale).toBe('1 1');
    // Unwrapped, add multiplies the scale by the offset: 0 at both ends.
    const bare = el();
    const q = createProgram();
    q.place(to(bare, { scale: w, duration: 100 }), { at: 0 });
    q.write(100);
    expect(bare.style.scale).toBe('0 0');
  });

  test("a track's ease that misses 1 names wiggle() for an oscillation", () => {
    buildError(
      () => to({ x: 0 }, { x: 1, ease: (p: number) => Math.sin(Math.PI * p) }),
      /for an oscillation, wiggle\(\) from tempo\/motion or a value map around the end$/
    );
  });
});

describe('options: keys checked before any value is read (#1)', () => {
  test('a getter on an unknown key never runs', () => {
    const o = Object.defineProperty({ amplitude: 1 }, 'amplitud', {
      get() {
        throw new Error('amplitud getter ran');
      },
      enumerable: true,
    });
    buildError(
      () => wiggle(o as never),
      /^wiggle: unknown option "amplitud"; it takes amplitude, wiggles, type, seed$/
    );
  });

  test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read', () => {
    // Object.keys asks for each descriptor first, the copy second; the
    // second answer deletes the key as it is given.
    let asked = 0;
    const o = new Proxy(
      { amplitude: 1 },
      {
        getOwnPropertyDescriptor: (t, k) => {
          const desc = Reflect.getOwnPropertyDescriptor(t, k);
          if (k === 'amplitude' && ++asked === 2) Reflect.deleteProperty(t, k);
          return desc;
        },
      }
    );
    Object.defineProperty(Object.prototype, 'amplitude', {
      get() {
        throw new Error('inherited amplitude read');
      },
      configurable: true,
    });
    try {
      expect(() => wiggle(o)).not.toThrow();
    } finally {
      Reflect.deleteProperty(Object.prototype, 'amplitude');
    }
  });

  test('a known getter runs once', () => {
    let reads = 0;
    const o = {
      get amplitude() {
        reads++;
        return 1;
      },
    };
    wiggle(o);
    expect(reads).toBe(1);
  });
});

describe('squash', () => {
  const C = [1 / 2.75, 2 / 2.75, 2.5 / 2.75];
  const H = [1, 0.25, 0.0625];
  const P = (p: number, width: number) =>
    C.reduce(
      (s, c, j) =>
        Math.abs(p - c) < width
          ? s + H[j]! * 0.5 * (1 + Math.cos((Math.PI * (p - c)) / width))
          : s,
      0
    );

  test('scaleX and scaleY options, linear add factors; defaults width 0.04 and both axes', () => {
    const s = squash({ amount: 0.3 });
    expect(Object.keys(s)).toEqual(['scaleX', 'scaleY']);
    for (const o of Object.values(s)) {
      expect(o).toMatchObject({
        from: 0,
        to: 1,
        ease: 'linear',
        compose: 'add',
      });
    }
    for (const p of grid(1000).slice(1, -1)) {
      expect(map(s.scaleY!)(p, 0, 1)).toBeCloseTo(1 - 0.3 * P(p, 0.04), 12);
      expect(map(s.scaleX!)(p, 0, 1)).toBeCloseTo(1 + 0.3 * P(p, 0.04), 12);
    }
    expect(Object.keys(squash({ amount: 0.3, axis: 'y' }))).toEqual(['scaleY']);
    expect(Object.keys(squash({ amount: 0.3, axis: 'x' }))).toEqual(['scaleX']);
  });

  test('the pulses peak at the impacts by the fall before each, and are 1 elsewhere and at both ends', () => {
    for (const width of [0.01, 0.04, 0.25 / 2.75]) {
      const s = squash({ amount: 0.4, width });
      const y = map(s.scaleY!);
      const x = map(s.scaleX!);
      C.forEach((c, j) => {
        expect(y(c, 0, 1)).toBeCloseTo(1 - 0.4 * H[j]!, 14);
        expect(x(c, 0, 1)).toBeCloseTo(1 + 0.4 * H[j]!, 14);
      });
      expect(y(0, 0, 1)).toBe(1);
      expect(y(1, 0, 1)).toBe(1);
      expect(x(0, 0, 1)).toBe(1);
      expect(x(1, 0, 1)).toBe(1);
      expect(y(C[0]! - width, 0, 1)).toBe(1);
      expect(y(0.2, 0, 1)).toBe(1);
    }
  });

  test('amount 0 is no squash', () => {
    const s = squash({ amount: 0 });
    for (const p of grid(50)) expect(map(s.scaleY!)(p, 0, 1)).toBe(1);
  });

  test('build errors', () => {
    buildError(
      () => squash(undefined as never),
      /^squash: options must be an object/
    );
    buildError(
      () => squash({} as never),
      /amount must be a finite number, got undefined/
    );
    for (const amount of [-0.1, 1, 1.5]) {
      buildError(
        () => squash({ amount }),
        /amount must be in \[0, 1\), so scaleY stays positive/
      );
    }
    buildError(
      () => squash({ amount: NaN }),
      /amount must be a finite number, got NaN/
    );
    for (const width of [0, -0.01, 0.091, 0.25 / 2.75 + 1e-12, NaN, '0.04']) {
      buildError(
        () => squash({ amount: 0.3, width: width as never }),
        /width must be in \(0, 0\.25\/2\.75\]/
      );
    }
    buildError(
      () => squash({ amount: 0.3, axis: 'z' as never }),
      /axis must be 'both', 'x' or 'y', got "z"/
    );
    buildError(
      () => squash({ amount: 0.3, ammount: 1 } as never),
      /unknown option "ammount"; it takes amount, width, axis/
    );
  });

  test("on an element's scale, a factor on what is below, squashed where outBounce lands", () => {
    const e = el();
    const p = createProgram();
    p.place(fromTo(e, { scale: 2 }, { scale: 2, duration: 2000 }), { at: 0 });
    p.place(
      to(e, {
        y: { from: -200, to: 0, ease: 'outBounce' },
        ...squash({ amount: 0.3 }),
        duration: 1200,
      }),
      { at: 0 }
    );
    C.forEach((c, j) => {
      const T = 1200 * c;
      // outBounce is at the ground at its impacts.
      expect(both(p, T, e, 'y')).toBeCloseTo(0, 6);
      expect(both(p, T, e, 'scaleY')).toBeCloseTo(2 * (1 - 0.3 * H[j]!), 6);
      expect(both(p, T, e, 'scaleX')).toBeCloseTo(2 * (1 + 0.3 * H[j]!), 6);
    });
    expect(eases.outBounce(C[0]!)).toBeCloseTo(1, 12);
    for (const T of [0, 1200, 1500]) {
      expect(both(p, T, e, 'scaleY')).toBe(2);
      expect(both(p, T, e, 'scaleX')).toBe(2);
    }
  });

  test("on a plain object's scale, a sum: the maps less 1 (§5.3.5)", () => {
    const s = squash({ amount: 0.3 });
    const offset = (o: { map: MapFn }) => ({
      ...o,
      map: (p: number, i: number, n: number) => o.map(p, i, n) - 1,
    });
    const o = { scaleX: 1.5, scaleY: 1.5 };
    const p = createProgram();
    p.place(
      to(o, {
        scaleX: offset(s.scaleX!),
        scaleY: offset(s.scaleY!),
        duration: 1000,
      }),
      { at: 0 }
    );
    C.forEach((c, j) => {
      const T = 1000 * c;
      expect(both(p, T, o, 'scaleX')).toBeCloseTo(1.5 + 0.3 * H[j]!, 12);
      expect(both(p, T, o, 'scaleY')).toBeCloseTo(1.5 - 0.3 * H[j]!, 12);
    });
    p.write(1000);
    expect(o).toEqual({ scaleX: 1.5, scaleY: 1.5 });
    // Without it, add sums the factor: 1 more at both ends.
    const bare = { scaleX: 1.5, scaleY: 1.5 };
    const q = createProgram();
    q.place(to(bare, { ...s, duration: 1000 }), { at: 0 });
    q.write(1000);
    expect(bare).toEqual({ scaleX: 2.5, scaleY: 2.5 });
  });
});

describe('noise', () => {
  const noiseRef = (seed: number, a: number, freq: number) => (s: number) => {
    const u = s * freq;
    const k = Math.floor(u);
    const f = u - k;
    const g = (j: number) => 2 * hash(seed, j) - 1;
    return 2 * a * (g(k) * f + (g(k + 1) * (f - 1) - g(k) * f) * fade(f));
  };

  test('the map is 1D gradient noise on hash', () => {
    const m = noise({ seed: 5, amplitude: 8, frequency: 0.4 });
    expect(typeof m).toBe('function');
    const ref = noiseRef(5, 8, 0.4);
    for (let s = -20; s < 60; s += 0.173) {
      expect(m(s, 0, 1)).toBeCloseTo(ref(s), 12);
    }
  });

  test('0 at every whole s·frequency, passing through it at 2·amplitude·frequency·gₖ', () => {
    const m = noise({ seed: 5, amplitude: 8, frequency: 0.25 });
    expect(Object.is(m(0, 0, 1), 0)).toBe(true);
    for (let k = -10; k <= 10; k++) expect(m(k * 4, 0, 1)).toBe(0);
    const h = 1e-7;
    for (const k of [0, 3, 7]) {
      const slope = (m(k * 4 + h, 0, 1) - m(k * 4 - h, 0, 1)) / (2 * h);
      expect(slope).toBeCloseTo(2 * 8 * 0.25 * (2 * hash(5, k) - 1), 5);
    }
    // At a frequency whose multiples are not exact the zeros are within an ulp.
    const m4 = noise({ seed: 5, amplitude: 8, frequency: 0.4 });
    for (let k = 1; k <= 10; k++) expect(m4(k / 0.4, 0, 1)).toBeCloseTo(0, 12);
  });

  test('in ±amplitude, and near it over 5,400 units', () => {
    const m = noise({ seed: 5, amplitude: 1, frequency: 1 });
    let max = 0;
    for (let s = 0; s < 5400; s += 0.01)
      max = Math.max(max, Math.abs(m(s, 0, 1)));
    expect(max).toBeLessThanOrEqual(1);
    expect(max).toBeGreaterThan(0.9);
  });

  test('a period of 2³² lattice units, by hash taking k modulo 2³²', () => {
    const m = noise({ seed: 9, amplitude: 1, frequency: 1 });
    for (const s of [0.25, 3.5, 17.125]) {
      expect(m(s + 2 ** 32, 0, 1)).toBe(m(s, 0, 1));
      expect(m(s + 2 ** 33, 0, 1)).toBe(m(s, 0, 1));
    }
  });

  test('k is a floor of a product: a sample an hour in is the formula at k and f exactly', () => {
    const m = noise({ seed: 5, amplitude: 8, frequency: 0.5 });
    const g = (j: number) => 2 * hash(5, j) - 1;
    for (const [s, k, f] of [
      [3600.5, 1800, 0.25],
      [86400.25, 43200, 0.125],
    ] as const) {
      expect(m(s, 0, 1)).toBe(
        2 *
          8 *
          (g(k) * f +
            (g(k + 1) * (f - 1) - g(k) * f) *
              (f * f * f * (f * (f * 6 - 15) + 10)))
      );
    }
  });

  test('any finite amplitude: amplitude · (2 · bracket), the same doubles as 2 · amplitude · bracket', () => {
    const one = noise({ seed: 3, amplitude: 1, frequency: 1 });
    const max = noise({ seed: 3, amplitude: Number.MAX_VALUE, frequency: 1 });
    const eight = noise({ seed: 3, amplitude: 8, frequency: 1 });
    for (const s of grid(200).map((q) => q * 7)) {
      // one(s) is 2 · bracket exactly.
      const v = max(s, 0, 1);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBe(Number.MAX_VALUE * one(s, 0, 1));
      expect(eight(s, 0, 1)).toBe(2 * 8 * (one(s, 0, 1) / 2));
    }
    // 2 · amplitude overflowed: NaN at 0, ±Infinity at 0.25 to 0.5.
    expect(max(0, 0, 1)).toBe(0);
    expect(Math.abs(max(0.3, 0, 1))).toBeLessThanOrEqual(Number.MAX_VALUE);
    expect(2 * Number.MAX_VALUE).toBe(Infinity);
  });

  test('0 where s·frequency is 2⁵² or more, every double there whole, and where it is not finite', () => {
    const m = noise({ seed: 1, amplitude: 1, frequency: 1 });
    expect(m(2 ** 52 - 0.5, 0, 1)).not.toBe(0);
    for (const s of [2 ** 52, 2 ** 52 + 2, 2 ** 60, -(2 ** 52), 1e300]) {
      expect(Object.is(m(s, 0, 1), 0)).toBe(true);
    }
    // frequency 1e308 at s = 2: the product overflows, where hash threw.
    const f = noise({ seed: 1, amplitude: 1, frequency: 1e308 });
    expect(f(2, 0, 1)).toBe(0);
    expect(f(3.3e-308, 0, 1)).toBe(m(3.3e-308 * 1e308, 0, 1));
    expect(f(3.3e-308, 0, 1)).not.toBe(0);
    expect(m(Infinity, 0, 1)).toBe(0);
    // On a program: map(to) is checked at bind, and was the throw there.
    const o = { x: 4 };
    const p = createProgram();
    p.place(
      to(o, {
        x: { from: 0, to: 2, map: f, ease: 'linear', compose: 'add' },
        duration: 2000,
      }),
      { at: 0 }
    );
    p.write(2000);
    expect(o.x).toBe(4);
  });

  test('the half of a cell next to k + 1 is evaluated from there, so just below a lattice point keeps its slope', () => {
    // u = −5e-21: k = −1 and u − k rounds to 1, where the noise was 0 (Sol);
    // from k + 1 = 0, f − 1 = u exactly, and the noise is
    // 2·amplitude·g₀·u to within fade(5e-21), −g₀ = −0.2541478811763227.
    const m = noise({ seed: 1, amplitude: 1e20, frequency: 1e-20 });
    expect(-0.5 * 1e-20 - Math.floor(-0.5 * 1e-20)).toBe(1);
    const g0 = 2 * hash(1, 0) - 1;
    expect(m(-0.5, 0, 1)).toBeCloseTo(-g0, 16);
    expect(m(-0.5, 0, 1)).toBe(-0.2541478811763227);
    // The other side of the lattice point, from k = 0 as before.
    expect(m(0.5, 0, 1)).toBeCloseTo(g0, 16);
    // The mirrored half is the same function: against the formula from k
    // over a cell, where u − k is exact.
    const one = noise({ seed: 5, amplitude: 1, frequency: 1 });
    const g = (j: number) => 2 * hash(5, j) - 1;
    for (const f of grid(64)) {
      const u = 3 + f;
      const want = 2 * (g(3) * f + (g(4) * (f - 1) - g(3) * f) * fade(f));
      expect(Math.abs(one(u, 0, 1) - want)).toBeLessThan(4e-16);
    }
  });

  test('a zero amplitude gives 0, not −0', () => {
    const m = noise({ seed: 1, amplitude: 0, frequency: 1 });
    const neg = noise({ seed: 1, amplitude: 1, frequency: 1 });
    const s = grid(100).find((q) => neg(q, 0, 1) < 0)!;
    expect(Object.is(m(s, 0, 1), 0)).toBe(true);
  });

  test('build errors', () => {
    buildError(
      () => noise(undefined as never),
      /^noise: options must be an object/
    );
    buildError(
      () => noise({ amplitude: 1, frequency: 1 } as never),
      /seed must be a finite number, got undefined/
    );
    buildError(
      () => noise({ seed: 1, frequency: 1 } as never),
      /amplitude must be a finite number, got undefined/
    );
    buildError(
      () => noise({ seed: 1, amplitude: 1 } as never),
      /frequency must be a finite number, got undefined/
    );
    buildError(
      () => noise({ seed: NaN, amplitude: 1, frequency: 1 }),
      /seed must be a finite number, got NaN/
    );
    buildError(
      () => noise({ seed: 1, amplitude: Infinity, frequency: 1 }),
      /amplitude must be a finite number, got Infinity/
    );
    for (const frequency of [0, -0.4]) {
      buildError(
        () => noise({ seed: 1, amplitude: 1, frequency }),
        /frequency must be above 0/
      );
    }
    buildError(
      () => noise({ seed: 1, amplitude: 1, frequency: 1, octaves: 2 } as never),
      /unknown option "octaves"; it takes seed, amplitude, frequency/
    );
  });

  test("FEATURES' endless drift: an hour of seconds on an add track, from where the element is", () => {
    const e = el();
    const p = createProgram();
    p.place(fromTo(e, { x: 40 }, { x: 40, duration: 1 }), { at: 0 });
    const m = noise({ seed: 5, amplitude: 8, frequency: 0.4 });
    p.place(
      to(e, {
        x: { from: 0, to: 3600, map: m, ease: 'linear', compose: 'add' },
        duration: 3_600_000,
      }),
      { at: 0 }
    );
    expect(both(p, 0, e, 'x')).toBe(40);
    for (const T of [1, 999, 1_234_567, 3_599_999]) {
      expect(both(p, T, e, 'x')).toBeCloseTo(40 + m(T / 1000, 0, 1), 9);
    }
  });
});

describe('physics', () => {
  /** The textbook form, which cancels at small drags. */
  const naive = (v0: number, a: number, k: number, t: number) =>
    k === 0
      ? v0 * t + (a * t * t) / 2
      : (a / k) * t + ((v0 - a / k) * (1 - Math.exp(-k * t))) / k;

  test('x and y options: a parameter in seconds over duration ms, linear, add', () => {
    const o = physics({
      velocity: 400,
      angle: -90,
      gravity: 900,
      duration: 1500,
    });
    expect(Object.keys(o)).toEqual(['x', 'y']);
    for (const v of [o.x, o.y]) {
      expect(Object.keys(v).sort()).toEqual(
        ['compose', 'duration', 'ease', 'from', 'map', 'to'].sort()
      );
      expect(v).toMatchObject({
        from: 0,
        to: 1.5,
        duration: 1500,
        ease: 'linear',
        compose: 'add',
      });
    }
  });

  test('without drag: v₀·t + a·t²/2, exactly 0 off the axes of a launch at 90° multiples', () => {
    const o = physics({
      velocity: 400,
      angle: -90,
      gravity: 900,
      duration: 1500,
    });
    for (const t of [0, 0.1, 0.5, 1, 1.5]) {
      expect(map(o.x)(t, 0, 1)).toBe(0);
      expect(map(o.y)(t, 0, 1)).toBeCloseTo(-400 * t + 450 * t * t, 10);
    }
    expect(map(o.y)(1, 0, 1)).toBe(50);
    for (const [angle, ex, ey] of [
      [0, 1, 0],
      [90, 0, 1],
      [180, -1, 0],
      [270, 0, -1],
      [450, 0, 1],
      [-270, 0, 1],
      [720, 1, 0],
    ] as const) {
      const q = physics({ velocity: 10, angle, duration: 1000 });
      expect(map(q.x)(1, 0, 1)).toBe(10 * ex + 0);
      expect(map(q.y)(1, 0, 1)).toBe(10 * ey + 0);
    }
  });

  test('angles in degrees, 90 down the screen; acceleration at its angle adds to gravity', () => {
    const o = physics({
      velocity: 100,
      angle: 30,
      gravity: 50,
      acceleration: 20,
      accelerationAngle: 135,
      duration: 2000,
    });
    const r = Math.PI / 180;
    const ax = 20 * Math.cos(135 * r);
    const ay = 50 + 20 * Math.sin(135 * r);
    for (const t of [0.3, 1, 2]) {
      expect(map(o.x)(t, 0, 1)).toBeCloseTo(
        100 * Math.cos(30 * r) * t + (ax * t * t) / 2,
        9
      );
      expect(map(o.y)(t, 0, 1)).toBeCloseTo(
        100 * Math.sin(30 * r) * t + (ay * t * t) / 2,
        9
      );
    }
  });

  test('with drag: the closed form, (a/k)·t + (v₀ − a/k)·(1 − e^(−kt))/k', () => {
    for (const k of [0.05, 0.5, 1.5, 4, 30]) {
      const o = physics({
        velocity: 600,
        angle: -60,
        gravity: 900,
        drag: k,
        duration: 3000,
      });
      const r = Math.PI / 180;
      for (const t of [0.01, 0.2, 1, 2.5, 3]) {
        const ex = naive(600 * Math.cos(-60 * r), 0, k, t);
        const ey = naive(600 * Math.sin(-60 * r), 900, k, t);
        expect(Math.abs(map(o.x)(t, 0, 1) - ex)).toBeLessThan(
          1e-9 * Math.max(1, Math.abs(ex))
        );
        expect(Math.abs(map(o.y)(t, 0, 1) - ey)).toBeLessThan(
          1e-9 * Math.max(1, Math.abs(ey))
        );
      }
    }
  });

  /** What `w·c` loses in rounding, `w·c − fl(w·c)`, exactly (Dekker). */
  const exactLow = (w: number, c: number): number => {
    const split = (x: number) => {
      const s = 134217729 * x;
      const h = s - (s - x);
      return [h, x - h] as const;
    };
    const [wh, wl] = split(w);
    const [ch, cl] = split(c);
    const hi = w * c;
    return wh * ch - hi + wh * cl + wl * ch + wl * cl;
  };

  /** |x − want| within `ulps` of 2⁻⁵³·|want|. */
  const near = (x: number, want: number, ulps: number) =>
    expect(Math.abs(x - want)).toBeLessThanOrEqual(
      ulps * 2 ** -53 * Math.abs(want)
    );

  test('at tiny drags it is the drag-0 value, where the textbook form cancels', () => {
    // R2-F's case: 1,612.5 at drag 0.
    const at = (k: number) =>
      map(
        physics({
          velocity: 0,
          angle: 90,
          gravity: 900,
          drag: k,
          duration: 2000,
        }).y
      )(Math.sqrt(1612.5 / 450), 0, 1);
    const drag0 = at(0);
    expect(drag0).toBeCloseTo(1612.5, 9);
    // Down to the smallest double: the range has no lower bound.
    for (const k of [1e-13, 1e-15, 1e-17, 0.1 + 0.2 - 0.3, Number.MIN_VALUE]) {
      expect(Math.abs(at(k) - drag0)).toBeLessThan(1e-9);
    }
    // The textbook form is far off there.
    expect(
      Math.abs(naive(0, 900, 1e-17, Math.sqrt(1612.5 / 450)) - 1612.5)
    ).toBeGreaterThan(100);
    // And at P9's 450: 448, 512 and 0 in the textbook form.
    for (const k of [1e-13, 1e-15, 1e-17]) {
      const y = map(physics({ gravity: 900, drag: k, duration: 1000 }).y)(
        1,
        0,
        1
      );
      expect(y).toBeCloseTo(450, 9);
    }
  });

  test('φ₂ against its series to many terms, across the switch at z = ½', () => {
    // x = a·t²·φ₂(k·t) with v₀ = 0, a = 1 and t = 1, so x = φ₂(k).
    const series = (z: number) => {
      let sum = 0;
      let term = 0.5; // (−z)^n/(n + 2)!
      for (let n = 0; n < 60; n++) {
        sum += term;
        term *= -z / (n + 3);
      }
      return sum;
    };
    // The closed form cancels below ½, by about 2e-16/z: 1.4e-14 at
    // z = 0.01, 5e-15 at 0.04. The series' 15 terms are too few past
    // about 1: 3e-15 off at 1. So a switch past 0.99 fails, and with the
    // table below, one at 0.23 or below.
    const phi2 = (z: number) =>
      map(physics({ acceleration: 1, drag: z, duration: 1000 }).x)(1, 0, 1);
    for (const z of [
      0, 1e-100, 1e-17, 1e-10, 1e-4, 0.005, 0.009999999, 0.01, 0.0100001,
      0.0100003392, 0.0104, 0.02, 0.05, 0.1, 0.3, 0.4999999999, 0.5,
      0.5000000001, 0.7, 0.99, 1, 3, 10,
    ]) {
      expect(Math.abs(phi2(z) - series(z))).toBeLessThan(
        1e-15 * Math.max(1, Math.abs(series(z)))
      );
    }
    // Closer, against φ₂ to 60 digits (Python's decimal): within 3e-16.
    // The closed form is 2e-15 off near 0.1, 9e-16 near 0.2 and 4e-16 near
    // 0.3, so a switch at 0.23 or below fails here (at 0.25 it passes).
    for (const [z, want] of [
      [1e-10, 0.4999999999833333319543272],
      [0.0001, 0.4999833337499916541268874],
      [0.005, 0.499167707292534124086103],
      [0.01, 0.4983374916805357601745641],
      [0.0100003392, 0.4983374354290276975198992], // Astra's: 1.42e-14 off
      [0.0104, 0.4982711639756906008003057],
      [0.02, 0.4966832668882555368305987],
      [0.05, 0.491769800285603631007092],
      [0.1, 0.4837418035959573092696928],
      [0.13, 0.4790195810983031710073021],
      [0.17, 0.4728310240963211619202866],
      [0.2, 0.4682688269495464683522812],
      [0.23, 0.4637732042218148942325229],
      [0.3, 0.4535357853524207283335556],
      [0.4999999999, 0.4261226388635950268479746],
      [0.5, 0.4261226388505336970524695],
      [0.5000000001, 0.4261226388374723672569644],
      [0.7, 0.4011944975334887919515836],
      [0.99, 0.3689181624548981686118054],
      [1, 0.3678794411714423340242774],
      [3, 0.2277541187075404482964558],
      [10, 0.09000045399929762490742746],
    ] as const) {
      expect(Math.abs(phi2(z) - want)).toBeLessThan(3e-16 * Math.max(1, want));
    }
    // φ₁ the same way: x = v₀·t·φ₁(k·t) with v₀ = 1, t = 1.
    const s1 = (z: number) => {
      let sum = 0;
      let term = 1;
      for (let n = 0; n < 60; n++) {
        sum += term;
        term *= -z / (n + 2);
      }
      return sum;
    };
    for (const z of [0, 1e-17, 1e-4, 0.01, 0.5, 0.999, 1, 1.001, 3]) {
      const x = map(physics({ velocity: 1, drag: z, duration: 1000 }).x)(
        1,
        0,
        1
      );
      expect(Math.abs(x - s1(z))).toBeLessThan(1e-15);
    }
  });

  test('O(1) at any t: one call per function per sample, and the asymptote at huge t', () => {
    let calls = 0;
    const o = physics({
      velocity: () => (calls++, 400),
      angle: -90,
      gravity: 900,
      drag: 0.5,
      duration: 3.6e9,
    });
    for (const t of [1, 3.6e6]) {
      calls = 0;
      map(o.y)(t, 0, 1);
      map(o.x)(t, 0, 1);
      expect(calls).toBe(1);
    }
    // a/k·t + (v₀ − a/k)/k once e^(−kt) is gone.
    const t = 3.6e6;
    expect(map(o.y)(t, 0, 1)).toBeCloseTo(1800 * t + (-400 - 1800) / 0.5, 3);
    // Where t² overflows, the drag keeps it finite.
    const big = physics({ gravity: 10, drag: 2, duration: 1000 });
    expect(map(big.y)(1e200, 0, 1)).toBeCloseTo(5e200, -190);
    expect(Number.isFinite(map(big.y)(1e300, 0, 1))).toBe(true);
  });

  test('the supported range at its edges: nothing on the way overflows, at t or −t', () => {
    const at = (o: Parameters<typeof physics>[0], t: number) => {
      const ph = physics(o);
      return [map(ph.x)(t, 0, 1), map(ph.y)(t, 0, 1)];
    };
    // k·t far past 1: v·(1 − e^(−kt))/k = v/k, and a·t/k − a/k².
    expect(at({ velocity: 1e100, drag: 1e100, duration: 2000 }, 2)).toEqual([
      1, 0,
    ]);
    expect(at({ gravity: 1e100, drag: 1e100, duration: 2000 }, 2)).toEqual([
      0, 2,
    ]);
    expect(
      at(
        {
          gravity: 1e100,
          acceleration: -1e100,
          accelerationAngle: -90,
          drag: 1e100,
          duration: 2000,
        },
        2
      )
    ).toEqual([0, 4]);
    // The largest t without drag: v·t and a·t²/2 at 1e110 and 5e119.
    const T = 1e10;
    expect(at({ velocity: -1e100, gravity: 1e100, duration: 1e13 }, T)).toEqual(
      [-1e110, 5e119]
    );
    expect(
      at({ velocity: -1e100, angle: 90, gravity: 1e100, duration: 1e13 }, T)
    ).toEqual([0, -1e110 + 5e119]);
    expect(at({ acceleration: 1e100, duration: 1e13 }, T)[0]).toBe(5e119);
    // No lower bound: the smallest double, MIN_VALUE·1e10 exact (a
    // multiple of 2⁻¹⁰⁷⁴) and then 5e9 times it, normal again.
    expect(at({ acceleration: Number.MIN_VALUE, duration: 1e13 }, T)[0]).toBe(
      5e19 * Number.MIN_VALUE
    );
    // Before launch the same arithmetic at −t, negated: 1e110 and −5e119
    // without drag, 1 and −1e10 at drag 1e100.
    expect(
      at({ velocity: -1e100, gravity: 1e100, duration: 1e13 }, -T)
    ).toEqual([1e110, -5e119]);
    expect(
      at({ velocity: -1e100, gravity: 1e100, drag: 1e100, duration: 1e13 }, -T)
    ).toEqual([1, -1e10]);
    // Through a program: placed (the bind checks map(to)) and written.
    const t = { x: 5, y: 7 };
    const p = createProgram();
    p.place(
      to(t, {
        ...physics({ velocity: 1e100, gravity: -1e100, duration: 1e13 }),
      }),
      { at: 0 }
    );
    p.write(1e13);
    expect(t).toEqual({ x: 5 + 1e110, y: 7 + -1e100 * T * (T * 0.5) });
  });

  // Before launch, at a t below 0 from an ease that dips (inBack, an
  // elastic ease), the motion is the one after launch mirrored through the
  // launch point (§5.3.5): −displacement(−t) on each axis, so −t > 0 takes
  // the forward arithmetic. Run backwards, the dragged form grows as
  // e^(−kt) and amplified any last bit of a coefficient (rounds 2 to 5).

  test('before launch the motion is mirrored through the launch point: map(−t) is −map(t)', () => {
    // Exactly, on and off the axes, with gravity and an acceleration at its
    // own angle, at every drag.
    const ts = [Number.MIN_VALUE, 1e-9, 0.01, 0.5, 1.05237, 3, 1000, 1e10];
    for (const o of [
      { velocity: 400, angle: -90, gravity: 900 },
      { velocity: 100, angle: 30, acceleration: 20, accelerationAngle: 135 },
      { velocity: 1e100, angle: 17, gravity: -1e100, acceleration: 3 },
      { velocity: 100, acceleration: 4000 },
      { velocity: 520, angle: -73.4, gravity: 980, accelerationAngle: 4.837 },
      { gravity: 980 },
    ]) {
      for (const drag of [0, 1e-17, 0.05, 1.5, 40, 1e100]) {
        const ph = physics({ ...o, drag, duration: 1000 });
        for (const axis of ['x', 'y'] as const) {
          const m = map(ph[axis]);
          for (const t of ts) {
            expect(Object.is(m(-t, 0, 1), -m(t, 0, 1) + 0)).toBe(true);
          }
        }
      }
    }
    // Per target too: each target's own launch, mirrored.
    const each = physics({
      velocity: (i) => 400 + 100 * i,
      angle: (i) => -90 + 7 * i,
      gravity: 900,
      drag: 1.5,
      duration: 1500,
    });
    for (const i of [0, 1, 2]) {
      expect(map(each.x)(-0.12, i, 3)).toBe(-map(each.x)(0.12, i, 3) + 0);
      expect(map(each.y)(-0.12, i, 3)).toBe(-map(each.y)(0.12, i, 3) + 0);
    }
    // At drag 0 the dip is v₀·t − a·t²/2, not the parabola continued
    // backwards: the same doubles as the forward form at −t, negated.
    const free = map(
      physics({ velocity: 400, angle: -90, gravity: 900, duration: 1500 }).y
    );
    for (const t of [-0.01, -0.13, -1]) {
      expect(free(t, 0, 1)).toBe(-(-400 * -t + 900 * -t * (-t * 0.5)));
    }
    // Through the writer: the spark's launch on inBack over 1.5 s from
    // (50, 20), 450 ms in, where inBack(0.3) = −0.0802 and t = −0.120299 s:
    // 37.890222 px below the launch point (y down), as the motion is
    // 37.89 px above it at +0.120299 s.
    const up = physics({
      velocity: 400,
      angle: -90,
      gravity: 900,
      drag: 1.5,
      duration: 1500,
    });
    const o = { x: 50, y: 20 };
    const p = createProgram();
    p.place(
      to(o, { x: { ...up.x, ease: 'inBack' }, y: { ...up.y, ease: 'inBack' } }),
      { at: 0 }
    );
    p.write(450);
    const t = eases.inBack(0.3) * 1.5;
    expect(t).toBeCloseTo(-0.120299, 6);
    expect(o.x).toBe(50);
    expect(o.y).toBeCloseTo(20 - map(up.y)(-t, 0, 1), 6);
    expect(o.y).toBeCloseTo(57.890222, 6);
  });

  test('a drop from rest rises first before launch: the anticipation points against travel', () => {
    // Gravity 980 on inBack over 1 s from y = 100: up the screen by up to
    // 4.9 px (at t = −0.1 s, 420 ms in), then down through 100 to 590.
    const ph = physics({ gravity: 980, duration: 1000 });
    const o = { y: 100 };
    const p = createProgram();
    p.place(to(o, { y: { ...ph.y, ease: 'inBack' } }), { at: 0 });
    let least = Infinity;
    for (let T = 10; T < 1000; T += 10) {
      p.write(T);
      if (eases.inBack(T / 1000) < 0) {
        expect(o.y).toBeLessThan(100);
        least = Math.min(least, o.y);
      }
    }
    expect(least).toBeCloseTo(100 - 4.900397, 6);
    p.write(1000);
    expect(o.y).toBe(590);
  });

  test('continuous in value and velocity at launch; the acceleration flips from k·v₀ − a to a − k·v₀', () => {
    // v₀ = 300, a = −200, k = 2 along x.
    const f = map(
      physics({ velocity: 300, acceleration: -200, drag: 2, duration: 1000 }).x
    );
    expect(Object.is(f(0, 0, 1), 0)).toBe(true);
    expect(Object.is(f(-0, 0, 1), 0)).toBe(true);
    // The switch is at 0 itself: the doubles either side, one form each.
    expect(f(Number.MIN_VALUE, 0, 1)).toBe(300 * Number.MIN_VALUE);
    expect(f(-Number.MIN_VALUE, 0, 1)).toBe(-300 * Number.MIN_VALUE);
    const h = 1e-6;
    expect((f(h, 0, 1) - f(0, 0, 1)) / h).toBeCloseTo(300, 3);
    expect((f(0, 0, 1) - f(-h, 0, 1)) / h).toBeCloseTo(300, 3);
    // Second differences: a − k·v₀ = −800 after, and its negation, 800,
    // before, an inflection, not a corner.
    const g = 1e-4;
    const before = (f(0, 0, 1) - 2 * f(-g, 0, 1) + f(-2 * g, 0, 1)) / g ** 2;
    const after = (f(2 * g, 0, 1) - 2 * f(g, 0, 1) + f(0, 0, 1)) / g ** 2;
    expect(Math.abs(after - -800)).toBeLessThan(0.5);
    expect(before).toBe(-after);
  });

  test("round 5's cases are finite and the mirrored value", () => {
    const r = Math.PI / 180;
    // Written on an ease reaching −1 at half the duration, as Astra wrote
    // them, so the parameter there is t.
    const write = (
      o: Omit<Parameters<typeof physics>[0], 'duration'>,
      axis: 'x' | 'y',
      t: number
    ) => {
      const ph = physics({ ...o, duration: 1000 * -t });
      const m = map(ph[axis]);
      const obj = { [axis]: 0 };
      const p = createProgram();
      p.place(
        to(obj, {
          [axis]: { ...ph[axis], ease: (q: number) => q - 6 * q * (1 - q) },
        }),
        { at: 0 }
      );
      p.write(-500 * t);
      const y = m(t, 0, 1);
      expect(Number.isFinite(y)).toBe(true);
      expect(y).toBe(-m(-t, 0, 1) + 0);
      expect(obj[axis]).toBeCloseTo(y, 6);
      return y;
    };
    // A balanced launch along 23.1° with v·k exact: the dragged form gave
    // 5,125,839 px at t = −32, its low part rounded before the division;
    // mirrored, it is the launch velocity times t, −16.06 px.
    const v = 42913943 / 2 ** 25;
    const k = 188653513 / 2 ** 26;
    const s23 = Math.sin(23.1 * r);
    const y1 = write(
      {
        velocity: v,
        drag: k,
        acceleration: v * k,
        angle: 23.1,
        accelerationAngle: 23.1,
      },
      'y',
      -32
    );
    near(y1, v * s23 * -32, 8);
    // Gravity balancing a component that lost 3.9e-34 in its sum (−4.5e30):
    // the forward closed form at 30 s, e^(−150) gone, negated.
    const s2 = Math.sin(2 * r);
    const g2 = 2 ** -55 * s2;
    const a2 = g2 + 0.5 * s2;
    const y2 = write(
      {
        velocity: 0.1,
        drag: 5,
        acceleration: 0.5,
        angle: 2,
        accelerationAngle: 2,
        gravity: g2,
      },
      'y',
      -30
    );
    near(y2, -((a2 / 5) * 30 + (0.1 * s2 - a2 / 5) / 5), 8);
    // Projections at 1e-192°, whose low parts were lost before the scaling
    // (800 million px where about 0 is right): balanced, v₀·t.
    const s192 = Math.sin(1e-192 * r);
    const y3 = write(
      {
        velocity: 1e-100,
        drag: 8,
        acceleration: 8e-100,
        angle: 1e-192,
        accelerationAngle: 1e-192,
      },
      'y',
      -96
    );
    near(y3, 1e-100 * s192 * -96, 8);
    // An acceleration of 1e-100 at 1e-222°: its y, 1.7e-324, rounds to 0,
    // so y is 0, below 1e-300 (the dragged form gave 0 where 2,021,546 px
    // was its value).
    const y4 = write(
      { acceleration: 1e-100, accelerationAngle: 1e-222, drag: 1 },
      'y',
      -760
    );
    expect(Math.abs(y4)).toBeLessThan(1e-300);
    // Mirrored 45° launches (sin(π/4) for one component, cos(π/4) for the
    // other): x balanced, −v₀·cos 45°; y the forward −95·sin 45° negated.
    const c45 = Math.cos(45 * r);
    const s45 = Math.sin(45 * r);
    const mirrored = {
      velocity: 100,
      drag: 40,
      acceleration: 4000,
      angle: 45,
      accelerationAngle: -45,
    };
    near(write(mirrored, 'x', -1), -100 * c45, 8);
    near(write(mirrored, 'y', -1), 95 * s45, 8);
    // The balanced launch: velocity 100, acceleration 4000, drag 40 moves
    // at 100 px/s from launch, and halfway through a 12 s inBack tween
    // from 200 (t = −1.05237 s) writes 94.763, 100·t, as round 4's grouped
    // form did; both at 30° from (200, 200), round 4's (108.862085,
    // 147.3815).
    const t = eases.inBack(0.5) * 12;
    expect(t).toBeCloseTo(-1.05237, 6);
    const written = (o: Omit<Parameters<typeof physics>[0], 'duration'>) => {
      const ph = physics({ ...o, duration: 12000 });
      const b = { x: 200, y: 200 };
      const p = createProgram();
      p.place(
        to(b, {
          x: { ...ph.x, ease: 'inBack' },
          y: { ...ph.y, ease: 'inBack' },
        }),
        { at: 0 }
      );
      p.write(6000);
      return b;
    };
    const axis = written({ velocity: 100, acceleration: 4000, drag: 40 });
    expect(axis.x).toBeCloseTo(94.763, 6);
    expect(axis.y).toBe(200);
    const at30 = written({
      velocity: 100,
      angle: 30,
      acceleration: 4000,
      accelerationAngle: 30,
      drag: 40,
    });
    expect(at30.x).toBeCloseTo(108.862085, 6);
    expect(at30.y).toBeCloseTo(147.3815, 6);
  });

  test("before launch an engine's last bit is what it is after launch: the same, mirrored (FEATURES §2)", () => {
    // Chrome 115's sin(4.837°) is 0.08432133285043186, Chromium 158's (and
    // Node's) the double above (Sol). frames(f) gives f's value with each:
    // with the engine's own sine and with the other one in its place.
    const arg = (4.837 * Math.PI) / 180;
    const S115 = 0.08432133285043186;
    const S158 = 0.08432133285043188;
    const own = Math.sin(arg);
    expect([S115, S158]).toContain(own);
    const frames = (f: () => number): { 115: number; 158: number } => {
      const mine = f();
      const sin = Math.sin;
      const other = own === S115 ? S158 : S115;
      const spy = vi
        .spyOn(Math, 'sin')
        .mockImplementation((x) => (x === arg ? other : sin(x)));
      let theirs: number;
      try {
        theirs = f();
      } finally {
        spy.mockRestore();
      }
      return own === S115
        ? { 115: mine, 158: theirs }
        : { 115: theirs, 158: mine };
    };
    const y = (o: Omit<Parameters<typeof physics>[0], 'duration'>, t: number) =>
      map(physics({ ...o, duration: 1e12 }).y)(t, 0, 1);
    // Gravity −0.08432133285043186 against acceleration 1 at 4.837°: y's
    // acceleration is 0 in 115, whose sine cancels gravity exactly, and
    // 2⁻⁵⁶ in 158. Scaled by 2⁶⁰ (Astra), it is 16 px/s², 8 px at 1 s
    // without drag: the engines differ by 8 px after launch, and by the
    // same mirrored before it.
    const big = {
      gravity: -0.08432133285043186 * 2 ** 60,
      acceleration: 2 ** 60,
      accelerationAngle: 4.837,
    };
    expect(frames(() => y(big, 1))).toEqual({ 115: 0, 158: 8 });
    expect(frames(() => y(big, -1))).toEqual({ 115: 0, 158: -8 });
    // Written halfway through a 12 s inBack tween from 7: 7 and −1.859861.
    const written = frames(() => {
      const ph = physics({ ...big, duration: 12000 });
      const o = { y: 7 };
      const p = createProgram();
      p.place(to(o, { y: { ...ph.y, ease: 'inBack' } }), { at: 0 });
      p.write(6000);
      return o.y;
    });
    expect(written[115]).toBe(7);
    expect(written[158]).toBeCloseTo(7 - 8.859861, 6);
    // Unscaled, 2⁻⁵⁶ shows at 2³⁰ s without drag, 8 px either way; with
    // drag 50 the motion's terminal speed keeps it below 3e-10 px.
    const sol = { ...big, gravity: -0.08432133285043186, acceleration: 1 };
    expect(frames(() => y(sol, 2 ** 30))).toEqual({ 115: 0, 158: 8 });
    expect(frames(() => y(sol, -(2 ** 30)))).toEqual({ 115: 0, 158: -8 });
    for (const drag of [50, 800]) {
      const at = frames(() => y({ ...sol, drag }, -1));
      expect(at[115]).toBe(0);
      expect(Math.abs(at[158])).toBeLessThan(1e-18);
    }
    expect(
      Math.abs(frames(() => y({ ...sol, drag: 50 }, -(2 ** 30)))[158])
    ).toBeLessThan(3e-10);
    // Sol's: acceleration 2⁵⁷ against gravity −12151984742546832 with drag
    // 50, y's acceleration 0 or 2: ±0.0392 px either side of launch in 158.
    const sol57 = {
      gravity: -12151984742546832,
      acceleration: 2 ** 57,
      accelerationAngle: 4.837,
      drag: 50,
    };
    expect(frames(() => y(sol57, 1))).toEqual({ 115: 0, 158: 0.0392 });
    expect(frames(() => y(sol57, -1))).toEqual({ 115: 0, 158: -0.0392 });
    // A launch along 4.837° against gravity (Astra): only the velocity
    // takes the sine, so the engines agree at 6 decimals, −4.216067 at −50
    // (the dragged form gave −4.216 and −71,956.46).
    const astra = {
      velocity: 1,
      angle: 4.837,
      gravity: 0.08432133285043186,
      drag: 1,
    };
    const a50 = frames(() => y(astra, -50));
    expect(a50[115]).toBeCloseTo(-4.216067, 6);
    expect(a50[158]).toBeCloseTo(-4.216067, 6);
  });

  test('a large drag, or a t far before launch, gives a value, not ±Infinity', () => {
    const at = (o: Parameters<typeof physics>[0], t: number) => {
      const ph = physics(o);
      return [map(ph.x)(t, 0, 1), map(ph.y)(t, 0, 1)];
    };
    // Each was ±Infinity, or 0 · e^4001 = NaN, by the dragged form run
    // backwards; mirrored, a velocity's dip approaches −v₀/k.
    expect(at({ velocity: 1e10, drag: 710, duration: 1000 }, -1)).toEqual([
      -(1e10 / 710),
      0,
    ]);
    expect(at({ velocity: -1, drag: 1e100, duration: 1000 }, -1)).toEqual([
      1e-100, 0,
    ]);
    expect(at({ drag: 4001, duration: 1000 }, -1)).toEqual([0, 0]);
    expect(
      at({ acceleration: 50000, drag: 50000, duration: 1000 }, -1)
    ).toEqual([-0.99998, 0]);
    expect(at({ velocity: 1, drag: 0.7, duration: 1000 }, -900)).toEqual([
      -(1 / 0.7),
      0,
    ]);
    // Written, on an ease reaching −4999.5 s: x adds 0 and y adds −100,
    // −v₀/k, where the dragged form's −Infinity left y's track out.
    const o = { x: 5, y: 7 };
    const p = createProgram();
    const ph = physics({ velocity: 100, angle: 90, drag: 1, duration: 1000 });
    const ease = (q: number) => q - 20000 * q * (1 - q);
    p.place(to(o, { x: { ...ph.x, ease }, y: { ...ph.y, ease } }), {
      at: 0,
    });
    expect(value(p, 500, o, 'x')).toBe(5);
    expect(value(p, 500, o, 'y')).toBe(7 - 100);
  });

  test('an angle is reduced around the nearest multiple of 90° before radians', () => {
    // 359.99999999999994° is 5.684e-14° below 360°: y at 1 s is
    // 1e18·sin(−5.684e-14°) = −992.1048172113441847 px (decimal), where
    // 359.99999999999994·π/180 carries 2π's rounding and gave −1133.11.
    const y = (angle: number) =>
      map(physics({ velocity: 1e18, angle, duration: 1000 }).y)(1, 0, 1);
    near(y(359.99999999999994), -992.10481721134418474, 2);
    expect(359.99999999999994 - 360).toBe(-(2 ** -44));
    expect(y(-(2 ** -44))).toBe(y(359.99999999999994));
    // Near 90°: the next double above it, 90 + 1.42e-14, gives
    // x = −1e18·sin(1.42e-14°) and y = 1e18·cos(…).
    const ph = physics({
      velocity: 1e18,
      angle: 90 + 2 ** -46,
      duration: 1000,
    });
    expect(90 + 2 ** -46).toBe(90.00000000000001);
    near(map(ph.x)(1, 0, 1), -248.02620430283604619, 2);
    expect(map(ph.y)(1, 0, 1)).toBe(1e18);
  });

  test('a zero result is 0, not −0', () => {
    // v·cos 180° and acceleration·cos 180° are −0 when both are 0.
    const o = physics({ angle: 180, accelerationAngle: 180, duration: 1000 });
    expect(Object.is(map(o.x)(0.5, 0, 1), 0)).toBe(true);
  });

  test('velocity, angle and the accelerations as functions of the index and count, per target', () => {
    const seen: [number, number][] = [];
    const ts = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ];
    const p = createProgram();
    p.place(
      to(ts, {
        ...physics({
          velocity: (i, n) => (seen.push([i, n]), 100 + i * 10),
          angle: (i) => i * 90,
          gravity: (i) => i * 100,
          acceleration: (i) => i,
          accelerationAngle: () => 180,
          duration: 1000,
        }),
      }),
      { at: 0 }
    );
    expect(new Set(seen.map(String))).toEqual(new Set(['0,3', '1,3', '2,3']));
    const t = 0.5;
    const exp = [
      [100 * t, 0],
      [-(1 * t * t) / 2, 110 * t + (100 * t * t) / 2],
      [-120 * t - (2 * t * t) / 2, (200 * t * t) / 2],
    ];
    ts.forEach((o, i) => {
      expect(both(p, 500, o, 'x')).toBeCloseTo(exp[i]![0]!, 9);
      expect(both(p, 500, o, 'y')).toBeCloseTo(exp[i]![1]!, 9);
    });
  });

  test('a function that throws or gives no finite number for some index is a bind error there', () => {
    const ts = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ];
    bindError(
      () =>
        createProgram().place(
          to(ts, {
            ...physics({
              velocity: (i) => {
                if (i === 2) throw new Error('no third');
                return 1;
              },
              duration: 1000,
            }),
          }),
          { at: 0 }
        ),
      /^object x: the value map threw at its from 0: no third$/
    );
    bindError(
      () =>
        createProgram().place(
          to(ts, {
            ...physics({
              angle: (i) => (i === 1 ? NaN : 0),
              velocity: 5,
              duration: 1000,
            }),
          }),
          { at: 0 }
        ),
      /^object x: the value map threw at its from 0: physics: angle\(1, 3\) gave NaN, not a finite number$/
    );
    // Not a number at all: the result is named, as shownValue shows it.
    bindError(
      () =>
        createProgram().place(
          to(ts, {
            ...physics({ velocity: (() => '400') as never, duration: 1000 }),
          }),
          { at: 0 }
        ),
      /^object x: the value map threw at its from 0: physics: velocity\(0, 3\) gave "400", not a finite number$/
    );
    // Outside the supported range: a velocity or an acceleration beyond
    // ±1e100 for some index; an angle may be any finite number.
    for (const k of ['velocity', 'gravity', 'acceleration']) {
      for (const [v, shown] of [
        [-1.0000000000000002e100, '-1\\.0000000000000002e\\+100'],
        [2e100, '2e\\+100'],
      ] as const) {
        bindError(
          () =>
            createProgram().place(
              to(ts, {
                ...physics({
                  [k]: (i: number) => (i === 1 ? v : 1),
                  duration: 1000,
                }),
              }),
              { at: 0 }
            ),
          new RegExp(
            `^object x: the value map threw at its from 0: physics: ${k}\\(1, 3\\) gave ${shown}, outside ±1e100, the supported range$`
          )
        );
      }
    }
    createProgram().place(
      to(ts, {
        ...physics({
          velocity: () => -1e100,
          gravity: () => 1e100,
          acceleration: () => -Number.MIN_VALUE,
          angle: () => 1e300,
          accelerationAngle: () => 1e-300,
          duration: 1000,
        }),
      }),
      { at: 0 }
    );
  });

  test("the axes' shared sample is keyed by the index and the count too", () => {
    // One physics() on a one-target and a two-target tween: v = 100·n.
    for (const order of ['one first', 'two first']) {
      const a = { x: 0, y: 0 };
      const b = { x: 0, y: 0 };
      const c = { x: 0, y: 0 };
      const ph = physics({ velocity: (_i, n) => 100 * n, duration: 1000 });
      const p = createProgram();
      const one = () => p.place(to([a], { ...ph }), { at: 0 });
      const two = () => p.place(to([b, c], { ...ph }), { at: 0 });
      if (order === 'one first') {
        one();
        two();
      } else {
        two();
        one();
      }
      p.write(500);
      expect([a.x, b.x, c.x]).toEqual([50, 100, 100]);
    }
  });

  test('a function failing between the ends leaves the track out with a warning, as any failing map', () => {
    const o = { x: 3, y: 4 };
    const p = createProgram();
    p.place(
      to(o, {
        ...physics({
          velocity: 10,
          gravity: (i) => i,
          angle: 0,
          duration: 1000,
        }),
      }),
      { at: 0 }
    );
    expect(both(p, 500, o, 'x')).toBeCloseTo(8, 9);
    // Pure functions only; this one is not, to reach the sample path.
    let fail = false;
    const q = createProgram();
    q.place(
      to(o, {
        ...physics({ velocity: () => (fail ? NaN : 10), duration: 1000 }),
      }),
      { at: 0 }
    );
    fail = true;
    // Left out: the plain object shows its baseline, 3.
    expect(value(q, 500, o, 'x')).toBe('baseline');
    // The same for a result past the supported range.
    let big = false;
    const r = createProgram();
    r.place(
      to(o, {
        ...physics({ velocity: () => (big ? 2e100 : 10), duration: 1000 }),
      }),
      { at: 0 }
    );
    expect(value(r, 500, o, 'x')).toBe(8);
    big = true;
    expect(value(r, 600, o, 'x')).toBe('baseline');
    // There is no lower bound: a tiny result is a value.
    let small = false;
    const u = createProgram();
    u.place(
      to(o, {
        ...physics({ velocity: () => (small ? 1e-101 : 10), duration: 1000 }),
      }),
      { at: 0 }
    );
    expect(value(u, 500, o, 'x')).toBe(8);
    small = true;
    expect(value(u, 600, o, 'x')).toBe(3 + 1e-101 * 0.6);
  });

  test('added to where the particle is', () => {
    const e = el();
    const p = createProgram();
    p.place(fromTo(e, { x: 50, y: 20 }, { x: 50, y: 20, duration: 1 }), {
      at: 0,
    });
    p.place(
      to(e, {
        ...physics({
          velocity: 400,
          angle: -90,
          gravity: 900,
          drag: 1.5,
          duration: 1500,
        }),
      }),
      { at: 0 }
    );
    expect(both(p, 0, e, 'x')).toBe(50);
    expect(both(p, 0, e, 'y')).toBe(20);
    for (const T of [100, 750, 1500, 2000]) {
      const t = Math.min(T, 1500) / 1000;
      expect(both(p, T, e, 'x')).toBe(50);
      expect(both(p, T, e, 'y')).toBeCloseTo(20 + naive(-400, 900, 1.5, t), 9);
    }
  });

  test('build errors', () => {
    buildError(
      () => physics(undefined as never),
      /^physics: options must be an object/
    );
    buildError(() => physics({} as never), /duration is required, in ms/);
    for (const k of [
      'velocity',
      'angle',
      'gravity',
      'acceleration',
      'accelerationAngle',
    ]) {
      for (const v of [NaN, Infinity, '400', null]) {
        buildError(
          () => physics({ [k]: v, duration: 1000 } as never),
          new RegExp(
            `${k} must be a finite number or a function of the target's index`
          )
        );
      }
    }
    for (const drag of [-1, NaN, Infinity, () => 1, '1']) {
      buildError(
        () => physics({ drag: drag as never, duration: 1000 }),
        /drag must be a number from 0 to 1e100, one for all targets, got/
      );
    }
    for (const duration of [0, -5]) {
      buildError(
        () => physics({ duration }),
        /duration must be above 0 and at most 1e13 ms, the supported range, got/
      );
    }
    buildError(
      () => physics({ duration: NaN }),
      /duration must be a finite number, got NaN/
    );
    // The supported range (§5.3.5): velocities and accelerations within
    // ±1e100, drag from 0 to 1e100, duration up to 1e13 ms; each bound
    // itself is in, the next double past it out.
    const past = 1.0000000000000002e100;
    expect(past).toBe(1e100 + 2 ** (332 - 52));
    for (const k of ['velocity', 'gravity', 'acceleration']) {
      for (const v of [1e100, -1e100, 0, -0]) {
        physics({ [k]: v, duration: 1000 });
      }
      for (const v of [past, -past, 1e101, Number.MAX_VALUE]) {
        buildError(
          () => physics({ [k]: v, duration: 1000 }),
          new RegExp(
            `^physics: ${k} must be within ±1e100, the supported range, got ${String(v).replace('+', '\\+')}$`
          )
        );
      }
    }
    // Angles are any finite number of degrees.
    physics({ angle: 1e300, accelerationAngle: -1e-300, duration: 1000 });
    physics({ drag: 1e100, duration: 1e13 });
    buildError(
      () => physics({ drag: past, duration: 1000 }),
      /^physics: drag must be a number from 0 to 1e100, one for all targets, got 1\.0000000000000002e\+100$/
    );
    for (const duration of [1.0000000000000002e13, 1e14, 1000 * 2 ** 540]) {
      buildError(
        () => physics({ duration }),
        /^physics: duration must be above 0 and at most 1e13 ms, the supported range, got /
      );
    }
    // Round 2's cases past the range are refused at build, in every engine:
    // Astra's angle 16.352 (bound in Chromium 115, threw in 158) and the
    // cancelling ±1e308 terms.
    for (const o of [
      { angle: 16.352, velocity: 9.367374358779595e307, duration: 2000 },
      { velocity: -1e308, acceleration: 1e308, duration: 2000 },
      { gravity: 1e308, drag: 1e308, duration: 2000 },
    ]) {
      buildError(() => physics(o), /the supported range/);
    }
    // There is no lower bound (round 4's came from the dragged form run
    // backwards at a negative t, now the forward form mirrored): round 3's
    // cases and the smallest doubles build and give finite values.
    for (const o of [
      { acceleration: Number.MIN_VALUE, drag: 3, duration: 250000 },
      { acceleration: 1e-300, drag: 1e25, duration: 1000 },
      { acceleration: Number.MIN_VALUE, drag: 760, duration: 1000 },
      { acceleration: 1e-300, drag: 1e50, duration: 1000 },
      { velocity: 3e-308, drag: 1e-10, duration: 1e13 },
      { gravity: Number.MIN_VALUE, duration: 1e13 },
      { velocity: 1e-305, drag: 710, duration: 1000 },
      { velocity: 1, drag: Number.MIN_VALUE, duration: 1000 },
    ]) {
      const ph = physics(o as Parameters<typeof physics>[0]);
      for (const t of [0.5, 1, Math.min(o.duration / 1000, 1e10)]) {
        for (const m of [map(ph.x), map(ph.y)]) {
          expect(Number.isFinite(m(t, 0, 1))).toBe(true);
        }
      }
    }
    buildError(
      () => physics({ duration: 1000, friction: 0.05 } as never),
      /unknown option "friction"; it takes velocity, angle, gravity, acceleration, accelerationAngle, drag, duration/
    );
  });
});

describe('the baked recipe (FEATURES.md §3.13)', () => {
  test('a table stepped once at build, sampled by a value map: the same in any seek order', () => {
    const DT = 0.001;
    const ys = new Float64Array(2001);
    let y = 0;
    let v = -900;
    let steps = 0;
    for (let k = 0; k < ys.length; k++) {
      ys[k] = y;
      v += (1200 - 0.002 * v * Math.abs(v)) * DT;
      y += v * DT;
      if (y > 0) {
        y = 0;
        v = -0.6 * v;
      }
      steps++;
    }
    const sampleY = (s: number) => {
      const f = Math.min(Math.max(s / DT, 0), ys.length - 1);
      const k = Math.min(Math.floor(f), ys.length - 2);
      return ys[k]! + (ys[k + 1]! - ys[k]!) * (f - k);
    };
    const ball = { y: 0 };
    const p = createProgram();
    p.place(
      to(ball, {
        y: { from: 0, to: 2, map: sampleY },
        duration: 2000,
        ease: 'linear',
      }),
      { at: 0 }
    );
    expect(steps).toBe(2001);
    const times = [0, 1, 250, 500.5, 999, 1000, 1337, 1999, 2000, 2500];
    const forward = times.map((T) => both(p, T, ball, 'y'));
    const back = [...times].reverse().map((T) => value(p, T, ball, 'y'));
    expect(back.reverse()).toEqual(forward);
    expect(forward[0]).toBe(0);
    expect(forward[5]).toBeCloseTo(ys[1000]!, 9);
    expect(forward.at(-1)).toBe(ys[2000]);
    // The floor: never below it.
    expect(Math.max(...forward)).toBeLessThanOrEqual(0);
  });
});

describe('live equals export', () => {
  test('wiggle, squash, noise and physics on elements, frames irregular and shuffled', () => {
    const box = el();
    const ball = el();
    const spark = el();
    const targets = () => [box, ball, spark];
    const run = live(targets);
    const { clock, player } = run;
    player.play(
      to(box, {
        x: wiggle({ amplitude: 12, wiggles: 8, type: 'easeOut' }),
        rotate: wiggle({ amplitude: 2, wiggles: 8, type: 'random', seed: 4 }),
        duration: 600,
      })
    );
    player.play(
      to(ball, {
        y: { from: -100, to: 0, ease: 'outBounce' },
        ...squash({ amount: 0.3 }),
        duration: 1200,
      })
    );
    player.play(
      to(spark, {
        ...physics({
          velocity: (i) => 400 + hash(1, i) * 300,
          angle: (i) => -90 + (hash(2, i) - 0.5) * 60,
          gravity: 900,
          drag: 1.5,
          duration: 1500,
        }),
      })
    );
    player.play(
      to(box, {
        y: {
          from: 0,
          to: 3600,
          map: noise({ seed: 5, amplitude: 8, frequency: 0.4 }),
          ease: 'linear',
          compose: 'add',
        },
        duration: 3_600_000,
      })
    );
    let t = 0;
    for (const dt of [7, 16, 40, 3, 120, 2500, 17, 33, 9, 400, 61]) {
      t += dt;
      clock.advance(t);
      clock.tick();
    }
    expect(run.frames.length).toBeGreaterThan(8);
    const load = () => {
      for (const e of targets()) e.removeAttribute('style');
    };
    for (const order of ['forward', 'shuffled', 'backward'] as const) {
      const { expected, actual } = exportFrames(run, load, targets, order);
      expect(actual).toEqual(expected);
    }
    player.dispose();
  });
});
