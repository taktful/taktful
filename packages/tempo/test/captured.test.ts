import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  acceptsValue,
  createProgram,
  formatValue,
  from,
  fromTo,
  repeat,
  set,
  timeline,
  to,
  type Value,
} from '../src/index.ts';
import { TempoError } from '../src/errors.ts';
import { morph } from '../src/path.ts';
import { Reference } from './support/reference.ts';

// A captured keyword's stand-ins (§4.3; issue 1, item 24): a to()'s
// captured start that is exactly one of the keywords in `captured` starts
// from the value given for it, wherever the capture is taken.

const lin = { ease: 'linear' } as const;
const WIPED = 'inset(0% 0% 0% 100%)';
const SHOWN = 'inset(0% 0% 0% 0%)';

function el(style = 'clip-path: none'): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = `<div style="${style}"></div>`;
  const e = host.firstElementChild as HTMLElement;
  document.body.append(e);
  return e;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

/**
 * The page as Chromium is on width, which happy-dom is not: no negative
 * length. With `gap`, no width from 1px to 49px either, so a stand-in of 0px
 * has values between it and the end that the page refuses.
 */
function widthRules(gap = false): void {
  vi.stubGlobal('CSS', {
    supports: (p: string, v: string) => {
      if (p !== 'width') return true;
      if (/^calc\(|^auto$/.test(v)) return true;
      const m = /^(\d*\.?\d+)px$/.exec(v);
      if (!m) return false;
      const n = Number(m[1]);
      return !gap || n === 0 || n >= 50;
    },
  });
}

/** A channel's value at T, as text, on the library and on the reference. */
function shownAt(
  p: ReturnType<typeof createProgram>,
  T: number,
  target: object,
  ch: string
): string {
  const v = p.sample(T).get(target)?.get(ch);
  const lib =
    v === undefined || v === 'baseline' ? String(v) : formatValue(v as Value);
  const ref = new Reference(p.core).sample(T);
  const chan = [...ref.keys()].find(
    (c) => c.target === target && c.name === ch
  );
  const rv = chan && ref.get(chan);
  const refText =
    rv === undefined || typeof rv === 'symbol'
      ? lib === 'baseline'
        ? 'baseline'
        : String(rv)
      : formatValue(rv);
  expect(refText, `the reference at ${T}`).toBe(lib);
  return lib;
}

/** The takeout of the brief: a wipe out from clip-path none. */
const wipeOut = (target: object, extra: object = {}) =>
  to(target, {
    clipPath: { to: WIPED, captured: { none: SHOWN } },
    duration: 100,
    ...lin,
    ...extra,
  });

function errorOf(f: () => unknown): TempoError {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(TempoError);
    return e as TempoError;
  }
  throw new Error('expected an error');
}

describe('the stand-in replaces the captured keyword', () => {
  test('a to() over clip-path none starts from the stand-in', () => {
    const a = el();
    const p = createProgram();
    p.place(wipeOut(a), { at: 0 });
    expect(shownAt(p, 0, a, 'clip-path')).toBe('inset(0% 0% 0% 0%)');
    expect(shownAt(p, 25, a, 'clip-path')).toBe('inset(0% 0% 0% 25%)');
    expect(shownAt(p, 100, a, 'clip-path')).toBe(WIPED);
    p.write(50);
    expect(a.style.clipPath).toBe('inset(0% 0% 0% 50%)');
  });

  test('a CSS keyword matches in any case', () => {
    const a = el('clip-path: NONE');
    const p = createProgram();
    p.place(wipeOut(a), { at: 0 });
    expect(shownAt(p, 50, a, 'clip-path')).toBe('inset(0% 0% 0% 50%)');
  });

  test('a capture that is not the keyword is used as it is', () => {
    const a = el('clip-path: inset(0% 0% 0% 40%)');
    const p = createProgram();
    p.place(wipeOut(a), { at: 0 });
    expect(shownAt(p, 50, a, 'clip-path')).toBe('inset(0% 0% 0% 70%)');
  });

  test("a plain object's keyword matches exactly", () => {
    const o = { x: 'auto' as string | number };
    const p = createProgram();
    p.place(
      to(o, { x: { to: 100, captured: { auto: 20 } }, duration: 100, ...lin }),
      { at: 0 }
    );
    expect(shownAt(p, 50, o, 'x')).toBe('60');
    const q = { x: 'Auto' as string | number };
    expect(
      errorOf(() =>
        createProgram().place(
          to(q, { x: { to: 100, captured: { auto: 20 } }, duration: 100 }),
          { at: 0 }
        )
      ).message
    ).toBe(
      'object x: the captured value "Auto" does not match "100"; give captured: { Auto: … } to say what to start from, or set switch to make it discrete'
    );
  });

  test("a plain object's stand-in may be the keyword in another case", () => {
    const o = { x: 'auto' };
    const p = createProgram();
    p.place(
      to(o, { x: { to: 'b', captured: { auto: 'AUTO' } }, duration: 100 }),
      { at: 0 }
    );
    expect(shownAt(p, 10, o, 'x')).toBe('AUTO');
  });

  test("a custom property's keyword matches exactly, as CSS keeps its value", () => {
    const a = el('--w: none');
    const p = createProgram();
    const wOut = (target: object) =>
      to(target, {
        '--w': { to: '100px', captured: { none: '0px' } },
        duration: 100,
        ...lin,
      });
    p.place(wOut(a), { at: 0 });
    expect(shownAt(p, 50, a, '--w')).toBe('50px');
    const b = el('--w: NONE');
    expect(
      errorOf(() => createProgram().place(wOut(b), { at: 0 })).message
    ).toBe(
      '<div> --w: the captured value "NONE" does not match "100px"; give captured: { NONE: … } to say what to start from, or set switch to make it discrete'
    );
  });

  test('on a shorthand, the stand-in expands to each longhand', () => {
    const a = el('margin: auto');
    const p = createProgram();
    p.place(
      to(a, {
        margin: { to: '10px 20px', captured: { auto: '0px' } },
        duration: 100,
        ...lin,
      }),
      { at: 0 }
    );
    expect(shownAt(p, 50, a, 'margin-top')).toBe('5px');
    expect(shownAt(p, 50, a, 'margin-left')).toBe('10px');
  });

  test('with a morph, the stand-in is the path the morph starts from', () => {
    const a = el();
    const p = createProgram();
    p.place(
      to(a, {
        clipPath: {
          to: 'path("M0 0L10 0L10 10Z")',
          morph: morph(),
          captured: { none: 'path("M0 0L0 0L0 0Z")' },
        },
        duration: 100,
        ...lin,
      }),
      { at: 0 }
    );
    expect(shownAt(p, 0, a, 'clip-path')).toBe('path("M0 0L0 0L0 0Z")');
    expect(shownAt(p, 100, a, 'clip-path')).toBe('path("M0 0L10 0L10 10Z")');
    expect(shownAt(p, 50, a, 'clip-path')).toMatch(/^path\(/);
  });
});

describe('it stays a captured start', () => {
  test('before a delayed start nothing is written: the keyword shows', () => {
    const a = el();
    const p = createProgram();
    p.place(wipeOut(a, { delay: 50 }), { at: 0 });
    expect(shownAt(p, 0, a, 'clip-path')).toBe('baseline');
    expect(shownAt(p, 49, a, 'clip-path')).toBe('baseline');
    expect(shownAt(p, 50, a, 'clip-path')).toBe(SHOWN);
    p.write(25);
    expect(a.style.clipPath).toBe('none');
    p.write(100);
    expect(a.style.clipPath).toBe('inset(0% 0% 0% 50%)');
  });

  test('a staggered start too, per target', () => {
    const a = el();
    const b = el();
    const p = createProgram();
    p.place(wipeOut([a, b], { stagger: 100 }), { at: 0 });
    expect(shownAt(p, 50, a, 'clip-path')).toBe('inset(0% 0% 0% 50%)');
    expect(shownAt(p, 50, b, 'clip-path')).toBe('baseline');
    expect(shownAt(p, 150, b, 'clip-path')).toBe('inset(0% 0% 0% 50%)');
  });
});

describe('wherever the capture is taken', () => {
  test('a later control moves the capture to the keyword: the stand-in, with no warning', () => {
    const a = el();
    const warnings: string[] = [];
    const p = createProgram({ onWarning: (m) => warnings.push(m) });
    const lower = p.place(
      fromTo(
        a,
        { clipPath: 'inset(0% 0% 0% 10%)' },
        { clipPath: 'inset(0% 0% 0% 20%)', duration: 100, ...lin }
      ),
      { at: 0 }
    );
    p.place(wipeOut(a, { delay: 200 }), { at: 0 });
    // Placed over the lower track's end, the capture is not the keyword.
    expect(shownAt(p, 250, a, 'clip-path')).toBe('inset(0% 0% 0% 60%)');
    // Released, the lower track lets go: the capture at 200 is none.
    p.release(lower, { at: 150 });
    expect(shownAt(p, 250, a, 'clip-path')).toBe('inset(0% 0% 0% 50%)');
    p.write(250);
    expect(a.style.clipPath).toBe('inset(0% 0% 0% 50%)');
    expect(warnings).toEqual([]);
  });

  test('the original capture is kept with the stand-in', () => {
    const a = el();
    const p = createProgram();
    p.place(wipeOut(a), { at: 0 });
    const P = p.core.period.placements.at(-1)!;
    const [rec] = [...P.captures.values()];
    expect(formatValue(rec!.value)).toBe(SHOWN);
    expect(rec!.keyword && formatValue(rec!.keyword)).toBe('none');
  });

  test("a finish takes the capture in the finish's virtual run", () => {
    // Below: x is set to 20 at 75. Above: from 100 ms, to 50 more than the
    // capture, with 100 for 'auto'.
    const o = { x: 'auto' as string | number };
    const p = createProgram();
    p.place(set(o, { x: { to: 20, delay: 75 } }), { at: 0 });
    const above = p.place(
      to(o, {
        x: { to: '+=50', captured: { auto: 100 } },
        delay: 100,
        duration: 100,
        ...lin,
      }),
      { at: 0 }
    );
    // Unfinished, it captures 20 at 100: 20 to 70.
    expect(shownAt(p, 150, o, 'x')).toBe('45');
    // Finished at 50, the capture is taken from the state at 50: 'auto',
    // so the stand-in, and the track shows its end, 150.
    p.finish(above, { at: 50 });
    expect(shownAt(p, 60, o, 'x')).toBe('150');
    expect(shownAt(p, 300, o, 'x')).toBe('150');
  });

  test('a repeat captures once at its start, and each iteration starts from the stand-in', () => {
    const a = el();
    const p = createProgram();
    p.place(repeat(wipeOut(a), { iterations: 2 }), { at: 0 });
    expect(shownAt(p, 50, a, 'clip-path')).toBe('inset(0% 0% 0% 50%)');
    expect(shownAt(p, 150, a, 'clip-path')).toBe('inset(0% 0% 0% 50%)');
  });

  test("a tween's own iterations too", () => {
    const a = el();
    const p = createProgram();
    p.place(wipeOut(a, { iterations: 3, delay: 10 }), { at: 0 });
    expect(shownAt(p, 5, a, 'clip-path')).toBe('baseline');
    expect(shownAt(p, 260, a, 'clip-path')).toBe('inset(0% 0% 0% 50%)');
  });
});

describe('build errors', () => {
  const opts = { to: WIPED, captured: { none: SHOWN } };
  const cases: [string, () => unknown, string][] = [
    [
      'a from()',
      () => from({}, { clipPath: opts }),
      'from clipPath: captured on a from(), whose end is the capture; write it as fromTo()',
    ],
    [
      'a fromTo()',
      () => fromTo({}, { clipPath: SHOWN }, { clipPath: opts }),
      'fromTo clipPath: captured on a fromTo(); write it as to(), whose start is captured',
    ],
    [
      'both ends written',
      () => to({}, { clipPath: { ...opts, from: SHOWN } }),
      'to clipPath: captured with from; a written start is never captured',
    ],
    [
      'a set',
      () => set({}, { clipPath: opts }),
      'set clipPath: captured on a set, which has no start',
    ],
    [
      'map',
      () => to({}, { x: { to: 1, map: Math.round, captured: { auto: 0 } } }),
      'to x: captured with map; a value map never captures',
    ],
    [
      "compose: 'add'",
      () => to({}, { x: { to: 1, compose: 'add', captured: { auto: 0 } } }),
      "to x: captured with compose: 'add'; an add track captures nothing",
    ],
    [
      "the tween's compose: 'add'",
      () => to({}, { x: { to: 1, captured: { auto: 0 } }, compose: 'add' }),
      "to x: captured with compose: 'add'; an add track captures nothing",
    ],
    [
      'switch',
      () => to({}, { clipPath: { ...opts, switch: 0.5 } }),
      'to clipPath: captured with switch; a discrete track starts from the keyword as it is',
    ],
    [
      'keyframes',
      () =>
        to(
          {},
          {
            clipPath: opts,
            keyframes: [{ clipPath: SHOWN }, { clipPath: WIPED }],
          }
        ),
      'to clipPath: captured with object keyframes that set clipPath; give clipPath a to() of its own',
    ],
    [
      'the keyword itself',
      () => to({}, { clipPath: { to: WIPED, captured: { none: 'none' } } }),
      'to clipPath: captured.none "none" is the keyword itself; give the value to start from',
    ],
    [
      'a relative stand-in',
      () => to({}, { x: { to: 10, captured: { auto: '+=10' } } }),
      'to x: captured.auto "+=10" is relative; give the value to start from',
    ],
    [
      'a function',
      () => to({}, { x: { to: 10, captured: { auto: () => 1 } as never } }),
      'to x: captured.auto is a function; give the value to start from',
    ],
    [
      'not a value',
      () => to({}, { x: { to: 10, captured: { auto: {} } as never } }),
      'to x: captured.auto an object is not a value; give a string, number or boolean',
    ],
    [
      'no keywords',
      () => to({}, { x: { to: 10, captured: {} } }),
      'to x: captured has no keywords',
    ],
    [
      'not an object',
      () => to({}, { x: { to: 10, captured: 'none' as never } }),
      'to x: captured must be an object of keywords and the values to start from, got "none"',
    ],
  ];
  for (const [name, build, message] of cases) {
    test(name, () => {
      const e = errorOf(build);
      expect(e.code).toBe('build');
      expect(e.message).toBe(message);
    });
  }

  test("a timeline's default compose: 'add' falls back to 'replace'", () => {
    const o = { x: 'auto' as string | number };
    const tl = timeline({ defaults: { compose: 'add' } }).to(o, {
      x: { to: 100, captured: { auto: 20 } },
      duration: 100,
      ...lin,
    });
    const p = createProgram();
    p.place(tl, { at: 0 });
    expect(shownAt(p, 50, o, 'x')).toBe('60');
  });
});

describe('bind errors', () => {
  const bind = (anim: ReturnType<typeof to>) =>
    errorOf(() => createProgram().place(anim, { at: 0 }));

  test('a captured keyword with no stand-in: the hint names captured', () => {
    const e = bind(to(el(), { clipPath: WIPED, duration: 100 }));
    expect(e.code).toBe('bind');
    expect(e.message).toBe(
      '<div> clipPath: the captured value "none" does not match "inset(0% 0% 0% 100%)"; give captured: { none: … } to say what to start from, or set switch to make it discrete'
    );
  });

  test('on a fromTo(), which refuses captured: a from value or a to()', () => {
    const a = el();
    const e = bind(
      fromTo(a, { opacity: 0 }, { opacity: 1, clipPath: WIPED, duration: 100 })
    );
    expect(e.message).toBe(
      '<div> clipPath: the captured value "none" does not match "inset(0% 0% 0% 100%)"; give it a from value, or write it in a to() with captured: { none: … }, or set switch to make it discrete'
    );
  });

  test("a morph's captured start: the hint, on a to() and on a fromTo()", () => {
    const end = { to: 'path("M0 0L10 0L10 10Z")', morph: morph() };
    expect(bind(to(el(), { clipPath: end, duration: 100 })).message).toBe(
      '<div> clipPath: the captured start does not morph: from: "none" is not a path() value (polygon(), shape() and none do not morph); give a from value, or give captured: { none: … } to say what to start from'
    );
    expect(
      bind(
        fromTo(
          el(),
          { opacity: 0 },
          { opacity: 1, clipPath: end, duration: 100 }
        )
      ).message
    ).toBe(
      '<div> clipPath: the captured start does not morph: from: "none" is not a path() value (polygon(), shape() and none do not morph); give a from value, or write it in a to() with captured: { none: … }'
    );
  });

  test('stand-ins for other keywords: the same hint', () => {
    const a = el();
    const e = bind(
      to(a, {
        clipPath: { to: WIPED, captured: { auto: SHOWN } },
        duration: 100,
      })
    );
    expect(e.message).toMatch(/give captured: \{ none: … \}/);
  });

  test('a stand-in that does not match the end', () => {
    const a = el();
    const e = bind(
      to(a, {
        clipPath: { to: WIPED, captured: { none: 'inset(0)' } },
        duration: 100,
      })
    );
    expect(e.code).toBe('bind');
    expect(e.message).toBe(
      '<div> clipPath: captured.none "inset(0)" does not match "inset(0% 0% 0% 100%)"; give it a value of the same shape'
    );
  });

  test('the keyword itself in another case, on a CSS property', () => {
    const a = el('clip-path: inset(0% 0% 0% 10%)');
    expect(
      bind(
        to(a, {
          clipPath: { to: WIPED, captured: { none: ' NONE' } },
          duration: 100,
        })
      ).message
    ).toBe(
      '<div> clipPath: captured.none " NONE" is the keyword itself; give the value to start from'
    );
  });

  test('two keys that are one keyword on a CSS property', () => {
    const a = el();
    expect(
      bind(
        to(a, {
          clipPath: { to: WIPED, captured: { none: SHOWN, NONE: SHOWN } },
          duration: 100,
        })
      ).message
    ).toBe(
      '<div> clipPath: captured.none and captured.NONE are the same keyword on a CSS property, which matches keywords in any case'
    );
  });

  test('a captured value of another shape: unchanged, with no hint', () => {
    const a = el('clip-path: circle(50%)');
    const e = bind(wipeOut(a));
    expect(e.message).toBe(
      '<div> clipPath: the captured value "circle(50%)" does not match "inset(0% 0% 0% 100%)"; set switch to make it discrete'
    );
  });

  test('a stand-in is checked on a placement that captures no keyword', () => {
    const a = el('clip-path: inset(0% 0% 0% 10%)');
    expect(
      bind(
        to(a, {
          clipPath: { to: WIPED, captured: { none: 'circle(5%)' } },
          duration: 100,
        })
      ).message
    ).toBe(
      '<div> clipPath: captured.none "circle(5%)" does not match "inset(0% 0% 0% 100%)"; give it a value of the same shape'
    );
    // The page must accept it.
    const b = el('width: 10px');
    expect(
      bind(
        to(b, {
          width: { to: '100px', captured: { auto: 'banana' } },
          duration: 100,
        })
      ).message
    ).toBe(
      '<div> width: captured.auto: unknown property, or the page does not accept "banana"'
    );
    // A plain object's value check.
    const o = {
      x: 5,
      [acceptsValue](_p: string, v: unknown) {
        if (v === 20) throw new Error('not twenty');
      },
    };
    expect(
      bind(to(o, { x: { to: 100, captured: { auto: 20 } }, duration: 100 }))
        .message
    ).toBe('object x: captured.auto: 20 is refused: not twenty');
    // A morph's check.
    expect(
      bind(
        to(a, {
          clipPath: {
            to: 'path("M0 0L10 0L10 10Z")',
            morph: morph(),
            captured: { none: 'inset(0)' },
          },
          duration: 100,
        })
      ).message
    ).toBe(
      '<div> clipPath: captured.none "inset(0)" does not morph: from: "inset(0)" is not a path() value (polygon(), shape() and none do not morph)'
    );
  });
});

describe('a stand-in is checked as a from value is, in a page that refuses values', () => {
  test('a relative end over the stand-in that the page refuses', () => {
    widthRules();
    const a = el('width: 200px');
    const anim = to(a, {
      width: { to: '-=100px', captured: { auto: '50px' } },
      duration: 100,
    });
    expect(errorOf(() => createProgram().place(anim, { at: 0 })).message).toBe(
      '<div> width: captured.auto: -=100px resolves to -50px, which the page does not accept'
    );
  });

  test('values between the stand-in and the end that the page refuses', () => {
    widthRules(true);
    const a = el('width: 200px');
    const anim = to(a, {
      width: { to: '100px', captured: { auto: '0px' } },
      duration: 100,
    });
    expect(
      errorOf(() => createProgram().place(anim, { at: 0 })).message
    ).toMatch(
      /^<div> width: captured\.auto: the page does not accept [\d.]+px between the ends, so it cannot interpolate; give captured a value the page accepts on the way to the end$/
    );
  });
});
