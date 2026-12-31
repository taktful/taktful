import { gsap } from 'gsap';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { timelineHandle, type GsapHooks } from '../src/gsap.ts';
import { element } from './failed-load.ts';

/**
 * A timeline that repeats, and that one draw takes from before its last repeat
 * to its end, live (item 391): a stalled frame, or a handle's finish(). GSAP
 * draws it at its end but doesn't end it: its `onComplete` and `then()` never
 * run. The adapter has it drawn there once more, which ends it.
 */

/** GSAP's clock, moved on by hand: its own frames never come. */
const { tick } = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  /** A frame, `ms` after the one before: more than 20 for a stall. */
  const tick = (ms = 20) => {
    now += ms;
    gsap.ticker.tick();
  };
  return { tick };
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
/** What settles without a task of its own. */
const flush = async () => {
  for (let i = 0; i < 8; i++) await null;
};
const frames = async (count: number, ms = 20) => {
  for (let i = 0; i < count; i++) {
    tick(ms);
    await flush();
  }
};
/** What the adapter reads of GSAP's and its types leave out. */
const inner = (timeline: gsap.core.Timeline) =>
  timeline as unknown as { _act: unknown; _lock: number };

/** Whether the timeline's handle has settled, and its finish(). */
const watched = (timeline: gsap.core.Timeline) => {
  const handle = timelineHandle(timeline);
  const state = { ended: false, finish: () => handle.finish() };
  void handle.finished.then(() => (state.ended = true));
  return state;
};
/** `x` from 0 to 1 in `duration`, and the calls of its own callbacks. */
const repeating = (duration: number, vars: gsap.TimelineVars, x = { v: 0 }) => {
  const log: string[] = [];
  const timeline = gsap
    .timeline({
      onRepeat: () => log.push('repeat'),
      onComplete: () => log.push('complete'),
      onReverseComplete: () => log.push('reverse'),
      ...vars,
    })
    .to(x, { v: 1, duration, ease: 'none' });
  return { timeline, log, x };
};

describe('what GSAP does, without the adapter', () => {
  test('one stalled frame over the last repeat leaves a timeline at its end', async () => {
    const { timeline, log, x } = repeating(0.3, { repeat: 1 });
    await frames(14);
    await frames(1, 320);
    await frames(20);
    expect(log).toEqual(['repeat']);
    expect(timeline.totalProgress()).toBe(1);
    expect(x.v).toBe(1);
    expect(timeline.parent).toBe(gsap.globalTimeline);
    expect(inner(timeline)).toMatchObject({ _act: true, _lock: 0 });
  });

  test('without a stall it ends', async () => {
    const { timeline, log } = repeating(0.3, { repeat: 1 });
    await frames(40);
    expect(log).toEqual(['repeat', 'complete']);
    expect(timeline.parent).toBeNull();
    expect(inner(timeline)._act).toBe(0);
  });

  test('with repeatRefresh it is left locked too', async () => {
    const { timeline } = repeating(0.3, { repeat: 1, repeatRefresh: true });
    await frames(5);
    await frames(1, 1000);
    expect(timeline.totalProgress()).toBe(1);
    expect(timeline.parent).toBe(gsap.globalTimeline);
    expect(inner(timeline)._lock).toBe(1);
  });
});

describe('a stalled frame', () => {
  test.each<[string, number, gsap.TimelineVars, number, number]>([
    ['0.3 s, repeat: 1, a stall as long as it', 0.3, { repeat: 1 }, 290, 320],
    ['0.4 s, repeat: 1', 0.4, { repeat: 1 }, 390, 420],
    ['0.4 s, repeat: 1, in the last repeat', 0.4, { repeat: 1 }, 410, 420],
    ['0.4 s, repeat: 1, yoyo', 0.4, { repeat: 1, yoyo: true }, 390, 420],
    ['1 s, repeat: 1', 1, { repeat: 1 }, 980, 1070],
    ['0.25 s, repeat: 3', 0.25, { repeat: 3 }, 740, 310],
    ['0.5 s, repeat: 2', 0.5, { repeat: 2 }, 900, 650],
    ['0.3 s, repeat: 2', 0.3, { repeat: 2 }, 590, 360],
    ['0.5 s, repeat: 3, yoyo', 0.5, { repeat: 3, yoyo: true }, 1490, 520],
    ['0.1 s, repeat: 5, all of it', 0.1, { repeat: 5 }, 10, 5000],
    ['a repeatDelay', 0.4, { repeat: 1, repeatDelay: 0.1 }, 390, 560],
    ['repeatRefresh', 0.4, { repeat: 1, repeatRefresh: true }, 390, 420],
    [
      'repeatRefresh and yoyo',
      0.4,
      { repeat: 2, yoyo: true, repeatRefresh: true },
      390,
      5000,
    ],
  ])('%s: ends once', async (_, duration, vars, before, stall) => {
    const { timeline, log } = repeating(duration, vars);
    const state = watched(timeline);
    const own = vi.fn();
    void timeline.then(own);
    await frames(before / 10, 10);
    expect(state.ended).toBe(false);
    await frames(1, stall);
    expect(state.ended).toBe(true);
    expect(own).toHaveBeenCalledOnce();
    expect(timeline.parent).toBeNull();
    expect(timeline.totalProgress()).toBe(1);
    await frames(10);
    expect(log.filter((call) => call !== 'repeat')).toEqual(['complete']);
    expect(page).toEqual([]);
  });

  test('repeats of one frame each end without a stall', async () => {
    const { timeline, log } = repeating(0.02, { repeat: 1 });
    const state = watched(timeline);
    await frames(6);
    expect(state.ended).toBe(true);
    expect(log.at(-1)).toBe('complete');
    expect(timeline.parent).toBeNull();
  });

  test.each([
    [1, false],
    [1, true],
    [2, true],
    [3, false],
    [3, true],
  ])(
    'reversed, repeat: %s, yoyo: %s: ends at its start',
    async (repeat, yoyo) => {
      for (const repeatRefresh of [false, true]) {
        const { timeline, log } = repeating(0.4, {
          repeat,
          yoyo,
          repeatRefresh,
        });
        timeline.totalProgress(1, true).reverse();
        const state = watched(timeline);
        await frames(5);
        await frames(1, 5000);
        expect(state.ended).toBe(true);
        expect(timeline.totalTime()).toBe(0);
        expect(timeline.parent).toBeNull();
        await frames(5);
        expect(log.filter((call) => call !== 'repeat')).toEqual(['reverse']);
      }
    }
  );

  test('a nested one runs its onComplete, before that of the one around it', async () => {
    const { timeline: nested, log } = repeating(0.4, {
      repeat: 1,
      onComplete: () => log.push('nested'),
    });
    const timeline = gsap
      .timeline({ onComplete: () => log.push('around') })
      .add(nested)
      .to({}, { duration: 0.2 });
    const state = watched(timeline);
    await frames(5);
    await frames(1, 850);
    expect(log).toEqual(['repeat', 'nested']);
    expect(state.ended).toBe(false);
    await frames(20);
    expect(log).toEqual(['repeat', 'nested', 'around']);
    expect(state.ended).toBe(true);

    log.length = 0;
    const again = gsap
      .timeline({ onComplete: () => log.push('around') })
      .add(
        repeating(0.4, { repeat: 1, onComplete: () => log.push('nested') })
          .timeline
      );
    watched(again);
    await frames(5);
    await frames(1, 5000);
    expect(log).toEqual(['nested', 'around']);
  });

  test("a nested one that its timeline takes back to its start isn't ended there", async () => {
    // Side by side, one that no hook returned.
    const both = [false, true].map((handed) => {
      const { timeline: nested, log } = repeating(0.2, { repeat: 1 });
      const timeline = gsap
        .timeline({ repeat: 1, yoyo: true })
        .add(nested)
        .to({}, { duration: 0.2 });
      if (handed) watched(timeline);
      return { log, nested };
    });
    await frames(100, 13);
    expect(both[1]!.log).toEqual(both[0]!.log);
    expect(both[1]!.log).toContain('complete');
    expect(both[1]!.log).toContain('reverse');
  });

  test('what its onComplete throws goes to the page, and it has ended', async () => {
    const onComplete = vi.fn(() => {
      throw new Error('boom');
    });
    const { timeline } = repeating(0.4, { repeat: 1, onComplete });
    const state = watched(timeline);
    await frames(5);
    await frames(1, 1000);
    expect(page).toEqual(['boom']);
    expect(state.ended).toBe(true);
    expect(timeline.parent).toBeNull();
    await frames(5);
    expect(onComplete).toHaveBeenCalledOnce();
  });

  test('one that a callback speeds up ends', async () => {
    const { timeline, log } = repeating(0.4, {
      repeat: 1,
      onRepeat: () => timeline.timeScale(2),
    });
    const state = watched(timeline);
    await frames(5);
    await frames(1, 1000);
    expect(state.ended).toBe(true);
    expect(log).toEqual(['complete']);
    expect(timeline.parent).toBeNull();
  });

  test('one that a callback slows down ends, with none of it left', async () => {
    const { timeline, log } = repeating(0.4, {
      repeat: 1,
      onRepeat: () => timeline.timeScale(0.75),
    });
    const state = watched(timeline);
    await frames(5);
    await frames(1, 1000);
    expect(state.ended).toBe(true);
    expect(log).toEqual(['complete']);
    expect(timeline.parent).toBeNull();
  });

  test('a reversed one that a callback slows down ends, with none of it left', async () => {
    const { timeline, log } = repeating(0.4, {
      repeat: 1,
      onRepeat: () => timeline.timeScale(-0.75),
    });
    timeline.totalProgress(1, true).reverse();
    const state = watched(timeline);
    await frames(5);
    await frames(1, 2000);
    expect(state.ended).toBe(true);
    expect(log).toEqual(['reverse']);
    expect(timeline.parent).toBeNull();
  });

  // The next frame then draws it at its end too, which doesn't move it.
  test.each<[string, boolean, number, (it: gsap.core.Timeline) => void]>([
    ['slows down', false, 950, (it) => it.timeScale(0.75)],
    ['gives more repeats, reversed', true, 1090, (it) => it.repeat(2)],
  ])(
    'one that a callback %s ends in the next frame, with less than that left',
    async (_, back, stall, act) => {
      const { timeline, log } = repeating(0.4, {
        repeat: 1,
        yoyo: back,
        onRepeat: () => act(timeline),
      });
      if (back) timeline.totalProgress(1, true).reverse();
      const state = watched(timeline);
      await frames(5);
      await frames(1, stall);
      expect(state.ended).toBe(false);
      expect(timeline.totalProgress()).toBe(back ? 0 : 1);
      await frames(1);
      expect(state.ended).toBe(true);
      expect(log).toEqual([back ? 'reverse' : 'complete']);
      expect(timeline.parent).toBeNull();
    }
  );

  test('one with less than a frame left that the graphic seeks away and back stays there', async () => {
    const { timeline, log } = repeating(0.4, {
      repeat: 1,
      onRepeat: () => timeline.timeScale(0.75),
    });
    const state = watched(timeline);
    await frames(5);
    await frames(1, 950);
    timeline.totalTime(0.1).totalProgress(1);
    await frames(20);
    expect(timeline.totalProgress()).toBe(1);
    expect(state.ended).toBe(false);
    expect(log).toEqual([]);
  });

  test('its onUpdate runs once more, and no callback in it does', async () => {
    const [update, start, end] = [vi.fn(), vi.fn(), vi.fn()];
    const { timeline } = repeating(0.4, { repeat: 1, onUpdate: update });
    timeline.call(start, [], 0).call(end, [], 0.4);
    watched(timeline);
    await frames(5);
    const drawn = update.mock.calls.length;
    await frames(1, 1000);
    // At the end of the first round, and at the end.
    expect(update.mock.calls.length - drawn).toBe(2);
    expect(start).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledTimes(1);
  });
});

describe('one that a callback changes in the stalled frame', () => {
  type Act = (it: gsap.core.Timeline, finish: () => void) => void;
  /**
   * Its calls and those of another one, made after it, that ends in the same
   * frame. The last of the two to end sets `v`.
   */
  const pair = (hand: boolean, vars: gsap.TimelineVars, act: Act) => {
    const log: string[] = [];
    const x = { v: 0 };
    let done = false;
    const timeline: gsap.core.Timeline = gsap
      .timeline({
        repeat: 1,
        ...vars,
        onRepeat() {
          log.push('repeat');
          if (done) return;
          done = true;
          act(timeline, () =>
            state ? state.finish() : timeline.totalProgress(1)
          );
        },
        onComplete() {
          log.push('end');
          x.v = 1;
        },
      })
      .to({}, { duration: 0.4 });
    const state = hand ? watched(timeline) : undefined;
    gsap
      .timeline({
        onComplete() {
          log.push('other');
          x.v = 2;
        },
      })
      .to({}, { duration: 1 });
    return { timeline, log, x };
  };
  const later: Act = (it) => it.startTime(it.startTime() + 0.2);

  test.each<[string, gsap.TimelineVars, Act]>([
    ['a delay', { repeatDelay: 0.1 }, (it) => it.delay(0.2)],
    ['a later start', { repeatDelay: 0.1 }, later],
    [
      'an earlier start',
      { repeatDelay: 0.1 },
      (it) => it.startTime(it.startTime() - 0.2),
    ],
    ['a seek to its end', { repeatDelay: 0.1 }, (it) => it.totalProgress(1)],
    ['fewer repeats', { repeat: 3 }, (it) => it.repeat(1)],
    [
      'fewer repeats, with repeatRefresh',
      { repeat: 3, repeatRefresh: true },
      (it) => it.repeat(1),
    ],
  ])(
    '%s: it ends in the next frame, after what ends in this one',
    async (_, vars, act) => {
      for (const stall of [1100, 1200, 1400]) {
        const [alone, handed] = [pair(false, vars, act), pair(true, vars, act)];
        await frames(5);
        await frames(1, stall);
        expect(handed.log).toEqual(['repeat', 'other']);
        expect(handed.log).toEqual(alone.log);
        for (let i = 0; i < 100; i++) {
          await frames(1);
          expect(handed.log.slice(1, 2)).toEqual(['other']);
          expect(handed.log.filter((call) => call === 'end')).toEqual(['end']);
          expect(handed.log).toEqual(alone.log);
          expect([alone.x.v, handed.x.v]).toEqual([1, 1]);
        }
        expect(handed.timeline.parent).toBeNull();
      }
    }
  );

  // Core calls it for an action by the callback, and what that action draws
  // comes before the next frame (item 398).
  test('a finish(): it ends as the draw returns, before what ends later in this frame, so that no later frame draws it', async () => {
    const act: Act = (_, finish) => finish();
    for (const stall of [1100, 1200, 1400]) {
      const { timeline, log, x } = pair(true, { repeatDelay: 0.1 }, act);
      await frames(5);
      await frames(1, stall);
      expect(log).toEqual(['repeat', 'end', 'other']);
      expect(timeline.parent).toBeNull();
      await frames(100);
      expect(log).toEqual(['repeat', 'end', 'other']);
      expect(x.v).toBe(2);
    }
  });

  test('a later start without a repeatDelay: GSAP leaves it there, and it ends in this one', async () => {
    const [alone, handed] = [pair(false, {}, later), pair(true, {}, later)];
    await frames(5);
    await frames(1, 1100);
    expect(handed.log).toEqual(['repeat', 'end', 'other']);
    await frames(100);
    expect(alone.log).toEqual(['repeat', 'other']);
    expect(alone.timeline.parent).toBe(gsap.globalTimeline);
    expect(handed.log).toEqual(['repeat', 'end', 'other']);
    expect(handed.timeline.parent).toBeNull();
  });

  test('a nested one ends in this frame when the one around it does', async () => {
    const log: string[] = [];
    const nested: gsap.core.Timeline = gsap
      .timeline({
        repeat: 1,
        repeatDelay: 0.1,
        onRepeat: () => later(nested, () => {}),
        onComplete: () => log.push('nested'),
      })
      .to({}, { duration: 0.4 });
    const state = watched(
      gsap
        .timeline({ onComplete: () => log.push('around') })
        .add(nested)
        .to({}, { duration: 2 })
    );
    await frames(5);
    await frames(1, 5000);
    expect(log).toEqual(['nested', 'around']);
    expect(state.ended).toBe(true);
    await frames(5);
    expect(log).toEqual(['nested', 'around']);
  });
});

describe('what is drawn once more with it', () => {
  /** The calls of the frame that ends it, and those of GSAP's alone. */
  const calls = async (vars: gsap.TimelineVars) => {
    const [alone, handed] = [[] as string[], [] as string[]];
    for (const log of [alone, handed]) {
      const timeline = gsap
        .timeline({ repeat: 1, ...vars })
        .to({ v: 0 }, { v: 1, duration: 0.2, onUpdate: () => log.push('1st') })
        .to({ v: 0 }, { v: 1, duration: 0.2, onUpdate: () => log.push('2nd') })
        .call(() => log.push('call'), [], 0.3);
      if (log === handed) watched(timeline);
    }
    await frames(5);
    alone.length = handed.length = 0;
    await frames(1, 1000);
    expect(handed.slice(0, alone.length)).toEqual(alone);
    return handed.slice(alone.length);
  };

  test('nothing in it, without yoyo and repeatRefresh', async () => {
    expect(await calls({})).toEqual([]);
  });

  test('with yoyo, a tween at its start', async () => {
    expect(await calls({ yoyo: true })).toEqual(['1st']);
  });

  test('with repeatRefresh, its last round, with its values read again', async () => {
    expect(await calls({ repeatRefresh: true })).toEqual([
      '1st',
      '2nd',
      'call',
    ]);
    const x = { v: 0 };
    watched(
      gsap
        .timeline({ repeat: 1, repeatRefresh: true })
        .to(x, { v: '+=10', duration: 0.4 })
    );
    await frames(5);
    await frames(1, 1000);
    // As its two rounds do without a stall.
    expect(x.v).toBe(20);
  });
});

describe('unchanged', () => {
  /** The same timeline twice, on the same clock: one of them handed over. */
  const twice = (
    make: () => { timeline: gsap.core.Timeline; log: string[] }
  ) => {
    const [alone, handed] = [make(), make()];
    void alone.timeline.then(() => alone.log.push('then'));
    const state = watched(handed.timeline);
    void handed.timeline.then(() => handed.log.push('then'));
    const see = ({ timeline, log }: typeof alone) => ({
      log,
      time: timeline.totalTime(),
      paused: timeline.paused(),
      parent: !!timeline.parent,
    });
    return { alone, handed, state, see };
  };

  test.each<[string, () => { timeline: gsap.core.Timeline; log: string[] }]>([
    [
      'paused as it repeats, on its last frame',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          onRepeat: () => made.timeline.pause(),
        });
        return made;
      },
    ],
    [
      'paused by its onUpdate at its end',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          onUpdate() {
            if (made.timeline.totalProgress() === 1) made.timeline.pause();
          },
        });
        return made;
      },
    ],
    [
      'with a pause at its end',
      () => {
        const made = repeating(0.4, { repeat: 1 });
        made.timeline.addPause();
        return made;
      },
    ],
    [
      'given a later start by a callback',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          onRepeat() {
            made.log.push('later');
            if (made.log.length === 1) {
              made.timeline.startTime(made.timeline.startTime() + 5);
            }
          },
        });
        return made;
      },
    ],
    [
      'given a delay by a callback',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          onRepeat: () => made.timeline.delay(5),
        });
        return made;
      },
    ],
    [
      'made longer by a callback',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          onRepeat() {
            if (made.timeline.duration() < 1) {
              made.timeline.to({}, { duration: 5 });
            }
          },
        });
        return made;
      },
    ],
    [
      'given more repeats by a callback',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          onRepeat: () => made.timeline.repeat(20),
        });
        return made;
      },
    ],
    [
      'turned round by a callback',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          onRepeat: () => made.timeline.reverse(),
        });
        return made;
      },
    ],
    [
      'held at timeScale(0) by a callback',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          onRepeat: () => made.timeline.timeScale(0),
        });
        return made;
      },
    ],
    [
      'killed by a callback',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          onRepeat: () => made.timeline.kill(),
        });
        return made;
      },
    ],
    [
      'paused as it repeats, with repeatRefresh',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          repeatRefresh: true,
          onRepeat: () => made.timeline.pause(),
        });
        return made;
      },
    ],
    [
      'killed as it repeats, with repeatRefresh',
      () => {
        const made = repeating(0.4, {
          repeat: 1,
          repeatRefresh: true,
          onRepeat: () => made.timeline.kill(),
        });
        return made;
      },
    ],
    ['repeated for ever', () => repeating(0.4, { repeat: -1 })],
    ['without a repeat', () => repeating(0.4, {})],
    [
      'without a length',
      () => {
        const log: string[] = [];
        const done = () => log.push('complete');
        return {
          log,
          timeline: gsap.timeline({ repeat: 2, onComplete: done }),
        };
      },
    ],
  ])('one %s', async (_, make) => {
    const { alone, handed, state, see } = twice(make);
    await frames(5);
    await frames(1, 1000);
    await frames(5);
    expect(see(handed)).toEqual(see(alone));
    expect(state.ended).toBe(alone.log.includes('then'));
    expect(page).toEqual([]);
  });

  /** Backwards from its end, with what its callback does to it. */
  const backwards = (
    vars: gsap.TimelineVars,
    act: (timeline: gsap.core.Timeline) => void
  ) => {
    const made = repeating(0.4, {
      repeat: 1,
      onRepeat() {
        made.log.push('repeat');
        act(made.timeline);
      },
      ...vars,
    });
    made.timeline.totalProgress(1, true).reverse();
    return made;
  };
  const slowed = () => {
    const made = repeating(0.4, {
      repeat: 1,
      onRepeat() {
        made.log.push('repeat');
        made.timeline.timeScale(0.75);
      },
    });
    return made;
  };

  test.each<
    [string, number, () => { timeline: gsap.core.Timeline; log: string[] }]
  >([
    ['slowed down by a callback, with some of it left', 720, slowed],
    ...[2, 9].map(
      (repeat): [string, number, () => ReturnType<typeof repeating>] => [
        `running backwards, given ${repeat} repeats by a callback`,
        720,
        () => backwards({ yoyo: true }, (it) => it.repeat(repeat)),
      ]
    ),
    [
      'running backwards, turned round by a callback',
      720,
      () => backwards({}, (it) => it.reversed(false)),
    ],
  ])('one %s: plays on, and ends once', async (_, stall, make) => {
    const { alone, handed, state, see } = twice(make);
    /** GSAP leaves one that ends at 0 exactly on its root; not here (item 407). */
    const gsaps = () => {
      const seen = see(alone);
      const atZero = state.ended && alone.timeline.reversed() && !seen.time;
      return atZero ? { ...seen, parent: false } : seen;
    };
    await frames(5);
    await frames(1, stall);
    expect(state.ended).toBe(false);
    for (let i = 0; i < 20; i++) {
      await frames(1);
      expect(see(handed)).toEqual(gsaps());
    }
    await frames(250);
    expect(see(handed)).toEqual(gsaps());
    expect(state.ended).toBe(true);
    expect(handed.log.filter((call) => /comp|rev/.test(call))).toHaveLength(1);
  });

  // One in another timeline keeps its start as it turns round, unlike one on
  // GSAP's root.
  test.each<[string, (timeline: gsap.core.Timeline) => void]>([
    ['reverse()', (it) => it.reverse()],
    ['reversed(true)', (it) => it.reversed(true)],
    ['timeScale(-1)', (it) => it.timeScale(-1)],
  ])(
    'a nested one that a callback turns round with %s runs no onComplete',
    async (_, turn) => {
      for (const from of ['onRepeat', 'onUpdate', 'child'] as const) {
        const [alone, handed] = [false, true].map((hand) => {
          const log: string[] = [];
          let turned = false;
          const once = () => {
            if (turned) return;
            turned = true;
            log.push('turn');
            turn(nested);
          };
          const nested: gsap.core.Timeline = gsap
            .timeline({
              repeat: 1,
              onRepeat() {
                log.push('repeat');
                if (from === 'onRepeat') once();
              },
              onUpdate() {
                const at = nested.totalProgress();
                if (from === 'onUpdate' && at === 1) once();
              },
              onComplete: () => log.push('complete'),
              onReverseComplete: () => log.push('reverse'),
            })
            .to(
              { v: 0 },
              {
                v: 1,
                duration: 0.4,
                onComplete: () => from === 'child' && once(),
              }
            );
          const around = gsap.timeline().add(nested).to({}, { duration: 3 });
          if (hand) watched(around);
          return { log, nested };
        }) as [
          { log: string[]; nested: gsap.core.Timeline },
          { log: string[]; nested: gsap.core.Timeline },
        ];
        await frames(5);
        await frames(1, 1000);
        expect(handed.nested.reversed(), from).toBe(true);
        for (let i = 0; i < 10; i++) {
          expect(handed.log, from).toEqual(alone.log);
          expect(handed.nested.totalTime()).toBe(alone.nested.totalTime());
          await frames(1);
        }
        expect(handed.log, from).not.toContain('complete');
      }
    }
  );

  test('one that the graphic seeks to its end itself', async () => {
    const { alone, handed, see } = twice(() => repeating(0.4, { repeat: 1 }));
    await frames(5);
    for (const { timeline } of [alone, handed]) timeline.totalProgress(1);
    await frames(5);
    expect(see(handed)).toEqual(see(alone));
    expect(handed.log).toEqual(['repeat']);
  });

  test('one restarted by its onComplete plays on, and ends once more', async () => {
    const made = repeating(0.4, {
      repeat: 1,
      onComplete() {
        made.log.push('complete');
        if (made.log.length === 2) made.timeline.restart();
      },
    });
    watched(made.timeline);
    await frames(5);
    await frames(1, 1000);
    expect(made.log).toEqual(['repeat', 'complete']);
    await frames(10);
    expect(made.timeline.totalTime()).toBeCloseTo(0.2, 5);
    await frames(40);
    expect(made.log).toEqual(['repeat', 'complete', 'repeat', 'complete']);
    expect(made.timeline.parent).toBeNull();
  });

  test('every one that GSAP ends itself, but that one skipped back to its start leaves the root, as the next frame would write its start values, and so does one that ends at 0 exactly; every other one ends', async () => {
    /** On the same clock: GSAP alone, handed over, and as short frames end it. */
    const make = (
      at: Record<'repeat' | 'duration' | 'repeatDelay', number> &
        Record<'yoyo' | 'repeatRefresh' | 'back', boolean>
    ) => {
      const { duration, back, ...vars } = at;
      const log: string[] = [];
      const on = (call: string) => () => void log.push(call);
      const [x, y] = [{ v: 0 }, { v: 0 }];
      const timeline = gsap
        .timeline({
          ...vars,
          onStart: on('start'),
          onUpdate: on('update'),
          onRepeat: on('repeat'),
          onComplete: on('end'),
          onReverseComplete: on('end'),
        })
        .call(on('first'), [], 0)
        .to(x, { v: 1, duration, ease: 'none', onComplete: on('x') }, 0)
        .to(y, { v: 5, duration: duration / 2, onComplete: on('y') }, 0)
        .call(on('last'), [], duration);
      if (back) timeline.totalProgress(1, true).reverse();
      return { timeline, log, x, y };
    };
    const counts = { alone: 0, left: 0 };
    const flags = [false, true];
    for (const how of ['stall', 'stalls', 'finish'] as const) {
      for (const back of flags) {
        for (const yoyo of flags) {
          for (const repeatRefresh of flags) {
            for (const repeatDelay of [0, 0.1]) {
              for (const repeat of [0, 1, 2, 3, 5]) {
                for (const duration of [0.1, 0.3, 0.7]) {
                  const at = {
                    back,
                    yoyo,
                    repeatRefresh,
                    repeatDelay,
                    repeat,
                    duration,
                  };
                  const [alone, handed] = [make(at), make(at)];
                  let ended = false;
                  void alone.timeline.then(() => (ended = true));
                  const handle = timelineHandle(handed.timeline);
                  let settled = false;
                  void handle.finished.then(() => (settled = true));
                  await frames(3);
                  if (how === 'stall') await frames(1, 10000);
                  else if (how === 'stalls') await frames(30, 220);
                  else {
                    alone.timeline.totalProgress(back ? 0 : 1);
                    handle.finish();
                    await flush();
                  }
                  const see = ({ timeline, log, x, y }: typeof alone) => ({
                    log,
                    parent: !!timeline.parent,
                    time: timeline.totalTime(),
                    x: x.v,
                    y: y.v,
                  });
                  const name = JSON.stringify({ how, ...at });
                  expect(settled, name).toBe(true);
                  expect(
                    handed.log.filter((call) => call === 'end'),
                    name
                  ).toHaveLength(1);
                  if (ended) {
                    counts.alone++;
                    const gsaps = see(alone);
                    if (how === 'finish' && back) {
                      expect(gsaps.parent, name).toBe(true);
                      gsaps.parent = false;
                    } else if (back && gsaps.parent) {
                      // Its last frame landed on 0 exactly. GSAP leaves it on
                      // its root, and the next frame draws it once more, with
                      // an onUpdate. The adapter takes it off (item 407).
                      expect(gsaps.time, name).toBe(0);
                      expect(gsaps.log.slice(-2), name).toEqual([
                        'end',
                        'update',
                      ]);
                      gsaps.log.pop();
                      gsaps.parent = false;
                    }
                    expect(see(handed), name).toEqual(gsaps);
                  } else {
                    counts.left++;
                    const { x, y, time } = see(handed);
                    expect({ x, y, time }, name).toEqual({
                      x: see(alone).x,
                      y: see(alone).y,
                      time: see(alone).time,
                    });
                  }
                  alone.timeline.kill();
                  handed.timeline.kill();
                }
              }
            }
          }
        }
      }
    }
    // Both kinds are here.
    expect(counts.alone).toBeGreaterThan(300);
    expect(counts.left).toBeGreaterThan(200);
    expect(page).toEqual([]);
  });
});

test('a reversed nested timeline a callback slows down, which GSAP has ended already, ends once', () => {
  // A negative speed in a stalled frame leaves less than a frame on the
  // changed clock, but GSAP ran its end already: drawn again, a sibling's
  // later end would be written over.
  const make = (handed: boolean) => {
    const log: string[] = [];
    let v = 0;
    const timeline = gsap
      .timeline({
        repeat: 1,
        onRepeat() {
          timeline.timeScale(-0.75);
        },
        onReverseComplete() {
          log.push('reverse');
          v = 1;
        },
      })
      .to({}, { duration: 0.4 })
      .totalProgress(1, true)
      .reverse();
    const outer = gsap.timeline().add(timeline, 0).to({}, { duration: 2 });
    if (handed) timelineHandle(outer);
    gsap
      .timeline({
        onComplete() {
          log.push('other');
          v = 2;
        },
      })
      .to({}, { duration: 1 });
    return () => [log.join(','), v];
  };
  const alone = make(false);
  const handed = make(true);
  for (let i = 0; i < 5; i++) tick();
  tick(950);
  expect(handed()).toEqual(['reverse,other', 2]);
  expect(handed()).toEqual(alone());
  for (let i = 0; i < 150; i++) {
    tick();
    expect(handed()).toEqual(alone());
  }
});

describe('finish()', () => {
  test.each([
    [1, false],
    [1, true],
    [3, false],
    [5, true],
  ])(
    'repeat: %s, yoyo: %s: ends it before it returns',
    async (repeat, yoyo) => {
      for (const repeatRefresh of [false, true]) {
        const { timeline, log } = repeating(0.4, {
          repeat,
          yoyo,
          repeatRefresh,
        });
        const state = watched(timeline);
        await frames(5);
        state.finish();
        expect(log.at(-1)).toBe('complete');
        expect(timeline.parent).toBeNull();
        await frames(5);
        expect(state.ended).toBe(true);
        expect(log.filter((call) => call !== 'repeat')).toEqual(['complete']);
      }
    }
  );

  test('a reversed one ends at its start, once', async () => {
    for (const yoyo of [false, true]) {
      const { timeline, log } = repeating(0.4, { repeat: 1, yoyo });
      timeline.totalProgress(1, true).reverse();
      const state = watched(timeline);
      await frames(5);
      state.finish();
      expect(log.filter((call) => call !== 'repeat')).toEqual(['reverse']);
      await frames(5);
      expect(state.ended).toBe(true);
      expect(log.filter((call) => call !== 'repeat')).toEqual(['reverse']);
    }
  });

  test('a reversed one that a callback in it gives more repeats plays on, and ends once', async () => {
    const [alone, handed] = [1, 2].map(() => {
      const made = repeating(0.4, {
        repeat: 1,
        yoyo: true,
        onRepeat() {
          made.log.push('repeat');
          made.timeline.repeat(2);
        },
      });
      made.timeline.totalProgress(1, true).reverse();
      return made;
    }) as [ReturnType<typeof repeating>, ReturnType<typeof repeating>];
    const state = watched(handed.timeline);
    await frames(5);
    alone.timeline.totalProgress(0);
    state.finish();
    await flush();
    expect(state.ended).toBe(false);
    for (let i = 0; i < 100; i++) {
      await frames(1);
      expect(handed.timeline.totalTime()).toBe(alone.timeline.totalTime());
      expect(handed.log).toEqual(alone.log);
    }
    expect(state.ended).toBe(true);
    expect(handed.log.filter((call) => call === 'reverse')).toHaveLength(1);
  });

  test('a nested one runs its onComplete, before that of the one around it', async () => {
    const { timeline: nested, log } = repeating(0.4, {
      repeat: 1,
      onComplete: () => log.push('nested'),
    });
    const timeline = gsap
      .timeline({ onComplete: () => log.push('around') })
      .add(nested);
    const state = watched(timeline);
    await frames(5);
    state.finish();
    expect(log).toEqual(['repeat', 'nested', 'around']);
  });

  test('what its onComplete throws goes to its caller', async () => {
    const { timeline } = repeating(0.4, {
      repeat: 1,
      onComplete() {
        throw new Error('boom');
      },
    });
    const state = watched(timeline);
    await frames(5);
    expect(() => state.finish()).toThrow('boom');
    expect(page).toEqual([]);
    expect(timeline.parent).toBeNull();
  });

  test('a seek by a callback in it is left as it is', async () => {
    const other = repeating(0.4, { repeat: 1 });
    watched(other.timeline);
    const { timeline } = repeating(0.4, {
      repeat: 1,
      onComplete: () => other.timeline.totalProgress(1),
    });
    const state = watched(timeline);
    await frames(5);
    state.finish();
    expect(other.timeline.totalProgress()).toBe(1);
    expect(other.log).toEqual(['repeat']);
  });
});

describe('finish() by a callback of the same timeline', () => {
  /** Handed over, with a finish() where `from` says, in the second round's `at`. */
  const finishing = (
    vars: gsap.TimelineVars,
    from: 'onRepeat' | 'child' | 'start' | 'middle'
  ) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      state.finish();
    };
    const made = repeating(0.4, {
      ...vars,
      onRepeat: () => from === 'onRepeat' && finish(),
    });
    made.timeline.to(
      {},
      { duration: 0.1, onComplete: () => from === 'child' && finish() }
    );
    if (from === 'middle') made.timeline.call(finish, [], 0.2);
    if (from === 'start') {
      made.timeline.call(
        () => made.timeline.totalTime() >= 0.5 && finish(),
        [],
        0
      );
    }
    const state = watched(made.timeline);
    return { ...made, state };
  };

  test.each(['onRepeat', 'child', 'start', 'middle'] as const)(
    '%s: it stays at its end, and ends once',
    async (from) => {
      for (const repeat of [1, 2, 3]) {
        for (const yoyo of [false, true]) {
          for (const repeatRefresh of [false, true]) {
            for (const stall of [20, 520]) {
              const vars = { repeat, yoyo, repeatRefresh };
              const name = JSON.stringify({ ...vars, stall });
              const { timeline, log, x, state } = finishing(vars, from);
              await frames(20);
              await frames(1, stall);
              await frames(40);
              expect(state.ended, name).toBe(true);
              expect(x.v, name).toBe(yoyo && repeat % 2 ? 0 : 1);
              expect(timeline.totalProgress(), name).toBe(1);
              expect(log, name).toEqual(['complete']);
              timeline.kill();
            }
          }
        }
      }
      expect(page).toEqual([]);
    }
  );

  test('a reversed one ends at its start, once', async () => {
    for (const repeatRefresh of [false, true]) {
      let done = false;
      const { timeline, log, x } = repeating(0.4, { repeat: 1, repeatRefresh });
      timeline.call(
        () => {
          if (done) return;
          done = true;
          state.finish();
        },
        [],
        repeatRefresh ? 0 : 0.2
      );
      timeline.totalProgress(1, true).reverse();
      const state = watched(timeline);
      await frames(40);
      expect(state.ended).toBe(true);
      expect(timeline.totalTime()).toBe(0);
      if (!repeatRefresh) expect(x.v).toBe(0);
      expect(log).toEqual(repeatRefresh ? ['reverse'] : ['repeat', 'reverse']);
    }
  });

  /** One whose callback, in the first round, does `act`. */
  const acting = (act: (it: ReturnType<typeof watched>) => void) => {
    const made = repeating(0.4, { repeat: 1 });
    let done = false;
    made.timeline.call(
      () => {
        if (done) return;
        done = true;
        act(state);
      },
      [],
      0.2
    );
    const state = watched(made.timeline);
    return { ...made, state };
  };

  // GSAP gives it a new start then, rounded up or down.
  test('in a frame that takes it past its end: ends in that frame', async () => {
    for (const back of [false, true]) {
      for (let stall = 1100; stall < 1200; stall += 7) {
        const { timeline, log } = repeating(0.4, {
          repeat: 1,
          onRepeat: () => state.finish(),
        });
        timeline.timeScale(0.7);
        if (back) timeline.totalProgress(1, true).reverse();
        const state = watched(timeline);
        await frames(5);
        await frames(1, stall);
        expect(state.ended).toBe(true);
        expect(log).toEqual([back ? 'reverse' : 'complete']);
      }
    }
  });

  test('outside a draw, one that a callback then starts sooner ends at once', async () => {
    const { timeline, log } = repeating(0.4, {
      repeat: 1,
      repeatDelay: 0.1,
      onRepeat: () => timeline.startTime(timeline.startTime() - 0.2),
    });
    const state = watched(timeline);
    await frames(5);
    state.finish();
    await flush();
    expect(state.ended).toBe(true);
    expect(log).toEqual(['complete']);
    expect(timeline.parent).toBeNull();
  });

  // The next frame would draw it over what came after the seek (item 398).
  test('in a seek of the graphic: it ends as that returns, so that no later frame draws it', async () => {
    const { timeline, log, x, state } = acting((it) => it.finish());
    await frames(3);
    timeline.totalTime(0.3);
    expect(timeline.totalProgress()).toBe(1);
    expect(log).toEqual(['repeat', 'complete']);
    expect(timeline.parent).toBeNull();
    await flush();
    expect(state.ended).toBe(true);
    expect(x.v).toBe(1);
    await frames(20);
    expect(log).toEqual(['repeat', 'complete']);
  });

  test('a seek of its own to its end ends it too in a frame, not in a seek', async () => {
    const seek = () => {
      const made = acting(() => void made.timeline.totalProgress(1));
      return made;
    };
    const inFrame = seek();
    await frames(20);
    expect(inFrame.state.ended).toBe(true);
    expect(inFrame.log).toEqual(['repeat', 'complete']);

    const inSeek = seek();
    await frames(3);
    inSeek.timeline.totalTime(0.3);
    await frames(20);
    expect(inSeek.timeline.totalProgress()).toBe(1);
    expect(inSeek.state.ended).toBe(false);
    expect(inSeek.log).toEqual(['repeat']);
  });
});

describe('a graphic', () => {
  const made = async (hooks: Partial<GsapHooks<any, any>>) => {
    const graphic = element(
      () => ({ render() {}, ...hooks }) as GsapHooks<any, any>,
      { supportsNonRealTime: false }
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
  /** Frames, with time for the controller between them. */
  const run = async (count: number, ms = 20) => {
    for (let i = 0; i < count; i++) {
      tick(ms);
      await settle();
    }
  };
  const twoRounds = (log: string[], name: string) =>
    gsap
      .timeline({ repeat: 1, onComplete: () => void log.push(name) })
      .to({ v: 0 }, { v: 1, duration: 0.4 });

  test('its play, its update and its takeout answer after a stall', async () => {
    const log: string[] = [];
    const graphic = await made({
      take: () => twoRounds(log, 'take'),
      whileOnAir: () => {
        log.push('loop');
        return gsap.timeline({ repeat: -1 }).to({}, { duration: 1 });
      },
      update: () => ({
        out: () => twoRounds(log, 'out'),
        in: () => twoRounds(log, 'in'),
      }),
      takeout: () => twoRounds(log, 'takeout'),
      reset: () => void log.push('reset'),
    });
    await settle();
    log.length = 0;

    const play = answer(graphic.playAction({}));
    await run(5);
    expect(play.code).toBe('pending');
    await run(1, 1000);
    expect(play.code).toBe(200);
    expect(log).toContain('take');
    expect(log).toContain('loop');

    const update = answer(graphic.updateAction({ data: { text: 'B' } }));
    await run(5);
    await run(1, 1000);
    expect(log).toContain('out');
    await run(5);
    await run(1, 1000);
    expect(log).toContain('in');
    expect(update.code).toBe(200);

    const stop = answer(graphic.stopAction({}));
    await run(5);
    expect(stop.code).toBe('pending');
    expect(log).not.toContain('reset');
    await run(1, 1000);
    expect(stop.code).toBe(200);
    expect(log.slice(-2)).toEqual(['takeout', 'reset']);
    for (const name of ['take', 'out', 'in', 'takeout']) {
      expect(log.filter((call) => call === name)).toHaveLength(1);
    }
    await run(3);
    expect(gsap.globalTimeline.getChildren(false)).toEqual([]);
    expect(page).toEqual([]);
  });

  test('a skipped play runs the onComplete, and a skipped stop does so before its reset', async () => {
    const log: string[] = [];
    const graphic = await made({
      take: () => twoRounds(log, 'take'),
      takeout: () => twoRounds(log, 'takeout'),
      reset: () => void log.push('reset'),
    });
    await settle();
    log.length = 0;
    const play = answer(graphic.playAction({ skipAnimation: true }));
    await settle();
    expect(play.code).toBe(200);
    expect(log).toEqual(['take']);
    const stop = answer(graphic.stopAction({ skipAnimation: true }));
    await settle();
    expect(stop.code).toBe(200);
    expect(log).toEqual(['take', 'takeout', 'reset']);
    await run(5);
    expect(log).toHaveLength(3);
    expect(gsap.globalTimeline.getChildren(false)).toEqual([]);
  });

  // Core calls finish() on the take, as GSAP is at its repeat.
  test.each<[gsap.TimelineVars, number]>([
    [{ repeat: 1 }, 1],
    [{ repeat: 2, yoyo: true }, 1],
    [{ repeat: 1, yoyo: true }, 0],
  ])(
    'an update by a callback in its take, with %o: the take stays at its end',
    async (vars, end) => {
      for (const skipAnimation of [false, true]) {
        const x = { v: 0 };
        const log: string[] = [];
        let update: ReturnType<typeof answer> | undefined;
        const graphic = await made({
          take: () =>
            gsap
              .timeline({ ...vars, onComplete: () => void log.push('take') })
              .to(x, {
                v: 1,
                duration: 0.3,
                ease: 'none',
                onComplete() {
                  update ??= answer(
                    graphic.updateAction({ data: { a: 1 }, skipAnimation })
                  );
                },
              }),
        });
        const play = answer(graphic.playAction({}));
        await run(40, 23);
        expect(update?.code).toBe(200);
        expect(play.code).toBe(200);
        expect(x.v).toBe(end);
        expect(log).toEqual(['take']);
        expect(gsap.globalTimeline.getChildren(false)).toEqual([]);
      }
      expect(page).toEqual([]);
    }
  );

  test('a stop during its first round ends the take before the takeout is built', async () => {
    const log: string[] = [];
    const graphic = await made({
      take: () => twoRounds(log, 'take'),
      takeout: () => {
        log.push('built');
        return gsap.timeline();
      },
    });
    const play = answer(graphic.playAction({}));
    await run(5);
    const stop = answer(graphic.stopAction({}));
    await run(3);
    expect([play.code, stop.code]).toEqual([200, 200]);
    expect(log).toEqual(['take', 'built']);
  });
});
