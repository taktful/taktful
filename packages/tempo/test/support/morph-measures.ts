import {
  cutSide,
  matchRow,
  reversed,
  type Row,
  type Seg,
} from '../../src/morph-match.ts';
import { pointAt, segmentLength, type Cubic } from '../../src/path-geometry.ts';
import type { PathValue } from '../../src/values.ts';
import { checkOf } from './morph-helpers.ts';
import { SH } from './morph-shapes.ts';

/**
 * The measures of the matching's gates (§5.12, step 6b). Trigonometry is
 * allowed here: no result of a morph depends on it.
 */

export type Segs = readonly Seg[];
/** Two written ends, segment by segment. */
export interface Ends {
  readonly f: Segs;
  readonly t: Segs;
}
type Point = readonly [number, number];

const DEG = 180 / Math.PI;
const abs = Math.abs;
const at = (s: Seg, t: number): Point =>
  pointAt(s as Cubic, t) as unknown as Point;
const len = (s: Seg): number => segmentLength(s as Cubic);

/** The size of the shapes; distances are gated as fractions of it. */
export const D = 180;

/** A shape's segments after step 1, turned to run clockwise. */
export function cw(name: string): Segs {
  const f = checkOf(SH[name]!, SH['square']!).F[0]!;
  return f.area < 0 ? reversed(f.segs) : f.segs;
}

/** Both sides cut at a row's places. */
export const cutBoth = (F: Segs, T: Segs, row: Row): Ends => ({
  f: cutSide(
    F,
    row.map((e) => e[0]),
    true
  ),
  t: cutSide(
    T,
    row.map((e) => e[1]),
    true
  ),
});

/** The matched ends of two closed outlines that run the same way. */
export function matched(F: Segs, T: Segs, held = false, N = 128): Ends {
  const row = matchRow(F, T, held, N);
  if (!row) throw new Error('no row');
  return cutBoth(F, T, row);
}

/** The ends of one written pair of a pairing. */
export const endsOf = (p: {
  readonly f: { readonly segs: readonly Seg[] };
  readonly t: { readonly segs: readonly Seg[] };
}): Ends => ({ f: p.f.segs, t: p.t.segs });

export const lerp = (z: Ends, p: number): Segs =>
  z.f.map((s, i) => s.map((v, j) => v + (z.t[i]![j]! - v) * p));

export const toD = (s: Segs): string =>
  `M${s[0]![0]} ${s[0]![1]}` +
  s.map((c) => `C${c.slice(2).join(' ')}`).join('') +
  'Z';

/** Closed outlines as a captured path value. */
export const captured = (...subs: Segs[]): PathValue => ({
  type: 'path',
  css: null,
  subpaths: subs.map((segs) => ({
    segs: segs as readonly Cubic[],
    z: true,
    closed: true,
  })),
});

/** The value at quantile `p`, and `p` = 1 the largest. */
export function quantile(v: readonly number[], p: number): number {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
}

/** An outline's box, as its centre and half sizes. */
function box(s: Segs): readonly [number, number, number, number] {
  let a = Infinity;
  let b = Infinity;
  let c = -Infinity;
  let d = -Infinity;
  for (const g of s)
    for (let k = 0; k <= 16; k++) {
      const p = at(g, k / 16);
      a = Math.min(a, p[0]);
      c = Math.max(c, p[0]);
      b = Math.min(b, p[1]);
      d = Math.max(d, p[1]);
    }
  return [(a + c) / 2, (b + d) / 2, (c - a) / 2, (d - b) / 2];
}

/**
 * Spin: the best-fit rotation between corresponding points, each outline
 * scaled by its box, in degrees. Travel: their root-mean-square distance, in
 * percent of the half box.
 */
export function fit(z: Ends): { n: number; spin: number; travel: number } {
  const A = box(z.f);
  const B = box(z.t);
  let re = 0;
  let im = 0;
  let sum = 0;
  let W = 0;
  z.f.forEach((s, i) => {
    const w = len(s) + len(z.t[i]!);
    for (let k = 0; k < 8; k++) {
      const p = at(s, (k + 0.5) / 8);
      const r = at(z.t[i]!, (k + 0.5) / 8);
      const x = (p[0] - A[0]) / A[2];
      const y = (p[1] - A[1]) / A[3];
      const u = (r[0] - B[0]) / B[2];
      const v = (r[1] - B[1]) / B[3];
      re += w * (x * u + y * v);
      im += w * (x * v - y * u);
      sum += w * ((x - u) ** 2 + (y - v) ** 2);
      W += w;
    }
  });
  return {
    n: z.f.length,
    spin: Math.atan2(im, re) * DEG,
    travel: 100 * Math.sqrt(sum / W),
  };
}

/** The spin of a pair, unsigned. */
export const spin = (z: Ends): number => abs(fit(z).spin);

/**
 * Turns about (100, 100), in degrees: the mean drift, the largest turn at a
 * joint, over 100 points of every segment, and at joints over 88 px out, a
 * star's tips (−1 with none).
 */
export function turns(z: Ends): {
  drift: number;
  joints: number;
  points: number;
  tips: number;
} {
  const turn = (p: Point, r: Point): number => {
    const x = p[0] - 100;
    const y = p[1] - 100;
    const u = r[0] - 100;
    const v = r[1] - 100;
    return Math.atan2(x * v - y * u, x * u + y * v) * DEG;
  };
  const out = (p: Point): number => Math.hypot(p[0] - 100, p[1] - 100);
  const mid = (a: Point, b: Point): Point => [
    (a[0] + b[0]) / 2,
    (a[1] + b[1]) / 2,
  ];
  let sum = 0;
  let w = 0;
  let joints = 0;
  let points = 0;
  let tips = -1;
  z.f.forEach((s, i) => {
    const o = z.t[i]!;
    for (let j = 0; j < 100; j++) {
      const p = at(s, j / 100);
      const r = at(o, j / 100);
      const a = abs(turn(p, r));
      points = Math.max(points, a);
      if (j) continue;
      joints = Math.max(joints, a);
      if (Math.max(out(p), out(r)) > 88) tips = Math.max(tips, a);
    }
    let p = at(s, 0);
    let r = at(o, 0);
    for (let j = 1; j <= 128; j++) {
      const p1 = at(s, j / 128);
      const r1 = at(o, j / 128);
      const k =
        Math.hypot(p1[0] - p[0], p1[1] - p[1]) +
        Math.hypot(r1[0] - r[0], r1[1] - r[1]);
      sum += k * turn(mid(p, p1), mid(r, r1));
      w += k;
      p = p1;
      r = r1;
    }
  });
  return { drift: abs(sum / w), joints, points, tips };
}

/** The unit direction at a segment's start or end, from its first distinct point. */
function direction(s: Seg, end: boolean): Point | null {
  const k = end ? [6, 4, 2, 0] : [0, 2, 4, 6];
  const o = k[0]!;
  for (const i of k.slice(1)) {
    const x = (s[i]! - s[o]!) * (end ? -1 : 1);
    const y = (s[i + 1]! - s[o + 1]!) * (end ? -1 : 1);
    const l = Math.hypot(x, y);
    if (l > 1e-9) return [x / l, y / l];
  }
  return null;
}
const bend = (u: Point | null, v: Point | null): number =>
  u && v
    ? abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) *
      DEG
    : 0;

/**
 * The largest bend at p = ½ where both ends pass smoothly (under 1°), in
 * degrees. Pieces under 0.2% of the outline at both ends count as part of the
 * joint.
 */
export function kink(z: Ends): number {
  const n = z.f.length;
  const m = lerp(z, 0.5);
  const whole = (s: Segs): number => s.reduce((a, g) => a + len(g), 0);
  const lf = whole(z.f);
  const lt = whole(z.t);
  const tiny = z.f.map(
    (g, i) => len(g) / lf < 2e-3 && len(z.t[i]!) / lt < 2e-3
  );
  if (tiny.every(Boolean)) return 0;
  let worst = 0;
  for (let i = 0; i < n; i++) {
    if (tiny[i]) continue;
    let j = (i + 1) % n;
    while (tiny[j]) j = (j + 1) % n;
    const t = (w: Segs): number =>
      bend(direction(w[i]!, true), direction(w[j]!, false));
    if (t(z.f) < 1 && t(z.t) < 1) worst = Math.max(worst, t(m));
  }
  return worst;
}

/** `k` points of every segment. */
export const poly = (s: Segs, k: number): Point[] =>
  s.flatMap((g) => Array.from({ length: k }, (_, i) => at(g, i / k)));

/** Whether a closed polygon crosses itself. */
function selfCrossing(points: readonly Point[]): boolean {
  const P = points.filter((a, i) => {
    const b = points[(i + 1) % points.length]!;
    return Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-6;
  });
  const side = (a: Point, b: Point, d: Point): number =>
    (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
  const n = P.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (!i && j === n - 1) continue;
      const a = P[i]!;
      const b = P[i + 1]!;
      const d = P[j]!;
      const e = P[(j + 1) % n]!;
      if (
        side(a, b, d) * side(a, b, e) < -1e-6 &&
        side(d, e, a) * side(d, e, b) < -1e-6
      )
        return true;
    }
  return false;
}

/** Whether a contour crosses itself at p = ¼, ½ or ¾, seen with `k` chords a segment. */
export const crosses = (z: Ends, k: number): boolean =>
  [0.25, 0.5, 0.75].some((p) => selfCrossing(poly(lerp(z, p), k)));

/** The largest distance from a point of either polygon to the other's sides. */
export function apart(A: readonly Point[], B: readonly Point[]): number {
  const one = (P: readonly Point[], Q: readonly Point[]): number => {
    const n = Q.length;
    let far = 0;
    let start = 0;
    for (const a of P) {
      let d = Infinity;
      // A point nearer than the largest so far cannot raise it, so the walk
      // stops there; it starts where the last one ended.
      for (let j = 0; j < n && d > far; j++) {
        const i = (start + j) % n;
        const b = Q[i]!;
        const c = Q[i + 1 === n ? 0 : i + 1]!;
        const x = c[0] - b[0];
        const y = c[1] - b[1];
        const l = x * x + y * y;
        const g = l
          ? Math.max(
              0,
              Math.min(1, ((a[0] - b[0]) * x + (a[1] - b[1]) * y) / l)
            )
          : 0;
        const r = Math.hypot(a[0] - b[0] - g * x, a[1] - b[1] - g * y);
        if (r < d) {
          d = r;
          if (d <= far) start = i;
        }
      }
      if (d > far) far = d;
    }
    return far;
  };
  return Math.max(one(A, B), one(B, A));
}

/** How far the outlines of two morphs are apart, at most, at p = ¼, ½ and ¾. */
export const framesApart = (x: Ends, y: Ends, k = 24): number =>
  Math.max(
    ...[0.25, 0.5, 0.75].map((p) =>
      apart(poly(lerp(x, p), k), poly(lerp(y, p), k))
    )
  );
