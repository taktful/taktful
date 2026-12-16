import { afterEach, describe, expect, test } from 'vitest';
import {
  acceptsValue,
  createProgram,
  cubicBezier,
  from,
  fromTo,
  hold,
  loop,
  repeat,
  reverse,
  set,
  spring,
  timeline,
  to,
  warp,
  TempoError,
} from '../src/index.ts';
import {
  enumerableValue,
  notOrdinary,
  ownCopy,
  shownText,
} from '../src/errors.ts';
import { cpuMs } from './support/cpu-clock.ts';

// §6.13: every invalid input throws, at build or at bind as §2 says, with a
// message naming the target and the property.

afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

function el(html = '<div id="box"></div>'): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  const e = host.firstElementChild as HTMLElement;
  document.body.append(e);
  return e;
}

function bindError(
  fn: () => unknown,
  ...parts: (string | RegExp)[]
): TempoError {
  let error: unknown;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(TempoError);
  expect((error as TempoError).code).toBe('bind');
  for (const p of parts) expect((error as Error).message).toMatch(p);
  return error as TempoError;
}

function buildError(fn: () => unknown, pattern?: RegExp): TempoError {
  let error: unknown;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(TempoError);
  expect((error as TempoError).code).toBe('build');
  if (pattern) expect((error as Error).message).toMatch(pattern);
  return error as TempoError;
}

describe('a thrown value with no string form', () => {
  const cause = Object.create(null);
  const fail = () => {
    throw cause;
  };

  test('an ease at a build probe', () => {
    const error = buildError(
      () => fromTo({ x: 0 }, { x: 0 }, { x: 1, ease: fail }),
      /the ease throws at 0: a thrown object whose message cannot be read/
    );
    expect(error.cause).toBe(cause);
  });

  test('a value check at place()', () => {
    const target = { x: 0, [acceptsValue]: fail };
    const error = bindError(
      () => createProgram().place(set(target, { x: 1 }), { at: 0 }),
      'object x: 0 is refused: a thrown object whose message cannot be read'
    );
    expect(error.cause).toBe(cause);
  });

  test('a value map at an end', () => {
    const anim = to({ x: 0 }, { x: { from: 0, to: 1, map: fail } });
    const error = bindError(
      () => createProgram().place(anim, { at: 0 }),
      'object x: the value map threw at its from 0: a thrown object whose message cannot be read'
    );
    expect(error.cause).toBe(cause);
  });
});

describe('bind errors name the target and the property', () => {
  test('an unknown property', () => {
    const box = el();
    bindError(
      () => createProgram().place(to(box, { foo: 1 }), { at: 0 }),
      '<div#box>',
      'foo'
    );
  });

  test('a raw translate', () => {
    const box = el();
    bindError(
      () => createProgram().place(to(box, { translate: '10px' }), { at: 0 }),
      '<div#box>',
      'translate'
    );
  });

  test('width: 10 on an element', () => {
    const box = el();
    bindError(
      () => createProgram().place(to(box, { width: 10 }), { at: 0 }),
      '<div#box>',
      'width',
      /unit/
    );
  });

  test('a null target', () => {
    bindError(
      () => createProgram().place(to(null, { x: 1 }), { at: 0 }),
      'null',
      'x'
    );
    // optional skips it.
    expect(() =>
      createProgram().place(to(null, { x: 1, optional: true }), { at: 0 })
    ).not.toThrow();
  });

  test('mismatched structured values', () => {
    const box = el();
    bindError(
      () =>
        createProgram().place(
          fromTo(
            box,
            { clipPath: 'inset(0 100% 0 0)' },
            { clipPath: 'circle(50%)' }
          ),
          { at: 0 }
        ),
      '<div#box>',
      'clipPath'
    );
  });

  test('path arcs whose flags differ', () => {
    // 0.5 is no flag: the path would vanish between the ends (§5.3.3).
    const svg = el(
      '<svg><path id="arc" d="M50 100 A50 50 0 0 1 150 100"></path></svg>'
    );
    const path = svg.querySelector('path')!;
    const arcs = [
      'M50 100 A50 50 0 0 1 150 100',
      'M50 100 A50 50 0 1 0 150 100',
    ];
    bindError(
      () =>
        createProgram().place(
          fromTo(path, { 'attr:d': arcs[0] }, { 'attr:d': arcs[1] }),
          { at: 0 }
        ),
      '<path#arc>',
      'attr:d',
      /arc flags differ/
    );
    // A captured end is checked too, with the same reason, under to() and
    // under from().
    bindError(
      () => createProgram().place(to(path, { 'attr:d': arcs[1] }), { at: 0 }),
      `<path#arc> attr:d: the captured value "${arcs[0]}" does not match "${arcs[1]}": their arc flags differ, and a flag does not interpolate; give it morph() from tempo/path to morph any two paths, or set switch to make it discrete`
    );
    bindError(
      () => createProgram().place(from(path, { 'attr:d': arcs[1] }), { at: 0 }),
      `<path#arc> attr:d: the from value "${arcs[1]}" does not match the captured value "${arcs[0]}" it plays to: their arc flags differ, and a flag does not interpolate; give it morph() from tempo/path to morph any two paths, or set switch to make it discrete`
    );
    // Compact flags, and an implicit second arc.
    bindError(
      () =>
        createProgram().place(
          fromTo(
            path,
            { 'attr:d': 'M0 0a2 2 0 012-2' },
            { 'attr:d': 'M0 0a2 2 0 002-2' }
          ),
          { at: 0 }
        ),
      /arc flags differ/
    );
    bindError(
      () =>
        createProgram().place(
          fromTo(
            path,
            { 'attr:d': 'M0 0A1 1 0 0 1 2 2 1 1 0 1 0 4 4' },
            { 'attr:d': 'M0 0A1 1 0 0 1 2 2 1 1 0 1 1 4 4' }
          ),
          { at: 0 }
        ),
      /arc flags differ/
    );
    // switch makes it discrete.
    const p = createProgram();
    p.place(
      fromTo(
        path,
        { 'attr:d': arcs[0] },
        {
          'attr:d': { to: arcs[1], switch: 0.5 },
          duration: 100,
          ease: 'linear',
        }
      ),
      { at: 0 }
    );
    p.write(40);
    expect(path.getAttribute('d')).toBe(arcs[0]);
    p.write(60);
    expect(path.getAttribute('d')).toBe(arcs[1]);
  });

  test('a from() whose authored start does not match the captured end', () => {
    // The captured value is the end a from() plays to, and the authored
    // value its start: the message shows both, worded so.
    const o = { x: 0 };
    bindError(
      () => createProgram().place(from(o, { x: 'red' }), { at: 0 }),
      'object x: the from value "red" does not match the captured value "0" it plays to; set switch to make it discrete'
    );
    // Between paths it gives morph() as to() does.
    const t = { d: 'M0 0L10 10' };
    bindError(
      () =>
        createProgram().place(from(t, { d: 'M0 0C1 1 2 2 3 3' }), { at: 0 }),
      'object d: the from value "M0 0C1 1 2 2 3 3" does not match the captured value "M0 0L10 10" it plays to: segment 2 of their path data is C at one end and L at the other; give it morph() from tempo/path to morph any two paths, or set switch to make it discrete'
    );
    // fromTo() and to() keep their wording.
    bindError(
      () =>
        createProgram().place(fromTo(o, { x: '+=5' }, { x: 'red' }), {
          at: 0,
        }),
      'object x: the captured value "0" does not match "red"; set switch to make it discrete'
    );
    bindError(
      () => createProgram().place(to(o, { x: 'red' }), { at: 0 }),
      'object x: the captured value "0" does not match "red"; set switch to make it discrete'
    );
    // An authored end with no text shows its value, not the value object
    // (Fable).
    bindError(
      () => createProgram().place(to({ x: 'red' }, { x: 5 }), { at: 0 }),
      'object x: the captured value "red" does not match "5"; set switch to make it discrete'
    );
  });

  test('text on an element with element children', () => {
    const box = el('<div id="box"><b>1</b></div>');
    bindError(
      () => createProgram().place(set(box, { text: 'x' }), { at: 0 }),
      '<div#box>',
      'text'
    );
  });

  test('skewX over a stylesheet transform', () => {
    const style = document.createElement('style');
    style.textContent = '.t { transform: rotate(10deg); }';
    document.head.append(style);
    const box = el('<div id="box" class="t"></div>');
    bindError(
      () => createProgram().place(to(box, { skewX: 10 }), { at: 0 }),
      '<div#box.t>',
      'transform'
    );
  });

  test('a raw transform track and an appended component on one target', () => {
    const box = el();
    const p = createProgram();
    p.place(set(box, { transform: 'scale(2)' }), { at: 0 });
    bindError(
      () => p.place(to(box, { rotateX: 10 }), { at: 0 }),
      '<div#box>',
      'rotateX'
    );
  });

  test('a captured text that is not a number cannot count', () => {
    const box = el('<div id="box">hello</div>');
    bindError(
      () => createProgram().place(to(box, { text: 5 }), { at: 0 }),
      '<div#box>',
      'text'
    );
  });

  test('a plain object without the property', () => {
    bindError(
      () => createProgram().place(to({ a: 1 }, { b: 2 }), { at: 0 }),
      'object',
      'b'
    );
  });
});

describe('build errors', () => {
  test('reverse(loop(a)) and a non-monotonic warp ease', () => {
    const a = to({ x: 0 }, { x: 1 });
    buildError(() => reverse(loop(a)), /finite/);
    buildError(() => warp(a, 100, 'outBack'), /non-decreasing/);
    buildError(() => warp(a, 100, (p) => p), /non-decreasing/);
    expect(() => warp(a, 100, 'inOutCubic')).not.toThrow();
  });

  // Issue 1, item 162: a function that wraps a warpable ease loses its
  // mark; the error says how to mark it.
  test('a warp ease that wraps a warpable one says how to mark it', () => {
    const a = to({ x: 0 }, { x: 1 });
    const cubic = cubicBezier(0.4, 0, 0.2, 1);
    expect(cubic.warpable).toBe(true);
    const slower = (q: number) => cubic(q * q);
    const hint =
      '. A function of your own has no mark, even one that only calls a warpable ease: if it keeps to those rules, mark it with Object.assign(fn, { warpable: true })';
    expect(() => warp(a, 900, slower)).toThrow(
      'warp: the ease must be non-decreasing with ease(0) = 0 and ease(1) = 1, and marked warpable: a named ease that qualifies, cubicBezier with 0 <= y1 <= y2 <= 1, easeFromCss or customEase of such a curve, or a function with warpable: true' +
        hint
    );
    expect(() =>
      warp(a, 900, Object.assign(slower, { warpable: true }))
    ).not.toThrow();
    // A library ease that doesn't qualify is marked false: no such hint.
    for (const ease of ['outBack' as const, cubicBezier(0.4, -0.5, 0.2, 1)]) {
      expect(() => warp(a, 900, ease)).toThrow(/function with warpable: true$/);
    }
    // An own function marked false is not told to mark itself.
    expect(() =>
      warp(
        a,
        900,
        Object.assign((p: number) => p, { warpable: false })
      )
    ).toThrow(/function with warpable: true$/);
  });

  test('a spring with a duration on the tween', () => {
    const s = spring();
    buildError(() => to({ x: 0 }, { x: 1, ease: s, duration: 300 }), /spring/);
    buildError(
      () => to({ x: 0 }, { x: { to: 1, duration: 300 }, ease: s }),
      /spring/
    );
    // One from defaults is not an error; the spring's duration wins.
    const tl = timeline({ defaults: { duration: 300 } }).to(
      { x: 0 },
      { x: 1, ease: s }
    );
    expect(tl.duration).toBe(s.springDuration);
  });

  test('an ease function that returns a value that is not a finite number (§5.3.5)', () => {
    const half = (q: number) => (q > 0.5 ? NaN : q);
    buildError(
      () => fromTo({ x: 0 }, { x: 0 }, { x: 100, duration: 1000, ease: half }),
      /^fromTo: the ease returns NaN at 0\.75; an ease must return a finite number/
    );
    buildError(
      () => to({ x: 0 }, { x: { to: 1, ease: () => Infinity } }),
      /to x: the ease returns Infinity at 0;/
    );
    buildError(
      () =>
        to(
          { x: 0 },
          { keyframes: [{ x: 1, ease: (() => undefined) as never }] }
        ),
      /to keyframe: the ease returns undefined at 0;/
    );
    buildError(
      () =>
        to([{ x: 0 }, { x: 0 }], { x: 1, stagger: { each: 10, ease: half } }),
      /stagger: the ease returns NaN at 0\.75;/
    );
    // An ease that leaves [0, 1] is not an error; on a track it must end
    // at 1 (§5.3.5).
    const wiggle = (q: number) => 1 + Math.sin(6 * Math.PI * q) * (1 - q);
    expect(() =>
      fromTo({ x: 0 }, { x: 0 }, { x: 100, duration: 1000, ease: wiggle })
    ).not.toThrow();
    buildError(
      () =>
        fromTo(
          { x: 0 },
          { x: 0 },
          { x: 100, ease: (q: number) => Math.sin(6 * Math.PI * q) }
        ),
      /fromTo x: the ease gives .* at 1; a track's ease must end at 1/
    );
  });

  test("fill: 'backwards' on a captured track, and '+=n' on an add track", () => {
    buildError(() => to({ x: 0 }, { x: 1, fill: 'backwards' }), /captured/);
    buildError(() => to({ x: 0 }, { x: '+=1', compose: 'add' }), /add/);
  });

  test('fill and gap given a CSS value say how to animate the property (round 13)', () => {
    const o = { x: 0 };
    expect(() => to(o, { x: 1, fill: 'red' } as never)).toThrow(
      'to: unknown fill "red"; fill and gap are tween options: for the fill property write attr:fill, or a --custom property the stylesheet reads'
    );
    expect(() => set(o, { x: 1, gap: '20px' } as never)).toThrow(
      'set: gap must be a finite number >= 0, got "20px"; fill and gap are tween options: for the gap property write rowGap and columnGap'
    );
    expect(() => to(o, { x: 1, gap: -1 })).toThrow(
      'to: gap must be a finite number >= 0, got -1'
    );
  });

  test('repeat of a set without a gap, and loop(loop(a))', () => {
    const s = set({ x: 0 }, { x: 1 });
    buildError(() => repeat(s, { iterations: 2 }), /gap/);
    expect(() => repeat(s, { iterations: 2, gap: 10 })).not.toThrow();
    buildError(() => loop(loop(to({ x: 0 }, { x: 1 }))), /finite/);
  });

  test('invalid timing', () => {
    buildError(() => to({ x: 0 }, { x: 1, duration: -1 }));
    buildError(() => to({ x: 0 }, { x: 1, duration: NaN }));
    buildError(() => to({ x: 0 }, { x: 1, iterations: 0 }));
    buildError(() => to({ x: 0 }, { x: 1, gap: Infinity }));
    buildError(() => hold(-5));
    buildError(() => timeline().to({ x: 0 }, { x: 1 }, 'nope'), /label/);
    buildError(() => timeline().to({ x: 0 }, { x: 1 }, -10));
    buildError(() => timeline().to({ x: 0 }, { x: 1 }, '-=10'), /before 0/);
    buildError(
      () =>
        timeline()
          .add(loop(to({ x: 0 }, { x: 1 })))
          .to({ x: 0 }, { x: 1 }),
      /endless/
    );
    buildError(
      () =>
        timeline()
          .add(loop(to({ x: 0 }, { x: 1 })))
          .to({ x: 0 }, { x: 1 }, '>'),
      /endless/
    );
    expect(() =>
      timeline()
        .add(loop(to({ x: 0 }, { x: 1 })))
        .to({ x: 0 }, { x: 1 }, '<')
    ).not.toThrow();
  });

  test('time errors: entries out of order', () => {
    const p = createProgram();
    p.place(to({ x: 0 }, { x: 1 }), { at: 100 });
    expect(() => p.place(to({ x: 0 }, { x: 1 }), { at: 50 })).toThrow(
      /before the last entry/
    );
  });
});

describe('non-finite baselines', () => {
  test('a capture or an add track over a non-finite baseline is a bind error', () => {
    for (const x of [Infinity, -Infinity, NaN]) {
      const p = createProgram();
      bindError(
        () => p.place(to({ x }, { x: 10, duration: 100 }), { at: 0 }),
        /x/,
        /finite/
      );
      bindError(
        () => p.place(to({ x }, { x: '+=10', duration: 100 }), { at: 0 }),
        /finite/
      );
      bindError(
        () =>
          p.place(to({ x }, { x: 10, compose: 'add', duration: 100 }), {
            at: 0,
          }),
        /finite/
      );
      // An authored track never reads it.
      expect(() =>
        p.place(fromTo({ x }, { x: 0 }, { x: 10, duration: 100 }), { at: 0 })
      ).not.toThrow();
    }
  });
});

test('a capture that could fall through to a non-finite baseline is a bind error', () => {
  const o = { x: NaN };
  const p = createProgram();
  p.place(fromTo(o, { x: 0 }, { x: 10, duration: 1000 }), { at: 0 });
  bindError(
    () => p.place(to(o, { x: 20, duration: 100 }), { at: 500 }),
    /baseline/
  );
});

test('an add track whose delta cannot add to the baseline is a bind error (R3)', () => {
  const cases: [Record<string, unknown>, unknown][] = [
    [{ value: '10px' }, 10],
    [{ value: 'red' }, 10],
    [{ value: 5 }, '10px'],
    [{ value: '10deg' }, '5px'],
  ];
  for (const [target, delta] of cases) {
    const p = createProgram();
    bindError(
      () =>
        p.place(
          to(target, {
            value: delta as number,
            compose: 'add',
            duration: 100,
          }),
          { at: 0 }
        ),
      /value/,
      /cannot be added to the baseline/
    );
  }
  // Matching kinds, and a unitless 0 baseline under a length, add.
  for (const [target, delta, at50] of [
    [{ value: '10px' }, '10px', '15px'],
    [{ value: 0 }, '10px', '5px'],
    [{ value: 5 }, 10, 10],
  ] as const) {
    const o = { ...target };
    const p = createProgram();
    p.place(
      to(o, {
        value: delta as number,
        compose: 'add',
        duration: 100,
        ease: 'linear',
      }),
      { at: 0 }
    );
    p.write(50);
    expect(o.value).toBe(at50);
  }
});

test('an add track on a channel with no baseline is a bind error', () => {
  const add = (target: object, prop: string, value: unknown) => () =>
    createProgram().place(
      to(target, { [prop]: value, compose: 'add', duration: 100 }),
      { at: 0 }
    );
  bindError(
    add(el(), 'attr:data-count', 10),
    /<div#box> attr:data-count/,
    /there is no value to add to; set it on the element/
  );
  bindError(
    add(el(), '--size', '10px'),
    /<div#box> --size/,
    /there is no value to add to; set it on the element/
  );
  const detached = document.createElement('div');
  bindError(
    add(detached, 'width', '10px'),
    /<div> width/,
    /there is no value to add to; set it on the element/
  );
  // With the value set on the element, it adds.
  const e = el('<div id="box" data-count="5"></div>');
  const p = createProgram();
  p.place(
    to(e, {
      'attr:data-count': 10,
      compose: 'add',
      duration: 100,
      ease: 'linear',
    }),
    { at: 0 }
  );
  p.write(50);
  expect(e.getAttribute('data-count')).toBe('10');
});

test('the add error names an authored value, not the neutral one bind fills in', () => {
  bindError(
    () =>
      createProgram().place(
        to({ v: 'abc' }, { v: 10, compose: 'add', duration: 100 }),
        { at: 0 }
      ),
    /v: 10 cannot be added to the baseline abc/
  );
});

test('fromTo with an array to value and a from value for it is a build error', () => {
  buildError(
    () => fromTo({ x: 0 }, { x: 50 }, { x: [10, 20, 30] }),
    /fromTo x: array keyframes give their own start; remove x from the from values/
  );
  // Without a from value for it, the array plays as keyframes.
  const o = { x: 0, y: 0 };
  const p = createProgram();
  p.place(
    fromTo(
      o,
      { y: 5 },
      { x: [10, 20, 30], y: 15, duration: 100, ease: 'linear' }
    ),
    { at: 0 }
  );
  p.write(50);
  expect(o.x).toBe(20);
  expect(o.y).toBe(10);
});

test('a literal value of the wrong type is a build error naming the property, or keyframe, and no target', () => {
  const o = { x: 0 };
  const cases: [() => unknown, RegExp][] = [
    [() => to(o, { opacity: null }), /^to opacity: null /],
    [() => to(o, { x: [0, null] }), /^to x: null /],
    [
      () => to(o, { keyframes: [{ x: null as never }] }),
      /^to x in keyframe 0: null /,
    ],
    [() => fromTo(o, { x: null }, { x: 1 }), /^fromTo x: null /],
    [() => to(o, { x: { to: [0, 50] } }), /^to x: to: an array /],
    [() => to(o, { x: [0, [1], 2] }), /^to x: an array /],
    [() => to(o, { x: [0, {}] }), /^to x: an object /],
    [() => to(o, { x: 5n }), /^to x: 5n /],
    [() => to(o, { x: Symbol('s') }), /^to x: a symbol /],
    // The same message with any number of targets.
    [() => to([o, { x: 1 }], { x: [0, 1, null] }), /^to x: null /],
    [() => to([], { x: [0, 1, null] }), /^to x: null /],
  ];
  for (const [fn, pattern] of cases) {
    buildError(fn, pattern);
    buildError(
      fn,
      /is not a value; give a string, number, boolean or function/
    );
  }
  // A function's result is checked at bind.
  bindError(
    () => createProgram().place(to(o, { x: () => null as never }), { at: 0 }),
    /^object x: a function value returned null/
  );
  // What it returned is shown short, by its kind, and never throws: a bigint
  // keeps its n (String gave "returned 10"), an array of 5,000 numbers is
  // not spelt out (10,000 characters), and an object with no prototype is
  // a bind error, not String's TypeError.
  for (const [v, shown] of [
    [10n, '10n'],
    [new Array(5000).fill(1), 'an array'],
    [Object.create(null), 'an object'],
  ] as const) {
    bindError(
      () => createProgram().place(to(o, { x: () => v as never }), { at: 0 }),
      new RegExp(`^object x: a function value returned ${shown}$`)
    );
  }
});

test('shownText cuts a string and shows anything else short, never throwing', () => {
  expect(shownText('x'.repeat(300))).toBe(`"${'x'.repeat(240)}…"`);
  // JSON.stringify threw on a bigint and spelt out a long array uncut.
  expect(shownText(10n)).toBe('10n');
  expect(shownText(new Array(5000).fill(1))).toBe('an array');
  expect(shownText(5)).toBe('5');
  expect(shownText(undefined)).toBe('undefined');
});

test('an object that is not property options is a literal of the wrong type; empty options are refused (§4.3, round 8)', () => {
  const o = { x: 0 };
  const objects: [unknown, string][] = [
    [new Date(0), 'to x: an object is not a value'],
    [new Number(5), 'to x: an object is not a value'],
    [new String('5px'), 'to x: an object is not a value'],
    [{}, 'to x: give to, from or both'],
  ];
  for (const [value, message] of objects) {
    expect(() => to(o, { x: value as number })).toThrow(message);
  }
  // Property options without Object.prototype still are options.
  const bare = Object.assign(Object.create(null) as object, { to: 5 });
  const p = createProgram();
  p.place(
    to(o, { x: bare as unknown as number, duration: 100, ease: 'linear' }),
    {
      at: 0,
    }
  );
  p.write(100);
  expect(o.x).toBe(5);
});

describe('ownCopy (#1)', () => {
  // The shared option copy, pinned directly rather than only through its
  // callers (Sol, Opus).
  test('each own enumerable string key read once, while still own and enumerable', () => {
    let reads = 0;
    const sym = Symbol('s');
    const o: Record<PropertyKey, unknown> = {
      get a() {
        reads++;
        delete o.b;
        Object.defineProperty(o, 'c', { enumerable: false });
        return 1;
      },
      b: 2,
      c: 3,
      d: 4,
      [sym]: 5,
    };
    const copy = ownCopy(o);
    expect(reads).toBe(1);
    expect(Object.getPrototypeOf(copy)).toBe(null);
    // b was deleted and c made non-enumerable after the keys were listed.
    expect(Object.keys(copy)).toEqual(['a', 'd']);
    expect(copy).toEqual(Object.assign(Object.create(null), { a: 1, d: 4 }));
    expect(Object.getOwnPropertySymbols(copy)).toEqual([]);
  });

  test('an inherited key is not copied, and a non-object gives an empty record', () => {
    const proto = Object.prototype as Record<string, unknown>;
    proto.inherited = 1;
    try {
      expect(Object.keys(ownCopy({ own: 1 }))).toEqual(['own']);
    } finally {
      delete proto.inherited;
    }
    for (const v of [undefined, null, 1, 'x']) {
      expect(Object.keys(ownCopy(v))).toEqual([]);
    }
  });

  test('an own enumerable key whose value is undefined is copied', () => {
    const copy = ownCopy({
      u: undefined,
      get g() {
        return undefined;
      },
    });
    expect(Object.keys(copy)).toEqual(['u', 'g']);
  });
});

describe('enumerableValue (#1)', () => {
  test('the value of an own enumerable key, else undefined or the absent value given', () => {
    const absent = Symbol('absent');
    let reads = 0;
    const o: Record<string, unknown> = Object.create({ inherited: 1 });
    o.v = 2;
    o.u = undefined;
    Object.defineProperty(o, 'g', {
      enumerable: true,
      get(this: unknown) {
        reads++;
        return this === o ? 3 : 'wrong this';
      },
    });
    Object.defineProperty(o, 'hidden', { enumerable: false, value: 4 });
    expect(enumerableValue(o, 'v')).toBe(2);
    expect(enumerableValue(o, 'g', absent)).toBe(3);
    expect(reads).toBe(1);
    expect(enumerableValue(o, 'u', absent)).toBe(undefined);
    for (const key of ['hidden', 'inherited', 'missing']) {
      expect(enumerableValue(o, key)).toBe(undefined);
      expect(enumerableValue(o, key, absent)).toBe(absent);
    }
    // A setter-only property reads as undefined, not absent.
    Object.defineProperty(o, 's', { enumerable: true, set() {} });
    expect(enumerableValue(o, 's', absent)).toBe(undefined);
  });

  test("a Proxy's descriptor asked once, its get trap not run, never the prototype's value", () => {
    const traps: string[] = [];
    const target: Record<string, unknown> = Object.create({ k: 'proto' });
    target.k = 'own';
    const p = new Proxy(target, {
      getOwnPropertyDescriptor(t, key) {
        traps.push('descriptor');
        const d = Reflect.getOwnPropertyDescriptor(t, key);
        // Gone as it is described: a later read would find the prototype's.
        delete t[key as string];
        return d;
      },
      get(t, key, r) {
        traps.push('get');
        return Reflect.get(t, key, r) as unknown;
      },
    });
    expect(enumerableValue(p, 'k')).toBe('own');
    expect(traps).toEqual(['descriptor']);
  });
});

describe("TempoError's own fields (round 12's finding 1 of the WGSL design)", () => {
  const attrs = (e: object, k: string) => {
    const d = Object.getOwnPropertyDescriptor(e, k)!;
    return [d.value, d.writable, d.enumerable, d.configurable];
  };

  test('code and then name, own, writable, enumerable and configurable; Object.keys(), String() and JSON as before', () => {
    const e = new TempoError('bind', 'no such property', { cause: 1 });
    expect(Object.keys(e)).toEqual(['code', 'name']);
    expect(attrs(e, 'code')).toEqual(['bind', true, true, true]);
    expect(attrs(e, 'name')).toEqual(['TempoError', true, true, true]);
    expect(String(e)).toBe('TempoError: no such property');
    expect(JSON.stringify(e)).toBe('{"code":"bind","name":"TempoError"}');
    expect(e.cause).toBe(1);
    expect(e).toBeInstanceOf(Error);
    const w = new TempoError('window', 'inside the frame window');
    expect(Object.keys(w)).toEqual(['code', 'name']);
    expect(String(w)).toBe('TempoWindowError: inside the frame window');
    expect(JSON.stringify(w)).toBe(
      '{"code":"window","name":"TempoWindowError"}'
    );
  });

  /** Runs `body` with `key` defined on `proto` as given, then restores it. */
  const onPrototype = (
    proto: object,
    key: string,
    descriptor: PropertyDescriptor,
    body: () => void
  ) => {
    const before = Object.getOwnPropertyDescriptor(proto, key);
    Object.defineProperty(proto, key, { configurable: true, ...descriptor });
    try {
      body();
    } finally {
      if (before) Object.defineProperty(proto, key, before);
      else delete (proto as Record<string, unknown>)[key];
    }
  };

  for (const [where, proto] of [
    ['TempoError.prototype', TempoError.prototype],
    ['Error.prototype', Error.prototype],
  ] as const) {
    for (const key of ['name', 'code']) {
      test(`a getter alone for ${key} on ${where} does not throw, and is shadowed`, () => {
        onPrototype(proto, key, { get: () => 'inherited' }, () => {
          const e = new TempoError('draw', 'm');
          expect(Object.keys(e)).toEqual(['code', 'name']);
          expect([e.code, e.name]).toEqual(['draw', 'TempoError']);
        });
      });

      test(`a setter for ${key} on ${where} is never called`, () => {
        const calls: unknown[] = [];
        onPrototype(
          proto,
          key,
          { get: () => 'inherited', set: (v: unknown) => calls.push(v) },
          () => {
            const e = new TempoError('state', 'm');
            expect([e.code, e.name]).toEqual(['state', 'TempoError']);
          }
        );
        expect(calls).toEqual([]);
      });
    }
  }

  for (const [field, descriptor] of [
    ['get', { value: () => 'from the prototype' }],
    ['set', { value: () => {} }],
    ['value', { value: 'from the prototype' }],
    ['writable', { value: false }],
    ['enumerable', { value: false }],
    ['configurable', { value: false }],
  ] as const) {
    test(`${field} on Object.prototype is not read as a descriptor's field`, () => {
      // Read inside, checked after: expect() defines properties itself.
      let got: unknown[] = [];
      onPrototype(Object.prototype, field, descriptor, () => {
        const e = new TempoError('draw', 'm');
        got = [attrs(e, 'code'), attrs(e, 'name')];
      });
      expect(got).toEqual([
        ['draw', true, true, true],
        ['TempoError', true, true, true],
      ]);
    });
  }
});

describe('the brand checks of an ordinary object (issue 1, item 103)', () => {
  /** A getter of a built-in prototype, called on `v`. */
  const getter = (proto: object, key: string) => {
    const get = Object.getOwnPropertyDescriptor(proto, key)!.get!;
    return (v: object): unknown => get.call(v);
  };
  /** The eight brand checks, each throwing on an ordinary object. */
  const BRANDS = [
    (v: object) => Date.prototype.getTime.call(v),
    getter(Map.prototype, 'size'),
    getter(Set.prototype, 'size'),
    (v: object) => WeakMap.prototype.has.call(v, {}),
    (v: object) => WeakSet.prototype.has.call(v, {}),
    getter(RegExp.prototype, 'source'),
    getter(ArrayBuffer.prototype, 'byteLength'),
    getter(SharedArrayBuffer.prototype, 'byteLength'),
  ];

  test('an ordinary object costs well under eight thrown errors with their stacks', () => {
    const N = 1000;
    const objects = () =>
      Array.from({ length: N }, (_, i) => ({ x: i, duration: 100 }));
    const time = (f: (o: object) => unknown): number => {
      const list = objects();
      const t0 = cpuMs();
      for (const o of list) f(o);
      return cpuMs() - t0;
    };
    const thrown = (o: object) => {
      for (const check of BRANDS) {
        try {
          check(o);
        } catch {
          // Each throws.
        }
      }
    };
    /** The best of seven interleaved rounds of each, as own / reference. */
    const ratio = (): number => {
      const own: number[] = [];
      const reference: number[] = [];
      for (let round = 0; round < 7; round++) {
        own.push(time(notOrdinary));
        reference.push(time(thrown));
      }
      return Math.min(...own) / Math.min(...reference);
    };
    // By CPU time (`cpuMs()`), the best of each: the checks without stacks
    // took 0.22 to 0.32 of the reference in Node, with them 0.98 to 1.06
    // (the checks are the reference's work). A bound of 0.8 leaves room for
    // a shared runner (issue 1, item 232: one read 0.62 against an earlier
    // bound of 0.6), and it is measured at most three times in all, again
    // only while over it: a cost put back stays over it every time. The
    // reference with stacks of ten frames, whatever the process's limit
    // (--stack-trace-limit=0).
    let best = Infinity;
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 10;
    try {
      for (let run = 0; run < 3 && best >= 0.8; run++) {
        best = Math.min(best, ratio());
      }
    } finally {
      Error.stackTraceLimit = limit;
    }
    expect(notOrdinary({ x: 1 })).toBeUndefined();
    expect(best).toBeLessThan(0.8);
  });

  test.each([
    ['a Map', () => new Map()],
    ['a Date', () => new Date(0)],
    ['a WeakSet', () => new WeakSet()],
    ['a RegExp', () => /x/],
    ['an ArrayBuffer', () => new ArrayBuffer(1)],
    ['a SharedArrayBuffer', () => new SharedArrayBuffer(1)],
    ['a Uint8Array', () => new Uint8Array(1)],
  ] as const)(
    '%s given Object.prototype is still named, by brand',
    (name, make) => {
      const v = Object.setPrototypeOf(make(), Object.prototype) as object;
      expect(notOrdinary(v)).toBe(name);
      buildError(
        () => to({ x: 0 }, v as never),
        new RegExp(`^to: vars must be an object, got ${name}$`)
      );
    }
  );

  test('a Proxy is ordinary, whatever its target, and runs no trap; a revoked one is named', () => {
    const traps: string[] = [];
    const handler = new Proxy(
      {},
      {
        get(_, key) {
          traps.push(String(key));
          return undefined;
        },
      }
    );
    expect(notOrdinary(new Proxy(new Map(), handler))).toBeUndefined();
    expect(notOrdinary(new Proxy({}, handler))).toBeUndefined();
    expect(traps).toEqual([]);
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(notOrdinary(proxy)).toBe('a revoked Proxy');
  });

  test('a built-in or a global changed after the module loaded runs nothing during the checks (Sol, Opus)', () => {
    const seen: [string, unknown][] = [];
    const realError = Error;
    const describe = Object.getOwnPropertyDescriptor;
    /** What `key` saw: the limit at the time. */
    const see = (key: string) => seen.push([key, realError.stackTraceLimit]);
    const planted: [object, PropertyKey][] = [
      [Date.prototype, 'getTime'],
      [Map.prototype, 'size'],
      [Set.prototype, 'size'],
      [WeakMap.prototype, 'has'],
      [WeakSet.prototype, 'has'],
      [RegExp.prototype, 'source'],
      [ArrayBuffer.prototype, 'byteLength'],
      [SharedArrayBuffer.prototype, 'byteLength'],
      [Function.prototype, 'call'],
      [Function.prototype, 'apply'],
      [Reflect, 'apply'],
      [Array.prototype, 'find'],
      [Array.prototype, Symbol.iterator],
      [Object, 'hasOwn'],
    ];
    const saved = planted.map(([o, key]) => describe(o, key)!);
    let got: (string | undefined)[] = [];
    // A known limit, so 0 is the checks' own.
    const limit = realError.stackTraceLimit;
    realError.stackTraceLimit = 10;
    try {
      planted.forEach(([o, key], i) => {
        const value = (saved[i]!.value ?? saved[i]!.get) as unknown;
        Object.defineProperty(o, key, {
          configurable: true,
          get() {
            see(String(key));
            return value;
          },
        });
      });
      // The global Error a Proxy, and a descriptor reader whose value is
      // a getter (Sol's probe).
      globalThis.Error = new Proxy(realError, {
        get(target, key) {
          see(`Error.${String(key)}`);
          return Reflect.get(target, key) as unknown;
        },
        set(target, key, value) {
          see(`Error.${String(key)} =`);
          return Reflect.set(target, key, value);
        },
      });
      Object.getOwnPropertyDescriptor = (o: unknown, key: PropertyKey) => {
        see('getOwnPropertyDescriptor');
        const d = describe(o, key);
        return o === realError && key === 'stackTraceLimit'
          ? {
              writable: true,
              get value() {
                see('descriptor value');
                return d?.value as unknown;
              },
            }
          : d;
      };
      got = [notOrdinary({ x: 1 }), notOrdinary(new Date(0))];
    } finally {
      Object.getOwnPropertyDescriptor = describe;
      globalThis.Error = realError;
      planted.forEach(([o, key], i) =>
        Object.defineProperty(o, key, saved[i]!)
      );
      realError.stackTraceLimit = limit;
    }
    expect(got).toEqual([undefined, 'a Date']);
    // Read outside the checks only, if at all: never with the limit at 0.
    expect(seen.filter(([, limit]) => limit === 0)).toEqual([]);
  });

  test('Error.stackTraceLimit is as it was after each check, and left alone where it is not writable', () => {
    const before = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit');
    try {
      Error.stackTraceLimit = 7;
      expect(notOrdinary({})).toBeUndefined();
      expect(notOrdinary(new Map())).toBe('a Map');
      expect(Error.stackTraceLimit).toBe(7);
      const frozen = { ...before, value: 5, writable: false };
      Object.defineProperty(Error, 'stackTraceLimit', frozen);
      expect(notOrdinary({})).toBeUndefined();
      expect(notOrdinary(new Set())).toBe('a Set');
      expect(Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')).toEqual(
        frozen
      );
    } finally {
      Object.defineProperty(Error, 'stackTraceLimit', before!);
    }
  });
});
