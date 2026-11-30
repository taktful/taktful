import { resolveEase, type Ease } from './ease.ts';
import {
  arrayLength,
  buildError,
  isArray,
  notOrdinary,
  ownCopy,
  ownEntries,
  ownIndex,
  ownOptions,
  shownValue,
} from './errors.ts';
import {
  crossRoots,
  CUSP_ZERO,
  cuspPieces,
  derivative,
  hodograph,
  leaves,
  type Leaf,
  closingSliver,
  normalisePath,
  paramAtLength,
  pointAt,
  pow2Inverse,
  second,
  segmentLength,
  stopOf,
  type Cubic,
  type Hodograph,
} from './path-geometry.ts';
import { isTweenOption, type PropertyOptions } from './tween.ts';

export {
  morph,
  morphPlan,
  type FillRule,
  type Morph,
  type MorphOptions,
  type MorphPlan,
  type Orient,
} from './morph.ts';

/**
 * Path helpers (§5.12): `motionPath`, `drawPath` and `measurePath` return
 * tween vars and measurements computed in JavaScript at the call. They take
 * strings, numbers and points, never elements, so they read nothing (R2).
 * `motionPath`'s tracks are value maps (§4.3); `drawPath`'s are ordinary CSS
 * tracks.
 */

/** SVG path data, or at least two `[x, y]` points joined by cubics. */
export type PathSource = string | readonly (readonly [number, number])[];

export interface MeasureOptions {
  /** Through points only: how far the controls reach; default 1, 0 is straight lines. */
  curviness?: number;
}

export interface MotionPathOptions extends MeasureOptions {
  /** The parameter's start, a fraction of the length; default 0. */
  start?: number;
  /** The parameter's end; default 1. On a closed path, 2 goes round twice. */
  end?: number;
  /** `true` writes the tangent's angle in degrees; a number adds to it. */
  rotate?: boolean | number;
  /** Other keys for x, y and the angle: `['px', 'py']` or `['px', 'py', 'angle']`. */
  props?: readonly string[];
  /** Added to every point, in the target's coordinates; default `[0, 0]`. */
  offset?: readonly [number, number];
  /** A matrix `[a, b, c, d, e, f]` from the path's coordinates to the target's. */
  align?: readonly [number, number, number, number, number, number];
}

export interface PathPoint {
  readonly x: number;
  readonly y: number;
  /** The tangent's direction in degrees, unwrapped (§5.12). */
  readonly angle: number;
}

export interface PathMeasure {
  readonly length: number;
  /**
   * Ends in `Z`, or, for path data, its last point meets its first within
   * rounding (§5.12); a list of points closes by exact equality.
   */
  readonly closed: boolean;
  /** The point at the fraction `u` of the length, as `motionPath` gives it. */
  at(u: number): PathPoint;
}

export type Caps = 'butt' | 'round' | 'square';

export interface DrawPathOptions {
  /** The cap the stylesheet sets; default `'butt'`, which writes no `strokeLinecap`. */
  caps?: Caps;
  /** The three properties' ease; not given, they take the tween's ease or its default. */
  ease?: Ease;
  /** `false` sets no fill: no let-go at a full dash. Default true. */
  letGo?: boolean;
}

// --- Paths -------------------------------------------------------------------

/**
 * A segment: a cubic on `[t0, t1]`, which is `[0, 1]` but where a cusp splits
 * the cubic, so a cusp is always at a segment's end (§5.12).
 */
interface Seg {
  readonly s: Cubic;
  readonly h: Hodograph;
  readonly t0: number;
  readonly t1: number;
  /** `t0` and `t1` are cusps, where the tangent is `B″`'s one-sided limit. */
  readonly c0: boolean;
  readonly c1: boolean;
  /**
   * On a cubic that stops without reversing (`stopOf`), the tangent's one
   * direction, everywhere on it; otherwise null.
   */
  readonly stop: readonly [number, number] | null;
  /** The length before this segment. */
  readonly at: number;
  readonly L: number;
}

interface Shape {
  /** The segments of nonzero length, in path order, split at cusps. */
  readonly segs: readonly Seg[];
  readonly total: number;
  readonly closed: boolean;
}

const fail = (fn: string, why: string): never => {
  throw buildError(`${fn}: ${why}`);
};

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

function describe(path: unknown): string {
  if (typeof path === 'string') {
    return JSON.stringify(path.length > 60 ? path.slice(0, 57) + '...' : path);
  }
  return 'the path through the points';
}

/**
 * Cubics through points (§5.12): duplicates of the point before removed; a
 * list whose last point equals its first is closed, with indices modulo the
 * distinct points; otherwise the end controls lie on the chords.
 */
function throughPoints(
  fn: string,
  pts: readonly unknown[],
  k: number
): { cubics: Cubic[]; closed: boolean } {
  const list: [number, number][] = [];
  // The list and each point read once, as an array option is (§5.12): the
  // length once, each index once, so an accessor cannot answer the check
  // and the use differently, and a hole, which forEach skipped, is a point
  // of the wrong shape.
  const n0 = arrayLength(pts);
  for (let i = 0; i < n0; i++) {
    const raw = ownIndex(pts, i);
    // A hole, or undefined, is a missing point, as a missing array
    // keyframe is (Fable).
    if (raw === undefined) fail(fn, `point ${i} is missing`);
    const p = entries(raw, [2]);
    if (!p || !isFiniteNumber(p[0]) || !isFiniteNumber(p[1])) {
      fail(fn, `point ${i} must be [x, y] with finite numbers`);
    }
    const [x, y] = p as [number, number];
    const prev = list[list.length - 1];
    if (!prev || prev[0] !== x || prev[1] !== y) list.push([x, y]);
  }
  if (list.length < 2) fail(fn, 'needs at least two distinct points');
  const first = list[0]!;
  const last = list[list.length - 1]!;
  const closed = first[0] === last[0] && first[1] === last[1];
  if (closed) list.pop();
  const n = list.length;
  // Distinct coordinates, not entries: a list may visit a point again.
  if (closed && new Set(list.map(([x, y]) => `${x},${y}`)).size < 3) {
    fail(fn, 'a closed list of points needs at least three distinct points');
  }
  const P = (i: number): [number, number] =>
    closed ? list[((i % n) + n) % n]! : list[i]!;
  const dist = (a: [number, number], b: [number, number]): number => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    return Math.sqrt(dx * dx + dy * dy);
  };
  // The controls before and after point i.
  const before = (i: number): [number, number] => {
    const p = P(i);
    if (!closed && i === n - 1) {
      const q = P(i - 1);
      return [p[0] - (k * (p[0] - q[0])) / 3, p[1] - (k * (p[1] - q[1])) / 3];
    }
    const a = P(i - 1);
    const b = P(i + 1);
    const d0 = dist(a, p);
    const d1 = dist(p, b);
    const f = (k * d0) / (3 * (d0 + d1));
    return [p[0] - (b[0] - a[0]) * f, p[1] - (b[1] - a[1]) * f];
  };
  const after = (i: number): [number, number] => {
    const p = P(i);
    if (!closed && i === 0) {
      const q = P(1);
      return [p[0] + (k * (q[0] - p[0])) / 3, p[1] + (k * (q[1] - p[1])) / 3];
    }
    const a = P(i - 1);
    const b = P(i + 1);
    const d0 = dist(a, p);
    const d1 = dist(p, b);
    const f = (k * d1) / (3 * (d0 + d1));
    return [p[0] + (b[0] - a[0]) * f, p[1] + (b[1] - a[1]) * f];
  };
  const cubics: Cubic[] = [];
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const p = P(i);
    const q = P(i + 1);
    const c1 = after(i);
    const c2 = before(i + 1);
    cubics.push([p[0], p[1], c1[0], c1[1], c2[0], c2[1], q[0], q[1]]);
  }
  return { cubics, closed };
}

function shapeOf(fn: string, path: unknown, curviness: unknown): Shape {
  let cubics: readonly Cubic[];
  let closed: boolean;
  if (typeof path === 'string') {
    if (curviness !== undefined) {
      fail(fn, 'curviness is for a path through points, not path data');
    }
    if (path.trim() === '') fail(fn, 'the path is empty');
    const all = normalisePath(path);
    if (!all) {
      fail(fn, `${describe(path)} is not path data (SVG 2, §9.3.9)`);
    }
    // A subpath with no segment (a lone M) is not counted, as
    // getTotalLength() ignores it.
    const subs = all!.filter((sub) => sub.segs.length > 0);
    if (subs.length > 1) {
      fail(
        fn,
        `${describe(path)} has ${subs.length} subpaths; it takes one, since the move between subpaths is not on the path`
      );
    }
    if (subs.length === 0) fail(fn, `${describe(path)} has zero length`);
    const sub = subs[0]!;
    // Closed by Z, or by ends that meet within rounding (rule E, as morph
    // decides it): relative commands make exact equality luck of position.
    // Z's closing line is dropped when it is a sliver, as in morph's step 1,
    // since its direction is rounding noise.
    const { near, sliver } = closingSliver(sub.segs, sub.start, sub.z);
    cubics = sliver ? sub.segs.slice(0, -1) : sub.segs;
    const end = cubics[cubics.length - 1]!;
    closed = sub.z || near(end[6], end[7]);
  } else if (isArray(path)) {
    // Only undefined is unset: null is refused, not the default (§4.3).
    const k = curviness === undefined ? 1 : curviness;
    if (!isFiniteNumber(k) || k < 0) {
      fail(fn, `curviness must be a finite number >= 0, got ${shownValue(k)}`);
    }
    ({ cubics, closed } = throughPoints(fn, path, k as number));
  } else {
    return fail(
      fn,
      'a path is SVG path data or an array of [x, y] points; elements are not accepted (R2)'
    );
  }
  const segs: Seg[] = [];
  let total = 0;
  const tooLong = () =>
    fail(fn, `${describe(path)} has a length too large to measure`);
  for (const s of cubics) {
    const h = hodograph(s);
    // A cusp is a segment boundary, for measuring and for sampling; a cubic
    // that stops without reversing has none.
    const stop = stopOf(h);
    for (const { t0, t1, L, c0, c1 } of cuspPieces(s, h, stop !== null)) {
      if (!Number.isFinite(L)) tooLong();
      segs.push({ s, h, t0, t1, c0, c1, stop, at: total, L });
      total += L;
    }
  }
  if (total === 0) fail(fn, `${describe(path)} has zero length`);
  if (!Number.isFinite(total)) tooLong();
  return { segs, total, closed };
}

// --- Tangents ----------------------------------------------------------------

/** A linear map `[a, b, c, d]`: `(x, y) → (a x + c y, b x + d y)`. */
type Lin = readonly [number, number, number, number];

const DEG = 180 / Math.PI;

/** `x` as `[m, e]`, `x = m · 2^e` with `|m|` about 1 (`[0, 0]` for 0): exact. */
function frexp(x: number): [number, number] {
  if (x === 0) return [0, 0];
  const e = Math.max(-1000, Math.min(1000, Math.floor(Math.log2(Math.abs(x)))));
  return [x * 2 ** -e, e];
}

/** `m · 2^e`, by powers of two that stay finite. */
function ldexp(m: number, e: number): number {
  let x = m;
  let n = e;
  while (n > 1000) {
    x *= 2 ** 1000;
    n -= 1000;
  }
  while (n < -1000) {
    x *= 2 ** -1000;
    n += 1000;
  }
  return x * 2 ** n;
}

/**
 * `a·x + c·y` as `[m, e]` (`m · 2^e`, `|m|` about 1): each product's
 * exponent is kept apart from its significand, and the two are added at the
 * larger one, so no entries of mixed magnitude overflow or underflow on the
 * way. In the normal range it rounds as `a·x + c·y` does.
 */
function dot2(a: number, x: number, c: number, y: number): [number, number] {
  const [am, ae] = frexp(a);
  const [xm, xe] = frexp(x);
  const [cm, ce] = frexp(c);
  const [ym, ye] = frexp(y);
  const p = am * xm;
  const q = cm * ym;
  const pe = ae + xe;
  const qe = ce + ye;
  const e = p === 0 ? qe : q === 0 ? pe : Math.max(pe, qe);
  const [m, k] = frexp(ldexp(p, pe - e) + ldexp(q, qe - e));
  return [m, e + k];
}

/** `v` scaled by a power of two so its larger component is about 1. */
function unit2(v: readonly [number, number]): [number, number] {
  const big = Math.max(Math.abs(v[0]), Math.abs(v[1]));
  if (big === 0) return [0, 0];
  const k = pow2Inverse(big);
  return [v[0] * k, v[1] * k];
}

/**
 * The tangent's direction at `t`: `B′(t)`, or where that is zero the first
 * nonzero derivative, as the one-sided limit from the side given (§5.12).
 * Each derivative is taken from the control polygon's legs (Bernstein form),
 * so a control on its end point gives exactly zero there. Null only on a
 * segment that is a point, which shapes leave out.
 */
function direction(
  h: Hodograph,
  t: number,
  side: 'before' | 'after',
  cusp = false
): [number, number] | null {
  // At a cusp B′ is zero, whatever rounding leaves in it.
  const d = cusp ? ([0, 0] as [number, number]) : derivative(h, t);
  if (d[0] !== 0 || d[1] !== 0) return d;
  // B′(t + δ) ≈ B″(t) δ: the direction reverses across t.
  const dd = second(h, t);
  if (dd[0] !== 0 || dd[1] !== 0) {
    return side === 'after' ? dd : [-dd[0], -dd[1]];
  }
  // B′(t + δ) ≈ B‴ δ² / 2: the same direction on both sides.
  if (h.Ax !== 0 || h.Ay !== 0) return [h.Ax, h.Ay];
  return null;
}

/**
 * The angle of `v` mapped by `m`: each mapped component by `dot2`, then both
 * scaled by one power of two, so a matrix whose entries differ by 1e400
 * loses no component and the direction is exact.
 */
function angleOf(v: readonly [number, number], m: Lin | null): number {
  if (!m) return Math.atan2(v[1], v[0]) * DEG;
  const [xm, xe] = dot2(m[0], v[0], m[2], v[1]);
  const [ym, ye] = dot2(m[1], v[0], m[3], v[1]);
  const e = xm === 0 ? ye : ym === 0 ? xe : Math.max(xe, ye);
  return Math.atan2(ldexp(ym, ye - e), ldexp(xm, xe - e)) * DEG;
}

/** A difference of angles wrapped to (−180°, 180°]. */
function wrap(d: number): number {
  let w = d % 360;
  if (w <= -180) w += 360;
  else if (w > 180) w -= 360;
  return w;
}

/**
 * The turn at a jump (§5.12): wrapped to (−180°, 180°], and +180° within
 * 1e-9° of ±180°, since `atan2` can put an exact reversal an ulp to either
 * side.
 */
function jumpTurn(d: number): number {
  const w = wrap(d);
  return 180 - Math.abs(w) <= 1e-9 ? 180 : w;
}

/**
 * A leaf this short, relative to its parameter, is about 2⁸ ulps long. In
 * one-decimal paths a leaf is this short only near a cusp that was not found,
 * where `B′` is rounding noise for a span of doubles and each of its zeros
 * would be a jump of 180° of its own.
 */
const SHORT_LEAF = 2 ** -44;

/**
 * Runs of consecutive leaves that are collapsed or `SHORT_LEAF` long made
 * one collapsed leaf: one jump, its turn wrapped from the directions at the
 * run's two ends, whatever the noise inside it.
 */
function mergeShort(lv: readonly Leaf[]): Leaf[] {
  const out: Leaf[] = [];
  for (const leaf of lv) {
    const short =
      leaf.collapsed ||
      leaf.tb - leaf.ta <=
        SHORT_LEAF * Math.max(Math.abs(leaf.ta), Math.abs(leaf.tb));
    const last = out[out.length - 1];
    if (short && last?.collapsed) {
      out[out.length - 1] = { ta: last.ta, tb: leaf.tb, collapsed: true };
    } else out.push(short ? { ...leaf, collapsed: true } : leaf);
  }
  return out;
}

/**
 * A collapsed leaf, `[ta, tb]` on segment `k`, and `d`, the direction
 * before it, which points in `[ta, tb)` take.
 */
interface Span {
  readonly k: number;
  readonly ta: number;
  readonly tb: number;
  readonly d: readonly [number, number];
}

interface Table {
  readonly entries: Entry[];
  /** One lap's total turn, for a closed path. */
  readonly lap: number;
  /** The collapsed leaves, in path order. */
  readonly spans: Span[];
}

interface Entry {
  /** The segment's index and the parameter on it: the entry's place. */
  readonly k: number;
  readonly t: number;
  /** The length along the path, from its start. */
  readonly l: number;
  /** The unwrapped angle, in degrees. */
  readonly a: number;
}

/**
 * The tangent's direction on a segment. In the half nearer a cusp end `τ`,
 * `B′(t)` is `(t − τ)(B″(τ) + A (t − τ))`, its root at `τ` divided out, so
 * rounding leaves no noise in it however near `τ` the point is; at `τ` it is
 * `B″(τ)`'s one-sided limit. Where `B″(τ)` is within rounding of its terms
 * (`stillAt`), `B′` is `A (t − τ)²` there: a stop, not a reversal, with
 * `A`'s direction, `B‴`'s, on both sides. On a cubic that stops without
 * reversing (`stopOf`) the direction is the same everywhere.
 */
function segDirection(
  seg: Seg,
  t: number,
  side: 'before' | 'after'
): [number, number] {
  const { h, t0, t1 } = seg;
  if (seg.stop) return [seg.stop[0], seg.stop[1]];
  const half = (t1 - t0) / 2;
  const tau =
    seg.c0 && t - t0 <= half ? t0 : seg.c1 && t1 - t < half ? t1 : NaN;
  if (tau === tau) {
    const still = stillAt(h, tau);
    const dd = still ? [0, 0] : second(h, tau);
    const e = t - tau;
    const q: [number, number] = [dd[0]! + h.Ax * e, dd[1]! + h.Ay * e];
    if (q[0] !== 0 || q[1] !== 0) {
      // (t − τ) is ≥ 0 after a cusp at t0, ≤ 0 before one at t1; at a stop
      // A (t − τ) turns the same way, so both give A.
      return tau === t0 ? q : [-q[0], -q[1]];
    }
    if (still && (h.Ax !== 0 || h.Ay !== 0)) return [h.Ax, h.Ay];
  }
  const cusp = (t === t0 && seg.c0) || (t === t1 && seg.c1);
  return direction(h, t, side, cusp)!;
}

/**
 * Whether `B″(τ) = 6((1 − τ)(b − a) + τ(c − b))` is within rounding of its
 * terms in both components, `CUSP_ZERO` of `(1 − τ)(|a| + |b|) + τ(|b| +
 * |c|)`: then both components have a double root at `τ`, and the cubic
 * stops there without reversing.
 */
function stillAt(h: Hodograph, tau: number): boolean {
  const u = 1 - tau;
  const one = (a: number, b: number, c: number) =>
    Math.abs(u * (b - a) + tau * (c - b)) <=
    CUSP_ZERO *
      (u * (Math.abs(a) + Math.abs(b)) + tau * (Math.abs(b) + Math.abs(c)));
  return one(h.ax, h.bx, h.cx) && one(h.ay, h.by, h.cy);
}

/**
 * The unwrapping table (§5.12): in path order, each segment's start and end,
 * a point wherever the tangent has turned 90° since the previous entry
 * (found by bisection on the accumulated turning), and both sides of every
 * jump, a corner or a cusp, at the same place. Also one lap's total turn,
 * the seam's jump included, for a closed path.
 */
function turnTable(shape: Shape, m: Lin | null): Table {
  const entries: Entry[] = [];
  const spans: Span[] = [];
  let acc = 0;
  let prev: number | null = null; // the angle before the next leaf, as atan2 gives it
  let prevDir: readonly [number, number] = [0, 0]; // the direction prev is the angle of
  let startAngle = 0;
  shape.segs.forEach((seg, k) => {
    const { s, h, t0, t1 } = seg;
    const len = (t: number) =>
      t === t1
        ? seg.at + seg.L
        : t === t0
          ? seg.at
          : seg.at + segmentLength(s, t0, t);
    const push = (t: number, a: number) => entries.push({ k, t, l: len(t), a });
    const ang = (t: number, side: 'before' | 'after') =>
      angleOf(segDirection(seg, t, side), m);
    // Cusps are segment ends already; split the rest at the inflections. A
    // cubic that stops without reversing has one direction throughout.
    const bounds = seg.stop
      ? [t0, t1]
      : [t0, ...crossRoots(h).filter((t) => t > t0 && t < t1), t1];
    const pieces = bounds
      .slice(1)
      .map(
        (b, i) =>
          [bounds[i]!, b, i === 0 && seg.c0, b === t1 && seg.c1] as const
      );
    const found: Leaf[] = seg.stop
      ? [{ ta: t0, tb: t1, collapsed: false }]
      : leaves(h, pieces);
    mergeShort(found).forEach((leaf, i) => {
      const thA = ang(leaf.ta, 'after');
      // A collapsed leaf inside a segment is one jump at tb, from the
      // direction before ta to the one after tb, whatever the rounding noise
      // between (§5.12), and points in [ta, tb) take the direction before
      // ta. At the segment's start the corner before it stays a jump of its
      // own, its side after taken there.
      const fold = leaf.collapsed && leaf.ta !== t0;
      if (!fold) {
        if (prev === null) {
          acc = thA;
          startAngle = thA;
          push(t0, acc);
        } else if (thA !== prev) {
          // A jump: both sides at the same place.
          push(leaf.ta, acc);
          acc += jumpTurn(thA - prev);
          push(leaf.ta, acc);
        } else if (i === 0) {
          push(t0, acc);
        }
      }
      if (leaf.collapsed) {
        const from = fold ? prev! : thA;
        const fromDir = fold ? prevDir : segDirection(seg, leaf.ta, 'after');
        const dB = segDirection(
          seg,
          leaf.tb,
          leaf.tb === t1 ? 'before' : 'after'
        );
        const to = angleOf(dB, m);
        push(leaf.ta, acc);
        push(leaf.tb, acc);
        acc += jumpTurn(to - from);
        push(leaf.tb, acc);
        spans.push({ k, ta: leaf.ta, tb: leaf.tb, d: fromDir });
        prev = to;
        prevDir = dB;
        return;
      }
      const dB = segDirection(seg, leaf.tb, 'before');
      const thB = angleOf(dB, m);
      // Entries where the tangent has turned 90° since the last one.
      let a = leaf.ta;
      let accA = acc;
      let thStart = thA;
      for (;;) {
        const ref = entries[entries.length - 1]!.a;
        const at = (t: number) =>
          accA + wrap(angleOf(segDirection(seg, t, 'after'), m) - thStart);
        const accB = accA + wrap(thB - thStart);
        if (Math.abs(accB - ref) < 90) {
          acc = accB;
          break;
        }
        let lo = a;
        let hi = leaf.tb;
        for (let j = 0; j < 64; j++) {
          const mid = (lo + hi) / 2;
          if (!(mid > lo && mid < hi)) break;
          if (Math.abs(at(mid) - ref) >= 90) hi = mid;
          else lo = mid;
        }
        // Where the bisection ends on a break between adjacent doubles (a
        // cusp not found), both sides go in, so the table jumps where the
        // samples do.
        const sides = (accTo: number) => {
          const accLo = at(lo);
          if (Math.abs(accTo - accLo) > 45) push(lo, accLo);
        };
        if (hi === leaf.tb) {
          acc = accB;
          if (Math.abs(accB - ref) >= 90) {
            sides(accB);
            push(hi, acc);
          }
          break;
        }
        const accHi = at(hi);
        sides(accHi);
        push(hi, accHi);
        a = hi;
        accA = accHi;
        thStart = angleOf(segDirection(seg, hi, 'after'), m);
      }
      prev = thB;
      prevDir = dB;
    });
    push(t1, acc);
  });
  let lap = 0;
  if (shape.closed) lap = acc + jumpTurn(startAngle - prev!) - startAngle;
  return { entries, lap, spans };
}

// --- Evaluation --------------------------------------------------------------

interface Frame {
  readonly m: Lin | null;
  readonly e: number;
  readonly f: number;
}

interface Evaluator {
  /**
   * The point and angle at the fraction `u` (§5.12). On a closed path `u`
   * wraps and the angle accumulates `floor(u)` laps; on an open one, past an
   * end the end segment extends along its end tangent with the angle held.
   * With `arrive`, a whole `u` on a closed path takes the angle arriving at
   * the seam (lap `u − 1` at the end) instead of the one leaving it. Without
   * `angle` the angle is 0 and the unwrapping table is not built. Pure: the
   * result depends on its arguments alone, never on earlier calls.
   */
  (
    u: number,
    angle: boolean,
    arrive?: boolean
  ): { x: number; y: number; angle: number };
}

function evaluator(shape: Shape, frame: Frame): Evaluator {
  const { segs, total, closed } = shape;
  const mt = frame.m;
  let table: Table | null = null;
  const tableOf = () => (table ??= turnTable(shape, mt));
  const out = (px: number, py: number, angle: number) => {
    const { m, e, f } = frame;
    return m
      ? { x: m[0] * px + m[2] * py + e, y: m[1] * px + m[3] * py + f, angle }
      : { x: px + e, y: py + f, angle };
  };
  // Each segment's start as a fraction of the length, computed as a cusp's
  // fraction is (its length before, over the total), so a sample at that
  // fraction finds the segment after it: `u · total` can fall an ulp short.
  const starts = segs.map((s) => s.at / total);
  // The last segment starting at or before the fraction u on lap `laps`
  // (u − laps in [0, 1]). The start is placed on the lap, `laps + start`,
  // and compared with u itself: u − laps can round an ulp below a start
  // that u reaches, and `laps + s` never decreases as s grows. A whole u
  // is the seam, the first segment's start: `laps + s` rounds to u for a
  // start under half an ulp of u.
  const segIndexAt = (u: number, laps: number): number => {
    if (u === laps) return 0;
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (laps + starts[mid]! <= u) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  // The table's angle at the point at parameter t on segment k, at length
  // l: the entries around it are found by place, so the sample and the table
  // agree on the side of a jump whatever the inversion's residual, and the
  // angle between them is interpolated in length.
  const reference = (k: number, t: number, l: number): number => {
    const { entries } = tableOf();
    let lo = 0;
    let hi = entries.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const e = entries[mid]!;
      if (e.k < k || (e.k === k && e.t <= t)) lo = mid;
      else hi = mid - 1;
    }
    const a = entries[lo]!;
    const b = entries[lo + 1];
    if (!b || b.l <= a.l) return a.a;
    const x = Math.min(Math.max(l, a.l), b.l);
    return a.a + ((b.a - a.a) * (x - a.l)) / (b.l - a.l);
  };
  const unwrap = (theta: number, ref: number) =>
    theta + 360 * Math.round((ref - theta) / 360);
  // Point and raw direction at the fraction w = u − laps in [0, 1] of lap
  // `laps`: at a segment's start (a cusp, a corner) the side after it, at
  // the path's end the side before.
  const on = (w: number, u = w, laps = 0) => {
    const k = segIndexAt(u, laps);
    const seg = segs[k]!;
    const l = w * total;
    const want = Math.min(Math.max(l - seg.at, 0), seg.L);
    const t = paramAtLength(seg.s, seg.L, want, seg.t0, seg.t1);
    const p = pointAt(seg.s, t);
    const d = segDirection(seg, t, t === seg.t1 ? 'before' : 'after');
    return { p, d, k, t, l };
  };
  // The collapsed leaf whose [ta, tb) holds parameter t on segment k.
  const spanAt = (k: number, t: number): Span | undefined => {
    const { spans } = tableOf();
    let lo = 0;
    let hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const s = spans[mid]!;
      if (s.k < k || (s.k === k && s.tb <= t)) lo = mid + 1;
      else hi = mid;
    }
    const s = spans[lo];
    return s && s.k === k && s.ta <= t && t < s.tb ? s : undefined;
  };
  // The unwrapped angle at a point `on` gave, plus `extra` on the table's.
  // In a collapsed leaf, where B′ is rounding noise, the direction is the
  // one before it, so the angle jumps once, at its end, as the table does.
  const angleAt = (o: ReturnType<typeof on>, extra: number) => {
    const d = spanAt(o.k, o.t)?.d ?? o.d;
    return unwrap(angleOf(d, mt), reference(o.k, o.t, o.l) + extra);
  };
  return (u, angle, arrive = false) => {
    if (closed) {
      const laps = Math.floor(u);
      const o = on(u - laps, u, laps);
      const [px, py] = o.p;
      if (!angle) return out(px, py, 0);
      if (arrive && u === laps) {
        // The seam's side before: the end of lap u − 1.
        return out(px, py, angleAt(on(1), (laps - 1) * tableOf().lap));
      }
      return out(px, py, angleAt(o, laps * tableOf().lap));
    }
    if (u >= 0 && u <= 1) {
      const o = on(u);
      return out(o.p[0], o.p[1], angle ? angleAt(o, 0) : 0);
    }
    const atEnd = u > 1;
    const o = on(atEnd ? 1 : 0);
    const dist = (atEnd ? u - 1 : u) * total;
    const [dx, dy] = unit2(o.d);
    const n = Math.sqrt(dx * dx + dy * dy);
    return out(
      o.p[0] + (dx / n) * dist,
      o.p[1] + (dy / n) * dist,
      angle ? angleAt(o, 0) : 0
    );
  };
}

/**
 * A helper's options: an ordinary object (§4.3), read from its own
 * enumerable keys into a copy of no prototype, so an inherited option is
 * absent. A `Date`, `Map` or other built-in with internal slots has no own
 * keys and would read as all defaults, so it is refused, as an array, a
 * function and a revoked Proxy are. An option is unset only when absent or
 * `undefined`; `null` is a value, which the option's check refuses.
 */
function checkOptions(
  fn: string,
  options: unknown,
  allowed: readonly string[]
): Record<string, unknown> {
  if (options === undefined) return ownCopy(undefined);
  // A revoked Proxy is refused here, before Object.keys throws on it.
  const not =
    options !== null && typeof options === 'object'
      ? notOrdinary(options)
      : shownValue(options);
  if (not !== undefined) {
    return fail(fn, `options must be an object, got ${not}`);
  }
  return ownOptions(fn, options, allowed);
}

/**
 * An array option's entries when it has one of the `lengths`, a hole (or an
 * index the prototype supplies) as undefined, since every() skips holes;
 * undefined for anything else. The length is read once and tested first, so
 * a huge sparse array is not copied, and each index is read once (§5.12).
 */
const entries = (
  v: unknown,
  lengths: readonly number[]
): unknown[] | undefined => {
  if (!isArray(v)) return undefined;
  const n = arrayLength(v);
  return lengths.includes(n) ? ownEntries(v, undefined, n) : undefined;
};

// --- The helpers -------------------------------------------------------------

/**
 * A path's length, whether it is closed, and `at(u)`: the point and the
 * unwrapped angle at the fraction `u` of the length, as `motionPath` gives
 * them (§5.12). One subpath.
 */
export function measurePath(
  path: PathSource,
  options?: MeasureOptions
): PathMeasure {
  const fn = 'measurePath';
  const o = checkOptions(fn, options, ['curviness']);
  const shape = shapeOf(fn, path, o.curviness);
  const ev = evaluator(shape, { m: null, e: 0, f: 0 });
  return {
    length: shape.total,
    closed: shape.closed,
    at(u: number): PathPoint {
      if (!isFiniteNumber(u)) {
        throw new RangeError(
          `measurePath: at(u) takes a finite number, got ${String(u)}`
        );
      }
      return ev(u, true);
    },
  };
}

/**
 * Tween vars for motion along one subpath (§5.12): value maps whose
 * parameter runs from `start` to `end`, fractions of the length, with the
 * tween's ease. `x` and `y`, and `rotate` with the `rotate` option, or the
 * keys `props` names.
 */
export function motionPath(
  path: PathSource,
  options?: MotionPathOptions
): Record<string, PropertyOptions> {
  const fn = 'motionPath';
  const o = checkOptions(fn, options, [
    'start',
    'end',
    'rotate',
    'props',
    'offset',
    'align',
    'curviness',
  ]);
  const num = (k: string, d: number): number => {
    const v = o[k] === undefined ? d : o[k];
    if (!isFiniteNumber(v)) {
      fail(fn, `${k} must be a finite number, got ${shownValue(v)}`);
    }
    return v as number;
  };
  const start = num('start', 0);
  const end = num('end', 1);
  const rotate = o.rotate;
  if (
    rotate !== undefined &&
    typeof rotate !== 'boolean' &&
    !isFiniteNumber(rotate)
  ) {
    fail(
      fn,
      `rotate must be a boolean or a finite number, got ${shownValue(rotate)}`
    );
  }
  let keys = ['x', 'y', 'rotate'];
  let angle = rotate === true || isFiniteNumber(rotate);
  if (o.props !== undefined) {
    const p = entries(o.props, [2, 3]);
    if (
      !p ||
      !p.every((k) => typeof k === 'string' && k !== '') ||
      new Set(p).size !== p.length
    ) {
      return fail(
        fn,
        `props must be two or three distinct property names, got ${shownValue(o.props)}`
      );
    }
    for (const k of p as string[]) {
      if (isTweenOption(k))
        fail(fn, `props names ${JSON.stringify(k)}, a tween option`);
    }
    keys = p as string[];
    if (keys.length === 3) {
      if (rotate === false) {
        fail(fn, 'props names an angle key, but rotate is false');
      }
      angle = true;
    } else {
      // The angle's key is rotate here: it must not be one of the two.
      if (angle && keys.includes('rotate')) {
        fail(
          fn,
          'props names "rotate", which the rotate option writes the angle to; name the angle as a third key'
        );
      }
      keys.push('rotate');
    }
  }
  const pair = (k: string): [number, number] => {
    const v = entries(o[k], [2]);
    if (!v || !v.every(isFiniteNumber)) {
      return fail(
        fn,
        `${k} must be [x, y] with finite numbers, got ${shownValue(o[k])}`
      );
    }
    return v as [number, number];
  };
  const offset = o.offset === undefined ? [0, 0] : pair('offset');
  let m: Lin | null = null;
  let e = offset[0]!;
  let f = offset[1]!;
  if (o.align !== undefined) {
    const a = entries(o.align, [6]);
    if (!a || !a.every(isFiniteNumber)) {
      return fail(
        fn,
        `align must be a matrix [a, b, c, d, e, f] of finite numbers, got ${shownValue(o.align)}`
      );
    }
    const [ma, mb, mc, md, me, mf] = a as number[];
    // The determinant with each product's exponent kept apart (dot2), so
    // entries of mixed magnitude neither overflow nor underflow.
    if (dot2(ma!, md!, -mb!, mc!)[0] === 0) {
      fail(fn, 'align must be invertible: its determinant is 0');
    }
    m = [ma!, mb!, mc!, md!];
    e = me! + offset[0]!;
    f = mf! + offset[1]!;
  }
  const shape = shapeOf(fn, path, o.curviness);
  const ev = evaluator(shape, { m, e, f });
  // On a closed path, the higher of `start` and `end`, when whole, takes the
  // angle arriving at the seam, not the next lap's leaving it, so the last
  // frame going forwards, the first going backwards, and the fill there do
  // not snap (§5.12). At the lower one, floor already gives the arriving side.
  const top = Math.max(start, end);
  const arriveAt = shape.closed && start !== end && Number.isInteger(top);
  // The maps of one sample share their parameter: compute the point once.
  let lastU = NaN;
  let last = { x: 0, y: 0, angle: 0 };
  const at = (u: number) => {
    if (!isFiniteNumber(u)) {
      throw new RangeError(
        `motionPath: a map takes a finite number, got ${String(u)}`
      );
    }
    if (!Object.is(u, lastU)) {
      last = ev(u, angle, arriveAt && u === top);
      lastU = u;
    }
    return last;
  };
  const add = typeof rotate === 'number' ? rotate : 0;
  // Own properties, so a key such as __proto__ is a key, not the prototype.
  const vars: Record<string, PropertyOptions> = {};
  const put = (k: string, map: (u: number) => number) =>
    Object.defineProperty(vars, k, {
      value: { from: start, to: end, map },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  put(keys[0]!, (u) => at(u).x);
  put(keys[1]!, (u) => at(u).y);
  if (angle) put(keys[2]!, (u) => at(u).angle + add);
  return vars;
}

/**
 * The decimals drawPath() writes its dash with: the path's length is 1, and
 * a segment shorter than 1e-6 counts as length 0, for the dash and the cap.
 */
const DRAW_PRECISION = 6;

/** A segment `'a% b%'` or `[a, b]`, its ends snapped within 1e-6 of 0 and 1. */
function segment(which: string, v: unknown): [number, number] {
  const fn = 'drawPath';
  let a: number;
  let b: number;
  // The path grammar's number (§5.11): a point needs a digit after it.
  const NUM = '([+-]?(?:\\d*\\.\\d+|\\d+)(?:[eE][+-]?\\d+)?)';
  const m =
    typeof v === 'string'
      ? new RegExp(`^\\s*${NUM}%\\s+${NUM}%\\s*$`).exec(v)
      : null;
  // `[a, b]` read once into a copy (§5.12), which is checked and used.
  const e = m ? undefined : entries(v, [2]);
  if (m) {
    a = Number(m[1]) / 100;
    b = Number(m[2]) / 100;
  } else if (e && isFiniteNumber(e[0]) && isFiniteNumber(e[1])) {
    [a, b] = e as [number, number];
  } else {
    return fail(
      fn,
      `${which} must be 'a% b%' or [a, b] with 0 <= a <= b <= 1, got ${shownValue(v)}`
    );
  }
  const snap = (x: number) =>
    Math.abs(x) <= 1e-6 ? 0 : Math.abs(x - 1) <= 1e-6 ? 1 : x;
  a = snap(a);
  b = snap(b);
  if (!(a >= 0 && b <= 1 && a - b <= 1e-6)) {
    fail(
      fn,
      `${which} must have 0 <= a <= b <= 1, got [${a}, ${b}]` +
        (Number.isFinite(a) && Number.isFinite(b) ? '' : ' (not finite)')
    );
  }
  return [a, b];
}

/**
 * Property options for `to()` that draw a stroke from the segment `from`
 * to the segment `to` (§5.12), fractions of the length with
 * `pathLength="1"`: the dash and its offset, the cap switch around a dash
 * of length 0, and the let-go at a full dash, with the helper's own ease and
 * fill in each property's options.
 */
export function drawPath(
  from: string | readonly [number, number],
  to: string | readonly [number, number],
  options?: DrawPathOptions
): Record<string, PropertyOptions> {
  const fn = 'drawPath';
  const o = checkOptions(fn, options, ['caps', 'ease', 'letGo']);
  // Only undefined is unset: null is refused, not the default (§4.3).
  const caps = (o.caps === undefined ? 'butt' : o.caps) as Caps;
  if (caps !== 'butt' && caps !== 'round' && caps !== 'square') {
    fail(
      fn,
      `caps must be 'butt', 'round' or 'square', got ${shownValue(caps)}`
    );
  }
  if (o.letGo !== undefined && typeof o.letGo !== 'boolean') {
    fail(fn, `letGo must be a boolean, got ${shownValue(o.letGo)}`);
  }
  // Given, checked here as a track's ease is (§5.3.5), so a bad one is an
  // error naming drawPath, not a later one from to(). null is not unset: a
  // property's null ease would fall back to the tween's. Not given, the
  // properties carry none, and take the tween's ease or its default.
  const ease = o.ease as Ease | undefined;
  if (ease !== undefined) resolveEase(ease, fn, true);
  const [a0, b0] = segment('from', from);
  const [a1, b1] = segment('to', to);
  // A segment shorter than 1e-6 has length 0, for the dash and the cap.
  const len0 = b0 - a0 < 1e-6 ? 0 : b0 - a0;
  const len1 = b1 - a1 < 1e-6 ? 0 : b1 - a1;
  const full0 = a0 === 0 && b0 === 1;
  const full1 = a1 === 0 && b1 === 1;
  let fill: PropertyOptions['fill'];
  if (o.letGo !== false) {
    if (full0 && full1) fill = 'none';
    else if (full1) fill = 'backwards';
    else if (full0) fill = 'forwards';
  }
  const common: PropertyOptions = {
    ...(ease !== undefined && { ease }),
    ...(fill && { fill }),
  };
  const dash = (len: number) => `${len} 10`;
  const offset = (a: number) => (a === 0 ? 0 : -a);
  const vars: Record<string, PropertyOptions> = {
    // The dash is in units of the whole path (pathLength 1), so it is
    // written with 6 decimals whatever the tween's precision (§4.3): a step
    // of 1e-6 of the path, and a dash written 0 exactly while it is shorter
    // than the 1e-6 the cap's switch goes by, so a round or square cap
    // never draws a dot.
    strokeDasharray: {
      from: dash(len0),
      to: dash(len1),
      ...common,
      precision: DRAW_PRECISION,
    },
    strokeDashoffset: {
      from: offset(a0),
      to: offset(a1),
      ...common,
      precision: DRAW_PRECISION,
    },
    'attr:pathLength': { from: 1, to: 1, ...common },
  };
  if (caps !== 'butt') {
    vars.strokeLinecap =
      len0 === 0 && len1 === 0
        ? { from: 'butt', to: 'butt', ...common }
        : len0 === 0
          ? { from: 'butt', to: caps, switch: 1e-6 / len1, ...common }
          : len1 === 0
            ? { from: caps, to: 'butt', switch: 1 - 1e-6 / len0, ...common }
            : { from: caps, to: caps, ...common };
  }
  return vars;
}
