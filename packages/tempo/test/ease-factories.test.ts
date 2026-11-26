import { describe, expect, test } from 'vitest';
import {
  back,
  createProgram,
  cubicBezier,
  eases,
  elastic,
  fromTo,
  hash,
  set,
  spring,
  steps,
  TempoError,
  to,
  warp,
  type EaseFn,
} from '../src/index.ts';
import { customEase, easeFromCss } from '../src/ease-factories.ts';
import { staggerOffsets } from '../src/tween.ts';
import { value } from './support/helpers.ts';

// The eases of §5.3.5: back and elastic, easeFromCss and customEase, the
// seeded hash, the end rule for a track's ease, and warpable.

function buildError(fn: () => unknown, pattern?: RegExp): void {
  let error: unknown;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(TempoError);
  expect((error as TempoError).code).toBe('build');
  if (pattern) expect((error as Error).message).toMatch(pattern);
}

const grid = (n = 1000) => Array.from({ length: n + 1 }, (_, i) => i / n);
const maxDiff = (a: (p: number) => number, b: (p: number) => number) =>
  Math.max(...grid().map((p) => Math.abs(a(p) - b(p))));

describe('back (§5.3.5)', () => {
  test('the §5.3.5 formula: in(p) = p²((s + 1)p − s), out and inOut from it', () => {
    for (const s of [0, 0.5, 1.70158, 2, 4]) {
      const easeIn = (p: number) => p * p * ((s + 1) * p - s);
      for (const p of [0.1, 0.25, 0.4, 0.5, 0.6, 0.9]) {
        expect(back(s, 'in')(p)).toBe(easeIn(p));
        expect(back(s, 'out')(p)).toBe(1 - easeIn(1 - p));
        expect(back(s, 'inOut')(p)).toBe(
          p < 0.5 ? easeIn(2 * p) / 2 : 1 - easeIn(2 - 2 * p) / 2
        );
      }
    }
  });

  test('the defaults are an overshoot of 1.70158 and out; in and out equal the named eases', () => {
    expect(maxDiff(back(), eases.outBack)).toBeLessThanOrEqual(1e-15);
    expect(maxDiff(back(1.70158, 'in'), eases.inBack)).toBeLessThanOrEqual(
      1e-15
    );
  });

  test('inOut uses the overshoot given; the named inOutBack scales it by 1.525', () => {
    expect(
      maxDiff(back(1.70158 * 1.525, 'inOut'), eases.inOutBack)
    ).toBeLessThanOrEqual(1e-15);
    const d = Math.abs(back(1.70158, 'inOut')(0.667) - eases.inOutBack(0.667));
    expect(d).toBeGreaterThan(0.06);
    expect(d).toBeLessThan(0.07);
  });

  test('ends pinned, never warpable', () => {
    for (const k of ['in', 'out', 'inOut'] as const) {
      const e = back(2.3, k);
      expect(e(0)).toBe(0);
      expect(e(1)).toBe(1);
      expect(e.warpable).toBe(false);
      expect(Object.isFrozen(e)).toBe(true);
    }
  });

  test('domains: a finite overshoot >= 0 and a known kind', () => {
    buildError(() => back(-0.1), /back: overshoot must be >= 0/);
    buildError(() => back(NaN), /back: overshoot must be a finite number/);
    buildError(() => back(Infinity), /finite/);
    buildError(
      () => back(1, 'up' as never),
      /back: kind must be 'in', 'out' or 'inOut'/
    );
    expect(() => back(0)).not.toThrow();
  });
});

describe('elastic (§5.3.5)', () => {
  const formula = (a: number, P: number) => {
    const a1 = Math.max(a, 1);
    const P1 = P / Math.min(a, 1);
    const c = (P1 / (2 * Math.PI)) * Math.asin(1 / a1);
    return (p: number) =>
      a1 * 2 ** (-10 * p) * Math.sin(((p - c) * 2 * Math.PI) / P1) + 1;
  };

  test('the §5.3.5 formula, in from out and inOut from its halves', () => {
    for (const [a, P] of [
      [1, 0.3],
      [1.5, 0.4],
      [0.5, 0.3],
      [2, 0.2],
    ] as const) {
      const out = formula(a, P);
      for (const p of [0.1, 0.3, 0.5, 0.7, 0.95]) {
        expect(elastic(a, P, 'out')(p)).toBe(out(p));
        expect(elastic(a, P, 'in')(p)).toBe(1 - out(1 - p));
        expect(elastic(a, P, 'inOut')(p)).toBe(
          p < 0.5 ? (1 - out(1 - 2 * p)) / 2 : 0.5 + out(2 * p - 1) / 2
        );
      }
    }
  });

  test('the defaults equal the named eases: period 0.3, and 0.45 for inOut', () => {
    expect(maxDiff(elastic(), eases.outElastic)).toBeLessThanOrEqual(2e-15);
    expect(maxDiff(elastic(1, 0.3, 'in'), eases.inElastic)).toBeLessThanOrEqual(
      2e-15
    );
    expect(
      maxDiff(elastic(1, undefined, 'inOut'), eases.inOutElastic)
    ).toBeLessThanOrEqual(1e-15);
    // elastic(1, 0.3, 'inOut'), with the period given, is not the named one.
    expect(
      Math.abs(elastic(1, 0.3, 'inOut')(0.549) - eases.inOutElastic(0.549))
    ).toBeGreaterThan(0.1);
  });

  test('an amplitude below 1 lengthens the period', () => {
    for (const p of grid(200))
      expect(elastic(0.5, 0.3)(p)).toBe(elastic(1, 0.6)(p));
  });

  test('ends pinned (the formula gives 1.00049 at 1), never warpable', () => {
    expect(formula(1, 0.3)(1)).toBeCloseTo(1.00049, 5);
    for (const k of ['in', 'out', 'inOut'] as const) {
      const e = elastic(1.2, undefined, k);
      expect(e(0)).toBe(0);
      expect(e(1)).toBe(1);
      expect(e.warpable).toBe(false);
    }
  });

  test('domains: amplitude and period finite and > 0, a known kind', () => {
    buildError(() => elastic(0), /elastic: amplitude must be > 0/);
    buildError(() => elastic(-1), /amplitude must be > 0/);
    buildError(() => elastic(1, 0), /elastic: period must be > 0/);
    buildError(() => elastic(1, NaN), /period must be a finite number/);
    buildError(() => elastic(Infinity), /amplitude must be a finite number/);
    buildError(() => elastic(1, 0.3, 'both' as never), /kind must be/);
    buildError(
      () => elastic(1, Number.MIN_VALUE),
      /elastic: period 5e-324 is too small; 2π \/ period must be a finite number/
    );
  });

  test('extreme finite parameters give finite values', () => {
    for (const [a, P] of [
      [0.5, Number.MAX_VALUE],
      [Number.MIN_VALUE, 0.3],
      [Number.MAX_VALUE, 0.3],
      [1, 1e-300],
      [Number.MIN_VALUE, Number.MAX_VALUE],
    ] as const) {
      for (const k of ['in', 'out', 'inOut'] as const) {
        const e = elastic(a, P, k);
        for (const p of [0, 0.1, 0.5, 0.9, 1])
          expect(Number.isFinite(e(p))).toBe(true);
      }
    }
    // With a phase that no longer turns, out(p) is 1 − 2^(−10p).
    expect(elastic(0.5, Number.MAX_VALUE)(0.5)).toBeCloseTo(1 - 2 ** -5, 12);
  });

  test('a huge period with P′ finite but P′·2π overflowing gives finite values', () => {
    // (p − c)·2π overflowed before the division by P′ (Sol, Astra, Opus,
    // Fable): NaN between 0.1 and 0.9.
    for (const [a, P] of [
      [1, Number.MAX_VALUE],
      [1, 1.2e308],
      [1, 1.5e308],
      [2, 1e308],
      [1e6, Number.MAX_VALUE],
      [0.6, 1e308],
      [1e-300, 1.7e8],
    ] as const) {
      for (const k of ['in', 'out', 'inOut'] as const) {
        const e = elastic(a, P, k);
        for (let i = 0; i <= 100; i++) {
          const v = e(i / 100);
          expect(
            Number.isFinite(v),
            `elastic(${a}, ${P}, ${k})(${i / 100})`
          ).toBe(true);
        }
      }
    }
    // The phase no longer turns: out(p) is a′·2^(−10p)·sin(−asin(1/a′)) + 1,
    // 1 − 2^(−10p) at a = 1, the formula's limit.
    expect(elastic(1, Number.MAX_VALUE)(0.5)).toBeCloseTo(1 - 2 ** -5, 12);
    expect(elastic(1, 1e300)(0.5)).toBeCloseTo(1 - 2 ** -5, 12);
  });
});

describe('hash (§5.3.5)', () => {
  /** Mulberry32 in sequence, as stagger drew it before hash. */
  const sequence = (seed: number) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  test("hash(seed, k) is the kth number stagger's generator draws, for 1,000 draws at five seeds", () => {
    for (const seed of [0, 1, 42, -7, 2 ** 32 + 5]) {
      const next = sequence(seed);
      for (let k = 0; k < 1000; k++) expect(hash(seed, k)).toBe(next());
    }
  });

  test("stagger's from: 'random' keeps its permutation", () => {
    const old = (n: number, seed: number) => {
      const rand = sequence(seed);
      const perm = Array.from({ length: n }, (_, i) => i);
      for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [perm[i], perm[j]] = [perm[j]!, perm[i]!];
      }
      const pos: number[] = [];
      perm.forEach((t, p) => (pos[t] = p));
      return pos.map((d) => d * 10);
    };
    for (const seed of [1, 9, 123456])
      expect(staggerOffsets(12, { each: 10, from: 'random', seed })).toEqual(
        old(12, seed)
      );
  });

  test('i and j are taken as int32 (| 0), the seed as uint32; in [0, 1)', () => {
    expect(hash(1, -0.5)).toBe(hash(1, 0));
    expect(hash(1, 2 ** 53)).toBe(hash(1, 0));
    expect(hash(1, 2.9)).toBe(hash(1, 2));
    expect(hash(1, 0, 2 ** 32 + 3)).toBe(hash(1, 0, 3));
    expect(hash(2 ** 32 + 1, 4)).toBe(hash(1, 4));
    expect(hash(1, 0)).toBeCloseTo(0.627, 3);
    expect(hash(1, 3, 1)).not.toBe(hash(1, 3));
    for (let k = 0; k < 2000; k++) {
      const v = hash(k * 7919, k, k >> 3);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
    expect(hash(5)).toBe(hash(5, 0, 0));
  });

  test('a non-finite argument throws a TempoError', () => {
    buildError(() => hash(NaN), /hash: seed, i and j must be finite numbers/);
    buildError(() => hash(1, Infinity));
    buildError(() => hash(1, 0, -Infinity));
    buildError(() => hash('1' as never), /got string "1", 0 and 0/);
    // A bigint, which JSON cannot show (Sol), and a cyclic object.
    buildError(() => hash(1n as never), /got bigint 1n, 0 and 0/);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    buildError(() => hash(1, cyclic as never), /got 1, object and 0/);
  });

  test('in a value map at a sample, a throw fails that sample; at an end, the bind', () => {
    const o = { x: 0 };
    const p = createProgram({ onWarning: () => {} });
    p.place(
      to(o, {
        x: {
          from: 0,
          to: 10,
          map: (v: number) => hash(v > 4 && v < 6 ? NaN : 1, Math.floor(v)),
        },
        duration: 1000,
        ease: 'linear',
      }),
      { at: 0 }
    );
    expect(value(p, 500, o, 'x')).toBe('baseline');
    expect(value(p, 300, o, 'x')).toBe(hash(1, 3));
    let error: unknown;
    try {
      p.place(
        to(o, {
          x: { from: 0, to: 1, map: (v: number) => hash(v === 1 ? NaN : 1) },
        }),
        { at: 2000 }
      );
    } catch (e) {
      error = e;
    }
    expect((error as TempoError).code).toBe('bind');
    expect((error as TempoError).cause).toBeInstanceOf(TempoError);
  });
});

describe("a track's ease must end at 1 (§5.3.5)", () => {
  const o = { x: 0 };
  const ends = (v: number) => (p: number) => (p >= 1 ? v : p);

  test('checked once per function used on a track: a tween, property and keyframe ease', () => {
    const message =
      /the ease gives 1\.5 at 1; a track's ease must end at 1.*keyframes or a value map \(map\); for an oscillation, wiggle\(\) from tempo\/motion or a value map around the end$/;
    buildError(() => to(o, { x: 1, ease: ends(1.5) }), message);
    buildError(() => to(o, { x: { to: 1, ease: ends(1.5) } }), message);
    buildError(
      () => to(o, { keyframes: [{ x: 1, ease: ends(1.5) }] }),
      /to keyframe: the ease gives 1\.5 at 1/
    );
  });

  test('within 1e-9, written so NaN and a throw fail', () => {
    expect(() => to(o, { x: 1, ease: ends(1 + 1e-10) })).not.toThrow();
    expect(() => to(o, { x: 1, ease: ends(1 - 1e-10) })).not.toThrow();
    buildError(() => to(o, { x: 1, ease: ends(1 + 2e-9) }), /at 1/);
    buildError(() => to(o, { x: 1, ease: ends(NaN) }), /NaN at 1/);
    buildError(
      () =>
        to(o, {
          x: 1,
          ease: (p: number) => {
            if (p === 1) throw new Error('no end');
            return p;
          },
        }),
      /^to: the ease throws at 1: no end$/
    );
  });

  test("a stagger's ease is exempt; one function used on both is checked as a track's", () => {
    const half = ends(0.5);
    expect(() =>
      to([o, { x: 0 }], { x: 1, stagger: { each: 10, ease: half } })
    ).not.toThrow();
    buildError(
      () =>
        to([o, { x: 0 }], {
          x: 1,
          ease: half,
          stagger: { each: 10, ease: half },
        }),
      /at 1/
    );
  });

  test('the ease is read unpinned: easeFromCss curves that miss 1 are refused on a track, not pinned', () => {
    for (const css of [
      'linear(0, 1, 0)',
      'linear(0 20%, 1 80%)',
      'linear(0, 1 120%)',
    ])
      buildError(() => to(o, { x: 1, ease: easeFromCss(css) }), /at 1/);
    // The named eases, springs, cubicBezier and steps end at exactly 1.
    for (const e of [
      ...Object.values(eases),
      spring(),
      spring({ stiffness: 400, damping: 5, mass: 2, velocity: 3 }),
      cubicBezier(0.3, 1.5, 0.7, -0.5),
      steps(3, 'start'),
      steps(3, 'none'),
      back(3, 'inOut'),
      elastic(2, 0.2, 'in'),
      customEase('M0,0 C0.8,0 0.2,1 1,1'),
    ])
      expect(() => fromTo(o, { x: 0 }, { x: 1, ease: e })).not.toThrow();
  });

  test('warp is not a track: its ease needs warpable, and is not end-checked', () => {
    // Marked warpable but ending at 0.5: warp trusts the mark.
    const marked = Object.assign((p: number) => p / 2, { warpable: true });
    expect(() => warp(to(o, { x: 1 }), 100, marked)).not.toThrow();
  });

  test("a set's ease is never called, so it is not end-checked: it is refused as an ease on a set", () => {
    // Before release item 2 (point 6) both built: a set ignored its ease.
    expect(() => set(o, { x: 1, ease: ends(1.5) })).toThrow(
      /^set: ease on a set, which calls no ease$/
    );
    expect(() => set(o, { x: { to: 1, ease: ends(1.5) } })).toThrow(
      /^set x: ease on a set, which calls no ease$/
    );
  });
});

describe('easeFromCss (§5.3.5)', () => {
  test('keywords and cubic-bezier() give cubicBezier(), steps() give steps()', () => {
    for (const [css, e] of [
      ['ease', cubicBezier(0.25, 0.1, 0.25, 1)],
      ['ease-in', cubicBezier(0.42, 0, 1, 1)],
      ['EASE-OUT', cubicBezier(0, 0, 0.58, 1)],
      ['ease-in-out', cubicBezier(0.42, 0, 0.58, 1)],
      ['cubic-bezier(0.1, -0.5, 0.9, 1.5)', cubicBezier(0.1, -0.5, 0.9, 1.5)],
      ['step-start', steps(1, 'start')],
      ['step-end', steps(1, 'end')],
      ['steps(4, start)', steps(4, 'start')],
      ['steps(4, jump-both)', steps(4, 'both')],
      ['steps(3, jump-none)', steps(3, 'none')],
      ['steps(5)', steps(5, 'end')],
      ['linear', eases.linear],
    ] as const) {
      const got = easeFromCss(css);
      for (const p of grid(50)) expect(got(p)).toBe(e(p));
      expect(got.warpable).toBe(e.warpable);
    }
  });

  test('steps(4, start) is 0.25 at 0: the ease gives what the curve gives at its ends', () => {
    expect(easeFromCss('steps(4, start)')(0)).toBe(0.25);
  });

  test('linear() follows CSS Easing 2: missing inputs filled, a lower input raised, outer segments extended', () => {
    const e = easeFromCss('linear(0 20%, 1 80%)');
    expect(e(0)).toBeCloseTo(-1 / 3, 15);
    expect(e(0.5)).toBeCloseTo(0.5, 15);
    expect(e(1)).toBeCloseTo(4 / 3, 15);
    expect(easeFromCss('linear(0, 1 120%)')(1)).toBeCloseTo(1 / 1.2, 15);
    // Missing inputs spread evenly: 0, 50 %, 100 %.
    expect(easeFromCss('linear(0, 0.25, 1)')(0.5)).toBe(0.25);
    expect(easeFromCss('linear(0, 0.25, 1)')(0.75)).toBe(0.625);
    // Two stops at one input: the later one there.
    const jump = easeFromCss('linear(0, 0.2 50%, 0.8 50%, 1)');
    expect(jump(0.5)).toBe(0.8);
    expect(jump(0.25)).toBeCloseTo(0.1, 15);
    // An input below an earlier one is raised to it.
    expect(easeFromCss('linear(0, 0.5 60%, 0.7 40%, 1)')(0.6)).toBe(0.7);
    // Two percentages make two points with one output.
    const flat = easeFromCss('linear(0, 0.5 25% 75%, 1)');
    expect(flat(0.3)).toBe(0.5);
    expect(flat(0.7)).toBe(0.5);
    expect(easeFromCss('linear(0, 25% 0.5 , 1)')(0.25)).toBe(0.5);
    // A last input past 1 keeps it, and the first stop starts at 0.
    expect(easeFromCss('linear(0.5, 1 50%, 2 150%)')(1)).toBe(1.5);
  });

  test('warpable: a linear() whose outputs never decrease, 0 at 0 and 1 at 1', () => {
    expect(easeFromCss('linear(0, 0.3, 1)').warpable).toBe(true);
    expect(easeFromCss('linear(0, 0.2 50%, 0.8 50%, 1)').warpable).toBe(true);
    expect(easeFromCss('linear(0 20%, 1 80%)').warpable).toBe(false);
    expect(easeFromCss('linear(0, 1.2, 1)').warpable).toBe(false);
    expect(easeFromCss('linear(0, 0.5)').warpable).toBe(false);
    expect(easeFromCss('cubic-bezier(0.2, 0, 0.8, 1)').warpable).toBe(true);
    expect(easeFromCss('cubic-bezier(0.2, -0.1, 0.8, 1)').warpable).toBe(false);
    expect(easeFromCss('steps(4)').warpable).toBe(false);
    const o = { x: 0 };
    expect(() =>
      warp(to(o, { x: 1 }), 100, easeFromCss('linear(0, 0.3, 1)'))
    ).not.toThrow();
    buildError(
      () => warp(to(o, { x: 1 }), 100, easeFromCss('linear(0, 1.2, 1)')),
      /warp: .*marked warpable: .*cubicBezier with 0 <= y1 <= y2 <= 1, easeFromCss or customEase of such a curve, or a function with warpable: true$/
    );
  });

  test('text that is not an <easing-function> is a build error at the call', () => {
    for (const bad of [
      '',
      'nope',
      'linear(0)',
      'linear(0 1)',
      'linear(0 10% 20% 30%, 1)',
      'linear(10% 0 20%, 1)',
      'linear(0, , 1)',
      'linear(calc(0.5), 1)',
      'cubic-bezier(1.5, 0, 0, 1)',
      'cubic-bezier(0, 0, 1)',
      'steps(0)',
      'steps(2.5)',
      'steps(1, jump-none)',
      'steps(3, middle)',
      'bounce(1)',
      'ease ease',
    ])
      buildError(
        () => easeFromCss(bad),
        /easeFromCss: .* is not a CSS easing function/
      );
    buildError(() => easeFromCss(3 as never));
  });

  test("CSS's number token and white space, and comments taken out", () => {
    // A number has digits after its dot; white space is space, tab and the
    // newlines, never a no-break space or a vertical tab.
    for (const bad of [
      'linear(0., 1)',
      'linear(0, 1.)',
      'linear(0, 1 50.%)',
      'linear(0, 1 100.%)',
      'cubic-bezier(1., 0, 0, 1)',
      'cubic-bezier(0, 0, 1., 1)',
      'linear(0\u00a0, 1)',
      'linear(0\u000b, 1)',
      '\u00a0ease',
      'lin/**/ear(0, 1)',
      'linear/**/(0, 1)',
    ])
      buildError(
        () => easeFromCss(bad),
        /easeFromCss: .* is not a CSS easing function/
      );
    for (const [good, p, v] of [
      ['linear(0/**/,1)', 0.5, 0.5],
      ['linear(/**/0, 1)', 0.5, 0.5],
      ['linear(0,/**/1)', 0.5, 0.5],
      ['linear(0/**/50%, 1)', 0.75, 0.5],
      ['ease-in/*ok*/', 1, 1],
      ['/* a */ linear(0,\n\t1)\f', 0.25, 0.25],
      ['linear(0, 1) /* unclosed', 0.5, 0.5],
      ['linear(0, .5, 1)', 0.25, 0.25],
    ] as const)
      expect(easeFromCss(good)(p)).toBe(v);
  });

  test('a math function is refused as such', () => {
    for (const bad of [
      'linear(calc(0.5), 1)',
      'steps(calc(2))',
      'cubic-bezier(0, 0, min(1, 2), 1)',
      'linear(0, 1 calc(50%))',
    ])
      buildError(
        () => easeFromCss(bad),
        /: math functions such as calc\(\) are not read$/
      );
  });
});

describe('customEase (§5.3.5)', () => {
  test('x(t) = p solved per segment: a cubic', () => {
    const e = customEase('M0,0 C0.8,0 0.2,1 1,1');
    // The same curve as cubic-bezier(0.8, 0, 0.2, 1).
    const b = cubicBezier(0.8, 0, 0.2, 1);
    expect(maxDiff(e, b)).toBeLessThan(1e-10);
    expect(e(0)).toBe(0);
    expect(e(1)).toBe(1);
    // Several cubic segments with the letter given once.
    const two = customEase('M0,0 C0.2,0 0.3,0.5 0.5,0.5 0.7,0.5 0.8,1 1,1');
    expect(two(0.5)).toBeCloseTo(0.5, 12);
    // Each half is cubic-bezier(0.4, 0, 0.6, 1) at half the size.
    const half = cubicBezier(0.4, 0, 0.6, 1);
    expect(two(0.2)).toBeCloseTo(half(0.4) / 2, 10);
    expect(two(0.8)).toBeCloseTo(0.5 + half(0.6) / 2, 10);
  });

  test('lines, quadratics, relative and smooth commands', () => {
    expect(customEase('M0,0 L0.5,0.8 L1,1')(0.25)).toBeCloseTo(0.4, 14);
    expect(customEase('m0,0 l0.5,0.5 l0.5,0.5')(0.3)).toBeCloseTo(0.3, 14);
    expect(customEase('M0 0 0.5 0.8 1 1')(0.25)).toBeCloseTo(0.4, 14);
    // x = t, y = t² for these controls.
    const q = customEase('M0,0 Q0.5,0 1,1');
    for (const p of [0.1, 0.5, 0.9]) expect(q(p)).toBeCloseTo(p * p, 12);
    const t = customEase('M0,0 Q0.25,0 0.5,0.25 T1,1');
    expect(t(0.5)).toBeCloseTo(0.25, 12);
    const s = customEase('M0,0 C0.2,0 0.3,0.5 0.5,0.5 S0.8,1 1,1');
    expect(s(0.5)).toBeCloseTo(0.5, 12);
    expect(customEase('M0,0 H0.5 V1 H1')(0.25)).toBe(0);
  });

  test('the test is on the curve, not the control values', () => {
    // Control x values 0, 0.8, 0.2, 1, but x′(t)/3 >= 0.1 throughout.
    expect(() => customEase('M0,0 C0.8,0 0.2,1 1,1')).not.toThrow();
    // x′ = 0 at a single t is not a vertical piece, and passes.
    const touch = customEase('M0,0 C1,0.3 0,0.7 1,1');
    expect(touch(0.5)).toBeCloseTo(0.5, 6);
    buildError(
      () => customEase('M0,0 C1.2,0 -0.2,1 1,1'),
      /customEase: .*: x decreases in segment 1/
    );
    buildError(
      () => customEase('M0,0 L0.6,0.5 L0.4,0.6 L1,1'),
      /x decreases in segment 2/
    );
  });

  test('a vertical piece is a jump: the curve’s last point at that x', () => {
    const e = customEase('M0,0 L0.5,0.2 L0.5,0.8 L1,1');
    expect(e(0.5)).toBe(0.8);
    expect(e(0.4999)).toBeCloseTo(0.19996, 12);
    expect(e.warpable).toBe(true);
    const step = customEase('M0,0 H0.5 V1 H1');
    expect(step(0.5)).toBe(1);
    expect(step(0.49)).toBe(0);
    // A vertical piece at x = 0 gives its top at 0, so it is not warpable.
    const start = customEase('M0,0 L0,0.5 L1,1');
    expect(start(0)).toBe(0.5);
    expect(start.warpable).toBe(false);
    // One at x = 1 ends the curve at its last point, (1, 1).
    expect(customEase('M0,0 L1,0.5 L1,1')(1)).toBe(1);
  });

  test('warpable when its y control values never decrease and it gives 0 at 0', () => {
    expect(customEase('M0,0 C0.4,0 0.6,1 1,1').warpable).toBe(true);
    expect(customEase('M0,0 C0.3,1.2 0.6,1.2 1,1').warpable).toBe(false);
    expect(customEase('M0,0 C0.3,-0.2 0.6,1 1,1').warpable).toBe(false);
  });

  test('progress outside [0, 1] gives the value at the nearer end', () => {
    const e = customEase('M0,0 C0.4,0 0.6,1 1,1');
    expect(e(-0.5)).toBe(0);
    expect(e(1.5)).toBe(1);
  });

  test('bad paths are a build error at the call', () => {
    buildError(() => customEase('nope'), /customEase: "nope" is not path data/);
    buildError(() => customEase('M0.1,0 L1,1'), /must start at \(0, 0\)/);
    buildError(() => customEase('M0,0 L1,0.9'), /must end at \(1, 1\)/);
    buildError(() => customEase('M0,0 L1,1 Z'), /a closed path is not an ease/);
    buildError(
      () => customEase('M0,0 L0.5,0.5 M0.5,0.5 L1,1'),
      /one subpath only/
    );
    buildError(() => customEase('M0,0 A1,1 0 0 1 1,1'), /arcs are not allowed/);
    // The grammar here refuses a negative radius (only the path-data test
    // and morph take it, §5.3.3), so this is not path data, not an arc.
    buildError(
      () => customEase('M0,0 A-1,1 0 0 1 1,1'),
      /customEase: "M0,0 A-1,1 0 0 1 1,1" is not path data/
    );
    buildError(() => customEase('M0,0'), /has no segment/);
    buildError(() => customEase('M0,0 L1,0.999999'), /must end at \(1, 1\)/);
    buildError(() => customEase('M0,1e-8 L1,1'), /must start at \(0, 0\)/);
  });

  test('ends within 1e-9 of (0, 0) and (1, 1) are made exact', () => {
    // 0.7 + 0.2 + 0.1 is 0.9999999999999999 in doubles.
    for (const d of [
      'm0,0 l0.7,0.7 l0.2,0.2 l0.1,0.1',
      'M0,0 l0.1,0.1 l0.2,0.2 l0.7,0.7',
      'M0,0 h0.3 v0.3 h0.3 v0.3 h0.4 v0.4',
      'M1e-10,-1e-10 L1.0000000001,0.9999999999',
    ]) {
      const e = customEase(d);
      expect(e(0)).toBe(0);
      expect(e(1)).toBe(1);
    }
    expect(customEase('m0,0 l0.7,0.7 l0.2,0.2 l0.1,0.1').warpable).toBe(true);
  });
});

describe('steps(n, start) at a track’s start (§5.3.5)', () => {
  // A track shows from at its start whatever ease(0) is (§5.1).
  const frames = (from: number, ease: EaseFn) => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(fromTo(o, { x: from }, { x: 100, duration: 80, ease }), { at: 0 });
    return [0, 20, 40, 60, 80].map((T) => value(p, T, o, 'x'));
  };

  test('shows from at the start, where CSS shows the first step', () => {
    expect(frames(0, steps(4, 'start'))).toEqual([0, 50, 75, 100, 100]);
  });

  test("the port: from at the first step, then steps(n, 'none') over the same duration", () => {
    expect(frames(25, steps(4, 'none'))).toEqual([25, 50, 75, 100, 100]);
  });
});
