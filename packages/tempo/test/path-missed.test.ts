import { describe, expect, test, vi } from 'vitest';
import { measurePath } from '../src/path.ts';
import {
  cuspsOf,
  hodograph,
  normalisePath,
  segmentLength,
  type Cubic,
  type Hodograph,
} from '../src/path-geometry.ts';

// §5.12: a cusp not found turns about ±180°, whatever the cause. Here
// cuspsOf keeps only the cusps where B′ is exactly zero, so every other one,
// all of which the real cuspsOf finds, is left to the unwrapping table.
vi.mock('../src/path-geometry.ts', async (importOriginal) => {
  const g = await importOriginal<typeof import('../src/path-geometry.ts')>();
  return {
    ...g,
    cuspsOf: (h: Hodograph) =>
      g.cuspsOf(h).filter((t) => {
        const d = g.derivative(h, t);
        return d[0] === 0 && d[1] === 0;
      }),
  };
});

/** The largest step of the angle between adjacent doubles over STEP. */
const STEP = 190;

const wrap = (d: number) => {
  let w = d % 360;
  if (w <= -180) w += 360;
  else if (w > 180) w -= 360;
  return w;
};

/**
 * The largest step of `angle` over [0, 1], from 300 samples and samples at
 * 10⁻² to 10⁻¹⁷ either side of `uc` (so a jump at the cusp and the fast
 * smooth turn beside it do not cancel between two samples), each step over
 * 20° refined by halving down to adjacent doubles.
 */
function largestStep(angle: (u: number) => number, uc: number): number {
  const us = new Set<number>([uc]);
  for (let i = 0; i <= 300; i++) us.add(i / 300);
  for (let k = 2; k <= 17; k += 0.5) {
    const e = 10 ** -k;
    if (uc - e > 0) us.add(uc - e);
    if (uc + e < 1) us.add(uc + e);
  }
  const u = [...us].sort((x, y) => x - y);
  const a = u.map(angle);
  let worst = 0;
  for (let i = 1; i < u.length; i++) {
    let lo = u[i - 1]!;
    let la = a[i - 1]!;
    let hi = u[i]!;
    let ha = a[i]!;
    if (Math.abs(ha - la) > 20) {
      for (let k = 0; k < 80; k++) {
        const mid = (lo + hi) / 2;
        if (!(mid > lo && mid < hi)) break;
        const ma = angle(mid);
        if (Math.abs(ma - la) >= Math.abs(ha - ma)) {
          hi = mid;
          ha = ma;
        } else {
          lo = mid;
          la = ma;
        }
      }
    }
    worst = Math.max(worst, Math.abs(ha - la));
  }
  return worst;
}

/**
 * A cubic with a cusp at `c`: its steps, and its total turn against the
 * smooth one. With a, b, c the legs, B′(t) = 3(t − c)(k t − a / c), k =
 * a − 2b + c, and the smooth tangent k t − a / c, linear in t, turns less
 * than 180°.
 */
function check(d: string, c: number): void {
  const s = normalisePath(d)![0]!.segs[0]! as Cubic;
  const leg = (i: number) => [s[i + 2]! - s[i]!, s[i + 3]! - s[i + 1]!];
  const [a, b, e] = [leg(0), leg(2), leg(4)] as [number[], number[], number[]];
  const k = [a[0]! - 2 * b[0]! + e[0]!, a[1]! - 2 * b[1]! + e[1]!];
  const w = (t: number) =>
    (Math.atan2(k[1]! * t - a[1]! / c, k[0]! * t - a[0]! / c) * 180) / Math.PI;
  const smooth = wrap(w(1) - w(0));
  const m = measurePath(d);
  const uc = segmentLength(s, 0, c) / m.length;
  expect(
    largestStep((u) => m.at(u).angle, uc),
    d
  ).toBeLessThanOrEqual(STEP);
  const total = m.at(1).angle - m.at(0).angle;
  expect(Math.abs(total - smooth), d).toBeLessThanOrEqual(180 + 1e-6);
}

describe('cusps not found', () => {
  test("Fable's paths: B′ is noise across tens of doubles, and the table no longer walks whole turns", () => {
    // They stepped 1262°, 533.6°, 540.9° and 543.1° (the first total
    // 1439.7° for a smooth 179.7°), and Astra's and Fable's next two 181.6°
    // and 192.7°; all are found by the real cuspsOf.
    for (const [d, c] of [
      ['M115.9 -33.8 C25.9 -6.8 133.9 -39.5 4.3 0.1', 5 / 11],
      ['M4.3 0.1 C133.9 -39.5 25.9 -6.8 115.9 -33.8', 6 / 11],
      ['M362.1 241.4 C362.5 241 361.8 241.8 363 240.2', 1 / 3],
      ['M-271.1 119.8 C-292.7 71.2 -280.4 98.2 -287.4 83.2', 9 / 14],
      ['M0 -3.6 C42 26.4 39.1 26.9 39.3 26.7', 15 / 16],
      ['M1.5 3.5 C-34.9 -64.1 -32.2 -58.9 -32.4 -59.3', 13 / 14],
      // From the generator below, at afd955b 540°, 360° and 540.2°: the
      // first's x component is a(1 − 2t)², zero for doubles around 1/2.
      ['M270.2 144 C269.6 143.2 270.2 144.4 269.6 142.8', 1 / 2],
      ['M206.6 195.1 C187 202.1 265.4 201.4 -48.2 95', 1 / 5],
      ['M-191.2 -219.6 C-176.2 -212.6 -203.2 -205.4 -154.6 -254', 5 / 14],
    ] as const) {
      expect(cuspsOf(hodograph(normalisePath(d)![0]!.segs[0]!)), d).toEqual([]);
      check(d, c);
    }
  });

  test('one-decimal cusps, on an axis or not, starts within ±4,000: no step over STEP, and ±180° on the smooth turn', () => {
    // Fable's generator (path.test.ts), q ≤ 40, starts within ±4,000. At
    // ±400 afd955b's table passed too; here it steps 540.6° and turns 540°
    // off the smooth turn on M-182.7 134 C-261.1 153.6 -160.3 125.6 -289.9
    // 165.2.
    let x = 19;
    const rnd = () =>
      (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const I = (n: number) => Math.round((rnd() * 2 - 1) * n);
    let n = 0;
    for (let i = 0; i < 44; i++) {
      const q = 2 + Math.floor(rnd() * 39);
      const p = 1 + Math.floor(rnd() * (q - 1));
      const D = [I(20), I(20)];
      const E = [I(20), I(20)];
      if (i % 2) {
        const k = I(3) || 1;
        const j = rnd() < 0.5 ? 0 : 1;
        D[j] = p * k;
        E[j] = -q * k;
      }
      const a = [-2 * p * D[0]!, -2 * p * D[1]!];
      const b = [
        D[0]! * (q - 2 * p) - p * E[0]!,
        D[1]! * (q - 2 * p) - p * E[1]!,
      ];
      const c = [2 * (q - p) * (D[0]! + E[0]!), 2 * (q - p) * (D[1]! + E[1]!)];
      if ((a[0] === 0 && a[1] === 0) || (c[0] === 0 && c[1] === 0)) continue;
      if (D[0]! * E[1]! - D[1]! * E[0]! === 0) continue;
      const P = [I(40000), I(40000)];
      for (const l of [a, b, c]) {
        P.push(P[P.length - 2]! + l[0]!, P[P.length - 1]! + l[1]!);
      }
      const F = P.map((v) => v / 10);
      const d = `M${F[0]} ${F[1]} C${F[2]} ${F[3]} ${F[4]} ${F[5]} ${F[6]} ${F[7]}`;
      const r = `M${F[6]} ${F[7]} C${F[4]} ${F[5]} ${F[2]} ${F[3]} ${F[0]} ${F[1]}`;
      check(d, p / q);
      check(r, 1 - p / q);
      n++;
    }
    expect(n).toBeGreaterThan(38);
  });
});
