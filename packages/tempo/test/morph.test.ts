import vm from 'node:vm';
import { afterEach, describe, expect, test } from 'vitest';
import {
  createProgram,
  formatValue,
  fromTo,
  set,
  TempoError,
  to,
  timeline,
} from '../src/index.ts';
import {
  morph,
  morphPlan,
  type MorphOptions,
  type MorphPlan,
} from '../src/path.ts';
import { morphInternals } from '../src/morph.ts';
import { morphKey } from '../src/model.ts';
import {
  checkOf,
  circ,
  frameAt,
  heldAt,
  hist,
  lengths,
  opusShape,
  pairOf,
  rng,
  signedAreas,
  sq,
  stepOne,
  underUlp,
} from './support/morph-helpers.ts';
import { normalisePath, segmentLength } from '../src/path-geometry.ts';
import type { PathValue } from '../src/values.ts';

// Morph (§5.12): the options and build errors, the bind errors, and each
// step's rules on named cases, measured against the design's figures.

afterEach(() => {
  document.body.innerHTML = '';
});

function caught(fn: () => unknown): TempoError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(TempoError);
    return e as TempoError;
  }
  throw new Error('expected an error');
}

const buildError = (fn: () => unknown, re: RegExp) => {
  const e = caught(fn);
  expect(e.code).toBe('build');
  expect(e.message).toMatch(re);
};
const bindError = (fn: () => unknown, re: RegExp) => {
  const e = caught(fn);
  expect(e.code).toBe('bind');
  expect(e.message).toMatch(re);
};

const SQ = 'M0 0 L100 0 L100 100 L0 100 Z';
const TRI = 'M50 0 L100 100 L0 100 Z';

/** Places a morph on a plain object's `d`, both ends authored. */
function place(from: string, to_: string, opts = {}) {
  const t = { d: from };
  const p = createProgram({ onWarning: () => {} });
  p.place(
    fromTo(
      t,
      { d: from },
      { d: { to: to_, morph: morph(opts) }, duration: 1000, ease: 'linear' }
    ),
    { at: 0 }
  );
  return p;
}

describe('options', () => {
  test('a plain object of known options, each of its type', () => {
    expect(() => morph()).not.toThrow();
    expect(() => morph({})).not.toThrow();
    buildError(() => morph(null as never), /options must be a plain object/);
    buildError(() => morph([] as never), /options must be a plain object/);
    for (const v of [new Date(0), new Map([['orient', 'keep']])]) {
      buildError(() => morph(v as never), /options must be a plain object/);
      buildError(
        () => morphPlan('M0 0L1 0', 'M0 0L1 0', v as never),
        /options must be a plain object/
      );
    }
    buildError(() => morph({ ordr: [0] } as never), /unknown option "ordr"/);
    buildError(() => morph({ orient: 'up' } as never), /orient must be/);
    buildError(() => morph({ fillRule: 'odd' } as never), /fillRule must be/);
    buildError(() => morph({ order: [-1] }), /order\[0\] must be/);
    buildError(() => morph({ order: [1.5] }), /order\[0\] must be/);
    buildError(() => morph({ order: 0 as never }), /order must be an array/);
    // The two options that match replaced, before any value is read.
    for (const k of ['start', 'pieces'])
      buildError(
        () => morph({ [k]: 'x', ordr: 1 } as never),
        new RegExp(
          `^morph: ${k} is no longer an option; pin with match, from a new morphPlan\\(\\)$`
        )
      );
    buildError(
      () => morph({ reverse: { from: [1 as never], to: [] } }),
      /reverse.from\[0\] must be a boolean/
    );
    buildError(
      () => morph({ reverse: { from: [] } as never }),
      /reverse.to must be an array/
    );
    buildError(
      () => morph({ closed: { from: [], to: [], x: 1 } as never }),
      /closed takes from and to/
    );
    buildError(
      () => morph({ segments: { from: [-1], to: [] } }),
      /segments.from\[0\] must be a non-negative integer/
    );
  });

  describe('read once from own enumerable keys (#1)', () => {
    const proto = Object.prototype as Record<string, unknown>;
    const withProto = (vals: Record<string, unknown>, fn: () => void) => {
      Object.assign(proto, vals);
      try {
        fn();
      } finally {
        for (const k of Object.keys(vals)) delete proto[k];
      }
    };
    const revoked = () => {
      const { proxy, revoke } = Proxy.revocable({}, {});
      revoke();
      return proxy;
    };

    test("Object.prototype's orient is not an option", () => {
      withProto({ orient: 'up' }, () => {
        expect(() => morph()).not.toThrow();
        expect(() => morph({})).not.toThrow();
        expect(morphPlan(SQ, SQ).orient).toBe('auto');
      });
    });

    test("Object.prototype's order is not a pin", () => {
      withProto({ order: [5] }, () => {
        expect(morphPlan(SQ, SQ).order).toEqual([0]);
      });
    });

    test("a { from, to } reads its own from and to, not Object.prototype's", () => {
      withProto({ from: [false], to: [false] }, () => {
        buildError(
          () => morphPlan(SQ, SQ, { reverse: {} as never }),
          /^morphPlan: reverse.from must be an array, got undefined$/
        );
      });
      withProto({ from: [4] }, () => {
        buildError(
          () => morph({ segments: { to: [4] } as never }),
          /^morph: segments.from must be an array, got undefined$/
        );
      });
    });

    test.each([
      [
        'morph',
        () => morph(revoked() as never),
        /^morph: options must be a plain object, got a revoked Proxy$/,
      ],
      [
        'morphPlan',
        () => morphPlan(SQ, SQ, revoked() as never),
        /^morphPlan: options must be a plain object, got a revoked Proxy$/,
      ],
      [
        "morph's reverse",
        () => morph({ reverse: revoked() as never }),
        /^morph: reverse must be \{ from, to \}, got a revoked Proxy$/,
      ],
    ])(
      'a revoked Proxy as %s is refused as a value of the wrong type',
      (_, f, re) => {
        buildError(f, re);
      }
    );

    test('a getter on an unknown key never runs (#1)', () => {
      const bad = (o: object, key: string) =>
        Object.defineProperty(o, key, {
          get() {
            throw new Error(`${key} getter ran`);
          },
          enumerable: true,
        });
      buildError(
        () => morph(bad({}, 'ordr') as never),
        /^morph: unknown option "ordr"; it takes /
      );
      buildError(
        () => morph({ closed: bad({ from: [], to: [] }, 'x') as never }),
        /^morph: closed takes from and to, not "x"$/
      );
    });

    test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read (#1)', () => {
      // Object.keys asks for each descriptor first, the copy second; the
      // second answer deletes the key as it is given.
      const dropping = <T extends object>(o: T, key: string): T => {
        let asked = 0;
        return new Proxy(o, {
          getOwnPropertyDescriptor: (t, k) => {
            const desc = Reflect.getOwnPropertyDescriptor(t, k);
            if (k === key && ++asked === 2) Reflect.deleteProperty(t, k);
            return desc;
          },
        });
      };
      for (const key of ['orient', 'from']) {
        Object.defineProperty(proto, key, {
          get() {
            throw new Error(`inherited ${key} read`);
          },
          configurable: true,
        });
      }
      try {
        expect(
          morphPlan(SQ, SQ, dropping({ orient: 'keep' as const }, 'orient'))
            .orient
        ).toBe('keep');
        expect(
          morphPlan(SQ, SQ, {
            reverse: dropping({ from: [false], to: [false] }, 'from'),
          }).orient
        ).toBe('auto');
      } finally {
        delete proto.orient;
        delete proto.from;
      }
    });

    test('a getter in { from, to } is read once', () => {
      let reads = 0;
      const ends = {
        get from() {
          return ++reads === 1 ? [false] : 'x';
        },
        to: [false],
      };
      expect(() => morphPlan(SQ, SQ, { reverse: ends as never })).not.toThrow();
      expect(reads).toBe(1);
    });

    test('a getter is read once', () => {
      let reads = 0;
      const once = {
        get order() {
          return ++reads === 1 ? [0] : 'x';
        },
      };
      expect(morphPlan(SQ, SQ, once as never).order).toEqual([0]);
      expect(reads).toBe(1);
    });

    test('a match entry is read once, so its check and its copy agree', () => {
      // A second read could answer with another position than the one checked.
      const reads = [0, 0];
      const entry: number[] = [];
      for (let i = 0; i < 2; i++) {
        Object.defineProperty(entry, String(i), {
          enumerable: true,
          get: () => (++reads[i]! === 1 ? 0 : -1),
        });
      }
      const plan = morphPlan(SQ, SQ, {
        match: [[entry as never, [1, 1], [2, 2], [3, 3]]],
      });
      expect(plan.match[0]![0]).toEqual([0, 0]);
      expect(reads).toEqual([1, 1]);
    });

    test('a non-enumerable option is ignored', () => {
      const hidden = Object.defineProperty({}, 'orient', { value: 'up' });
      expect(() => morph(hidden)).not.toThrow();
    });

    test("a key a getter deletes is unset, not Object.prototype's", () => {
      withProto({ fillRule: 'odd' }, () => {
        const o = {
          get orient() {
            delete (this as { fillRule?: string }).fillRule;
            return 'auto';
          },
          fillRule: 'evenodd',
        };
        expect(morphPlan(SQ, SQ, o as never).fillRule).toBe('nonzero');
      });
    });
  });

  describe('a plain object of any realm (#1)', () => {
    const realm = <T>(src: string) => vm.runInNewContext(src) as T;

    test("another realm's plain object is morph's and morphPlan's options", () => {
      // Fable (proto options review): Object.prototype was this realm's, so
      // an iframe's or a vm context's options were refused.
      const keep = realm<object>('({ orient: "keep" })');
      expect(() => morph(keep)).not.toThrow();
      expect(morphPlan(SQ, TRI, keep).orient).toBe('keep');
      const bare = realm<object>(
        'Object.assign(Object.create(null), { fillRule: "evenodd" })'
      );
      expect(morphPlan(SQ, TRI, bare).fillRule).toBe('evenodd');
      expect(
        morphPlan(SQ, SQ, {
          reverse: realm('({ from: [false], to: [false] })'),
        }).reverse
      ).toEqual({ from: [false], to: [false] });
    });

    test('a plan built in another realm passes back', () => {
      const plan = morphPlan(SQ, TRI);
      const other = realm<(s: string) => MorphPlan>('(s) => JSON.parse(s)')(
        JSON.stringify(plan)
      );
      expect(Object.getPrototypeOf(other)).not.toBe(Object.prototype);
      expect(morphPlan(SQ, TRI, other)).toEqual(plan);
      expect(() => place(SQ, TRI, other)).not.toThrow();
    });

    test("another realm's Date or class instance is refused, by name", () => {
      buildError(
        () => morph(realm('new Date(0)')),
        /^morph: options must be a plain object, got a Date$/
      );
      buildError(
        () => morphPlan(SQ, TRI, realm('new (class A {})()')),
        /^morphPlan: options must be a plain object, got an object of another prototype$/
      );
    });
  });

  test.each([
    ['a Date', new Date(0), 'a Date'],
    ['a Map', new Map([['orient', 'keep']]), 'a Map'],
    [
      'a class instance',
      new (class Opts {})(),
      'an object of another prototype',
    ],
    [
      'a deeper chain',
      Object.create({}) as object,
      'an object of another prototype',
    ],
    ['an array', [], 'an array'],
    ['a function', () => ({}), 'a function'],
    ['null', null, 'null'],
    ['a string', 'keep', '"keep"'],
  ])(
    'options that are %s are refused, naming what they are (#1)',
    (_, v, got) => {
      // Fable (proto options review round 2): the message did not say what it
      // got, where the path helpers' do.
      const re = (fn: string) =>
        new RegExp(
          `^${fn}: options must be a plain object, got ${got.replace(/[()[\]{}.*+?^$|\\]/g, '\\$&')}$`
        );
      buildError(() => morph(v as never), re('morph'));
      buildError(() => morphPlan(SQ, TRI, v as never), re('morphPlan'));
    }
  );

  test('a { from, to } that is not a plain object says what it got (#1)', () => {
    buildError(
      () => morph({ reverse: new Date(0) as never }),
      /^morph: reverse must be \{ from, to \}, got a Date$/
    );
    buildError(
      () => morph({ host: new (class H {})() as never }),
      /^morph: host must be \{ from, to \}, got an object of another prototype$/
    );
  });

  describe('an array option is read once (#1)', () => {
    /**
     * A Proxy of `target` that logs each trap it runs on the array, a
     * `length` that grows by one at each read after the first (up to `grow`
     * more entries, each `fill`), and an index answered by `get` with
     * `getAs` instead of its value.
     */
    const spy = (
      target: unknown[],
      opts: { grow?: number; fill?: unknown; getAs?: unknown } = {}
    ) => {
      const log: string[] = [];
      let lengthReads = 0;
      const extra = () => Math.min(lengthReads - 1, opts.grow ?? 0);
      const grown = (k: string | symbol) => {
        const i = typeof k === 'string' ? Number(k) : NaN;
        return Number.isInteger(i) && i >= target.length;
      };
      const proxy = new Proxy(target, {
        get(t, k, r) {
          log.push(`get ${String(k)}`);
          if (k === 'length')
            return target.length + Math.max(0, (++lengthReads, extra()));
          if (grown(k)) return opts.fill;
          if ('getAs' in opts && typeof k === 'string' && /^\d+$/.test(k))
            return opts.getAs;
          return Reflect.get(t, k, r);
        },
        getOwnPropertyDescriptor(t, k) {
          log.push(`gopd ${String(k)}`);
          if (grown(k))
            return {
              value: opts.fill,
              writable: true,
              enumerable: true,
              configurable: true,
            };
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
        has(t, k) {
          log.push(`has ${String(k)}`);
          return Reflect.has(t, k);
        },
      });
      return { proxy: proxy as never, log };
    };

    test('a length that changes between reads is read once', () => {
      // Each pass read it again: a length that grows at each read made the
      // loop run on, and here reported entries the check never saw.
      const order = spy([0], { grow: 3, fill: 0 });
      expect(morphPlan(SQ, TRI, { order: order.proxy }).order).toEqual([0]);
      expect(order.log.filter((l) => l === 'get length')).toHaveLength(1);
      const from = spy([false], { grow: 3, fill: false });
      expect(
        morphPlan(SQ, TRI, { reverse: { from: from.proxy, to: [false] } })
          .reverse
      ).toEqual({ from: [false], to: [false] });
      expect(from.log.filter((l) => l === 'get length')).toHaveLength(1);
    });

    test('each index is read once, by its own descriptor', () => {
      // An index was probed with Object.hasOwn, then read again with get,
      // which a Proxy can answer differently.
      const order = spy([0], { getAs: 'x' });
      expect(morphPlan(SQ, TRI, { order: order.proxy }).order).toEqual([0]);
      expect(order.log).toEqual(['get length', 'gopd 0']);
      const host = spy([null], { getAs: 7 });
      expect(
        morphPlan(SQ, TRI, {
          order: [0],
          host: { from: host.proxy, to: [null] },
        }).host
      ).toEqual({ from: [null], to: [null] });
      expect(host.log).toEqual(['get length', 'gopd 0']);
    });

    test('a match row and its entries are read once, length and items', () => {
      const entries = [
        [0, 0],
        [1, 1],
        [2, 2],
      ].map((e) => spy(e, { grow: 2, fill: 1, getAs: 0 }));
      const row = spy(
        entries.map((e) => e.proxy),
        { grow: 2, fill: [0, 0] as never, getAs: [0, 0] as never }
      );
      const plan = morphPlan(TRI, TRI, { match: [row.proxy as never] });
      expect(plan.match).toEqual([
        [
          [0, 0],
          [1, 1],
          [2, 2],
        ],
      ]);
      expect(row.log).toEqual(['get length', 'gopd 0', 'gopd 1', 'gopd 2']);
      for (const e of entries)
        expect(e.log).toEqual(['get length', 'gopd 0', 'gopd 1']);
    });

    test('an accessor index runs with the array as this, and a getter with its own call property still runs', () => {
      // Fable: pins the receiver. Sol: d.get.call read the getter's own
      // call property, so a getter with call = undefined threw.
      let self: unknown;
      const order: unknown[] = [];
      const get = function (this: unknown) {
        self = this;
        return 0;
      };
      Object.defineProperty(get, 'call', { value: undefined });
      Object.defineProperty(order, 0, { enumerable: true, get });
      expect(morphPlan(SQ, TRI, { order: order as never }).order).toEqual([0]);
      expect(self).toBe(order);
    });

    test('a Proxy whose prototype trap answers twice differently is refused with what it first was', () => {
      // Sol: the check and the message each read the prototype, so a
      // custom prototype then Object.prototype gave "got undefined".
      let reads = 0;
      const p = new Proxy(
        {},
        {
          getPrototypeOf: () =>
            ++reads === 1 ? { custom: true } : Object.prototype,
        }
      );
      buildError(
        () => morph(p as never),
        /^morph: options must be a plain object, got an object of another prototype$/
      );
      reads = 0;
      buildError(
        () => morph({ reverse: p as never }),
        /^morph: reverse must be \{ from, to \}, got an object of another prototype$/
      );
    });

    test("an accessor index runs its getter once, and a hole's prototype entry is not read", () => {
      let calls = 0;
      const order: unknown[] = [];
      Object.defineProperty(order, 0, {
        enumerable: true,
        get: () => (++calls === 1 ? 0 : 'x'),
      });
      expect(morphPlan(SQ, TRI, { order: order as never }).order).toEqual([0]);
      expect(calls).toBe(1);
      const proto = Array.prototype as unknown as Record<number, unknown>;
      proto[0] = 0;
      try {
        buildError(
          () => morph({ order: new Array(1) as never }),
          /^morph: order\[0\] must be a non-negative integer or null, got undefined$/
        );
      } finally {
        delete proto[0];
      }
    });

    test('a length that is not a number runs none of its code', () => {
      let calls = 0;
      const length = { valueOf: () => (++calls, 1) };
      const order = new Proxy([0], {
        get: (t, k, r) => (k === 'length' ? length : Reflect.get(t, k, r)),
      });
      bindError(
        () => morphPlan(SQ, TRI, { order }),
        /the pins do not fit: order has 0 entries for 1 subpaths of from/
      );
      expect(calls).toBe(0);
    });
  });

  test('match rows are arrays of pairs of finite numbers of at least 0', () => {
    const row =
      /match\[0\] must be an array of \[from position, to position\] or null, got /;
    const entry =
      /match\[0\]\[1\] must be \[from position, to position\], two finite numbers of at least 0, got /;
    const bad = (match: unknown, re: RegExp) =>
      buildError(() => morph({ match } as never), re);
    bad(0, /match must be an array, got 0/);
    bad([0], row);
    bad([{ 0: [0, 0], length: 1 }], row);
    bad([undefined], row);
    // A hole is undefined, at each level.
    bad(new Array(1), row);
    bad([[[0, 0], , [2, 2]]], entry);
    for (const e of [
      0,
      null,
      [],
      [1],
      [1, 1, 1],
      [1, , 1],
      [1, '1'],
      [1, 1n],
      [1, null],
      [1, NaN],
      [Infinity, 1],
      [-0.001, 1],
      [1, -1],
      { 0: 1, 1: 1, length: 2 },
    ])
      bad([[[0, 0], e]], entry);
    expect(() =>
      morph({
        match: [
          null,
          [],
          [
            [0, 0],
            [1.5, 0.25],
          ],
        ],
      })
    ).not.toThrow();
    // -0 is 0, so a plan reads the same after JSON.
    const plan = morphPlan(TRI, TRI, {
      match: [
        [
          [-0, -0],
          [1, 1],
          [2, 2],
        ],
      ],
    });
    expect(Object.is(plan.match[0]![0]![0], 0)).toBe(true);
    expect(Object.is(plan.match[0]![0]![1], 0)).toBe(true);
  });

  test('host needs order; match needs no other pin', () => {
    buildError(
      () => morph({ host: { from: [null], to: [null] } }),
      /host needs order/
    );
    const { order: _o, segments: _s, ...rest } = morphPlan(SQ, TRI);
    expect(morphPlan(SQ, TRI, { match: rest.match })).toEqual(
      morphPlan(SQ, TRI)
    );
  });

  test("under orient: 'keep', a reverse is a build error, but falses pass, and a match row pins", () => {
    buildError(
      () => morph({ orient: 'keep', reverse: { from: [true], to: [false] } }),
      /reverse with orient: 'keep'/
    );
    expect(() =>
      morph({
        orient: 'keep',
        match: [null],
        reverse: { from: [false], to: [false] },
      })
    ).not.toThrow();
    const match: MorphOptions['match'] = [
      [
        [0, 0],
        [1, 0.25],
        [2, 1],
        [3, 2],
      ],
    ];
    expect(morphPlan(SQ, TRI, { orient: 'keep', match }).match).toEqual(match);
  });

  test("under orient: 'keep', match and reverse still need one entry per subpath (Astra, Sol)", () => {
    const one = 'M0 0L10 0L10 10Z';
    const reverse =
      /the pins do not fit: reverse\.(from|to) has \d entries for 1 subpaths/;
    const match = /^morphPlan: match has \d entries for 1 subpaths of from/;
    for (const [options, why] of [
      [{ orient: 'keep', match: [] }, match],
      [{ orient: 'keep', reverse: { from: [], to: [] } }, reverse],
      [
        { orient: 'keep', reverse: { from: [false], to: [false, false] } },
        reverse,
      ],
      [{ orient: 'keep', match: [null, null] }, match],
    ] as const)
      expect(() => morphPlan(one, one, options)).toThrow(why);
    expect(() =>
      morphPlan(one, one, {
        orient: 'keep',
        match: [null],
        reverse: { from: [false], to: [false] },
      })
    ).not.toThrow();
  });

  test('the options are copied: a later change does not reach the morph', () => {
    const order = [0];
    const m = morph({ order });
    order[0] = 5;
    expect(() => place(SQ, TRI, { order: [0] })).not.toThrow();
    const t = { d: SQ };
    const p = createProgram();
    expect(() =>
      p.place(fromTo(t, { d: SQ }, { d: { to: TRI, morph: m } }), { at: 0 })
    ).not.toThrow();
  });
});

describe('build errors on the tween', () => {
  const t = { d: SQ };
  test('morph must come from morph()', () => {
    buildError(
      () => to(t, { d: { to: TRI, morph: {} as never } }),
      /morph must be made by morph\(\) from tempo\/path/
    );
    // Any copy's morph() is recognised by its registered key.
    const foreign = { [morphKey]: (morph() as never)[morphKey] };
    expect(() =>
      to(t, { d: { to: TRI, morph: foreign as never } })
    ).not.toThrow();
  });
  test('with switch, map, format, space, keyframes or on a set', () => {
    buildError(
      () => to(t, { d: { to: TRI, morph: morph(), switch: 0.5 } }),
      /morph with switch/
    );
    buildError(
      () => to(t, { d: { to: TRI, morph: morph(), format: String } }),
      /morph with format/
    );
    for (const space of ['oklab', 'srgb'] as const) {
      buildError(
        () => to(t, { d: { to: TRI, morph: morph(), space } }),
        /morph with space; space mixes colours, a morph has none/
      );
    }
    buildError(
      () => to(t, { d: { to: TRI, morph: morph(), map: (v: number) => v } }),
      /morph with map/
    );
    buildError(
      () => set(t, { d: { to: TRI, morph: morph() } }),
      /morph on a set/
    );
    buildError(
      () =>
        to(t, {
          d: { to: TRI, morph: morph() },
          keyframes: [{ d: SQ }, { d: TRI }],
        }),
      /morph with object keyframes.*consecutive tweens/
    );
    buildError(
      () =>
        to(t, {
          keyframes: [{ d: { to: TRI, morph: morph() } as never }, { d: SQ }],
        }),
      /morph in an object keyframe; use consecutive tweens/
    );
  });
});

describe('bind errors', () => {
  const svg = () => {
    const host = document.createElement('div');
    host.innerHTML = `<svg><path d="${SQ}"></path></svg>`;
    document.body.append(host);
    return host.querySelector('path')!;
  };
  const tryPlace = (
    anim: Parameters<ReturnType<typeof createProgram>['place']>[0]
  ) => createProgram().place(anim, { at: 0 });

  test('only path properties', () => {
    const el = svg();
    bindError(
      () => tryPlace(to(el, { 'attr:points': { to: TRI, morph: morph() } })),
      /morph on attr:points/
    );
    bindError(
      () => tryPlace(to(el, { opacity: { to: TRI, morph: morph() } })),
      /morph on opacity/
    );
    bindError(
      () => tryPlace(to(el, { x: { to: TRI, morph: morph() } })),
      /morph takes attr:d/
    );
    bindError(
      () => tryPlace(to({ d: 5 }, { d: { to: TRI, morph: morph() } })),
      /holds number, not path data/
    );
  });

  test('ends are path data, never relative or added', () => {
    const t = { d: SQ };
    bindError(
      () => tryPlace(to(t, { d: { to: '+=10', morph: morph() } })),
      /never relative/
    );
    bindError(
      () => tryPlace(to(t, { d: { to: 5 as never, morph: morph() } })),
      /5 is not path data/
    );
    bindError(
      () => tryPlace(to(t, { d: { to: TRI, morph: morph() }, compose: 'add' })),
      /compose: 'add'/
    );
    bindError(
      () =>
        tryPlace(fromTo(t, { d: 'L0 0' }, { d: { to: TRI, morph: morph() } })),
      /from is not path data/
    );
    bindError(
      () =>
        tryPlace(fromTo(t, { d: 'M5 5' }, { d: { to: TRI, morph: morph() } })),
      /from has no subpath that draws anything/
    );
  });

  test('a coordinate outside ±1e150 once normalised is refused (P-T1)', () => {
    for (const arc of [
      'M0 0 A1 1e-160 0 0 1 0 2',
      'M0 0 A1 1e-303 0 0 1 0 2',
      'M0 -1 A1e38 1e-120 30 0 1 0 1Z',
    ]) {
      bindError(
        () => place(arc, 'M0 0 L1 0 L1 1Z'),
        /coordinate outside ±1e150/
      );
    }
  });

  test('the check refuses an over-cap end before anything is summed (P-U4)', () => {
    const { counts } = morphInternals;
    // Each refusal comes before any area is taken, of either end (Astra).
    const refused = (fn: () => unknown, re: RegExp) => {
      counts.areas = 0;
      bindError(fn, re);
      expect(counts.areas).toBe(0);
    };
    const lines =
      'M0 0' +
      Array.from({ length: 1001 }, (_, i) => ` L${i + 1} ${i % 2}`).join('');
    refused(() => place(lines, TRI), /from has 1001 segments, over the cap/);
    const tris = Array.from(
      { length: 600 },
      (_, i) => `M${i * 3} 0 L${i * 3 + 1} 0 L${i * 3 + 1} 1Z`
    ).join(' ');
    refused(() => place(TRI, tris), /to has 1800 segments, over the cap/);
    // Sol's arc names its coordinate, never a NaN area.
    refused(
      () => place('M0 -1 A1e38 1e-120 30 0 1 0 1Z', 'M0 0 L1 0 L1 1Z'),
      /coordinate/
    );
    refused(
      () => place('M0 0 L1 0 L1 1Z', 'M0 -1 A1e38 1e-120 30 0 1 0 1Z'),
      /to has a coordinate/
    );
    // Ends that pass take each subpath's area.
    counts.areas = 0;
    morphPlan(SQ, TRI);
    expect(counts.areas).toBe(2);
  });

  test('pins that do not fit, other than geometry, are bind errors', () => {
    bindError(
      () => place(SQ, TRI, { order: [0, null] }),
      /order has 2 entries/
    );
    bindError(
      () => place(SQ, TRI, { order: [1] }),
      /order names a subpath of to past/
    );
    bindError(
      () => place(SQ + sq(200, 0, 10), TRI + sq(300, 0, 10), { order: [1, 1] }),
      /order names a subpath of to twice/
    );
    const misfit = (
      a: string,
      b: string,
      match: MorphOptions['match'],
      re: RegExp,
      more: MorphOptions = {}
    ) => bindError(() => place(a, b, { match, ...more }), re);
    misfit(SQ, TRI, [], /match has 0 entries for 1 subpaths of from/);
    misfit(
      SQ + sq(200, 0, 10),
      TRI,
      [null, [[0, 0]]],
      /match\[1\]: it is on a subpath without a partner/,
      { order: [0, null] }
    );
  });
});

describe('step 1: closure within rounding (rule E)', () => {
  const positions = (span: number, n: number, seed: number) => {
    const rnd = rng(seed);
    return Array.from({ length: n }, () => [
      Math.round(rnd() * span * 100) / 100,
      Math.round(rnd() * span * 100) / 100,
    ]);
  };
  const shapes: Record<string, (x: number, y: number) => string> = {
    'square, l': (x, y) => `M${x} ${y} l30 0 l0 30 l-30 0 l0 -30`,
    'hexagon, l': (x, y) =>
      `M${x} ${y} l-10 17.3 l10 17.3 l20 0 l10 -17.3 l-10 -17.3 l-20 0`,
    'circle of two relative arcs': (x, y) =>
      `M${x} ${y} a15 15 0 1 0 30 0 a15 15 0 1 0 -30 0`,
    'square, h and v': (x, y) => `M${x} ${y} h30 v30 h-30 v-30`,
    'tilted ellipse': (x, y) =>
      `M${x} ${y} a15 7 30 1 0 25.98 15 a15 7 30 1 0 -25.98 -15`,
    'dot r 0.1': (x, y) =>
      `M${x} ${y} a0.1 0.1 0 1 0 0.2 0 a0.1 0.1 0 1 0 -0.2 0`,
    'relative cubics': (x, y) =>
      `M${x} ${y} c10.5 -20.25 30.75 -20.25 41.3 0 c-10.55 20.25 -30.8 20.25 -41.3 0`,
  };
  test.each(Object.keys(shapes))(
    "Fable's %s closes at every two-decimal position up to 1e7 (P-T3a)",
    (name) => {
      for (const span of [400, 1920, 1e5, 1e7])
        for (const [x, y] of positions(span, 100, 9))
          expect(stepOne(shapes[name]!(x!, y!))[0]!.closed).toBe(true);
    }
  );

  test('random closed polygons of relative lines close (P-T3b)', () => {
    let total = 0;
    for (const n of [3, 8, 40, 300])
      for (const [dec, span] of [
        [1, 1920],
        [3, 1e6],
        [6, 100],
      ] as const) {
        const rnd = rng(n * 7 + dec);
        const q = 10 ** dec;
        for (let i = 0; i < 20; i++) {
          const x = Math.round(rnd() * span * 100) / 100;
          const y = Math.round(rnd() * span * 100) / 100;
          let sx = 0;
          let sy = 0;
          const steps: [number, number][] = [];
          for (let j = 0; j < n - 1; j++) {
            const dx = Math.round((rnd() - 0.5) * 60 * q);
            const dy = Math.round((rnd() - 0.5) * 60 * q);
            sx += dx;
            sy += dy;
            steps.push([dx, dy]);
          }
          steps.push([-sx, -sy]);
          const d =
            `M${x} ${y} ` +
            steps
              .map(
                ([dx, dy]) =>
                  `l${(dx / q).toFixed(dec)} ${(dy / q).toFixed(dec)}`
              )
              .join(' ');
          expect(stepOne(d)[0]!.closed).toBe(true);
          total++;
        }
      }
    expect(total).toBe(240);
  });

  test("SVGO's circle with Z is 4 segments at every HD position (P-T3c)", () => {
    for (const r0 of [30.25, 0.7, 5.5]) {
      const rnd = rng(5);
      let fifths = 0;
      for (let i = 0; i < 300; i++) {
        const x = Math.round(rnd() * 192000) / 100;
        const y = Math.round(rnd() * 108000) / 100;
        const d = `M${x} ${y} a${r0} ${r0} 0 1 0 ${2 * r0} 0 a${r0} ${r0} 0 1 0 ${-2 * r0} 0 Z`;
        if (normalisePath(d)![0]!.segs.length === 5) fifths++;
        const sp = stepOne(d)[0]!;
        expect(sp.segs.length).toBe(4);
        expect(sp.closed).toBe(true);
      }
      // The normaliser alone gives some a fifth segment of rounding.
      expect(fifths).toBeGreaterThan(0);
    }
  });

  test('thin and tiny shapes keep their closing side, and are open without Z (P-T3d)', () => {
    const W = 1e10;
    const c45 = Math.SQRT1_2;
    const rot = (pts: number[][]) =>
      pts.map(([x, y]) => [x! * c45 - y! * c45, x! * c45 + y! * c45]);
    const P = (pts: number[][], z: boolean) =>
      'M' + pts.map((p) => p.join(' ')).join(' L') + (z ? ' Z' : '');
    const rect = [
      [0, 0],
      [W, 0],
      [W, 1],
      [0, 1],
    ];
    const astraIn = [
      [0, 0],
      [1e12, 0],
      [1e12, 500],
      [0, 500],
    ];
    const hair = [
      [0, 0],
      [1e6, 0],
      [1e6, 1e-4],
      [0, 1e-4],
    ];
    for (const d of [
      P(rect, true),
      P(rot(rect), true),
      P(astraIn, true),
      P(hair, true),
    ]) {
      const sp = stepOne(d)[0]!;
      expect([sp.segs.length, sp.closed]).toEqual([4, true]);
    }
    for (const d of [P(rect, false), P(hair, false)]) {
      const sp = stepOne(d)[0]!;
      expect([sp.segs.length, sp.closed]).toEqual([3, false]);
    }
    for (const d of [
      'M1000 1000 L1000.000000000001 1000 L1000.000000000001 1000.000000000001 L1000 1000.000000000001 Z',
      'M1000 1000 l1e-12 0 l0 1e-12 l-1e-12 0 Z',
    ]) {
      expect(stepOne(d)[0]!.segs.length).toBe(4);
    }
  });

  test('a lone M is dropped; M x y Z is one zero-length segment, closed', () => {
    const sps = stepOne('M5 5 M10 10 Z M0 0 L1 0');
    expect(sps.map((s) => [s.segs.length, s.closed, s.z])).toEqual([
      [1, true, true],
      [1, false, false],
    ]);
  });
});

describe('the coordinate bound and the host clamp', () => {
  const big = (s: number): PathValue => ({
    type: 'path',
    css: null,
    subpaths: [
      {
        segs: [
          [-s, -s, s, -s, s, -s, s, -s],
          [s, -s, s, s, s, s, s, s],
          [s, s, -s, s, -s, s, -s, s],
          [-s, s, -s, -s, -s, -s, -s, -s],
        ],
        z: true,
        closed: true,
      },
    ],
  });
  test('paths at ±1e150 pair with every number finite; past it, refused (P-T1)', () => {
    const ring =
      'M0 0' +
      Array.from({ length: 999 }, (_, i) => ` L${i + 1} ${(i * 7) % 13}`).join(
        ''
      );
    const { pg } = pairOf(big(1e150), ring.replace(/^M0 0/, 'M0 0'));
    for (const p of [0.5, 1.37, -0.37])
      expect(frameAt(pg, p)).not.toMatch(/Infinity|NaN/);
    expect(() => pairOf(big(1.1e150), TRI)).toThrow(/outside ±1e150/);
  });

  test("Astra's, Sol's and Fable's pinned hosts put P on the host partner's box (P-T2)", () => {
    const P = (pg: ReturnType<typeof pairOf>['pg']) => {
      const lone = (
        pg as never as {
          pairs: {
            lone: string;
            f: { segs: number[][] };
            t: { segs: number[][] };
          }[];
        }
      ).pairs.find((q) => q.lone)!;
      return (lone.lone === 'from' ? lone.t : lone.f).segs[0]!.slice(0, 2);
    };
    const a = morphPlan('M0 0 L3 0 M1 0 L2 0', 'M0 0 L1e10 0');
    const pa = pairOf('M0 0 L1e-300 0 M1 0 L2 0', 'M0 0 L1e10 0', a);
    expect(pa.dropped).toBe(null);
    expect(P(pa.pg)).toEqual([1e10, 0]);
    expect(frameAt(pa.pg, 0.5)).not.toMatch(/Infinity|NaN/);
    const s = morphPlan('M0 0 L2 0 M1 0 L2 0', 'M0 0 L1 0', {
      orient: 'keep',
      order: [0, null],
    });
    const ps = pairOf('M0 0 L1e-310 0 M1 0 L2 0', 'M0 0 L1 0', s);
    expect(P(ps.pg)).toEqual([1, 0]);
    const from = `${sq(0, 0, 100)} ${sq(200, 200, 1e-3)} ${sq(40, 40, 10)}`;
    const to_ = `${sq(0, 0, 100)} ${sq(300, 0, 50)}`;
    const f = morphPlan(from, to_, { order: [0, 1, null] });
    const pf = pairOf(from, to_, {
      ...f,
      host: { from: [null, null, 1], to: f.host.to },
    });
    expect(P(pf.pg)).toEqual([300, 0]);
  });

  test("a hole without a partner collapses into its host's partner (§4.5)", () => {
    const { pg } = pairOf(
      sq(0, 0, 100) + sq(30, 30, 40, false),
      sq(200, 0, 100)
    );
    expect(pg.plan.host).toEqual({ from: [null, 0], to: [null] });
    const lone = (pg as never as { pairs: { t: { segs: number[][] } }[] })
      .pairs[1]!;
    expect(lone.t.segs[0]!.slice(0, 2)).toEqual([250, 50]);
  });
});

describe('step 3: equal pieces', () => {
  test('a line cut into three is cut at its thirds', () => {
    const { pg } = pairOf('M0 0 L90 0', 'M0 10 L10 10 L20 10 L30 10');
    expect(pg.plan.match).toEqual([
      [
        [0, 0],
        [1 / 3, 1],
        [2 / 3, 2],
      ],
    ]);
    const cut = (pg as never as { pairs: { f: { segs: number[][] } }[] })
      .pairs[0]!.f.segs;
    expect(cut[1]![0]).toBeCloseTo(30, 9);
    expect(cut[2]![0]).toBeCloseTo(60, 9);
  });

  test("Astra's cusp cubic is cut at 499,000, measured between its cusps (P-R11)", () => {
    const { pg } = pairOf(
      'M1 0 C-665.6666666666666 0 332001 0 998001 0',
      'M0 10 L500000 10 L998001 10'
    );
    const cut = (pg as never as { pairs: { f: { segs: number[][] } }[] })
      .pairs[0]!.f.segs;
    expect(Math.abs(cut[1]![0]! - 499000)).toBeLessThan(1e-6);
  });

  test('ends scaled by a power of two are cut at the scaled places', () => {
    // The length tolerances are relative to the path's size, so the cuts
    // scale exactly from 2⁻¹⁶⁰ to 2¹⁰⁰. With them in user units, at 2⁻¹⁶⁰
    // the cuts moved by up to a few percent of the cubic's size.
    const from = (k: number) =>
      `M0 0 C${-200 * k} ${-200 * k} ${-100 * k} ${-300 * k} ${300 * k} ${900 * k}` +
      ` C${400 * k} ${600 * k} ${100 * k} ${400 * k} ${50 * k} ${50 * k} Z`;
    const to = (k: number) =>
      'M0 0' +
      Array.from(
        { length: 11 },
        (_, i) => ` L${(i + 1) * 30 * k} ${(i % 3) * 40 * k}`
      ).join('') +
      ' Z';
    const cuts = (k: number) =>
      // Under 'keep', whose pieces are of equal length, as an open pair's.
      (
        pairOf(from(k), to(k), { orient: 'keep' }).pg as never as {
          pairs: { f: { segs: number[][] } }[];
        }
      ).pairs[0]!.f.segs;
    const ref = cuts(1);
    expect(ref.length).toBe(12);
    for (let n = -160; n <= 100; n += 20) {
      const k = 2 ** n;
      const got = cuts(k);
      expect(got.length, `2^${n}`).toBe(ref.length);
      got.forEach((seg, i) =>
        seg.forEach((v, j) =>
          expect(
            Math.abs(v / k - ref[i]![j]!),
            `2^${n} piece ${i}`
          ).toBeLessThanOrEqual(1e-12)
        )
      );
    }
  });

  test('a subpath of only zero-length segments reaches any count', () => {
    const seven = 'M0 0 L1 0 L2 0 L3 1 L2 2 L1 2 L0 1 Z';
    const { pg } = pairOf('M5 5 Z', seven);
    expect(pg.plan.match[0]).toEqual(
      Array.from({ length: 7 }, (_, i) => [i / 7, i])
    );
    expect(frameAt(pg, 0.5)).not.toMatch(/NaN/);
  });

  test("Sol's 1.77e-7 cubic cut into 1,000 ordered pieces (P-S4)", () => {
    const s = [
      -8.829115615226328e-8, -3.462235433980822e-8, -9.49671808630228e-9,
      5.138724748976528e-8, 9.731618165969849e-8, -3.5495328344404695e-8,
      3.0711656156927346e-8, 6.255415081977844e-9,
    ];
    const from = `M${s[0]} ${s[1]} C${s.slice(2).join(' ')}`;
    const lines =
      'M0 0' +
      Array.from({ length: 1000 }, (_, i) => ` L${i + 1} ${i % 2}`).join('');
    const { pg } = pairOf(from, lines);
    const pieces = (pg as never as { pairs: { f: { segs: number[][] } }[] })
      .pairs[0]!.f.segs;
    expect(pieces.length).toBe(1000);
    // With the length tolerances relative to the cubic's size, every piece
    // is a thousandth of it within 1e-9 (measured 4.4e-10), so none is of
    // one point, and they sum to its length within 1e-14 (measured
    // 1.2e-15). With them in user units, 27 pieces were of one point and
    // the sum 0.014% over.
    const L = segmentLength(s as never);
    let total = 0;
    for (let i = 0; i < pieces.length; i++) {
      const l = segmentLength(pieces[i] as never);
      expect(Math.abs(l / (L / 1000) - 1), `piece ${i}`).toBeLessThan(1e-9);
      total += l;
      if (i > 0)
        expect(pieces[i]!.slice(0, 2)).toEqual(pieces[i - 1]!.slice(6, 8));
    }
    expect(Math.abs(total / L - 1)).toBeLessThan(1e-14);
  });
});

describe('step 4: direction and the filled region', () => {
  test('exact collinearity', () => {
    const straight = (d: string) => checkOf(d, 'M0 0 L1 0').F[0]!.straight;
    expect(straight('M4 4 L20 20')).toBe(true); // thirds exact
    expect(straight('M0 0 L10 0 L5 0')).toBe(true); // on an axis
    expect(straight('M3 7 L11 2')).toBe(false); // thirds rounded
    expect(straight('M5 5 Z')).toBe(true); // one point
    // A near-straight subpath joins its unit under nonzero.
    const near = 'M10 10 L90 10.000001 L10 10.000002 Z';
    const ck = checkOf(sq(0, 0, 100) + near, 'M0 0 L1 0');
    expect(ck.F[1]!.straight).toBe(false);
    expect(ck.unitF).toEqual([0, 0]);
    const ck2 = checkOf(sq(0, 0, 100) + 'M10 10 L50 10', 'M0 0 L1 0');
    expect(ck2.unitF).toEqual([0, 1]);
  });

  test('hole to solid: no end changes its region, the hole closes (P-M2)', () => {
    const outer = 'M20 20 L180 20 L180 180 L20 180 Z';
    const hole = outer + 'M60 60 L60 140 L140 140 L140 60 Z';
    const solid = outer + 'M60 60 L140 60 L140 140 L60 140 Z';
    const n = pairOf(hole, solid);
    expect(n.pg.plan.reverse).toEqual({
      from: [false, false],
      to: [false, false],
    });
    // The inner square shrinks to a diagonal by half way.
    expect(Math.abs(signedAreas(frameAt(n.pg, 0.5))[1]!)).toBeLessThan(1e-9);
    const e = pairOf(hole, solid, { fillRule: 'evenodd' });
    expect(e.pg.plan.reverse.to).toEqual([false, true]);
  });

  test('a smile to a frown keeps its length; drawn back it is reversed (P-M3)', () => {
    const smile = 'M20 80 Q100 160 180 80';
    for (const frown of [
      'M20 120 Q100 40 180 120',
      'M180 120 Q100 40 20 120',
    ]) {
      const { pg } = pairOf(smile, frown);
      expect(pg.plan.reverse.to).toEqual([frown.startsWith('M180')]);
      expect(lengths(frameAt(pg, 0.5))[0]).toBeCloseTo(160, 0);
    }
  });

  test('a line to the reversed line keeps its length, at the origin and at 1e7 (P-M3, P-R2)', () => {
    for (const to_ of ['M100 50 L0 50', 'M10000100 0 L10000000 0']) {
      const { pg } = pairOf('M0 0 L100 0', to_);
      expect(pg.plan.reverse.to).toEqual([true]);
      for (const p of [0.25, 0.5, 0.75])
        expect(lengths(frameAt(pg, p))[0]).toBeCloseTo(100, 6);
    }
  });

  test("two dots to a ring and back are each other's reverse (P-R8)", () => {
    const dots = sq(20, 100, 60) + sq(160, 100, 40);
    const ring = sq(40, 40, 160) + sq(90, 90, 60, false);
    const ps = [0, 0.25, 0.5, 0.75, 1];
    const second = (a: string, b: string) => {
      const { pg } = pairOf(a, b);
      return ps.map((p) => signedAreas(frameAt(pg, p))[1]);
    };
    const there = second(dots, ring);
    const back = second(ring, dots);
    [-1600, -2025, -2500, -3025, -3600].forEach((a, i) => {
      expect(there[i]).toBeCloseTo(a, 6);
      expect(back[4 - i]).toBeCloseTo(a, 6);
    });
  });

  test('figure eights and lines closed by Z count no area, wherever they are (rule Z, P-R1)', () => {
    const f3 = (v: number) => +v.toFixed(3);
    const eightQuarter = (x: number, y: number, r: number) => {
      const p = (a: number, b: number) => `${f3(x + a)} ${f3(y + b)}`;
      return `M${p(0, 0)} A${r} ${r} 0 0 1 ${p(r, -r)} A${r} ${r} 0 0 1 ${p(2 * r, 0)} A${r} ${r} 0 0 0 ${p(3 * r, r)} A${r} ${r} 0 0 0 ${p(4 * r, 0)} A${r} ${r} 0 0 0 ${p(3 * r, -r)} A${r} ${r} 0 0 0 ${p(2 * r, 0)} A${r} ${r} 0 0 1 ${p(r, r)} A${r} ${r} 0 0 1 ${p(0, 0)} Z`;
    };
    const eightCubic = (x: number, y: number) => {
      const p = (a: number, b: number) => `${f3(x + a)} ${f3(y + b)}`;
      return `M${p(0, 0)} C${p(30, 40)} ${p(70, 40)} ${p(100, 0)} C${p(130, -40)} ${p(170, -40)} ${p(200, 0)} C${p(170, 40)} ${p(130, 40)} ${p(100, 0)} C${p(70, -40)} ${p(30, -40)} ${p(0, 0)} Z`;
    };
    const rnd = rng(11);
    for (let i = 0; i < 200; i++) {
      const x = Math.round(rnd() * 4000) / 10;
      const y = Math.round(rnd() * 4000) / 10;
      expect(stepOne(eightQuarter(x, y, 25))[0]!.area).toBe(0);
      expect(stepOne(eightCubic(x, y))[0]!.area).toBe(0);
      const p = () => Math.round(rnd() * 2000) / 10;
      const line = `M${p()} ${p()} L${p()} ${p()} Z`;
      expect(stepOne(line)[0]!.area).toBe(0);
      expect(
        morphPlan('M10 10 L90 10 L90 90 L10 90 Z', line).reverse.to
      ).toEqual([false]);
    }
    // Under an ulp in the trig, one decision: least squares every time.
    const ellipse =
      'M20 100 A80 40 0 0 1 100 60 A80 40 0 0 1 180 100 A80 40 0 0 1 100 140 A80 40 0 0 1 20 100 Z';
    const eight = eightQuarter(20.3, 80.7, 25);
    const dirs = hist(
      underUlp(100, () => JSON.stringify(morphPlan(ellipse, eight).reverse))
    );
    expect(dirs.size).toBe(1);
  });
});

describe('ties and order', () => {
  test('two equal circles of arcs pair by document order under an ulp (P-R3, P-S1)', () => {
    const rnd = rng(3);
    const half = (x: number, y: number, r: number) =>
      `M${x} ${y} A${r} ${r} 0 1 0 ${+(x + 2 * r).toFixed(2)} ${y} A${r} ${r} 0 1 0 ${x} ${y} Z`;
    const pos = () => Math.round(rnd() * 192000) / 100;
    for (let i = 0; i < 20; i++) {
      const a = half(pos(), pos(), 30.25) + ' ' + half(pos(), pos(), 30.25);
      const b = half(pos(), pos(), 30.25) + ' ' + half(pos(), pos(), 30.25);
      const plans = underUlp(10, () => morphPlan(a, b), i);
      for (const pl of plans) {
        expect(pl.order).toEqual([0, 1]);
        expect(pl.segments).toEqual({ from: [4, 4], to: [4, 4] });
      }
    }
  });

  test('untied areas pair the same whatever the subpaths order', () => {
    const A = [sq(0, 0, 100), sq(200, 0, 50), circ(400, 50, 20)];
    const B = [sq(0, 300, 80), sq(300, 300, 30), circ(500, 300, 45)];
    const base = morphPlan(A.join(' '), B.join(' '));
    const perm = [2, 0, 1];
    const re = morphPlan(perm.map((i) => A[i]).join(' '), B.join(' '));
    perm.forEach((i, k) => expect(re.order[k]).toBe(base.order[i]));
  });
});

describe('plans', () => {
  const replay = (a: string, b: string, opts = {}) => {
    const auto = pairOf(a, b, opts);
    const plan = JSON.parse(JSON.stringify(auto.pg.plan)) as MorphPlan;
    const pinned = pairOf(a, b, plan);
    expect(pinned.dropped).toBe(null);
    for (const p of [0.25, 0.5, 0.75])
      expect(frameAt(pinned.pg, p)).toBe(frameAt(auto.pg, p));
    return plan;
  };

  test('a plan passed back reproduces the pairing, under each fillRule and keep (P-S9)', () => {
    const R = rng(9);
    let rowOnReversed = 0;
    for (let i = 0; i < 120; i++) {
      const a = opusShape(R);
      const b = opusShape(R);
      for (const opts of [
        {},
        { fillRule: 'evenodd' },
        { fillRule: 'none' },
        { orient: 'keep' },
      ] as const) {
        const pl = replay(a, b, opts);
        if (
          pl.match.some(
            (row, fi) =>
              row !== null &&
              (pl.reverse.from[fi] || pl.reverse.to[pl.order[fi]!])
          )
        )
          rowOnReversed++;
      }
    }
    // A row's positions count the reversed side's segments.
    expect(rowOnReversed).toBeGreaterThan(0);
  });

  test("Astra's host under an ulp: automatic varies, the plan gives one point (P-S6)", () => {
    const circle =
      'M70 70 A100 100 30 0 1 -70 70 A100 100 30 0 1 -70 -70 A100 100 30 0 1 70 -70 A100 100 30 0 1 70 70 Z';
    const top = stepOne(circle)[0]!.box[3];
    const from = `${circle} M0 ${top - 10} L10 ${top - 10} L10 ${top} L0 ${top} Z`;
    const to_ = 'M900 -100 L1100 -100 L1100 100 L900 100 Z';
    const pt = (opts: object) => {
      const { pg } = pairOf(from, to_, opts);
      const lone = (
        pg as never as { pairs: { lone: string; t: { segs: number[][] } }[] }
      ).pairs[1]!;
      return lone.t.segs[0]!.slice(0, 2)
        .map((x) => +x.toFixed(4))
        .join(',');
    };
    const plan = morphPlan(from, to_, { order: [0, null] });
    expect(
      hist(underUlp(100, () => pt({ order: [0, null] }))).size
    ).toBeGreaterThan(1);
    expect(hist(underUlp(100, () => pt(plan))).size).toBe(1);
  });

  test('a geometry misfit drops every pin and warns; segments first, then closure, then reverse', () => {
    const closed4 = 'M0 0 L10 0 L10 10 L0 10 L0 0';
    const open4 = 'M0 0 L10 0 L10 10 L0 10 L0 1';
    const planC = morphPlan(closed4, TRI);
    const c = pairOf(open4, TRI, planC);
    expect(c.dropped).toMatch(/closure differs/);
    expect(c.pg.plan).toEqual(morphPlan(open4, TRI));
    // Segments and closure both differ: segments are named.
    const s = pairOf('M0 0 L10 0 L10 10', TRI, planC);
    expect(s.dropped).toMatch(/segment counts differ/);
    // A reverse that splits a unit (P-S7): an evenodd plan replayed under nonzero.
    const outer = 'M20 20 L180 20 L180 180 L20 180 Z';
    const hole = outer + 'M60 60 L60 140 L140 140 L140 60 Z';
    const solid = outer + 'M60 60 L140 60 L140 140 L60 140 Z';
    const eo = morphPlan(hole, solid, { fillRule: 'evenodd' });
    const r = pairOf(hole, solid, { ...eo, fillRule: 'nonzero' });
    expect(r.dropped).toMatch(/reverse splits a unit/);
    // Segments and a splitting reverse: segments are named.
    const rs = pairOf(hole, solid, {
      ...eo,
      fillRule: 'nonzero',
      segments: { from: [4, 5], to: [4, 4] },
    });
    expect(rs.dropped).toMatch(/segment counts differ/);
  });

  test('orient and fillRule stay after a drop', () => {
    const keep = morphPlan(SQ, TRI, { orient: 'keep' });
    const r = pairOf(TRI, SQ, keep);
    expect(r.dropped).not.toBe(null);
    expect(r.pg.plan.orient).toBe('keep');
    const eo = morphPlan(SQ, TRI, { fillRule: 'evenodd' });
    expect(pairOf(TRI, SQ, eo).pg.plan.fillRule).toBe('evenodd');
  });

  test('morphPlan given pins that drop returns the automatic plan, without warning', () => {
    const planC = morphPlan('M0 0 L10 0 L10 10 L0 10 L0 0', TRI);
    const warnings: unknown[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => warnings.push(a);
    try {
      expect(morphPlan('M0 0 L10 0 L10 10 L0 10 L0 1', TRI, planC)).toEqual(
        morphPlan('M0 0 L10 0 L10 10 L0 10 L0 1', TRI)
      );
    } finally {
      console.warn = orig;
    }
    expect(warnings).toEqual([]);
  });

  test('morphPlan throws what the bind would, and reads path() with a rule', () => {
    expect(() => morphPlan('M5 5', TRI)).toThrow(/no subpath/);
    expect(caught(() => morphPlan('M5 5', TRI)).code).toBe('bind');
    expect(
      morphPlan(`path(evenodd, '${SQ}')`, `path(evenodd, "${TRI}")`).fillRule
    ).toBe('evenodd');
    expect(() => morphPlan(`path(evenodd, '${SQ}')`, `path("${TRI}")`)).toThrow(
      /fill rules differ/
    );
    // One path() end and one bare: the rules cannot be compared (Opus N6, Fable N7).
    for (const [a, b] of [
      [`path(evenodd, "${SQ}")`, TRI],
      [SQ, `path("${TRI}")`],
    ])
      expect(() => morphPlan(a!, b!)).toThrow(
        /one end is a path\(\) and the other path data/
      );
  });

  test("the cap is counted after the fit (Opus's rings, P-U3)", () => {
    const ring = (cx: number, cy: number, r: number, n: number) =>
      'M' +
      Array.from(
        { length: n },
        (_, i) =>
          `${(cx + r * Math.cos((2 * Math.PI * i) / n)).toFixed(3)} ${(cy + r * Math.sin((2 * Math.PI * i) / n)).toFixed(3)}`
      ).join(' L') +
      ' Z';
    const f = ring(100, 100, 80, 600) + ' ' + ring(300, 100, 5, 10);
    const t = ring(100, 300, 80, 600) + ' ' + ring(300, 300, 5, 10);
    const written = (pl: MorphPlan) =>
      pl.order.reduce<number>(
        (a, j, i) =>
          a +
          Math.max(pl.segments.from[i]!, j === null ? 0 : pl.segments.to[j]!),
        0
      );
    expect(written(morphPlan(f, t))).toBe(610);
    bindError(
      () => place(f, t, { order: [1, 0] }),
      /1200 segments, over the cap/
    );
    const stale = pairOf(f, t, {
      order: [1, 0],
      segments: { from: [599, 10], to: [600, 10] },
    });
    expect(stale.dropped).toMatch(/segment counts differ/);
    expect(written(stale.pg.plan)).toBe(610);
  });
});

describe('a capture between the ends is taken as already normalised (P-U6)', () => {
  test("Fable's square at 0.97 keeps 4 segments, and the next morph cuts nothing", () => {
    const A = 'M1406.97 522.33l30 0l0 30l-30 0l0 -30z';
    const B = 'M1406.97 2.06l30 0l0 30l-30 0l0 -30z';
    const C = 'M100 100L160 100L160 160L100 160Z';
    const cap = heldAt(pairOf(A, B).pg, 0.97);
    expect(stepOne(cap).map((s) => [s.segs.length, s.closed])).toEqual([
      [4, true],
    ]);
    const next = morphPlan(A, B) && pairOf(cap, C).pg.plan;
    expect(next.match).toEqual([
      [
        [0, 0],
        [1, 1],
        [2, 2],
        [3, 3],
      ],
    ]);
    // Read as path data at full precision, it would have a fifth segment.
    const s = cap.subpaths[0]!;
    const asData =
      `M${s.segs[0]![0]} ${s.segs[0]![1]}` +
      s.segs.map((c) => `C${c.slice(2).join(' ')}`).join('');
    expect(normalisePath(asData + 'Z')![0]!.segs.length).toBe(5);
  });

  test('a mixed pair captured at 1e-15 is open, as written', () => {
    const { pg } = pairOf(
      'M0 0 L100 0 L100 100 L0 100 Z',
      'M0 200 L100 200 L100 300 L0 300'
    );
    for (const p of [1e-15, 1e-9, 0.5]) {
      const sp = stepOne(heldAt(pg, p))[0]!;
      expect([sp.closed, sp.z]).toEqual([false, false]);
    }
  });

  test('a partner-less hole is in a capture before its point end, closed, and absent at and past it', () => {
    const ring = 'M0 0 L100 0 L100 100 L0 100 Z M30 30 L30 70 L70 70 L70 30 Z';
    const disc = 'M200 0 L300 0 L300 100 L200 100 Z';
    const { pg } = pairOf(ring, disc);
    const shape = (p: number) =>
      stepOne(heldAt(pg, p)).map((s) => [s.segs.length, s.closed, s.z]);
    expect(shape(0.5)).toEqual([
      [4, true, true],
      [4, true, true],
    ]);
    expect(shape(-0.1)).toEqual([
      [4, true, true],
      [4, true, true],
    ]);
    expect(shape(1)).toEqual([[4, true, true]]);
    expect(shape(1.1)).toEqual([[4, true, true]]);
  });

  test("a capture of a capture keeps its pairing's structure, and its plan replays", () => {
    const ring = 'M0 0 L100 0 L100 100 L0 100 Z M30 30 L30 70 L70 70 L70 30 Z';
    const disc = 'M200 0 L300 0 L300 100 L200 100 Z';
    const tri = 'M0 0 L60 0 L30 50 Z';
    const circle =
      'M150 100 A50 50 0 0 1 100 150 A50 50 0 0 1 50 100 A50 50 0 0 1 100 50 A50 50 0 0 1 150 100 Z';
    const c1 = heldAt(pairOf(ring, disc).pg, 0.4);
    const second = pairOf(c1, tri).pg;
    const c2 = heldAt(second, 0.3);
    const third = pairOf(c2, circle).pg;
    // One segment per entry of the second pairing's row; the hole has none.
    expect(third.plan.segments.from).toEqual([second.plan.match[0]!.length, 4]);
    expect(third.plan.closed.from.every(Boolean)).toBe(true);
    const re = pairOf(c2, circle, JSON.parse(JSON.stringify(third.plan)));
    expect(re.dropped).toBe(null);
    expect(frameAt(re.pg, 0.5)).toBe(frameAt(third, 0.5));
  });
});

describe('a negative arc radius (SVG 2, B.2.5)', () => {
  // Drawn and paired by its absolute value, so every frame between the
  // ends is its positive twin's.
  const twins: [string, string][] = [
    ['M0 0 A-50 50 0 0 1 100 0 Z', 'M0 0 A50 50 0 0 1 100 0 Z'],
    ['M0 0 A50 -30 0 1 0 100 0 Z', 'M0 0 A50 30 0 1 0 100 0 Z'],
    ['M0 0 a-40-20 30 0 1 100 0 L50 80 Z', 'M0 0 a40 20 30 0 1 100 0 L50 80 Z'],
  ];
  test.each(twins)('%s morphs as %s does', (neg, pos) => {
    for (const [a, b] of [
      [neg, SQ],
      [TRI, neg],
    ] as const) {
      const signed = place(a, b);
      const twin = place(a === neg ? pos : a, b === neg ? pos : b);
      const ts = [...signed.sample(0).keys()][0]!;
      const tt = [...twin.sample(0).keys()][0]!;
      for (let T = 50; T < 1000; T += 50) {
        const f = formatValue(signed.sample(T).get(ts)!.get('d') as PathValue);
        expect(f).toBe(
          formatValue(twin.sample(T).get(tt)!.get('d') as PathValue)
        );
      }
    }
  });
});

describe('writing', () => {
  test('ends are written as given, between them M, C and Z at 6 decimals', () => {
    const p = place(SQ, TRI);
    const t = [...p.sample(0).keys()][0]!;
    const at = (T: number) => p.sample(T).get(t)!.get('d') as { text?: string };
    expect(at(0).text).toBe(SQ);
    expect(at(1000).text).toBe(TRI);
    const mid = at(500) as PathValue;
    expect(mid.type).toBe('path');
    expect(formatValue(mid)).toBe(frameAt(pairOf(SQ, TRI).pg, 0.5));
    // One segment per entry of the plan's row.
    expect(morphPlan(SQ, TRI).match[0]).toHaveLength(5);
    expect(formatValue(mid)).toMatch(/^M[-\d. ]+(C[-\d. ]+){5}Z$/);
    for (const n of formatValue(mid).match(/-?[\d.]+/g)!)
      expect(n.split('.')[1]?.length ?? 0).toBeLessThanOrEqual(6);
  });

  test('Z only when both partners end in Z', () => {
    const { pg } = pairOf(SQ, 'M0 0 L100 0 L100 100 L0 100');
    expect(frameAt(pg, 0.5)).not.toContain('Z');
    expect(frameAt(pairOf(SQ, TRI).pg, 0.5).endsWith('Z')).toBe(true);
  });

  test('partner-less subpaths are left out at and past their point end', () => {
    const two = 'M0 0 L10 0 L10 10 Z M50 50 L60 50 L60 60 Z';
    const one = 'M0 0 L20 0 L20 20 Z';
    const there = pairOf(two, one).pg;
    expect(frameAt(there, 0.999).match(/M/g)!.length).toBe(2);
    expect(frameAt(there, 1.05).match(/M/g)!.length).toBe(1);
    const back = pairOf(one, two).pg;
    expect(frameAt(back, 0.001).match(/M/g)!.length).toBe(2);
    expect(frameAt(back, -0.05).match(/M/g)!.length).toBe(1);
  });

  test('a timeline of consecutive morphs, each with its own options', () => {
    const t = { d: SQ };
    const tl = timeline()
      .add(
        fromTo(t, { d: SQ }, { d: { to: TRI, morph: morph() }, duration: 100 })
      )
      .add(
        to(t, {
          d: { to: circ(50, 50, 40), morph: morph({ fillRule: 'none' }) },
          duration: 100,
        })
      );
    const p = createProgram();
    p.place(tl, { at: 0 });
    expect((p.sample(150).get(t)!.get('d') as PathValue).type).toBe('path');
  });
});
