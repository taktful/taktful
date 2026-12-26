import { checkOf } from './morph-helpers.ts';
import { splitAt, type Seg } from '../../src/morph-match.ts';
import { SH } from './morph-shapes.ts';

/**
 * Redirect chains whose captures past an end grow the written path until it is
 * over 2,000 segments, the limit of a morph that starts from a capture (§5.12).
 * Each is a first shape and the targets after it, with the eased progress at
 * which each morph is captured.
 */
export type Step = readonly [target: string, capturedAt: number];
export interface Chain {
  readonly name: string;
  readonly first: string;
  readonly steps: readonly Step[];
  /** What each morph writes, and what the refused one would. */
  readonly written: readonly number[];
  readonly refused: number;
  /** The same with one more capture at ½ before the last redirect. */
  readonly extra: number;
}

const reps = (k: number, v: number) => Array(k).fill(v) as number[];
const disc = (x: number, y: number, r: number) =>
  `M${x} ${y}a${r} ${r} 0 0 1 ${r} ${-r}a${r} ${r} 0 0 1 ${r} ${r}a${r} ${r} 0 0 1 ${-r} ${r}a${r} ${r} 0 0 1 ${-r} ${-r}Z`;
const C: [string, string, Step[]][] = [];

{
  // four circles; squares whose long contours have small areas
  const box = (x: number, s: number, c: number) =>
      `M${x} 30${`h${s / (c - 3)}`.repeat(c - 3)}v${s}h${-s}Z`,
    small = (l: number[]) =>
      l.map((c, i) => box(i * 400, 300 - i * 3, c)).join(''),
    big = (l: number[]) => l.map((c, i) => box(i * 400, 60 - i, c)).join('');
  const s: Step[] = [[big([968]) + small(reps(4, 4)), 0.5]];
  for (let m = 2; m <= 4; m++)
    s.push(
      [small([9, 4, 4, 4]), 1.05],
      [big(reps(m, Math.floor(944 / m))) + small(reps(4, 4)), 0.5]
    );
  C.push([
    'four circles, long contours of small areas',
    [0, 1, 2, 3].map((i) => disc(i * 400, 130, 150 - i)).join(''),
    s,
  ]);
}
{
  // long open contours, which rank last by area
  const gon = (n: number, x: number, r: number) =>
      'M' +
      Array.from({ length: n }, (_, i) => {
        const a = (2 * Math.PI * i) / n + (n === 4 ? Math.PI / 4 : 0);
        return `${(x + r * Math.cos(a)).toFixed(3)} ${(100 + r * Math.sin(a)).toFixed(3)}`;
      }).join('L') +
      'Z',
    open = (l: number[]) =>
      l.map((n, k) => `M0 ${400 + 20 * k}` + 'h0.1'.repeat(n)).join(''),
    small = (g: number) =>
      gon(g, 100, 90) + gon(4, 400, 80) + gon(4, 700, 70) + gon(4, 1000, 60);
  C.push([
    'four circles, long open contours',
    [
      [100, 90],
      [400, 80],
      [700, 70],
      [1000, 60],
    ]
      .map(([x, r]) => disc(x! - r!, 100, r!))
      .join(''),
    [
      [small(4), 0.5],
      [small(4) + open([979]), 0.5],
      [small(9), 1.05],
      [small(9) + open([489, 489]), 0.5],
      [small(10), 1.05],
      [small(10) + open([326, 326, 325]), 0.5],
      [small(11), 1.05],
      [small(11) + open(reps(4, 244)), 0.5],
    ],
  ]);
}
{
  // three circles and five squares; targets of eight closed contours
  const box = (i: number, s: number, n: number) =>
      `M${300 * i} 30${'h0.01'.repeat(n - 4)}h${s - (n - 4) * 0.01}v${s}h${-s}Z`,
    eight = (f: (i: number) => string) =>
      Array.from({ length: 8 }, (_, i) => f(i)).join(''),
    goal = (c: number[]) =>
      eight((i) => box(i, i < 4 ? 100 + i : 140 + i, c[i] ?? 4)),
    drop = [0, 1, 2, 3].map((i) => box(i, 140 + i, 5)).join('');
  const s: Step[] = [
    [eight((i) => box(i, 140, 4)), 0.5],
    [goal([968]), 0.9999],
    [drop, 1.01],
  ];
  for (const c of [[480, 480], [320, 320, 320], reps(4, 240)])
    s.push([goal(c), 0.9999], [drop, 1.01]);
  s.pop();
  C.push([
    'eight closed contours, three subpaths added at a time',
    eight((i) =>
      i < 3
        ? `M${300 * i + 70} 20a80 80 0 0 1 0 160a80 80 0 0 1 0 -160Z`
        : box(i, 138, 4)
    ),
    s,
  ]);
}
{
  // one capture past the end is enough
  const box = (i: number, w: number, n = 4) =>
      `M${300 * i} 30${'h0.05'.repeat(n - 4)}H${300 * i + w}v${w}h-${w}Z`,
    path = (...l: number[][]) => l.map(([w, n], i) => box(i, w!, n)).join('');
  C.push([
    'one capture past the end',
    [0, 1, 2]
      .map((i) => `M${i * 300 + 70} 20a80 80 0 0 1 0 160a80 80 0 0 1 0 -160Z`)
      .join('') + box(3, 138),
    [
      [path([140], [140], [140], [138]), 0.5],
      [path([141, 450], [140], [140], [140]), 0.02],
      [path([142, 450], [140], [140], [140]), 0.02],
      [path([110, 980], [100], [100], [100]), 0.22],
      [path([150, 5], [160, 9]), 1.01],
      [path(...Array.from({ length: 5 }, () => [140, 200])), 0.5],
    ],
  ]);
}

const WRITTEN: readonly [readonly number[], number, number][] = [
  [[1000, 1000, 1464, 1464, 1774, 1774], 2006, 1762],
  [[32, 1007, 1007, 1493, 1493, 1815, 1815], 2060, 1803],
  [[44, 1004, 1005, 1477, 1477, 1789, 1789], 2024, 1773],
  [[28, 470, 912, 1442, 1442], 2030, 1430],
];

export const chains: readonly Chain[] = C.map(([name, first, steps], i) => {
  const [written, refused, extra] = WRITTEN[i]!;
  return { name, first, steps, written, refused, extra };
});

/** The chain with one more capture at ½ before its last redirect. */
export const withExtra = (c: Chain): readonly Step[] => [
  ...c.steps.slice(0, -1),
  [c.steps.at(-2)![0], 0.5],
  c.steps.at(-1)!,
];

/**
 * Three contours of nearly equal areas. In each target after the first, one
 * has 992 segments: the smallest, the smallest again but at another captured
 * partner, then the largest. By area the captured values would add them up,
 * to 1,992 segments at the third morph and 2,976 at the fourth.
 */
export const movingContour: Pick<Chain, 'first' | 'steps'> = (() => {
  const square = (area: number, x: number) => {
    const s = Math.sqrt(area);
    return `M${x} 0L${x + s} 0L${x + s} ${s}L${x} ${s}Z`;
  };
  const forms: Readonly<Record<string, string>> = {
    ...SH,
    dart: 'M0 0L200 80L0 160L50 80Z',
    spear: 'M0 0L200 0L10 10L0 200Z',
    slim: 'M0 0L1000 0L1000 5L0 5Z',
  };
  /** A form of four curves, scaled to an area; `cut` in 992. */
  const form = (name: string, area: number, x: number, cut = false) => {
    const o = checkOf(forms[name]!, SH['square']!).F[0]!;
    const k = Math.sqrt(area / Math.abs(o.area));
    const segs = o.segs
      .map((s): Seg => s.map((v, i) => (v - 100) * k + (i % 2 ? 0 : x)))
      .flatMap((s) => {
        const out: Seg[] = [];
        for (let left = cut ? 248 : 1; left > 1; left--) {
          const [a, b] = splitAt(s, 1 / left);
          out.push(a);
          s = b;
        }
        return [...out, s];
      });
    return (
      `M${segs[0]!.slice(0, 2).join(' ')}` +
      segs.map((s) => `C${s.slice(2).join(' ')}`).join('') +
      'Z'
    );
  };
  const rest = square(18000, 300) + square(18500, 600);
  return {
    first: SH['circle']! + rest,
    steps: [
      [SH['square']! + rest, 0.5],
      [
        form('ellipse', 19381.4, 0) +
          form('square', 19455.8, 300) +
          form('dart', 18315.1, 600, true),
        0.0964,
      ],
      [
        form('diamond', 19417.7, 0) +
          form('ellipse', 18403.7, 300, true) +
          form('heart', 19417.3, 600),
        0.9,
      ],
      [
        form('circle', 19442.6, 0, true) +
          form('spear', 19416.5, 300) +
          form('slim', 18327.4, 600),
        0.5,
      ],
    ],
  };
})();
