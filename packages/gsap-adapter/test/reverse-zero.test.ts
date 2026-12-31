import { gsap } from 'gsap';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { timelineHandle, type GsapHooks } from '../src/gsap.ts';
import { element } from './failed-load.ts';

/**
 * A take that runs backwards and ends by itself in a frame that lands on 0
 * exactly (item 407). GSAP ends it there, but leaves it on its root, and the
 * next frame draws it before its start: over a reset or a render that came
 * after its end, so a stopped graphic is on air again. The adapter makes that
 * draw as the frame returns, and takes it off.
 *
 * Start values, rest values and new data all differ, so that each value says
 * what was drawn last.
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
  // From a whole second, a frame of 125 ms is drawn at its time exactly.
  const time = gsap.globalTimeline.time();
  tick(Math.round((Math.ceil(time) - time) * 1000));
  expect(gsap.globalTimeline.time() % 1).toBe(0);
});

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
/** Frames, with time for the controller between them. */
const run = async (count: number, ms = 125) => {
  for (let i = 0; i < count; i++) {
    tick(ms);
    await settle();
  }
};
const onRoot = () => gsap.globalTimeline.getChildren(false).length;
const load = { renderType: 'realtime', renderCharacteristics: {} } as const;
const skip = { skipAnimation: true };
/** The value and what is on the root, now and after each of ten frames. */
const held = async (x: { v: number }, ms = 125) => {
  const got = new Set([`${x.v} ${onRoot()}`]);
  for (let i = 0; i < 10; i++) {
    await run(1, ms);
    got.add(`${x.v} ${onRoot()}`);
  }
  return [...got];
};

describe('a take that ends at 0', () => {
  /** Loaded and played: back from 1 to 2 in `duration`. */
  const played = async (duration: number, vars: gsap.TimelineVars = {}) => {
    const x = { v: 0 };
    const log: string[] = [];
    let takes = 0;
    const graphic = element(
      () =>
        ({
          render() {},
          take() {
            if (takes++) return;
            return gsap
              .timeline({
                ...vars,
                onReverseComplete: () => void log.push(`end ${x.v}`),
              })
              .fromTo(x, { v: 2 }, { v: 1, duration, ease: 'none' })
              .totalProgress(1, true)
              .reverse();
          },
          takeout: () => void log.push(`takeout ${x.v}`),
          rest: () => [[x, { v: 0 }]],
        }) as unknown as GsapHooks<any, any>,
      { supportsNonRealTime: false }
    );
    await graphic.load(load);
    const answer = graphic.playAction({});
    await settle();
    return { graphic, x, log, answer };
  };

  test.each<[string, gsap.TimelineVars, number]>([
    ['without a repeat', {}, 2],
    ['with a repeat', { repeat: 1 }, 4],
    ['with a yoyo', { repeat: 2, yoyo: true }, 6],
  ])(
    '%s: a skipped stop before the next frame holds the rest state',
    async (_, vars, frames) => {
      const { graphic, x, log, answer } = await played(0.25, vars);
      await run(frames - 1);
      expect(log).toEqual([]);
      tick(125);
      expect([log, x.v, onRoot()]).toEqual([['end 2'], 2, 0]);
      const stopped = await graphic.stopAction(skip);
      expect([stopped?.statusCode, (await answer)?.statusCode]).toEqual([
        200, 200,
      ]);
      expect(await held(x)).toEqual(['0 0']);
      expect([log, page]).toEqual([['end 2', 'takeout 2'], []]);
    }
  );

  test('at any length and frame length', async () => {
    const wrong: string[] = [];
    for (const duration of [0.1, 0.2, 0.25, 0.3, 0.4, 0.5]) {
      for (const ms of [10, 20, 25, 40, 50]) {
        const { graphic, x, log } = await played(duration);
        for (let i = 0; i < 60 && !log.length; i++) {
          tick(ms);
          // Not after the frame that ends it: the stop comes right then.
          if (!log.length) await settle();
        }
        const left = onRoot();
        await graphic.stopAction(skip);
        const got = await held(x, ms);
        if (left || `${got}` !== '0 0' || log.length !== 2) {
          wrong.push(`${duration} at ${ms} ms: ${left}, ${got}, ${log}`);
        }
      }
    }
    expect([wrong, page]).toEqual([[], []]);
  });

  // An update is a retake here: it resets first, and this take() draws nothing
  // the second time. A play leaves the end of the take before it.
  test('a skipped update or play before the next frame, and a stop after it', async () => {
    for (const action of ['update', 'play'] as const) {
      const { graphic, x, log } = await played(0.25);
      await run(1);
      tick(125);
      await settle();
      const answer = await (action === 'update'
        ? graphic.updateAction({ data: { text: 'B' }, ...skip })
        : graphic.playAction({ goto: 0, ...skip }));
      expect(answer?.statusCode).toBe(200);
      expect(await held(x)).toEqual([action === 'update' ? '0 0' : '2 0']);
      expect(log.filter((each) => each.startsWith('end'))).toEqual(['end 2']);
      await graphic.stopAction(skip);
      expect(await held(x)).toEqual(['0 0']);
    }
  });
});

describe('a kept take, reversed by takeout()', () => {
  /** On air at 1; its start is 2, the rest state 0, new data 5. */
  const kept = async (immediateRender = true) => {
    const x = { v: 0 };
    const log: string[] = [];
    let timeline: gsap.core.Timeline | undefined;
    let text = '';
    const graphic = element(
      () =>
        ({
          render(data: { text: string }) {
            ({ text } = data);
            log.push(`render ${text}`);
            if (text === 'B') x.v = 5;
          },
          take() {
            // New data shows as it was rendered.
            if (text === 'B') return;
            timeline ??= gsap
              .timeline({ onReverseComplete: () => void log.push('end') })
              .fromTo(
                x,
                { v: 2 },
                { v: 1, duration: 0.25, ease: 'none', immediateRender }
              );
            return timeline.play(0);
          },
          takeout: () => timeline!.reverse(),
          rest: () => [[x, { v: 0 }]],
        }) as unknown as GsapHooks<any, any>,
      { supportsNonRealTime: false }
    );
    await graphic.load(load);
    const answer = graphic.playAction({});
    await settle();
    await run(4);
    expect([(await answer)?.statusCode, x.v]).toEqual([200, 1]);
    log.length = 0;
    return { graphic, x, log };
  };

  test.each([
    [125, true],
    [125, false],
    [20, true],
    [23, true],
    [23, false],
  ])(
    'frames of %i ms, immediateRender %s: a stop ends at the rest state',
    async (ms, immediateRender) => {
      const { graphic, x, log } = await kept(immediateRender);
      const answer = graphic.stopAction({});
      await settle();
      await run(20, ms);
      expect((await answer)?.statusCode).toBe(200);
      expect(await held(x, ms)).toEqual(['0 0']);
      expect([log, page]).toEqual([['end'], []]);
    }
  );

  test.each([125, 20, 23])(
    'frames of %i ms: a retake ends at the new data',
    async (ms) => {
      const { graphic, x, log } = await kept();
      const answer = graphic.updateAction({ data: { text: 'B' } });
      await settle();
      let answered = false;
      void Promise.resolve(answer).then(() => (answered = true));
      for (let i = 0; i < 20 && !answered; i++) await run(1, ms);
      expect((await answer)?.statusCode).toBe(200);
      expect(await held(x, ms)).toEqual(['5 0']);
      expect([log, page]).toEqual([['end', 'render B'], []]);
    }
  );

  test('stopped and played again, twice', async () => {
    const { graphic, x, log } = await kept();
    for (let i = 0; i < 2; i++) {
      const stopped = graphic.stopAction({});
      await settle();
      await run(3);
      expect((await stopped)?.statusCode).toBe(200);
      expect(await held(x)).toEqual(['0 0']);
      const again = graphic.playAction({});
      await settle();
      await run(1);
      expect(x.v).toBe(1.5);
      await run(3);
      expect([(await again)?.statusCode, x.v]).toEqual([200, 1]);
    }
    expect(log.filter((each) => each === 'end')).toHaveLength(2);
    expect(page).toEqual([]);
  });
});

/** What a handed-over timeline ends as, against GSAP alone. */
describe('its end picture and callbacks', () => {
  type Fill = (it: gsap.core.Timeline, x: { v: number }, say: Say) => void;
  type Say = (what: string) => () => void;
  /** The last frames of `fill`, back from its end, in frames of `ms`. */
  const ended = (fill: Fill, ms: number, handled: boolean, vars = {}) => {
    const x = { v: 0.5 };
    const log: string[] = [];
    const say: Say = (what) => () => void log.push(what);
    const timeline = gsap.timeline({
      onUpdate: say('update'),
      onReverseComplete: say('end'),
      ...vars,
    });
    fill(timeline, x, say);
    timeline.totalProgress(1, true).reverse();
    log.length = 0;
    if (handled) timelineHandle(timeline);
    for (let i = 0; i < 20 && !log.includes('end'); i++) tick(ms);
    const at = timeline.totalTime();
    const left = onRoot();
    for (let i = 0; i < 3; i++) tick(ms);
    timeline.kill();
    return { v: x.v, log, at, left };
  };
  const linear = { duration: 0.25, ease: 'none' };
  const cases: [string, Fill, number][] = [
    ['to()', (it, x) => it.to(x, { v: 7, ...linear }), 0.5],
    ['from()', (it, x) => it.from(x, { v: 7, ...linear }), 7],
    [
      'from(), immediateRender: false',
      (it, x) => it.from(x, { v: 7, ...linear, immediateRender: false }),
      0.5,
    ],
    ['fromTo()', (it, x) => it.fromTo(x, { v: 2 }, { v: 1, ...linear }), 2],
    [
      'fromTo(), immediateRender: false',
      (it, x) =>
        it.fromTo(x, { v: 2 }, { v: 1, ...linear, immediateRender: false }),
      0.5,
    ],
    // GSAP doesn't put back the value from before this one, but does with a
    // startAt.
    [
      'from(), immediateRender: false, with its own onUpdate',
      (it, x, say) =>
        it.from(x, {
          v: 7,
          ...linear,
          immediateRender: false,
          onUpdate: say('tween'),
        }),
      7,
    ],
    [
      'from(), immediateRender: false, with a startAt and its own onUpdate',
      (it, x, say) =>
        it.from(x, {
          v: 7,
          ...linear,
          startAt: { v: 3 },
          immediateRender: false,
          onUpdate: say('tween'),
        }),
      0.5,
    ],
    [
      'fromTo(), immediateRender: false, with its own onUpdate',
      (it, x, say) =>
        it.fromTo(
          x,
          { v: 2 },
          {
            v: 1,
            ...linear,
            immediateRender: false,
            onUpdate: say('tween'),
            onReverseComplete: say('tween end'),
          }
        ),
      0.5,
    ],
    ['set() at 0', (it, x) => it.set(x, { v: 7 }, 0).to({}, linear), 0.5],
    [
      'set() at 0 in a nested one',
      (it, x) => it.add(gsap.timeline().set(x, { v: 7 }, 0).to({}, linear)),
      0.5,
    ],
    [
      'call() at 0',
      (it, x, say) => it.to(x, { v: 7, ...linear }).call(say('call'), [], 0),
      0.5,
    ],
  ];

  test.each(cases)('%s', (_, fill, value) => {
    const alone = ended(fill, 125, false);
    const ours = ended(fill, 125, true);
    // On 0 exactly: GSAP keeps it there, and off here.
    expect([alone.at, alone.left, ours.left]).toEqual([0, 1, 0]);
    expect([ours.v, alone.v]).toEqual([value, value]);
    // GSAP's next frame calls each onUpdate once more: that frame is gone.
    const calls = (log: string[]) =>
      log.filter((each) => !['update', 'tween'].includes(each));
    expect(calls(ours.log)).toEqual(calls(alone.log));
    expect(ours.log.filter((each) => each === 'end')).toHaveLength(1);
    expect(ours.log.filter((each) => each === 'update')).toHaveLength(2);
    expect(ours.log).toEqual(alone.log.slice(0, ours.log.length));
    expect(page).toEqual([]);
  });

  test.each(cases)('%s: past 0, as before', (_, fill, value) => {
    for (const ms of [20, 23, 100, 350]) {
      const [alone, ours] = [false, true].map((it) => ended(fill, ms, it));
      expect(ours!.log).toEqual(alone!.log);
      expect([ours!.v, alone!.v, ours!.left]).toEqual([value, value, 0]);
    }
  });

  // GSAP puts back the value from before one with its own onUpdate only the
  // first time it passes 0, and from before one without it each time.
  test.each<[string, Fill, number[]]>([
    [
      'fromTo(), immediateRender: false',
      (it, x) =>
        it.fromTo(x, { v: 2 }, { v: 1, ...linear, immediateRender: false }),
      [0.5, 0.5, 0.5],
    ],
    [
      'fromTo(), immediateRender: false, with its own onUpdate',
      (it, x, say) =>
        it.fromTo(
          x,
          { v: 2 },
          { v: 1, ...linear, immediateRender: false, onUpdate: say('tween') }
        ),
      [0.5, 2, 2],
    ],
    [
      'to() with a startAt and its own onUpdate',
      (it, x, say) =>
        it.to(x, {
          v: 1,
          ...linear,
          startAt: { v: 2 },
          onUpdate: say('tween'),
        }),
      [0.5, 2, 2],
    ],
    [
      'from(), immediateRender: false, with its own onUpdate',
      (it, x, say) =>
        it.from(x, {
          v: 2,
          ...linear,
          immediateRender: false,
          onUpdate: say('tween'),
        }),
      [2, 2, 2],
    ],
  ])('%s: run back three times', (_, fill, values) => {
    /** The value after each run back of a timeline that is kept. */
    const runs = (ms: number, handled: boolean) => {
      const x = { v: 0.5 };
      const timeline = gsap.timeline({ paused: true });
      fill(timeline, x, () => () => {});
      if (handled) timelineHandle(timeline);
      const seen = values.map(() => {
        timeline.play(0);
        for (let i = 0; i < 4; i++) tick(125);
        timeline.reverse();
        for (let i = 0; i < 5; i++) tick(ms);
        // Back to a whole second, so that 125 ms lands on 0 the next time too.
        tick(1000 - ((500 + 5 * ms) % 1000));
        return x.v;
      });
      timeline.kill();
      return seen;
    };
    for (const ms of [125, 100]) {
      expect([runs(ms, false), runs(ms, true)]).toEqual([values, values]);
    }
    expect(page).toEqual([]);
  });

  // GSAP draws a set() in a timeline without a length, with a yoyo and an odd
  // repeat, only in the first play, and in each play in the others here.
  const nested = (vars?: gsap.TimelineVars) => gsap.timeline(vars);
  const yoyo = { repeat: 1, yoyo: true };
  test.each<[string, (x: { v: number }) => gsap.core.Timeline, number[]]>([
    ['a yoyo', (x) => nested(yoyo).set(x, { v: 7 }), [7, 0.5, 0.5]],
    [
      'a yoyo, repeated three times',
      (x) => nested({ repeat: 3, yoyo: true }).set(x, { v: 7 }),
      [7, 0.5, 0.5],
    ],
    [
      'a yoyo in a yoyo',
      (x) => nested(yoyo).add(nested(yoyo).set(x, { v: 7 })),
      [7, 0.5, 0.5],
    ],
    [
      'a plain one in a yoyo',
      (x) => nested(yoyo).add(nested().set(x, { v: 7 })),
      [7, 0.5, 0.5],
    ],
    [
      'a plain one in a yoyo, after two fromTo() without a length',
      (x) => {
        const zero = { duration: 0, immediateRender: false };
        const inner = nested()
          .fromTo(x, { v: 8 }, { v: 2, duration: 0 }, 0)
          .fromTo(x, { v: 2 }, { v: 3, ...zero }, 0);
        return nested(yoyo).add(inner.set(x, { v: 7 }, 0));
      },
      [7, 0.5, 0.5],
    ],
    [
      'a yoyo, repeated twice',
      (x) => nested({ repeat: 2, yoyo: true }).set(x, { v: 7 }),
      [7, 7, 7],
    ],
    ['a repeat', (x) => nested({ repeat: 1 }).set(x, { v: 7 }), [7, 7, 7]],
    [
      'a yoyo with a repeatDelay',
      (x) => nested({ ...yoyo, repeatDelay: 0.125 }).set(x, { v: 7 }),
      [7, 7, 7],
    ],
    [
      'a yoyo, paused in the first play',
      (x) => nested(yoyo).set(x, { v: 7 }).pause(),
      [0.5, 7, 0.5],
    ],
  ])('a set() in %s: played again', (_, make, values) => {
    /** The value after each play and each run back of a kept timeline. */
    const runs = (at: number, ms: number, handled: boolean) => {
      const x = { v: 0.5 };
      const inner = make(x);
      const timeline = gsap
        .timeline({ paused: true })
        .to({}, { duration: 0.5 })
        .add(inner, at);
      if (handled) timelineHandle(timeline);
      const seen = values.map(() => {
        // So that what a play draws can be told from what was there.
        x.v = 0.5;
        timeline.play(0);
        for (let i = 0; i < 4; i++) tick(125);
        const played = x.v;
        timeline.reverse();
        for (let i = 0; i < 5; i++) tick(ms);
        // Back to a whole second, so that 125 ms lands on 0 the next time too.
        tick(1000 - ((500 + 5 * ms) % 1000));
        inner.paused(false);
        return [played, x.v];
      });
      timeline.kill();
      return seen;
    };
    for (const at of [0, 0.25]) {
      for (const ms of [125, 110]) {
        const alone = runs(at, ms, false);
        expect(alone.map(([played]) => played)).toEqual(values);
        expect(runs(at, ms, true)).toEqual(alone);
      }
    }
    expect(page).toEqual([]);
  });

  test('a nested timeline without a length keeps its render()', () => {
    const nested = gsap.timeline();
    const timeline = gsap
      .timeline({ paused: true })
      .to({}, { duration: 0.25 })
      .add(nested, 0);
    timelineHandle(timeline);
    timeline.play();
    tick(125);
    // The adapter's own, that guards its frames.
    const { render } = nested;
    expect(Object.hasOwn(nested, 'render')).toBe(true);
    timeline.reverse();
    tick(125);
    expect([timeline.totalTime(), onRoot()]).toEqual([0, 0]);
    expect(nested.render).toBe(render);
  });

  test('a tween keeps its onUpdate for a play after it', () => {
    let calls = 0;
    const x = { v: 0 };
    const timeline = gsap
      .timeline()
      .fromTo(
        [x, { v: 0 }],
        { v: 2 },
        { v: 1, ...linear, stagger: { each: 0, onUpdate: () => void calls++ } }
      );
    timeline.totalProgress(1, true).reverse();
    timelineHandle(timeline);
    calls = 0;
    tick(125);
    tick(125);
    expect([x.v, onRoot(), calls]).toEqual([2, 0, 4]);
    timeline.play();
    for (let i = 0; i < 3; i++) tick(125);
    expect([x.v, onRoot(), calls]).toEqual([1, 0, 8]);
  });

  test('a repeat, a yoyo and one without a length', () => {
    const fill: Fill = (it, x) =>
      it.fromTo(x, { v: 2 }, { v: 1, ...linear, immediateRender: false });
    for (const vars of [{ repeat: 1 }, { repeat: 2, yoyo: true }]) {
      const [alone, ours] = [false, true].map((it) =>
        ended(fill, 125, it, vars)
      );
      expect([alone!.left, ours!.left]).toEqual([1, 0]);
      expect([ours!.v, alone!.v]).toEqual([0.5, 0.5]);
      expect(ours!.log).toEqual(alone!.log.slice(0, ours!.log.length));
    }
    const empty: Fill = (it, x) => it.set(x, { v: 7 }, 0);
    const [alone, ours] = [false, true].map((it) => ended(empty, 125, it));
    expect(ours).toEqual(alone);
  });

  test('just short of 0 it plays on, and ends in the next frame', () => {
    const x = { v: 0 };
    let ends = 0;
    const timeline = gsap
      .timeline({ onReverseComplete: () => void ends++ })
      .fromTo(x, { v: 2 }, { v: 1, ...linear });
    timeline.totalProgress(1, true).reverse();
    timelineHandle(timeline);
    tick(249);
    expect([ends, onRoot()]).toEqual([0, 1]);
    expect(x.v).toBeCloseTo(1.996, 5);
    tick(20);
    expect([ends, onRoot(), x.v]).toEqual([1, 0, 2]);
  });

  test('an error in the draw before its start reaches the page, once', async () => {
    let value = 0;
    let armed = false;
    const x = {
      get v() {
        return value;
      },
      set v(next: number) {
        if (armed && next === 0) throw new Error('no');
        value = next;
      },
    };
    const timeline = gsap
      .timeline()
      .fromTo(x, { v: 2 }, { v: 1, ...linear, immediateRender: false });
    timeline.totalProgress(1, true).reverse();
    const { finished } = timelineHandle(timeline);
    armed = true;
    tick(125);
    tick(125);
    await finished;
    expect([page, onRoot()]).toEqual([['no'], 0]);
    await run(3);
    expect([page, onRoot()]).toEqual([['no'], 0]);
  });
});

describe('left alone', () => {
  const back = (
    onReverseComplete: (it: gsap.core.Timeline, ends: number) => void
  ) => {
    const x = { v: 0 };
    const count = { ends: 0 };
    const timeline: gsap.core.Timeline = gsap
      .timeline({
        onReverseComplete: () => onReverseComplete(timeline, ++count.ends),
      })
      .fromTo(
        x,
        { v: 2 },
        { v: 1, duration: 0.25, ease: 'none', immediateRender: false }
      );
    timeline.totalProgress(1, true).reverse();
    return { x, count, timeline };
  };

  test.each<[string, (it: gsap.core.Timeline, ends: number) => void]>([
    ['restarted', (it) => it.restart()],
    ['played', (it) => it.play()],
    ['paused', (it) => it.pause()],
    ['held at no speed', (it) => it.timeScale(0).reversed(true)],
    ['held with the root', () => gsap.globalTimeline.timeScale(0)],
    ['killed', (it) => it.kill()],
    ['removed', (it) => gsap.globalTimeline.remove(it)],
    ['put in another', (it) => gsap.timeline({ id: 'host' }).add(it)],
  ])('%s by its onReverseComplete: as GSAP alone', (_, then) => {
    const got = [false, true].map((handled) => {
      gsap.globalTimeline.clear();
      const { x, count, timeline } = back(then);
      if (handled) timelineHandle(timeline);
      tick(125);
      const seen: string[] = [];
      for (let i = 0; i < 7; i++) {
        tick(125);
        const there = timeline.parent === gsap.globalTimeline;
        seen.push(`${x.v} ${count.ends} ${timeline.totalTime()} ${there}`);
      }
      // The frame after that takes up the time the root was held for.
      gsap.globalTimeline.clear().timeScale(1);
      tick(125);
      return seen;
    });
    expect(got[0]![0]).toMatch(/ 1 /);
    expect(got[1]).toEqual(got[0]);
    expect(page).toEqual([]);
  });

  test('sought by its onReverseComplete: it plays on, and ends once more', () => {
    const { x, count, timeline } = back(
      (it, ends) => void (ends < 2 && it.time(0.125))
    );
    timelineHandle(timeline);
    tick(125);
    tick(125);
    expect([x.v, count.ends, onRoot()]).toEqual([1.5, 1, 1]);
    for (let i = 0; i < 4; i++) {
      tick(125);
      expect([x.v, count.ends, onRoot()]).toEqual([0, 2, 0]);
    }
  });

  test.each<[string, (it: gsap.core.Timeline) => unknown, number[]]>([
    [
      'given a later start',
      (it) => it.startTime(gsap.globalTimeline.time() + 0.125),
      [1, 1.5],
    ],
    ['given a delay', (it) => it.delay(0.25), [1.5]],
    ['given another round', (it) => it.repeat(1), [1.5]],
  ])(
    '%s by its onReverseComplete: it plays that, and ends once more',
    (_, change, values) => {
      const got = [false, true].map((handled) => {
        gsap.globalTimeline.clear();
        const ended: number[] = [];
        const { x, timeline } = back((it, ends) => {
          ended.push(x.v);
          if (ends < 2) change(it);
        });
        if (handled) timelineHandle(timeline);
        tick(125);
        const seen: number[] = [];
        const count = values.length + 3;
        for (let i = 0; i < count; i++) {
          tick(125);
          seen.push(x.v);
        }
        return { ended, seen, left: onRoot() };
      });
      // The last end is at 0 exactly: GSAP draws it before its start a frame
      // later than the adapter does.
      const ended = [2, 2];
      expect(got).toEqual([
        { ended, seen: [2, ...values, 2, 0], left: 1 },
        { ended, seen: [2, ...values, 0, 0], left: 0 },
      ]);
    }
  );

  // GSAP calls that as it has ended it, in the same draw.
  test('turned round by its then(), to start later: as GSAP alone', () => {
    const got = [false, true].map((handled) => {
      gsap.globalTimeline.clear();
      const { x, count, timeline } = back(() => {});
      void timeline.then(() => {
        timeline.reversed(false).startTime(gsap.globalTimeline.time() + 0.5);
      });
      if (handled) timelineHandle(timeline);
      tick(125);
      const seen: string[] = [];
      for (let i = 0; i < 8; i++) {
        tick(125);
        seen.push(`${x.v} ${count.ends} ${onRoot()}`);
      }
      return seen;
    });
    expect(got[0]![0]).toBe('2 1 1');
    expect(got[0]!.at(-1)).toBe('1 1 0');
    expect(got[1]).toEqual(got[0]);
  });

  // The seek's own draw goes on after that frame, so it isn't taken off there.
  test('ended by a frame inside a seek of it: by the frame after that', () => {
    const got = [false, true].map((handled) => {
      gsap.globalTimeline.clear();
      const { x, count, timeline } = back(() => {});
      let frames = 0;
      // The frame comes in a seek of another one that is guarded too.
      const other = gsap
        .timeline({ onUpdate: () => void (!frames++ && tick(125)) })
        .to({}, { duration: 9 });
      let seeks = 0;
      timeline.eventCallback(
        'onUpdate',
        () => void (!seeks++ && other.time(0.5))
      );
      if (handled) for (const each of [timeline, other]) timelineHandle(each);
      const see = () => `${x.v} ${count.ends} ${!!timeline.parent}`;
      timeline.time(0.125);
      const seen = [see()];
      tick(125);
      seen.push(see());
      return seen;
    });
    expect(got).toEqual([
      ['2 1 true', '0 1 true'],
      ['2 1 true', '0 1 false'],
    ]);
  });

  /** Value, ends and time after each of eight frames. */
  const frames = (
    handled: boolean,
    vars: (log: string[]) => gsap.TimelineVars,
    from: (it: gsap.core.Timeline) => unknown
  ) => {
    gsap.globalTimeline.clear();
    const x = { v: 0 };
    let ends = 0;
    const seen: string[] = [];
    const timeline = gsap
      .timeline({ ...vars(seen), onReverseComplete: () => void ends++ })
      .fromTo(
        x,
        { v: 2 },
        { v: 1, duration: 0.25, ease: 'none', immediateRender: false }
      );
    timeline.data = x;
    from(timeline);
    if (handled) timelineHandle(timeline);
    for (let i = 0; i < 8; i++) {
      tick(125);
      seen.push(`${x.v} ${ends} ${timeline.totalTime()} ${onRoot()}`);
    }
    return seen;
  };
  const end = (it: gsap.core.Timeline) =>
    it.totalProgress(1, true).reversed(true);
  /** Seeks to 0, once, from its middle. */
  const seeks = (muted: boolean, back = false) => {
    let sought = false;
    return (log: string[]): gsap.TimelineVars => ({
      onUpdate(this: gsap.core.Timeline) {
        if (sought || this.time() !== 0.125) return;
        sought = true;
        this.time(0, muted);
        log.push(`at 0: ${this.data.v} ${onRoot()}`);
        if (back) this.time(0.24);
      },
    });
  };

  test.each<
    [string, () => Parameters<typeof frames>[1], Parameters<typeof frames>[2]]
  >([
    [
      'repeat: Infinity, which GSAP plays on from there',
      () => () => ({ repeat: Infinity }),
      (it) => it.totalTime(0.25, true).reversed(true),
    ],
    [
      'forwards, sought to 0 by its onComplete',
      () => () => {
        let done = false;
        return {
          onComplete(this: gsap.core.Timeline) {
            if (!done) this.time(0);
            done = true;
          },
        };
      },
      () => {},
    ],
    ['sought to 0 without callbacks, not ended', () => seeks(true), end],
    ['at 0 inside a draw, and back again', () => seeks(false, true), end],
  ])('%s: as GSAP alone', (_, vars, from) => {
    const alone = frames(false, vars(), from);
    expect(frames(true, vars(), from)).toEqual(alone);
    // It was at its start value, 2, and not taken from there.
    expect(alone.some((each) => /^(at 0: )?2 /.test(each))).toBe(true);
  });

  test('repeat: -1 rests at 0, and is taken off', () => {
    const back = (it: gsap.core.Timeline) =>
      it.totalTime(0.25, true).reversed(true);
    const [alone, ours] = [false, true].map((it) =>
      frames(it, () => ({ repeat: -1 }), back)
    );
    expect(alone!.slice(1, 3)).toEqual(['2 1 0 1', '0 1 0 1']);
    expect(ours!.slice(1, 3)).toEqual(['0 1 0 0', '0 1 0 0']);
  });

  test('one in a timeline of the page', () => {
    const got = [false, true].map((handled) => {
      const { x, count, timeline } = back(() => {});
      const host = gsap.timeline().add(timeline.reversed(false).pause(0));
      timeline.play();
      host.totalProgress(1, true).reverse();
      if (handled) timelineHandle(timeline);
      const seen: string[] = [];
      for (let i = 0; i < 5; i++) {
        tick(125);
        const inHost = timeline.parent === host;
        seen.push(`${x.v} ${count.ends} ${inHost} ${onRoot()}`);
      }
      host.kill();
      return seen;
    });
    expect(got[1]).toEqual(got[0]);
  });
});

test('its onReverseComplete stops the graphic: the rest state, once', async () => {
  for (const options of [{}, skip]) {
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
                onReverseComplete() {
                  log.push('end');
                  stopped = graphic.stopAction(options);
                },
              })
              .fromTo(x, { v: 2 }, { v: 1, duration: 0.25, ease: 'none' })
              .totalProgress(1, true)
              .reverse(),
          takeout: () => void log.push('takeout'),
          rest: () => [[x, { v: 0 }]],
        }) as unknown as GsapHooks<any, any>,
      { supportsNonRealTime: false }
    );
    await graphic.load(load);
    void graphic.playAction({});
    await settle();
    await run(2);
    expect(await stopped).toMatchObject({ statusCode: 200 });
    expect(await held(x)).toEqual(['0 0']);
    expect([log, page]).toEqual([['end', 'takeout'], []]);
  }
});
