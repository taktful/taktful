// Program.presentOn (internal, for taktful's adapter, issue 1 item 150): the
// targets a placement has a contribution on at T, its own stack on a channel
// not empty there, under its control. No value is read.
import { describe, expect, test, vi } from 'vitest';
import {
  absent,
  at,
  createProgram,
  delay,
  fromTo,
  par,
  reverse,
  set,
  to,
  warp,
  type Animation,
} from '../src/index.ts';
import { nextUp } from '../src/clock.ts';
import { morph } from '../src/path.ts';

const span = () => document.createElement('span');
const fade = (el: Element, vars: Record<string, unknown>) =>
  fromTo(el, { opacity: 0 }, {
    opacity: 1,
    ease: 'linear',
    fill: 'none',
    ...vars,
  } as never);

/** 1 where `presentOn()` answers the span, 0 where it answers none. */
function row(
  make: (el: Element) => Animation,
  placedAt: number,
  times: number[]
) {
  const program = createProgram();
  const el = span();
  const p = program.place(make(el), { at: placedAt });
  return times.map((T) => {
    const on = program.presentOn(p, T);
    expect(on.length === 0 || (on.length === 1 && on[0] === el)).toBe(true);
    return on.length;
  });
}

const times = [300, 609, 610, nextUp(610), 611, 700, 1000];

describe('presentOn', () => {
  test.each([
    [
      'a one-off of 600 ms at 10, no fill',
      (el: Element) => fade(el, { duration: 600 }),
      10,
      times,
      [1, 1, 1, 0, 0, 0, 0],
    ],
    [
      '3 × 200 ms at 10, no fill',
      (el: Element) => fade(el, { duration: 200, iterations: 3 }),
      10,
      times,
      [1, 1, 1, 0, 0, 0, 0],
    ],
    [
      'a one-off of 601 ms at 10',
      (el: Element) => fade(el, { duration: 601 }),
      10,
      times,
      [1, 1, 1, 1, 1, 0, 0],
    ],
    [
      'a one-off of 100 ms at 10 that fills forwards',
      (el: Element) => fade(el, { duration: 100, fill: 'forwards' }),
      10,
      times,
      [1, 1, 1, 1, 1, 1, 1],
    ],
    [
      'an endless loop of 400 ms at 10',
      (el: Element) => fade(el, { duration: 400, iterations: Infinity }),
      10,
      times,
      [1, 1, 1, 1, 1, 1, 1],
    ],
    [
      'a one-off of 100 ms delayed 800 ms, at 10',
      (el: Element) => fade(el, { duration: 100, delay: 800 }),
      10,
      [610, 611, 809, 810, 850, 910, 911],
      [0, 0, 0, 1, 1, 1, 0],
    ],
    [
      'an endless 1 -> 1 loop at 10',
      (el: Element) =>
        fromTo(
          el,
          { opacity: 1 },
          { opacity: 1, duration: 400, iterations: Infinity }
        ),
      10,
      times,
      [1, 1, 1, 1, 1, 1, 1],
    ],
    [
      'a set of absent at 10',
      (el: Element) => set(el, { 'attr:hidden': absent }),
      10,
      times,
      [1, 1, 1, 1, 1, 1, 1],
    ],
    [
      'a warp of 600 ms at 10',
      (el: Element) => warp(fade(el, { duration: 600 }), 600, 'inOutCubic'),
      10,
      [609, 610, nextUp(610), 610.001, 611],
      [1, 1, 1, 0, 0],
    ],
    [
      'the reverse of a start cut (10 ms) at 100',
      (el: Element) => reverse(at(-590, fade(el, { duration: 600 }))),
      100,
      [100, 105, 109, 110, nextUp(110), 110.001, 111, 200],
      [1, 1, 1, 1, 1, 0, 0, 0],
    ],
    [
      'a warp of 600 ms at 1234.5',
      (el: Element) => warp(fade(el, { duration: 600 }), 600, 'inOutCubic'),
      1234.5,
      [1834, 1834.5, nextUp(1834.5), 1834.501, 1835],
      [1, 1, 0, 0, 0],
    ],
  ] as const)('%s', (_, make, placedAt, ts, expected) => {
    expect(row(make, placedAt, [...ts])).toEqual(expected);
  });

  test('none before its start, from its release on, or after a reset; frozen when cancelled', () => {
    const program = createProgram();
    const a = span();
    const b = span();
    const loop = () => fade(a, { duration: 400, iterations: Infinity });
    const released = program.place(loop(), { at: 2000 });
    const cancelled = program.place(fade(b, { duration: 100 }), { at: 2000 });
    program.cancel(cancelled, { at: 2050 });
    program.release(released, { at: 2500 });
    expect(
      [1999, 2400, 2500, 2501].map((T) => program.presentOn(released, T).length)
    ).toEqual([0, 1, 0, 0]);
    expect(
      [2050, 2500, 9000].map((T) => program.presentOn(cancelled, T).length)
    ).toEqual([1, 1, 1]);
    const program2 = createProgram();
    const endless = program2.place(loop(), { at: 0 });
    program2.reset({ at: 1000 });
    expect(
      [999, 1000, 2000].map((T) => program2.presentOn(endless, T).length)
    ).toEqual([1, 0, 0]);
  });

  test('the targets it has a contribution on, in the order first bound, each once', () => {
    const program = createProgram();
    const a = span();
    const b = span();
    const obj = { n: 0 };
    const p = program.place(
      par(
        fromTo(
          a,
          { opacity: 0, x: 0 },
          { opacity: 1, x: 10, duration: 100, fill: 'none' }
        ),
        to(obj, { n: 1, duration: 300, fill: 'none' }),
        fade(b, { duration: 200 })
      ),
      { at: 0 }
    );
    expect(program.targetsOf(p)).toEqual([a, obj, b]);
    expect(program.presentOn(p, 50)).toEqual([a, obj, b]);
    expect(program.presentOn(p, 150)).toEqual([obj, b]);
    expect(program.presentOn(p, 250)).toEqual([obj]);
    expect(program.presentOn(p, 350)).toEqual([]);
  });

  test("gives no warning where the composition would warn (an ease that isn't finite there)", () => {
    const program = createProgram();
    const el = span();
    const ease = (q: number) => (q > 0.3 && q < 0.31 ? NaN : q);
    const p = program.place(
      fromTo(el, { opacity: 0 }, { opacity: 1, duration: 1000, ease }),
      { at: 0 }
    );
    const ev = program.core.evaluator;
    const warn = vi.fn(ev.warn);
    ev.warn = warn;
    // Left out there, so nothing is present, and nothing is warned.
    expect(program.presentOn(p, 305)).toEqual([]);
    expect(program.presentOn(p, 500)).toEqual([el]);
    expect(warn).not.toHaveBeenCalled();
    // The composition's own stack warns there.
    const P = program.core.entries[0]! as never;
    const chan = [...(P as { chans: Set<never> }).chans][0]!;
    expect(ev.placementItems(P, chan, 305)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.anything(), 'ease');
  });

  test('none before its start, though a backwards fill would show there', () => {
    const program = createProgram();
    const el = span();
    const p = program.place(fade(el, { duration: 100, fill: 'backwards' }), {
      at: 500,
    });
    expect(program.presentOn(p, 100)).toEqual([]);
    expect(program.presentOn(p, 500)).toEqual([el]);
  });

  // 1e200 from 0.4 to 0.6 of the way.
  const spike = (x: number) => (x >= 1 ? 1 : x > 0.4 && x < 0.6 ? 1e200 : x);
  const A = 'M0 0L10 0L10 10Z';
  const B = 'M0 0L20 0L20 20Z';

  test('a morph past its bound whose check passed is left out there, with no warning', () => {
    const t = { d: A };
    const program = createProgram();
    const p = program.place(
      delay(
        to(t, { d: { to: B, morph: morph() }, duration: 1000, ease: spike }),
        1000
      ),
      { at: 0 }
    );
    const ev = program.core.evaluator;
    const warn = vi.fn(ev.warn);
    ev.warn = warn;
    expect(program.presentOn(p, 1500)).toEqual([]);
    expect(program.presentOn(p, 1300)).toEqual([t]);
    expect(warn).not.toHaveBeenCalled();
    // The composition leaves it out there too, with its warning.
    program.sample(1500);
    expect(warn).toHaveBeenCalledWith(expect.anything(), 'overflow');
  });

  test("a capture resolved again after a release is read with no warning (Sol's probe)", () => {
    const t = { d: A };
    const program = createProgram();
    program.place(set(t, { d: 'not a path' }), { at: 0 });
    const cover = program.place(set(t, { d: A }), { at: 0 });
    const p = program.place(
      delay(
        to(t, { d: { to: B, morph: morph() }, duration: 1000, ease: spike }),
        1000
      ),
      { at: 0 }
    );
    // The capture at 1000 is taken again: below it is now no path.
    program.release(cover, { at: 100 });
    const ev = program.core.evaluator;
    const warn = vi.fn(ev.warn);
    ev.warn = warn;
    expect(program.presentOn(p, 1500)).toEqual([t]);
    expect(warn).not.toHaveBeenCalled();
    // The composition still gives the warning there.
    program.sample(1500);
    expect(warn).toHaveBeenCalledWith(
      expect.anything(),
      'morph',
      expect.stringMatching(/not path data/)
    );
  });

  test('asking changes nothing the program shows later, when what is below the capture changes after it', () => {
    // A capture stored while asking never reaches the program's heap, so a
    // later change below it couldn't drop it: presentOn() drops it itself.
    // Here the entry below goes away after the ask, and the morph is
    // sampled inside its run, where it reads the capture.
    const build = (ask: boolean) => {
      const t = { d: A };
      const program = createProgram();
      const bad = program.place(set(t, { d: 'not a path' }), { at: 0 });
      const cover = program.place(set(t, { d: A }), { at: 0 });
      const p = program.place(
        delay(
          to(t, { d: { to: B, morph: morph() }, duration: 1000, ease: spike }),
          1000
        ),
        { at: 0 }
      );
      program.release(cover, { at: 100 });
      if (ask) expect(program.presentOn(p, 1500)).toEqual([t]);
      program.release(bad, { at: 200 });
      return program.sample(1700).get(t)?.get('d');
    };
    const asked = build(true);
    expect(asked).toEqual(build(false));
    // The morph at 0.7 (its first corner at x 17), not the discrete end
    // (x 20).
    const segs = (asked as unknown as { subpaths: { segs: number[][] }[] })
      .subpaths[0]!.segs;
    expect(segs[0]![6]).toBeCloseTo(17);
  });
});
