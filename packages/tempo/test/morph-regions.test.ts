import { describe, expect, test } from 'vitest';
import type { MorphOptions } from '../src/path.ts';
import { normalisePath } from '../src/path-geometry.ts';
import {
  CORPUS,
  frameAt,
  pairOf,
  regionDiff,
  regionShape,
  rng,
} from './support/morph-helpers.ts';

// The region guarantee (§5.12, step 4): neither end's filled region changes
// under either rule with the default, nor under its own rule with
// 'evenodd', but for closure's sliver; measured by winding numbers on grids,
// as the design's P-T5.

const G = [0, 0, 200, 200] as const;
/** Points a sliver of rounding may move on a grid: none of these shapes has one wider than a cell. */
const LIMIT = 3;

/** The worst grid difference between each written end and its authored end. */
function endsChanged(a: string, b: string, options: MorphOptions) {
  const { pg } = pairOf(a, b, options);
  const d0 = regionDiff(frameAt(pg, 0), a, G);
  const d1 = regionDiff(frameAt(pg, 1), b, G);
  return {
    nonzero: Math.max(d0.nonzero, d1.nonzero),
    evenodd: Math.max(d0.evenodd, d1.evenodd),
  };
}

describe('the region guarantee', () => {
  const names = Object.keys(CORPUS);
  test('the grid sees a hole filled by a reversed subpath', () => {
    const d = regionDiff(CORPUS.squareHole!, CORPUS.squareInnerCW!, G);
    expect(d.nonzero).toBeGreaterThan(500);
    expect(d.evenodd).toBe(0);
  });

  test("P-M2b's corpus: 72 pairs, both rules with the default, evenodd with 'evenodd'", () => {
    let fromReversed = 0;
    for (const a of names)
      for (const b of names) {
        if (a === b) continue;
        const def = endsChanged(CORPUS[a]!, CORPUS[b]!, {});
        expect(def.nonzero, `${a} → ${b} nonzero`).toBeLessThanOrEqual(LIMIT);
        expect(def.evenodd, `${a} → ${b} evenodd`).toBeLessThanOrEqual(LIMIT);
        const eo = endsChanged(CORPUS[a]!, CORPUS[b]!, { fillRule: 'evenodd' });
        expect(eo.evenodd, `${a} → ${b} under 'evenodd'`).toBeLessThanOrEqual(
          LIMIT
        );
        if (pairOf(CORPUS[a]!, CORPUS[b]!).pg.plan.reverse.from.some(Boolean))
          fromReversed++;
      }
    // A from unit reverses too, keeping its region (the design: 2 of 72).
    expect(fromReversed).toBe(2);
  });

  test('fuzzed nested and separate shapes, open lines and near-closed relative squares', () => {
    const rnd = rng(2024);
    let fromReversed = 0;
    for (let i = 0; i < 150; i++) {
      const a = regionShape(rnd);
      const b = regionShape(rnd);
      const def = endsChanged(a, b, {});
      expect(def.nonzero, `${a} → ${b}`).toBeLessThanOrEqual(LIMIT);
      expect(def.evenodd, `${a} → ${b}`).toBeLessThanOrEqual(LIMIT);
      expect(
        endsChanged(a, b, { fillRule: 'evenodd' }).evenodd
      ).toBeLessThanOrEqual(LIMIT);
      if (pairOf(a, b).pg.plan.reverse.from.some(Boolean)) fromReversed++;
    }
    expect(fromReversed).toBeGreaterThan(0);
  }, 20_000);

  test('thin shapes wind as their authored ends at every point of a grid over each subpath (P-T5)', () => {
    const W = 1e10;
    const P = (pts: number[][], z = true) =>
      'M' + pts.map((p) => p.join(' ')).join(' L') + (z ? ' Z' : '');
    const corners = [
      [0, 0],
      [W, 0],
      [W, 1],
      [0, 1],
    ];
    const rect = (k: number) =>
      P([0, 1, 2, 3].map((i) => corners[(i + k) % 4]!));
    const boxes = (d: string) =>
      normalisePath(d)!.map((sp) => {
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;
        for (const s of sp.segs)
          for (let i = 0; i < 8; i += 2) {
            x0 = Math.min(x0, s[i]!);
            x1 = Math.max(x1, s[i]!);
            y0 = Math.min(y0, s[i + 1]!);
            y1 = Math.max(y1, s[i + 1]!);
          }
        return [x0, y0, x1, y1] as const;
      });
    const same = (
      written: string,
      authored: string,
      rule: 'nonzero' | 'evenodd'
    ) => {
      for (const box of boxes(authored)) {
        const diff = regionDiff(written, authored, box, 60);
        expect(diff[rule], `${authored} as ${written.slice(0, 40)}…`).toBe(0);
      }
    };
    const check = (
      a: string,
      b: string,
      options: MorphOptions = {},
      rule: 'nonzero' | 'evenodd' = 'nonzero'
    ) => {
      const { pg } = pairOf(a, b, options);
      same(frameAt(pg, 0), a, rule);
      same(frameAt(pg, 1), b, rule);
    };
    for (let k = 0; k < 4; k++) {
      check(rect(k), rect(k));
      check(rect(0), rect(k));
      check('M0 0 L1e10 0 L5e9 1 Z', rect(k));
    }
    // Astra's pair, the inner rectangle started at its far corner.
    const astra =
      P([
        [0, 0],
        [2e12, 0],
        [2e12, 2000],
        [0, 2000],
      ]) +
      P([
        [1e12, 500],
        [0, 500],
        [0, 1000],
        [1e12, 1000],
      ]);
    check(astra, astra, {}, 'evenodd');
    check(astra, astra, { fillRule: 'evenodd' }, 'evenodd');
    const hair = P([
      [1e6, 1e-4],
      [0, 1e-4],
      [0, 0],
      [1e6, 0],
    ]);
    check(hair, hair);
    const c45 = Math.SQRT1_2;
    const turned = P(
      corners.map(([x, y]) => [x! * c45 - y! * c45, x! * c45 + y! * c45])
    );
    check(turned, turned);
  });
});
