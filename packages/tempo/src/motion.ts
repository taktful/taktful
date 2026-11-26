import type { MapFn } from './anim.ts';
import {
  buildError,
  isFunction,
  notOrdinary,
  ownOptions,
  shownValue,
} from './errors.ts';
import { hash } from './hash.ts';
import type { PropertyOptions } from './tween.ts';

/**
 * The `tempo/motion` entry (§5.3.5): oscillations and ballistic motion as
 * value maps (§4.3). `wiggle()` and `squash()` return property options with
 * their own `ease: 'linear'` and `compose: 'add'`; `noise()` returns the map
 * itself; `physics()` returns `x` and `y` property options whose parameter
 * is the time in seconds. Each map is a formula of its parameter, computed
 * from the options, so a sample is O(1) at any time and live equals export
 * (R1). Random shapes draw from `hash`.
 */

export type WiggleType =
  'uniform' | 'easeOut' | 'easeInOut' | 'anticipate' | 'random';

export interface WiggleOptions {
  /** The largest offset, in the channel's unit; a finite number. */
  amplitude: number;
  /** Half-waves: an integer of at least 1; default 10. */
  wiggles?: number;
  /** The envelope and timing; default `'easeOut'`. */
  type?: WiggleType;
  /** Required with `type: 'random'`, and refused with any other type. */
  seed?: number;
}

export type SquashAxis = 'both' | 'x' | 'y';

export interface SquashOptions {
  /** How far `scaleY` drops at the first impact, in `[0, 1)`. */
  amount: number;
  /** Each pulse's half-width, a fraction of the tween, in `(0, 0.25/2.75]`; default 0.04. */
  width?: number;
  /** `'both'` (default) gives `scaleX` and `scaleY`; `'x'` or `'y'` one. */
  axis?: SquashAxis;
}

export interface NoiseOptions {
  /** The hash's seed (§5.3.5); a finite number. */
  seed: number;
  /** The bound of the map, `±amplitude`; a finite number. */
  amplitude: number;
  /** Lattice points per unit of the parameter (per second); finite, above 0. */
  frequency: number;
}

/** Property options whose value map is always there, for wrapping it. */
export type MappedOptions = PropertyOptions & { map: MapFn };

/** A finite number, or a pure function of the target's index and count giving one. */
export type PerTarget = number | ((i: number, n: number) => number);

export interface PhysicsOptions {
  /** px/s, within ±1e100; default 0. */
  velocity?: PerTarget;
  /** Of the velocity, in degrees: 0 along +x, 90 along +y (down); default 0. */
  angle?: PerTarget;
  /** px/s² at 90° (down), within ±1e100; default 0. */
  gravity?: PerTarget;
  /** px/s² at `accelerationAngle`, added to gravity, within ±1e100; default 0. */
  acceleration?: PerTarget;
  /** Degrees; default 0. */
  accelerationAngle?: PerTarget;
  /** Continuous drag, 1/s, from 0 to 1e100; default 0. */
  drag?: number;
  /**
   * ms, above 0 and at most 1e13; the tracks' duration. The parameter runs
   * to `duration / 1000`. The supported sample time is `|t| ≤ 1e10` s
   * after the ease, which is not enforced: an ease that overshoots either
   * end at the largest duration samples up to `2e10` s, computed as
   * anywhere else, with nothing promised there (§5.3.5).
   */
  duration: number;
}

// --- Shared ------------------------------------------------------------------

const fail = (fn: string, why: string): never => {
  throw buildError(`${fn}: ${why}`);
};

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** The options as an own copy (§4.3), with unknown keys refused. */
function optionsOf(
  fn: string,
  options: unknown,
  allowed: readonly string[]
): Record<string, unknown> {
  const not =
    options !== null && typeof options === 'object'
      ? notOrdinary(options)
      : shownValue(options);
  if (not !== undefined) fail(fn, `options must be an object, got ${not}`);
  // The keys are checked before any value is read.
  return ownOptions(fn, options, allowed);
}

/** A required finite number. */
function finite(fn: string, o: Record<string, unknown>, k: string): number {
  const v = o[k];
  if (!isFiniteNumber(v)) {
    fail(fn, `${k} must be a finite number, got ${shownValue(v)}`);
  }
  return v as number;
}

/** `6f⁵ − 15f⁴ + 10f³`, Perlin's fade: 0 and 1 at the ends, flat there. */
const fade = (f: number): number => f * f * f * (f * (f * 6 - 15) + 10);

/** `3p² − 2p³`. */
const smoothstep = (p: number): number => p * p * (3 - 2 * p);

/**
 * `w·p` as `[hi, lo]` with `hi + lo` exactly the product (Dekker's product,
 * without a fused multiply-add): `hi` is the rounded product and `lo` what
 * rounding lost. Exact for any finite `w` and `p` whose product neither
 * overflows nor comes near the subnormals.
 */
function exactProduct(w: number, p: number): [number, number] {
  const hi = w * p;
  const cw = 134217729 * w; // 2²⁷ + 1
  const wh = cw - (cw - w);
  const wl = w - wh;
  const cp = 134217729 * p;
  const ph = cp - (cp - p);
  const pl = p - ph;
  return [hi, wh * ph - hi + wh * pl + wl * ph + wl * pl];
}

/** `a + b` as `[s, e]` with `s + e` exactly the sum (Knuth's two-sum). */
function exactSum(a: number, b: number): [number, number] {
  const s = a + b;
  const bb = s - a;
  return [s, a - (s - bb) + (b - bb)];
}

/**
 * `sin(π·y)`, with `y` reduced to `[0, ½]` by exact steps first (`%`, and
 * `1 − r` and `r − 1` within a factor of two), so it is exactly 0 at whole
 * `y` and ±1 at half-whole `y`, however large.
 */
function sinPi(y: number): number {
  let sign = 1;
  if (y < 0) {
    y = -y;
    sign = -1;
  }
  let r = y % 2;
  if (r >= 1) {
    r -= 1;
    sign = -sign;
  }
  if (r > 0.5) r = 1 - r;
  return sign * Math.sin(Math.PI * r);
}

/**
 * `sin(π·(hi + lo))` for a phase held as two doubles, `|lo|` at most half
 * an ulp of `hi`: `hi` is reduced modulo 2 and folded into `[−½, ½]` by
 * exact steps (`%`, and `r ∓ 2`, `±1 − r` within a factor of two), `lo`
 * following the fold's sign, and only then are the two added, in one
 * rounding of a value in `[−1, 1]`. Adding `lo` to `hi % 2` first rounds
 * where the phase is near a whole number: `3 · (1/3)` is `1 − 2⁻⁵⁴`, and
 * `1 + (−2⁻⁵⁴)` is 1, a false zero, where the fold gives `2⁻⁵⁴`.
 */
function sinPiPair(hi: number, lo: number): number {
  let r = hi % 2;
  if (r > 1) r -= 2;
  else if (r < -1) r += 2;
  // sin(π·y) = sin(π·(±1 − y)). At ±½ with `lo` pointing outwards the fold
  // is taken too, so the sum stays inside [−½, ½], where its rounding step
  // is half that above ½.
  if (r > 0.5 || (r === 0.5 && lo > 0)) {
    r = 1 - r;
    lo = -lo;
  } else if (r < -0.5 || (r === -0.5 && lo < 0)) {
    r = -1 - r;
    lo = -lo;
  }
  return sinPi(r + lo);
}

/**
 * The carrier `sin(π·w·q)` for an integer `w`: the half-waves `w·q` are
 * taken from `exactProduct` and reduced by `sinPiPair` before π multiplies
 * them, so the zeros and peaks stay where they are for every `w` up to
 * 2⁵³ − 1, where `sin(Math.PI · w · q)` is off by `w·q` times π's rounding.
 */
function carrierAt(w: number, q: number): number {
  const [hi, lo] = exactProduct(w, q);
  return sinPiPair(hi, lo);
}

/**
 * `'anticipate'`'s half-waves `w·(1 − (1 − p)³)` as `[hi, lo]`, `hi + lo`
 * within about 2⁻⁵¹ of the cubic evaluated exactly from `p` and times `w`:
 * `1 − p`, its cube and `1 − q³` are carried as pairs of doubles (two-sum,
 * Dekker's product), each within about 2⁻¹⁰⁴, so their error times a `w`
 * up to 2⁵³ is a few 2⁻⁵³ of phase. In doubles `1 − q·q·q` rounds by 2⁻⁵³,
 * which `w = 2⁵³ − 1` turns into a whole half-wave or more.
 */
function anticipatePhase(w: number, p: number): [number, number] {
  const [qh, ql] = exactSum(1, -p);
  const [sh, se] = exactProduct(qh, qh);
  const sl = se + 2 * qh * ql; // q² = sh + sl, less ql²
  const [ch, ce] = exactProduct(sh, qh);
  const cl = ce + sh * ql + sl * qh; // q³ = ch + cl
  const [dh, de] = exactSum(1, -ch);
  const dl = de - cl; // 1 − q³ = dh + dl
  const [hi, lo] = exactProduct(w, dh);
  return exactSum(hi, lo + w * dl);
}

/** The options a wiggle or squash track takes besides its map. */
const OSCILLATION = { from: 0, to: 1, ease: 'linear', compose: 'add' } as const;

// --- wiggle ------------------------------------------------------------------

const WIGGLE_TYPES: readonly WiggleType[] = [
  'uniform',
  'easeOut',
  'easeInOut',
  'anticipate',
  'random',
];

/**
 * Property options for an oscillation about the value below (§5.3.5):
 * `amplitude · E(p) · C(p)` with the carrier `C(p) = sin(π·w·p)` and the
 * envelope `E` of `type`, `p` the track's linear progress, pinned to exactly
 * 0 at `p = 0` and `p = 1`. An `add` track with `ease: 'linear'`.
 *
 * The map is an offset, for a channel where `add` sums (`x`, `rotate`, a
 * plain object's number). An element's `scale`, `scaleX` and `scaleY` are
 * factors, where `add` multiplies, so the offset there would scale the
 * element to 0 at both ends: wrap it as a factor about 1,
 * `{ ...w, map: (p, i, n) => 1 + w.map(p, i, n) }`.
 */
export function wiggle(options: WiggleOptions): MappedOptions {
  const fn = 'wiggle';
  const o = optionsOf(fn, options, ['amplitude', 'wiggles', 'type', 'seed']);
  const amplitude = finite(fn, o, 'amplitude');
  const w = o.wiggles === undefined ? 10 : o.wiggles;
  // A safe integer: past 2⁵³ not every integer is a double, so "a whole
  // number of half-waves" means nothing there.
  if (!Number.isSafeInteger(w) || (w as number) < 1) {
    fail(
      fn,
      `wiggles must be an integer from 1 to 2^53 - 1, got ${shownValue(w)}`
    );
  }
  const type = (o.type === undefined ? 'easeOut' : o.type) as WiggleType;
  if (!WIGGLE_TYPES.includes(type)) {
    fail(
      fn,
      `type must be 'uniform', 'easeOut', 'easeInOut', 'anticipate' or 'random', got ${shownValue(type)}`
    );
  }
  let seed = 0;
  if (type === 'random') {
    if (o.seed === undefined) {
      fail(fn, "type 'random' needs a seed");
    }
    seed = finite(fn, o, 'seed');
  } else if (o.seed !== undefined) {
    fail(
      fn,
      `seed is only for type 'random', where heights are drawn; type ${JSON.stringify(type)} draws nothing`
    );
  }
  const n = w as number;
  const carrier = (p: number) => carrierAt(n, p);
  let shape: (p: number) => number;
  switch (type) {
    case 'uniform':
      shape = carrier;
      break;
    case 'easeOut':
      shape = (p) => (1 - smoothstep(p)) * carrier(p);
      break;
    case 'easeInOut':
      shape = (p) => sinPi(p) * carrier(p);
      break;
    case 'anticipate':
      shape = (p) => {
        const [hi, lo] = anticipatePhase(n, p);
        return -(1 - smoothstep(p)) * sinPiPair(hi, lo);
      };
      break;
    case 'random':
      // Each half-wave's height drawn from [½, 1), eased between the
      // carrier's peaks with fade, whose slope is 0 there. u = w·p − ½ is
      // taken from the exact product too, so k and f agree with the
      // carrier: at its peak u is whole, f is 0 and the height is mₖ.
      shape = (p) => {
        const [hi, lo] = exactProduct(n, p);
        const kh = Math.floor(hi);
        const v = hi - kh - 0.5 + lo;
        const kv = Math.floor(v);
        const k = kh + kv;
        const f = v - kv;
        const mk = 0.5 + 0.5 * hash(seed, k);
        const mk1 = 0.5 + 0.5 * hash(seed, k + 1);
        return (mk + (mk1 - mk) * fade(f)) * sinPiPair(hi, lo);
      };
      break;
  }
  // `+ 0` turns −0 into 0.
  const map: MapFn = (p) => (p === 0 || p === 1 ? 0 : amplitude * shape(p) + 0);
  return { ...OSCILLATION, map };
}

// --- squash ------------------------------------------------------------------

/** `outBounce`'s first three impacts, and the height of the fall before each. */
const IMPACTS: readonly (readonly [number, number])[] = [
  [1 / 2.75, 1],
  [2 / 2.75, 0.25],
  [2.5 / 2.75, 0.0625],
];

/** The largest `width`: the pulses neither overlap nor pass `p = 1`. */
const MAX_WIDTH = 0.25 / 2.75;

/**
 * `scaleX` and `scaleY` options (or one, by `axis`) that squash at the
 * first three impacts of `outBounce` (§5.3.5): `scaleY = 1 − amount·P(p)`
 * and `scaleX = 1 + amount·P(p)`, `P` a raised cosine of half-width `width`
 * at each impact scaled by the fall before it; exactly 1 at both ends.
 * `add` tracks with `ease: 'linear'`.
 *
 * The maps are factors, for an element's `scaleX` and `scaleY`, where
 * `add` multiplies. On a plain object's `scaleX` or `scaleY`, a number
 * where `add` sums, a factor would add 1 at both ends: take it as an
 * offset, `{ ...o, map: (p, i, n) => o.map(p, i, n) - 1 }` for each `o`.
 */
export function squash(options: SquashOptions): {
  scaleX?: MappedOptions;
  scaleY?: MappedOptions;
} {
  const fn = 'squash';
  const o = optionsOf(fn, options, ['amount', 'width', 'axis']);
  const amount = finite(fn, o, 'amount');
  if (!(amount >= 0 && amount < 1)) {
    fail(
      fn,
      `amount must be in [0, 1), so scaleY stays positive, got ${amount}`
    );
  }
  const width = o.width === undefined ? 0.04 : o.width;
  if (!isFiniteNumber(width) || !(width > 0 && width <= MAX_WIDTH)) {
    fail(
      fn,
      `width must be in (0, 0.25/2.75], so the pulses do not overlap and the last ends by p = 1, got ${shownValue(width)}`
    );
  }
  const axis = (o.axis === undefined ? 'both' : o.axis) as SquashAxis;
  if (axis !== 'both' && axis !== 'x' && axis !== 'y') {
    fail(fn, `axis must be 'both', 'x' or 'y', got ${shownValue(axis)}`);
  }
  const wd = width as number;
  const pulse = (p: number): number => {
    let sum = 0;
    for (const [c, h] of IMPACTS) {
      const d = p - c;
      if (Math.abs(d) < wd) sum += h * 0.5 * (1 + Math.cos((Math.PI * d) / wd));
    }
    return sum;
  };
  // Pinned at the ends as wiggle is, a guard only: at the largest width
  // |1 − 2.5/2.75| rounds above 0.25/2.75, so P(1) is already 0.
  const vars: { scaleX?: MappedOptions; scaleY?: MappedOptions } = {};
  if (axis !== 'y') {
    vars.scaleX = {
      ...OSCILLATION,
      map: (p) => (p === 0 || p === 1 ? 1 : 1 + amount * pulse(p)),
    };
  }
  if (axis !== 'x') {
    vars.scaleY = {
      ...OSCILLATION,
      map: (p) => (p === 0 || p === 1 ? 1 : 1 - amount * pulse(p)),
    };
  }
  return vars;
}

// --- noise -------------------------------------------------------------------

/**
 * 1D gradient noise as a value map (§5.3.5), for a track whose parameter is
 * in seconds: with `u = s·frequency`, `k = floor(u)`, `f = u − k` and
 * `gₖ = 2·hash(seed, k) − 1`, it is
 * `2·amplitude·(gₖ·f + (gₖ₊₁·(f − 1) − gₖ·f)·fade(f))`, in `±amplitude`,
 * 0 at every whole `u`. `k` is a floor of a product, never accumulated, so
 * a sample an hour in is as exact as one a second in. From `|u| = 2⁵²` on
 * every double is a lattice point and the noise is 0.
 *
 * The value is an offset, for a channel where `add` sums; on an element's
 * `scale`, `scaleX` or `scaleY`, a factor, wrap it about 1:
 * `(s, i, n) => 1 + m(s, i, n)`.
 */
export function noise(options: NoiseOptions): MapFn {
  const fn = 'noise';
  const o = optionsOf(fn, options, ['seed', 'amplitude', 'frequency']);
  const seed = finite(fn, o, 'seed');
  const amplitude = finite(fn, o, 'amplitude');
  const frequency = finite(fn, o, 'frequency');
  if (!(frequency > 0)) {
    fail(fn, `frequency must be above 0, got ${frequency}`);
  }
  return (s) => {
    const u = s * frequency;
    // From 2⁵² on every double is whole, so every u is a lattice point,
    // where the noise is 0; so is it where u is not finite, which hash
    // would refuse.
    if (!(Math.abs(u) < 2 ** 52)) return 0;
    const k = Math.floor(u);
    const f = u - k;
    const gk = 2 * hash(seed, k) - 1;
    const gk1 = 2 * hash(seed, k + 1) - 1;
    let bracket: number;
    if (f > 0.5) {
      // The half of the cell next to k + 1 is evaluated from there, mirrored
      // (fade(f) = 1 − fade(1 − f)): f1 = u − (k + 1) is exact, being within
      // a factor of two of u or taken from 0, where f rounds next to 1
      // (u = −5e-21 gives f = 1, and the noise would be 0).
      const f1 = u - (k + 1);
      const gf1 = gk1 * f1;
      bracket = gf1 + (gk * f - gf1) * fade(-f1);
    } else {
      const gf = gk * f;
      bracket = gf + (gk1 * (f - 1) - gf) * fade(f);
    }
    // The bracket is in [−½, ½], so amplitude · (2 · bracket) is within
    // ±amplitude and never overflows, where 2 · amplitude can; doubling is
    // exact, so the value is the same double as 2·amplitude·bracket elsewhere.
    return amplitude * (2 * bracket) + 0;
  };
}

// --- physics -----------------------------------------------------------------

/**
 * The supported range (§5.3.5), refused past at build: velocities and
 * accelerations within ±1e100, a drag from 0 to 1e100 and a duration up to
 * 1e13 ms, so the duration's `t` is up to 1e10 s (an ease that overshoots
 * samples past it, which is not refused). Inside it, at `|t| ≤ 1e10` (a
 * negative `t` takes the same steps at `−t`), no step below overflows:
 * `y`'s acceleration, gravity plus acceleration, is up to 2e100, so
 * `v₀·t` is at most 1e110, `a·t·(t·φ₂)` 1e120, `v₀/k` 1e110 (`k ≥ 1e-10`
 * where it is taken, `k·t ≥ 1`) and `a·(t·g)/k` about 8.5e119 (`k·t ≥ ½`,
 * where `t·g/k ≤ 0.43·t²`). There is no lower bound: a step whose value
 * falls below the normal range rounds by at most 2⁻¹⁰⁷⁵, and the steps
 * after it scale that by at most `t²/2 = 5e19` (a projected acceleration
 * below the normal range, multiplied by `t·(t·φ₂)`), so that rounding
 * moves the value by at most about 1.2e-304 itself; a later sum it puts on
 * a rounding midpoint can round the other way, one ulp of the value.
 */
const MAX_MAGNITUDE = 1e100;
const MAX_DURATION = 1e13;

/**
 * `φ₂(z) = (z + expm1(−z))/z²` by its series, `Σ (−z)ⁿ/(n + 2)!` for n
 * from 0 to 14, for `0 ≤ z < ½`, where the closed form cancels (at
 * `z = 0.01` it is 1.4e-14 off); the first omitted term is below 1e-19.
 */
function phi2Series(z: number): number {
  let sum = 0;
  for (let n = 14; n >= 0; n--) sum = PHI2_TERMS[n]! + -z * sum;
  return sum;
}

/** `1/(n + 2)!` for n from 0 to 14. */
const PHI2_TERMS: readonly number[] = Array.from({ length: 15 }, (_, n) => {
  let f = 1;
  for (let j = 2; j <= n + 2; j++) f *= j;
  return 1 / f;
});

/** Below this `z`, `φ₂` is taken from its series. */
const PHI2_SERIES_BELOW = 0.5;

/**
 * The displacement on one axis, `v·t·φ₁(z) + a·t²·φ₂(z)` with `z = k·t`
 * (§5.3.5), for `t ≥ 0` (so `z ≥ 0`; before launch the caller takes it at
 * `−t` and negates it), the two terms in forms that neither cancel nor,
 * inside the supported range, overflow:
 *
 * - `v·t·φ₁` is `v·(t·φ₁(z))` for `z < 1`, `t·φ₁ ≤ t`, and
 *   `(v·(−expm1(−z)))/k` from `z = 1` on, so a `z` past the doubles gives
 *   `v/k`, not `t·(1/∞)`;
 * - `a·t²·φ₂` is `(a·t)·(t·φ₂(z))` by the series for `z < ½`, and
 *   `(a·(t·g))/k` with `g = 1 + expm1(−z)/z` from `z = ½` on, `t·g ≤ t`,
 *   so `t²` never forms.
 */
function displacement(v: number, a: number, k: number, t: number): number {
  const z = k * t;
  const d1 =
    z < 1
      ? v * (t * (z === 0 ? 1 : -Math.expm1(-z) / z))
      : (v * -Math.expm1(-z)) / k;
  const d2 =
    z < PHI2_SERIES_BELOW
      ? a * t * (t * phi2Series(z))
      : (a * (t * (1 + Math.expm1(-z) / z))) / k;
  return d1 + d2;
}

/**
 * `cos` and `sin` of an angle in degrees: reduced around the nearest
 * multiple of 90° in degrees first, exactly, so only what is left, within
 * ±45°, is turned into radians. So a multiple of 90° gives 0, 1 and −1
 * exactly (gravity, at 90°, adds nothing to x, and a launch along an axis
 * stays on it), and an angle near one keeps its small offset, where
 * `359.99999999999994·π/180` is off by the rounding of `2π`.
 */
function cosSin(deg: number): [number, number] {
  const r = deg % 360;
  // |r − 90·n| ≤ 45, so where n is not 0, r and 90·n are within a factor
  // of two and the subtraction is exact.
  const n = Math.round(r / 90);
  const d = r - 90 * n;
  let c = 1;
  let s = 0;
  if (d !== 0) {
    const a = (d * Math.PI) / 180;
    c = Math.cos(a);
    s = Math.sin(a);
  }
  // cos and sin of d + 90°·n; `0 − x` is 0, not −0, where x is 0.
  switch ((((n % 4) + 4) % 4) as 0 | 1 | 2 | 3) {
    case 0:
      return [c, s];
    case 1:
      return [0 - s, c];
    case 2:
      return [0 - c, 0 - s];
    case 3:
      return [s, 0 - c];
  }
}

const PER_TARGET = [
  'velocity',
  'angle',
  'gravity',
  'acceleration',
  'accelerationAngle',
] as const;

/** A velocity's or an acceleration's magnitude past the supported range. */
const outOfRange = (name: string, v: number): boolean =>
  name !== 'angle' &&
  name !== 'accelerationAngle' &&
  Math.abs(v) > MAX_MAGNITUDE;

/**
 * `x` and `y` property options for ballistic motion with continuous drag
 * (§5.3.5): `add` tracks over `duration` ms with `ease: 'linear'` whose
 * parameter is the time in seconds since the track's start, from 0 to
 * `duration / 1000`, and whose map is the displacement
 * `v₀·t·φ₁(k·t) + a·t²·φ₂(k·t)` on each axis; before launch, at a `t`
 * below 0 from an ease that dips, it is that motion mirrored through the
 * launch point, `−x(−t)`, with the same value and velocity at 0. The
 * options are refused outside the supported range; the sample time
 * `|t| ≤ 1e10` s it supports is after the ease and not enforced (an ease
 * that overshoots samples past it).
 */
export function physics(options: PhysicsOptions): {
  x: MappedOptions;
  y: MappedOptions;
} {
  const fn = 'physics';
  const o = optionsOf(fn, options, [...PER_TARGET, 'drag', 'duration']);
  const given: Record<string, PerTarget> = {};
  for (const k of PER_TARGET) {
    const v = o[k] === undefined ? 0 : o[k];
    if (!isFiniteNumber(v) && !isFunction(v)) {
      fail(
        fn,
        `${k} must be a finite number or a function of the target's index, got ${shownValue(v)}`
      );
    }
    if (typeof v === 'number' && outOfRange(k, v)) {
      fail(fn, `${k} must be within ±1e100, the supported range, got ${v}`);
    }
    given[k] = v as PerTarget;
  }
  const drag = o.drag === undefined ? 0 : o.drag;
  if (!isFiniteNumber(drag) || !(drag >= 0 && drag <= MAX_MAGNITUDE)) {
    fail(
      fn,
      `drag must be a number from 0 to 1e100, one for all targets, got ${shownValue(drag)}`
    );
  }
  if (o.duration === undefined) fail(fn, 'duration is required, in ms');
  const duration = finite(fn, o, 'duration');
  if (!(duration > 0 && duration <= MAX_DURATION)) {
    fail(
      fn,
      `duration must be above 0 and at most 1e13 ms, the supported range, got ${duration}`
    );
  }
  const k = drag as number;
  // A function is called at each sample, with the index and count, and
  // must give a finite number, in the supported range for a velocity or an
  // acceleration; anything else fails the map (§4.3).
  const read = (name: string, i: number, n: number): number => {
    const v = given[name]!;
    if (typeof v === 'number') return v;
    const r: unknown = v(i, n);
    if (!isFiniteNumber(r)) {
      throw new RangeError(
        `physics: ${name}(${i}, ${n}) gave ${shownValue(r)}, not a finite number`
      );
    }
    if (outOfRange(name, r)) {
      throw new RangeError(
        `physics: ${name}(${i}, ${n}) gave ${r}, outside ±1e100, the supported range`
      );
    }
    return r;
  };
  // The x and y maps of one sample share their parameter and target, so
  // the last sample's axes are kept and reused for the same (t, i, n): a
  // best-effort saving, as samples of other targets or times in between
  // replace it; the functions are pure, so a repeat call gives the same.
  let lastT = NaN;
  let lastI = NaN;
  let lastN = NaN;
  let last: [number, number] = [0, 0];
  const at = (t: number, i: number, n: number): [number, number] => {
    if (Object.is(t, lastT) && i === lastI && n === lastN) return last;
    const v0 = read('velocity', i, n);
    const [vc, vs] = cosSin(read('angle', i, n));
    const g = read('gravity', i, n);
    const acc = read('acceleration', i, n);
    const [ac, as] = cosSin(read('accelerationAngle', i, n));
    // Before launch the motion is the one after it mirrored through the
    // launch point, −displacement(−t) (§5.3.5), so −t > 0 takes the
    // forward arithmetic; `t < 0` is false at −0, which takes the forward
    // form, 0 there too.
    const vx = v0 * vc;
    const vy = v0 * vs;
    const ax = acc * ac;
    const ay = g + acc * as;
    const x = t < 0 ? -displacement(vx, ax, k, -t) : displacement(vx, ax, k, t);
    const y = t < 0 ? -displacement(vy, ay, k, -t) : displacement(vy, ay, k, t);
    lastT = t;
    lastI = i;
    lastN = n;
    // `+ 0` turns −0 into 0.
    last = [x + 0, y + 0];
    return last;
  };
  const common = {
    from: 0,
    to: duration / 1000,
    duration,
    ease: 'linear',
    compose: 'add',
  } as const;
  return {
    x: { ...common, map: (t, i, n) => at(t, i, n)[0] },
    y: { ...common, map: (t, i, n) => at(t, i, n)[1] },
  };
}
