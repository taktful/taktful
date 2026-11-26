import { expect, test } from 'vitest';
import { createProgram, fromTo } from '../src/index.ts';
import { morph } from '../src/path.ts';
import { checkOf, frameAt, pairOf } from './support/morph-helpers.ts';

// The cost at the cap (§5.12, MORPH.md §4.10): §4.10's named cases check,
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
    const written = pg.plan.order.reduce<number>(
      (s, j, i) =>
        s +
        Math.max(
          pg.plan.segments.from[i]!,
          j === null ? 0 : pg.plan.segments.to[j]!
        ),
      0
    );
    expect(written).toBeLessThanOrEqual(1000);
    expect(frame).not.toMatch(/NaN|Infinity/);
    expect(check).toBeLessThan(BOUND_MS);
    expect(pairing).toBeLessThan(BOUND_MS);
    expect(write).toBeLessThan(BOUND_MS);
    console.log(
      `${name}: check ${check.toFixed(1)} ms, pairing ${pairing.toFixed(1)} ms, frame ${write.toFixed(1)} ms`
    );
  },
  20_000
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
}, 60_000);
