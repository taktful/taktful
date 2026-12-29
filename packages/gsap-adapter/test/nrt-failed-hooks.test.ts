import { gsap } from 'gsap';
import { UnsupportedError, type OgrafGraphic } from '@taktful/core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { gsapAnimator, timelineParts, type GsapHooks } from '../src/gsap.ts';
import {
  element,
  failing,
  loadExport,
  scored,
  withoutRepair,
  works,
} from './failed-load.ts';

withoutRepair();

/**
 * Export, when a hook the controller itself calls draws with GSAP and throws:
 * nothing of it is left on the page's GSAP (see guardHook()). The hooks of an
 * action are in nrt-failed-revert.test.ts, the adapter's own rest state in
 * nrt-failed-load-*.test.ts.
 */

/** GSAP's clock, moved on by hand: its own frames never come. */
const { idle, tick } = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  /** Time passes, and no frame. */
  const idle = (ms = 16) => void (now += ms);
  const tick = () => {
    idle();
    gsap.ticker.tick();
  };
  return { idle, tick };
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
const { ticker, globalTimeline: root } = gsap;
const reverting = () =>
  !!(gsap.core as unknown as { reverting(): unknown }).reverting();
const listeners = () =>
  (ticker as unknown as { _listeners: unknown[] })._listeners.length;
/** Asleep, and the next wake runs a frame. */
const sleep = () => {
  ticker.sleep();
  idle();
};
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

/** What a call answers: 200, or its error, and `rejects` for one it throws. */
const answer = async (call: () => Promise<unknown>) => {
  try {
    const { statusCode = 200, statusMessage } = ((await call()) ?? {}) as {
      statusCode?: number;
      statusMessage?: string;
    };
    return statusCode === 200 ? 200 : `${statusCode} ${statusMessage}`;
  } catch (error) {
    return `rejects ${(error as Error).message}`;
  }
};
const update = (text: string, timestamp: number) => ({
  timestamp,
  action: { type: 'updateAction' as const, params: { data: { text } } },
});
const play = (timestamp: number) => ({
  timestamp,
  action: { type: 'playAction' as const, params: {} },
});
const schedule = [play(0), update('B', 1000)];
const hooks = (some: GsapHooks<any, any> = {}): GsapHooks<any, any> => ({
  render() {},
  takeout: () => gsap.timeline(),
  ...some,
});
const at = (graphic: OgrafGraphic<any>, timestamp: number) => () =>
  graphic.goToTime!({ timestamp });
const plan = (graphic: OgrafGraphic<any>) => () =>
  graphic.setActionsSchedule!({ schedule } as never);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  expect(reverting()).toBe(false);
  expect(gsap.context()).toBeFalsy();
});

/**
 * Whether render() is called to check a schedule's data: by the name of the
 * controller's method that does, as nothing it is given tells.
 */
const checking = () => {
  const errors = Error as { stackTraceLimit?: number };
  const limit = errors.stackTraceLimit;
  errors.stackTraceLimit = 50;
  try {
    return new Error().stack!.includes('#prepareFor');
  } finally {
    errors.stackTraceLimit = limit;
  }
};

interface Site {
  /** The hooks, one of which runs `act`. */
  setup(act: () => unknown): GsapHooks<any, any>;
  /** The call that runs it, after a load that doesn't; without it, load(). */
  call?(graphic: OgrafGraphic<any>): () => Promise<unknown>;
  /** What the call answers for an error. */
  failed?: (message: string) => unknown;
  /** The hook may be async. */
  async?: true;
}
const sites: Record<string, Site> = {
  'setup()': {
    setup(act) {
      act();
      return hooks();
    },
  },
  'build()': {
    setup: (build) => hooks({ build: build as never }),
    async: true,
  },
  'prepare() at load': {
    setup: (prepare) => hooks({ prepare }),
    async: true,
  },
  'render() at load': {
    setup: (act) => hooks({ render: () => void act() }),
  },
  'its own reset()': {
    setup: (act) => hooks({ reset: () => void act() }),
  },
  'prepare() of a schedule': {
    setup: (prepare) => hooks({ prepare }),
    call: plan,
    failed: (message) => `rejects ${message}`,
    async: true,
  },
  // In the first seek after it, once a pass has shown where the data is.
  "a schedule's check of render()": {
    setup: (act) =>
      hooks({
        take: () => gsap.timeline(),
        render: () => void (checking() && act()),
      }),
    call: (graphic) => async () => {
      await plan(graphic)();
      return at(graphic, 0)();
    },
  },
  'its own seek()': {
    setup: (seek) => hooks({ seek: seek as never }),
    call: (graphic) => at(graphic, 500),
    async: true,
  },
  'teardown()': {
    setup: (teardown) => hooks({ teardown: teardown as never }),
    call: (graphic) => () => graphic.dispose({}),
    async: true,
  },
};

/**
 * The page's GSAP before the call, and how it is put back. `undrawn`: GSAP
 * doesn't draw its root in the page's frames, nor what waits for a first draw.
 */
const pages: Record<
  string,
  { before(): void; after?(): void; undrawn?: true }
> = {
  awake: {
    before() {
      ticker.wake();
      frames(2);
      idle();
    },
  },
  'with its ticker asleep': { before: sleep },
  'with its root paused, asleep': {
    before() {
      root.pause();
      sleep();
    },
    after: () => root.resume(),
    undrawn: true,
  },
  // GSAP renders its root itself nowhere, and empties its queue in no frame.
  'with a clock of its own, asleep': {
    before() {
      ticker.remove(gsap.updateRoot);
      sleep();
    },
    after: () => ticker.add(gsap.updateRoot),
    undrawn: true,
  },
};

describe.each(Object.entries(pages))(
  'a page %s',
  (_page, { before, after, undrawn }) => {
    describe.each(Object.entries(sites))('%s', (_name, site) => {
      const { setup, call, failed = (m: string) => `500 ${m}` } = site;
      test.each(
        [false, true]
          .flatMap((late) =>
            [false, true].flatMap((context) =>
              [false, true].map((caught) => ({ late, context, caught }))
            )
          )
          .filter(({ late }) => !late || site.async)
      )(
        'throws after an await: $late, in a context: $context, caught by the hook: $caught',
        async ({ late, context, caught }) => {
          // Made first: making an animation wakes GSAP.
          const { timelines, targets } = failing();
          const draw = () => void timelines[0].progress(0.5);
          const run = vi.fn(() => {
            try {
              if (context) gsap.context(draw);
              else draw();
            } catch (error) {
              if (!caught) throw error;
            }
          });
          let on = !call;
          const graphic = element(() =>
            setup(() => {
              if (!on) return undefined;
              if (!late) return run();
              // A frame of the page's while it waits, as a render host has.
              return pause().then(tick).then(run);
            })
          );
          if (call) expect(await answer(() => loadExport(graphic))).toBe(200);
          before();
          const listening = listeners();
          on = true;
          expect(
            await answer(call ? call(graphic) : () => loadExport(graphic))
          ).toBe(caught ? 200 : failed('first'));
          on = false;
          expect(run).toHaveBeenCalled();
          expect(reverting()).toBe(false);
          expect(gsap.context()).toBeFalsy();
          expect(listeners()).toBe(listening);
          const written = targets.map(({ writes }) => writes);
          after?.();
          expect(frames()).toEqual([]);
          // GSAP can't be made to forget a first draw put off after an await, in
          // a frame it hasn't drawn its root in: see the tests of that below.
          if (!late || !undrawn) {
            expect(targets.map(({ writes }) => writes)).toEqual(written);
          }
          await works(targets, frames);
        }
      );
    });
  }
);

describe("after an await, in a frame GSAP hasn't drawn its root in", () => {
  /** A build() that waits out a frame with the root paused, and throws. */
  const after = async (index: 0 | 1) => {
    const { timelines, targets } = failing();
    ticker.wake();
    frames(2);
    root.pause();
    const graphic = element(() =>
      hooks({
        async build() {
          await pause();
          tick();
          timelines[index].progress(0.5);
        },
      })
    );
    const answered = await answer(() => loadExport(graphic));
    expect([reverting(), !!gsap.context()]).toEqual([false, false]);
    for (const target of targets) target.writes = 0;
    return { answered, targets };
  };

  test('a first draw the hook put off is written by a later frame', async () => {
    const { answered, targets } = await after(0);
    expect(answered).toBe('500 first');
    root.resume();
    expect(frames()).toEqual([]);
    expect(targets.some(({ writes }) => writes > 0)).toBe(true);
    await works(targets, frames);
  });

  test('and one that throws, without the repair of revert(), leaves GSAP broken until the next load', async () => {
    const { answered, targets } = await after(1);
    expect(answered).toBe('500 second');
    expect(() => {
      root.resume();
      const [error] = frames();
      if (error) throw error;
    }).toThrow('moved');
    expect(reverting()).toBe(true);
    for (const target of targets) target.armed = false;
    expect(await answer(() => loadExport(element(() => hooks())))).toBe(200);
    expect(reverting()).toBe(false);
    await works(targets, frames);
  });
});

test.each(['reset()', 'rest()'])(
  "a load's %s is written after a render() that caught an error in a context",
  async (kind) => {
    const { timelines, targets } = failing();
    const box = document.body.appendChild(document.createElement('div'));
    const graphic = element(() =>
      hooks({
        render() {
          box.style.opacity = '0.9';
          try {
            gsap.context(() => timelines[0].progress(0.5));
          } catch {
            // Its own.
          }
        },
        ...(kind === 'reset()'
          ? { reset: () => void gsap.set(box, { opacity: 0.2 }) }
          : { rest: () => [[box, { opacity: 0.2 }]] }),
      })
    );
    expect(await answer(() => loadExport(graphic))).toBe(200);
    expect(box.style.opacity).toBe('0.2');
    await works(targets, frames);
  }
);

test('what a hook returns comes back: a promise as it is, a thenable once', async () => {
  const guard = gsapAnimator({
    renderType: 'non-realtime',
  } as never).guardHook!;
  const made = {};
  expect(guard(() => made)).toBe(made);
  const promise = Promise.resolve(made);
  expect(guard(() => promise)).toBe(promise);
  const then = vi.fn((done: (value: unknown) => void) => done(made));
  const returned = guard(() => ({ then }));
  expect(await returned).toBe(made);
  expect(await returned).toBe(made);
  expect(then).toHaveBeenCalledOnce();
});

describe('a hook that caught its error waits on', () => {
  /** Until `go()`, a graphic is in a build() that broke GSAP and caught it. */
  const stuck = async (how: 'flag' | 'context') => {
    const { timelines, targets } = failing();
    ticker.wake();
    frames(2);
    let go!: () => void;
    const gate = new Promise<void>((resolve) => (go = resolve));
    let broken!: () => void;
    const breaks = new Promise<void>((resolve) => (broken = resolve));
    const graphic = element(() =>
      hooks({
        async build() {
          await pause();
          try {
            if (how === 'flag') timelines[0].progress(0.5);
            else {
              gsap.context(() => {
                throw new Error('in it');
              });
            }
          } catch {
            // Its own.
          }
          broken();
          await gate;
        },
      })
    );
    const loading = answer(() => loadExport(graphic));
    return {
      async breaks() {
        await breaks;
        expect([reverting(), !!gsap.context()]).toEqual([
          how === 'flag',
          how === 'context',
        ]);
      },
      async ends() {
        go();
        expect(await loading).toBe(200);
        await works(targets, frames);
      },
    };
  };
  const box = () => {
    const made = document.createElement('div');
    document.body.append(made);
    return made;
  };

  test.each(['flag', 'context'] as const)(
    "another graphic's load writes its rest state: %s",
    async (how) => {
      const first = await stuck(how);
      const target = box();
      await first.breaks();
      const other = element(() =>
        hooks({ rest: () => [[target, { opacity: 0.2 }]] })
      );
      expect(await answer(() => loadExport(other))).toBe(200);
      expect(target.style.opacity).toBe('0.2');
      expect([reverting(), !!gsap.context()]).toEqual([false, false]);
      await first.ends();
    }
  );

  test.each(['flag', 'context'] as const)(
    "another graphic's next frames are right, forwards and back: %s",
    async (how) => {
      const target = box();
      const other = element(() =>
        hooks({
          render: ({ text }) =>
            void gsap.set(target, { opacity: text === 'B' ? 0.7 : 0.4 }),
          take: () => gsap.timeline().to({}, { duration: 1 }),
        })
      );
      await loadExport(other);
      await plan(other)();
      expect(await answer(at(other, 500))).toBe(200);
      expect(target.style.opacity).toBe('0.4');
      const first = await stuck(how);
      await first.breaks();
      expect(await answer(at(other, 1500))).toBe(200);
      expect(target.style.opacity).toBe('0.7');
      expect(await answer(at(other, 500))).toBe(200);
      expect(target.style.opacity).toBe('0.4');
      await first.ends();
    }
  );

  // Both undo the frame before in a job of their own, first.
  test.each(
    (['flag', 'context'] as const).flatMap((how) =>
      (['a seek back', 'dispose()', 'dispose() before any seek'] as const).map(
        (call) => ({ how, call })
      )
    )
  )(
    "a frame of the host's run by $call of another graphic finds GSAP whole: $how",
    async ({ how, call }) => {
      const other = element(() =>
        hooks({ take: () => gsap.timeline().to({ v: 0 }, { v: 1 }) })
      );
      await loadExport(other);
      await plan(other)();
      if (call !== 'dispose() before any seek') {
        expect(await answer(at(other, 400))).toBe(200);
      }
      const first = await stuck(how);
      await first.breaks();
      const target = box();
      const found: unknown[] = [];
      const listener = () => {
        found.push([reverting(), !!gsap.context()]);
        gsap.set(target, { opacity: 0.6 });
      };
      ticker.wake();
      ticker.add(listener);
      sleep();
      expect(
        await answer(
          call === 'a seek back' ? at(other, 100) : () => other.dispose({})
        )
      ).toBe(200);
      ticker.remove(listener);
      expect(found[0]).toEqual([false, false]);
      expect(found.flat()).not.toContain(true);
      expect(target.style.opacity).toBe('0.6');
      ticker.wake();
      await first.ends();
    }
  );
});

test("a prepare() that was aborted fails late: GSAP isn't left broken", async () => {
  const { timelines, targets } = failing();
  let go!: () => void;
  const gate = new Promise<void>((resolve) => (go = resolve));
  const signals: AbortSignal[] = [];
  let on = true;
  const late = vi.fn(() => void timelines[0].progress(0.5));
  const graphic = element(() =>
    hooks({
      async prepare({ text }, signal) {
        if (!on || text === 'A') return;
        if (text === 'C') {
          signals.push(signal);
          await gate;
          late();
        }
        await pause();
        throw new Error('of B');
      },
    })
  );
  await loadExport(graphic);
  // B's error fails the schedule, and C's prepare() isn't waited for.
  const both = [play(0), update('B', 1000), update('C', 2000)];
  expect(
    await answer(() => graphic.setActionsSchedule!({ schedule: both } as never))
  ).toBe('rejects of B');
  expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  on = false;
  expect(await answer(plan(graphic))).toBe(200);
  go();
  await pause();
  expect(late).toHaveBeenCalledOnce();
  expect(late.mock.results[0]!.type).toBe('throw');
  expect(reverting()).toBe(false);
  await works(targets, frames);
  expect(await answer(at(graphic, 1500))).toBe(200);
});

test("what a listener of the build()'s signal leaves is gone once dispose() answers", async () => {
  const { timelines, targets } = failing();
  let left: unknown;
  const graphic = element(() =>
    hooks({
      build(signal) {
        signal.addEventListener('abort', () => {
          try {
            timelines[0].progress(0.5);
          } catch {
            left = reverting();
          }
        });
      },
    })
  );
  await loadExport(graphic);
  expect(await answer(() => graphic.dispose({}))).toBe(200);
  expect(left).toBe(true);
  expect(reverting()).toBe(false);
  await works(targets, frames);
});

test('a hook inside another call puts back what it found', () => {
  timelineParts.around!(() => {
    const context = gsap.context(() => {});
    context.add(() => {
      timelineParts.around!(() => expect(gsap.context()).toBe(context));
      expect(gsap.context()).toBe(context);
    });
  });
  // And the count is right after a call that throws.
  expect(() =>
    timelineParts.around!(() => {
      throw new Error('in it');
    })
  ).toThrow('in it');
  const left = gsap.context(() => {});
  expect(() =>
    left.add(() => {
      throw new Error('left');
    })
  ).toThrow('left');
  timelineParts.around!(() => expect(gsap.context()).toBeFalsy());
});

test("a refusal that passes through GSAP in an action's hook still answers 400", async () => {
  let value = 1;
  const refuses = {
    get v() {
      return value;
    },
    set v(next: number) {
      if (value === 10 && next === 1) throw new UnsupportedError('no');
      value = next;
    },
  };
  const timeline = gsap
    .timeline({ paused: true })
    .from(refuses, { v: 10, duration: 0.2, lazy: false });
  const graphic = element(() =>
    hooks({
      render({ text }) {
        if (text !== 'B') return;
        value = 10;
        timeline.progress(0.5);
      },
      take: () => gsap.timeline(),
    })
  );
  await loadExport(graphic);
  await plan(graphic)();
  expect(await answer(at(graphic, 1500))).toBe('400 no');
  expect(await answer(at(graphic, 500))).toBe(200);
  await works([], frames);
});

describe("waking GSAP runs a frame of the host's that throws", () => {
  /** Runs `call` with a listener that throws in the first frame. */
  const waking = async (call: () => Promise<unknown>) => {
    let armed = false;
    const listener = vi.fn(() => {
      if (!armed) return;
      armed = false;
      throw new Error('host');
    });
    ticker.wake();
    ticker.add(listener);
    sleep();
    armed = true;
    const answered = await answer(call);
    ticker.remove(listener);
    expect(listener).toHaveBeenCalled();
    return answered;
  };

  test('at load: before setup(), and the element may be loaded again', async () => {
    const setup = vi.fn(() => hooks());
    const graphic = element(setup);
    expect(await waking(() => loadExport(graphic))).toBe('500 host');
    expect(setup).not.toHaveBeenCalled();
    expect(await answer(() => loadExport(graphic))).toBe(200);
    expect(setup).toHaveBeenCalledOnce();
    await works([], frames);
  });

  test('at setActionsSchedule(): it rejects, and the next one works', async () => {
    const prepare = vi.fn();
    const graphic = element(() => hooks({ prepare }));
    await loadExport(graphic);
    prepare.mockClear();
    expect(await waking(plan(graphic))).toBe('rejects host');
    expect(await answer(plan(graphic))).toBe(200);
    expect(prepare).toHaveBeenCalledOnce();
    expect(await answer(at(graphic, 1500))).toBe(200);
  });

  test("at a seek() of the graphic's own: that seek fails, and the next one works", async () => {
    const seek = vi.fn();
    const graphic = element(() => hooks({ seek }));
    await loadExport(graphic);
    expect(await waking(at(graphic, 100))).toBe('500 host');
    expect(seek).not.toHaveBeenCalled();
    expect(await answer(at(graphic, 100))).toBe(200);
    expect(seek).toHaveBeenCalledExactlyOnceWith(100);
  });

  test('at every wake of dispose(): teardown() runs once, and the error is the answer', async () => {
    const teardown = vi.fn();
    const graphic = element(() => hooks({ teardown }));
    await loadExport(graphic);
    const listener = () => {
      sleep();
      throw new Error('host');
    };
    // Added while awake, so that adding it runs no frame.
    ticker.wake();
    ticker.add(listener);
    sleep();
    expect(await answer(() => graphic.dispose({}))).toBe('500 host');
    ticker.remove(listener);
    expect(teardown).toHaveBeenCalledOnce();
    ticker.wake();
    await works([], frames);
  });
});

describe("a frame of the host's throws as dispose() wakes GSAP", () => {
  /** A host's listener that breaks a wake, and when it does. */
  const hosts: Record<string, (wakes: number) => void> = {
    // The replay's own teardown wakes GSAP first. That one is awake again when
    // the hook's guard comes, unless the host puts it to sleep in between.
    'after a wake that worked': (wakes) => {
      if (wakes > 1) throw new Error('host');
      queueMicrotask(sleep);
    },
    'at every wake': () => {
      sleep();
      throw new Error('host');
    },
  };
  const teardowns = [
    { how: 'context' },
    { how: 'setter' },
    { how: 'both' },
    { how: 'setter', late: true },
    { how: 'both', late: true },
  ];
  const cases = Object.keys(hosts).flatMap((host) =>
    teardowns.map((each) => ({ late: false, ...each, host }))
  );
  test.each([
    ...cases.map((each) => ({ ...each, paused: false })),
    // GSAP hasn't drawn its root in this frame: a first draw would wait.
    ...cases.map((each) => ({ ...each, paused: true })),
  ])(
    '$host, root paused: $paused: what teardown() leaves is cleared: $how, after an await: $late',
    async ({ host, paused, how, late }) => {
      const { timelines, targets } = failing();
      const draw = () => void timelines[0].progress(0.5);
      const work = () => {
        if (how === 'setter') return draw();
        gsap.context(() => {
          if (how === 'both') draw();
          throw new Error('in it');
        });
      };
      let done = 0;
      const teardown = vi.fn((): unknown => {
        if (!late) {
          done++;
          return work();
        }
        return pause().then(() => {
          done++;
          work();
        });
      });
      const graphic = element(() => hooks({ teardown: teardown as never }));
      await loadExport(graphic);
      if (paused) root.pause();
      ticker.wake();
      const listening = listeners();
      let wakes = 0;
      const listener = () => hosts[host]!(++wakes);
      ticker.add(listener);
      sleep();
      const disposed = graphic.dispose({});
      expect(graphic.dispose({})).toBe(disposed);
      expect(await answer(() => disposed)).toBe('500 host');
      ticker.remove(listener);
      expect(teardown).toHaveBeenCalledOnce();
      expect(done).toBe(1);
      expect([reverting(), !!gsap.context()]).toEqual([false, false]);
      expect(listeners()).toBe(listening);
      // Put off after an await, it can't be undone: see above.
      const written = targets.map(({ writes }) => writes);
      ticker.wake();
      root.resume();
      expect(frames()).toEqual([]);
      if (!late) {
        expect(targets.map(({ writes }) => writes)).toEqual(written);
      }
      await works(targets, frames);
    }
  );

  test('nor is a first draw put off in a frame that teardown() runs', async () => {
    const { timelines, targets } = failing();
    const graphic = element(() =>
      hooks({
        teardown() {
          tick();
          timelines[0].progress(0.5);
        },
      })
    );
    await loadExport(graphic);
    root.pause();
    ticker.wake();
    let wakes = 0;
    const listener = () => {
      if (++wakes === 1) queueMicrotask(sleep);
      else if (wakes === 2) throw new Error('host');
    };
    ticker.add(listener);
    sleep();
    expect(await answer(() => graphic.dispose({}))).toBe('500 host');
    ticker.remove(listener);
    expect(wakes).toBeGreaterThan(2);
    const written = targets.map(({ writes }) => writes);
    root.resume();
    expect(frames()).toEqual([]);
    expect(targets.map(({ writes }) => writes)).toEqual(written);
    await works(targets, frames);
  });

  test("what the host's frame left is gone before teardown() runs", async () => {
    const box = document.body.appendChild(document.createElement('div'));
    const found: unknown[] = [];
    const graphic = element(() =>
      hooks({
        teardown() {
          found.push(reverting(), !!gsap.context());
          gsap.set(box, { opacity: 0.3 });
        },
      })
    );
    await loadExport(graphic);
    const { timelines, targets } = failing();
    ticker.wake();
    let wakes = 0;
    const listener = () => {
      if (++wakes === 1) queueMicrotask(sleep);
      else gsap.context(() => timelines[0].progress(0.5));
    };
    ticker.add(listener);
    sleep();
    expect(await answer(() => graphic.dispose({}))).toBe('500 first');
    ticker.remove(listener);
    expect(found).toEqual([false, false]);
    expect(box.style.opacity).toBe('0.3');
    ticker.wake();
    await works(targets, frames);
  });

  test("a frame of the host's that runs as the guard tries again finds no failed context", async () => {
    const box = document.body.appendChild(document.createElement('div'));
    box.style.opacity = '0.9';
    const teardown = vi.fn(async () => {
      await Promise.resolve();
      throw new Error('third');
    });
    const graphic = element(() => hooks({ teardown }));
    await loadExport(graphic);
    let failedContext!: gsap.Context;
    let tween!: gsap.core.Tween;
    let calls = 0;
    // The replay's own wake works; the hook's guard wakes GSAP again and the
    // host's frame throws in a context; adding the listener again wakes it a
    // third time, and that frame makes a tween of the host's.
    const listener = () => {
      calls++;
      if (calls === 1) queueMicrotask(sleep);
      else if (calls === 2) {
        gsap.context(() => {
          failedContext = gsap.context()!;
          sleep();
          throw new Error('second');
        });
      } else if (calls === 3) {
        tween = gsap.to(box, { opacity: 0.2, duration: 0.05 });
      }
    };
    ticker.wake();
    ticker.add(listener);
    sleep();
    expect(await answer(() => graphic.dispose({}))).toBe('500 second');
    ticker.remove(listener);
    expect(calls).toBe(3);
    expect(teardown).toHaveBeenCalledOnce();
    expect(gsap.context()).toBeFalsy();
    expect(failedContext.getTweens()).not.toContain(tween);
    frames(10);
    failedContext.revert();
    expect(box.style.opacity).toBe('0.2');
  });
});

test("a seek() of the graphic's own wakes GSAP, and draws its frame", async () => {
  const model = { v: 0 };
  const timeline = gsap
    .timeline({ paused: true })
    .to(model, { v: 1, duration: 1, ease: 'none' });
  const graphic = element(() =>
    hooks({ seek: (ms) => void timeline.time(ms / 1000) })
  );
  await loadExport(graphic);
  sleep();
  const { frame } = ticker;
  expect(await answer(at(graphic, 250))).toBe(200);
  expect(model.v).toBe(0.25);
  expect(ticker.frame).toBe(frame + 1);
});

test('real time: no call wakes GSAP for a graphic that makes no animation', async () => {
  const graphic = element(() =>
    hooks({
      build() {},
      prepare() {},
      reset() {},
      teardown() {},
      takeout: () => undefined as never,
    })
  );
  sleep();
  const { frame } = ticker;
  const add = vi.spyOn(ticker, 'add');
  const wake = vi.spyOn(ticker, 'wake');
  expect(
    await answer(() =>
      graphic.load({ renderType: 'realtime', renderCharacteristics: {} })
    )
  ).toBe(200);
  expect(await answer(() => graphic.dispose({}))).toBe(200);
  expect(add).not.toHaveBeenCalled();
  expect(wake).not.toHaveBeenCalled();
  expect(ticker.frame).toBe(frame);
});

test("real time: dispose() doesn't answer for a frame of the host's", async () => {
  const graphic = element(() => hooks());
  await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
  const model = scored('host');
  const tween = gsap.from(model, { score: 10, duration: 0.01, lazy: false });
  sleep();
  expect(await answer(() => graphic.dispose({}))).toBe(200);
  model.armed = false;
  tween.kill();
});
