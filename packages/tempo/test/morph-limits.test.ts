import { describe, expect, test } from 'vitest';
import {
  createProgram,
  delay,
  from,
  set,
  to,
  type Program,
} from '../src/index.ts';
import { morphKey, type MorphSpec } from '../src/model.ts';
import { morph } from '../src/path.ts';
import type { HeldSubpath, PathValue, Value } from '../src/values.ts';

/**
 * The segment caps (§5.12), an authored end's 1,000 and a captured morph's
 * 2,000, and what a redirect does where the written path is over them: the
 * track is discrete with a warning, and everything else that fails throws.
 */

const LIN = { duration: 1000, ease: 'linear' } as const;
const SQUARE = 'M0 0H100V100H0Z';
const TRIANGLE = 'M50 0L100 100H0Z';

/** A closed ring of `n` lines around (500, 500). */
function ring(n: number, r: number): string {
  const at = (k: number) => {
    const a = (2 * Math.PI * k) / n;
    return `${(500 + r * Math.cos(a)).toFixed(3)} ${(500 + r * Math.sin(a)).toFixed(3)}`;
  };
  return `M${at(0)}${Array.from({ length: n - 1 }, (_, k) => `L${at(k + 1)}`).join('')}Z`;
}
const rings = (count: number, n: number): string =>
  Array.from({ length: count }, (_, i) => ring(n, 400 / 2 ** i)).join('');

/** An open run of `n` unit lines. */
const run = (n: number): string => 'M0 0' + 'h1'.repeat(n);

/** A held value: open runs of the counts given. */
const held = (...counts: number[]): PathValue => ({
  type: 'path',
  subpaths: counts.map((n, y): HeldSubpath => ({
    closed: false,
    z: false,
    segs: Array.from({ length: n }, (_, x) => {
      const q = x / 4;
      const r = (x + 1) / 4;
      return [q, y, q, y, r, y, r, y];
    }),
  })),
  css: null,
});
const text = (s: string): Value => ({ type: 'discrete', v: s, text: s });

function fresh(d: string) {
  const list: string[] = [];
  const t = { d, x: 0, y: 0 };
  const p = createProgram({ onWarning: (m) => list.push(m) });
  return { t, p, list };
}

/**
 * One ring of 1,000 lines redirected to two of 500, then three of 333: the
 * path on screen writes the longest contour of each rank, 1,833 in all, and
 * a redirect to four of 250 at 1,500 ms would write 2,083.
 */
function chain() {
  const c = fresh(ring(1000, 300));
  c.p.place(to(c.t, { d: { to: ring(1000, 400), morph: morph() }, ...LIN }), {
    at: 0,
  });
  [rings(2, 500), rings(3, 333)].forEach((d, i) =>
    c.p.place(to(c.t, { d: { to: d, morph: morph() }, ...LIN }), {
      at: 500 * (i + 1),
    })
  );
  c.p.write(1499);
  expect(c.list).toEqual([]);
  return { ...c, at: 1500, last: rings(4, 250) };
}
const segments = (d: string) => (d.match(/[LlCcHhVv]/g) ?? []).length;

describe('a failed check says which cap was passed', () => {
  const spec = (morph() as unknown as { [morphKey]: MorphSpec })[morphKey];
  const limit = (a: Value, b: Value) => {
    const c = spec.bind('data').check(a, b);
    return c.ok ? 'fits' : [c.limit, c.why];
  };

  test('an authored end over 1,000', () => {
    expect(limit(text(run(1000)), text(run(1000)))).toBe('fits');
    expect(limit(text(run(1001)), text(SQUARE))).toEqual([
      'from',
      'from has 1001 segments, over the cap of 1,000',
    ]);
    expect(limit(text(SQUARE), text(run(1001)))).toEqual([
      'to',
      'to has 1001 segments, over the cap of 1,000',
    ]);
    // Also beside a captured morph's value.
    expect(limit(held(4), text(run(1001)))).toEqual([
      'to',
      'to has 1001 segments, over the cap of 1,000',
    ]);
    expect(limit(text(run(1001)), held(4))).toEqual([
      'from',
      'from has 1001 segments, over the cap of 1,000',
    ]);
  });

  test("a captured morph's value over 2,000, at either end", () => {
    expect(limit(held(2000), text(SQUARE))).toBe('fits');
    expect(limit(text(SQUARE), held(2000))).toBe('fits');
    expect(limit(held(2001), text(SQUARE))).toEqual([
      'from',
      'from has 2001 segments, over the cap of 2,000',
    ]);
    expect(limit(text(SQUARE), held(2001))).toEqual([
      'to',
      'to has 2001 segments, over the cap of 2,000',
    ]);
    // The first end over its cap is named where both are.
    expect(limit(held(2001), text(run(1001)))[0]).toBe('from');
  });

  test('the written path: 1,000 between authored ends, 2,000 from or to a captured one', () => {
    // An open run has no partner to share a contour with but the other
    // end's first, so the second end's counts add up.
    const rows = (...n: number[]) =>
      n.map((k, i) => `M0 ${i}` + 'h1'.repeat(k)).join('');
    expect(limit(text(rows(500)), text(rows(500, 500)))).toBe('fits');
    expect(limit(text(rows(501)), text(rows(500, 500)))).toEqual([
      'written',
      'the written path would have 1001 segments, over the cap of 1,000',
    ]);
    for (const flip of [false, true]) {
      const two = (a: Value, b: Value) => (flip ? limit(b, a) : limit(a, b));
      expect(two(held(1500), text(rows(500, 500)))).toBe('fits');
      expect(two(held(1501), text(rows(500, 500)))).toEqual([
        'written',
        'the written path would have 2001 segments, over the cap of 2,000',
      ]);
    }
  });

  test('no other failed check has a limit', () => {
    const bad: [Value, Value][] = [
      [text('none'), text(SQUARE)],
      [text(SQUARE), text('')],
      [text('M1e200 0H1V1Z'), text(SQUARE)],
      [{ type: 'number', n: 4 } as unknown as Value, text(SQUARE)],
    ];
    for (const [a, b] of bad) {
      const c = spec.bind('data').check(a, b);
      expect(c.ok).toBe(false);
      expect('limit' in c).toBe(false);
    }
  });
});

describe('a redirect whose written path is over the cap', () => {
  test('to(): placed, with one warning, and the other properties animate', () => {
    const { t, p, list, at, last } = chain();
    p.place(to(t, { d: { to: last, morph: morph() }, x: 10, ...LIN }), { at });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatch(
      /the morph's check fails on the captured end \(the written path would have 2083 segments, over the cap of 2,000\), so the track is discrete/
    );
    p.write(at + 1);
    const captured = t.d;
    expect(segments(captured)).toBe(1833);
    p.write(at + 499);
    expect(t.d).toBe(captured);
    expect(t.x).toBeCloseTo(4.99);
    p.write(at + 500);
    expect(t.d).toBe(last);
    p.write(at + 900);
    expect(t.d).toBe(last);
    expect(t.x).toBeCloseTo(9);
    expect(list).toHaveLength(1);
  });

  test('from(): the authored start first, then what was captured', () => {
    const { t, p, list, at, last } = chain();
    p.place(from(t, { d: { from: last, morph: morph() }, x: 10, ...LIN }), {
      at,
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatch(/2083 segments, over the cap of 2,000/);
    p.write(at + 499);
    expect(t.d).toBe(last);
    p.write(at + 500);
    expect(segments(t.d)).toBe(1833);
    expect(t.x).toBeCloseTo(5);
    expect(list).toHaveLength(1);
  });

  test('an ease that swings back over 0.5 switches back and forth, with one warning in all', () => {
    const { t, p, list, at, last } = chain();
    const ease = (x: number) => x + 0.6 * Math.sin(3 * Math.PI * x);
    p.place(to(t, { d: { to: last, morph: morph() }, duration: 1000, ease }), {
      at,
    });
    let turns = 0;
    let before = false;
    for (let ms = 25; ms < 1000; ms += 25) {
      p.write(at + ms);
      const target = t.d === last;
      expect(target, `${ms} ms`).toBe(ease(ms / 1000) >= 0.5);
      if (target !== before) turns++;
      before = target;
    }
    expect(turns).toBe(3);
    expect(list).toHaveLength(1);
  });

  test('a second property that fails still throws, with nothing placed and no warning', () => {
    const { t, p, list, at, last } = chain();
    expect(() =>
      p.place(
        to(t, { d: { to: last, morph: morph() }, x: 'red', ...LIN } as never),
        { at }
      )
    ).toThrow(/x/);
    expect(list).toEqual([]);
    p.write(at + 400);
    expect(segments(t.d)).toBe(1833);
    expect(t.x).toBe(0);
  });

  // At 0 ms of the to() and 1,000 ms of the from() the end shown is itself a
  // captured morph's value, which keeps its cap of 2,000.
  test.each([
    ['to', 0, 1833],
    ['to', 200, 1833],
    ['to', 700, 1000],
    ['from', 200, 1000],
    ['from', 700, 1833],
    ['from', 1000, 1833],
  ] as const)(
    'a redirect over the discrete track of a %s(), %i ms in, captures what it shows',
    (kind, ms, shown) => {
      const { t, p, list, at, last } = chain();
      const d = { morph: morph() };
      p.place(
        kind === 'to'
          ? to(t, { d: { to: last, ...d }, ...LIN })
          : from(t, { d: { from: last, ...d }, ...LIN }),
        { at }
      );
      p.write(at + ms);
      expect(segments(t.d)).toBe(shown === 1000 ? segments(last) : shown);
      p.place(to(t, { d: { to: SQUARE, ...d }, ...LIN }), { at: at + ms });
      p.write(at + ms + 500);
      expect(segments(t.d)).toBe(shown);
      expect(list).toHaveLength(1);
    }
  );

  test('a second redirect: before the switch it starts from the captured morph, after it from the text, whose cap is 1,000', () => {
    const five = rings(5, 200);
    const again = (ms: number) => {
      const { t, p, list, at, last } = chain();
      p.place(to(t, { d: { to: last, morph: morph() }, ...LIN }), { at });
      p.write(at + ms);
      const shown = t.d;
      const place = () =>
        p.place(to(t, { d: { to: five, morph: morph() }, ...LIN }), {
          at: at + ms,
        });
      const show = (after: number) => {
        p.write(at + ms + after);
        return t.d;
      };
      return { place, show, shown, list };
    };

    const early = again(200);
    early.place();
    expect(early.list).toHaveLength(2);
    expect(early.list[1]).toMatch(/2233 segments, over the cap of 2,000/);
    expect(early.show(499)).toBe(early.shown);
    expect(early.show(500)).toBe(five);

    const late = again(700);
    expect(late.place).toThrow(
      /captured start does not morph: the written path would have 1200 segments, over the cap of 1,000/
    );
    expect(late.list).toHaveLength(1);
    // The refused redirect left the track as it was.
    expect(late.show(200)).toBe(late.shown);
  });
});

describe('what still throws', () => {
  const still = () => {};
  const running = (p: Program, t: { d: string }) => {
    p.place(to(t, { d: { to: TRIANGLE, morph: morph() }, ...LIN }), { at: 0 });
  };
  for (const [over, before] of [
    ['a still element', still],
    ['a running morph', running],
  ] as const) {
    test(`an authored end of 1,001 segments over ${over}, as to and as from`, () => {
      const { t, p, list } = fresh(SQUARE);
      before(p, t);
      expect(() =>
        p.place(to(t, { d: { to: run(1001), morph: morph() }, ...LIN }), {
          at: 500,
        })
      ).toThrow(
        /: the to path has 1001 segments, over the 1,000 a morph can take$/
      );
      expect(() =>
        p.place(from(t, { d: { from: run(1001), morph: morph() }, ...LIN }), {
          at: 500,
        })
      ).toThrow(
        /: the from path has 1001 segments, over the 1,000 a morph can take$/
      );
      expect(list).toEqual([]);
    });
  }

  test('a captured string: over 1,000 segments, a written path over 1,000, or no path', () => {
    const place = (d: string, end: string) => {
      const { t, p } = fresh(d);
      p.place(to(t, { d: { to: end, morph: morph() }, ...LIN }), { at: 0 });
    };
    expect(() => place(run(1001), SQUARE)).toThrow(
      /: the captured start has 1001 segments, over the 1,000 a morph can take$/
    );
    const { t, p } = fresh(run(1001));
    expect(() =>
      p.place(from(t, { d: { from: SQUARE, morph: morph() }, ...LIN }), {
        at: 0,
      })
    ).toThrow(
      /: the captured end has 1001 segments, over the 1,000 a morph can take$/
    );
    expect(() => place(run(501), run(500) + 'M0 9' + 'h1'.repeat(500))).toThrow(
      /captured start does not morph: the written path would have 1001 segments, over the cap of 1,000/
    );
    expect(() => place('hello', SQUARE)).toThrow(
      /captured start does not morph/
    );
  });
});

test('a capture that changes after the redirect was placed: the same discrete track, as before', () => {
  const { t, p, list, at, last } = chain();
  const cover = p.place(set(t, { d: SQUARE }), { at });
  p.place(delay(to(t, { d: { to: last, morph: morph() }, ...LIN }), 100), {
    at,
  });
  expect(list).toEqual([]);
  p.release(cover, { at: at + 50 });
  p.write(at + 1000);
  expect(t.d).toBe(last);
  expect(list).toHaveLength(1);
  expect(list[0]).toMatch(/2083 segments, over the cap of 2,000/);
});
