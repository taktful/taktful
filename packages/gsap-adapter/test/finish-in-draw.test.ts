import { gsap } from 'gsap';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { timelineHandle, type GsapHooks } from '../src/gsap.ts';
import { element } from './failed-load.ts';

/**
 * A callback of a graphic's take calls an action, so core calls finish() on the
 * take's handle while GSAP draws the take (items 398, 395 and 399). When that
 * draw returns, the take is at its end, has ended once and is off GSAP's root,
 * as after a finish() outside a draw. If not, GSAP draws it in a later frame,
 * over what came after it: a stopped graphic is on air again.
 *
 * The takes end at 1 (at 2, those that run backwards) and the rest state is 0,
 * so that each says which was drawn last.
 */

/** GSAP's clock, moved on by hand: its own frames never come. */
const { tick } = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  return {
    tick: (ms = 20) => {
      now += ms;
      gsap.ticker.tick();
    },
  };
});
/** What reached the page. */
let page: string[] = [];
beforeEach(() => {
  page = [];
  vi.stubGlobal('reportError', (error: Error) => page.push(error.message));
  gsap.globalTimeline.clear().resume();
  gsap.ticker.wake();
  tick();
});

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
/** Frames, with time for the controller between them. */
const run = async (count: number, ms = 20) => {
  for (let i = 0; i < count; i++) {
    tick(ms);
    await settle();
  }
};
const onRoot = () => gsap.globalTimeline.getChildren(false).length;

type Action = 'stop' | 'update' | 'play';
type From = 'child' | 'call' | 'onUpdate' | 'onRepeat';
interface Case {
  from?: From;
  action?: Action;
  skipAnimation?: boolean;
  /** The length of the seventh frame, and of every other one. */
  stall?: number;
  frame?: number;
  /** Of the timeline that repeats. */
  vars?: gsap.TimelineVars;
  tween?: gsap.TweenVars;
  /** The timeline that repeats is in another one, which the hook returns. */
  nested?: boolean;
  /** Off air by this hook, not by rest(). */
  reset?: boolean;
  /** Called by the callback right after the action. */
  then?: () => void;
  /** What the take animates. */
  x?: { v: number };
}

/**
 * Plays a take of 0.3 s a round, whose callback, the first time, calls an
 * action. Returns as that has answered; `log` has what happened, in order, with
 * the value then.
 */
const acted = async ({
  from = 'child',
  action = 'stop',
  skipAnimation = true,
  stall = 350,
  frame = 20,
  vars = { repeat: 1 },
  tween = {},
  nested = false,
  reset = false,
  then,
  x = { v: 0 },
}: Case) => {
  const log: string[] = [];
  const say = (what: string) => void log.push(`${what} ${+x.v.toFixed(3)}`);
  const codes: Record<string, number> = {};
  const answered = (name: string, call: unknown) =>
    void Promise.resolve(call as { statusCode: number } | undefined).then(
      (got) => {
        codes[name] = got?.statusCode ?? 200;
        say(name);
      }
    );
  let takes = 0;
  let asked = false;
  const ask = () => {
    if (asked) return;
    asked = true;
    const options = { skipAnimation };
    if (action === 'stop') answered('stop', graphic.stopAction(options));
    if (action === 'play')
      answered('again', graphic.playAction({ goto: 0, ...options }));
    if (action === 'update') {
      answered('update', graphic.updateAction({ data: { a: 1 }, ...options }));
    }
    then?.();
  };
  const by = (which: From) => () => void (which === from && ask());
  const hooks = {
    render() {},
    take() {
      const take = ++takes;
      // A play over the take shows the picture that the take left.
      if (take > 1 && action === 'play') return;
      const done = { onComplete: () => say(`take ${take}`) };
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          ...vars,
          ...(nested ? {} : done),
          onRepeat: by('onRepeat'),
          onUpdate: () => void (timeline.totalTime() > 0.2 && by('onUpdate')()),
        })
        .fromTo(
          x,
          { v: 0 },
          {
            v: 1,
            duration: 0.3,
            ease: 'none',
            immediateRender: false,
            onComplete: by('child'),
            ...tween,
          }
        );
      timeline.call(by('call'), [], 0.15);
      return nested ? gsap.timeline(done).add(timeline) : timeline;
    },
    takeout() {
      say('takeout');
      return gsap.timeline().to(x, { v: 0.5, duration: 0.1 });
    },
    ...(reset
      ? {
          reset() {
            log.push('reset');
            x.v = 0;
          },
        }
      : { rest: () => [[x, { v: 0 }]] }),
  } as unknown as GsapHooks<any, any>;
  const graphic = element(() => hooks, { supportsNonRealTime: false });
  await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
  await settle();
  log.length = 0;
  answered('play', graphic.playAction({}));
  await settle();
  await run(6, frame);
  await run(1, stall);
  const last = action === 'play' ? 'again' : action;
  for (let i = 0; i < 40 && !codes[last]; i++) await run(1, frame);
  return { graphic, x, log, codes, answered, takes: () => takes };
};

/** The value stays, and nothing more happens, for ten frames. */
const stays = async ({ x, log }: Awaited<ReturnType<typeof acted>>) => {
  const [value, before] = [x.v, [...log]];
  for (let i = 0; i < 10; i++) {
    await run(1);
    expect([x.v, onRoot()]).toEqual([value, 0]);
  }
  expect(log).toEqual(before);
};

describe('a stop with skipAnimation, by a callback of a take that repeats: the graphic stays off air (item 398)', () => {
  test.each<[string, Case]>([
    ["a tween's onComplete, and a stall", {}],
    ['the same with lazy: false', { tween: { lazy: false } }],
    ['.call(), and a stall', { from: 'call' }],
    ['onUpdate, and a stall', { from: 'onUpdate' }],
    [
      'onRepeat, in 20 ms frames',
      { from: 'onRepeat', stall: 20, vars: { repeat: 3 } },
    ],
  ])('%s', async (_, how) => {
    for (const reset of [false, true]) {
      const it = await acted({ ...how, reset });
      expect(it.codes).toEqual({ play: 200, stop: 200 });
      expect([it.x.v, onRoot()]).toEqual([0, 0]);
      // The take has ended before the takeout is built, from its end.
      expect(it.log.slice(0, 2)).toEqual(['take 1 1', 'takeout 1']);
      expect(it.log.filter((each) => each === 'reset')).toHaveLength(+reset);
      await stays(it);
    }
    expect(page).toEqual([]);
  });

  test('a yoyo, which ends where it began', async () => {
    const it = await acted({ vars: { repeat: 2, yoyo: true }, stall: 650 });
    expect(it.codes).toEqual({ play: 200, stop: 200 });
    expect(it.log.slice(0, 2)).toEqual(['take 1 1', 'takeout 1']);
    expect(it.x.v).toBe(0);
    await stays(it);
  });

  test('a setter that throws as the take is drawn at its end: 200, one error, off air', async () => {
    let [value, armed] = [0, false];
    const x = {
      get v() {
        return value;
      },
      set v(next: number) {
        if (armed && next === 1) {
          armed = false;
          throw new Error('boom');
        }
        value = next;
      },
    };
    const it = await acted({ x, then: () => (armed = true) });
    // In the draw, so before the stop answers. The setter kept what it had.
    expect(page).toEqual(['boom']);
    expect(it.codes).toEqual({ play: 200, stop: 200 });
    expect(it.log.slice(0, 2)).toEqual(['take 1 0.567', 'takeout 0.567']);
    expect(x.v).toBe(0);
    await stays(it);
    expect(page).toEqual(['boom']);
  });

  test('a skipped play right after the stop: a take of its own', async () => {
    const it = await acted({});
    it.log.length = 0;
    it.answered('second', it.graphic.playAction({ skipAnimation: true }));
    await settle();
    expect(it.log).toEqual(['take 2 1', 'second 1']);
    await stays(it);
  });

  test('a play right after the stop: nothing of the first take is in the second', async () => {
    const it = await acted({});
    it.log.length = 0;
    it.answered('second', it.graphic.playAction({}));
    await settle();
    let before = 0;
    for (let i = 0; i < 14; i++) {
      await run(1);
      expect(it.x.v).toBeGreaterThan(before);
      expect(it.x.v - before).toBeLessThan(0.1);
      before = it.x.v;
    }
    expect(it.log).toEqual([]);
    await run(20);
    expect(it.log).toEqual(['take 2 1', 'second 1']);
    await stays(it);
  });
});

describe('another action by a callback of a take that repeats (item 398)', () => {
  test('a stop with its takeout, which is built from the end of the take', async () => {
    for (const how of [
      {},
      { from: 'onRepeat', stall: 20, vars: { repeat: 3 } },
    ] satisfies Case[]) {
      const it = await acted({ ...how, skipAnimation: false });
      expect(it.log.slice(0, 2)).toEqual(['take 1 1', 'takeout 1']);
      expect(it.codes).toEqual({ play: 200, stop: 200 });
      expect(it.x.v).toBe(0);
      await stays(it);
    }
  });

  test.each<Action>(['update', 'play'])(
    '%s: the take has ended when it answers, and its picture stays',
    async (action) => {
      for (const skipAnimation of [true, false]) {
        const it = await acted({ action, skipAnimation });
        expect(it.log[0]).toBe('take 1 1');
        expect(Object.values(it.codes)).toEqual([200, 200]);
        expect([it.x.v, onRoot()]).toEqual([1, 0]);
        await stays(it);
      }
    }
  );
});

describe('an action by a callback in the last frame of a take without a repeat (item 399)', () => {
  test.each<Action>(['stop', 'update', 'play'])('%s', async (action) => {
    for (const nested of [false, true]) {
      for (const skipAnimation of [true, false]) {
        // The fourteenth frame is 22 ms past its end.
        const it = await acted({
          action,
          skipAnimation,
          nested,
          vars: {},
          stall: 23,
          frame: 23,
        });
        expect(it.log[0]).toBe('take 1 1');
        expect(Object.values(it.codes)).toEqual([200, 200]);
        expect([it.x.v, onRoot()]).toEqual([action === 'stop' ? 0 : 1, 0]);
        await stays(it);
      }
    }
  });
});

describe('an action by a callback of a nested timeline that repeats (item 395)', () => {
  test.each<[string, Case]>([
    ['onRepeat, in 20 ms frames', { from: 'onRepeat', stall: 20 }],
    ["a tween's onComplete, and a stall", {}],
    ['the same, and a stall past its end', { stall: 700 }],
  ])('%s: it stays at its end', async (_, how) => {
    for (const action of ['update', 'play', 'stop'] as const) {
      for (const skipAnimation of [true, false]) {
        const it = await acted({ ...how, action, skipAnimation, nested: true });
        expect(it.log[0]).toBe('take 1 1');
        expect(Object.values(it.codes)).toEqual([200, 200]);
        expect([it.x.v, onRoot()]).toEqual([action === 'stop' ? 0 : 1, 0]);
        await stays(it);
      }
    }
  });

  /** `x` between 2 and 1, three times, `depth` timelines down. */
  const deep = (depth: number, back: boolean, from: From) => {
    const x = { v: 0 };
    let ends = 0;
    const act = (which: From) => () => {
      if (which !== from || finished) return;
      finished = true;
      handle.finish();
    };
    let finished = false;
    let timeline: gsap.core.Timeline = gsap
      .timeline({ repeat: 2, onRepeat: act('onRepeat') })
      .fromTo(
        x,
        { v: 2 },
        {
          v: 1,
          duration: 0.2,
          ease: 'none',
          immediateRender: false,
          onComplete: act('child'),
          onReverseComplete: act('child'),
        }
      );
    for (let i = 1; i < depth; i++) timeline = gsap.timeline().add(timeline);
    const end = () => void ends++;
    timeline = gsap
      .timeline({ onComplete: end, onReverseComplete: end })
      .add(timeline);
    if (back) timeline.totalProgress(1, true).reverse();
    const handle = timelineHandle(timeline);
    return { x, ends: () => ends, finished: () => finished };
  };

  test.each([1, 2, 3])(
    '%i level(s) down, forward and backwards',
    async (depth) => {
      for (const back of [false, true]) {
        for (const [from, stall] of [
          ['onRepeat', 20],
          ['child', 350],
        ] as const) {
          const { x, ends, finished } = deep(depth, back, from);
          await run(6);
          await run(1, stall);
          await run(6);
          expect(finished()).toBe(true);
          for (let i = 0; i < 10; i++) {
            expect([x.v, ends(), onRoot()]).toEqual([back ? 2 : 1, 1, 0]);
            await run(1);
          }
        }
      }
    }
  );

  // No timeline in it is short of its end: the place that the one around it has
  // for each tells which have strayed.
  test('a tween that repeats, in a timeline in it', async () => {
    const x = [{ v: 0 }, { v: 0 }, { v: 0 }];
    let finished = false;
    const from = { v: 2 };
    const to = { v: 1, ease: 'none', immediateRender: false };
    const inner = gsap
      .timeline()
      .fromTo(x[1]!, from, {
        ...to,
        duration: 0.2,
        repeat: 1,
        onComplete() {
          if (!finished) handle.finish();
          finished = true;
        },
      })
      .fromTo(x[2]!, from, { ...to, duration: 0.3, repeat: 1 }, 0.05);
    const timeline = gsap
      .timeline({ repeat: 2 })
      .fromTo(x[0]!, from, { ...to, duration: 0.3 })
      .add(inner, '>-0.05');
    const handle = timelineHandle(timeline);
    await run(6, 23);
    await run(1, 700);
    expect(finished).toBe(true);
    for (let i = 0; i < 10; i++) {
      expect([...x.map(({ v }) => v), onRoot()]).toEqual([1, 1, 1, 0]);
      await run(1);
    }
  });

  // The draw that ends it leaves the one in it a round short again.
  test('moved on again by the draw that ends the returned one', async () => {
    const x = { v: 0 };
    let finished = false;
    const inner = gsap.timeline({ repeat: 1 }).fromTo(
      x,
      { v: 2 },
      {
        v: 1,
        duration: 0.1,
        ease: 'none',
        immediateRender: false,
        onComplete() {
          if (!finished) handle.finish();
          finished = true;
        },
      }
    );
    const between = gsap.timeline().add(gsap.timeline().add(inner));
    const timeline = gsap.timeline({ repeat: 2, yoyo: true });
    timeline.add(between, 0.05);
    const handle = timelineHandle(timeline);
    await run(6, 31);
    await run(1, 1100);
    expect(finished).toBe(true);
    for (let i = 0; i < 10; i++) {
      expect([x.v, onRoot()]).toEqual([1, 0]);
      await run(1);
    }
  });

  test('a yoyo in one that repeats in another, backwards', async () => {
    const x = { v: 0 };
    let calls = 0;
    let handle: ReturnType<typeof timelineHandle> | undefined;
    const yoyo = gsap
      .timeline({ repeat: 2, yoyo: true })
      .fromTo(
        x,
        { v: 2 },
        { v: 1, duration: 0.1, ease: 'none', immediateRender: false }
      )
      .call(() => void (handle && ++calls === 2 && handle.finish()));
    const around = gsap.timeline({ repeat: 2 }).add(yoyo);
    const timeline = gsap
      .timeline()
      .add(gsap.timeline({ repeat: 1 }).add(around));
    timeline.totalProgress(1, true).reverse();
    handle = timelineHandle(timeline);
    await run(6, 31);
    await run(1, 350);
    expect(calls).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < 10; i++) {
      expect([x.v, onRoot()]).toEqual([2, 0]);
      await run(1);
    }
  });

  // GSAP keeps the tweens of a stagger, and of keyframes, in a timeline that
  // their tween has.
  test.each([false, true])(
    'in the timeline of a tween with a stagger, backwards: %s',
    async (back) => {
      for (let nth = 1; nth <= 8; nth++) {
        const [x, y] = [{ v: 0 }, { v: 0 }];
        let calls = 0;
        let handle: ReturnType<typeof timelineHandle> | undefined;
        const timeline = gsap.timeline().fromTo(
          [x, y],
          { v: 2 },
          {
            v: 1,
            duration: 0.2,
            ease: 'none',
            immediateRender: false,
            stagger: {
              each: 0.05,
              onUpdate: () =>
                void (handle && ++calls === nth && handle.finish()),
            },
          }
        );
        if (back) timeline.totalProgress(1, true).reverse();
        handle = timelineHandle(timeline);
        await run(15);
        expect(calls).toBeGreaterThanOrEqual(nth);
        // Backwards, y ends before its tween starts, at its value from then.
        expect([x.v, y.v, onRoot()]).toEqual(back ? [2, 0, 0] : [1, 1, 0]);
      }
    }
  );
});

describe('a stop by a callback that then adds to the take (item 398)', () => {
  test.each<[string, (it: gsap.core.Timeline, y: { v: number }) => void]>([
    ['.to()', () => {}],
    ['.call().to()', (it) => void it.call(() => {})],
    ['.set().to()', (it, y) => void it.set(y, { v: 1 })],
  ])(
    '%s, in the onRepeat of a nested one: the graphic stays off air',
    async (_, first) => {
      const [x, y] = [{ v: 0 }, { v: 0 }];
      let takeout: number | undefined;
      let stopped: ReturnType<typeof graphic.stopAction> | undefined;
      const graphic: ReturnType<typeof element> = element(
        () =>
          ({
            render() {},
            take() {
              const timeline = gsap.timeline();
              return timeline.add(
                gsap
                  .timeline({
                    repeat: 1,
                    onRepeat() {
                      stopped = graphic.stopAction({ skipAnimation: true });
                      first(timeline, y);
                      timeline.to(y, { v: 5, duration: 0.2, ease: 'none' });
                    },
                  })
                  .fromTo(
                    x,
                    { v: 2 },
                    {
                      v: 1,
                      duration: 0.3,
                      ease: 'none',
                      immediateRender: false,
                    }
                  )
              );
            },
            takeout: () => void (takeout = x.v),
            rest: () => [[x, { v: 0 }]],
          }) as unknown as GsapHooks<any, any>,
        { supportsNonRealTime: false }
      );
      await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
      const played = graphic.playAction({});
      await settle();
      await run(15);
      expect(stopped).toBeUndefined();
      // What was added is played over the reset, but nothing draws `x` again.
      for (let i = 0; i < 20; i++) {
        await run(1);
        expect([takeout, x.v]).toEqual([1, 0]);
      }
      expect([(await played)?.statusCode, (await stopped)?.statusCode]).toEqual(
        [200, 200]
      );
      expect([y.v, onRoot(), page]).toEqual([5, 0, []]);
    }
  );
});

/**
 * Plays a take whose nested yoyo, by a callback of its second round, calls a
 * skipped action and then `add`, which makes the take longer. Returns once that
 * was called, with the values that core's hook found.
 */
const lengthened = async (
  action: 'update' | 'stop',
  vars: gsap.TimelineVars,
  add: (timeline: gsap.core.Timeline, y: { v: number }) => void,
  /** Of a round of the nested yoyo: a round of the take has two of those. */
  duration = 0.3
) => {
  const [x, y, z] = [{ v: 0 }, { v: 0 }, { v: 0 }];
  const from = { v: 2 };
  const to = { v: 1, duration, ease: 'none', immediateRender: false };
  // Drawn where a round starts, they are less than 1e-5 off.
  const seen = () => [x.v, z.v].map((value) => +value.toFixed(5));
  let [rounds, ends] = [0, 0];
  let found: number[] | undefined;
  let answer: ReturnType<typeof graphic.stopAction> | undefined;
  const note = () => void (found = seen());
  const act = () => {
    if (++rounds !== 2) return;
    const options = { skipAnimation: true };
    answer =
      action === 'stop'
        ? graphic.stopAction(options)
        : graphic.updateAction({ data: { text: 'B' }, ...options });
    add(timeline, y);
  };
  let timeline: gsap.core.Timeline;
  const graphic: ReturnType<typeof element> = element(
    () =>
      ({
        render() {},
        take() {
          timeline = gsap.timeline({ ...vars, onComplete: () => void ends++ });
          timeline
            .fromTo(z, from, to)
            .add(
              gsap
                .timeline({ repeat: 1, yoyo: true })
                .fromTo(x, from, { ...to, onComplete: act }),
              0
            );
          return timeline;
        },
        takeout: note,
        update: () => (note(), {}),
        rest: () => [
          [x, { v: 0 }],
          [z, { v: 0 }],
        ],
      }) as unknown as GsapHooks<any, any>,
    { supportsNonRealTime: false }
  );
  await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
  const played = graphic.playAction({});
  await settle();
  for (let i = 0; i < 1100 && !answer; i++) await run(1);
  await settle();
  return {
    found,
    seen,
    y,
    ends: () => ends,
    codes: async () => [(await played)?.statusCode, (await answer)?.statusCode],
  };
};
const added = { v: 5, duration: 0.1 };

// Longer, a yoyo that ended where it began is on its way back where its end was.
describe('a skipped action by a callback that then adds to a yoyo which has ended where it began (item 398)', () => {
  test.each<[string, 'update' | 'stop', (it: gsap.core.Timeline) => void]>([
    ['an update, then .to()', 'update', () => {}],
    ['a stop, then .to()', 'stop', () => {}],
    ['an update, then .repeat(2).to()', 'update', (it) => void it.repeat(2)],
    [
      'an update, then .repeat(-1).to()',
      'update',
      (it) => void it.repeat(-1).pause(),
    ],
    // Its first round is its last then, and the round is longer than both were.
    [
      'an update, then .repeat(0).to(), a long one',
      'update',
      (it) => void it.repeat(0).to({}, { duration: 1 }),
    ],
    // Its last round begins where it ended then, and it stays there, also after
    // a finish() outside the draw. What was added isn't played.
    [
      'an update, then .yoyo(false).to()',
      'update',
      (it) => void it.yoyo(false),
    ],
  ])(
    '%s: core has the picture that the take ended with',
    async (_, action, first) => {
      for (const repeatDelay of [0, 0.1]) {
        const vars = { repeat: 1, repeatDelay, yoyo: true };
        const { found, seen, y, ends, codes } = await lengthened(
          action,
          vars,
          (it, y) => {
            first(it);
            it.to(y, added);
          }
        );
        expect([found, ends()]).toEqual([[2, 2], 1]);
        for (let i = 0; i < 10; i++) {
          const at = action === 'stop' ? [0, 0] : [2, 2];
          expect([...seen(), onRoot()]).toEqual([...at, 0]);
          expect(y.v).toBeCloseTo(0, 4);
          await run(1);
        }
        expect([await codes(), page]).toEqual([[200, 200], []]);
      }
    }
  );

  // GSAP rounds how many rounds a time is, so where a round starts is further
  // off the longer they are.
  test.each([5, 10])(
    'an update, then .yoyo(false).to(), with rounds of %d s: it ends where its last round begins',
    async (length) => {
      const { found, seen, y, ends } = await lengthened(
        'update',
        { repeat: 1, yoyo: true },
        (it, y) => void it.yoyo(false).to(y, added),
        length / 2
      );
      expect([found, ends()]).toEqual([[2, 2], 1]);
      await run(10);
      expect([...seen(), onRoot()]).toEqual([2, 2, 0]);
      expect(y.v).toBeCloseTo(0, 4);
    }
  );
});

// Longer, one that ended at its end is part way through its last round there.
describe('a skipped action by a callback that then adds to a take which has ended at its end, after two repeats or more (item 398)', () => {
  const takes: [string, gsap.TimelineVars][] = [
    ['a yoyo', { repeat: 2, yoyo: true }],
    ['a yoyo with a repeatDelay', { repeat: 2, repeatDelay: 0.1, yoyo: true }],
    ['a yoyo with four repeats', { repeat: 4, yoyo: true }],
    ['without a yoyo', { repeat: 3, repeatDelay: 0.1 }],
  ];
  test.each(
    takes.flatMap(([name, vars]) =>
      (['update', 'stop'] as const).map(
        (action) => [name, action, vars] as const
      )
    )
  )(
    '%s, %s: core has the picture that the take ended with, and what was added plays',
    async (_, action, vars) => {
      const { found, seen, y, ends, codes } = await lengthened(
        action,
        vars,
        (it, y) => void it.to(y, added)
      );
      expect([found, ends(), y.v]).toEqual([[2, 1], 1, 0]);
      expect([await codes(), page]).toEqual([[200, 200], []]);
      const shown = new Set<string>();
      for (let i = 0; i < 80; i++) {
        await run(1);
        shown.add(seen().join());
      }
      // Its last round isn't played again, over the reset.
      if (action === 'stop') expect([...shown]).toEqual(['0,0']);
      expect([y.v, ends(), onRoot()]).toEqual([5, 2, 0]);
    }
  );

  test.each(takes)(
    '%s, and pauses it: an update leaves it with that picture',
    async (_, vars) => {
      const { found, seen, y } = await lengthened('update', vars, (it, y) => {
        it.to(y, added).pause();
      });
      expect(found).toEqual([2, 1]);
      await run(10);
      expect([seen(), y.v]).toEqual([[2, 1], 0]);
    }
  );

  // With the rounds that are left once it is longer: `R` is the take's
  // onRepeat, `E` its onComplete, and the others are of the tweens in it.
  test.each([
    ['0.4 s, not paused', 0.4, false, 'zRxyzE', 'xxyzE'],
    ['1.5 s, paused and played', 1.5, true, 'zRxyzRxyzE', 'zRxxyzE'],
    ['0.1 s, paused and played', 0.1, true, 'yzE', 'yzE'],
  ] as const)(
    'an update, and what was added is %s: each callback runs as often as the take plays it',
    async (_, duration, pauses, plain, back) => {
      for (const yoyo of [false, true]) {
        const [x, y, z] = [{ v: 0 }, { v: 0 }, { v: 0 }];
        let said = '';
        const say = (what: string) => () => void (said += what);
        const from = { v: 2 };
        const to = {
          v: 1,
          duration: 0.15,
          ease: 'none',
          immediateRender: false,
        };
        let rounds = 0;
        let answer: ReturnType<typeof graphic.updateAction> | undefined;
        let timeline: gsap.core.Timeline;
        const act = () => {
          said += 'x';
          if (++rounds !== 2) return;
          answer = graphic.updateAction({
            data: { text: 'B' },
            skipAnimation: true,
          });
          said = '';
          timeline.to(z, { v: 5, duration, onComplete: say('z') });
          if (pauses) timeline.pause();
        };
        const graphic: ReturnType<typeof element> = element(
          () =>
            ({
              render() {},
              take() {
                timeline = gsap
                  .timeline({
                    repeat: 2,
                    yoyo,
                    onRepeat: say('R'),
                    onComplete: say('E'),
                  })
                  .add(
                    gsap
                      .timeline({ repeat: 1, yoyo: true })
                      .fromTo(x, from, { ...to, onComplete: act })
                  )
                  .fromTo(y, from, {
                    ...to,
                    duration: 0.1,
                    onComplete: say('y'),
                  });
                return timeline;
              },
              update: () => ({}),
            }) as unknown as GsapHooks<any, any>,
          { supportsNonRealTime: false }
        );
        await graphic.load({
          renderType: 'realtime',
          renderCharacteristics: {},
        });
        void graphic.playAction({});
        await settle();
        for (let i = 0; i < 80 && !answer; i++) await run(1);
        expect((await answer)?.statusCode).toBe(200);
        await run(5);
        if (pauses) timeline!.play();
        await run(300);
        expect([said, onRoot(), page]).toEqual([yoyo ? back : plain, 0, []]);
      }
    }
  );
});

// Its own onComplete runs at 0, which is its end.
describe('a skipped action by the onComplete of a take without a length, which then adds an animation that is on its way (item 398)', () => {
  test.each([
    ['update', 'a tween'],
    ['update', 'a timeline'],
    ['stop', 'a tween'],
    ['stop', 'a timeline'],
  ] as const)('%s, %s: that plays on, and settles', async (action, what) => {
    const [x, y] = [{ v: 0 }, { v: 0 }];
    let [ends, played, settled] = [0, 0, false];
    let answer: ReturnType<typeof graphic.stopAction> | undefined;
    const vars = {
      v: 5,
      duration: 0.3,
      ease: 'none',
      onComplete: () => void played++,
    };
    const graphic: ReturnType<typeof element> = element(
      () =>
        ({
          render() {},
          take() {
            const other =
              what === 'a tween'
                ? gsap.to(y, vars)
                : gsap.timeline().to(y, vars);
            void other.then(() => void (settled = true));
            const timeline: gsap.core.Timeline = gsap.timeline({
              onComplete() {
                if (ends++) return;
                const options = { skipAnimation: true };
                answer =
                  action === 'stop'
                    ? graphic.stopAction(options)
                    : graphic.updateAction({ data: { text: 'B' }, ...options });
                timeline.add(other);
              },
            });
            return timeline.set(x, { v: 1 });
          },
          update: () => ({}),
          rest: () => [[x, { v: 0 }]],
        }) as unknown as GsapHooks<any, any>,
      { supportsNonRealTime: false }
    );
    await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
    const play = graphic.playAction({});
    await settle();
    for (let i = 0; i < 5 && !answer; i++) await run(1);
    expect((await play)?.statusCode).toBe(200);
    expect((await answer)?.statusCode).toBe(200);
    await run(5);
    expect(y.v).toBeGreaterThan(1);
    expect(y.v).toBeLessThan(4);
    await run(20);
    expect([x.v, y.v, played, settled, onRoot(), page]).toEqual([
      action === 'stop' ? 0 : 1,
      5,
      1,
      true,
      0,
      [],
    ]);
  });
});

describe('a take that its own onComplete plays again, before it calls an action (item 398)', () => {
  test.each<[string, (it: gsap.core.Timeline, y: { v: number }) => void]>([
    ['restart()', (it) => void it.restart()],
    ['seek()', (it) => void it.seek(0.1)],
    ['.to()', (it, y) => void it.to(y, { v: 5, duration: 0.2 })],
  ])('%s: it ends once more, and is off the root', async (how, again) => {
    for (const repeat of [0, 1, 2, 3]) {
      for (const action of ['stop', 'update'] as const) {
        const [x, y] = [{ v: 0 }, { v: 0 }];
        let ends = 0;
        let answer: ReturnType<typeof graphic.stopAction> | undefined;
        const graphic: ReturnType<typeof element> = element(
          () =>
            ({
              render() {},
              take() {
                const timeline: gsap.core.Timeline = gsap
                  .timeline({
                    repeat,
                    onComplete() {
                      if (ends++) return;
                      again(timeline, y);
                      const options = { skipAnimation: true };
                      answer =
                        action === 'stop'
                          ? graphic.stopAction(options)
                          : graphic.updateAction({
                              data: { a: 1 },
                              ...options,
                            });
                    },
                  })
                  .fromTo(x, { v: 2 }, { v: 1, duration: 0.3, ease: 'none' });
                return timeline;
              },
              rest: () => [
                [x, { v: 0 }],
                [y, { v: 0 }],
              ],
            }) as unknown as GsapHooks<any, any>,
          { supportsNonRealTime: false }
        );
        await graphic.load({
          renderType: 'realtime',
          renderCharacteristics: {},
        });
        const played = graphic.playAction({});
        await settle();
        await run(80);
        const which = `${how} ${repeat} ${action}`;
        expect([which, ends, onRoot()]).toEqual([which, 2, 0]);
        expect([
          (await played)?.statusCode,
          (await answer)?.statusCode,
          page,
        ]).toEqual([200, 200, []]);
        expect(x.v).toBe(action === 'stop' ? 0 : 1);
      }
    }
  });
});

describe('finish() of a handle, by a callback of its timeline', () => {
  /** `x` from 0 to 1 in each round, and `act` at the end of the first one. */
  const handed = (
    act: (timeline: gsap.core.Timeline, finish: () => void) => void,
    vars: gsap.TimelineVars = { repeat: 1 }
  ) => {
    const x = { v: 0 };
    const log: string[] = [];
    let done = false;
    const timeline: gsap.core.Timeline = gsap
      .timeline({
        onRepeat: () => log.push('repeat'),
        onComplete: () => log.push('complete'),
        ...vars,
      })
      .to(x, {
        v: 1,
        duration: 0.3,
        ease: 'none',
        onComplete() {
          if (done) return;
          done = true;
          act(timeline, () => handle.finish());
        },
      });
    const handle = timelineHandle(timeline);
    void handle.finished.then(() => log.push('settled'));
    return { timeline, x, log };
  };

  // The second is item 400: its action was never answered.
  test.each([
    ['', false],
    [', backwards and with repeatRefresh', true],
  ])(
    'first called in the draw that ends the timeline after a stall%s: it ends in that frame',
    async (_, back) => {
      // Counted in the stalled frame only.
      let updates = NaN;
      const x = { v: 0 };
      const log: string[] = [];
      const end = () => log.push('end');
      const timeline = gsap
        .timeline({
          repeat: 1,
          repeatRefresh: back,
          // The second in one frame is of the adapter's own draw at the end.
          onUpdate: () => void (++updates === 2 && handle.finish()),
          onComplete: end,
          onReverseComplete: end,
        })
        .fromTo(
          x,
          { v: 2 },
          { v: 1, duration: 0.3, ease: 'none', immediateRender: false }
        );
      if (back) timeline.totalProgress(1, true).reverse();
      const handle = timelineHandle(timeline);
      let settled = false;
      void handle.finished.then(() => (settled = true));
      await run(2);
      updates = 0;
      await run(1, 700);
      expect(updates).toBeGreaterThanOrEqual(2);
      expect([log, settled]).toEqual([['end'], true]);
      expect([x.v, onRoot()]).toEqual([back ? 2 : 1, 0]);
      await run(10);
      expect(log).toEqual(['end']);
      expect(x.v).toBe(back ? 2 : 1);
    }
  );

  // The draw at its end calls that callback too, which calls finish() in it.
  test('by every call of a callback, with repeatRefresh: it ends once', async () => {
    for (const [repeat, stall] of [
      [1, 20],
      [2, 350],
      [3, 700],
    ]) {
      const log: string[] = [];
      const x = { v: 0 };
      const timeline = gsap
        .timeline({
          repeat,
          repeatRefresh: true,
          onComplete: () => log.push('complete'),
        })
        .fromTo(
          x,
          { v: 2 },
          { v: 1, duration: 0.3, onComplete: () => handle.finish() }
        );
      const handle = timelineHandle(timeline);
      void handle.finished.then(() => log.push('settled'));
      await run(6);
      await run(1, stall);
      await run(20);
      expect(log).toEqual(['complete', 'settled']);
      expect([x.v, onRoot()]).toEqual([1, 0]);
    }
  });

  test('paused by the callback then: it has ended, and stays where it is', async () => {
    const { timeline, x, log } = handed((it, finish) => {
      finish();
      it.pause();
    });
    await run(6);
    await run(1, 350);
    expect(log).toEqual(['repeat', 'complete', 'settled']);
    await run(10);
    expect(log).toHaveLength(3);
    expect([x.v, timeline.totalProgress(), timeline.paused()]).toEqual([
      1,
      1,
      true,
    ]);
  });

  test.each<[string, (it: gsap.core.Timeline) => void, number]>([
    ['restarted', (it) => it.restart(), 0],
    ['sought', (it) => it.totalTime(0.1), 0.1],
  ])('%s by the callback then: it plays on from there', async (_, act, at) => {
    const { timeline, x, log } = handed((it, finish) => {
      finish();
      act(it);
    });
    await run(6);
    await run(1, 350);
    // GSAP goes on with the repeat it was at, and that frame may be drawn on.
    expect(log).toEqual(['repeat']);
    expect(timeline.totalProgress()).toBeLessThan(1);
    await run(1);
    expect(timeline.totalTime()).toBeCloseTo(at + 0.02, 5);
    expect(x.v).toBeCloseTo((at + 0.02) / 0.3, 5);
    await run(40);
    expect(log.slice(-2)).toEqual(['complete', 'settled']);
    expect(log.filter((each) => each === 'complete')).toHaveLength(1);
    expect(x.v).toBe(1);
  });

  // It has gone nowhere else, so it ends as asked.
  test.each<[string, boolean, (it: gsap.core.Timeline) => void]>([
    ['past its end', false, (it) => void it.totalTime(99)],
    ['to before its start, backwards', true, (it) => void it.totalTime(-5)],
    [
      'to its end, one round shorter',
      false,
      (it) => void it.repeat(0).totalProgress(1),
    ],
  ])(
    'moved %s by the callback then: it ends once, off the root',
    async (_, back, move) => {
      const x = { v: 0 };
      let [asked, ends, settled] = [false, 0, false];
      let handle: ReturnType<typeof timelineHandle> | undefined;
      const act = () => {
        if (asked || !handle) return;
        asked = true;
        handle.finish();
        move(timeline);
      };
      const end = () => void ends++;
      const timeline = gsap
        .timeline({ repeat: 1, onComplete: end, onReverseComplete: end })
        .fromTo(
          x,
          { v: 2 },
          {
            v: 1,
            duration: 0.3,
            ease: 'none',
            immediateRender: false,
            onComplete: act,
            onReverseComplete: act,
          }
        );
      if (back) timeline.totalProgress(1, true).reverse();
      handle = timelineHandle(timeline);
      void handle.finished.then(() => (settled = true));
      await run(8);
      await run(1, 350);
      for (let i = 0; i < 10; i++) {
        expect([asked, x.v, ends, settled, onRoot()]).toEqual([
          true,
          back ? 2 : 1,
          1,
          true,
          0,
        ]);
        await run(1);
      }
    }
  );

  test('killed by the callback then: it never ends, and draws nothing more', async () => {
    const { x, log } = handed((it, finish) => {
      finish();
      it.kill();
    });
    await run(6);
    await run(1, 350);
    const value = x.v;
    await run(10);
    expect(log).not.toContain('complete');
    expect([x.v, onRoot()]).toEqual([value, 0]);
  });

  test('turned round by the callback then: it plays back, and is not drawn at its end', async () => {
    const { x, log } = handed((it, finish) => {
      finish();
      it.reverse();
    });
    await run(6);
    await run(1, 350);
    // Where GSAP's repeat went on to.
    expect(x.v).toBeCloseTo(0.17 / 0.3, 5);
    await run(1);
    expect(x.v).toBeCloseTo(0.28 / 0.3, 5);
    await run(40);
    expect(log).not.toContain('complete');
    expect([x.v, onRoot()]).toEqual([0, 0]);
  });

  // Code without types may return one.
  test('of a tween instead of a timeline: it ends, without an error', async () => {
    for (const from of ['onUpdate', 'onComplete'] as const) {
      const x = { v: 0 };
      let calls = 0;
      const tween = gsap.to(x, {
        v: 1,
        duration: 0.3,
        [from]: () => void (++calls === 1 && handle.finish()),
      });
      const handle = timelineHandle(tween as unknown as gsap.core.Timeline);
      await run(20);
      await handle.finished;
      expect([x.v, onRoot(), page]).toEqual([1, 0, []]);
    }
  });

  // As after a finish() outside a draw.
  test('made longer by the callback then: what was added is played, and what it wrote stays', async () => {
    for (const from of ['child', 'own'] as const) {
      const [x, y] = [{ v: 0 }, { v: 0 }];
      let [asked, ends, updates] = [false, 0, 0];
      const act = (which: string) => {
        if (which !== from || asked) return;
        asked = true;
        handle.finish();
        y.v = 9;
        timeline.to(x, { v: 5, duration: 0.2, ease: 'none' });
      };
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          onUpdate: () => void updates++,
          onComplete() {
            ends++;
            act('own');
          },
        })
        .to(y, { v: 1, duration: 0.3 })
        .to(
          x,
          {
            v: 1,
            duration: 0.3,
            ease: 'none',
            onComplete: () => act('child'),
          },
          0
        );
      const handle = timelineHandle(timeline);
      await run(14);
      expect([asked, x.v]).toEqual([false, expect.closeTo(0.28 / 0.3, 5)]);
      const drawn = updates;
      await run(1);
      expect([asked, x.v, y.v]).toEqual([true, 1, 9]);
      // That of the frame, and that of finish().
      expect(updates - drawn).toBeLessThanOrEqual(2);
      let before = 1;
      for (let i = 0; i < 9; i++) {
        await run(1);
        expect(x.v - before).toBeGreaterThan(0);
        expect(x.v - before).toBeLessThan(0.5);
        before = x.v;
      }
      await run(5);
      // It ends once more, if it had ended.
      expect([x.v, y.v, ends, onRoot()]).toEqual([
        5,
        9,
        from === 'own' ? 2 : 1,
        0,
      ]);
    }
  });

  test('made longer by the callback of a nested one that repeats: that one is at its end', async () => {
    // As a second thing is added, GSAP seeks the timeline to where it is.
    for (const longer of ['to', 'call, to', 'set, to', 'repeat'] as const) {
      const [x, y] = [{ v: 0 }, { v: 0 }];
      let asked = false;
      const timeline = gsap.timeline().add(
        gsap
          .timeline({
            repeat: 1,
            onRepeat() {
              asked = true;
              handle.finish();
              if (longer === 'repeat')
                return void timeline.repeat(1).yoyo(true);
              if (longer === 'call, to') timeline.call(() => {});
              if (longer === 'set, to') timeline.set(y, { v: 1 });
              timeline.to(y, { v: 5, duration: 0.2 });
            },
          })
          .fromTo(x, { v: 2 }, { v: 1, duration: 0.3, ease: 'none' })
      );
      const handle = timelineHandle(timeline);
      await run(15);
      expect(asked).toBe(false);
      for (let i = 0; i < 30; i++) {
        await run(1);
        expect([asked, x.v]).toEqual([true, 1]);
      }
      expect([y.v, onRoot()]).toEqual([longer === 'repeat' ? 0 : 5, 0]);
    }
  });

  // The yoyo inside it is part way when the callback runs.
  const yoyoInYoyo = (repeat: number, first = () => {}) => {
    const [x, y] = [{ v: 0 }, { v: 0 }];
    let rounds = 0;
    const act = () => {
      if (++rounds !== 2) return;
      handle.finish();
      first();
      timeline.to(y, { v: 5, duration: 0.1 });
    };
    const from = { v: 2 };
    const to = { v: 1, duration: 0.3, immediateRender: false, onComplete: act };
    const timeline = gsap
      .timeline({ repeat, yoyo: true })
      .add(gsap.timeline({ repeat: 1, yoyo: true }).fromTo(x, from, to));
    const handle = timelineHandle(timeline);
    const acted = async () => {
      for (let i = 0; i < 80 && rounds < 2; i++) await run(1);
      expect(rounds).toBe(2);
    };
    return { timeline, x, y, acted };
  };

  test('a yoyo in a longer timeline, made longer by the callback then: it is drawn at its start, where it ended', async () => {
    const { timeline, x, acted } = yoyoInYoyo(1);
    gsap.timeline().add(timeline).to({}, { duration: 9 });
    await acted();
    expect([x.v, timeline.time()]).toEqual([2, 0]);
  });

  test('a yoyo that ends at its end, made longer by the callback then: it plays what was added', async () => {
    const { y, acted } = yoyoInYoyo(2);
    await acted();
    expect(y.v).toBe(0);
    await run(30);
    expect([y.v, onRoot()]).toEqual([5, 0]);
  });

  test('a yoyo that a callback leaves with one round, and makes longer: it is drawn at 0, where it ended', async () => {
    const { timeline, x, acted } = yoyoInYoyo(
      1,
      () => void timeline.repeat(0).to({}, { duration: 1 })
    );
    await acted();
    expect([x.v, timeline.time()]).toEqual([2, 0]);
  });

  // Where its end was is part way through a round then.
  test('given more rounds by the callback then, each shorter than before: it is drawn at the end of the round it ended in', async () => {
    const x = { v: 0 };
    let rounds = 0;
    const act = () => {
      if (++rounds !== 2) return;
      handle.finish();
      timeline.remove(filler).repeat(6).pause();
    };
    const to = {
      v: 1,
      duration: 0.21,
      immediateRender: false,
      onComplete: act,
    };
    const filler = gsap.to({}, { duration: 0.6 });
    const timeline: gsap.core.Timeline = gsap
      .timeline({ repeat: 1, repeatDelay: 0.1 })
      .add(filler)
      .add(gsap.timeline({ repeat: 1, yoyo: true }).fromTo(x, { v: 2 }, to), 0);
    const handle = timelineHandle(timeline);
    for (let i = 0; i < 80 && rounds < 2; i++) await run(1);
    expect([rounds, x.v, timeline.time()]).toEqual([2, 2, 0.42]);
  });

  test('without a length but with a repeatDelay, given an animation on its way by its own onComplete: that has as many callbacks as after a finish() outside the draw', async () => {
    const log = async (inside: boolean) => {
      gsap.globalTimeline.clear();
      const said: string[] = [];
      const add = () => {
        const say = (what: string) => () => void said.push(what);
        const callbacks = {
          onComplete: say('end'),
          onReverseComplete: say('start'),
        };
        const other = gsap.to({ v: 0 }, { v: 5, duration: 0.3, ...callbacks });
        timeline.add(other.totalProgress(0.3, true));
      };
      let ends = 0;
      const timeline: gsap.core.Timeline = gsap.timeline({
        repeat: 2,
        repeatDelay: 0.1,
        yoyo: true,
        onComplete() {
          if (ends++) return;
          handle.finish();
          if (inside) add();
        },
      });
      const handle = timelineHandle(timeline);
      for (let i = 0; i < 20 && !ends; i++) await run(1);
      if (!inside) add();
      await run(80);
      return [ends, said, onRoot()];
    };
    const outside = await log(false);
    expect(outside).toEqual([2, ['end', 'start', 'end'], 0]);
    expect(await log(true)).toEqual(outside);
  });

  test('given another round by the callback then: it plays that', async () => {
    const { timeline, x, log } = handed(
      (it, finish) => {
        finish();
        it.repeat(1);
      },
      { repeat: 0 }
    );
    await run(16);
    expect(log).not.toContain('complete');
    expect(timeline.totalProgress()).toBeLessThan(0.7);
    await run(20);
    expect(log.slice(-2)).toEqual(['complete', 'settled']);
    expect(log.filter((each) => each === 'complete')).toHaveLength(1);
    expect([x.v, onRoot()]).toEqual([1, 0]);
  });

  test('in a seek that throws after it: the caller gets the error, and it has ended', async () => {
    const { timeline, x, log } = handed((_, finish) => {
      finish();
      throw new Error('boom');
    });
    await run(3);
    expect(() => timeline.totalTime(0.4)).toThrow('boom');
    expect(log).toEqual(['complete']);
    expect([x.v, onRoot()]).toEqual([1, 0]);
    await run(10);
    expect(log).toEqual(['complete', 'settled']);
    expect(page).toEqual([]);
  });

  test('in a seek that throws after it, and so does the draw at its end: the caller gets the first, the page the second', async () => {
    let ends = 0;
    const timeline: gsap.core.Timeline = gsap
      .timeline({
        repeat: 1,
        onComplete() {
          ends++;
          throw new Error('second');
        },
      })
      .to(
        { v: 0 },
        {
          v: 1,
          duration: 0.3,
          onComplete() {
            handle.finish();
            throw new Error('first');
          },
        }
      );
    const handle = timelineHandle(timeline);
    await run(3);
    expect(() => timeline.totalTime(0.4)).toThrow('first');
    expect([page, ends]).toEqual([['second'], 1]);
  });

  // An ended timeline that nobody waits for isn't one that has ended now.
  test('on a second play, with the handle of the first: it ends once more', async () => {
    let [ends, armed] = [0, false];
    const x = { v: 0 };
    const timeline: gsap.core.Timeline = gsap
      .timeline({ repeat: 1, onComplete: () => void ends++ })
      .to(x, {
        v: 1,
        duration: 0.3,
        onComplete() {
          if (armed) handle.finish();
          armed = false;
        },
      });
    const handle = timelineHandle(timeline);
    handle.finish();
    await handle.finished;
    timeline.restart();
    let settled = false;
    void timeline.then(() => (settled = true));
    [ends, armed] = [0, true];
    await run(6);
    await run(1, 350);
    expect([ends, settled, x.v, onRoot()]).toEqual([1, true, 1, 0]);
    await run(10);
    expect(ends).toBe(1);
  });

  /**
   * The returned timeline has one in it that repeats, whose onRepeat calls
   * finish() and then `act`: it has ended then, the one in it hasn't.
   */
  const inside = (
    act: (timeline: gsap.core.Timeline) => void,
    later = false
  ) => {
    const writes: number[] = [];
    const z = { v: 0 };
    let [value, acts, throws] = [0, 0, false];
    const x = {
      get v() {
        return value;
      },
      set v(next: number) {
        if (acts) writes.push(+next.toFixed(3));
        if (throws && next === 1) {
          throws = false;
          throw new Error('boom');
        }
        value = next;
      },
    };
    const timeline: gsap.core.Timeline = gsap.timeline();
    // One that is put in after its handle was made doesn't catch by itself.
    const early = later ? timelineHandle(timeline) : undefined;
    timeline.add(
      gsap
        .timeline({
          repeat: 1,
          onRepeat() {
            if (acts) return;
            handle.finish();
            act(timeline);
            acts++;
          },
        })
        .fromTo(
          x,
          { v: 0 },
          { v: 1, duration: 0.3, ease: 'none', immediateRender: false }
        )
        .to(z, { v: 1, duration: 0.3 }, 0)
    );
    const handle = early ?? timelineHandle(timeline);
    return { timeline, x, z, writes, throwAtEnd: () => void (throws = true) };
  };

  test('killed by the callback when it has ended already: it is not drawn at its end', async () => {
    const { x, writes } = inside((it) => it.kill());
    await run(6);
    await run(1, 350);
    // GSAP goes on with the round it was at, and no more.
    expect(writes.at(-1)).toBe(0.567);
    expect(writes).not.toContain(1);
    await run(10);
    expect(x.v).toBeCloseTo(0.17 / 0.3, 5);
  });

  test.each([
    ["on GSAP's root", false, false],
    ["in a host's timeline", true, false],
    ["in a host's timeline, by one that was put in it later", true, true],
  ])(
    'an error as it is drawn at its end again, %s: to the page, and what comes after it is drawn',
    async (_, hosted, later) => {
      const it = inside(() => it.throwAtEnd(), later);
      const y = { v: 0 };
      const after = gsap.to(y, { v: 1, duration: 1, ease: 'none' });
      if (hosted) gsap.timeline().add(it.timeline, 0).add(after, 0);
      await run(6);
      expect(() => tick(350)).not.toThrow();
      expect(page).toEqual(['boom']);
      expect(y.v).toBeCloseTo(0.47, 5);
      // Also what comes after it in the returned one, if that is guarded.
      if (!later) expect(it.z.v).toBe(1);
      await run(10);
      expect(page).toEqual(['boom']);
      expect(y.v).toBeCloseTo(0.67, 5);
    }
  );

  // That draw counts as one of a frame, whose errors go to the page: only it.
  test("after that draw in a host's timeline, an error in a seek of the host's goes to its caller", async () => {
    const it = inside(() => {});
    const host = gsap.timeline().add(it.timeline, 0);
    await run(6);
    await run(1, 350);
    expect(it.x.v).toBe(1);
    host.totalTime(0.1);
    it.throwAtEnd();
    expect(() => host.totalTime(0.6)).toThrow('boom');
    expect(page).toEqual([]);
  });
});

/** A callback skips it to its end and pauses it, and its onComplete throws. */
const pausedAndThrows = (repeat: number) => {
  let [ends, calls] = [0, 0];
  const timeline: gsap.core.Timeline = gsap
    .timeline({
      repeat,
      onComplete() {
        ends++;
        throw new Error('own');
      },
    })
    .to(
      {},
      {
        duration: 0.3,
        onComplete() {
          if (calls++) return;
          it.handle!.finish();
          timeline.pause();
        },
      }
    );
  const it = {
    timeline,
    handle: undefined as ReturnType<typeof timelineHandle> | undefined,
    ends: () => ends,
  };
  return it;
};

/**
 * For a timeline's own end callback that throws, after another has skipped the
 * timeline and paused it. In vars that are frozen or sealed, in which it isn't
 * configurable, or that inherit it and aren't extensible, the adapter can't
 * note that GSAP calls it, and it runs twice. It is to run once, as it does in
 * vars that are `open`. `body` expects that it runs `times` times, and that the
 * handle settles.
 */
const once =
  (open = false, actual = 2) =>
  (name: string, body: (times: number) => Promise<void>) => {
    (open ? test : test.fails)(`${name}: it runs once`, () => body(1));
    if (!open) test(`${name}: it runs ${actual} times`, () => body(actual));
  };
/** What the page gets of that. */
const owns = (times: number) => Array<string>(times).fill('own');

/** Closes vars that inherit their end callbacks. */
const inheriting = (vars: gsap.TimelineVars) => {
  const above: gsap.TimelineVars = {};
  for (const key of ['onComplete', 'onReverseComplete'] as const) {
    if (!vars[key]) continue;
    above[key] = vars[key];
    delete vars[key];
  }
  Object.setPrototypeOf(vars, above);
  Object.preventExtensions(vars);
};

/** Vars whose onComplete a copy of them doesn't get. */
const hidden = (onComplete: gsap.Callback): gsap.TimelineVars =>
  Object.defineProperty({}, 'onComplete', {
    configurable: true,
    enumerable: false,
    value: onComplete,
    writable: true,
  });

/** Vars that inherit a getter and a setter: that keeps what it is given. */
const keeping = (own: gsap.Callback): gsap.TimelineVars => {
  let kept: gsap.Callback | undefined = own;
  return Object.create({
    get onComplete() {
      return kept;
    },
    set onComplete(value) {
      kept = value;
    },
  });
};

/**
 * Vars that inherit a getter and a setter: that defines what it is given, or
 * `other`, on the vars, and a copy of them doesn't get it.
 */
const defining = (
  own: gsap.Callback,
  configurable: boolean,
  other?: gsap.Callback
): gsap.TimelineVars =>
  Object.create({
    get onComplete() {
      return own;
    },
    set onComplete(value) {
      Object.defineProperty(this, 'onComplete', {
        configurable,
        enumerable: false,
        value: other ?? value,
        writable: true,
      });
    },
  });

describe("a take's own onComplete, as a callback skips it to its end", () => {
  test.each([0, 1])(
    'throws, after the callback paused it: it runs once (repeat: %i)',
    async (repeat) => {
      const it = pausedAndThrows(repeat);
      const settled = vi.fn();
      it.handle = timelineHandle(it.timeline);
      void it.handle.finished.then(settled);
      await run(40);
      expect([it.ends(), page]).toEqual([1, ['own']]);
      expect(settled).toHaveBeenCalledOnce();
    }
  );

  test('calls it and throws: a function that waits and throws too is called once', async () => {
    let [ends, calls] = [0, 0];
    const timeline = gsap
      .timeline({
        onComplete() {
          ends++;
          handle.finish();
          throw new Error('own');
        },
      })
      .to({}, { duration: 0.3 });
    const handle = timelineHandle(timeline);
    void timeline.then(() => {
      calls++;
      throw new Error('waiter');
    });
    await run(30);
    await handle.finished;
    expect([ends, calls, onRoot()]).toEqual([1, 1, 0]);
    expect(page).toEqual(['own', 'waiter']);
  });

  test('is in vars that are frozen: it runs once', async () => {
    let [ends, calls] = [0, 0];
    const timeline = gsap
      .timeline(Object.freeze({ onComplete: () => void ends++ }))
      .to({}, { duration: 0.2, onComplete: () => calls++ || handle.finish() })
      .to({}, { duration: 0.4 });
    const handle = timelineHandle(timeline);
    await run(20);
    await handle.finished;
    expect([ends, onRoot(), page]).toEqual([1, 0, []]);
  });

  // In the long frame GSAP draws both to their ends.
  test.each([
    [undefined, 20],
    [undefined, 350],
    [{}, 20],
    [{}, 350],
  ])(
    'is also that of one in it, with the same vars, which skips it: it runs for both (callbackScope: %o, a frame of %i ms)',
    async (callbackScope, ms) => {
      let ends = 0;
      const vars: gsap.TimelineVars = {
        repeat: 1,
        ...(callbackScope && { callbackScope }),
        onComplete() {
          if (ends++) return;
          handle.finish();
          timeline.pause();
        },
      };
      const timeline = gsap
        .timeline(vars)
        .add(gsap.timeline(vars).to({}, { duration: 0.1 }))
        .to({}, { duration: 0.2 }, 0);
      const handle = timelineHandle(timeline);
      await run(3);
      await run(1, ms);
      await run(20);
      await handle.finished;
      expect([ends, page]).toEqual([2, []]);
    }
  );

  // Both are called with the same `this`, as the take is at its end already.
  test.each(['timeline', 'tween'])(
    'is also that of a %s in it, with the same callbackScope, which skips it in a frame over both ends',
    async (kind) => {
      let ends = 0;
      const settled = vi.fn();
      const vars = {
        duration: 0.1,
        callbackScope: {},
        onComplete: () => void (ends++ || handle.finish()),
      };
      const timeline = gsap
        .timeline(vars)
        .add(
          kind === 'tween'
            ? gsap.to({}, vars)
            : gsap.timeline(vars).to({}, { duration: 0.1 })
        )
        .to({}, { duration: 0.2 }, 0);
      const handle = timelineHandle(timeline);
      void handle.finished.then(settled);
      await run(3);
      await run(1, 150);
      await run(20);
      expect([ends, onRoot(), page]).toEqual([2, 0, []]);
      expect(settled).toHaveBeenCalledOnce();
    }
  );

  test.each(['finish()', 'an update'])(
    'is also that of one in the take of a graphic, with the same callbackScope, and calls %s: the play is answered',
    async (what) => {
      let ends = 0;
      let take!: gsap.core.Timeline;
      let handle: ReturnType<typeof timelineHandle> | undefined;
      const x = { v: 0 };
      const graphic = element(
        (): GsapHooks<any, any> => ({
          render() {},
          rest: () => [[x, { v: 0 }]],
          take() {
            const vars = {
              callbackScope: {},
              onComplete() {
                if (ends++) return;
                if (handle) handle.finish();
                else
                  void graphic.updateAction({ data: {}, skipAnimation: true });
              },
            };
            take = gsap
              .timeline(vars)
              .add(gsap.timeline(vars).to({}, { duration: 0.1 }))
              .to(x, { v: 1, duration: 0.2 }, 0);
            if (what === 'finish()') handle = timelineHandle(take);
            return take;
          },
          update: () => ({}),
        }),
        { supportsNonRealTime: false }
      );
      await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
      const answered = vi.fn();
      void Promise.resolve(graphic.playAction({})).then(answered);
      await settle();
      await run(3);
      await run(1, 150);
      await run(20);
      expect(answered).toHaveBeenCalledOnce();
      expect([ends, x.v, take.parent, page]).toEqual([2, 1, null, []]);
    }
  );

  // Put in after the handle was made, so only `this` tells it from the take.
  test.each([undefined, {}])(
    'is also that of one put in it later, with the same vars, which skips it: it runs for both (callbackScope: %o)',
    async (callbackScope) => {
      let ends = 0;
      const vars = {
        ...(callbackScope && { callbackScope }),
        onComplete: () => void (ends++ || handle.finish()),
      };
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      timeline.add(gsap.timeline(vars).to({}, { duration: 0.1 }), 0);
      await run(3);
      await run(1, 150);
      await run(20);
      await handle.finished;
      expect([ends, onRoot(), page]).toEqual([2, 0, []]);
    }
  );

  // GSAP says of a paused take that it isn't active, as of one that has ended.
  describe.each(['tween', 'timeline'])('is also that of a %s', (kind) => {
    test.each<
      [string, object, boolean, ((take: gsap.core.Timeline) => void)?, number?]
    >([
      [
        'in it, with the same vars and callbackScope',
        { callbackScope: {} },
        false,
      ],
      [
        'in it, with the same vars and callbackScope, in a frame over both ends',
        { callbackScope: {} },
        false,
        undefined,
        350,
      ],
      ['put in it later, with the same vars', {}, true],
      [
        'put in it later, with the same vars and callbackScope',
        { callbackScope: {} },
        true,
      ],
      [
        'put in it later, with the same vars and callbackScope, in a frame over both ends',
        { callbackScope: {} },
        true,
        undefined,
        350,
      ],
      [
        'put in it later, with the same vars and callbackScope, with timeScale(0)',
        { callbackScope: {} },
        true,
        (take) => void take.timeScale(0),
      ],
    ])(
      '%s, which pauses it and then skips it: it runs for both',
      async (_, scope, later, hold = (take) => void take.pause(), ms = 150) => {
        let [ends, paused] = [0, false];
        const vars: gsap.TimelineVars = {
          ...scope,
          duration: 0.1,
          // With one, GSAP doesn't draw the timeline to its end in that frame.
          repeat: kind === 'tween' ? 1 : 0,
          onUpdate() {
            if (paused || timeline.time() < 0.1) return;
            paused = true;
            hold(timeline);
          },
          onComplete: () => void (ends++ || handle.finish()),
        };
        const timeline = gsap.timeline(vars).to({}, { duration: 0.25 });
        const put = () =>
          timeline.add(
            kind === 'tween'
              ? gsap.to({}, vars)
              : gsap.timeline(vars).to({}, { duration: 0.1 }),
            0
          );
        if (!later) put();
        const handle = timelineHandle(timeline);
        if (later) put();
        await run(4);
        await run(1, ms);
        await run(20);
        await handle.finished;
        expect([ends, page]).toEqual([2, []]);
      }
    );
  });

  test.each(['timeline', 'tween'])(
    'is also that of a %s put in it later, with the same callbackScope, which holds it, lets it go and skips it: it runs for both',
    async (kind) => {
      let [ends, held] = [0, false];
      const settled = vi.fn();
      const vars = {
        callbackScope: {},
        duration: 0.1,
        onUpdate() {
          if (held || timeline.time() < 0.1) return;
          held = true;
          timeline.timeScale(0);
        },
        onComplete() {
          if (ends++) return;
          timeline.timeScale(1);
          handle.finish();
        },
      };
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 }, 0);
      const handle = timelineHandle(timeline);
      void handle.finished.then(settled);
      timeline.add(
        kind === 'tween'
          ? gsap.to({}, vars)
          : gsap.timeline(vars).to({}, { duration: 0.1 }),
        0
      );
      await run(3);
      await run(1, 150);
      await run(20);
      expect([ends, onRoot(), page]).toEqual([2, 0, []]);
      expect(settled).toHaveBeenCalledOnce();
    }
  );

  // GSAP draws the tweens, which start in that frame, only as it is about to
  // call the take's own.
  test('is also that of a tween in it that GSAP draws just before it calls it, and throws, after a callback paused it: it runs once for each', async () => {
    const ends: string[] = [];
    const vars: gsap.TimelineVars = {
      x: 9,
      duration: 0.05,
      onComplete() {
        ends.push(ends.length ? 'own' : 'tween');
        if (ends.length > 1) throw new Error('own');
      },
    };
    // Others handed over, which the other tween draws to their ends.
    const others = [{ onComplete() {} }, {}].map((more) =>
      gsap.timeline({ onUpdate() {}, ...more }).to({}, { duration: 5 })
    );
    others.forEach((other) => timelineHandle(other));
    const onUpdate = () => others.forEach((other) => other.time(5));
    const timeline: gsap.core.Timeline = gsap
      .timeline(vars)
      .add(gsap.to({ x: 0 }, vars), 0.2)
      .to({ x: 0 }, { x: 9, duration: 0.05, onUpdate }, 0.2)
      .to(
        {},
        {
          duration: 0.05,
          lazy: false,
          onUpdate() {
            if (timeline.time() < 0.3 || timeline.paused()) return;
            handle.finish();
            timeline.pause();
          },
        },
        0.25
      );
    const handle = timelineHandle(timeline);
    await run(4);
    await run(1, 400);
    await run(20);
    await handle.finished;
    expect([ends, page]).toEqual([['tween', 'own'], ['own']]);
  });

  // The same `this`, but the take isn't at its end yet.
  test('is also that of one put in it later, with the same callbackScope, which skips it before its end: it runs for both', async () => {
    let ends = 0;
    const vars: gsap.TimelineVars = {
      repeat: 1,
      callbackScope: {},
      onComplete() {
        if (ends++) return;
        handle.finish();
        timeline.pause();
      },
    };
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    const handle = timelineHandle(timeline);
    timeline.add(gsap.timeline(vars).to({}, { duration: 0.1 }), 0);
    await run(40);
    await handle.finished;
    expect([ends, page]).toEqual([2, []]);
  });

  test('pauses it and throws, after a callback skipped it and held it: it runs once', async () => {
    let [ends, calls] = [0, 0];
    const timeline: gsap.core.Timeline = gsap
      .timeline({
        onComplete() {
          ends++;
          timeline.pause();
          throw new Error('own');
        },
      })
      .to(
        {},
        {
          duration: 0.2,
          onComplete() {
            if (calls++) return;
            handle.finish();
            timeline.timeScale(0);
          },
        }
      );
    const handle = timelineHandle(timeline);
    await run(40);
    await handle.finished;
    expect([ends, page]).toEqual([1, ['own']]);
  });

  // Ended there, a take that runs backwards isn't at its end.
  test.each([
    [false, 1],
    [true, 2],
  ])(
    'throws in a seek by a callback, which catches it, plays it and then skips it: the handle settles (backwards: %s)',
    async (back, count) => {
      let [ends, sought] = [0, false];
      const settled = vi.fn();
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          onUpdate() {
            if (sought || timeline.time() < 0.1) return;
            sought = true;
            expect(() => timeline.totalTime(0.3)).toThrow('own');
            timeline.play();
            handle.finish();
          },
          onComplete() {
            ends++;
            throw new Error('own');
          },
        })
        .to({}, { duration: 0.3 });
      if (back) timeline.totalProgress(1, true).reverse();
      const handle = timelineHandle(timeline);
      void handle.finished.then(settled);
      await run(40);
      expect(settled).toHaveBeenCalledOnce();
      expect([ends, onRoot(), page]).toEqual([count, 0, back ? ['own'] : []]);
    }
  );

  test.each([null, 0, ''])(
    'throws, after the callback paused it: it runs once, also with callbackScope: %o',
    async (callbackScope) => {
      const it = pausedAndThrows(0);
      Object.assign(it.timeline.vars, { callbackScope });
      it.handle = timelineHandle(it.timeline);
      await run(40);
      await it.handle.finished;
      expect([it.ends(), page]).toEqual([1, ['own']]);
    }
  );

  test.each([
    ['onStart', false],
    ['onComplete', false],
    ['onComplete', true],
  ])(
    'is in vars that its %s freezes: only an error of its own reaches the page (it throws: %s)',
    async (from, throws) => {
      let ends = 0;
      const freeze = () => void Object.freeze(timeline.vars);
      const own = () => {
        ends++;
        if (from === 'onComplete') freeze();
        if (throws) throw new Error('own');
      };
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          onComplete: own,
          ...(from === 'onStart' && { onStart: freeze }),
        })
        .to({}, { duration: 0.3 });
      const handle = timelineHandle(timeline);
      await run(40);
      await handle.finished;
      expect([ends, page]).toEqual([1, throws ? ['own'] : []]);
      expect(timeline.vars.onComplete).toBe(own);
      // Played again, it runs once more.
      timeline.restart();
      await run(40);
      expect([ends, onRoot()]).toEqual([2, 0]);
    }
  );

  describe.each<[string, (vars: object) => void]>([
    ['are frozen', Object.freeze],
    ['are sealed', Object.seal],
    ['inherit it, and are not extensible', inheriting],
  ])('in vars that %s', (_, close) => {
    once()('throws, after the callback paused it', async (times) => {
      const it = pausedAndThrows(0);
      const { vars } = it.timeline;
      const own = vars.onComplete;
      close(vars);
      it.handle = timelineHandle(it.timeline);
      await run(40);
      await it.handle.finished;
      expect([it.ends(), page]).toEqual([times, owns(times)]);
      expect(it.timeline.vars).toBe(vars);
      expect(vars.onComplete).toBe(own);
    });
  });

  test('is in vars that it shares with one in it, whose onUpdate freezes them: they have it after the draw', async () => {
    let ends = 0;
    const own = () => void ends++;
    const vars: gsap.TimelineVars = {
      onUpdate() {
        if (Object.isFrozen(vars)) return;
        // Set back, it is still theirs.
        vars.onComplete = vars.onComplete;
        Object.freeze(vars);
      },
      onComplete: own,
    };
    const timeline = gsap
      .timeline(vars)
      .add(gsap.timeline(vars).to({}, { duration: 0.1 }))
      .to({}, { duration: 0.2 });
    timelineHandle(timeline.getChildren(false, false)[0] as typeof timeline);
    const handle = timelineHandle(timeline);
    await run(3);
    expect(Object.isFrozen(vars)).toBe(true);
    expect(vars.onComplete).toBe(own);
    await run(20);
    await handle.finished;
    expect([ends, page]).toEqual([2, []]);
  });

  test('is one that its vars inherit: they have none of their own after the draw, and inherit from the same object', async () => {
    let ends = 0;
    const above = { onComplete: () => void ends++ };
    const vars = Object.create(above);
    const handle = timelineHandle(
      gsap.timeline(vars).to({}, { duration: 0.2 })
    );
    await run(5);
    expect(Object.hasOwn(vars, 'onComplete')).toBe(false);
    expect(Object.getPrototypeOf(vars)).toBe(above);
    await run(20);
    await handle.finished;
    expect([ends, onRoot(), page]).toEqual([1, 0, []]);
  });

  test('runs in a seek to its end by a callback, which turned it round and then skips it: its onReverseComplete runs', async () => {
    const calls: string[] = [];
    let turned = false;
    const timeline: gsap.core.Timeline = gsap
      .timeline({
        onUpdate() {
          if (turned || timeline.time() < 0.1) return;
          turned = true;
          timeline.reverse();
          timeline.totalTime(0.3);
          handle.finish();
        },
        onComplete: () => void calls.push('end'),
        onReverseComplete: () => void calls.push('start'),
      })
      .to({}, { duration: 0.3 });
    const handle = timelineHandle(timeline);
    await run(40);
    await handle.finished;
    expect([calls, page]).toEqual([['end', 'start'], []]);
  });

  test.each<[string, (vars: gsap.TimelineVars) => void, number, boolean]>([
    ['sets it back', (v) => void (v.onComplete = v.onComplete), 1, true],
    ['sets another', (v) => void (v.onComplete = () => {}), 0, false],
    [
      'sets another in some made from them',
      (v) => void (Object.create(v).onComplete = () => {}),
      1,
      true,
    ],
    ['deletes it', (v) => void delete v.onComplete, 0, false],
  ])(
    'is in vars where a callback %s: that holds after the draw',
    async (_, change, count, same) => {
      let ends = 0;
      const own = () => void ends++;
      const vars: gsap.TimelineVars = {
        onComplete: own,
        onStart: () => change(vars),
      };
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(5);
      const { value, writable, enumerable } =
        Object.getOwnPropertyDescriptor(vars, 'onComplete') ?? {};
      expect(value === own).toBe(same);
      if (value) expect([writable, enumerable]).toEqual([true, true]);
      await run(20);
      await handle.finished;
      expect([ends, onRoot(), page]).toEqual([count, 0, []]);
    }
  );

  // The other's own is called next, for another timeline.
  test.each([
    'with vars of its own',
    'with the same vars',
    'for a tween in it',
  ])(
    'is lent by its onStart to another timeline, %s, which its onUpdate then ends: it runs for both',
    async (kind) => {
      let [ends, sought] = [0, false];
      let other: gsap.core.Timeline | undefined;
      const settled = vi.fn();
      const vars: gsap.TimelineVars = {
        onStart() {
          if (other) return;
          const onComplete = timeline.eventCallback('onComplete');
          if (kind === 'for a tween in it') {
            other = gsap
              .timeline({ onComplete() {} })
              .to({}, { duration: 0.1, onComplete });
            timelineHandle(other);
          } else {
            other = gsap
              .timeline(kind === 'with the same vars' ? vars : { onComplete })
              .to({}, { duration: 0.1 });
          }
          other.pause();
        },
        onUpdate() {
          if (sought || timeline.time() < 0.1) return;
          sought = true;
          timeline.timeScale(0);
          other?.totalProgress(1);
        },
        onComplete() {
          if (ends++) return;
          timeline.timeScale(1);
          handle.finish();
        },
      };
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      void handle.finished.then(settled);
      await run(1, 350);
      await run(20);
      expect([ends, timeline.parent, page]).toEqual([2, null, []]);
      expect(settled).toHaveBeenCalledOnce();
    }
  );

  // GSAP has read the take's own as it draws the tween.
  const drawnBeforeItsOwn = (
    onUpdate: (
      vars: gsap.TimelineVars,
      timeline: () => gsap.core.Timeline
    ) => () => void
  ) => {
    let ends = 0;
    const vars: gsap.TimelineVars = {
      onComplete() {
        ends++;
        throw new Error('own');
      },
    };
    const timeline: gsap.core.Timeline = gsap
      .timeline(vars)
      .to(
        { x: 0 },
        { x: 9, duration: 0.05, onUpdate: onUpdate(vars, () => timeline) },
        0.2
      )
      .to(
        {},
        {
          duration: 0.05,
          lazy: false,
          onUpdate() {
            if (timeline.time() < 0.3 || timeline.paused()) return;
            handle.finish();
            timeline.pause();
          },
        },
        0.25
      );
    const handle = timelineHandle(timeline);
    return { handle, ends: () => ends };
  };

  test('throws, after a callback paused it, and a tween that GSAP draws just before seeks another timeline with the same vars: it runs once', async () => {
    const { handle, ends } = drawnBeforeItsOwn((vars) => {
      const other = gsap.timeline(vars).to({}, { duration: 5 });
      timelineHandle(other);
      return () => void other.time(1);
    });
    await run(4);
    await run(1, 400);
    await run(20);
    await handle.finished;
    expect([ends(), page]).toEqual([1, ['own']]);
  });

  // GSAP reads the callback before the tween does: which one it calls next,
  // nothing tells. It runs twice.
  test.fails(
    'throws, after a callback paused it, and a tween that GSAP draws just before looks it up: it runs once',
    async () => {
      const { handle, ends } = drawnBeforeItsOwn(
        (_, timeline) => () => void timeline().eventCallback('onComplete')
      );
      await run(4);
      await run(1, 400);
      await run(20);
      await handle.finished;
      expect(ends()).toBe(1);
    }
  );

  const open = () => {};
  const fixed = (vars: object) => {
    for (const key of Object.keys(vars)) {
      Object.defineProperty(vars, key, { configurable: false });
    }
  };
  describe.each<[string, (vars: object) => void, boolean]>([
    ['are sealed', Object.seal, false],
    ['its onStart seals', Object.seal, true],
    ['have none that can be configured', fixed, false],
  ])('is in vars that %s', (_, close, inDraw) => {
    test.each<
      [
        string,
        'onComplete' | 'onUpdate',
        (
          timeline: gsap.core.Timeline,
          vars: gsap.TimelineVars,
          to: () => void
        ) => void,
      ]
    >([
      [
        'sets another',
        'onComplete',
        (timeline, _, to) => void timeline.eventCallback('onComplete', to),
      ],
      [
        'sets another in the vars themselves',
        'onComplete',
        (_, vars, to) => void (vars.onComplete = to),
      ],
      [
        'sets another onUpdate',
        'onUpdate',
        (timeline, _, to) => void timeline.eventCallback('onUpdate', to),
      ],
    ])('and a callback %s: that one runs', async (_, name, change) => {
      const calls = new Set<string>();
      const other = () => void calls.add('other');
      const vars: gsap.TimelineVars = {
        onComplete() {},
        onUpdate() {},
        [name]: () => void calls.add('own'),
        onStart() {
          if (inDraw) close(vars);
          change(timeline, vars, other);
          expect(timeline.eventCallback(name)).toBe(other);
        },
      };
      if (!inDraw) close(vars);
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(20);
      await handle.finished;
      expect([[...calls], onRoot(), page]).toEqual([['other'], 0, []]);
      expect(timeline.vars).toBe(vars);
      expect(vars[name]).toBe(other);
    });

    test('and callbacks set another and then set it back, one now and one in a later draw: it runs', async () => {
      let ends = 0;
      const own = () => void ends++;
      let saved: gsap.Callback | undefined;
      const vars: gsap.TimelineVars = {
        onComplete: own,
        onUpdate() {
          if (timeline.time() < 0.1 || !saved) return;
          timeline.eventCallback('onComplete', saved);
          saved = undefined;
          // As it is now, and as it was read.
          timeline.eventCallback(
            'onComplete',
            timeline.eventCallback('onComplete')
          );
        },
        onStart() {
          if (inDraw) close(vars);
          saved = timeline.eventCallback('onComplete');
          timeline.eventCallback('onComplete', () => {});
          timeline.eventCallback('onComplete', saved);
          timeline.eventCallback('onComplete', () => {});
        },
      };
      if (!inDraw) close(vars);
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(20);
      await handle.finished;
      expect([ends, onRoot(), page]).toEqual([1, 0, []]);
    });

    once()(
      'and a callback sets it back and pauses it, after which it throws',
      async (times) => {
        const it = pausedAndThrows(0);
        const { vars } = it.timeline;
        vars.onStart = () => {
          if (inDraw) close(vars);
        };
        let done = false;
        vars.onUpdate = () => {
          if (done || it.timeline.time() < 0.3) return;
          done = true;
          it.timeline.eventCallback(
            'onComplete',
            it.timeline.eventCallback('onComplete')
          );
        };
        if (!inDraw) close(vars);
        it.handle = timelineHandle(it.timeline);
        await run(40);
        await it.handle.finished;
        expect([it.ends(), page]).toEqual([times, owns(times)]);
      }
    );

    test('and a callback deletes it: that throws, and it runs', async () => {
      let ends = 0;
      const vars: gsap.TimelineVars = {
        onComplete: () => void ends++,
        onStart() {
          if (inDraw) close(vars);
          timeline.eventCallback('onComplete', null);
        },
      };
      if (!inDraw) close(vars);
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(20);
      await handle.finished;
      expect([ends, page]).toEqual([
        1,
        [expect.stringContaining('Cannot delete property')],
      ]);
    });
  });

  // As a tween in the take does that makes its own vars from the take's.
  describe.each<[string, (vars: object) => void, boolean]>([
    ['sealed', Object.seal, false],
    ['sealed by its onStart', Object.seal, true],
    ['not configurable', fixed, false],
  ])('is in vars that are %s', (_, close, inDraw) => {
    test.each(['onComplete', 'onUpdate'] as const)(
      'and a callback sets the %s of an object that inherits them: they keep theirs',
      async (name) => {
        const own = vi.fn();
        const other = vi.fn();
        let child: gsap.TimelineVars = {};
        const vars: gsap.TimelineVars = {
          onComplete: own,
          onUpdate: own,
          onStart() {
            if (inDraw) close(vars);
          },
        };
        if (!inDraw) close(vars);
        const timeline = gsap.timeline(vars).to(
          {},
          {
            duration: 0.2,
            onUpdate() {
              if (Object.hasOwn(child, name) || timeline.time() < 0.1) return;
              child = Object.create(timeline.vars);
              child[name] = other;
            },
          }
        );
        const handle = timelineHandle(timeline);
        await run(20);
        await handle.finished;
        expect(child[name]).toBe(other);
        expect(vars[name]).toBe(own);
        expect([other.mock.calls.length, page]).toEqual([0, []]);
      }
    );

    test('and an onUpdate of its own stops the graphic, after a tween in it has set that of an object that inherits them: off air', async () => {
      const x = { v: 0 };
      let stopped: unknown;
      let child: gsap.TimelineVars | undefined;
      const graphic = element(
        (): GsapHooks<any, any> => ({
          render() {},
          rest: () => [[x, { v: 0 }]],
          take() {
            const vars: gsap.TimelineVars = {
              onComplete() {},
              onStart() {
                if (inDraw) close(vars);
              },
              onUpdate() {
                if (stopped || timeline.time() < 0.1) return;
                stopped = graphic.stopAction({ skipAnimation: true });
              },
            };
            if (!inDraw) close(vars);
            const timeline = gsap.timeline(vars).to(x, {
              v: 1,
              duration: 0.2,
              lazy: false,
              onUpdate() {
                if (child || timeline.time() < 0.06) return;
                child = Object.create(timeline.vars) as gsap.TimelineVars;
                child.onUpdate = () => {};
              },
            });
            return timeline;
          },
          takeout() {},
        }),
        { supportsNonRealTime: false }
      );
      await graphic.load({ renderType: 'realtime' } as never);
      const played = graphic.playAction({});
      await run(20);
      expect(await played).toMatchObject({ statusCode: 200 });
      expect(await stopped).toMatchObject({ statusCode: 200 });
      expect([x.v, onRoot(), page]).toEqual([0, 0, []]);
      graphic.remove();
    });
  });

  describe.each<[string, (vars: object) => void, boolean]>([
    ['left as they are', open, false],
    ['sealed', Object.seal, false],
    ['sealed by its onStart', Object.seal, true],
    ['not configurable', fixed, false],
  ])('is in vars that are %s', (_, close, inDraw) => {
    test.each<[string, keyof gsap.TimelineVars, boolean]>([
      ['onComplete', 'onComplete', false],
      ['onUpdate', 'onUpdate', false],
      ['callbackScope', 'callbackScope', false],
      ['inherited onComplete', 'onComplete', true],
    ])(
      'and a callback reads the %s of an object that inherits them, from a getter: that of the object',
      async (_, name, inherits) => {
        const own = vi.fn();
        const other = vi.fn();
        let seen: unknown;
        const getter = {
          configurable: true,
          get(this: gsap.TimelineVars) {
            return this.data;
          },
        };
        const vars: gsap.TimelineVars = inherits
          ? Object.create(Object.defineProperty({}, name, getter))
          : { onComplete() {} };
        vars.data = own;
        vars.onStart = () => {
          if (inDraw) close(vars);
        };
        if (!inherits) Object.defineProperty(vars, name, getter);
        if (!inDraw) close(vars);
        const timeline = gsap.timeline(vars).to(
          {},
          {
            duration: 0.2,
            onUpdate() {
              if (seen || timeline.time() < 0.1) return;
              const child: gsap.TimelineVars = Object.create(timeline.vars, {
                data: { value: other },
              });
              seen = child[name];
            },
          }
        );
        const handle = timelineHandle(timeline);
        await run(20);
        await handle.finished;
        expect(seen).toBe(other);
        expect(page).toEqual([]);
        if (name === 'onComplete') expect(own).toHaveBeenCalledOnce();
      }
    );

    test('and an object that inherits them, whose getter finds another onUpdate, lends that to a tween, and it stops the graphic: off air', async () => {
      const x = { v: 0 };
      let stopped: unknown;
      let lent = false;
      const graphic = element(
        (): GsapHooks<any, any> => ({
          render() {},
          rest: () => [[x, { v: 0 }]],
          take() {
            const vars = {
              update() {},
              get onUpdate() {
                return this.update;
              },
              onComplete() {},
              onStart() {
                if (inDraw) close(vars);
              },
            };
            if (!inDraw) close(vars);
            const timeline = gsap.timeline(vars).to(x, {
              v: 1,
              duration: 0.2,
              lazy: false,
              onUpdate() {
                if (lent || timeline.time() < 0.06) return;
                lent = true;
                const child: gsap.TimelineVars = Object.create(timeline.vars, {
                  update: {
                    value() {
                      stopped = graphic.stopAction({ skipAnimation: true });
                    },
                  },
                });
                gsap.to({}, { duration: 0.02, onComplete: child.onUpdate });
              },
            });
            return timeline;
          },
          takeout() {},
        }),
        { supportsNonRealTime: false }
      );
      await graphic.load({ renderType: 'realtime' } as never);
      const played = graphic.playAction({});
      await run(20);
      expect(await played).toMatchObject({ statusCode: 200 });
      expect(await stopped).toMatchObject({ statusCode: 200 });
      expect([x.v, onRoot(), page]).toEqual([0, 0, []]);
      graphic.remove();
    });

    once(close === open)(
      'and a callback gives the timeline an object that inherits them, and pauses it, after which it throws',
      async (times) => {
        const it = pausedAndThrows(0);
        const { vars } = it.timeline;
        vars.onStart = () => {
          if (inDraw) close(vars);
        };
        let done = false;
        vars.onUpdate = () => {
          if (done || it.timeline.time() < 0.3) return;
          done = true;
          it.timeline.vars = Object.create(it.timeline.vars);
        };
        if (!inDraw) close(vars);
        it.handle = timelineHandle(it.timeline);
        await run(40);
        await it.handle.finished;
        expect([it.ends(), page]).toEqual([times, owns(times)]);
      }
    );
  });

  test('is in vars that a callback freezes, and it makes an object from them: later that has the same one', async () => {
    const own = vi.fn();
    let child: gsap.TimelineVars | undefined;
    const vars: gsap.TimelineVars = {
      onComplete: own,
      onStart() {
        Object.freeze(vars);
        child = Object.create(vars) as gsap.TimelineVars;
      },
    };
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    const handle = timelineHandle(timeline);
    await run(20);
    await handle.finished;
    expect(child?.onComplete).toBe(own);
    expect([own.mock.calls.length, page]).toEqual([1, []]);
  });

  test.each<['seals' | 'freezes', number, number]>([
    ['seals', 1, 0],
    ['freezes', 0, 1],
  ])(
    'is in vars that a callback %s in each frame, and it sets another and skips it: %i call of that one, %i error',
    async (how, calls, errors) => {
      const other = vi.fn();
      const own = vi.fn();
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          onComplete: own,
          onUpdate() {
            if (how === 'seals') Object.seal(timeline.vars);
            else Object.freeze(timeline.vars);
            if (timeline.time() < 0.1 || timeline.paused()) return;
            timeline.pause();
            timeline.eventCallback('onComplete', other);
            handle.finish();
          },
        })
        .to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(20);
      expect(other).toHaveBeenCalledTimes(calls);
      expect(own).not.toHaveBeenCalled();
      expect(page).toHaveLength(errors);
      if (calls) await handle.finished;
    }
  );

  describe.each<[string, (vars: object, timeline: gsap.core.Timeline) => void]>(
    [
      ['freezes', (vars) => void Object.freeze(vars)],
      ['freezes as timeline.vars', (_, it) => void Object.freeze(it.vars)],
      ['seals again as timeline.vars', (_, it) => void Object.seal(it.vars)],
    ]
  )('is in sealed vars that a callback %s', (_, close) => {
    once()(
      'as it skips it and pauses it, after which it throws',
      async (times) => {
        const it = pausedAndThrows(0);
        const { vars } = it.timeline;
        let done = false;
        vars.onUpdate = () => {
          if (done || it.timeline.time() < 0.3) return;
          done = true;
          close(vars, it.timeline);
        };
        Object.seal(vars);
        it.handle = timelineHandle(it.timeline);
        await run(40);
        await it.handle.finished;
        expect([it.ends(), page]).toEqual([times, owns(times)]);
      }
    );
  });

  test('is in sealed vars, and a callback freezes timeline.vars: they are frozen', async () => {
    const vars: gsap.TimelineVars = Object.seal({
      onComplete() {},
      onStart: () => void Object.freeze(timeline.vars),
    });
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    timelineHandle(timeline);
    await run(20);
    expect(Object.isFrozen(vars)).toBe(true);
  });

  // Frozen ones with no other key look the same as sealed ones.
  test.fails(
    'is all that is in its vars, and a callback freezes them and sets another: that throws',
    async () => {
      const vars: gsap.TimelineVars = { onComplete() {} };
      let set: (() => void) | undefined;
      const timeline: gsap.core.Timeline = gsap.timeline(vars).to(
        {},
        {
          duration: 0.2,
          onStart() {
            Object.freeze(vars);
            set = () => timeline.eventCallback('onComplete', () => {});
            set();
          },
        }
      );
      timelineHandle(timeline);
      await run(20);
      expect(set).toBeDefined();
      expect(page).toHaveLength(1);
    }
  );

  test.fails(
    'is in vars that a callback seals, and it defines another there: that one runs',
    async () => {
      const other = vi.fn();
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          onComplete() {},
          onStart() {
            Object.seal(timeline.vars);
            Object.defineProperty(timeline.vars, 'onComplete', {
              value: other,
            });
          },
        })
        .to({}, { duration: 0.2 });
      timelineHandle(timeline);
      await run(20);
      expect(other).toHaveBeenCalledOnce();
    }
  );

  test.each([
    ['sealed', false],
    ['such that it alone is read-only', true],
  ])(
    'is in vars that are %s, and a callback defines an onUpdate there that is not configurable, and then sets another: each runs',
    async (_, alone) => {
      const calls = new Set<string>();
      const vars: gsap.TimelineVars = {
        onComplete: () => void calls.add('end'),
        onUpdate() {},
        onStart() {
          const value = () => {
            calls.add('defined');
            timeline.eventCallback('onUpdate', () => void calls.add('set'));
          };
          Object.defineProperty(timeline.vars, 'onUpdate', {
            value,
            configurable: false,
          });
          expect(timeline.eventCallback('onUpdate')).toBe(value);
          const other = () => {};
          timeline.eventCallback('onUpdate', other);
          expect(timeline.eventCallback('onUpdate')).toBe(other);
          timeline.eventCallback('onUpdate', value);
        },
      };
      if (alone) {
        const to = { configurable: false, writable: false };
        Object.defineProperty(vars, 'onComplete', to);
      } else Object.seal(vars);
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(20);
      await handle.finished;
      expect([[...calls], page]).toEqual([['defined', 'set', 'end'], []]);
    }
  );

  test('is in sealed vars, and a callback defines another there: that one runs', async () => {
    const calls: string[] = [];
    const vars: gsap.TimelineVars = Object.seal({
      onComplete: () => void calls.push('own'),
      onStart() {
        const value = () => void calls.push('other');
        Object.defineProperty(timeline.vars, 'onComplete', { value });
      },
    });
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    const handle = timelineHandle(timeline);
    await run(20);
    await handle.finished;
    expect([calls, onRoot(), page]).toEqual([['other'], 0, []]);
  });

  test('is in sealed vars, and a callback sets another in a seek that a callback makes: that one runs there', async () => {
    const calls: string[] = [];
    let sought = false;
    const vars: gsap.TimelineVars = Object.seal({
      onComplete: () => void calls.push('own'),
      onUpdate() {
        if (sought || timeline.time() < 0.1) return;
        sought = true;
        vars.onUpdate = () => {
          vars.onUpdate = undefined;
          timeline.eventCallback('onComplete', () => void calls.push('other'));
        };
        timeline.totalProgress(1);
        calls.push('sought');
      },
    });
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    const handle = timelineHandle(timeline);
    await run(20);
    await handle.finished;
    expect([calls, onRoot(), page]).toEqual([['other', 'sought'], 0, []]);
  });

  test.each<[string, (vars: object) => object]>([
    ['freezes', Object.freeze],
    ['seals', Object.seal],
  ])(
    'is in vars that a callback %s in each frame: it runs',
    async (_, close) => {
      let ends = 0;
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          onComplete: () => void ends++,
          onUpdate: () => void close(timeline.vars),
        })
        .to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(20);
      await handle.finished;
      expect([ends, onRoot(), page]).toEqual([1, 0, []]);
    }
  );

  test('is all that is in its vars, and a callback seals them and sets another: that one runs', async () => {
    const calls: string[] = [];
    const vars: gsap.TimelineVars = {
      onComplete: () => void calls.push('own'),
    };
    const timeline: gsap.core.Timeline = gsap.timeline(vars).to(
      {},
      {
        duration: 0.2,
        onStart() {
          Object.seal(vars);
          timeline.eventCallback('onComplete', () => void calls.push('other'));
        },
      }
    );
    const handle = timelineHandle(timeline);
    await run(20);
    await handle.finished;
    expect([calls, onRoot(), page]).toEqual([['other'], 0, []]);
  });

  test.each([false, true])(
    'is in vars that are frozen, and a callback sets or deletes a callback: that throws, and it runs (its onStart freezes them: %s)',
    async (inDraw) => {
      let ends = 0;
      const vars: gsap.TimelineVars = {
        onComplete: () => void ends++,
        onUpdate() {},
        onStart() {
          Object.freeze(vars);
          const set = (name: gsap.CallbackType, to: gsap.Callback | null) =>
            expect(() => timeline.eventCallback(name, to));
          set('onComplete', () => {}).toThrow(TypeError);
          set('onComplete', null).toThrow('Cannot delete property');
          set('onUpdate', () => {}).toThrow('read only');
        },
      };
      if (!inDraw) Object.freeze(vars);
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(20);
      await handle.finished;
      expect([ends, onRoot(), page]).toEqual([1, 0, []]);
    }
  );

  test('throws, after the callback paused it and looked it up: it runs once', async () => {
    const it = pausedAndThrows(0);
    const { timeline } = it;
    timeline.to(
      {},
      {
        duration: 0.1,
        lazy: false,
        onUpdate: () => void timeline.eventCallback('onComplete'),
      },
      0.2
    );
    it.handle = timelineHandle(timeline);
    await run(40);
    await it.handle.finished;
    expect([it.ends(), page]).toEqual([1, ['own']]);
  });

  once()(
    'throws, after the callback paused it, and is another function each time its frozen vars are read',
    async (times) => {
      const it = pausedAndThrows(0);
      const { vars } = it.timeline;
      const { onComplete: own } = vars;
      Object.defineProperty(vars, 'onComplete', { get: () => () => own?.() });
      Object.freeze(vars);
      it.handle = timelineHandle(it.timeline);
      await run(40);
      await it.handle.finished;
      expect([it.ends(), page]).toEqual([times, owns(times)]);
    }
  );

  describe.each<[string, (vars: object) => void, boolean]>([
    ['left as they are', open, false],
    ['sealed', Object.seal, false],
    ['sealed by its onStart', Object.seal, true],
    ['frozen', Object.freeze, false],
    ['not configurable', fixed, false],
  ])('has a getter in vars that are %s', (_, close, inDraw) => {
    describe.each<[string, boolean]>([
      ['returns a new function each time', false],
      ['finds another function in that object', true],
    ])('that %s, given an object that inherits them', (_, finds) => {
      once(close === open)(
        'and a callback gives the timeline that object, and pauses it, after which it throws',
        async (times) => {
          const it = pausedAndThrows(0);
          const { timeline } = it;
          const { vars } = timeline;
          const own = vars.onComplete!;
          vars.data = own;
          Object.defineProperty(vars, 'onComplete', {
            configurable: true,
            get(this: gsap.TimelineVars) {
              return finds ? this.data : () => own();
            },
          });
          vars.onStart = () => {
            if (inDraw) close(vars);
          };
          let steady: boolean | undefined;
          const other = vi.fn(() => own());
          vars.onUpdate = () => {
            if (steady !== undefined || timeline.time() < 0.3) return;
            timeline.vars = Object.create(timeline.vars, {
              data: { value: other },
            });
            steady = timeline.vars.onComplete === timeline.vars.onComplete;
          };
          if (!inDraw) close(vars);
          it.handle = timelineHandle(timeline);
          await run(40);
          await it.handle.finished;
          expect([it.ends(), page, steady]).toEqual([
            times,
            owns(times),
            finds,
          ]);
          expect(other).toHaveBeenCalledTimes(finds ? times : 0);
        }
      );
    });

    test('and a callback gives the timeline an object that inherits them, whose getter finds none: nothing runs, and nothing is thrown', async () => {
      const it = pausedAndThrows(0);
      const { timeline } = it;
      const { vars } = timeline;
      vars.data = vars.onComplete;
      Object.defineProperty(vars, 'onComplete', {
        configurable: true,
        get(this: gsap.TimelineVars) {
          return this.data;
        },
      });
      let given = false;
      vars.onStart = () => {
        if (inDraw) close(vars);
      };
      vars.onUpdate = () => {
        if (given || timeline.time() < 0.3) return;
        given = true;
        timeline.vars = Object.create(timeline.vars, {
          data: { value: undefined },
        });
      };
      if (!inDraw) close(vars);
      it.handle = timelineHandle(timeline);
      await run(40);
      expect([given, it.ends(), page]).toEqual([true, 0, []]);
    });
  });

  describe.each<[string, (vars: object) => void]>([
    ['left as they are', open],
    ['sealed', Object.seal],
    ['frozen', Object.freeze],
    ['not configurable', fixed],
    ['not extensible, and inherit it', inheriting],
  ])('is an onReverseComplete, in vars that are %s', (_, close) => {
    once(close === open)(
      'and throws, after a callback skips a take that repeats and runs backwards',
      async (times) => {
        let [ends, asked] = [0, false];
        const vars: gsap.TimelineVars = {
          repeat: 1,
          onReverseComplete() {
            ends++;
            throw new Error('own');
          },
        };
        close(vars);
        const timeline = gsap.timeline(vars).to(
          {},
          {
            duration: 0.2,
            onUpdate() {
              if (asked || !timeline.reversed() || timeline.totalTime() > 0.1) {
                return;
              }
              asked = true;
              handle.finish();
            },
          }
        );
        timeline.totalProgress(1, true).reverse();
        const handle = timelineHandle(timeline);
        await run(40);
        await handle.finished;
        expect([ends, onRoot(), page]).toEqual([times, 0, owns(times)]);
      }
    );
  });

  describe.each<[string, (own: gsap.Callback) => gsap.TimelineVars]>([
    ['that its vars inherit', (onComplete) => Object.create({ onComplete })],
    [
      'that is not enumerable',
      (value) =>
        Object.defineProperty({}, 'onComplete', {
          configurable: true,
          writable: true,
          value,
        }),
    ],
  ])('is one %s', (_, make) => {
    test.each<[string, (vars: gsap.TimelineVars) => gsap.TimelineVars]>([
      ['{ ...timeline.vars }', (vars) => ({ ...vars })],
      ['Object.assign({}, timeline.vars)', (vars) => Object.assign({}, vars)],
      [
        'for...in',
        (vars) => {
          const copy: gsap.TimelineVars = {};
          for (const key in vars) copy[key] = vars[key];
          return copy;
        },
      ],
    ])(
      'and a callback makes a timeline from a copy made with %s: that calls it only if a copy made before the draw has it',
      async (_, copy) => {
        const own = vi.fn();
        const vars = make(own);
        const has = 'onComplete' in copy(vars);
        const timeline = gsap.timeline(vars).to(
          {},
          {
            duration: 0.3,
            onStart: () =>
              void gsap.timeline(copy(timeline.vars)).to({}, { duration: 0.1 }),
          }
        );
        const handle = timelineHandle(timeline);
        await run(10);
        expect(own).toHaveBeenCalledTimes(has ? 1 : 0);
        await run(20);
        await handle.finished;
        expect(own).toHaveBeenCalledTimes(has ? 2 : 1);
        expect([onRoot(), page]).toEqual([0, []]);
      }
    );
  });

  test.each<[string, number, number, (vars: gsap.TimelineVars) => void]>([
    [
      'seals them and sets another',
      1,
      1,
      (vars) => {
        Object.seal(vars);
        vars.onComplete = () => {};
      },
    ],
    [
      'defines one without a value',
      0,
      0,
      (vars) =>
        void Object.defineProperty(vars, 'onComplete', { configurable: true }),
    ],
  ])(
    'is one that its vars inherit, and a callback %s: %i error, %i call, as without the adapter',
    async (_, errors, calls, change) => {
      const own = vi.fn();
      const vars: gsap.TimelineVars = Object.create({ onComplete: own });
      vars.onStart = () => change(timeline.vars);
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(20);
      await handle.finished;
      expect(page).toHaveLength(errors);
      expect(own).toHaveBeenCalledTimes(calls);
    }
  );

  test('is one that its vars inherit from a frozen object, and a callback sets another: that throws, and it runs', async () => {
    const own = vi.fn();
    const other = vi.fn();
    const vars: gsap.TimelineVars = Object.create(
      Object.freeze({ onComplete: own })
    );
    vars.onStart = () => void (vars.onComplete = other);
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    const handle = timelineHandle(timeline);
    await run(20);
    await handle.finished;
    expect(page).toHaveLength(1);
    expect(own).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
  });

  test.each<[string, number | undefined, boolean]>([
    ['', undefined, false],
    [' in a draw that it makes', 0.05, true],
    [' in the draw that ends it', 0.3, false],
  ])(
    'is one that its vars inherit, and a callback sets it back%s: it is their own then, also in a copy, and runs once if it throws',
    async (_, at, draws) => {
      const it = pausedAndThrows(0);
      const { vars } = it.timeline;
      const { onComplete: own } = vars;
      delete vars.onComplete;
      Object.setPrototypeOf(vars, { onComplete: own });
      let copied: gsap.TimelineVars | undefined;
      const setBack = () => {
        vars.onComplete = vars.onComplete;
        copied = { ...vars };
      };
      vars.onUpdate = () => {
        if (at && !copied && it.timeline.time() >= at) setBack();
      };
      vars.onStart = () => {
        if (draws) it.timeline.totalTime(0.1);
        else if (!at) setBack();
      };
      it.handle = timelineHandle(it.timeline);
      await run(at === 0.3 ? 20 : 3);
      expect(copied).toHaveProperty('onComplete');
      expect(Object.getOwnPropertyDescriptor(vars, 'onComplete')).toEqual({
        configurable: true,
        enumerable: true,
        writable: true,
        value: own,
      });
      await run(40);
      await it.handle.finished;
      expect([it.ends(), page]).toEqual([1, ['own']]);
    }
  );

  describe.each<[string, (own: gsap.Callback) => gsap.TimelineVars]>([
    ['is their own', (onComplete) => ({ onComplete })],
    ['is not enumerable', hidden],
    ['is inherited', (onComplete) => Object.create({ onComplete })],
    ['is inherited, with a setter that keeps it', keeping],
  ])("%s, and a callback puts back what it read as the take's", (_, make) => {
    test.each<[string, (timeline: gsap.core.Timeline) => void]>([
      [
        'after eventCallback() with null',
        (timeline) => {
          const read = timeline.eventCallback('onComplete');
          timeline.eventCallback('onComplete', null);
          timeline.eventCallback('onComplete', read);
        },
      ],
      [
        'after a delete',
        ({ vars }) => {
          const { onComplete: read } = vars;
          delete vars.onComplete;
          vars.onComplete = read;
        },
      ],
      [
        'after another',
        ({ vars }) => {
          const { onComplete: read } = vars;
          vars.onComplete = () => {};
          vars.onComplete = read;
        },
      ],
      [
        'with Object.defineProperty()',
        ({ vars }) =>
          void Object.defineProperty(vars, 'onComplete', {
            configurable: true,
            enumerable: true,
            value: vars.onComplete,
            writable: true,
          }),
      ],
      [
        'in other vars that it gives the timeline',
        (timeline) => {
          const { onComplete } = timeline.vars;
          timeline.vars = { ...timeline.vars, onComplete };
        },
      ],
      [
        'in a copy of the vars with their descriptors',
        (timeline) => {
          const { vars } = timeline;
          timeline.vars = Object.create(
            Object.getPrototypeOf(vars),
            Object.getOwnPropertyDescriptors(vars)
          );
        },
      ],
    ])(
      "%s: the timeline has the graphic's after each draw, and it runs once",
      async (_, putBack) => {
        const own = vi.fn();
        let draws = 0;
        const timeline = gsap.timeline(make(own)).to(
          {},
          {
            duration: 0.2,
            onUpdate() {
              draws++;
              putBack(timeline);
            },
          }
        );
        const handle = timelineHandle(timeline);
        for (let i = 1; i < 5; i++) {
          await run(1);
          expect(draws).toBe(i);
          expect(timeline.eventCallback('onComplete')).toBe(own);
          const left = Object.getOwnPropertyDescriptor(
            timeline.vars,
            'onComplete'
          );
          expect(left?.get).toBeUndefined();
        }
        await run(20);
        await handle.finished;
        expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
      }
    );
  });

  /** Give the timeline what a callback read in an earlier draw. */
  const setLater = (timeline: gsap.core.Timeline, read: gsap.Callback) =>
    void timeline.eventCallback('onComplete', read);
  const copyLater = (timeline: gsap.core.Timeline, onComplete: gsap.Callback) =>
    void (timeline.vars = { ...timeline.vars, onComplete });
  const inheritLater = (
    timeline: gsap.core.Timeline,
    onComplete: gsap.Callback
  ) => void (timeline.vars = Object.create({ onComplete }));

  describe.each<[string, (own: gsap.Callback) => gsap.TimelineVars]>([
    ['is their own', (onComplete) => ({ onComplete })],
    ['is not enumerable', hidden],
    ['is inherited', (onComplete) => Object.create({ onComplete })],
  ])('%s, and a callback reads it in one draw', (_, make) => {
    test.each<[string, boolean, typeof setLater]>([
      ['it is set in the next', true, setLater],
      ['it is set after that draw', false, setLater],
      ['the timeline gets a copy with it in the next', true, copyLater],
      ['the timeline gets a copy with it after that draw', false, copyLater],
    ])(
      "%s: after that the timeline has the graphic's, and it runs once",
      async (_, inDraw, give) => {
        const own = vi.fn();
        let read: gsap.Callback | undefined;
        let draws = 0;
        const timeline = gsap.timeline(make(own)).to(
          {},
          {
            duration: 0.2,
            onUpdate() {
              draws++;
              if (draws === 2) {
                read = timeline.eventCallback('onComplete');
                timeline.eventCallback('onComplete', () => {});
              } else if (draws === 3 && inDraw) give(timeline, read!);
            },
          }
        );
        const handle = timelineHandle(timeline);
        await run(2);
        if (!inDraw) give(timeline, read!);
        await run(1);
        expect(draws).toBe(3);
        expect(timeline.eventCallback('onComplete')).toBe(own);
        await run(20);
        await handle.finished;
        expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
      }
    );
  });

  test.each<
    [
      string,
      (own: gsap.Callback) => gsap.TimelineVars,
      boolean,
      typeof setLater,
    ]
  >([
    ['set after it', (onComplete) => ({ onComplete }), false, setLater],
    ['set in the next one', (onComplete) => ({ onComplete }), true, setLater],
    [
      'set in the next one with a setter that keeps it',
      keeping,
      true,
      setLater,
    ],
    ['set after it with a setter that keeps it', keeping, false, setLater],
    ['in a copy after it', (onComplete) => ({ onComplete }), false, copyLater],
    [
      'in what other vars inherit after it',
      (onComplete) => ({ onComplete }),
      false,
      inheritLater,
    ],
  ])(
    'is read in each draw of a long take, and put back (%s): it still runs',
    async (_, make, inDraw, give) => {
      const own = vi.fn();
      const frames = 20_000;
      let read: gsap.Callback | undefined;
      const timeline = gsap.timeline(make(own)).to(
        {},
        {
          duration: frames * 0.02,
          onUpdate() {
            const last = read;
            read = timeline.eventCallback('onComplete');
            if (inDraw && last) give(timeline, last);
          },
        }
      );
      const handle = timelineHandle(timeline);
      for (let i = 0; i < frames + 5; i++) {
        tick();
        if (!inDraw && timeline.parent) give(timeline, read!);
      }
      await handle.finished;
      expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
    }
  );

  /** A copy with their prototype and property descriptors. */
  const copyOf = (vars: gsap.TimelineVars): gsap.TimelineVars =>
    Object.create(
      Object.getPrototypeOf(vars),
      Object.getOwnPropertyDescriptors(vars)
    );
  /** Vars with a getter and a setter of their own: that keeps what it is given. */
  const keepingOwn = (onComplete: gsap.Callback): gsap.TimelineVars =>
    copyOf(Object.getPrototypeOf(keeping(onComplete)));

  /**
   * What a callback does in a draw. What that returns is done after the draw, or
   * in the next one.
   */
  type InDraw = (timeline: gsap.core.Timeline) => () => void;
  const giveCopy: InDraw = (timeline) => {
    const copy = copyOf(timeline.vars);
    return () => void (timeline.vars = copy);
  };
  const defineBack: InDraw = (timeline) => {
    const { vars } = timeline;
    const was = Object.getOwnPropertyDescriptor(vars, 'onComplete')!;
    return () => void Object.defineProperty(timeline.vars, 'onComplete', was);
  };
  const readInCopy: InDraw = (timeline) => {
    timeline.vars = copyOf(timeline.vars);
    const { onComplete: read } = timeline.vars;
    return () => void (timeline.vars.onComplete = read);
  };
  const othersAbove: InDraw = (timeline) => {
    // The adapter's object is there in the draw, and what that inherits after.
    timeline.vars = Object.create(Object.getPrototypeOf(timeline.vars));
    const { onComplete: read } = timeline.vars;
    return () => void (Object.getPrototypeOf(timeline.vars).onComplete = read);
  };
  const itself = (onComplete: gsap.Callback) => ({ onComplete });
  const inherits = (onComplete: gsap.Callback) => Object.create({ onComplete });
  test.each<
    [string, (own: gsap.Callback) => gsap.TimelineVars, InDraw, boolean?]
  >([
    ['the timeline gets a copy with descriptors after it', itself, giveCopy],
    ['the same in the next one', itself, giveCopy, true],
    ['the same after it, with a getter and setter', keepingOwn, giveCopy],
    ['its descriptor is defined again after it', itself, defineBack],
    [
      'one read in a copy with a getter and setter is set after it',
      keepingOwn,
      readInCopy,
    ],
    [
      'one read in a copy that inherits a getter and setter is set after it',
      keeping,
      readInCopy,
    ],
    [
      'one read in others is set after it on what they inherit',
      inherits,
      othersAbove,
    ],
  ])(
    'in each draw of a long take, %s: it still runs',
    async (_, make, inDraw, next = false) => {
      const own = vi.fn();
      const frames = 12_000;
      let then: (() => void) | undefined;
      const timeline = gsap.timeline(make(own)).to(
        {},
        {
          duration: frames * 0.02,
          onUpdate() {
            const last = then;
            then = inDraw(timeline);
            if (next) last?.();
          },
        }
      );
      const handle = timelineHandle(timeline);
      for (let i = 0; i < frames + 5; i++) {
        tick();
        if (!next && timeline.parent) then!();
      }
      await handle.finished;
      expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
    }
  );

  test('in each draw of a long take it is set through the vars, and one read before is set on the getter and setter they inherit: it still runs', async () => {
    const own = vi.fn();
    const frames = 12_000;
    const vars = keeping(own);
    const above: gsap.TimelineVars = Object.getPrototypeOf(vars);
    let read: gsap.Callback | undefined;
    const timeline = gsap.timeline(vars).to(
      {},
      {
        duration: frames * 0.02,
        onUpdate() {
          vars.onComplete = vars.onComplete;
          if (read) above.onComplete = read;
          read = vars.onComplete;
        },
      }
    );
    const handle = timelineHandle(timeline);
    for (let i = 0; i < frames + 5; i++) tick();
    await handle.finished;
    expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
  });

  test.each([true, false])(
    "the timeline gets a copy with descriptors after a draw: after the next that has the graphic's (enumerable: %s)",
    async (enumerable) => {
      const own = vi.fn();
      let copy: gsap.TimelineVars | undefined;
      const timeline = gsap.timeline({ onComplete: own }).to(
        {},
        {
          duration: 0.2,
          onUpdate: () => void (copy ??= copyOf(timeline.vars)),
        }
      );
      const handle = timelineHandle(timeline);
      await run(1);
      timeline.vars = Object.defineProperty(copy!, 'onComplete', {
        enumerable,
      });
      await run(1);
      expect(
        Object.getOwnPropertyDescriptor(timeline.vars, 'onComplete')
      ).toEqual({
        configurable: true,
        enumerable,
        value: own,
        writable: true,
      });
      await run(20);
      await handle.finished;
      expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
    }
  );

  describe.each([
    ['in that draw', true],
    ['after it', false],
  ])(
    'the timeline gets a copy with descriptors from a draw, with a changed setter, %s',
    (_, inDraw) => {
      /** Returns what a set after the next draw throws. */
      const setsAfter = async (
        vars: gsap.TimelineVars,
        set: ((callback: gsap.Callback) => void) | undefined,
        other: gsap.Callback
      ): Promise<unknown> => {
        let copy: gsap.TimelineVars | undefined;
        const timeline = gsap.timeline(vars).to(
          {},
          {
            duration: 0.2,
            onUpdate() {
              if (copy) return;
              copy = copyOf(timeline.vars);
              if (!inDraw) return;
              timeline.vars = Object.defineProperty(copy, 'onComplete', {
                set,
              });
            },
          }
        );
        const handle = timelineHandle(timeline);
        await run(1);
        if (!inDraw) {
          timeline.vars = Object.defineProperty(copy!, 'onComplete', { set });
        }
        await run(1);
        const now = Object.getOwnPropertyDescriptor(
          timeline.vars,
          'onComplete'
        );
        expect(now).toMatchObject({ enumerable: true, set });
        let thrown: unknown;
        try {
          timeline.eventCallback('onComplete', other);
        } catch (error) {
          thrown = error;
        }
        await run(20);
        await handle.finished;
        expect([onRoot(), page]).toEqual([0, []]);
        return thrown;
      };

      // One that is plain has a getter in the draw, and keeps one then.
      test.each<[string, (own: gsap.Callback) => gsap.TimelineVars]>([
        ['a getter and setter', keepingOwn],
        ['a plain one', itself],
      ])(
        '(%s) that ignores what it is given: that is called, and the one from before runs',
        async (_, make) => {
          const [own, other, set] = [vi.fn(), vi.fn(), vi.fn()];
          expect(await setsAfter(make(own), set, other)).toBeUndefined();
          expect(set.mock.calls).toEqual([[other]]);
          expect(own).toHaveBeenCalledOnce();
          expect(other).not.toHaveBeenCalled();
        }
      );

      test('that is taken off: a set throws, and the one from before runs', async () => {
        const [own, other] = [vi.fn(), vi.fn()];
        const thrown = await setsAfter(keepingOwn(own), undefined, other);
        expect(thrown).toBeInstanceOf(TypeError);
        expect(own).toHaveBeenCalledOnce();
        expect(other).not.toHaveBeenCalled();
      });
    }
  );

  test('a callback makes it one that is not enumerable: it stays so after the draw', async () => {
    const own = vi.fn();
    const timeline = gsap.timeline({ onComplete: own }).to(
      {},
      {
        duration: 0.2,
        onUpdate: () =>
          void Object.defineProperty(timeline.vars, 'onComplete', {
            enumerable: false,
          }),
      }
    );
    const handle = timelineHandle(timeline);
    await run(1);
    expect(
      Object.getOwnPropertyDescriptor(timeline.vars, 'onComplete')
    ).toEqual({
      configurable: true,
      enumerable: false,
      value: own,
      writable: true,
    });
    await run(20);
    await handle.finished;
    expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
  });

  test.each([
    ['after it', false],
    ['in the next one', true],
  ])(
    'the timeline gets a copy of vars that inherit it, from each draw, %s: they inherit no more than at first',
    async (_, next) => {
      const own = vi.fn();
      const above = { onComplete: own };
      let copy: gsap.TimelineVars | undefined;
      const timeline = gsap.timeline(Object.create(above)).to(
        {},
        {
          duration: 2,
          onUpdate() {
            const last = copy;
            copy = copyOf(timeline.vars);
            if (next && last) timeline.vars = last;
          },
        }
      );
      const handle = timelineHandle(timeline);
      for (let i = 0; i < 90; i++) {
        tick();
        if (!next) timeline.vars = copy!;
      }
      let depth = 0;
      let object: object = timeline.vars;
      while (object !== above) {
        object = Object.getPrototypeOf(object);
        depth++;
      }
      // One of the adapter's can be there until the next draw ends.
      expect(depth).toBeLessThanOrEqual(2);
      await run(20);
      await handle.finished;
      expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
    }
  );

  test('a callback seeks it in each draw, and it gets a copy of vars that inherit it, from the seek, after the draw: they inherit no more than at first', async () => {
    const own = vi.fn();
    const above = { onComplete: own };
    let copy: gsap.TimelineVars | undefined;
    let seeking = false;
    const timeline = gsap.timeline(Object.create(above)).to(
      {},
      {
        duration: 2,
        onUpdate() {
          if (seeking) {
            copy = copyOf(timeline.vars);
            return;
          }
          seeking = true;
          timeline.time(timeline.time() + 0.001, false);
          seeking = false;
        },
      }
    );
    timelineHandle(timeline);
    for (let i = 0; i < 50; i++) {
      tick();
      timeline.vars = copy!;
    }
    let depth = 0;
    let object: object = timeline.vars;
    while (object !== above) {
      object = Object.getPrototypeOf(object);
      depth++;
    }
    // One of the adapter's for the draw and one for the seek.
    expect(depth).toBeLessThanOrEqual(3);
    expect(page).toEqual([]);
  });

  describe('the timeline gets a copy of vars that inherit it from a draw, after that, and what the copy inherits from is changed', () => {
    /** The vars after the next draw. */
    const changed = async (
      own: gsap.Callback,
      change: (above: gsap.TimelineVars) => void
    ) => {
      // They inherit from an empty object, as the copy does.
      const above = Object.create({ onComplete: own, id: 'first' });
      const vars = Object.create(above);
      let copy: gsap.TimelineVars | undefined;
      const timeline = gsap.timeline(vars).to(
        {},
        {
          duration: 0.2,
          onUpdate: () => void (copy ??= copyOf(timeline.vars)),
        }
      );
      timelineHandle(timeline);
      await run(1);
      timeline.vars = copy!;
      change(Object.getPrototypeOf(copy));
      await run(1);
      return timeline.vars;
    };

    test.each<[string, (above: object, other: gsap.Callback) => void]>([
      ['set', (above, other) => void Reflect.set(above, 'onComplete', other)],
      [
        'defined',
        (above, value) =>
          void Object.defineProperty(above, 'onComplete', {
            configurable: true,
            enumerable: true,
            value,
            writable: true,
          }),
      ],
      [
        'inherited',
        (above, onComplete) =>
          void Object.setPrototypeOf(above, { onComplete }),
      ],
    ])('another is %s there: that runs', async (_, give) => {
      const [own, other] = [vi.fn(), vi.fn()];
      await changed(own, (above) => give(above, other));
      await run(20);
      expect([own.mock.calls.length, other.mock.calls.length]).toEqual([0, 1]);
      expect([onRoot(), page]).toEqual([0, []]);
    });

    test('another key is set there: it stays after the next draw', async () => {
      const own = vi.fn();
      const vars = await changed(own, (above) => void (above.id = 'other'));
      expect(vars.id).toBe('other');
      await run(20);
      expect(vars.id).toBe('other');
      expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
    });
  });

  test('a callback seals vars with a getter and setter and sets another, and the timeline gets a copy with descriptors from before: the other runs', async () => {
    const [own, other] = [vi.fn(), vi.fn()];
    const vars = keepingOwn(own);
    let copy: gsap.TimelineVars | undefined;
    vars.onStart = () => {
      copy = copyOf(vars);
      Object.seal(vars);
      vars.onComplete = other;
    };
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    const handle = timelineHandle(timeline);
    await run(1);
    timeline.vars = copy!;
    await run(20);
    await handle.finished;
    expect([own.mock.calls.length, other.mock.calls.length]).toEqual([0, 1]);
    expect([onRoot(), page]).toEqual([0, []]);
  });

  test("is read in one draw, and put back in the take's last, by a callback that skips it to its end and pauses it there: it runs once if it throws", async () => {
    const own = vi.fn(() => {
      throw new Error('end');
    });
    let read: gsap.Callback | undefined;
    const timeline = gsap.timeline({ onComplete: own }).to(
      {},
      {
        duration: 0.2,
        onUpdate: () => void (read ??= timeline.eventCallback('onComplete')),
        onComplete() {
          timeline.eventCallback('onComplete', read!);
          handle.finish();
          timeline.pause();
        },
      }
    );
    const handle = timelineHandle(timeline);
    await run(20);
    await handle.finished;
    expect(own).toHaveBeenCalledTimes(1);
    expect(new Set(page)).toEqual(new Set(['end']));
  });

  test("is in vars that a timeline in it has too, and is read in a draw of that: the graphic's, put back after the draw", async () => {
    const own = vi.fn();
    const vars = { onComplete: own };
    let read: gsap.Callback | undefined;
    const inner = gsap.timeline(vars).to(
      {},
      {
        duration: 0.2,
        onUpdate: () => void (read = inner.eventCallback('onComplete')),
      }
    );
    const timeline = gsap.timeline(vars).add(inner);
    timelineHandle(inner);
    const handle = timelineHandle(timeline);
    await run(2);
    timeline.eventCallback('onComplete', read!);
    await run(1);
    expect(timeline.eventCallback('onComplete')).toBe(own);
    await run(20);
    await handle.finished;
    expect([own.mock.calls.length, onRoot(), page]).toEqual([2, 0, []]);
  });

  test("is read by itself for the next take: that has the graphic's after its first draw", async () => {
    let takes = 0;
    let timeline!: gsap.core.Timeline;
    const take = (onComplete: gsap.Callback) => {
      timeline = gsap.timeline({ onComplete }).to({}, { duration: 0.1 });
      timelineHandle(timeline);
    };
    const own = () => {
      if (++takes < 4) take(timeline.eventCallback('onComplete'));
    };
    take(own);
    await run(8);
    expect(takes).toBe(1);
    expect(timeline.eventCallback('onComplete')).toBe(own);
    await run(40);
    expect([takes, onRoot(), page]).toEqual([4, 0, []]);
  });

  test('is one that its vars inherit, and a callback gives the timeline others with their prototype: that is the same after the draw', async () => {
    const above = { onComplete: vi.fn() };
    const timeline = gsap.timeline(Object.create(above)).to(
      {},
      {
        duration: 0.2,
        onUpdate() {
          timeline.vars = Object.create(Object.getPrototypeOf(timeline.vars));
        },
      }
    );
    const handle = timelineHandle(timeline);
    await run(3);
    expect(Object.getPrototypeOf(timeline.vars)).toBe(above);
    await run(20);
    await handle.finished;
    expect([above.onComplete.mock.calls.length, onRoot(), page]).toEqual([
      1,
      0,
      [],
    ]);
  });

  test('is taken off and put back in each frame of a long take: it still runs', async () => {
    const own = vi.fn();
    const frames = 20_000;
    const timeline = gsap.timeline({ onComplete: own }).to(
      {},
      {
        duration: frames * 0.02,
        onUpdate() {
          const read = timeline.eventCallback('onComplete');
          timeline.eventCallback('onComplete', null);
          timeline.eventCallback('onComplete', read);
        },
      }
    );
    const handle = timelineHandle(timeline);
    for (let i = 0; i < frames + 5; i++) tick();
    await handle.finished;
    expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
  });

  test('is put back in the vars by a callback that then gives the timeline others: both have the same one after the draw', async () => {
    const own = vi.fn();
    const vars: gsap.TimelineVars = { onComplete: own };
    const others: gsap.TimelineVars = {};
    vars.onStart = () => {
      const { onComplete: read } = vars;
      delete vars.onComplete;
      vars.onComplete = others.onComplete = read;
      timeline.vars = others;
    };
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    const handle = timelineHandle(timeline);
    await run(3);
    expect([vars.onComplete === own, others.onComplete === own]).toEqual([
      true,
      true,
    ]);
    await run(20);
    await handle.finished;
    expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
  });

  describe('is not enumerable, or is not once a callback has set it', () => {
    describe.each([
      ['sets another', false],
      ['puts it back and sets another', true],
    ])('and a callback %s', (_, back) => {
      test.each<[string, (own: gsap.Callback) => gsap.TimelineVars]>([
        ['its own', hidden],
        ['one that an inherited setter defines', (own) => defining(own, true)],
        ['one that can not be defined again', (own) => defining(own, false)],
      ])(
        '%s: a copy that the callback makes has none, and the other runs',
        async (_, make) => {
          const [own, other] = [vi.fn(), vi.fn()];
          const vars = make(own);
          const copies: gsap.TimelineVars[] = [];
          vars.onStart = () => {
            if (back) {
              vars.onComplete = vars.onComplete;
              copies.push({ ...vars });
            }
            vars.onComplete = other;
            copies.push({ ...vars });
          };
          const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
          const handle = timelineHandle(timeline);
          await run(3);
          for (const made of [...copies, vars]) {
            expect(Object.keys(made)).toEqual(['onStart']);
          }
          await run(20);
          await handle.finished;
          expect([own.mock.calls.length, other.mock.calls.length]).toEqual([
            0, 1,
          ]);
          expect([onRoot(), page]).toEqual([0, []]);
        }
      );
    });

    test('and an inherited setter defines the one put back for good: the stop after it still comes', async () => {
      const own = vi.fn();
      const x = { v: 0 };
      let stopped: unknown;
      const graphic = element(
        (): GsapHooks<any, any> => ({
          render() {},
          rest: () => [[x, { v: 0 }]],
          take() {
            const timeline = gsap.timeline(defining(own, false)).to(x, {
              v: 1,
              duration: 0.2,
              lazy: false,
              onStart() {
                const read = timeline.eventCallback('onComplete');
                timeline.eventCallback('onComplete', read);
                stopped = graphic.stopAction({ skipAnimation: true });
              },
            });
            return timeline;
          },
          takeout() {},
        }),
        { supportsNonRealTime: false }
      );
      await graphic.load({ renderType: 'realtime' } as never);
      const played = graphic.playAction({});
      await run(20);
      expect(await played).toMatchObject({ statusCode: 200 });
      expect(await stopped).toMatchObject({ statusCode: 200 });
      expect([own.mock.calls.length, x.v, onRoot(), page]).toEqual([
        1,
        0,
        0,
        [],
      ]);
      graphic.remove();
    });
  });

  describe('is one that its vars inherit, and a callback in the last draw', () => {
    const lastDraw = async (
      make: (own: gsap.Callback, other: gsap.Callback) => gsap.TimelineVars,
      change: (vars: gsap.TimelineVars, other: gsap.Callback) => void
    ) => {
      const [own, other] = [vi.fn(), vi.fn()];
      const vars = make(own, other);
      const timeline = gsap
        .timeline(vars)
        .to({}, { duration: 0.2, onComplete: () => change(vars, other) });
      const handle = timelineHandle(timeline);
      await run(20);
      await handle.finished;
      expect([onRoot(), page]).toEqual([0, []]);
      return [own.mock.calls.length, other.mock.calls.length];
    };
    test('sets another with a setter that keeps it: that runs', async () => {
      const set = (vars: gsap.TimelineVars, other: gsap.Callback) =>
        void (vars.onComplete = other);
      expect(await lastDraw(keeping, set)).toEqual([0, 1]);
    });
    test('clears it with a setter that keeps that: none runs', async () => {
      const clear = (vars: gsap.TimelineVars) =>
        void (vars.onComplete = undefined);
      expect(await lastDraw(keeping, clear)).toEqual([0, 0]);
    });
    test('puts it back with a setter that defines another: that runs', async () => {
      const make = (own: gsap.Callback, other: gsap.Callback) =>
        defining(own, true, other);
      const back = (vars: gsap.TimelineVars) =>
        void (vars.onComplete = vars.onComplete);
      expect(await lastDraw(make, back)).toEqual([0, 1]);
    });
    test('puts it back twice with a setter that defines another: it runs', async () => {
      const make = (own: gsap.Callback, other: gsap.Callback) =>
        defining(own, true, other);
      const back = (vars: gsap.TimelineVars) => {
        const { onComplete: read } = vars;
        vars.onComplete = read;
        vars.onComplete = read;
      };
      expect(await lastDraw(make, back)).toEqual([1, 0]);
    });
    test('sets another on Object.getPrototypeOf(timeline.vars): that runs, and the next timeline with that prototype has it', async () => {
      const above: gsap.TimelineVars = {};
      const make = (onComplete: gsap.Callback) =>
        Object.create(Object.assign(above, { onComplete }));
      let given: gsap.Callback | undefined;
      const set = (vars: gsap.TimelineVars, other: gsap.Callback) =>
        void (Object.getPrototypeOf(vars).onComplete = given = other);
      expect(await lastDraw(make, set)).toEqual([0, 1]);
      expect(above.onComplete).toBe(given);
    });
  });

  test('is one that its vars inherit, and a callback puts it back on Object.getPrototypeOf(timeline.vars): that has the same one after the draw', async () => {
    const own = vi.fn();
    const above: gsap.TimelineVars = { onComplete: own };
    const vars: gsap.TimelineVars = Object.create(above);
    vars.onStart = () =>
      void (Object.getPrototypeOf(vars).onComplete = vars.onComplete);
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    const handle = timelineHandle(timeline);
    await run(3);
    expect(above.onComplete).toBe(own);
    await run(20);
    await handle.finished;
    expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
  });

  test('is one that its vars inherit, and a callback makes them not extensible: for...in gives the keys in the same order after the draw', async () => {
    const own = vi.fn();
    const vars: gsap.TimelineVars = Object.create({
      data: 1,
      onComplete: own,
      id: 'x',
    });
    vars.onStart = () => void Object.preventExtensions(vars);
    const keys = () => {
      const found: string[] = [];
      for (const key in vars) found.push(key);
      return found;
    };
    const before = keys();
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    const handle = timelineHandle(timeline);
    await run(3);
    expect(Object.isExtensible(vars)).toBe(false);
    expect(keys()).toEqual(before);
    await run(20);
    await handle.finished;
    expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
  });

  test.each<[string, (vars: object) => void]>([
    ['left as they are', open],
    ['sealed', Object.seal],
  ])(
    'has a getter that needs what onStart sets, in vars that are %s: it runs, and nothing is thrown',
    async (_, close) => {
      const own = vi.fn();
      let data: { own: gsap.Callback } | undefined;
      const vars: gsap.TimelineVars = {
        onStart: () => void (data = { own }),
        get onComplete() {
          return data!.own;
        },
      };
      close(vars);
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(20);
      expect(page).toEqual([]);
      await handle.finished;
      expect([own.mock.calls.length, onRoot()]).toEqual([1, 0]);
    }
  );

  test('gets a getter from its onStart that needs what a later callback sets: that runs, and nothing is thrown', async () => {
    const other = vi.fn();
    let data: { other: gsap.Callback } | undefined;
    const timeline: gsap.core.Timeline = gsap
      .timeline({
        onComplete() {},
        onStart: () =>
          void Object.defineProperty(timeline.vars, 'onComplete', {
            configurable: true,
            get: () => data!.other,
          }),
      })
      .to({}, { duration: 0.2, onComplete: () => void (data = { other }) });
    const handle = timelineHandle(timeline);
    await run(20);
    expect(page).toEqual([]);
    await handle.finished;
    expect([other.mock.calls.length, onRoot()]).toEqual([1, 0]);
  });

  // A copy has what the vars have, also of ones that can't be written.
  describe.each<[string, (vars: gsap.TimelineVars) => void, boolean]>([
    ['left as they are', open, false],
    ['sealed', Object.seal, false],
    ['sealed by its onStart', Object.seal, true],
    ['frozen', Object.freeze, false],
    ['not configurable', fixed, false],
    ['not extensible, and inherit it', inheriting, false],
  ])('is in vars that are %s', (_, close, inDraw) => {
    describe.each<[string, (vars: gsap.TimelineVars) => gsap.TimelineVars]>([
      ['{ ...timeline.vars }', (vars) => ({ ...vars })],
      ['Object.assign({}, timeline.vars)', (vars) => Object.assign({}, vars)],
    ])('and a callback makes a copy with %s', (_, copy) => {
      /**
       * Plays a take to 1. `makes` gets it at 0.06 s, to copy its vars. Their
       * onUpdate says what it is called on, with the value then.
       */
      const played = async (
        makes: (take: gsap.core.Timeline) => void,
        onUpdate: (
          on: gsap.core.Timeline,
          value: number,
          stop: () => unknown
        ) => void
      ) => {
        const x = { v: 0 };
        let made = false;
        let take!: gsap.core.Timeline;
        const stop = () => graphic.stopAction({ skipAnimation: true });
        const graphic = element(
          (): GsapHooks<any, any> => ({
            render() {},
            rest: () => [[x, { v: 0 }]],
            take() {
              const vars: gsap.TimelineVars = {
                onComplete() {},
                onStart(this: gsap.core.Timeline) {
                  if (inDraw && this === take) close(vars);
                },
                onUpdate(this: gsap.core.Timeline) {
                  onUpdate(this, x.v, stop);
                },
              };
              if (!inDraw) close(vars);
              take = gsap.timeline(vars).to(x, {
                v: 1,
                duration: 0.2,
                lazy: false,
                onUpdate() {
                  if (made || take.time() < 0.06) return;
                  made = true;
                  makes(take);
                },
              });
              return take;
            },
            takeout() {},
          }),
          { supportsNonRealTime: false }
        );
        await graphic.load({ renderType: 'realtime' } as never);
        const answer = graphic.playAction({});
        await run(30);
        expect(await answer).toMatchObject({ statusCode: 200 });
        expect(made).toBe(true);
        graphic.remove();
        return x.v;
      };

      test('which it gives the timeline, with another onComplete: its onUpdate draws the end picture', async () => {
        const other = vi.fn();
        let shown = 0;
        await played(
          (take) => {
            take.vars = { ...copy(take.vars), onComplete: other };
          },
          (_, value) => void (shown = value)
        );
        expect([shown, onRoot(), page]).toEqual([1, 0, []]);
        expect(other).toHaveBeenCalledOnce();
      });

      test.each(['the timeline', 'another one'])(
        'which it gives %s: its onUpdate stops the graphic there, which is off air',
        async (which) => {
          let stopped: unknown;
          let to: gsap.core.Timeline | undefined;
          const value = await played(
            (take) => {
              const vars = copy(take.vars);
              if (which === 'the timeline') {
                to = take;
                to.vars = vars;
              } else to = gsap.timeline(vars).to({}, { duration: 0.1 });
            },
            (on, _, stop) => {
              if (stopped || on !== to || on.time() < 0.08) return;
              stopped = stop();
            }
          );
          expect(await stopped).toMatchObject({ statusCode: 200 });
          expect([value, onRoot(), page]).toEqual([0, 0, []]);
        }
      );
    });

    test('and a callback copies them: the copy has each key of theirs, and a timeline made of it repeats as the take does', async () => {
      const vars: gsap.TimelineVars = {
        repeat: 1,
        data: 'x',
        defaults: { ease: 'none' },
        onComplete() {},
        onStart() {
          if (inDraw) close(vars);
        },
      };
      if (!inDraw) close(vars);
      let copied: gsap.TimelineVars | undefined;
      const timeline: gsap.core.Timeline = gsap.timeline(vars).to(
        {},
        {
          duration: 0.2,
          onUpdate() {
            if (copied || timeline.time() < 0.1) return;
            copied = { ...timeline.vars };
          },
        }
      );
      const handle = timelineHandle(timeline);
      await run(30);
      await handle.finished;
      expect(Object.keys(copied!)).toEqual(Object.keys(vars));
      expect(gsap.timeline({ ...copied, paused: true }).repeat()).toBe(1);
      expect(copied).toMatchObject({ data: 'x', defaults: { ease: 'none' } });
      expect(page).toEqual([]);
    });
  });

  test.each<[string, (vars: object) => void]>([
    ['sealed', Object.seal],
    ['frozen', Object.freeze],
    ['not configurable', fixed],
  ])(
    'is in vars that are %s: timeline.vars are those in a draw too, and a delete there returns false',
    async (_, close) => {
      const own = vi.fn();
      const seen: unknown[] = [];
      const vars: gsap.TimelineVars = {
        onComplete: own,
        onStart: () =>
          void seen.push(
            timeline.vars === vars,
            timeline.eventCallback('onComplete') === own,
            Reflect.deleteProperty(timeline.vars, 'onComplete')
          ),
      };
      close(vars);
      const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
      const handle = timelineHandle(timeline);
      await run(20);
      await handle.finished;
      expect(seen).toEqual([true, true, false]);
      expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
    }
  );

  describe.each<[string, () => gsap.TimelineVars]>([
    [
      'an onReverseComplete that is not configurable',
      () =>
        Object.defineProperty({}, 'onReverseComplete', {
          value() {},
        }),
    ],
    [
      'an inherited onReverseComplete, and are not extensible',
      () => Object.create({ onReverseComplete() {} }),
    ],
  ])('is in vars with %s', (_, make) => {
    test('and a callback skips a take that repeats: it runs once, and is still there', async () => {
      const own = vi.fn();
      const vars = Object.preventExtensions(
        Object.assign(make(), { repeat: 1, onComplete: own })
      );
      let asked = false;
      const timeline = gsap.timeline(vars).to(
        {},
        {
          duration: 0.2,
          onUpdate() {
            if (asked || timeline.time() < 0.05) return;
            asked = true;
            handle.finish();
          },
        }
      );
      const handle = timelineHandle(timeline);
      await run(30);
      await handle.finished;
      expect([own.mock.calls.length, onRoot(), page]).toEqual([1, 0, []]);
      expect(vars.onComplete).toBe(own);
      timeline.restart();
      await run(30);
      expect([own.mock.calls.length, page]).toEqual([2, []]);
    });

    test('and a callback stops the graphic: it runs once, and the graphic is off air', async () => {
      const own = vi.fn();
      const x = { v: 0 };
      let stopped: unknown;
      const graphic = element(
        (): GsapHooks<any, any> => ({
          render() {},
          rest: () => [[x, { v: 0 }]],
          take() {
            const vars = Object.preventExtensions(
              Object.assign(make(), { repeat: 1, onComplete: own })
            );
            const timeline = gsap.timeline(vars).to(x, {
              v: 1,
              duration: 0.2,
              lazy: false,
              onUpdate() {
                if (stopped || timeline.time() < 0.06) return;
                stopped = graphic.stopAction({ skipAnimation: true });
              },
            });
            return timeline;
          },
          takeout() {},
        }),
        { supportsNonRealTime: false }
      );
      await graphic.load({ renderType: 'realtime' } as never);
      const played = graphic.playAction({});
      await run(30);
      expect(await played).toMatchObject({ statusCode: 200 });
      expect(await stopped).toMatchObject({ statusCode: 200 });
      expect([own.mock.calls.length, x.v, onRoot(), page]).toEqual([
        1,
        0,
        0,
        [],
      ]);
      graphic.remove();
    });
  });

  test('is in vars that a callback seals, and it sets another: an object that inherits them has that one', async () => {
    const other = vi.fn();
    let seen: unknown;
    const vars: gsap.TimelineVars = {
      onComplete() {},
      onStart() {
        Object.seal(vars);
        vars.onComplete = other;
        seen = (Object.create(timeline.vars) as gsap.TimelineVars).onComplete;
      },
    };
    const timeline = gsap.timeline(vars).to({}, { duration: 0.2 });
    const handle = timelineHandle(timeline);
    await run(20);
    await handle.finished;
    expect(seen).toBe(other);
    expect([other.mock.calls.length, page]).toEqual([1, []]);
  });

  test('makes a tween, in a take of a gsap.context(): that is of the context too', async () => {
    let made: gsap.core.Tween | undefined;
    let timeline!: gsap.core.Timeline;
    const context = gsap.context(() => {
      timeline = gsap
        .timeline({
          onComplete: () => void (made = gsap.to({}, { duration: 5 })),
        })
        .to({}, { duration: 0.1 });
    });
    const handle = timelineHandle(timeline);
    await run(20);
    await handle.finished;
    expect(made?.parent).toBeTruthy();
    context.revert();
    expect([made?.parent, page]).toEqual([null, []]);
  });

  test('makes a tween, and the take is given another context later: the tween is of that one', async () => {
    let made: gsap.core.Tween | undefined;
    const timeline = gsap
      .timeline({
        onComplete: () => void (made = gsap.to({}, { duration: 5 })),
      })
      .to({}, { duration: 0.1 });
    const handle = timelineHandle(timeline);
    const context = gsap.context(() => {});
    Object.assign(timeline, { _ctx: context });
    await run(20);
    await handle.finished;
    context.revert();
    expect([!!made, made?.parent, page]).toEqual([true, null, []]);
  });
});

describe('beside an older copy of the adapter, with the same GSAP', () => {
  /**
   * What it keeps on GSAP, and how it guards a timeline: a seek's draws are its
   * caller's, an error in a frame's goes to the page, and at its end its own
   * handles settle after one, though not at a start that a callback put it at.
   * It takes the timeline off its parent then, unless it is paused. One that
   * runs backwards and repeats is drawn at 0 once more while one of them waits.
   * Returns what settles as its handle does.
   */
  const olderCopy = () => {
    const state = (keys[KEY] ??= {
      waiting: new WeakMap(),
      seeks: new WeakSet(),
    });
    return (timeline: gsap.core.Timeline) => {
      const waiting = new Set<() => void>();
      state.waiting.set(timeline, waiting);
      state.seeks.add(timeline);
      const inner = timeline as any;
      const { render, totalTime } = inner;
      let called = false;
      inner.totalTime = function (...args: unknown[]) {
        if (!args.length) return totalTime.call(this);
        const { sought } = state;
        state.sought = timeline;
        try {
          return totalTime.apply(this, args);
        } finally {
          state.sought = sought;
        }
      };
      inner.render = function (...args: unknown[]) {
        if (state.sought === timeline) return render.apply(this, args);
        const { drawn } = state;
        state.drawn = timeline;
        if (drawn !== timeline) called = false;
        const before = timeline.totalTime();
        try {
          render.apply(this, args);
          const back = timeline.parent && timeline.reversed() && before;
          if (back && !timeline.totalTime() && timeline.repeat() > 0) {
            if (Number(args[0]) >= 0 && waiting.size) {
              inner._tTime = inner._time = 1e-8;
              render.apply(this, [0, ...args.slice(1)]);
            }
          }
        } catch (error) {
          reportError(error);
          const { then } = gsap.core.Animation.prototype;
          called ||= !inner.then;
          inner.then = then;
          const progress = timeline.totalProgress();
          const start = !progress && Number(args[0]) < 1e-6;
          if (timeline.reversed() ? start : progress === 1) {
            if (!timeline.paused()) timeline.parent?.remove(timeline);
            if (!called) then.call(timeline).catch(reportError);
            inner.then = then;
            for (const settle of waiting) settle();
            waiting.clear();
          }
        } finally {
          state.drawn = drawn;
        }
        return this;
      };
      return new Promise<void>((resolve) => {
        waiting.add(resolve);
        void timeline.then(() => {
          waiting.delete(resolve);
          resolve();
        });
      });
    };
  };
  const KEY = Symbol.for('@taktful/gsap-adapter:frames');
  const NEWER = Symbol.for('@taktful/gsap-adapter:frames:2');
  const keys = gsap.core.Animation as unknown as Record<symbol, any>;
  const thisCopy = async () => {
    vi.resetModules();
    vi.doMock('gsap', () => ({ gsap, default: gsap }));
    const copy = await import('../src/gsap.ts');
    vi.doUnmock('gsap');
    return copy;
  };

  type Guard = ReturnType<typeof olderCopy>;
  /** `run` with both, on a GSAP that has had neither, loaded in that order. */
  const beside = async (
    olderFirst: boolean,
    run: (older: Guard, handleOf: typeof timelineHandle) => Promise<void>
  ) => {
    const kept = [KEY, NEWER].map((key) => [key, keys[key]] as const);
    for (const [key] of kept) delete keys[key];
    try {
      const older = olderFirst ? olderCopy() : undefined;
      const { timelineHandle: handleOf } = await thisCopy();
      await run(older ?? olderCopy(), handleOf);
    } finally {
      for (const [key, value] of kept) {
        if (value) keys[key] = value;
        else delete keys[key];
      }
    }
  };

  test("two of this one: an onComplete read in a draw of a timeline of one is the graphic's in a timeline of the other", async () => {
    const own = vi.fn();
    let read: gsap.Callback | undefined;
    const first = gsap.timeline({ onComplete: own }).to(
      {},
      {
        duration: 0.2,
        onUpdate: () => void (read = first.eventCallback('onComplete')),
      }
    );
    timelineHandle(first);
    await run(2);
    const { timelineHandle: handleOf } = await thisCopy();
    expect(handleOf).not.toBe(timelineHandle);
    const second = gsap
      .timeline({ onComplete: read })
      .to({}, { duration: 0.2 });
    handleOf(second);
    await run(1);
    expect(second.eventCallback('onComplete')).toBe(own);
    await run(20);
    expect([own.mock.calls.length, onRoot(), page]).toEqual([2, 0, []]);
  });

  test.each([true, false])('the older one loaded first: %s', async (first) => {
    await beside(first, async (older, handleOf) => {
      // One that the older copy has a handle of too, and one of this copy's.
      for (const shared of [true, false]) {
        let ends = 0;
        const x = { v: 0 };
        const timeline: gsap.core.Timeline = gsap
          .timeline({
            repeat: 1,
            onRepeat: () => handle.finish(),
            onComplete: () => void ends++,
          })
          .to(x, { v: 1, duration: 0.3 });
        const olders = shared ? older(timeline) : undefined;
        const handle = handleOf(timeline);
        await run(6);
        await run(1, 350);
        await Promise.all([handle.finished, olders]);
        expect([x.v, ends, onRoot()]).toEqual([1, 1, 0]);
      }
    });
    expect(page).toEqual([]);
  });

  // The older one loaded first, and the first to have a handle.
  const orders: [boolean, boolean][] = [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ];
  test.each(orders)(
    'a function that waits throws: the handles of both settle (the older one loaded first: %s, its handle made first: %s)',
    async (loaded, made) => {
      await beside(loaded, async (older, handleOf) => {
        let ends = 0;
        const settled = [vi.fn(), vi.fn()];
        const timeline = gsap
          .timeline({ onComplete: () => void ends++ })
          .to({}, { duration: 0.3 });
        const makes = [
          () => older(timeline).then(settled[0]),
          () => handleOf(timeline).finished.then(settled[1]),
        ];
        if (!made) makes.reverse();
        void makes[0]!();
        void timeline.then(() => {
          throw new Error('waiter');
        });
        void makes[1]!();
        await run(40);
        expect([ends, onRoot(), page]).toEqual([1, 0, ['waiter']]);
        for (const each of settled) expect(each).toHaveBeenCalledOnce();
      });
    }
  );

  test.each(orders)(
    'after one that threw, as it is played again: a then() still leaves its onComplete to run (the older one loaded first: %s, its handle made first: %s)',
    async (loaded, made) => {
      await beside(loaded, async (older, handleOf) => {
        let [ends, rounds] = [0, 0];
        const timeline: gsap.core.Timeline = gsap
          .timeline({ repeat: 1, onComplete: () => void ends++ })
          .to(
            {},
            {
              duration: 0.3,
              onComplete() {
                if (rounds++ !== 2) return;
                handle.finish();
                void timeline.then();
              },
            }
          );
        if (made) void older(timeline);
        const handle = handleOf(timeline);
        if (!made) void older(timeline);
        void timeline.then(() => {
          if (!page.length) throw new Error('waiter');
        });
        await run(60);
        expect([ends, rounds, page]).toEqual([1, 2, ['waiter']]);
        timeline.restart();
        await run(6);
        await run(1, 350);
        await run(40);
        expect([ends, onRoot(), page]).toEqual([2, 0, ['waiter']]);
      });
    }
  );

  test.each(orders)(
    'its own onComplete throws, and so does a function that waits: the handles of both settle (the older one loaded first: %s, its handle made first: %s)',
    async (loaded, made) => {
      await beside(loaded, async (older, handleOf) => {
        const settled = [vi.fn(), vi.fn()];
        const timeline = gsap
          .timeline({
            onComplete() {
              throw new Error('own');
            },
          })
          .to({}, { duration: 0.3 });
        void timeline.then(() => {
          throw new Error('waiter');
        });
        const makes = [
          () => older(timeline).then(settled[0]),
          () => handleOf(timeline).finished.then(settled[1], settled[1]),
        ];
        if (!made) makes.reverse();
        for (const make of makes) void make();
        await run(40);
        expect(page).toContain('own');
        for (const each of settled) expect(each).toHaveBeenCalledOnce();
      });
    }
  );

  // GSAP has taken it off its root when its own runs, not when a tween's does.
  // Paused there at its start, it doesn't call those that wait.
  test.each(
    orders.flatMap((order) =>
      ['its own', "a tween's"].map((whose) => [whose, ...order] as const)
    )
  )(
    '%s onReverseComplete pauses it and throws: the handles of both settle (the older one loaded first: %s, its handle made first: %s)',
    async (whose, loaded, made) => {
      await beside(loaded, async (older, handleOf) => {
        const settled = [vi.fn(), vi.fn()];
        const vars = {
          onReverseComplete() {
            timeline.pause();
            throw new Error('boom');
          },
        };
        const own = whose === 'its own';
        const timeline: gsap.core.Timeline = gsap
          .timeline(own ? vars : {})
          .to({}, { duration: 0.3, ...(own ? {} : vars) })
          .totalProgress(1, true)
          .reverse();
        const makes = [
          () => older(timeline).then(settled[0]),
          () => handleOf(timeline).finished.then(settled[1]),
        ];
        if (!made) makes.reverse();
        for (const make of makes) void make();
        await run(40);
        expect([onRoot(), page]).toEqual([own ? 0 : 1, ['boom']]);
        for (const each of settled) expect(each).toHaveBeenCalledOnce();
      });
    }
  );

  test.each(orders)(
    'in one that both guard too, its own onComplete and a function that waits throw: the handles of both settle (the older one loaded first: %s, its handle made first: %s)',
    async (loaded, made) => {
      await beside(loaded, async (older, handleOf) => {
        const settled = [vi.fn(), vi.fn()];
        const timeline = gsap
          .timeline({
            onComplete() {
              throw new Error('own');
            },
          })
          .to({}, { duration: 0.3 });
        const parent = gsap.timeline().add(timeline).to({}, { duration: 0.3 });
        const makes = [
          () => {
            void older(parent);
            void older(timeline).then(settled[0]);
          },
          () => {
            handleOf(parent);
            void handleOf(timeline).finished.then(settled[1]);
          },
        ];
        if (!made) makes.reverse();
        makes[0]!();
        void timeline.then(() => {
          throw new Error('waiter');
        });
        makes[1]!();
        await run(40);
        expect([onRoot(), page]).toEqual([0, ['own', 'waiter']]);
        for (const each of settled) expect(each).toHaveBeenCalledOnce();
      });
    }
  );

  test.each(
    orders.flatMap((order) => [0, 1].map((n) => [...order, n] as const))
  )(
    'a callback calls finish() and pauses it, and its own onComplete throws: that runs once (the older one loaded first: %s, its handle made first: %s, repeat: %i)',
    async (loaded, made, repeat) => {
      await beside(loaded, async (older, handleOf) => {
        const settled = [vi.fn(), vi.fn()];
        const it = pausedAndThrows(repeat);
        const makes = [
          () => void older(it.timeline).then(settled[0]),
          () => {
            it.handle = handleOf(it.timeline);
            void it.handle.finished.then(settled[1]);
          },
        ];
        if (!made) makes.reverse();
        for (const make of makes) make();
        await run(40);
        expect([it.ends(), page]).toEqual([1, ['own']]);
        for (const each of settled) expect(each).toHaveBeenCalledOnce();
      });
    }
  );

  describe.each<[string, (vars: gsap.TimelineVars) => void, boolean]>([
    ['frozen', (vars) => void Object.freeze(vars), false],
    [
      'with callbackScope: null',
      (vars) => void Object.assign(vars, { callbackScope: null }),
      true,
    ],
  ])('in vars %s', (_, change, open) => {
    // Five times where it can't.
    once(open, 5)(
      'a callback calls finish() and pauses it, and its own onComplete throws',
      async (times) => {
        await beside(true, async (older, handleOf) => {
          const settled = [vi.fn(), vi.fn()];
          const it = pausedAndThrows(0);
          const { vars } = it.timeline;
          change(vars);
          void older(it.timeline).then(settled[0]);
          it.handle = handleOf(it.timeline);
          void it.handle.finished.then(settled[1]);
          await run(40);
          expect([it.ends(), page]).toEqual([times, owns(times)]);
          expect(it.timeline.vars).toBe(vars);
          for (const each of settled) expect(each).toHaveBeenCalledOnce();
        });
      }
    );
  });

  // A kill takes it off its parent, as an end does, but nothing has ended.
  test.each([false, true])(
    'a callback cancels it in the frame that takes it to its end: neither handle settles (finish() first: %s)',
    async (skip) => {
      await beside(true, async (older, handleOf) => {
        const settled = vi.fn();
        let ends = 0;
        const timeline: gsap.core.Timeline = gsap
          .timeline({ repeat: 1, onComplete: () => void ends++ })
          .to(
            {},
            {
              duration: 0.2,
              onComplete() {
                if (skip) handle.finish();
                handle.cancel!();
              },
            }
          );
        void older(timeline).then(settled);
        const handle = handleOf(timeline);
        void handle.finished.then(settled);
        await run(3);
        await run(1, 350);
        await run(20);
        expect([ends, onRoot(), page]).toEqual([0, 0, []]);
        expect(settled).not.toHaveBeenCalled();
      });
    }
  );

  test('a callback pauses it and moves it to where it ends: its handles wait until it is played', async () => {
    await beside(true, async (older, handleOf) => {
      const settled = [vi.fn(), vi.fn()];
      let [ends, moved] = [0, false];
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          onUpdate() {
            if (moved) return;
            moved = true;
            timeline.pause().totalProgress(0, true);
          },
          onComplete: () => void ends++,
        })
        .to({}, { duration: 0.3 })
        .totalProgress(1, true)
        .reverse();
      void older(timeline).then(settled[0]);
      void handleOf(timeline).finished.then(settled[1]);
      await run(20);
      expect(ends).toBe(0);
      for (const each of settled) expect(each).not.toHaveBeenCalled();
      timeline.play();
      await run(40);
      expect([ends, onRoot(), page]).toEqual([1, 0, []]);
      for (const each of settled) expect(each).toHaveBeenCalledOnce();
    });
  });

  test('its own onComplete plays it again and throws: its handle settles at its next end', async () => {
    await beside(true, async (older, handleOf) => {
      let ends = 0;
      const settled = vi.fn();
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          onComplete() {
            if (ends++) return;
            timeline.restart();
            throw new Error('own');
          },
        })
        .to({}, { duration: 0.3 });
      void older(timeline);
      void handleOf(timeline).finished.then(settled);
      await run(20);
      expect([ends, page]).toEqual([1, ['own']]);
      expect(settled).not.toHaveBeenCalled();
      await run(20);
      expect([ends, onRoot()]).toEqual([2, 0]);
      expect(settled).toHaveBeenCalledOnce();
    });
  });

  test('a callback of one that runs backwards calls finish(), and a function that waits throws: its handle settles', async () => {
    await beside(true, async (older, handleOf) => {
      const settled = vi.fn();
      let finished = false;
      const timeline: gsap.core.Timeline = gsap.timeline({
        onUpdate() {
          if (finished || timeline.totalTime() > 0.3) return;
          finished = true;
          handle.finish();
        },
      });
      timeline.to({}, { duration: 0.4 }).totalProgress(1, true).reverse();
      void timeline.then(() => {
        throw new Error('waiter');
      });
      void older(timeline);
      const handle = handleOf(timeline);
      void handle.finished.then(settled);
      await run(40);
      expect(page).toEqual(['waiter']);
      expect(settled).toHaveBeenCalledOnce();
    });
  });

  // GSAP takes it off its root without its onComplete, and no frame draws it.
  test('a callback calls finish(), pauses it and plays it: the first handle settles too', async () => {
    await beside(true, async (older, handleOf) => {
      const settled = [vi.fn(), vi.fn()];
      const timeline: gsap.core.Timeline = gsap.timeline().to(
        {},
        {
          duration: 0.4,
          onComplete() {
            handle.finish();
            timeline.pause().play();
            void handleOf(timeline).finished.then(settled[1]);
          },
        }
      );
      void older(timeline);
      const handle = handleOf(timeline);
      void handle.finished.then(settled[0]);
      await run(6);
      await run(1, 350);
      await run(40);
      expect(onRoot()).toBe(0);
      for (const each of settled) expect(each).toHaveBeenCalledOnce();
    });
  });

  test('the same once it was cancelled and is played again: both handles settle', async () => {
    await beside(true, async (older, handleOf) => {
      const settled = [vi.fn(), vi.fn()];
      const timeline: gsap.core.Timeline = gsap.timeline().to(
        {},
        {
          duration: 0.4,
          onComplete() {
            handle.finish();
            timeline.pause().play();
            void handleOf(timeline).finished.then(settled[1]);
          },
        }
      );
      void older(timeline);
      const handle = handleOf(timeline);
      void handle.finished.then(settled[0]);
      await run(2);
      handle.cancel!();
      timeline.restart();
      await run(6);
      await run(1, 350);
      await run(40);
      expect(onRoot()).toBe(0);
      for (const each of settled) expect(each).toHaveBeenCalledOnce();
    });
  });

  test("a handle of this one isn't one that the older one waits for: a take that runs backwards ends once", async () => {
    await beside(true, async (older, handleOf) => {
      const settled = [vi.fn(), vi.fn(), vi.fn()];
      let ends = 0;
      const timeline: gsap.core.Timeline = gsap
        .timeline({
          repeat: 1,
          onRepeat() {
            handle.finish();
            timeline
              .then(() => {
                throw new Error('waiter');
              })
              .catch(() => undefined);
            void handleOf(timeline).finished.then(settled[2], settled[2]);
          },
          onReverseComplete: () => void ends++,
        })
        .to({}, { duration: 0.4 })
        .totalProgress(1, true)
        .reverse();
      void older(timeline).then(settled[0]);
      const handle = handleOf(timeline);
      void handle.finished.then(settled[1]);
      await run(60);
      expect([ends, onRoot()]).toEqual([1, 0]);
      for (const each of settled) expect(each).toHaveBeenCalledOnce();
    });
  });
});

// GSAP ends one that is drawn at 0, but leaves it on its root, and the next
// frame draws it before its start.
describe('a take that runs backwards, skipped to its start (item 398)', () => {
  /** Back from 1 to 2, on air, and the calls of its onReverseComplete. */
  const back = async (vars: gsap.TimelineVars, immediateRender: boolean) => {
    const x = { v: 0 };
    const log: string[] = [];
    let takes = 0;
    const graphic = element(
      () =>
        ({
          render() {},
          take() {
            // Only the first one: an update or a play leaves its picture.
            if (takes++) return;
            return gsap
              .timeline({
                ...vars,
                onReverseComplete: () => void log.push(`end ${x.v}`),
              })
              .fromTo(
                x,
                { v: 2 },
                { v: 1, duration: 0.3, ease: 'none', immediateRender }
              )
              .totalProgress(1, true)
              .reverse();
          },
          takeout: () => void log.push(`takeout ${x.v}`),
          rest: () => [[x, { v: 0 }]],
        }) as unknown as GsapHooks<any, any>,
      { supportsNonRealTime: false }
    );
    await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
    const played = graphic.playAction({});
    await settle();
    await run(6);
    expect(x.v).toBeCloseTo(1.4, 5);
    log.length = 0;
    return { graphic, x, log, played };
  };
  const skip = { skipAnimation: true };

  test.each<[string, gsap.TimelineVars]>([
    ['without a repeat', {}],
    ['with a repeat', { repeat: 1 }],
    ['with a yoyo', { repeat: 2, yoyo: true }],
  ])('%s: a stop from outside a callback', async (_, vars) => {
    for (const immediateRender of [true, false]) {
      const { graphic, x, log, played } = await back(vars, immediateRender);
      const stopped = await graphic.stopAction(skip);
      expect([stopped?.statusCode, (await played)?.statusCode]).toEqual([
        200, 200,
      ]);
      for (let i = 0; i < 10; i++) {
        expect([x.v, onRoot()]).toEqual([0, 0]);
        await run(1);
      }
      expect(log).toEqual(['end 2', 'takeout 2']);
    }
  });

  test.each<[string, gsap.TimelineVars]>([
    ['without a repeat', {}],
    ['with a repeat', { repeat: 1 }],
  ])('%s: an update keeps its end, and a stop after it', async (_, vars) => {
    for (const immediateRender of [true, false]) {
      const { graphic, x, log } = await back(vars, immediateRender);
      const updated = await graphic.updateAction({ data: { a: 1 }, ...skip });
      expect(updated?.statusCode).toBe(200);
      for (let i = 0; i < 10; i++) {
        expect([x.v, onRoot()]).toEqual([2, 0]);
        await run(1);
      }
      expect((await graphic.stopAction(skip))?.statusCode).toBe(200);
      for (let i = 0; i < 10; i++) {
        expect([x.v, onRoot()]).toEqual([0, 0]);
        await run(1);
      }
      expect(log).toEqual(['end 2', 'takeout 2']);
    }
  });

  test('played again after a function that waits threw: a handle from then no longer waits, and it ends once', async () => {
    let [ends, armed] = [0, true];
    const timeline: gsap.core.Timeline = gsap
      .timeline({
        repeat: 1,
        onReverseComplete() {
          ends++;
          if (armed) timelineHandle(timeline).finished.catch(() => undefined);
        },
      })
      .to({}, { duration: 0.25 })
      .totalProgress(1)
      .reverse();
    timeline
      .then(() => {
        if (armed) throw new Error('waiter');
      })
      .catch(() => undefined);
    void timelineHandle(timeline);
    // Drawn at 0 exactly.
    await run(4, 250);
    expect([page.includes('waiter'), onRoot()]).toEqual([true, 0]);
    [ends, armed] = [0, false];
    timeline.totalProgress(1, true);
    if (!timeline.parent)
      gsap.globalTimeline.add(timeline, gsap.globalTimeline.time());
    timeline.reverse();
    await run(4);
    timelineHandle(timeline).finish();
    await run(20);
    expect([ends, onRoot()]).toEqual([1, 0]);
  });

  test('restarted after a finish(), or played forward, it is back on the root and ends', async () => {
    for (const act of ['restart', 'play'] as const) {
      const { timeline, x } = made();
      await run(3);
      timelineHandle(timeline).finish();
      expect([x.v, onRoot()]).toEqual([0, 0]);
      timeline[act]();
      expect(timeline.reversed()).toBe(false);
      await run(3);
      expect(x.v).toBeCloseTo(0.2, 5);
      await run(20);
      expect([x.v, onRoot()]).toEqual([1, 0]);
    }
  });

  test('paused in its onReverseComplete, it stays where it is', async () => {
    const { timeline, x } = made({
      onReverseComplete: () => void timeline.pause(),
    });
    await run(3);
    timelineHandle(timeline).finish();
    await run(5);
    expect([x.v, timeline.totalTime(), onRoot()]).toEqual([0, 0, 1]);
  });

  test('past an addPause(), by a stop in its onRepeat: off air, and it ends once', async () => {
    const x = { v: 0 };
    const log: string[] = [];
    let stopped: unknown;
    const graphic = element(
      () =>
        ({
          render() {},
          take: () =>
            gsap
              .timeline({
                repeat: 2,
                onRepeat: () => void (stopped ??= graphic.stopAction(skip)),
                onReverseComplete: () => void log.push(`end ${x.v}`),
              })
              .fromTo(x, { v: 2 }, { v: 1, duration: 0.3, ease: 'none' })
              .addPause(0.07)
              .totalProgress(1, true)
              .reverse(),
          takeout: () => void log.push(`takeout ${x.v}`),
          rest: () => [[x, { v: 0 }]],
        }) as unknown as GsapHooks<any, any>,
      { supportsNonRealTime: false }
    );
    await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
    void graphic.playAction({});
    await settle();
    await run(6);
    await run(1, 350);
    expect(((await stopped) as { statusCode: number }).statusCode).toBe(200);
    for (let i = 0; i < 10; i++) {
      expect([x.v, onRoot()]).toEqual([0, 0]);
      await run(1);
    }
    expect(log).toEqual(['end 2', 'takeout 2']);
  });

  test('past more markers of addPause() than it is drawn times, by a finish() in its onRepeat', async () => {
    const x = { v: 0 };
    let ends = 0;
    const timeline: gsap.core.Timeline = gsap
      .timeline({
        repeat: 2,
        onRepeat: () => handle?.finish(),
        onReverseComplete: () => void ends++,
      })
      .fromTo(x, { v: 2 }, { v: 1, duration: 0.4, ease: 'none' });
    for (let i = 1; i < 8; i++) timeline.addPause(i * 0.05);
    timeline.totalProgress(1, true).reverse();
    const handle = timelineHandle(timeline);
    await run(2);
    await run(1, 500);
    await run(10);
    expect([x.v, ends, timeline.totalTime()]).toEqual([2, 1, 0]);
  });

  // It has ended then, but GSAP goes on with the repeat, off its start again.
  test('with two repeats, by a finish() in its first onRepeat: it ends once', async () => {
    const x = { v: 0 };
    let [ends, repeats] = [0, 0];
    const timeline: gsap.core.Timeline = gsap
      .timeline({
        repeat: 2,
        onRepeat: () => void (repeats++ || handle.finish()),
        onReverseComplete: () => void ends++,
      })
      .add(
        gsap
          .timeline()
          .fromTo(
            x,
            { v: 2 },
            { v: 1, duration: 0.2, ease: 'none', immediateRender: false },
            0.05
          )
      );
    timeline.totalProgress(1, true).reverse();
    const handle = timelineHandle(timeline);
    await run(40);
    expect([ends, timeline.totalTime(), onRoot()]).toEqual([1, 0, 0]);
  });

  test.each<[string, From]>([
    ['its onUpdate', 'onUpdate'],
    ['its onRepeat', 'onRepeat'],
    ["a tween's callback", 'child'],
  ])(
    'by %s, and its onReverseComplete throws: one error, and it is not called again',
    async (_, from) => {
      for (const always of [true, false]) {
        page.length = 0;
        const caught: string[] = [];
        let [ends, asked] = [0, false];
        const act = (which: From) => () => {
          if (which !== from || asked || !handle) return;
          asked = true;
          try {
            handle.finish();
          } catch (error) {
            caught.push((error as Error).message);
          }
        };
        let handle: ReturnType<typeof timelineHandle> | undefined;
        const { timeline, x } = made({
          // With a repeat, GSAP goes on after a seek that failed, and ends it.
          repeat: from === 'onUpdate' ? 0 : 1,
          onUpdate: act('onUpdate'),
          onRepeat: act('onRepeat'),
          onReverseComplete() {
            if (++ends === 1 || always) throw new Error(`end ${ends}`);
          },
        });
        timeline.getChildren()[0]!.vars.onReverseComplete = act('child');
        handle = timelineHandle(timeline);
        await run(6);
        await run(1, 350);
        await run(30);
        // In the finish() itself, or in the draw at its end after that.
        const [told, other] =
          from === 'onUpdate' ? [caught, page] : [page, caught];
        expect([told, other, ends]).toEqual([['end 1'], [], 1]);
      }
    }
  );

  /** As the callback acts on its own timeline after its finish(). */
  test.each<
    [string, (it: gsap.core.Timeline, x: { v: number }) => void, number]
  >([
    ['writes', (_, x) => void (x.v = 9), 9],
    ['calls gsap.set()', (_, x) => void gsap.set(x, { v: 9 }), 9],
    ['kills it and writes', (it, x) => void (it.kill(), (x.v = 9)), 9],
    ['reverts it', (it) => void it.revert(), 0],
  ])(
    'by its onReverseComplete, which then %s: that stays',
    async (_, act, value) => {
      for (const immediateRender of [true, false]) {
        const x = { v: 0 };
        const timeline: gsap.core.Timeline = gsap
          .timeline({
            onReverseComplete() {
              handle.finish();
              act(timeline, x);
            },
          })
          .fromTo(
            x,
            { v: 2 },
            { v: 1, duration: 0.3, ease: 'none', immediateRender }
          );
        timeline.totalProgress(1, true).reverse();
        const handle = timelineHandle(timeline);
        await run(20);
        expect([x.v, onRoot()]).toEqual([value, 0]);
      }
    }
  );

  // GSAP doesn't draw a paused one, nor what is in it, nor move one at
  // timeScale(0): that such a one isn't where the timeline around it has it is
  // no reason to draw them all again.
  test.each<[string, (y: { v: number }) => gsap.core.Animation]>([
    [
      'a paused tween',
      (y) => {
        const tween = gsap.to(y, { v: 1, duration: 0.3 });
        return tween.totalProgress(1).pause();
      },
    ],
    [
      'a tween at timeScale(0)',
      (y) => {
        const tween = gsap.to(y, { v: 1, duration: 0.3 });
        return tween.totalProgress(1).timeScale(0);
      },
    ],
    [
      'a timeline paused by its addPause()',
      (y) =>
        gsap
          .timeline()
          .fromTo(
            y,
            { v: 2 },
            { v: 1, duration: 0.3, ease: 'none', lazy: false }
          )
          .addPause(0.07),
    ],
    [
      'a timeline paused by its addPause(), two levels up,',
      (y) =>
        gsap
          .timeline()
          .add(
            gsap
              .timeline()
              .fromTo(
                y,
                { v: 2 },
                { v: 1, duration: 0.3, ease: 'none', lazy: false }
              )
          )
          .addPause(0.07),
    ],
  ])(
    'by its onReverseComplete, which then writes, with %s in it, which GSAP leaves: that stays',
    async (_, paused) => {
      for (const [act, value] of [
        [(_, x) => void (x.v = 9), 9],
        [(_, x) => void gsap.set(x, { v: 9 }), 9],
        [(it) => void it.revert({ kill: false }), 0],
      ] satisfies [
        (it: gsap.core.Timeline, x: { v: number }) => void,
        number,
      ][]) {
        const [x, y] = [{ v: 0 }, { v: 0 }];
        let ends = 0;
        const timeline: gsap.core.Timeline = gsap
          .timeline({
            onReverseComplete() {
              ends++;
              handle.finish();
              act(timeline, x);
            },
          })
          .fromTo(
            x,
            { v: 2 },
            { v: 1, duration: 0.3, ease: 'none', lazy: false }
          )
          .add(paused(y), 0);
        timeline.totalProgress(1, true).reverse();
        const handle = timelineHandle(timeline);
        await run(6);
        await run(1, 350);
        await run(10);
        expect([x.v, ends]).toEqual([value, 1]);
      }
    }
  );

  test('by its onReverseComplete, which then seeks it to before its start: as without the finish(), and off the root', async () => {
    for (const immediateRender of [true, false]) {
      for (const ms of [20, 23]) {
        const got: number[] = [];
        for (const calls of [false, true]) {
          const x = { v: 0 };
          const timeline: gsap.core.Timeline = gsap
            .timeline({
              onReverseComplete() {
                if (calls) handle.finish();
                timeline.totalTime(-0.01, true);
              },
            })
            .fromTo(
              x,
              { v: 2 },
              { v: 1, duration: 0.3, ease: 'none', immediateRender }
            );
          timeline.totalProgress(1, true).reverse();
          const handle = timelineHandle(timeline);
          await run(20, ms);
          expect(onRoot()).toBe(0);
          got.push(x.v);
        }
        expect(got[1]).toBe(got[0]);
      }
    }
  });

  // Its start value isn't written: GSAP ends such a one at the value from
  // before the tween, and a finish() that comes after its end changes nothing.
  test('by its onReverseComplete as it ends by itself, with immediateRender: false: it keeps the value that GSAP left', async () => {
    for (const calls of [false, true]) {
      const x = { v: 0 };
      const timeline = gsap
        .timeline({ onReverseComplete: () => void (calls && handle.finish()) })
        .fromTo(
          x,
          { v: 2 },
          { v: 1, duration: 0.3, ease: 'none', immediateRender: false }
        );
      timeline.totalProgress(1, true).reverse();
      const handle = timelineHandle(timeline);
      await run(20, 23);
      expect([x.v, onRoot()]).toEqual([0, 0]);
    }
  });

  /** Runs back from 1 to 0. */
  const made = (vars: gsap.TimelineVars = {}) => {
    const x = { v: 0 };
    const timeline: gsap.core.Timeline = gsap
      .timeline(vars)
      .to(x, { v: 1, duration: 0.3, ease: 'none' })
      .totalProgress(1, true);
    timeline.reverse();
    return { timeline, x };
  };
});

// GSAP puts such a one back on its root as finish() seeks it.
describe('a take without a length, stopped by its onComplete (item 398)', () => {
  test.each<[string, (it: gsap.core.Timeline, x: { v: number }) => void]>([
    ['an empty one', () => {}],
    ['.call()', (it) => void it.call(() => {})],
    ['.set()', (it, x) => void it.set(x, { v: 1 })],
  ])(
    '%s: it ends once, off the root, and the graphic stays off air',
    async (_, fill) => {
      const x = { v: 0 };
      let ends = 0;
      let stopped: ReturnType<typeof graphic.stopAction> | undefined;
      const graphic: ReturnType<typeof element> = element(
        () =>
          ({
            render() {},
            take() {
              const timeline = gsap.timeline({
                onComplete() {
                  ends++;
                  stopped ??= graphic.stopAction({ skipAnimation: true });
                },
              });
              fill(timeline, x);
              return timeline;
            },
            rest: () => [[x, { v: 0 }]],
          }) as unknown as GsapHooks<any, any>,
        { supportsNonRealTime: false }
      );
      await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
      const played = graphic.playAction({});
      await settle();
      await run(1);
      expect([(await played)?.statusCode, (await stopped)?.statusCode]).toEqual(
        [200, 200]
      );
      for (let i = 0; i < 10; i++) {
        expect([x.v, ends, onRoot()]).toEqual([0, 1, 0]);
        await run(1);
      }
    }
  );
});

// The draw that ends it once more, as finish() was called in a draw, is one
// without callbacks. GSAP doesn't call what waits with then() in that.
describe('what begins to wait for the end after a finish() by a callback (item 398)', () => {
  interface Late {
    /** Called by the first onRepeat, right after its finish(). */
    then?: (timeline: gsap.core.Timeline, y: { v: number }) => void;
    /** Called after that: at once, or by a tween later in the same draw. */
    wait: (timeline: gsap.core.Timeline) => void;
    late?: boolean;
    host?: boolean;
    vars?: gsap.TimelineVars;
  }
  const extend: NonNullable<Late['then']> = (timeline, y) =>
    void timeline.to(y, { v: 5, duration: 0.1 }).pause().play();
  /** Plays a yoyo of 0.4 s a round, whose onRepeat calls finish(). */
  const played = async ({ then, wait, late, host, vars }: Late) => {
    const [x, y] = [{ v: 0 }, { v: 0 }];
    let [ends, asked, waits] = [0, false, false];
    const settled = vi.fn();
    const begin = () => {
      if (!asked || waits) return;
      waits = true;
      wait(timeline);
    };
    const timeline = gsap
      .timeline({
        repeat: 1,
        yoyo: true,
        ...vars,
        onComplete: () => void ends++,
        onRepeat() {
          if (asked) return;
          asked = true;
          first.finish();
          then?.(timeline, y);
          if (!late) begin();
        },
      })
      .fromTo(
        x,
        { v: 2 },
        { v: 1, duration: 0.4, ease: 'none', immediateRender: false }
      )
      .to({}, { duration: 0.4, onUpdate: () => void (late && begin()) }, 0);
    if (host) {
      gsap
        .timeline({ smoothChildTiming: true })
        .to({}, { duration: 0.05 })
        .add(timeline)
        .to({}, { duration: 30 });
    }
    const first = timelineHandle(timeline);
    void first.finished.then(settled);
    await run(80);
    expect(waits).toBe(true);
    expect(settled).toHaveBeenCalledOnce();
    return { timeline, ends };
  };

  test.each(['then', 'handle'])(
    'after a yoyo is extended and resumed, a new %s settles',
    async (watch) => {
      const at: number[] = [];
      const { ends } = await played({
        then: extend,
        wait(timeline) {
          const told = () => void at.push(timeline.totalTime());
          if (watch === 'then') void timeline.then(told);
          else void timelineHandle(timeline).finished.then(told);
        },
      });
      // Not before what was added has played.
      expect(at).toEqual([1]);
      expect([ends, onRoot(), page]).toEqual([1, 0, []]);
    }
  );

  test('one that is not made longer, in a timeline of the page: it settles', async () => {
    const told = vi.fn();
    const { ends } = await played({
      late: true,
      host: true,
      vars: { yoyo: false },
      wait: (timeline) => void timeline.then(told),
    });
    expect(told).toHaveBeenCalledOnce();
    expect([ends, page]).toEqual([1, []]);
  });

  test('one of them throws: the page has the error once, and a handle after it settles', async () => {
    const told = vi.fn();
    const { ends, timeline } = await played({
      then: extend,
      wait(it) {
        void it.then(() => {
          throw new Error('waiter');
        });
        void timelineHandle(it).finished.then(told);
      },
    });
    expect(told).toHaveBeenCalledOnce();
    expect([ends, onRoot(), page]).toEqual([1, 0, ['waiter']]);
    expect(timeline.then).toBeTypeOf('function');
  });

  test('one that plays what was added: they are called as that ends, not before', async () => {
    const [x, y] = [{ v: 0 }, { v: 0 }];
    const at: number[] = [];
    let asked = false;
    const timeline = gsap
      .timeline({
        onUpdate() {
          if (asked || timeline.totalTime() < 0.1) return;
          asked = true;
          handle.finish();
          timeline.to(y, { v: 5, duration: 0.1 });
          void timeline.then(() => void at.push(timeline.totalTime()));
        },
      })
      .to(x, { v: 1, duration: 0.4 });
    const handle = timelineHandle(timeline);
    await run(60);
    expect([at, y.v, onRoot(), page]).toEqual([[0.5], 5, 0, []]);
  });

  test('one of them plays it again: it ends once more, and that one is not called again', async () => {
    const told = vi.fn();
    const { ends } = await played({
      then: extend,
      wait: (timeline) =>
        void timeline.then(() => {
          told();
          timeline.restart();
        }),
    });
    expect(told).toHaveBeenCalledOnce();
    expect([ends, onRoot(), page]).toEqual([2, 0, []]);
  });

  test('one of them plays it again and throws: a handle after it settles as it ends again', async () => {
    let calls = 0;
    const at: number[] = [];
    const { ends } = await played({
      then: extend,
      wait(it) {
        void it.then(() => {
          if (calls++) return;
          it.restart();
          throw new Error('waiter');
        });
        void timelineHandle(it).finished.then(
          () => void at.push(it.totalProgress())
        );
      },
    });
    expect([ends, at, onRoot(), page]).toEqual([2, [1], 0, ['waiter']]);
  });

  test('begun by its own onComplete, and the first throws: a handle after it settles', async () => {
    const told = vi.fn();
    const [x, y] = [{ v: 0 }, { v: 0 }];
    const timeline = gsap
      .timeline({
        repeat: 1,
        yoyo: true,
        onComplete() {
          if (told.mock.calls.length || timeline.totalDuration() > 0.8) return;
          handle.finish();
          extend(timeline, y);
          void timeline.then(() => {
            throw new Error('waiter');
          });
          void timelineHandle(timeline).finished.then(told);
        },
      })
      .fromTo(
        x,
        { v: 2 },
        { v: 1, duration: 0.4, ease: 'none', immediateRender: false }
      );
    const handle = timelineHandle(timeline);
    await run(80);
    expect(told).toHaveBeenCalledOnce();
    expect([onRoot(), page]).toEqual([0, ['waiter']]);
  });

  test('after one that threw, as it is played again: a then() still leaves its onComplete to run', async () => {
    let [ends, rounds] = [0, 0];
    const timeline = gsap
      .timeline({ repeat: 1, onComplete: () => void ends++ })
      .to(
        {},
        {
          duration: 0.3,
          onComplete() {
            if (rounds++ !== 2) return;
            handle.finish();
            void timeline.then();
          },
        }
      );
    const handle = timelineHandle(timeline);
    void timeline.then(() => {
      if (!page.length) throw new Error('waiter');
    });
    await run(60);
    expect([ends, rounds, page]).toEqual([1, 2, ['waiter']]);
    timeline.restart();
    await run(6);
    await run(1, 350);
    await run(40);
    expect([ends, onRoot(), page]).toEqual([2, 0, ['waiter']]);
  });

  test.each([1, 0])(
    'with a then() that was bound before it was handed over, after a stall, repeat: %s: its own onComplete still runs, once',
    async (repeat) => {
      let [ends, rounds] = [0, 0];
      const told = vi.fn();
      const timeline: gsap.core.Timeline = gsap
        .timeline({ repeat, onComplete: () => void ends++ })
        .to(
          {},
          {
            duration: 0.3,
            onComplete() {
              if (rounds++) return;
              handle.finish();
              void saved(told);
            },
          }
        );
      const saved = timeline.then.bind(timeline);
      const handle = timelineHandle(timeline);
      await run(6);
      await run(1, 350);
      await run(40);
      expect(told).toHaveBeenCalledOnce();
      expect([ends, onRoot(), page]).toEqual([1, 0, []]);
    }
  );

  test('one whose first handle was made in a then() of its own: its onComplete still runs, once', async () => {
    let [ends, rounds] = [0, 0];
    const timeline: gsap.core.Timeline = gsap
      .timeline({ repeat: 1, onComplete: () => void ends++ })
      .to(
        {},
        {
          duration: 0.3,
          onComplete() {
            if (rounds++ !== 2) return;
            handle.finish();
            void timeline.then();
          },
        }
      );
    void timeline.then(() => void timelineHandle(timeline));
    await run(40);
    expect([ends, rounds]).toEqual([1, 2]);
    timeline.restart();
    const handle = timelineHandle(timeline);
    await run(6);
    await run(1, 350);
    await run(40);
    expect([ends, onRoot(), page]).toEqual([2, 0, []]);
  });

  test('one of them throws in a gsap.context(): that is not left current', async () => {
    await played({
      then: extend,
      wait: (timeline) =>
        void timeline.then(() => {
          gsap.context(() => {
            throw new Error('waiter');
          });
        }),
    });
    expect(page).toEqual(['waiter']);
    expect(gsap.context()).toBeFalsy();
  });

  test('called in a then() by a callback, which cut its repeats: it ends once', async () => {
    let [ends, rounds] = [0, 0];
    const timeline = gsap
      .timeline({ repeat: 1, onComplete: () => void ends++ })
      .to(
        {},
        {
          duration: 0.4,
          onComplete() {
            if (++rounds !== 2) return;
            handle.finish();
            timeline.repeat(0);
            void timeline.then(() => handle.finish());
          },
        }
      );
    gsap
      .timeline({ smoothChildTiming: true })
      .to({}, { duration: 0.05 })
      .add(timeline)
      .to({}, { duration: 30 });
    const handle = timelineHandle(timeline);
    await run(80);
    expect([ends, page]).toEqual([1, []]);
  });

  test('a handle of one that a seek has ended at its start: its finish() takes it off the root', async () => {
    let backs = 0;
    const timeline = gsap
      .timeline({ onReverseComplete: () => void backs++ })
      .to({}, { duration: 0.1 });
    timeline.totalProgress(1).reverse().totalTime(0);
    expect([backs, onRoot()]).toEqual([1, 1]);
    timelineHandle(timeline).finish();
    expect([backs, onRoot()]).toEqual([1, 0]);
    await run(5);
    expect([backs, onRoot(), page]).toEqual([1, 0, []]);
  });

  test.each(['then', 'handle'])(
    'a new %s in the callback of a tween, after a stall: its own onComplete still runs, once',
    async (watch) => {
      for (const stall of [20, 350]) {
        let [ends, rounds] = [0, 0];
        const [settled, told] = [vi.fn(), vi.fn()];
        const x = { v: 0 };
        const timeline = gsap
          .timeline({ repeat: 1, onComplete: () => void ends++ })
          .fromTo(
            x,
            { v: 0 },
            {
              v: 1,
              duration: 0.3,
              onComplete() {
                if (rounds++) return;
                handle.finish();
                if (watch === 'then') void timeline.then(told);
                else void timelineHandle(timeline).finished.then(told);
              },
            }
          );
        const handle = timelineHandle(timeline);
        void handle.finished.then(settled);
        await run(6);
        await run(1, stall);
        await run(40);
        expect([ends, x.v, onRoot(), page]).toEqual([1, 1, 0, []]);
        expect(settled).toHaveBeenCalledOnce();
        expect(told).toHaveBeenCalledOnce();
      }
    }
  );
});

// Such a timeline doesn't let what is in it move itself, so the take plays from
// its old end: the end of that round once more, and what was added with it.
test('a take in a timeline without smoothChildTiming, made longer after a finish() by a callback: it is not moved on it (item 398)', async () => {
  const [x, y, z] = [{ v: 0 }, { v: 0 }, { v: 0 }];
  let [rounds, added] = [0, 0];
  const from = { v: 2 };
  const to = { v: 1, ease: 'none', immediateRender: false };
  const take = gsap
    .timeline({ repeat: 1, repeatDelay: 0.1 })
    .fromTo(z, from, { ...to, duration: 0.3 })
    .fromTo(
      x,
      from,
      {
        ...to,
        duration: 0.2,
        onComplete() {
          if (++rounds !== 2) return;
          handle.finish();
          take.to(y, { v: 5, duration: 0.25, onComplete: () => void added++ });
        },
      },
      0
    );
  gsap.timeline().to({}, { duration: 0.1 }).add(take).to({}, { duration: 30 });
  const handle = timelineHandle(take);
  await run(80);
  expect([added, y.v, page]).toEqual([2, 5, []]);
});

// It is at 0 already, so a seek to 0 doesn't draw it. The next frame would, but
// finish() takes it off the root before that.
describe('a take without a length, returned reversed by the takeout and skipped (item 398)', () => {
  test.each<[string, (it: gsap.core.Timeline, x: { v: number }) => void]>([
    ['.set()', (it, x) => void it.set(x, { v: 3 })],
    ['.set().call()', (it, x) => void it.set(x, { v: 3 }).call(() => {})],
    ['duration: 0', (it, x) => void it.to(x, { v: 3, duration: 0 })],
  ])('%s: it is drawn back, ends once and is off the root', async (_, fill) => {
    for (const rest of [true, false]) {
      const [x, y] = [{ v: 0 }, { v: 0 }];
      let [ends, backs] = [0, 0];
      let timeline: gsap.core.Timeline;
      const graphic: ReturnType<typeof element> = element(
        () =>
          ({
            render() {},
            take() {
              timeline = gsap.timeline({
                onComplete: () => void ends++,
                onReverseComplete: () => void backs++,
              });
              fill(timeline.set(y, { v: 3 }), x);
              return timeline;
            },
            takeout: () => timeline.reverse(),
            // Not `y`: only the timeline puts that back.
            ...(rest ? { rest: () => [[x, { v: 0 }]] } : {}),
          }) as unknown as GsapHooks<any, any>,
        { supportsNonRealTime: false }
      );
      await graphic.load({
        renderType: 'realtime',
        renderCharacteristics: {},
      });
      const played = graphic.playAction({});
      await settle();
      await run(3);
      expect([(await played)?.statusCode, x.v, y.v, ends]).toEqual([
        200, 3, 3, 1,
      ]);
      const stopped = graphic.stopAction({ skipAnimation: true });
      await settle();
      for (let i = 0; i < 5; i++) {
        expect([x.v, y.v, backs, ends, onRoot()]).toEqual([0, 0, 1, 1, 0]);
        await run(1);
      }
      expect([(await stopped)?.statusCode, page]).toEqual([200, []]);
    }
  });
});

test('a take without a length that runs backwards, by a finish() in its own draw: it is drawn once more, not twice', async () => {
  let [ends, updates] = [0, 0];
  let handle: ReturnType<typeof timelineHandle> | undefined;
  const timeline = gsap
    .timeline({ onUpdate: () => void updates++, onComplete: () => void ends++ })
    .call(() => handle?.finish())
    .reverse(0);
  handle = timelineHandle(timeline);
  await run(5);
  // That of the frame, and that of finish().
  expect([updates, ends, onRoot()]).toEqual([2, 1, 0]);
});

describe('as before', () => {
  test('what else ends in that frame: another graphic, and a timeline of the page', async () => {
    const log: string[] = [];
    const [y, z] = [{ v: 0 }, { v: 0 }];
    const other = element(
      () =>
        ({
          render() {},
          take: () =>
            gsap
              .timeline({ repeat: 1, onComplete: () => void log.push('other') })
              .to(y, { v: 1, duration: 0.2 }),
        }) as unknown as GsapHooks<any, any>,
      { supportsNonRealTime: false }
    );
    await other.load({ renderType: 'realtime', renderCharacteristics: {} });
    const played = other.playAction({});
    await settle();
    gsap.to(z, { v: 3, duration: 0.45, onComplete: () => log.push('page') });
    await acted({});
    expect((await played)?.statusCode).toBe(200);
    expect([y.v, z.v]).toEqual([1, 3]);
    // Their order is pinned in repeat-end.test.ts ("before what ends later in
    // this frame").
    expect(log.sort()).toEqual(['other', 'page']);
    await run(10);
    expect(log).toHaveLength(2);
    expect([y.v, z.v]).toEqual([1, 3]);
  });

  test('timelines that end by themselves', async () => {
    for (const stall of [20, 350, 700]) {
      for (const vars of [{}, { repeat: 1 }, { repeat: 1, yoyo: true }]) {
        const log: string[] = [];
        const x = { v: 0 };
        const timeline = gsap
          .timeline({
            ...vars,
            onRepeat: () => log.push('repeat'),
            onComplete: () => log.push('complete'),
          })
          .to(x, { v: 1, duration: 0.3 });
        void timelineHandle(timeline).finished.then(() => log.push('settled'));
        await run(6);
        await run(1, stall);
        await run(40);
        const repeat = 'repeat' in vars ? ['repeat'] : [];
        expect(log).toEqual([...repeat, 'complete', 'settled']);
        expect([x.v, onRoot()]).toEqual(['yoyo' in vars ? 0 : 1, 0]);
      }
    }
  });

  // Not what is wanted: left as it was, beside item 400.
  test('repeatRefresh, a stall over the last round, and finish() by its onComplete: that runs twice', async () => {
    let ends = 0;
    const timeline = gsap
      .timeline({
        repeat: 1,
        repeatRefresh: true,
        onComplete() {
          ends++;
          handle.finish();
        },
      })
      .fromTo({ v: 0 }, { v: 2 }, { v: 1, duration: 0.3 });
    const handle = timelineHandle(timeline);
    await run(6);
    await run(1, 700);
    await run(10);
    expect(ends).toBe(2);
    expect(timeline.parent).toBeNull();
  });
});
