import { describe, expect, test, vi } from 'vitest';
import {
  matchInternals,
  matchRow,
  reversed,
  splitAt,
  type Seg,
} from '../src/morph-match.ts';
import { checkOf, pairOf, rng } from './support/morph-helpers.ts';
import {
  crosses,
  cutBoth,
  cw,
  D,
  endsOf,
  fit,
  framesApart,
  kink,
  lerp,
  matched,
  poly,
  quantile,
  spin,
  toD,
  turns,
  type Ends,
  type Segs,
} from './support/morph-measures.ts';
import { DEMO, names, pairs, SH } from './support/morph-shapes.ts';

// Thousands of pairs in a test; several times slower on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

// Step 6b of a morph (§5.12): how two closed outlines are matched. The gates
// are the design's, on 35 shapes and their 1,190 ordered pairs.

const EXACT = 1e-6 * D;
const ends = (a: string, b: string): Ends =>
  endsOf(pairOf(SH[a]!, SH[b]!).pg.pairs[0]!);

describe('the demo pairs, both ways', () => {
  // The largest mean drift, turn at a joint and turn at any point, in degrees
  // about the centre, then travel in percent of the half box.
  const GATES = [
    [0.1, 7, 14, 37],
    [0.1, 0.1, 4, 21],
    [0.1, 16, 18, 52],
    [0.1, 18, 21.5, 31.6],
    [0.1, 16, 19, 20],
  ] as const;
  test.each(DEMO.map((p, i) => [...p, GATES[i]!] as const))(
    '%s and %s',
    (a, b, [drift, joints, points, travel]) => {
      for (const z of [ends(a, b), ends(b, a)]) {
        const t = turns(z);
        expect(t.drift).toBeLessThanOrEqual(drift);
        expect(t.joints).toBeLessThanOrEqual(joints);
        expect(t.points).toBeLessThanOrEqual(points);
        expect(fit(z).travel).toBeLessThanOrEqual(travel);
        if (a === 'circle' && b === 'star') {
          expect(t.tips).toBeGreaterThan(0);
          expect(t.tips).toBeLessThanOrEqual(3);
        }
        if (a === 'star' && b === 'drop')
          expect(kink(z)).toBeLessThanOrEqual(7);
      }
    }
  );
});

describe('named pairs', () => {
  test('shapes whose joints already correspond keep them, and add none', () => {
    for (const [a, b] of [
      ['wide', 'tall'],
      ['square', 'wide'],
    ] as const) {
      const m = fit(ends(a, b));
      expect(m.n).toBe(4);
      expect(m.travel).toBeLessThanOrEqual(1e-9);
    }
    const pent = fit(ends('pent', 'pent2'));
    expect(pent.n).toBe(5);
    expect(pent.spin).toBeCloseTo(6.5, 1);
    expect(pent.travel).toBeCloseTo(12.2, 1);
    const star = fit(ends('star', 'fatstar'));
    expect(star.n).toBe(10);
    expect(star.spin).toBeCloseTo(0, 1);
    expect(star.travel).toBeCloseTo(11.7, 1);
    expect(fit(ends('triangle', 'tri2')).n).toBe(3);
    expect(fit(ends('tri2', 'triangle')).n).toBe(3);
  });

  test.each([
    ['square', 'rounded', 12],
    ['circle', 'rounded', 12],
    ['circle', 'hexagon', 8],
    ['hexagon', 'star', 12],
    // The corners that match best on their own would turn it (the guard).
    ['plus', 'notch', 18],
    ['square', 'notch', 8],
    ['arrow', 'plus', 13],
  ])('%s to %s does not turn, in %i segments', (a, b, n) => {
    const z = ends(a, b);
    expect(z.f).toHaveLength(n);
    expect(spin(z)).toBeLessThanOrEqual(0.1);
  });

  test('a rounded square, a heart and a diamond', () => {
    expect(fit(ends('square', 'rounded')).travel).toBeLessThanOrEqual(5);
    expect(kink(ends('circle', 'rounded'))).toBeLessThanOrEqual(1);
    for (const z of [ends('heart', 'circle'), ends('circle', 'heart')]) {
      expect(z.f).toHaveLength(6);
      expect(kink(z)).toBeLessThanOrEqual(1);
    }
    // No corner of the square is a corner of the diamond.
    const row = matchRow(cw('square'), cw('diamond'), false, 128)!;
    expect(row).toHaveLength(8);
    for (const [a, b] of row)
      expect(Number.isInteger(a) && Number.isInteger(b)).toBe(false);
  });
});

describe('1,190 pairs', () => {
  const all = pairs.map(([a, b]) => ends(a, b));

  test('spin, travel and kink', () => {
    const spins = all.map(spin);
    expect(quantile(spins, 0.9)).toBeLessThanOrEqual(3);
    expect(quantile(spins, 1)).toBeLessThanOrEqual(15);
    const travels = all.map((z) => fit(z).travel);
    expect(quantile(travels, 0.5)).toBeLessThanOrEqual(37);
    expect(quantile(travels, 1)).toBeLessThanOrEqual(74);
    const kinks = all.map(kink);
    expect(quantile(kinks, 0.99)).toBeLessThanOrEqual(10);
    expect(quantile(kinks, 1)).toBeLessThanOrEqual(18);
  });

  test('every joint is kept, and every end closes on its first point', () => {
    const lost: string[] = [];
    pairs.forEach(([a, b], i) => {
      const { pg, checked } = pairOf(SH[a]!, SH[b]!);
      const z = all[i]!;
      for (const [cut, own, turned] of [
        [z.f, checked.F[0]!.segs, pg.plan.reverse.from[0]],
        [z.t, checked.T[0]!.segs, pg.plan.reverse.to[0]],
      ] as const) {
        const starts = new Set(cut.map((c) => `${c[0]} ${c[1]}`));
        for (const s of turned ? reversed(own) : own)
          if (!starts.has(`${s[0]} ${s[1]}`)) lost.push(`${a} > ${b}: joint`);
        cut.forEach((c, k) => {
          const n = cut[(k + 1) % cut.length]!;
          if (!Object.is(c[6], n[0]) || !Object.is(c[7], n[1]))
            lost.push(`${a} > ${b}: gap`);
        });
      }
    });
    expect(lost).toEqual([]);
  });

  test('contours that cross themselves on the way: between the moon and two shapes', () => {
    const list = pairs
      .filter((_, i) => crosses(all[i]!, 8))
      .map((p) => p.join());
    expect(list.sort()).toEqual([
      'arrow,moon',
      'heart,moon',
      'moon,arrow',
      'moon,heart',
    ]);
  });
});

const later = (B: Segs, k: number): Segs => [...B.slice(k), ...B.slice(0, k)];
const straight = (s: Seg): boolean => {
  const c = (a: number, b: number) =>
    Math.abs(
      (s[a]! - s[0]!) * (s[b + 1]! - s[1]!) -
        (s[a + 1]! - s[1]!) * (s[b]! - s[0]!)
    );
  return (
    c(2, 6) < 1e-9 &&
    c(4, 6) < 1e-9 &&
    Math.abs((s[2]! - s[0]!) * 3 - (s[6]! - s[0]!)) < 1e-6 &&
    Math.abs((s[3]! - s[1]!) * 3 - (s[7]! - s[1]!)) < 1e-6
  );
};

describe('the same outline drawn another way', () => {
  const onSides = (B: Segs): Segs =>
    B.flatMap((s, i) => (straight(s) && i % 2 === 0 ? splitAt(s, 0.37) : [s]));
  const polygon = (n: string) => cw(n).every(straight);
  const hasSide = (n: string) =>
    cw(n).some((s, i) => straight(s) && i % 2 === 0);
  /** How far the frames move, over the pairs asked for. */
  const moved = (
    redraw: (B: Segs, A: Segs) => Segs,
    only: (a: string, b: string) => boolean = () => true
  ): number[] =>
    pairs
      .filter(([a, b]) => only(a, b))
      .map(([a, b]) => {
        const A = cw(a);
        const B = cw(b);
        return framesApart(matched(A, B), matched(A, redraw(B, A)));
      });

  test('from another joint: the same frames', () => {
    const v = moved((B, A) => later(B, 1 + (A.length % B.length)));
    expect(Math.max(...v)).toBeLessThanOrEqual(EXACT);
  }, 60_000);

  test('with vertices on the sides of polygons: the same frames', () => {
    const v = moved(onSides, (a, b) => polygon(a) && polygon(b));
    expect(v.length).toBeGreaterThan(500);
    expect(Math.max(...v)).toBeLessThanOrEqual(EXACT);
  }, 60_000);

  test('with vertices on straight sides, whatever the other shape', () => {
    const v = moved(onSides, (_, b) => hasSide(b));
    expect(quantile(v, 0.99)).toBeLessThanOrEqual(3);
    expect(quantile(v, 1)).toBeLessThanOrEqual(4);
  }, 60_000);

  test('from inside a segment', () => {
    const v = moved((B) => {
      const [x, y] = splitAt(B[0]!, 0.37);
      return [y, ...B.slice(1), x];
    });
    expect(quantile(v, 0.99)).toBeLessThanOrEqual(3);
    expect(quantile(v, 1)).toBeLessThanOrEqual(5);
  }, 60_000);

  test('with joints on every other segment', () => {
    const v = moved((B) =>
      B.flatMap((s, i) => (i % 2 === 0 ? splitAt(s, 0.37) : [s]))
    );
    expect(quantile(v, 0.99)).toBeLessThanOrEqual(3);
    expect(quantile(v, 1)).toBeLessThanOrEqual(5);
  }, 60_000);

  test('a circle to itself with one quarter split stays a circle', () => {
    const A = cw('circle');
    const B = A.flatMap((s, i) => (i === 1 ? splitAt(s, 0.37) : [s]));
    const off = poly(lerp(matched(A, B), 0.5), 32).map(([x, y]) =>
      Math.abs(Math.hypot(x - 100, y - 100) - 80)
    );
    expect(Math.max(...off)).toBeLessThanOrEqual(0.023);
  });

  test('700 shapes to themselves, split and started at random, either way round: nothing moves', () => {
    const R = rng(5);
    let worst = 0;
    for (const n of names)
      for (let k = 0; k < 20; k++) {
        let B: Segs = cw(n).flatMap((s) => {
          let rest = s;
          const out: Seg[] = [];
          for (let c = Math.floor(R() * 3); c > 0; c--) {
            const [l, r] = splitAt(rest, 0.1 + 0.8 * R());
            out.push(l);
            rest = r;
          }
          return [...out, rest];
        });
        B = later(B, Math.floor(R() * B.length));
        if (R() < 0.5) {
          const i = Math.floor(R() * B.length);
          const p = B[i]!.slice(0, 2);
          B = [...B.slice(0, i), [...p, ...p, ...p, ...p], ...B.slice(i)];
        }
        if (R() < 0.5) B = reversed(B);
        const z = endsOf(pairOf(toD(cw(n)), toD(B)).pg.pairs[0]!);
        z.f.forEach((s, i) =>
          s.forEach((v, j) => {
            worst = Math.max(worst, Math.abs(v - z.t[i]![j]!));
          })
        );
      }
    expect(worst).toBeLessThanOrEqual(EXACT);
  });

  test('a top touched twice: the same frames from either joint', () => {
    const clockwise = (d: string): Segs => {
      const f = checkOf(d, SH['square']!).F[0]!;
      return f.area < 0 ? reversed(f.segs) : f.segs;
    };
    const go = (A: string, B: string, T: Segs, held: boolean) => {
      const [f, g] = [clockwise(A), clockwise(B)];
      const x = matchRow(f, T, held, 128);
      const y = matchRow(g, T, held, 128);
      expect(x === null).toBe(y === null);
      return x && y
        ? framesApart(cutBoth(f, T, x), cutBoth(g, T, y), 16)
        : null;
    };
    const two = [
      go(
        'M100 0L190 5L162 188L100 0L67 119L47 85Z',
        'M100 0L67 119L47 85L100 0L190 5L162 188Z',
        cw('tallF'),
        false
      ),
      go(
        'M100 0L188 87L169 114L100 0L34 171L85 77Z',
        'M100 0L34 171L85 77L100 0L188 87L169 114Z',
        cw('tall'),
        true
      ),
    ];
    expect(Math.max(...two.map((v) => v!))).toBeLessThanOrEqual(EXACT);
    const R = rng(21);
    const v: number[] = [];
    for (let i = 0; i < 600; i++) {
      const lobe = (l: number, r: number) => {
        const p = () =>
          [l + (r - l) * R(), 20 + 170 * R()]
            .map((v) => v.toFixed(1))
            .join(' ');
        return `L${p()}L${p()}`;
      };
      const a = lobe(105, 195);
      const b = lobe(5, 95);
      if (!checkOf(`M100 0${a}L100 0${b}Z`, SH['square']!).F[0]!.area) continue;
      const d = go(
        `M100 0${a}L100 0${b}Z`,
        `M100 0${b}L100 0${a}Z`,
        cw(names[i % names.length]!),
        i % 2 > 0
      );
      if (d !== null) v.push(d);
    }
    expect(v.length).toBeGreaterThan(550);
    expect(Math.max(...v)).toBeLessThanOrEqual(EXACT);
  }, 60_000);
});

describe('the two shapes moved, turned over or exchanged', () => {
  type Key = readonly [number, number, number, number];
  const joints = (z: Ends): Key[] =>
    z.f.map((s, i) => [s[0]!, s[1]!, z.t[i]![0]!, z.t[i]![1]!]);
  /** How far each result's pairs of joints are from the other's. */
  const off = (A: readonly Key[], B: readonly Key[]): number => {
    const one = (P: readonly Key[], Q: readonly Key[]) =>
      Math.max(
        ...P.map((a) =>
          Math.min(...Q.map((b) => Math.hypot(...a.map((v, i) => v - b[i]!))))
        )
      );
    return Math.max(one(A, B), one(B, A));
  };
  const map = (s: Segs, x: (v: number) => number, y: (v: number) => number) =>
    s.map((g) => g.map((v, i) => (i % 2 ? y(v) : x(v))));
  const most = (f: (A: Segs, B: Segs, z: Key[]) => number): number =>
    Math.max(
      ...pairs.map(([a, b]) => {
        const A = cw(a);
        const B = cw(b);
        return f(A, B, joints(matched(A, B)));
      })
    );

  test('the other way: the same joints', () => {
    expect(
      most((A, B, z) =>
        off(
          z,
          joints(matched(B, A)).map((r) => [r[2], r[3], r[0], r[1]])
        )
      )
    ).toBeLessThanOrEqual(EXACT);
  });

  test('moved and scaled, and stretched: the same joints', () => {
    expect(
      most((A, B, z) =>
        off(
          z,
          joints(
            matched(
              map(
                A,
                (v) => v * 3.7 + 1234.5,
                (v) => v * 3.7 - 77
              ),
              map(
                B,
                (v) => v * 0.013 + 9,
                (v) => v * 0.013 + 3
              )
            )
          ).map((r) => [
            (r[0] - 1234.5) / 3.7,
            (r[1] + 77) / 3.7,
            (r[2] - 9) / 0.013,
            (r[3] - 3) / 0.013,
          ])
        )
      )
    ).toBeLessThanOrEqual(EXACT);
    expect(
      most((A, B, z) =>
        off(
          z,
          joints(
            matched(
              map(
                A,
                (v) => v * 5,
                (v) => v * 0.4
              ),
              B
            )
          ).map((r) => [r[0] / 5, r[1] / 0.4, r[2], r[3]])
        )
      )
    ).toBeLessThanOrEqual(EXACT);
  });

  test('mirrored: joints within 0.1 px', () => {
    const mirror = (s: Segs) =>
      reversed(
        map(
          s,
          (v) => 200 - v,
          (v) => v
        )
      );
    expect(
      most((A, B, z) =>
        off(
          z,
          joints(matched(mirror(A), mirror(B))).map((r) => [
            200 - r[0],
            r[1],
            200 - r[2],
            r[3],
          ])
        )
      )
    ).toBeLessThanOrEqual(0.1);
  });

  test('points moved by up to 0.001 px: the outline half way moves at most 0.1 px', () => {
    const R = rng(7);
    let worst = 0;
    for (const [a, b] of pairs) {
      const A = cw(a);
      const B = cw(b);
      const at = new Map<string, readonly [number, number]>();
      const near = (x: number, y: number) => {
        const k = `${x},${y}`;
        let p = at.get(k);
        if (!p)
          at.set(k, (p = [x + (R() - 0.5) * 2e-3, y + (R() - 0.5) * 2e-3]));
        return p;
      };
      const C = B.map((s) =>
        [0, 2, 4, 6].flatMap((i) => near(s[i]!, s[i + 1]!))
      );
      worst = Math.max(worst, framesApart(matched(A, B), matched(A, C), 16));
    }
    expect(worst).toBeLessThanOrEqual(0.1);
  }, 60_000);
});

test('the nearest place by a walk is the nearest of all, also with places repeated', () => {
  const { beside, walk } = matchInternals;
  const R = rng(31);
  const turn = (x: number) => Math.min(Math.abs(x), 1 - Math.abs(x));
  for (let run = 0; run < 2000; run++) {
    const n = 1 + Math.floor(R() * 40);
    const steps = R() < 0.5 ? 6 : 1000;
    const v = Array.from({ length: n }, () => Math.floor(R() * steps) / steps);
    v.sort((a, b) => a - b);
    const key = Array.from({ length: n }, () => Math.floor(R() * 1000));
    const round = R() < 0.5;
    const w = walk(v);
    // Ascending places with one return to the start, as an outline's joints are.
    const asked = Array.from(
      { length: 12 },
      () => Math.floor(R() * steps) / steps
    ).sort((a, b) => a - b);
    const from = Math.floor(R() * asked.length);
    for (const at of [...asked.slice(from), ...asked.slice(0, from)]) {
      const d = (i: number) =>
        round ? turn(v[i]! - at) : Math.abs(v[i]! - at);
      const got = beside(w, at, d, round, (i) => key[i]!);
      const ds = v.map((_, i) => d(i));
      const sorted = [...ds].sort((a, b) => a - b);
      expect(got.d0).toBe(sorted[0]);
      expect(got.d1).toBe(sorted[1] ?? Infinity);
      const first = Math.min(...key.filter((_, i) => ds[i] === sorted[0]));
      expect(ds[got.k]).toBe(sorted[0]);
      expect(key[got.k]).toBe(first);
    }
  }
});
