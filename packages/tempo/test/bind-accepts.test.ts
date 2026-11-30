import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Animation, Node, TrackNode } from '../src/anim.ts';

// How often a CSS track asks the page whether it takes a value (#1,
// cssAccepts review round 1, Fable). A check whose inputs are the same for
// every target (the property, the written text, the document) runs once per
// bind; a function value, a var(), a captured start and a second document
// are still checked per target. The memo in channels.ts stays; this counts
// the calls bind makes, before the memo.

const calls: [string, string][] = [];
vi.mock('../src/channels.ts', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/channels.ts')>();
  return {
    ...mod,
    cssAccepts: (prop: string, value: string) => {
      calls.push([prop, value]);
      return mod.cssAccepts(prop, value);
    },
  };
});

const {
  Animation: PublicAnimation,
  createProgram,
  from,
  fromTo,
  timeline,
  to,
  TempoError,
} = await import('../src/index.ts');

function els(n: number, style = '', doc: Document = document): HTMLElement[] {
  return Array.from({ length: n }, () => {
    const e = doc.createElement('div');
    e.setAttribute('style', style);
    doc.body.append(e);
    return e;
  });
}

const place = (anim: Animation) => createProgram().place(anim, { at: 0 });

/** The values of the cssAccepts calls a placement makes. */
function counted(fn: () => unknown): string[] {
  calls.length = 0;
  fn();
  return calls.map(([, v]) => v);
}

const times = (c: string[], v: string) => c.filter((x) => x === v).length;

/** Targets whose widths are 0, 2, 4 … px. */
const widths = (n: number) =>
  els(n).map((e, i) => {
    e.style.width = `${2 * i}px`;
    return e;
  });

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

/**
 * A page with Chromium's rules for the properties the key tests use, where
 * the test environment takes more: z-index whole numbers only, width no
 * negative length, color no oklab(), order whole numbers and the two ends
 * 0.5 and 1.5 only.
 */
function chromiumRules(): void {
  vi.stubGlobal('CSS', {
    supports: (p: string, v: string) => {
      if (p === 'z-index') return /^-?\d+$|^auto$|^calc\(/.test(v);
      if (p === 'width') return /^\d*\.?\d+px$|^calc\(|^auto$/.test(v);
      if (p === 'color') return !/^oklab\(/.test(v);
      if (p === 'order') return /^-?\d+$|^0\.5$|^1\.5$/.test(v);
      return true;
    },
  });
}

/** The message of what fn throws, or null. */
function thrown(fn: () => unknown): string | null {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  return null;
}

describe('a check whose answer cannot differ between targets', () => {
  // Per target before the fix: literal ends 4 (the two ends, then two
  // probes between them), a function value 4, a captured start 5 (the
  // written end, then the capture's two probes, twice), a relative end 4,
  // three array keyframes 8, margin '1px 2px' to '3px 4px' 16 (4 longhands).
  test('literal ends: once for 20 targets, not 20 times', () => {
    const one = counted(() =>
      place(fromTo(els(1), { width: '10px' }, { width: '20px' }))
    );
    const twenty = counted(() =>
      place(fromTo(els(20), { width: '10px' }, { width: '20px' }))
    );
    expect(one).toEqual(['10px', '20px', '15px', '13px']);
    // Was 80.
    expect(twenty).toEqual(one);
  });

  test.each([
    ['a relative end', { width: '10px' }, { width: '+=10px' }, 4],
    ['a shorthand', { margin: '1px 2px' }, { margin: '3px 4px' }, 16],
  ] as const)('%s: once for 20 targets', (_, a, b, n) => {
    // Was 80 and 320.
    expect(counted(() => place(fromTo(els(20), a, b))).length).toBe(n);
  });

  test('array keyframes: each segment once for 20 targets', () => {
    const c = counted(() =>
      place(to(els(20), { width: ['10px', '20px', '30px'] }))
    );
    // Was 160: 20px, the first segment's end and the second's start, once.
    expect(c).toEqual(['10px', '20px', '15px', '13px', '30px', '25px', '23px']);
  });

  test("object keyframes: the written ends once, the second segment's capture probes per target", () => {
    const c = counted(() =>
      place(
        fromTo(
          els(20),
          { width: '0px' },
          { keyframes: [{ width: '10px' }, { width: '20px' }], duration: 1 }
        )
      )
    );
    // The written ends and the first segment's probes once (were 20 each);
    // the second segment starts from each target's capture, whose probes
    // stay per target.
    for (const v of ['0px', '10px', '20px', '5px', '3px']) {
      expect(times(c, v)).toBe(1);
    }
    expect(times(c, '15px')).toBeGreaterThanOrEqual(20);
  });

  test('a value map: the unit check once for 20 targets', () => {
    const c = counted(() =>
      place(
        to(els(20), {
          width: {
            from: 0,
            to: 10,
            map: (v: number, i: number) => v + i + 100,
            unit: 'px',
          },
        })
      )
    );
    // Was 20. Each target's mapped ends and the first target's probes stay.
    expect(times(c, '1px')).toBe(1);
    for (let i = 0; i < 20; i++) expect(c).toContain(`${110 + i}px`);
  });
});

describe('checks that must still run per target', () => {
  test('a function value: each target its own, a refusal for one only', () => {
    const c = counted(() =>
      place(
        fromTo(
          els(20),
          { width: '10px' },
          { width: (_t: unknown, i: number) => `${i}px` }
        )
      )
    );
    for (let i = 0; i < 20; i++) expect(c).toContain(`${i}px`);
    let e: unknown;
    try {
      place(
        fromTo(
          els(3),
          { width: '10px' },
          { width: (_t: unknown, i: number) => (i === 2 ? 'wide' : '20px') }
        )
      );
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(TempoError);
    expect((e as Error).message).toMatch(
      /width: unknown property, or the page does not accept "wide"/
    );
  });

  test('a var() that one target resolves to a value the page refuses', () => {
    const [a, b] = els(2);
    a!.style.setProperty('--w', '20px');
    b!.style.setProperty('--w', 'wide');
    expect(() =>
      place(fromTo([a!, b!], { width: '10px' }, { width: 'var(--w)' }))
    ).toThrow(/does not accept "var\(--w\)"/);
  });

  test('a function that gives var(--w) for every target, one refusing it', () => {
    // Shared by the text the function gives, b's refusal would be lost.
    const [a, b] = els(2);
    a!.style.setProperty('--w', '20px');
    b!.style.setProperty('--w', 'wide');
    expect(() =>
      place(fromTo([a!, b!], { width: '10px' }, { width: () => 'var(--w)' }))
    ).toThrow(/does not accept "var\(--w\)"/);
  });

  test("a captured start: the written end once, each target's capture", () => {
    const c = counted(() => place(to(widths(20), { width: '40px' })));
    expect(times(c, '40px')).toBe(1);
    // The midpoint of each target's own start and 40px.
    for (let i = 0; i < 20; i++) expect(c).toContain(`${20 + i}px`);
  });

  test('from(): the written start once, each target its captured end', () => {
    const c = counted(() => place(from(widths(20), { width: '40px' })));
    expect(times(c, '40px')).toBe(1);
    for (let i = 0; i < 20; i++) expect(c).toContain(`${20 + i}px`);
  });

  test('targets in two documents: once per document', () => {
    const other = document.implementation.createHTMLDocument('other');
    const targets = [...els(10), ...els(10, '', other)];
    const c = counted(() =>
      place(fromTo(targets, { width: '10px' }, { width: '20px' }))
    );
    // The four checks for each document: 8, not 4 and not 80.
    expect(c.length).toBe(8);
  });
});

describe('what a shared check is keyed by', () => {
  // Each case gives two tracks, or targets, the same written text where one
  // part of the key differs; dropping that part from the key loses the
  // second's answer.

  test('whether the values round: kept for the later targets', () => {
    chromiumRules();
    const t = els(3, 'position: relative');
    const p = createProgram();
    p.place(
      fromTo(t, { zIndex: 1 }, { zIndex: 4, duration: 100, ease: 'linear' }),
      { at: 0 }
    );
    p.write(50);
    // 2.5 rounds to 3 for each, not 3.25 written as is.
    expect(t.map((e) => e.style.zIndex)).toEqual(['3', '3', '3']);
  });

  test('a start chained from a relative keyframe: its own previous end', () => {
    chromiumRules();
    const [a, b] = els(2);
    const tl = timeline();
    tl.add(to(a!, { width: ['100px', '-=20px', '-=20px'] }));
    // The same second segment from 10px reaches -10px.
    tl.add(to(b!, { width: ['30px', '-=20px', '-=20px'] }));
    expect(thrown(() => place(tl))).toMatch(
      /width: -=20px resolves to -10px, which the page does not accept/
    );
  });

  test('srgb: the plain track still meets the oklab() midpoint', () => {
    chromiumRules();
    const [a, b] = els(2);
    const tl = timeline();
    tl.add(
      fromTo(a!, { color: 'red' }, {
        color: { to: 'blue', space: 'srgb' },
      } as never)
    );
    tl.add(fromTo(b!, { color: 'red' }, { color: 'blue' }));
    expect(thrown(() => place(tl))).toMatch(
      /color: the page does not accept oklab\(.*\) between the ends/
    );
  });

  test('switch: the plain track still meets 0.75 between the ends', () => {
    chromiumRules();
    const [a, b] = els(2, 'position: relative');
    const tl = timeline();
    tl.add(
      fromTo(a!, { order: '0.5' }, {
        order: { to: '1.5', switch: 0.5 },
      } as never)
    );
    tl.add(fromTo(b!, { order: '0.5' }, { order: '1.5' }));
    expect(thrown(() => place(tl))).toMatch(
      /order: the page does not accept 0\.75 between the ends/
    );
  });

  test("compose: an add track's end, taken in calc(), is not a replace track's", () => {
    chromiumRules();
    const [a, b] = els(2, 'width: 10px');
    const tl = timeline();
    tl.add(
      fromTo(a!, { width: '-5px' }, { width: '5px', compose: 'add' } as never)
    );
    tl.add(fromTo(b!, { width: '-5px' }, { width: '5px' }));
    expect(thrown(() => place(tl))).toMatch(
      /width: unknown property, or the page does not accept "-5px"/
    );
  });
});

describe("a value map's values between the ends: the first CSS target", () => {
  // A page that takes only whole z-index values, and no calc().
  const zIndexes = () =>
    vi.stubGlobal('CSS', {
      supports: (prop: string, v: string) =>
        prop !== 'z-index' || /^-?\d+$/.test(v),
    });
  // 0 at the ends, 0.5 between: no end to fall back on in the probe.
  const half = (v: number) => (v === 0 || v === 1 ? 0 : 0.5);

  test('a plain object first: the element after it is probed', () => {
    zIndexes();
    const [e] = els(1, 'position: relative');
    // Not probed before: target 0, a plain object, took the probe's turn.
    expect(
      thrown(() =>
        place(
          to([{ zIndex: 0 }, e!], { zIndex: { from: 0, to: 1, map: half } })
        )
      )
    ).toMatch(/<div> zIndex: the page does not accept 0\.5 at progress 0\.3/);
  });

  test('an element first: probed as before', () => {
    zIndexes();
    const [e] = els(1, 'position: relative');
    expect(
      thrown(() =>
        place(
          to([e!, { zIndex: 0 }], { zIndex: { from: 0, to: 1, map: half } })
        )
      )
    ).toMatch(/<div> zIndex: the page does not accept 0\.5 at progress 0\.3/);
  });

  test('once per track, for the first CSS target only', () => {
    const c = counted(() =>
      place(
        to([{ zIndex: 0 }, ...els(2, 'position: relative')], {
          zIndex: {
            from: 0,
            to: 10,
            map: (v: number, i: number) => v + 100 * i,
          },
        })
      )
    );
    // Target 1's values at 0.3 and 0.5 (none before), not target 2's.
    expect(times(c, '103')).toBe(1);
    expect(times(c, '105')).toBe(1);
    expect(c).not.toContain('203');
    expect(c).not.toContain('205');
  });

  // A function end is copied for each target (propertySegments), so the
  // track is known by the end the copies were made from (review round 1,
  // Sol, Fable; confirmation round 1, Opus).
  const shifted = (v: number, i: number) => v + 100 * i;

  test.each([
    ['to', 0],
    ['from and to', () => 0],
  ])('a function %s: once per track, not once per target', (_, start) => {
    const c = counted(() =>
      place(
        to(els(3, 'position: relative'), {
          zIndex: { from: start, to: () => 10, map: shifted },
        })
      )
    );
    // Was 3, 5, 103, 105, 203, 205: each target's copy of the end.
    expect(times(c, '3')).toBe(1);
    expect(times(c, '5')).toBe(1);
    for (const v of ['103', '105', '203', '205']) expect(c).not.toContain(v);
  });

  test('a function to binds where the written value does', () => {
    zIndexes();
    // Whole between the ends for targets 0 and 1, 0.5 for target 2.
    const map = (v: number, i: number) =>
      v === 0 || v === 1 || i < 2 ? 0 : 0.5;
    for (const end of [1, () => 1]) {
      expect(() =>
        place(
          to(els(3, 'position: relative'), {
            zIndex: { from: 0, to: end, map },
          })
        )
      ).not.toThrow();
    }
  });

  test('the same tween placed twice: probed once', () => {
    const [a] = els(1, 'position: relative');
    for (const end of [10, () => 10]) {
      const tw = to(a!, { zIndex: { from: 0, to: end, map: shifted } });
      const tl = timeline();
      tl.add(tw);
      tl.add(tw);
      const c = counted(() => place(tl));
      expect(times(c, '3')).toBe(1);
      expect(times(c, '5')).toBe(1);
    }
  });

  test('one function from and to in three tweens: each probed', () => {
    const [a, b] = els(2, 'position: relative');
    // Both ends functions, shared by the tweens: each tween's own copies of
    // them tell the tracks apart, and so do the map and the property.
    const start = () => 0;
    const end = () => 10;
    const tl = timeline();
    tl.add(to(a!, { zIndex: { from: start, to: end, map: shifted } }));
    // Another map.
    tl.add(
      to(b!, { zIndex: { from: start, to: end, map: (v: number) => v + 1000 } })
    );
    // Another property, the same map.
    tl.add(to(b!, { order: { from: start, to: end, map: shifted } }));
    const c = counted(() => place(tl));
    expect(times(c, '3')).toBe(2);
    expect(times(c, '5')).toBe(2);
    expect(times(c, '1003')).toBe(1);
    expect(times(c, '1005')).toBe(1);
  });

  test('one function from and to with another unit or compose: each probed', () => {
    // Each tween is its own track, so all three probe (a tree reusing both
    // ends with another unit or compose: below).
    const [a] = els(1, 'width: 10px');
    const start = () => 0;
    const end = () => 10;
    const width = (unit: string) => ({
      width: { from: start, to: end, map: shifted, unit },
    });
    const tl = timeline();
    tl.add(to(a!, width('px')));
    tl.add(to(a!, width('%')));
    tl.add(to(a!, { ...width('px'), compose: 'add' } as never));
    const c = counted(() => place(tl));
    // The replace and add tracks each ask for 3px; the % track for 3%.
    expect(times(c, '3px')).toBe(2);
    expect(times(c, '3%')).toBe(1);
  });

  // Two tweens sharing both function ends, the property, the map, the unit
  // and compose are still two tracks, each probed for its first CSS target
  // (confirmation review round 1, Sol, Opus): main keyed them alike, so the
  // second tween's track was never probed.
  describe('two tweens sharing both function ends', () => {
    const tl = (...tweens: Animation[]) => {
      const t = timeline();
      for (const tw of tweens) t.add(tw);
      return t;
    };

    test('the second resolving to other values: refused (Opus)', () => {
      zIndexes();
      const [a, b] = els(2, 'position: relative');
      a!.dataset['to'] = '10';
      b!.dataset['to'] = '1';
      const start = () => 0;
      const end = (t: HTMLElement) => +t.dataset['to']!;
      const map = (v: number) => v;
      const tw = (e: HTMLElement) =>
        to(e, { zIndex: { from: start, to: end, map } });
      const refused = /the page does not accept 0\.3 at progress 0\.3/;
      // B alone, and B after A: A's 3 and 5 pass, B's 0.3 does not.
      expect(thrown(() => place(tw(b!)))).toMatch(refused);
      expect(thrown(() => place(tl(tw(a!), tw(b!))))).toMatch(refused);
    });

    test('the second with another count: refused (Opus)', () => {
      zIndexes();
      const [a, b, c] = els(3, 'position: relative');
      const start = () => 0;
      const end = () => 1;
      // Whole for one target, 0.5 between the ends for two.
      const map = (v: number, _: number, n: number) =>
        v === 0 || v === 1 || n < 2 ? 0 : 0.5;
      const t = tl(
        to(a!, { zIndex: { from: start, to: end, map } }),
        to([b!, c!], { zIndex: { from: start, to: end, map } })
      );
      expect(thrown(() => place(t))).toMatch(
        /the page does not accept 0\.5 at progress 0\.3/
      );
    });

    test('the second resolving to 2 and 3: refused (Sol)', () => {
      zIndexes();
      const [a, b] = els(2, 'position: relative');
      a!.dataset['from'] = '0';
      a!.dataset['to'] = '1';
      b!.dataset['from'] = '2';
      b!.dataset['to'] = '3';
      const start = (t: HTMLElement) => +t.dataset['from']!;
      const end = (t: HTMLElement) => +t.dataset['to']!;
      // Whole from 0 to 1 (0 at 0.3, 1 at 0.5), as written from 2 to 3.
      const map = (v: number) => (v <= 1 ? Math.round(v) : v);
      const c = counted(() =>
        expect(
          thrown(() =>
            place(
              tl(
                to(a!, { zIndex: { from: start, to: end, map } }),
                to(b!, { zIndex: { from: start, to: end, map } })
              )
            )
          )
        ).toMatch(/the page does not accept 2\.3 at progress 0\.3/)
      );
      expect(times(c, '2.3')).toBe(1);
    });
  });

  // The track's key is kept off its ends (confirmation review round 2,
  // Sol): round 2 put the end a copy came from on the copy, as of, which an
  // of on Object.prototype stood in for, and keyed by the end alone, which a
  // tree built by hand can reuse with another start.
  describe('the key kept off the ends', () => {
    /** The first track in a tree. */
    const track = (n: Node): TrackNode => {
      const found = (m: Node): TrackNode | undefined =>
        m.kind === 'track'
          ? m
          : 'children' in m
            ? m.children.map(found).find(Boolean)
            : 'child' in m
              ? found(m.child)
              : undefined;
      return found(n)!;
    };

    /** A public Animation whose tree is the given tracks side by side. */
    class Built extends PublicAnimation {
      readonly kids: TrackNode[];
      constructor(kids: TrackNode[]) {
        super();
        this.kids = kids;
      }
      get node(): Node {
        return {
          kind: 'par',
          children: this.kids,
          d: this.kids[0]!.d,
          lead: 0,
        };
      }
    }

    // Round 2's of, and the key the link is kept under now (fix round 3).
    test.each([['of'], [Symbol.for('tempo.endOrigin')]])(
      '%s on Object.prototype: each tween probed (Sol)',
      (key) => {
        zIndexes();
        const [a, b] = els(2, 'position: relative');
        const map = (v: number) => v;
        Object.defineProperty(Object.prototype, key, {
          value: {},
          configurable: true,
          writable: true,
        });
        try {
          const t = timeline();
          t.add(to(a!, { zIndex: { from: 0, to: 10, map } }));
          t.add(to(b!, { zIndex: { from: 0, to: 1, map } }));
          // Round 2 keyed both by the inherited of: the second, 0.3 and 0.5
          // between its ends, was never probed.
          expect(thrown(() => place(t))).toMatch(
            /the page does not accept 0\.3 at progress 0\.3/
          );
        } finally {
          delete (Object.prototype as Record<PropertyKey, unknown>)[key];
        }
      }
    );

    test('a built tree reusing one end with another start: each probed (Sol)', () => {
      zIndexes();
      const [a, b] = els(2, 'position: relative');
      const map = (v: number) => v;
      const first = track(to(a!, { zIndex: { from: 0, to: 10, map } }).node);
      // 9 → 10 with the same end object: 9.3 at 0.3.
      const second: TrackNode = {
        ...first,
        spec: { ...first.spec, target: b, start: { kind: 'raw', raw: 9 } },
      };
      expect(second.spec.end).toBe(first.spec.end);
      const refused = /the page does not accept 9\.3 at progress 0\.3/;
      expect(thrown(() => place(new Built([second])))).toMatch(refused);
      // Round 2 keyed the second by the end alone, so it bound.
      expect(thrown(() => place(new Built([first, second])))).toMatch(refused);
    });

    // Precision review round 1, finding 5: the probe writes the map's
    // values with the track's precision, so the key holds it.
    test('a built tree reusing both ends with another precision: each probed', () => {
      zIndexes();
      const [a, b] = els(2, 'position: relative');
      // Whole at the ends; 0.1 at 0.3, written 0 with precision 0.
      const map = (v: number) => (v === 0 || v === 1 ? v : v / 3);
      const first = track(
        to(a!, { zIndex: { from: 0, to: 1, map }, precision: 0 }).node
      );
      expect(first.spec.precision).toBe(0);
      const { precision: _, ...spec } = first.spec;
      const second: TrackNode = { ...first, spec: { ...spec, target: b } };
      expect(second.spec.end).toBe(first.spec.end);
      const refused = /the page does not accept 0\.1 at progress 0\.3/;
      expect(thrown(() => place(new Built([second])))).toMatch(refused);
      expect(thrown(() => place(new Built([first, second])))).toMatch(refused);
    });

    test("a function end's copy: the tree as before", () => {
      const [a] = els(1);
      const n = to(a!, { zIndex: { from: 0, to: () => 10 } }).node;
      const end = track(n).spec.end;
      // Round 2 gave {"kind":"raw","of":{"kind":"raw"}}.
      expect(JSON.stringify(end)).toBe('{"kind":"raw"}');
      expect(JSON.stringify(n)).not.toContain('"of"');
      // The link is not enumerable: a spread leaves it behind.
      expect(Object.keys(end)).toEqual(['kind', 'raw']);
      expect(Object.getOwnPropertySymbols({ ...end })).toEqual([]);
    });

    // The link's descriptor has no prototype (fix round 4, Sol): fix round
    // 3's { value: e } took a get or an enumerable on Object.prototype as its
    // own field.
    test.each([
      ['get', undefined, 'builds'],
      ['enumerable', true, 'keeps the link off a spread'],
    ])(
      '%s = %s on Object.prototype: a function end %s (Sol)',
      (key, value, _) => {
        const [a] = els(1);
        Object.defineProperty(Object.prototype, key, {
          value,
          configurable: true,
          writable: true,
        });
        let end: object;
        try {
          // Fix round 3 threw "Invalid property descriptor" with the get.
          end = track(to(a!, { zIndex: { from: 0, to: () => 10 } }).node).spec
            .end;
        } finally {
          delete (Object.prototype as Record<PropertyKey, unknown>)[key];
        }
        expect(Object.getOwnPropertySymbols(end)).toEqual([
          Symbol.for('tempo.endOrigin'),
        ]);
        // With the enumerable, fix round 3's link was enumerable, so a
        // spread carried it.
        expect(Object.getOwnPropertySymbols({ ...end })).toEqual([]);
      }
    );

    // The link is taken only as a function end's copy's (fix round 4, Sol):
    // fix round 3 took any own tempo.endOrigin, so two built tracks whose
    // ends an author gave one shared value there were one track.
    test.each([
      ['literal ends', 0, 10, 1],
      [
        'function ends with a link to another object',
        () => 0,
        () => 10,
        () => 1,
      ],
    ])(
      'an author-owned tempo.endOrigin on %s: each probed (Sol)',
      (_, from, to10, to1) => {
        zIndexes();
        const [a, b] = els(2, 'position: relative');
        const map = (v: number) => v;
        const key = Symbol.for('tempo.endOrigin');
        const start = {};
        const end = {};
        const linked = (raw: unknown, link: object) =>
          ({ kind: 'raw', raw, [key]: link }) as never;
        const first = track(to(a!, { zIndex: { from: 0, to: 10, map } }).node);
        const built = (target: HTMLElement, raw: unknown): TrackNode => ({
          ...first,
          spec: {
            ...first.spec,
            target,
            start: linked(from, start),
            end: linked(raw, end),
          },
        });
        const refused = /the page does not accept 0\.3 at progress 0\.3/;
        // Fix round 3 keyed both tracks by the shared values: 0 → 1 was
        // never probed.
        expect(
          thrown(() => place(new Built([built(a!, to10), built(b!, to1)])))
        ).toMatch(refused);
      }
    );

    test('an own accessor with a value on Object.prototype: each probed (Sol)', () => {
      zIndexes();
      const [a, b] = els(2, 'position: relative');
      a!.dataset['to'] = '10';
      b!.dataset['to'] = '1';
      const map = (v: number) => v;
      const raw = (t: HTMLElement) => +t.dataset['to']!;
      const first = track(to(a!, { zIndex: { from: 0, to: 10, map } }).node);
      // A function end whose tempo.endOrigin is an accessor: its descriptor
      // has no own value, so fix round 3 read the one on Object.prototype.
      const end = () => {
        const e = { kind: 'raw', raw };
        Object.defineProperty(e, Symbol.for('tempo.endOrigin'), {
          get: () => {
            throw new Error('the getter was called');
          },
        });
        return e as never;
      };
      const built = (target: HTMLElement): TrackNode => ({
        ...first,
        spec: { ...first.spec, target, end: end() },
      });
      const tracks = [built(a!), built(b!)];
      Object.defineProperty(Object.prototype, 'value', {
        value: { kind: 'raw', raw },
        configurable: true,
        writable: true,
      });
      let message: string | null;
      try {
        message = thrown(() => place(new Built(tracks)));
      } finally {
        delete (Object.prototype as { value?: unknown }).value;
      }
      // Fix round 3 keyed both by Object.prototype.value: B's 0.3 was never
      // probed.
      expect(message).toMatch(/the page does not accept 0\.3 at progress 0\.3/);
    });

    // The copy's kind and raw are read as its own data (fix round 5, Sol,
    // Opus): fix round 4 read them through the prototype, so ends with no
    // raw of their own, and one on Object.prototype, linked to one origin
    // holding that function, were one track. The row with only kind
    // inherited checks the own-kind read alone (fix round 6, Sol): in the
    // others the inherited raw rejects the link by itself.
    test.each([
      ['raw', ['kind']],
      ['kind and raw', []],
      ['kind', ['raw']],
    ] as const)(
      '%s on Object.prototype: hand-built ends without their own are each probed (Sol, Opus)',
      (_, own) => {
        zIndexes();
        const [a, b] = els(2, 'position: relative');
        a!.dataset['to'] = '10';
        b!.dataset['to'] = '1';
        const map = (v: number) => v;
        const raw = (t: HTMLElement) => +t.dataset['to']!;
        const origin = { kind: 'raw', raw };
        const first = track(to(a!, { zIndex: { from: 0, to: 10, map } }).node);
        const built = (target: HTMLElement): TrackNode => {
          const end: Record<PropertyKey, unknown> = {};
          for (const k of own) end[k] = origin[k];
          Object.defineProperty(end, Symbol.for('tempo.endOrigin'), {
            value: origin,
          });
          return {
            ...first,
            spec: { ...first.spec, target, end: end as never },
          };
        };
        const tracks = [built(a!), built(b!)];
        const inherited = (['kind', 'raw'] as const).filter(
          (k) => !(own as readonly string[]).includes(k)
        );
        for (const k of inherited) {
          Object.defineProperty(Object.prototype, k, {
            value: origin[k],
            configurable: true,
            writable: true,
          });
        }
        let message: string | null;
        try {
          message = thrown(() => place(new Built(tracks)));
        } finally {
          for (const k of inherited) {
            delete (Object.prototype as Record<string, unknown>)[k];
          }
        }
        // Fix round 4 keyed both by the origin: B's 0.3 was never probed.
        expect(message).toMatch(
          /the page does not accept 0\.3 at progress 0\.3/
        );
      }
    );

    // The origin is frozen before a copy links to it (fix round 5, Sol):
    // changing its raw to an equivalent function split the track, so the
    // second target was probed too.
    test("a function end's origin is frozen: the track stays one (Sol)", () => {
      zIndexes();
      const [a, b] = els(2, 'position: relative');
      // Whole between the ends on target 0, 0.5 on target 1.
      const map = (v: number, i: number) =>
        v === 0 || v === 1 || i === 0 ? 0 : 0.5;
      const tw = to([a!, b!], { zIndex: { from: 0, to: () => 1, map } });
      const origin = Object.getOwnPropertyDescriptor(
        track(tw.node).spec.end,
        Symbol.for('tempo.endOrigin')
      )!.value as { raw: unknown };
      expect(Object.isFrozen(origin)).toBe(true);
      // Fix round 4 took the write, and refused 0.5 at progress 0.3, on
      // target 1.
      expect(() => {
        origin.raw = () => 1;
      }).toThrow(TypeError);
      expect(() => place(tw)).not.toThrow();
    });

    // Only a function end uses the link (fix round 5, Opus): a literal end
    // is shared by every target already, so one linked to a valid-looking
    // origin with its value keys itself.
    test('literal ends linked to origins with their values: each probed (Opus)', () => {
      zIndexes();
      const [a, b] = els(2, 'position: relative');
      // Whole between the ends on target 0, 0.5 on target 1.
      const map = (v: number, i: number) =>
        v === 0 || v === 10 || i === 0 ? v : 0.5;
      const key = Symbol.for('tempo.endOrigin');
      const starts = { kind: 'raw', raw: 0 };
      const ends = { kind: 'raw', raw: 10 };
      const first = track(
        to([a!, b!], { zIndex: { from: 0, to: 10, map } }).node
      );
      const built = (target: HTMLElement, index: number): TrackNode => ({
        ...first,
        spec: {
          ...first.spec,
          target,
          index,
          start: { kind: 'raw', raw: 0, [key]: starts } as never,
          end: { kind: 'raw', raw: 10, [key]: ends } as never,
        },
      });
      // Without the gate both keyed by the origins: B's 0.5 was never probed.
      expect(
        thrown(() => place(new Built([built(a!, 0), built(b!, 1)])))
      ).toMatch(/<div> zIndex: the page does not accept 0\.5 at progress 0\.3/);
    });

    // A descriptor read that throws is no usable link (fix round 6, Sol):
    // fix round 5 let the trap's error out of place().
    const trapped = <T extends object>(o: T, keys: PropertyKey[]): T =>
      new Proxy(o, {
        getOwnPropertyDescriptor(t, k) {
          if (keys.includes(k)) throw new Error(`asked for ${String(k)}`);
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
      });

    test.each([['raw'], ['kind']])(
      'a Proxy end that throws for its %s descriptor: placed as itself (Sol)',
      (key) => {
        zIndexes();
        const [a] = els(1, 'position: relative');
        const map = (v: number) => v;
        const first = track(to(a!, { zIndex: { from: 0, to: 10, map } }).node);
        const built = (raw: number): TrackNode => ({
          ...first,
          spec: { ...first.spec, end: trapped({ kind: 'raw', raw }, [key]) },
        });
        // 3 and 5 between the ends. Fix round 5: "asked for raw" (or kind)
        // from place().
        expect(() => place(new Built([built(10)]))).not.toThrow();
        // The map is still probed for the end as itself: 0 → 1 refused.
        expect(thrown(() => place(new Built([built(1)])))).toMatch(
          /the page does not accept 0\.3 at progress 0\.3/
        );
      }
    );

    test('function ends linked to a Proxy origin that throws: each probed as itself (Sol)', () => {
      zIndexes();
      const [a, b] = els(2, 'position: relative');
      a!.dataset['to'] = '10';
      const map = (v: number) => v;
      const raw = (t: HTMLElement) => +t.dataset['to']!;
      const origin = trapped({ kind: 'raw', raw }, ['kind', 'raw']);
      const first = track(to(a!, { zIndex: { from: 0, to: 10, map } }).node);
      const built = (target: HTMLElement): TrackNode => ({
        ...first,
        spec: {
          ...first.spec,
          target,
          end: { kind: 'raw', raw, [Symbol.for('tempo.endOrigin')]: origin },
        } as TrackNode['spec'],
      });
      // Both resolve to 10: whole between the ends, so it places (fix round
      // 5 and round 4: "asked for kind" from place()).
      b!.dataset['to'] = '10';
      expect(() => place(new Built([built(a!), built(b!)]))).not.toThrow();
      // B resolving to 1 is probed on its own: 0.3 is refused.
      b!.dataset['to'] = '1';
      expect(thrown(() => place(new Built([built(a!), built(b!)])))).toMatch(
        /the page does not accept 0\.3 at progress 0\.3/
      );
    });

    // A tween built by one copy of tempo and placed by another (fix round 3,
    // Sol): round 3 kept the link in a WeakMap local to tween.ts, which the
    // placing copy's bind could not read, so each CSS target was probed.
    test('a tween built by another copy of tempo: probed for its first CSS target (Sol)', async () => {
      zIndexes();
      const [a, b] = els(2, 'position: relative');
      // Whole between the ends on target 0, 0.5 on target 1.
      const map = (v: number, i: number) =>
        v === 0 || v === 1 || i === 0 ? 0 : 0.5;
      vi.resetModules();
      const other = await import('../src/index.ts');
      expect(other.to).not.toBe(to);
      const tw = other.to([a!, b!], {
        zIndex: { from: 0, to: () => 1, map },
      });
      // Round 3 refused 0.5 at progress 0.3, on target 1.
      expect(() => place(tw)).not.toThrow();
      expect(JSON.stringify(track(tw.node).spec.end)).toBe('{"kind":"raw"}');
    });

    test('a built tree reusing both ends with another target count: each probed (Sol)', () => {
      zIndexes();
      const [a, b] = els(2, 'position: relative');
      // Whole for one target, 0.5 between the ends for two.
      const map = (v: number, _: number, n: number) =>
        v === 0 || v === 1 || n < 2 ? 0 : 0.5;
      const first = track(to(a!, { zIndex: { from: 0, to: 1, map } }).node);
      const second: TrackNode = {
        ...first,
        spec: { ...first.spec, target: b, count: 2 },
      };
      const refused = /the page does not accept 0\.5 at progress 0\.3/;
      expect(thrown(() => place(new Built([second])))).toMatch(refused);
      // Round 3's key had no count, so the second shared the first's.
      expect(thrown(() => place(new Built([first, second])))).toMatch(refused);
    });

    test('a built tree reusing both ends with another unit or compose: each probed (Opus)', () => {
      const [a] = els(1, 'width: 10px');
      const first = track(
        to(a!, { width: { from: 0, to: 10, map: shifted, unit: 'px' } }).node
      );
      const percent: TrackNode = {
        ...first,
        spec: { ...first.spec, unit: '%' },
      };
      const add: TrackNode = {
        ...first,
        spec: { ...first.spec, compose: 'add' },
      };
      expect(percent.spec.end).toBe(first.spec.end);
      const c = counted(() => place(new Built([first, percent, add])));
      // The replace and add tracks each ask for 3px; the % track for 3%.
      expect(times(c, '3px')).toBe(2);
      expect(times(c, '3%')).toBe(1);
    });
  });

  // A value map's unit is the spec's own (fix round 3, Sol, Opus): bind
  // read spec.unit through the prototype, so one there was the map's unit.
  test("a unit on Object.prototype: not the map's unit", () => {
    zIndexes();
    const [a] = els(1, 'position: relative');
    Object.defineProperty(Object.prototype, 'unit', {
      value: {},
      configurable: true,
      writable: true,
    });
    try {
      // Was "the page takes no [object Object] on z-index".
      expect(() =>
        place(
          to(a!, {
            zIndex: { from: 0, to: 10, map: (v: number) => Math.round(v) },
          })
        )
      ).not.toThrow();
    } finally {
      delete (Object.prototype as { unit?: unknown }).unit;
    }
  });

  test('one function to with two written starts: each probed (Opus)', () => {
    const [a, b] = els(2, 'position: relative');
    const end = () => 10;
    const map = (v: number) => v;
    const t = timeline();
    t.add(to(a!, { zIndex: { from: 0, to: end, map } }));
    t.add(to(b!, { zIndex: { from: 4, to: end, map } }));
    const c = counted(() => place(t));
    for (const v of ['3', '5', '5.8', '7']) expect(times(c, v)).toBe(1);
  });

  test('a thousand tweens sharing one function to: each probed once (Sol)', () => {
    // Guards the probe counts, not the lookup's cost (this passes with a
    // linear scan too): main scanned every earlier tween sharing the
    // function, 499,500 comparisons here; the key is now nested maps, a get
    // per part.
    const [a] = els(1, 'position: relative');
    const end = () => 10_000;
    const n = 1000;
    const t = timeline();
    // Each tween's map keeps what it is called with between its ends.
    const between: number[][] = [];
    for (let k = 0; k < n; k++) {
      const s = 10 * k;
      const seen: number[] = [];
      between.push(seen);
      const map = (v: number) => {
        if (v !== s && v !== 10_000) seen.push(v);
        return v;
      };
      t.add(to(a!, { zIndex: { from: s, to: end, map } }), 0);
    }
    place(t);
    for (let k = 0; k < n; k++) {
      const s = 10 * k;
      expect(between[k]).toEqual([
        s + (10_000 - s) * 0.3,
        s + (10_000 - s) * 0.5,
      ]);
    }
  });
});

describe("a captured end's probes: once per target", () => {
  test('to(): the capture is probed once, not twice', () => {
    const c1 = counted(() =>
      place(to(els(1, 'width: 10px'), { width: '40px' }))
    );
    // Was 40px, 25px, 19px, 25px, 19px: the capture's lenient decision and
    // then the bind check, on the same ends.
    expect(c1).toEqual(['40px', '25px', '19px']);
    // Was 81: the written end once, each capture's two probes.
    expect(counted(() => place(to(widths(20), { width: '40px' }))).length).toBe(
      41
    );
  });

  test('from(): each captured end once', () => {
    const c1 = counted(() =>
      place(from(els(1, 'width: 10px'), { width: '40px' }))
    );
    expect(c1).toEqual(['40px', '25px', '31px']);
    expect(
      counted(() => place(from(widths(20), { width: '40px' }))).length
    ).toBe(41);
  });

  test('a refused value between the captured start and the end is still a bind error', () => {
    chromiumRules();
    // 0.75 between the capture 0.5 and 1.5, refused, and no switch.
    expect(
      thrown(() =>
        place(to(els(1, 'position: relative; order: 0.5'), { order: '1.5' }))
      )
    ).toMatch(/<div> order: the page does not accept 0\.75 between the ends/);
  });
});
