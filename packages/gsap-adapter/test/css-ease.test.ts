import { gsap } from 'gsap';
import { expect, test } from 'vitest';
import { eases, spring } from '@taktful/tempo';
import {
  cssEase,
  cssLinear,
  cssLinearEase,
  type CssEaseName,
  type CssLinearEaseName,
} from '@taktful/core';

/**
 * The largest error each ease is documented with, as a share of the
 * travel: the measured error rounded up. `power1` and `power2` in and out
 * are exact; their bound is the rounding to four decimals.
 */
const documented: Record<CssEaseName, number> = {
  'power1.in': 0.0001,
  'power1.out': 0.0001,
  'power1.inOut': 0.0031,
  'power2.in': 0.0001,
  'power2.out': 0.0001,
  'power2.inOut': 0.0085,
  'power3.in': 0.0007,
  'power3.out': 0.0007,
  'power3.inOut': 0.02,
  'power4.in': 0.0017,
  'power4.out': 0.0017,
  'power4.inOut': 0.03,
  'sine.in': 0.0004,
  'sine.out': 0.0004,
  'sine.inOut': 0.00026,
  'expo.in': 0.0012,
  'expo.out': 0.0012,
  'circ.in': 0.00035,
  'circ.out': 0.00035,
};

/** The control points of a `cubic-bezier()` string. */
function points(css: string): [number, number, number, number] {
  const m = /^cubic-bezier\((.+)\)$/.exec(css);
  if (!m) throw new Error(`not a cubic-bezier(): ${css}`);
  const p = m[1]!.split(',').map(Number);
  if (p.length !== 4 || p.some((v) => !Number.isFinite(v))) {
    throw new Error(`not four numbers: ${css}`);
  }
  return p as [number, number, number, number];
}

/** One coordinate of the curve at parameter s, from 0 to 1. */
const coordinate = (p1: number, p2: number) => (s: number) =>
  3 * (1 - s) ** 2 * s * p1 + 3 * (1 - s) * s ** 2 * p2 + s ** 3;

/** The curve as CSS reads it: eased progress at progress x. */
function bezier(css: string): (x: number) => number {
  const [x1, y1, x2, y2] = points(css);
  const X = coordinate(x1, x2);
  const Y = coordinate(y1, y2);
  return (x) => {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (X(mid) < x) lo = mid;
      else hi = mid;
    }
    return Y((lo + hi) / 2);
  };
}

const names = Object.keys(documented) as CssEaseName[];

test('every ease has a documented error, and no other is exported', () => {
  expect(Object.keys(cssEase).sort()).toEqual([...names].sort());
  expect(Object.isFrozen(cssEase)).toBe(true);
});

test.each(names)('%s follows GSAP within its documented error', (name) => {
  const css = bezier(cssEase[name]);
  const gsapEase = gsap.parseEase(name);
  let error = 0;
  const n = 10_000;
  for (let i = 0; i <= n; i++) {
    const x = i / n;
    error = Math.max(error, Math.abs(css(x) - gsapEase(x)));
  }
  expect(error).toBeLessThanOrEqual(documented[name]);
  // The documented bound is the error, not a loose cap.
  if (documented[name] > 0.0001) {
    expect(error).toBeGreaterThan(documented[name] * 0.9);
  }
});

test.each(names)(
  '%s is a valid timing function that stays in [0, 1] and never goes back',
  (name) => {
    const [x1, y1, x2, y2] = points(cssEase[name]);
    // CSS refuses x outside [0, 1].
    for (const x of [x1, x2]) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
    }
    const Y = coordinate(y1, y2);
    let prev = 0;
    let back = 0;
    let above = 0;
    const n = 100_000;
    for (let i = 0; i <= n; i++) {
      const y = Y(i / n);
      back = Math.max(back, prev - y);
      above = Math.max(above, y - 1);
      prev = y;
    }
    expect(back).toBe(0);
    expect(above).toBe(0);
  }
);

/** A `linear()` string as CSS reads it: eased progress at progress x. */
function linear(css: string): (x: number) => number {
  const m = /^linear\((.+)\)$/.exec(css);
  if (!m) throw new Error(`not a linear(): ${css}`);
  const stops = m[1]!.split(', ').map((stop, i, all) => {
    const [y, x, ...rest] = stop.split(' ');
    if (rest.length > 0) throw new Error(`one position per stop: ${css}`);
    const at =
      x === undefined ? (i === 0 ? 0 : i === all.length - 1 ? 1 : NaN) : NaN;
    const p = x === undefined ? at : Number(/^(.+)%$/.exec(x)?.[1]) / 100;
    if (!Number.isFinite(Number(y)) || !Number.isFinite(p)) {
      throw new Error(`not a stop: ${stop} in ${css}`);
    }
    return [p, Number(y)] as const;
  });
  for (let i = 1; i < stops.length; i++) {
    if (!(stops[i]![0] > stops[i - 1]![0])) {
      throw new Error(`positions not increasing: ${css}`);
    }
  }
  return (x) => {
    let i = 1;
    while (i < stops.length - 1 && x > stops[i]![0]) i++;
    const [x0, y0] = stops[i - 1]!;
    const [x1, y1] = stops[i]!;
    return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  };
}

/** The largest distance between two eases, sampled n + 1 times on [0, 1]. */
function distance(
  a: (x: number) => number,
  b: (x: number) => number,
  n = 200_000
): number {
  let error = 0;
  for (let i = 0; i <= n; i++) {
    error = Math.max(error, Math.abs(a(i / n) - b(i / n)));
  }
  return error;
}

/** The bound `cssLinearEase` is documented with, and the cap on length. */
const LINEAR_ERROR = 0.005;
const LINEAR_CHARS = 400;

const linearNames: CssLinearEaseName[] = [
  'power2.inOut',
  'power3.inOut',
  'power4.inOut',
  'expo.inOut',
  'circ.inOut',
  'back.in',
  'back.out',
  'back.inOut',
  'elastic.in',
  'elastic.out',
  'elastic.inOut',
  'bounce.in',
  'bounce.out',
  'bounce.inOut',
];

test('cssLinearEase has the eases it names, and is frozen', () => {
  expect(Object.keys(cssLinearEase).sort()).toEqual([...linearNames].sort());
  expect(Object.isFrozen(cssLinearEase)).toBe(true);
});

test.each(linearNames)('%s follows GSAP within 0.5 %% and is short', (name) => {
  const css = cssLinearEase[name];
  expect(distance(linear(css), gsap.parseEase(name))).toBeLessThanOrEqual(
    LINEAR_ERROR
  );
  expect(css.length).toBeLessThanOrEqual(LINEAR_CHARS);
  // The constant is what cssLinear makes of GSAP's ease today.
  expect(cssLinear(gsap.parseEase(name))).toBe(css);
});

test('the inOut eases cssEase fits loosely are closer as linear()', () => {
  for (const name of ['power3.inOut', 'power4.inOut'] as const) {
    const gsapEase = gsap.parseEase(name);
    expect(distance(linear(cssLinearEase[name]), gsapEase)).toBeLessThan(
      distance(bezier(cssEase[name]), gsapEase) / 3
    );
  }
});

test('cssLinear: any ease, within the error asked for', () => {
  const cases: [string, (p: number) => number, number][] = [
    ['elastic.out(1, 0.5)', gsap.parseEase('elastic.out(1, 0.5)'), 0.005],
    ['back.out(3)', gsap.parseEase('back.out(3)'), 0.002],
    ['tempo outBounce', eases.outBounce, 0.001],
    ['tempo spring', spring({ stiffness: 200, damping: 10 }), 0.005],
  ];
  for (const [what, ease, error] of cases) {
    const css = cssLinear(ease, { error });
    expect(distance(linear(css), ease), what).toBeLessThanOrEqual(error);
  }
  // Fewer points where the curve is straight.
  expect(cssLinear((p) => p)).toBe('linear(0, 1)');
  // More decimals for a smaller error.
  expect(cssLinear(gsap.parseEase('sine.in'), { error: 0.0005 })).toMatch(
    /\d\.\d{4} /
  );
});

test('cssLinear refuses an error out of (0, 1), a jump and a non-number', () => {
  const ease = gsap.parseEase('power2.out');
  for (const error of [0, -0.1, 1, NaN]) {
    expect(() => cssLinear(ease, { error })).toThrow(RangeError);
  }
  expect(() => cssLinear((p) => (p < 0.5 ? 0 : 1))).toThrow(RangeError);
  expect(() => cssLinear((p) => (p < 0.5 ? p : NaN))).toThrow(RangeError);
});
