import { expect, test } from 'vitest';
import { createProgram, fromTo } from '../src/index.ts';
import { morphInternals } from '../src/morph.ts';
import { morph } from '../src/path.ts';
import { cpuMs } from './support/cpu-clock.ts';
import { checkOf, frameAt, pairOf } from './support/morph-helpers.ts';

// The cost at the cap (§5.12): the design's named cases check,
// pair and write a frame inside a bound that is generous for a shared
// machine (the design measured 4 to 27 ms a pairing). A bound, not a timing
// assertion: it fails on an algorithm gone quadratic in the wrong place, not
// on a busy neighbour. Run alone, under a small heap.

const ring = (n: number, cx = 500, cy = 500, r = 400, lobes = 3, ph = 0) => {
  let s = '';
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n + ph;
    const rr = r * (1 + 0.2 * Math.cos(lobes * a));
    s += `${i ? 'L' : 'M'}${(cx + rr * Math.cos(a)).toFixed(3)} ${(cy + rr * Math.sin(a)).toFixed(3)}`;
  }
  return s + 'Z';
};
const eight = (n: number) => {
  let s = '';
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    s += `${i ? 'L' : 'M'}${(500 + 400 * Math.sin(a)).toFixed(3)} ${(500 + 200 * Math.sin(2 * a)).toFixed(3)}`;
  }
  return s + 'Z';
};
const open = (n: number) => ring(n).slice(0, -1);
const zig = (n: number, s: number) =>
  'M0 0' +
  Array.from({ length: n }, () => `C${s} ${s} ${-s} ${-s} 0 0`).join('');
const polygon = (n: number) =>
  'M0 0' +
  Array.from({ length: n }, (_, i) => `L${(i % 2) * 100} ${i}`).join('');
const square = 'M0 0 L100 0 L100 100 L0 100 Z';
let lines = 'M0 0';
for (let i = 1; i <= 1000; i++) lines += `L${i} ${i % 2}`;

const CASES: Record<string, [string, string]> = {
  'two rings of 1,000, by the vote': [
    ring(1000),
    ring(1000, 480, 520, 300, 5, 0.4),
  ],
  'a ring of 1,000 to a figure eight of 1,000, least squares': [
    ring(1000),
    eight(1000),
  ],
  'a square to a ring of 1,000': ['M100 100 H900 V900 H100 Z', ring(1000)],
  'a circle of four arcs to a ring of 1,000': [
    'M100 500 A400 400 0 0 1 500 100 A400 400 0 0 1 900 500 A400 400 0 0 1 500 900 A400 400 0 0 1 100 500 Z',
    ring(1000),
  ],
  "a square to an open path of 1,000, mixed (Sol's)": [square, polygon(1000)],
  'an open path of 999 to a ring of 999, mixed': [open(1000), ring(999)],
  "one curved cubic to 1,000 lines (Astra's)": [
    'M0 0 C0 1000 1000 -1000 1000 0',
    lines,
  ],
  'one cusp cubic to an open path of 999': [
    'M0 0 C100 100 0 100 100 0',
    open(1000),
  ],
  'one smooth cubic to an open path of 999': [
    'M0 0 C30 100 70 100 100 0',
    open(1000),
  ],
  "500 doubling-back cubics to 1,000 lines (Sol's)": [
    zig(500, 100),
    polygon(1000),
  ],
  'fifty subpaths of 20 to fifty of 16': [
    Array.from({ length: 50 }, (_, i) =>
      ring(20, (i % 10) * 100 + 50, Math.floor(i / 10) * 100 + 50, 30)
    ).join(''),
    Array.from({ length: 50 }, (_, i) =>
      ring(16, (i % 10) * 100 + 55, Math.floor(i / 10) * 100 + 45, 25, 4)
    ).join(''),
  ],
};

/** Per case, the slowest an operation may be here: some 40 times the design's figure. */
const BOUND_MS = 1000;

test.each(Object.keys(CASES))(
  '%s: check, pairing and a frame within the bound',
  (name) => {
    const [a, b] = CASES[name]!;
    let t = performance.now();
    checkOf(a, b);
    const check = performance.now() - t;
    t = performance.now();
    const { pg } = pairOf(a, b);
    const pairing = performance.now() - t;
    t = performance.now();
    const frame = frameAt(pg, 0.5);
    const write = performance.now() - t;
    const written = pg.pairs.reduce((n, p) => n + p.f.segs.length, 0);
    expect(written).toBeLessThanOrEqual(1000);
    expect(frame).not.toMatch(/NaN|Infinity/);
    expect(check).toBeLessThan(BOUND_MS);
    expect(pairing).toBeLessThan(BOUND_MS);
    expect(write).toBeLessThan(BOUND_MS);
    console.log(
      `${name}: check ${check.toFixed(1)} ms, pairing ${pairing.toFixed(1)} ms, frame ${write.toFixed(1)} ms`
    );
  }
);

// The estimate that decides whether a pairing fits an idle period. Its
// constants cover the cases here on the machine they were set on, where the
// largest took 0.78 of its estimate. A few curves whose handles are long and
// opposed, cut into hundreds of pieces, take two to three times theirs, as
// they did before pairs were matched: finding a place by length along such a
// curve costs about 0.1 ms.
const back = (n: number, h: number, r: number, o = 0) =>
  'M' +
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    const [x, y] = [Math.cos(a), Math.sin(a)];
    const c = i ? `C${x * h + o} ${y * h} ${-x * h} ${-y * h + o} ` : '';
    return `${c}${x * r} ${y * r}`;
  }).join('') +
  'Z';
const saw = (n: number, ph = 0) =>
  'M' +
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n + ph;
    const r = i % 2 ? 400 : 330;
    return `${(500 + r * Math.cos(a)).toFixed(3)} ${(500 + r * Math.sin(a)).toFixed(3)}`;
  }).join('L') +
  'Z';
const petals = (k: number, ph: number) => (x: number, y: number) => {
  const w = (2 * Math.PI) / k;
  const at = (a: number, r: number) =>
    `${(x + 9 + r * Math.cos(a)).toFixed(3)} ${(y + 9 + r * Math.sin(a)).toFixed(3)}`;
  return (
    `M${at(ph, 6)}` +
    Array.from({ length: k }, (_, i) => {
      const a = w * i + ph;
      return `C${at(a + w * 0.2, 11)} ${at(a + w * 0.8, 9)} ${at(a + w, 6)}`;
    }).join('') +
    'Z'
  );
};
const grid = (n: number, s: (x: number, y: number) => string) =>
  Array.from({ length: n }, (_, i) =>
    s((i % 25) * 20, Math.floor(i / 25) * 20)
  ).join('');

const MATCHED: Record<string, [string, string]> = {
  'a square to a ring of 996': [square, ring(996)],
  'two rings of 500': [ring(500), ring(500, 480, 480, 300, 5, 0.4)],
  'two saws of 500, corners at every joint': [saw(500), saw(500, 0.4)],
  '500 opposed handles to 500': [back(500, 100, 40), back(500, 110, 35, 20)],
  '500 long opposed handles to 500': [
    back(500, 1000, 1),
    back(500, 1050, 1, 0.1),
  ],
  '992 zero lines at one joint to a square': [
    `M0 0${'h0'.repeat(992)}h100v100h-100Z`,
    square,
  ],
  '16 pairs of 30 and 32 curves': [
    grid(16, petals(30, 0)),
    grid(16, petals(32, 0.3)),
  ],
  '64 pairs of 7 and 8 curves': [
    grid(64, petals(7, 0)),
    grid(64, petals(8, 0.3)),
  ],
};

test.each(Object.keys(MATCHED))(
  '%s: matched, and near its estimate',
  (name) => {
    const [a, b] = MATCHED[name]!;
    const { checked } = pairOf(a, b);
    expect(checked.samples).toBeGreaterThan(0);
    // Within one idle period of 50 ms, so that idle work can take it.
    expect(checked.ms).toBeLessThan(50);
    let best = Infinity;
    for (let i = 0; i < 8; i++) {
      const t = cpuMs();
      morphInternals.pair(checked);
      best = Math.min(best, cpuMs() - t);
    }
    console.log(
      `${name}: ${best.toFixed(1)} ms, estimated ${checked.ms.toFixed(1)} ms`
    );
    // Not the estimate itself: a busy machine also slows the CPU time.
    expect(best).toBeLessThan(2 * checked.ms);
  }
);

test('twenty targets each pair their own morph at the cap, within the bound', () => {
  const p = createProgram();
  const targets = Array.from({ length: 20 }, () => ({ d: ring(1000) }));
  p.place(
    fromTo(
      targets,
      { d: ring(1000) },
      {
        d: { to: ring(1000, 480, 520, 300, 5, 0.4), morph: morph() },
        duration: 1000,
        ease: 'linear',
      }
    ),
    { at: 0 }
  );
  const t = performance.now();
  p.write(500);
  const ms = performance.now() - t;
  expect(targets.every((o) => o.d.startsWith('M') && !o.d.includes('L'))).toBe(
    true
  );
  expect(ms).toBeLessThan(20 * BOUND_MS);
  console.log(`twenty targets: ${ms.toFixed(1)} ms`);
});
