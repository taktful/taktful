import { gsap } from 'gsap';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { timelineParts, type GsapRestState } from '../src/gsap.ts';
import { failing, load, scored, withoutRepair, works } from './failed-load.ts';

withoutRepair();

/**
 * Export with GSAP's ticker asleep, as GSAP leaves it when nothing runs. The
 * first animation made wakes it, which can run a new frame, in which GSAP puts
 * off every tween's first draw if it doesn't render its root (see
 * drawAtOnce()). A frame can also run while export draws, when a listener of the
 * host's or the graphic puts the ticker to sleep or calls tick() (see
 * guarded()).
 */

/** GSAP's clock, moved on by hand: its own frames never come. */
const { idle, tick, clock } = vi.hoisted(() => {
  let now = Date.now();
  /** `step`: how far it also moves each time it is read. */
  const clock = { step: 0 };
  Date.now = () => (now += clock.step);
  vi.stubGlobal('requestAnimationFrame', () => 0);
  /** Time passes, and no frame. */
  const idle = (ms = 16) => void (now += ms);
  const tick = () => {
    idle();
    gsap.ticker.tick();
  };
  return { idle, tick, clock };
});
const frames = (count = 15) => {
  const thrown: unknown[] = [];
  for (let i = 0; i < count; i++) {
    try {
      tick();
    } catch (error) {
      thrown.push(error);
    }
  }
  return thrown;
};
const thrownBy = (run: () => void) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};
const reverting = () =>
  !!(gsap.core as unknown as { reverting(): unknown }).reverting();
const listeners = () =>
  (gsap.ticker as unknown as { _listeners: unknown[] })._listeners.length;
const root = gsap.globalTimeline;

/** Frames until GSAP puts its ticker to sleep itself. */
const autoSleep = () => {
  const sleep = vi.spyOn(gsap.ticker, 'sleep');
  for (let i = 0; i < 300 && sleep.mock.calls.length === 0; i++) tick();
  expect(sleep).toHaveBeenCalledTimes(1);
  sleep.mockRestore();
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  expect(reverting()).toBe(false);
});

const cases = [
  ['a tween', 0, 'first'],
  ['one that moves a timeline whose setter throws too', 1, 'moved'],
] as const;

describe.each(cases)('a first draw put off: %s', (_name, index, message) => {
  /**
   * Runs `before`, loads with the failing rest state a while later, and runs
   * `after`, then frames: neither writes anything or throws. `first`: what the
   * rest state writes before what fails.
   */
  const fails = async (
    before: () => unknown,
    after: () => void,
    first: () => GsapRestState = () => []
  ) => {
    // Made first: making an animation wakes GSAP.
    const { timelines, targets } = failing();
    await before();
    const { frame } = gsap.ticker;
    const listening = listeners();
    idle();
    const answer = await load(() => [
      ...first(),
      [timelines[index], { progress: 0.5, paused: true }],
    ]);
    expect(answer).toEqual({ statusCode: 500, statusMessage: message });
    expect(reverting()).toBe(false);
    expect(listeners()).toBe(listening);
    const ran = gsap.ticker.frame - frame;
    for (const target of targets) target.writes = 0;
    expect(thrownBy(after)).toBeUndefined();
    expect(frames()).toEqual([]);
    expect(targets.map(({ writes }) => writes)).toEqual([0, 0, 0, 0]);
    await works(targets, frames);
    return ran;
  };

  // resume() renders the root.
  test('GSAP went to sleep while the host had its root paused', async () => {
    root.pause();
    expect(await fails(autoSleep, () => root.resume())).toBe(1);
  });

  test('it went to sleep in a frame that export has drawn in', async () => {
    root.pause();
    const before = async () => {
      frames(1);
      const answer = await load(() => [[{ v: 0 }, { v: 1 }]]);
      expect(answer?.statusCode).toBe(200);
      gsap.ticker.sleep();
    };
    expect(await fails(before, () => root.resume())).toBe(1);
  });

  describe('a host that runs GSAP on a clock of its own', () => {
    const own = () => gsap.ticker.remove(gsap.updateRoot);
    const back = () => {
      gsap.ticker.add(gsap.updateRoot);
      gsap.updateRoot(gsap.ticker.time);
    };
    afterEach(() => void gsap.ticker.add(gsap.updateRoot));

    test('asleep', async () => {
      const before = () => {
        own();
        gsap.ticker.sleep();
      };
      expect(await fails(before, back)).toBe(1);
    });

    // updateRoot() looks every 120 frames whether to put the ticker to sleep.
    test('awake, and due to be put to sleep', async () => {
      const before = () => {
        own();
        frames(130);
      };
      expect(await fails(before, back)).toBe(0);
    });
  });

  // In each, GSAP renders its root in none of the frames that run.
  describe.each([
    [
      'a clock of its own',
      () => gsap.ticker.remove(gsap.updateRoot),
      () => {
        gsap.ticker.add(gsap.updateRoot);
        gsap.updateRoot(gsap.ticker.time);
      },
    ],
    ['its root paused', () => root.pause(), () => root.resume()],
  ])('a frame runs while export draws, on a host with %s', (_host, off, on) => {
    afterEach(() => {
      clock.step = 0;
      gsap.ticker.add(gsap.updateRoot);
      root.resume();
    });

    /**
     * With a listener of the host's, on a GSAP that is asleep. rest() takes
     * 5 ms.
     */
    const listening = (listener: () => void, step = 0) =>
      fails(
        () => {
          off();
          gsap.ticker.add(listener);
          gsap.ticker.sleep();
          clock.step = step;
        },
        () => {
          clock.step = 0;
          gsap.ticker.remove(listener);
          on();
        },
        () => {
          idle(5);
          return [];
        }
      );

    test.each([2, Infinity])(
      "a listener that puts GSAP's ticker to sleep, up to %s times",
      async (times) => {
        let calls = 0;
        const listener = () => {
          if (++calls > times) return;
          gsap.ticker.sleep();
          idle(3);
        };
        expect(await listening(listener)).toBeGreaterThan(1);
      }
    );

    // It takes no time: the clock moves on between the frames.
    test('ticker.sleep() as the listener', async () => {
      expect(await listening(gsap.ticker.sleep, 1)).toBeGreaterThan(1);
    });

    // No listener of the host's, and GSAP awake.
    test.each([
      ['ticker.tick()', () => gsap.ticker.tick()],
      ['ticker.sleep()', () => gsap.ticker.sleep()],
    ])('a setter that calls %s', async (_call, call) => {
      const target = {
        set score(_: number) {
          call();
          idle();
        },
      };
      const before = () => {
        off();
        frames(3);
      };
      expect(
        await fails(before, on, () => [[target, { score: 1 }]])
      ).toBeGreaterThan(0);
    });
  });
});

test('a load that draws nothing wakes GSAP, which goes to sleep again', async () => {
  const model = { v: 0 };
  const tween = gsap.to(model, { v: 1, duration: 0.1, paused: true });
  autoSleep();
  idle();
  expect((await load(() => []))?.statusCode).toBe(200);
  autoSleep();
  expect(model.v).toBe(0);
  tween.kill();
});

test('a load runs no frame of a GSAP that is awake', async () => {
  gsap.ticker.wake();
  frames(1);
  const { frame } = gsap.ticker;
  idle();
  expect((await load(() => [[{ v: 0 }, { v: 1 }]]))?.statusCode).toBe(200);
  expect(gsap.ticker.frame).toBe(frame);
});

describe("the host's listeners run as often, and in the same order, with an export", () => {
  /** What runs in four frames, with `work` called from the listener `where`. */
  const ran = (where: string, work: () => void) => {
    const log: string[] = [];
    const at = (name: string) => {
      log.push(name);
      if (where === name) work();
    };
    const { ticker } = gsap;
    const count = listeners();
    const { frame } = ticker;
    const [first, one, two] = ['first', 'one', 'two'].map(
      (name) => () => at(name)
    ) as [() => void, () => void, () => void];
    const leaving = () => {
      at('before it is removed');
      ticker.remove(leaving);
      at('after it is removed');
    };
    ticker.add(one);
    ticker.add(leaving);
    ticker.add(() => at('once'), true);
    ticker.add(two);
    ticker.add(first, false, true);
    const call = gsap.delayedCall(0.02, () => at('a render of the root'));
    for (let i = 0; i < 4; i++) {
      tick();
      at('between frames');
    }
    for (const listener of [first, one, two]) ticker.remove(listener);
    call.kill();
    expect(listeners()).toBe(count);
    return { log, frames: ticker.frame - frame };
  };
  const exports = () => {
    for (let i = 0; i < 2; i++) {
      const model = { v: 0 };
      timelineParts.around!(() => {
        const part = timelineParts.build(
          gsap.timeline({ paused: true }).from(model, { v: 10, duration: 0.2 })
        );
        timelineParts.place(part, 50);
        timelineParts.revert(part);
      });
      expect(model.v).toBe(0);
    }
  };

  test.each([
    'first',
    'one',
    'before it is removed',
    'after it is removed',
    'once',
    'two',
    'a render of the root',
    'between frames',
  ])('called from: %s', (where) => {
    gsap.ticker.wake();
    frames(1);
    const without = ran(where, () => {});
    expect(without.log).toContain(where);
    expect(ran(where, exports)).toEqual(without);
  });

  test('in the frames that waking GSAP runs', async () => {
    const seen: string[] = [];
    const { ticker } = gsap;
    const one = () => void seen.push('one');
    const first = () => void seen.push('first');
    const sleeps = () => {
      seen.push('sleeps');
      ticker.sleep();
      idle(3);
    };
    root.pause();
    ticker.add(one);
    ticker.add(sleeps);
    ticker.add(() => void seen.push('once'), true);
    ticker.add(first, false, true);
    seen.length = 0;
    ticker.sleep();
    idle();
    const { frame } = ticker;
    const count = listeners();
    const answer = await load(() => [[{ v: 0 }, { v: 1 }]]);
    const ran = ticker.frame - frame;
    for (const listener of [one, first, sleeps]) ticker.remove(listener);
    root.resume();
    expect(answer?.statusCode).toBe(200);
    expect(ran).toBeGreaterThan(2);
    const each = ['first', 'one', 'sleeps'];
    expect(seen).toEqual([
      ...each,
      'once',
      ...Array.from({ length: ran - 1 }, () => each).flat(),
    ]);
    // Without the one that runs once, and the three above.
    expect(listeners()).toBe(count - 4);
  });
});

// A pass is guarded, and so is each step of a revert in it.
test('a frame runs in a pass after a revert in it: a take that fails leaves no first draw', () => {
  const [alone, first] = [scored('alone'), scored('first')];
  const count = listeners();
  root.pause();
  gsap.ticker.wake();
  frames(1);
  const thrown = thrownBy(() =>
    timelineParts.around!(() => {
      const other = timelineParts.build(gsap.timeline().to({ v: 0 }, { v: 1 }));
      const part = timelineParts.build(
        gsap
          .timeline({ paused: true })
          .to(alone, { score: 10, duration: 0.2 })
          .from(first, { score: 10, duration: 0.2, lazy: false }, 0)
      );
      timelineParts.revert(other);
      tick();
      timelineParts.place(part, 100);
    })
  );
  expect(thrown).toEqual(new Error('first'));
  expect(listeners()).toBe(count);
  for (const target of [alone, first]) target.writes = 0;
  root.resume();
  expect(frames()).toEqual([]);
  expect([alone.writes, first.writes]).toEqual([0, 0]);
});

test("a first draw of the host's stays put off in a frame that runs while export draws", async () => {
  const model = { v: 0 };
  root.pause();
  gsap.ticker.wake();
  frames(1);
  const tween = gsap.from(model, { v: 5, duration: 10 });
  expect(model.v).toBe(0);
  const target = {
    set v(_: number) {
      idle();
      gsap.ticker.tick();
    },
  };
  const other = { v: 0 };
  const answer = await load(() => [
    [target, { v: 1 }],
    [other, { v: 1 }],
  ]);
  expect(answer?.statusCode).toBe(200);
  expect(other.v).toBe(1);
  expect(model.v).toBe(0);
  root.resume();
  expect(frames(1)).toEqual([]);
  expect(model.v).toBeGreaterThan(0);
  tween.kill();
});

describe("waking GSAP runs a frame of the host's that throws", () => {
  test('at load: GSAP works after', async () => {
    const target = scored('host');
    // Drawn past its start, it reverts that, in GSAP's reverting state.
    const from = { score: 10, duration: 0.1, lazy: false };
    const tween = gsap.from(target, from);
    expect(target.score).toBe(10);
    gsap.ticker.sleep();
    idle();
    const answer = await load(() => []);
    expect(answer).toEqual({ statusCode: 500, statusMessage: 'host' });
    expect(reverting()).toBe(false);
    tween.kill();
    await works([target], frames);
    autoSleep();
  });

  // Adding each of the two listeners that wake GSAP runs a frame, and both are
  // off again when guarded() adds the one it keeps while it draws. The frame
  // that runs then throws, and that listener is taken off too.
  test.each([
    [
      'a clock of its own',
      () => gsap.ticker.remove(gsap.updateRoot),
      () => gsap.ticker.add(gsap.updateRoot),
    ],
    ['its root paused', () => root.pause(), () => root.resume()],
  ])(
    "as export adds the listener it keeps while it draws, on a host with %s: it isn't left on the ticker",
    async (_host, off, on) => {
      const { ticker } = gsap;
      const list = () => [
        ...(ticker as unknown as { _listeners: unknown[] })._listeners,
      ];
      const model = { v: 0 };
      let armed = false;
      let calls = 0;
      let listening = 0;
      const host = () => {
        if (!armed) return;
        listening = listeners();
        if (++calls === 3) throw new Error('host');
        ticker.sleep();
        idle();
      };
      off();
      try {
        const before = list();
        // Added while awake, so that adding it runs no frame.
        ticker.wake();
        ticker.add(host);
        ticker.sleep();
        idle();
        armed = true;
        const answer = await load(() => [[model, { v: 1 }]]);
        armed = false;
        ticker.remove(host);
        expect(answer).toEqual({ statusCode: 500, statusMessage: 'host' });
        expect(calls).toBe(3);
        // The host's and that one.
        expect(listening).toBe(before.length + 2);
        expect(list()).toEqual(before);
        expect(reverting()).toBe(false);
        expect(model.v).toBe(0);
      } finally {
        ticker.remove(host);
        on();
      }
      await works([], frames);
    }
  );

  test('in a revert: every step of it is still taken', () => {
    const model = { v: 0 };
    const inner = gsap.timeline({ paused: true }).to(model, { v: 1 });
    const part = timelineParts.build(
      gsap.timeline().to(inner, { progress: 1, duration: 0.1, ease: 'none' })
    );
    timelineParts.toEnd(part);
    expect(model.v).toBe(1);
    const listener = () => {
      throw new Error('host');
    };
    gsap.ticker.add(listener);
    gsap.ticker.sleep();
    idle();
    const thrown = thrownBy(() => timelineParts.revert(part));
    gsap.ticker.remove(listener);
    expect(thrown).toEqual(new Error('host'));
    expect(model.v).toBe(0);
    expect(inner.parent).toBeNull();
    expect(frames()).toEqual([]);
  });
});
