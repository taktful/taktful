import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createProgram,
  formatValue,
  fromTo,
  repeat,
  reverse,
  set,
  TempoError,
  to,
  type Program,
  type Value,
} from '../src/index.ts';
import { BASELINE } from '../src/model.ts';
import { Reference } from './support/reference.ts';
import { close, value } from './support/helpers.ts';

// Value maps (§4.3): ends, fills, zero duration, reverse, fractional
// repeats, captures, failures, the build and bind rules and `unit`.

const lin = { ease: 'linear' } as const;
const sq = (v: number) => v * v;

function el(html = '<div></div>'): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  const e = host.firstElementChild as HTMLElement;
  document.body.append(e);
  return e;
}

afterEach(() => {
  document.body.innerHTML = '';
});

function code(fn: () => unknown): { code: string; message: string } {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(TempoError);
    return { code: (e as TempoError).code, message: (e as Error).message };
  }
  throw new Error('expected an error');
}

function buildError(fn: () => unknown, pattern: RegExp): void {
  const e = code(fn);
  expect(e.code).toBe('build');
  expect(e.message).toMatch(pattern);
}

function bindError(fn: () => unknown, pattern: RegExp): void {
  const e = code(fn);
  expect(e.code).toBe('bind');
  expect(e.message).toMatch(pattern);
}

/** The value on the library and on the reference evaluator, which must agree. */
function both(p: Program, T: number, target: object, ch = 'x'): unknown {
  const lib = value(p, T, target, ch);
  const ref = new Reference(p.core).sample(T);
  const chan = [...ref.keys()].find(
    (c) => c.target === target && c.name === ch
  );
  const rv = chan ? ref.get(chan)! : undefined;
  if (lib === 'baseline' || lib === undefined) {
    expect(rv === undefined || rv === BASELINE).toBe(true);
    return lib;
  }
  expect(rv).not.toBe(BASELINE);
  expect(formatValue(rv as Value)).toBe(
    formatValue(p.sample(T).get(target)!.get(ch) as Value)
  );
  return lib;
}

function sampled(p: Program, T: number, t: object, ch: string): string {
  const v = p.sample(T).get(t)?.get(ch);
  return v === undefined
    ? 'missing'
    : v === 'baseline'
      ? 'baseline'
      : formatValue(v as Value);
}

describe('the value is map(parameter, i, n) (§4.3)', () => {
  test('the parameter is interpolated with the ease, the map gives the value', () => {
    const o = { x: 7 };
    const p = createProgram();
    p.place(
      to(o, { x: { from: 0, to: 10, map: sq }, duration: 1000, ...lin }),
      { at: 0 }
    );
    close(both(p, 250, o), 6.25);
    close(both(p, 500, o), 25);
    p.place(
      to(o, {
        x: { from: 0, to: 10, map: sq, ease: 'inQuad' },
        duration: 1000,
      }),
      { at: 2000 }
    );
    // inQuad(0.5) = 0.25: the parameter is 2.5.
    close(both(p, 2500, o), 6.25);
  });

  test('i and n are the target index and count, fixed at bind; never the target', () => {
    const os = [{ x: 0 }, { x: 0 }, { x: 0 }];
    const seen: unknown[][] = [];
    const p = createProgram();
    p.place(
      to(os, {
        x: {
          from: 0,
          to: 1,
          map: (...args: unknown[]) => {
            seen.push(args);
            const [v, i, n] = args as number[];
            return v! + i! * 10 + n! * 100;
          },
        },
        duration: 1000,
        ...lin,
      }),
      { at: 0 }
    );
    close(both(p, 500, os[2]!), 0.5 + 20 + 300);
    close(both(p, 500, os[0]!), 0.5 + 300);
    expect(seen.every((a) => a.length === 3)).toBe(true);
  });

  test('function ends are resolved at bind, per target', () => {
    const os = [{ x: 0 }, { x: 0 }];
    const p = createProgram();
    p.place(
      to(os, {
        x: { from: 0, to: (_t: unknown, i: number) => (i + 1) * 10, map: sq },
        duration: 1000,
        ...lin,
      }),
      { at: 0 }
    );
    close(both(p, 1000, os[0]!), 100);
    close(both(p, 1000, os[1]!), 400);
  });
});

describe('ends and fills (§4.3)', () => {
  test('ends and fills show map(from) and map(to), computed at bind; evaluation does not call the map there', () => {
    const o = { x: 7 };
    let calls = 0;
    const map = (v: number) => {
      calls++;
      return v * 3 + 1;
    };
    const p = createProgram();
    p.place(
      to(o, { x: { from: 2, to: 5, map }, duration: 1000, ...lin, delay: 100 }),
      { at: 0 }
    );
    calls = 0;
    // Before the start (an authored start fills backwards), at the start, at
    // the end and after it.
    for (const T of [0, 50, 100, 1100, 5000]) both(p, T, o);
    expect(calls).toBe(0);
    close(value(p, 50, o, 'x'), 7);
    close(value(p, 100, o, 'x'), 7);
    close(value(p, 1100, o, 'x'), 16);
    close(value(p, 5000, o, 'x'), 16);
    both(p, 600, o);
    expect(calls).toBeGreaterThan(0);
  });

  test("fill: 'none' lets go at the end", () => {
    const o = { x: 7 };
    const p = createProgram();
    p.place(
      to(o, {
        x: { from: 0, to: 10, map: sq },
        duration: 1000,
        fill: 'none',
        ...lin,
      }),
      { at: 0 }
    );
    expect(both(p, 1001, o)).toBe('baseline');
  });

  test('a zero-duration track shows map(to) from its time on', () => {
    const o = { x: 7 };
    const p = createProgram();
    p.place(set(o, { x: { to: 3, map: sq } }), { at: 100 });
    expect(both(p, 99, o)).toBeUndefined();
    close(both(p, 100, o), 9);
    close(both(p, 500, o), 9);
    const q = { x: 7 };
    p.place(to(q, { x: { from: 1, to: 4, map: sq }, duration: 0 }), {
      at: 1000,
    });
    close(both(p, 1000, q), 16);
  });

  test('reverse plays the parameter backwards; the map is not mirrored', () => {
    const o = { x: 0 };
    const q = { x: 0 };
    const p = createProgram();
    const a = (t: object) =>
      to(t, {
        x: { from: 0, to: 10, map: sq, ease: 'inQuad' },
        duration: 1000,
      });
    p.place(a(o), { at: 0 });
    p.place(reverse(a(q)), { at: 0 });
    for (const t of [0, 100, 250, 600, 900, 1000]) {
      close(both(p, 1000 - t, q), value(p, t, o, 'x') as number);
    }
    // Reversed at 250 is forward at 750: inQuad(0.75)·10 = 5.625, squared.
    close(both(p, 250, q), 5.625 ** 2);
  });

  test('a fractional last repeat ends at the map of the parameter it reaches, which its fill shows', () => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(
      repeat(
        to(o, { x: { from: 0, to: 10, map: sq }, duration: 1000, ...lin }),
        { iterations: 1.5 }
      ),
      { at: 0 }
    );
    close(both(p, 1250, o), 6.25);
    close(both(p, 1500, o), 25);
    close(both(p, 9000, o), 25);
  });

  test('captures read the map output, never the parameter', () => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(
      to(o, { x: { from: 0, to: 10, map: sq }, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(to(o, { x: 125, duration: 1000, ...lin }), { at: 500 });
    // Captured 25 at 500, then halfway to 125.
    close(both(p, 500, o), 25);
    close(both(p, 1000, o), 75);
  });
});

describe('a failing map (§4.3)', () => {
  // Finite at the ends and where the bind probes, throws around 6.
  const holey = (v: number) => {
    if (v > 5.5 && v < 6.5) throw new Error('hole');
    return v * 2;
  };
  const nan = (v: number) => (v > 5.5 && v < 6.5 ? NaN : v * 2);

  test('the track is left out there, never written, with one warning per track', () => {
    for (const map of [holey, nan]) {
      const o = { x: 7 };
      const warnings: string[] = [];
      const p = createProgram({ onWarning: (m) => warnings.push(m) });
      p.place(to(o, { x: { from: 0, to: 10, map }, duration: 1000, ...lin }), {
        at: 0,
      });
      expect(both(p, 600, o)).toBe('baseline');
      p.write(600);
      expect(o.x).toBe(7);
      p.write(610);
      p.write(500);
      expect(o.x).toBe(10);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(
        /^object x: the value map threw or returned a value that is not a finite number, so the track is left out where it does/
      );
    }
  });

  test('a replace track shows what is below it; an add track adds nothing', () => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(to(o, { x: { from: 0, to: 50 }, duration: 1000, ...lin }), {
      at: 0,
    });
    p.place(
      to(o, { x: { from: 0, to: 10, map: holey }, duration: 1000, ...lin }),
      { at: 0 }
    );
    close(both(p, 600, o), 30);
    close(both(p, 500, o), 10);
    p.place(
      to(o, {
        x: { from: 0, to: 10, map: holey },
        duration: 1000,
        compose: 'add',
        ...lin,
      }),
      { at: 0 }
    );
    close(both(p, 600, o), 30);
    close(both(p, 500, o), 20);
  });

  test('a capture at a failing sample reads the stack without the track', () => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(to(o, { x: { from: 0, to: 50 }, duration: 1000, ...lin }), {
      at: 0,
    });
    p.place(
      to(o, { x: { from: 0, to: 10, map: holey }, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(to(o, { x: 100, duration: 1000, ...lin }), { at: 600 });
    close(both(p, 600, o), 30);
    close(both(p, 1100, o), 65);
  });
});

// Issue 1, item 171: a unit without a map is taken as map: (v) => v, with
// a value map's rules for everything else.
describe('unit without map (§4.3)', () => {
  const identity = (v: number) => v;
  /**
   * The frames at `times` of the tweens `make` places on a new element,
   * given the property options' extra keys: `{ unit }`, or with the map.
   */
  const frames = (
    make: (p: Program, box: HTMLElement, extra: object) => void,
    unit: string,
    times: number[],
    ch = 'y'
  ) =>
    [{ unit }, { unit, map: identity }].map((extra) => {
      const box = el();
      const p = createProgram();
      make(p, box, extra);
      return times.map((T) => sampled(p, T, box, ch));
    });

  test('the issue’s case: y from 0 to -50 in %, as with map: (v) => v', () => {
    const [plain, mapped] = frames(
      (p, box, extra) =>
        p.place(
          to(box, {
            y: { from: 0, to: -50, ...extra },
            duration: 1000,
            ...lin,
          }),
          { at: 0 }
        ),
      '%',
      [0, 250, 500, 1000, 1500]
    );
    expect(plain).toEqual(['0%', '-12.5%', '-25%', '-50%', '-50%']);
    expect(plain).toEqual(mapped);
  });

  test('fills, a set, function ends, an ease that overshoots and a later capture, as with the map', () => {
    const cases: [
      string,
      (p: Program, box: HTMLElement, extra: object) => void,
      string,
      number[],
    ][] = [
      [
        'fill both, placed at 100',
        (p, box, extra) =>
          p.place(
            to(box, {
              x: { from: 10, to: 20, ...extra },
              duration: 100,
              fill: 'both',
              ...lin,
            }),
            { at: 100 }
          ),
        'em',
        [0, 150, 300],
      ],
      [
        'a set, which has no from',
        (p, box, extra) =>
          p.place(set(box, { x: { to: 3, ...extra } }), { at: 100 }),
        'rem',
        [99, 100, 500],
      ],
      [
        'function ends',
        (p, box, extra) =>
          p.place(
            to(box, {
              x: { from: () => 4, to: () => 8, ...extra },
              duration: 100,
              ...lin,
            }),
            { at: 0 }
          ),
        'vw',
        [0, 50, 100],
      ],
      [
        'an ease that overshoots',
        (p, box, extra) =>
          p.place(
            to(box, {
              rotate: { from: 0, to: 90, ...extra },
              duration: 100,
              ease: 'outBack',
            }),
            { at: 0 }
          ),
        'turn',
        [30, 60, 100],
      ],
      [
        'a later tween that captures it, overlapping',
        (p, box, extra) => {
          p.place(
            to(box, {
              rotate: { from: 0, to: 90, ...extra },
              duration: 100,
              ...lin,
            }),
            { at: 0 }
          );
          p.place(to(box, { rotate: 180, duration: 100, ...lin }), { at: 50 });
        },
        'deg',
        [25, 50, 100, 150],
      ],
    ];
    for (const [what, make, unit, times] of cases) {
      const ch =
        what.includes('overshoots') || what.includes('captures')
          ? 'rotate'
          : 'x';
      const [plain, mapped] = frames(make, unit, times, ch);
      expect(plain, what).toEqual(mapped);
      expect(
        plain!.some((v) => v.endsWith(unit)),
        what
      ).toBe(true);
    }
  });

  test('what a value map refuses stays refused, named by unit', () => {
    const box = el();
    buildError(
      () => to(box, { y: { to: -50, unit: '%' } }),
      /to y: unit needs from: both ends are numbers, never captured; to start from the page, write to with its unit \('-50%'\) and leave out unit/
    );
    buildError(
      () => to(box, { y: { from: 0, unit: '%' } }),
      /to y: unit needs to: both ends are numbers, never captured; to end at the page, write from with its unit \('-50%'\) and leave out unit/
    );
    buildError(
      () => set(box, { y: { unit: '%' } as never }),
      /set y: unit needs to: the number written with unit$/
    );
    buildError(
      () => to(box, { y: { from: '+=1' as never, to: 1, unit: '%' } }),
      /to y: with unit, from "\+=1" is relative; both ends are numbers, never captured; write a relative value with its unit/
    );
    buildError(
      () => to(box, { y: { from: '0' as never, to: 1, unit: '%' } }),
      /to y: with unit, from must be a finite number, got "0"/
    );
    buildError(
      () => to(box, { y: { from: 0, to: [1, 2] as never, unit: '%' } }),
      /to y: unit with array keyframes; write each value with its unit/
    );
    buildError(
      () =>
        to(box, {
          y: { from: 0, to: 1, unit: '%' },
          keyframes: [{ y: 1 }, { y: 2 }],
        }),
      /to y: unit with object keyframes that set y/
    );
    buildError(
      () => to(box, { y: { from: 0, to: 1, unit: '%', switch: 0.5 } }),
      /to y: unit with switch; numbers with a unit interpolate/
    );
    buildError(
      () =>
        to(box, {
          y: { to: 1, unit: '%', captured: { none: '0%' } } as never,
        }),
      /to y: captured with unit; numbers with a unit are never captured/
    );
    buildError(
      () => to(box, { text: { from: 0, to: 1, unit: '%' } }),
      /to text: unit on text, which writes its number through format/
    );
    buildError(
      () => to(box, { scale: { from: 0, to: 1, unit: '%' } }),
      /to scale: unit on a factor, which is a bare number/
    );
    buildError(
      () => to({ x: 0 }, { x: { from: 0, to: 1, unit: 'px' } }),
      /to x: unit on a plain object's property, which is a bare number/
    );
    buildError(
      () => to(box, { y: { from: 0, to: 1, unit: 'furlong' } }),
      /to y: unknown unit "furlong"/
    );
    const placed = (vars: object) => () =>
      createProgram().place(to(box, { duration: 100, ...vars }), { at: 0 });
    bindError(
      placed({ padding: { from: 0, to: 1, unit: 'px' } }),
      /<div> padding: unit on the shorthand padding; animate its longhands/
    );
    bindError(
      placed({ y: { from: 0, to: () => 'x', unit: '%' } }),
      /<div> y: with unit, to must be a finite number, got "x"/
    );
    bindError(
      placed({ rotate: { from: 0, to: 1, unit: 'px' } }),
      /<div> rotate: unit px on rotate, which takes an angle unit/
    );
  });
});

describe('build errors (§4.3)', () => {
  const o = { x: 0 };

  test('map must be a function, and not with switch, text, keyframes or arrays', () => {
    buildError(
      () => to(o, { x: { from: 0, to: 1, map: 3 as never } }),
      /to x: map must be a function, got 3/
    );
    buildError(
      () => to(o, { x: { from: 0, to: 1, map: sq, switch: 0.5 } }),
      /to x: map with switch/
    );
    buildError(
      () => to(el(), { text: { from: 0, to: 1, map: sq } }),
      /to text: map on text, which writes its number through format/
    );
    buildError(
      () =>
        to(o, {
          x: { from: 0, to: 1, map: sq },
          keyframes: [{ x: 1 }, { x: 2 }],
        }),
      /to x: map with object keyframes that set x/
    );
    buildError(
      () =>
        to(o, {
          keyframes: [{ x: { from: 0, to: 1, map: sq } as never }],
        }),
      /to x: map in an object keyframe/
    );
    buildError(
      () => to(o, { x: { from: 0, to: [1, 2] as never, map: sq } }),
      /to x: map with array keyframes; put the shape into the map/
    );
  });

  test('ends are finite numbers, authored or from functions, never captured or relative', () => {
    buildError(
      () => to(o, { x: { to: 1, map: sq } }),
      /to x: a value map needs from: both ends are numbers, never captured/
    );
    buildError(
      () => to(o, { x: { from: 1, map: sq } }),
      /to x: a value map needs to/
    );
    buildError(
      () => to(o, { x: { from: 0, to: '+=10', map: sq } }),
      /to x: a value map's to "\+=10" is relative/
    );
    buildError(
      () => to(o, { x: { from: 0, to: '10px', map: sq } }),
      /to x: a value map's to must be a finite number, got "10px"/
    );
    buildError(
      () => to(o, { x: { from: NaN, to: 1, map: sq } }),
      /to x: a value map's from must be a finite number, got NaN/
    );
    // fromTo's from value is authored.
    expect(() => fromTo(o, { x: 0 }, { x: { to: 1, map: sq } })).not.toThrow();
    // A set has no start.
    expect(() => set(o, { x: { to: 1, map: sq } })).not.toThrow();
  });

  test('unit: % or a CSS length or angle unit, matched ASCII case-insensitively', () => {
    const box = el();
    buildError(
      () => to(box, { x: { from: 0, to: 1, map: sq, unit: 'furlong' } }),
      /to x: unknown unit "furlong"; give '%' or a CSS length or angle unit/
    );
    buildError(
      () => to(box, { x: { from: 0, to: 1, map: sq, unit: 'cqw' } }),
      /unknown unit "cqw"/
    );
    // ASCII only: a Kelvin sign does not fold to k.
    for (const u of ['PX', 'Rem', 'Q', 'TURN', '%', 'dvmax'])
      expect(() =>
        to(box, { x: { from: 0, to: 1, map: sq, unit: u } })
      ).not.toThrow();
    buildError(
      () => to(box, { scale: { from: 0, to: 1, map: sq, unit: 'px' } }),
      /to scale: unit on a factor, which is a bare number/
    );
    buildError(
      () => to(box, { scaleX: { from: 0, to: 1, map: sq, unit: 'px' } }),
      /unit on a factor/
    );
    // scaleZ is no tempo property, so not a factor here; the page judges it.
    expect(() =>
      to(box, { scaleZ: { from: 0, to: 1, map: sq, unit: 'px' } })
    ).not.toThrow();
    buildError(
      () => to(o, { x: { from: 0, to: 1, map: sq, unit: 'px' } }),
      /to x: unit on a plain object's property, which is a bare number/
    );
  });
});

describe('bind errors (§4.3)', () => {
  test('a map that throws or gives no finite number at an end', () => {
    const o = { x: 0 };
    const p = createProgram();
    bindError(
      () =>
        p.place(
          to(o, {
            x: {
              from: 0,
              to: 1,
              map: (v: number) => {
                if (v === 0) throw new Error('no zero');
                return v;
              },
            },
          }),
          { at: 0 }
        ),
      /object x: the value map threw at its from 0: no zero/
    );
    bindError(
      () =>
        p.place(
          to(o, {
            x: { from: 0, to: 1, map: (v: number) => (v === 1 ? NaN : v) },
          }),
          { at: 0 }
        ),
      /object x: the value map returns NaN at its to 1; a value map must return a finite number/
    );
    bindError(
      () =>
        p.place(to(o, { x: { from: 0, to: 1, map: () => '3' as never } }), {
          at: 0,
        }),
      /returns "3" at its from 0/
    );
  });

  test('a function end that does not give a finite number', () => {
    const o = { x: 0 };
    const p = createProgram();
    bindError(
      () =>
        p.place(to(o, { x: { from: 0, to: () => '+=3', map: sq } }), {
          at: 0,
        }),
      /object x: a value map's to must be a finite number, got "\+=3"/
    );
  });

  test('a discrete property', async () => {
    const { discreteProps } = await import('../src/index.ts');
    const o = { x: 0, [discreteProps]: new Set(['x']) };
    const p = createProgram();
    bindError(
      () => p.place(to(o, { x: { from: 0, to: 1, map: sq } }), { at: 0 }),
      /object x: map on a discrete property/
    );
  });

  test("a plain object's value check sees map(from) and map(to)", async () => {
    const { acceptsValue } = await import('../src/index.ts');
    const seen: unknown[] = [];
    const o = {
      x: 0,
      [acceptsValue](_p: string, v: unknown) {
        seen.push(v);
        if (v === 9) throw new Error('not nine');
      },
    };
    const p = createProgram();
    bindError(
      () => p.place(to(o, { x: { from: 1, to: 3, map: sq } }), { at: 0 }),
      /object x: 9 is refused: not nine/
    );
    expect(seen).toContain(1);
  });
});

describe('units and how values are written (§4.3)', () => {
  const place = (box: HTMLElement, prop: string, opts: object) => {
    const p = createProgram();
    p.place(
      to(box, {
        [prop]: { from: 0, to: 10, map: (v: number) => v * 1.25, ...opts },
        duration: 1000,
        ...lin,
      }),
      { at: 0 }
    );
    return p;
  };

  test('x, y and z: px, or a length unit or %', () => {
    const box = el();
    let p = place(box, 'x', {});
    expect(sampled(p, 1000, box, 'x')).toBe('12.5px');
    p.write(500);
    expect(box.style.translate).toBe('6.25px 0px');
    p = place(el(), 'y', { unit: '%' });
    expect(sampled(p, 1000, p.sample(0).keys().next().value!, 'y')).toBe(
      '12.5%'
    );
    const b2 = el();
    p = place(b2, 'x', { unit: 'REM' });
    expect(sampled(p, 500, b2, 'x')).toBe('6.25rem');
    expect(sampled(p, 0, b2, 'x')).toBe('0rem');
    bindError(
      () => place(el(), 'z', { unit: '%' }),
      /z: unit % on z, which takes a length unit \(translateZ takes no %\)/
    );
    bindError(
      () => place(el(), 'x', { unit: 'deg' }),
      /x: unit deg on x, which takes a length unit or %/
    );
  });

  test('rotations and skews: deg, or an angle unit', () => {
    const box = el();
    let p = place(box, 'rotate', {});
    expect(sampled(p, 500, box, 'rotate')).toBe('6.25deg');
    const b2 = el();
    p = place(b2, 'skewX', { unit: 'turn' });
    expect(sampled(p, 500, b2, 'skewX')).toBe('6.25turn');
    bindError(
      () => place(el(), 'rotate', { unit: 'px' }),
      /rotate: unit px on rotate, which takes an angle unit/
    );
  });

  test('scale and plain objects: a number', () => {
    const box = el();
    const p = place(box, 'scale', {});
    expect(sampled(p, 500, box, 'scaleX')).toBe('6.25');
    expect(sampled(p, 500, box, 'scaleY')).toBe('6.25');
  });

  test('attributes and custom properties: a bare number, or the number and unit', () => {
    const box = el();
    let p = place(box, 'attr:data-n', {});
    expect(sampled(p, 500, box, 'attr:data-n')).toBe('6.25');
    p = place(box, '--size', { unit: 'em' });
    expect(sampled(p, 500, box, '--size')).toBe('6.25em');
  });

  // happy-dom takes any width; this page takes a length that is 0 or in
  // px, never negative unless in calc(), as Chromium does.
  const widths = () =>
    vi.stubGlobal('CSS', {
      supports: (prop: string, v: string) =>
        prop !== 'width' ||
        v === '0' ||
        /^\d+(\.\d+)?px$/.test(v) ||
        /^calc\(-?[\d.]+px\)$/.test(v),
    });
  afterEach(() => vi.unstubAllGlobals());

  test('other CSS: a bare number where the page takes one, else a unit', () => {
    widths();
    const box = el();
    let p = createProgram();
    p.place(
      to(box, {
        opacity: { from: 0, to: 1, map: (v: number) => v / 2 },
        duration: 1000,
        ...lin,
      }),
      { at: 0 }
    );
    expect(sampled(p, 500, box, 'opacity')).toBe('0.25');
    bindError(
      () => place(el(), 'width', {}),
      /width: the page takes no bare number on width; a bare number there needs a unit: give unit/
    );
    // By the property's kind, not the ends: ends that land on a whole 0,
    // which the page takes on a length, are refused as well.
    for (const [from, end, map] of [
      [0, 1, (v: number) => 100 * Math.sin(Math.PI * v)],
      [0, 3, (v: number) => v],
      [1, 3, (v: number) => v],
      [-2, 2, (v: number) => v],
    ] as const) {
      bindError(
        () =>
          createProgram().place(
            to(el(), {
              width: { from, to: end, map },
              duration: 1000,
              ...lin,
            }),
            { at: 0 }
          ),
        /width: the page takes no bare number on width/
      );
    }
    p = place(box, 'width', { unit: 'px' });
    p.write(500);
    expect(box.style.width).toBe('6.25px');
    // Every value a map gives goes down the write chain, its ends too.
    const b2 = el();
    p = createProgram();
    p.place(
      to(b2, {
        width: { from: 0, to: 1, map: (v: number) => 10 - 20 * v, unit: 'px' },
        duration: 1000,
        ...lin,
      }),
      { at: 0 }
    );
    expect(p.sample(1000).get(b2)?.get('width')).toBeDefined();
    p.write(1000);
    expect(b2.style.width).toBe('calc(-10px)');
    p.write(750);
    expect(b2.style.width).toBe('calc(-5px)');
    p.write(250);
    expect(b2.style.width).toBe('5px');
    bindError(
      () => place(el(), 'padding', { unit: 'px' }),
      /padding: map on the shorthand padding; map its longhands/
    );
    // By the name, even when a mapped end is not a valid padding.
    bindError(
      () =>
        createProgram().place(
          to(el(), {
            padding: { from: 10, to: -10, map: (v: number) => v, unit: 'px' },
          }),
          { at: 0 }
        ),
      /padding: map on the shorthand padding; map its longhands/
    );
  });

  // A page that takes only whole z-index values, and no calc().
  const zIndexes = () =>
    vi.stubGlobal('CSS', {
      supports: (prop: string, v: string) =>
        prop !== 'z-index' || /^-?\d+$/.test(v),
    });

  test('a mapped value the page refuses between the ends is a bind error, on a replace track too', () => {
    zIndexes();
    // 0 at the ends, 0.5 between: no end to fall back on in the probe.
    const half = (v: number) => (v === 0 || v === 1 ? 0 : 0.5);
    for (const compose of ['replace', 'add'] as const) {
      bindError(
        () =>
          createProgram().place(
            to(el('<div style="z-index: 1"></div>'), {
              zIndex: { from: 0, to: 1, map: half },
              compose,
            }),
            { at: 0 }
          ),
        /zIndex: the page does not accept 0\.5 at progress 0\.3/
      );
    }
  });

  test("a mapped add track's delta is checked inside calc() between the ends", () => {
    widths();
    const box = el('<div style="width: 10px"></div>');
    const p = createProgram();
    // 0 at the ends, -5px between them, which the page takes in calc().
    p.place(
      to(box, {
        width: {
          from: 0,
          to: 1,
          map: (v: number) => (v === 0 || v === 1 ? 0 : -5),
          unit: 'px',
        },
        compose: 'add',
        duration: 1000,
        ...lin,
      }),
      { at: 0 }
    );
    p.write(500);
    expect(box.style.width).toBe('5px');
  });
});
