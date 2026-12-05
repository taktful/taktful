import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  back,
  createPlayer,
  createProgram,
  duration,
  fromTo,
  spring,
  timeline,
  to,
  TempoError,
} from '../src/index.ts';
import type { Keyframe } from '../src/tween.ts';
import { FakeClock } from './support/fake-clock.ts';
import { value } from './support/helpers.ts';

// Bind-time checks and baselines from review round 1 (§5.3.2, §5.3.3, §5.5).

const lin = { ease: 'linear' } as const;

function bindError(fn: () => unknown, pattern: RegExp): void {
  let e: unknown;
  try {
    fn();
  } catch (x) {
    e = x;
  }
  expect(e).toBeInstanceOf(TempoError);
  expect((e as TempoError).code).toBe('bind');
  expect((e as Error).message).toMatch(pattern);
}

function el(style = ''): HTMLElement {
  const e = document.createElement('div');
  e.setAttribute('style', style);
  document.body.append(e);
  return e;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('relative values and finite numbers (finding 7)', () => {
  test("'+=10px' on a plain number is a bind error", () => {
    const o = { x: 10 };
    bindError(
      () => createProgram().place(to(o, { x: '+=10px' }), { at: 0 }),
      /object x: \+=10px cannot be added to 10/
    );
  });

  test("'+=10' on a length is a bind error", () => {
    const e = el('width: 100px');
    bindError(
      () => createProgram().place(to(e, { width: '+=10' }), { at: 0 }),
      /width: \+=10 cannot be added to 100px/
    );
  });

  test('a relative to in fromTo is checked against the authored start', () => {
    const o = { x: 0 };
    bindError(
      () =>
        createProgram().place(fromTo(o, { x: 5 }, { x: '+=1px' }), { at: 0 }),
      /\+=1px cannot be added to 5/
    );
  });

  test('a relative end is checked against the resolved relative start', () => {
    const forms = {
      fromTo: (o: object, s: string, e: string) =>
        fromTo(o, { x: s }, { x: e, duration: 100, ...lin }),
      array: (o: object, s: string, e: string) =>
        to(o, { x: [s, e], duration: 100, ...lin }),
    };
    for (const make of Object.values(forms)) {
      // The start is 0 + 10px = 10px, and 1 cannot add to it.
      bindError(
        () =>
          createProgram({ onWarning: () => {} }).place(
            make({ x: 0 }, '+=10px', '+=1'),
            { at: 0 }
          ),
        /object x: \+=1 cannot be added to 10px/
      );
      // The start is 10 - 10 = 0, and 5px adds to it.
      const o = { x: 10 as unknown };
      const p = createProgram({ onWarning: () => {} });
      p.place(make(o, '-=10', '+=5px'), { at: 0 });
      p.write(0);
      expect(o.x).toBe(0);
      p.write(50);
      expect(o.x).toBe('2.5px');
      p.write(100);
      expect(o.x).toBe('5px');
    }
  });

  test('compatible relative values still work', () => {
    const o = { x: 10 };
    const p = createProgram();
    p.place(to(o, { x: '-=4', duration: 100, ...lin }), { at: 0 });
    expect(value(p, 100, o, 'x')).toBe(6);
  });

  test('non-finite numbers from a function are bind errors, a string that overflows is discrete; literal ones build errors', () => {
    const o = { x: 0 };
    bindError(
      () =>
        createProgram().place(to(o, { x: (() => NaN) as never }), { at: 0 }),
      /object x: .*not a finite number/
    );
    // A string is kept as written (issue 1, item 118): beside a number it
    // is a mismatch.
    bindError(
      () => createProgram().place(to(o, { x: '1e999' }), { at: 0 }),
      /object x: the captured value "0" does not match "1e999"; set switch/
    );
    // A literal is checked once per tween, on an element too (§4.3).
    for (const v of [NaN, Infinity, -Infinity]) {
      for (const target of [o, el()]) {
        expect(() => to(target, { x: v })).toThrow(
          new RegExp(`^to x: ${String(v)} is not a finite number$`)
        );
      }
    }
  });
});

describe('transform baselines and values (finding 8)', () => {
  test('an inline translate with var() binds from the computed value', () => {
    const e = el('--offset: 30px; translate: var(--offset)');
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (t: Element) =>
        ({
          getPropertyValue: (p: string) =>
            t === e && p === 'translate'
              ? '30px'
              : t === e && p === '--offset'
                ? '30px'
                : '',
        }) as CSSStyleDeclaration
    );
    const p = createProgram();
    p.place(to(e, { x: 100, duration: 100, ...lin }), { at: 0 });
    p.write(50);
    expect(e.style.translate).toBe('65px 0px');
    p.restore();
    expect(e.style.getPropertyValue('translate')).toBe('var(--offset)');
  });

  test('var() in an authored transform endpoint resolves at bind', () => {
    const e = el('--x: 40px');
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (t: Element) =>
        ({
          getPropertyValue: (p: string) =>
            t === e && p === '--x' ? '40px' : '',
        }) as CSSStyleDeclaration
    );
    const p = createProgram();
    p.place(to(e, { x: 'var(--x)', duration: 100, ...lin }), { at: 0 });
    p.write(50);
    expect(e.style.translate).toBe('20px 0px');
  });

  test('components are split at top-level spaces only', () => {
    const e = el('translate: calc(50px + 25%) 0px');
    const p = createProgram();
    p.place(to(e, { y: 10, duration: 100, ...lin }), { at: 0 });
    p.write(100);
    expect(e.style.translate).toBe('calc(50px + 25%) 10px');
  });
});

describe('restore of an inherited plain-object property (finding 10)', () => {
  test('restore leaves no own property', () => {
    const o = Object.create({ x: 3 }) as { x: number };
    const p = createProgram();
    p.place(to(o, { x: 10, duration: 100, ...lin }), { at: 0 });
    p.write(50);
    expect(Object.hasOwn(o, 'x')).toBe(true);
    expect(p.check()).toEqual([]);
    p.restore();
    expect(Object.hasOwn(o, 'x')).toBe(false);
    expect(o.x).toBe(3);
  });
});

describe('a value CSS refuses at the midpoint (finding 12)', () => {
  // happy-dom accepts every value, so this stands in for Chromium's rule
  // that z-index takes integers only (the e2e test runs it for real).
  function integerZIndex(): void {
    vi.stubGlobal('CSS', {
      supports: (p: string, v: string) =>
        p === 'z-index' ? /^-?\d+$|^auto$/.test(v) : true,
    });
  }

  test('an integer property rounds when both ends are integers', () => {
    integerZIndex();
    const e = el('z-index: 0; position: relative');
    const p = createProgram();
    p.place(to(e, { zIndex: 10, duration: 100, ...lin }), { at: 0 });
    for (const [T, z] of [
      [37, '4'],
      [50, '5'],
      [64, '6'],
      [100, '10'],
    ] as const) {
      p.write(T);
      expect(e.style.zIndex).toBe(z);
    }
  });

  test('a refused value between ends that are not integers is a bind error', () => {
    vi.stubGlobal('CSS', {
      supports: (p: string, v: string) =>
        p === 'z-index' ? /^-?\d+$|^0\.5$|^1\.5$/.test(v) : true,
    });
    const e = el('position: relative');
    bindError(
      () =>
        createProgram().place(
          fromTo(e, { zIndex: '0.5' }, { zIndex: '1.5', duration: 100 }),
          { at: 0 }
        ),
      /zIndex: the page does not accept 0\.75 between the ends/
    );
  });
});

test('a structured value is probed where each changing number is fractional', () => {
  // Chromium refuses repeat(4.5, 1fr); 0.5 and 0.3 give 7 and 5.
  vi.stubGlobal('CSS', {
    supports: (_p: string, v: string) => !/repeat\(\s*-?\d*\.\d/.test(v),
  });
  const e = el();
  bindError(
    () =>
      createProgram().place(
        fromTo(
          e,
          { gridTemplateColumns: 'repeat(2, 1fr)' },
          { gridTemplateColumns: 'repeat(12, 1fr)', duration: 100 }
        ),
        { at: 0 }
      ),
    /does not accept repeat\(4\.5,? ?1fr\)/
  );
});

describe('keyframes (finding 9)', () => {
  test('a trailing keyframe with no properties holds, lengthening the tween', async () => {
    const o = { x: 0 };
    const anim = to(o, {
      duration: 1000,
      keyframes: [{ x: 100 }, { duration: 500 }],
    });
    expect(duration(anim)).toBe(1000);
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const pb = player.play(anim);
    const ran: number[] = [];
    void player.after(pb, (t) => ran.push(t));
    clock.advance(600);
    clock.tick();
    expect(o.x).toBe(100);
    expect(ran).toEqual([]);
    clock.advance(1000);
    expect(ran).toEqual([1000]);
  });

  test('a keyframe with a spring ease takes the spring’s duration', () => {
    const o = { x: 0 };
    const s = spring();
    const anim = to(o, {
      keyframes: [
        { x: 100, ease: s },
        { x: 0, duration: 200 },
      ],
    });
    expect(duration(anim)).toBeCloseTo(s.springDuration! + 200, 9);
    expect(() =>
      to(o, { keyframes: [{ x: 100, ease: s, duration: 300 }] })
    ).toThrow(/spring/);
  });

  test('keyframe durations that differ from the tween’s own duration are an error', () => {
    const o = { x: 0 };
    expect(() =>
      to(o, {
        duration: 1000,
        keyframes: [
          { x: 1, duration: 200 },
          { x: 2, duration: 300 },
        ],
      })
    ).toThrow(/keyframe durations/);
    const ok = to(o, {
      duration: 500,
      keyframes: [
        { x: 1, duration: 200 },
        { x: 2, duration: 300 },
      ],
    });
    expect(duration(ok)).toBe(500);
    // A duration from defaults is not the tween's own.
    const tl = timeline({ defaults: { duration: 1000 } }).to(o, {
      keyframes: [
        { x: 1, duration: 200 },
        { x: 2, duration: 300 },
      ],
    });
    expect(duration(tl)).toBe(500);
  });
});

test('a relative value on a CSS shorthand is a bind error', () => {
  const e = el('margin: 5px');
  bindError(
    () => createProgram().place(to(e, { margin: '+=10px' }), { at: 0 }),
    /margin: relative values are not allowed on a shorthand/
  );
});

describe("an object keyframe's near miss of ease or duration (§4.3)", () => {
  const place = (target: object, kf: Keyframe) =>
    createProgram().place(to(target, { keyframes: [kf] }), { at: 0 });

  test.each([
    ['eas', 'linear', 'ease'],
    ['esae', 'linear', 'ease'],
    ['Ease', 'linear', 'ease'],
    ['easy', 'linear', 'ease'],
    ['eas', (p: number) => p, 'ease'],
    ['easing', 'linear', 'ease'],
    ['durration', 300, 'duration'],
    ['duraton', 300, 'duration'],
    // Two edits from duration.
    ['durasjon', 300, 'duration'],
    ['dur', 300, 'duration'],
  ])("%s: %s on an object hints at the keyframe's %s", (name, v, option) => {
    bindError(
      () => place({ x: 0 }, { x: 1, [name]: v }),
      new RegExp(
        `^object ${name}: the object has no property ${name}; did you mean the keyframe's ${option}\\?$`
      )
    );
  });

  test.each([
    // Two edits from ease, three from duration.
    ['eazz', 'linear'],
    ['durasjonn', 300],
    // The value does not fit the option.
    ['eas', 1],
    ['easing', 1],
    ['durration', '300ms'],
    ['durration', () => 300],
    ['dur', 'linear'],
  ])('%s: %s has no hint', (name, v) => {
    bindError(
      () => place({ x: 0 }, { x: 1, [name]: v }),
      new RegExp(`^object ${name}: the object has no property ${name}$`)
    );
  });

  test.each([
    'phase',
    'rate',
    'fade',
    'wave',
    'name',
    'date',
    'mask',
    'edge',
    'pause',
    'as',
    'es',
    'page',
  ])('an ordinary name has no hint: %s', (name) => {
    for (const v of ['linear', 300]) {
      bindError(
        () => place({ x: 0 }, { x: 1, [name]: v }),
        new RegExp(`^object ${name}: the object has no property ${name}$`)
      );
    }
  });

  test.each(['base', 'case', 'else'])(
    '%s, one edit from ease, hints only with an ease value',
    (name) => {
      bindError(
        () => place({ x: 0 }, { x: 1, [name]: 300 }),
        new RegExp(`^object ${name}: the object has no property ${name}$`)
      );
      bindError(
        () => place({ x: 0 }, { x: 1, [name]: 'linear' }),
        /; did you mean the keyframe's ease\?$/
      );
    }
  );

  test('Object.prototype names have no hint', () => {
    // An object of no prototype has none of them, so the bind error is the
    // missing property's. (On an element, `constructor` stops earlier, at
    // the shorthand table: issue #1.)
    for (const name of ['constructor', '__proto__', 'toString', 'valueOf']) {
      for (const v of ['x', 1]) {
        bindError(
          () => place(Object.create(null) as object, { [name]: v }),
          new RegExp(`^object ${name}: the object has no property ${name}$`)
        );
      }
    }
  });

  test.each([
    ['eas', 'linear', 'ease'],
    ['durration', 100, 'duration'],
  ])('%s: %s on an element hints too', (name, v, option) => {
    bindError(
      () => place(el(), { [name]: v }),
      new RegExp(`${name}: .*; did you mean the keyframe's ${option}\\?$`)
    );
  });

  test.each([
    ['eas', 'a factory ease'],
    ['easing', 'a factory ease'],
  ])(
    '%s: %s on an element hints, though the ease fails as a function value',
    (name) => {
      bindError(
        () => place(el(), { [name]: back(1.7) }),
        new RegExp(
          `^<div> ${name}: a function value returned NaN, which is not a finite number; did you mean the keyframe's ease\\?$`
        )
      );
      bindError(
        () => place(el(), { [name]: (p: number) => p }),
        new RegExp(
          `^<div> ${name}: a function value returned .*; did you mean the keyframe's ease\\?$`
        )
      );
    }
  );

  test('a function value that fails on an element, not a near miss, has no hint', () => {
    bindError(
      () => place(el(), { opacity: () => Number.NaN }),
      /^<div> opacity: a function value returned NaN, which is not a finite number$/
    );
  });

  test('a ten-character name two edits from duration hints', () => {
    // Pins the length cap: a lower cap drops this hint.
    bindError(
      () => place({ x: 0 }, { x: 1, durrationn: 300 }),
      /; did you mean the keyframe's duration\?$/
    );
  });

  test('an unrelated unknown name has no hint', () => {
    bindError(
      () => place({ x: 0 }, { x: 1, colour: 1 }),
      /^object colour: the object has no property colour$/
    );
    bindError(
      () => place(el(), { foo: 'linear' }),
      /^<div> foo: unknown property, or the page does not accept "linear"$/
    );
  });

  test("a near miss on the tween's own properties has no hint", () => {
    bindError(
      () => createProgram().place(to({ x: 0 }, { eas: 'linear' }), { at: 0 }),
      /^object eas: the object has no property eas$/
    );
  });

  test('a near miss the object holds, not as a value, has no hint', () => {
    bindError(
      () => place({ eas: null }, { eas: 'linear' }),
      /^object eas: the property must hold a number or a string$/
    );
  });

  test('a near miss the target has, own or inherited, is a property', () => {
    for (const o of [{ eas: 0 }, Object.create({ eas: 0 }) as object]) {
      createProgram().place(to(o, { keyframes: [{ eas: 1 }], ...lin }), {
        at: 0,
      });
    }
  });
});
