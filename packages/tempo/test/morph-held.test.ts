import { describe, expect, test, vi } from 'vitest';
import { createProgram, from, to, type Program } from '../src/index.ts';
import { matchRow, type Seg } from '../src/morph-match.ts';
import { morph, type MorphOptions } from '../src/path.ts';
import type { PathValue } from '../src/values.ts';
import { heldAt, pairOf, rng } from './support/morph-helpers.ts';
import {
  captured,
  cutBoth,
  cw,
  D,
  endsOf,
  fit,
  framesApart,
  lerp,
  matched,
  quantile,
  spin,
  type Segs,
} from './support/morph-measures.ts';
import { chains, withExtra } from './support/morph-chains.ts';
import { DEMO, names, pairs, SH } from './support/morph-shapes.ts';

// Thousands of pairs in a test; several times slower on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

// Morphs that start or end at a value captured from another morph (§5.12):
// how they are matched, and how the written path grows with redirects.

const EXACT = 1e-6 * D;
const later = (B: Segs, k: number): Segs => [...B.slice(k), ...B.slice(0, k)];
const written = (r: ReturnType<typeof pairOf>): number =>
  r.pg.pairs.reduce((s, p) => s + p.f.segs.length, 0);

describe('after one interruption at ½', () => {
  test('eight shapes: the second morph does not turn', () => {
    const L = [
      'circle',
      'star',
      'square',
      'drop',
      'rounded',
      'heart',
      'triangle',
      'hexagon',
    ];
    let n = 0;
    let worst = 0;
    let moved = 0;
    for (const a of L)
      for (const b of L)
        for (const c of L) {
          if (a === b || b === c) continue;
          const go = (A: Segs) =>
            matched(lerp(matched(A, cw(b)), 0.5), cw(c), true);
          const z = go(cw(a));
          n++;
          worst = Math.max(worst, spin(z));
          // The first shape drawn from its next joint: the same frames.
          if (n % 4 === 0)
            moved = Math.max(moved, framesApart(z, go(later(cw(a), 1)), 16));
        }
    expect(n).toBe(392);
    expect(worst).toBeLessThanOrEqual(1);
    expect(moved).toBeLessThanOrEqual(EXACT);
  }, 60_000);

  const TWELVE = [
    'circle',
    'star',
    'square',
    'drop',
    'heart',
    'rounded',
    'plus',
    'notch',
    'moon',
    'arrow',
    'hexagon',
    'ell',
  ];

  test('4,488 chains: the spin, and a captured `to` is the captured `from` backwards', () => {
    const spins: number[] = [];
    let apart = 0;
    for (const a of TWELVE)
      for (const b of TWELVE) {
        if (a === b) continue;
        const v = lerp(matched(cw(a), cw(b)), 0.5);
        for (const c of names) {
          if (c === b) continue;
          const C = cw(c);
          const x = matchRow(v, C, true, 128)!;
          const y = matchRow(C, v, true, 128)!;
          const f = cutBoth(v, C, x);
          const g = cutBoth(C, v, y);
          spins.push(spin(f));
          expect(g.f.length).toBe(f.f.length);
          // The same joints in each, whichever comes first.
          const key = (s: readonly number[], t: readonly number[]) => [
            s[0]!,
            s[1]!,
            t[0]!,
            t[1]!,
          ];
          const F = f.f.map((s, i) => key(s, f.t[i]!));
          const G = g.f.map((s, i) => key(g.t[i]!, s));
          for (const p of F)
            apart = Math.max(
              apart,
              Math.min(
                ...G.map((q) => Math.hypot(...p.map((w, i) => w - q[i]!)))
              )
            );
        }
      }
    expect(spins).toHaveLength(4488);
    expect(quantile(spins, 0.99)).toBeLessThanOrEqual(13);
    expect(quantile(spins, 1)).toBeLessThanOrEqual(26);
    expect(apart).toBeLessThanOrEqual(EXACT);
  }, 60_000);

  test('a captured value drawn from another joint: the same frames', () => {
    let worst = 0;
    let n = 0;
    for (const [a, b] of pairs) {
      const A = cw(a);
      const B = cw(b);
      const x = matchRow(A, B, true, 128);
      const y = matchRow(later(A, 1), B, true, 128);
      expect(x === null).toBe(y === null);
      if (!x || !y) continue;
      n++;
      worst = Math.max(
        worst,
        framesApart(cutBoth(A, B, x), cutBoth(later(A, 1), B, y), 16)
      );
    }
    expect(n).toBeGreaterThan(1100);
    expect(worst).toBeLessThanOrEqual(EXACT);
  }, 60_000);
});

describe('the written path does not grow without end', () => {
  test.each([
    [['circle', 'star', 'square'], 14],
    [['star', 'square', 'circle', 'drop'], 14],
    [['circle', 'square', 'rounded'], 16],
  ])('24 interruptions through %s: at most %i segments', (L, most) => {
    let v: Segs = cw(L[0]!);
    for (let i = 1; i <= 24; i++) {
      const z = matched(v, cw(L[i % L.length]!), i > 1);
      expect(z.f.length).toBeLessThanOrEqual(most);
      v = lerp(z, 0.5);
    }
  });

  test.each([
    ['four shapes', ['circle', 'star', 'square', 'drop']],
    ['every shape', names],
  ])('1,000 interruptions at random, %s: at most 64 segments', (_, L) => {
    const R = rng(7);
    let most = 0;
    let v: PathValue | string = SH['circle']!;
    for (let i = 0; i < 1000; i++) {
      const r = pairOf(v, SH[L[Math.floor(R() * L.length)]!]!);
      most = Math.max(most, written(r));
      v = heldAt(r.pg, 0.05 + 0.9 * R());
    }
    expect(most).toBeLessThanOrEqual(64);
  });
});

describe('captures past an end', () => {
  /** What each morph of a chain writes, and how the last fails. */
  function run(first: string, steps: readonly (readonly [string, number])[]) {
    let v: PathValue | string = first;
    const counts: number[] = [];
    for (const [target, at] of steps) {
      let r: ReturnType<typeof pairOf>;
      try {
        r = pairOf(v, target);
      } catch (e) {
        const { limit, message } = e as Error & { limit?: string };
        return { counts, limit, message };
      }
      counts.push(written(r));
      v = heldAt(r.pg, at);
    }
    return { counts, limit: undefined, message: 'none failed' };
  }

  test.each(chains)(
    '$name: written up to 2,000 segments, then refused',
    (c) => {
      const want = `the written path would have ${c.refused} segments, over the cap of 2,000`;
      const plain = run(c.first, c.steps);
      expect(plain.counts).toEqual(c.written);
      expect(plain.limit).toBe('written');
      expect(plain.message).toContain(want);
      // One more capture inside the last morph does not help.
      const more = run(c.first, withExtra(c));
      expect(more.counts).toEqual([...c.written, c.extra]);
      expect(more.message).toContain(want);
    }
  );

  test('redirects as `to` and as `from` in turn: over 1,000 segments, and under it again after a capture past an end', () => {
    const box = (x: number, s: number, c: number) =>
      `M${x} 30${'h0.1'.repeat(c - 4)}H${x + s}v${s}h${-s}Z`;
    const path = (...l: [side: number, count: number][]) =>
      l.map(([s, c], i) => box(i * 300, s, c)).join('');
    // The captured value is the end not named; the progress runs to `to`.
    const steps: [end: 'to' | 'from', d: string, p: number][] = [
      ['to', path([141, 4], [140, 4], [139, 900]), 0.5],
      ['from', path([140, 300], [141, 300], [139, 300]), 0.3],
      ['to', path([139, 490], [140, 4], [141, 490]), 0.6],
      // Two captured contours have no partner here, and are gone past the end.
      ['from', path([140, 4]), -0.05],
      ['to', path([139, 4], [141, 4], [140, 4]), 0.5],
      ['from', path([139, 300], [140, 300], [141, 300]), 0.4],
      ['to', path([140, 4]), 1.05],
      ['from', path([139, 4], [141, 4], [140, 4]), 0.5],
    ];
    for (const swap of [false, true]) {
      let v: PathValue | string = path([140, 4], [141, 4], [139, 4]);
      const counts: number[] = [];
      for (const [end, d, p] of steps) {
        const forward = (end === 'to') !== swap;
        const r: ReturnType<typeof pairOf> = forward
          ? pairOf(v, d)
          : pairOf(d, v);
        counts.push(written(r));
        v = heldAt(r.pg, swap ? 1 - p : p);
      }
      expect(counts).toEqual([908, 1500, 1690, 1690, 908, 1500, 1500, 908]);
    }
  });

  test('60 random chains captured inside every morph, the value at either end: none is refused', () => {
    const R = rng(23);
    const box = (x: number, s: number, c: number) =>
      `M${x} 30${'h0.1'.repeat(c - 4)}H${x + s}v${s}h${-s}Z`;
    let most = 0;
    for (let i = 0; i < 60; i++) {
      // The long contour moves among ones of nearly equal areas; each target
      // keeps the counts of its ranks within 1,000 together with today's.
      const k = 3 + Math.floor(R() * 3);
      const long = Math.floor(R() * k);
      const c = Array.from({ length: k }, (_, j) => (j === long ? 900 : 4));
      const target = () =>
        c.map((n, j) => box(j * 300, 134 + 12 * R(), n)).join('');
      const first = target();
      let v = heldAt(pairOf(first, first).pg, 0.5);
      for (let j = 0; j < 8; j++) {
        const t = target();
        const r: ReturnType<typeof pairOf> =
          R() < 0.5 ? pairOf(t, v) : pairOf(v, t);
        most = Math.max(most, written(r));
        v = heldAt(r.pg, 0.02 + 0.96 * R());
      }
    }
    // By area these would write 1,800; the pairing by segment count keeps them low.
    expect(most).toBeLessThanOrEqual(1000);
  }, 60_000);
});

describe('pins on a captured value', () => {
  const play = [
    [
      [0, 0],
      [1, 1],
      [2, 2],
    ],
  ] as const;

  test('a row for play to triangle, from 34 interrupted starts: used where it fits, else dropped with its reason', () => {
    let used = 0;
    let worst = 0;
    const reasons = new Set<string>();
    for (const a of names) {
      if (a === 'play') continue;
      const v = heldAt(pairOf(SH[a]!, SH['play']!).pg, 0.5);
      const r = pairOf(v, SH['triangle']!, { match: play });
      if (r.dropped === null) used++;
      else {
        reasons.add(r.dropped.replace(/\d+/g, 'N'));
        expect(r.pg).toEqual(pairOf(v, SH['triangle']!).pg);
      }
      worst = Math.max(worst, spin(endsOf(r.pg.pairs[0]!)));
    }
    expect(used).toBe(1);
    expect([...reasons]).toEqual(['match[N]: no entry for joint N of from']);
    expect(worst).toBeLessThanOrEqual(14.95);
  });

  test('a stale segments, closed or reverse beside a row that fits: every pin drops, with the reason', () => {
    const half = heldAt(pairOf(SH['circle']!, SH['square']!).pg, 0.5);
    const n = half.subpaths[0]!.segs.length;
    const rows = {
      authored: [
        [
          [0, 0],
          [1, 1],
          [2, 2],
          [3, 3],
        ],
      ],
      held: [Array.from({ length: n }, (_, i): [number, number] => [i, i / 2])],
    } as const;
    const frame = 'M10 10 H190 V190 H10 Z M50 50 V150 H150 V50 Z';
    const own = [0, 1].map(() =>
      [0, 1, 2, 3].map((i): [number, number] => [i, i])
    );
    const cases: [string | PathValue, string, MorphOptions, RegExp][] = (
      [
        [SH['circle']!, 4, rows.authored],
        [half, n, rows.held],
      ] as const
    ).flatMap(([a, c, match]) => [
      [
        a,
        SH['square']!,
        { match, order: [0], segments: { from: [c - 1], to: [4] } },
        /segment counts differ/,
      ],
      [
        a,
        SH['square']!,
        { match, closed: { from: [false], to: [true] } },
        /closure differs/,
      ],
    ]);
    for (const a of [frame, heldAt(pairOf(frame, frame).pg, 0.5)])
      cases.push([
        a,
        frame,
        {
          order: [0, 1],
          match: own,
          reverse: { from: [true, false], to: [false, false] },
        },
        /reverse/,
      ]);
    for (const [a, b, o, why] of cases) {
      // Alone the row fits.
      const alone = pairOf(a, b, { match: o.match! });
      expect(alone.dropped).toBe(null);
      expect(alone.pg.plan.match).toEqual(o.match);
      const r = pairOf(a, b, o);
      expect(r.dropped).toMatch(why);
      expect(r.pg).toEqual(pairOf(a, b).pg);
    }
  });

  test('a row that does not fit beside a bad host: on authored ends its error, on a captured one the drop', () => {
    const o: MorphOptions = {
      order: [0],
      match: [[[0, 0]]],
      host: { from: [0], to: [null] },
    };
    const why = /^match\[0\]: no entry for joint 1 of from/;
    expect(() => pairOf(SH['circle']!, SH['square']!, o)).toThrow(why);
    const half = heldAt(pairOf(SH['circle']!, SH['square']!).pg, 0.5);
    expect(pairOf(half, SH['square']!, o).dropped).toMatch(why);
    expect(() =>
      pairOf(half, SH['square']!, { order: [0], host: o.host! })
    ).toThrow(/host/);
  });

  test('pins that would write over 2,000 drop first; only the check that then fails is reported', () => {
    // 1,500 captured segments in one subpath and 4 in another. By area they
    // meet 4 and 600; the order pin sends 1,500 to 4 and 4 to 600 either way.
    const gon = (n: number, x: number, r: number): Seg[] =>
      Array.from({ length: n }, (_, i) => {
        const p = (k: number) => {
          const a = (2 * Math.PI * (k % n)) / n;
          return [x + r * Math.cos(a), r * Math.sin(a)] as const;
        };
        const [a, b] = [p(i), p(i + 1)];
        return [...a, ...a, ...b, ...b];
      });
    const d = (l: Seg[]) =>
      `M${l[0]!.slice(0, 2).join(' ')}` +
      l
        .slice(1)
        .map((s) => `L${s.slice(0, 2).join(' ')}`)
        .join('') +
      'Z';
    const v = captured(gon(1500, 0, 50), gon(4, 300, 100));
    const to = d(gon(4, 0, 50)) + d(gon(900, 300, 100));
    const o: MorphOptions = { order: [1, 0] };
    // 1,500 to 900 and 4 to 4: within the limit, so the pin stays.
    expect(written(pairOf(v, to, o))).toBe(1504);
    // 1,500 to 4 and 4 to 900: over it, so the pin goes, and the pairs by
    // segment count are the ones above.
    const r = pairOf(v, to, { order: [0, 1] });
    expect(r.dropped).toMatch(
      /^the pins would write 2,?400 segments, and pairing by segment count 1,?504/
    );
    expect(r.pg.plan.order).toEqual([1, 0]);
    // Over it also without: the failed check says so, and nothing of the pins.
    const more = to + d(gon(90, 900, 20));
    const w = captured(gon(1950, 0, 50), gon(4, 300, 100));
    const e = (() => {
      try {
        pairOf(w, more, { order: [0, 1] });
        return null;
      } catch (e) {
        return e as Error & { limit?: string };
      }
    })();
    expect(e!.limit).toBe('written');
    expect(e!.message).toContain('would have 2044 segments');
    expect(e!.message).not.toContain('pins');
  });

  test.each(['to', 'from'] as const)(
    'pins on a redirect as %s() that is over 2,000 also without them: one warning, of the check',
    (kind) => {
      const lines = (...counts: number[]) =>
        counts.map((n, i) => `M0 ${i}${'h1'.repeat(n)}`).join('');
      const warnings: string[] = [];
      const p: Program = createProgram({ onWarning: (m) => warnings.push(m) });
      const t = { d: lines(1000) };
      const timing = { duration: 1000, ease: 'linear' } as const;
      [lines(1000), lines(500, 500), lines(333, 333, 333)].forEach((d, i) =>
        p.place(to(t, { d: { to: d, morph: morph() }, ...timing }), {
          at: 500 * i,
        })
      );
      const last = lines(250, 250, 250, 250);
      // Nothing has a partner, so the pins alone would write more still.
      const m = morph({ order: Array(kind === 'to' ? 3 : 4).fill(null) });
      p.place(
        kind === 'to'
          ? to(t, { d: { to: last, morph: m }, ...timing })
          : from(t, { d: { from: last, morph: m }, ...timing }),
        { at: 1500 }
      );
      for (const ms of [0, 499, 500, 1000]) {
        p.write(1500 + ms);
        expect(t.d === last).toBe((kind === 'to') === ms >= 500);
      }
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(
        'the written path would have 2083 segments, over the cap of 2,000), so the track is discrete'
      );
      expect(warnings[0]).not.toContain('pins');
    }
  );
});

describe('a morph interrupted and sent back', () => {
  const cases = [
    ...DEMO,
    ['heart', 'circle'],
    ['rounded', 'circle'],
    ['plus', 'notch'],
  ].flatMap(([a, b]) => [0.3, 0.7].map((p) => [a!, b!, p] as const));
  test.each(cases)(
    '%s to %s, at %f: no turn, and little more travel than its reverse',
    (a, b, p) => {
      const A = cw(a);
      const go = matched(A, cw(b));
      const v = lerp(go, p);
      const back = fit(matched(v, A, true));
      const reverse = fit({ f: v, t: go.f }).travel;
      expect(back.spin).toBeCloseTo(0, 1);
      // The heart's way back is the longest: 1.25 times its reverse at 0.3.
      const most = a === 'heart' ? 1.3 : 1.06;
      expect(back.travel).toBeLessThan(most * reverse);
    }
  );
});
