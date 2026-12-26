import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  createProgram,
  delay,
  formatValue,
  repeat,
  reverse,
  set,
  TempoError,
  timeline,
  to,
  type Animation,
  type Value,
} from '../src/index.ts';
import { customEase } from '../src/ease-factories.ts';
import { drawPath, measurePath, morphPlan, motionPath } from '../src/path.ts';
import {
  cuspPieces,
  cuspsOf,
  GL_ABSCISSAE,
  GL_WEIGHTS,
  hodograph,
  inversionSteps,
  normalisePath,
  paramAtLength,
  pointAt,
  quadratureRules,
  segmentLength,
  stopOf,
  type Cubic,
} from '../src/path-geometry.ts';
import { resolveEase } from '../src/ease.ts';
import { numberOf } from '../src/values.ts';
import { Reference } from './support/reference.ts';
import { rng } from './support/helpers.ts';
import { leastMs } from './support/cpu-clock.ts';
import { collinear, stops } from './support/stops.ts';

// §5.12: the normaliser, lengths and points, at(u), motionPath's tangents,
// unwrapping, laps, align and through points, drawPath's options, and the
// build errors.

function buildError(fn: () => unknown, pattern: RegExp): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(TempoError);
    expect((e as TempoError).code).toBe('build');
    expect((e as Error).message).toMatch(pattern);
    return;
  }
  throw new Error('expected a build error');
}

const segs = (d: string): Cubic[] => normalisePath(d)!.flatMap((s) => s.segs);

/** A line from (x0, y0) to (x1, y1) as the normaliser writes it. */
const line = (x0: number, y0: number, x1: number, y1: number): Cubic => [
  x0,
  y0,
  x0 + (x1 - x0) / 3,
  y0 + (y1 - y0) / 3,
  x0 + (2 * (x1 - x0)) / 3,
  y0 + (2 * (y1 - y0)) / 3,
  x1,
  y1,
];

/**
 * The length of a cubic on [a, b] by a fine composite Simpson rule, for
 * checking: independent of the quadrature under test.
 */
function simpson(s: Cubic, n = 200_000, a = 0, b = 1): number {
  const sp = (t: number) => {
    const u = 1 - t;
    const dx =
      3 *
      (u * u * (s[2] - s[0]) +
        2 * u * t * (s[4] - s[2]) +
        t * t * (s[6] - s[4]));
    const dy =
      3 *
      (u * u * (s[3] - s[1]) +
        2 * u * t * (s[5] - s[3]) +
        t * t * (s[7] - s[5]));
    return Math.hypot(dx, dy);
  };
  const h = (b - a) / n;
  let sum = sp(a) + sp(b);
  for (let i = 1; i < n; i++) sum += (i % 2 ? 4 : 2) * sp(a + i * h);
  return (sum * h) / 3;
}

/**
 * The length from 0 to t along a cubic with a cusp at `c`, by Simpson on
 * each side of it (a kink inside one rule's interval would spoil it).
 */
function lengthTo(s: Cubic, c: number, t: number, n = 20_000): number {
  return t <= c
    ? simpson(s, n, 0, t)
    : simpson(s, n, 0, c) + simpson(s, n, c, t);
}

/** The parameter at length `want` by bisection on `lengthTo`. */
function paramByBisection(s: Cubic, c: number, want: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (lengthTo(s, c, mid) < want) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** A seeded generator, and a coordinate in [lo, hi] to one decimal. */
function seeded(seed: number) {
  let x = seed;
  const rnd = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const r1 = (lo = 0, hi = 400) =>
    Math.round((lo + (hi - lo) * rnd()) * 10) / 10;
  return { rnd, r1 };
}

const deg = (y: number, x: number) => (Math.atan2(y, x) * 180) / Math.PI;
/** How far apart two angles are, modulo 360°. */
const off = (a: number, b: number) =>
  Math.abs(((((a - b + 540) % 360) + 360) % 360) - 180);

/**
 * The largest step between neighbouring samples of `angle` over [0, hi],
 * refined by halving around every step over 170° down to adjacent doubles:
 * a step that stays over 180° is a jump outside (−180°, 180°].
 */
function largestStep(angle: (u: number) => number, hi: number, n: number) {
  let worst = 0;
  let pu = 0;
  let pa = angle(0);
  for (let i = 1; i <= n; i++) {
    const u = (i / n) * hi;
    const a = angle(u);
    if (Math.abs(a - pa) > 170) {
      let lo = pu;
      let la = pa;
      let up = u;
      let ua = a;
      for (let k = 0; k < 70; k++) {
        const mid = (lo + up) / 2;
        if (!(mid > lo && mid < up)) break;
        const ma = angle(mid);
        if (Math.abs(ma - la) >= Math.abs(ua - ma)) {
          up = mid;
          ua = ma;
        } else {
          lo = mid;
          la = ma;
        }
        if (Math.abs(ua - la) <= 170) break;
      }
      worst = Math.max(worst, Math.abs(ua - la));
    } else worst = Math.max(worst, Math.abs(a - pa));
    pu = u;
    pa = a;
  }
  return worst;
}

const mapOf = (vars: Record<string, unknown>, key: string) =>
  (vars[key] as { map: (u: number, i: number, n: number) => number }).map;

describe('the normaliser', () => {
  test('lines, absolute and relative, have their controls at the thirds', () => {
    expect(segs('M0 0 L30 0 H30 V60 l-30 0 h0 v-60')).toEqual([
      line(0, 0, 30, 0),
      line(30, 0, 30, 0),
      line(30, 0, 30, 60),
      line(30, 60, 0, 60),
      line(0, 60, 0, 60),
      line(0, 60, 0, 0),
    ]);
    // Pairs after an M are lines; after an m, relative ones.
    expect(segs('M0 0 30 0')).toEqual([line(0, 0, 30, 0)]);
    expect(segs('m10 10 30 0')).toEqual([line(10, 10, 40, 10)]);
  });

  test('cubics, and S reflecting the previous cubic control or not', () => {
    expect(segs('M0 0 C10 20 30 20 40 0 S70 -20 80 0')).toEqual([
      [0, 0, 10, 20, 30, 20, 40, 0],
      [40, 0, 50, -20, 70, -20, 80, 0],
    ]);
    expect(segs('m0 0 c10 20 30 20 40 0 s30 -20 40 0')).toEqual([
      [0, 0, 10, 20, 30, 20, 40, 0],
      [40, 0, 50, -20, 70, -20, 80, 0],
    ]);
    // An S after a line, or first, has its first control at the current point.
    expect(segs('M0 0 S30 20 40 0')).toEqual([[0, 0, 0, 0, 30, 20, 40, 0]]);
    expect(segs('M0 0 L10 0 S30 20 40 0')[1]).toEqual([
      10, 0, 10, 0, 30, 20, 40, 0,
    ]);
  });

  test('quadratics raised exactly, and T reflecting the previous control or not', () => {
    // Q (x0, q, x1) is C (x0, x0 + 2/3 (q − x0), x1 + 2/3 (q − x1), x1).
    expect(segs('M0 0 Q30 60 60 0 T120 0')).toEqual([
      [0, 0, 20, 40, 40, 40, 60, 0],
      [60, 0, 80, -40, 100, -40, 120, 0],
    ]);
    expect(segs('m0 0 q30 60 60 0 t60 0')).toEqual(
      segs('M0 0 Q30 60 60 0 T120 0')
    );
    // T first, or after a cubic, has its control at the current point: a line.
    expect(segs('M0 0 T60 0')).toEqual([[0, 0, 0, 0, 20, 0, 60, 0]]);
  });

  test('arcs as cubics of at most 90°', () => {
    // A quarter circle: one cubic with the classic 4/3·tan(θ/4) controls.
    const q = segs('M100 0 A100 100 0 0 1 0 100');
    expect(q).toHaveLength(1);
    const k = (4 / 3) * Math.tan(Math.PI / 8) * 100;
    expect(q[0]![2]).toBeCloseTo(100, 12);
    expect(q[0]![3]).toBeCloseTo(k, 12);
    expect(q[0]![4]).toBeCloseTo(k, 12);
    expect(q[0]![5]).toBeCloseTo(100, 12);
    expect(q[0]!.slice(6)).toEqual([0, 100]);
    // A half circle: two; three quarters: three; a little over 90°: two.
    expect(segs('M100 0 A100 100 0 0 1 -100 0')).toHaveLength(2);
    expect(segs('M100 0 A100 100 0 1 1 0 -100')).toHaveLength(3);
    expect(
      segs(
        `M100 0 A100 100 0 0 1 ${100 * Math.cos(1.6)} ${100 * Math.sin(1.6)}`
      )
    ).toHaveLength(2);
    // Relative, and the last cubic ends exactly at the endpoint.
    const r = segs('M100 0 a100 100 0 0 1 -200 0');
    expect(r[r.length - 1]!.slice(6)).toEqual([-100, 0]);
    // A zero radius is a line; an arc to its own start is left out.
    expect(segs('M0 0 A0 10 0 0 1 30 0')).toEqual([line(0, 0, 30, 0)]);
    expect(segs('M0 0 A10 10 0 0 1 0 0 L30 0')).toEqual([line(0, 0, 30, 0)]);
    // Radii too small are scaled up (SVG 2, B.2.5): a half circle.
    const big = segs('M0 0 A1 1 0 0 1 100 0');
    expect(big).toHaveLength(2);
    expect(pointAt(big[0]!, 1)[0]).toBeCloseTo(50, 9);
    expect(pointAt(big[0]!, 1)[1]).toBeCloseTo(-50, 9);
  });

  test("a semicircle's centre is its chord's midpoint, so a circle of two half-arcs is 4 cubics", () => {
    // The centre's offset is √q with q = (1 − Λ)/Λ: where the radii just
    // fit, rounding left q off 0 and the arc just over 180°, 3 cubics
    // instead of 2. One-decimal positions and radii, so the ends are rounded
    // and the snap is needed at every rotation (integer ones are exact at 0).
    const circle = (x: number, y: number, r: number, phi: number) => {
      const c = Math.cos((phi * Math.PI) / 180) * r;
      const s = Math.sin((phi * Math.PI) / 180) * r;
      return `M${x - c} ${y - s} A${r} ${r} ${phi} 1 1 ${x + c} ${y + s} A${r} ${r} ${phi} 1 1 ${x - c} ${y - s}`;
    };
    const tally = (ds: string[]) => {
      const pieces: Record<number, number> = {};
      for (const d of ds) {
        const n = segs(d).length;
        pieces[n] = (pieces[n] ?? 0) + 1;
      }
      return pieces;
    };
    for (const phi of [0, 30, 45]) {
      const ds: string[] = [];
      for (let i = 0; i < 400; i++) {
        const x = +(((i * 37.3) % 500) - 250).toFixed(1);
        const y = +(((i * 91.7) % 500) - 250).toFixed(1);
        const r = +(10.1 + (i % 90) + ((i * 0.7) % 1)).toFixed(1);
        ds.push(circle(x, y, r, phi));
      }
      expect(tally(ds), `φ = ${phi}°`).toEqual({ 4: 400 });
    }
    // Far from the origin the ends' rounding, about 2⁻⁵¹·|coordinate|/r in
    // Λ, passes 1e-13 at some 225 radii, so the band adds it (§5.12):
    // Opus's and Fable's dots.
    expect(
      segs(
        'M3619.25 1901.51 A0.3 0.3 0 1 1 3619.85 1901.51 A0.3 0.3 0 1 1 3619.25 1901.51'
      )
    ).toHaveLength(4);
    expect(
      segs('M1520.9 34.5 A1.1 1.1 0 1 1 1523.1 34.5 A1.1 1.1 0 1 1 1520.9 34.5')
    ).toHaveLength(4);
    let seed = 3;
    const rnd = () =>
      (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const dec = (v: number) => String(+v.toFixed(1));
    // One-decimal dots, r 0.3–5, on a 3840 × 2160 canvas, absolute and
    // relative.
    const dots: string[] = [];
    for (let i = 0; i < 400; i++) {
      const cx = +(rnd() * 3840).toFixed(1);
      const cy = +(rnd() * 2160).toFixed(1);
      const r = +(0.3 + rnd() * 4.7).toFixed(1);
      dots.push(
        i % 2
          ? `M${dec(cx - r)} ${dec(cy)} a${r} ${r} 0 1 1 ${dec(2 * r)} 0 a${r} ${r} 0 1 1 ${dec(-2 * r)} 0`
          : `M${dec(cx - r)} ${dec(cy)} A${r} ${r} 0 1 1 ${dec(cx + r)} ${dec(cy)} A${r} ${r} 0 1 1 ${dec(cx - r)} ${dec(cy)}`
      );
    }
    expect(tally(dots), 'dots').toEqual({ 4: 400 });
    // Full-precision circles at any rotation within ±4,000, r 1–5.
    const rotated: string[] = [];
    for (let i = 0; i < 400; i++) {
      const x = (rnd() * 2 - 1) * 4000;
      const y = (rnd() * 2 - 1) * 4000;
      rotated.push(circle(x, y, 1 + rnd() * 4, Math.floor(rnd() * 360)));
    }
    expect(tally(rotated), 'rotated').toEqual({ 4: 400 });
    // Thin ellipses, rx/ry = 100, through their centres within ±2,000.
    const thin: string[] = [];
    for (let i = 0; i < 400; i++) {
      const x = Math.round((rnd() * 2 - 1) * 20000) / 10;
      const y = Math.round((rnd() * 2 - 1) * 20000) / 10;
      const rx = Math.round((10 + rnd() * 90) * 10) / 10;
      const ry = rx / 100;
      const phi = Math.floor(rnd() * 360);
      const th = rnd() * 2 * Math.PI;
      const c = Math.cos((phi * Math.PI) / 180);
      const s = Math.sin((phi * Math.PI) / 180);
      const ex = rx * Math.cos(th);
      const ey = ry * Math.sin(th);
      const vx = c * ex - s * ey;
      const vy = s * ex + c * ey;
      thin.push(
        `M${x - vx} ${y - vy} A${rx} ${ry} ${phi} 1 1 ${x + vx} ${y + vy} A${rx} ${ry} ${phi} 1 1 ${x - vx} ${y - vy}`
      );
    }
    expect(tally(thin), 'thin ellipses').toEqual({ 4: 400 });
    // The rotation's angle rounds too (§5.12's third part): Fable's 50 × 0.05
    // ellipse is 4 cubics at φ = 0, and was 6 turned 180°.
    expect(
      segs(
        'M-35.35533905932738 -0.03535533905932738 A50 0.05 0 1 1 35.35533905932738 0.03535533905932738 A50 0.05 0 1 1 -35.35533905932738 -0.03535533905932738'
      )
    ).toHaveLength(4);
    expect(
      segs(
        'M35.35533905932738 -0.03535533905932738 A50 0.05 180 1 1 -35.35533905932738 0.03535533905932738 A50 0.05 180 1 1 35.35533905932738 -0.03535533905932738'
      )
    ).toHaveLength(4);
    // Near-semicircles keep their real offset, √(r² − h²) for a half chord
    // h, which a looser rule (Λ ≥ 1 − 1e-9) would drop: Astra's, Λ =
    // 0.9999999995, and Sol's.
    for (const [d, h, r] of [
      ['M-99.999999975 0 A100 100 0 0 1 99.999999975 0', 99.999999975, 100],
      ['M-1 0 A1.0000000004 1.0000000004 0 0 1 1 0', 1, 1.0000000004],
    ] as const) {
      const ss = segs(d);
      expect(ss, d).toHaveLength(2);
      // The arc's top, below a centre above the chord.
      const top = ss[0]![7];
      const want = Math.sqrt(r * r - h * h) - r;
      expect(Math.abs(top - want) / r, d).toBeLessThan(1e-10);
      expect(Math.abs(top + r) / r, d).toBeGreaterThan(2e-5);
    }
    // The band, pinned: on a half chord of 1 at x = X, an arc whose 1 − Λ is
    // 0.9 of 1e-13·Λ + 4·eΛ has its centre on the chord, and one at 1.1 has
    // it off. At X = 0 the 1e-13 dominates, at X = 1e6 the 4·eΛ, so neither
    // a fixed band (1e-13 or 1e-10) nor another multiple of eΛ passes.
    for (const X of [0, 1e6]) {
      // Λ and eΛ as §5.12 computes them, for φ = 0 and ends X ∓ 1.
      const eps = 2 ** -52;
      const band = (r: number) => {
        const lam = (1 / r) ** 2;
        const ex = eps * Math.max(Math.abs(X - 1), Math.abs(X + 1));
        const eLam = 2 * (((1 / r) * (ex + eps)) / r);
        return { lam, ratio: (1 - lam) / (1e-13 * lam + 4 * eLam) };
      };
      for (const [want, on] of [
        [0.9, true],
        [1.1, false],
      ] as const) {
        // r with (1 − Λ) ≈ want × the band, the band being nearly constant.
        const b0 = 1e-13 + 4 * 2 * (eps * Math.max(1, Math.abs(X) + 1) + eps);
        const r = 1 / Math.sqrt(1 - want * b0);
        const { lam, ratio } = band(r);
        expect(lam).toBeLessThan(1);
        expect(Math.abs(ratio - want), `X = ${X}`).toBeLessThan(0.02);
        const ss = segs(`M${X - 1} 0 A${r} ${r} 0 0 1 ${X + 1} 0`);
        // The arc's middle, r from the centre: r below the chord with the
        // centre on it, r − r√q with it off.
        const off = Math.abs(ss[0]![7] + r) / r;
        if (on) expect(off, `X = ${X}, ${want}`).toBeLessThan(1e-12);
        else expect(off, `X = ${X}, ${want}`).toBeGreaterThan(2e-7);
      }
    }
  });

  test('Z closes with a line, and starts the next command at the subpath start', () => {
    const subs = normalisePath('M0 0 H30 V30 Z m10 0 h10')!;
    expect(subs).toHaveLength(2);
    expect(subs[0]!.z).toBe(true);
    expect(subs[0]!.segs[2]).toEqual(line(30, 30, 0, 0));
    expect(subs[1]!.start).toEqual([10, 0]);
    expect(subs[1]!.segs).toEqual([line(10, 0, 20, 0)]);
    // No closing line where the path already ends at its start.
    expect(normalisePath('M0 0 H30 V30 L0 0 Z')![0]!.segs).toHaveLength(3);
  });

  test('anything but path data is null', () => {
    expect(normalisePath('')).toBeNull();
    expect(normalisePath('L0 0')).toBeNull();
    expect(normalisePath('M0 0 L10')).toBeNull();
    expect(normalisePath('nonsense')).toBeNull();
  });
});

describe('lengths and points', () => {
  test('a line is exact, and a cubic within 1e-9 of a fine Simpson rule', () => {
    expect(segmentLength(line(0, 0, 30, 40))).toBeCloseTo(50, 12);
    for (const s of [
      [10, 80, 40, 10, 65, 10, 95, 80],
      [0, 0, 300, 0, 300, 200, 600, 200],
      [0, 0, 0.2, 1, 0.8, 1, 1, 0],
    ] as Cubic[]) {
      const L = segmentLength(s);
      expect(Math.abs(L - simpson(s))).toBeLessThan(1e-9 * Math.max(1, L));
    }
    // A cusp included, at t = 1/3 and at 0.25, neither the rule's first
    // split point: the path is measured in two segments, split at it.
    for (const [d, c] of [
      ['M0 0 C -200 -200 -100 -300 300 900', 1 / 3],
      ['M0 0 C10 10 0 10 -30 -80', 0.25],
    ] as const) {
      const s = segs(d)[0]!;
      const L = measurePath(d).length;
      const want = simpson(s, 200_000, 0, c) + simpson(s, 200_000, c, 1);
      expect(Math.abs(L - want)).toBeLessThan(1e-9 * Math.max(1, L));
    }
  });

  test('the Gauss–Legendre literals are the 17-digit abscissae and weights', () => {
    // Computed to 20 digits with 60-digit fixed point (Newton on P₁₆).
    const xs = [
      '0.09501250983763744018',
      '0.28160355077925891323',
      '0.45801677765722738634',
      '0.61787624440264374844',
      '0.75540440835500303389',
      '0.86563120238783174388',
      '0.94457502307323257607',
      '0.98940093499164993259',
    ];
    const ws = [
      '0.18945061045506849628',
      '0.18260341504492358886',
      '0.16915651939500253818',
      '0.14959598881657673208',
      '0.12462897125553387205',
      '0.09515851168249278480',
      '0.06225352393864789286',
      '0.02715245941175409485',
    ];
    expect(GL_ABSCISSAE).toEqual(xs.map(Number));
    expect(GL_WEIGHTS).toEqual(ws.map(Number));
  });

  test('the point at a length: residual under 1e-9 by an independent sum, first iterate ℓ / L', () => {
    const s: Cubic = [0, 0, 300, 0, 300, 200, 600, 200];
    const L = segmentLength(s);
    for (const f of [0, 0.01, 0.25, 0.5, 0.77, 0.999, 1]) {
      const t = paramAtLength(s, L, f * L);
      expect(Math.abs(simpson(s, 200_000, 0, t) - f * L)).toBeLessThan(1e-9);
    }
    // On a line with even speed the first iterate is the answer.
    const l = line(0, 0, 90, 0);
    expect(paramAtLength(l, 90, 30)).toBe(30 / 90);
    // A segment of length 0 starts at, and stays at, 0.
    expect(paramAtLength([5, 5, 5, 5, 5, 5, 5, 5], 0, 0)).toBe(0);
  });

  test('a path scaled by a power of two has the scaled length, points and the same angles', () => {
    // The tolerances are relative to the segment's size and the piece's
    // length, so from 2⁻¹⁶⁰ to 2¹⁰⁰ every step scales exactly. With them
    // in user units, the cusp's point at u = 0.5 was 24% of the length off
    // at 2⁻¹⁶⁰ and the cubic's angle 6.9° off.
    const shapes: Record<string, (k: number) => string> = {
      lines: (k) => `M0 0 L${30 * k} ${40 * k} L${90 * k} ${10 * k}`,
      cubic: (k) =>
        `M${10 * k} ${80 * k} C${40 * k} ${10 * k} ${65 * k} ${10 * k} ${95 * k} ${80 * k}`,
      quadratics: (k) =>
        `M0 0 Q${50 * k} ${100 * k} ${100 * k} 0 T${200 * k} 0`,
      arc: (k) => `M0 0 A${60 * k} ${30 * k} 30 1 1 ${100 * k} ${20 * k}`,
      cusp: (k) =>
        `M0 0 C${-200 * k} ${-200 * k} ${-100 * k} ${-300 * k} ${300 * k} ${900 * k}`,
      closed: (k) =>
        `M${10 * k} ${10 * k} C${60 * k} 0 ${90 * k} ${40 * k} ${80 * k} ${80 * k} L${20 * k} ${90 * k} Z`,
    };
    const us = [0, 0.013, 0.25, 0.5, 0.731, 0.999, 1];
    for (const [name, d] of Object.entries(shapes)) {
      const ref = measurePath(d(1));
      const want = us.map((u) => ref.at(u));
      for (let n = -160; n <= 100; n += 10) {
        const k = 2 ** n;
        const m = measurePath(d(k));
        expect(Math.abs(m.length / k - ref.length), `${name} 2^${n}`).toBe(0);
        us.forEach((u, i) => {
          const p = m.at(u);
          const w = want[i]!;
          const at = `${name} 2^${n} at(${u})`;
          expect(Math.abs(p.x / k - w.x), at).toBe(0);
          expect(Math.abs(p.y / k - w.y), at).toBe(0);
          expect(Math.abs(p.angle - w.angle), at).toBe(0);
        });
      }
    }
  });

  test('the inversion takes the same steps at lengths 1e-20 to 1e12 as at 100', () => {
    // The same count at each length. A stop in user units (1e-9) is below
    // the rounding of a length of 1e9: every inversion there ran its 60
    // steps, and with the exits for t's resolution takes up to 6 at 1e7 to
    // 1e12, against 3. A speed check in user units (1e-12) bisected at
    // lengths 1e-14 and 1e-20, 33 to 40 steps.
    const base: Cubic = [0, 0, 300, 0, 300, 200, 600, 200];
    const steps = (len: number) => {
      const k = len / segmentLength(base);
      const s = base.map((v) => v * k) as unknown as Cubic;
      const L = segmentLength(s);
      return [0.01, 0.1, 0.25, 0.5, 0.77, 0.9, 0.999].map((f) => {
        paramAtLength(s, L, f * L);
        return inversionSteps;
      });
    };
    const at100 = steps(100);
    expect(Math.max(...at100)).toBeLessThanOrEqual(4);
    for (const len of [1e-20, 1e-14, 1e4, 1e7, 1e9, 1e12]) {
      steps(len).forEach((n, i) =>
        expect(n, `${len}, piece ${i}`).toBe(at100[i])
      );
    }
  });

  test("the inversion stops where t can't move: a piece beside a cusp", () => {
    // The stop (1e-13 · L) covers the length's rounding, not t's resolution:
    // here a step of one ulp in t moves the length by more than the stop.
    // Before the exits for a step that leaves t unchanged and a bracket of
    // two adjacent doubles, Sol's at(0.5), on a middle piece about 1e-9
    // long, ran all 60 steps, and on the narrow piece beside the cusp near
    // t = 1 of Fable's cubics 135 and 190 of 199 inversions did.
    measurePath('M0.00001 0 C500.000005 0 0 0 499.999995 0').at(0.5);
    expect(inversionSteps).toBeLessThanOrEqual(15);
    for (const end of [100.02, 100.002]) {
      const c: Cubic = [0, 0, 50, 0, end, 0, 100, 0];
      const h = hodograph(c);
      const pieces = cuspPieces(c, h, stopOf(h) !== null);
      expect(pieces.length).toBe(2);
      const q = pieces[1]!;
      expect(q.t1 - q.t0).toBeLessThan(1e-3);
      for (let i = 1; i < 200; i++) {
        const want = (i / 200) * q.L;
        const t = paramAtLength(c, q.L, want, q.t0, q.t1);
        expect(inversionSteps, `${end} ${i}`).toBeLessThanOrEqual(12);
        expect(
          Math.abs(segmentLength(c, q.t0, t) - want) / q.L,
          `${end} ${i}`
        ).toBeLessThan(1e-10);
      }
    }
  });

  test('the quadrature floor bounds the work beside a near-cusp (length tolerances review, Fable)', () => {
    // Each call's 16-point rules against 3 times today's count, each checked
    // as it returns, so without the floor (2⁻¹⁴ · P) the test fails at its
    // first call in milliseconds rather than running on: the length on the
    // interval of 1e-4 takes 2,727 rules there, its inversions 51,006, the
    // inversions on 1e-6 4.8 million, and Sol's measure 5.9 million (5 s
    // with its at()s).
    const rules = (f: () => unknown) => {
      const before = quadratureRules;
      f();
      return quadratureRules - before;
    };
    // Three times today's count, and at least 30, so a small count leaves
    // room for a legitimate split or two (a count of 3 can only grow to 9,
    // 15, ...; Fable).
    const within = (what: string, n: number, today: number) =>
      expect(n, `${what}: ${n} rules, ${today} today`).toBeLessThanOrEqual(
        Math.max(3 * today, 30)
      );
    // Fable's cubic: no cusp, but its speed falls to 4.4e-8 at t =
    // 0.3568447326 (8.5e-5 at 0.356845, the centre most rows use).
    // Measuring from t = 0 (measurePath, at()) never takes a short interval
    // across that point; a short piece across it is what the floor is for.
    const c: Cubic = [
      0, 0, -9.817867749370635, -22.32542601414025, -44.46566558908671,
      9.144111722707748, 112.32113072098466, -31.77094292923747,
    ];
    expect(cuspsOf(hodograph(c))).toEqual([]);
    // [width, centre, the length's rules today, the three inversions' rules
    // today]. The 1e-8 row is centred on the speed minimum itself: at
    // 0.356845 it would not contain it and would guard nothing (Fable); the
    // others stay at 0.356845, where the first halving doesn't land on the
    // minimum.
    const today: [number, number, number, number][] = [
      [1e-4, 0.356845, 27, 486],
      [1e-6, 0.356845, 3, 72],
      [1e-2, 0.356845, 9, 927],
      [1e-8, 0.3568447326, 3, 39],
    ];
    for (const [w, centre, len, inv] of today) {
      const a = centre - w / 2;
      const b = centre + w / 2;
      let L = 0;
      within(
        `length on ${w}`,
        rules(() => (L = segmentLength(c, a, b))),
        len
      );
      expect(L).toBeGreaterThan(0);
      within(
        `inversions on ${w}`,
        rules(() => {
          for (const f of [0.1, 0.5, 0.9]) paramAtLength(c, L, f * L, a, b);
        }),
        inv
      );
    }
    let m!: ReturnType<typeof measurePath>;
    const d = `M0 0 C${c.slice(2).join(' ')}`;
    within(
      'measuring Fable’s cubic',
      rules(() => (m = measurePath(d))),
      111
    );
    within(
      'at() on Fable’s cubic',
      rules(() => {
        for (let i = 0; i <= 20; i++) m.at(i / 20);
      }),
      10656
    );
    // Sol's: the controls fly out and back on a line, so the speed has a
    // kink where the direction reverses.
    const sol = 'M0.00001 0 C500.000005 0 0 0 499.999995 0';
    within(
      'measuring Sol’s cubic',
      rules(() => (m = measurePath(sol))),
      9
    );
    within(
      'at() on Sol’s cubic',
      rules(() => {
        for (let i = 0; i <= 20; i++) m.at(i / 20);
      }),
      366
    );
  });

  test('measurePath gives the length, whether it is closed, and at(u)', () => {
    const m = measurePath('M0 0 H30 V40');
    expect(m.length).toBe(70);
    expect(m.closed).toBe(false);
    expect(m.at(0)).toEqual({ x: 0, y: 0, angle: 0 });
    expect(m.at(1)).toEqual({ x: 30, y: 40, angle: 90 });
    const mid = m.at(0.5);
    expect(mid.x).toBeCloseTo(30, 9);
    expect(mid.y).toBeCloseTo(5, 9);
    expect(mid.angle).toBe(90);
    // At a corner, the side after it.
    expect(m.at(30 / 70).angle).toBe(90);
    expect(m.at(30 / 70 - 1e-9).angle).toBe(0);
    expect(measurePath('M0 0 H30 V30 Z').closed).toBe(true);
    // Closed without Z: the last point is the first.
    expect(measurePath('M0 0 H30 V30 L0 0').closed).toBe(true);
    expect(() => m.at(NaN)).toThrow(RangeError);
  });

  test('the result does not depend on the order of samples', () => {
    // motionPath's maps hold the only state (the shared point of a sample),
    // so the shuffled samples go through them, the maps interleaved.
    const d = 'M10 80 C40 10 65 10 95 80 S150 150 180 80 Q 200 0 120 20 Z';
    const us = Array.from({ length: 41 }, (_, i) => -0.5 + (i / 40) * 3);
    const opts = {
      rotate: true,
      end: 2,
      align: [1, 0.2, -0.3, 1, 5, 6] as const,
    };
    const read = (v: Record<string, unknown>, u: number, k: string) =>
      mapOf(v, k)(u, 0, 1);
    const ascending = motionPath(d, opts);
    const a = us.map((u) =>
      ['x', 'y', 'rotate'].map((k) => read(ascending, u, k))
    );
    const shuffled = motionPath(d, opts);
    const order = [...us].sort((x, y) => Math.sin(x * 999) - Math.sin(y * 999));
    const b = new Map<number, number[]>();
    order.forEach((u, i) => {
      const keys = i % 2 ? ['rotate', 'y', 'x'] : ['y', 'x', 'rotate'];
      const got = Object.fromEntries(
        keys.map((k) => [k, read(shuffled, u, k)])
      );
      b.set(u, [got.x!, got.y!, got.rotate!]);
    });
    us.forEach((u, i) => expect(b.get(u)).toEqual(a[i]));
    // And measurePath agrees with itself either way.
    const m = measurePath(d);
    const fresh = measurePath(d);
    for (const u of order) expect(m.at(u)).toEqual(fresh.at(u));
  });
});

describe('motionPath', () => {
  test('keys: x and y, rotate with the rotate option, and props', () => {
    const v = motionPath('M0 0 L100 0');
    expect(Object.keys(v)).toEqual(['x', 'y']);
    expect(v.x).toMatchObject({ from: 0, to: 1 });
    expect(mapOf(v, 'x')(0.25, 0, 1)).toBe(25);
    expect(Object.keys(motionPath('M0 0 L100 0', { rotate: true }))).toEqual([
      'x',
      'y',
      'rotate',
    ]);
    const r = motionPath('M0 0 L0 100', { rotate: -90, start: 0.2, end: 0.8 });
    expect(r.rotate).toMatchObject({ from: 0.2, to: 0.8 });
    expect(mapOf(r, 'rotate')(0.5, 0, 1)).toBe(0);
    expect(
      Object.keys(motionPath('M0 0 L1 0', { props: ['px', 'py'] }))
    ).toEqual(['px', 'py']);
    expect(
      Object.keys(motionPath('M0 0 L1 0', { props: ['px', 'py', 'angle'] }))
    ).toEqual(['px', 'py', 'angle']);
    expect(
      Object.keys(
        motionPath('M0 0 L1 0', { props: ['px', 'py'], rotate: true })
      )
    ).toEqual(['px', 'py', 'rotate']);
    // The tracks keep the tween's ease.
    expect(v.x).not.toHaveProperty('ease');
  });

  test('a map gives the same value for a parameter whatever was asked before', () => {
    const v = motionPath('M0 0 C 50 100 100 -100 150 0', { rotate: true });
    const x = mapOf(v, 'x');
    const a = mapOf(v, 'rotate');
    const first = [x(0.3, 0, 1), a(0.3, 0, 1)];
    x(0.9, 0, 1);
    a(0.1, 0, 1);
    expect([x(0.3, 0, 1), a(0.3, 0, 1)]).toEqual(first);
  });

  test('offset is added to every point; the path’s (0, 0) is the origin', () => {
    const v = motionPath('M0 0 L100 0', { offset: [5, -7] });
    expect(mapOf(v, 'x')(0, 0, 1)).toBe(5);
    expect(mapOf(v, 'y')(1, 0, 1)).toBe(-7);
  });

  test('align maps points and tangents, then offset is added', () => {
    // A quarter turn and a translation.
    const v = motionPath('M0 0 L100 0', {
      rotate: true,
      align: [0, 1, -1, 0, 10, 20],
      offset: [1, 2],
    });
    expect(mapOf(v, 'x')(1, 0, 1)).toBe(11);
    expect(mapOf(v, 'y')(1, 0, 1)).toBe(122);
    expect(mapOf(v, 'rotate')(0.5, 0, 1)).toBe(90);
    // A reflection turns the other way.
    const m = motionPath('M0 0 L100 0 L100 100', {
      rotate: true,
      align: [1, 0, 0, -1, 0, 0],
    });
    expect(mapOf(m, 'rotate')(0.75, 0, 1)).toBe(-90);
    expect(mapOf(m, 'y')(1, 0, 1)).toBe(-100);
  });

  test('past the ends of an open path, the end segments extend with the angle held', () => {
    const m = measurePath('M0 0 L100 0');
    expect(m.at(-0.5).x).toBeCloseTo(-50, 12);
    expect(m.at(-0.5).angle).toBe(0);
    expect(m.at(1.5).x).toBeCloseTo(150, 12);
    expect(m.at(1.5).y).toBe(0);
    const c = measurePath('M0 0 C 50 0 100 50 100 100');
    const end = c.at(1);
    const past = c.at(1.1);
    expect(end.angle).toBeCloseTo(90, 9);
    expect(past.angle).toBe(end.angle);
    expect(past.x).toBeCloseTo(100, 9);
    expect(past.y).toBeCloseTo(100 + 0.1 * c.length, 9);
  });

  test('a closed path wraps, and its angle accumulates a lap’s turn per lap', () => {
    const sq = measurePath('M0 0 H100 V100 H0 Z');
    expect(sq.at(0).angle).toBe(0);
    expect(sq.at(0.25).angle).toBe(90);
    expect(sq.at(0.99).angle).toBe(270);
    expect(sq.at(1)).toEqual({ x: 0, y: 0, angle: 360 });
    // The corrected quadrature puts a line's length an ulp off, so the point
    // at a corner is within rounding.
    const q = sq.at(1.25);
    expect(q.x).toBeCloseTo(100, 12);
    expect(q.y).toBeCloseTo(0, 12);
    expect(q.angle).toBe(450);
    expect(sq.at(2.5).angle).toBe(720 + 180);
    expect(sq.at(-0.25)).toEqual({ x: 0, y: 100, angle: -90 });
    // A circle turns smoothly, with no jump at the seam.
    const circle = measurePath(
      'M100 0 A100 100 0 1 1 -100 0 A100 100 0 1 1 100 0'
    );
    let prev = circle.at(0).angle;
    for (let i = 1; i <= 800; i++) {
      const a = circle.at(i / 400).angle;
      expect(a - prev).toBeGreaterThan(0);
      expect(a - prev).toBeLessThan(2);
      prev = a;
    }
    expect(prev).toBeCloseTo(circle.at(0).angle + 720, 9);
    // motionPath's end: 2 goes round twice, and ends on the side arriving
    // at the seam; at 1, passing it, the side after.
    const v = motionPath('M0 0 H100 V100 H0 Z', { end: 2, rotate: true });
    expect(mapOf(v, 'rotate')(2, 0, 1)).toBe(630);
    expect(mapOf(v, 'rotate')(1, 0, 1)).toBe(360);
    expect(sq.at(2).angle).toBe(720);
  });

  test('a long smooth turn unwraps without a jump: the table holds a point every 90°', () => {
    // A spiral of cubics turning 720° within one segment chain.
    const pts: [number, number][] = [];
    for (let i = 0; i <= 64; i++) {
      const th = (i / 64) * 4 * Math.PI;
      const r = 50 + i * 3;
      pts.push([r * Math.cos(th), r * Math.sin(th)]);
    }
    const m = measurePath(pts);
    let prev = m.at(0).angle;
    for (let i = 1; i <= 1000; i++) {
      const a = m.at(i / 1000).angle;
      expect(Math.abs(a - prev)).toBeLessThan(10);
      prev = a;
    }
    expect(prev - m.at(0).angle).toBeGreaterThan(690);
    // One cubic that turns about 270° (a loop).
    const loop = measurePath('M0 0 C 200 0 -100 -100 0 100');
    let p = loop.at(0).angle;
    let span = 0;
    for (let i = 1; i <= 1000; i++) {
      const a = loop.at(i / 1000).angle;
      expect(Math.abs(a - p)).toBeLessThan(20);
      span = Math.max(span, Math.abs(a - loop.at(0).angle));
      p = a;
    }
    expect(span).toBeGreaterThan(180);
  });

  test('tangents where the first derivative is zero: the first nonzero one, one-sided at the ends', () => {
    // A leading control at the start point: the direction of B″(0).
    expect(measurePath('M0 0 C0 0 100 100 100 0').at(0).angle).toBeCloseTo(
      45,
      9
    );
    // A leading S has its first control at the current point.
    expect(measurePath('M0 0 S100 100 100 0').at(0).angle).toBeCloseTo(45, 9);
    // A trailing control at the end point: the limit from inside, −B″(1).
    expect(measurePath('M0 0 C50 0 100 50 100 50').at(1).angle).toBeCloseTo(
      45,
      9
    );
    // A segment of zero length is not on the path.
    const z = measurePath('M0 0 L50 0 L50 0 L50 50');
    expect(z.at(0.5).angle).toBe(90);
    expect(z.at(0.4999).angle).toBe(0);
  });

  test('a cusp inside a cubic jumps by +180°, taking the side after it', () => {
    const c = measurePath('M0 0 C 100 100 0 100 100 0');
    expect(c.at(0).angle).toBeCloseTo(45, 12);
    expect(c.at(0.49).angle).toBeLessThan(90);
    expect(c.at(0.5).angle).toBeCloseTo(270, 9);
    expect(c.at(0.51).angle).toBeGreaterThan(270);
    expect(c.at(1).angle).toBeCloseTo(315, 9);
  });

  test('a reversal within 1e-9° of ±180° is +180°, either side', () => {
    const back = measurePath('M0 0 L100 0 L0 0');
    expect(back.at(0.75).angle).toBe(180);
    // atan2 puts these an ulp-sized angle either side of ±180°.
    const above = measurePath('M0 0 L100 0 L0 1e-12');
    const below = measurePath('M0 0 L100 0 L0 -1e-12');
    expect(above.at(0.75).angle).toBeCloseTo(180, 9);
    expect(below.at(0.75).angle).toBeCloseTo(180, 9);
    // Outside the tolerance the turn is the wrapped one.
    const outside = measurePath('M0 0 L100 0 L0 -1e-3').at(0.75).angle;
    expect(outside).toBeLessThan(-179.999);
    expect(outside).toBeGreaterThan(-180);
    // A cusp turn chains: back and forth twice is +360°.
    const twice = measurePath('M0 0 L100 0 L0 0 L100 0');
    expect(twice.at(0.9).angle).toBe(360);
  });

  test('through points: the control formula, curviness, duplicates removed', () => {
    const v = motionPath(
      [
        [0, 0],
        [100, 0],
        [100, 0],
        [200, 100],
      ],
      { curviness: 0 }
    );
    // Straight lines: the midpoint of the first chord.
    expect(mapOf(v, 'y')(0.2, 0, 1)).toBeCloseTo(0, 9);
    const m = measurePath([
      [0, 0],
      [200, -80],
      [400, 0],
    ]);
    // P₁'s tangent is P₂ − P₀: horizontal, and the curve is symmetric.
    const mid = m.at(0.5);
    expect(mid.x).toBeCloseTo(200, 9);
    expect(mid.y).toBeCloseTo(-80, 9);
    expect(mid.angle).toBeCloseTo(0, 9);
    // The start control lies on the chord, a third of the way: the start
    // tangent is the chord's direction.
    expect(m.at(0).angle).toBeCloseTo(
      (Math.atan2(-80, 200) * 180) / Math.PI,
      9
    );
    // The formula on uneven spacing: before P₁, P₁ − k·T·d₀/(3(d₀ + d₁)).
    const k = 0.5;
    const pts: [number, number][] = [
      [0, 0],
      [30, 40],
      [130, 40],
    ];
    const d0 = 50;
    const d1 = 100;
    const T = [130, 40];
    const c2 = [
      30 - (k * T[0]! * d0) / (3 * (d0 + d1)),
      40 - (k * T[1]! * d0) / (3 * (d0 + d1)),
    ];
    const c1 = [(k * 30) / 3, (k * 40) / 3];
    const s: Cubic = [0, 0, c1[0]!, c1[1]!, c2[0]!, c2[1]!, 30, 40];
    const first = segmentLength(s);
    const mm = measurePath(pts, { curviness: k });
    const p = mm.at(first / 2 / mm.length);
    const want = pointAt(s, paramAtLength(s, first, first / 2));
    expect(p.x).toBeCloseTo(want[0], 9);
    expect(p.y).toBeCloseTo(want[1], 9);
  });

  test('a closed list of points wraps, with cyclic tangents and no corner at the seam', () => {
    const m = measurePath([
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
      [0, 0],
    ]);
    expect(m.closed).toBe(true);
    // P₀'s tangent is P₁ − P₃.
    expect(m.at(0).angle).toBeCloseTo(-45, 9);
    expect(m.at(1).angle).toBeCloseTo(315, 9);
    expect(Math.abs(m.at(1 - 1e-9).angle - m.at(1).angle)).toBeLessThan(1e-3);
  });

  test('build errors', () => {
    buildError(() => motionPath(''), /empty/);
    buildError(() => motionPath('M0 0 L10'), /not path data/);
    buildError(() => motionPath('M0 0 L10 0 M20 0 L30 0'), /2 subpaths/);
    buildError(() => motionPath('M0 0 L10 0 Z L5 5'), /2 subpaths/);
    buildError(() => motionPath('M0 0 L0 0'), /zero length/);
    buildError(() => motionPath('M0 0'), /zero length/);
    buildError(
      () => motionPath({} as unknown as string),
      /elements are not accepted/
    );
    buildError(() => motionPath([[0, 0]]), /two distinct points/);
    buildError(
      () =>
        motionPath([
          [0, 0],
          [0, 0],
        ]),
      /two distinct points/
    );
    buildError(
      () =>
        motionPath([
          [0, 0],
          [10, 0],
          [0, 0],
        ]),
      /closed list of points needs at least three/
    );
    buildError(
      () => motionPath([[0, 0], [1, NaN] as [number, number]]),
      /point 1/
    );
    buildError(
      () =>
        motionPath(
          [
            [0, 0],
            [1, 1],
          ],
          { curviness: -1 }
        ),
      /curviness/
    );
    buildError(
      () => motionPath('M0 0 L1 1', { curviness: 1 }),
      /curviness is for a path through points/
    );
    buildError(() => motionPath('M0 0 L1 1', { start: NaN }), /start/);
    buildError(() => motionPath('M0 0 L1 1', { end: Infinity }), /end/);
    buildError(
      () => motionPath('M0 0 L1 1', { rotate: 'yes' as unknown as boolean }),
      /rotate/
    );
    buildError(
      () => motionPath('M0 0 L1 1', { props: ['x'] }),
      /two or three distinct/
    );
    buildError(
      () => motionPath('M0 0 L1 1', { props: ['a', 'a'] }),
      /two or three distinct/
    );
    buildError(
      () => motionPath('M0 0 L1 1', { props: ['a', 'duration'] }),
      /tween option/
    );
    buildError(
      () => motionPath('M0 0 L1 1', { props: ['a', 'b', 'c'], rotate: false }),
      /rotate is false/
    );
    buildError(
      () =>
        motionPath('M0 0 L1 1', { offset: [1] as unknown as [number, number] }),
      /offset/
    );
    buildError(
      () =>
        motionPath('M0 0 L1 1', {
          align: [1, 0, 0] as unknown as [
            number,
            number,
            number,
            number,
            number,
            number,
          ],
        }),
      /align must be a matrix/
    );
    buildError(
      () => motionPath('M0 0 L1 1', { align: [1, 2, 2, 4, 0, 0] }),
      /determinant/
    );
    buildError(
      () => motionPath('M0 0 L1 1', { autoRotate: true } as never),
      /unknown option "autoRotate"/
    );
    buildError(() => measurePath('M0 0 L1 1 M2 2 L3 3'), /subpaths/);
    buildError(
      () => measurePath('M0 0 L1 1', { rotate: true } as never),
      /unknown option/
    );
  });

  test('on a program it samples what measurePath gives, and the reference evaluator agrees', () => {
    const d = 'M0 0 C 50 100 100 -100 150 0 Z';
    const target = { px: 0, py: 0, angle: 0 };
    const p = createProgram();
    p.place(
      to(target, {
        ...motionPath(d, { props: ['px', 'py', 'angle'], end: 2 }),
        duration: 1000,
        ease: 'inOutBack',
      }),
      { at: 0 }
    );
    const m = measurePath(d);
    const easeOf = resolveEase('inOutBack');
    for (const T of [0, 1, 137, 500, 999, 1000, 1500]) {
      const s = p.sample(T).get(target)!;
      const ref = new Reference(p.core).sample(T);
      for (const ch of ['px', 'py', 'angle']) {
        const chan = [...ref.keys()].find(
          (c) => c.target === target && c.name === ch
        )!;
        expect(formatValue(ref.get(chan) as Value)).toBe(
          formatValue(s.get(ch) as Value)
        );
      }
      const pt = m.at(2 * (T >= 1000 ? 1 : easeOf(T / 1000)));
      expect(numberOf(s.get('px') as Value)).toBe(pt.x);
      expect(numberOf(s.get('py') as Value)).toBe(pt.y);
      if (T < 1000) {
        expect(numberOf(s.get('angle') as Value)).toBe(pt.angle);
      } else {
        // At end: 2 the angle arriving at the seam, held by the fill.
        expect(numberOf(s.get('angle') as Value)).toBeCloseTo(
          m.at(2 - 1e-12).angle,
          6
        );
      }
    }
  });

  test('its vars build as a tween', () => {
    const target = { px: 0, py: 0, angle: 0 };
    expect(() =>
      to(target, {
        ...motionPath('M0 0 C 50 100 100 -100 150 0', {
          props: ['px', 'py', 'angle'],
        }),
        duration: 500,
      })
    ).not.toThrow();
  });
});

describe('drawPath', () => {
  test('dash, offset and pathLength at each end, and no ease unless given', () => {
    expect(drawPath('20% 50%', [0.1, 0.9])).toEqual({
      strokeDasharray: {
        from: `${0.5 - 0.2} 10`,
        to: `${0.9 - 0.1} 10`,
        precision: 6,
      },
      strokeDashoffset: { from: -0.2, to: -0.1, precision: 6 },
      'attr:pathLength': { from: 1, to: 1 },
    });
    expect(drawPath('0% 0%', '0% 30%').strokeDashoffset).toEqual({
      from: 0,
      to: 0,
      precision: 6,
    });
  });

  test('ends within 1e-6 of 0 or 1 snap, and a segment shorter than 1e-6 has length 0', () => {
    // Shares summing to 1.0000000000000002 and 0.9999999999999999 are full.
    const a = drawPath('0% 0%', [0, 0.33 + 0.56 + 0.11]);
    expect(a.strokeDasharray!.to).toBe('1 10');
    expect(a.strokeDasharray!.fill).toBe('backwards');
    const b = drawPath('0% 0%', [0, 0.6 + 0.3 + 0.1]);
    expect(b.strokeDasharray!.to).toBe('1 10');
    expect(drawPath([1e-6, 0.5], [0.2, 1 - 1e-6]).strokeDashoffset!.from).toBe(
      0
    );
    // a ≤ b within 1e-6: a segment shorter than that is written 0 10.
    const c = drawPath([0.1 + 0.2, 0.3], [0, 1]);
    expect(c.strokeDasharray!.from).toBe('0 10');
    expect(c.strokeDashoffset!.from).toBe(-(0.1 + 0.2));
    expect(drawPath([0.5, 0.5 + 5e-7], [0, 1]).strokeDasharray!.from).toBe(
      '0 10'
    );
  });

  test('the cap switch at 1e-6 / len, butt at length 0, and the cap when neither end is 0', () => {
    expect(
      drawPath('50% 50%', '0% 100%', { caps: 'round' }).strokeLinecap
    ).toEqual({
      from: 'butt',
      to: 'round',
      switch: 1e-6,
      fill: 'backwards',
    });
    expect(
      drawPath('0% 40%', '40% 40%', { caps: 'square' }).strokeLinecap
    ).toEqual({
      from: 'square',
      to: 'butt',
      switch: 1 - 1e-6 / 0.4,
    });
    expect(
      drawPath('0% 40%', '20% 60%', { caps: 'round' }).strokeLinecap
    ).toEqual({
      from: 'round',
      to: 'round',
    });
    expect(
      drawPath('0% 0%', '50% 50%', { caps: 'round' }).strokeLinecap
    ).toEqual({
      from: 'butt',
      to: 'butt',
    });
    // A computed segment of 5.6e-17 counts as length 0.
    expect(
      drawPath([0, 0.1 + 0.2 - 0.3], [0, 0.5], { caps: 'round' }).strokeLinecap
    ).toMatchObject({ from: 'butt', to: 'round', switch: 1e-6 / 0.5 });
    // butt, the default, writes no cap.
    expect(drawPath('0% 0%', '0% 100%')).not.toHaveProperty('strokeLinecap');
    expect(drawPath('0% 0%', '0% 100%', { caps: 'butt' })).not.toHaveProperty(
      'strokeLinecap'
    );
  });

  test('the let-go fills, in each property, and letGo: false', () => {
    const fills = (v: Record<string, { fill?: string }>) =>
      Object.values(v).map((o) => o.fill);
    expect(fills(drawPath('0% 0%', '0% 100%', { caps: 'round' }))).toEqual(
      Array(4).fill('backwards')
    );
    expect(fills(drawPath('0% 100%', '100% 100%', { caps: 'round' }))).toEqual(
      Array(4).fill('forwards')
    );
    expect(fills(drawPath('0% 100%', [0, 1]))).toEqual(Array(3).fill('none'));
    expect(fills(drawPath('0% 50%', '0% 80%'))).toEqual(
      Array(3).fill(undefined)
    );
    expect(
      fills(drawPath('0% 0%', '0% 100%', { caps: 'round', letGo: false }))
    ).toEqual(Array(4).fill(undefined));
  });

  test('its own ease in every property', () => {
    const ease = (p: number) => p;
    const v = drawPath('0% 0%', '0% 100%', { caps: 'round', ease });
    for (const o of Object.values(v)) expect(o.ease).toBe(ease);
    const b = drawPath('0% 0%', '0% 100%', { ease: 'outBack' });
    for (const o of Object.values(b)) expect(o.ease).toBe('outBack');
  });

  test("with no ease of its own, its tracks take the tween's ease, the timeline default or 'outQuad'; its own wins", () => {
    // The offset from 0 to -0.5, sampled halfway: linear -0.25, outQuad
    // -0.375 (§5.12).
    const halfway = (anim: (s: object) => Animation): string => {
      const stroke = {
        strokeDasharray: '1 10',
        strokeDashoffset: 0,
        'attr:pathLength': 1,
      };
      const p = createProgram();
      p.place(anim(stroke), { at: 0 });
      return formatValue(
        p.sample(50).get(stroke)!.get('strokeDashoffset') as Value
      );
    };
    const draw = (options?: { ease: 'linear' }) =>
      drawPath('0% 0%', '50% 100%', options);
    expect(halfway((s) => to(s, { ...draw(), duration: 100 }))).toBe('-0.375');
    expect(
      halfway((s) => to(s, { ...draw(), duration: 100, ease: 'linear' }))
    ).toBe('-0.25');
    expect(
      halfway((s) =>
        timeline({ defaults: { ease: 'linear' } }).to(s, {
          ...draw(),
          duration: 100,
        })
      )
    ).toBe('-0.25');
    expect(
      halfway((s) =>
        to(s, { ...draw({ ease: 'linear' }), duration: 100, ease: 'inQuad' })
      )
    ).toBe('-0.25');
  });

  test('a from or to that JSON cannot show (a bigint, a revoked Proxy, a symbol, a throwing toJSON) is a build error naming drawPath, with the value shown', () => {
    const { proxy, revoke } = Proxy.revocable([0, 1], {});
    revoke();
    for (const [bad, shownAs] of [
      [1n, '1n'],
      [proxy, 'a revoked Proxy'],
      [Symbol('s'), 'a symbol'],
      [
        {
          toJSON() {
            throw new Error('read');
          },
        },
        'an object',
      ],
    ] as const) {
      for (const which of ['from', 'to'] as const) {
        let thrown: unknown;
        try {
          if (which === 'from') drawPath(bad as never, '0% 100%');
          else drawPath('0% 0%', bad as never);
        } catch (e) {
          thrown = e;
        }
        expect(thrown, `${which} ${shownAs}`).toBeInstanceOf(TempoError);
        expect((thrown as TempoError).code).toBe('build');
        expect((thrown as TempoError).message).toBe(
          `drawPath: ${which} must be 'a% b%' or [a, b] with 0 <= a <= b <= 1, got ${shownAs}`
        );
      }
    }
  });

  test('build errors', () => {
    buildError(
      () => drawPath([-0.1, 0.5], '0% 100%'),
      /from must have 0 <= a <= b <= 1/
    );
    buildError(() => drawPath([0.6, 0.5], '0% 100%'), /from must have/);
    buildError(() => drawPath('0% 0%', [0, 1.1]), /to must have/);
    buildError(() => drawPath('0% 0%', '0% 100'), /to must be 'a% b%'/);
    buildError(() => drawPath('0% 0%', 'all'), /to must be/);
    buildError(() => drawPath([NaN, 1], '0% 100%'), /from must be/);
    buildError(() => drawPath([0, 1, 2] as never, '0% 100%'), /from must be/);
    buildError(
      () => drawPath('0% 0%', '0% 100%', { caps: 'bevel' as never }),
      /caps must be/
    );
    buildError(
      () => drawPath('0% 0%', '0% 100%', { letGo: 'no' as never }),
      /letGo must be a boolean/
    );
    buildError(
      () => drawPath('0% 0%', '0% 100%', { fill: 'none' } as never),
      /unknown option "fill"/
    );
  });
});

describe('tangents where a control sits on an end point', () => {
  test('one-decimal coordinates: the end tangent is the limit from inside, not rounding noise', () => {
    const { r1 } = seeded(12345);
    for (let i = 0; i < 300; i++) {
      const p = Array.from({ length: 6 }, () => r1());
      // C … x y x y: the limit from inside is P2 − P1.
      const c = measurePath(
        `M${p[0]} ${p[1]} C${p[2]} ${p[3]} ${p[4]} ${p[5]} ${p[4]} ${p[5]}`
      );
      expect(
        off(c.at(1).angle, deg(p[5]! - p[3]!, p[4]! - p[2]!))
      ).toBeLessThan(1e-9);
      // Q with its control on its end: the chord's direction.
      const q = measurePath(
        `M${p[0]} ${p[1]} Q${p[2]} ${p[3]} ${p[2]} ${p[3]}`
      );
      expect(
        off(q.at(1).angle, deg(p[3]! - p[1]!, p[2]! - p[0]!))
      ).toBeLessThan(1e-9);
      // Three points with curviness 0: the last chord's direction.
      const pts: [number, number][] = [
        [p[0]!, p[1]!],
        [p[2]!, p[3]!],
        [p[4]!, p[5]!],
      ];
      if (new Set(pts.map(String)).size < 3) continue;
      const k = measurePath(pts, { curviness: 0 });
      expect(
        off(k.at(1).angle, deg(p[5]! - p[3]!, p[4]! - p[2]!))
      ).toBeLessThan(1e-9);
    }
  });

  test('the extension past the end goes along the end tangent', () => {
    const m = measurePath('M0.1 0.2 C50.2 0.3 100.3 50.4 100.3 50.4');
    expect(m.at(1).angle).toBeCloseTo(45, 9);
    const p = m.at(1.1);
    const dist = (0.1 * m.length) / Math.SQRT2;
    expect(p.x).toBeCloseTo(100.3 + dist, 9);
    expect(p.y).toBeCloseTo(50.4 + dist, 9);
    expect(p.angle).toBe(m.at(1).angle);
  });

  test('a straight cubic with its controls on its end has no turn', () => {
    const want = deg(50, 100);
    const m = measurePath('M0 0 C100 50 100 50 100 50');
    for (const u of [0, 0.5, 1, 1.1])
      expect(m.at(u).angle).toBeCloseTo(want, 9);
  });

  test('retracted handles, one decimal: no step beyond 180° at the finest resolution', () => {
    const { rnd, r1 } = seeded(7);
    for (let c = 0; c < 60; c++) {
      let x = r1();
      let y = r1();
      let d = `M${x} ${y}`;
      const n = 1 + Math.floor(rnd() * 5);
      for (let i = 0; i < n; i++) {
        const k = rnd();
        const ex = r1();
        const ey = r1();
        if (k < 0.5) {
          let c1 = [r1(), r1()];
          let c2 = [r1(), r1()];
          const rr = rnd();
          if (rr < 0.35) c2 = [ex, ey];
          else if (rr < 0.7) c1 = [x, y];
          d += ` C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${ex} ${ey}`;
        } else if (k < 0.65) d += ` L${ex} ${ey}`;
        else if (k < 0.8) d += ` Q${r1()} ${r1()} ${ex} ${ey}`;
        else if (k < 0.9) d += ` S${r1()} ${r1()} ${ex} ${ey}`;
        else
          d += ` A${r1(10, 200)} ${r1(10, 200)} ${r1(0, 180)} ${rnd() < 0.5 ? 0 : 1} ${rnd() < 0.5 ? 0 : 1} ${ex} ${ey}`;
        x = ex;
        y = ey;
      }
      if (rnd() < 0.3) d += ' Z';
      const m = measurePath(d);
      const step = largestStep((u) => m.at(u).angle, m.closed ? 2 : 1, 1500);
      expect(step, d).toBeLessThanOrEqual(180 + 1e-6);
    }
  });
});

describe('the turning subdivision terminates', () => {
  test('straight paths written with coincident controls, and a tiny align', () => {
    for (const [d, want] of [
      ['M0 0 C0 0 0 0 100 0', 0],
      ['M0 0 C0 0 0 0 100 100', 45],
      ['M0 0 S0 0 100 100', 45],
      ['M0.1 0.2 C0.1 0.2 0.1 0.2 100.3 50.7', deg(50.5, 100.2)],
    ] as const) {
      const m = measurePath(d);
      for (const u of [0, 0.25, 0.5, 1])
        expect(m.at(u).angle).toBeCloseTo(want, 9);
      // motionPath without an angle key, too.
      expect(mapOf(motionPath(d), 'x')(0.5, 0, 1)).toBeCloseTo(m.at(0.5).x, 9);
    }
    const v = motionPath('M0 0 L100 0', {
      align: [1e-200, 0, 0, 1, 0, 0],
      rotate: true,
    });
    expect(mapOf(v, 'x')(0.5, 0, 1)).toBe(5e-199);
    expect(mapOf(v, 'rotate')(0.5, 0, 1)).toBe(0);
    const w = motionPath('M0 0 L0 100', {
      align: [1e-200, 0, 0, 1e-200, 0, 0],
      rotate: true,
    });
    expect(mapOf(w, 'rotate')(0.5, 0, 1)).toBe(90);
  });
});

describe('cusps are segment boundaries', () => {
  // Exact cusps away from t = 0.5: B′(c) is (0, 0).
  const CUSPS = [
    ['M0 0 C2 -1 -0.5 -0.5 -3.5 5.5', 0.25],
    ['M0 0 C10 10 0 10 -30 -80', 0.25],
    ['M0 0 C -200 -200 -100 -300 300 900', 1 / 3],
  ] as const;

  test('a sample exactly at a cusp takes the side after it', () => {
    for (const [d, c] of CUSPS) {
      const s = segs(d)[0]!;
      const m = measurePath(d);
      const Lc = segmentLength(s, 0, c);
      const uc = Lc / m.length;
      expect(uc * m.length).toBe(Lc);
      // The side after: B″(c)'s direction.
      const ax = s[2] - s[0];
      const ay = s[3] - s[1];
      const bx = s[4] - s[2];
      const by = s[5] - s[3];
      const cx = s[6] - s[4];
      const cy = s[7] - s[5];
      const after = deg(
        (1 - c) * (by - ay) + c * (cy - by),
        (1 - c) * (bx - ax) + c * (cx - bx)
      );
      const at = m.at(uc).angle;
      expect(off(at, after), d).toBeLessThan(1e-6);
      // +180° from the side before, not a multiple of 360° away.
      expect(Math.abs(at - m.at(uc - 1e-9).angle - 180), d).toBeLessThan(1);
      expect(Math.abs(m.at(uc + 1e-9).angle - at), d).toBeLessThan(1);
    }
  });

  test("a cusp's fraction takes the side after it where u · length falls short of the cusp's length", () => {
    // The side after a cusp at c: B″(c)'s direction.
    const after = (s: readonly number[], c: number) =>
      deg(
        (1 - c) * (s[5]! - 2 * s[3]! + s[1]!) + c * (s[7]! - 2 * s[5]! + s[3]!),
        (1 - c) * (s[4]! - 2 * s[2]! + s[0]!) + c * (s[6]! - 2 * s[4]! + s[2]!)
      );
    let short = 0;
    const check = (s: readonly number[]) => {
      const d = `M${s[0]} ${s[1]} C${s.slice(2).join(' ')}`;
      const m = measurePath(d);
      const Lc = segmentLength(s as Cubic, 0, 0.25);
      const uc = Lc / m.length;
      if (uc * m.length < Lc) short++;
      const want = after(s, 0.25);
      expect(off(m.at(uc).angle, want), d).toBeLessThan(1e-6);
      expect(
        off(mapOf(motionPath(d, { rotate: true }), 'rotate')(uc, 0, 1), want),
        d
      ).toBeLessThan(1e-6);
    };
    // Scaled copies of one cusp at 0.25 (Astra's generator).
    for (let k = 1; k < 1000; k++) {
      check([0, 0, 2, -1, -0.5, -0.5, -3.5, 5.5].map((x) => x * k));
    }
    // Integer legs a, b and c = −9a − 6b, a cusp at 0.25 (Sol's generator).
    let x = 7321;
    const int = () =>
      Math.floor(
        ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 201
      ) - 100;
    for (let k = 0; k < 600; k++) {
      const a = [int(), int()];
      const b = [int(), int()];
      const c = [-9 * a[0]! - 6 * b[0]!, -9 * a[1]! - 6 * b[1]!];
      if (a[0] === 0 && a[1] === 0) continue;
      const P1 = a;
      const P2 = [a[0]! + b[0]!, a[1]! + b[1]!];
      check([0, 0, ...P1, ...P2, P2[0]! + c[0]!, P2[1]! + c[1]!]);
    }
    // The cases that matter: u · length an ulp below the cusp's length.
    expect(short).toBeGreaterThan(20);
    for (const [d, want] of [
      ['M0 0 C154 -77 -38.5 -38.5 -269.5 423.5', 144.46232220802563],
      ['M0 0 C40 38 44 82 -340 -524', 231.87481802870425],
    ] as const) {
      const m = measurePath(d);
      const uc = segmentLength(segs(d)[0]!, 0, 0.25) / m.length;
      expect(m.at(uc).angle, d).toBeCloseTo(want, 9);
    }
  });

  test("on later laps, a corner's fraction takes the side after it", () => {
    // Opus's triangles: m + f rounds, and u − m is often an ulp below f; the
    // segment's start is placed on the lap and compared with u itself.
    let n = 0;
    for (let i = 0; i < 300; i++) {
      const a = 37 + i * 1.7;
      const b = 53 + i * 0.9;
      const d = `M0 0 L${a} 0 L${a / 2} ${b} Z`;
      const m = measurePath(d);
      const lap = m.at(1).angle - m.at(0).angle;
      let at = 0;
      const ss = segs(d);
      for (let k = 0; k + 1 < ss.length; k++) {
        at += segmentLength(ss[k]!);
        const f = at / m.length;
        const after = m.at(f).angle;
        for (const laps of [1, 2, 3, 7, -1, -2]) {
          expect(
            m.at(laps + f).angle - laps * lap,
            `${d} lap ${laps}`
          ).toBeCloseTo(after, 6);
          n++;
        }
      }
    }
    expect(n).toBe(3600);
  });

  test('a whole u is the seam, even where a start rounds onto it', () => {
    // Sol's cases: laps + start rounds to u for a start under half an ulp of
    // u, which put u on the segment after the seam.
    const d = 'M0 0 L1e-14 0 L100 100 L0 100 Z';
    expect(measurePath(d).at(1)).toEqual({ x: 0, y: 0, angle: 360 });
    // The rotate track, from the start's angle: a lap of 360° arriving at
    // the seam on lap 2, not 405°.
    expect(
      mapOf(motionPath(d, { start: 1, end: 2, rotate: true }), 'rotate')(
        1,
        0,
        1
      )
    ).toBe(360);
    const m = measurePath('M0 0 L100 0 L100 100 L0 100 Z');
    for (const u of [2 ** 51, 2 ** 52, 2 ** 53, -(2 ** 52), -(2 ** 53)]) {
      const { x, y } = m.at(u);
      expect({ x, y }, `${u}`).toEqual({ x: 0, y: 0 });
    }
  });

  test('points just past a cusp are where an independent length puts them', () => {
    for (const [d, c] of [
      ...CUSPS,
      ['M0 0 C 100 100 0 100 100 0', 0.5] as const,
    ]) {
      const s = segs(d)[0]!;
      const m = measurePath(d);
      const Lc = lengthTo(s, c, c);
      expect(Math.abs(m.length - lengthTo(s, c, 1))).toBeLessThan(
        1e-9 * m.length
      );
      for (const frac of [1e-6, 1e-4, 1e-3, 1e-2, 0.1]) {
        const want = Lc + frac * (m.length - Lc);
        const p = m.at(want / m.length);
        const q = pointAt(s, paramByBisection(s, c, want));
        expect(
          Math.hypot(p.x - q[0], p.y - q[1]),
          `${d} at ${frac}`
        ).toBeLessThan(1e-6);
      }
    }
  });

  /**
   * One-decimal cubics with a cusp exact in decimal at p/q (Fable's
   * generator): integer legs a = −2pD, b = D(q − 2p) − pE, c = 2(q − p)(D + E)
   * give B′(p/q) = 0; dividing the controls by 10 leaves it exact in decimal
   * but not in binary. The start is within ±start / 10, q at most qmax.
   */
  function* decimalCusps(
    seed: number,
    count: number,
    axis = false,
    start = 50,
    qmax = 16
  ) {
    let x = seed;
    const rnd = () =>
      (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const I = (n: number) => Math.round((rnd() * 2 - 1) * n);
    for (let i = 0; i < count; i++) {
      const q = 2 + Math.floor(rnd() * (qmax - 1));
      const p = 1 + Math.floor(rnd() * (q - 1));
      const D = [I(20), I(20)];
      const E = [I(20), I(20)];
      if (axis) {
        // B″(p/q) ∝ qD + pE: a zero component puts the cusp's tangent on an
        // axis, so that component of B′ has a double root at the cusp.
        const k = I(3) || 1;
        const j = rnd() < 0.5 ? 0 : 1;
        D[j] = p * k;
        E[j] = -q * k;
      }
      const [D0, D1] = D as [number, number];
      const [E0, E1] = E as [number, number];
      const a = [-2 * p * D0, -2 * p * D1];
      const b = [D0 * (q - 2 * p) - p * E0, D1 * (q - 2 * p) - p * E1];
      const c = [2 * (q - p) * (D0 + E0), 2 * (q - p) * (D1 + E1)];
      if ((a[0] === 0 && a[1] === 0) || (c[0] === 0 && c[1] === 0)) continue;
      if (D0 * E1 - D1 * E0 === 0) continue;
      const P0 = [I(start), I(start)];
      const P1 = [P0[0]! + a[0]!, P0[1]! + a[1]!];
      const P2 = [P1[0]! + b[0]!, P1[1]! + b[1]!];
      const P3 = [P2[0]! + c[0]!, P2[1]! + c[1]!];
      const f = (v: number) => v / 10;
      const d = `M${f(P0[0]!)} ${f(P0[1]!)} C${f(P1[0]!)} ${f(P1[1]!)} ${f(P2[0]!)} ${f(P2[1]!)} ${f(P3[0]!)} ${f(P3[1]!)}`;
      const r = `M${f(P3[0]!)} ${f(P3[1]!)} C${f(P2[0]!)} ${f(P2[1]!)} ${f(P1[0]!)} ${f(P1[1]!)} ${f(P0[0]!)} ${f(P0[1]!)}`;
      yield { d, c: p / q, r };
    }
  }

  test('one-decimal cusps are found once, within 1e-12 of where they are, and turn by 180°', () => {
    // Detection: at a root of one component the other is zero within
    // rounding of its terms. Every one is found once, and in the reversed
    // cubic at 1 − c.
    let n = 0;
    for (const { d, c, r } of decimalCusps(77, 4000)) {
      const cs = cuspsOf(hodograph(segs(d)[0]!));
      expect(cs, d).toHaveLength(1);
      expect(Math.abs(cs[0]! - c), d).toBeLessThan(1e-12);
      const cr = cuspsOf(hodograph(segs(r)[0]!));
      expect(cr, r).toHaveLength(1);
      expect(Math.abs(cr[0]! - (1 - c)), r).toBeLessThan(1e-12);
      n++;
    }
    expect(n).toBeGreaterThan(3900);
    // Steps: a cusp turns 180°; between neighbouring samples that reversal
    // plus the smooth turn can reach 180.0001°, never 360° or 540°.
    const cases = [...decimalCusps(5, 150)].map(({ d }) => d);
    for (const d of cases) {
      const m = measurePath(d);
      expect(
        largestStep((u) => m.at(u).angle, 1, 1500),
        d
      ).toBeLessThanOrEqual(180 + 1e-3);
    }
    expect(cases.length).toBeGreaterThan(140);
  });

  test('cusps with a tangent on an axis are found: a double root of one component', () => {
    // At such a cusp one component of B′ has a double root, which rounds to
    // no root or two about 1e-8 apart; the cusp is the other component's
    // root, where this one is zero within rounding.
    let n = 0;
    for (const { d, c, r } of decimalCusps(77, 3000, true)) {
      const cs = cuspsOf(hodograph(segs(d)[0]!));
      expect(cs, d).toHaveLength(1);
      expect(Math.abs(cs[0]! - c), d).toBeLessThan(1e-12);
      const cr = cuspsOf(hodograph(segs(r)[0]!));
      expect(cr, r).toHaveLength(1);
      expect(Math.abs(cr[0]! - (1 - c)), r).toBeLessThan(1e-12);
      n++;
    }
    expect(n).toBeGreaterThan(2900);
    for (const { d } of decimalCusps(78, 150, true)) {
      const m = measurePath(d);
      expect(
        largestStep((u) => m.at(u).angle, 1, 1500),
        d
      ).toBeLessThanOrEqual(180 + 1e-3);
    }
  });

  test("Astra's and Fable's cusps with a tangent on an axis: no 540° jump", () => {
    // The filed case turned 360.573° in all, a cusp missed and a full turn
    // too many; its smooth turn is 0.573°.
    const filed = measurePath('M0.7 3.9 C-5.7 21.5 -0.9 8.5 -4.5 18.1');
    expect(filed.at(1).angle - filed.at(0).angle).toBeCloseTo(0.573, 3);
    for (const [d, c] of [
      ['M0.7 3.9 C-5.7 21.5 -0.9 8.5 -4.5 18.1', 4 / 7],
      ['M0.5 0.6 C27.5 16.8 33.2 15 31.6 15.2', 0.9],
      ['M2.8 2.8 C81.2 -47.6 70 -66.4 71.6 -60', 0.875],
      ['M-2.8 4.5 C7.2 -9.5 1.2 -19.3 4.8 -2.5', 0.625],
      ['M1.8 -4.9 C-1.4 -5.7 -0.8 -4.5 4.6 -6.3', 0.4],
      ['M0.4 -4.4 C-5.6 -8 0.8 -3.2 -5.6 -9.6', 3 / 7],
    ] as const) {
      const cs = cuspsOf(hodograph(segs(d)[0]!));
      expect(cs, d).toHaveLength(1);
      expect(Math.abs(cs[0]! - c), d).toBeLessThan(1e-12);
      const m = measurePath(d);
      expect(
        largestStep((u) => m.at(u).angle, 1, 4000),
        d
      ).toBeLessThanOrEqual(180 + 1e-3);
    }
  });

  test("a cubic and its reverse agree: Astra's false cusp and Fable's dropped one", () => {
    // Astra's: y′ > 0 throughout, so no cusp; taken from t = 0 both
    // components rounded to double roots at 0.99999999, and the end angle
    // was 194.09° for 75.96°.
    const astra = 'M-1 -1 C0 0 -1e-8 -1e-8 -9.99999995e-9 -9.9999998e-9';
    const astraRev = 'M-9.99999995e-9 -9.9999998e-9 C-1e-8 -1e-8 0 0 -1 -1';
    for (const d of [astra, astraRev]) {
      const s = segs(d)[0]!;
      expect(cuspsOf(hodograph(s)), d).toEqual([]);
      const m = measurePath(d);
      expect(m.at(0).angle, d).toBeCloseTo(deg(s[3] - s[1], s[2] - s[0]), 9);
      expect(m.at(1).angle, d).toBeCloseTo(deg(s[7] - s[5], s[6] - s[4]), 9);
    }
    // Fable's: a cusp at 1/16, its tangent on the x axis. The y legs carry
    // 170 ulps of the coordinates' rounding, so y′ has no root; only its
    // reverse was found, at 0.9375. A cusp's +180° makes the two totals add
    // to 360°.
    const fable = 'M22.7 -128.8 C21.7 -128.2 30.2 -137.2 0.2 -2.2';
    const fableRev = 'M0.2 -2.2 C30.2 -137.2 21.7 -128.2 22.7 -128.8';
    const totals: number[] = [];
    for (const [d, c] of [
      [fable, 1 / 16],
      [fableRev, 15 / 16],
    ] as const) {
      const cs = cuspsOf(hodograph(segs(d)[0]!));
      expect(cs, d).toHaveLength(1);
      expect(Math.abs(cs[0]! - c), d).toBeLessThan(1e-12);
      const m = measurePath(d);
      expect(
        largestStep((u) => m.at(u).angle, 1, 4000),
        d
      ).toBeLessThanOrEqual(180 + 1e-3);
      totals.push(m.at(1).angle - m.at(0).angle);
    }
    expect(totals[0]! + totals[1]!).toBeCloseTo(360, 9);
    // Starts within ±400 and ±4,000, generic and on an axis: the reversed
    // cubic has as many cusps (Opus: 208 of 300 near-end cusps were found
    // only reversed), and within ±400 every one is found.
    for (const axis of [false, true]) {
      for (const { d, c, r } of decimalCusps(11, 1500, axis, 4000)) {
        const cs = cuspsOf(hodograph(segs(d)[0]!));
        expect(cs, d).toHaveLength(1);
        expect(Math.abs(cs[0]! - c), d).toBeLessThan(1e-12);
        expect(cuspsOf(hodograph(segs(r)[0]!)), r).toHaveLength(1);
      }
      for (const { d, r } of decimalCusps(12, 1500, axis, 40000)) {
        expect(cuspsOf(hodograph(segs(r)[0]!)).length, d).toBe(
          cuspsOf(hodograph(segs(d)[0]!)).length
        );
      }
    }
  });

  test('exact cusps closer to an end than 2⁻²⁰ are found', () => {
    // Opus's generator: legs L(t − t₀)(t − r) in Bernstein form, t₀ a power
    // of two and r dyadic, so the controls and the cusp are exact; reversed,
    // the cusp is at 1 − t₀.
    const { rnd } = seeded(2026);
    const ri = (n: number) => Math.floor(rnd() * (2 * n + 1)) - n || 1;
    const legs = (L: number, t0: number, r: number) => [
      L * t0 * r,
      (L * (2 * t0 * r - t0 - r)) / 2,
      L * (1 - t0) * (1 - r),
    ];
    let n = 0;
    for (const k of [30, 40]) {
      const t0 = 2 ** -k;
      for (let i = 0; i < 100; i++) {
        const X = legs(ri(50), t0, 4 + ri(8) / 4);
        const Y = legs(ri(50), t0, -1 - Math.abs(ri(24)) / 8);
        const P = [0, 0];
        for (let j = 0; j < 3; j++) {
          P.push(P[2 * j]! + X[j]!, P[2 * j + 1]! + Y[j]!);
        }
        const R = [P[6], P[7], P[4], P[5], P[2], P[3], P[0], P[1]];
        const cf = cuspsOf(hodograph(P as unknown as Cubic));
        const cr = cuspsOf(hodograph(R as unknown as Cubic));
        expect(cf, P.join(' ')).toHaveLength(1);
        expect(Math.abs(cf[0]! - t0) / t0, P.join(' ')).toBeLessThan(1e-9);
        expect(cr, P.join(' ')).toHaveLength(1);
        expect(Math.abs(1 - cr[0]! - t0) / t0, P.join(' ')).toBeLessThan(1e-3);
        n++;
      }
    }
    expect(n).toBe(200);
  });

  test('cusps near either end are found, their roots taken from that end', () => {
    // Cusps exact in decimal at 1/q, and the same cubics reversed, at
    // 1 − 1/q: from t = 0 alone, the roots near 1 differ by up to 360 ulps.
    let x = 5;
    const rnd = () =>
      (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const I = (n: number) => Math.round((rnd() * 2 - 1) * n);
    let n = 0;
    for (let i = 0; i < 2000; i++) {
      const q = [20, 100, 10000][i % 3]!;
      const D = [I(20), I(20)] as [number, number];
      const E = [I(20), I(20)] as [number, number];
      const a = [-2 * D[0], -2 * D[1]];
      const b = [D[0] * (q - 2) - E[0], D[1] * (q - 2) - E[1]];
      const c = [2 * (q - 1) * (D[0] + E[0]), 2 * (q - 1) * (D[1] + E[1])];
      if ((a[0] === 0 && a[1] === 0) || (c[0] === 0 && c[1] === 0)) continue;
      if (D[0] * E[1] - D[1] * E[0] === 0) continue;
      const P = [I(50), I(50)];
      for (const leg of [a, b, c]) {
        P.push(P[P.length - 2]! + leg[0]!, P[P.length - 1]! + leg[1]!);
      }
      const F = P.map((v) => v / 10);
      const R = [F[6], F[7], F[4], F[5], F[2], F[3], F[0], F[1]];
      for (const [s, want] of [
        [F, 1 / q],
        [R, 1 - 1 / q],
      ] as const) {
        const cs = cuspsOf(hodograph(s as unknown as Cubic));
        expect(cs, s.join(' ')).toHaveLength(1);
        expect(Math.abs(cs[0]! - want), s.join(' ')).toBeLessThan(1e-12);
      }
      n++;
    }
    expect(n).toBeGreaterThan(1900);
  });

  test("Fable's cases: a cusp found twice an ulp apart, and a 360° step before a cusp", () => {
    for (const d of [
      'M-3.8 -3.6 C-3.2 -10.2 -8.7 -10.6 13.7 27.2',
      'M3.5 3.3 C8.3 -1.5 13.1 0.3 7.1 -0.3',
    ]) {
      expect(cuspsOf(hodograph(segs(d)[0]!)), d).toHaveLength(1);
      const m = measurePath(d);
      expect(
        largestStep((u) => m.at(u).angle, 1, 4000),
        d
      ).toBeLessThanOrEqual(180 + 1e-3);
    }
    // Before the cusp at 2/3, the angle is the start's plus the smooth turn,
    // not 360° less.
    const m = measurePath('M3.5 3.3 C8.3 -1.5 13.1 0.3 7.1 -0.3');
    expect(m.at(0.722).angle).toBeGreaterThan(-45);
    expect(m.at(0.722).angle).toBeLessThan(0);
  });

  test('a straight cubic with two close reversals has two cusps, each once: its larger component gives them', () => {
    // Roots δ apart are each accurate to only about 2⁻⁵²/δ, so one cusp's x
    // and y roots can differ by more than CUSP_TOL. Taken from both, Opus's
    // cubic had four cusps and turned 1080°, Fable's three and 720°.
    for (const d of [
      'M-1.0703080636066575 -40.764174771858656 C127.19954580508741 -177.82429367858845 63.77845187027898 -110.05698582152974 95.13605480530934 -143.56350865038465',
      'M-0.8964733816683292 -1.4113495843484998 C0.4385850215831497 -0.7600921019130861 -1.4115549352313945 -1.6626125365968072 1.1523912198320139 -0.4118888873641513',
    ]) {
      expect(cuspsOf(hodograph(segs(d)[0]!)), d).toHaveLength(2);
      const m = measurePath(d);
      expect(m.at(1).angle - m.at(0).angle, d).toBeCloseTo(360, 6);
    }
    // Opus's generator: rotated straight cubics, B′ ∝ (t − r)(t − r − δ)
    // with δ from 2⁻⁴ to 2⁻²⁰; 0.9% gained 720° or 1080°.
    let seed = 11;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = 0; i < 3000; i++) {
      const r = 0.05 + 0.9 * rnd();
      const s = r + 2 ** -(4 + 16 * rnd());
      const K = 10 ** (3 * rnd());
      const th = rnd() * 2 * Math.PI;
      const q = [
        K * r * s,
        (-K * (r * (1 - s) + s * (1 - r))) / 2,
        K * (1 - r) * (1 - s),
      ];
      let x = (rnd() - 0.5) * 2 * 10 ** (4 * rnd());
      let y = (rnd() - 0.5) * 2 * 10 ** (4 * rnd());
      const P = [x, y];
      for (const v of q) {
        x += v * Math.cos(th);
        y += v * Math.sin(th);
        P.push(x, y);
      }
      const d = `M${P[0]} ${P[1]} C${P.slice(2).join(' ')}`;
      expect(cuspsOf(hodograph(segs(d)[0]!)).length, d).toBeLessThanOrEqual(2);
      const m = measurePath(d);
      expect(Math.abs(m.at(1).angle - m.at(0).angle), d).toBeLessThan(361);
    }
    // Fable's generator: x′ = α(t − r)², y′ = β(t − r)(t − r ∓ η), legs not
    // parallel; 2% had three or four cusps. B′ is quadratic: at most two.
    seed = 5;
    const lcg = () =>
      (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    for (const eta of [1e-12, 1e-11, 1e-10, 1e-9, 1e-8, 1e-7]) {
      for (let i = 0; i < 500; i++) {
        const r = 0.05 + lcg() * 0.9;
        const s = r + eta * (lcg() < 0.5 ? 1 : -1);
        const al = (lcg() * 2 - 1) * 10;
        const be = (lcg() * 2 - 1) * 10;
        const lx = [al * r * r, -al * r * (1 - r), al * (1 - r) * (1 - r)];
        const ly = [
          be * r * s,
          (-be * (r * (1 - s) + s * (1 - r))) / 2,
          be * (1 - r) * (1 - s),
        ];
        const P = [(lcg() - 0.5) * 4, (lcg() - 0.5) * 4];
        for (let j = 0; j < 3; j++) {
          P.push(P[P.length - 2]! + lx[j]!, P[P.length - 1]! + ly[j]!);
        }
        const h = hodograph(P as unknown as Cubic);
        expect(cuspsOf(h).length, P.join(' ')).toBeLessThanOrEqual(2);
      }
    }
  });

  test('random cubics of one decimal, with retracted handles, have no cusp', () => {
    const { r1 } = seeded(4242);
    for (let i = 0; i < 3000; i++) {
      const p = Array.from({ length: 8 }, () => r1());
      if (i % 3 === 0) [p[6], p[7]] = [p[4]!, p[5]!];
      else if (i % 3 === 1) [p[2], p[3]] = [p[0]!, p[1]!];
      expect(cuspsOf(hodograph(p as unknown as Cubic)), p.join(' ')).toEqual(
        []
      );
    }
  });

  test('a short handle that is not zero makes no cusp near its end', () => {
    // Sol's case: the components' roots, near 1e-14 and 5e-15, were within
    // 64 ulps of 1, so the end angle was 225° for −135°. Near an end two
    // roots must be close relative to their distance from it.
    for (const [d, start, end] of [
      ['M0 0 C2e-14 1e-14 -1 -1 -2 -2', deg(1, 2), -135],
      ['M0 0 C1e-14 2e-14 -1 -1 -2 -2', deg(2, 1), 225],
      ['M-2 -2 C-1 -1 2e-14 1e-14 0 0', 45, 180 + deg(1, 2)],
      ['M-2 -2 C-1 -1 1e-14 2e-14 0 0', 45, -180 + deg(2, 1)],
    ] as const) {
      expect(cuspsOf(hodograph(segs(d)[0]!)), d).toEqual([]);
      const m = measurePath(d);
      expect(m.at(0).angle, d).toBeCloseTo(start, 9);
      expect(m.at(1).angle, d).toBeCloseTo(end, 9);
    }
    // Handles from 1e-6 to 1e-20 long, at either end, one-decimal
    // otherwise: 1 in 30 had a cusp near its end.
    const { rnd, r1 } = seeded(31);
    for (let i = 0; i < 2800; i++) {
      const p = Array.from({ length: 8 }, () => r1(-400, 400));
      const e = 10 ** -(6 + (i % 14) + rnd());
      const a = rnd() * 2 * Math.PI;
      const [j, k] = i % 2 ? [0, 2] : [6, 4];
      p[k] = p[j]! + e * Math.cos(a);
      p[k + 1] = p[j + 1]! + e * Math.sin(a);
      expect(cuspsOf(hodograph(p as unknown as Cubic)), p.join(' ')).toEqual(
        []
      );
    }
  });

  test('near a cusp not found exactly, samples and the table agree on the side', () => {
    // B′ misses (0, 0) by rounding: a fast turn, never a step over 180°.
    for (const d of [
      'M0.1 -7 C10.1 3 0.1 6 0.1 -46',
      'M3.7 4.3 C13.7 14.3 3.7 14.3 -26.3 -75.7',
    ]) {
      const m = measurePath(d);
      expect(
        largestStep((u) => m.at(u).angle, 1, 2000),
        d
      ).toBeLessThanOrEqual(180 + 1e-6);
    }
    // Cusps exact in decimal that were missed, their tangent on an axis:
    // where the 90° bisection ended on the break between adjacent doubles,
    // the table held both sides of it. Both are found now.
    for (const d of [
      'M-2.9 -3.5 C-4.9 -7.1 1.1 -4.7 -16.9 13.3',
      'M-1.4 0.4 C-2.4 1.2 -1.4 -1.2 1.6 6',
    ]) {
      expect(cuspsOf(hodograph(segs(d)[0]!)), d).toEqual([0.25]);
      const m = measurePath(d);
      expect(
        largestStep((u) => m.at(u).angle, 1, 4000),
        d
      ).toBeLessThanOrEqual(180 + 1e-3);
    }
    // Cusps that were missed and stepped 180.12° (its roots 72 ulps apart),
    // 181.6° (Astra) and 192.7° (Fable), a reversal and some smooth turn
    // between two adjacent doubles of u, are found. How far a cusp not found
    // steps is tested in path-missed.test.ts.
    for (const [d, c] of [
      ['M0.4 -2.9 C20 -39.3 48.7 -36.6 44.5 -36.8', 14 / 15],
      ['M0 -3.6 C42 26.4 39.1 26.9 39.3 26.7', 15 / 16],
      ['M1.5 3.5 C-34.9 -64.1 -32.2 -58.9 -32.4 -59.3', 13 / 14],
    ] as const) {
      const cs = cuspsOf(hodograph(segs(d)[0]!));
      expect(cs, d).toHaveLength(1);
      expect(Math.abs(cs[0]! - c), d).toBeLessThan(1e-12);
      const m = measurePath(d);
      expect(
        largestStep((u) => m.at(u).angle, 1, 4000),
        d
      ).toBeLessThanOrEqual(180 + 1e-3);
    }
  });
});

/** The angle is the same at 201 samples, and the extremes are within 1e-9° of `want`. */
function constantAngle(m: { at(u: number): { angle: number } }, want: number) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i <= 200; i++) {
    const a = m.at(i / 200).angle;
    lo = Math.min(lo, a);
    hi = Math.max(hi, a);
  }
  return Math.max(Math.abs(lo - want), Math.abs(hi - want));
}

describe('a cubic that stops without reversing', () => {
  // B′ = D (t − r)²: both components have a double root at r, which rounding
  // leaves as none, as two 1e-8 apart, or as one whose B″ is noise, and B′
  // is rounding noise for about 10⁹ doubles around it.
  test("Sol's, Astra's and Fable's paths finish under a 64 MB heap within the time limit, with the angle constant", ({
    task,
  }) => {
    const cases: [string | [number, number][], number | undefined, number][] = [
      ['M0 0 C1 1 0 0 1.00000000000001 1.00000000000001', undefined, 45],
      ['M0 0 C1 0 1e-14 0 1.00000000000001 0', undefined, 0],
      [
        [
          [-360.5, 284.6],
          [-111.2, -357.5],
        ],
        3,
        deg(-357.5 - 284.6, -111.2 + 360.5),
      ],
      ['M-4.1 2.5 C-11.3 2.5 -10.1 2.5 -10.3 2.5', undefined, 180],
    ];
    // In a child process, so a run that exhausts its heap fails the test
    // rather than the worker. Node strips the types. It gets the test's own
    // time limit, which can't end a test that waits on it here.
    const script = `
      const { measurePath, motionPath } = await import(${JSON.stringify(
        pathToFileURL(join(import.meta.dirname, '../src/path.ts')).href
      )});
      const out = [];
      for (const [path, k] of ${JSON.stringify(cases)}) {
        const o = k === null ? undefined : { curviness: k };
        const m = measurePath(path, o);
        const v = motionPath(path, { ...o, rotate: true });
        out.push([m.at(0).angle, m.at(0.5).angle, m.at(1).angle, v.rotate.map(0, 0, 1)]);
      }
      console.log(JSON.stringify(out));
    `;
    const r = spawnSync(
      process.execPath,
      ['--max-old-space-size=64', '--input-type=module', '-e', script],
      { encoding: 'utf8', timeout: task.timeout }
    );
    // A spawn that fails (EPERM in a sandbox) reports its own cause.
    expect(r.error).toBeUndefined();
    expect(r.status, r.stderr.slice(0, 600)).toBe(0);
    const got = JSON.parse(r.stdout) as number[][];
    cases.forEach(([path, , want], i) => {
      for (const a of got[i]!) {
        expect(Math.abs(a - want), JSON.stringify(path)).toBeLessThan(1e-9);
      }
    });
  });

  test("Fable's straight cubics that stop are 45° and -38.66° throughout, not 360° more after the stop", () => {
    // M0 0 C0.9 0.9 -1.2 -1.2 3.7 3.7: B″ at the stop rounds to 6.7e-16, and
    // was taken as the direction before it, two 180° jumps. M1.8 2 C2.3 1.6
    // 0.3 3.2 8.3 -3.2: two roots 5e-9 apart, both taken as cusps.
    for (const [d, want] of [
      ['M0 0 C0.9 0.9 -1.2 -1.2 3.7 3.7', 45],
      ['M1.8 2 C2.3 1.6 0.3 3.2 8.3 -3.2', deg(-5.2, 6.5)],
    ] as const) {
      expect(stopOf(hodograph(segs(d)[0]!)), d).not.toBeNull();
      expect(constantAngle(measurePath(d), want), d).toBeLessThan(1e-9);
    }
  });

  test('stops at p/q in one-decimal path data, on an axis or not, turn 0° with the angle constant', () => {
    const t0 = performance.now();
    for (const [seed, start, axis] of [
      [7, 50, false],
      [8, 50, true],
      [9, 4000, false],
      [10, 40000, true],
    ] as const) {
      for (const { d, D } of stops(seed, 100, start, axis)) {
        expect(stopOf(hodograph(segs(d)[0]!)), d).not.toBeNull();
        expect(constantAngle(measurePath(d), deg(D[1], D[0])), d).toBeLessThan(
          1e-9
        );
      }
    }
    expect(performance.now() - t0).toBeLessThan(10_000);
  });

  test('curviness 3 through two and three collinear points: each segment stops at 1/2, and the angle is constant', () => {
    const t0 = performance.now();
    for (const k of [2, 3]) {
      for (const pts of collinear(30 + k, 150, k)) {
        const [p0, p1] = pts as [[number, number], [number, number]];
        const m = measurePath(pts, { curviness: 3 });
        const want = deg(p1[1] - p0[1], p1[0] - p0[0]);
        expect(constantAngle(m, want), JSON.stringify(pts)).toBeLessThan(1e-9);
      }
    }
    expect(performance.now() - t0).toBeLessThan(10_000);
  });

  test('a cubic near a stop but not straight is not one, and decimal cusps are not stops', () => {
    // Sol's path is a stop; a control 1e-6 or 1e-9 off the line is not,
    // since B′ then turns, as it is 10⁻¹⁴ from (0, 0) at 1/2.
    const h = (y: string) =>
      hodograph(segs(`M0 0 C1 1 0 ${y} 1.00000000000001 1.00000000000001`)[0]!);
    expect(stopOf(h('0'))).not.toBeNull();
    expect(stopOf(h('0.000001'))).toBeNull();
    expect(stopOf(h('0.000000001'))).toBeNull();
    // Fable's generator's cusps, both ways, keep their cusp.
    for (const d of [
      'M115.9 -33.8 C25.9 -6.8 133.9 -39.5 4.3 0.1',
      'M362.1 241.4 C362.5 241 361.8 241.8 363 240.2',
      'M270.2 144 C269.6 143.2 270.2 144.4 269.6 142.8',
    ]) {
      expect(stopOf(hodograph(segs(d)[0]!)), d).toBeNull();
      expect(cuspsOf(hodograph(segs(d)[0]!)), d).toHaveLength(1);
    }
  });

  test("a large constant coordinate does not hide a reversal in the other: Sol's and Astra's cubics", () => {
    // The legs' rounding is per component: x = 2⁴⁴ leaves the y legs exact.
    // With one bound for both, Sol's cubic, which reverses at 0.2, was a
    // stop at 90° throughout, and Astra's, which reverses twice, one at 0°.
    const X = 2 ** 44;
    for (const [d, d0, end] of [
      [`M${X} 0 C${X} 1 ${X} -1 ${X} -1`, 'M0 0 C0 1 0 -1 0 -1', 270],
      ['M0 1e12 C1 1e12 -0.1 1e12 1 1e12', 'M0 0 C1 0 -0.1 0 1 0', 360],
    ] as const) {
      expect(stopOf(hodograph(segs(d)[0]!)), d).toBeNull();
      const m = measurePath(d);
      const m0 = measurePath(d0);
      expect(m.at(1).angle, d).toBe(end);
      for (let i = 0; i <= 44; i++) {
        const u = i / 40;
        expect(m.at(u).angle, `${d} at ${u}`).toBe(m0.at(u).angle);
      }
    }
    // Past the end, along the end tangent (270°), as at x = 0.
    const y = measurePath(`M${X} 0 C${X} 1 ${X} -1 ${X} -1`).at(1.1).y;
    expect(y).toBe(measurePath('M0 0 C0 1 0 -1 0 -1').at(1.1).y);
    expect(y).toBeLessThan(-1.1);
  });

  test("Fable's stops that need the legs' rounding: one angle, not 360° more", () => {
    // Without STOP_ROUNDING's term in stopOf, each is two cusps and +360°.
    for (const [d, want] of [
      ['M-908.6 2768 C-908.6 2768.9 -908.6 2768.6 -908.6 2768.7', 90],
      ['M3499.8 -3949.1 C3499.9 -3949.1 3499.7 -3949.1 3500.1 -3949.1', 0],
      [
        'M-37171.3 14444.5 C-37173.7 14444.5 -37167.7 14444.5 -37182.7 14444.5',
        180,
      ],
    ] as const) {
      expect(stopOf(hodograph(segs(d)[0]!)), d).not.toBeNull();
      expect(constantAngle(measurePath(d), want), d).toBeLessThan(1e-9);
    }
  });
});

describe('motionPath options', () => {
  test('an implicit rotate key colliding with a coordinate is a build error', () => {
    buildError(
      () =>
        motionPath('M0 0 L100 50', { props: ['rotate', 'y'], rotate: true }),
      /props names "rotate"/
    );
    buildError(
      () => motionPath('M0 0 L100 50', { props: ['px', 'rotate'], rotate: 5 }),
      /props names "rotate"/
    );
    // Without an angle, or with it named third, rotate is an ordinary key.
    expect(
      Object.keys(motionPath('M0 0 L1 0', { props: ['rotate', 'y'] }))
    ).toEqual(['rotate', 'y']);
    expect(
      Object.keys(
        motionPath('M0 0 L1 0', {
          props: ['rotate', 'y', 'angle'],
          rotate: true,
        })
      )
    ).toEqual(['rotate', 'y', 'angle']);
  });

  test('a key named __proto__ is an own property', () => {
    const v = motionPath('M0 0 L100 100', { props: ['px', 'py', '__proto__'] });
    expect(Object.hasOwn(v, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
    expect(Object.keys(v)).toEqual(['px', 'py', '__proto__']);
    const spread = { ...v, duration: 100 };
    expect(Object.hasOwn(spread, '__proto__')).toBe(true);
    expect(mapOf(spread, '__proto__')(0.5, 0, 1)).toBe(45);
  });

  test('align: a singular matrix of huge entries is refused, an invertible one of tiny entries taken', () => {
    buildError(
      () =>
        motionPath('M0 0 L100 0', {
          align: [1e200, 1e200, 1e200, 1e200, 0, 0],
        }),
      /determinant/
    );
    buildError(
      () => motionPath('M0 0 L100 0', { align: [0, 0, 1, 2, 0, 0] }),
      /determinant/
    );
    const v = motionPath('M0 0 L100 0', {
      align: [1e-200, 0, 0, 1e-200, 0, 0],
      rotate: true,
    });
    expect(mapOf(v, 'x')(1, 0, 1)).toBe(1e-198);
    expect(mapOf(v, 'rotate')(0.5, 0, 1)).toBe(0);
  });

  test('align: entries of mixed magnitude keep every component of a tangent, and the determinant', () => {
    const rot = (d: string, align: number[]) =>
      mapOf(motionPath(d, { align: align as never, rotate: true }), 'rotate')(
        0.5,
        0,
        1
      );
    // The vertical coefficient, 1e-200, is not lost beside 1e200.
    expect(rot('M0 0 L0 100', [1e200, 0, 0, 1e-200, 0, 0])).toBe(90);
    expect(rot('M0 0 L100 0', [1e200, 0, 0, 1e-200, 0, 0])).toBe(0);
    expect(rot('M0 0 L100 0', [1e-200, 0, 0, 1e200, 0, 0])).toBe(0);
    expect(rot('M0 0 L100 100', [1e-200, 0, 0, 1e200, 0, 0])).toBe(90);
    // Determinant 1e-200 · 1e200 − 1e200 · 2e-200 = −1, though both
    // horizontal entries underflow beside their columns' vertical ones.
    const m = [1e-200, 1e200, 2e-200, 1e200, 0, 0];
    expect(rot('M0 0 L0 100', m)).toBe(90);
    // (1, −1) maps to (1e-200 − 2e-200, 1e200 − 1e200) = (−1e-200, 0).
    expect(rot('M0 0 L100 -100', m)).toBe(180);
    // And at ordinary scales, as before.
    expect(rot('M0 0 L100 0', [0, 1, -1, 0, 0, 0])).toBe(90);
    expect(rot('M0 0 L100 100', [-1, 0, 0, 1, 0, 0])).toBe(135);
    buildError(
      () =>
        motionPath('M0 0 L100 0', {
          align: [1e-200, 1e200, 1e-200, 1e200, 0, 0],
        }),
      /determinant/
    );
  });

  test('off() measures angles modulo 360° whatever their difference', () => {
    expect(off(0, 600)).toBe(120);
    expect(off(-600, 0)).toBe(120);
    expect(off(-900, 0)).toBe(180);
    expect(off(720, 0)).toBe(0);
    expect(off(-720, 0)).toBe(0);
  });

  test('a closed path with a corner at its seam ends on the arriving side', () => {
    const d = 'M0 0 L100 0 L50 80 Z';
    const arriving = deg(-80, -50) + 360;
    const r = mapOf(motionPath(d, { rotate: true }), 'rotate');
    expect(r(1 - 1e-9, 0, 1)).toBeCloseTo(arriving, 9);
    expect(r(1, 0, 1)).toBeCloseTo(arriving, 9);
    // measurePath keeps the side after.
    expect(measurePath(d).at(1).angle).toBe(360);
    // Twice round: passing the seam at 1 takes the side after; the end arrives.
    const two = mapOf(motionPath(d, { rotate: true, end: 2 }), 'rotate');
    expect(two(1, 0, 1)).toBe(360);
    expect(two(2, 0, 1)).toBeCloseTo(arriving + 360, 9);
    // Backwards, from 1 to 0: the start at 1 arrives too, so the first frame
    // does not snap; the end at 0, the lower one, takes the side after.
    const back = mapOf(
      motionPath(d, { rotate: true, start: 1, end: 0 }),
      'rotate'
    );
    expect(back(1, 0, 1)).toBeCloseTo(arriving, 9);
    expect(back(1 - 1e-9, 0, 1)).toBeCloseTo(arriving, 9);
    expect(back(0, 0, 1)).toBe(0);
    expect(back(1e-9, 0, 1)).toBe(0);
    // From 0 to −1: the higher end, 0, is the arriving side of lap −1.
    const neg = mapOf(
      motionPath(d, { rotate: true, start: 0, end: -1 }),
      'rotate'
    );
    expect(neg(0, 0, 1)).toBeCloseTo(arriving - 360, 9);
    expect(neg(-1e-9, 0, 1)).toBeCloseTo(arriving - 360, 9);
    expect(neg(-1, 0, 1)).toBe(-360);
    // A square backwards: 270°, then 270°.
    const box = mapOf(
      motionPath('M0 0 H100 V100 H0 Z', { rotate: true, start: 1, end: 0 }),
      'rotate'
    );
    expect(box(1, 0, 1)).toBe(270);
    expect(box(1 - 1e-9, 0, 1)).toBe(270);
    // A fractional end has no seam to arrive at.
    const half = mapOf(motionPath(d, { rotate: true, end: 1.5 }), 'rotate');
    expect(half(1.5, 0, 1)).toBe(measurePath(d).at(1.5).angle);
  });

  test('on a program, the seam holds the arriving angle forwards, backwards, reversed and in a yoyo', () => {
    const d = 'M0 0 L100 0 L50 80 Z';
    const arriving = deg(-80, -50) + 360;
    const rotateAt = (
      make: (target: object) => Animation,
      at: number,
      times: number[]
    ) => {
      const target = { x: 0, y: 0, rotate: 0 };
      const p = createProgram();
      p.place(make(target), { at });
      return times.map((T) =>
        numberOf(p.sample(T).get(target)!.get('rotate') as Value)
      );
    };
    const tween = (target: object, o: object = {}, fill?: 'both') =>
      to(target, {
        ...motionPath(d, { rotate: true, ...o }),
        duration: 1000,
        ease: 'linear',
        ...(fill ? { fill } : {}),
      });
    const near = (got: number[]) => {
      for (const a of got) expect(a).toBeCloseTo(arriving, 6);
    };
    // Forwards: the last frame and the fill after it.
    near(rotateAt((t) => tween(t), 0, [999, 1000, 1500]));
    // Backwards, from 1 to 0: the fill before it, the first frame and the next.
    near(
      rotateAt(
        (t) => delay(tween(t, { start: 1, end: 0 }, 'both'), 500),
        0,
        [0, 500, 501]
      )
    );
    // reverse() of the forward tween starts at u = 1.
    near(rotateAt((t) => reverse(tween(t)), 0, [0, 1]));
    // A real yoyo: forwards to 1, then back from 1, without a snap at the turn.
    near(
      rotateAt(
        (t) => repeat(tween(t), { iterations: 2, yoyo: true }),
        0,
        [999, 1000, 1001]
      )
    );
  });

  test('a map refuses a parameter that is not a finite number', () => {
    const v = motionPath('M0 0 H100 V100 H0 Z', { rotate: true });
    expect(() => mapOf(v, 'x')(Infinity, 0, 1)).toThrow(RangeError);
    expect(() => mapOf(v, 'rotate')(NaN, 0, 1)).toThrow(RangeError);
    expect(mapOf(v, 'x')(0.25, 0, 1)).toBeCloseTo(100, 12);
  });
});

describe('paths and points at the edges', () => {
  test('a closed list of points counts distinct points, not entries', () => {
    buildError(
      () =>
        measurePath([
          [0, 0],
          [100, 0],
          [0, 0],
          [100, 0],
          [0, 0],
        ]),
      /at least three distinct points/
    );
    // A point visited again is kept.
    const m = measurePath([
      [0, 0],
      [100, 0],
      [0, 0],
      [50, 50],
      [0, 0],
    ]);
    expect(m.closed).toBe(true);
  });

  test('a subpath with no segment is not counted', () => {
    expect(measurePath('M0 0 M10 10 L20 20').length).toBeCloseTo(
      Math.SQRT2 * 10,
      12
    );
    expect(measurePath('M0 0 L10 0 M5 5').length).toBeCloseTo(10, 12);
    expect(measurePath('M0 0 L10 0 Z M0 0').closed).toBe(true);
    expect(measurePath('M0 0 M1 1 M10 0 L20 0').at(0)).toEqual({
      x: 10,
      y: 0,
      angle: 0,
    });
    buildError(() => measurePath('M0 0 M10 10'), /zero length/);
  });

  test('a length too large to measure fails at once, and reads well for points', () => {
    // The least CPU time of up to three tries (issue 1, item 218).
    const ms = leastMs(
      () =>
        buildError(
          () =>
            measurePath([
              [0, 0],
              [1e160, 0],
            ]),
          /the path through the points has a length too large to measure/
        ),
      200
    );
    expect(ms).toBeLessThan(200);
    buildError(
      () =>
        measurePath([
          [0, 0],
          [0, 0],
        ]),
      /two distinct points/
    );
  });

  test('the helpers refuse a negative arc radius, which only a path tween and morph take (§5.12)', () => {
    const d = 'M0 0 A-50 50 0 0 1 100 0';
    expect(() => measurePath(d)).toThrow(/path/);
    expect(() => motionPath(d)).toThrow(/path/);
  });

  test('an arc with a tiny radius is the half circle its scaled radii give', () => {
    const big = measurePath('M0 0 A50 50 0 0 1 100 0');
    // From 1e-307 down, x / rx overflows before the radii are scaled.
    for (const r of ['1e-300', '1e-307', '1e-308', '5e-324']) {
      const tiny = measurePath(`M0 0 A${r} ${r} 0 0 1 100 0`);
      expect(tiny.length, r).toBeCloseTo(big.length, 9);
      expect(tiny.at(0.5).y, r).toBeCloseTo(-50, 9);
    }
    // Only the ratio of tiny radii matters.
    expect(measurePath('M0 0 A2e-308 1e-308 30 1 0 100 40').length).toBeCloseTo(
      measurePath('M0 0 A2 1 30 1 0 100 40').length,
      9
    );
    // On a long chord the factor that scales them overflows; it is applied
    // in steps.
    for (const x of ['100000000', '1e9', '1e10']) {
      const h = Number(x) / 2;
      const want = measurePath(`M0 0 A${h} ${h} 0 0 1 ${x} 0`);
      for (const r of ['1e-308', '5e-324']) {
        const m = measurePath(`M0 0 A${r} ${r} 0 0 1 ${x} 0`);
        expect(m.length / want.length, `${r} ${x}`).toBeCloseTo(1, 12);
        expect(m.at(0.5).y / h, `${r} ${x}`).toBeCloseTo(-1, 12);
      }
    }
    // Radii in a ratio beyond about 1e300: the corrected radii overflow, so
    // the arc is too long to measure, as huge points are.
    for (const d of [
      'M0 0 A1e-308 1 0 0 1 100 0',
      'M0 0 A1 1e-308 90 0 1 100 0',
      'M0 0 A1e-320 1 0 0 1 100 0',
    ]) {
      buildError(() => measurePath(d), /has a length too large to measure/);
    }
  });
});

describe('drawPath edges', () => {
  test('ease: null is a build error, not the default', () => {
    buildError(
      () => drawPath('0% 0%', '0% 100%', { ease: null as never }),
      /^drawPath: unknown ease null$/
    );
    expect(
      drawPath('0% 0%', '0% 100%', { ease: undefined }).strokeDasharray
    ).not.toHaveProperty('ease');
  });

  test("'a% b%' takes the path grammar's number", () => {
    buildError(() => drawPath('0% 0%', '0.% 100.%'), /to must be 'a% b%'/);
    expect(drawPath('0% 0%', '.5% 1e1%').strokeDasharray!.to).toBe(
      `${0.1 - 0.005} 10`
    );
  });
});

describe("the helpers' options: null and wrong types are build errors (§5.12, §4.3)", () => {
  const P = 'M0 0 L100 0';
  // curviness is for a path through points.
  const PTS: [number, number][] = [
    [0, 0],
    [50, 50],
    [100, 0],
  ];
  const mp = (o: object) => motionPath(P, o as never);
  const revoked = () => {
    const { proxy, revoke } = Proxy.revocable([], {});
    revoke();
    return proxy;
  };
  const at = (vars: Record<string, unknown>, key: string, u: number) =>
    mapOf(vars, key)(u, 0, 1);
  const param = (vars: Record<string, unknown>, key: string) => {
    const { from, to } = vars[key] as { from: number; to: number };
    return [from, to];
  };

  test.each([
    ['start', null, /^motionPath: start must be a finite number, got null$/],
    ['start', '0.5', /^motionPath: start must be a finite number, got "0.5"$/],
    ['start', 1n, /^motionPath: start must be a finite number, got 1n$/],
    ['start', {}, /^motionPath: start must be a finite number, got an object$/],
    ['end', null, /^motionPath: end must be a finite number, got null$/],
    ['end', true, /^motionPath: end must be a finite number, got true$/],
    ['end', NaN, /^motionPath: end must be a finite number, got NaN$/],
    [
      'rotate',
      null,
      /^motionPath: rotate must be a boolean or a finite number, got null$/,
    ],
    [
      'rotate',
      'yes',
      /^motionPath: rotate must be a boolean or a finite number, got "yes"$/,
    ],
    [
      'props',
      null,
      /^motionPath: props must be two or three distinct property names, got null$/,
    ],
    [
      'props',
      'px',
      /^motionPath: props must be two or three distinct property names, got "px"$/,
    ],
    [
      'props',
      ['px', , 'angle'],
      /^motionPath: props must be two or three distinct property names, got an array$/,
    ],
    [
      'offset',
      null,
      /^motionPath: offset must be \[x, y\] with finite numbers, got null$/,
    ],
    [
      'offset',
      [, 1],
      /^motionPath: offset must be \[x, y\] with finite numbers, got an array$/,
    ],
    [
      'align',
      null,
      /^motionPath: align must be a matrix \[a, b, c, d, e, f\] of finite numbers, got null$/,
    ],
    [
      'align',
      [1, 0, 0, 1, 0, ,],
      /^motionPath: align must be a matrix \[a, b, c, d, e, f\] of finite numbers, got an array$/,
    ],
  ] as const)("motionPath's %s: %s is a build error", (key, v, message) => {
    buildError(() => mp({ [key]: v }), message);
  });

  test.each(['props', 'offset', 'align'])(
    "motionPath's %s as a revoked Proxy is a build error",
    (key) => {
      buildError(
        () => mp({ [key]: revoked() }),
        new RegExp(`^motionPath: ${key} must be .*, got a revoked Proxy$`)
      );
    }
  );

  test('a huge sparse array option is refused by its length, not copied', () => {
    for (const key of ['props', 'offset', 'align']) {
      buildError(
        () => mp({ [key]: new Array(2 ** 31) }),
        new RegExp(`^motionPath: ${key} must be .*, got an array$`)
      );
    }
  });

  test("motionPath's options, absent or undefined, take their defaults", () => {
    for (const o of [{}, undefined]) {
      const v = motionPath(P, o);
      expect(Object.keys(v)).toEqual(['x', 'y']);
      expect(param(v, 'x')).toEqual([0, 1]);
      expect(at(v, 'x', 0.5)).toBe(50);
    }
    const v = mp({
      start: undefined,
      end: undefined,
      rotate: undefined,
      props: undefined,
      offset: undefined,
      align: undefined,
      curviness: undefined,
    });
    expect(Object.keys(v)).toEqual(['x', 'y']);
    expect(param(v, 'y')).toEqual([0, 1]);
    expect(at(v, 'x', 0.5)).toBe(50);
  });

  test("motionPath's options of the right type are taken", () => {
    const v = mp({
      start: 0.25,
      end: 0.75,
      rotate: 10,
      props: ['px', 'py'],
      offset: [1, 2],
      align: [0, 1, -1, 0, 0, 0],
    });
    expect(Object.keys(v)).toEqual(['px', 'py', 'rotate']);
    expect(param(v, 'px')).toEqual([0.25, 0.75]);
    // (50, 0) turned a quarter, then offset by (1, 2); 90° plus 10.
    expect(at(v, 'px', 0.5)).toBe(1);
    expect(at(v, 'py', 0.5)).toBe(52);
    expect(at(v, 'rotate', 0.5)).toBe(100);
    expect(Object.keys(mp({ rotate: false }))).toEqual(['x', 'y']);
    expect(Object.keys(mp({ rotate: true }))).toEqual(['x', 'y', 'rotate']);
  });

  test("an inherited option is absent: the default, not the prototype's value", () => {
    const o = Object.create({ start: 0.5, end: 'bogus', caps: 'round' });
    expect(param(motionPath(P, o), 'x')).toEqual([0, 1]);
    expect(measurePath(PTS, Object.create({ curviness: -1 })).length).toBe(
      measurePath(PTS).length
    );
    expect(Object.keys(drawPath('0% 0%', '0% 100%', o))).not.toContain(
      'strokeLinecap'
    );
  });

  test("a key a getter deletes is unset, not the prototype's option (#1)", () => {
    // Object.keys lists start and caps; the getter before each deletes it,
    // so reading it would give Object.prototype's.
    const proto = Object.prototype as Record<string, unknown>;
    const put = (k: string, v: unknown) =>
      Object.defineProperty(proto, k, {
        value: v,
        writable: true,
        configurable: true,
      });
    try {
      put('start', 0.5);
      put('caps', 'round');
      const mp = {
        get end() {
          delete (this as { start?: number }).start;
          return 1;
        },
        start: 0.25,
      };
      expect(param(motionPath(P, mp), 'x')).toEqual([0, 1]);
      const dp = {
        get letGo() {
          delete (this as { caps?: string }).caps;
          return undefined;
        },
        caps: 'butt' as const,
      };
      expect(Object.keys(drawPath('0% 0%', '0% 50%', dp))).not.toContain(
        'strokeLinecap'
      );
      // measurePath takes curviness alone: the keys are checked before any
      // value is read (§4.3), so zzz is refused before curviness' getter
      // can delete it.
      let ran = 0;
      const ms = {
        get curviness() {
          ran++;
          delete (this as { zzz?: number }).zzz;
          return undefined;
        },
        zzz: 2,
      };
      buildError(
        () => measurePath(PTS, ms as never),
        /^measurePath: unknown option "zzz"; it takes curviness$/
      );
      expect(ran).toBe(0);
    } finally {
      delete proto.start;
      delete proto.caps;
    }
  });

  test.each([
    ['motionPath', (v: unknown) => motionPath(PTS, { curviness: v as never })],
    [
      'measurePath',
      (v: unknown) => measurePath(PTS, { curviness: v as never }),
    ],
  ] as const)("%s's curviness", (fn, f) => {
    for (const [v, got] of [
      [null, 'null'],
      ['1', '"1"'],
      [-1, '-1'],
    ] as const) {
      buildError(
        () => f(v),
        new RegExp(
          `^${fn}: curviness must be a finite number >= 0, got ${got}$`
        )
      );
    }
    expect(() => f(undefined)).not.toThrow();
    expect(() => f(0)).not.toThrow();
    expect(measurePath(PTS, { curviness: undefined }).length).toBe(
      measurePath(PTS, { curviness: 1 }).length
    );
    expect(measurePath(PTS, { curviness: 0 }).length).not.toBe(
      measurePath(PTS, { curviness: 1 }).length
    );
  });

  test.each([
    ['null', null, 'null'],
    ['a number', 5, '5'],
    ['a string', 'x', '"x"'],
    ['an array', [], 'an array'],
    ['a revoked Proxy', revoked(), 'a revoked Proxy'],
    // A Date, Map, Set and RegExp have no own keys, so they read as all
    // defaults without the check, and a typed array failed as unknown option
    // "0" (#1); a function was refused before.
    ['a Date', new Date(0), 'a Date'],
    ['a Map', new Map([['start', 0.5]]), 'a Map'],
    ['a Set', new Set(), 'a Set'],
    ['a RegExp', /x/, 'a RegExp'],
    ['a typed array', new Float64Array(2), 'a Float64Array'],
    ['a function', () => 0, 'a function'],
  ])("each helper's options as %s are a build error", (_, v, got) => {
    for (const [fn, f] of [
      ['motionPath', () => motionPath(P, v as never)],
      ['measurePath', () => measurePath(P, v as never)],
      ['drawPath', () => drawPath('0% 0%', '0% 100%', v as never)],
    ] as const) {
      buildError(
        f,
        new RegExp(`^${fn}: options must be an object, got ${got}$`)
      );
    }
  });

  test('an array option is read once: its length once, each index once (#1)', () => {
    // Fable (proto options review round 2): the length was read for the
    // test and again for the copy, and each index probed with
    // Object.hasOwn and read again with get, which a Proxy can answer
    // differently.
    const log: string[] = [];
    let lengthReads = 0;
    const props = new Proxy(['x', 'y'], {
      get(t, k, r) {
        log.push(`get ${String(k)}`);
        // 2 at the first read, then 3, with 'rotate' at index 2.
        if (k === 'length') return ++lengthReads === 1 ? 2 : 3;
        if (k === '2') return 'rotate';
        return Reflect.get(t, k, r);
      },
      getOwnPropertyDescriptor(t, k) {
        log.push(`gopd ${String(k)}`);
        return Reflect.getOwnPropertyDescriptor(t, k);
      },
    });
    expect(Object.keys(motionPath(P, { props }))).toEqual(['x', 'y']);
    expect(log).toEqual(['get length', 'gopd 0', 'gopd 1']);
    log.length = 0;
    const offset = new Proxy([3, 4], {
      get(t, k, r) {
        log.push(`get ${String(k)}`);
        return k === '0' ? 'x' : Reflect.get(t, k, r);
      },
      getOwnPropertyDescriptor(t, k) {
        log.push(`gopd ${String(k)}`);
        return Reflect.getOwnPropertyDescriptor(t, k);
      },
    });
    expect(at(motionPath(P, { offset: offset as never }), 'x', 0)).toBe(3);
    expect(log).toEqual(['get length', 'gopd 0', 'gopd 1']);
    let calls = 0;
    const align: unknown[] = [1, 0, 0, 1, 0];
    Object.defineProperty(align, 5, {
      enumerable: true,
      get: () => (++calls === 1 ? 0 : 'x'),
    });
    expect(() => motionPath(P, { align: align as never })).not.toThrow();
    expect(calls).toBe(1);
  });

  /** `[...values]` with index `i` an accessor giving `first`, then `later`. */
  const twoFaced = (
    values: unknown[],
    i: number,
    first: unknown,
    later: unknown
  ) => {
    const a = [...values];
    const reads = { n: 0 };
    Object.defineProperty(a, i, {
      enumerable: true,
      get: () => (++reads.n === 1 ? first : later),
    });
    return { a, reads };
  };

  test("drawPath's [a, b] is read once: the copy is checked and used (#1)", () => {
    // Fable (morph options review): [a, b] was checked, then destructured,
    // so a getter's 0 passed the check and its "0.2" was used: the dash
    // was "0.3 10" (0.5 - "0.2") with no error.
    for (const which of ['from', 'to'] as const) {
      const { a, reads } = twoFaced([0, 0.5], 0, 0, '0.2');
      const seg = a as unknown as [number, number];
      const v =
        which === 'from' ? drawPath(seg, '0% 100%') : drawPath('0% 0%', seg);
      expect(v.strokeDasharray![which]).toBe('0.5 10');
      expect(v.strokeDashoffset![which]).toBe(0);
      expect(reads.n).toBe(1);
    }
    // A later "x" in place of a valid first answer: the first is used.
    const b = twoFaced([0, 0.5], 1, 0.5, 'x');
    expect(drawPath(b.a as never, '0% 100%').strokeDasharray!.from).toBe(
      '0.5 10'
    );
    expect(b.reads.n).toBe(1);
    // Holes are the wrong shape, in from and in to (Fable).
    buildError(() => drawPath([0, ,] as never, '0% 100%'), /from must be/);
    buildError(() => drawPath([, 0.5] as never, '0% 100%'), /from must be/);
    buildError(() => drawPath('0% 0%', [, 0.5] as never), /to must be/);
  });

  test("a path's list of points is read once: its length, each index as an own entry (#1)", () => {
    // The length 2 at the first read, then 3, with a far point at index 2
    // that a second read would add. The old forEach looked forEach up on
    // the list, then probed each index with has and read it with get.
    const log: string[] = [];
    let lengthReads = 0;
    const pts = new Proxy(
      [
        [0, 0],
        [10, 0],
      ],
      {
        get(t, k, r) {
          log.push(`get ${String(k)}`);
          if (k === 'length') return ++lengthReads === 1 ? 2 : 3;
          if (k === '2') return [10, 1000];
          return Reflect.get(t, k, r);
        },
        getOwnPropertyDescriptor(t, k) {
          log.push(`gopd ${String(k)}`);
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
      }
    );
    expect(measurePath(pts as never).length).toBe(10);
    expect(log).toEqual(['get length', 'gopd 0', 'gopd 1']);
    // A point's accessor: a valid [10, 0], then a string, read once.
    const p = twoFaced([[0, 0]], 1, [10, 0], 'x');
    expect(measurePath(p.a as never).length).toBe(10);
    expect(p.reads.n).toBe(1);
  });

  test("a point's coordinates are read once: the copy is checked and used (#1)", () => {
    // y gives 0, then "5": the old check read 0 and the destructuring took
    // "5", a path from (0, 0) to (10, "5").
    const c = twoFaced([10], 1, 0, '5');
    const m = measurePath([[0, 0], c.a] as never);
    expect(m.length).toBe(10);
    expect(m.at(1)).toEqual({ x: 10, y: 0, angle: 0 });
    expect(c.reads.n).toBe(1);
    // motionPath reads the same way: y gives 0, then 1000.
    const r = twoFaced([10], 1, 0, 1000);
    const mp = motionPath([[0, 0], r.a] as never);
    expect(at(mp, 'y', 1)).toBe(0);
    expect(r.reads.n).toBe(1);
  });

  test("a hole in a path's points, or in a point, is the wrong shape (#1)", () => {
    // forEach skipped the hole: [[0, 0], , [10, 0]] measured 10.
    for (const [fn, f] of [
      ['measurePath', (v: unknown) => measurePath(v as never)],
      ['motionPath', (v: unknown) => motionPath(v as never)],
    ] as const) {
      buildError(
        () => f([[0, 0], , [10, 0]]),
        new RegExp(`^${fn}: point 1 is missing$`)
      );
      buildError(
        () =>
          f([
            [0, 0],
            [10, ,],
          ]),
        new RegExp(`^${fn}: point 1 must be \\[x, y\\] with finite numbers$`)
      );
      // A trailing hole is in the length too.
      buildError(
        () => f([[0, 0], [10, 0], ,]),
        new RegExp(`^${fn}: point 2 is missing$`)
      );
      // An index the prototype supplies is still a hole.
      const proto = Object.prototype as Record<string, unknown>;
      proto[1] = [10, 0];
      try {
        buildError(() => f([[0, 0], , [20, 0]]), /point 1 is missing/);
      } finally {
        delete proto[1];
      }
    }
  });

  test("a class instance's own fields are read as options", () => {
    class Half {
      start = 0.5;
      rotate = true;
    }
    const v = motionPath(P, new Half());
    expect(Object.keys(v)).toEqual(['x', 'y', 'rotate']);
    expect(param(v, 'x')).toEqual([0.5, 1]);
    class Round {
      caps = 'round' as const;
    }
    expect(Object.keys(drawPath('0% 0%', '0% 100%', new Round()))).toContain(
      'strokeLinecap'
    );
  });

  test("drawPath's ease is checked as a track's ease, naming drawPath", () => {
    const dp = (ease: unknown) =>
      drawPath('0% 0%', '0% 100%', { ease: ease as never });
    const dead = (() => {
      const { proxy, revoke } = Proxy.revocable(() => 1, {});
      revoke();
      return proxy;
    })();
    for (const [v, message] of [
      [123, /^drawPath: unknown ease 123$/],
      ['bogus', /^drawPath: unknown ease "bogus"$/],
      [{}, /^drawPath: unknown ease an object$/],
      [dead, /^drawPath: unknown ease a revoked Proxy$/],
      [
        (p: number) => p / 2,
        /^drawPath: the ease gives 0\.5 at 1; a track's ease must end at 1/,
      ],
    ] as const) {
      buildError(() => dp(v), message);
    }
    const lin = (p: number) => p;
    expect(dp('linear').strokeDasharray!.ease).toBe('linear');
    expect(dp(lin).strokeDashoffset!.ease).toBe(lin);
    expect(dp(undefined).strokeDasharray).not.toHaveProperty('ease');
  });

  test("drawPath's ease is checked as a track's even when the vars go to set(); with none given they go to set()", () => {
    // drawPath returns options for to() (§5.12); it cannot know a set takes
    // them, so it checks its ease as a track's. A set refuses a property's
    // ease (§4.3); with none given, the properties carry none.
    const stroke = { strokeDasharray: '', strokeDashoffset: 0 };
    buildError(
      () => set(stroke, drawPath('0% 0%', '0% 50%', { ease: (p) => p / 2 })),
      /^drawPath: the ease gives 0\.5 at 1; a track's ease must end at 1/
    );
    buildError(
      () => set(stroke, drawPath('0% 0%', '0% 50%', { ease: 'linear' })),
      /^set strokeDasharray: ease on a set, which calls no ease$/
    );
    expect(set(stroke, drawPath('0% 0%', '0% 50%')).duration).toBe(0);
    // A draw to [0, 1] from any other segment lets go with fill:
    // 'backwards', which a set refuses.
    for (const from of ['0% 0%', [0.2, 0.5], [0, 0.999]] as const) {
      buildError(
        () => set(stroke, drawPath(from, '0% 100%')),
        /^set strokeDasharray: fill: 'backwards' on a set, which has no start value$/
      );
      expect(
        set(stroke, drawPath(from, '0% 100%', { letGo: false })).duration
      ).toBe(0);
    }
    // From [0, 1] it lets go with 'forwards', from and to it with 'none':
    // a set takes both.
    expect(set(stroke, drawPath([0, 1], [0, 0.5])).duration).toBe(0);
    expect(set(stroke, drawPath([0, 1], [0, 1])).duration).toBe(0);
  });

  test("drawPath's options: null and wrong types refused, absent the default", () => {
    const dp = (o: object) => drawPath('0% 0%', '0% 100%', o as never);
    for (const [key, v, message] of [
      [
        'caps',
        null,
        /^drawPath: caps must be 'butt', 'round' or 'square', got null$/,
      ],
      [
        'caps',
        1n,
        /^drawPath: caps must be 'butt', 'round' or 'square', got 1n$/,
      ],
      ['letGo', null, /^drawPath: letGo must be a boolean, got null$/],
      ['letGo', 1, /^drawPath: letGo must be a boolean, got 1$/],
      ['letGo', {}, /^drawPath: letGo must be a boolean, got an object$/],
      ['ease', null, /^drawPath: unknown ease null$/],
    ] as const) {
      buildError(() => dp({ [key]: v }), message);
    }
    const absent = dp({ caps: undefined, letGo: undefined, ease: undefined });
    expect(absent).toEqual(dp({}));
    expect(Object.keys(absent)).not.toContain('strokeLinecap');
    expect(Object.keys(dp({ caps: 'round' }))).toContain('strokeLinecap');
  });
});

describe("the helpers' options: keys checked before any value is read, each value from its own descriptor (§4.3, #1)", () => {
  const throwing = (what: string) => () => {
    throw new Error(`${what} getter ran`);
  };
  // An object whose keys are getters that throw, in this order.
  const getters = (...keys: string[]) => {
    const o = {};
    for (const k of keys) {
      Object.defineProperty(o, k, { get: throwing(k), enumerable: true });
    }
    return o as never;
  };
  // A Proxy over `o` whose descriptor trap deletes `key` as it gives its
  // second answer: Object.keys asks first, the copy second. Under
  // `inheritedThrows`, reading `key` after that check finds a getter on
  // Object.prototype that throws.
  const dropping = <T extends object>(o: T, key: string): T => {
    let asked = 0;
    return new Proxy(o, {
      getOwnPropertyDescriptor: (t, k) => {
        const desc = Reflect.getOwnPropertyDescriptor(t, k);
        if (k === key && ++asked === 2) Reflect.deleteProperty(t, k);
        return desc;
      },
    });
  };
  const inheritedThrows = (key: string, f: () => void): void => {
    Object.defineProperty(Object.prototype, key, {
      get: throwing(`inherited ${key}`),
      configurable: true,
    });
    try {
      f();
    } finally {
      Reflect.deleteProperty(Object.prototype, key);
    }
  };
  const P = 'M0 0 L100 0';
  // curviness is for a path through points; through three, its value
  // changes the length (150.86 at 2, 144.46 at the default 1).
  const PTS: [number, number][] = [
    [0, 0],
    [50, 50],
    [100, 0],
  ];

  test('a getter on an unknown key never runs, nor one on a known key before it', () => {
    for (const o of [getters('rotate'), getters('curviness', 'rotate')]) {
      buildError(
        () => measurePath(P, o),
        /^measurePath: unknown option "rotate"; it takes curviness$/
      );
    }
    for (const o of [getters('autoRotate'), getters('start', 'autoRotate')]) {
      buildError(
        () => motionPath(P, o),
        /^motionPath: unknown option "autoRotate"; it takes start, end, /
      );
    }
    for (const o of [getters('fill'), getters('caps', 'fill')]) {
      buildError(
        () => drawPath('0% 0%', '0% 100%', o),
        /^drawPath: unknown option "fill"; it takes caps, ease, letGo$/
      );
    }
  });

  test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read', () => {
    inheritedThrows('curviness', () => {
      const o = dropping({ curviness: 2 }, 'curviness');
      expect(measurePath(PTS, o).length).toBeCloseTo(150.86, 2);
    });
    inheritedThrows('rotate', () => {
      const o = dropping({ rotate: true }, 'rotate');
      expect(Object.keys(motionPath(P, o))).toEqual(['x', 'y', 'rotate']);
    });
    inheritedThrows('caps', () => {
      const o = dropping({ caps: 'round' as const }, 'caps');
      expect(Object.keys(drawPath('0% 0%', '0% 100%', o))).toContain(
        'strokeLinecap'
      );
    });
  });

  test('a known getter runs once', () => {
    let reads = 0;
    expect(
      measurePath(PTS, {
        get curviness() {
          reads++;
          return 2;
        },
      }).length
    ).toBeCloseTo(150.86, 2);
    expect(reads).toBe(1);
    reads = 0;
    expect(
      Object.keys(
        motionPath(P, {
          get rotate() {
            reads++;
            return true;
          },
        })
      )
    ).toEqual(['x', 'y', 'rotate']);
    expect(reads).toBe(1);
    reads = 0;
    expect(
      Object.keys(
        drawPath('0% 0%', '0% 100%', {
          get caps() {
            reads++;
            return 'round' as const;
          },
        })
      )
    ).toContain('strokeLinecap');
    expect(reads).toBe(1);
  });
});

describe('path data letters Object.prototype holds (#1)', () => {
  const proto = Object.prototype as Record<string, unknown>;

  test('a letter set on Object.prototype is not a command', () => {
    proto.x = 2;
    try {
      buildError(
        () => measurePath('M0 0X1 1L10 0'),
        /^measurePath: .* is not path data/
      );
      buildError(
        () => motionPath('M0 0X1 1L10 0'),
        /^motionPath: .* is not path data/
      );
      expect(measurePath('M0 0L10 0').length).toBeCloseTo(10, 9);
    } finally {
      delete proto.x;
    }
  });

  test("repeat set on Object.prototype doesn't make a first group a repeat", () => {
    // Fable (review round 2): a first group had no repeat key, so a
    // destructured repeat read Object.prototype's, drawing an M as a line.
    proto.repeat = true;
    try {
      expect(measurePath('M5 5L10 5').length).toBeCloseTo(5, 9);
      buildError(() => measurePath('M5 5L10 5M20 20L30 20'), /^measurePath: /);
      buildError(() => customEase('M0 0L0.5 0.5M0.5 0.5L1 1'), /subpath/);
    } finally {
      delete proto.repeat;
    }
  });

  test('signedRadii set on Object.prototype leaves radii unsigned', () => {
    proto.signedRadii = true;
    try {
      buildError(
        () => measurePath('M0 0A-5 5 0 0 1 10 0'),
        /^measurePath: .* is not path data/
      );
    } finally {
      delete proto.signedRadii;
    }
  });
});

describe('closed within rounding (rule E, as morph decides it)', () => {
  // Two-decimal positions in [0, span).
  const positions = (span: number, n: number, seed: number) => {
    const rnd = rng(seed);
    return Array.from({ length: n }, () => [
      Math.round(rnd() * span * 100) / 100,
      Math.round(rnd() * span * 100) / 100,
    ]);
  };
  const square = (x: number, y: number) =>
    `M${x} ${y} l30 0 l0 30 l-30 0 l0 -30`;
  const circle = (x: number, y: number) =>
    `M${x} ${y} a15 15 0 1 0 30 0 a15 15 0 1 0 -30 0`;
  // Whether the normaliser's last point is exactly the first.
  const exact = (d: string) => {
    const sp = normalisePath(d)![0]!;
    const e = sp.segs[sp.segs.length - 1]!;
    return e[6] === sp.start[0] && e[7] === sp.start[1];
  };

  test("Fable's relative square without Z is closed at all 400 two-decimal positions", () => {
    const at = positions(400, 400, 9);
    // Exact equality is luck of position here: 282 of the 400.
    expect(at.filter(([x, y]) => exact(square(x!, y!))).length).toBe(282);
    for (const [x, y] of at)
      expect(measurePath(square(x!, y!)).closed).toBe(true);
  });

  test('a thin rectangle keeps its open side; a tiny square far out stays open', () => {
    // Within 1e-9 of the box's larger side alone, a gap of 1 on a side of
    // 1e10 would close.
    expect(measurePath('M0 0 L1e10 0 L1e10 1 L0 1').closed).toBe(false);
    expect(measurePath('M0 0 L1e10 0 L1e10 1 L0 1 Z').closed).toBe(true);
    expect(measurePath('M0 0 L1e6 0 L1e6 1e-4 L0 1e-4').closed).toBe(false);
    // Within 2 · n · 2⁻⁵² · M alone, a gap of 1e-12 at 1000 would close.
    expect(
      measurePath(
        'M1000 1000 L1000.000000000001 1000 L1000.000000000001 1000.000000000001 L1000 1000.000000000001'
      ).closed
    ).toBe(false);
    expect(
      measurePath(
        'M1000 1000 L1000.000000000001 1000 L1000.000000000001 1000.000000000001 L1000 1000.000000000001 Z'
      ).closed
    ).toBe(true);
  });

  test('motionPath wraps on a nearly closed path, its angle a lap per lap', () => {
    const [x, y] = positions(400, 400, 9).find(
      ([x, y]) => !exact(square(x!, y!))
    )!;
    const d = square(x!, y!);
    const sq = measurePath(d);
    // Past 1 the parameter wraps: the second lap's quarter is the first's.
    const q = sq.at(1.25);
    expect(q.x).toBeCloseTo(x! + 30, 9);
    expect(q.y).toBeCloseTo(y!, 9);
    expect(q.angle).toBe(450);
    expect(sq.at(1)).toEqual({ x, y, angle: 360 });
    const v = motionPath(d, { end: 2, rotate: true });
    expect(mapOf(v, 'rotate')(2, 0, 1)).toBe(630);
    expect(mapOf(v, 'rotate')(1, 0, 1)).toBe(360);
    expect(mapOf(v, 'x')(1.25, 0, 1)).toBeCloseTo(x! + 30, 9);
    // A nearly closed circle turns smoothly across the seam.
    const [cx, cy] = positions(400, 400, 9).find(
      ([x, y]) => !exact(circle(x!, y!))
    )!;
    // Exactly closed at 334 of the 400.
    expect(
      positions(400, 400, 9).filter(([x, y]) => exact(circle(x!, y!))).length
    ).toBe(334);
    const c = measurePath(circle(cx!, cy!));
    expect(c.closed).toBe(true);
    let prev = c.at(0).angle;
    for (let i = 1; i <= 800; i++) {
      const a = c.at(i / 400).angle;
      expect(Math.abs(a - prev)).toBeGreaterThan(0);
      expect(Math.abs(a - prev)).toBeLessThan(2);
      prev = a;
    }
    expect(Math.abs(prev - c.at(0).angle)).toBeCloseTo(720, 6);
  });

  test('a path whose ends are really apart stays open, extending past its end', () => {
    for (const d of [
      'M0 0 l30 0 l0 30 l-30 0 l0 -29.99',
      'M0 0 L100 0 L100 100 L0 100 L0 1e-6',
    ]) {
      const m = measurePath(d);
      expect(m.closed).toBe(false);
      // Past the end, along the end tangent, the angle held.
      const p = m.at(1.01);
      expect(p.y).toBeLessThan(0);
      expect(p.angle).toBe(270);
    }
  });

  test('a subpath ending in Z is closed as before', () => {
    expect(measurePath('M0 0 L10 0 L10 10 Z').closed).toBe(true);
    expect(measurePath('M0 0 l30 0 l0 30 l-30 0 Z').closed).toBe(true);
  });

  test("Fable's drawings with Z end on the arriving angle, a lap's turn, at all 400 two-decimal positions", () => {
    const drawings = {
      square,
      circle,
      blob: (x: number, y: number) =>
        `M${x} ${y} c20.1 0 20.1 30.3 0 30.3 c-20.1 0 -20.1 -30.3 0 -30.3`,
      tri: (x: number, y: number) =>
        `M${x} ${y} l33.3 11.1 l-22.2 22.2 l-11.1 -33.3`,
    };
    const mod = (a: number) => ((a % 360) + 360) % 360;
    const off = (a: number, b: number) => {
      const d = Math.abs(mod(a) - mod(b));
      return Math.min(d, 360 - d);
    };
    for (const draw of Object.values(drawings))
      for (const [x, y] of positions(400, 400, 9)) {
        const open = draw(x!, y!);
        const d = `${open} Z`;
        const m = measurePath(d);
        expect(m.closed, d).toBe(true);
        // The closing sliver is dropped: the drawing measures as it does
        // without Z.
        const n = measurePath(open);
        expect(m.length, d).toBe(n.length);
        for (const u of [0, 0.3, 0.999999, 1, 1.25])
          expect(m.at(u), `${d} at ${u}`).toEqual(n.at(u));
        // The default tween ends on the angle the path arrives with.
        const end = mapOf(motionPath(d, { rotate: true }), 'rotate')(1, 0, 1);
        expect(off(end, m.at(1 - 1e-6).angle), d).toBeLessThan(0.01);
        expect(Math.abs(m.at(1).angle - m.at(0).angle), d).toBeCloseTo(360, 6);
      }
    // Fable's case ended on 450° (90°), the sliver's direction.
    const d = 'M52.34 252.92 l30 0 l0 30 l-30 0 l0 -30 Z';
    expect(mapOf(motionPath(d, { rotate: true }), 'rotate')(1, 0, 1)).toBe(270);
    const lap = motionPath(d, { end: 2, rotate: true });
    expect(mapOf(lap, 'rotate')(2, 0, 1)).toBe(630);
  });

  test('a real closing line is kept, beyond rounding', () => {
    const sq = measurePath('M0 0 l30 0 l0 30 l-30 0 Z');
    expect(sq.length).toBeCloseTo(120, 9);
    const p = sq.at(0.9);
    expect(p.x).toBe(0);
    expect(p.y).toBeCloseTo(12, 9);
    expect(p.angle).toBe(270);
    // A closing line of 1e-6 is far beyond rounding on a side of 100.
    const d = 'M0 0 L100 0 L100 100 L0 100 L0 1e-6 Z';
    const m = measurePath(d);
    expect(m.closed).toBe(true);
    expect(m.length).toBeCloseTo(400, 9);
    expect(m.length).toBeGreaterThan(measurePath(d.slice(0, -2)).length);
    expect(m.at(1).y).toBe(0);
    // Each axis's tolerance on the 100 square is about 2.2e-13: just under
    // it the line is dropped, just over it kept, and either way the path
    // ends on the angle it arrives with.
    const at = (g: number) => `M0 0 L100 0 L100 100 L0 100 L0 ${g} Z`;
    for (const g of [2.2e-13, 2.3e-13]) {
      expect(measurePath(at(g)).closed).toBe(true);
      expect(
        mapOf(motionPath(at(g), { rotate: true }), 'rotate')(1, 0, 1)
      ).toBe(270);
    }
    // All four points are tested, not only the ends: a closing cubic whose
    // ends are near but whose controls loop out is kept (Fable).
    expect(
      measurePath('M0 0 L10 0 L0 0 c5 5 -5 5 0 0 Z').length
    ).toBeGreaterThan(30);
  });

  describe('the seam, with and without align (path closed review, Sol)', () => {
    // Identity, a rotation by 30°, and an anisotropic scale, each with a
    // translation; none reflects, so a lap's turn keeps its sign.
    const c30 = Math.cos(Math.PI / 6);
    const s30 = Math.sin(Math.PI / 6);
    const aligns: [string, number[] | undefined][] = [
      ['identity', undefined],
      ['rotation', [c30, s30, -s30, c30, 7, -3]],
      ['anisotropic', [3, 0, 0, 0.25, -40, 11]],
    ];
    const norm = (A: number[] | undefined) =>
      A ? Math.hypot(A[0]!, A[1]!, A[2]!, A[3]!) : Math.SQRT2;
    const map = (
      A: number[] | undefined,
      x: number,
      y: number
    ): [number, number] =>
      A
        ? [A[0]! * x + A[2]! * y + A[4]!, A[1]! * x + A[3]! * y + A[5]!]
        : [x, y];
    // The motionPath maps at u, as one point.
    const sampler = (d: string, A: number[] | undefined, end = 2) => {
      const v = motionPath(d, {
        end,
        rotate: true,
        ...(A ? { align: A as never } : {}),
      });
      return (u: number) => ({
        x: mapOf(v, 'x')(u, 0, 1),
        y: mapOf(v, 'y')(u, 0, 1),
        angle: mapOf(v, 'rotate')(u, 0, 1),
      });
    };
    const dist = (p: { x: number; y: number }, q: { x: number; y: number }) =>
      Math.hypot(p.x - q.x, p.y - q.y);
    // Just below u: 2⁻⁵² · max(1, |u|) under it, an ulp or two.
    const below = (u: number) => u - 2 ** -52 * Math.max(1, Math.abs(u));

    // Rule E's tolerance on the x axis for absolute cubics `segs`.
    const tolX = (segs: readonly (readonly number[])[]) => {
      const xs = segs.flatMap((s) => [s[0]!, s[2]!, s[4]!, s[6]!]);
      const ys = segs.flatMap((s) => [s[1]!, s[3]!, s[5]!, s[7]!]);
      const D = Math.max(
        Math.max(...xs) - Math.min(...xs),
        Math.max(...ys) - Math.min(...ys)
      );
      const M = Math.max(...xs.map(Math.abs));
      return Math.min(1e-9 * D, 2 * segs.length * 2 ** -52 * M);
    };
    // Absolute path data for `segs` with the last point moved to the first
    // plus (g, 0): every number round-trips, so the path is these cubics.
    const withGap = (segs: readonly (readonly number[])[], g: number) => {
      const s0 = segs[0]!;
      const body = segs.map((s, i) => {
        const last = i === segs.length - 1;
        const ex = last ? s0[0]! + g : s[6]!;
        const ey = last ? s0[1]! : s[7]!;
        return `C${s[2]} ${s[3]} ${s[4]} ${s[5]} ${ex} ${ey}`;
      });
      return `M${s0[0]} ${s0[1]} ${body.join(' ')}`;
    };

    /**
     * Random loops of relative cubics, smooth at the seam: the last
     * segment's second control mirrors the first's first control, and the
     * deltas sum to 0 in decimal (in tenths), so each closes in decimal,
     * within rounding in binary. Placed at two-decimal positions.
     */
    const loops = (count: number, seed: number) => {
      const { rnd, r1 } = seeded(seed);
      const at = positions(400, count, seed);
      const tenths = (lo: number, hi: number) => Math.round(r1(lo, hi) * 10);
      return at.map(([x, y]) => {
        const n = 3 + Math.floor(rnd() * 4);
        const ends: [number, number][] = [];
        let sx = 0;
        let sy = 0;
        for (let i = 0; i < n - 1; i++) {
          const e: [number, number] = [tenths(-120, 120), tenths(-120, 120)];
          ends.push(e);
          sx += e[0];
          sy += e[1];
        }
        ends.push([-sx, -sy]);
        const v: [number, number] = [tenths(5, 40), tenths(-40, 40)];
        const t = (k: number) => String(k / 10);
        const body = ends.map(([ex, ey], i) => {
          const c1 = i === 0 ? v : [tenths(-60, 60), tenths(-60, 60)];
          const c2 =
            i === n - 1
              ? [ex - v[0], ey - v[1]]
              : [tenths(-60, 60), tenths(-60, 60)];
          return `c${t(c1[0]!)} ${t(c1[1]!)} ${t(c2[0]!)} ${t(c2[1]!)} ${t(ex)} ${t(ey)}`;
        });
        return `M${x} ${y} ${body.join(' ')}`;
      });
    };

    // A position check across a seam or an end at `u`: the samples a step
    // δ either side are within δ of the length of the sample at u, through
    // A, plus `gap` (the seam's own jump) and the inversion's rounding.
    const across = (
      m: (u: number) => { x: number; y: number },
      u: number,
      L: number,
      A: number[] | undefined,
      gap: number,
      what: string
    ) => {
      const p = m(u);
      for (const delta of [1e-3, 1e-6, 1e-9, 1e-12]) {
        const bound = norm(A) * (gap + delta * L + 1e-12 * L);
        expect(dist(m(u - delta), p), `${what} ${u}-${delta}`).toBeLessThan(
          bound
        );
        expect(dist(m(u + delta), p), `${what} ${u}+${delta}`).toBeLessThan(
          norm(A) * (delta * L + 1e-12 * L)
        );
      }
      // Just below u: only the gap and rounding are left.
      expect(dist(m(below(u)), p), `${what} below ${u}`).toBeLessThan(
        norm(A) * (gap + 1e-12 * L)
      );
    };

    test('a nearly closed drawing: the point jumps at the seam by no more than its gap, and the angle by a lap per lap', () => {
      const drawings: [string, (x: number, y: number) => string, boolean][] = [
        ['circle', circle, true],
        [
          'blob',
          (x, y) =>
            `M${x} ${y} c20.1 0 20.1 30.3 0 30.3 c-20.1 0 -20.1 -30.3 0 -30.3`,
          true,
        ],
        ['square', square, false],
      ];
      let near = 0;
      for (const [name, draw, smooth] of drawings)
        for (const [x, y] of positions(400, 40, 9)) {
          const d = draw(x!, y!);
          const sp = normalisePath(d)![0]!;
          const e = sp.segs[sp.segs.length - 1]!;
          const gap = Math.hypot(e[6] - sp.start[0], e[7] - sp.start[1]);
          if (gap > 0) near++;
          const meas = measurePath(d);
          expect(meas.closed, d).toBe(true);
          const L = meas.length;
          for (const [an, A] of aligns) {
            const what = `${name} ${an} ${d}`;
            const m = sampler(d, A);
            // At the seam, the start, exactly, on every lap.
            const [sx, sy] = map(A, sp.start[0], sp.start[1]);
            for (const u of [0, 1, 2]) {
              expect(m(u).x, what).toBe(sx);
              expect(m(u).y, what).toBe(sy);
            }
            // Just before the seam, the end point through A.
            const [ex, ey] = map(A, e[6], e[7]);
            expect(
              Math.hypot(m(below(1)).x - ex, m(below(1)).y - ey),
              what
            ).toBeLessThan(norm(A) * 1e-12 * L);
            for (const u of [0, 1, 2]) across(m, u, L, A, gap, what);
            // A lap's turn per lap, and on a smooth seam no jump at all.
            const lap = m(1).angle - m(0).angle;
            expect(Math.abs(Math.abs(lap) - 360), what).toBeLessThan(1e-9);
            // Not 0.5: at a square's corner the corner's start fraction can
            // be an ulp above u, so lap 0 samples before the corner and lap
            // 1 (1 + u rounding to 1 + start) after it, 90° apart (Fable).
            for (const u of [0.1, 0.37, below(1)])
              expect(m(u + 1).angle - m(u).angle, `${what} ${u}`).toBeCloseTo(
                lap,
                9
              );
            if (smooth)
              for (const u of [1, 2])
                expect(
                  Math.abs(m(u + 1e-9).angle - m(u - 1e-9).angle),
                  `${what} angle at ${u}`
                ).toBeLessThan(1e-3);
            else
              for (const u of [1, 2])
                expect(
                  Math.abs(m(u + 1e-9).angle - m(u - 1e-9).angle),
                  `${what} corner at ${u}`
                ).toBeGreaterThan(10);
            // A map ending at a whole u takes the angle arriving there, the
            // side before's; inside its range, the side after's.
            const once = sampler(d, A, 1);
            expect(once(1).x, what).toBe(sx);
            expect(once(1).y, what).toBe(sy);
            expect(m(2).angle - once(1).angle, what).toBeCloseTo(lap, 9);
            expect(
              Math.abs(once(1).angle - m(below(1)).angle),
              what
            ).toBeLessThan(1e-3);
            expect(
              Math.abs(m(1).angle - m(1 + 1e-12).angle),
              what
            ).toBeLessThan(1e-3);
          }
          // Without align the maps are measurePath's at(), but at the top
          // of the range, where the angle is the arriving one.
          const m = sampler(d, undefined);
          for (const u of [0, below(1), 1, 1.5])
            expect(m(u), `${d} ${u}`).toEqual(meas.at(u));
          expect(m(2).x).toBe(meas.at(2).x);
          expect(m(2).y).toBe(meas.at(2).y);
        }
      // 22 of the 120 drawings close within rounding but not exactly (the
      // largest gap 4.0e-14); the rest close exactly (Fable).
      expect(near).toBeGreaterThan(20);
    });

    test('random smooth loops closed in decimal, and just inside and just outside rule E', () => {
      let near = 0;
      for (const d of loops(40, 77)) {
        const sp = normalisePath(d)![0]!;
        const e = sp.segs[sp.segs.length - 1]!;
        const gap = Math.hypot(e[6] - sp.start[0], e[7] - sp.start[1]);
        if (gap > 0) near++;
        const tol = tolX(sp.segs);
        // Inside: half rule E's x tolerance; outside: twice it.
        const inside = withGap(sp.segs, tol / 2);
        const outside = withGap(sp.segs, tol * 2);
        expect(measurePath(d).closed, d).toBe(true);
        expect(measurePath(inside).closed, inside).toBe(true);
        expect(measurePath(outside).closed, outside).toBe(false);
        for (const [an, A] of aligns) {
          for (const [kind, p, g] of [
            ['decimal', d, gap],
            ['inside', inside, tol / 2],
          ] as const) {
            const what = `${kind} ${an} ${p}`;
            const L = measurePath(p).length;
            const m = sampler(p, A);
            for (const u of [0, 1, 2]) across(m, u, L, A, g, what);
            const lap = m(1).angle - m(0).angle;
            // A loop can wind more than once, or none.
            expect(
              Math.abs(lap / 360 - Math.round(lap / 360)),
              what
            ).toBeLessThan(1e-9);
            for (const u of [1, 2]) {
              expect(
                Math.abs(m(u + 1e-9).angle - m(u - 1e-9).angle),
                `${what} angle at ${u}`
              ).toBeLessThan(1e-3);
              expect(m(u + 0.3).angle - m(u - 0.7).angle, what).toBeCloseTo(
                lap,
                9
              );
            }
          }
          // Outside: open, so no wrap. At each end the path extends along
          // its end tangent, the point continuous and the angle held.
          const what = `outside ${an} ${outside}`;
          const L = measurePath(outside).length;
          const m = sampler(outside, A);
          for (const u of [0, 1]) across(m, u, L, A, 0, what);
          expect(dist(m(1), m(0)), what).toBeGreaterThan(0);
          for (const delta of [1e-9, 0.25]) {
            expect(m(1 + delta).angle, what).toBe(m(1).angle);
            expect(m(-delta).angle, what).toBe(m(0).angle);
          }
          expect(Math.abs(m(below(1)).angle - m(1).angle), what).toBeLessThan(
            1e-3
          );
          // Past the end, the extension is δ · L long, through A.
          const step = dist(m(1.25), m(1));
          expect(step, what).toBeGreaterThan(0);
          expect(step, what).toBeLessThanOrEqual(
            norm(A) * 0.25 * L * (1 + 1e-12)
          );
        }
      }
      expect(near).toBeGreaterThan(10);
    });

    test('a square of 100 just inside and just outside rule E, where the closing line is a sliver', () => {
      // Without Z the tolerance on the 100 square is 2 · 4 · 2⁻⁵² · 100,
      // about 1.78e-13: the end at y = 1.7e-13 is the start; at 1.8e-13 the
      // path is open.
      const at = (g: number) => `M0 0 L100 0 L100 100 L0 100 L0 ${g}`;
      expect(measurePath(at(1.7e-13)).closed).toBe(true);
      expect(measurePath(at(1.8e-13)).closed).toBe(false);
      for (const [an, A] of aligns) {
        const inside = sampler(at(1.7e-13), A);
        const outside = sampler(at(1.8e-13), A);
        across(inside, 1, 400, A, 1.7e-13, `inside ${an}`);
        across(outside, 1, 400, A, 0, `outside ${an}`);
        // Both arrive on the same angle; inside the next lap leaves on the
        // first side's, outside the angle is held.
        const arrive = inside(below(1)).angle;
        expect(Math.abs(outside(below(1)).angle - arrive)).toBeLessThan(1e-9);
        expect(outside(1.5).angle).toBe(outside(1).angle);
        expect(inside(1).angle - inside(0).angle).toBeCloseTo(
          Math.sign(inside(1).angle - inside(0).angle) * 360,
          9
        );
        // Past the end the inside path goes round; the outside one goes on
        // down its last side, through A.
        const [dx, dy] = map(A, 0, -100);
        const [ox, oy] = map(A, 0, 0);
        const p = outside(1.25);
        expect(p.x - outside(1).x).toBeCloseTo(dx - ox, 6);
        expect(p.y - outside(1).y).toBeCloseTo(dy - oy, 6);
        const q = inside(1.25);
        const [qx, qy] = map(A, 100, 0);
        expect(q.x).toBeCloseTo(qx, 9);
        expect(q.y).toBeCloseTo(qy, 9);
      }
    });
  });

  test('the helpers and morph decide closed alike (one shared rule)', () => {
    for (const [x, y] of positions(1000, 100, 7)) {
      const d = `M${x} ${y} l30 0 l0 30 l-30 0 l0 -30`;
      expect(measurePath(d).closed, d).toBe(morphPlan(d, d).closed.from[0]);
    }
  });
});
