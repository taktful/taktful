import vm from 'node:vm';
import { describe, expect, test, vi } from 'vitest';
import type { Animation, Node } from '../src/anim.ts';
import {
  at,
  createPlayer,
  createProgram,
  delay,
  duration,
  from,
  fromTo,
  hold,
  loop,
  marker,
  par,
  repeat,
  reverse,
  seq,
  set,
  speed,
  spring,
  TempoError,
  discreteProps,
  timeline,
  to,
  warp,
  type StaggerOptions,
  type Timeline,
  type TimelineDefaults,
  type TweenOptions,
  type TweenVars,
} from '../src/index.ts';
import { cssAccepts } from '../src/channels.ts';
import { describeTarget } from '../src/errors.ts';
import { morph } from '../src/morph.ts';
import { formatValue } from '../src/values.ts';
import {
  staggerOffsets,
  toTargetList,
  type StaggerFrom,
} from '../src/tween.ts';
import { FakeClock } from './support/fake-clock.ts';
import * as varsModule from './support/vars-module.ts';
import { close, value } from './support/helpers.ts';

// §4: positions, lowering, durations.

const lin = { ease: 'linear' } as const;

const buildErr = (f: () => unknown, message: RegExp): void => {
  let error: unknown;
  try {
    f();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(TempoError);
  expect((error as TempoError).code).toBe('build');
  expect((error as TempoError).message).toMatch(message);
};

describe('positions (§4.2)', () => {
  const t = () => ({ x: 0 });
  test('the forms of a position', () => {
    const a = t();
    const tl = timeline({ defaults: { duration: 100 } })
      .to(a, { x: 1 }) // 0-100
      .to(a, { x: 2 }, '+=50') // 150-250
      .label('L')
      .to(a, { x: 3 }, '<') // 150-250
      .to(a, { x: 4 }, '>-=20') // 230-330
      .to(a, { x: 5 }, 'L+=500') // 750-850
      .to(a, { x: 6 }, '<-=100') // 650-750
      .marker('m', null, 900);
    expect(tl.duration).toBe(900);
    const starts = (tl.node as Extract<Node, { kind: 'par' }>).children.map(
      (c) => (c.kind === 'at' ? c.offset : 0)
    );
    expect(starts).toEqual([0, 150, 150, 230, 750, 650, 900]);
  });

  test("'<' and '>' skip labels and markers and refer to the whole tween", () => {
    const a = t();
    const tl = timeline()
      .to([a, t()], { x: 1, duration: 100, stagger: 50, delay: 10 })
      .marker('m')
      .label('later', 1000)
      .to(a, { x: 2, duration: 10 }, '>');
    const kids = (tl.node as Extract<Node, { kind: 'par' }>).children;
    expect((kids[2] as Extract<Node, { kind: 'at' }>).offset).toBe(160);
  });

  test('positions are resolved at the call and durations are static', () => {
    const tl = timeline()
      .add(hold(300))
      .add(loop(hold(10)), '-=100');
    expect(tl.duration).toBe(Infinity);
    expect(duration(par(hold(5), hold(9)))).toBe(9);
    expect(duration(seq(hold(5), hold(9)))).toBe(14);
    expect(duration(at(-3, hold(9)))).toBe(6);
    expect(duration(at(-30, hold(9)))).toBe(0);
    expect(duration(delay(hold(9), 4))).toBe(13);
    expect(duration(repeat(hold(10), { iterations: 2.5, gap: 4 }))).toBe(33);
    expect(duration(reverse(hold(10)))).toBe(10);
    expect(duration(speed(hold(10), 4))).toBe(2.5);
    expect(duration(warp(hold(10), 70, 'inQuad'))).toBe(70);
    expect(duration(marker('m'))).toBe(0);
    expect(repeat(hold(10), { iterations: 1 })).toBeInstanceOf(Object);
  });

  // The offset's digits are `\d+(?:\.\d*)?`, not `\d+\.?\d*`, which split a
  // run of n digits n ways: 30,000 digits and `!` took about 1 s to reject.
  test('a long offset that is not a number is rejected: under 50 ms', () => {
    const position = '+=' + '1'.repeat(30_000) + '!';
    const place = () => timeline().to(t(), { x: 1 }, position);
    buildErr(place, /cannot read position/);
    // The least of up to five tries, stopping at one under the bound or
    // after two over 10 times it; the machine is shared, so one try can
    // lose its time slice.
    const bound = 50;
    let best = Infinity;
    let over = 0;
    for (let round = 0; round < 5 && best >= bound; round++) {
      const t0 = performance.now();
      expect(place).toThrow(TempoError);
      const ms = performance.now() - t0;
      best = Math.min(best, ms);
      if (ms > 10 * bound && ++over === 2) break;
    }
    expect(best).toBeLessThan(bound);
  });
});

describe('a timeline is a builder until first used (§4, R2)', () => {
  const t = () => ({ x: 0 });
  const kids = (tl: Timeline) =>
    (tl.node as Extract<Node, { kind: 'par' }>).children.length;
  const frozen = (call: () => unknown, by: RegExp) => {
    let error: unknown;
    try {
      call();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(TempoError);
    expect((error as TempoError).code).toBe('build');
    expect((error as TempoError).message).toMatch(/cannot change/);
    expect((error as TempoError).message).toMatch(/clone\(\)/);
    expect((error as TempoError).message).toMatch(by);
  };

  test('every builder call appends and returns the same timeline', () => {
    const a = t();
    const tl = timeline({ defaults: { duration: 100 } });
    expect(tl.to(a, { x: 1 })).toBe(tl);
    expect(tl.from(a, { x: 2 })).toBe(tl);
    expect(tl.fromTo(a, { x: 0 }, { x: 3 })).toBe(tl);
    expect(tl.set(a, { x: 4 })).toBe(tl);
    expect(tl.add(hold(50))).toBe(tl);
    expect(tl.label('L')).toBe(tl);
    expect(tl.marker('m')).toBe(tl);
    expect(tl.duration).toBe(350);
    expect(kids(tl)).toBe(6);
  });

  test('`if (x) tl.to(…)`, its result unused, keeps the tween', () => {
    const a = t();
    const tl = timeline().to(a, { x: 1, duration: 100 });
    const more = true;
    if (more) tl.to(a, { x: 2, duration: 100 });
    expect(tl.duration).toBe(200);
    // `tl = tl.to(…)` still works: the same timeline.
    let out = timeline();
    out = out.to(a, { x: 1, duration: 100 });
    expect(out.duration).toBe(100);
  });

  test('reading the duration does not freeze it', () => {
    const a = t();
    const tl = timeline().to(a, { x: 1, duration: 100 });
    expect(duration(tl)).toBe(100);
    expect(tl.duration).toBe(100);
    tl.to(a, { x: 2, duration: 100 });
    expect(duration(tl)).toBe(200);
  });

  test('placing it in a program freezes it', () => {
    const a = t();
    const tl = timeline().to(a, { x: 1, duration: 100 });
    createProgram().place(tl, { at: 0 });
    frozen(() => tl.to(a, { x: 2 }), /placing it \(play\(\) or place\(\)\)/);
  });

  test('a placement that does not bind still freezes it', () => {
    const tl = timeline().to({ x: 'a' }, { x: 1, duration: 100 });
    expect(() => createProgram().place(tl, { at: 0 })).toThrow(TempoError);
    frozen(
      () => tl.to({ x: 0 }, { x: 2 }),
      /placing it \(play\(\) or place\(\)\)/
    );
  });

  test('playing it freezes it', () => {
    const a = t();
    const tl = timeline().to(a, { x: 1, duration: 100 });
    const player = createPlayer({ clock: new FakeClock() });
    player.play(tl);
    frozen(() => tl.set(a, { x: 2 }), /placing it \(play\(\) or place\(\)\)/);
    player.dispose();
  });

  test('adding it to another timeline freezes it', () => {
    const a = t();
    const child = timeline().to(a, { x: 1, duration: 100 });
    const parent = timeline().add(child);
    frozen(() => child.to(a, { x: 2 }), /add\(\) into another timeline/);
    // The parent is not frozen by that.
    parent.to(a, { x: 3, duration: 100 });
    expect(parent.duration).toBe(200);
  });

  test.each([
    ['seq', (tl: Timeline) => seq(tl)],
    ['par', (tl: Timeline) => par(tl)],
    ['at', (tl: Timeline) => at(10, tl)],
    ['delay', (tl: Timeline) => delay(tl, 10)],
    ['repeat', (tl: Timeline) => repeat(tl, { iterations: 2 })],
    ['repeat', (tl: Timeline) => repeat(tl, { iterations: 1 })],
    ['loop', (tl: Timeline) => loop(tl)],
    ['reverse', (tl: Timeline) => reverse(tl)],
    ['speed', (tl: Timeline) => speed(tl, 2)],
    ['warp', (tl: Timeline) => warp(tl, 100, 'linear')],
  ] as const)('%s() freezes it', (name, combine) => {
    const a = t();
    const tl = timeline().to(a, { x: 1, duration: 100 });
    combine(tl);
    frozen(() => tl.to(a, { x: 2 }), new RegExp(`${name}\\(\\)`));
  });

  test.each([
    ['seq, endless first child', (tl: Timeline) => seq(loop(hold(100)), tl)],
    ['seq, not an animation', (tl: Timeline) => seq(tl, 'x' as never)],
    ['par, not an animation', (tl: Timeline) => par(tl, 'x' as never)],
    ['at, offset not finite', (tl: Timeline) => at(NaN, tl)],
    ['delay before 0', (tl: Timeline) => delay(tl, -1)],
    ['repeat 0 times', (tl: Timeline) => repeat(tl, { iterations: 0 })],
    [
      'repeat once, gap < 0',
      (tl: Timeline) => repeat(tl, { iterations: 1, gap: -1 }),
    ],
    ['loop, gap < 0', (tl: Timeline) => loop(tl, { gap: -1 })],
    ['speed 0', (tl: Timeline) => speed(tl, 0)],
    ['speed < 0', (tl: Timeline) => speed(tl, -1)],
    ['warp, unknown ease', (tl: Timeline) => warp(tl, 100, 'nope' as never)],
    ['warp, duration < 0', (tl: Timeline) => warp(tl, -5, 'linear')],
  ] as const)(
    'a combinator that throws does not freeze it: %s',
    (_, combine) => {
      const a = t();
      const tl = timeline().to(a, { x: 1, duration: 100 });
      expect(() => combine(tl)).toThrow(TempoError);
      tl.to(a, { x: 2, duration: 100 });
      expect(tl.duration).toBe(200);
      // Used after that, it is the timeline with both tweens.
      expect(kids(tl)).toBe(2);
    }
  );

  test('reading its node freezes it', () => {
    const a = t();
    const tl = timeline().to(a, { x: 1, duration: 100 });
    void tl.node;
    frozen(() => tl.label('L'), /node/);
  });

  test('every builder call on a frozen timeline throws, and changes nothing', () => {
    const a = t();
    const tl = timeline().to(a, { x: 1, duration: 100 });
    seq(tl);
    const calls: (() => unknown)[] = [
      () => tl.to(a, { x: 2 }),
      () => tl.from(a, { x: 2 }),
      () => tl.fromTo(a, { x: 0 }, { x: 2 }),
      () => tl.set(a, { x: 2 }),
      () => tl.add(hold(10)),
      () => tl.label('L'),
      () => tl.marker('m'),
    ];
    for (const call of calls) frozen(call, /seq\(\)/);
    expect(tl.duration).toBe(100);
    expect(kids(tl)).toBe(1);
  });

  test('adding a timeline to itself throws, before freezing it', () => {
    const a = t();
    const tl = timeline().to(a, { x: 1, duration: 100 });
    expect(() => tl.add(tl)).toThrow(/itself/);
    tl.to(a, { x: 2, duration: 100 });
    expect(tl.duration).toBe(200);
  });

  test('a builder call that throws leaves the timeline unchanged and unfrozen', () => {
    const a = t();
    const child = timeline().to(a, { x: 1, duration: 100 });
    const tl = timeline().to(a, { x: 1, duration: 100 });
    expect(() => tl.to(a, { x: 2 }, 'nope')).toThrow(/unknown label/);
    expect(() => tl.to(a, { x: 2, duration: -1 })).toThrow();
    expect(() => tl.add(child, -5)).toThrow(/>= 0/);
    expect(() => tl.label('<bad')).toThrow(/label/);
    expect(() => tl.add('x' as never)).toThrow(/animation/);
    expect(tl.duration).toBe(100);
    // Neither the timeline nor the argument of the add that failed froze.
    tl.to(a, { x: 3, duration: 100 });
    child.to(a, { x: 3, duration: 100 });
    expect(tl.duration).toBe(200);
    expect(child.duration).toBe(200);
  });

  test('clone(): a new, unfrozen timeline with the same entries, labels and defaults', () => {
    const a = t();
    const base = timeline({ defaults: { duration: 100 } })
      .to(a, { x: 1 })
      .label('L', 50);
    const placed = createProgram();
    placed.place(base, { at: 0 });
    const copy = base.clone();
    expect(copy).not.toBe(base);
    expect(copy.duration).toBe(100);
    // Its labels, positions and defaults are base's.
    copy.to(a, { x: 2 }, 'L').to(a, { x: 3 }, '<');
    expect(copy.duration).toBe(150);
    expect(kids(copy)).toBe(3);
    // Independent: base is unchanged, and another clone does not see it.
    expect(base.duration).toBe(100);
    expect(kids(base)).toBe(1);
    expect(base.clone().duration).toBe(100);
    // The clone shares base's entry nodes.
    const first = (tl: Timeline) =>
      (tl.node as Extract<Node, { kind: 'par' }>).children[0];
    expect(first(copy)).toBe(first(base));
  });

  test('clone() of an unused timeline does not freeze it', () => {
    const a = t();
    const base = timeline().to(a, { x: 1, duration: 100 });
    const copy = base.clone().to(a, { x: 2, duration: 100 });
    base.to(a, { x: 3, duration: 50 });
    expect(base.duration).toBe(150);
    expect(copy.duration).toBe(200);
  });

  test('the hazard that remains: two calls on one unused timeline build one timeline', () => {
    const a = t();
    const base = timeline().to(a, { x: 1, duration: 100 });
    const one = base.to(a, { x: 2, duration: 100 });
    const two = base.to(a, { x: 3, duration: 100 });
    expect(one).toBe(two);
    expect(base.duration).toBe(300);
  });
});

describe('lowering (§4.5)', () => {
  test('stagger distances', () => {
    expect(staggerOffsets(5, 10)).toEqual([0, 10, 20, 30, 40]);
    expect(staggerOffsets(5, { each: 10, from: 'end' })).toEqual([
      40, 30, 20, 10, 0,
    ]);
    expect(staggerOffsets(5, { each: 10, from: 'center' })).toEqual([
      20, 10, 0, 10, 20,
    ]);
    expect(staggerOffsets(5, { each: 10, from: 'edges' })).toEqual([
      0, 10, 20, 10, 0,
    ]);
    expect(staggerOffsets(5, { each: 10, from: 1 })).toEqual([
      10, 0, 10, 20, 30,
    ]);
    expect(staggerOffsets(5, { amount: 100 })).toEqual([0, 25, 50, 75, 100]);
    expect(staggerOffsets(3, { amount: 100, ease: 'inQuad' })).toEqual([
      0, 25, 100,
    ]);
    expect(staggerOffsets(1, { amount: 100 })).toEqual([0]);
    const grid = staggerOffsets(4, { each: 10, grid: [2, 2], from: 'start' });
    expect(grid[3]).toBeCloseTo(10 * Math.SQRT2, 12);
    expect(
      staggerOffsets(4, { each: 10, grid: [2, 2], from: 'start', axis: 'x' })
    ).toEqual([0, 10, 0, 10]);
    const r1 = staggerOffsets(6, { each: 10, from: 'random', seed: 3 });
    expect(r1).toEqual(
      staggerOffsets(6, { each: 10, from: 'random', seed: 3 })
    );
    expect([...r1].sort((a, b) => a - b)).toEqual([0, 10, 20, 30, 40, 50]);
    expect(() => staggerOffsets(3, { each: 1, from: 'random' })).toThrow(
      /seed/
    );
  });

  test("the stagger's iterations repeat each target; the tween's repeat the group", () => {
    const a = { x: 0 };
    const b = { x: 0 };
    const wave = fromTo(
      [a, b],
      { x: 0 },
      { x: 100, duration: 100, stagger: { each: 50, iterations: 2 }, ...lin }
    );
    expect(wave.duration).toBe(250);
    const group = fromTo(
      [a, b],
      { x: 0 },
      { x: 100, duration: 100, stagger: 50, iterations: 2, ...lin }
    );
    expect(group.duration).toBe(300);
    const p = createProgram();
    p.place(group, { at: 0 });
    // Copy 1 of the group starts at 150: a restarts while b is in its first.
    close(value(p, 175, a, 'x'), 25);
    close(value(p, 175, b, 'x'), 0);
  });

  test('array keyframes split the duration evenly, with the first as the start', () => {
    const a = { x: 99 };
    const p = createProgram();
    p.place(to(a, { x: [0, 100, 50], duration: 200, ...lin }), { at: 0 });
    close(value(p, 0, a, 'x'), 0);
    close(value(p, 50, a, 'x'), 50);
    close(value(p, 100, a, 'x'), 100);
    close(value(p, 150, a, 'x'), 75);
  });

  test('object keyframes share what is left of the duration, and a missing property holds', () => {
    const a = { x: 0, y: 0 };
    const p = createProgram();
    p.place(
      to(a, {
        keyframes: [{ x: 100 }, { y: 50, duration: 200 }, { x: 0 }],
        duration: 400,
        ...lin,
      }),
      { at: 0 }
    );
    close(value(p, 50, a, 'x'), 50);
    close(value(p, 200, a, 'x'), 100);
    close(value(p, 200, a, 'y'), 25);
    close(value(p, 350, a, 'x'), 50);
    expect(() =>
      to(a, { keyframes: [{ x: 1, duration: 500 }, { x: 2 }], duration: 400 })
    ).toThrow(/exceed/);
  });

  describe("object keyframes: a property holds to the keyframes' end, the fill acts before and after (§4.5)", () => {
    const at =
      (p: ReturnType<typeof createProgram>, o: object, k: string) =>
      (t: number) =>
        value(p, t, o, k);

    test("fill: 'none' holds through a segment that omits the property", () => {
      const o = { x: 7 };
      const p = createProgram();
      p.place(
        fromTo(
          o,
          { x: 0 },
          {
            keyframes: [
              { x: 10, duration: 100 },
              { duration: 100 },
              { x: 20, duration: 100 },
            ],
            fill: 'none',
            ...lin,
          }
        ),
        { at: 0 }
      );
      // Was the base, 7 and 13.5: the first segment let go at 100.
      expect([150, 200, 250, 300, 301].map(at(p, o, 'x'))).toEqual([
        10,
        10,
        15,
        20,
        'baseline',
      ]);
    });

    test("fill: 'none' holds a property through trailing keyframes, then lets go at the tween's end", () => {
      const o = { x: 0, y: 0 };
      const p = createProgram();
      p.place(
        to(o, {
          keyframes: [{ x: 10 }, { y: 50 }, { x: 20 }],
          duration: 300,
          fill: 'none',
          ...lin,
        }),
        { at: 0 }
      );
      expect([150, 250, 300, 301].map(at(p, o, 'y'))).toEqual([
        25,
        50,
        50,
        'baseline',
      ]);
      expect([150, 250, 301].map(at(p, o, 'x'))).toEqual([10, 15, 'baseline']);
    });

    test("fill: 'backwards' fills before the first segment and lets go at the keyframes' end", () => {
      const o = { x: 7 };
      const p = createProgram();
      p.place(
        fromTo(
          o,
          { x: 0 },
          {
            keyframes: [
              { x: 10, duration: 100 },
              { duration: 100 },
              { x: 20, duration: 100 },
            ],
            fill: 'backwards',
            delay: 100,
            ...lin,
          }
        ),
        { at: 0 }
      );
      expect([50, 250, 350, 401].map(at(p, o, 'x'))).toEqual([
        0,
        10,
        15,
        'baseline',
      ]);
    });

    test("fill: 'both' on a fromTo asks only the first start, and fills both ways", () => {
      const o = { x: 7 };
      const p = createProgram();
      // Was "fromTo x: fill: 'both' needs an authored start": the second
      // segment's start is captured.
      p.place(
        fromTo(
          o,
          { x: 0 },
          {
            keyframes: [{ x: 10 }, { x: 20 }],
            duration: 200,
            delay: 100,
            fill: 'both',
            ...lin,
          }
        ),
        { at: 0 }
      );
      expect([50, 150, 250, 400].map(at(p, o, 'x'))).toEqual([0, 5, 15, 20]);
      // A to() has a captured first start: still refused.
      buildErr(
        () => to(o, { keyframes: [{ x: 10 }, { x: 20 }], fill: 'both' }),
        /^to x: fill: 'both' needs an authored start/
      );
      // So is a property a later keyframe starts, with no from value.
      buildErr(
        () =>
          fromTo(
            { x: 0, y: 0 },
            { x: 0 },
            { keyframes: [{ x: 10 }, { y: 20 }], fill: 'backwards' }
          ),
        /^fromTo y: fill: 'backwards' needs an authored start/
      );
    });

    test("compose: 'add' with fill: 'none': each segment's delta holds to the keyframes' end", () => {
      const o = { x: 100 };
      const p = createProgram();
      p.place(
        to(o, {
          keyframes: [
            { x: 10, duration: 100 },
            { x: 20, duration: 100 },
          ],
          compose: 'add',
          fill: 'none',
          ...lin,
        }),
        { at: 0 }
      );
      // Was 110: the first delta let go at 100.
      expect([150, 200, 201].map(at(p, o, 'x'))).toEqual([
        120,
        130,
        'baseline',
      ]);
    });

    test("an end cut inside the hold keeps the held value by the fill's forward part", () => {
      const tw = (fill: 'none' | 'forwards', o: object) =>
        repeat(
          to(o, {
            keyframes: [{ x: 10, duration: 100 }, { duration: 100 }],
            fill,
            ...lin,
          }),
          { iterations: 0.75 }
        );
      const a = { x: 0 };
      const b = { x: 0 };
      const p = createProgram();
      p.place(tw('none', a), { at: 0 });
      p.place(tw('forwards', b), { at: 0 });
      expect([140, 151].map(at(p, a, 'x'))).toEqual([10, 'baseline']);
      expect([140, 151].map(at(p, b, 'x'))).toEqual([10, 10]);
    });
  });

  test('per-property duration and delay', () => {
    const a = { x: 0, y: 0 };
    const tw = fromTo(
      a,
      { x: 0, y: 0 },
      {
        x: 100,
        y: { to: 100, duration: 50, delay: 100 },
        duration: 100,
        ...lin,
      }
    );
    expect(tw.duration).toBe(150);
    const p = createProgram();
    p.place(tw, { at: 0 });
    close(value(p, 50, a, 'x'), 50);
    close(value(p, 125, a, 'y'), 50);
  });

  test('defaults fill what a tween does not give', () => {
    const a = { x: 0 };
    const tl = timeline({ defaults: { duration: 1000, ease: 'linear' } }).to(
      a,
      { x: 100 }
    );
    const p = createProgram();
    p.place(tl, { at: 0 });
    close(value(p, 250, a, 'x'), 25);
  });

  test('duration and delay may be functions of (i, n)', () => {
    const tw = to([{ x: 0 }, { x: 0 }, { x: 0 }], {
      x: 1,
      duration: (i) => 100 * (i + 1),
      delay: (i) => i * 10,
    });
    expect(tw.duration).toBe(320);
  });
});

describe('null is not an unset option (§4.3, R3)', () => {
  const n = null as never;

  test.each([
    [
      "a property's ease, over the tween's",
      () =>
        to({ x: 0 }, { x: { to: 1, ease: n }, ease: 'inCubic', duration: 100 }),
      /^to x: unknown ease null$/,
    ],
    [
      "a property's ease, with no tween ease",
      () => to({ x: 0 }, { x: { to: 1, ease: n }, duration: 100 }),
      /^to x: unknown ease null$/,
    ],
    [
      "a set property's ease",
      () => set({ x: 0 }, { x: { to: 1, ease: n } }),
      /^set x: unknown ease null$/,
    ],
    [
      "the tween's ease",
      () => to({ x: 0 }, { x: 1, ease: n }),
      /^to: unknown ease null$/,
    ],
    [
      "the tween's ease, where every property gives its own",
      () =>
        to({ x: 0 }, { x: { to: 1, ease: 'linear' }, ease: n, duration: 100 }),
      /^to: unknown ease null$/,
    ],
    [
      "the defaults' ease, where every property gives its own",
      () =>
        timeline({ defaults: { ease: n } }).to(
          { x: 0 },
          { x: { to: 1, ease: 'linear' }, duration: 100 }
        ),
      /^timeline defaults: unknown ease null$/,
    ],
    [
      "the tween's ease, where every keyframe gives its own",
      () =>
        to(
          { x: 0 },
          { keyframes: [{ x: 1, ease: 'linear' }], ease: n, duration: 100 }
        ),
      /^to: unknown ease null$/,
    ],
    [
      "a keyframe's ease, over the tween's",
      () =>
        to(
          { x: 0 },
          { keyframes: [{ x: 1, ease: n }], ease: 'inCubic', duration: 100 }
        ),
      /^to keyframe: unknown ease null$/,
    ],
    [
      "the tween's iterations",
      () => to({ x: 0 }, { x: 1, iterations: n }),
      /^to: iterations must be a number > 0, got null$/,
    ],
    [
      "the tween's gap",
      () => to({ x: 0 }, { x: 1, iterations: 2, gap: n }),
      /^to: gap must be a finite number >= 0, got null$/,
    ],
    [
      'the stagger',
      () => to([{ x: 0 }, { x: 0 }], { x: 1, stagger: n }),
      /^to: stagger must be a number, a function or stagger options, got null$/,
    ],
    [
      "the stagger's from",
      () => to([{ x: 0 }, { x: 0 }], { x: 1, stagger: { each: 10, from: n } }),
      /^stagger: unknown from null$/,
    ],
    [
      "the stagger's iterations",
      () =>
        to([{ x: 0 }, { x: 0 }], {
          x: 1,
          stagger: { each: 10, iterations: n },
        }),
      /^stagger: iterations must be a number > 0, got null$/,
    ],
    [
      "the stagger's gap",
      () =>
        to([{ x: 0 }, { x: 0 }], {
          x: 1,
          stagger: { each: 10, iterations: 2, gap: n },
        }),
      /^stagger: gap must be a finite number >= 0, got null$/,
    ],
    [
      "the stagger's grid",
      () => to([{ x: 0 }, { x: 0 }], { x: 1, stagger: { each: 10, grid: n } }),
      /^stagger: grid must be \[rows, cols\] of whole numbers >= 1, got null$/,
    ],
    [
      "the stagger's seed, without from: 'random'",
      () => to([{ x: 0 }, { x: 0 }], { x: 1, stagger: { each: 10, seed: n } }),
      /^stagger: seed must be a finite number, got null$/,
    ],
    [
      "the stagger's axis",
      () => to([{ x: 0 }, { x: 0 }], { x: 1, stagger: { each: 10, axis: n } }),
      /^stagger: unknown axis null$/,
    ],
    [
      "a property's format",
      () => to({ x: 0 }, { x: { to: 1, format: n } }),
      /^to x: format must be a function, got null$/,
    ],
    [
      "a property's space",
      () => to({ x: 0 }, { x: { to: 1, space: n } }),
      /^to x: unknown space null; give 'oklab' or 'srgb'$/,
    ],
    [
      "a property's space, a string not 'oklab' or 'srgb'",
      () => to({ x: 0 }, { x: { to: 1, space: 'hsl' as never } }),
      /^to x: unknown space "hsl"; give 'oklab' or 'srgb'$/,
    ],
    [
      "a value map's from",
      () => to({ x: 0 }, { x: { from: n, to: 1, map: (v: number) => v } }),
      /^to x: a value map's from must be a finite number, got null$/,
    ],
    [
      "a set property's from, which a set never reads",
      () => set({ x: 0 }, { x: { to: 1, from: n } }),
      /^set x: null is not a value; /,
    ],
    [
      "a property's compose, named by the property",
      () => to({ x: 0 }, { x: { to: 1, compose: n } }),
      /^to x: unknown compose null$/,
    ],
    [
      "a property's fill, named by the property",
      () => to({ x: 0 }, { x: { to: 1, fill: n } }),
      /^to x: unknown fill null$/,
    ],
    [
      "a property's switch, named by the property",
      () => to({ x: 0 }, { x: { to: 1, switch: n } }),
      /^to x: switch must be a number, got null$/,
    ],
  ] as const)('%s: a build error', (_, f, message) => {
    buildErr(f, message);
  });

  const two = () => [{ x: 0 }, { x: 0 }];
  test.each([
    [
      'grid',
      { grid: n },
      /^stagger: grid must be \[rows, cols\] of whole numbers >= 1, got null$/,
    ],
    ['axis', { axis: n }, /^stagger: unknown axis null$/],
    ['axis', { axis: 'z' as never }, /^stagger: unknown axis "z"$/],
  ] as const)("from: 'random' checks the stagger's %s", (_, extra, message) => {
    buildErr(
      () =>
        to(two(), {
          x: 1,
          stagger: { each: 10, from: 'random', seed: 1, ...extra },
        }),
      message
    );
  });

  test.each([
    [
      "the tween's duration",
      { x: 1, duration: n },
      /^to: duration must be a finite number >= 0, got null$/,
    ],
    [
      "the tween's ease",
      { x: 1, ease: 'bogus' as never },
      /^to: unknown ease "bogus"$/,
    ],
    [
      "a property's ease",
      { x: { to: 1, ease: n } },
      /^to x: unknown ease null$/,
    ],
    [
      "a property's compose",
      { x: { to: 1, compose: 'mix' as never } },
      /^to x: unknown compose "mix"$/,
    ],
    [
      "a property's duration",
      { x: { to: 1, duration: -1 } },
      /^to x: duration must be a finite number >= 0, got -1$/,
    ],
    [
      "a property's map",
      { x: { from: 0, to: 1, map: 5 as never } },
      /^to x: map must be a function, got 5$/,
    ],
    [
      "a keyframe's ease",
      { keyframes: [{ x: 1, ease: n }] },
      /^to keyframe: unknown ease null$/,
    ],
    [
      "the keyframes' durations, over a duration that is a number",
      { keyframes: [{ x: 1, duration: 300 }, { x: 2 }], duration: 200 },
      /^to: keyframe durations exceed the tween's duration$/,
    ],
    [
      "the stagger's ease",
      { x: 1, stagger: { each: 10, ease: n } },
      /^stagger: unknown ease null$/,
    ],
    [
      "the stagger's from",
      { x: 1, stagger: { each: 10, from: n } },
      /^stagger: unknown from null$/,
    ],
    [
      "the stagger's seed",
      { x: 1, stagger: { each: 10, seed: n } },
      /^stagger: seed must be a finite number, got null$/,
    ],
    [
      'a stagger that is a number',
      { x: 1, stagger: -1 },
      /^stagger: each must be a finite number >= 0, got -1$/,
    ],
  ] as const)('with no targets, %s is checked', (_, vars, message) => {
    buildErr(() => to([], vars as never), message);
  });

  test.each([
    [
      "a tween's fill: 'backwards' over a captured start",
      () => to([], { x: 1, fill: 'backwards' }),
      /^to x: fill: 'backwards' needs an authored start; a captured start never fills backwards$/,
    ],
    [
      "a property's fill: 'both' over a captured start",
      () => to([], { x: { to: 1, fill: 'both' } }),
      /^to x: fill: 'both' needs an authored start; a captured start never fills backwards$/,
    ],
    [
      "a set's fill: 'backwards'",
      () => set([], { x: 1, fill: 'backwards' }),
      /^set x: fill: 'backwards' on a set, which has no start value$/,
    ],
    [
      "a relative value with compose: 'add'",
      () => to([], { x: '+=1', compose: 'add' }),
      /^to x: '\+=' and '-=' values are not allowed on compose: 'add' tracks$/,
    ],
    [
      "a keyframe's fill: 'backwards' over a captured start",
      () => to([], { keyframes: [{ x: 1 }], fill: 'backwards' }),
      /^to x: fill: 'backwards' needs an authored start; a captured start never fills backwards$/,
    ],
    [
      'array keyframes of one value',
      () => to([], { x: [1] }),
      /^to x: keyframes need at least two values$/,
    ],
    [
      "a set's array keyframes",
      () => set([], { x: [1, 2] }),
      /^set x: keyframes are not allowed$/,
    ],
    [
      'an empty keyframes option',
      () => to([], { keyframes: [] }),
      /^to: keyframes is empty$/,
    ],
    [
      'keyframes that set no property',
      () => to([], { keyframes: [{}] }),
      /^to: no properties to animate; the keyframes set none$/,
    ],
    [
      "an array as an object keyframe's value",
      () => to([], { keyframes: [{ x: [] as never }] }),
      /^to x in keyframe 0: an array is not a value; /,
    ],
    [
      'array keyframes with a from value',
      () => fromTo([], { x: 0 }, { x: [1, 2] }),
      /^fromTo x: array keyframes give their own start; remove x from the from values$/,
    ],
    [
      'a value that is undefined',
      () => to([], { x: undefined }),
      /^to x: value is undefined$/,
    ],
  ] as const)('with no targets, %s is refused as with one', (_, f, message) => {
    buildErr(f, message);
  });

  test("a keyframe value a later keyframe's getter revokes is refused with or without targets (Sol)", () => {
    const kfs = () => {
      const fn = Proxy.revocable(() => 1, {});
      return [
        { x: fn.proxy },
        {
          get x() {
            fn.revoke();
            return 2;
          },
        },
      ];
    };
    // Checked as keyframe 0 was read, it built at duration 0 on [] and was
    // refused per target on one.
    const message = /^to x in keyframe 0: a revoked Proxy is not a value/;
    buildErr(() => to([], { keyframes: kfs() }), message);
    buildErr(() => to({ x: 0 }, { keyframes: kfs() }), message);
  });

  test("a keyframe value a from value's or an own property's getter revokes is refused with or without targets (Opus, Sol)", () => {
    const fromCase = (targets: object) => {
      const fn = Proxy.revocable(() => 1, {});
      return () =>
        fromTo(
          targets,
          {
            get x() {
              fn.revoke();
              return 0;
            },
          },
          { keyframes: [{ x: fn.proxy }] }
        );
    };
    const ownCase = (targets: object) => {
      const fn = Proxy.revocable(() => 1, {});
      return () =>
        to(targets, {
          get y() {
            fn.revoke();
            return 1;
          },
          keyframes: [{ x: fn.proxy }],
        });
    };
    // Round 1's second pass ran before these were read: [] built at
    // duration 0 and a target was refused per target.
    buildErr(
      fromCase([]),
      /^fromTo x in keyframe 0: a revoked Proxy is not a value/
    );
    buildErr(
      fromCase({ x: 0 }),
      /^fromTo x in keyframe 0: a revoked Proxy is not a value/
    );
    buildErr(
      ownCase([]),
      /^to x in keyframe 0: a revoked Proxy is not a value/
    );
    buildErr(
      ownCase({ x: 0, y: 0 }),
      /^to x in keyframe 0: a revoked Proxy is not a value/
    );
  });

  test("a stagger grid's getter is read once, so it cannot revoke a keyframe value on a later read, with or without targets (Sol, Opus)", () => {
    // grid[0] gives 1 on each read and revokes on the second: staggerOffsets
    // read the grid again after the property plans, so this was refused
    // ("to x in keyframe 0: a revoked Proxy is not a value"); it lays out
    // the pair checked now, and the second read never comes (#1).
    let reads = 0;
    const gridCase = (targets: object) => {
      const fn = Proxy.revocable(() => 1, {});
      reads = 0;
      const grid = [0, 1];
      Object.defineProperty(grid, 0, {
        get() {
          if (++reads === 2) fn.revoke();
          return 1;
        },
        enumerable: true,
      });
      return () =>
        to(targets, {
          keyframes: [{ x: fn.proxy }],
          stagger: { each: 10, grid: grid as unknown as [number, number] },
        });
    };
    // No targets last what one target does, the default 500 ms (§4.5).
    for (const [targets, duration] of [
      [[], 500],
      [{ x: 0 }, 500],
    ] as const) {
      expect(gridCase(targets)().duration).toBe(duration);
      expect(reads).toBe(1);
    }
  });

  test('an empty keyframes option is a build error, with properties and from values too (Fable)', () => {
    const one = () => ({ x: 0, y: 0 });
    // main built an empty tween of duration 0, or with properties one that
    // ignored the keyframes.
    buildErr(() => to(one(), { keyframes: [] }), /^to: keyframes is empty$/);
    buildErr(
      () => from(one(), { keyframes: [] }),
      /^from: keyframes is empty$/
    );
    buildErr(
      () => to(one(), { keyframes: [], y: 1 }),
      /^to: keyframes is empty$/
    );
    buildErr(
      () => timeline().to(one(), { keyframes: [] }),
      /^to: keyframes is empty$/
    );
    // fromTo: the keyframes are refused before the from values are checked
    // against them (main said "fromTo: from has x, which no keyframe
    // animates"), and with no from values too.
    buildErr(
      () => fromTo(one(), { x: 1 }, { keyframes: [] }),
      /^fromTo: keyframes is empty$/
    );
    buildErr(
      () => fromTo(one(), {}, { keyframes: [] }),
      /^fromTo: keyframes is empty$/
    );
    // A Proxy whose length is not a count is no keyframes, as for targets.
    buildErr(
      () =>
        to(one(), {
          keyframes: new Proxy([{ x: 1 }], {
            get: (t, k) => (k === 'length' ? -1 : Reflect.get(t, k)),
          }),
        }),
      /^to: keyframes is empty$/
    );
    // A set refuses keyframes of any length first.
    buildErr(
      () => set(one(), { keyframes: [] } as never),
      /^set: keyframes are not allowed$/
    );
    // One keyframe still builds.
    expect(to(one(), { keyframes: [{ x: 1 }] }).duration).toBe(500);
  });

  test('keyframes that set no property are "no properties to animate", as vars with none are (Opus, Sol)', () => {
    const one = () => ({ x: 0, y: 0 });
    // main built a tween that animated nothing: 500 ms for [{}], 100 ms
    // for [{ duration: 100 }].
    const none = /^to: no properties to animate; the keyframes set none$/;
    buildErr(() => to(one(), {}), /^to: no properties to animate$/);
    buildErr(() => to(one(), { keyframes: [{}] }), none);
    buildErr(() => to(one(), { keyframes: [{ duration: 100 }] }), none);
    buildErr(
      () => to(one(), { keyframes: [{ ease: 'linear' }, { duration: 100 }] }),
      none
    );
    buildErr(() => to([], { keyframes: [{}] }), none);
    buildErr(() => timeline().to(one(), { keyframes: [{}] }), none);
    buildErr(
      () => from(one(), { keyframes: [{}] }),
      /^from: no properties to animate; the keyframes set none$/
    );
    buildErr(
      () => fromTo(one(), {}, { keyframes: [{}] }),
      /^fromTo: no properties to animate; the keyframes set none$/
    );
    // A from key is checked against the keyframes first, as it is against
    // the vars without them.
    buildErr(
      () => fromTo(one(), { x: 0 }, { keyframes: [{}] }),
      /^fromTo: from has x, which no keyframe animates$/
    );
    // One keyframe that sets a property, or a property on the tween, is
    // enough; an empty keyframe still takes its segment.
    expect(to(one(), { keyframes: [{}, { x: 1 }] }).duration).toBe(500);
    expect(
      to(one(), { keyframes: [{ duration: 100 }, { x: 1, duration: 200 }] })
        .duration
    ).toBe(300);
    expect(to(one(), { x: 1, keyframes: [{}] }).duration).toBe(500);
    expect(to([], { keyframes: [{ y: 1 }] }).duration).toBe(500);
    // fill is a CSS property in a keyframe (§4.3).
    expect(
      to({ fill: 'red' }, { keyframes: [{ fill: 'blue' }] }).duration
    ).toBe(500);
  });

  test("an object keyframe's value is checked whatever the targets, as array keyframes are (Opus, Sol)", () => {
    const one = () => ({ x: 0, y: 0 });
    // Array keyframes on the property were refused with no targets already.
    buildErr(
      () => to([], { x: [] as never }),
      /^to x: keyframes need at least two values$/
    );
    // main built these at duration 0 on no targets, and named target 0 on
    // one.
    for (const targets of [[], one()]) {
      buildErr(
        () => to(targets, { keyframes: [{ x: [] as never }] }),
        /^to x in keyframe 0: an array is not a value; give a string, number, boolean or function$/
      );
      buildErr(
        () => to(targets, { keyframes: [{ x: 1 }, { y: null as never }] }),
        /^to y in keyframe 1: null is not a value; /
      );
      buildErr(
        () => to(targets, { keyframes: [{ x: { to: 5 } as never }] }),
        /^to x in keyframe 0: an object is not a value; /
      );
    }
    // Values and functions build.
    expect(
      to([], { keyframes: [{ x: 1 }, { x: () => 2, y: '+=1' }] }).duration
    ).toBe(500);
  });

  test('with one target, the same fill, compose and value checks refuse', () => {
    const one = () => ({ x: 0 });
    buildErr(
      () => to(one(), { x: 1, fill: 'backwards' }),
      /^to x: fill: 'backwards' needs an authored start/
    );
    buildErr(
      () => to(one(), { keyframes: [{ x: 1 }], fill: 'backwards' }),
      /^to x: fill: 'backwards' needs an authored start/
    );
    buildErr(
      () => to(one(), { x: '+=1', compose: 'add' }),
      /^to x: '\+=' and '-=' values are not allowed/
    );
    buildErr(
      () => set(one(), { x: 1, fill: 'backwards' }),
      /^set x: fill: 'backwards' on a set/
    );
    buildErr(
      () => to(one(), { x: [1] }),
      /^to x: keyframes need at least two values$/
    );
  });

  test('with no targets, a valid tween builds and lasts what one target would (§4.5)', () => {
    // The duration function is not called; it counts as not given, so y
    // takes the default 500 ms.
    const calls: number[][] = [];
    expect(
      to([], {
        x: { to: 1, ease: 'linear', duration: 200 },
        y: 1,
        duration: (i: number, count: number) => (calls.push([i, count]), 300),
        stagger: { each: 10, from: 'random', seed: 1 },
      }).duration
    ).toBe(500);
    expect(calls).toEqual([]);
    expect(
      to([], { keyframes: [{ x: 1, duration: 300 }], duration: 300 }).duration
    ).toBe(300);
  });

  test.each([
    ['an unknown name', 'bogus', /^to: unknown ease "bogus"$/],
    ['a number', 5, /^to: unknown ease 5$/],
    ['a bigint', 1n, /^to: unknown ease 1n$/],
  ] as const)(
    "the tween's ease is checked where every property and keyframe gives its own: %s",
    (_, ease, message) => {
      buildErr(
        () =>
          to({ x: 0 }, { x: { to: 1, ease: 'linear' }, ease: ease as never }),
        message
      );
      buildErr(
        () =>
          to(
            { x: 0 },
            { keyframes: [{ x: 1, ease: 'linear' }], ease: ease as never }
          ),
        message
      );
    }
  );

  test.each([
    [
      "the defaults' ease, where the tween gives its own",
      () =>
        timeline({ defaults: { ease: n } }).to(
          { x: 0 },
          { x: 1, ease: 'linear' }
        ),
      /^timeline defaults: unknown ease null$/,
    ],
    [
      "the defaults' ease, with no tween",
      () => timeline({ defaults: { ease: 'bogus' as never } }),
      /^timeline defaults: unknown ease "bogus"$/,
    ],
    [
      "the defaults' iterations",
      () => timeline({ defaults: { iterations: n } }),
      /^timeline defaults: iterations must be a number > 0, got null$/,
    ],
    [
      "the defaults' stagger",
      () =>
        timeline({ defaults: { stagger: { each: 10, axis: 'z' as never } } }),
      /^timeline defaults: stagger: unknown axis "z"$/,
    ],
    [
      "the defaults' stagger that is a number",
      () => timeline({ defaults: { stagger: -1 } }),
      /^timeline defaults: stagger: each must be a finite number >= 0, got -1$/,
    ],
    [
      'the options, null',
      () => timeline(n),
      /^timeline: options must be an object, got null$/,
    ],
    [
      'the options, an array',
      () => timeline([] as never),
      /^timeline: options must be an object, got /,
    ],
    [
      'a gap given as a string, shown as one',
      () => to({ x: 0 }, { x: 1, gap: '4px' as never }),
      /^to: gap must be a finite number >= 0, got "4px";/,
    ],
    [
      'the defaults',
      () => timeline({ defaults: n }),
      /^timeline: defaults must be a plain object, got null$/,
    ],
  ] as const)(
    '%s: a build error when the timeline is made',
    (_, f, message) => {
      buildErr(f, message);
    }
  );

  test.each([
    [
      'a stagger of a class',
      () =>
        to(two(), {
          x: 1,
          stagger: new (class S {
            each = 10;
          })() as never,
        }),
      /^to: stagger must be a number, a function or stagger options, got an object$/,
    ],
    [
      'a space that is an object',
      () => to({ x: 0 }, { x: { to: 1, space: {} as never } }),
      /^to x: unknown space an object; give 'oklab' or 'srgb'$/,
    ],
    [
      'a grid of one number',
      () => to(two(), { x: 1, stagger: { each: 10, grid: [2] as never } }),
      /^stagger: grid must be \[rows, cols\] of whole numbers >= 1, got \[2\]$/,
    ],
    [
      'a grid that is a string',
      () => to(two(), { x: 1, stagger: { each: 10, grid: 'ab' as never } }),
      /^stagger: grid must be \[rows, cols\] of whole numbers >= 1, got "ab"$/,
    ],
    [
      'a fill that is a bigint',
      () => to({ x: 0 }, { x: 1, fill: 1n as never }),
      /^to: unknown fill 1n$/,
    ],
    [
      'a compose that is a bigint',
      () => to({ x: 0 }, { x: 1, compose: 1n as never }),
      /^to: unknown compose 1n$/,
    ],
    [
      "the tween's iterations as a string",
      () => to({ x: 0 }, { x: 1, iterations: '2' as never }),
      /^to: iterations must be a number > 0, got "2"$/,
    ],
    [
      "the stagger's iterations as a string",
      () =>
        to(two(), { x: 1, stagger: { each: 10, iterations: '2' as never } }),
      /^stagger: iterations must be a number > 0, got "2"$/,
    ],
    [
      'a sparse grid with a hole',
      // prettier-ignore
      () => to(two(), { x: 1, stagger: { each: 10, grid: [2, ,] as never } }),
      /^stagger: grid must be \[rows, cols\] of whole numbers >= 1, got \[2, undefined\]$/,
    ],
    [
      'a grid of two holes',
      () =>
        to(two(), { x: 1, stagger: { each: 10, grid: new Array(2) as never } }),
      /^stagger: grid must be \[rows, cols\] of whole numbers >= 1, got \[undefined, undefined\]$/,
    ],
    [
      'a duration with no prototype',
      () => to({ x: 0 }, { x: 1, duration: Object.create(null) as never }),
      /^to: duration must be a finite number >= 0, got an object$/,
    ],
    [
      'a gap with no prototype',
      () =>
        to(
          { x: 0 },
          { x: 1, iterations: 2, gap: Object.create(null) as never }
        ),
      /^to: gap must be a finite number >= 0, got an object$/,
    ],
    [
      "a stagger's each with no prototype",
      () =>
        to(two(), { x: 1, stagger: { each: Object.create(null) as never } }),
      /^stagger: each must be a finite number >= 0, got an object$/,
    ],
    [
      "the defaults' delay with no prototype",
      () => timeline({ defaults: { delay: Object.create(null) as never } }),
      /^timeline defaults: delay must be a finite number >= 0, got an object$/,
    ],
    [
      'a duration that is a bigint',
      () => to({ x: 0 }, { x: 1, duration: 1n as never }),
      /^to: duration must be a finite number >= 0, got 1n$/,
    ],
    [
      'a duration that is a string',
      () => to({ x: 0 }, { x: 1, duration: '100' as never }),
      /^to: duration must be a finite number >= 0, got "100"$/,
    ],
    [
      'a duration that is an array',
      () => to({ x: 0 }, { x: 1, duration: [5] as never }),
      /^to: duration must be a finite number >= 0, got an array$/,
    ],
    [
      'an ease that returns an object',
      () => to({ x: 0 }, { x: 1, ease: () => ({}) as never }),
      /^to: the ease returns an object at 0; an ease must return a finite number$/,
    ],
    [
      'an ease that returns a bigint',
      () => to({ x: 0 }, { x: 1, ease: () => 1n as never }),
      /^to: the ease returns 1n at 0; an ease must return a finite number$/,
    ],
    [
      'a literal that is a symbol',
      () => to({ x: 0 }, { x: Symbol('s') as never }),
      /^to x: a symbol is not a value; /,
    ],
    [
      'an animation with no prototype',
      () => seq(Object.create(null) as never),
      /^seq: expected an animation, got an object$/,
    ],
    [
      'an offset with no prototype',
      () => at(Object.create(null) as never, to({ x: 0 }, { x: 1 })),
      /^at: offset must be a finite number, got an object$/,
    ],
  ] as const)('%s: a build error, with the value shown', (_, f, message) => {
    buildErr(f, message);
  });

  test('duration and keyframes are read from own keys, as other options are', () => {
    // An inherited duration is not the tween's own: the keyframes' sum, 300,
    // need not match it, and the tween lasts 300.
    const inherited = Object.assign(Object.create({ duration: 100 }), {
      keyframes: [{ x: 1, duration: 300 }],
    }) as TweenVars;
    expect(to({ x: 0 }, inherited).duration).toBe(300);
    // An inherited duration does not refuse a spring ease.
    const springy = Object.assign(Object.create({ duration: 100 }), {
      x: 1,
      ease: spring(),
    }) as TweenVars;
    expect(() => to({ x: 0 }, springy)).not.toThrow();
    // Inherited keyframes are not read.
    const kf = Object.assign(Object.create({ keyframes: 5 }), {
      x: 1,
    }) as TweenVars;
    expect(to({ x: 0 }, kf).duration).toBe(500);
  });

  test('undefined, or a missing key, is unset', () => {
    const a = { x: 0 };
    const p = createProgram();
    p.place(
      to(a, {
        x: {
          to: 100,
          ease: undefined,
          format: undefined,
          space: undefined,
        },
        ease: 'linear',
        duration: 100,
        iterations: undefined,
        gap: undefined,
        stagger: undefined,
      }),
      { at: 0 }
    );
    close(value(p, 25, a, 'x'), 25);
    const b = { x: 0 };
    p.place(
      to(b, {
        keyframes: [{ x: 100, ease: undefined }],
        ease: 'linear',
        duration: 100,
      }),
      { at: 0 }
    );
    close(value(p, 25, b, 'x'), 25);
    // The stagger's iterations and gap, which lowering reads.
    const c = [{ x: 0 }, { x: 0 }];
    const staggered = to(c, {
      x: 100,
      ease: 'linear',
      duration: 100,
      stagger: { each: 10, iterations: undefined, gap: undefined },
    });
    expect(staggered.duration).toBe(110);
    p.place(staggered, { at: 0 });
    close(value(p, 35, c[1]!, 'x'), 25);
    // An own undefined key falls back to the timeline's default.
    const defaults = { duration: 100, ease: 'linear', iterations: 2 } as const;
    const d = { x: 0 };
    const tl = timeline({ defaults }).to(d, {
      x: 100,
      ease: undefined,
      duration: undefined,
      iterations: undefined,
    });
    expect(tl.duration).toBe(200);
    p.place(tl, { at: 0 });
    close(value(p, 25, d, 'x'), 25);
    expect(
      staggerOffsets(3, {
        each: 10,
        from: undefined,
        grid: undefined,
        axis: undefined,
        seed: undefined,
        iterations: undefined,
        gap: undefined,
      })
    ).toEqual([0, 10, 20]);
  });
});

describe('flags are true or false (§4.3, R3)', () => {
  // Every node under `n`, `n` first.
  const walk = (n: Node): Node[] => {
    const r = n as { child?: Node; children?: readonly Node[] };
    const kids = r.children ?? (r.child ? [r.child] : []);
    return [n, ...kids.flatMap(walk)];
  };
  const repeats = (a: Animation) =>
    walk(a.node).filter(
      (n): n is Extract<Node, { kind: 'repeat' }> => n.kind === 'repeat'
    );
  const yoyos = (a: Animation) => repeats(a).map((n) => n.yoyo);
  const optionals = (a: Animation) =>
    walk(a.node).flatMap((n) => (n.kind === 'track' ? [n.spec.optional] : []));
  const two = () => [{ x: 0 }, { x: 0 }];
  const revoked = (() => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  })();
  const bad: [string, unknown, string][] = [
    ['null', null, 'null'],
    ['1', 1, '1'],
    ['0', 0, '0'],
    ["'yes'", 'yes', '"yes"'],
    ["''", '', '""'],
    ['an object', {}, 'an object'],
    ['a revoked Proxy', revoked, 'a revoked Proxy'],
  ];
  const re = (what: string, got: string) =>
    new RegExp(
      `^${`${what} must be true or false, got ${got}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
    );

  // [family, what the message names, a build with the flag set to v]
  const families: [string, string, (v: unknown) => unknown][] = [
    [
      "a tween's yoyo",
      'to: yoyo',
      (v) => to({ x: 0 }, { x: 1, iterations: 2, yoyo: v as never }),
    ],
    [
      "a tween's yoyo, with one iteration",
      'to: yoyo',
      (v) => to({ x: 0 }, { x: 1, iterations: 1, yoyo: v as never }),
    ],
    [
      "a tween's yoyo, with no targets",
      'fromTo: yoyo',
      (v) => fromTo([], { x: 0 }, { x: 1, iterations: 1, yoyo: v as never }),
    ],
    [
      "a tween's optional",
      'set: optional',
      (v) => set({ x: 0 }, { x: 1, optional: v as never }),
    ],
    [
      "the defaults' yoyo",
      'timeline defaults: yoyo',
      (v) => timeline({ defaults: { yoyo: v as never } }),
    ],
    [
      "the defaults' optional",
      'timeline defaults: optional',
      (v) => timeline({ defaults: { optional: v as never } }),
    ],
    [
      "a stagger's yoyo",
      'stagger: yoyo',
      (v) =>
        to(two(), {
          x: 1,
          stagger: { each: 10, iterations: 2, yoyo: v as never },
        }),
    ],
    [
      "a stagger's yoyo, with one iteration and no targets",
      'stagger: yoyo',
      (v) =>
        to([], {
          x: 1,
          stagger: { each: 10, iterations: 1, yoyo: v as never },
        }),
    ],
    [
      "the defaults' stagger's yoyo",
      'timeline defaults: stagger: yoyo',
      (v) =>
        timeline({
          defaults: { stagger: { each: 10, iterations: 1, yoyo: v as never } },
        }),
    ],
    [
      "repeat()'s yoyo",
      'repeat: yoyo',
      (v) =>
        repeat(to({ x: 0 }, { x: 1 }), { iterations: 2, yoyo: v as never }),
    ],
    [
      "repeat()'s yoyo, with one iteration",
      'repeat: yoyo',
      (v) =>
        repeat(to({ x: 0 }, { x: 1 }), { iterations: 1, yoyo: v as never }),
    ],
    [
      "loop()'s yoyo",
      'loop: yoyo',
      (v) => loop(to({ x: 0 }, { x: 1 }), { yoyo: v as never }),
    ],
  ];

  describe.each(families)('%s', (_, what, build) => {
    test.each(bad)('%s is a build error', (_, v, got) => {
      buildErr(() => build(v), re(what, got));
    });
    test.each([true, false, undefined])('%s builds', (v) => {
      expect(() => build(v)).not.toThrow();
    });
  });

  test('a tween takes yoyo as given, false when absent', () => {
    const tw = (o: object) =>
      yoyos(to({ x: 0 }, { x: 1, iterations: 2, ...o }));
    expect(tw({ yoyo: true })).toEqual([true]);
    expect(tw({ yoyo: false })).toEqual([false]);
    expect(tw({})).toEqual([false]);
    expect(tw({ yoyo: undefined })).toEqual([false]);
  });

  test("a tween's flag given as undefined, or absent, takes the defaults'", () => {
    const tl = () => timeline({ defaults: { yoyo: true, optional: true } });
    const a = tl().to({ x: 0 }, { x: 1, iterations: 2, yoyo: undefined });
    const b = tl().to({ x: 0 }, { x: 1, iterations: 2, optional: undefined });
    const c = tl().to({ x: 0 }, { x: 1, iterations: 2, yoyo: false });
    expect([yoyos(a), yoyos(b), yoyos(c)]).toEqual([[true], [true], [false]]);
    expect([optionals(a), optionals(b)]).toEqual([[true], [true]]);
  });

  test('a tween takes optional as given, false when absent', () => {
    const tw = (o: object) => optionals(to({ x: 0 }, { x: 1, ...o }));
    expect(tw({ optional: true })).toEqual([true]);
    expect(tw({ optional: false })).toEqual([false]);
    expect(tw({})).toEqual([false]);
    expect(tw({ optional: undefined })).toEqual([false]);
  });

  test('a stagger takes yoyo as given, false when absent', () => {
    const st = (o: object) =>
      yoyos(to(two(), { x: 1, stagger: { each: 10, iterations: 2, ...o } }));
    expect(st({ yoyo: true })).toEqual([true, true]);
    expect(st({ yoyo: false })).toEqual([false, false]);
    expect(st({})).toEqual([false, false]);
    expect(st({ yoyo: undefined })).toEqual([false, false]);
  });

  test('repeat() and loop() take yoyo as given, false when absent', () => {
    const a = () => to({ x: 0 }, { x: 1 });
    const r = (o: object) => yoyos(repeat(a(), { iterations: 2, ...o }));
    const l = (o: object) => yoyos(loop(a(), o));
    expect([
      r({ yoyo: true }),
      r({ yoyo: false }),
      r({}),
      r({ yoyo: undefined }),
    ]).toEqual([[true], [false], [false], [false]]);
    expect([
      l({ yoyo: true }),
      l({ yoyo: false }),
      l({}),
      l({ yoyo: undefined }),
    ]).toEqual([[true], [false], [false], [false]]);
  });
});

describe("repeat()'s and loop()'s options are read by their own keys (§4.3, §4.4)", () => {
  const walk = (n: Node): Node[] => {
    const r = n as { child?: Node; children?: readonly Node[] };
    const kids = r.children ?? (r.child ? [r.child] : []);
    return [n, ...kids.flatMap(walk)];
  };
  const repeats = (a: Animation) =>
    walk(a.node).filter(
      (n): n is Extract<Node, { kind: 'repeat' }> => n.kind === 'repeat'
    );
  const a = () => to({ x: 0 }, { x: 1, duration: 100 });
  const inh = <T extends object>(proto: object, own: T): T =>
    Object.assign(Object.create(proto) as T, own);
  const hidden = <T extends object>(own: T, key: string, v: unknown): T =>
    Object.defineProperty(own, key, { value: v, enumerable: false });
  const revoked = (() => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  })();

  test('an inherited or non-enumerable yoyo is absent', () => {
    const r = (o: object) =>
      repeats(repeat(a(), o as never)).map((n) => n.yoyo);
    const l = (o: object) => repeats(loop(a(), o)).map((n) => n.yoyo);
    expect(r(inh({ yoyo: true }, { iterations: 2 }))).toEqual([false]);
    expect(r(inh({ yoyo: null }, { iterations: 2 }))).toEqual([false]);
    expect(r(hidden({ iterations: 2 }, 'yoyo', true))).toEqual([false]);
    expect(r(hidden({ iterations: 2 }, 'yoyo', null))).toEqual([false]);
    expect(l(inh({ yoyo: true }, {}))).toEqual([false]);
    expect(l(inh({ yoyo: null }, {}))).toEqual([false]);
    expect(l(hidden({}, 'yoyo', true))).toEqual([false]);
  });

  test('an inherited or non-enumerable gap is absent', () => {
    const r = (o: object) => repeats(repeat(a(), o as never)).map((n) => n.gap);
    const l = (o: object) => repeats(loop(a(), o)).map((n) => n.gap);
    expect(r(inh({ gap: 50 }, { iterations: 2 }))).toEqual([0]);
    expect(r(hidden({ iterations: 2 }, 'gap', 50))).toEqual([0]);
    expect(r(inh({ gap: null }, { iterations: 2 }))).toEqual([0]);
    expect(l(inh({ gap: 50 }, {}))).toEqual([0]);
    expect(l(hidden({}, 'gap', null))).toEqual([0]);
  });

  test('an inherited or non-enumerable iterations is absent, so refused', () => {
    buildErr(
      () => repeat(a(), inh({ iterations: 2 }, {}) as never),
      /^repeat: iterations must be a number > 0, got undefined$/
    );
    buildErr(
      () => repeat(a(), hidden({}, 'iterations', 2) as never),
      /^repeat: iterations must be a number > 0, got undefined$/
    );
  });

  test("a class instance's own fields are read", () => {
    class Twice {
      iterations = 2;
      yoyo = true;
      gap = 10;
    }
    class Bounce {
      yoyo = true;
      gap = 10;
    }
    const r = repeats(repeat(a(), new Twice()));
    expect(r.map((n) => [n.k, n.yoyo, n.gap])).toEqual([[2, true, 10]]);
    const l = repeats(loop(a(), new Bounce()));
    expect(l.map((n) => [n.k, n.yoyo, n.gap])).toEqual([[Infinity, true, 10]]);
  });

  test.each([
    ['null', null, 'null'],
    ['a number', 5, '5'],
    ['a string', 'x', '"x"'],
    ['an array', [], 'an array'],
    ['a function', () => {}, 'a function'],
    ['a Date', new Date(0), 'a Date'],
    ['a revoked Proxy', revoked, 'a revoked Proxy'],
  ])('options as %s are a build error', (_, v, got) => {
    buildErr(
      () => repeat(a(), v as never),
      new RegExp(`^repeat: options must be an object, got ${got}$`)
    );
    buildErr(
      () => loop(a(), v as never),
      new RegExp(`^loop: options must be an object, got ${got}$`)
    );
  });

  test('repeat() needs its options; loop() takes none', () => {
    buildErr(
      () => (repeat as (a: Animation) => Animation)(a()),
      /^repeat: options must be an object, got undefined$/
    );
    expect(repeats(loop(a())).map((n) => [n.k, n.yoyo, n.gap])).toEqual([
      [Infinity, false, 0],
    ]);
  });

  test.each([
    ['absent', undefined, 'undefined'],
    ['null', null, 'null'],
    ["'2'", '2', '"2"'],
    ['true', true, 'true'],
    ['2n', 2n, '2n'],
    ['NaN', NaN, 'NaN'],
    ['0', 0, '0'],
    ['-1', -1, '-1'],
    ['an object', { valueOf: () => 2 }, 'an object'],
  ])('iterations %s is a build error', (_, v, got) => {
    buildErr(
      () => repeat(a(), { iterations: v as never }),
      new RegExp(`^repeat: iterations must be a number > 0, got ${got}$`)
    );
  });

  test('iterations a number > 0 is taken as given', () => {
    const k = (n: number) => repeats(repeat(a(), { iterations: n }))[0]?.k;
    expect([k(2), k(2.5), k(0.5)]).toEqual([2, 2.5, 0.5]);
    expect(repeat(a(), { iterations: 1 }).duration).toBe(100);
    buildErr(
      () => repeat(a(), { iterations: Infinity }),
      /^repeat: iterations must be finite; use loop\(\)$/
    );
  });

  test.each([
    ['null', null, 'null'],
    ["'10'", '10', '"10"'],
    ['-1', -1, '-1'],
  ])('gap %s is a build error', (_, v, got) => {
    buildErr(
      () => repeat(a(), { iterations: 2, gap: v as never }),
      new RegExp(`^repeat: gap must be a finite number >= 0, got ${got}$`)
    );
    buildErr(
      () => repeat(a(), { iterations: 1, gap: v as never }),
      new RegExp(`^repeat: gap must be a finite number >= 0, got ${got}$`)
    );
    buildErr(
      () => loop(a(), { gap: v as never }),
      new RegExp(`^loop: gap must be a finite number >= 0, got ${got}$`)
    );
  });

  test.each([
    ['yoyos', { iterations: 2, yoyos: true }],
    ['iteration', { iteration: 2 }],
    ['repeat', { iterations: 2, repeat: 3 }],
    ['an undefined one', { iterations: 2, yoyos: undefined }],
    ['beside iterations 1', { iterations: 1, yoyos: true }],
  ])('repeat() refuses an unknown option: %s', (_, o) => {
    const key = Object.keys(o).find((k) => k !== 'iterations')!;
    buildErr(
      () => repeat(a(), o as never),
      new RegExp(
        `^repeat: unknown option "${key}"; it takes iterations, yoyo, gap$`
      )
    );
  });

  test.each([
    ['yoyos', { yoyos: true }],
    ['iterations', { iterations: 2 }],
    ['an undefined one', { gaps: undefined }],
  ])('loop() refuses an unknown option: %s', (_, o) => {
    const key = Object.keys(o)[0]!;
    buildErr(
      () => loop(a(), o as never),
      new RegExp(`^loop: unknown option "${key}"; it takes yoyo, gap$`)
    );
  });

  test('an inherited, non-enumerable or symbol key is not checked', () => {
    const r = (o: object) =>
      repeats(repeat(a(), o as never)).map((n) => [n.k, n.yoyo, n.gap]);
    const l = (o: object) =>
      repeats(loop(a(), o as never)).map((n) => [n.k, n.yoyo, n.gap]);
    expect(r(inh({ yoyos: true }, { iterations: 2 }))).toEqual([[2, false, 0]]);
    expect(r(hidden({ iterations: 2 }, 'yoyos', true))).toEqual([
      [2, false, 0],
    ]);
    expect(r({ iterations: 2, [Symbol('yoyos')]: true })).toEqual([
      [2, false, 0],
    ]);
    expect(l(inh({ yoyos: true }, {}))).toEqual([[Infinity, false, 0]]);
    expect(l(hidden({}, 'yoyos', true))).toEqual([[Infinity, false, 0]]);
  });

  test('every known option still works', () => {
    expect(
      repeats(repeat(a(), { iterations: 2.5, yoyo: true, gap: 10 })).map(
        (n) => [n.k, n.yoyo, n.gap]
      )
    ).toEqual([[2.5, true, 10]]);
    expect(
      repeats(loop(a(), { yoyo: true, gap: 10 })).map((n) => [
        n.k,
        n.yoyo,
        n.gap,
      ])
    ).toEqual([[Infinity, true, 10]]);
    expect(
      repeats(
        repeat(a(), { iterations: 2, yoyo: undefined, gap: undefined })
      ).map((n) => [n.k, n.yoyo, n.gap])
    ).toEqual([[2, false, 0]]);
  });
});

describe("timeline()'s options: defaults alone (§4.3)", () => {
  test.each([
    ['default', { default: {} }],
    ['defaults beside paused', { defaults: {}, paused: true }],
    ['an undefined one', { delay: undefined }],
  ])('an unknown option is a build error: %s', (_, o) => {
    const key = Object.keys(o).find((k) => k !== 'defaults')!;
    buildErr(
      () => timeline(o as never),
      new RegExp(`^timeline: unknown option "${key}"; it takes defaults$`)
    );
  });

  test('an inherited, non-enumerable or symbol key is not checked', () => {
    const inherited = Object.create({ default: {} }) as object;
    const hidden = Object.defineProperty({}, 'default', {
      value: {},
      enumerable: false,
    });
    for (const o of [inherited, hidden, { [Symbol('default')]: {} }]) {
      expect(timeline(o as never).duration).toBe(0);
    }
  });

  test.each([[null], [undefined], [[]], [[{ x: 1 }]]])(
    "a default's keyframes is a build error: %j",
    (v) => {
      buildErr(
        () => timeline({ defaults: { keyframes: v as never } }),
        /^timeline defaults: keyframes is not a default; defaults hold tween options, not properties or keyframes; give keyframes on the tween$/
      );
    }
  );

  const TWEEN_KEYS =
    'duration, delay, ease, iterations, yoyo, gap, stagger, compose, fill, optional, precision';
  const HOLD = 'defaults hold tween options, not properties or keyframes';

  test.each([
    ['a typo', { durration: 100 }, 'durration'],
    ['a property', { x: 1 }, 'x'],
    ['a property beside an option', { duration: 100, opacity: 0 }, 'opacity'],
    ['an undefined one', { label: undefined }, 'label'],
    [
      'a typo with an invalid option',
      { ease: 'bogus', durration: 1 },
      'durration',
    ],
  ])('an unknown key in the defaults is a build error: %s', (_, d, key) => {
    buildErr(
      () => timeline({ defaults: d as never }),
      new RegExp(
        `^timeline defaults: unknown option "${key}"; it takes ${TWEEN_KEYS}; ${HOLD}$`
      )
    );
  });

  test("the defaults' keys are checked before any value is read (Sol)", () => {
    const unknownKey = new RegExp(
      `^timeline defaults: unknown option "durration"; it takes ${TWEEN_KEYS}; ${HOLD}$`
    );
    // A getter on an unknown key never runs.
    buildErr(
      () =>
        timeline({
          defaults: {
            get durration() {
              throw new Error('getter ran');
            },
          } as never,
        }),
      unknownKey
    );
    // A known key's getter cannot delete an unknown key before it is seen.
    const d: Record<string, unknown> = {
      get duration() {
        delete d.durration;
        return 100;
      },
      durration: 1,
    };
    buildErr(() => timeline({ defaults: d as never }), unknownKey);
    // One a getter adds while the defaults are copied is not read.
    let durationReads = 0;
    const e: Record<string, unknown> = {
      get duration() {
        durationReads++;
        Object.defineProperty(e, 'label', {
          get() {
            throw new Error('label read');
          },
          enumerable: true,
          configurable: true,
        });
        return 100;
      },
    };
    const tl = timeline({ defaults: e as never });
    expect(tl.to({ x: 0 }, { x: 1 }).to({ x: 0 }, { x: 1 }).duration).toBe(200);
    // Read once, when the timeline is made (Sol).
    expect(durationReads).toBe(1);
    // A Proxy is asked for its keys once: one it lists or makes enumerable
    // only on a later ask is not checked, copied or read (Sol, Opus).
    const target = { duration: 100, durration: 5 };
    let asks = 0;
    const listsLater = new Proxy(target, {
      ownKeys: (t) => (++asks === 1 ? ['duration'] : Reflect.ownKeys(t)),
    });
    expect(
      timeline({ defaults: listsLater as never }).to({ x: 0 }, { x: 1 })
        .duration
    ).toBe(100);
    expect(asks).toBe(1);
    let durrationAsks = 0;
    const enumerableLater = new Proxy(target, {
      getOwnPropertyDescriptor: (t, k) => {
        const desc = Reflect.getOwnPropertyDescriptor(t, k);
        if (k === 'durration' && desc && ++durrationAsks === 1) {
          return { ...desc, enumerable: false };
        }
        return desc;
      },
      get: (t, k, r) => {
        if (k === 'durration') throw new Error('durration read');
        return Reflect.get(t, k, r) as unknown;
      },
    });
    expect(
      timeline({ defaults: enumerableLater as never }).to({ x: 0 }, { x: 1 })
        .duration
    ).toBe(100);
    expect(durrationAsks).toBe(1);
    // The value is the own descriptor's: a Proxy's get trap is not run.
    const trapped = new Proxy(
      { duration: 100 },
      {
        get: (t, k, r) => {
          if (k === 'duration') throw new Error('get trap run');
          return Reflect.get(t, k, r) as unknown;
        },
      }
    );
    expect(
      timeline({ defaults: trapped as never }).to({ x: 0 }, { x: 1 }).duration
    ).toBe(100);
    // A getter is called as itself: its own `call` is not read, and an
    // Object.prototype.value is not taken for its value (Sol, Opus).
    const getter = function (): number {
      return 100;
    };
    Object.defineProperty(getter, 'call', { value: () => 900 });
    const own = Object.defineProperty({}, 'duration', {
      get: getter,
      enumerable: true,
    });
    expect(
      timeline({ defaults: own as never }).to({ x: 0 }, { x: 1 }).duration
    ).toBe(100);
    Object.defineProperty(Object.prototype, 'value', {
      value: 7,
      writable: true,
      configurable: true,
    });
    try {
      expect(
        timeline({
          defaults: {
            get duration() {
              return 100;
            },
          },
        }).to({ x: 0 }, { x: 1 }).duration
      ).toBe(100);
    } finally {
      Reflect.deleteProperty(Object.prototype, 'value');
    }
    // A Proxy that drops a key as its descriptor is asked: the value comes
    // from that descriptor, never an inherited getter (Sol).
    let asked = 0;
    const dropping = new Proxy<Record<string, unknown>>(
      { duration: 100 },
      {
        // Its second answer, the copy's, deletes the key as it is given.
        getOwnPropertyDescriptor: (t, k) => {
          const desc = Reflect.getOwnPropertyDescriptor(t, k);
          if (k === 'duration' && ++asked === 2) Reflect.deleteProperty(t, k);
          return desc;
        },
      }
    );
    Object.defineProperty(Object.prototype, 'duration', {
      get() {
        throw new Error('inherited duration read');
      },
      configurable: true,
    });
    try {
      expect(
        timeline({ defaults: dropping as never }).to({ x: 0 }, { x: 1 })
          .duration
      ).toBe(100);
    } finally {
      Reflect.deleteProperty(Object.prototype, 'duration');
    }
    // keyframes beside a typo: the keyframes message.
    buildErr(
      () => timeline({ defaults: { durration: 1, keyframes: [] } as never }),
      /^timeline defaults: keyframes is not a default/
    );
  });

  test('an unknown key is refused in defaults of no prototype or of another realm', () => {
    const bare = Object.assign(Object.create(null) as object, { x: 1 });
    const other = vm.runInNewContext('({ durration: 100 })') as never;
    for (const [d, key] of [
      [bare, 'x'],
      [other, 'durration'],
    ] as const) {
      buildErr(
        () => timeline({ defaults: d as never }),
        new RegExp(`^timeline defaults: unknown option "${key}"`)
      );
    }
  });

  test('an inherited, non-enumerable or symbol key in the defaults is neither checked nor read', () => {
    // Enumerable on Object.prototype, so a for…in would see it.
    (Object.prototype as Record<string, unknown>).durration = 100;
    try {
      expect(
        timeline({ defaults: { duration: 300 } }).to({ x: 0 }, { x: 1 })
          .duration
      ).toBe(300);
    } finally {
      Reflect.deleteProperty(Object.prototype, 'durration');
    }
    // Another realm's Object.prototype, with x on it.
    const inherited = vm.runInNewContext(
      'Object.prototype.x = 1; ({ duration: 300 })'
    ) as never;
    const hidden = Object.defineProperty({ duration: 300 }, 'x', {
      value: 1,
      enumerable: false,
    });
    const symbol = { duration: 300, [Symbol('x')]: 1 };
    for (const d of [inherited, hidden, symbol]) {
      expect(
        timeline({ defaults: d as never }).to({ x: 0 }, { x: 1 }).duration
      ).toBe(300);
    }
  });

  test('every tween option is still a default', () => {
    const all: Record<string, unknown> = {
      duration: 100,
      delay: 10,
      ease: 'linear',
      iterations: 2,
      yoyo: true,
      gap: 5,
      stagger: 10,
      compose: 'replace',
      fill: 'forwards',
      optional: true,
      precision: 2,
    };
    expect(Object.keys(all).join(', ')).toBe(TWEEN_KEYS);
    for (const [k, v] of Object.entries(all)) {
      expect(() => timeline({ defaults: { [k]: v } })).not.toThrow();
      expect(() => timeline({ defaults: { [k]: undefined } })).not.toThrow();
    }
    expect(
      timeline({ defaults: all as TimelineDefaults }).to([{ x: 0 }, { x: 0 }], {
        x: 1,
      }).duration
    ).toBe(10 + 2 * (100 + 10) + 5);
  });

  test('defaults, absent or undefined, still work', () => {
    const d = (tl: Timeline) => tl.to({ x: 0 }, { x: 1 }).duration;
    expect(d(timeline({ defaults: { duration: 300 } }))).toBe(300);
    expect(d(timeline({ defaults: undefined }))).toBe(d(timeline()));
    expect(d(timeline({}))).toBe(d(timeline()));
  });
});

describe('property and stagger options refuse an unknown key (§4.3)', () => {
  const PROPERTY_KEYS =
    'to, from, duration, delay, ease, switch, space, alpha, channels, format, map, unit, morph, captured, compose, fill, precision';
  const STAGGER_KEYS =
    'each, amount, from, grid, axis, ease, seed, iterations, yoyo, gap';
  const two = () => [{ x: 0 }, { x: 0 }];
  // Another realm's Object.prototype, with `extra` on it: the only way an
  // option object of the right prototype inherits a key.
  const realm = (extra: string, own: string): never =>
    vm.runInNewContext(`Object.prototype.${extra} = 1; (${own})`) as never;
  const hidden = <T extends object>(o: T, key: string, v: unknown): T =>
    Object.defineProperty(o, key, { value: v, enumerable: false });

  test.each([
    ['eas', { to: 1, eas: 'linear' }],
    ['durations', { to: 1, durations: 100 }],
    ['an undefined one', { to: 1, too: undefined }],
    ['alone', { value: 1 }],
  ])('property options: %s', (_, po) => {
    const key = Object.keys(po).find((k) => k !== 'to')!;
    const message = new RegExp(
      `^to x: unknown option "${key}"; it takes ${PROPERTY_KEYS}$`
    );
    buildErr(() => to({ x: 0 }, { x: po as never }), message);
    // With no targets too, and on every mode.
    buildErr(() => to([], { x: po as never }), message);
    buildErr(
      () => set({ x: 0 }, { x: po as never }),
      new RegExp(`^set x: unknown option "${key}"`)
    );
    buildErr(
      () => fromTo({ x: 0 }, {}, { x: po as never }),
      new RegExp(`^fromTo x: unknown option "${key}"`)
    );
    buildErr(
      () => timeline().to({ x: 0 }, { x: po as never }),
      new RegExp(`^to x: unknown option "${key}"`)
    );
  });

  test.each([
    ['form', { each: 10, form: 'end' }],
    ['seeds', { each: 10, seeds: 1 }],
    ['an undefined one', { each: 10, eachs: undefined }],
    ['alone', { stagger: 10 }],
  ])('stagger options: %s', (_, so) => {
    const key = Object.keys(so).find((k) => k !== 'each')!;
    const tail = `unknown option "${key}"; it takes ${STAGGER_KEYS}$`;
    buildErr(
      () => to(two(), { x: 1, stagger: so as never }),
      new RegExp(`^stagger: ${tail}`)
    );
    // With no targets, one target and in the defaults.
    buildErr(
      () => to([], { x: 1, stagger: so as never }),
      new RegExp(`^stagger: ${tail}`)
    );
    buildErr(
      () => to({ x: 0 }, { x: 1, stagger: so as never }),
      new RegExp(`^stagger: ${tail}`)
    );
    buildErr(
      () => timeline({ defaults: { stagger: so as never } }),
      new RegExp(`^timeline defaults: stagger: ${tail}`)
    );
  });

  test('an inherited, non-enumerable or symbol key is not checked', () => {
    // Property options.
    expect(to(two(), { x: realm('eas', '{ to: 1 }') }).duration).toBe(500);
    expect(to(two(), { x: hidden({ to: 1 }, 'eas', 'linear') }).duration).toBe(
      500
    );
    expect(
      to(two(), { x: { to: 1, [Symbol('eas')]: 'linear' } as never }).duration
    ).toBe(500);
    // Stagger options.
    expect(
      to(two(), { x: 1, stagger: realm('form', '{ each: 10 }') }).duration
    ).toBe(510);
    expect(
      to(two(), { x: 1, stagger: hidden({ each: 10 }, 'form', 'end') }).duration
    ).toBe(510);
    expect(
      to(two(), {
        x: 1,
        stagger: { each: 10, [Symbol('form')]: 'end' } as never,
      }).duration
    ).toBe(510);
    expect(
      timeline({
        defaults: { stagger: hidden({ each: 10 }, 'form', 'end') },
      }).to(two(), { x: 1 }).duration
    ).toBe(510);
  });

  test('every known property option still works', () => {
    const o = { x: 0, c: '#000', n: 0, d: 'M0 0 L10 0' };
    const vars: TweenVars[] = [
      {
        x: {
          to: 1,
          from: 0,
          duration: 100,
          delay: 10,
          ease: 'linear',
          compose: 'replace',
          fill: 'both',
        },
      },
      { c: { to: '#fff', space: 'srgb' } },
      { c: { to: '#fff', alpha: 'straight' } },
      { x: { to: 1, switch: 0.5 } },
      { n: { to: 10, format: (v: number) => v } },
      { x: { from: 0, to: 1, map: (v: number) => v } },
      { d: { to: 'M0 0 L20 0', morph: morph() } },
      // Each key set to undefined is unset, not unknown.
      {
        x: Object.fromEntries(
          PROPERTY_KEYS.split(', ').map((k) => [k, k === 'to' ? 1 : undefined])
        ),
      },
    ];
    for (const v of vars) expect(to(o, v).duration).toBeGreaterThan(0);
    expect(to(o, vars[0]!).duration).toBe(110);
    // A unit on a plain object's bare number is a bind error; no targets.
    const unit = { from: 0, to: 1, map: (v: number) => v, unit: 'px' };
    expect(to([], { x: unit }).duration).toBe(500);
  });

  test('every known stagger option still works', () => {
    expect(
      to(two(), {
        x: 1,
        duration: 100,
        stagger: {
          each: 10,
          from: 'random',
          seed: 3,
          grid: [1, 2],
          axis: 'x',
          ease: 'linear',
          iterations: 2,
          yoyo: true,
          gap: 5,
        },
      }).duration
    ).toBe(215);
    expect(
      to(two(), { x: 1, duration: 100, stagger: { amount: 30 } }).duration
    ).toBe(130);
    expect(
      to(two(), {
        x: 1,
        duration: 100,
        stagger: Object.fromEntries(
          STAGGER_KEYS.split(', ').map((k) => [
            k,
            k === 'each' ? 10 : undefined,
          ])
        ),
      }).duration
    ).toBe(110);
  });

  test("an object keyframe's other keys are properties", () => {
    // Only duration and ease are its options; any other key that is not a
    // tween option is a property.
    expect(
      to({ x: 0, eas: 0 }, { keyframes: [{ x: 1, eas: 1 }] }).duration
    ).toBe(500);
    // A typo is then a bind error on a target without that property.
    expect(() =>
      createProgram().place(
        to({ x: 0 }, { keyframes: [{ x: 1, eas: 'linear' }] }),
        { at: 0 }
      )
    ).toThrow(/eas/);
  });
});

describe('a stagger option that can have no effect is a build error (§4.3)', () => {
  const two = () => [{ x: 0 }, { x: 0 }];
  const stag = (stagger: object, targets: unknown[] = two()) =>
    to(targets, { x: 1, duration: 100, stagger: stagger as never });
  test.each([
    [
      'each beside amount',
      { each: 10, amount: 30 },
      'give each or amount, not both',
    ],
    [
      'each beside amount, with an ease',
      { each: 10, amount: 30, ease: 'inQuad' },
      'give each or amount, not both',
    ],
    ['axis without grid', { each: 10, axis: 'x' }, 'axis needs grid'],
    [
      'axis without grid, from edges',
      { each: 10, from: 'edges', axis: 'y' },
      'axis needs grid',
    ],
    ['seed without from', { each: 10, seed: 3 }, 'seed needs from'],
    [
      'seed with a grid and no from',
      { each: 10, grid: [1, 2], seed: 3 },
      'seed needs from',
    ],
    [
      'yoyo without iterations',
      { each: 10, yoyo: true },
      "yoyo needs the stagger's iterations",
    ],
    [
      'yoyo: false without iterations',
      { each: 10, yoyo: false },
      "yoyo needs the stagger's iterations",
    ],
    [
      'gap without iterations',
      { each: 10, gap: 5 },
      "gap needs the stagger's iterations",
    ],
    [
      'gap: 0 without iterations',
      { each: 10, gap: 0 },
      "gap needs the stagger's iterations",
    ],
    [
      'from without each or amount',
      { from: 'center' },
      'from needs each or amount',
    ],
    [
      "from without each or amount, beside the stagger's repeat",
      { from: 'end', iterations: 2, yoyo: true, gap: 5 },
      'from needs each or amount',
    ],
    [
      'from: random and a seed without each or amount',
      { from: 'random', seed: 3 },
      'from needs each or amount',
    ],
    [
      'grid without each or amount',
      { grid: [2, 2] },
      'grid needs each or amount',
    ],
    [
      'grid and axis without each or amount',
      { grid: [2, 2], axis: 'x' },
      'grid needs each or amount',
    ],
    [
      'ease without each or amount',
      { ease: 'inQuad' },
      'ease needs each or amount',
    ],
    [
      'ease without each or amount, beside iterations',
      { ease: 'inQuad', iterations: 2 },
      'ease needs each or amount',
    ],
  ] as const)('%s', (_, stagger, message) => {
    const re = (what: string) =>
      new RegExp(
        `^${`${what}: ${message}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
      );
    buildErr(() => stag(stagger), re('stagger'));
    // With no targets too, and in a timeline's defaults.
    buildErr(() => stag(stagger, []), re('stagger'));
    buildErr(
      () => timeline({ defaults: { stagger: stagger as never } }),
      re('timeline defaults: stagger')
    );
  });

  test("a timeline's default stagger is replaced whole: its keys don't meet an own stagger's needs", () => {
    // Fable (review round 2): the stagger is one option.
    buildErr(
      () =>
        timeline({ defaults: { stagger: { each: 10, iterations: 2 } } }).to(
          two(),
          { x: 1, duration: 100, stagger: { each: 5, yoyo: true } }
        ),
      /^stagger: yoyo needs the stagger's iterations$/
    );
    // A tween's own iterations is not the stagger's.
    buildErr(
      () =>
        to(two(), {
          x: 1,
          duration: 100,
          iterations: 2,
          stagger: { each: 10, yoyo: true },
        }),
      /^stagger: yoyo needs the stagger's iterations$/
    );
  });

  test('the refusals go by the keys given, so a computed from or iterations builds whatever its value', () => {
    // seed beside any from: a computed from may be 'random' or not.
    for (const from of ['random', 'start', 'center', 'end', 'edges', 1]) {
      // With two targets 'center' and 'edges' give every target offset 0.
      expect([100, 110]).toContain(stag({ each: 10, from, seed: 3 }).duration);
    }
    // yoyo and gap beside any iterations, 1 and below included.
    for (const [iterations, duration] of [
      [0.5, 60],
      [1, 110],
      [2, 215],
    ] as const) {
      expect(stag({ each: 10, iterations, yoyo: true, gap: 5 }).duration).toBe(
        duration
      );
    }
    expect(stag({ each: 10, iterations: 1, yoyo: true }).duration).toBe(110);
    expect(stag({ each: 10, iterations: 1, gap: 5 }).duration).toBe(110);
    // grid with from: 'random' (§4.5: random works with or without a grid).
    expect(
      stag({ each: 10, grid: [1, 2], from: 'random', seed: 3 }).duration
    ).toBe(110);
    expect(
      stag({ each: 10, grid: [1, 2], axis: 'x', from: 'random', seed: 3 })
        .duration
    ).toBe(110);
  });

  test('a zero-length animation repeated less than once takes the gap it needs', () => {
    const els = [{ x: 0 }, { x: 0 }];
    buildErr(
      () => set(els, { x: 5, stagger: { each: 10, iterations: 0.5 } }),
      /the animation is zero-length, so it needs a gap > 0$/
    );
    expect(
      set(els, { x: 5, stagger: { each: 10, iterations: 0.5, gap: 5 } })
        .duration
    ).toBe(10);
  });

  test('an option given as undefined is absent', () => {
    expect(
      stag({
        each: 10,
        amount: undefined,
        axis: undefined,
        seed: undefined,
        yoyo: undefined,
        gap: undefined,
      }).duration
    ).toBe(110);
    expect(stag({ each: undefined, amount: 30 }).duration).toBe(130);
    buildErr(
      () => stag({ each: 10, from: undefined, seed: 3 }),
      /^stagger: seed needs from$/
    );
    buildErr(
      () => stag({ each: 10, iterations: undefined, yoyo: true }),
      /^stagger: yoyo needs the stagger's iterations$/
    );
    buildErr(
      () => stag({ each: 10, grid: undefined, axis: 'x' }),
      /^stagger: axis needs grid$/
    );
  });

  test('an invalid value is refused as such first', () => {
    buildErr(
      () => stag({ each: 10, yoyo: 'yes' }),
      /^stagger: yoyo must be true or false, got "yes"$/
    );
    buildErr(
      () => stag({ each: 10, gap: -1 }),
      /^stagger: gap must be a finite number >= 0, got -1$/
    );
    buildErr(
      () => stag({ each: 10, axis: 'z' }),
      /^stagger: unknown axis "z"$/
    );
    buildErr(
      () => stag({ each: 10, seed: Infinity }),
      /^stagger: seed must be a finite number, got Infinity$/
    );
  });

  test('yoyo and gap are taken with fractional and endless iterations, and act there', () => {
    const a = { x: 0 };
    const b = { x: 0 };
    const at = (stagger: object, T: number) => {
      const p = createProgram();
      p.place(
        fromTo(
          [a, b],
          { x: 0 },
          { x: 100, duration: 100, stagger: stagger as never, ...lin }
        ),
        { at: 0 }
      );
      return value(p, T, a, 'x');
    };
    // Target a's second copy starts at 100, or at 140 after a 40 gap; its
    // half copy plays backward under yoyo.
    const base = { each: 50, iterations: 1.5 };
    close(at(base, 120), 20);
    close(at({ ...base, yoyo: true }, 120), 80);
    close(at({ ...base, gap: 40 }, 120), 100);
    expect(
      stag({ each: 10, iterations: Infinity, yoyo: true, gap: 5 }).duration
    ).toBe(Infinity);
  });

  test('without each or amount every offset is 0, and the repeat alone builds', () => {
    // §4.5: from, grid, axis, ease and seed only shape the spacing.
    expect(staggerOffsets(4, { iterations: 2 })).toEqual([0, 0, 0, 0]);
    expect(stag({ iterations: 2 }).duration).toBe(200);
    expect(stag({ iterations: 2, yoyo: true, gap: 5 }).duration).toBe(205);
    // With no targets the tween lasts what one target's would (§4.5).
    expect(stag({ iterations: 2 }, []).duration).toBe(200);
    expect(
      timeline({ defaults: { stagger: { iterations: 2 } } }).to(two(), {
        x: 1,
        duration: 100,
      }).duration
    ).toBe(200);
    // An option given as undefined is unset.
    expect(
      stag({
        each: undefined,
        amount: undefined,
        from: undefined,
        grid: undefined,
        ease: undefined,
        iterations: 2,
      }).duration
    ).toBe(200);
    // By the keys given: an each or amount of 0 takes them all.
    expect(stag({ each: 0, from: 'center', ease: 'inQuad' }).duration).toBe(
      100
    );
    expect(
      stag({ amount: 0, grid: [1, 2], axis: 'x', from: 'random', seed: 3 })
        .duration
    ).toBe(100);
  });

  test('the type takes every shape a program builds; the build checks the needs', () => {
    // Sol and Fable (review round 1): spreads, a value that may be
    // undefined and a key assigned later make the needed key optional, so
    // StaggerOptions types each key on its own. Each of these compiled
    // before the needs rules, compiles now (pnpm check), and builds.
    const stagger = (s: StaggerOptions) =>
      to(two(), { x: 1, duration: 100, stagger: s });
    // A function returning a stagger from data with optional fields.
    const data: { each?: number; amount?: number; from?: StaggerFrom } = {
      each: 10,
      from: 'end',
    };
    const fromData = (): StaggerOptions => ({
      each: data.each,
      amount: data.amount,
      from: data.from,
    });
    expect(stagger(fromData()).duration).toBe(110);
    // A spread of stagger defaults.
    const defaults: StaggerOptions = { from: 'end', ease: 'inQuad' };
    expect(stagger({ ...defaults, each: 10 }).duration).toBe(110);
    // Keys assigned one by one.
    const s: StaggerOptions = {};
    s.each = 10;
    s.from = 'random';
    s.seed = 3;
    expect(stagger(s).duration).toBe(110);
    // A conditional spread, and a key that may be undefined.
    const pick = (random: boolean, grid?: [number, number]) =>
      stagger({
        each: 30,
        grid,
        axis: grid ? 'x' : undefined,
        ...(random ? { from: 'random', seed: 3 } : {}),
      }).duration;
    expect(pick(false)).toBe(130);
    expect(pick(true, [1, 2])).toBe(130);
    // An interface may extend the options.
    interface Labelled extends StaggerOptions {
      label: string;
    }
    const labelled: Labelled = { label: 'wave', each: 10, iterations: 2 };
    const { label, ...options } = labelled;
    expect(label).toBe('wave');
    expect(stagger(options).duration).toBe(210);
  });
});

describe("a tween's yoyo or gap without iterations is a build error (§4.3)", () => {
  const el = () => ({ x: 0 });
  const two = () => [el(), el()];
  const re = (message: string) =>
    new RegExp(`^${message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

  test.each([
    ['yoyo: true', { yoyo: true }, 'yoyo'],
    ['yoyo: false', { yoyo: false }, 'yoyo'],
    ['gap', { gap: 5 }, 'gap'],
    ['gap: 0', { gap: 0 }, 'gap'],
    ['yoyo and gap', { yoyo: true, gap: 5 }, 'yoyo'],
    [
      'an iterations given as undefined',
      { iterations: undefined, yoyo: true },
      'yoyo',
    ],
  ] as const)('%s', (_, options, key) => {
    const message = (what: string) => re(`${what}: ${key} needs iterations`);
    const vars: TweenVars = { x: 1, ...options };
    buildErr(() => to(el(), vars), message('to'));
    buildErr(() => from(el(), vars), message('from'));
    buildErr(() => fromTo(el(), { x: 0 }, vars), message('fromTo'));
    buildErr(() => set(el(), vars), message('set'));
    // With no targets, and in a timeline with no default iterations.
    buildErr(() => to([], vars), message('to'));
    buildErr(() => timeline().to(el(), vars), message('to'));
    buildErr(() => timeline().from(el(), vars), message('from'));
    buildErr(
      () =>
        timeline({ defaults: { duration: 100 } }).fromTo([], { x: 0 }, vars),
      message('fromTo')
    );
    buildErr(() => timeline().set([], vars), message('set'));
    // A default yoyo or gap does not make an own one act.
    const bouncy = () => timeline({ defaults: { yoyo: true, gap: 5 } });
    buildErr(() => bouncy().to(el(), vars), message('to'));
    buildErr(() => bouncy().from([], vars), message('from'));
    buildErr(() => bouncy().fromTo(el(), { x: 0 }, vars), message('fromTo'));
    buildErr(() => bouncy().set(el(), vars), message('set'));
  });

  test('a default yoyo or gap is taken by a tween with no iterations anywhere, and does nothing', () => {
    // Fable (review round 1): a default applies only where it can act, so
    // timeline({ defaults: { yoyo: true, gap: 50 } }) breaks no tween.
    const bouncy = () =>
      timeline({ defaults: { duration: 100, yoyo: true, gap: 50 } });
    expect(bouncy().to(el(), { x: 1 }).duration).toBe(100);
    expect(bouncy().from(el(), { x: 1 }).duration).toBe(100);
    expect(bouncy().fromTo(el(), { x: 0 }, { x: 1 }).duration).toBe(100);
    expect(bouncy().set(el(), { x: 1 }).duration).toBe(0);
    expect(bouncy().to([], { x: 1 }).duration).toBe(100);
    // The same tree as with no yoyo or gap: no repeat.
    const a = el();
    expect(bouncy().to(a, { x: 1 }).node).toEqual(
      timeline({ defaults: { duration: 100 } }).to(a, { x: 1 }).node
    );
    expect(bouncy().set(a, { x: 1 }).node).toEqual(
      timeline().set(a, { x: 1 }).node
    );
    // An own key given as undefined is unset, so the default fills it.
    expect(
      bouncy().to(el(), { x: 1, yoyo: undefined, gap: undefined }).duration
    ).toBe(100);
    // A tween's own iterations meets the default.
    expect(bouncy().to(el(), { x: 1, iterations: 2 }).duration).toBe(250);
  });

  test("a default iterations counts, and the stagger's does not", () => {
    expect(
      timeline({ defaults: { iterations: 2 } }).to(el(), {
        x: 1,
        duration: 100,
        yoyo: true,
        gap: 5,
      }).duration
    ).toBe(205);
    expect(
      timeline({ defaults: { iterations: 2 } }).to(el(), {
        x: 1,
        duration: 100,
        iterations: undefined,
        yoyo: true,
      }).duration
    ).toBe(200);
    buildErr(
      () =>
        to(two(), {
          x: 1,
          yoyo: true,
          stagger: { each: 10, iterations: 2 },
        }),
      /^to: yoyo needs iterations$/
    );
  });

  test('by the keys given: any iterations takes them, and an unset yoyo or gap is absent', () => {
    for (const [iterations, duration] of [
      [0.5, 50],
      [1, 100],
      [2, 205],
    ] as const) {
      expect(
        to(el(), { x: 1, duration: 100, iterations, yoyo: true, gap: 5 })
          .duration
      ).toBe(duration);
    }
    expect(
      to(el(), { x: 1, duration: 100, yoyo: undefined, gap: undefined })
        .duration
    ).toBe(100);
  });

  test('an invalid value is refused as such first', () => {
    buildErr(
      () => to(el(), { x: 1, yoyo: 'yes' } as never),
      /^to: yoyo must be true or false, got "yes"$/
    );
    buildErr(
      () => to(el(), { x: 1, gap: -1 }),
      /^to: gap must be a finite number >= 0, got -1$/
    );
  });

  test('the type takes every shape a program builds; the build checks the needs', () => {
    // Sol and Fable (review round 1): TweenVars types yoyo and gap on their
    // own, as a conditional spread or a key assigned later makes iterations
    // optional, and a timeline's defaults may give it. Each of these
    // compiles (pnpm check) and builds.
    const bounce = (on: boolean) =>
      to(el(), {
        x: 1,
        duration: 100,
        ...(on ? { iterations: 4, yoyo: true } : {}),
      }).duration;
    expect(bounce(false)).toBe(100);
    expect(bounce(true)).toBe(400);
    // Keys assigned one by one.
    const vars: TweenVars = { x: 1, duration: 100 };
    vars.iterations = 2;
    vars.yoyo = true;
    expect(to(el(), vars).duration).toBe(200);
    // A timeline's vars may lean on its defaults' iterations.
    expect(
      timeline({ defaults: { iterations: 2 } }).to(el(), {
        x: 1,
        duration: 100,
        yoyo: true,
      }).duration
    ).toBe(200);
    // An interface may extend the options.
    interface Bouncy extends TweenOptions {
      label: string;
    }
    const options: Bouncy = { label: 'b', iterations: 2, gap: 5 };
    const { label, ...rest } = options;
    expect(label).toBe('b');
    expect(to(el(), { x: 1, duration: 100, ...rest }).duration).toBe(205);
  });
});

describe('a default that cannot act on a tween is not applied (§4.3)', () => {
  const el = () => ({ x: 0 });
  const two = () => [el(), el()];

  describe("a default fill keeps its forward part; its backward part acts where 'auto' fills backwards", () => {
    const tl = (fill: 'both' | 'backwards' | 'auto' | 'none') =>
      timeline({ defaults: { fill, duration: 100, ...lin } });
    const times = [50, 150, 250];
    const sampled = (anim: Animation, o: object) => {
      const p = createProgram();
      p.place(anim, { at: 0 });
      return times.map((t) => value(p, t, o, 'x'));
    };

    test("on a captured start: a default 'both' fills as 'auto', a default 'backwards' lets go at the end", () => {
      // main: "to x: fill: 'both' needs an authored start; a captured start
      // never fills backwards", for every plain to() in the timeline.
      for (const fill of ['both', 'auto'] as const) {
        const o = el();
        expect(sampled(tl(fill).to(o, { x: 10, delay: 100 }), o)).toEqual([
          'baseline',
          5,
          10,
        ]);
      }
      const o = el();
      expect(sampled(tl('backwards').to(o, { x: 10, delay: 100 }), o)).toEqual([
        'baseline',
        5,
        'baseline',
      ]);
      // An authored start fills backwards as before.
      const f = el();
      expect(
        sampled(tl('backwards').fromTo(f, { x: 3 }, { x: 10, delay: 100 }), f)
      ).toEqual([3, 6.5, 'baseline']);
      // Relative values, keyframes and a morph, all with a captured start.
      for (const fill of ['both', 'backwards'] as const) {
        expect(tl(fill).to(el(), { x: '+=1' }).duration).toBe(100);
        expect(
          tl(fill).to(el(), { keyframes: [{ x: 1 }, { x: 2 }] }).duration
        ).toBe(100);
        const path = { d: 'M0 0 L10 0' };
        const p = createProgram();
        p.place(
          tl(fill).to(path, { d: { to: 'M0 0 L20 0', morph: morph() } }),
          {
            at: 0,
          }
        );
        expect(p.sample(150).get(path)?.get('d') === 'baseline').toBe(
          fill === 'backwards'
        );
      }
    });

    test("inside a wrapper a default 'both' fills backwards from W, as 'auto' does", () => {
      const run = (fill: 'both' | 'auto') => {
        const o = el();
        const p = createProgram();
        p.place(
          repeat(tl(fill).to(o, { x: 10, delay: 100 }), { iterations: 2 }),
          {
            at: 0,
          }
        );
        return [50, 150, 250, 350, 450].map((t) => value(p, t, o, 'x'));
      };
      expect(run('both')).toEqual(run('auto'));
      expect(run('both')[2]).toBe(0);
    });

    test("in object keyframes it fills backwards only before the property's first segment, as an own fill does (Sol)", () => {
      // At 37 ms in the repeat the first segment's ease gives NaN, so the
      // segment drops out. A later segment filling backwards showed 10 under
      // a default 'both' or 'backwards'; §4.5 keeps it to the forward part.
      const run = (fill: 'both' | 'backwards', own: boolean) => {
        const o = { x: 7 };
        const t = timeline({ defaults: own ? {} : { fill } });
        const p = createProgram();
        p.place(
          repeat(
            t.fromTo(
              o,
              { x: 0 },
              {
                keyframes: [
                  {
                    x: 10,
                    duration: 100,
                    ease: (q: number) => (q === 0.37 ? NaN : q),
                  },
                  { x: 20, duration: 100, ...lin },
                ],
                ...(own && { fill }),
              }
            ),
            { iterations: 2 }
          ),
          { at: 0 }
        );
        return [10, 37, 150, 237, 450].map((t) => value(p, t, o, 'x'));
      };
      expect(run('both', false)).toEqual([1, 'baseline', 15, 'baseline', 20]);
      expect(run('backwards', false)).toEqual([
        1,
        'baseline',
        15,
        'baseline',
        'baseline',
      ]);
      for (const fill of ['both', 'backwards'] as const) {
        expect(run(fill, false)).toEqual(run(fill, true));
      }
      // The first segment of a captured start still fills backwards where
      // 'auto' does: from W inside the wrapper, not before the tween.
      const first = (fill: 'both' | 'auto', wrap: boolean) => {
        const o = el();
        const t = tl(fill).to(o, {
          keyframes: [{ x: 10 }, { x: 20 }],
          duration: 200,
          delay: 100,
        });
        const p = createProgram();
        p.place(wrap ? repeat(t, { iterations: 2 }) : t, { at: 0 });
        return [50, 350, 450].map((t) => value(p, t, o, 'x'));
      };
      for (const wrap of [false, true]) {
        expect(first('both', wrap)).toEqual(first('auto', wrap));
      }
      expect(first('both', false)[0]).toBe('baseline');
      expect(first('both', true)[1]).toBe(0);
    });

    test('at bind, where a function gives a relative start', () => {
      // main: "object x: fill: 'both' needs an authored start", at place.
      for (const fill of ['both', 'backwards'] as const) {
        const o = el();
        const v = sampled(tl(fill).from(o, { x: () => '+=10', delay: 100 }), o);
        expect(v).toEqual(['baseline', 5, fill === 'both' ? 0 : 'baseline']);
      }
    });

    test("a set reads it: 'both' acts as 'forwards', 'backwards' as 'none'; its own 'forwards' persists", () => {
      // main: "set x: fill: 'both' on a set, which has no start value".
      const at100 = (anim: Animation, o: object) => {
        const p = createProgram();
        p.place(anim, { at: 0 });
        return [50, 100, 150].map((t) => value(p, t, o, 'x'));
      };
      const a = el();
      expect(at100(tl('both').set(a, { x: 5 }, 100), a)).toEqual([
        'baseline',
        5,
        5,
      ]);
      for (const fill of ['backwards', 'none'] as const) {
        const b = el();
        expect(at100(tl(fill).set(b, { x: 5 }, 100), b)).toEqual([
          'baseline',
          5,
          'baseline',
        ]);
        const c = el();
        expect(
          at100(tl(fill).set(c, { x: 5, fill: 'forwards' }, 100), c)
        ).toEqual(['baseline', 5, 5]);
      }
      // A mapped set too.
      const m = el();
      expect(
        at100(
          tl('both').set(m, { x: { to: 2, map: (v: number) => v * 3 } }, 100),
          m
        )
      ).toEqual(['baseline', 6, 6]);
    });

    test("an own 'both' or 'backwards' on a captured start or a set is still an error", () => {
      buildErr(
        () => tl('both').to(el(), { x: 1, fill: 'both' }),
        /^to x: fill: 'both' needs an authored start/
      );
      buildErr(
        () => tl('both').to(el(), { x: { to: 1, fill: 'backwards' } }),
        /^to x: fill: 'backwards' needs an authored start/
      );
      buildErr(
        () => tl('backwards').set(el(), { x: 1, fill: 'both' }),
        /^set x: fill: 'both' on a set, which has no start value$/
      );
      const p = createProgram();
      expect(() =>
        p.place(tl('both').from(el(), { x: () => '+=1', fill: 'both' }), {
          at: 0,
        })
      ).toThrow(/object x: fill: 'both' needs an authored start/);
    });
  });

  test("a default iterations on a set builds as without it; the set's own is still refused (Fable)", () => {
    // main: "repeat: the animation is zero-length, so it needs a gap > 0".
    const a = el();
    for (const iterations of [2, 0.5, Infinity]) {
      const tl = timeline({ defaults: { iterations } }).set(a, { x: 1 });
      expect(tl.duration).toBe(0);
      expect(tl.node).toEqual(timeline().set(a, { x: 1 }).node);
    }
    buildErr(
      () => timeline().set(el(), { x: 1, iterations: 2 }),
      /^repeat: the animation is zero-length, so it needs a gap > 0$/
    );
    buildErr(
      () =>
        timeline({ defaults: { iterations: 2 } }).set(el(), {
          x: 1,
          iterations: Infinity,
        }),
      /^loop: the animation is zero-length, so it needs a gap > 0$/
    );
    buildErr(
      () => set(el(), { x: 1, iterations: 2 }),
      /^repeat: the animation is zero-length, so it needs a gap > 0$/
    );
  });

  test('a default iterations acts where its repeat can: with a gap, or a set the stagger gives a length', () => {
    const tl = () => timeline({ defaults: { iterations: 2 } });
    expect(
      timeline({ defaults: { iterations: 2, gap: 10 } }).set(el(), { x: 1 })
        .duration
    ).toBe(10);
    expect(tl().set(el(), { x: 1, gap: 10 }).duration).toBe(10);
    expect(tl().set(two(), { x: 1, stagger: 30 }).duration).toBe(60);
    expect(tl().to(el(), { x: 1, duration: 100 }).duration).toBe(200);
  });

  test('by length, not by method: a zero-length to() and an endless one take no default iterations', () => {
    const a = el();
    const zero = { x: 1, duration: 0 };
    expect(timeline({ defaults: { iterations: 2 } }).to(a, zero).node).toEqual(
      timeline().to(a, zero).node
    );
    // An endless stagger: main said "repeat: needs a finite animation".
    const endless = { x: 1, stagger: { iterations: Infinity } };
    const tl = timeline({ defaults: { iterations: 2 } }).to([a], endless);
    expect(tl.duration).toBe(Infinity);
    expect(tl.node).toEqual(timeline().to([a], endless).node);
    buildErr(
      () => to([a], { ...endless, iterations: 2 }),
      /^repeat: needs a finite animation$/
    );
  });

  test("a default stagger's iterations on a set is not applied where the target's tween is zero-length; an own one is still refused", () => {
    // main: "stagger: the animation is zero-length, so it needs a gap > 0".
    const [a, b] = two();
    const waves = () => timeline({ defaults: { stagger: { iterations: 2 } } });
    expect(waves().set([a, b], { x: 1 }).node).toEqual(
      timeline().set([a, b], { x: 1 }).node
    );
    buildErr(
      () => set(two(), { x: 1, stagger: { iterations: 2 } }),
      /^stagger: the animation is zero-length, so it needs a gap > 0$/
    );
    buildErr(
      () => waves().set(two(), { x: 1, stagger: { iterations: 2 } }),
      /^stagger: the animation is zero-length, so it needs a gap > 0$/
    );
    // Where it can act, it does: a gap, a property's delay, a tween.
    expect(
      timeline({ defaults: { stagger: { iterations: 2, gap: 5 } } }).set(
        two(),
        { x: 1 }
      ).duration
    ).toBe(5);
    expect(waves().set(two(), { x: { to: 1, delay: 100 } }).duration).toBe(200);
    expect(waves().to(two(), { x: 1, duration: 100 }).duration).toBe(200);
  });

  test("a default stagger's iterations is decided per target: one zero-length target takes none, a longer one repeats (Opus)", () => {
    // Repeating target 0 would be "stagger: the animation is zero-length".
    const a = el();
    const b = el();
    const tl = timeline({ defaults: { stagger: { iterations: 2 } } }).to(
      [a, b],
      { x: 1, ease: 'linear', duration: (i) => (i ? 100 : 0) }
    );
    expect(tl.duration).toBe(200);
    const p = createProgram();
    p.place(tl, { at: 0 });
    p.write(150);
    expect(a.x).toBe(1);
    expect(b.x).toBeCloseTo(0.5, 9);
  });

  test('where a default iterations is not applied, an own yoyo or gap is refused as without the default (Opus)', () => {
    // The first fix built these with duration 0, the yoyo or gap doing
    // nothing.
    const tl = () => timeline({ defaults: { iterations: 2 } });
    buildErr(
      () => tl().set(el(), { x: 1, yoyo: true }),
      /^set: yoyo needs iterations$/
    );
    buildErr(
      () => tl().set(el(), { x: 1, gap: 0 }),
      /^set: gap needs iterations$/
    );
    buildErr(
      () => tl().to(el(), { x: 1, duration: 0, yoyo: true }),
      /^to: yoyo needs iterations$/
    );
    buildErr(
      () => tl().to(el(), { x: 1, duration: 0, gap: 0 }),
      /^to: gap needs iterations$/
    );
    buildErr(
      () =>
        tl().to([el()], {
          x: 1,
          stagger: { iterations: Infinity },
          yoyo: true,
        }),
      /^to: yoyo needs iterations$/
    );
    // An own gap that makes the repeat possible applies it, with a yoyo
    // too; so does a default gap beside an own yoyo.
    expect(tl().set(el(), { x: 1, gap: 10, yoyo: true }).duration).toBe(10);
    expect(
      timeline({ defaults: { iterations: 2, gap: 10 } }).set(el(), {
        x: 1,
        yoyo: true,
      }).duration
    ).toBe(10);
  });

  test('with no targets a default iterations is applied or not as with one target, and an own yoyo or gap with it', () => {
    // Before #1's empty-group fix the empty group was 0 ms: the default
    // counted as applied, doing nothing, and an own yoyo or gap built at 0
    // or 10 ms, where one target gave 200 or 210.
    const tl = () => timeline({ defaults: { iterations: 2 } });
    for (const [opts, d] of [
      [{ yoyo: true }, 200],
      [{ gap: 10 }, 210],
      [{ gap: 0 }, 200],
    ] as const) {
      for (const targets of [[], [el()]]) {
        expect(
          tl().to(targets, { x: 1, duration: 100, ...opts }).duration
        ).toBe(d);
        expect(
          tl().fromTo(targets, { x: 0 }, { x: 1, duration: 100, ...opts })
            .duration
        ).toBe(d);
      }
    }
    // A zero-length to() takes no default iterations, so an own yoyo or
    // gap: 0 is refused, with no targets as with one.
    for (const targets of [[], [el()]]) {
      for (const key of ['yoyo', 'gap'] as const) {
        buildErr(
          () =>
            tl().to(targets, {
              x: 1,
              duration: 0,
              [key]: key === 'yoyo' ? true : 0,
            }),
          new RegExp(`^to: ${key} needs iterations$`)
        );
      }
    }
  });

  test('a set() with no targets is decided by its keys and gap, as with one: an own yoyo or gap: 0 is refused (Opus)', () => {
    // cef8289 built set([], { yoyo: true }) under a default iterations,
    // refusing it with a target.
    const tl = () => timeline({ defaults: { iterations: 2 } });
    for (const targets of [[], [el()], el()]) {
      buildErr(
        () => tl().set(targets, { x: 1, yoyo: true }),
        /^set: yoyo needs iterations$/
      );
      buildErr(
        () => tl().set(targets, { x: 1, gap: 0 }),
        /^set: gap needs iterations$/
      );
      // A gap > 0 makes the repeat possible: the default applies.
      expect(tl().set(targets, { x: 1, gap: 10, yoyo: true }).duration).toBe(
        10
      );
      // With neither, the default is not applied and the set builds.
      expect(tl().set(targets, { x: 1 }).duration).toBe(0);
    }
  });

  test('duration is read first, once, and that value is the one checked (Sol)', () => {
    // As on main. e1d0927 read it after ease, gap, stagger and iterations:
    // the getter below then ran too late, and "unknown ease" was thrown.
    let durationReads = 0;
    const vars: Record<string, unknown> = { x: 1, ease: 'bad' };
    Object.defineProperty(vars, 'duration', {
      enumerable: true,
      get() {
        durationReads++;
        delete vars.ease;
        return () => 100;
      },
    });
    expect(to(el(), vars as TweenVars).duration).toBe(100);
    expect(durationReads).toBe(1);
    // Later changes by getters are not seen: an ease getter that replaces
    // the duration function with 50 leaves the function, called once per
    // target (main read duration again after ease and built 50 ms with no
    // calls).
    let calls = 0;
    const replaced: Record<string, unknown> = {
      x: 1,
      duration: () => (calls++, 100),
    };
    Object.defineProperty(replaced, 'ease', {
      enumerable: true,
      get() {
        replaced.duration = 50;
        return 'linear';
      },
    });
    expect(to(el(), replaced as TweenVars).duration).toBe(100);
    expect(calls).toBe(1);
    // Two throwing getters: duration's error comes first, as on main.
    const durationError = new Error('duration');
    const both: Record<string, unknown> = { x: 1 };
    for (const [key, error] of [
      ['ease', new Error('ease')],
      ['duration', durationError],
    ] as const) {
      Object.defineProperty(both, key, {
        enumerable: true,
        get() {
          throw error;
        },
      });
    }
    expect(() => to(el(), both as TweenVars)).toThrow(durationError);
    // Two bad values, not getters: validated in the check's order, ease
    // first, as on main.
    buildErr(
      () => to(el(), { x: 1, ease: 'bad' as never, duration: -1 }),
      /^to: unknown ease/
    );
  });

  test("the repeat gates go by the options read once: a getter's second answer does not drop an authored repeat (Sol)", () => {
    // The first fix read stagger and iterations again to tell an own one
    // from a default, so a getter answering undefined then built the set
    // silently; main threw the build error.
    let staggerReads = 0;
    buildErr(
      () =>
        set(two(), {
          x: 1,
          get stagger() {
            return staggerReads++ === 0 ? { iterations: 2 } : undefined;
          },
        }),
      /^stagger: the animation is zero-length, so it needs a gap > 0$/
    );
    expect(staggerReads).toBe(1);
    let iterationReads = 0;
    buildErr(
      () =>
        set(el(), {
          x: 1,
          get iterations() {
            return ++iterationReads <= 2 ? 2 : undefined;
          },
        }),
      /^repeat: the animation is zero-length, so it needs a gap > 0$/
    );
    expect(iterationReads).toBe(1);
    // In a timeline with a default iterations too.
    let reads = 0;
    buildErr(
      () =>
        timeline({ defaults: { iterations: 3 } }).set(el(), {
          x: 1,
          get iterations() {
            return ++reads <= 2 ? 2 : undefined;
          },
        }),
      /^repeat: the animation is zero-length, so it needs a gap > 0$/
    );
  });

  test("yoyo, gap and iterations are each read once, and the key rule goes by that read: a getter's second answer changes nothing (Sol, Opus)", () => {
    // main (e16871a) read each twice, the second time after the check: an
    // iterations getter answering 2 then undefined beside yoyo: true was
    // "to: yoyo needs iterations" there, and a yoyo or gap getter answering
    // a value then undefined with no iterations built.
    let iterationReads = 0;
    expect(
      to(el(), {
        x: 1,
        duration: 100,
        get iterations() {
          return iterationReads++ === 0 ? 2 : undefined;
        },
        yoyo: true,
      }).duration
    ).toBe(200);
    expect(iterationReads).toBe(1);
    let yoyoReads = 0;
    buildErr(
      () =>
        to(el(), {
          x: 1,
          duration: 100,
          get yoyo() {
            return yoyoReads++ === 0 ? true : undefined;
          },
        }),
      /^to: yoyo needs iterations$/
    );
    expect(yoyoReads).toBe(1);
    let gapReads = 0;
    buildErr(
      () =>
        to(el(), {
          x: 1,
          duration: 100,
          get gap() {
            return gapReads++ === 0 ? 5 : undefined;
          },
        }),
      /^to: gap needs iterations$/
    );
    expect(gapReads).toBe(1);
  });

  test('the yoyo and gap rule comes before the keyframes checks and "no properties to animate" (Opus)', () => {
    // As on main since 9825458: the repeat options' own values and their
    // rule are refused first.
    buildErr(
      () => to(el(), { keyframes: 5, yoyo: true } as never),
      /^to: yoyo needs iterations$/
    );
    buildErr(() => to(el(), { yoyo: true }), /^to: yoyo needs iterations$/);
    // Every option's value is checked before the rule (Opus).
    buildErr(
      () => to(el(), { x: 1, ease: 'bad' as never, yoyo: true }),
      /^to: unknown ease "bad"$/
    );
    // Under a default iterations the rule waits for whether it applies,
    // which comes after the keyframes checks (Sol).
    buildErr(
      () =>
        timeline({ defaults: { iterations: 2 } }).set(el(), {
          x: 1,
          keyframes: [],
          yoyo: true,
        } as never),
      /^set: keyframes are not allowed$/
    );
  });

  test('a set() with a property delay is not zero-length: a default iterations repeats it, and an own yoyo builds (Sol)', () => {
    const tl = () => timeline({ defaults: { iterations: 2 } });
    expect(tl().set(el(), { x: { to: 1, delay: 10 } }).duration).toBe(20);
    expect(
      tl().set(el(), { x: { to: 1, delay: 10 }, yoyo: true }).duration
    ).toBe(20);
    // With no targets it is the same 10 ms group (§4.5).
    expect(tl().set([], { x: { to: 1, delay: 10 }, yoyo: true }).duration).toBe(
      20
    );
  });

  test('a set reads no default ease or duration: a default spring builds on a set', () => {
    // A set's own duration is refused (below), so the default spring meets
    // none there.
    const a = el();
    const springy = () => timeline({ defaults: { ease: spring() } });
    expect(springy().set(a, { x: 1 }).node).toEqual(
      timeline().set(a, { x: 1 }).node
    );
    // The set's own duration and ease are refused, under any defaults; a
    // tween's own spring still conflicts with its duration.
    buildErr(
      () => springy().set(el(), { x: 1, duration: 100 }),
      /^set: duration on a set, which is zero-length$/
    );
    buildErr(
      () => set(el(), { x: 1, ease: spring(), duration: 100 }),
      /^set: duration on a set, which is zero-length$/
    );
    buildErr(
      () => springy().to(el(), { x: 1, duration: 100, ease: spring() }),
      /^to x: a spring ease sets the duration/
    );
    // A default duration function is not called for a set.
    let calls = 0;
    const timed = () =>
      timeline({
        defaults: {
          duration: () => {
            calls++;
            return -1;
          },
        },
      });
    expect(timed().set(two(), { x: 1 }).duration).toBe(0);
    expect(calls).toBe(0);
    buildErr(
      () => timed().to(two(), { x: 1 }),
      /^to: duration from the timeline defaults must be a finite number >= 0, got -1$/
    );
  });

  describe("an own duration beats a default spring: the track takes 'outQuad' (§4.3)", () => {
    const springy = () =>
      timeline({ defaults: { ease: spring({ stiffness: 200 }) } });
    const springMs = spring({ stiffness: 200 }).springDuration!;
    const at = (anim: Animation, o: object, k: string, ts: number[]) => {
      const p = createProgram();
      p.place(anim, { at: 0 });
      return ts.map((t) => value(p, t, o, k));
    };

    test("a tween's own duration", () => {
      // main: "to x: a spring ease sets the duration; remove the duration
      // from the tween or property".
      const o = { x: 0 };
      const tw = springy().fromTo(o, { x: 0 }, { x: 100, duration: 100 });
      expect(tw.duration).toBe(100);
      expect(at(tw, o, 'x', [50])).toEqual([75]);
    });

    test('a property duration affects that property alone', () => {
      const o = { x: 0, y: 0 };
      const tw = springy().fromTo(
        o,
        { x: 0, y: 0 },
        { x: { to: 100, duration: 100 }, y: 100 }
      );
      expect(tw.duration).toBe(springMs);
      expect(at(tw, o, 'x', [50])).toEqual([75]);
      expect(at(tw, o, 'y', [50])[0]).toBeCloseTo(
        100 * spring({ stiffness: 200 })(50 / springMs),
        9
      );
    });

    test('a keyframe duration affects that keyframe alone; a tween duration sets the budget', () => {
      // main: "to: a keyframe with a spring ease takes the spring's
      // duration; remove the keyframe's duration".
      const o = { x: 0 };
      const kf = springy().to(o, {
        keyframes: [{ x: 1 }, { x: 2, duration: 100 }],
      });
      expect(kf.duration).toBe(springMs + 100);
      // main: "to: the keyframe durations add up to …, not the tween's
      // duration 200": the keyframes inheriting the spring give way and
      // share the tween's duration.
      const b = { x: 0 };
      const budget = springy().to(b, {
        keyframes: [{ x: 100 }, { x: 200 }],
        duration: 200,
      });
      expect(budget.duration).toBe(200);
      expect(at(budget, b, 'x', [50, 150])).toEqual([75, 175]);
    });

    test('an own spring keeps its rule', () => {
      buildErr(
        () =>
          springy().to(
            { x: 0 },
            { x: { to: 1, ease: spring(), duration: 100 } }
          ),
        /^to x: a spring ease sets the duration/
      );
      buildErr(
        () =>
          springy().to(
            { x: 0 },
            { keyframes: [{ x: 1, ease: spring(), duration: 100 }] }
          ),
        /^to: a keyframe with a spring ease takes the spring's duration/
      );
    });

    test("a defaults' springDuration is checked where an own duration makes it give way", () => {
      // Its springDuration decides whether it gives way, so it is read and
      // checked as for a track that takes it (§5.3.5).
      const bad = Object.assign((p: number) => p, { springDuration: -50 });
      const tl = () => timeline({ defaults: { ease: bad } });
      const msg =
        /^timeline defaults: the ease's springDuration must be a finite number >= 0, got -50/;
      buildErr(() => tl().to({ x: 0 }, { x: 1, duration: 100 }), msg);
      buildErr(() => tl().to({ x: 0 }, { x: { to: 1, duration: 100 } }), msg);
      buildErr(
        () =>
          tl().to({ x: 0 }, { keyframes: [{ x: 1 }, { x: 2 }], duration: 200 }),
        msg
      );
    });
  });

  test("a default ease is end-checked at timeline(), and a tween's own one where every property and keyframe overrides it (§5.3.5)", () => {
    const half = (p: number) => p / 2;
    // main built these, failing only on a track that took the ease.
    buildErr(
      () => timeline({ defaults: { ease: half } }),
      /^timeline defaults: the ease gives 0\.5 at 1; a track's ease must end at 1/
    );
    buildErr(
      () => to({ x: 0 }, { x: { to: 1, ease: 'linear' }, ease: half }),
      /^to: the ease gives 0\.5 at 1/
    );
    buildErr(
      () => to({ x: 0 }, { keyframes: [{ x: 1, ease: 'linear' }], ease: half }),
      /^to: the ease gives 0\.5 at 1/
    );
    // A track that takes it names the track, as before.
    buildErr(
      () => to({ x: 0 }, { x: 1, ease: half }),
      /^to x: the ease gives 0\.5 at 1/
    );
  });

  test('a set refuses its own duration and ease, on the tween and a property; a property delay stays (§4.3)', () => {
    // main built each, ignoring the duration and the ease.
    for (const targets of [el(), [], two()]) {
      buildErr(
        () => set(targets, { x: 1, duration: 100 }),
        /^set: duration on a set, which is zero-length$/
      );
      buildErr(
        () => set(targets, { x: 1, ease: 'linear' }),
        /^set: ease on a set, which calls no ease$/
      );
      buildErr(
        () => set(targets, { x: { to: 1, duration: 100 } }),
        /^set x: duration on a set, which is zero-length$/
      );
      buildErr(
        () => set(targets, { x: { to: 1, ease: 'linear' } }),
        /^set x: ease on a set, which calls no ease$/
      );
      buildErr(
        () => timeline().set(targets, { x: 1, duration: () => 0 }),
        /^set: duration on a set, which is zero-length$/
      );
      // Not a spring's rule: a set has no length for the spring to set.
      buildErr(
        () => set(targets, { x: { to: 1, ease: spring(), duration: 100 } }),
        /^set x: duration on a set, which is zero-length$/
      );
    }
    // A value is checked as such first.
    buildErr(
      () => set(el(), { x: 1, duration: -1 }),
      /^set: duration must be a finite number >= 0, got -1$/
    );
    buildErr(
      () => set(el(), { x: { to: 1, ease: 'bad' as never } }),
      /^set x: unknown ease "bad"$/
    );
    // An ease's springDuration is part of its value (§5.3.5).
    buildErr(
      () =>
        set(el(), {
          x: {
            to: 1,
            ease: Object.assign((p: number) => p, { springDuration: -50 }),
          },
        }),
      /^set x: the ease's springDuration must be a finite number >= 0, got -50$/
    );
    // Given as undefined is unset; a property delay acts.
    expect(
      set(el(), { x: 1, duration: undefined, ease: undefined }).duration
    ).toBe(0);
    expect(set(el(), { x: { to: 1, delay: 10 } }).duration).toBe(10);
  });

  describe("a default compose: 'add' falls back to 'replace' where addition cannot apply (§4.3)", () => {
    const add = () =>
      timeline({ defaults: { compose: 'add', duration: 100, ...lin } });
    const replace = () => timeline({ defaults: { duration: 100, ...lin } });
    const times = [0, 50, 100, 150];
    const shown = (anim: Animation, o: object, k: string) => {
      const p = createProgram();
      p.place(anim, { at: 0 });
      return times.map((t) => {
        const v = p.sample(t).get(o)?.get(k);
        return v === undefined || v === 'baseline' ? v : formatValue(v);
      });
    };
    const div = (style: string) => {
      const e = document.createElement('div');
      e.setAttribute('style', style);
      document.body.append(e);
      return e;
    };

    test('a literal relative end, at build; a function giving one, at bind', () => {
      // main: "to x: '+=' and '-=' values are not allowed on compose: 'add'
      // tracks", at build and at place.
      for (const x of ['+=10', () => '+=10']) {
        const a = { x: 5 };
        const b = { x: 5 };
        expect(shown(add().to(a, { x }), a, 'x')).toEqual(
          shown(replace().to(b, { x }), b, 'x')
        );
      }
      // Where addition applies it still adds.
      const o = { x: 5 };
      expect(shown(add().to(o, { x: 10 }), o, 'x')).toEqual([
        '5',
        '10',
        '15',
        '15',
      ]);
    });

    test('a discrete channel, a value that does not add, a morph', () => {
      // main: "compose: 'add' on a discrete property", "compose: 'add' works
      // on numbers, lengths and angles", "morph with compose: 'add'".
      const cases: [() => object, (o: object) => TweenVars, string][] = [
        [
          () => ({ s: 'a', [discreteProps]: new Set(['s']) }),
          () => ({ s: 'b' }),
          's',
        ],
        [() => ({ c: 'blue' }), () => ({ c: 'red' }), 'c'],
        [
          () => div('visibility: visible'),
          () => ({ visibility: 'hidden' }),
          'visibility',
        ],
        [
          () => ({ d: 'M0 0 L10 0' }),
          () => ({ d: { to: 'M0 0 L20 0', morph: morph() } }),
          'd',
        ],
      ];
      for (const [make, vars, k] of cases) {
        const a = make();
        const b = make();
        expect(shown(add().to(a, vars(a)), a, k)).toEqual(
          shown(replace().to(b, vars(b)), b, k)
        );
      }
    });

    test('a shorthand that fills in parts', () => {
      // main: "<div> flex: 2 fills in flex-shrink as 1, which compose: 'add'
      // would add; write the longhands".
      const a = div('flex: 1 1 0%');
      const b = div('flex: 1 1 0%');
      expect(shown(add().to(a, { flex: 2 }), a, 'flex-grow')).toEqual(
        shown(replace().to(b, { flex: 2 }), b, 'flex-grow')
      );
    });

    test('an array keyframe chain is decided as a whole, each function called once', () => {
      let calls = 0;
      const chain = () => [0, () => (calls++, 10), () => (calls++, '+=5'), 20];
      const a = { x: 5 };
      const b = { x: 5 };
      const got = shown(add().to(a, { x: chain(), duration: 300 }), a, 'x');
      expect(calls).toBe(2);
      // The last segment, 15 to 20, does not add either.
      expect(got).toEqual(
        shown(replace().to(b, { x: chain(), duration: 300 }), b, 'x')
      );
      // A literal relative value in the chain, at build.
      const c = { x: 5 };
      const d = { x: 5 };
      expect(shown(add().to(c, { x: [0, '+=5', 20] }), c, 'x')).toEqual(
        shown(replace().to(d, { x: [0, '+=5', 20] }), d, 'x')
      );
    });

    test('a long chain is read once per target and channel, not once per segment (Sol)', () => {
      // Each value resolves its var() through getComputedStyle, so the calls
      // count the chain's reads: about 4 per keyframe here, where reading
      // the whole chain for each segment took about n² (40397 for left,
      // 239397 for margin's four longhands at n = 200).
      const n = 200;
      for (const [prop, style] of [
        ['left', 'left: 0px'],
        ['margin', 'margin: 0px'],
      ] as const) {
        const e = div(style);
        const spy = vi.spyOn(window, 'getComputedStyle');
        try {
          const values = Array.from(
            { length: n },
            (_, i) => `var(--u, ${i}px)`
          );
          createProgram().place(
            add().to(e, { [prop]: values, duration: 1000 }),
            { at: 0 }
          );
          expect(spy.mock.calls.length).toBeLessThan(10 * n);
        } finally {
          spy.mockRestore();
        }
      }
    });

    test("the baseline is read before a later segment's function is called, as on main (Sol)", () => {
      // main sampled 11 halfway under a default 'add': the baseline 10 and
      // the first segment's 1. A chain read before the baseline saw the
      // function's write, 101. An own 'add' and 'replace' keep their order.
      const sampled = (kind: 'default' | 'own' | 'replace') => {
        const o = { x: 10 };
        let calls = 0;
        const x = [0, 1, () => (calls++, (o.x = 100), 3)];
        const tl = kind === 'default' ? add() : replace();
        const got = shown(
          tl.to(o, { x, ...(kind === 'own' && { compose: 'add' }) }),
          o,
          'x'
        )[1];
        return { got, calls };
      };
      expect(sampled('default')).toEqual({ got: '11', calls: 1 });
      expect(sampled('own')).toEqual({ got: '11', calls: 1 });
      expect(sampled('replace')).toEqual({ got: '1', calls: 1 });
    });

    test("a default 'add' chain's values are expanded after its functions are called, its baselines before (Sol)", () => {
      // fn sets --step to 2px, so 'var(--step, 1px)' is 2px after it. The
      // default 'add' chain calls fn as the first segment binds, so that
      // segment goes from 0px to 2px over the baseline 3px: 4px at 25 ms,
      // up to 5px at 50. Expanding it before the call gave 3.5px and a jump
      // from 4px to 5px at 50 ms. fn's write to margin comes after the
      // baselines are read. An own 'add' and 'replace' call fn as the second
      // segment binds, as on main.
      const sampled = (
        kind: 'default' | 'own' | 'replace',
        prop: 'margin' | 'left'
      ) => {
        const e = div(`${prop}: 3px`);
        let calls = 0;
        const fn = () => {
          calls++;
          e.style.setProperty('--step', '2px');
          e.style.setProperty(prop, '100px');
          return '3px';
        };
        const p = createProgram();
        p.place(
          (kind === 'default' ? add() : replace()).to(e, {
            [prop]: ['0px', 'var(--step, 1px)', fn],
            ...(kind === 'own' && { compose: 'add' }),
          }),
          { at: 0 }
        );
        const k = prop === 'margin' ? 'margin-top' : 'left';
        const got = [25, 49.5, 50, 75].map((t) => {
          const v = p.sample(t).get(e)?.get(k);
          return v === undefined || v === 'baseline' ? v : formatValue(v);
        });
        return { got, calls };
      };
      for (const prop of ['margin', 'left'] as const) {
        expect(sampled('default', prop)).toEqual({
          got: ['4px', '4.98px', '5px', '5.5px'],
          calls: 1,
        });
      }
      expect(sampled('own', 'margin')).toEqual({
        got: ['3.5px', '3.99px', '5px', '5.5px'],
        calls: 1,
      });
      expect(sampled('replace', 'margin')).toEqual({
        got: ['0.5px', '0.99px', '2px', '2.5px'],
        calls: 1,
      });
    });

    test("a default 'add' chain's function fails before its values are expanded (Sol)", () => {
      // The first segment's start is refused only once expanded; under a
      // default 'add' fn is called first, so its error is the one reported.
      // An own 'add' and 'replace' call fn with the second segment, as on
      // main, so the start is refused first.
      const placed = (kind: 'default' | 'own' | 'replace') => () => {
        const e = div('margin: 3px');
        const fn = () => {
          throw new Error('fn broke');
        };
        createProgram().place(
          (kind === 'default' ? add() : replace()).to(e, {
            margin: ['nonsense', '1px', fn],
            ...(kind === 'own' && { compose: 'add' }),
          }),
          { at: 0 }
        );
      };
      expect(placed('default')).toThrow(/^fn broke$/);
      for (const kind of ['own', 'replace'] as const) {
        expect(placed(kind)).toThrow(
          /^<div> margin: unknown property, or the page does not accept "nonsense"$/
        );
      }
    });

    test("a longhand's values in a default 'add' chain are resolved after its functions are called (Sol)", () => {
      // fn sets --step, which has no value before it. A default 'add' chain
      // calls fn as its first segment binds and resolves no value before
      // that, on a longhand as on a shorthand: 3px + 0px to 2px, 4px at
      // 25 ms. An own 'add' and 'replace' call fn as the second segment
      // binds, after the first has resolved var(--step), as on main.
      const placed = (
        kind: 'default' | 'own' | 'replace',
        prop: 'margin' | 'left'
      ) => {
        const e = div(`${prop}: 3px`);
        let calls = 0;
        const fn = () => {
          calls++;
          e.style.setProperty('--step', '2px');
          return '3px';
        };
        const p = createProgram();
        try {
          p.place(
            (kind === 'default' ? add() : replace()).to(e, {
              [prop]: ['0px', 'var(--step)', fn],
              ...(kind === 'own' && { compose: 'add' }),
            }),
            { at: 0 }
          );
        } catch (err) {
          return { error: (err as Error).message, calls };
        }
        const k = prop === 'margin' ? 'margin-top' : 'left';
        const got = [25, 50, 75].map((t) => {
          const v = p.sample(t).get(e)?.get(k);
          return v === undefined || v === 'baseline' ? v : formatValue(v);
        });
        return { got, calls };
      };
      for (const prop of ['margin', 'left'] as const) {
        expect(placed('default', prop)).toEqual({
          got: ['4px', '5px', '5.5px'],
          calls: 1,
        });
        for (const kind of ['own', 'replace'] as const) {
          expect(placed(kind, prop)).toEqual({
            error:
              '<div>: --step has no value; tempo resolves var() once, as it places the value, so a value that follows a tweened custom property goes in a stylesheet rule that reads it',
            calls: 0,
          });
        }
      }
    });

    test("a chain's first function is called before its baselines are read, under any compose (Opus)", () => {
      // Every track resolves its first segment's own ends before it reads a
      // baseline, so fn0's write to margin is the baseline: 100px. The
      // chain's later values are called after it, under a default 'add'
      // as under an own 'add' and 'replace'.
      const placed = (kind: 'default' | 'own' | 'replace') => {
        const e = div('margin: 3px');
        const fn0 = () => {
          e.style.setProperty('margin', '100px');
          return '0px';
        };
        const p = createProgram();
        p.place(
          (kind === 'default' ? add() : replace()).to(e, {
            margin: [fn0, '1px', '2px'],
            ...(kind === 'own' && { compose: 'add' }),
          }),
          { at: 0 }
        );
        const got = [0, 50, 100].map((t) => {
          const v = p.sample(t).get(e)?.get('margin-top');
          return v === undefined || v === 'baseline' ? v : formatValue(v);
        });
        let base: string | undefined;
        for (const chan of p.core.sampleChannels(50).keys())
          if (chan.name === 'margin-top' && chan.base)
            base = formatValue(chan.base);
        return { got, base };
      };
      for (const kind of ['default', 'own'] as const) {
        expect(placed(kind)).toEqual({
          got: ['100px', '101px', '102px'],
          base: '100px',
        });
      }
      expect(placed('replace')).toEqual({
        got: ['0px', '1px', '2px'],
        base: '100px',
      });
    });

    test('the compose is resolved before the fill; a missing baseline and an own add stay errors', () => {
      const p = createProgram();
      // As 'replace' the start is captured, so an own 'both' is refused.
      expect(() =>
        p.place(add().to({ c: 'blue' }, { c: 'red', fill: 'both' }), { at: 0 })
      ).toThrow(/object c: fill: 'both' needs an authored start/);
      expect(() =>
        p.place(add().to(document.createElement('div'), { width: '10px' }), {
          at: 0,
        })
      ).toThrow(/<div> width: there is no value to add to/);
      buildErr(
        () => add().to({ x: 0 }, { x: '+=1', compose: 'add' }),
        /^to x: '\+=' and '-=' values are not allowed on compose: 'add' tracks$/
      );
      expect(() =>
        p.place(add().to({ c: 'blue' }, { c: { to: 'red', compose: 'add' } }), {
          at: 0,
        })
      ).toThrow(
        /object c: compose: 'add' works on numbers, lengths and angles/
      );
    });
  });

  test('errors name a default\'s origin: "from the timeline defaults", and "the default 500 ms" (§4.3)', () => {
    // main: "to: keyframe durations exceed the tween's duration" for all
    // three, and "to: duration must be …", "stagger must be …" and "there is
    // no value to add to; set it on the element" with no origin.
    const kf = { keyframes: [{ x: 1, duration: 600 }, { x: 2 }] };
    buildErr(
      () => to({ x: 0 }, kf),
      /^to: keyframe durations exceed the default 500 ms$/
    );
    buildErr(
      () => timeline({ defaults: { duration: 300 } }).to({ x: 0 }, kf),
      /^to: keyframe durations exceed the tween's duration, 300 from the timeline defaults$/
    );
    // A default duration function's result, laid out per target.
    buildErr(
      () => timeline({ defaults: { duration: () => 300 } }).to({ x: 0 }, kf),
      /^to: keyframe durations exceed the tween's duration, 300 from the timeline defaults$/
    );
    buildErr(
      () => to({ x: 0 }, { ...kf, duration: 300 }),
      /^to: keyframe durations exceed the tween's duration$/
    );
    const bad = () => -1;
    buildErr(
      () => timeline({ defaults: { delay: bad } }).to(two(), { x: 1 }),
      /^to: delay from the timeline defaults must be a finite number >= 0, got -1$/
    );
    buildErr(
      () => timeline({ defaults: { stagger: bad } }).to(two(), { x: 1 }),
      /^stagger from the timeline defaults must be a finite number >= 0, got -1$/
    );
    // The tween's own say nothing more.
    buildErr(
      () => to(two(), { x: 1, delay: bad }),
      /^to: delay must be a finite number >= 0, got -1$/
    );
    buildErr(
      () => to(two(), { x: 1, stagger: bad }),
      /^stagger must be a finite number >= 0, got -1$/
    );
    // A default compose: 'add' that applies keeps its baseline errors.
    const p = createProgram();
    expect(() =>
      p.place(
        timeline({ defaults: { compose: 'add' } }).to(
          document.createElement('div'),
          { width: '10px' }
        ),
        { at: 0 }
      )
    ).toThrow(
      /^<div> width: there is no value to add to \(compose: 'add' from the timeline defaults\); set it on the element$/
    );
    expect(() =>
      p.place(
        timeline({ defaults: { compose: 'add' } }).to({ x: 5 }, { x: '10px' }),
        { at: 0 }
      )
    ).toThrow(
      /^object x: 10px cannot be added to the baseline 5 \(compose: 'add' from the timeline defaults\)$/
    );
  });

  test('the type knows every option a default may hold (Fable)', () => {
    // Each compiles (pnpm check) and builds; main typed only duration and
    // ease, so the editor knew nothing of a default stagger's options.
    const all: TimelineDefaults = {
      duration: (i) => 100 + i,
      delay: 10,
      ease: 'linear',
      iterations: 2,
      yoyo: true,
      gap: 5,
      stagger: { each: 10, from: 'center', grid: [1, 2], ease: 'inQuad' },
      compose: 'replace',
      fill: 'forwards',
      optional: true,
    };
    expect(timeline({ defaults: all }).to(two(), { x: 1 }).duration).toBe(
      10 + 2 * 101 + 5
    );
    expect(
      timeline({ defaults: { stagger: { from: 'end', each: 10 } } }).to(two(), {
        x: 1,
      }).duration
    ).toBe(510);
    // Another key does not compile, and the build refuses it.
    buildErr(
      // @ts-expect-error: label is not a tween option
      () => timeline({ defaults: { label: 'intro' } }),
      /^timeline defaults: unknown option "label"/
    );
    buildErr(
      // @ts-expect-error: a property is not a default
      () => timeline({ defaults: { x: 1 } }),
      /^timeline defaults: unknown option "x"/
    );
    buildErr(
      // @ts-expect-error: keyframes is not a default
      () => timeline({ defaults: { keyframes: [{ x: 1 }] } }),
      /^timeline defaults: keyframes is not a default/
    );
    buildErr(
      // @ts-expect-error: a default stagger's from is typed as a tween's
      () => timeline({ defaults: { stagger: { each: 10, from: 'middle' } } }),
      /^timeline defaults: stagger: unknown from "middle"$/
    );
    buildErr(
      // @ts-expect-error: a default iterations is a number
      () => timeline({ defaults: { iterations: 'twice' } }),
      /^timeline defaults: iterations must be a number > 0, got "twice"$/
    );
    // A value typed as TweenOptions is a default (Opus): an interface was
    // TS2322 here, having no index signature.
    const base: TweenOptions = { duration: 300 };
    expect(timeline({ defaults: base }).to(el(), { x: 1 }).duration).toBe(300);
    // A readonly grid, in a default stagger and a tween's own (Sol).
    const grid = [1, 2] as const;
    expect(
      timeline({ defaults: { stagger: { each: 10, grid } } }).to(two(), {
        x: 1,
      }).duration
    ).toBe(510);
    expect(to(two(), { x: 1, stagger: { each: 10, grid } }).duration).toBe(510);
    const staggerOptions: StaggerOptions = { each: 10, grid };
    expect(staggerOptions.grid).toBe(grid);
  });
});

describe('fromTo with keyframes: a from value no keyframe animates is a build error (§4.3)', () => {
  test.each([
    ['a tween option', { delay: 5 }, 'delay'],
    ['a property no keyframe has', { y: 0 }, 'y'],
    ["a keyframe's duration", { duration: 5 }, 'duration'],
    ["a keyframe's ease", { ease: 'linear' }, 'ease'],
  ])('%s', (_, fromVars, key) => {
    const kf = {
      keyframes: [{ x: 1, duration: 100, ease: 'linear' as const }],
    };
    const re = new RegExp(
      `^fromTo: from has ${key}, which no keyframe animates$`
    );
    buildErr(() => fromTo({ x: 0, y: 0 }, { x: 0, ...fromVars }, kf), re);
    buildErr(() => fromTo([], fromVars, kf), re);
  });

  test("with the tween's own properties beside keyframes, the message names both", () => {
    buildErr(
      () =>
        fromTo({ x: 0, y: 0, z: 0 }, { z: 0 }, { x: 1, keyframes: [{ y: 1 }] }),
      /^fromTo: from has z, which no property or keyframe animates$/
    );
  });

  test('without keyframes the existing rule still names it', () => {
    buildErr(
      () => fromTo({ x: 0 }, { delay: 5 }, { x: 1 }),
      /^fromTo: property delay has a from value but no to value$/
    );
  });

  test('a from value of a property a later keyframe or the tween animates is its start', () => {
    const o = { x: 0, y: 0, z: 0 };
    const p = createProgram();
    p.place(
      fromTo(
        o,
        { x: 5, y: 7, z: 2 },
        { z: 4, duration: 200, keyframes: [{ x: 1 }, { y: 3 }], ...lin }
      ),
      { at: 0 }
    );
    close(value(p, 50, o, 'x'), 3);
    close(value(p, 150, o, 'y'), 5);
    close(value(p, 100, o, 'z'), 3);
    // fill and gap are keyframe properties, so their from values are read.
    for (const k of ['fill', 'gap']) {
      const t = { [k]: 0 };
      const q = createProgram();
      q.place(
        fromTo(
          t,
          { [k]: 10 },
          { keyframes: [{ [k]: 20 }], duration: 100, ease: 'linear' }
        ),
        { at: 0 }
      );
      close(value(q, 50, t, k), 15);
    }
  });
});

describe("an object keyframe's tween option names (§4.3)", () => {
  test.each([
    ['delay', 100],
    ['stagger', 10],
    ['iterations', 2],
    ['yoyo', true],
    ['optional', true],
    ['compose', 'add'],
    ['keyframes', []],
  ])('%s is a build error', (key, v) => {
    buildErr(
      () => to({ x: 0 }, { keyframes: [{ x: 1 }, { x: 2, [key]: v }] }),
      new RegExp(
        `^to: a keyframe's ${key} is a tween option; give it on the tween$`
      )
    );
    // With no targets too, and whatever the value.
    buildErr(
      () => fromTo([], { x: 0 }, { keyframes: [{ [key]: undefined }] }),
      new RegExp(`^fromTo: a keyframe's ${key} is a tween option`)
    );
  });

  test('the refused names are no CSS properties; fill and gap are', () => {
    const refused = [
      'delay',
      'stagger',
      'iterations',
      'yoyo',
      'optional',
      'compose',
      'keyframes',
    ];
    for (const k of refused) expect(cssAccepts(k, 'initial')).toBe(false);
    for (const k of ['fill', 'gap'])
      expect(cssAccepts(k, 'initial')).toBe(true);
  });

  test('fill and gap, also CSS properties, are properties', () => {
    const e = document.createElement('div');
    e.setAttribute('style', 'fill: blue; gap: 0px');
    const tl = to(e, {
      keyframes: [{ fill: 'red', gap: '10px', duration: 100 }],
      ...lin,
    });
    expect(tl.duration).toBe(100);
    const p = createProgram();
    p.place(tl, { at: 0 });
    // gap is a shorthand where the page expands it (happy-dom does not).
    const channels = [...(p.sample(100).get(e)?.keys() ?? [])];
    expect(channels).toContain('fill');
    expect(channels.some((c) => c.endsWith('gap'))).toBe(true);
    // On an object, they are its properties.
    const o = { fill: 0, gap: 0 };
    const q = createProgram();
    q.place(
      to(o, { keyframes: [{ fill: 1, gap: 2 }], duration: 100, ...lin }),
      { at: 0 }
    );
    close(value(q, 50, o, 'fill'), 0.5);
    close(value(q, 100, o, 'gap'), 2);
  });

  test('an inherited or non-enumerable option name is not read', () => {
    const kf = Object.defineProperty(
      Object.assign(Object.create({ delay: 100 }) as object, { x: 1 }),
      'stagger',
      { value: 10, enumerable: false }
    );
    expect(to({ x: 0 }, { keyframes: [kf as never] }).duration).toBe(500);
  });

  test('the type refuses them too', () => {
    expect(() =>
      // @ts-expect-error: delay is a tween option, not a keyframe property
      to({ x: 0 }, { keyframes: [{ x: 1, delay: 100 }] })
    ).toThrow(/a keyframe's delay is a tween option/);
    expect(() =>
      // @ts-expect-error: yoyo is a tween option, not a keyframe property
      to({ x: 0 }, { keyframes: [{ x: 1, yoyo: true }] })
    ).toThrow(/a keyframe's yoyo is a tween option/);
    // fill and gap stay properties.
    expect(to({ fill: 0 }, { keyframes: [{ fill: 1 }] }).duration).toBe(500);
  });
});

describe('vars are an object read by its own keys (§4.3)', () => {
  const inh = <T extends object>(proto: object, own: T): T =>
    Object.assign(Object.create(proto) as T, own);

  test("an inherited from value is not the property's start", () => {
    const o = { x: 7 };
    const p = createProgram();
    p.place(fromTo(o, inh({ x: 100 }, {}), { x: 200, duration: 100, ...lin }), {
      at: 0,
    });
    close(value(p, 0, o, 'x'), 7);
    close(value(p, 50, o, 'x'), 103.5);
    // Nor an object keyframe's first start.
    const k = { x: 7 };
    p.place(
      fromTo(k, inh({ x: 100 }, {}), {
        keyframes: [{ x: 200 }],
        duration: 100,
        ...lin,
      }),
      { at: 0 }
    );
    close(value(p, 0, k, 'x'), 7);
  });

  test("a property named toString is not given Object.prototype's", () => {
    const o = { toString: 0 } as unknown as { x: number };
    const p = createProgram();
    p.place(fromTo(o, {}, { toString: 5, duration: 100, ...lin } as never), {
      at: 0,
    });
    p.write(50);
    expect((o as unknown as { toString: number }).toString).toBe(2.5);
  });

  test("a keyframe's inherited ease and duration are not read", () => {
    // An inherited ease is not checked, so a bogus one builds.
    expect(
      to({ x: 0 }, { keyframes: [inh({ ease: 'bogus' }, { x: 1 })] }).duration
    ).toBe(500);
    // An inherited duration is not the keyframe's own: it takes the tween's.
    expect(
      to({ x: 0 }, { keyframes: [inh({ duration: 100 }, { x: 1 })] }).duration
    ).toBe(500);
    // Nor an inherited property: the keyframe sets x only.
    const o = { x: 0, y: 0 };
    const p = createProgram();
    p.place(
      to(o, { keyframes: [inh({ y: 9 }, { x: 1 })], duration: 100, ...lin }),
      { at: 0 }
    );
    p.write(100);
    expect(o).toEqual({ x: 1, y: 0 });
  });

  test("timeline()'s inherited defaults are not read", () => {
    const tl = timeline(inh({ defaults: { duration: null } }, {}));
    expect(tl.to({ x: 0 }, { x: 1 }).duration).toBe(500);
  });

  test.each([
    // prettier-ignore
    ['a leading hole', () => to({ x: 0 }, { x: [, 1] as never }), /^to x: keyframe 0 is missing$/],
    // prettier-ignore
    ['a middle hole', () => to({ x: 0 }, { x: [0, , 1] as never }), /^to x: keyframe 1 is missing$/],
    // prettier-ignore
    ['a trailing hole', () => to({ x: 0 }, { x: [0, 1, ,] as never }), /^to x: keyframe 2 is missing$/],
    [
      'an undefined keyframe',
      () => to({ x: 0 }, { x: [0, undefined] as never }),
      /^to x: keyframe 1 is missing$/,
    ],
    [
      'a hole with no targets',
      () => to([], { x: new Array(2) as never }),
      /^to x: keyframe 0 is missing$/,
    ],
    [
      'no keyframes',
      () => to({ x: 0 }, { x: [] as never }),
      /^to x: keyframes need at least two values$/,
    ],
    [
      'a hole in a fromTo',
      () => fromTo({ x: 0 }, {}, { x: [1, ,] as never }),
      /^fromTo x: keyframe 1 is missing$/,
    ],
  ] as const)('array keyframes with %s: a build error', (_, f, message) => {
    buildErr(f, message);
  });

  test('a set with only a from value: a build error, with targets or not', () => {
    buildErr(
      () => set({ x: 0 }, { x: { from: 1 } }),
      /^set x: a set needs to$/
    );
    buildErr(() => set([], { x: { from: 1 } }), /^set x: a set needs to$/);
    buildErr(
      () => timeline().set({ x: 0 }, { x: { from: 1 } }),
      /^set x: a set needs to$/
    );
    // Neither to nor from, with targets or not.
    for (const targets of [[], { x: 0 }]) {
      buildErr(() => set(targets, { x: {} }), /^set x: a set needs to$/);
    }
  });

  test.each([
    ['an array', [1], 'an array'],
    ['a function', () => 1, 'a function'],
    ['a Date', new Date(0), 'a Date'],
    ['a Map', new Map([['x', 1]]), 'a Map'],
    ['null', null, 'null'],
    ['a number', 5, '5'],
  ] as const)('vars that are %s: a build error', (_, v, shown) => {
    const got = `must be an object, got ${shown}$`;
    buildErr(() => to({ x: 0 }, v as never), new RegExp(`^to: vars ${got}`));
    buildErr(() => set([], v as never), new RegExp(`^set: vars ${got}`));
    buildErr(
      () => timeline().to({ x: 0 }, v as never),
      new RegExp(`^to: vars ${got}`)
    );
    buildErr(
      () => fromTo({ x: 0 }, v as never, { x: 1 }),
      new RegExp(`^fromTo: fromVars ${got}`)
    );
    buildErr(
      () => timeline().fromTo({ x: 0 }, v as never, { x: 1 }),
      new RegExp(`^fromTo: fromVars ${got}`)
    );
    buildErr(
      () => fromTo({ x: 0 }, { x: 0 }, v as never),
      new RegExp(`^fromTo: vars ${got}`)
    );
  });

  test('vars of another prototype, or none, are read by their own keys', () => {
    const bare = Object.assign(Object.create(null) as object, { x: 1 });
    expect(to({ x: 0 }, bare as TweenVars).duration).toBe(500);
    expect(fromTo({ x: 0 }, bare, { x: 2 }).duration).toBe(500);
  });

  test('vars of a custom prototype, a class instance and a namespace build, read by their own keys', () => {
    const o = { x: 0, y: 0 };
    const p = createProgram();
    p.place(to(o, inh({ y: 9 }, { x: 1, duration: 100 })), { at: 0 });
    class Vars {
      x = 2;
      duration = 100;
      get y() {
        return 9;
      }
    }
    p.place(to(o, new Vars() as never), { at: 100 });
    p.write(200);
    expect(o).toEqual({ x: 2, y: 0 });
    const n = { x: 0 };
    p.place(to(n, varsModule as never), { at: 200 });
    p.write(700);
    expect(n.x).toBe(1);
  });

  test('vars are not judged by Symbol.toStringTag (Sol, Fable)', () => {
    // A tag of its own, an inherited one and a getter's: all ordinary objects.
    const tagged = { x: 1, [Symbol.toStringTag]: 'Vars' };
    expect(to({ x: 0 }, tagged as TweenVars).duration).toBe(500);
    const inherited = inh({ [Symbol.toStringTag]: 'Date' }, { x: 1 });
    expect(to({ x: 0 }, inherited).duration).toBe(500);
    class Tagged {
      x = 1;
      get [Symbol.toStringTag]() {
        return 'Tagged';
      }
    }
    expect(to({ x: 0 }, new Tagged() as never).duration).toBe(500);
    expect(to({ x: 0 }, varsModule as never).duration).toBe(500);
    // A Map tagged as an object is still a Map.
    const map = Object.assign(new Map(), { x: 1 });
    Object.defineProperty(map, Symbol.toStringTag, { value: 'Object' });
    buildErr(
      () => to({ x: 0 }, map as never),
      /^to: vars must be an object, got a Map$/
    );
  });

  test.each([
    ['a Date', new Date(0)],
    ['a Map', new Map()],
    ['a Set', new Set()],
    ['a WeakMap', new WeakMap()],
    ['a WeakSet', new WeakSet()],
    ['a RegExp', /x/],
    ['an Int8Array', new Int8Array(1)],
    ['a Uint8Array', new Uint8Array(1)],
    ['a DataView', new DataView(new ArrayBuffer(1))],
    ['an ArrayBuffer', new ArrayBuffer(1)],
    ['a SharedArrayBuffer', new SharedArrayBuffer(1)],
    ['a Date of no prototype', Object.setPrototypeOf(new Date(0), null)],
    // Of another realm, whose prototypes are not this one's (Fable).
    ['a Date of another realm', vm.runInNewContext('new Date(0)')],
    ['a Map of another realm', vm.runInNewContext('new Map()')],
    ['a RegExp of another realm', vm.runInNewContext('/x/')],
    [
      'a Float64Array of another realm',
      vm.runInNewContext('new Float64Array(1)'),
    ],
    [
      'a SharedArrayBuffer of another realm',
      vm.runInNewContext('new SharedArrayBuffer(1)'),
    ],
  ] as const)('vars that are %s: a build error, by brand', (name, v) => {
    const shown = name.replace(/ of (no prototype|another realm)$/, '');
    buildErr(
      () => to({ x: 0 }, v as never),
      new RegExp(`^to: vars must be an object, got ${shown}$`)
    );
  });

  test('vars that are a revoked Proxy: a build error, not a TypeError', () => {
    const { proxy, revoke } = Proxy.revocable({ x: 1 }, {});
    revoke();
    buildErr(
      () => to({ x: 0 }, proxy),
      /^to: vars must be an object, got a revoked Proxy$/
    );
    buildErr(
      () => timeline({ defaults: proxy as never }),
      /^timeline: defaults must be a plain object, got a revoked Proxy$/
    );
  });

  test('an array index from the prototype is still a hole (Sol)', () => {
    const frames = [, 1];
    Object.setPrototypeOf(
      frames,
      Object.assign(Object.create(Array.prototype) as object, { 0: 0 })
    );
    expect(frames[0]).toBe(0);
    buildErr(
      () => to([], { x: frames as never }),
      /^to x: keyframe 0 is missing$/
    );
  });

  test('a hole in the keyframes option: a build error, as an undefined keyframe is (Fable)', () => {
    const message = /^to: keyframe 1 must be an object, got undefined$/;
    // prettier-ignore
    const holed = [{ x: 1 }, , { x: 2 }] as never;
    buildErr(() => to({ x: 0 }, { keyframes: holed }), message);
    buildErr(() => to([], { keyframes: holed }), message);
    buildErr(() => to([], { keyframes: holed, duration: () => 100 }), message);
    buildErr(
      () => to({ x: 0 }, { keyframes: [{ x: 1 }, undefined as never] }),
      message
    );
  });

  test('property and stagger options are read from their own keys (Sol)', () => {
    // Their prototype is Object.prototype or none, so an inherited option
    // can only come from Object.prototype: it is not read, as an own one is.
    const inherit = { duration: 100, each: 100 };
    for (const [key, value] of Object.entries(inherit)) {
      Object.defineProperty(Object.prototype, key, {
        value,
        configurable: true,
      });
    }
    try {
      // An inherited duration is not the property's own.
      expect(to({ x: 0 }, { x: { to: 1 } }).duration).toBe(500);
      // Nor an inherited each, the stagger's spacing; in the defaults too.
      const two = () => [{ x: 0 }, { x: 0 }];
      expect(to(two(), { x: 1, stagger: {} }).duration).toBe(500);
      expect(
        timeline({ defaults: { stagger: {} } }).to(two(), { x: 1 }).duration
      ).toBe(500);
    } finally {
      for (const key of Object.keys(inherit)) {
        Reflect.deleteProperty(Object.prototype, key);
      }
    }
  });

  test.each([
    ['an array', [5, 6], 'an array'],
    ['a Date', new Date(0), 'a Date'],
    ['a Map', new Map([['x', 1]]), 'a Map'],
    ['null', null, 'null'],
  ] as const)(
    'a keyframe that is %s: a build error (Fable)',
    (_, kf, shown) => {
      buildErr(
        () => to({ x: 0 }, { keyframes: [kf as never] }),
        new RegExp(`^to: keyframe 0 must be an object, got ${shown}$`)
      );
    }
  );

  test("a keyframe's undefined value: a build error, with targets or not (Fable)", () => {
    const message = /^to x: value is undefined in keyframe 1$/;
    const keyframes = [{ x: 1 }, { x: undefined as never }];
    buildErr(() => to({ x: 0 }, { keyframes }), message);
    buildErr(() => to([], { keyframes }), message);
  });

  test("timeline()'s options are an object, and its defaults a plain one (Fable)", () => {
    buildErr(
      () => timeline(new Date() as never),
      /^timeline: options must be an object, got a Date$/
    );
    // Defaults of another prototype are refused, not read around.
    buildErr(
      () => timeline({ defaults: Object.create({ duration: 100 }) as never }),
      /^timeline: defaults must be a plain object, got an object of another prototype$/
    );
    buildErr(
      () => timeline({ defaults: new Map() as never }),
      /^timeline: defaults must be a plain object, got a Map$/
    );
  });

  test('a non-enumerable own key is neither read nor checked (Fable)', () => {
    const hidden = <T extends object>(o: T, key: string, value: unknown): T =>
      Object.defineProperty(o, key, { value, enumerable: false });
    // A from value: not the start, and not a from value with no to value.
    const o = { x: 7, y: 0 };
    const p = createProgram();
    p.place(
      fromTo(o, hidden({}, 'x', 100), { x: 200, duration: 100, ...lin }),
      {
        at: 0,
      }
    );
    close(value(p, 0, o, 'x'), 7);
    expect(fromTo(o, hidden({}, 'y', 1), { x: 1 }).duration).toBe(500);
    // An option of the vars, a default and a keyframe's duration.
    expect(to(o, hidden({ x: 1 }, 'duration', 100)).duration).toBe(500);
    const nullDefault = timeline({ defaults: hidden({}, 'duration', null) });
    expect(nullDefault.to(o, { x: 1 }).duration).toBe(500);
    const shortDefault = timeline({ defaults: hidden({}, 'duration', 100) });
    expect(shortDefault.to(o, { x: 1 }).duration).toBe(500);
    expect(
      to(o, { keyframes: [hidden({ x: 1 }, 'duration', 100)] }).duration
    ).toBe(500);
  });

  test("an array in a property's to or from is refused once, with no targets too (Fable)", () => {
    // prettier-ignore
    const holed = [0, , 1] as never;
    for (const targets of [[], { x: 0 }]) {
      buildErr(
        () => to(targets, { x: { to: holed } }),
        /^to x: to: an array is not a value; /
      );
      buildErr(
        () => to(targets, { x: { from: [0, 1] as never, to: 1 } }),
        /^to x: from: an array is not a value; /
      );
    }
  });

  test('property options with neither to nor from are refused with any number of targets', () => {
    // main built both with no targets (500 ms and 0) and named target 0 with
    // one.
    for (const targets of [[], [{ x: 0 }], [{ x: 0 }, { x: 0 }]]) {
      buildErr(() => to(targets, { x: {} }), /^to x: give to, from or both$/);
      buildErr(() => set(targets, { x: {} }), /^set x: a set needs to$/);
      buildErr(
        () => set(targets, { x: { from: 1 } }),
        /^set x: a set needs to$/
      );
    }
  });

  test('a Promise is an object, read by its own keys; its constructor is never read (Sol, Fable)', () => {
    // Promise.prototype.then, the one brand check, reads constructor and
    // Symbol.species, so a promise is not told apart: it builds as an object.
    let reads = 0;
    const thrower = Object.assign(Promise.resolve(), { x: 1, duration: 100 });
    Object.defineProperty(thrower, 'constructor', {
      get() {
        reads++;
        throw new Error('constructor must not be read');
      },
    });
    expect(to({ x: 0 }, thrower as never).duration).toBe(100);
    expect(reads).toBe(0);
    // A subclass's species, and so its constructor, is never reached.
    let species = 0;
    class Sub extends Promise<void> {
      static override get [Symbol.species]() {
        species++;
        return Promise;
      }
    }
    const sub = Object.assign(Sub.resolve(), { x: 2 });
    const o = { x: 0 };
    const p = createProgram();
    p.place(to(o, sub as never), { at: 0 });
    p.write(500);
    expect(o.x).toBe(2);
    expect(species).toBe(0);
    // With no keys of its own it has nothing to animate.
    buildErr(
      () => to({ x: 0 }, Promise.resolve() as never),
      /^to: no properties to animate$/
    );
  });

  test.each(['property options', 'stagger options', 'defaults'] as const)(
    'enumerable symbols on %s are not read (Sol)',
    (kind) => {
      const tagged = <T extends object>(o: T): T =>
        Object.defineProperty(o, Symbol.toStringTag, {
          enumerable: true,
          get() {
            throw new Error('a symbol must not be read');
          },
        });
      const two = () => [{ x: 0 }, { x: 0 }];
      if (kind === 'property options')
        expect(to({ x: 0 }, { x: tagged({ to: 1 }) }).duration).toBe(500);
      if (kind === 'stagger options')
        expect(
          to(two(), { x: 1, stagger: tagged({ each: 100 }) }).duration
        ).toBe(600);
      if (kind === 'defaults')
        expect(
          timeline({ defaults: tagged({ duration: 100 }) }).to(two(), { x: 1 })
            .duration
        ).toBe(100);
    }
  );

  test('an option on Object.prototype is no default (Sol)', () => {
    Object.defineProperty(Object.prototype, 'duration', {
      value: 123,
      configurable: true,
    });
    try {
      expect(to({ x: 0 }, { x: 1 }).duration).toBe(500);
      expect(timeline().to({ x: 0 }, { x: 1 }).duration).toBe(500);
      expect(timeline({}).to({ x: 0 }, { x: 1 }).duration).toBe(500);
      expect(timeline({ defaults: {} }).to({ x: 0 }, { x: 1 }).duration).toBe(
        500
      );
      expect(
        timeline({ defaults: { delay: 0 } }).to({ x: 0 }, { x: 1 }).duration
      ).toBe(500);
    } finally {
      Reflect.deleteProperty(Object.prototype, 'duration');
    }
  });

  test("plain objects' prototype is exactly Object.prototype, of any realm, or none (Sol, Fable)", () => {
    const deep = <T extends object>(own: T): T =>
      Object.assign(
        Object.create(
          Object.assign(Object.create(null) as object, { duration: 100 })
        ) as T,
        own
      );
    buildErr(
      () => timeline({ defaults: deep({}) }),
      /^timeline: defaults must be a plain object, got an object of another prototype$/
    );
    // A prototype of none posing as Object.prototype, with Object as its
    // constructor, is not one either.
    const posing = Object.create(
      Object.create(null, { constructor: { value: Object } }) as object
    ) as never;
    buildErr(
      () => timeline({ defaults: posing }),
      /^timeline: defaults must be a plain object, got an object of another prototype$/
    );
    // Property options of a deeper chain are a literal of the wrong type.
    buildErr(
      () => to({ x: 0 }, { x: deep({ to: 1 }) as never }),
      /^to x: an object is not a value; /
    );
    // Stagger options too.
    buildErr(
      () => to([], { x: 1, stagger: deep({ each: 10 }) as never }),
      /^to: stagger must be a number, a function or stagger options, got an object$/
    );
    // Another realm's Object.prototype is one.
    const realm = (src: string) => vm.runInNewContext(src) as never;
    const two = () => [{ x: 0 }, { x: 0 }];
    expect(
      timeline({ defaults: realm('({ duration: 100 })') }).to(two(), { x: 1 })
        .duration
    ).toBe(100);
    expect(to(two(), { x: realm('({ to: 1, duration: 100 })') }).duration).toBe(
      100
    );
    expect(
      to(two(), { x: 1, stagger: realm('({ each: 100 })') }).duration
    ).toBe(600);
  });

  describe('a revoked Proxy anywhere in the vars: a build error, not a TypeError (Fable)', () => {
    const revoked = (target: object): never => {
      const { proxy, revoke } = Proxy.revocable(target, {});
      revoke();
      return proxy as never;
    };
    const o = () => ({ x: 0 });
    test.each([
      ['an object', () => revoked({})],
      ['a function', () => revoked(() => 0)],
      ['an array', () => revoked([])],
    ] as const)('of %s', (_, r) => {
      const cases: [() => unknown, RegExp][] = [
        [
          () => to(o(), r()),
          /^to: vars must be an object, got a revoked Proxy$/,
        ],
        [
          () => fromTo(o(), r(), { x: 1 }),
          /^fromTo: fromVars must be an object, got a revoked Proxy$/,
        ],
        [
          () => to(o(), { keyframes: [r()] }),
          /^to: keyframe 0 must be an object, got a revoked Proxy$/,
        ],
        [
          () => timeline(r()),
          /^timeline: options must be an object, got a revoked Proxy$/,
        ],
        [
          () => timeline({ defaults: r() }),
          /^timeline: defaults must be a plain object, got a revoked Proxy$/,
        ],
        [() => to(o(), { x: r() }), /^to x: a revoked Proxy is not a value; /],
        [
          () => to([], { x: 1, stagger: r() }),
          /^to: stagger must be a number, a function or stagger options, got a revoked Proxy$/,
        ],
        [
          () => timeline({ defaults: { stagger: r() } }),
          /^timeline defaults: stagger must be a number, a function or stagger options, got a revoked Proxy$/,
        ],
        [() => to(o(), { keyframes: r() }), /^to: keyframes must be an array$/],
        [
          () => to(o(), { x: 1, ease: r() }),
          /^to: unknown ease a revoked Proxy$/,
        ],
        [
          () => to(o(), { x: 1, duration: r() }),
          /^to: duration must be a finite number >= 0, got a revoked Proxy$/,
        ],
        [
          () => to(o(), { x: { to: r() } }),
          /^to x: a revoked Proxy is not a value; /,
        ],
        [
          () => to(o(), { x: { from: r(), to: 1 } }),
          /^to x: a revoked Proxy is not a value; /,
        ],
        [
          () => to(o(), { x: { to: 1, ease: r() } }),
          /^to x: unknown ease a revoked Proxy$/,
        ],
        [
          () => to(o(), { x: { from: 0, to: 1, map: r() } }),
          /^to x: map must be a function, got a revoked Proxy$/,
        ],
        [
          () => to(o(), { x: [0, r()] }),
          /^to x: a revoked Proxy is not a value; /,
        ],
        [
          () => to(o(), { keyframes: [{ x: r() }] }),
          /^to x in keyframe 0: a revoked Proxy is not a value; /,
        ],
        [
          () => fromTo(o(), { x: r() }, { x: 1 }),
          /^fromTo x: a revoked Proxy is not a value; /,
        ],
        [
          () => to(o(), { x: 1, stagger: { each: 1, grid: r() } }),
          /^stagger: grid must be \[rows, cols\] of whole numbers >= 1, got a revoked Proxy$/,
        ],
      ];
      for (const [f, message] of cases) buildErr(f, message);
    });
  });

  test("a stagger's grid index the prototype supplies is a hole (Fable)", () => {
    const grid = [, 2];
    Object.setPrototypeOf(
      grid,
      Object.assign(Object.create(Array.prototype) as object, { 0: 1 })
    );
    expect(grid[0]).toBe(1);
    buildErr(
      () => to([], { x: 1, stagger: { each: 10, grid: grid as never } }),
      /^stagger: grid must be \[rows, cols\] of whole numbers >= 1, got \[undefined, 2\]$/
    );
  });

  test.each([
    ['to', (r: never) => to(r, { x: 1 })],
    ['from', (r: never) => from(r, { x: 1 })],
    ['fromTo', (r: never) => fromTo(r, { x: 0 }, { x: 1 })],
    ['set', (r: never) => set(r, { x: 1 })],
    ['timeline to', (r: never) => timeline().to(r, { x: 1 })],
    ['timeline from', (r: never) => timeline().from(r, { x: 1 })],
    ['timeline fromTo', (r: never) => timeline().fromTo(r, { x: 0 }, { x: 1 })],
    ['timeline set', (r: never) => timeline().set(r, { x: 1 })],
  ] as const)(
    'targets that are a revoked Proxy: a build error from %s, not a TypeError',
    (name, f) => {
      const mode = name.replace('timeline ', '');
      for (const target of [[], {}, () => 0]) {
        const { proxy, revoke } = Proxy.revocable(target, {});
        revoke();
        buildErr(
          () => f(proxy as never),
          new RegExp(`^${mode}: targets is a revoked Proxy$`)
        );
      }
    }
  );

  test("an array of targets is read once: its length, then each index (Proxy's length grows)", () => {
    let lengthReads = 0;
    const targets = new Proxy([{ x: 0 }, { x: 0 }], {
      get(t, k, receiver) {
        if (k === 'length') return Math.min(2 + lengthReads++, 5);
        return Reflect.get(t, k, receiver) as unknown;
      },
    });
    const tween = to(targets, { x: 1, duration: 100, stagger: 100 });
    // Two targets, the length's first answer; a reread would take more.
    expect(tween.duration).toBe(200);
    expect(lengthReads).toBe(1);
  });

  test('an array of targets is read by its own indexes: each index asked as an own one, then read with a normal get, once each', () => {
    const a = { x: 0 };
    const b = { x: 0 };
    const c = { x: 0 };
    const reads: string[] = [];
    const targets = new Proxy([a, b, c], {
      get(t, k, receiver) {
        reads.push(`get ${String(k)}`);
        return Reflect.get(t, k, receiver) as unknown;
      },
      getOwnPropertyDescriptor(t, k) {
        reads.push(`own ${String(k)}`);
        return Reflect.getOwnPropertyDescriptor(t, k);
      },
    });
    const once = [
      'get length',
      'own 0',
      'get 0',
      'own 1',
      'get 1',
      'own 2',
      'get 2',
    ];
    expect(toTargetList(targets, 'to')).toEqual([a, b, c]);
    expect(reads).toEqual(once);
    // A tween reads them the same way, once.
    reads.length = 0;
    to(targets, { x: 1 });
    expect(reads).toEqual(once);
  });

  test("a Proxy array's get trap gives the targets: tempo writes the wrapper it returns, the same object as to(rows[0], …) targets", () => {
    // The shape of a reactive array whose get returns a stable wrapper of
    // each entry, the wrapper's set doing the write.
    const raw = { x: 0 };
    const sets: string[] = [];
    const wrapper = new Proxy(raw, {
      set(t, k, v, receiver) {
        sets.push(String(k));
        return Reflect.set(t, k, v, receiver);
      },
    });
    const rows = new Proxy([raw], {
      get(t, k, receiver) {
        return k === '0' ? wrapper : (Reflect.get(t, k, receiver) as unknown);
      },
    });
    expect(toTargetList(rows, 'to')).toEqual([wrapper]);
    expect(toTargetList(rows, 'to')[0]).toBe(wrapper);
    // to(rows, …) and to(rows[0], …) write the same object, so the later
    // tween captures its start from the earlier one's end.
    const tl = timeline({ defaults: { duration: 100, ease: 'linear' } })
      .to(rows, { x: 10 })
      .to(rows[0], { x: 20 });
    const p = createProgram();
    p.place(tl, { at: 0 });
    p.write(50);
    expect(raw.x).toBe(5);
    expect(sets).toEqual(['x']);
    p.write(150);
    expect(raw.x).toBe(15);
    expect(sets).toEqual(['x', 'x']);
  });

  test('a hole in a Proxy array of targets is still missing: its get trap not run for it, a missing target at bind', () => {
    const a = { x: 0 };
    const reads: string[] = [];
    // eslint-disable-next-line no-sparse-arrays
    const targets = new Proxy([a, , a], {
      get(t, k, receiver) {
        reads.push(String(k));
        return k === '1' ? { x: 0 } : (Reflect.get(t, k, receiver) as unknown);
      },
    });
    expect(toTargetList(targets, 'to')).toEqual([a, undefined, a]);
    expect(reads).toEqual(['length', '0', '2']);
    let error: unknown;
    try {
      createProgram().place(to(targets, { x: 1, duration: 100 }), { at: 0 });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(TempoError);
    expect((error as TempoError).code).toBe('bind');
    expect((error as TempoError).message).toMatch(/missing target$/);
  });

  test.each([
    ['get', 'target 1 could not be read'],
    ['getOwnPropertyDescriptor', 'target 1 could not be read'],
    ['length', "targets' length could not be read"],
  ] as const)(
    'a Proxy array of targets whose %s throws is a build error, the thrown error its cause, from to, timeline().to and fromTo',
    (trap, message) => {
      const thrown = new Error('trap broke');
      const handler: ProxyHandler<object[]> =
        trap === 'getOwnPropertyDescriptor'
          ? {
              getOwnPropertyDescriptor(t, k) {
                if (k === '1') throw thrown;
                return Reflect.getOwnPropertyDescriptor(t, k);
              },
            }
          : {
              get(t, k, receiver) {
                if (k === (trap === 'get' ? '1' : 'length')) throw thrown;
                return Reflect.get(t, k, receiver) as unknown;
              },
            };
      const targets = new Proxy([{ x: 0 }, { x: 0 }], handler);
      for (const [mode, f] of [
        ['to', () => to(targets, { x: 1 })],
        ['to', () => timeline().to(targets, { x: 1 })],
        ['fromTo', () => fromTo(targets, { x: 0 }, { x: 1 })],
      ] as const) {
        let error: unknown;
        try {
          f();
        } catch (e) {
          error = e;
        }
        expect(error).toBeInstanceOf(TempoError);
        expect((error as TempoError).code).toBe('build');
        expect((error as TempoError).message).toBe(`${mode}: ${message}`);
        expect((error as TempoError).cause).toBe(thrown);
      }
    }
  );

  test('an index only the prototype has is a hole: a missing target at bind, the inherited one never bound (§4.3)', () => {
    const a = { x: 0 };
    const c = { x: 0 };
    const p = { x: 0 };
    Object.defineProperty(Array.prototype, 1, {
      value: p,
      configurable: true,
      writable: true,
    });
    try {
      // eslint-disable-next-line no-sparse-arrays
      const targets = [a, , c];
      expect(toTargetList(targets, 'to')).toEqual([a, undefined, c]);
      let error: unknown;
      try {
        createProgram().place(to(targets, { x: 1, duration: 100 }), { at: 0 });
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(TempoError);
      expect((error as TempoError).code).toBe('bind');
      expect((error as TempoError).message).toMatch(/missing target$/);
      expect(p.x).toBe(0);
    } finally {
      Reflect.deleteProperty(Array.prototype, 1);
    }
  });

  test.each([
    ['a string', '2'],
    ['a fraction', 2.5],
    ['negative', -1],
    ['NaN', NaN],
    ['2 ** 53', 2 ** 53],
    ['an object whose valueOf gives 2', 'object'],
    ['undefined', undefined],
  ])('a Proxy of an array whose length is %s has no targets', (_, length) => {
    let valueOfCalls = 0;
    const answer: unknown =
      length === 'object'
        ? {
            valueOf: (): number => {
              valueOfCalls++;
              return 2;
            },
          }
        : length;
    const targets = new Proxy([{ x: 0 }, { x: 0 }], {
      get(t, k, receiver) {
        if (k === 'length') return answer;
        return Reflect.get(t, k, receiver) as unknown;
      },
    });
    expect(toTargetList(targets, 'to')).toEqual([]);
    expect(valueOfCalls).toBe(0);
  });

  test('a NodeList and an HTMLCollection of three elements are three targets', () => {
    const div = document.createElement('div');
    div.innerHTML = '<i></i><i></i><i></i>';
    const kids = [...div.children];
    expect(kids).toHaveLength(3);
    for (const list of [
      div.querySelectorAll('i'),
      div.childNodes,
      div.children,
    ]) {
      expect(toTargetList(list as never, 'to')).toEqual(kids);
      expect(
        to(list as never, { opacity: 0, duration: 100, stagger: 100 }).duration
      ).toBe(300);
    }
    // A Proxy of one is one too (instanceof reads its prototype): its length
    // once, then each index once, with a normal get.
    const reads: string[] = [];
    const list = new Proxy(div.querySelectorAll('i'), {
      get(t, k) {
        reads.push(String(k));
        return Reflect.get(t, k) as unknown;
      },
    });
    expect(toTargetList(list, 'to')).toEqual(kids);
    expect(reads).toEqual(['length', '0', '1', '2']);
  });

  describe("a NodeList or an HTMLCollection of another realm is its elements, told by the engine's brand check (Fable)", () => {
    // happy-dom shares its classes between windows, so a second Window's
    // lists pass instanceof and cannot show this; e2e/realm.spec.ts does,
    // with an iframe. Here a class with a private field stands in for the
    // platform: reading `#items` is a brand check, as a WebIDL getter's is,
    // which reads no property and refuses a Proxy without a trap running.
    // Its getter is reported native, as a browser's built-in one is.
    // tween.ts captures the getters when it is evaluated, so each test
    // imports a fresh copy of it with List set up as the global NodeList
    // first; nothing in tween.ts is there for the tests.
    interface Platform {
      tempo: typeof import('../src/tween.ts');
      List: { prototype: object };
      foreign: (items: unknown[]) => object;
      lookalike: (items: unknown[]) => object;
      brandChecks: () => number;
      /** From now on `f` prints as built in, as a page's override can. */
      reportNative: (f: unknown) => void;
    }
    const g = globalThis as { NodeList: unknown };
    async function withPlatform(fn: (p: Platform) => void): Promise<void> {
      class List {
        readonly #items: unknown[];
        constructor(items: unknown[]) {
          this.#items = items;
          items.forEach((x, i) => {
            Object.defineProperty(this, i, { value: x, enumerable: true });
          });
        }
        get length(): number {
          checks++;
          return this.#items.length;
        }
      }
      let checks = 0;
      const get = Object.getOwnPropertyDescriptor(
        List.prototype,
        'length'
      )!.get!;
      // The other realm's List.prototype: its own Object.prototype below
      // it, and a getter that tells the same brand.
      const otherProto = Object.create(
        vm.runInNewContext('Object.prototype') as object
      ) as object;
      Object.defineProperty(otherProto, 'length', { get });
      Object.defineProperty(otherProto, Symbol.toStringTag, {
        value: 'NodeList',
      });
      const saved = g.NodeList;
      const native = new Set<unknown>([get]);
      const original = Function.prototype.toString;
      const toString = vi
        .spyOn(Function.prototype, 'toString')
        .mockImplementation(function (this: () => void) {
          return native.has(this)
            ? 'function get length() { [native code] }'
            : original.call(this);
        });
      g.NodeList = List;
      try {
        vi.resetModules();
        const tempo = await import('../src/tween.ts');
        fn({
          tempo,
          List,
          foreign: (items) =>
            Object.setPrototypeOf(new List(items), otherProto) as object,
          // The same prototype, keys and length with no brand.
          lookalike: (items) => {
            const o = Object.create(otherProto) as object;
            items.forEach((x, i) => {
              Object.defineProperty(o, i, { value: x, enumerable: true });
            });
            return o;
          },
          brandChecks: () => checks,
          reportNative: (f) => native.add(f),
        });
      } finally {
        g.NodeList = saved;
        toString.mockRestore();
      }
    }

    /** A Proxy of `target` that logs its get, has and descriptor traps. */
    function logged<T extends object>(target: T, traps: string[]): T {
      return new Proxy(target, {
        get(t, k) {
          traps.push(`get ${String(k)}`);
          return Reflect.get(t, k) as unknown;
        },
        has(t, k) {
          traps.push(`has ${String(k)}`);
          return Reflect.has(t, k);
        },
        getOwnPropertyDescriptor(t, k) {
          traps.push(`getOwnPropertyDescriptor ${String(k)}`);
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
      });
    }

    test('a list of another realm is its elements, read once each', async () => {
      await withPlatform(({ tempo, foreign }) => {
        const a = document.createElement('i');
        const b = document.createElement('i');
        const list = foreign([a, b]);
        expect(
          list instanceof
            (globalThis as unknown as { NodeList: never }).NodeList
        ).toBe(false);
        expect(tempo.toTargetList(list as never, 'to')).toEqual([a, b]);
        expect(
          tempo.to(list as never, { opacity: 0, duration: 100, stagger: 100 })
            .duration
        ).toBe(200);
      });
    });

    test('a lookalike, a spoofed Symbol.toStringTag, a Proxy of a list and an array stay what they were', async () => {
      await withPlatform(({ tempo, foreign, lookalike }) => {
        const a = { x: 0 };
        const b = { x: 0 };
        const spoof = {
          [Symbol.toStringTag]: 'NodeList',
          length: 2,
          0: a,
          1: b,
        };
        const look = lookalike([a, b]);
        expect(Object.prototype.toString.call(look)).toBe('[object NodeList]');
        expect(tempo.toTargetList(spoof as never, 'to')).toEqual([spoof]);
        expect(tempo.toTargetList(look as never, 'to')).toEqual([look]);
        expect(tempo.toTargetList([a, b], 'to')).toEqual([a, b]);
        // A Proxy is not the platform object: one target, as before, and
        // asked only for its prototype (NodeList, HTMLCollection, element).
        const traps: string[] = [];
        const proxy = new Proxy(foreign([a, b]), {
          get(t, k) {
            traps.push(`get ${String(k)}`);
            return Reflect.get(t, k) as unknown;
          },
          getPrototypeOf(t) {
            traps.push('getPrototypeOf');
            return Reflect.getPrototypeOf(t);
          },
          has(t, k) {
            traps.push(`has ${String(k)}`);
            return Reflect.has(t, k);
          },
          getOwnPropertyDescriptor(t, k) {
            traps.push(`getOwnPropertyDescriptor ${String(k)}`);
            return Reflect.getOwnPropertyDescriptor(t, k);
          },
        });
        const got = tempo.toTargetList(proxy as never, 'to');
        const seen = [...traps];
        expect(got).toHaveLength(1);
        expect(got[0] === proxy).toBe(true);
        expect(seen).toEqual([
          'getPrototypeOf',
          'getPrototypeOf',
          'getPrototypeOf',
        ]);
      });
    });

    test('each object is brand-checked once: its brand is fixed when it is made', async () => {
      await withPlatform(({ tempo, foreign, brandChecks }) => {
        const list = foreign([{ x: 0 }]);
        const one = { x: 0 };
        tempo.toTargetList(list as never, 'to');
        tempo.toTargetList(one as never, 'to');
        // The getter's calls: the list's check and its length as it is
        // read, and the object's check, refused. A later build reads the
        // list's length alone.
        expect(brandChecks()).toBe(3);
        tempo.toTargetList(list as never, 'to');
        tempo.toTargetList(one as never, 'to');
        expect(brandChecks()).toBe(4);
      });
    });

    test('a NodeList global replaced after load, with a getter that prints as built in, is never asked or called: the getter captured at load is (Sol)', async () => {
      await withPlatform(({ tempo, foreign, reportNative }) => {
        const calls: string[] = [];
        class Shim {
          get length(): number {
            calls.push('shim length');
            return 2;
          }
        }
        reportNative(
          Object.getOwnPropertyDescriptor(Shim.prototype, 'length')!.get
        );
        g.NodeList = Shim;
        const a = { x: 0 };
        const b = { x: 0 };
        const traps: string[] = [];
        const proxy = logged({ 0: a, 1: b }, traps);
        const one = { x: 0 };
        const got = tempo.toTargetList(proxy as never, 'to');
        const seen = [...traps];
        expect(got).toHaveLength(1);
        expect(got[0] === proxy).toBe(true);
        expect(tempo.toTargetList(one as never, 'to')).toEqual([one]);
        // The captured getter still tells another realm's list.
        expect(tempo.toTargetList(foreign([a, b]) as never, 'to')).toEqual([
          a,
          b,
        ]);
        expect(calls).toEqual([]);
        expect(seen).toEqual([]);
      });
    });

    test("NodeList.prototype's length replaced after load by another interface's built-in getter (DOMTokenList's, Sol; HTMLSelectElement's, Opus) does not make that interface a list", async () => {
      await withPlatform(({ tempo, List, foreign, reportNative }) => {
        // Another branded interface, its getter built in too.
        class Tokens {
          readonly #tokens: string[];
          constructor(tokens: string[]) {
            this.#tokens = tokens;
            tokens.forEach((x, i) => {
              Object.defineProperty(this, i, { value: x, enumerable: true });
            });
          }
          get length(): number {
            return this.#tokens.length;
          }
        }
        const tokensLength = Object.getOwnPropertyDescriptor(
          Tokens.prototype,
          'length'
        )!.get!;
        reportNative(tokensLength);
        Object.defineProperty(List.prototype, 'length', {
          get: tokensLength,
          configurable: true,
        });
        const classList = new Tokens(['a', 'b']);
        expect(tempo.toTargetList(classList as never, 'to')).toEqual([
          classList,
        ]);
        const a = { x: 0 };
        expect(tempo.toTargetList(foreign([a]) as never, 'to')).toEqual([a]);
      });
    });

    test("WeakMap.prototype's get and set replaced after load are never given a target: the brand check's cache uses the methods taken at load (Sol, Opus)", async () => {
      await withPlatform(({ tempo }) => {
        const traps: string[] = [];
        const proxy = logged({ 0: { x: 0 }, 1: { x: 0 } }, traps);
        const { get, set } = WeakMap.prototype;
        const given: unknown[] = [];
        // Only the proxy is steered, so the rest of the page (the test
        // runner, happy-dom) keeps the real methods.
        WeakMap.prototype.get = function (
          this: WeakMap<object, unknown>,
          k: object
        ) {
          if (k !== proxy) return Reflect.apply(get, this, [k]) as unknown;
          given.push(k);
          void (k as { marker?: unknown }).marker;
          return true;
        };
        WeakMap.prototype.set = function (
          this: WeakMap<object, unknown>,
          k: object,
          v: unknown
        ) {
          if (k === proxy) given.push(k);
          return Reflect.apply(set, this, [k, v]) as WeakMap<object, unknown>;
        };
        try {
          const got = tempo.toTargetList(proxy as never, 'to');
          expect(got).toHaveLength(1);
          expect(got[0] === proxy).toBe(true);
        } finally {
          WeakMap.prototype.get = get;
          WeakMap.prototype.set = set;
        }
        expect(given).toEqual([]);
        expect(traps).toEqual([]);
      });
    });

    test("a getter written in JS, as happy-dom's is, is not called: it could read the target", () => {
      const traps: string[] = [];
      const target = new Proxy(
        { x: 0 },
        {
          get(t, k) {
            traps.push(`get ${String(k)}`);
            return Reflect.get(t, k) as unknown;
          },
          getPrototypeOf(t) {
            traps.push('getPrototypeOf');
            return Reflect.getPrototypeOf(t);
          },
        }
      );
      const got = toTargetList(target as never, 'to');
      const seen = [...traps];
      expect(got).toHaveLength(1);
      expect(got[0] === target).toBe(true);
      expect(seen).toEqual([
        'getPrototypeOf',
        'getPrototypeOf',
        'getPrototypeOf',
      ]);
    });
  });

  test('an Array subclass with its own iterator is read by index, not by its iterator', () => {
    const a = { x: 0 };
    const b = { x: 0 };
    const other = { x: 0 };
    class Targets extends Array<unknown> {
      override *[Symbol.iterator](): ArrayIterator<unknown> {
        yield other;
      }
    }
    const targets = Targets.from([a, b]);
    expect([...targets]).toEqual([other]);
    expect(toTargetList(targets, 'to')).toEqual([a, b]);
    const own = [a];
    Object.defineProperty(own, Symbol.iterator, {
      value: function* () {
        yield other;
      },
    });
    expect(toTargetList(own, 'to')).toEqual([a]);
  });

  describe('a getter that deletes a later key: never read from the prototype (Fable)', () => {
    const withProto = (key: string, value: unknown, f: () => void): void => {
      Object.defineProperty(Object.prototype, key, {
        value,
        configurable: true,
        writable: true,
      });
      try {
        f();
      } finally {
        Reflect.deleteProperty(Object.prototype, key);
      }
    };
    const deleting = <T extends object>(
      first: string,
      firstValue: unknown,
      later: string,
      laterValue: unknown
    ): T => {
      const o = {
        get [first]() {
          Reflect.deleteProperty(o, later);
          return firstValue;
        },
        [later]: laterValue,
      };
      return o as T;
    };

    test("in a property's options", () => {
      withProto('duration', 1000, () => {
        const x = deleting('to', 1, 'duration', 100);
        // duration was deleted: unset, the tween's 500, not 1000.
        expect(to({ x: 0 }, { x: x as never }).duration).toBe(500);
      });
    });

    test("in a stagger's options", () => {
      withProto('each', 300, () => {
        const stagger = deleting('iterations', 1, 'each', 100);
        // each was deleted: unset, no spacing, not 300 per target.
        expect(
          to([{ x: 0 }, { x: 0 }], { x: 1, stagger: stagger as never }).duration
        ).toBe(500);
        // So a from beside it has no each to need.
        const withFrom = deleting('from', 'start', 'each', 100);
        buildErr(
          () => to([{ x: 0 }, { x: 0 }], { x: 1, stagger: withFrom as never }),
          /^stagger: from needs each or amount$/
        );
      });
    });

    test("in a timeline's defaults", () => {
      withProto('duration', 1000, () => {
        const defaults = deleting('ease', 'linear', 'duration', 100);
        expect(
          timeline({ defaults: defaults as never }).to({ x: 0 }, { x: 1 })
            .duration
        ).toBe(500);
      });
    });

    test('in the vars: a property it deletes is undefined, a build error', () => {
      withProto('y', 5, () => {
        const vars = deleting('x', 1, 'y', 2);
        buildErr(
          () => to({ x: 0, y: 0 }, vars as never),
          /^to y: value is undefined$/
        );
      });
    });

    test('in an object keyframe: a property it deletes is undefined, a build error', () => {
      withProto('y', 5, () => {
        const kf = deleting('x', 1, 'y', 2);
        buildErr(
          () => to({ x: 0, y: 0 }, { keyframes: [kf as never] }),
          /^to y: value is undefined in keyframe 0$/
        );
      });
    });

    test("in an object keyframe: a from value's getter that deletes the keyframe's key changes nothing (Sol)", () => {
      // The keyframe is copied before the from values are read; reading
      // kf.x afterwards would reach the inherited getter.
      let inherited = 0;
      Object.defineProperty(Object.prototype, 'x', {
        configurable: true,
        get() {
          inherited++;
          return '+=5';
        },
      });
      try {
        const kf: Record<string, unknown> = { x: 1 };
        const fromVars = {
          get x() {
            Reflect.deleteProperty(kf, 'x');
            return 0;
          },
        };
        const a = { x: 0 };
        const tween = fromTo(a, fromVars, {
          keyframes: [kf as never],
          duration: 100,
          compose: 'add',
          ...lin,
        });
        expect(inherited).toBe(0);
        const p = createProgram();
        p.place(tween, { at: 0 });
        close(value(p, 50, a, 'x'), 0.5);
        expect(inherited).toBe(0);
      } finally {
        Reflect.deleteProperty(Object.prototype, 'x');
      }
    });

    test.each([2, 3])(
      'in an object keyframe: a getter that deletes a key on read %i leaves every target animated (Fable)',
      (on) => {
        // On the old code, x was read to check the keyframes, again to check
        // their segments, and once per target: y deleted on the second read
        // was a build error, on the third it was never animated.
        let reads = 0;
        const kf = {
          get x() {
            if (++reads === on) Reflect.deleteProperty(kf, 'y');
            return 1;
          },
          y: 2,
        };
        const a = { x: 0, y: 0 };
        const b = { x: 0, y: 0 };
        const tween = to([a, b], {
          keyframes: [kf as never],
          duration: 100,
          ...lin,
        });
        expect(reads).toBe(1);
        const p = createProgram();
        p.place(tween, { at: 0 });
        for (const t of [a, b]) {
          close(value(p, 50, t, 'x'), 0.5);
          close(value(p, 50, t, 'y'), 1);
        }
      }
    );
  });

  describe('read once into a copy (§4.3)', () => {
    const ENTRY_POINTS = [
      ['to', (t: never) => to(t, { x: 1 })],
      ['from', (t: never) => from(t, { x: 1 })],
      ['fromTo', (t: never) => fromTo(t, { x: 0 }, { x: 1 })],
      ['set', (t: never) => set(t, { x: 1 })],
      ['timeline to', (t: never) => timeline().to(t, { x: 1 })],
      ['timeline from', (t: never) => timeline().from(t, { x: 1 })],
      [
        'timeline fromTo',
        (t: never) => timeline().fromTo(t, { x: 0 }, { x: 1 }),
      ],
      ['timeline set', (t: never) => timeline().set(t, { x: 1 })],
    ] as const;
    const revoked = (target: object): object => {
      const { proxy, revoke } = Proxy.revocable(target, {});
      revoke();
      return proxy;
    };
    // An array whose length answers 2, then one more on each read, up to all
    // of its entries; each read logged.
    const growing = <T>(entries: T[], reads: string[]): T[] => {
      let lengthReads = 0;
      return new Proxy(entries, {
        get(t, k, receiver) {
          reads.push(`get ${String(k)}`);
          if (k === 'length') return Math.min(2 + lengthReads++, t.length);
          return Reflect.get(t, k, receiver) as unknown;
        },
        getOwnPropertyDescriptor(t, k) {
          reads.push(`own ${String(k)}`);
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
      });
    };

    test("the keyframes option: its length once, each keyframe once (a Proxy's length grows, Fable)", () => {
      const reads: string[] = [];
      const keyframes = growing(
        [1, 2, 3, 4, 5, 6].map((x) => ({ x, duration: 100 })),
        reads
      );
      const a = { x: 0 };
      const b = { x: 0 };
      const tween = to([a, b], { keyframes, ...lin });
      // Two keyframes, the length's first answer; a reread took six.
      expect(reads).toEqual(['get length', 'own 0', 'own 1']);
      expect(tween.duration).toBe(200);
      const p = createProgram();
      p.place(tween, { at: 0 });
      for (const t of [a, b]) close(value(p, 150, t, 'x'), 1.5);
    });

    test("array keyframes: their length once, each value once (a Proxy's length grows, Fable)", () => {
      const reads: string[] = [];
      const x = growing([0, 10, 20, 30, 40, 50], reads);
      const a = { x: 0 };
      const b = { x: 0 };
      const tween = to([a, b], { x: x as never, duration: 100, ...lin });
      // Two values, 0 to 10; a reread took more.
      expect(reads).toEqual(['get length', 'own 0', 'own 1']);
      const p = createProgram();
      p.place(tween, { at: 0 });
      for (const t of [a, b]) close(value(p, 50, t, 'x'), 5);
    });

    test.each([
      ['without keyframes', 2, false],
      ['without keyframes', 3, false],
      ['with keyframes', 2, true],
      ['with keyframes', 3, true],
    ] as const)(
      'from values %s, a getter that deletes a later from key on read %i: read once, y starts at 5 on every target (Fable)',
      (_, on, withKeyframes) => {
        // On the old code a from value was read twice per property without
        // keyframes, and once to check the keyframes and once per target
        // with them: y deleted on the second read started at the captured
        // 0 for every target, or for the target being read. Without
        // keyframes there was no third read, so that row shows only the
        // read count (2 on the old code), not a dropped start.
        let reads = 0;
        const fromVars: Record<string, unknown> = {
          get x() {
            if (++reads === on) Reflect.deleteProperty(fromVars, 'y');
            return 0;
          },
          y: 5,
        };
        const a = { x: 0, y: 0 };
        const b = { x: 0, y: 0 };
        const timing = { duration: 100, ...lin };
        const tween = withKeyframes
          ? fromTo([a, b], fromVars, {
              keyframes: [{ x: 1, y: 10 }],
              ...timing,
            })
          : fromTo([a, b], fromVars, { x: 1, y: 10, ...timing });
        expect(reads).toBe(1);
        const p = createProgram();
        p.place(tween, { at: 0 });
        for (const t of [a, b]) {
          close(value(p, 50, t, 'x'), 0.5);
          close(value(p, 50, t, 'y'), 7.5);
        }
      }
    );

    test.each(ENTRY_POINTS)(
      'a revoked Proxy inside the targets: a build error from %s, not a TypeError at place (Fable)',
      (name, f) => {
        const mode = name.replace('timeline ', '');
        for (const target of [{}, () => 0, []]) {
          buildErr(
            () => f([{ x: 0 }, revoked(target)] as never),
            new RegExp(`^${mode}: target 1 is a revoked Proxy$`)
          );
        }
      }
    );

    test('a revoked Proxy a NodeList Proxy gives as an entry: a build error', () => {
      const div = document.createElement('div');
      div.innerHTML = '<i></i><i></i>';
      const list = new Proxy(div.querySelectorAll('i'), {
        get(t, k) {
          return k === '1' ? revoked({}) : (Reflect.get(t, k) as unknown);
        },
      });
      buildErr(
        () => to(list, { opacity: 0 }),
        /^to: target 1 is a revoked Proxy$/
      );
    });

    test.each(ENTRY_POINTS)(
      "targets whose getPrototypeOf trap throws: tempo's build error from %s, \"targets' prototype could not be read\", the trap's error its cause (Fable)",
      (name, f) => {
        const mode = name.replace('timeline ', '');
        const trapError = new Error('trap');
        const targets = new Proxy(
          {},
          {
            getPrototypeOf() {
              throw trapError;
            },
          }
        );
        let error: unknown;
        try {
          f(targets as never);
        } catch (e) {
          error = e;
        }
        expect(error).toBeInstanceOf(TempoError);
        expect((error as TempoError).code).toBe('build');
        expect((error as TempoError).message).toBe(
          `${mode}: targets' prototype could not be read`
        );
        expect((error as TempoError).cause).toBe(trapError);
      }
    );

    test.each(ENTRY_POINTS)(
      "a target whose getPrototypeOf trap throws: tempo's build error from %s naming its index, the trap's error its cause, not the trap's error at place (Fable)",
      (name, f) => {
        const mode = name.replace('timeline ', '');
        const trapError = new Error('trap');
        const trap = new Proxy(
          { x: 0 },
          {
            getPrototypeOf() {
              throw trapError;
            },
          }
        );
        // The Proxy itself, and an object that inherits from it: bind asks
        // both whether they are an element.
        for (const target of [trap, Object.create(trap) as object]) {
          let error: unknown;
          try {
            f([{ x: 0 }, target] as never);
          } catch (e) {
            error = e;
          }
          expect(error).toBeInstanceOf(TempoError);
          expect((error as TempoError).code).toBe('build');
          expect((error as TempoError).message).toBe(
            `${mode}: target 1's prototype could not be read`
          );
          expect((error as TempoError).cause).toBe(trapError);
        }
      }
    );

    test('a target a NodeList Proxy gives whose prototype cannot be read: a build error', () => {
      const div = document.createElement('div');
      div.innerHTML = '<i></i><i></i>';
      const trapError = new Error('trap');
      const bad = new Proxy(
        {},
        {
          getPrototypeOf() {
            throw trapError;
          },
        }
      );
      const list = new Proxy(div.querySelectorAll('i'), {
        get(t, k) {
          return k === '0' ? bad : (Reflect.get(t, k) as unknown);
        },
      });
      buildErr(
        () => to(list, { opacity: 0 }),
        /^to: target 0's prototype could not be read$/
      );
    });

    // A target { x: 0 } whose getPrototypeOf trap counts its calls and
    // throws from call `throwFrom` on.
    const countedTarget = (
      throwFrom = Infinity,
      base: object = { x: 0 }
    ): { target: object; calls: () => number; trapError: Error } => {
      let calls = 0;
      const trapError = new Error('trap');
      const target = new Proxy(base, {
        getPrototypeOf(t) {
          calls++;
          if (calls >= throwFrom) throw trapError;
          return Reflect.getPrototypeOf(t);
        },
      });
      return { target, calls: () => calls, trapError };
    };

    test("a target's prototype is read once across build, bind and place: bind uses the build's answer (Sol)", () => {
      // main read it six times at place; the first fix once more at build.
      const { target, calls } = countedTarget();
      const anim = to([target], { x: 1, stagger: 10, ease: 'linear' });
      expect(calls()).toBe(1);
      const p = createProgram();
      p.place(anim, { at: 0 });
      p.write(250);
      expect(calls()).toBe(1);
      expect((target as { x: number }).x).toBeCloseTo(0.5, 9);
    });

    test.each(ENTRY_POINTS)(
      'a target whose getPrototypeOf trap throws from its second call builds and places from %s (Sol)',
      (_, f) => {
        // The first fix passed the build's read, then place threw the
        // trap's error bare.
        const { target, calls } = countedTarget(2);
        const anim = f([target] as never);
        createProgram().place(anim, { at: 0 });
        expect(calls()).toBe(1);
      }
    );

    test.each(ENTRY_POINTS)(
      "one target, not in an array, whose trap throws at the element check: tempo's build error from %s (Sol)",
      (name, f) => {
        // The two collection checks read it, then the element check: the
        // first fix asked only targets among a list, so place threw.
        const mode = name.replace('timeline ', '');
        const { target, trapError } = countedTarget(3);
        let error: unknown;
        try {
          f(target as never);
        } catch (e) {
          error = e;
        }
        expect(error).toBeInstanceOf(TempoError);
        expect((error as TempoError).code).toBe('build');
        expect((error as TempoError).message).toBe(
          `${mode}: target 0's prototype could not be read`
        );
        expect((error as TempoError).cause).toBe(trapError);
      }
    );

    test("an iterable given alone is one target, asked as one: tempo's build error, and read three times in all when it answers (Sol)", () => {
      const iterable = () => ({
        x: 0,
        *[Symbol.iterator]() {
          yield { x: 0 };
        },
      });
      const bad = countedTarget(3, iterable());
      buildErr(
        () => to(bad.target as never, { x: 1 }),
        /^to: target 0's prototype could not be read$/
      );
      // NodeList, HTMLCollection, element: then bind and place read none.
      const good = countedTarget(Infinity, iterable());
      const p = createProgram();
      p.place(to(good.target as never, { x: 1, ease: 'linear' }), { at: 0 });
      p.write(250);
      expect(good.calls()).toBe(3);
      expect((good.target as { x: number }).x).toBeCloseTo(0.5, 9);
    });

    test('each build asks its targets afresh, once each: a later build reads the prototype again (Sol)', () => {
      // e1d0927 kept the first build's answer for good: the second build
      // read nothing, and the trap's error below never surfaced.
      const { target, calls, trapError } = countedTarget(3);
      const p = createProgram();
      p.place(to([target, target], { x: 1, ease: 'linear' }), { at: 0 });
      p.write(250);
      expect(calls()).toBe(1);
      p.place(to([target], { x: 1, ease: 'linear' }), { at: 0 });
      expect(calls()).toBe(2);
      let error: unknown;
      try {
        to([target], { x: 1 });
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(TempoError);
      expect((error as TempoError).message).toBe(
        "to: target 0's prototype could not be read"
      );
      expect((error as TempoError).cause).toBe(trapError);
    });

    test("a build after the prototype changed back classifies by the prototype now: an element's opacity is CSS again (Sol)", () => {
      // e1d0927 kept the answer from when the div had Object.prototype, so
      // the fresh tween wrote the JS property and left CSS opacity at 0.
      const div = document.createElement('div');
      document.body.append(div);
      div.style.opacity = '0';
      const proto = Object.getPrototypeOf(div) as object;
      Object.setPrototypeOf(div, Object.prototype);
      (div as unknown as { opacity: number }).opacity = 0;
      const asObject = createProgram();
      asObject.place(to(div, { opacity: 1, duration: 100, ease: 'linear' }), {
        at: 0,
      });
      asObject.write(50);
      expect((div as unknown as { opacity: number }).opacity).toBe(0.5);
      Object.setPrototypeOf(div, proto);
      const asElement = createProgram();
      asElement.place(to(div, { opacity: 1, duration: 100, ease: 'linear' }), {
        at: 0,
      });
      asElement.write(50);
      expect(div.style.opacity).toBe('0.5');
      expect((div as unknown as { opacity: number }).opacity).toBe(0.5);
      div.remove();
    });

    // A div in the page whose CSS opacity a program has written to 0.25,
    // from an inline 0 (the baseline a detached write puts back).
    const placedDiv = (): {
      div: HTMLDivElement;
      p: ReturnType<typeof createProgram>;
    } => {
      const div = document.createElement('div');
      document.body.append(div);
      div.style.opacity = '0';
      const p = createProgram();
      p.place(to(div, { opacity: 1, duration: 100, ease: 'linear' }), {
        at: 0,
      });
      p.write(25);
      expect(div.style.opacity).toBe('0.25');
      return { div, p };
    };

    test.each([
      [
        'a build that fails at a later target',
        (div: object) => {
          const bad = new Proxy(
            {},
            {
              getPrototypeOf() {
                throw new Error('trap');
              },
            }
          );
          buildErr(
            () => to([div, bad], { x: 1 }),
            /^to: target 1's prototype could not be read$/
          );
        },
      ],
      [
        'a build that succeeds and is never placed',
        (div: object) => void to(div, { x: 1 }),
      ],
    ])(
      "%s, after the div was given Object.prototype, changes nothing for an earlier program: it puts the div's baseline back once detached (Sol, Opus)",
      (_, build) => {
        // cef8289 kept that build's answer, a plain object, for the div, so
        // the earlier program wrote style.opacity 0.5 to the detached div.
        const { div, p } = placedDiv();
        const proto = Object.getPrototypeOf(div) as object;
        Object.setPrototypeOf(div, Object.prototype);
        build(div);
        Object.setPrototypeOf(div, proto);
        div.remove();
        p.write(50);
        expect(div.style.opacity).toBe('0');
      }
    );

    test("a later build that finds a Proxy an element changes nothing for an earlier program's object writes, which never read isConnected (Sol)", () => {
      // cef8289: the later build's answer made the earlier program read
      // the Proxy's isConnected, whose getter throws, at its write.
      let proto: object | null = Object.prototype;
      const base = { x: 0 };
      const target = new Proxy(base, {
        getPrototypeOf: () => proto,
        get(t, k) {
          if (k === 'isConnected') throw new Error('isConnected was read');
          return Reflect.get(t, k) as unknown;
        },
      });
      const p = createProgram();
      p.place(to([target], { x: 1, duration: 100, ease: 'linear' }), {
        at: 0,
      });
      proto = HTMLElement.prototype;
      to([target], { opacity: 1 });
      proto = Object.prototype;
      p.write(50);
      expect(base.x).toBe(0.5);
    });

    test("a build under another Element constructor changes nothing for an earlier program once the original is restored: a detached div's baseline is put back (Sol)", () => {
      // cef8289 kept that build's answer (not an instance of the other
      // Element, as under an iframe's), so the earlier CSS tween wrote 0.5
      // to the detached div.
      const { div, p } = placedDiv();
      const g = globalThis as { Element: typeof Element };
      const original = g.Element;
      g.Element = class OtherElement {} as unknown as typeof Element;
      try {
        to(div, { x: 1 });
      } finally {
        g.Element = original;
      }
      div.remove();
      p.write(50);
      expect(div.style.opacity).toBe('0');
    });

    test('two builds that answer otherwise for one object, binding one property in one period: a bind error', () => {
      // cef8289 and main bound the second build, which found an element,
      // to the first one's object channel, so it wrote the JS property and
      // never CSS opacity.
      const div = document.createElement('div');
      document.body.append(div);
      div.style.opacity = '0';
      const asObject = div as unknown as { opacity: number };
      const proto = Object.getPrototypeOf(div) as object;
      Object.setPrototypeOf(div, Object.prototype);
      asObject.opacity = 0;
      const p = createProgram();
      p.place(to(div, { opacity: 1, duration: 100, ease: 'linear' }), {
        at: 0,
      });
      Object.setPrototypeOf(div, proto);
      expect(() =>
        p.place(to(div, { opacity: 1, duration: 100 }), { at: 0 })
      ).toThrow(
        /^<div> opacity: an earlier build placed in this period gave the target as a plain object, this one as an element$/
      );
      p.write(50);
      expect(asObject.opacity).toBe(0.5);
      expect(div.style.opacity).toBe('0');
      div.remove();
    });

    test('the global Element is read once per build, an accessor too (Sol)', () => {
      // 46a0102 read it twice: typeof Element, then Element.
      const desc = Object.getOwnPropertyDescriptor(globalThis, 'Element')!;
      const original = (globalThis as { Element: typeof Element }).Element;
      let reads = 0;
      Object.defineProperty(globalThis, 'Element', {
        configurable: true,
        get: () => {
          reads++;
          return original;
        },
      });
      try {
        to([document.createElement('div'), { x: 0 }], { x: 1 });
      } finally {
        Object.defineProperty(globalThis, 'Element', desc);
      }
      expect(reads).toBe(1);
    });

    test("a build placed in a period where the target has another build's answer is refused, though it binds another property: a JS x tween's write goes on (Sol)", () => {
      // 46a0102 bound the CSS opacity beside the object channel x, so the
      // program called the div an element (onElement's .some) and put x
      // back to 0 once the div was detached, before the CSS tween started.
      const div = document.createElement('div');
      document.body.append(div);
      div.style.opacity = '0';
      const asObject = div as unknown as { x: number };
      asObject.x = 0;
      const g = globalThis as { Element: typeof Element };
      const original = g.Element;
      g.Element = class OtherElement {} as unknown as typeof Element;
      let jsX: Animation;
      try {
        jsX = to(div, { x: 1, duration: 100, ease: 'linear' });
      } finally {
        g.Element = original;
      }
      const p = createProgram();
      p.place(jsX, { at: 0 });
      expect(() =>
        p.place(to(div, { opacity: 1, duration: 100 }), { at: 75 })
      ).toThrow(
        /^<div> opacity: an earlier build placed in this period gave the target as a plain object, this one as an element$/
      );
      div.remove();
      p.write(50);
      expect(asObject.x).toBe(0.5);
      expect(div.style.opacity).toBe('0');
    });

    test('a place() from a function value during a bind, giving the target the other answer, is refused; the outer build binds, and the other is refused after it (Sol)', () => {
      // c60189a let the inner place() through and bound both answers. A
      // placement can no longer come between an outer build's checks and
      // its commit.
      const div = document.createElement('div');
      document.body.append(div);
      div.style.opacity = '0';
      div.style.width = '0px';
      const asObject = div as unknown as { x: number };
      asObject.x = 0;
      const g = globalThis as { Element: typeof Element };
      const original = g.Element;
      g.Element = class OtherElement {} as unknown as typeof Element;
      let jsX: Animation;
      try {
        jsX = to(div, { x: 1, duration: 100, ease: 'linear' });
      } finally {
        g.Element = original;
      }
      const p = createProgram();
      let error: unknown;
      const outer = to(div, {
        opacity: 1,
        width: () => {
          try {
            p.place(jsX, { at: 0 });
          } catch (e) {
            error = e;
          }
          return '100px';
        },
        duration: 100,
        ease: 'linear',
      });
      p.place(outer, { at: 0 });
      expect(error).toMatchObject({
        code: 'state',
        message: expect.stringMatching(
          /^place: not allowed while place\(\) is binding an animation;/
        ),
      });
      expect(p.core.entries).toHaveLength(1);
      expect(() => p.place(jsX, { at: 0 })).toThrow(
        /^object x: an earlier build placed in this period gave the target as an element, this one as a plain object$/
      );
      expect(p.core.entries).toHaveLength(1);
      p.write(50);
      expect(div.style.opacity).toBe('0.5');
      expect(div.style.width).toBe('50px');
      expect(asObject.x).toBe(0);
      div.remove();
    });

    test("an object build of a property an element build bound as transform channels is refused: the object's property is left as it was (Opus)", () => {
      // 46a0102 bound an object channel scale beside scaleX and scaleY, so
      // once the div was detached the writer put the object property's
      // baseline back ('untouched' became 1). The baseline is a number, so
      // both builds bind there and the test reaches the detached write
      // (with 'untouched' as the baseline, 46a0102 refused the second
      // build's numeric end instead).
      const div = document.createElement('div');
      document.body.append(div);
      const asObject = div as unknown as { scale: unknown };
      asObject.scale = 1;
      const p = createProgram();
      p.place(to(div, { scale: 2, duration: 100, ease: 'linear' }), {
        at: 0,
      });
      const proto = Object.getPrototypeOf(div) as object;
      Object.setPrototypeOf(div, Object.prototype);
      const second = to(div, { scale: 1, duration: 100 });
      Object.setPrototypeOf(div, proto);
      let error: unknown;
      try {
        p.place(second, { at: 0 });
      } catch (e) {
        error = e;
      }
      p.write(25);
      asObject.scale = 'untouched';
      div.remove();
      p.write(50);
      expect(asObject.scale).toBe('untouched');
      expect(error).toBeInstanceOf(TempoError);
      expect((error as TempoError).message).toMatch(
        /^object scale: an earlier build placed in this period gave the target as an element, this one as a plain object$/
      );
    });

    test('a JS transform property, then a CSS rotateX on the same target: refused for the differing answers, not as a transform track and rotateX (Sol)', () => {
      // 46a0102: "<div> rotateX: a transform track and rotateX on one
      // target", though they address different declarations.
      const div = document.createElement('div');
      document.body.append(div);
      const asObject = div as unknown as { transform: number };
      const proto = Object.getPrototypeOf(div) as object;
      Object.setPrototypeOf(div, Object.prototype);
      asObject.transform = 0;
      const jsTransform = to(div, { transform: 1, duration: 100 });
      Object.setPrototypeOf(div, proto);
      const p = createProgram();
      p.place(jsTransform, { at: 0 });
      expect(() =>
        p.place(to(div, { rotateX: 45, duration: 100 }), { at: 0 })
      ).toThrow(
        /^<div> rotateX: an earlier build placed in this period gave the target as a plain object, this one as an element$/
      );
      div.remove();
    });

    test('a snapshot put back keeps the record of a JS write on a detached div: restore() puts x back to 0 (Sol)', () => {
      // 46a0102 skipped the whole div once its CSS opacity was skipped, so
      // it put x = 0.25 back on the page but kept only the CSS record, and
      // restore() left x at 0.25.
      const div = document.createElement('div');
      document.body.append(div);
      div.style.opacity = '0';
      const asObject = div as unknown as { x: number };
      asObject.x = 0;
      const p = createProgram();
      p.place(to(div, { opacity: 1, duration: 100, ease: 'linear' }), {
        at: 0,
      });
      p.reset({ at: 200 });
      const g = globalThis as { Element: typeof Element };
      const original = g.Element;
      g.Element = class OtherElement {} as unknown as typeof Element;
      let jsX: Animation;
      try {
        jsX = to(div, { x: 1, duration: 100, ease: 'linear' });
      } finally {
        g.Element = original;
      }
      p.place(jsX, { at: 200 });
      p.write(225);
      expect(asObject.x).toBe(0.25);
      const snap = p.core.snapshot();
      p.write(50);
      expect(div.style.opacity).toBe('0.5');
      expect(asObject.x).toBe(0);
      div.remove();
      p.core.putBack(snap);
      p.core.dropSnapshot();
      expect(asObject.x).toBe(0.25);
      expect(div.style.opacity).toBe('0.5');
      p.restore();
      expect(asObject.x).toBe(0);
      expect(div.style.opacity).toBe('0');
    });

    test("a player's frame window puts back a JS write on a div whose CSS declaration it skips, detached: the next frame writes x (Sol)", () => {
      // 46a0102 skipped the whole div at the window's put-back, so it kept
      // the record of the command's x = 5, and the next frame, taking x as
      // written, left it at 0.
      const div = document.createElement('div');
      document.body.append(div);
      div.style.opacity = '0';
      const asObject = div as unknown as { x: number };
      asObject.x = 0;
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      player.play(to(div, { opacity: 1, duration: 100, ease: 'linear' }));
      const g = globalThis as { Element: typeof Element };
      const original = g.Element;
      g.Element = class OtherElement {} as unknown as typeof Element;
      let jsSet: Animation;
      try {
        jsSet = set(div, { x: 5 });
      } finally {
        g.Element = original;
      }
      clock.advance(50);
      let ran = false;
      clock.frame(() => {
        if (ran) return;
        ran = true;
        expect(div.style.opacity).toBe('0.5');
        div.remove();
        player.reset();
        player.play(jsSet);
        // The painted frame, but the detached div's opacity, which stays.
        expect(asObject.x).toBe(0);
        expect(div.style.opacity).toBe('0');
      });
      clock.tick();
      clock.advance(100);
      clock.tick();
      expect(asObject.x).toBe(5);
      expect(div.style.opacity).toBe('0');
      player.dispose();
    });

    test('an object given an element prototype that is not an element is described as an object, not a TypeError from its tag name (Opus)', () => {
      // main and cef8289 threw "Cannot read properties of undefined
      // (reading 'toLowerCase')" from describeTarget at place.
      const fake = Object.create(HTMLDivElement.prototype) as object;
      expect(describeTarget(fake, true)).toBe('object');
      let error: unknown;
      try {
        createProgram().place(to(fake, { opacity: 1 }), { at: 0 });
      } catch (e) {
        error = e;
      }
      expect(String(error)).not.toMatch(/toLowerCase/);
    });

    // An object keyframe { x: 1 } whose every read is logged.
    const tracedKeyframe = (reads: string[]): Record<string, unknown> =>
      new Proxy({ x: 1 } as Record<string, unknown>, {
        ownKeys(t) {
          reads.push('keys');
          return Reflect.ownKeys(t);
        },
        getOwnPropertyDescriptor(t, k) {
          reads.push(`own ${String(k)}`);
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
        get(t, k, receiver) {
          reads.push(`get ${String(k)}`);
          return Reflect.get(t, k, receiver) as unknown;
        },
        has(t, k) {
          reads.push(`has ${String(k)}`);
          return Reflect.has(t, k);
        },
      });
    // Object.keys (which asks x's descriptor for its enumerability), then
    // x's value from its descriptor, read once: the get trap never runs.
    const COPY = ['keys', 'own x', 'own x'];

    test("an object keyframe is read only when it is copied: a property's checks read the copy (Fable)", () => {
      // planProperty asks whether a keyframe sets y (map, morph); given the
      // raw keyframes it read each again.
      const reads: string[] = [];
      const kf = tracedKeyframe(reads);
      const a = { x: 0, y: 0 };
      const b = { x: 0, y: 0 };
      to([a, b], { keyframes: [kf as never], y: 1, duration: 100, ...lin });
      expect(reads).toEqual(COPY);
    });

    test("an object keyframe is read only when it is copied: the from values' check reads the copy (Fable)", () => {
      // fromTo asks whether a keyframe animates a from value's key; on the
      // raw keyframes it read each again.
      const reads: string[] = [];
      const kf = tracedKeyframe(reads);
      const a = { x: 0 };
      const b = { x: 0 };
      fromTo(
        [a, b],
        { x: 0 },
        { keyframes: [kf as never], duration: 100, ...lin }
      );
      expect(reads).toEqual(COPY);
    });

    test("a keyframe's ease and duration are read once (Fable)", () => {
      const reads = { ease: 0, duration: 0 };
      const kf = {
        get ease() {
          reads.ease++;
          return 'linear';
        },
        get duration() {
          reads.duration++;
          return 100;
        },
        x: 1,
      };
      const a = { x: 0 };
      const b = { x: 0 };
      // A function duration lays the keyframes out once per target.
      to([a, b], {
        keyframes: [kf as never, { x: 2, duration: 100 }],
        duration: () => 200,
      });
      expect(reads).toEqual({ ease: 1, duration: 1 });
    });

    test.each([
      ['a string', '3'],
      ['a fraction', 2.5],
      ['an object whose valueOf gives 3', 'object'],
    ])(
      'a Proxy of a NodeList whose length is %s has no targets, with no valueOf call (Fable)',
      (_, length) => {
        let valueOfCalls = 0;
        const answer: unknown =
          length === 'object'
            ? {
                valueOf: (): number => {
                  valueOfCalls++;
                  return 3;
                },
              }
            : length;
        const div = document.createElement('div');
        div.innerHTML = '<i></i><i></i><i></i>';
        const list = new Proxy(div.querySelectorAll('i'), {
          get(t, k) {
            return k === 'length' ? answer : (Reflect.get(t, k) as unknown);
          },
        });
        expect(toTargetList(list, 'to')).toEqual([]);
        expect(valueOfCalls).toBe(0);
      }
    );

    test('a keyframe is checked and copied before the next is read: an index getter that revokes keyframe 0 builds (Sol)', () => {
      // Every keyframe object-checked before any was copied read the revoked
      // keyframe 0 afterwards, a raw TypeError.
      const { proxy, revoke } = Proxy.revocable({ x: 10 }, {});
      const keyframes: unknown[] = [proxy];
      Object.defineProperty(keyframes, 1, {
        enumerable: true,
        get() {
          revoke();
          return { x: 20 };
        },
      });
      const a = { x: 0 };
      const tween = to(a, {
        keyframes: keyframes as never,
        duration: 200,
        ...lin,
      });
      const p = createProgram();
      p.place(tween, { at: 0 });
      close(value(p, 50, a, 'x'), 5);
      close(value(p, 150, a, 'x'), 15);
    });

    test.each([
      [
        'a bad ease in keyframe 0, keyframe 1 not an object',
        [{ x: 1, ease: 'nope' }, 7],
        /^to keyframe: unknown ease "nope"$/,
      ],
      [
        'an undefined value in keyframe 0, keyframe 1 null',
        [{ x: undefined }, null],
        /^to x: value is undefined in keyframe 0$/,
      ],
      [
        'a bad duration in keyframe 0, keyframe 1 a hole',
        // eslint-disable-next-line no-sparse-arrays
        [{ x: 1, duration: -1 }, , { x: 2 }],
        /^to: keyframe duration must be a finite number >= 0, got -1$/,
      ],
      [
        'a tween option in keyframe 0, keyframe 1 a Date',
        [{ x: 1, stagger: 5 }, new Date(0)],
        /^to: a keyframe's stagger is a tween option; give it on the tween$/,
      ],
    ])(
      "the first error is the first keyframe's: %s (Fable)",
      (_, keyframes, message) => {
        buildErr(
          () => to({ x: 0 }, { keyframes: keyframes as never }),
          message
        );
      }
    );

    test.each([
      ["the keyframes option's", 'keyframes'],
      ["array keyframes'", 'array'],
    ] as const)(
      "%s length is read once and must be a safe integer >= 0: '3', 2.5 and 2^53 are none",
      (_, which) => {
        for (const length of ['3', 2.5, 2 ** 53]) {
          const entries =
            which === 'keyframes' ? [{ x: 1 }, { x: 2 }, { x: 3 }] : [1, 2, 3];
          const proxied = new Proxy(entries, {
            get(t, k, receiver) {
              return k === 'length'
                ? length
                : (Reflect.get(t, k, receiver) as unknown);
            },
          });
          // As no keyframes: a.length read as given took three keyframes
          // ('3', 2.5) or failed at the hole after them (2^53).
          if (which === 'keyframes') {
            buildErr(
              () =>
                to({ x: 0 }, { keyframes: proxied as never, duration: 300 }),
              /^to: keyframes is empty$/
            );
          } else {
            buildErr(
              () => to({ x: 0 }, { x: proxied as never, duration: 300 }),
              /^to x: keyframes need at least two values$/
            );
          }
        }
      }
    );

    test('relative array keyframes are read once: whether a middle value starts from a known value reads the copy (Fable)', () => {
      const reads: string[] = [];
      const x = new Proxy(['+=1', '+=2', '+=3', '+=4'], {
        get(t, k, receiver) {
          reads.push(`get ${String(k)}`);
          return Reflect.get(t, k, receiver) as unknown;
        },
        getOwnPropertyDescriptor(t, k) {
          reads.push(`own ${String(k)}`);
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
        has(t, k) {
          reads.push(`has ${String(k)}`);
          return Reflect.has(t, k);
        },
      });
      const a = { x: 0 };
      const b = { x: 0 };
      const tween = to([a, b], { x: x as never, duration: 300, ...lin });
      expect(reads).toEqual(['get length', 'own 0', 'own 1', 'own 2', 'own 3']);
      const p = createProgram();
      p.place(tween, { at: 0 });
      for (const t of [a, b]) close(value(p, 300, t, 'x'), 10);
    });

    describe('from keys are checked before any from value is read (Sol, Fable)', () => {
      const throwing = (key: string, also: object = {}): object =>
        Object.defineProperty({ ...also }, key, {
          enumerable: true,
          get() {
            throw new Error('getter');
          },
        });

      test('a from key with no to value: refused by its key, its getter not run', () => {
        buildErr(
          () => fromTo({ x: 0 }, throwing('y') as never, { x: 1 }),
          /^fromTo: property y has a from value but no to value$/
        );
        // With no property at all.
        buildErr(
          () => fromTo({ x: 0 }, throwing('x') as never, { duration: 100 }),
          /^fromTo: property x has a from value but no to value$/
        );
      });

      test('with object keyframes, a from key nothing animates: refused by its key, its getter not run', () => {
        buildErr(
          () =>
            fromTo({ x: 0, y: 0 }, throwing('y') as never, {
              keyframes: [{ x: 1 }],
            }),
          /^fromTo: from has y, which no keyframe animates$/
        );
        buildErr(
          () =>
            fromTo({ x: 0, y: 0, z: 0 }, throwing('z') as never, {
              keyframes: [{ x: 1 }],
              y: 1,
            }),
          /^fromTo: from has z, which no property or keyframe animates$/
        );
      });

      test('a refused from key never runs its getter, with and without keyframes', () => {
        for (const toVars of [{ x: 1 }, { keyframes: [{ x: 1 }] }]) {
          let calls = 0;
          const fromVars = {
            x: 0,
            get z() {
              calls++;
              return 0;
            },
          };
          expect(() => fromTo({ x: 0 }, fromVars, toVars)).toThrow(TempoError);
          expect(calls).toBe(0);
        }
      });

      test('from keys are checked before any from value is read: an unmatched key is refused before a getter that would delete it runs', () => {
        const fromVars: Record<string, unknown> = {
          get x() {
            Reflect.deleteProperty(fromVars, 'y');
            return 0;
          },
          y: 5,
        };
        buildErr(
          () => fromTo({ x: 0, y: 0 }, fromVars, { x: 1 }),
          /^fromTo: property y has a from value but no to value$/
        );
      });

      test('a matched from getter beside a refused key runs 0 times', () => {
        // Opus: the refusal comes from the keys, before any value is read.
        let calls = 0;
        const fromVars = {
          get x() {
            calls++;
            return 0;
          },
          z: 0,
        };
        buildErr(
          () => fromTo({ x: 0 }, fromVars, { x: 1 }),
          /^fromTo: property z has a from value but no to value$/
        );
        expect(calls).toBe(0);
      });

      test('a keyframe getter that deletes a from key is seen: the keys are read after the keyframes', () => {
        // Opus: main read the from keys after resolving the keyframes.
        const f: Record<string, unknown> = { x: 0, z: 0 };
        expect(() =>
          fromTo({ x: 0 }, f, {
            keyframes: [
              { x: 1 },
              {
                get x() {
                  delete f.z;
                  return 2;
                },
              },
            ],
          })
        ).not.toThrow();
      });

      test('from values are read when first needed, in the order the properties are planned (Sol)', () => {
        // From keys x, y; the properties animate y, x; reading y first deletes
        // x, so x starts from its capture, not the given 3.
        const fromVars: Record<string, unknown> = {
          x: 3,
          get y() {
            delete fromVars.x;
            return 0;
          },
        };
        const o = { x: 7, y: 0 };
        const a = fromTo(o, fromVars, {
          y: 10,
          x: 10,
          duration: 100,
          ease: 'linear',
        });
        const p = createProgram();
        p.place(a, { at: 0 });
        p.sample(0);
        expect(o.x).toBe(7);
        expect(o.y).toBe(0);
      });

      test("a matched from value is read after the property's own checks: a bad compose first", () => {
        buildErr(
          () =>
            fromTo({ x: 0 }, throwing('x') as never, {
              x: { to: 1, compose: 'bogus' } as never,
            }),
          /^fromTo x: unknown compose "bogus"$/
        );
      });
    });
  });
});

test('a function value in the middle of array keyframes is resolved once per target (§4.3)', () => {
  let calls = 0;
  const o = { x: 0 };
  const p = createProgram();
  p.place(
    to(o, {
      x: [0, () => 100 * ++calls, 300],
      duration: 200,
      ease: 'linear',
    }),
    { at: 0 }
  );
  expect(calls).toBe(1);
  p.write(99.999);
  expect(o.x).toBeCloseTo(99.999, 6);
  p.write(100);
  expect(o.x).toBe(100);
  p.write(150);
  expect(o.x).toBe(200);
});

test('a function value is called per entry when a target is listed twice (§4.3)', () => {
  const calls: number[] = [];
  const fn = (_t: object, i: number) => (calls.push(i), 100 + i * 100);
  for (const vars of [{ x: fn }, { x: [0, fn] as never }]) {
    calls.length = 0;
    const o = { x: 0 };
    const p = createProgram();
    p.place(
      to([o, o], { ...vars, duration: 100, stagger: 200, ease: 'linear' }),
      { at: 0 }
    );
    expect(calls).toEqual([0, 1]);
    p.write(400);
    expect(o.x).toBe(200);
  }
  // A function from value in fromTo, too.
  calls.length = 0;
  const o = { x: 0 };
  const p = createProgram();
  p.place(
    fromTo(
      [o, o],
      { x: fn },
      { x: 500, duration: 100, stagger: 200, ease: 'linear' }
    ),
    { at: 0 }
  );
  expect(calls).toEqual([0, 1]);
  p.write(200);
  expect(o.x).toBe(200);
});

describe('a relative value in the middle of array keyframes (§4.3)', () => {
  const run = (x: unknown[], from = 0) => {
    const o = { x: from };
    const p = createProgram();
    p.place(to(o, { x: x as never, duration: 200, ease: 'linear' }), {
      at: 0,
    });
    return (T: number) => {
      p.write(T);
      return o.x;
    };
  };

  test("'+=' adds to the previous keyframe and the next segment starts there", () => {
    const at = run([0, '+=100', 300]);
    expect(at(0)).toBe(0);
    expect(at(50)).toBe(50);
    expect(at(99.999)).toBeCloseTo(99.999, 6);
    expect(at(100)).toBe(100);
    expect(at(100.001)).toBeCloseTo(100.002, 6);
    expect(at(150)).toBe(200);
    expect(at(200)).toBe(300);
  });

  test("'-=' in the middle comes back from where it went", () => {
    const at = run([0, '-=50', 0]);
    expect(at(50)).toBe(-25);
    expect(at(100)).toBe(-50);
    expect(at(150)).toBe(-25);
    expect(at(200)).toBe(0);
  });

  test('relative keyframes chain as object keyframes do', () => {
    const at = run([0, '+=50', '+=50']);
    expect(at(50)).toBe(25);
    expect(at(100)).toBe(50);
    expect(at(150)).toBe(75);
    expect(at(200)).toBe(100);
    const obj = { x: 0 };
    const p = createProgram();
    p.place(
      to(obj, {
        keyframes: [{ x: 0 }, { x: '+=50' }, { x: '+=50' }],
        duration: 300,
        ease: 'linear',
      }),
      { at: 0 }
    );
    p.write(200);
    expect(obj.x).toBe(50);
    p.write(300);
    expect(obj.x).toBe(100);
  });

  test('a function in the middle that returns a relative value', () => {
    let calls = 0;
    const at = run([
      0,
      () => {
        calls++;
        return '+=100';
      },
      300,
    ]);
    expect(calls).toBe(1);
    expect(at(99.999)).toBeCloseTo(99.999, 6);
    expect(at(100)).toBe(100);
    expect(at(150)).toBe(200);
    expect(at(200)).toBe(300);
  });

  test('relative keyframes after an authored value are authored inside wrappers and cuts', () => {
    const lin200 = (o: object, x: unknown[], d = 200) =>
      to(o, { x: x as never, duration: d, ease: 'linear' });
    const play = (mk: (o: { x: number }) => Animation, ts: number[]) => {
      const o = { x: 5 };
      const p = createProgram();
      p.place(mk(o), { at: 0 });
      return ts.map((T) => (p.write(T), Math.round(o.x * 1000) / 1000));
    };
    for (const x of [
      [0, 50, 100],
      [0, '+=50', '+=50'],
    ]) {
      expect(
        play((o) => timeline().add(reverse(lin200(o, x)), 40), [0, 39, 40])
      ).toEqual([100, 100, 100]);
      expect(
        play((o) => seq(hold(100), at(-150, lin200(o, x))), [0, 99, 100])
      ).toEqual([75, 75, 75]);
    }
    for (const x of [
      [0, 50, 120, 0],
      [0, '+=50', '+=70', 0],
    ]) {
      expect(
        play(
          (o) => repeat(reverse(lin200(o, x, 300)), { iterations: 2 }),
          [50, 100, 101]
        )
      ).toEqual([60, 120, 119.3]);
    }
  });

  test("fill: 'both' and 'backwards' take relative keyframes after an authored value", () => {
    for (const fill of ['both', 'backwards'] as const) {
      const o = { x: 5 };
      const p = createProgram();
      p.place(
        to(o, {
          x: [0, '+=50', '+=50'],
          duration: 200,
          delay: 100,
          ease: 'linear',
          fill,
        }),
        { at: 0 }
      );
      p.write(0);
      expect(o.x).toBe(0);
      p.write(250);
      expect(o.x).toBe(75);
    }
    // A chain from a relative first value is captured all the way.
    expect(() =>
      to({ x: 0 }, { x: ['+=10', '+=50', '+=50'], fill: 'both' })
    ).toThrow(/needs an authored start/);
    // A function is known at bind.
    const o = { x: 5 };
    const p = createProgram();
    p.place(
      to(o, {
        x: [0, () => '+=50', '+=50'],
        duration: 200,
        delay: 100,
        ease: 'linear',
        fill: 'both',
      }),
      { at: 0 }
    );
    p.write(250);
    expect(o.x).toBe(75);
    const chain = to(o, {
      x: [() => '+=10', '+=50', '+=50'],
      fill: 'both',
    });
    expect(() => p.place(chain, { at: 500 })).toThrow(
      /needs an authored start/
    );
  });

  test('a relative first keyframe captures from the stack below it (§5.4.2)', () => {
    // The next segment, not started yet, fills backwards above it.
    const at = run(['+=10', 50, 100], 5);
    expect(at(0)).toBe(60);
    expect(at(50)).toBe(55);
    expect(at(100)).toBe(50);
    expect(at(200)).toBe(100);
  });
});

test('a function value is resolved once per target in a bind, even when its animation appears twice (§4.3)', () => {
  let calls = 0;
  const o = { x: 0 };
  const a = to(o, { x: () => 10 * ++calls, duration: 100, ease: 'linear' });
  const p = createProgram();
  p.place(seq(a, a), { at: 0 });
  expect(calls).toBe(1);
  p.write(100);
  expect(o.x).toBe(10);
  p.write(200);
  expect(o.x).toBe(10);
});

test('an object keyframe takes one value per property, in its type as at build (§4.3, round 8)', () => {
  const o = { x: 0 };
  expect(() =>
    // @ts-expect-error: array keyframes go on the property, not in an object keyframe
    to(o, { keyframes: [{ x: [1, 2] }] })
  ).toThrow(
    'to x in keyframe 0: an array is not a value; give a string, number, boolean or function'
  );
  expect(() =>
    // @ts-expect-error: property options do not go in an object keyframe
    to(o, { keyframes: [{ x: { to: 5 } }] })
  ).toThrow(
    'to x in keyframe 0: an object is not a value; give a string, number, boolean or function'
  );
  // What it takes: values, functions of the target, a duration and an ease.
  const a = to(o, {
    keyframes: [
      { x: 10, duration: 100, ease: 'inQuad' },
      { x: () => '+=5', ease: (p: number) => p },
    ],
    duration: 200,
  });
  createProgram().place(a, { at: 0 });
});

describe('options objects: keys checked before any value is read, each value from its own descriptor (§4.3, #1)', () => {
  const two = () => [{ x: 0 }, { x: 0 }];
  const throwing = (what: string) => () => {
    throw new Error(`${what} getter ran`);
  };
  // A Proxy over `o` whose descriptor trap deletes `key` as it gives its
  // `at`-th answer (the second by default: Object.keys asks first, the copy
  // second). Under `inheritedThrows`, reading `key` after that check finds
  // a getter on Object.prototype that throws.
  const dropping = <T extends object>(o: T, key: string, at = 2): T => {
    let asked = 0;
    return new Proxy(o, {
      getOwnPropertyDescriptor: (t, k) => {
        const desc = Reflect.getOwnPropertyDescriptor(t, k);
        if (k === key && ++asked === at) Reflect.deleteProperty(t, k);
        return desc;
      },
    });
  };
  const inheritedThrows = (key: string, f: () => void): void => {
    Object.defineProperty(Object.prototype, key, {
      get: throwing(`inherited ${key}`),
      configurable: true,
    });
    try {
      f();
    } finally {
      Reflect.deleteProperty(Object.prototype, key);
    }
  };

  test("a timeline's default stagger is the copy it checked: a later change to the caller's object changes nothing (Opus)", () => {
    const s = { each: 10 };
    const tl = timeline({ defaults: { stagger: s } });
    s.each = 50;
    expect(tl.to([{ x: 0 }, { x: 0 }], { x: 1, duration: 100 }).duration).toBe(
      110
    );
  });

  test("nor does a change inside the caller's grid array: the copy holds the pair checked (#1)", () => {
    // [1, 2] spaces two targets by 10; read again, a column of 0 gave NaN.
    const grid: [number, number] = [1, 2];
    const tl = timeline({ defaults: { stagger: { each: 10, grid } } });
    grid[1] = 0;
    expect(tl.to([{ x: 0 }, { x: 0 }], { x: 1, duration: 100 }).duration).toBe(
      110
    );
  });

  describe('property options', () => {
    test('a getter on an unknown key never runs, nor one on a known key before it', () => {
      // The whole key list is checked before any value is read: `to`'s
      // getter, listed first, does not run before `eas` is refused (Sol).
      const po = {};
      Object.defineProperty(po, 'to', {
        get: throwing('to'),
        enumerable: true,
      });
      Object.defineProperty(po, 'eas', {
        get: throwing('eas'),
        enumerable: true,
      });
      buildErr(
        () => to({ x: 0 }, { x: po as never }),
        /^to x: unknown option "eas"; it takes /
      );
      buildErr(
        () => to([], { x: po as never }),
        /^to x: unknown option "eas"; it takes /
      );
    });

    test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read', () => {
      inheritedThrows('duration', () => {
        const po = dropping({ to: 1, duration: 300 }, 'duration');
        expect(to({ x: 0 }, { x: po as never }).duration).toBe(300);
      });
    });

    test('a known getter runs once', () => {
      let reads = 0;
      const po = {
        get to() {
          reads++;
          return 1;
        },
      };
      to({ x: 0 }, { x: po as never });
      expect(reads).toBe(1);
    });

    test('each getter runs once, for two targets and for a set with from (#1)', () => {
      const reads: string[] = [];
      const po = () => {
        const o = {};
        for (const [k, v] of [
          ['from', 0],
          ['to', 1],
        ] as const) {
          Object.defineProperty(o, k, {
            get: () => (reads.push(k), v),
            enumerable: true,
          });
        }
        return o;
      };
      to(two(), { x: po() as never, duration: 100 });
      expect(reads).toEqual(['from', 'to']);
      reads.length = 0;
      set(two(), { x: po() as never });
      expect(reads).toEqual(['from', 'to']);
    });

    test('a Proxy whose prototype reads as an array and then as a plain object is classified once: a value of the wrong type, not property options read uncopied (#1)', () => {
      const shifting = (o: object) => {
        let asks = 0;
        return new Proxy(o, {
          getPrototypeOf: () =>
            ++asks === 1 ? Array.prototype : Object.prototype,
        });
      };
      // Read once as not property options, it is a value, refused for each
      // target; a second classification read its to and from with [[Get]],
      // bogus and compose unchecked (main, 066abbe), where a plain object
      // gives 'to x: unknown option "bogus"'.
      for (const o of [
        { to: 5, bogus: 1 },
        { to: 5, compose: 'nope' },
      ]) {
        buildErr(
          () => to({ x: 0 }, { x: shifting(o) as never }),
          /^to x: an object is not a value; /
        );
      }
      buildErr(
        () => to({ x: 0 }, { x: { to: 5, bogus: 1 } as never }),
        /^to x: unknown option "bogus"; it takes /
      );
    });

    test('a Proxy whose prototype reads as a plain object and then as an array is read as property options: the first answer decides (#1)', () => {
      let asks = 0;
      const po = new Proxy(
        { to: 5, bogus: 1 },
        {
          getPrototypeOf: () =>
            ++asks === 1 ? Object.prototype : Array.prototype,
        }
      );
      buildErr(
        () => to({ x: 0 }, { x: po as never }),
        /^to x: unknown option "bogus"; it takes /
      );
    });

    test("array keyframes the from value's getter revokes after the value is classified: a build error, not a TypeError (#1, Sol)", () => {
      // The keyframes are read after the from value's getter ran, as on
      // 066abbe; round 1 (a0cd42f) read the revoked Proxy's length and threw
      // a native TypeError.
      const { proxy, revoke } = Proxy.revocable([0, 1], {});
      const fromVars = {};
      Object.defineProperty(fromVars, 'x', {
        get: () => (revoke(), 0),
        enumerable: true,
      });
      buildErr(
        () => fromTo({ x: 0 }, fromVars, { x: proxy as never }),
        /^fromTo x: a revoked Proxy is not a value; /
      );
    });
  });

  describe('stagger options', () => {
    const unknown = () =>
      Object.defineProperty({ each: 10 }, 'form', {
        get: throwing('form'),
        enumerable: true,
      });

    test('a getter on an unknown key never runs', () => {
      for (const targets of [two(), [], { x: 0 }]) {
        buildErr(
          () => to(targets, { x: 1, stagger: unknown() as never }),
          /^stagger: unknown option "form"; it takes /
        );
      }
      buildErr(
        () => timeline({ defaults: { stagger: unknown() as never } }),
        /^timeline defaults: stagger: unknown option "form"; it takes /
      );
    });

    test('a Proxy whose prototype reads as an array and then as a plain object is classified once: refused as not stagger options, not let through uncopied (Sol)', () => {
      const shifting = () => {
        let asks = 0;
        return new Proxy(
          { each: 10, form: 'end' },
          {
            getPrototypeOf: () =>
              ++asks === 1 ? Array.prototype : Object.prototype,
          }
        );
      };
      // Read once as an array, it is refused as not stagger options; a
      // second prototype read let the original object, form and all, past
      // the copy (95b98d8).
      for (const targets of [two(), [], { x: 0 }]) {
        expect(() =>
          to(targets, { x: 1, stagger: shifting() as never })
        ).toThrow(/stagger must be a number, a function or stagger options/);
      }
      expect(() =>
        timeline({ defaults: { stagger: shifting() as never } })
      ).toThrow(
        /timeline defaults: stagger must be a number, a function or stagger options/
      );
    });

    test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read', () => {
      inheritedThrows('each', () => {
        expect(
          to(two(), {
            x: 1,
            duration: 100,
            stagger: dropping({ each: 50 }, 'each') as never,
          }).duration
        ).toBe(150);
        expect(
          timeline({
            defaults: { stagger: dropping({ each: 50 }, 'each') as never },
          }).to(two(), { x: 1, duration: 100 }).duration
        ).toBe(150);
      });
    });

    test('a known getter runs once', () => {
      let reads = 0;
      const so = {
        get each() {
          reads++;
          return 50;
        },
      };
      expect(to(two(), { x: 1, duration: 100, stagger: so }).duration).toBe(
        150
      );
      expect(reads).toBe(1);
      reads = 0;
      expect(
        timeline({ defaults: { stagger: so } }).to(two(), {
          x: 1,
          duration: 100,
        }).duration
      ).toBe(150);
      expect(reads).toBe(1);
    });

    // Four targets on a [2, 2] grid, each 10 from the start: the last is
    // one diagonal away.
    const four = () => [{ x: 0 }, { x: 0 }, { x: 0 }, { x: 0 }];
    const square = 100 + 10 * Math.SQRT2;

    test('a grid Proxy reporting a huge length is refused by its length, no entry read (Sol)', () => {
      const reads: PropertyKey[] = [];
      const huge = new Proxy([2, 2], {
        get: (t, k, r) =>
          k === 'length' ? 2 ** 32 : (Reflect.get(t, k, r) as unknown),
        getOwnPropertyDescriptor: (t, k) => {
          reads.push(k);
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
      });
      buildErr(
        () => to(two(), { x: 1, stagger: { each: 10, grid: huge as never } }),
        /^stagger: grid must be \[rows, cols\] of whole numbers >= 1, got an array of length 4294967296$/
      );
      expect(reads.filter((k) => k !== 'length')).toEqual([]);
    });

    test('a grid array of length 8 is shown entry by entry, one of 9 by its length with no entry read (Opus, Sol)', () => {
      const tracked = (n: number) => {
        const reads: PropertyKey[] = [];
        const g = new Proxy(
          Array.from({ length: n }, (_, i) => i + 1),
          {
            getOwnPropertyDescriptor: (t, k) => {
              reads.push(k);
              return Reflect.getOwnPropertyDescriptor(t, k);
            },
          }
        );
        return { g, reads };
      };
      const eight = tracked(8);
      buildErr(
        () =>
          to(two(), { x: 1, stagger: { each: 10, grid: eight.g as never } }),
        /got \[1, 2, 3, 4, 5, 6, 7, 8\]$/
      );
      expect(eight.reads.filter((k) => k !== 'length')).toHaveLength(8);
      const nine = tracked(9);
      buildErr(
        () => to(two(), { x: 1, stagger: { each: 10, grid: nine.g as never } }),
        /got an array of length 9$/
      );
      expect(nine.reads.filter((k) => k !== 'length')).toEqual([]);
    });

    test('a grid whose column answers 2, 2, then 0 is laid out from the entries checked, never NaN (Sol)', () => {
      // A column of 0 makes i % 0 NaN: read again by layout, Sol's Proxy
      // passed both checks and gave NaN offsets.
      const column = (reads: 'get' | 'every') => {
        let asked = 0;
        const next = () => [2, 2][asked++] ?? 0;
        return new Proxy([2, 2], {
          get: (t, k, r) =>
            k === '1' ? next() : (Reflect.get(t, k, r) as unknown),
          getOwnPropertyDescriptor: (t, k) => {
            const d = Reflect.getOwnPropertyDescriptor(t, k);
            return reads === 'every' && k === '1' && d
              ? { ...d, value: next() }
              : d;
          },
        }) as unknown as [number, number];
      };
      for (const reads of ['get', 'every'] as const) {
        const stagger = () => ({ each: 10, grid: column(reads) });
        expect(
          to(four(), { x: 1, duration: 100, stagger: stagger() }).duration
        ).toBeCloseTo(square, 12);
        expect(
          timeline({ defaults: { stagger: stagger() } }).to(four(), {
            x: 1,
            duration: 100,
          }).duration
        ).toBeCloseTo(square, 12);
      }
    });

    test("a grid's length and each entry are read once, in a default stagger too", () => {
      const reads = { length: 0, 0: 0, 1: 0 };
      const counted = () => {
        reads.length = reads[0] = reads[1] = 0;
        const grid = new Proxy([2, 2], {
          get: (t, k, r) => {
            if (k === 'length') reads.length++;
            return Reflect.get(t, k, r) as unknown;
          },
        });
        for (const j of [0, 1] as const) {
          Object.defineProperty(grid, j, {
            get: () => (reads[j]++, 2),
            enumerable: true,
            configurable: true,
          });
        }
        return grid as unknown as [number, number];
      };
      expect(
        to(four(), {
          x: 1,
          duration: 100,
          stagger: { each: 10, grid: counted() },
        }).duration
      ).toBeCloseTo(square, 12);
      expect(reads).toEqual({ length: 1, 0: 1, 1: 1 });
      // The timeline checks its default stagger once; its two tweens, one
      // after the other, read the pair it kept.
      const tl = timeline({
        defaults: { stagger: { each: 10, grid: counted() } },
      });
      const both = tl
        .to(four(), { x: 1, duration: 100 })
        .to(four(), { x: 1, duration: 100 });
      expect(both.duration).toBeCloseTo(2 * square, 12);
      expect(reads).toEqual({ length: 1, 0: 1, 1: 1 });
    });
  });

  describe("a tween's vars", () => {
    test('a Proxy that deletes stagger as its descriptor is asked has no inherited getter read (Sol)', () => {
      // stagger's first ask is the option's read.
      inheritedThrows('stagger', () => {
        const vars = dropping(
          { x: 1, duration: 100, stagger: { each: 50 } },
          'stagger',
          1
        );
        expect(to(two(), vars).duration).toBe(150);
      });
    });

    test('so do the other options and the properties', () => {
      // An option's first ask is its read; a property's is Object.keys, its
      // second its read.
      inheritedThrows('duration', () => {
        const vars = dropping({ x: 1, duration: 300 }, 'duration', 1);
        expect(to({ x: 0 }, vars).duration).toBe(300);
      });
      inheritedThrows('x', () => {
        const a = { x: 0 };
        const p = createProgram();
        p.place(to(a, dropping({ x: 20, duration: 100, ...lin }, 'x')), {
          at: 0,
        });
        close(value(p, 50, a, 'x'), 10);
      });
    });
  });

  describe("timeline()'s options", () => {
    test('a getter on an unknown key never runs', () => {
      const o = Object.defineProperty({}, 'default', {
        get: throwing('default'),
        enumerable: true,
      });
      buildErr(
        () => timeline(o as never),
        /^timeline: unknown option "default"; it takes defaults$/
      );
    });

    test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read', () => {
      inheritedThrows('defaults', () => {
        const o = dropping({ defaults: { duration: 300 } }, 'defaults');
        expect(timeline(o).to({ x: 0 }, { x: 1 }).duration).toBe(300);
      });
    });

    test('a known getter runs once', () => {
      let reads = 0;
      const o = {
        get defaults() {
          reads++;
          return { duration: 300 };
        },
      };
      expect(timeline(o).to({ x: 0 }, { x: 1 }).duration).toBe(300);
      expect(reads).toBe(1);
    });
  });

  describe("fromTo's from values", () => {
    // Without keyframes and with: the from value is read where the property
    // is planned, or where the keyframes' segments are checked.
    const toVars = [
      { x: 100, duration: 100, ...lin },
      { keyframes: [{ x: 100 }], duration: 100, ...lin },
    ];

    test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read', () => {
      // Object.keys asks for x's descriptor first, the from value second.
      inheritedThrows('x', () => {
        for (const vars of toVars) {
          const a = { x: 0 };
          const tween = fromTo(a, dropping({ x: 20 }, 'x'), vars);
          const p = createProgram();
          p.place(tween, { at: 0 });
          close(value(p, 0, a, 'x'), 20);
          close(value(p, 50, a, 'x'), 60);
        }
      });
    });

    test('a known getter runs once, for every target', () => {
      for (const vars of toVars) {
        let reads = 0;
        const fromVars = {
          get x() {
            reads++;
            return 20;
          },
        };
        const a = { x: 0 };
        const b = { x: 0 };
        const tween = fromTo([a, b], fromVars, vars);
        expect(reads).toBe(1);
        const p = createProgram();
        p.place(tween, { at: 0 });
        for (const t of [a, b]) close(value(p, 0, t, 'x'), 20);
        expect(reads).toBe(1);
      }
    });
  });

  test("the vars' descriptor is asked before readOnce's cache set is looked up, and a getter called after, as before the shared helper (Sol)", () => {
    // The descriptor trap installs a Map.prototype.set that throws for x;
    // the cache's set is looked up after the descriptor is asked, so the
    // build throws, as it did before the helper.
    const { set } = Map.prototype;
    let asks = 0;
    const vars = new Proxy(
      { x: 1, duration: 100 },
      {
        getOwnPropertyDescriptor(t, k) {
          if (k === 'x' && ++asks === 2) {
            Map.prototype.set = function (
              this: Map<unknown, unknown>,
              key: unknown,
              v: unknown
            ) {
              if (key === 'x') throw new Error('set looked up after');
              return Reflect.apply(set, this, [key, v]) as Map<
                unknown,
                unknown
              >;
            };
          }
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
      }
    );
    try {
      expect(() => to({ x: 0 }, vars as never)).toThrow('set looked up after');
    } finally {
      Map.prototype.set = set;
    }
    // And a getter that replaces it runs after the lookup, so it doesn't
    // reach this read's set: the build succeeds, as before the helper.
    const getterVars = {
      get x() {
        Map.prototype.set = function (
          this: Map<unknown, unknown>,
          key: unknown,
          v: unknown
        ) {
          if (key === 'x') throw new Error('set looked up after the getter');
          return Reflect.apply(set, this, [key, v]) as Map<unknown, unknown>;
        };
        return 1;
      },
      duration: 100,
    };
    try {
      expect(to({ x: 0 }, getterVars as never).duration).toBe(100);
    } finally {
      Map.prototype.set = set;
    }
  });

  describe("an object keyframe's values", () => {
    test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read', () => {
      // Object.keys asks for x's descriptor first, the copy second.
      inheritedThrows('x', () => {
        const a = { x: 0 };
        const tween = to(a, {
          keyframes: [dropping({ x: 50 }, 'x'), { x: 100 }],
          duration: 200,
          ...lin,
        });
        const p = createProgram();
        p.place(tween, { at: 0 });
        close(value(p, 50, a, 'x'), 25);
        close(value(p, 100, a, 'x'), 50);
      });
    });

    test('a value getter runs once, for every target', () => {
      let reads = 0;
      const kf = {
        get x() {
          reads++;
          return 50;
        },
      };
      const a = { x: 0 };
      const b = { x: 0 };
      const tween = to([a, b], {
        keyframes: [kf, { x: 100 }],
        duration: 200,
        ...lin,
      });
      expect(reads).toBe(1);
      const p = createProgram();
      p.place(tween, { at: 0 });
      for (const t of [a, b]) close(value(p, 100, t, 'x'), 50);
      expect(reads).toBe(1);
    });

    test('a getter that deletes a later key leaves that key undefined, a build error, not read from the prototype', () => {
      inheritedThrows('y', () => {
        const kf: Record<string, unknown> = {
          get x() {
            Reflect.deleteProperty(kf, 'y');
            return 1;
          },
          y: 2,
        };
        buildErr(
          () =>
            to({ x: 0, y: 0 }, { keyframes: [{ x: 0, y: 0 }, kf as never] }),
          /^to y: value is undefined in keyframe 1$/
        );
      });
    });

    test('a getter that makes a later key not enumerable leaves it undefined; a deleted duration is unset (Sol)', () => {
      const hides: Record<string, unknown> = {
        get x() {
          Object.defineProperty(hides, 'y', { enumerable: false });
          return 1;
        },
        y: 2,
      };
      buildErr(
        () =>
          to({ x: 0, y: 0 }, { keyframes: [{ x: 0, y: 0 }, hides as never] }),
        /^to y: value is undefined in keyframe 1$/
      );
      // A keyframe's duration deleted by an earlier getter is unset: the
      // keyframe takes half the tween's 300 ms, not 50, so x is 0.5 at
      // 75 ms (with its 50 ms kept, x would be 1.1 there).
      const drops: Record<string, unknown> = {
        get x() {
          Reflect.deleteProperty(drops, 'duration');
          return 1;
        },
        duration: 50,
      };
      const a = { x: 0 };
      const p = createProgram();
      p.place(
        to(a, {
          keyframes: [drops as never, { x: 2 }],
          duration: 300,
          ...lin,
        }),
        { at: 0 }
      );
      close(value(p, 75, a, 'x'), 0.5);
    });
  });

  describe("repeat()'s and loop()'s options", () => {
    const a = () => to({ x: 0 }, { x: 1, duration: 100 });
    // The repeat node's iterations, yoyo and gap.
    const shape = (b: Animation) => {
      const n = b.node as Extract<Node, { kind: 'repeat' }>;
      return [n.kind, n.k, n.yoyo, n.gap];
    };

    test('a getter on an unknown key never runs, nor one on a known key before it', () => {
      const r = Object.defineProperty({ iterations: 2 }, 'yoyos', {
        get: throwing('yoyos'),
        enumerable: true,
      });
      buildErr(
        () => repeat(a(), r as never),
        /^repeat: unknown option "yoyos"; it takes iterations, yoyo, gap$/
      );
      const l = Object.defineProperty({}, 'yoyos', {
        get: throwing('yoyos'),
        enumerable: true,
      });
      buildErr(
        () => loop(a(), l as never),
        /^loop: unknown option "yoyos"; it takes yoyo, gap$/
      );
      // `gap`'s getter, listed first, does not run before `yoyos` is refused.
      const first = (fn: string) => {
        const o = {};
        Object.defineProperty(o, 'gap', {
          get: throwing(`${fn} gap`),
          enumerable: true,
        });
        Object.defineProperty(o, 'yoyos', {
          get: throwing(`${fn} yoyos`),
          enumerable: true,
        });
        return o as never;
      };
      buildErr(
        () => repeat(a(), first('repeat')),
        /^repeat: unknown option "yoyos"; it takes /
      );
      buildErr(
        () => loop(a(), first('loop')),
        /^loop: unknown option "yoyos"; it takes /
      );
    });

    test("each value is read where the site checks it, so yoyo's error comes before gap's getter runs", () => {
      const r = {
        iterations: 2,
        yoyo: 'yes',
        get gap(): number {
          throw new Error('repeat gap getter ran');
        },
      };
      buildErr(() => repeat(a(), r as never), /^repeat: yoyo must be /);
      const l = {
        yoyo: 'yes',
        get gap(): number {
          throw new Error('loop gap getter ran');
        },
      };
      buildErr(() => loop(a(), l as never), /^loop: yoyo must be /);
    });

    test('a Proxy that deletes a key as its descriptor is asked has no inherited getter read', () => {
      inheritedThrows('gap', () => {
        const r = dropping({ iterations: 2, gap: 50 }, 'gap');
        expect(shape(repeat(a(), r))).toEqual(['repeat', 2, false, 50]);
        const l = dropping({ gap: 50 }, 'gap');
        expect(shape(loop(a(), l))).toEqual(['repeat', Infinity, false, 50]);
      });
    });

    test('a known getter runs once', () => {
      let reads = 0;
      const r = {
        get iterations() {
          reads++;
          return 2;
        },
      };
      expect(shape(repeat(a(), r))).toEqual(['repeat', 2, false, 0]);
      expect(reads).toBe(1);
      reads = 0;
      const l = {
        get gap() {
          reads++;
          return 50;
        },
      };
      expect(shape(loop(a(), l))).toEqual(['repeat', Infinity, false, 50]);
      expect(reads).toBe(1);
    });
  });
});

describe('with no targets a tween lasts what it would with one, animating nothing (§4.5)', () => {
  const one = () => ({ x: 0 });
  const both = (vars: Record<string, unknown>): number[] => [
    to([], { x: 1, ...vars } as never).duration,
    to([one()], { x: 1, ...vars } as never).duration,
  ];

  test('an own iterations repeats it: yoyo, gap and a fractional or endless count too', () => {
    // main: "repeat: the animation is zero-length, so it needs a gap > 0".
    expect(both({ duration: 100, iterations: 2 })).toEqual([200, 200]);
    expect(both({ duration: 100, iterations: 2, yoyo: true })).toEqual([
      200, 200,
    ]);
    expect(both({ duration: 100, iterations: 2, gap: 10 })).toEqual([210, 210]);
    expect(both({ duration: 100, iterations: 2.5, gap: 10 })).toEqual([
      270, 270,
    ]);
    expect(both({ duration: 100, iterations: Infinity })).toEqual([
      Infinity,
      Infinity,
    ]);
    expect(
      from([], { x: 1, duration: 100, iterations: 2, gap: 10 }).duration
    ).toBe(210);
    expect(
      fromTo([], { x: 0 }, { x: 1, duration: 100, iterations: 2 }).duration
    ).toBe(200);
  });

  test('delay, stagger, property timing, keyframes and a spring count as with one target', () => {
    expect(both({ duration: 100, delay: 50, iterations: 2 })).toEqual([
      250, 250,
    ]);
    expect(
      both({
        duration: 100,
        stagger: { each: 10, iterations: 2, gap: 5 },
        iterations: 2,
      })
    ).toEqual([410, 410]);
    expect(
      both({ y: { to: 1, delay: 20, duration: 300 }, duration: 100 })
    ).toEqual([320, 320]);
    const keyframed = (targets: unknown[]) =>
      to(targets, {
        keyframes: [{ x: 1, duration: 100 }, {}],
        duration: 300,
        iterations: 2,
      }).duration;
    expect([keyframed([]), keyframed([one()])]).toEqual([600, 600]);
    const springy = (targets: unknown[]) =>
      to(targets, { x: 1, ease: spring(), iterations: 2 }).duration;
    expect(springy([])).toBe(springy([one()]));
    expect(springy([])).toBeGreaterThan(0);
    // A set lasts its property delay, as with one target.
    expect(set([], { x: { to: 1, delay: 10 }, iterations: 2 }).duration).toBe(
      20
    );
  });

  test('in a timeline, what follows starts where it would with a match', () => {
    for (const vars of [
      { duration: 100 },
      { duration: 100, iterations: 2, gap: 10 },
      { duration: 100, iterations: 2, yoyo: true, delay: 20 },
    ]) {
      const built = (targets: unknown[]) =>
        timeline()
          .to(targets, { x: 1, ...vars })
          .to(one(), { x: 1, duration: 50 })
          .to(one(), { x: 2, duration: 50 }, '<');
      expect(built([]).duration).toBe(built([one()]).duration);
      // Where what follows starts, not only the total: a '<' entry that
      // started early would leave the total as it is.
      const starts = (targets: unknown[]) =>
        (built(targets).node as Extract<Node, { kind: 'par' }>).children
          .slice(1)
          .map((c) => (c.kind === 'at' ? c.offset : 0));
      const end = to([one()], { x: 1, ...vars }).duration;
      expect(starts([])).toEqual([end, end]);
      expect(starts([one()])).toEqual([end, end]);
    }
    const marked = (targets: unknown[]) =>
      timeline()
        .to(targets, { x: 1, duration: 100, iterations: 2, gap: 10 })
        .marker('m')
        .to(one(), { x: 1, duration: 50 }, '<');
    for (const targets of [[], [one()]]) {
      const kids = (marked(targets).node as Extract<Node, { kind: 'par' }>)
        .children;
      expect(
        kids.slice(1).map((c) => (c.kind === 'at' ? c.offset : 0))
      ).toEqual([210, 0]);
    }
    const tl = (targets: unknown[]) =>
      timeline({ defaults: { iterations: 2 } })
        .to(targets, { x: 1, duration: 100, gap: 10 })
        .to(one(), { x: 1, duration: 50, iterations: 1 });
    expect(tl([]).duration).toBe(260);
    expect(tl([one()]).duration).toBe(260);
  });

  test('with no targets no timing function is called', () => {
    // PR #14 called each once with (0, 1), in one target's order.
    const order = (targets: unknown[]): string[] => {
      const log: string[] = [];
      const fn =
        (name: string, ms: number) =>
        (i: number, n: number): number => {
          log.push(`${name}(${i}, ${n})`);
          return ms;
        };
      to(targets, {
        x: 1,
        duration: fn('duration', 100),
        delay: fn('delay', 10),
        stagger: fn('stagger', 0),
        y: { to: 1, duration: fn('y duration', 50), delay: fn('y delay', 5) },
      });
      return log;
    };
    expect(order([])).toEqual([]);
    expect(order([one()])).toEqual([
      'stagger(0, 1)',
      'duration(0, 1)',
      'y duration(0, 1)',
      'y delay(0, 1)',
      'delay(0, 1)',
    ]);

    // One that would throw is not called, so the tween builds with none.
    expect(
      to([], { x: 1, duration: () => -1, stagger: () => -1 }).duration
    ).toBe(500);
    buildErr(
      () => to([one()], { x: 1, duration: () => -1, stagger: () => -1 }),
      /^stagger must be a finite number >= 0, got -1$/
    );

    // One pass of the stagger: its grid's first entry is read once, through
    // its descriptor, with no targets as with one.
    const gridReads = (targets: unknown[]): number => {
      let reads = 0;
      const grid = new Proxy([1, 1], {
        getOwnPropertyDescriptor(t, k) {
          if (k === '0') reads++;
          return Reflect.getOwnPropertyDescriptor(t, k);
        },
      });
      to(targets, { x: 1, stagger: { each: 10, grid: grid as never } });
      return reads;
    };
    expect([gridReads([]), gridReads([one()])]).toEqual([1, 1]);
  });

  test('with no targets a function duration takes the next number, a function delay or stagger is 0', () => {
    const none = (vars: Record<string, unknown>, tl = timeline()) =>
      tl.to([], { x: 1, ...vars } as never).duration;
    // The tween's: the defaults' number, then 500.
    expect(none({ duration: () => 100 })).toBe(500);
    expect(
      none({ duration: () => 100 }, timeline({ defaults: { duration: 300 } }))
    ).toBe(300);
    expect(none({}, timeline({ defaults: { duration: () => 100 } }))).toBe(500);
    // A property's: the tween's number, then the defaults', then 500.
    expect(none({ x: { to: 1, duration: () => 50 }, duration: 200 })).toBe(200);
    expect(
      none(
        { x: { to: 1, duration: () => 50 }, duration: () => 70 },
        timeline({ defaults: { duration: 300 } })
      )
    ).toBe(300);
    expect(none({ x: { to: 1, duration: () => 50 } })).toBe(500);
    // A function delay, the tween's or a property's, and a function stagger
    // are 0.
    expect(none({ duration: 100, delay: () => 50 })).toBe(100);
    expect(none({ x: { to: 1, delay: () => 50 }, duration: 100 })).toBe(100);
    expect(none({ duration: 100, stagger: () => 30, iterations: 2 })).toBe(200);
    // With one target each is called: 150, 50, 150, 150 and 260 ms.
    const o = { x: 0 };
    expect(to(o, { x: 1, duration: () => 150 }).duration).toBe(150);
    expect(
      to(o, { x: { to: 1, duration: () => 50 }, duration: 200 }).duration
    ).toBe(50);
    expect(to(o, { x: 1, duration: 100, delay: () => 50 }).duration).toBe(150);
    expect(
      to(o, { x: { to: 1, delay: () => 50 }, duration: 100 }).duration
    ).toBe(150);
    expect(
      to(o, { x: 1, duration: 100, stagger: () => 30, iterations: 2 }).duration
    ).toBe(260);
  });

  test('with no targets a function duration is not given, so a default spring stays: tween, property and keyframes (Sol)', () => {
    // main gave 500 for each, the uncalled function displacing the spring.
    const sp = spring();
    const len = (vars: TweenVars & TweenOptions) =>
      timeline({ defaults: { ease: sp } }).to([], vars).duration;
    const d = sp.springDuration!;
    expect(len({ x: 1 })).toBe(d);
    expect(len({ x: 1, duration: () => 100 })).toBe(d);
    expect(len({ x: { to: 1, duration: () => 100 } })).toBe(d);
    expect(len({ keyframes: [{ x: 1 }, { x: 2 }], duration: () => 100 })).toBe(
      2 * d
    );
    // A number is given: the spring gives way, as with a target, which
    // calls the function.
    expect(len({ x: 1, duration: 100 })).toBe(100);
    expect(
      timeline({ defaults: { ease: sp } }).to(
        { x: 0 },
        {
          x: 1,
          duration: () => 100,
        }
      ).duration
    ).toBe(100);
  });

  test("with no targets object keyframes' durations take what the fallback leaves, 0 at least", () => {
    const kf = (targets: unknown[], keyframes: object[]) =>
      to(targets, { keyframes, duration: () => 1000 } as never).duration;
    const over = [{ x: 1, duration: 400 }, { x: 2, duration: 400 }, { x: 3 }];
    // The fallback 500 leaves nothing for the third keyframe: 800 with none,
    // where one target's duration gives it 200.
    expect([kf([], over), kf([one()], over)]).toEqual([800, 1000]);
    expect(kf([], [{ x: 1, duration: 100 }, { x: 2 }])).toBe(500);
    // Every keyframe's duration given: the function sets no sum to match.
    const all = [
      { x: 1, duration: 400 },
      { x: 2, duration: 400 },
    ];
    expect(kf([], all)).toBe(800);
    buildErr(
      () => kf([one()], all),
      /^to: the keyframe durations add up to 800, not the tween's duration 1000$/
    );
    // A number duration is checked whatever the targets.
    for (const targets of [[], [one()]]) {
      buildErr(
        () => to(targets, { keyframes: over, duration: 500 }),
        /^to: keyframe durations exceed the tween's duration$/
      );
    }
  });

  test("array keyframes' segments time the group as with one target, overflow included", () => {
    // The group took delay + dur, finite where one target's middle segment
    // overflows to an endless group.
    const big = { x: [0, 1, 2, 3], duration: Number.MAX_VALUE };
    expect(both(big)).toEqual([Infinity, Infinity]);
    for (const targets of [[], [one()]]) {
      buildErr(
        () => to(targets, { ...big, iterations: 0.5 } as never),
        /^repeat: needs a finite animation$/
      );
    }
    expect(both({ x: [0, 1, 2], duration: 90, delay: 5 })).toEqual([95, 95]);
  });

  test('values are checked once, before any timing function: one a timing function revokes builds and fails at bind', () => {
    // PR #14 checked each target's ends after its duration, so the revoked
    // value was refused at build "of target 0".
    for (const shape of ['object', 'array', 'property'] as const) {
      for (const count of [0, 1, 2]) {
        const targets = Array.from({ length: count }, one);
        const log: string[] = [];
        const { proxy, revoke } = Proxy.revocable(() => 1, {});
        const values =
          shape === 'object'
            ? { keyframes: [{ x: proxy }] }
            : shape === 'array'
              ? { x: [0, proxy, 2] }
              : { x: proxy };
        const tween = to(targets, {
          ...values,
          duration: (i: number, n: number) => {
            log.push(`duration(${i}, ${n})`);
            revoke();
            return 100;
          },
          delay: (i: number, n: number) => {
            log.push(`delay(${i}, ${n})`);
            return 10;
          },
        } as never);
        const label = `${shape}, ${count}`;
        expect(tween.duration, label).toBe(count === 0 ? 500 : 110);
        expect(log.length, label).toBe(2 * count);
        if (count > 0) {
          expect(() => createProgram().place(tween, { at: 0 }), label).toThrow(
            TypeError
          );
        }
      }
    }
    // A set's from, which a set never reads at bind.
    for (const count of [0, 1, 2]) {
      const targets = Array.from({ length: count }, one);
      const { proxy, revoke } = Proxy.revocable(() => 0, {});
      const tween = set(targets, {
        x: {
          from: proxy,
          to: 1,
          delay: () => {
            revoke();
            return 10;
          },
        },
      } as never);
      expect(tween.duration, `${count}`).toBe(count === 0 ? 0 : 10);
      // Bind never uses it, so the set binds.
      if (count > 0) createProgram().place(tween, { at: 0 });
    }
  });

  test('with no targets a timing function revoked after its check is not called either (Sol)', () => {
    // 0a6c04e2 told a function by isFunction here, false for a revoked
    // Proxy, so it called a revoked duration or delay: a TypeError.
    const revoking = () => Proxy.revocable(() => 100, {});
    const cases: [
      string,
      (p: ReturnType<typeof revoking>) => unknown,
      number,
    ][] = [
      // The tween's timing is checked with its options, before x's getter.
      ['duration', (p) => ({ duration: p.proxy }), 500],
      ['delay', (p) => ({ duration: 100, delay: p.proxy }), 100],
      ['stagger', (p) => ({ duration: 100, stagger: p.proxy }), 100],
    ];
    for (const [label, vars, ms] of cases) {
      const p = revoking();
      const tween = to([], {
        get x() {
          p.revoke();
          return 1;
        },
        ...(vars(p) as object),
      } as never);
      expect(tween.duration, label).toBe(ms);
    }
    // A property's timing is checked as it is planned, before y's getter.
    for (const key of ['duration', 'delay'] as const) {
      const p = revoking();
      const tween = to([], {
        x: { to: 1, [key]: p.proxy },
        get y() {
          p.revoke();
          return 1;
        },
        duration: 200,
      } as never);
      expect(tween.duration, key).toBe(200);
    }
    const p = revoking();
    expect(
      fromTo(
        [],
        {
          get x() {
            p.revoke();
            return 0;
          },
        },
        { x: 1, duration: p.proxy } as never
      ).duration
    ).toBe(500);
  });

  test("values are checked after every read, each once: a later keyframe's getter runs before an earlier keyframe's error (Sol)", () => {
    // 0a6c04e2 checked keyframe 0's null as it copied the keyframes, before
    // keyframe 1 was read, and checked it again with the other values.
    for (const count of [0, 1]) {
      const targets = Array.from({ length: count }, one);
      const log: string[] = [];
      buildErr(
        () =>
          to(targets, {
            keyframes: [
              { x: null },
              {
                get x() {
                  log.push('keyframe 1');
                  return 1;
                },
              },
            ],
          } as never),
        /^to x in keyframe 0: null is not a value; give a string/
      );
      expect(log, `${count}`).toEqual(['keyframe 1']);
      // A from value's getter runs before a keyframe's error too.
      log.length = 0;
      buildErr(
        () =>
          fromTo(
            targets,
            {
              get x() {
                log.push('from x');
                return 0;
              },
            },
            { keyframes: [{ x: null }] } as never
          ),
        /^fromTo x in keyframe 0: null is not a value; give a string/
      );
      expect(log, `${count}`).toEqual(['from x']);
      // A number duration's keyframe budget is checked with the keyframes,
      // before the values; a function duration comes after them.
      const kf = [{ x: null, duration: 600 }, { x: 2 }];
      buildErr(
        () => to(targets, { duration: 500, keyframes: kf } as never),
        /^to: keyframe durations exceed the tween's duration/
      );
      buildErr(
        () => to(targets, { duration: () => 500, keyframes: kf } as never),
        /^to x in keyframe 0: null is not a value/
      );
      // A value map's ends are checked as the property is planned, before a
      // later property is read.
      log.length = 0;
      buildErr(
        () =>
          to(targets, {
            x: { from: 0, to: NaN, map: (v: number) => v },
            get y() {
              log.push('y');
              return 1;
            },
          } as never),
        /^to x: a value map's to must be a finite number, got NaN/
      );
      expect(log, `${count}`).toEqual([]);
    }
  });

  test('a value that is not one is refused before any timing function is called', () => {
    for (const count of [0, 1, 2]) {
      const targets = Array.from({ length: count }, one);
      const log: string[] = [];
      const fn =
        (name: string) =>
        (i: number, n: number): number => {
          log.push(`${name}(${i}, ${n})`);
          return 10;
        };
      for (const vars of [
        { x: null },
        { x: { to: 1, duration: fn('x duration') }, y: { to: { a: 1 } } },
        { keyframes: [{ x: 1 }, { x: NaN }] },
      ]) {
        expect(() =>
          to(targets, {
            ...vars,
            duration: fn('duration'),
            delay: fn('delay'),
            stagger: fn('stagger'),
          } as never)
        ).toThrow(/^to (x|y)( in keyframe 1)?: /);
      }
      expect(log, `${count}`).toEqual([]);
    }
  });

  test('an end that is not a value is refused with any number of targets, naming none', () => {
    // main built these with no targets.
    for (const count of [0, 1, 2]) {
      const targets = Array.from({ length: count }, one);
      const shape = /an object is not a value; give a string/;
      for (const vars of [{ x: { to: { a: 1 } } }, { x: [0, { a: 1 }, 2] }]) {
        buildErr(
          () => to(targets, vars as never),
          new RegExp(`^to x: ${shape.source}`)
        );
      }
      for (const [f, where] of [
        [() => to(targets, { x: null } as never), 'to x'],
        [() => to(targets, { x: { to: null } } as never), 'to x'],
        [() => from(targets, { x: null } as never), 'from x'],
        [() => fromTo(targets, { x: null } as never, { x: 1 }), 'fromTo x'],
        [
          () =>
            fromTo(targets, { x: null } as never, { keyframes: [{ x: 1 }] }),
          'fromTo x',
        ],
        [() => to(targets, { x: Symbol('s') } as never), 'to x'],
        [() => fromTo(targets, { x: [0, 1] } as never, { x: 2 }), 'fromTo x'],
        [
          () => set(targets, { x: { from: { a: 1 }, to: 1 } } as never),
          'set x',
        ],
      ] as const) {
        buildErr(f, new RegExp(`^${where}: .* is not a value; give a string`));
      }
    }
  });

  test('a literal NaN or Infinity is refused with any number of targets', () => {
    // main built these and refused them at bind, per target.
    for (const count of [0, 1, 2]) {
      const targets = Array.from({ length: count }, one);
      for (const [f, message] of [
        [() => to(targets, { x: NaN }), /^to x: NaN is not a finite number$/],
        [
          () => to(targets, { x: { from: -Infinity, to: 1 } }),
          /^to x: -Infinity is not a finite number$/,
        ],
        [
          () => to(targets, { x: [0, Infinity] }),
          /^to x: Infinity is not a finite number$/,
        ],
        [
          () => to(targets, { keyframes: [{ x: NaN }] }),
          /^to x in keyframe 0: NaN is not a finite number$/,
        ],
        [
          () => fromTo(targets, { x: NaN }, { keyframes: [{ x: 1 }] }),
          /^fromTo x: NaN is not a finite number$/,
        ],
        [
          () => set(targets, { x: { from: NaN, to: 1 } }),
          /^set x: NaN is not a finite number$/,
        ],
      ] as const) {
        buildErr(f, message);
      }
    }
  });

  test('a spring duration that is not a finite number >= 0 is refused, with none as with one (Sol)', () => {
    // The group took the last keyframe's end with no targets (50 ms) and
    // the greatest track end with one (100 ms).
    const negative = Object.assign((p: number) => p, { springDuration: -50 });
    for (const targets of [[], [one()]]) {
      buildErr(
        () =>
          to(targets, {
            keyframes: [
              { x: 1, duration: 100 },
              { x: 2, ease: negative },
            ],
          }),
        /^to keyframe 1: the ease's springDuration must be a finite number >= 0, got -50$/
      );
      buildErr(
        () => to(targets, { x: { to: 1, ease: negative } }),
        /^to x: the ease's springDuration must be a finite number >= 0, got -50$/
      );
      for (const bad of [NaN, Infinity, '100']) {
        buildErr(
          () =>
            to(targets, {
              x: {
                to: 1,
                ease: Object.assign((p: number) => p, { springDuration: bad }),
              },
            }),
          /^to x: the ease's springDuration must be a finite number >= 0, got /
        );
      }
    }
    // Read once: a getter that changes it cannot give the check one value
    // and the timing another.
    let reads = 0;
    const shifting = Object.defineProperty((p: number) => p, 'springDuration', {
      get: () => (reads++ === 0 ? 100 : -50),
    }) as never;
    expect(to([], { x: 1, ease: shifting }).duration).toBe(100);
    expect(reads).toBe(1);
    // Once per tween: an ease that properties and keyframes share is read
    // once, with any number of targets.
    for (const count of [0, 1, 2]) {
      reads = 0;
      const tween = to(Array.from({ length: count }, one), {
        x: 1,
        y: { to: 1, ease: shifting },
        keyframes: [{ z: 1 }, { z: 2, ease: shifting }],
        ease: shifting,
      } as never);
      expect(tween.duration, `${count}`).toBe(200);
      expect(reads, `${count}`).toBe(1);
    }
  });

  test("a bad spring duration from the timeline defaults' ease is named for them (Sol)", () => {
    // 0a6c04e2 named the tween: "to: the ease's springDuration …".
    const negative = Object.assign((p: number) => p, { springDuration: -1 });
    const message =
      "the ease's springDuration must be a finite number >= 0, got -1";
    for (const targets of [[], [one()]]) {
      const tl = () => timeline({ defaults: { ease: negative } });
      buildErr(
        () => tl().to(targets, { x: 1 }),
        new RegExp(`^timeline defaults: ${message}$`)
      );
      buildErr(
        () => tl().to(targets, { keyframes: [{ x: 1 }, { x: 2 }] }),
        new RegExp(`^timeline defaults: ${message}$`)
      );
      // The tween's own ease is the tween's; a property's, the property's.
      buildErr(
        () => tl().to(targets, { x: 1, ease: negative }),
        new RegExp(`^to: ${message}$`)
      );
      buildErr(
        () => tl().to(targets, { x: { to: 1, ease: negative } }),
        new RegExp(`^to x: ${message}$`)
      );
    }
  });

  test("a bad spring duration is named for where its ease was given; a tween's ease no property uses is not checked (Opus, Sol)", () => {
    const negative = Object.assign((p: number) => p, { springDuration: -50 });
    const message =
      "the ease's springDuration must be a finite number >= 0, got -50";
    for (const targets of [[], [one()]]) {
      buildErr(
        () => to(targets, { keyframes: [{ x: 1 }, { x: 2, ease: negative }] }),
        new RegExp(`^to keyframe 1: ${message}$`)
      );
      // The tween's ease, taken by a keyframe or a property, is the tween's.
      buildErr(
        () => to(targets, { keyframes: [{ x: 1 }], ease: negative }),
        new RegExp(`^to: ${message}$`)
      );
      buildErr(
        () => to(targets, { x: 1, ease: negative }),
        new RegExp(`^to: ${message}$`)
      );
      expect(
        to(targets, {
          ease: negative,
          x: { to: 1, ease: 'linear' },
          duration: 100,
        }).duration
      ).toBe(100);
    }
  });

  test('a repeat refused with one target is refused with none', () => {
    for (const targets of [[], [one()]]) {
      buildErr(
        () => to(targets, { x: 1, duration: 0, iterations: 2 }),
        /^repeat: the animation is zero-length, so it needs a gap > 0$/
      );
      buildErr(
        () => set(targets, { x: 1, iterations: 2 }),
        /^repeat: the animation is zero-length, so it needs a gap > 0$/
      );
      // main built this with no targets: the stagger's repeat was per
      // target, and there were none.
      buildErr(
        () => to(targets, { x: 1, duration: 0, stagger: { iterations: 2 } }),
        /^stagger: the animation is zero-length, so it needs a gap > 0$/
      );
      buildErr(
        () =>
          to(targets, {
            x: 1,
            duration: 100,
            stagger: { iterations: Infinity },
            iterations: 2,
          }),
        /^repeat: needs a finite animation$/
      );
      expect(
        to(targets, { x: 1, duration: 0, iterations: 2, gap: 10 }).duration
      ).toBe(10);
    }
    // With number timings: a function duration is not called with no
    // targets, so 500 applies and the repeat builds.
    expect(to([], { x: 1, duration: () => 0, iterations: 2 }).duration).toBe(
      1000
    );
    buildErr(
      () => to([one()], { x: 1, duration: () => 0, iterations: 2 }),
      /^repeat: the animation is zero-length, so it needs a gap > 0$/
    );
  });
});
