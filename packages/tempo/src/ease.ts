import {
  buildError,
  checkObject,
  isFunction,
  ownReader,
  shownValue,
  thrownMessage,
} from './errors.ts';

/**
 * An ease maps progress `p` in [0, 1] to eased progress (§5.3.4). Eases must
 * be pure. The library's eases carry two optional facts:
 *
 * - `warpable`: non-decreasing with `ease(0) = 0` and `ease(1) = 1`, so
 *   `warp()` accepts it (§5.2);
 * - `springDuration`: the duration in ms a spring takes (§5.3.5).
 */
export interface EaseFn {
  (p: number): number;
  readonly warpable?: boolean;
  readonly springDuration?: number;
}

export type EaseName =
  | 'linear'
  | `${'in' | 'out' | 'inOut'}${
      | 'Quad'
      | 'Cubic'
      | 'Quart'
      | 'Quint'
      | 'Sine'
      | 'Expo'
      | 'Circ'
      | 'Back'
      | 'Elastic'
      | 'Bounce'}`;

export type Ease = EaseName | EaseFn;

/**
 * What a library ease is known to give at every progress in [0, 1]:
 * `'bounded'`, a number within ±1e148, so a morph under it never passes
 * ±1e150 (§5.12); `'finite'`, a finite number; `'any'`, nothing known.
 * Bounded: the named eases, steps(), a cubicBezier() whose y values are
 * within ±1e100, customEase(), whose path numbers are within the path
 * grammar's ±1e38, and back() and elastic() with an overshoot or amplitude
 * up to 1e147 (|back| ≤ overshoot + 1, |elastic| ≤ amplitude + 2). Finite:
 * back() and elastic() with larger ones. A track with an ease that is not
 * finite may be left out where it gives none (§5.3.5), and a morph with
 * one that is not bounded where it passes ±1e150, so bind does not count
 * on their values there (issue 1, item 133).
 */
const finiteEases = new WeakSet<object>();
const boundedEases = new WeakSet<object>();

export type EaseRange = 'any' | 'finite' | 'bounded';

/** Whether `ease` gives a finite number at every progress in [0, 1]. */
export function isFiniteEase(ease: EaseFn): boolean {
  return finiteEases.has(ease);
}

/** Whether `ease` gives a number within ±1e148 at every progress in [0, 1]. */
export function isBoundedEase(ease: EaseFn): boolean {
  return boundedEases.has(ease);
}

/**
 * Tags a library ease with its facts and what it is known to give at every
 * progress in [0, 1] (EaseRange).
 */
export function libraryEase(
  fn: (p: number) => number,
  facts: object,
  range: EaseRange = 'any'
): EaseFn {
  if (range !== 'any') finiteEases.add(fn);
  if (range === 'bounded') boundedEases.add(fn);
  return Object.freeze(Object.assign(fn, facts));
}

const tag = libraryEase;

/** Pins the ends exactly, since several formulas miss them by an ulp. */
function exactEnds(fn: (p: number) => number): (p: number) => number {
  return (p) => (p === 0 ? 0 : p === 1 ? 1 : fn(p));
}

const powIn = (k: number) => (p: number) => p ** k;
const powOut = (k: number) => (p: number) => 1 - (1 - p) ** k;
const powInOut = (k: number) => (p: number) =>
  p < 0.5 ? 2 ** (k - 1) * p ** k : 1 - (-2 * p + 2) ** k / 2;

const c1 = 1.70158;
const c2 = c1 * 1.525;
const c3 = c1 + 1;
const c4 = (2 * Math.PI) / 3;
const c5 = (2 * Math.PI) / 4.5;

function outBounce(p: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (p < 1 / d1) return n1 * p * p;
  if (p < 2 / d1) {
    const q = p - 1.5 / d1;
    return n1 * q * q + 0.75;
  }
  if (p < 2.5 / d1) {
    const q = p - 2.25 / d1;
    return n1 * q * q + 0.9375;
  }
  const q = p - 2.625 / d1;
  return n1 * q * q + 0.984375;
}

const RAW: Record<EaseName, [(p: number) => number, boolean]> = {
  linear: [(p) => p, true],
  inQuad: [powIn(2), true],
  outQuad: [powOut(2), true],
  inOutQuad: [powInOut(2), true],
  inCubic: [powIn(3), true],
  outCubic: [powOut(3), true],
  inOutCubic: [powInOut(3), true],
  inQuart: [powIn(4), true],
  outQuart: [powOut(4), true],
  inOutQuart: [powInOut(4), true],
  inQuint: [powIn(5), true],
  outQuint: [powOut(5), true],
  inOutQuint: [powInOut(5), true],
  inSine: [(p) => 1 - Math.cos((p * Math.PI) / 2), true],
  outSine: [(p) => Math.sin((p * Math.PI) / 2), true],
  inOutSine: [(p) => -(Math.cos(Math.PI * p) - 1) / 2, true],
  inExpo: [(p) => 2 ** (10 * p - 10), true],
  outExpo: [(p) => 1 - 2 ** (-10 * p), true],
  inOutExpo: [
    (p) => (p < 0.5 ? 2 ** (20 * p - 10) / 2 : (2 - 2 ** (-20 * p + 10)) / 2),
    true,
  ],
  inCirc: [(p) => 1 - Math.sqrt(1 - p * p), true],
  outCirc: [(p) => Math.sqrt(1 - (p - 1) ** 2), true],
  inOutCirc: [
    (p) =>
      p < 0.5
        ? (1 - Math.sqrt(1 - (2 * p) ** 2)) / 2
        : (Math.sqrt(1 - (-2 * p + 2) ** 2) + 1) / 2,
    true,
  ],
  inBack: [(p) => c3 * p ** 3 - c1 * p * p, false],
  outBack: [(p) => 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2, false],
  inOutBack: [
    (p) =>
      p < 0.5
        ? ((2 * p) ** 2 * ((c2 + 1) * 2 * p - c2)) / 2
        : ((2 * p - 2) ** 2 * ((c2 + 1) * (p * 2 - 2) + c2) + 2) / 2,
    false,
  ],
  inElastic: [
    (p) => -(2 ** (10 * p - 10)) * Math.sin((p * 10 - 10.75) * c4),
    false,
  ],
  outElastic: [
    (p) => 2 ** (-10 * p) * Math.sin((p * 10 - 0.75) * c4) + 1,
    false,
  ],
  inOutElastic: [
    (p) =>
      p < 0.5
        ? -(2 ** (20 * p - 10) * Math.sin((20 * p - 11.125) * c5)) / 2
        : (2 ** (-20 * p + 10) * Math.sin((20 * p - 11.125) * c5)) / 2 + 1,
    false,
  ],
  inBounce: [(p) => 1 - outBounce(1 - p), false],
  outBounce: [outBounce, false],
  inOutBounce: [
    (p) =>
      p < 0.5 ? (1 - outBounce(1 - 2 * p)) / 2 : (1 + outBounce(2 * p - 1)) / 2,
    false,
  ],
};

/** The named eases, by name. */
export const eases: Readonly<Record<EaseName, EaseFn>> = Object.freeze(
  Object.fromEntries(
    Object.entries(RAW).map(([name, [fn, warpable]]) => [
      name,
      tag(exactEnds(fn), { warpable }, 'bounded'),
    ])
  ) as Record<EaseName, EaseFn>
);

/** Where a function ease is probed when an animation is built (§5.3.5). */
const PROBES = [0, 0.25, 0.5, 0.75, 1];
/**
 * Function eases already probed and found finite, with what each gives at
 * 1; eases are pure, so each function is probed once.
 */
const probed = new WeakMap<EaseFn, number>();

/** How far a track's ease may end from 1 (§5.3.5). */
const END_TOLERANCE = 1e-9;

/**
 * An ease must give a finite number (§5.3.5). A function is called at a few
 * progresses once, so an ease that gives NaN there, or throws, is a build
 * error rather than NaN written to the page; elsewhere the sample leaves the
 * track out. Gives what the ease gives at 1.
 */
function probe(ease: EaseFn, what: string): number {
  const known = probed.get(ease);
  if (known !== undefined) return known;
  let atOne = NaN;
  for (const p of PROBES) {
    let v: unknown;
    try {
      v = ease(p);
    } catch (e) {
      throw buildError(
        `${what}: the ease throws at ${p}: ${thrownMessage(e)}`,
        {
          cause: e,
        }
      );
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw buildError(
        `${what}: the ease returns ${shownValue(v)} at ${p}; an ease must return a finite number`
      );
    }
    if (p === 1) atOne = v;
  }
  probed.set(ease, atOne);
  return atOne;
}

/**
 * Turns an ease name or function into a function; an unknown name, or a
 * function that does not give a finite number where it is probed, throws.
 * A track's ease (`track`: a tween's, a property's or a keyframe's, not a
 * stagger's, a warp's or a set's) must also end at 1, within 1e-9 (§5.3.5): a track
 * shows its end value from its end on, so another value at 1 would jump.
 * The check reads the probe at 1, unpinned, written so NaN fails.
 */
export function resolveEase(
  ease: Ease | undefined,
  what = 'ease',
  track = false
): EaseFn {
  if (ease === undefined) return eases.outQuad;
  // A revoked Proxy of a function is no ease: it is named as unknown.
  if (isFunction(ease)) {
    const atOne = probe(ease, what);
    if (track && !(Math.abs(atOne - 1) <= END_TOLERANCE)) {
      throw buildError(
        `${what}: the ease gives ${atOne} at 1; a track's ease must end at 1, since the track shows its end value from its end on. For a curve that ends elsewhere use keyframes or a value map (map); for an oscillation, wiggle() from tempo/motion or a value map around the end`
      );
    }
    return ease;
  }
  if (typeof ease === 'string' && Object.hasOwn(eases, ease)) {
    return eases[ease];
  }
  throw buildError(`${what}: unknown ease ${shownValue(ease)}`);
}

/**
 * An ease's `springDuration` (§5.3.5), read once: undefined, or a finite
 * number >= 0, as a duration is. Anything else is a build error, so a
 * tween's tracks and its length with no targets take the same one.
 */
export function springDurationOf(
  ease: EaseFn,
  what: string
): number | undefined {
  const d: unknown = ease.springDuration;
  if (d === undefined) return undefined;
  if (typeof d !== 'number' || !Number.isFinite(d) || d < 0) {
    throw buildError(
      `${what}: the ease's springDuration must be a finite number >= 0, got ${shownValue(d)}`
    );
  }
  return d;
}

export type EaseKind = 'in' | 'out' | 'inOut';

/** A factory's parameter must be a finite number (§5.3.5). */
function finiteParam(what: string, name: string, v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw buildError(
      `${what}: ${name} must be a finite number, got ${shownValue(v)}`
    );
  }
  return v;
}

function checkKind(what: string, kind: unknown): EaseKind {
  if (kind !== 'in' && kind !== 'out' && kind !== 'inOut') {
    throw buildError(
      `${what}: kind must be 'in', 'out' or 'inOut', got ${shownValue(kind)}`
    );
  }
  return kind;
}

/**
 * `back` (§5.3.5): `in(p) = p²·((s + 1)·p − s)`, `out(p) = 1 −
 * in(1 − p)`, `inOut` the two halves with the same `s`. Its ends are pinned.
 * The named `inOutBack` is the curve of `back(1.70158 · 1.525, 'inOut')`.
 * Never `warpable` (for any `s` above 0 it overshoots).
 */
export function back(overshoot = 1.70158, kind: EaseKind = 'out'): EaseFn {
  const s = finiteParam('back', 'overshoot', overshoot);
  if (s < 0) throw buildError(`back: overshoot must be >= 0, got ${s}`);
  const k = checkKind('back', kind);
  const easeIn = (p: number) => p * p * ((s + 1) * p - s);
  const fn =
    k === 'in'
      ? easeIn
      : k === 'out'
        ? (p: number) => 1 - easeIn(1 - p)
        : (p: number) =>
            p < 0.5 ? easeIn(2 * p) / 2 : 1 - easeIn(2 - 2 * p) / 2;
  // Finite for every accepted overshoot: p²((s + 1)p − s) with p in [0, 1]
  // is within ±(s + 1).
  return tag(
    exactEnds(fn),
    { warpable: false },
    s <= 1e147 ? 'bounded' : 'finite'
  );
}

/**
 * `elastic` (§5.3.5): with `a′ = max(a, 1)`, `P′ = P / min(a, 1)`
 * and `c = P′/(2π)·asin(1/a′)`, `out(p) = a′·2^(−10p)·sin((p − c)·2π/P′) +
 * 1`, `in(p) = 1 − out(1 − p)`, `inOut` the two halves. Where P′·2π
 * overflows, the same phase is computed as `p·2π·min(a, 1)/P − asin(1/a′)`,
 * so every accepted parameter gives finite values. A period below about
 * 3.6e-308, where 2π/P overflows, is a build error. `period` defaults to
 * 0.3, or 0.45 for `'inOut'`; with amplitude 1 and the default period,
 * `'inOut'` is the named `inOutElastic`. Its ends are pinned (the formula
 * gives 1.00049 at 1).
 * Never `warpable`.
 */
export function elastic(
  amplitude = 1,
  period?: number,
  kind: EaseKind = 'out'
): EaseFn {
  const a = finiteParam('elastic', 'amplitude', amplitude);
  const k = checkKind('elastic', kind);
  const P = finiteParam(
    'elastic',
    'period',
    period === undefined ? (k === 'inOut' ? 0.45 : 0.3) : period
  );
  if (a <= 0) throw buildError(`elastic: amplitude must be > 0, got ${a}`);
  if (P <= 0) throw buildError(`elastic: period must be > 0, got ${P}`);
  // A period so small that 2π/P overflows has no phase to give.
  const w0 = (2 * Math.PI) / P;
  if (!Number.isFinite(w0)) {
    throw buildError(
      `elastic: period ${P} is too small; 2π / period must be a finite number`
    );
  }
  const a1 = Math.max(a, 1);
  const P1 = P / Math.min(a, 1);
  // The documented formula's arithmetic, in its order, so the results match
  // it to the bit (the tests compare with toBe). When P′·2π overflows (a huge
  // period, or a tiny amplitude), (p − c)·2π would too, so the same phase as
  // p·2π·min(a, 1)/P − asin(1/a′).
  let out: (p: number) => number;
  if (Number.isFinite(P1 * 2 * Math.PI)) {
    const c = (P1 / (2 * Math.PI)) * Math.asin(1 / a1);
    out = (p) =>
      a1 * 2 ** (-10 * p) * Math.sin(((p - c) * 2 * Math.PI) / P1) + 1;
  } else {
    const w = w0 * Math.min(a, 1);
    const c = Math.asin(1 / a1);
    out = (p) => a1 * 2 ** (-10 * p) * Math.sin(p * w - c) + 1;
  }
  const fn =
    k === 'out'
      ? out
      : k === 'in'
        ? (p: number) => 1 - out(1 - p)
        : (p: number) =>
            p < 0.5 ? (1 - out(1 - 2 * p)) / 2 : 0.5 + out(2 * p - 1) / 2;
  // Within ±(a′ + 2): a′·2^(−10p)·sin(…) is within ±a′.
  return tag(
    exactEnds(fn),
    { warpable: false },
    a <= 1e147 ? 'bounded' : 'finite'
  );
}

/**
 * A CSS cubic Bézier ease. `x1` and `x2` must be in [0, 1]. It qualifies for
 * `warp()` when `0 <= y1 <= y2 <= 1`, which makes it non-decreasing.
 */
export function cubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): EaseFn {
  for (const v of [x1, y1, x2, y2]) {
    if (!Number.isFinite(v)) {
      throw buildError(`cubicBezier: ${v} is not a finite number`);
    }
  }
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) {
    throw buildError('cubicBezier: x1 and x2 must be in [0, 1]');
  }
  const bez = (a: number, b: number, s: number) =>
    3 * (1 - s) * (1 - s) * s * a + 3 * (1 - s) * s * s * b + s * s * s;
  const dbez = (a: number, b: number, s: number) =>
    3 * (1 - s) * (1 - s) * a + 6 * (1 - s) * s * (b - a) + 3 * s * s * (1 - b);
  const solve = (p: number): number => {
    // Newton from a good guess, then bisection if it does not converge.
    let s = p;
    for (let i = 0; i < 8; i++) {
      const x = bez(x1, x2, s) - p;
      if (Math.abs(x) < 1e-12) return s;
      const d = dbez(x1, x2, s);
      if (Math.abs(d) < 1e-9) break;
      s -= x / d;
      if (s < 0 || s > 1) break;
    }
    let lo = 0;
    let hi = 1;
    s = p;
    for (let i = 0; i < 60; i++) {
      const x = bez(x1, x2, s);
      if (Math.abs(x - p) < 1e-12) break;
      if (x < p) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return s;
  };
  const warpable = 0 <= y1 && y1 <= y2 && y2 <= 1;
  return tag(
    exactEnds((p) => bez(y1, y2, solve(p))),
    { warpable },
    Math.abs(y1) <= 1e100 && Math.abs(y2) <= 1e100 ? 'bounded' : 'any'
  );
}

export type StepPosition = 'start' | 'end' | 'both' | 'none';

/** A CSS `steps()` ease, with `jump-start`, `jump-end`, `jump-both` and `jump-none`. */
export function steps(n: number, position: StepPosition = 'end'): EaseFn {
  if (!Number.isInteger(n) || n < 1) {
    throw buildError(`steps: ${n} is not a positive whole number`);
  }
  if (position === 'none' && n < 2) {
    throw buildError("steps: 'none' needs at least 2 steps");
  }
  if (!['start', 'end', 'both', 'none'].includes(position)) {
    throw buildError(`steps: unknown position ${shownValue(position)}`);
  }
  const jumps = position === 'both' ? n + 1 : position === 'none' ? n - 1 : n;
  return tag(
    (p: number) => {
      let step = Math.floor(p * n);
      if (position === 'start' || position === 'both') step += 1;
      if (p >= 0 && step < 0) step = 0;
      if (step > jumps) step = jumps;
      return step / jumps;
    },
    { warpable: false },
    'bounded'
  );
}

export interface SpringOptions {
  stiffness?: number;
  damping?: number;
  mass?: number;
  /** In units of the step per second. */
  velocity?: number;
}

/** Position tolerance and velocity tolerance (per second) of a spring's end. */
const POS_TOL = 0.001;
const VEL_TOL = 0.01;

/**
 * The closed-form solution of a damped spring for a unit step from 0 to 1
 * (§5.3.5). Its `springDuration` (ms) is the smallest time after which the
 * position stays within 0.001 of 1 and the velocity within 0.01 per second,
 * from the decay envelope, rounded up to a whole ms. At and after it, the
 * ease returns exactly 1.
 */
export function spring(options: SpringOptions = {}): EaseFn {
  checkObject(options, 'spring: options');
  // Own enumerable keys only, as every other options object (§4.3): an
  // inherited or non-enumerable key, or one on Object.prototype, is no
  // option. The keys are checked before any value is read, and each value
  // is read in the order below (ownReader).
  const o = ownReader('spring', options, [
    'stiffness',
    'damping',
    'mass',
    'velocity',
  ]);
  const read = (key: keyof SpringOptions, d: number) =>
    (o(key) as number | undefined) ?? d;
  const stiffness = read('stiffness', 100);
  const damping = read('damping', 10);
  const mass = read('mass', 1);
  const velocity = read('velocity', 0);
  for (const [name, v] of Object.entries({ stiffness, damping, mass })) {
    if (!Number.isFinite(v) || v <= 0) {
      throw buildError(`spring: ${name} must be a finite number > 0`);
    }
  }
  if (!Number.isFinite(velocity)) {
    throw buildError('spring: velocity must be a finite number');
  }
  const { u, envPos, envVel, peak } = springSolution(
    stiffness,
    damping,
    mass,
    velocity
  );
  const tPos = settle(envPos, POS_TOL, peak);
  const tVel = settle(envVel, VEL_TOL, peak);
  const seconds = Math.max(tPos, tVel);
  const ms = Math.max(1, Math.ceil(seconds * 1000));
  const total = ms / 1000;
  return tag((p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : 1 + u(p * total)), {
    warpable: false,
    springDuration: ms,
  });
}

interface SpringSolution {
  /** Displacement from 1 at time t (s). */
  u: (t: number) => number;
  /** Upper bounds of |u| and |u'|, decreasing after `peak`. */
  envPos: (t: number) => number;
  envVel: (t: number) => number;
  peak: number;
}

/** The exact solution of m u'' + c u' + k u = 0, u(0) = -1, u'(0) = v0. */
export function springSolution(
  k: number,
  c: number,
  m: number,
  v0: number
): SpringSolution {
  const w0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  if (Math.abs(zeta - 1) < 1e-9) {
    const A = -1;
    const B = v0 - w0;
    const u = (t: number) => Math.exp(-w0 * t) * (A + B * t);
    // g(t) = e^{-w t}(a + b t) peaks at 1/w - a/b for b > 0.
    const env = (a: number, b: number) => (t: number) =>
      Math.exp(-w0 * t) * (a + b * t);
    const pa = Math.abs(A);
    const pb = Math.abs(B);
    const va = Math.abs(B - w0 * A);
    const vb = w0 * Math.abs(B);
    const peakOf = (a: number, b: number) =>
      b > 0 ? Math.max(0, 1 / w0 - a / b) : 0;
    return {
      u,
      envPos: env(pa, pb),
      envVel: env(va, vb),
      peak: Math.max(peakOf(pa, pb), peakOf(va, vb)),
    };
  }
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const A = -1;
    const B = (v0 + zeta * w0 * A) / wd;
    const R = Math.hypot(A, B);
    return {
      u: (t) =>
        Math.exp(-zeta * w0 * t) *
        (A * Math.cos(wd * t) + B * Math.sin(wd * t)),
      envPos: (t) => R * Math.exp(-zeta * w0 * t),
      envVel: (t) => R * w0 * Math.exp(-zeta * w0 * t),
      peak: 0,
    };
  }
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - s);
  const r2 = -w0 * (zeta + s);
  const C2 = (v0 + r1) / (r2 - r1);
  const C1 = -1 - C2;
  return {
    u: (t) => C1 * Math.exp(r1 * t) + C2 * Math.exp(r2 * t),
    envPos: (t) =>
      Math.abs(C1) * Math.exp(r1 * t) + Math.abs(C2) * Math.exp(r2 * t),
    envVel: (t) =>
      Math.abs(r1 * C1) * Math.exp(r1 * t) +
      Math.abs(r2 * C2) * Math.exp(r2 * t),
    peak: 0,
  };
}

/** The smallest t >= peak with env(t) <= tol, for env decreasing after peak. */
function settle(env: (t: number) => number, tol: number, peak: number): number {
  if (env(peak) <= tol) return peak;
  let lo = peak;
  let hi = Math.max(peak * 2, 0.01);
  while (env(hi) > tol) {
    lo = hi;
    hi *= 2;
    if (hi > 1e7) throw buildError('spring: does not settle');
  }
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (env(mid) > tol) lo = mid;
    else hi = mid;
  }
  return hi;
}

/**
 * The earliest outer progress q in [0, 1] with ease(q) >= target, for a
 * non-decreasing ease. Used to map a time inside `warp()` back out (§5.4.3,
 * §5.8).
 */
export function easeInverse(ease: EaseFn, target: number): number {
  if (target <= 0) return 0;
  // At 1 too, the earliest crossing: a plateau at 1 reaches it early.
  if (target > 1) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 64; i++) {
    const mid = (lo + hi) / 2;
    if (ease(mid) >= target) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** The inner time of `warp(child, D, ease)` at outer time t (§5.2). */
export function warpForward(
  t: number,
  D: number,
  ease: (p: number) => number,
  dc: number
): number {
  if (t < 0) return t;
  if (t > D) return dc + t - D;
  return ease(t / D) * dc;
}

/** The earliest outer time at which `warp` reaches inner time u (§5.4.3). */
export function warpInverse(
  u: number,
  D: number,
  ease: (p: number) => number,
  dc: number
): number {
  if (u <= 0) return u;
  if (u > dc) return D + u - dc;
  if (dc === 0) return 0;
  return easeInverse(ease, u / dc) * D;
}
