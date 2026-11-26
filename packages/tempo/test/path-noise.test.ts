import { describe, expect, test, vi } from 'vitest';
import { measurePath, motionPath } from '../src/path.ts';
import {
  hodograph,
  leaves,
  MAX_PARTS,
  type Hodograph,
  type Leaf,
} from '../src/path-geometry.ts';
import { collinear, stops } from './support/stops.ts';

// §5.12: the work on a segment is bounded whatever the input. Here stopOf
// finds nothing, so a cubic that stops without reversing is left to cuspsOf
// and the leaves, as an input within rounding of one but missed would be;
// each call to leaves is recorded.
const counts: number[] = [];
vi.mock('../src/path-geometry.ts', async (importOriginal) => {
  const g = await importOriginal<typeof import('../src/path-geometry.ts')>();
  return {
    ...g,
    stopOf: () => null,
    leaves: (h: Hodograph, pieces: Parameters<typeof g.leaves>[1]): Leaf[] => {
      const out = g.leaves(h, pieces);
      counts.push(out.length);
      return out;
    },
  };
});

/** Builds, samples at 0, 1/2 and 1, and gives the time and the most leaves on a segment. */
function run(path: string | [number, number][], curviness?: number) {
  counts.length = 0;
  const o = curviness === undefined ? undefined : { curviness };
  const t0 = performance.now();
  const m = measurePath(path, o);
  for (const u of [0, 0.5, 1]) m.at(u);
  const v = motionPath(path, { ...o, rotate: true }) as Record<
    string,
    { map: (u: number, i: number, n: number) => number }
  >;
  v.rotate!.map(0, 0, 1);
  return { ms: performance.now() - t0, most: Math.max(0, ...counts), m };
}

describe('the leaves are bounded', () => {
  test("Sol's, Astra's and Fable's stops: each in under 2 s, no segment over the cap", () => {
    // They exhausted 128 MB in about 2 s and 512 MB in about 7 s: a part
    // with noise at both ends was halved down to each of 10⁹ doubles.
    for (const [path, k] of [
      ['M0 0 C1 1 0 0 1.00000000000001 1.00000000000001', undefined],
      ['M0 0 C1 0 1e-14 0 1.00000000000001 0', undefined],
      [
        [
          [-360.5, 284.6],
          [-111.2, -357.5],
        ],
        3,
      ],
      ['M-4.1 2.5 C-11.3 2.5 -10.1 2.5 -10.3 2.5', undefined],
    ] as const) {
      const r = run(path as string | [number, number][], k);
      expect(r.ms, JSON.stringify(path)).toBeLessThan(2000);
      // One more leaf for each piece, at most three.
      expect(r.most, JSON.stringify(path)).toBeLessThanOrEqual(MAX_PARTS + 3);
    }
  });

  test('stops at p/q, path data and curviness 3 through collinear points: under the cap, in a few seconds', () => {
    const t0 = performance.now();
    let most = 0;
    for (const { d } of [
      ...stops(17, 60, 50, false),
      ...stops(18, 60, 50, true),
    ]) {
      most = Math.max(most, run(d).most);
    }
    for (const k of [2, 3]) {
      for (const pts of collinear(40 + k, 60, k)) {
        most = Math.max(most, run(pts, 3).most);
      }
    }
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(MAX_PARTS + 3);
    expect(performance.now() - t0).toBeLessThan(15_000);
  });

  test('B″ at a cusp within rounding of its terms is a stop: no 180° jumps', () => {
    // M0 0 C0.9 0.9 -1.2 -1.2 3.7 3.7, a 45° line: cuspsOf finds its stop,
    // where B″ rounds to 6.7e-16, and that was the direction before it, so
    // it gave 45° at 0 and 405° at 1/2 and 1.
    const { m } = run('M0 0 C0.9 0.9 -1.2 -1.2 3.7 3.7');
    for (let i = 0; i <= 200; i++) {
      expect(Math.abs(m.at(i / 200).angle - 45)).toBeLessThan(1e-9);
    }
  });

  test('a segment on which every part fails stops at the cap', () => {
    // NaN legs fail every test: without the cap, 64 halvings of each part.
    const h = hodograph([0, 0, NaN, NaN, 1, 1, 2, 2]);
    const out = leaves(h, [[0, 1, false, false]]);
    expect(out.length).toBeLessThanOrEqual(MAX_PARTS + 1);
    expect(out.every((l) => l.collapsed)).toBe(true);
    expect(out[0]!.ta).toBe(0);
    expect(out[out.length - 1]!.tb).toBe(1);
    for (let i = 1; i < out.length; i++) {
      expect(out[i]!.ta).toBe(out[i - 1]!.tb);
    }
  });
});
