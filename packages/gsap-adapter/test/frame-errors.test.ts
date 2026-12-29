import { gsap } from 'gsap';
import { GraphicController, type OgrafGraphic } from '@taktful/core';
import { defineGraphic, gdd } from '@taktful/schema';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { gsapAnimator, timelineHandle, type GsapHooks } from '../src/gsap.ts';
import { element, loadExport, scored } from './failed-load.ts';

/**
 * What a graphic's animation throws in a frame of GSAP's, live (items 384 and
 * 388): the error goes to the page, what is behind it is drawn, and its
 * timeline ends. And the current gsap.context() after it, and after a hook
 * (item 387). What it means for a whole page is in live-page-state.test.ts.
 */

/** GSAP's clock, moved on by hand: its own frames never come. */
const { tick, idle } = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  const tick = () => {
    now += 20;
    gsap.ticker.tick();
  };
  /** Time goes on, without a frame. */
  const idle = () => void (now += 20);
  return { tick, idle };
});
/** What reached the page. */
let page: string[] = [];
beforeEach(() => {
  page = [];
  vi.stubGlobal('reportError', (error: Error) => page.push(error.message));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  gsap.globalTimeline.clear().resume();
  gsap.ticker.wake();
  tick();
});

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
/** `count` frames, and how many threw out of GSAP. */
const frames = async (count: number) => {
  let thrown = 0;
  for (let i = 0; i < count; i++) {
    try {
      tick();
    } catch {
      thrown++;
    }
    await settle();
  }
  return thrown;
};
const boom = () => {
  throw new Error('boom');
};
const still = () => gsap.timeline();
const inner = (animation: object) =>
  animation as {
    _time: number;
    _tTime: number;
    _act: unknown;
    _lock?: unknown;
    render(time: number, muted?: boolean, force?: boolean): unknown;
    totalTime(...args: unknown[]): unknown;
  };
/** Whether the timeline's handle has settled. */
const watched = (timeline: gsap.core.Timeline) => {
  const state = { ended: false };
  void timelineHandle(timeline).finished.then(() => (state.ended = true));
  return state;
};
const made = async (some: GsapHooks<any, any>, descriptor = {}) => {
  const graphic = element(
    () => ({ render() {}, takeout: still, ...some }) as GsapHooks<any, any>,
    { supportsNonRealTime: false, ...descriptor }
  );
  await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
  return graphic;
};
/** What a call answers, once it has. */
const answer = (call: unknown) => {
  const state: { code: unknown } = { code: 'pending' };
  void Promise.resolve(call as { statusCode?: number } | undefined).then(
    (got) => (state.code = got?.statusCode ?? 200)
  );
  return state;
};

/** To be copied: GSAP writes into the vars it is given. */
const short = { duration: 0.1, ease: 'none' } as const;
/** A target whose setter throws past the middle. */
const half = () => {
  let v = 0;
  return {
    get v() {
      return v;
    },
    set v(value: number) {
      if (value > 0.5) boom();
      v = value;
    },
  };
};

/** A target whose setter throws at every value, while it is armed. */
const always = (armed = true) => ({
  armed,
  writes: 0,
  get v() {
    return 0;
  },
  set v(_: number) {
    this.writes++;
    if (this.armed) boom();
  },
});

/**
 * Float noise can put the last frame of a reversed timeline just before its
 * start, where GSAP doesn't draw a tween again. This puts it at its start.
 */
const onStart = (timeline: gsap.core.Timeline) => {
  const it = inner(timeline);
  const { render } = it;
  it.render = function (time, ...rest) {
    return render.call(this, Math.abs(time) < 1e-9 ? 0 : time, ...rest);
  };
  return timeline;
};

interface Case {
  make(on: {
    x: { v: number };
    y: { v: number };
    /** Counts the timeline's own end. */
    done(): void;
    /** Counts a nested timeline's end, or a callback after the error. */
    also(): void;
  }): gsap.core.Timeline;
  /** x, y, done and also at the end, and what the page was told. */
  ends: [x: number, y: number, done: number, also: number];
  page: number;
}
const cases: Record<string, Case> = {
  'a call at the end': {
    make: ({ x, done }) =>
      gsap
        .timeline({ onComplete: done })
        .to(x, { v: 1, ...short })
        .call(boom),
    ends: [1, 0, 1, 0],
    page: 1,
  },
  'a tween, before one that ends with it, and a call': {
    make: ({ x, y, done, also }) =>
      gsap
        .timeline({ onComplete: done })
        .to(x, { v: 1, ...short, onComplete: boom }, 0)
        .to(y, { v: 1, ...short }, 0)
        .call(also),
    ends: [1, 1, 1, 1],
    page: 1,
  },
  'its own onComplete': {
    make: ({ x, done }) =>
      gsap
        .timeline({ onComplete: () => (done(), boom()) })
        .to(x, { v: 1, ...short }),
    ends: [1, 0, 1, 0],
    page: 1,
  },
  // Its last frame is drawn three times, the third without callbacks.
  'its own onUpdate, in every frame': {
    make: ({ x, done }) =>
      gsap
        .timeline({ onComplete: done, onUpdate: boom })
        .to(x, { v: 1, ...short }),
    ends: [1, 0, 0, 0],
    page: 6,
  },
  'two calls at the end': {
    make: ({ x, y, done }) =>
      gsap
        .timeline({ onComplete: done })
        .to(x, { v: 1, ...short })
        .call(boom)
        .call(boom)
        .set(y, { v: 1 }),
    ends: [1, 1, 0, 0],
    page: 2,
  },
  'a setter, before a tween': {
    make: ({ y, done }) =>
      gsap
        .timeline({ onComplete: done })
        .to(half(), { v: 1, ...short }, 0)
        .to(y, { v: 1, ...short }, 0),
    ends: [0, 1, 1, 0],
    page: 3,
  },
  // The last draw goes past the third.
  'three setters, before a tween': {
    make: ({ y, done }) =>
      gsap
        .timeline({ onComplete: done })
        .to(half(), { v: 1, ...short }, 0)
        .to(half(), { v: 1, ...short }, 0)
        .to(half(), { v: 1, ...short }, 0)
        .to(y, { v: 1, ...short }, 0),
    ends: [0, 1, 0, 0],
    page: 5,
  },
  // GSAP never gets to its end, without callbacks either.
  'a first draw, always': {
    make: ({ x, done }) => {
      const target = {
        get v(): number {
          return boom();
        },
      };
      return gsap
        .timeline({ onComplete: done })
        .to(x, { v: 1, ...short })
        .to(target, { v: 1, duration: 0.001 });
    },
    ends: [1, 0, 0, 0],
    page: 4,
  },
  'in a timeline in it': {
    make: ({ x, y, done, also }) =>
      gsap
        .timeline({ onComplete: done })
        .add(
          gsap
            .timeline({ onComplete: also })
            .to({}, { ...short, onComplete: boom }, 0)
            .to(x, { v: 1, ...short }, 0)
        )
        .to(y, { v: 1, ...short }, 0),
    ends: [1, 1, 1, 1],
    page: 1,
  },
  'after a timeline in it has ended': {
    make: ({ x, y, done, also }) =>
      gsap
        .timeline({ onComplete: done })
        .add(
          gsap.timeline({ onComplete: also }).to(x, { v: 1, duration: 0.05 })
        )
        .to(y, { v: 1, ...short })
        .call(boom),
    ends: [1, 1, 1, 1],
    page: 1,
  },
  'in a stagger': {
    make: ({ y, done }) =>
      gsap
        .timeline({ onComplete: done })
        .to([half(), y], { v: 1, ...short, stagger: 0.01 }),
    ends: [0, 1, 1, 0],
    page: 3,
  },
  'after a value was set over an ended tween': {
    make: ({ x, y, done }) =>
      gsap
        .timeline({ onComplete: done })
        .to(x, { v: 1, duration: 0.04 })
        .call(() => void (x.v = 5))
        .to(y, { v: 1, ...short })
        .call(boom),
    ends: [5, 1, 1, 0],
    page: 1,
  },
  'with no length': {
    make: ({ done, also }) =>
      gsap.timeline({ onComplete: done }).call(boom).call(also),
    ends: [0, 0, 1, 1],
    page: 1,
  },
  'as it repeats': {
    make: ({ x, done, also }) => {
      let once = () => {
        once = also;
        boom();
      };
      return gsap
        .timeline({ onComplete: done, repeat: 3 })
        .to(x, { v: 1, duration: 0.05, onComplete: () => once() });
    },
    ends: [1, 0, 1, 3],
    page: 1,
  },
  'there and back': {
    make: ({ x, y, done }) =>
      gsap
        .timeline({ onComplete: done, repeat: 1, yoyo: true })
        .to(x, { v: 1, ...short })
        .to(y, { v: 1, ...short }, 0)
        .call(boom, [], 0.001),
    ends: [0, 0, 1, 0],
    page: 2,
  },
  reversed: {
    make: ({ x, y, done }) =>
      gsap
        .timeline({ onReverseComplete: done })
        .to(x, { v: 1, ...short })
        .to(y, { v: 1, ...short }, 0)
        .call(boom, [], 0.001)
        .progress(1, true)
        .reverse(),
    ends: [0, 0, 1, 0],
    page: 1,
  },
  // Going back GSAP draws the last one first, and at the start every time.
  'there and back, with a setter that always throws after a tween': {
    make: ({ x }) => {
      const bad = always(false);
      return gsap
        .timeline({
          repeat: 1,
          yoyo: true,
          onRepeat: () => void (bad.armed = true),
        })
        .to(x, { v: 1, ...short }, 0)
        .to(bad, { v: 1, ...short }, 0);
    },
    ends: [0, 0, 0, 0],
    page: 7,
  },
  'reversed, with a setter that always throws after a tween': {
    make: ({ x, y }) => {
      const bad = always(false);
      const timeline = gsap
        .timeline()
        .to(x, { v: 1, ...short }, 0)
        .add(gsap.timeline().to(y, { v: 1, ...short }), 0)
        .to(bad, { v: 1, ...short }, 0)
        .progress(1, true)
        .reverse();
      bad.armed = true;
      return onStart(timeline);
    },
    ends: [0, 0, 0, 0],
    page: 7,
  },
  // Its next frame is at its start, where the error left it.
  'reversed, as it repeats': {
    make: ({ x, done }) =>
      gsap
        .timeline({ repeat: 1, onRepeat: boom, onReverseComplete: done })
        .to(x, { v: 1, duration: 0.023, lazy: false })
        .totalProgress(1, true)
        .reverse(),
    ends: [0, 0, 1, 0],
    page: 1,
  },
};

describe('what throws in a frame: the timeline ends, and the page is told', () => {
  test.each(Object.keys(cases))('%s', async (name) => {
    const { make, ends, page: told } = cases[name]!;
    const [x, y] = [{ v: 0 }, { v: 0 }];
    const [done, also] = [vi.fn(), vi.fn()];
    const timeline = make({ x, y, done, also });
    const then = vi.fn();
    void timeline.then(then);
    const state = watched(timeline);
    const behind = { v: 0 };
    gsap.to(behind, { v: 1, duration: 0.02, lazy: false });
    expect(await frames(2)).toBe(0);
    expect(behind.v).toBe(1);
    expect(await frames(18)).toBe(0);
    expect(state.ended).toBe(true);
    expect(then).toHaveBeenCalledOnce();
    expect(timeline.parent).toBeFalsy();
    const calls = [done, also].map((each) => each.mock.calls.length);
    expect([x.v, y.v, ...calls]).toEqual(ends);
    expect(page).toEqual(Array(told).fill('boom'));
  });

  /** A callback that does `act` to its timeline once, and throws. */
  const once = (act: (timeline: gsap.core.Timeline) => void) => {
    const timeline = gsap.timeline().to({}, { ...short });
    let acts = true;
    return timeline.call(() => {
      if (!acts) return;
      acts = false;
      act(timeline);
      boom();
    });
  };
  // As without the error.
  test.each<[string, (timeline: gsap.core.Timeline) => void, number]>([
    ['restarts', (timeline) => timeline.restart(), 10],
    ['seeks it back', (timeline) => timeline.time(0.05), 8],
    ['adds to it', (timeline) => timeline.to({}, { ...short }), 10],
    ['turns it', (timeline) => timeline.reverse(), 10],
    ['kills it', (timeline) => timeline.kill(), 5],
  ])('a callback at the end that %s, and throws', async (_name, act, count) => {
    const state = watched(once(act));
    await frames(count - 1);
    expect(state.ended).toBe(false);
    await frames(1);
    expect(state.ended).toBe(true);
    expect(page).toEqual(['boom']);
  });

  test('a callback at the end that pauses it, and throws: it stays there', async () => {
    const timeline = once((each) => each.pause());
    const state = watched(timeline);
    await frames(5);
    expect(state.ended).toBe(true);
    expect([timeline.paused(), timeline.parent]).toEqual([
      true,
      gsap.globalTimeline,
    ]);
    expect(page).toEqual(['boom']);
  });

  test('one that goes back, put at its other end by a callback that throws', async () => {
    const x = { v: 0 };
    let acts = true;
    const timeline = gsap
      .timeline()
      .to(x, { v: 1, ...short })
      .call(
        () => {
          if (!acts) return;
          acts = false;
          timeline.progress(1);
          boom();
        },
        [],
        0.05
      )
      .progress(1, true)
      .reverse();
    const state = watched(timeline);
    await frames(12);
    // It goes on from there, as without the error.
    expect([state.ended, x.v, page]).toEqual([true, 0, ['boom']]);
  });

  /** Throws in every frame once `armed`, and what it drew. */
  const armable = (vars: gsap.TimelineVars = {}) => {
    const state = { armed: false, v: 0 };
    const timeline = gsap
      .timeline({ ...vars, onUpdate: () => void (state.armed && boom()) })
      .to(state, { v: 1, ...short, lazy: false });
    return { state, timeline };
  };

  test('restart(true) with a delay, from its onComplete: it plays again', async () => {
    let plays = 0;
    const { state, timeline } = armable({
      delay: 0.1,
      onComplete: () => {
        if (++plays === 2) return;
        state.armed = true;
        timeline.restart(true);
      },
    });
    watched(timeline);
    for (let i = 0; i < 40 && plays < 1; i++) await frames(1);
    await frames(3);
    // In its delay, at its start.
    expect([timeline.totalTime(), !!timeline.parent]).toEqual([0, true]);
    await frames(15);
    expect([timeline.totalTime(), !!timeline.parent]).toEqual([0.1, false]);
    expect(state.v).toBe(1);
    expect(page.length).toBeGreaterThan(5);
  });

  test.each<[string, (timeline: gsap.core.Timeline) => unknown]>([
    ['delay()', (timeline) => timeline.delay(0.3)],
    [
      'startTime()',
      (timeline) => timeline.startTime(gsap.globalTimeline.time() + 0.2),
    ],
  ])(
    'put before its start by %s as it plays: it plays on',
    async (_name, put) => {
      const { state, timeline } = armable();
      const it = watched(timeline);
      await frames(3);
      state.armed = true;
      put(timeline);
      await frames(3);
      expect([it.ended, state.v, !!timeline.parent]).toEqual([false, 0, true]);
      await frames(30);
      expect([it.ended, state.v]).toEqual([true, 1]);
    }
  );

  test.each<[string, (bad: object) => gsap.core.Animation]>([
    [
      'a timeline',
      (bad) => gsap.timeline().to(bad, { v: 1, duration: 9, ease: 'none' }),
    ],
    [
      'a stagger',
      (bad) =>
        gsap.to([bad, {}], { v: 1, duration: 9, ease: 'none', stagger: 0.01 }),
    ],
  ])(
    '%s that throws in every frame: what is after it in the one around it is drawn',
    async (_name, make) => {
      const v = { v: 0 };
      const bad = {
        get v() {
          return 0;
        },
        set v(_: number) {
          boom();
        },
      };
      watched(
        gsap
          .timeline()
          .add(make(bad), 0)
          .to(v, { v: 1, ...short }, 0)
      );
      await frames(3);
      expect(v.v).toBeGreaterThan(0);
      expect(page.length).toBeGreaterThan(1);
    }
  );

  test.each<[string, () => gsap.core.Timeline, string[]]>([
    ['alone', () => gsap.timeline().to({}, { ...short }), ['then']],
    [
      'after a call that throws',
      () =>
        gsap
          .timeline()
          .to({}, { ...short })
          .call(boom),
      ['boom', 'then'],
    ],
    [
      'after its own onComplete does',
      () => gsap.timeline({ onComplete: boom }).to({}, { ...short }),
      ['boom', 'then'],
    ],
  ])(
    "a then() of the graphic's that throws, %s: called once, and the page is told",
    async (_name, make, told) => {
      const timeline = make();
      const waits = vi.fn(() => {
        throw new Error('then');
      });
      void timeline.then(waits);
      const state = watched(timeline);
      await frames(10);
      expect([state.ended, page]).toEqual([true, told]);
      expect(waits).toHaveBeenCalledOnce();
      // GSAP leaves no then() on it, and the next hand-over needs it.
      const again = watched(timeline.restart());
      await frames(10);
      expect(again.ended).toBe(true);
    }
  );

  test.each<[string, (outer: gsap.core.Timeline) => gsap.core.Animation]>([
    ['the timeline', (outer) => outer],
    ['a timeline in it', (outer) => outer.getChildren(false, false, true)[0]!],
    ['a tween in it', (outer) => outer.getChildren(false, true, false)[0]!],
  ])('then() of %s, after a seek in which one threw', async (_name, of) => {
    const timeline = gsap
      .timeline({ paused: true })
      .to({}, { ...short })
      .add(gsap.timeline().to({}, { ...short }), 0);
    const waits = of(timeline);
    let calls = 0;
    void waits.then(() => void (calls++ || boom()));
    timelineHandle(timeline);
    expect(() => timeline.progress(1, false)).toThrow('boom');
    expect(waits.then).toBeTypeOf('function');
    // Handed over by itself, it ends.
    if (waits !== timeline) gsap.globalTimeline.add(waits);
    const state = watched(waits.restart() as gsap.core.Timeline);
    await frames(10);
    expect(state.ended).toBe(true);
  });

  test('killed before it was returned, and restarted', async () => {
    const timeline = gsap.timeline({ onUpdate: boom }).to({}, { ...short });
    timeline.kill();
    watched(timeline);
    timeline.restart();
    const v = { v: 0 };
    const behind = watched(gsap.timeline().to(v, { v: 1, ...short }));
    expect(await frames(10)).toBe(0);
    expect([behind.ended, v.v]).toEqual([true, 1]);
    expect(page.length).toBeGreaterThan(5);
  });

  // As after a rename: the write goes nowhere. The actions must still answer.
  test.each(['_tTime', '_time'])(
    'when %s of GSAP is not what it was',
    async (member) => {
      const make = [
        () =>
          gsap
            .timeline()
            .to({}, { ...short })
            .call(boom),
        () => gsap.timeline({ onUpdate: boom }).to({}, { ...short }),
        () =>
          gsap
            .timeline()
            .to({}, { ...short })
            .call(boom)
            .call(boom),
      ];
      for (const each of make) {
        const timeline = each();
        let at = 0;
        Object.defineProperty(timeline, member, {
          get: () => at,
          set(to: number) {
            if (Math.abs(to - at) > 1e-7) at = to;
          },
        });
        const then = vi.fn();
        void timeline.then(then);
        const state = watched(timeline);
        expect(await frames(10)).toBe(0);
        expect([state.ended, !!timeline.parent]).toEqual([true, false]);
        expect(then).toHaveBeenCalledOnce();
      }
    }
  );

  test('a tween, which untyped code may return', async () => {
    const tween = gsap.to({ v: 0 }, { v: 1, ...short, onComplete: boom });
    const state = watched(tween as unknown as gsap.core.Timeline);
    expect(await frames(10)).toBe(0);
    expect([state.ended, page]).toEqual([true, ['boom']]);
  });

  test('without reportError(), to the console', async () => {
    vi.stubGlobal('reportError', undefined);
    const state = watched(gsap.timeline().call(boom));
    expect(await frames(2)).toBe(0);
    expect(state.ended).toBe(true);
    expect(vi.mocked(console.error).mock.calls).toEqual([[new Error('boom')]]);
  });

  test('nothing is drawn twice, and no callback runs twice, without an error', async () => {
    const calls: string[] = [];
    const make = () =>
      gsap
        .timeline({
          repeat: 2,
          onUpdate: () => calls.push('update'),
          onRepeat: () => calls.push('repeat'),
          onComplete: () => calls.push('complete'),
        })
        .add(
          gsap
            .timeline({ onComplete: () => calls.push('inner') })
            .to({}, { ...short })
        )
        .call(() => calls.push('call'));
    make();
    await frames(20);
    const plain = calls.splice(0);
    const state = watched(make());
    await frames(20);
    expect(state.ended).toBe(true);
    expect(calls).toEqual(plain);
  });
});

describe('a graphic', () => {
  test('one stop ends a loop that throws in every frame', async () => {
    const out = vi.fn();
    const graphic = await made({
      take: still,
      whileOnAir: () =>
        gsap.timeline({ onUpdate: boom }).to({}, { duration: 1, repeat: -1 }),
      takeout: () =>
        gsap
          .timeline()
          .to({}, { ...short })
          .call(out),
    });
    const played = answer(graphic.playAction({}));
    const v = { v: 0 };
    const other = await made({
      take: () => gsap.timeline().to(v, { v: 1, ...short }),
    });
    const behind = answer(other.playAction({}));
    expect(await frames(10)).toBe(0);
    expect([played.code, behind.code, v.v]).toEqual([200, 200, 1]);
    expect(page.length).toBeGreaterThan(5);
    const stopped = answer(graphic.stopAction({}));
    await frames(8);
    expect(stopped.code).toBe(200);
    expect(out).toHaveBeenCalledOnce();
    page = [];
    await frames(5);
    expect(page).toEqual([]);
  });

  test('a takeout whose last callback throws is reset', async () => {
    const reset = vi.fn();
    const graphic = await made({
      reset,
      takeout: () =>
        gsap
          .timeline()
          .to({}, { ...short })
          .call(boom),
    });
    const played = answer(graphic.playAction({}));
    await frames(3);
    reset.mockClear();
    const stopped = answer(graphic.stopAction({}));
    await frames(8);
    expect([played.code, stopped.code, page]).toEqual([200, 200, ['boom']]);
    expect(reset).toHaveBeenCalled();
  });

  test('a takeout that reverses the take, with a setter that always throws', async () => {
    const box = document.createElement('div');
    const bad = always(false);
    let shown!: gsap.core.Timeline;
    const graphic = await made({
      take: () =>
        (shown = onStart(
          gsap
            .timeline()
            .fromTo(box, { opacity: 0 }, { opacity: 1, ...short }, 0)
            .to(bad, { v: 1, ...short }, 0)
        )),
      takeout: () => shown.reverse(),
    });
    const played = answer(graphic.playAction({}));
    await frames(10);
    expect([played.code, box.style.opacity]).toEqual([200, '1']);
    bad.armed = true;
    const stopped = answer(graphic.stopAction({}));
    expect(await frames(10)).toBe(0);
    expect([stopped.code, box.style.opacity]).toEqual([200, '0']);
    expect(page.length).toBeGreaterThan(5);
  });

  test('a timeline kept, and returned again', async () => {
    let kept: gsap.core.Timeline | undefined;
    const graphic = await made({
      take: () =>
        (kept ??= gsap
          .timeline()
          .to({}, { ...short })
          .call(boom)).restart(),
    });
    for (const text of ['A', 'B', 'C']) {
      page = [];
      const call =
        text === 'A'
          ? graphic.playAction({})
          : graphic.updateAction({ data: { text } });
      const got = answer(call);
      await frames(10);
      expect([got.code, page]).toEqual([200, ['boom']]);
    }
  });

  test('with skipAnimation it answers 500, and the page is told nothing', async () => {
    const graphic = await made({
      take: () => gsap.timeline({ onUpdate: boom }).to({}, { ...short }),
    });
    const played = answer(graphic.playAction({ skipAnimation: true }));
    expect(await frames(3)).toBe(0);
    expect([played.code, page]).toEqual([500, []]);
  });

  test('disposed by what the page does with the error', async () => {
    const graphic = await made({
      take: () => gsap.timeline({ onUpdate: boom }).to({}, { duration: 9 }),
    });
    let disposed: { code: unknown } | undefined;
    vi.stubGlobal('reportError', () => {
      disposed ??= answer(graphic.dispose({}));
    });
    const played = answer(graphic.playAction({}));
    expect(await frames(4)).toBe(0);
    // It finishes the play, which throws to it.
    expect([played.code, disposed?.code]).toEqual([500, 200]);
  });
});

describe('an error in a seek goes to its caller', () => {
  const seeks: Record<string, (timeline: gsap.core.Timeline) => unknown> = {
    seek: (each) => each.seek(3, false),
    time: (each) => each.time(3, false),
    totalTime: (each) => each.totalTime(3, false),
    progress: (each) => each.progress(0.5, false),
    totalProgress: (each) => each.totalProgress(0.5, false),
    play: (each) => each.play(3, false),
    pause: (each) => each.pause(3, false),
    reverse: (each) => each.reverse(3, false),
    restart: (each) => each.restart(false, false),
    'finish()': (each) => timelineHandle(each).finish(),
  };
  /** Calls `run` from a callback in a frame, of a returned timeline or not. */
  const inAFrame = async (run: () => void, returned = true) => {
    const called = vi.fn(run);
    const timeline = gsap.timeline().to({}, { duration: 0.02 }).call(called);
    if (returned) watched(timeline);
    await frames(4);
    expect(called).toHaveBeenCalledOnce();
    // frames() drops what the callback of a host's timeline throws.
    expect(called).toHaveReturned();
  };
  const from = Object.keys(seeks).flatMap((name) => [
    [name, 'a returned timeline', true] as const,
    [name, "one of the host's", false] as const,
  ]);
  test.each(from)('%s, from a callback of %s', async (name, _of, returned) => {
    let armed = false;
    const sought = gsap
      .timeline({ onUpdate: () => void (armed && boom()) })
      .to({}, { duration: 9 });
    watched(sought);
    const scope = document.createElement('div');
    let current: unknown = 'none';
    await inAFrame(() => {
      const host = gsap.context(() => {
        armed = true;
        expect(() => seeks[name]!(sought)).toThrow('boom');
        armed = false;
        current = gsap.context();
      }, scope);
      current = current === host || current;
    }, returned);
    expect(current).toBe(true);
    expect(page).toEqual([]);
    expect(gsap.context()).toBeFalsy();
  });

  test('also of a timeline around it, that no hook returned', async () => {
    const guarded = gsap
      .timeline()
      .to({}, { ...short })
      .call(boom, [], 0.05);
    watched(guarded);
    const outer = gsap.timeline({ paused: true }).add(guarded, 0);
    await inAFrame(() => {
      expect(() => outer.time(0.08, false)).toThrow('boom');
    });
    expect(page).toEqual([]);
  });

  test('and of a timeline in one that is sought', () => {
    const outer = gsap.timeline().add(
      gsap
        .timeline()
        .to({}, { ...short })
        .call(boom, [], 0.05)
    );
    watched(outer);
    expect(() => outer.time(0.08, false)).toThrow('boom');
    expect(page).toEqual([]);
  });

  test('also from a callback of its own', async () => {
    let armed = false;
    const called = vi.fn(() => {
      armed = true;
      expect(() => timeline.time(5, false)).toThrow('boom');
      armed = false;
    });
    const timeline = gsap
      .timeline()
      .add(
        gsap
          .timeline({ onUpdate: () => void (armed && boom()) })
          .to({}, { duration: 9 })
      )
      .call(called, [], 0.03);
    watched(timeline);
    await frames(4);
    expect(called).toHaveReturned();
    expect(page).toEqual([]);
  });

  test('from a setter in the last draw of a timeline', async () => {
    const sought = gsap
      .timeline({ paused: true })
      .to(half(), { v: 1, duration: 9, ease: 'none' });
    timelineHandle(sought).cancel!();
    const caught = vi.fn();
    const bad = {
      get v() {
        return 0;
      },
      set v(_: number) {
        try {
          sought.progress(1);
        } catch {
          caught();
        }
        sought.progress(0);
        boom();
      },
    };
    const v = { v: 0 };
    const state = watched(
      gsap
        .timeline({ repeat: 1, yoyo: true })
        .to(v, { v: 1, ...short })
        .to(bad, { v: 1, ...short, lazy: false }, 0)
    );
    expect(await frames(12)).toBe(0);
    expect([state.ended, v.v]).toEqual([true, 0]);
    // Once for each draw of the setter, which throws an error of its own.
    expect(page.length).toBeGreaterThan(3);
    expect(caught).toHaveBeenCalledTimes(page.length);
  });

  test('from a setter in the last draw, a seek of a host timeline that was never handed over', async () => {
    // The host isn't guarded, so its seek doesn't end the last draw: what the
    // guarded timeline in it throws still goes to the seek.
    const throwing = {
      get v() {
        return 0;
      },
      set v(_: number) {
        boom();
      },
    };
    const inner = gsap
      .timeline()
      .to(throwing, { v: 1, duration: 0.2, lazy: false });
    timelineHandle(inner);
    const host = gsap.timeline({ paused: true }).add(inner);
    const caught = vi.fn();
    const missed = vi.fn();
    const bad = {
      get v() {
        return 0;
      },
      set v(_: number) {
        try {
          host.progress(1);
          missed();
        } catch {
          caught();
        }
        host.progress(0);
        boom();
      },
    };
    const v = { v: 0 };
    watched(
      gsap
        .timeline({ repeat: 1, yoyo: true })
        .to(v, { v: 1, ...short })
        .to(bad, { v: 1, ...short, lazy: false }, 0)
    );
    await frames(12);
    expect(caught).toHaveBeenCalled();
    expect(missed).not.toHaveBeenCalled();
    host.kill();
  });

  test.each<[string, (target: object) => gsap.core.Tween]>([
    ['plain', (target) => gsap.to(target, { v: 1, duration: 9 })],
    [
      'with a stagger',
      (target) => gsap.to([target], { v: 1, duration: 9, stagger: 0.01 }),
    ],
    [
      'with keyframes',
      (target) => gsap.to(target, { keyframes: [{ v: 1, duration: 9 }] }),
    ],
  ])('of a tween in it, from its callback: %s', async (_name, make) => {
    let armed = false;
    const target = {
      get v() {
        return 0;
      },
      set v(_: number) {
        if (armed) boom();
      },
    };
    const tween = make(target);
    const called = vi.fn(() => {
      armed = true;
      expect(() => tween.progress(0.5)).toThrow('boom');
      armed = false;
    });
    watched(gsap.timeline().add(tween, 0).call(called, [], 0.03));
    await frames(4);
    expect(called).toHaveReturned();
    expect(page).toEqual([]);
  });

  test("add() to GSAP's root, which draws it, muted", () => {
    const timeline = gsap
      .timeline({ paused: true })
      .to(half(), { v: 1, ...short })
      .time(0.01);
    watched(timeline);
    timeline.paused(false);
    const at = gsap.globalTimeline.time() - 0.08;
    expect(() => gsap.globalTimeline.add(timeline, at)).toThrow('boom');
    expect(page).toEqual([]);
  });
});

describe('two copies of the adapter', () => {
  /** Another copy, of the same GSAP, as a host that shares one has it. */
  const another = async () => {
    vi.resetModules();
    vi.doMock('gsap', () => ({ gsap, default: gsap }));
    const copy = await import('../src/gsap.ts');
    vi.doUnmock('gsap');
    expect(copy.timelineHandle).not.toBe(timelineHandle);
    return copy;
  };
  test.each([
    [
      'throws at its end',
      () =>
        gsap
          .timeline()
          .to({}, { ...short })
          .call(boom),
      1,
    ],
    [
      'throws as it repeats',
      () =>
        gsap
          .timeline({ repeat: 2 })
          .to({}, { duration: 0.05 })
          .call(boom, [], 0.05),
      3,
    ],
  ] as const)('of one timeline that %s', async (_name, make, told) => {
    const copy = await another();
    const timeline = make();
    const ended = vi.fn();
    void timelineHandle(timeline).finished.then(ended);
    void copy.timelineHandle(timeline).finished.then(ended);
    expect(await frames(12)).toBe(0);
    expect(ended).toHaveBeenCalledTimes(2);
    expect(page).toEqual(Array(told).fill('boom'));
    let caught: unknown;
    try {
      timeline.totalTime(0).totalTime(0.1, false);
    } catch (error) {
      caught = error;
    }
    expect(caught).toEqual(new Error('boom'));
    expect(page).toHaveLength(told);
  });

  test.each([false, true])(
    'of one with a then() that throws, after a call that does: %s',
    async (also) => {
      const copy = await another();
      const timeline = gsap.timeline().to({}, { ...short });
      if (also) timeline.call(boom);
      const waits = vi.fn(boom);
      void timeline.then(waits);
      const ended = [vi.fn(), vi.fn()];
      void timelineHandle(timeline).finished.then(ended[0]);
      void copy.timelineHandle(timeline).finished.then(ended[1]);
      expect(await frames(12)).toBe(0);
      for (const each of [...ended, waits]) {
        expect(each).toHaveBeenCalledOnce();
      }
      expect(page).toEqual(Array(also ? 2 : 1).fill('boom'));
    }
  );
});

// Private members of GSAP's, and how it draws: a version that changes one of
// them fails here first.
describe('what the guard needs of GSAP', () => {
  test('the root draws a child with render(), and stops at an error', () => {
    const [first, second] = [gsap.timeline(), gsap.timeline()];
    first.to({}, { ...short }).call(boom, [], 0.01);
    second.to({}, { ...short });
    const spies = [first, second].map((each) => ({
      render: vi.spyOn(inner(each), 'render'),
      totalTime: vi.spyOn(inner(each), 'totalTime'),
    }));
    expect(tick).toThrow('boom');
    expect(spies[0]!.render).toHaveBeenCalledOnce();
    expect(spies[0]!.render.mock.calls[0]![1]).toBeFalsy();
    expect(spies[1]!.render).not.toHaveBeenCalled();
    for (const { totalTime } of spies) expect(totalTime).not.toHaveBeenCalled();
  });

  test('every seek goes through totalTime()', () => {
    const timeline = gsap.timeline({ paused: true }).to({}, { duration: 9 });
    const spy = vi.spyOn(inner(timeline), 'totalTime');
    for (const seek of [
      () => timeline.seek(1),
      () => timeline.time(2),
      () => timeline.progress(0.5),
      () => timeline.totalProgress(0.6),
      () => timeline.play(3),
      () => timeline.pause(4),
      () => timeline.reverse(5),
      () => timeline.restart(),
    ]) {
      spy.mockClear();
      seek();
      expect(spy.mock.calls.filter((args) => args.length > 0)).not.toEqual([]);
    }
  });

  test('_time and _tTime: where it was drawn; just off it, it is drawn again', () => {
    const complete = vi.fn();
    const timeline = gsap
      .timeline({ repeat: 1, onComplete: complete })
      .to({}, { duration: 1 });
    timeline.totalTime(1.5);
    expect(inner(timeline)).toMatchObject({ _time: 0.5, _tTime: 1.5 });
    timeline.totalTime(2, true);
    expect(inner(timeline)).toMatchObject({ _time: 1, _tTime: 2 });
    inner(timeline).render(2);
    expect(complete).not.toHaveBeenCalled();
    inner(timeline)._tTime -= 1e-8;
    inner(timeline)._time -= 1e-8;
    inner(timeline).render(2);
    expect(complete).toHaveBeenCalledOnce();
    expect(inner(timeline)).toMatchObject({ _time: 1, _tTime: 2 });
  });

  test('_act: set while it plays, not once it has ended, nested too', () => {
    const nested = gsap.timeline().to({}, { ...short });
    const timeline = gsap
      .timeline()
      .add(nested)
      .to({}, { ...short });
    timeline.totalTime(0.05);
    expect(inner(timeline)._act).toBeTruthy();
    expect(inner(nested)._act).toBeTruthy();
    timeline.totalTime(0.15);
    expect(inner(timeline)._act).toBeTruthy();
    expect(inner(nested)._act).toBeFalsy();
    timeline.totalTime(0.2);
    expect(inner(timeline)._act).toBeFalsy();
  });

  test('_act stays set when a callback at the end throws', () => {
    const timeline = gsap
      .timeline()
      .to({}, { ...short })
      .call(boom);
    expect(() => timeline.totalTime(0.1, false)).toThrow('boom');
    expect(timeline.totalTime()).toBe(0.1);
    expect(inner(timeline)._act).toBeTruthy();
    expect(timeline.parent).toBe(gsap.globalTimeline);
  });

  test('as it repeats it calls its own render(), and goes on when that returns', () => {
    const make = () =>
      gsap.timeline({ repeat: 1 }).to({}, { duration: 1 }).call(boom, [], 0.9);
    const plain = make();
    plain.totalTime(0.5);
    expect(() => plain.totalTime(1.5, false)).toThrow('boom');
    expect(inner(plain)._lock).toBeTruthy();
    const caught = make();
    caught.totalTime(0.5);
    const { render } = inner(caught);
    let depth = 0;
    inner(caught).render = function (this: object, ...args) {
      depth++;
      try {
        return render.apply(this as never, args);
      } catch (error) {
        if (depth === 1) throw error;
        return this;
      } finally {
        depth--;
      }
    };
    caught.totalTime(1.5, false);
    expect(caught.totalTime()).toBe(1.5);
    expect(inner(caught)._lock).toBeFalsy();
  });

  test('then() of one at its end calls the ones that wait', async () => {
    const timeline = gsap.timeline().to({}, { ...short });
    const waits = vi.fn();
    void timeline.then(waits);
    timeline.totalTime(0.1, true);
    await settle();
    waits.mockClear();
    const next = gsap
      .timeline()
      .to({}, { ...short })
      .call(boom);
    void next.then(waits);
    expect(() => next.totalTime(0.1, false)).toThrow('boom');
    await settle();
    expect(waits).not.toHaveBeenCalled();
    void gsap.core.Animation.prototype.then.call(next, () => {});
    await settle();
    expect(waits).toHaveBeenCalledOnce();
  });
});

// Item 387.
describe('the current gsap.context() after it', () => {
  const leave = () => {
    try {
      gsap.context(boom);
    } catch {
      // Left current.
    }
  };
  /** Takes one that was left away again. */
  const clear = () => {
    const left = gsap.context() as gsap.Context | undefined;
    if (!left) return;
    try {
      left.ignore(boom);
    } catch {
      // None is current now.
    }
  };

  /** A class with a private field, which a hook reached through a proxy needs. */
  class Hooks {
    #bad: string;
    #called: (name: string) => void;
    constructor(bad: string, called: (name: string) => void) {
      this.#bad = bad;
      this.#called = called;
    }
    at(name: string) {
      this.#called(name);
      if (name === this.#bad) leave();
      return gsap.timeline();
    }
    build() {
      this.at('build');
    }
    // The controller calls it on its own.
    prepare = () => {
      this.at('prepare');
      return 1;
    };
    render() {
      this.at('render');
    }
    reset() {
      this.at('reset');
    }
    rest() {
      this.at('rest');
      return [];
    }
    take() {
      return this.at('take');
    }
    step() {
      return this.at('step');
    }
    whileOnAir() {
      return this.at('whileOnAir');
    }
    update() {
      this.at('update');
      return {
        whileOnAir: 'stop',
        out: () => this.at('out'),
        in: () => this.at('in'),
        onAir: () => this.at('onAir'),
      };
    }
    actions = { go: () => this.at('action') };
    takeout() {
      return this.at('takeout');
    }
    teardown() {
      this.at('teardown');
    }
  }
  /** Whether each call of the graphic's left a context current. */
  const leaves = async (bad: string) => {
    clear();
    const called = vi.fn();
    const graphic = element(
      () => {
        if (bad === 'setup') called(bad, leave());
        const hooks = new Hooks(bad, called);
        // Called when there is no reset().
        if (bad === 'rest') Object.assign(hooks, { reset: undefined });
        return hooks as unknown as GsapHooks<any, any>;
      },
      {
        supportsNonRealTime: false,
        stepCount: 2,
        customActions: [{ id: 'go', name: 'Go' }],
      }
    );
    let left = false;
    const calls: ((each: OgrafGraphic<any>) => unknown)[] = [
      (each) =>
        each.load({ renderType: 'realtime', renderCharacteristics: {} }),
      (each) => each.playAction({}),
      (each) => each.playAction({}),
      (each) => each.updateAction({ data: { text: 'B' } }),
      (each) => each.customAction({ id: 'go', payload: {} }),
      (each) => each.stopAction({}),
      (each) => each.dispose({}),
    ];
    for (const call of calls) {
      const got = answer(call(graphic));
      await frames(4);
      expect(got.code).toBe(200);
      left ||= !!gsap.context();
    }
    expect(called.mock.calls.map(([name]) => name)).toContain(bad);
    clear();
    return left;
  };
  test.each([
    'render',
    'reset',
    'rest',
    'take',
    'step',
    'whileOnAir',
    'update',
    'out',
    'in',
    'onAir',
    'action',
    'takeout',
    'teardown',
  ])('left by %s(), it is put back', async (bad) => {
    expect(await leaves(bad)).toBe(false);
  });
  // They run before the controller hands the hooks over.
  test.each(['setup', 'build', 'prepare'])(
    'left by %s(), it stays',
    async (bad) => {
      expect(await leaves(bad)).toBe(true);
    }
  );

  // They get the graphic's own hooks: the controller hasn't handed them over.
  test.each<[string, number, GsapHooks<any, any>]>([
    ['build() threw', 500, { build: boom }],
    ['prepare() threw', 500, { prepare: boom }],
    ['render() threw', 500, { render: boom }],
    ['dispose() cut short', 409, { build: settle }],
  ])(
    'left by teardown(), it stays after a load that %s',
    async (_name, code, some) => {
      const teardown = vi.fn(leave);
      const graphic = element(
        () => ({ render() {}, takeout: still, ...some, teardown }),
        { supportsNonRealTime: false }
      );
      const loading = graphic.load({
        renderType: 'realtime',
        renderCharacteristics: {},
      });
      if (code === 409) void graphic.dispose({});
      expect(await loading).toMatchObject({ statusCode: code });
      expect((await graphic.dispose({}))?.statusCode ?? 200).toBe(200);
      expect(teardown).toHaveBeenCalledOnce();
      expect(gsap.context()).toBeTruthy();
      clear();
    }
  );

  /** A live or exported graphic, and the hooks its animator gets. */
  const composed = async (hooks: GsapHooks<any, any>, live = true) => {
    let host!: { hooks: GsapHooks<any, any> };
    const graphic = new GraphicController(
      document.body.appendChild(document.createElement('div')),
      defineGraphic({
        id: 'composed',
        name: 'Composed',
        schema: gdd.object({}),
        supportsNonRealTime: true,
        customActions: [{ id: 'go', name: 'Go' }],
      }),
      {
        url: 'https://x/composed.mjs',
        setup: () => hooks,
        animator(controller) {
          host = controller;
          return gsapAnimator(controller);
        },
      }
    );
    const loaded = await graphic.load({
      renderType: live ? 'realtime' : 'non-realtime',
      renderCharacteristics: {},
    });
    expect(loaded?.statusCode ?? 200).toBe(200);
    const does = async (call: Promise<unknown>) => {
      const got = answer(call);
      await frames(3);
      return got.code;
    };
    return { graphic, host, does };
  };

  test('frozen hooks and frozen actions are called', async () => {
    const take = vi.fn(still);
    const go = vi.fn(() => (leave(), still()));
    const { graphic, does } = await composed(
      Object.freeze({
        render() {},
        take,
        takeout: still,
        actions: Object.freeze({ go }),
      })
    );
    expect(await does(graphic.playAction({}))).toBe(200);
    const action = graphic.customAction({ id: 'go', payload: {} });
    expect(await does(action)).toBe(200);
    expect(take).toHaveBeenCalledOnce();
    expect(go).toHaveBeenCalledOnce();
    expect(gsap.context()).toBeFalsy();
  });

  test('a hook replaced after the load is called, by the graphic or by an animator', async () => {
    const [first, second, third] = [vi.fn(still), vi.fn(still), vi.fn(still)];
    const hooks: GsapHooks<any, any> = {
      render() {},
      take: first,
      takeout: still,
      actions: { go: still },
    };
    const { graphic, host, does } = await composed(hooks);
    const replace = [
      () => {},
      () => void (hooks.take = second),
      () => void (host.hooks.take = third),
    ];
    for (const each of replace) {
      each();
      expect(await does(graphic.playAction({}))).toBe(200);
      expect(await does(graphic.stopAction({}))).toBe(200);
    }
    for (const take of [first, second, third]) {
      expect(take).toHaveBeenCalledOnce();
    }
    expect(hooks.take).toBe(third);
  });

  test("export calls the graphic's own hooks", async () => {
    const hooks = {
      render() {},
      take: still,
      takeout: still,
      actions: { go: still },
    };
    const { host } = await composed(hooks, false);
    expect(host.hooks).toBe(hooks);
    expect((await composed(hooks)).host.hooks).not.toBe(hooks);
  });

  test("a context of the host's is current again after a render() that throws in it", async () => {
    let host!: gsap.Context;
    let after: unknown;
    const graphic = new GraphicController(
      document.body.appendChild(document.createElement('div')),
      defineGraphic({
        id: 'composed',
        name: 'Composed',
        schema: gdd.object({}),
      }),
      {
        url: 'https://x/composed.mjs',
        setup: () => ({
          render: () => void gsap.context(boom),
          takeout: still,
        }),
        animator(controller) {
          const own = gsapAnimator(controller);
          return {
            ...own,
            render(render, data) {
              gsap.context((self) => {
                host = self;
                try {
                  own.render!(render, data);
                } catch {
                  after = gsap.context();
                }
              });
            },
          };
        },
      }
    );
    await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
    expect(after).toBe(host);
    expect(gsap.context()).toBeFalsy();
  });

  test.each([
    ['in a frame', false],
    ['in a frame that a caller seeks in', true],
  ])('a callback made in a context that throws, %s', async (_name, sought) => {
    let timeline!: gsap.core.Timeline;
    gsap.context(() => {
      timeline = gsap
        .timeline()
        .to({}, { ...short })
        .call(boom, [], 0.05);
    });
    watched(timeline);
    if (sought) expect(() => timeline.time(0.08, false)).toThrow('boom');
    else await frames(4);
    expect(page).toEqual(sought ? [] : ['boom']);
    expect(gsap.context()).toBeFalsy();
  });

  test('a render() of the timeline by a caller, that throws', () => {
    let timeline!: gsap.core.Timeline;
    gsap.context(() => {
      timeline = gsap
        .timeline()
        .to({}, { ...short })
        .add(gsap.timeline({ onStart: boom }).to({}, { ...short }), 0);
    });
    watched(timeline);
    // Without callbacks it is no frame, and the error goes to the caller.
    const nested = timeline.getChildren(false, false, true)[0]!;
    const { render } = inner(nested);
    inner(nested).render = function (time, _muted, force) {
      return render.call(this, time, false, force);
    };
    expect(() => inner(timeline).render(0.05, true)).toThrow('boom');
    expect(page).toEqual([]);
    expect(gsap.context()).toBeFalsy();
  });

  test("a seek that draws another animation's put-off first draw, which throws", async () => {
    gsap.context(() => {
      gsap.to({ v: 0 }, { v: 1, duration: 9, onUpdate: boom });
    });
    const timeline = gsap.timeline({ paused: true }).to({}, { ...short });
    watched(timeline);
    const seen: unknown[] = [];
    // In the frame that puts it off, from a callback that doesn't draw it.
    const seek = () => {
      if (seen.length > 0) return;
      try {
        timeline.progress(0.5);
      } catch (error) {
        seen.push((error as Error).message, gsap.context() || 'none');
      }
    };
    gsap.to({}, { duration: 0.1, lazy: false, onUpdate: seek });
    await frames(1);
    expect(seen).toEqual(['boom', 'none']);
  });

  // Its last draw goes on past the setter that throws.
  test('in the last draw: none is current for the tweens drawn after it', async () => {
    let armed = false;
    const seen: unknown[] = [];
    const bad = {
      get v() {
        return 0;
      },
      set v(_: number) {
        if (armed) gsap.context(boom);
      },
    };
    const next = {
      get v() {
        return 0;
      },
      set v(_: number) {
        if (armed) seen.push(gsap.context());
      },
    };
    const timeline = gsap
      .timeline({
        repeat: 1,
        yoyo: true,
        onRepeat: () => void (armed = true),
      })
      .to(next, { v: 1, ...short }, 0)
      .to(bad, { v: 1, ...short }, 0);
    const state = watched(timeline);
    await frames(12);
    expect(state.ended).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
    for (const each of seen) expect(each).toBeFalsy();
  });

  test.each<[string, gsap.TweenVars]>([
    ['onUpdate', { onUpdate: boom }],
    ['onComplete', { onComplete: boom }],
    ['onUpdate, with a stagger', { stagger: { each: 0, onUpdate: boom } }],
  ])(
    'a first draw put off in a context throws out of the frame: %s',
    async (_name, vars) => {
      let timeline!: gsap.core.Timeline;
      const scope = document.createElement('div');
      gsap.context(() => {
        timeline = gsap.timeline().to([{ v: 0 }], {
          v: 1,
          duration: 0.01,
          ...vars,
        });
      }, scope);
      const state = watched(timeline);
      expect(await frames(4)).toBe(1);
      expect([state.ended, page]).toEqual([true, []]);
      expect(gsap.context()).toBeFalsy();
      // A selector looks in the whole page.
      const other = document.body.appendChild(document.createElement('div'));
      other.className = 'other';
      gsap.set('.other', { opacity: 0.2 });
      other.remove();
      expect(other.style.opacity).toBe('0.2');
    }
  );

  test("a then() of the graphic's that leaves one, after its own onComplete threw", async () => {
    const timeline = gsap.timeline({ onComplete: boom }).to({}, { ...short });
    const waits = vi.fn(leave);
    void timeline.then(waits);
    const state = watched(timeline);
    await frames(8);
    expect(waits).toHaveBeenCalledOnce();
    expect(state.ended).toBe(true);
    expect(gsap.context()).toBeFalsy();
  });

  test.each([true, false])(
    'an onInterrupt that throws as it is cancelled, on the page: %s',
    async (playing) => {
      let timeline!: gsap.core.Timeline;
      gsap.context(() => {
        timeline = gsap.timeline({ onInterrupt: boom }).to({}, { duration: 9 });
      });
      if (!playing) gsap.globalTimeline.remove(timeline);
      const handle = timelineHandle(timeline);
      expect(() => handle.cancel!()).toThrow('boom');
      expect(gsap.context()).toBeFalsy();
    }
  );

  // Only update() of the hooks answers an object with hooks in it.
  test.each(['go', 'update', 'actions'])(
    'a custom action called %s: its timeline ends as another does',
    async (id) => {
      const x = { v: 0 };
      const done = vi.fn();
      const graphic = await made(
        {
          take: still,
          actions: {
            [id]: () =>
              gsap.timeline().add(
                gsap
                  .timeline({ onComplete: done })
                  .to({}, { ...short, onComplete: boom }, 0)
                  .to(x, { v: 1, ...short }, 0)
              ),
          },
        },
        { customActions: [{ id, name: 'Custom' }] }
      );
      const played = answer(graphic.playAction({}));
      await frames(3);
      const acted = answer(graphic.customAction({ id, payload: {} }));
      await frames(10);
      expect([played.code, acted.code, x.v, page]).toEqual([
        200,
        200,
        1,
        ['boom'],
      ]);
      expect(done).toHaveBeenCalledOnce();
    }
  );

  test.each<[string, () => Promise<unknown>]>([
    ['resolves', async () => ({ in: still })],
    ['rejects', async () => boom()],
  ])('an async update() that %s is refused', async (_name, update) => {
    const graphic = await made({ take: still, update } as never);
    const played = answer(graphic.playAction({}));
    await frames(3);
    expect(played.code).toBe(200);
    const updating = graphic.updateAction({ data: { text: 'B' } });
    await frames(3);
    expect(await updating).toMatchObject({
      statusCode: 500,
      statusMessage: expect.stringContaining('returned a Promise'),
    });
  });
});

// Each fails when it is no longer so: the docs say it.
describe('what stays', () => {
  test('a tween on the root that no hook returned holds up what is after it', async () => {
    const stray = gsap.to({ v: 0 }, { v: 1, repeat: -1, onUpdate: boom });
    const v = { v: 0 };
    const state = watched(gsap.timeline().to(v, { v: 1, ...short }));
    expect(await frames(10)).toBe(10);
    expect([state.ended, v.v, page]).toEqual([false, 0, []]);
    stray.kill();
    await frames(2);
    expect([state.ended, v.v]).toEqual([true, 1]);
  });

  test('a returned timeline in one that no hook returned never ends', async () => {
    const returned = gsap
      .timeline()
      .to({}, { ...short })
      .call(boom);
    gsap.timeline().add(returned);
    const state = watched(returned);
    expect(await frames(10)).toBe(1);
    expect([state.ended, page]).toEqual([false, []]);
  });

  test('a first draw put off throws out of the frame, once, and the timeline ends', async () => {
    const state = watched(
      gsap.timeline().to(scored('lazy'), { score: 5, ...short })
    );
    const target = {
      get v() {
        return 0;
      },
      set v(_: number) {
        boom();
      },
    };
    const thrower = watched(gsap.timeline().to(target, { v: 1, ...short }));
    expect(await frames(10)).toBe(1);
    expect([state.ended, thrower.ended]).toEqual([true, true]);
  });

  test('and what is put off after it to a one-frame timeline is not drawn', async () => {
    const target = {
      get v() {
        return 0;
      },
      set v(_: number) {
        boom();
      },
    };
    watched(gsap.timeline().to(target, { v: 1, ...short }));
    const v = { v: 0 };
    const state = watched(gsap.timeline().to(v, { v: 1, duration: 0.001 }));
    await frames(10);
    expect([state.ended, v.v]).toEqual([true, 0]);
  });

  test.each([false, true])(
    "or is caught before another one's callback, which is left out: %s",
    async (throws) => {
      const target = { v: 0 };
      const thrower = watched(
        gsap
          .timeline()
          .to(target, { v: 1, ...short, onUpdate: throws ? boom : undefined })
      );
      const v = { v: 0 };
      const called = vi.fn();
      const other = watched(
        gsap.timeline().to(v, { v: 1, duration: 0.15 }).call(called, [], 0.01)
      );
      expect(await frames(12)).toBe(0);
      expect([thrower.ended, other.ended, v.v]).toEqual([true, true, 1]);
      expect(page.length > 0).toBe(throws);
      expect(called).toHaveBeenCalledTimes(throws ? 0 : 1);
    }
  );

  test('and again after each repeat with repeatRefresh', async () => {
    const thrown = async (repeatRefresh: boolean) => {
      const timeline = gsap
        .timeline({ repeat: 3, repeatRefresh })
        .to({ v: 0 }, { v: 1, ...short, onUpdate: boom });
      watched(timeline);
      return frames(30);
    };
    expect(await thrown(false)).toBe(1);
    expect(await thrown(true)).toBe(4);
  });

  test.each<[string, () => void]>([
    ['time()', () => gsap.globalTimeline.time(gsap.globalTimeline.time() + 1)],
    ['updateRoot()', () => gsap.updateRoot(gsap.globalTimeline.time() + 1)],
  ])("a seek of GSAP's root with %s tells the page", (_name, seek) => {
    watched(gsap.timeline({ onUpdate: boom }).to({}, { duration: 9 }));
    expect(seek).not.toThrow();
    expect(page).toEqual(['boom']);
  });

  test.each<[string, (timeline: gsap.core.Timeline, to: number) => void]>([
    ["time() of GSAP's root", (_, to) => gsap.globalTimeline.time(to, true)],
    ["seek() of GSAP's root", (_, to) => gsap.globalTimeline.seek(to)],
    ['render()', (timeline) => inner(timeline).render(5, true)],
  ])('but %s without callbacks throws to its caller', (_name, seek) => {
    const timeline = gsap
      .timeline()
      .to(always(), { v: 1, duration: 9, lazy: false });
    watched(timeline);
    const to = gsap.globalTimeline.time() + 1;
    expect(() => seek(timeline, to)).toThrow('boom');
    expect(page).toEqual([]);
  });

  test('a tween that throws in every frame holds up what is after it, to the end', async () => {
    let armed = false;
    const bad = {
      get v() {
        return 0;
      },
      set v(_: number) {
        if (armed) boom();
      },
    };
    const v = { v: 0 };
    const state = watched(
      gsap
        .timeline()
        .to(bad, { v: 1, duration: 0.2, lazy: false }, 0)
        .to(v, { v: 1, duration: 0.2, ease: 'none', lazy: false }, 0)
    );
    await frames(3);
    const at = v.v;
    armed = true;
    await frames(5);
    expect([at > 0, v.v === at, state.ended]).toEqual([true, true, false]);
    await frames(5);
    expect([v.v, state.ended]).toEqual([1, true]);
  });

  // Whatever draws it: here a load for export, which wakes GSAP's clock.
  test.each<[string, boolean, gsap.TweenVars, number, number]>([
    ["a hook's timeline", true, {}, 200, 1],
    ["one that isn't a hook's", false, {}, 500, 0],
    ["a first draw put off, in a hook's", true, { onUpdate: boom }, 500, 0],
  ])(
    'export wakes the clock, and %s throws',
    async (_name, returned, vars, code, told) => {
      const timeline = gsap
        .timeline({ onUpdate: vars.onUpdate ? undefined : boom })
        .to({ v: 0 }, { v: 1, duration: 1, ...vars });
      if (returned) watched(timeline);
      await settle();
      gsap.ticker.sleep();
      idle();
      const graphic = element(
        () => ({ render() {}, takeout: still }) as GsapHooks<any, any>
      );
      const got = await loadExport(graphic);
      expect([got?.statusCode ?? 200, page.length]).toEqual([code, told]);
      timeline.kill();
      await graphic.dispose({});
    }
  );

  // GSAP draws what it put off at the end of the frame, or before a callback.
  test.each<[string, gsap.TimelineVars, boolean, number, number[]]>([
    ['no callback', {}, false, 500, [0, 0, 0]],
    ['an onUpdate', { onUpdate: vi.fn() }, false, 200, [1, 1, 1]],
    ['an onComplete', { onComplete: vi.fn() }, false, 200, [1, 0, 0]],
    ['a call()', {}, true, 200, [1, 1, 0]],
  ])(
    "export wakes the clock, a first draw put off in the page's own throws, and a hook's timeline has %s",
    async (_name, vars, calls, code, [told, value, called]) => {
      const stray = gsap.to({ v: 0 }, { v: 1, duration: 0.01, onUpdate: boom });
      const v = { v: 0 };
      const call = vi.fn();
      const timeline = gsap.timeline(vars).to(v, { v: 1, duration: 0.01 });
      if (calls) timeline.call(call);
      const state = watched(timeline);
      await settle();
      gsap.ticker.sleep();
      idle();
      const graphic = element(
        () => ({ render() {}, takeout: still }) as GsapHooks<any, any>
      );
      const got = await loadExport(graphic);
      expect(got?.statusCode ?? 200).toBe(code);
      const own = [vars.onUpdate, vars.onComplete, call].flatMap(
        (each) => (each as typeof call | undefined)?.mock.calls ?? []
      );
      expect([page.length, v.v, own.length]).toEqual([told, value, called]);
      expect(state.ended).toBe(true);
      stray.kill();
      await graphic.dispose({});
    }
  );

  test('a timeline added after it was returned is guarded once it is returned again', async () => {
    const timeline = gsap.timeline({ paused: true }).to({}, { ...short });
    const v = { v: 0 };
    const add = () =>
      timeline
        .add(gsap.timeline({ onUpdate: boom }).to({}, { ...short }), 0)
        .to(v, { v: 1, ...short }, 0);
    timelineHandle(timeline);
    add();
    await frames(3);
    expect(v.v).toBe(0);
    timelineHandle(timeline);
    await frames(1);
    expect(v.v).toBeGreaterThan(0);
  });

  test('render(), called by the graphic in a frame, tells the page', async () => {
    let armed = false;
    const drawn = gsap
      .timeline({ onUpdate: () => void (armed && boom()) })
      .to({}, { duration: 9 });
    watched(drawn);
    const call = vi.fn(() => {
      armed = true;
      inner(drawn).render(3);
      armed = false;
    });
    watched(gsap.timeline().to({}, { duration: 0.02 }).call(call));
    await frames(4);
    expect(call).toHaveReturned();
    expect(page).toEqual(['boom']);
  });
});
