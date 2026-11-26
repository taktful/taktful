/**
 * Path geometry in JavaScript (§5.12): SVG path data normalised to absolute
 * cubic segments, the length of a segment by adaptive Gauss–Legendre
 * quadrature, and the parameter at a length by Newton's method kept inside
 * a bisection bracket. The path helpers use it, and morphing will (FEATURES.md
 * §4.4), so it knows nothing of tracks.
 *
 * The algorithm is part of the output: its nodes, summation order,
 * tolerances and arc split are kept from version to version, so two versions
 * give the same values on one engine (§5.12, §2 of FEATURES.md). Lengths use
 * only `+ − × ÷` and `Math.sqrt`, which are correctly rounded; arcs use
 * `sin`, `cos`, `tan` and `atan2`, which are not.
 */

import { parsePathData, type PathGrammarOptions } from './shader-path.ts';

/** A cubic segment's control points: `x0 y0 x1 y1 x2 y2 x3 y3`, absolute. */
export type Cubic = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface Subpath {
  readonly start: readonly [number, number];
  readonly segs: readonly Cubic[];
  /** Ended by `Z` (closepath). */
  readonly z: boolean;
}

/** The largest angle an arc's cubic spans: 90°. */
const MAX_ARC = Math.PI / 2;

/**
 * An elliptical arc (SVG 2, B.2.4 and B.2.5) from (x1, y1) to (x2, y2) as
 * cubics of at most 90° each, the last ending exactly at (x2, y2). A zero
 * radius is a line; the caller leaves out an arc to its own start.
 */
function arcToCubics(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  phi: number,
  fa: number,
  fs: number,
  x2: number,
  y2: number
): number[][] {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const xp = c * dx + s * dy;
  const yp = -s * dx + c * dy;
  // (xp/rx)², not xp²/rx², which underflows for a tiny radius; where the sum
  // overflows, its square root scaled by the larger term.
  let ux = xp / rx;
  let uy = yp / ry;
  if (!Number.isFinite(ux) || !Number.isFinite(uy)) {
    // Radii so small the quotient overflows: the arc is scaled up to reach
    // its end anyway, so only their ratio matters. Both are scaled by one
    // power of two, 2^e, to under a quarter of the chord's larger half,
    // which keeps lam above 1. The factor itself can overflow (radii of
    // 1e-308 on a chord of 1e9), so it is applied in steps of at most
    // 2^1000; each is exact.
    const half = Math.max(Math.abs(xp), Math.abs(yp));
    let e =
      Math.floor(Math.log2(half)) - 3 - Math.floor(Math.log2(Math.max(rx, ry)));
    while (e > 0) {
      const step = 2 ** Math.min(e, 1000);
      rx *= step;
      ry *= step;
      e -= 1000;
    }
    ux = xp / rx;
    uy = yp / ry;
    // Still infinite: the radii's ratio is beyond about 1e300, and the
    // corrected radii, and so the arc's length, overflow. One cubic through
    // infinite controls measures as too long, as huge points do.
    if (!Number.isFinite(ux) || !Number.isFinite(uy)) {
      return [[Infinity, Infinity, Infinity, Infinity, x2, y2]];
    }
  }
  const lam = ux * ux + uy * uy;
  if (lam > 1) {
    const big = Math.max(Math.abs(ux), Math.abs(uy));
    const root = Number.isFinite(lam)
      ? Math.sqrt(lam)
      : big * Math.sqrt((ux / big) ** 2 + (uy / big) ** 2);
    rx *= root;
    ry *= root;
  }
  // The centre's offset from the chord's midpoint is √q in the unit circle's
  // frame, q = (1 − Λ)/Λ, computed as num / den. Where the radii just fit
  // (a semicircle), q is rounding noise and the centre about √noise off: a
  // circle of two half-arcs was cut into 4, 5 or 6 cubics as it fell. The
  // noise has three parts. Λ's own products and quotients round by about
  // 2⁻⁵¹·Λ, which 1e-13·Λ covers. The ends' rounding carries in as about
  // 2⁻⁵¹·|coordinate|/r, past 1e-13 some 225 radii from the origin: eLam
  // bounds it to first order. Each end coordinate is within 2⁻⁵³ of itself
  // of what was written, and dx's subtraction rounds by 2⁻⁵³ of |x1 − x2|,
  // so dx is within ex = 2⁻⁵²·max(|x1|, |x2|), and dy within ey; the
  // rotation adds its products' and sum's rounding, 2⁻⁵² of the sum of the
  // products' sizes. The third part is the rotation's angle, within about
  // ε·(1 + |φ|) (it matters on thin ellipses turned 180°). Dividing by the
  // radii and squaring doubles each relative error, weighted by |ux| and
  // |uy|. So for Λ ≥ 1 (radii scaled
  // up to fit) the centre is the midpoint exactly, and for Λ < 1 the offset
  // is 0 when 1 − Λ ≤ 1e-13·Λ + 4·eLam. The multiple 4 was measured: 1, 2
  // and 8 also made every two-half-arc circle tested 4 cubics.
  let co = 0;
  if (lam < 1) {
    const eps = 2 ** -52;
    const ex = eps * Math.max(Math.abs(x1), Math.abs(x2));
    const ey = eps * Math.max(Math.abs(y1), Math.abs(y2));
    // cos φ and sin φ are within about ε·(1 + |φ|) of the rotation by the
    // angle written: φ in radians rounds by ε/2 of itself, and each of
    // Math.cos and Math.sin by about ε/2. A rotation turned by δ moves x₁′
    // by δ·y₁′ and y₁′ by δ·x₁′.
    const ephi = eps * (1 + Math.abs(phi));
    const exp =
      Math.abs(c) * ex +
      Math.abs(s) * ey +
      eps * (Math.abs(c * dx) + Math.abs(s * dy)) +
      ephi * Math.abs(yp);
    const eyp =
      Math.abs(s) * ex +
      Math.abs(c) * ey +
      eps * (Math.abs(s * dx) + Math.abs(c * dy)) +
      ephi * Math.abs(xp);
    const eLam = 2 * ((Math.abs(ux) * exp) / rx + (Math.abs(uy) * eyp) / ry);
    if (1 - lam > 1e-13 * lam + 4 * eLam) {
      const num = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
      const den = rx * rx * yp * yp + ry * ry * xp * xp;
      const q = num / den;
      // q is NaN only where both underflow, on an arc too small to have a
      // centre off its chord.
      co = q > 0 ? Math.sqrt(q) : 0;
    }
  }
  if (fa === fs) co = -co;
  const cxp = (co * rx * yp) / ry;
  const cyp = (-co * ry * xp) / rx;
  const cx = c * cxp - s * cyp + (x1 + x2) / 2;
  const cy = s * cxp + c * cyp + (y1 + y2) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number): number =>
    Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let dt = ang(
    (xp - cxp) / rx,
    (yp - cyp) / ry,
    (-xp - cxp) / rx,
    (-yp - cyp) / ry
  );
  if (!fs && dt > 0) dt -= 2 * Math.PI;
  if (fs && dt < 0) dt += 2 * Math.PI;
  // The 1e-12 keeps an arc of 90° plus rounding in one piece.
  const n = Math.max(1, Math.ceil(Math.abs(dt) / MAX_ARC - 1e-12));
  const step = dt / n;
  const k = (4 / 3) * Math.tan(step / 4);
  const pt = (t: number): [number, number] => [
    cx + rx * Math.cos(t) * c - ry * Math.sin(t) * s,
    cy + rx * Math.cos(t) * s + ry * Math.sin(t) * c,
  ];
  const der = (t: number): [number, number] => [
    -rx * Math.sin(t) * c - ry * Math.cos(t) * s,
    -rx * Math.sin(t) * s + ry * Math.cos(t) * c,
  ];
  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    const a = t1 + i * step;
    const b = a + step;
    const p0 = pt(a);
    const p3 = i === n - 1 ? [x2, y2] : pt(b);
    const d0 = der(a);
    const d3 = der(b);
    out.push([
      p0[0] + k * d0[0],
      p0[1] + k * d0[1],
      p3[0]! - k * d3[0],
      p3[1]! - k * d3[1],
      p3[0]!,
      p3[1]!,
    ]);
  }
  return out;
}

/**
 * Path data as subpaths of absolute cubic segments (§5.12): lines (`L`,
 * `H`, `V`, the pairs after an `M`, and `Z`'s closing line) with their
 * controls at the thirds, quadratics (`Q`, `T`) raised exactly, `S` and `T`
 * reflecting the previous command's control, arcs as cubics of at most 90°.
 * A subpath starts at each `M`, and at a drawing command after `Z`. An arc
 * to its own start is left out (SVG 2, B.2.4), and a radius is taken by its
 * absolute value (B.2.5). Null when `d` is not path data by the grammar
 * `options` give.
 */
export function normalisePath(
  d: string,
  options: PathGrammarOptions = {}
): Subpath[] | null {
  const cmds = parsePathData(d, options);
  if (!cmds) return null;
  const subs: { start: [number, number]; segs: Cubic[]; z: boolean }[] = [];
  let cur: (typeof subs)[number] | null = null;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let lastC: [number, number] | null = null;
  let lastQ: [number, number] | null = null;
  const cubic = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number
  ) => {
    if (!cur) {
      cur = { start: [x, y], segs: [], z: false };
      subs.push(cur);
    }
    cur.segs.push([x, y, x1, y1, x2, y2, x3, y3]);
    x = x3;
    y = y3;
  };
  const line = (x3: number, y3: number) =>
    cubic(
      x + (x3 - x) / 3,
      y + (y3 - y) / 3,
      x + (2 * (x3 - x)) / 3,
      y + (2 * (y3 - y)) / 3,
      x3,
      y3
    );
  const quad = (qx: number, qy: number, ex: number, ey: number) =>
    cubic(
      x + (2 / 3) * (qx - x),
      y + (2 / 3) * (qy - y),
      ex + (2 / 3) * (qx - ex),
      ey + (2 / 3) * (qy - ey),
      ex,
      ey
    );
  for (const { cmd, args: a, repeat } of cmds) {
    const C = cmd.toUpperCase();
    const ox = cmd !== C ? x : 0;
    const oy = cmd !== C ? y : 0;
    let nc: [number, number] | null = null;
    let nq: [number, number] | null = null;
    switch (C) {
      case 'M':
        if (repeat) {
          line(a[0]! + ox, a[1]! + oy);
        } else {
          x = a[0]! + ox;
          y = a[1]! + oy;
          sx = x;
          sy = y;
          cur = { start: [x, y], segs: [], z: false };
          subs.push(cur);
        }
        break;
      case 'L':
        line(a[0]! + ox, a[1]! + oy);
        break;
      case 'H':
        line(a[0]! + ox, y);
        break;
      case 'V':
        line(x, a[0]! + oy);
        break;
      case 'C':
        nc = [a[2]! + ox, a[3]! + oy];
        cubic(a[0]! + ox, a[1]! + oy, nc[0], nc[1], a[4]! + ox, a[5]! + oy);
        break;
      case 'S': {
        const r = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y];
        nc = [a[0]! + ox, a[1]! + oy];
        cubic(r[0]!, r[1]!, nc[0], nc[1], a[2]! + ox, a[3]! + oy);
        break;
      }
      case 'Q':
        nq = [a[0]! + ox, a[1]! + oy];
        quad(nq[0], nq[1], a[2]! + ox, a[3]! + oy);
        break;
      case 'T':
        nq = lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y];
        quad(nq[0], nq[1], a[0]! + ox, a[1]! + oy);
        break;
      case 'A': {
        const ex = a[5]! + ox;
        const ey = a[6]! + oy;
        if (ex === x && ey === y) break;
        if (a[0] === 0 || a[1] === 0) {
          line(ex, ey);
          break;
        }
        const pieces = arcToCubics(
          x,
          y,
          a[0]!,
          a[1]!,
          (a[2]! * Math.PI) / 180,
          a[3]!,
          a[4]!,
          ex,
          ey
        );
        for (const p of pieces) cubic(p[0]!, p[1]!, p[2]!, p[3]!, p[4]!, p[5]!);
        break;
      }
      case 'Z':
        if (cur) {
          if (x !== sx || y !== sy) line(sx, sy);
          cur.z = true;
        }
        x = sx;
        y = sy;
        cur = null;
        break;
    }
    lastC = nc;
    lastQ = nq;
  }
  return subs;
}

/**
 * Rule E (§5.12's Morph item, step 1; MORPH.md §4.1): whether a point is
 * near a subpath's first point `start`, within rounding. On each axis it is
 * within `min(1e-9 · D, 2 · n · 2⁻⁵² · M)` of it, with `D` the larger side
 * of the segments' control box, `n` their count and `M` the largest
 * magnitude of their control points' coordinates on that axis. The first
 * term keeps a tiny subpath's sides far from the origin; the second, a thin
 * subpath's short side. Morph and the path helpers share it.
 */
export function nearStart(
  segs: readonly (readonly number[])[],
  start: readonly [number, number]
): (x: number, y: number) => boolean {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let Mx = 0;
  let My = 0;
  for (const s of segs)
    for (let i = 0; i < 8; i += 2) {
      const x = s[i]!;
      const y = s[i + 1]!;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      Mx = Math.max(Mx, Math.abs(x));
      My = Math.max(My, Math.abs(y));
    }
  const D = Math.max(x1 - x0, y1 - y0);
  const n = segs.length;
  const tx = Math.min(1e-9 * D, 2 * n * 2 ** -52 * Mx);
  const ty = Math.min(1e-9 * D, 2 * n * 2 ** -52 * My);
  const [sx, sy] = start;
  return (x, y) => Math.abs(x - sx) <= tx && Math.abs(y - sy) <= ty;
}

/**
 * §5.12's Morph item, step 1, for a subpath's segments `segs` from `start`:
 * `near`, rule E's test built on all of them, and `sliver`, whether the last
 * segment is a closing sliver to drop. It is one when the subpath has `Z`
 * (`z`) and other segments, and all four of the last segment's points are
 * near `start`: after relative commands `Z`'s closing line can be an ulp
 * long, its direction rounding noise. Morph and the path helpers share it.
 */
export function closingSliver(
  segs: readonly (readonly number[])[],
  start: readonly [number, number],
  z: boolean
): { near: (x: number, y: number) => boolean; sliver: boolean } {
  const near = nearStart(segs, start);
  const last = segs[segs.length - 1];
  const sliver =
    z &&
    segs.length > 1 &&
    near(last![0]!, last![1]!) &&
    near(last![2]!, last![3]!) &&
    near(last![4]!, last![5]!) &&
    near(last![6]!, last![7]!);
  return { near, sliver };
}

// --- Measurement -------------------------------------------------------------

/**
 * 16-point Gauss–Legendre on [0, 1]: the eight positive abscissae and their
 * weights on [−1, 1] to 17 significant digits (SPEC §5.12 lists them), each
 * pair as `(1 − x)/2` and `(1 + x)/2` with half the weight, summed in this
 * order.
 */
export const GL_ABSCISSAE: readonly number[] = [
  0.09501250983763744, 0.28160355077925891, 0.45801677765722739,
  0.61787624440264375, 0.75540440835500303, 0.86563120238783174,
  0.94457502307323258, 0.98940093499164993,
];
export const GL_WEIGHTS: readonly number[] = [
  0.1894506104550685, 0.18260341504492359, 0.16915651939500254,
  0.14959598881657673, 0.12462897125553387, 0.09515851168249278,
  0.062253523938647893, 0.027152459411754095,
];

const GL = (() => {
  const n: number[] = [];
  const w: number[] = [];
  for (let i = 0; i < 8; i++) {
    const x = GL_ABSCISSAE[i]!;
    n.push((1 - x) / 2, (1 + x) / 2);
    w.push(GL_WEIGHTS[i]! / 2, GL_WEIGHTS[i]! / 2);
  }
  return { n, w };
})();

/** `|B′(t)|`, with `Math.sqrt` (correctly rounded), not `Math.hypot`. */
export function speed(s: Cubic, t: number): number {
  const u = 1 - t;
  const dx =
    3 *
    (u * u * (s[2] - s[0]) + 2 * u * t * (s[4] - s[2]) + t * t * (s[6] - s[4]));
  const dy =
    3 *
    (u * u * (s[3] - s[1]) + 2 * u * t * (s[5] - s[3]) + t * t * (s[7] - s[5]));
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * The number of 16-point rules `gauss` has applied since the module loaded:
 * a test reads it before and after a call. @internal For tests.
 */
export let quadratureRules = 0;

function gauss(s: Cubic, a: number, b: number): number {
  quadratureRules++;
  let sum = 0;
  for (let i = 0; i < 16; i++)
    sum += GL.w[i]! * speed(s, a + (b - a) * GL.n[i]!);
  return sum * (b - a);
}

/**
 * The size the quadrature's tolerance is relative to: the control polygon's
 * length in the L1 norm, `Σ |Δx| + |Δy|` over its three legs. It is at least
 * the segment's length, as the polygon's Euclidean length is and the L1
 * length is at most √2 times that; it is a few times the length when the
 * controls fly out and back (3.46 times for `[0, 0, 1, 0, −1, 0, 0, 0]`; a
 * search found at most 5.2 on a whole segment). It does not move when the
 * segment is translated, and scales exactly when the segment is scaled by a
 * power of two, as every step of the quadrature does, so the length of a
 * scaled segment is the scaled length. It needs no square root, so it does
 * not overflow before the speed does.
 */
function polygonSize(s: Cubic): number {
  return (
    Math.abs(s[2] - s[0]) +
    Math.abs(s[3] - s[1]) +
    Math.abs(s[4] - s[2]) +
    Math.abs(s[5] - s[3]) +
    Math.abs(s[6] - s[4]) +
    Math.abs(s[7] - s[5])
  );
}

/**
 * The quadrature's floor, as a fraction of `polygonSize`: 2⁻¹⁴. An interval
 * shorter than this is measured to `1e-10` of the floor, not of itself, as
 * an interval shorter than 1 user unit was before the floor was relative,
 * so the work on a short piece of a long segment stays bounded. A segment
 * with coordinates within 0 to 2000 has a size under 12,000, so its floor is
 * under 1, and the tolerance is never looser than the absolute `1e-10` it
 * replaces. It is coupled to the inversion's stop (`RESIDUAL`): a short
 * piece's length is only as exact as `1e-10` of the floor, and the stop must
 * stay above that error. With the floor 4 times higher, or `RESIDUAL`
 * tighter, inversions near a kink missed the stop.
 */
const LENGTH_FLOOR = 2 ** -14;

/**
 * The length of `s` on `[a, b]` (§5.12): the rule on the whole against the
 * sum over the two halves; the sum when they differ by at most
 * `1e-10 · max(sum, 2⁻¹⁴ · polygonSize(s))`, otherwise each half the same
 * way one level deeper. The segment is level 0; at level 21 the sum is taken
 * whatever the difference. The tolerance is relative to the segment's size,
 * so the length scales with the segment (exactly, for a power of two).
 */
export function segmentLength(s: Cubic, a = 0, b = 1): number {
  return lengthOn(s, a, b, LENGTH_FLOOR * polygonSize(s), 0);
}

function lengthOn(
  s: Cubic,
  a: number,
  b: number,
  floor: number,
  level: number
): number {
  const whole = gauss(s, a, b);
  const m = (a + b) / 2;
  const halves = gauss(s, a, m) + gauss(s, m, b);
  // A length that overflows, or a parameter that is not a number, stops at
  // once instead of halving to level 21.
  if (!Number.isFinite(halves)) return halves;
  // `≤`, so a segment of size 0 (one point) stops at once.
  if (
    Math.abs(whole - halves) <= 1e-10 * Math.max(halves, floor) ||
    level > 20
  ) {
    return halves;
  }
  return (
    lengthOn(s, a, m, floor, level + 1) + lengthOn(s, m, b, floor, level + 1)
  );
}

/**
 * The inversion's stop, as a fraction of the piece's length `L`: 1e-13.
 * Relative to `L` because `L` is what the residual is a part of: it scales
 * with the path, and the residual can get no closer than the rounding of a
 * length about `L`, a few times `2⁻⁵² · L`, so an absolute stop past some
 * length is never met and the inversion runs its 60 steps. 1e-13 is about
 * 450 ulps of `L`, above that rounding, and for a piece shorter than 10,000
 * (coordinates within 0 to 2000) under the absolute 1e-9 it replaces. The
 * stop covers the length's rounding, not `t`'s resolution: on a piece
 * beside a cusp a step of one ulp in `t` can move the length by more than
 * the stop, so the stop is never met there. For that, the inversion also
 * stops when a Newton step leaves `t` unchanged or the bracket is two
 * adjacent doubles, exits that do not depend on the scale either. The
 * bracket exit also covers a piece whose controls are large against it
 * (beside a cusp), where the length's own rounding can be thousands of
 * times the stop; it returns the end it evaluated last, which may not be
 * the closer one, within that rounding (Fable). It is coupled to the
 * quadrature's floor (`LENGTH_FLOOR`).
 */
const RESIDUAL = 1e-13;

/**
 * The speed below which a Newton step bisects, as a fraction of the piece's
 * mean speed `L / (t1 − t0)`: 1e-16. Relative to the mean speed because
 * the speed is a length per unit of `t`, so it scales with the path as the
 * mean does. A step with a speed this small is far outside the bracket in
 * any case; the check keeps a division by about 0 out. For a mean speed
 * under 10,000 it is under the absolute 1e-12 it replaces.
 */
const SLOW = 1e-16;

/** The number of steps the last `paramAtLength` took. @internal For tests. */
export let inversionSteps = 0;

/**
 * The parameter at length `want` from `t0` on `s`, whose length on
 * `[t0, t1]` is `L` (§5.12): Newton's method on `len(t0, t) − want` from
 * `t = t0 + (want / L)(t1 − t0)` (`t0` when `L` is 0), inside a bracket that
 * starts at `[t0, t1]` and narrows at each step; a step that leaves the
 * bracket, or a speed at most `1e-16 · L / (t1 − t0)`, bisects. It stops
 * when the residual is at most `1e-13 · L`, when a Newton step leaves `t`
 * unchanged, when the bracket is two adjacent doubles, or after 60 steps.
 * The range is
 * `[0, 1]` but on a cubic split at a cusp. Both tolerances are relative to
 * `L`, so a path scaled by a power of two gives the same parameters, and the
 * steps taken do not grow with the length.
 */
export function paramAtLength(
  s: Cubic,
  L: number,
  want: number,
  t0 = 0,
  t1 = 1
): number {
  let lo = t0;
  let hi = t1;
  let t = L ? t0 + (want / L) * (t1 - t0) : t0;
  const stop = RESIDUAL * L;
  const slow = t1 > t0 ? (SLOW * L) / (t1 - t0) : 0;
  let it = 0;
  for (; it < 60; it++) {
    const f = segmentLength(s, t0, t) - want;
    // `≤`, so a piece of length 0 stops at once.
    if (Math.abs(f) <= stop) break;
    if (f > 0) hi = t;
    else lo = t;
    const sp = speed(s, t);
    let nt = sp > slow ? t - f / sp : NaN;
    // A Newton step that leaves `t` where it is: `t` is as close as its
    // resolution allows, and bisecting would only move it away.
    if (nt === t) break;
    if (!(nt > lo && nt < hi)) {
      nt = (lo + hi) / 2;
      // The bracket is two adjacent doubles: there is no `t` between.
      if (nt === lo || nt === hi) break;
    }
    t = nt;
  }
  inversionSteps = it;
  return t;
}

/** The point at `t`. */
export function pointAt(s: Cubic, t: number): [number, number] {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [
    a * s[0] + b * s[2] + c * s[4] + d * s[6],
    a * s[1] + b * s[3] + c * s[5] + d * s[7],
  ];
}

/**
 * A power of two near `1 / x`, for `x > 0`: multiplying by it is exact, so it
 * rescales a vector without changing its direction or any zero in it.
 */
export function pow2Inverse(x: number): number {
  const e = Math.max(-1000, Math.min(1000, Math.floor(Math.log2(x))));
  return 2 ** -e;
}

/**
 * A cubic's derivative, for its direction only. `ax … cy` are the control
 * polygon's legs `a = P1 − P0`, `b = P2 − P1`, `c = P3 − P2`, scaled by a
 * power of two so the largest is about 1 (exact, so a zero leg stays zero and
 * a tiny or huge path neither underflows nor overflows). `B′(t)` is
 * `3((1 − t)² a + 2(1 − t)t b + t² c)` in this Bernstein form, so a control
 * on its end point gives exactly zero there. `A`, `B`, `C` are the power
 * basis `B′ = A t² + B t + C`, used only to find roots. `eax` … `ecy` are
 * the legs' rounding in each component, 2⁻⁵² of the larger of that
 * coordinate of their two points, scaled as the legs are: a large constant
 * x leaves the y legs exact.
 */
export interface Hodograph {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly cx: number;
  readonly cy: number;
  readonly Ax: number;
  readonly Ay: number;
  readonly Bx: number;
  readonly By: number;
  readonly Cx: number;
  readonly Cy: number;
  readonly eax: number;
  readonly eay: number;
  readonly ebx: number;
  readonly eby: number;
  readonly ecx: number;
  readonly ecy: number;
}

export function hodograph(s: Cubic): Hodograph {
  let ax = s[2] - s[0];
  let ay = s[3] - s[1];
  let bx = s[4] - s[2];
  let by = s[5] - s[3];
  let cx = s[6] - s[4];
  let cy = s[7] - s[5];
  const big = Math.max(
    Math.abs(ax),
    Math.abs(ay),
    Math.abs(bx),
    Math.abs(by),
    Math.abs(cx),
    Math.abs(cy)
  );
  // The coordinate at i and the same coordinate of the next point.
  const round = (i: number) =>
    Math.max(Math.abs(s[i]!), Math.abs(s[i + 2]!)) * 2 ** -52;
  let eax = round(0);
  let eay = round(1);
  let ebx = round(2);
  let eby = round(3);
  let ecx = round(4);
  let ecy = round(5);
  if (big > 0 && Number.isFinite(big)) {
    const k = pow2Inverse(big);
    eax *= k;
    eay *= k;
    ebx *= k;
    eby *= k;
    ecx *= k;
    ecy *= k;
    ax *= k;
    ay *= k;
    bx *= k;
    by *= k;
    cx *= k;
    cy *= k;
  }
  return {
    ax,
    ay,
    bx,
    by,
    cx,
    cy,
    Ax: 3 * (ax - 2 * bx + cx),
    Ay: 3 * (ay - 2 * by + cy),
    Bx: 6 * (bx - ax),
    By: 6 * (by - ay),
    Cx: 3 * ax,
    Cy: 3 * ay,
    eax,
    eay,
    ebx,
    eby,
    ecx,
    ecy,
  };
}

/** `B′(t)` in Bernstein form from the legs (scaled as the legs are). */
export function derivative(h: Hodograph, t: number): [number, number] {
  const u = 1 - t;
  const p = u * u;
  const q = 2 * u * t;
  const r = t * t;
  return [
    3 * (p * h.ax + q * h.bx + r * h.cx),
    3 * (p * h.ay + q * h.by + r * h.cy),
  ];
}

/** `B″(t) = 6((1 − t)(b − a) + t(c − b))`, from the legs. */
export function second(h: Hodograph, t: number): [number, number] {
  const u = 1 - t;
  return [
    6 * (u * (h.bx - h.ax) + t * (h.cx - h.bx)),
    6 * (u * (h.by - h.ay) + t * (h.cy - h.by)),
  ];
}

/** The real roots of `a t² + b t + c` strictly inside (0, 1), ascending. */
function rootsIn01(a: number, b: number, c: number): number[] {
  let r: number[];
  if (a === 0) {
    r = b === 0 ? [] : [-c / b];
  } else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return [];
    const q = -(b + (b < 0 ? -1 : 1) * Math.sqrt(disc)) / 2;
    r = q === 0 ? [0] : [q / a, c / q];
  }
  return r.filter((t) => t > 0 && t < 1).sort((x, y) => x - y);
}

/** The roots of the curvature's numerator `B′ × B″` in (0, 1). */
export function crossRoots(h: Hodograph): number[] {
  // B′ = A t² + B t + C, B″ = 2A t + B: B′ × B″ = (B × A) t² + 2 (C × A) t + C × B.
  const cross = (ux: number, uy: number, vx: number, vy: number) =>
    ux * vy - uy * vx;
  return rootsIn01(
    cross(h.Bx, h.By, h.Ax, h.Ay),
    2 * cross(h.Cx, h.Cy, h.Ax, h.Ay),
    cross(h.Cx, h.Cy, h.Bx, h.By)
  );
}

/**
 * A root in (0, 1) of a component of `B′`: its parameter `t`, and `d`, its
 * distance from the nearer end, `min(t, 1 − t)`, computed from that end so
 * it keeps the root's relative precision there, which `1 − t` loses.
 */
export interface LegRoot {
  readonly t: number;
  readonly d: number;
}

/**
 * The roots in (0, 1) of one component of `B′`, from its legs `a`, `b`, `c`:
 * `(1 − t)² a + 2(1 − t)t b + t² c`. A zero end leg is a root at that end,
 * divided out first, so no rounding puts a root just inside it. A root in
 * the first half is found from `t = 0`; one in the second half from `t = 1`,
 * as a root `s = 1 − t` of the same component with its legs reversed
 * (`c`, `b`, `a`), so near either end its distance from that end is precise.
 * Both forms take the discriminant `b² − ac` from the legs, so a cubic and
 * its reverse agree on how many roots a component has. A double root may
 * round to none or to two about 1e-8 apart: `cuspsOf` does not need it.
 */
export function legRoots(a: number, b: number, c: number): LegRoot[] {
  const pick = (t: number, s: number): LegRoot =>
    t <= 0.5 ? { t, d: t } : { t: 1 - s, d: s };
  let r: LegRoot[];
  if (a === 0 && c === 0) r = [];
  else if (c === 0) {
    // (1 − t) ((1 − t) a + 2t b): t = a / (a − 2b), 1 − t = −2b / (a − 2b).
    const k = a - 2 * b;
    r = k === 0 ? [] : [pick(a / k, (-2 * b) / k)];
  } else if (a === 0) {
    // t (2(1 − t) b + t c): t = 2b / (2b − c), 1 − t = −c / (2b − c).
    const k = 2 * b - c;
    r = k === 0 ? [] : [pick((2 * b) / k, -c / k)];
  } else {
    // k t² + 2(b − a) t + a, and reversed k s² + 2(b − c) s + c, with
    // k = a − 2b + c: both have the discriminant 4(b² − ac).
    const disc = b * b - a * c;
    if (disc < 0) r = [];
    else {
      // (a + c) − 2b rounds as its reverse does, a − 2b + c does not.
      const k = a + c - 2 * b;
      const sq = Math.sqrt(disc);
      // The roots of k t² + 2β t + γ, ascending: q / k and γ / q.
      const roots = (beta: number, gamma: number): number[] => {
        const q = -(beta + (beta < 0 ? -1 : 1) * sq);
        const r1 = q / k;
        const r2 = gamma / q;
        return (r1 < r2 ? [r1, r2] : [r2, r1]).filter(Number.isFinite);
      };
      const fwd = roots(b - a, a);
      const rev = roots(b - c, c);
      // The reversed roots in s pair with the forward ones in reverse order.
      r = fwd.map((t, i) => pick(t, rev[fwd.length - 1 - i]!));
    }
  }
  return r.filter((x) => x.t > 0 && x.t < 1 && x.d > 0);
}

/**
 * How close to zero, relative to the size of its terms, a component of `B′`
 * must be at a root of the other for the two to be a cusp: 2⁻⁴⁰. The legs
 * carry the rounding of the coordinates they are differences of, so the
 * residual of a cusp exact in decimal grows with the coordinates' size over
 * the legs': measured on one-decimal cusps, 2⁻⁴² finds every one with
 * starts within ±400 and 2⁻⁴⁰ all but 3 of 9,935 within ±4,000. A larger
 * value only adds near misses, where the tangent reverses within a rounding
 * of the root: up to 2⁻³⁰, no cusp found on 600,000 random one-decimal cubics
 * fails to reverse.
 */
export const CUSP_ZERO = 2 ** -40;

/**
 * Whether the component with legs `a`, `b`, `c` is zero at `r`, a root of the
 * other: `|f| ≤ CUSP_ZERO · Σ|term|` for `f = (1 − t)² a + 2(1 − t)t b +
 * t² c`. It is taken from the root's nearer end, at its distance `d`, so near
 * an end the terms are those of the short legs there, and it is summed in an
 * order that reversal maps onto itself, so a cubic and its reverse agree.
 */
function zeroAt(a: number, b: number, c: number, r: LegRoot): boolean {
  const near0 = r.t <= 0.5;
  const t = near0 ? r.d : 1 - r.d;
  const u = near0 ? 1 - r.d : r.d;
  const p = u * u * a;
  const q = 2 * u * t * b;
  const w = t * t * c;
  return (
    Math.abs(p + w + q) <= CUSP_ZERO * (Math.abs(p) + Math.abs(w) + Math.abs(q))
  );
}

/**
 * The direction of `B′` on a cubic that stops without reversing, or null.
 * That is a straight cubic whose `B′` is `D (t − r)²`, a double root of both
 * components at `r` (inside the cubic or not): each pair of legs is
 * parallel, and the larger component's discriminant `b² − ac` is zero,
 * within `CUSP_ZERO` of the size of the terms and `STOP_ROUNDING` times what
 * the legs' rounding moves it by (`stopZero`). Rounding leaves such a root as none, or
 * as two about 1e-8 apart that both pass as cusps, or one whose `B″` is
 * rounding noise, and `B′` is noise for about 10⁹ doubles around it. The
 * tangent never reverses: along `D`, `B′` is never negative, so its
 * direction is `D`'s everywhere, the direction of `a + c` (both end legs
 * are `D` times a square). A cubic within these tolerances of one that
 * stops is taken as one: `B′` across it is then parallel to `D` within
 * rounding, and at most a flick of the tangent within about `2⁻²⁰` of `r`,
 * where it moves less than the coordinates' rounding, is lost. This also
 * takes a straight cubic of uniform speed (`a = b = c`).
 */
export function stopOf(h: Hodograph): [number, number] | null {
  const big = (x: number, y: number) => Math.max(Math.abs(x), Math.abs(y));
  const A = big(h.ax, h.ay);
  const B = big(h.bx, h.by);
  const C = big(h.cx, h.cy);
  // u × v = ux vy − uy vx: each component's rounding times the other leg's
  // other component.
  const parallel = (
    ux: number,
    uy: number,
    vx: number,
    vy: number,
    u: number,
    v: number,
    eux: number,
    euy: number,
    evx: number,
    evy: number
  ) =>
    stopZero(
      ux * vy - uy * vx,
      u * v,
      eux * Math.abs(vy) +
        evy * Math.abs(ux) +
        euy * Math.abs(vx) +
        evx * Math.abs(uy)
    );
  if (
    !parallel(h.ax, h.ay, h.bx, h.by, A, B, h.eax, h.eay, h.ebx, h.eby) ||
    !parallel(h.ax, h.ay, h.cx, h.cy, A, C, h.eax, h.eay, h.ecx, h.ecy) ||
    !parallel(h.bx, h.by, h.cx, h.cy, B, C, h.ebx, h.eby, h.ecx, h.ecy)
  ) {
    return null;
  }
  const onX =
    Math.max(Math.abs(h.ax), Math.abs(h.bx), Math.abs(h.cx)) >=
    Math.max(Math.abs(h.ay), Math.abs(h.by), Math.abs(h.cy));
  // The selected component's legs and their own rounding.
  const [a, b, c, ea, eb, ec] = onX
    ? [h.ax, h.bx, h.cx, h.eax, h.ebx, h.ecx]
    : [h.ay, h.by, h.cy, h.eay, h.eby, h.ecy];
  const terms = b * b + Math.abs(a * c);
  const err = 2 * Math.abs(b) * eb + Math.abs(a) * ec + Math.abs(c) * ea;
  if (!stopZero(b * b - a * c, terms, err)) return null;
  const d: [number, number] = [h.ax + h.cx, h.ay + h.cy];
  return d[0] !== 0 || d[1] !== 0 ? d : null;
}

/**
 * The legs' rounding is multiplied by this, 2⁸, in `stopOf`: as `NOISE` is
 * 2⁸ times `B′`'s rounding.
 */
export const STOP_ROUNDING = 2 ** 8;

/**
 * Whether `v`, a product of legs whose terms add to `terms` in size, is zero
 * within rounding: `CUSP_ZERO` of `terms`, and `STOP_ROUNDING` times `err`,
 * what the legs' rounding moves it by.
 */
function stopZero(v: number, terms: number, err: number): boolean {
  return Math.abs(v) <= CUSP_ZERO * terms + STOP_ROUNDING * err;
}

/**
 * Two cusps closer than this, 64 ulps of 1, are one: rounding can give a
 * cusp both as a component's root and where `B′` rounds to exactly zero.
 */
export const CUSP_TOL = 64 * 2 ** -52;

/**
 * A cubic's cusps inside (0, 1): a root of one component of `B′` at which
 * the other is zero within rounding (`zeroAt`), an x root first and a y root
 * only when no x root is one; and where `B′`, in Bernstein form, is exactly
 * (0, 0) at a root of a component or of the curvature's numerator. A
 * component that is zero throughout (a straight cubic that doubles back)
 * makes each root of the other a cusp. Cusps within `CUSP_TOL` of the one
 * before are one cusp, the first kept. `B′` is zero at two places only on a
 * straight cubic, where each component is zero at both roots of the other;
 * on any other the first cusp alone is kept. On a straight cubic the cusps
 * are the larger component's roots alone, at most two, as `B′` is
 * quadratic: two roots `δ` apart are each accurate to only about `2⁻⁵²/δ`,
 * so one cusp's x and y roots can differ by more than `CUSP_TOL`, and
 * taking both gave each cusp twice. A cubic that stops without reversing
 * (`stopOf`) has none, which the caller checks first: rounding can give it
 * one or two here.
 */
export function cuspsOf(h: Hodograph): number[] {
  const zx = h.ax === 0 && h.bx === 0 && h.cx === 0;
  const zy = h.ay === 0 && h.by === 0 && h.cy === 0;
  const xr = zx ? [] : legRoots(h.ax, h.bx, h.cx);
  const yr = zy ? [] : legRoots(h.ay, h.by, h.cy);
  const straight =
    zx ||
    zy ||
    (xr.length === 2 &&
      yr.length === 2 &&
      xr.every((x) => zeroAt(h.ay, h.by, h.cy, x)) &&
      yr.every((y) => zeroAt(h.ax, h.bx, h.cx, y)));
  let found: number[];
  if (straight) {
    const onX =
      !zx &&
      (zy ||
        Math.max(Math.abs(h.ax), Math.abs(h.bx), Math.abs(h.cx)) >=
          Math.max(Math.abs(h.ay), Math.abs(h.by), Math.abs(h.cy)));
    found = (onX ? xr : yr).map((x) => x.t);
  } else {
    let shared = xr.filter((x) => zeroAt(h.ay, h.by, h.cy, x));
    if (shared.length === 0) {
      shared = yr.filter((y) => zeroAt(h.ax, h.bx, h.cx, y));
    }
    const exact = [...xr, ...yr]
      .map((x) => x.t)
      .concat(crossRoots(h))
      .filter((t) => {
        const d = derivative(h, t);
        return d[0] === 0 && d[1] === 0;
      });
    found = [...shared.map((x) => x.t), ...exact];
  }
  const out: number[] = [];
  for (const t of found.sort((x, y) => x - y)) {
    if (out.length === 0 || t - out[out.length - 1]! > CUSP_TOL) out.push(t);
  }
  return out.slice(0, straight ? 2 : 1);
}

/** A piece of a cubic between cusps, measured (§5.12). */
export interface CuspPiece {
  readonly t0: number;
  readonly t1: number;
  /** Its length; may be non-finite, which the caller checks. */
  readonly L: number;
  /** Starts at a cusp. */
  readonly c0: boolean;
  /** Ends at a cusp. */
  readonly c1: boolean;
}

/**
 * A cubic measured as §5.12 measures it: its pieces between cusps, none on
 * a cubic that stops without reversing (`stop`, from `stopOf`), zero-length
 * pieces left out. `motionPath`'s measure and a morph's step 3 both use it,
 * so the two measure alike.
 */
export function cuspPieces(c: Cubic, h: Hodograph, stop: boolean): CuspPiece[] {
  const ts = [0, ...(stop ? [] : cuspsOf(h)), 1];
  const out: CuspPiece[] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const t0 = ts[i]!;
    const t1 = ts[i + 1]!;
    const L = segmentLength(c, t0, t1);
    if (L === 0) continue;
    out.push({ t0, t1, L, c0: i > 0, c1: i + 2 < ts.length });
  }
  return out;
}

// --- The turn on a segment (§5.12, Unwrapping) ------------------------------

/** The halvings after which a part that still fails is taken as a jump. */
export const MAX_HALVINGS = 64;

/**
 * The parts of one segment tested, at most: 2¹². Past that, a part is a
 * jump untested, so no input makes the work unbounded: a segment yields at
 * most 2¹² leaves and one per piece (at most three, split at inflections).
 * Parts are tested breadth first, so those left untested are the
 * narrowest, where `B′` is rounding noise; a smooth cubic needs a few
 * dozen.
 */
export const MAX_PARTS = 2 ** 12;

/**
 * `B′` within this, 2⁻⁴⁴, of the size of its terms in both components is
 * rounding noise: 2⁸ times their rounding, and 2⁻⁴ of `CUSP_ZERO`, so near
 * a cusp that `cuspsOf` does not find, `B′` is above it.
 */
export const NOISE = 2 ** -44;

/**
 * A part this short, 2⁻²⁰, with noise at both ends is a jump at once. Where
 * both components of `B′` nearly have a double root, the noise spans about
 * `2⁻²¹ r (1 − r)` around it, 10⁹ doubles, so halving there would end on
 * each of them.
 */
export const NOISE_SPAN = 2 ** -20;

export interface Leaf {
  readonly ta: number;
  readonly tb: number;
  /** Too short to split further: taken as a jump. */
  readonly collapsed: boolean;
}

/**
 * Splits each piece `[ta, tb]` until the hodograph's nonzero control points
 * on each part lie in an open half-plane through the origin, so the tangent
 * turns less than 180° there and the turn is the wrapped difference of its
 * end angles. The test is taken in the path's coordinates: an invertible
 * `align` maps an open half-plane to one, so it holds after the map too,
 * and the end angles are taken mapped. A zero control (a control on its end
 * point, or on a part touching one) points nowhere and does not count
 * against it; a part whose controls are all zero has no direction to
 * resolve. The controls are rescaled by powers of two first, so the test
 * does not underflow. An end where both components of `B′` are within
 * `NOISE` of their terms (near a cusp not found) gives no direction, and
 * fails the test. A part that still fails after 64 halvings, or lies
 * between two adjacent doubles, or is at most `NOISE_SPAN` long with noise
 * at both ends, is a jump, and so is every part that fails once the
 * segment's pieces have had `MAX_PARTS` tests. The leaves come back in
 * order.
 */
export function leaves(
  h: Hodograph,
  pieces: readonly (readonly [number, number, boolean, boolean])[]
): Leaf[] {
  const out: Leaf[] = [];
  // Breadth first: each round halves every part that failed in the last,
  // so the parts the cap leaves untested are the deepest.
  let queue: [number, number, number, number][] = pieces.map(([a, b], i) => [
    i,
    a,
    b,
    0,
  ]);
  let tested = 0;
  while (queue.length > 0) {
    const next: [number, number, number, number][] = [];
    for (const [i, a, b, depth] of queue) {
      if (tested >= MAX_PARTS) {
        out.push({ ta: a, tb: b, collapsed: true });
        continue;
      }
      tested++;
      const [ta, tb, cuspA, cuspB] = pieces[i]!;
      const leaf = part(h, ta, tb, cuspA, cuspB, a, b);
      const mid = (a + b) / 2;
      if (leaf === 'split' && depth < MAX_HALVINGS && mid > a && mid < b) {
        next.push([i, a, mid, depth + 1], [i, mid, b, depth + 1]);
      } else out.push({ ta: a, tb: b, collapsed: leaf !== 'leaf' });
    }
    queue = next;
  }
  return out.sort((x, y) => x.ta - y.ta);
}

/**
 * The test on the part `[a, b]` of the piece `[ta, tb]`: `'leaf'` when the
 * tangent turns less than 180° on it, `'jump'` when it is noise at both ends
 * and at most `NOISE_SPAN` long, otherwise `'split'`.
 */
function part(
  h: Hodograph,
  ta: number,
  tb: number,
  cuspA: boolean,
  cuspB: boolean,
  a: number,
  b: number
): 'leaf' | 'jump' | 'split' {
  // The hodograph's controls are 3 × the legs (already scaled). At a cusp
  // end the control is zero, as B′ is there.
  const H = (t: number): [number, number] =>
    (t === ta && cuspA) || (t === tb && cuspB) ? [0, 0] : derivative(h, t);
  // Whether B′ = v at t is rounding noise: each component within NOISE of
  // the size of its terms (1 − t)² a, 2(1 − t)t b, t² c. At t = 0 and 1 it
  // is exact (3a, 3c), and in the half nearer a cusp end it is taken with
  // the cusp's root divided out; an inflection, where the pieces are split,
  // can be noise.
  const half = (tb - ta) / 2;
  const noise = (t: number, v: [number, number]): boolean => {
    if (t === 0 || t === 1) return false;
    if ((cuspA && t - ta <= half) || (cuspB && tb - t < half)) return false;
    const u = 1 - t;
    const p = 3 * u * u;
    const q = 6 * u * t;
    const r = 3 * t * t;
    const sx = p * Math.abs(h.ax) + q * Math.abs(h.bx) + r * Math.abs(h.cx);
    const sy = p * Math.abs(h.ay) + q * Math.abs(h.by) + r * Math.abs(h.cy);
    return Math.abs(v[0]) <= NOISE * sx && Math.abs(v[1]) <= NOISE * sy;
  };
  const A = H(a);
  const C = H(b);
  const wa = (1 - a) * (1 - b);
  const wb = (1 - a) * b + a * (1 - b);
  const wc = a * b;
  const Bm: [number, number] = [
    3 * (wa * h.ax + wb * h.bx + wc * h.cx),
    3 * (wa * h.ay + wb * h.by + wc * h.cy),
  ];
  const big = Math.max(
    Math.abs(A[0]),
    Math.abs(A[1]),
    Math.abs(Bm[0]),
    Math.abs(Bm[1]),
    Math.abs(C[0]),
    Math.abs(C[1])
  );
  if (big === 0) return 'leaf';
  const k = pow2Inverse(big);
  const nx = (A[0] + 2 * Bm[0] + C[0]) * k;
  const ny = (A[1] + 2 * Bm[1] + C[1]) * k;
  const pos = (v: [number, number]) =>
    (v[0] === 0 && v[1] === 0) || nx * (v[0] * k) + ny * (v[1] * k) > 0;
  const na = noise(a, A);
  const nb = noise(b, C);
  if (pos(A) && pos(Bm) && pos(C) && !na && !nb) return 'leaf';
  return na && nb && b - a <= NOISE_SPAN ? 'jump' : 'split';
}
