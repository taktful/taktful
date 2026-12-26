import { describe, expect, test, vi } from 'vitest';
import {
  cutSide,
  matchRow,
  rowMisfit,
  type Row,
  type Seg,
} from '../src/morph-match.ts';
import { morphPlan, type MorphOptions } from '../src/path.ts';
import type { PathValue } from '../src/values.ts';
import { checkOf, heldAt, pairOf, rng } from './support/morph-helpers.ts';
import {
  cutBoth,
  cw,
  endsOf,
  fit,
  type Segs,
} from './support/morph-measures.ts';
import { names, pairs, SH } from './support/morph-shapes.ts';

// Thousands of pairs in a test; several times slower on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

// Plans given back, rows by hand, exceptional shapes, the cap and windings
// (§5.12, the plan and steps 2, 4 and 6a).

type Pairing = ReturnType<typeof pairOf>['pg'];

const FRAME = 'M10 10 H190 V190 H10 Z M50 50 V150 H150 V50 Z';
const FOUR =
  'M20 20 H80 V80 H20 Z M120 20 H180 V80 H120 Z M20 120 H80 V180 H20 Z M120 120 H180 V180 H120 Z';
const OPEN = 'M20 150 C60 10 140 10 180 150';

const written = (pg: Pairing): number =>
  pg.pairs.reduce((s, p) => s + p.f.segs.length, 0);
const numbers = (pg: Pairing): number[] =>
  pg.pairs.flatMap((p) => [...p.f.segs.flat(), ...p.t.segs.flat()]);

/** Whether two pairings write the same bits. */
function same(a: Pairing, b: Pairing): boolean {
  const x = numbers(a);
  const y = numbers(b);
  return x.length === y.length && x.every((v, i) => Object.is(v, y[i]));
}

/** Whether a pairing's plan, through JSON, gives the pairing again. */
function replays(
  a: string | PathValue,
  b: string | PathValue,
  pg: Pairing
): boolean {
  const plan = JSON.parse(JSON.stringify(pg.plan)) as MorphOptions;
  const r = pairOf(a, b, plan);
  return (
    r.dropped === null &&
    same(r.pg, pg) &&
    JSON.stringify(r.pg.plan) === JSON.stringify(pg.plan)
  );
}

describe('a plan given back through JSON writes the same bits', () => {
  test('every pair of the shapes, and every one from a captured value', () => {
    for (const [a, b] of pairs) {
      const { pg } = pairOf(SH[a]!, SH[b]!);
      if (!replays(SH[a]!, SH[b]!, pg)) expect.fail(`${a} to ${b}`);
      const v = heldAt(pg, 0.5);
      const c = names[(names.indexOf(b) + 7) % names.length]!;
      if (!replays(v, SH[c]!, pairOf(v, SH[c]!).pg))
        expect.fail(`${a} to ${b} at ½ to ${c}`);
    }
  }, 60_000);

  const cases: [string, string, string, MorphOptions?][] = [
    ['a frame to a circle', FRAME, SH['circle']!],
    ['a circle to four squares', SH['circle']!, FOUR],
    ['four squares to a frame', FOUR, FRAME],
    ['a circle to the third of four', SH['circle']!, FOUR, { order: [2] }],
    ['two open lines', 'M10 10 L190 40 L100 180', OPEN],
    [
      'an open line drawn the other way',
      'M10 10 L190 40 L100 180',
      'M100 180 L190 40 L150 30 L10 10',
    ],
    ['closed to open', SH['star']!, OPEN + ' L100 190'],
    ['open to closed', OPEN, SH['star']!],
    ["orient: 'keep'", SH['circle']!, SH['star']!, { orient: 'keep' }],
    ['no signed area', SH['crescent']!, SH['ell']!],
    ['a point', 'M100 100 Z', SH['star']!],
  ];
  test.each(cases)('%s', (_, a, b, o) => {
    const { pg } = pairOf(a, b, o);
    expect(replays(a, b, pg)).toBe(true);
    if (o?.order) return;
    const v = heldAt(pg, 0.4);
    expect(replays(v, b, pairOf(v, b, o).pg)).toBe(true);
  });
});

describe('rows by hand', () => {
  test('the plan of a circle to a square, and to a star', () => {
    expect(morphPlan(SH['circle']!, SH['square']!).match).toEqual([
      [
        [0, 0.5],
        [0.5, 1],
        [1, 1.5],
        [1.5, 2],
        [2, 2.5],
        [2.5, 3],
        [3, 3.5],
        [3.5, 0],
      ],
    ]);
    expect(morphPlan(SH['circle']!, SH['star']!).match[0]).toHaveLength(12);
  });

  test('play to triangle by its corners: three segments', () => {
    const match = [
      [
        [0, 0],
        [1, 1],
        [2, 2],
      ],
    ] as const;
    const { pg } = pairOf(SH['play']!, SH['triangle']!, { match });
    expect(pg.plan.match).toEqual(match);
    expect(written(pg)).toBe(3);
    expect(fit(endsOf(pg.pairs[0]!)).n).toBe(3);
    expect(replays(SH['play']!, SH['triangle']!, pg)).toBe(true);
    expect(() => pairOf(SH['circle']!, SH['triangle']!, { match })).toThrow(
      'match[0]: no entry for joint 3 of from'
    );
  });

  test('cuts of its own in both sides', () => {
    const match = [
      [
        [0, 0],
        [0.25, 0.35],
        [1, 1],
        [2, 2],
        [3, 3],
      ],
    ] as const;
    const { pg } = pairOf(SH['square']!, SH['square']!, { match });
    expect(written(pg)).toBe(5);
    const [f, t] = [pg.pairs[0]!.f.segs, pg.pairs[0]!.t.segs];
    expect(f[1]![0]).not.toBe(t[1]![0]);
    expect(replays(SH['square']!, SH['square']!, pg)).toBe(true);
  });

  test('a row may write 1,000 segments, and not one more', () => {
    const match = (k: number): Row[] => [
      [
        [0, 0],
        ...Array.from({ length: k }, (_, i): [number, number] => [
          (i + 1) / (k + 1),
          (i + 1) / (k + 1),
        ]),
        [1, 1],
        [2, 2],
        [3, 3],
      ],
    ];
    const go = (k: number) =>
      pairOf(SH['square']!, SH['square']!, { match: match(k) }).pg;
    expect(written(go(996))).toBe(1000);
    expect(replays(SH['square']!, SH['square']!, go(996))).toBe(true);
    expect(() => go(997)).toThrow(
      'match: the written path would have 1001 segments, over the cap of 1,000'
    );
  });

  test('one closed segment cut more than once at its joint: one piece is the whole turn', () => {
    const { segs } = checkOf('M0 0 C100 100 0 100 0 0 Z', SH['square']!).F[0]!;
    const whole = (cuts: number[]) =>
      cutSide(segs, cuts, true)
        .map((c, i) => (c[2] !== c[0] || c[3] !== c[1] ? i : -1))
        .filter((i) => i >= 0);
    for (const cuts of [
      [0, 1, 0, 1],
      [0, 0, 1],
      [0, 0],
      [1, 0],
    ])
      expect(whole(cuts)).toHaveLength(1);
  });

  // `rowMisfit`: row, segments of from and to, and whether each is closed.
  const rows: [Row, number, number, boolean, boolean, string | null][] = [
    [
      [
        [0, 0],
        [1, 1],
        [2, 2],
      ],
      3,
      3,
      true,
      true,
      null,
    ],
    [
      [
        [0, 2],
        [1, 0],
        [2, 1],
      ],
      3,
      3,
      true,
      true,
      null,
    ],
    [
      [
        [0, 0],
        [1, 1],
      ],
      2,
      1,
      false,
      false,
      null,
    ],
    [
      [
        [1, 0],
        [0, 1],
      ],
      2,
      2,
      true,
      false,
      null,
    ],
    [[], 3, 3, true, true, 'it has no entries'],
    [[[0, 4]], 3, 3, true, true, 'entry 0 is at 4 on to, which has 3 segments'],
    [
      [
        [0, 2],
        [2, 1],
        [1, 0],
      ],
      3,
      3,
      true,
      true,
      'entry 0 goes back on from a second time',
    ],
    [
      [
        [0, 1],
        [1, 0],
      ],
      2,
      2,
      true,
      false,
      'entry 1 goes back on to, which is open',
    ],
    [
      [
        [0, 0],
        [1, 2],
      ],
      3,
      3,
      true,
      true,
      'no entry for joint 2 of from',
    ],
    [
      [
        [0, 0],
        [1, 1],
        [2, 1.5],
      ],
      3,
      3,
      true,
      true,
      'no entry for joint 2 of to',
    ],
    [
      [
        [1, 0],
        [2, 1],
        [0, 2],
      ],
      3,
      3,
      true,
      true,
      'it must start with 0 on from, not 1',
    ],
  ];
  test.each(rows)('%j on %i and %i: %6$s', (row, n, m, f, t, want) => {
    expect(rowMisfit(row, n, m, f, t)).toBe(want);
  });
});

describe('exceptional closed shapes', () => {
  const ODD: Readonly<Record<string, string>> = {
    zeros: 'M30 30 H170 L170 30 L170 30 V170 L170 170 H30 Z',
    u: 'M20 20 H60 V140 H140 V20 H180 V180 H20 Z',
    deepU: 'M20 20 H40 V170 H160 V20 H180 V180 H20 Z',
    eight:
      'M100 100 C160 20 200 100 160 140 C130 170 110 120 100 100 C60 30 20 60 30 100 C40 130 80 130 100 100 Z',
    cusp: 'M20 150 C220 20 -20 20 180 150 Z',
    oneArc: SH['circle1']!,
    oneCubic: 'M100 20 C260 180 -60 180 100 20 Z',
    tiny: 'M0 0 H1e-9 V1e-9 H0 Z',
    far: 'M1e9 1e9 h100 v100 h-100 Z',
    thin: 'M0 0 H100 V1e-6 H0 Z',
    hair: 'M0 0 H100 V1e-9 H0 Z',
    turned: 'M200 200 H0 V0 H200 Z',
    circle: SH['circle']!,
    star: SH['star']!,
    square: SH['square']!,
  };
  const closedExactly = (s: readonly Seg[]): boolean =>
    s.every((c, i) => {
      const n = s[(i + 1) % s.length]!;
      return c[6] === n[0] && c[7] === n[1];
    });

  /** What is wrong with the pairing of two closed outlines. */
  function wrong(a: string, b: string): string[] {
    const { pg, checked } = pairOf(a, b);
    const out: string[] = [];
    if (!numbers(pg).every(Number.isFinite)) out.push('not finite');
    if (!replays(a, b, pg)) out.push('replay');
    for (const p of pg.pairs)
      for (const [e, own] of [
        [p.f, checked.F[0]!.segs],
        [p.t, checked.T[0]!.segs],
      ] as const) {
        if (!closedExactly(e.segs)) out.push('not closed');
        if (
          own.some((g) => !e.segs.some((c) => c[0] === g[0] && c[1] === g[1]))
        )
          out.push('a joint lost');
      }
    return out;
  }

  test('210 pairs: finite, every joint kept, closed exactly, the same from the plan', () => {
    let n = 0;
    for (const a in ODD)
      for (const b in ODD)
        if (a !== b) {
          n++;
          expect([a, b, ...wrong(ODD[a]!, ODD[b]!)]).toEqual([a, b]);
        }
    expect(n).toBe(210);
  });

  test.each([
    [
      'a rectangle and a plus',
      13,
      'M30 30 H30 H170 V170 H30 Z',
      'M80 20 H120 V80 H180 V120 H120 V180 H80 V120 H20 V80 H80 H80 Z',
    ],
    [
      'a circle and a drop',
      7,
      'M100 20 L100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z',
      'M100 10 L100 10 C100 10 170 100 170 130 A70 70 0 0 1 30 130 C30 100 100 10 100 10 Z',
    ],
  ])('zero lines at the joints: %s, %i segments', (_, n, a, b) => {
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as const) {
      expect(written(pairOf(x, y).pg)).toBe(n);
      expect(wrong(x, y)).toEqual([]);
    }
  });

  test('8,000 random pairs with zero lines at their joints: every row fits', () => {
    const R = rng(11);
    const L = [
      'circle',
      'star',
      'square',
      'plus',
      'arrow',
      'moon',
      'drop',
      'triangle',
      'notch',
      'heart',
      'rounded',
      'circle1',
    ];
    const make = (): Segs => {
      const p = cw(L[Math.floor(R() * L.length)]!);
      const k = Math.floor(R() * p.length);
      return [...p.slice(k), ...p.slice(0, k)].flatMap((c) => {
        const zero = [0, 1, 2, 3].flatMap(() => c.slice(0, 2));
        const n = R() < 0.4 ? 1 + Math.floor(R() * 3) : 0;
        return [...Array.from({ length: n }, () => zero), c];
      });
    };
    let aligned = 0;
    for (let i = 0; i < 8000; i++) {
      const A = make();
      const B = make();
      const row = matchRow(A, B, i >= 4000, 128);
      if (!row) {
        aligned++;
        continue;
      }
      if (rowMisfit(row, A.length, B.length, true, true) !== null)
        expect.fail(`pair ${i}: ${JSON.stringify(row)}`);
      if (row.length > A.length + B.length) expect.fail(`pair ${i}: too long`);
      const z = cutBoth(A, B, row);
      if (!closedExactly(z.f) || !closedExactly(z.t))
        expect.fail(`pair ${i}: not closed`);
    }
    expect(aligned).toBe(0);
  }, 60_000);
});

describe('how large a pair is matched', () => {
  const ring = (n: number, c = 500, r = 400, l = 3, ph = 0): string =>
    'M' +
    Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n + ph;
      const d = r * (1 + 0.2 * Math.cos(l * a));
      return `${(c + d * Math.cos(a)).toFixed(3)} ${(c + d * Math.sin(a)).toFixed(3)}`;
    }).join('L') +
    'Z';
  const other = (m: number): string =>
    m === 4 ? SH['square']! : ring(m, 480, 300, 5, 0.4);

  /** The idle time asked for, in ms, from the fewest and the most segments. */
  const estimate = (
    min: number,
    bound: number,
    samples: number,
    n: number
  ): number =>
    samples
      ? 0.04 * bound + 0.00002 * samples ** 2 * n
      : Math.min(45, 0.025 * min);

  test.each([
    // from, to, the fewest it can write, the most, matched, written.
    [500, 499, 500, 999, true, 575],
    [500, 500, 500, 1000, true, 575],
    [501, 500, 501, 1001, false, 501],
    [996, 4, 996, 1000, true, 996],
    [997, 4, 997, 1001, false, 997],
    [1000, 1000, 1000, 2000, false, 1000],
  ])(
    '%i and %i points: at least %i, at most %i',
    (n, m, min, bound, matched, count) => {
      const a = ring(n);
      const b = other(m);
      const { pg, checked } = pairOf(a, b);
      expect(checked.samples).toBe(matched ? 128 : 0);
      expect(checked.ms).toBeCloseTo(estimate(min, bound, checked.samples, 1));
      expect(written(pg)).toBe(count);
      expect(replays(a, b, pg)).toBe(true);
    }
  );

  test.each([
    // subpaths, samples, written.
    [16, 128, 128],
    [17, 64, 136],
    [64, 64, 512],
    [65, 0, 260],
  ])('%i squares to as many circles: %i samples', (n, samples, count) => {
    const grid = (s: (x: number, y: number) => string): string =>
      Array.from({ length: n }, (_, i) =>
        s((i % 25) * 20, Math.floor(i / 25) * 20)
      ).join('');
    const { pg, checked } = pairOf(
      grid((x, y) => `M${x + 1} ${y + 1}h15v15h-15Z`),
      grid(
        (x, y) =>
          `M${x + 9} ${y + 1}a8 8 0 0 1 8 8a8 8 0 0 1 -8 8a8 8 0 0 1 -8 -8a8 8 0 0 1 8 -8Z`
      )
    );
    expect(checked.samples).toBe(samples);
    expect(checked.ms).toBeCloseTo(estimate(4 * n, 8 * n, samples, n));
    expect(written(pg)).toBe(count);
  });
});

test.each([
  [
    "a hole that runs the frame's way",
    `M0 0 H200 V200 H0 Z ${SH['star']}`,
    'M0 0 H200 V200 H0 Z M30 30 V170 H170 V30 Z',
  ],
  [
    'a frame to one whose hole runs the other way',
    FRAME,
    'M10 10 H190 V190 H10 Z M50 50 H150 V150 H50 Z',
  ],
])(
  'windings that stay opposite, %s: the outer pair is matched, the hole aligned',
  (_, a, b) => {
    const { pg, checked } = pairOf(a, b);
    expect(pg.plan.reverse).toEqual({
      from: [false, false],
      to: [false, false],
    });
    const [F, T] = [checked.F, checked.T];
    // The outer pair has the row of a match, the hole the longer side's count.
    expect(pg.plan.match[0]).toEqual(
      matchRow(F[0]!.segs, T[0]!.segs, false, 128)
    );
    expect(pg.plan.match[1]).toHaveLength(
      Math.max(F[1]!.segs.length, T[1]!.segs.length)
    );
    expect(replays(a, b, pg)).toBe(true);
    // The hole's row given alone is used as it is.
    const match = [null, pg.plan.match[1]!];
    expect(same(pairOf(a, b, { match }).pg, pg)).toBe(true);
  }
);

describe('direction votes that cancel, and ends that nearly meet', () => {
  test('two overlapping squares of one area, the second the other way round, to two that run alike: the first is matched, the second aligned', () => {
    // One unit on each side, whose two pairs vote against each other.
    const a = 'M0 0 H100 V100 H0 Z M50 50 V150 H150 V50 Z';
    const b = 'M0 0 H100 V100 H0 Z M50 50 H150 V150 H50 Z';
    const { pg, checked } = pairOf(a, b);
    expect(pg.plan.reverse).toEqual({
      from: [false, false],
      to: [false, false],
    });
    const [F, T] = [checked.F, checked.T];
    expect(pg.plan.match[0]).toEqual(
      matchRow(F[0]!.segs, T[0]!.segs, false, 128)
    );
    expect(pg.plan.match[1]).toHaveLength(4);
    expect(written(pg)).toBe(8);
    expect(replays(a, b, pg)).toBe(true);
  });

  test('ends 1e-14 apart: taken as closed and matched, with the gap as drawn', () => {
    const near = 'M0 0 H100 V100 H0 L1e-14 0 Z';
    const { pg, checked } = pairOf(near, SH['star']!);
    const f = checked.F[0]!;
    expect(f.closed).toBe(true);
    const { segs, z } = pg.pairs[0]!.f;
    const gap = segs.at(-1)!.at(-2)! - segs[0]![0]!;
    expect(gap).toBe(f.segs.at(-1)!.at(-2)! - f.segs[0]![0]!);
    expect(gap).toBe(1e-14);
    expect(z).toBe(true);
    expect(fit(endsOf(pg.pairs[0]!)).spin).toBeLessThan(0.1);
    expect(replays(near, SH['star']!, pg)).toBe(true);
  });

  test.each([-0.4, 1.3, 2.5])(
    'past an end, at %f: finite, and still closed on its first point',
    (p) => {
      for (const [a, b] of pairs.slice(0, 60)) {
        const v = heldAt(pairOf(SH[a]!, SH[b]!).pg, p);
        for (const { segs, closed } of v.subpaths) {
          expect(closed).toBe(true);
          expect(segs.flat().every(Number.isFinite)).toBe(true);
          expect(segs.at(-1)!.slice(-2)).toEqual(segs[0]!.slice(0, 2));
        }
        // It is an end of the next morph like any other.
        const { pg } = pairOf(v, SH['square']!);
        expect(numbers(pg).every(Number.isFinite)).toBe(true);
      }
    }
  );
});
