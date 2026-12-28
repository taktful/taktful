// taktful#148 item 353. A chained update whose second half refuses goes off
// air where its first half ended: the old data rendered once, without its
// preparation, then the rest state. That recovery can refuse or fail itself.
// Items 355 and 357: a takeout that can't start is recovered from the same way.
// The animator is a fake whose animations end when the test ends them, at a
// time before the clock's, as under a timer that runs late.
import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { GraphicController, type Animator } from '../src/controller.ts';
import { UnsupportedError } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

const descriptorOf = (stepCount: number) =>
  defineGraphic({
    id: 'refused-cut',
    name: 'Refused cut',
    schema: gdd.object({
      text: gdd.singleLine({ default: 'Hello' }),
      mode: gdd.singleLine({ default: 'a' }),
    }),
    stepCount,
    customActions: [
      { id: 'flash', name: 'Flash', schema: null },
      { id: 'nothing', name: 'Nothing', schema: null },
    ],
  });

/** Every promise reaction that is due, with no timer. */
const flush = async () => {
  for (let i = 0; i < 100; i++) await Promise.resolve();
};

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** What the recovery's hooks throw, the first time only. */
type Thrown = { render?: { error: unknown }; reset?: { error: unknown } };
type Fake = AnimationHandle & {
  end(time?: number): void;
  fail(error: unknown): void;
  after(run: (time: number) => void): void;
};

const noX = new UnsupportedError('no X', 409);
/** What a takeout that can't start throws: the same object every time. */
const bind = new Error('does not bind');

async function loaded(
  whileAnimating: 'supersede' | 'wait',
  thrown: Thrown = {},
  takeout: 'binds' | 'unbound' | 'throws' = 'binds',
  stepCount = 1
) {
  const log: string[] = [];
  const clock = { now: 0, pinned: undefined as number | undefined };
  const time = () => clock.pinned ?? clock.now;
  const made: Record<string, Fake> = {};
  /** What the callbacks given to after() threw: all an animator sees. */
  const caught: unknown[] = [];
  /** What waits for a time, such as the deadline after the hold. */
  let timers: { at: number; run: (time: number) => void }[] = [];
  function animation(name: string): Fake {
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    let ended = false;
    const callbacks: ((time: number) => void)[] = [];
    const finished = new Promise<void>((done, failed) => {
      resolve = done;
      reject = failed;
    });
    finished.catch(() => undefined);
    // Its callbacks run here, before any promise reaction.
    const end = (at = clock.now) => {
      if (ended) return;
      ended = true;
      resolve();
      const before = clock.pinned;
      clock.pinned = at;
      try {
        for (const run of callbacks.splice(0)) run(at);
      } finally {
        clock.pinned = before;
      }
    };
    return (made[name] = {
      finished,
      finish: () => end(),
      cancel: () => end(),
      end,
      fail: (error) => reject(error),
      after: (run) => void (ended ? run(time()) : callbacks.push(run)),
    });
  }
  const animator = (): Animator<AnimationHandle> => ({
    toHandle(handle) {
      if ((handle as unknown) === 'unbound') throw bind;
      return handle;
    },
    after: (first, next) =>
      new Promise((resolve, reject) => {
        const run = (at: number) => {
          try {
            resolve(next(at));
          } catch (error) {
            caught.push(error);
            reject(error);
          }
        };
        if (typeof first === 'object') (first as Fake).after(run);
        else if (typeof first === 'number' && first > time())
          timers.push({ at: first, run });
        else run(time());
      }),
  });
  const once = (hook: keyof Thrown) => {
    const found = thrown[hook];
    delete thrown[hook];
    if (found) throw found.error;
  };
  let recovering = false;
  const host = document.body.appendChild(document.createElement('div'));
  const g = new GraphicController(host, descriptorOf(stepCount), {
    url: 'https://x/refused-cut.mjs',
    whileAnimating,
    animator,
    setup: ({ stage }) => ({
      hold: () => 1000,
      prepare: (data) => data.text,
      render(data, prepared) {
        log.push(`render ${data.text}:${String(prepared)}`);
        recovering = prepared === undefined;
        if (recovering) once('render');
        stage.textContent = data.text;
      },
      reset() {
        log.push('reset');
        if (recovering) once('reset');
      },
      recover: () => void log.push('recover'),
      take(_step, data) {
        if (data.text === 'X') throw noX;
        log.push(`take@${time()}`);
        return animation('take');
      },
      takeout() {
        if (takeout === 'throws') throw bind;
        return takeout === 'unbound'
          ? ('unbound' as never)
          : animation('first');
      },
      update: (prev, next) =>
        prev.mode === next.mode
          ? {
              out: () => animation('first'),
              in() {
                if (next.text === 'X') throw noX;
                return animation('in');
              },
            }
          : undefined,
      actions: {
        flash: () => animation('flash'),
        nothing: () => undefined,
      },
    }),
  });
  expect(
    await g.load({ renderType: 'realtime', renderCharacteristics: {} })
  ).toEqual({ statusCode: 200 });
  const play = async (at: number) => {
    clock.now = at;
    const answer = g.playAction({});
    await flush();
    return { answer };
  };
  /** The timers due at `at`, run then though the clock is at `now`. */
  const due = (at: number, now: number) => {
    clock.now = now;
    const ready = timers.filter((timer) => timer.at <= at);
    timers = timers.filter((timer) => timer.at > at);
    clock.pinned = at;
    for (const { run } of ready) run(at);
    clock.pinned = undefined;
  };
  log.length = 0;
  return { g, log, clock, made, caught, play, due };
}

async function onAir(...options: Parameters<typeof loaded>) {
  const it = await loaded(...options);
  const { answer } = await it.play(10);
  it.made.take!.end(510);
  expect(await answer).toMatchObject({ statusCode: 200 });
  it.log.length = 0;
  return it;
}

/** These objects, in this order: toEqual() takes errors alike for equal. */
function expectSame(found: unknown[], errors: unknown[]) {
  expect(found).toEqual(errors);
  errors.forEach((error, i) => expect(found[i]).toBe(error));
}
const loggedBy = (report: { mock: { calls: unknown[][] } }) =>
  report.mock.calls.flat();

const refusal = new UnsupportedError('not again', 422);
const broken = new Error('broken');
const refused = [
  ['is accepted', {}, 409, 'no X'],
  ['render() refuses', { render: { error: refusal } }, 422, 'not again'],
  ['reset() refuses', { reset: { error: refusal } }, 422, 'not again'],
] as const;
const failed = [
  ['render() throws an error', { render: { error: broken } }, 'broken'],
  ['render() throws undefined', { render: { error: undefined } }, 'undefined'],
  ['reset() throws an error', { reset: { error: broken } }, 'broken'],
  [
    'render() refuses, reset() throws an error',
    { render: { error: refusal }, reset: { error: broken } },
    'broken',
  ],
] as const;

describe.each(['supersede', 'wait'] as const)('%s', (whileAnimating) => {
  describe.each([
    ['in place', {}, ['render X:X']],
    ['a retake', { mode: 'b' }, ['reset', 'render X:X']],
  ])('%s', (_kind, data, second) => {
    /**
     * X refused at 1200, the clock at 1216, and a play after it: queued at
     * 1100 in wait mode, else called at 1300, once the update has answered.
     */
    async function cut(thrown: Thrown) {
      const it = await onAir(whileAnimating, { ...thrown });
      it.clock.now = 1000;
      const update = it.g.updateAction({ data: { text: 'X', ...data } });
      await flush();
      const waits = whileAnimating === 'wait';
      if (waits) await it.play(1100);
      it.clock.now = 1216;
      it.made.first!.end(1200);
      const answer = await update;
      await flush();
      if (!waits) await it.play(1300);
      it.made.take!.end();
      await flush();
      expect(it.g.onAir).toBe(true);
      expect(it.g.data).toEqual({ text: 'Hello', mode: 'a' });
      return { answer, log: it.log };
    }
    const recovery = ['render Hello:undefined', 'reset'];

    test.each(refused)(
      'recovers once, and a play waiting behind it starts at the cut: %s',
      async (_name, thrown, statusCode, statusMessage) => {
        const { answer, log } = await cut(thrown);
        expect(answer).toMatchObject({ statusCode, statusMessage });
        expect(log).toEqual([
          ...second,
          ...recovery,
          'render Hello:Hello',
          whileAnimating === 'wait' ? 'take@1200' : 'take@1300',
        ]);
      }
    );

    // An ordinary failure: recover() before the next action starts.
    test.each(failed)(
      'a recovery that fails, fails the update: %s',
      async (_name, thrown, statusMessage) => {
        const report = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { answer, log } = await cut(thrown);
        expect(answer).toEqual({ statusCode: 500, statusMessage });
        expect(log).toEqual([
          ...second,
          ...recovery,
          ...recovery,
          'recover',
          'render Hello:Hello',
          whileAnimating === 'wait' ? 'take@1216' : 'take@1300',
        ]);
        expect(report).toHaveBeenCalledOnce();
      }
    );
  });

  // Refused outside the second half's build: recovered from once too, also
  // when an earlier refusal was the same object.
  test.each([
    ['another refusal', new UnsupportedError('no Y', 409)],
    ['the refusal of an earlier update', noX],
  ])('an in() that rejects with %s', async (_name, error) => {
    const { g, log, made, play } = await onAir(whileAnimating);
    const earlier = g.updateAction({ data: { text: 'X' } });
    await flush();
    made.first!.end();
    expect(await earlier).toMatchObject({ statusCode: 409 });
    await play(1500);
    made.take!.end();
    await flush();
    log.length = 0;
    const update = g.updateAction({ data: { text: 'Y' } });
    await flush();
    made.first!.end();
    await flush();
    made.in!.fail(error);
    expect(await update).toMatchObject({
      statusCode: 409,
      statusMessage: error.message,
    });
    expect(log).toEqual(['render Y:Y', 'render Hello:undefined', 'reset']);
    expect(g.onAir).toBe(false);
  });

  // The action answers what the recovery threw, so only the log has the
  // error of the takeout. The animator sees what the action answers.
  describe.each([
    ['a stop', 'stopAction', {}],
    ['a retake', 'updateAction', { data: { mode: 'b' } }],
  ] as const)('%s whose takeout does not bind', (_action, type, params) => {
    test.each<[string, Thrown, number, Error, Error[]]>([
      ['is accepted', {}, 500, bind, [bind]],
      ['refuses', { render: { error: refusal } }, 422, refusal, [bind]],
      ['fails', { render: { error: broken } }, 500, broken, [bind, broken]],
    ])('the recovery %s', async (_name, thrown, statusCode, error, logged) => {
      const report = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { g, caught } = await onAir(whileAnimating, thrown, 'unbound');
      expect(await g[type](params as never)).toMatchObject({
        statusCode,
        statusMessage: error.message,
      });
      expectSame(loggedBy(report), logged);
      expectSame(caught, [error]);
      expect(g.onAir).toBe(false);
    });
  });

  // Item 357. The recovery from a takeout that can't start counts for that
  // failure only, also when the animator kept what it caught from the takeout
  // and a later animation fails with it.
  test.each([
    ['what the animator caught', undefined],
    ['another error', new Error('no in')],
  ])(
    'after a failed takeout, an in() rejects with %s',
    async (_name, another) => {
      const report = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { g, log, made, caught, play } = await onAir(
        whileAnimating,
        {},
        'unbound'
      );
      const recovery = ['render Hello:undefined', 'reset'];
      expect(await g.stopAction({})).toEqual({
        statusCode: 500,
        statusMessage: bind.message,
      });
      expect(log).toEqual(recovery);
      await play(1500);
      made.take!.end();
      await flush();
      log.length = 0;

      const update = g.updateAction({ data: { text: 'Y' } });
      await flush();
      made.first!.end();
      await flush();
      expect(g.stage.textContent).toBe('Y');
      const error = another ?? caught[0];
      made.in!.fail(error);
      expect(await update).toEqual({
        statusCode: 500,
        statusMessage: (another ?? bind).message,
      });
      expect(log).toEqual(['render Y:Y', ...recovery, 'recover']);
      expect(g.stage.textContent).toBe('Hello');
      expect(g.data).toEqual({ text: 'Hello', mode: 'a' });
      expect(g.onAir).toBe(false);
      expectSame(caught, [bind]);
      expectSame(loggedBy(report), [bind, error]);
    }
  );

  // The recovery failed, so the action's own comes after it: also when it
  // threw the takeout's error object, or both have been thrown before.
  test.each([
    ['another error', broken],
    ["the takeout's error object", bind],
  ])('a failed takeout whose recovery throws %s', async (_name, error) => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const thrown: Thrown = {};
    const { g, log, made, play } = await onAir(
      whileAnimating,
      thrown,
      'unbound'
    );
    const recovery = ['render Hello:undefined', 'reset'];
    await g.stopAction({});
    await play(1500);
    made.take!.end();
    await flush();
    log.length = 0;
    report.mockClear();

    thrown.render = { error };
    expect(await g.stopAction({})).toEqual({
      statusCode: 500,
      statusMessage: error.message,
    });
    expect(log).toEqual([...recovery, ...recovery, 'recover']);
    expectSame(loggedBy(report), [bind, error]);
  });

  test('an automatic takeout that fails recovers once', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { g, log, caught, due } = await onAir(
      whileAnimating,
      {},
      'unbound',
      0
    );
    due(1510, 1516);
    await flush();
    expect(log).toEqual(['render Hello:undefined', 'reset']);
    expectSame(loggedBy(report), [bind]);
    // By default core catches it itself, before it queues the action.
    expectSame(caught, whileAnimating === 'wait' ? [bind] : []);
    expect(g.onAir).toBe(false);
  });
});

// Item 357. By default the takeout after the hold starts at the end of the
// animation running past the deadline, before the action it answers for: the
// action still ahead of it recovers from its own failure, with that object too.
test.each([
  ["the takeout's error object", bind],
  ['another error', broken],
])(
  'an automatic takeout that fails, the action ahead of it failing with %s',
  async (_name, error) => {
    const { g, log, clock, made } = await onAir('supersede', {}, 'unbound', 0);
    const report = vi
      .spyOn(console, 'error')
      .mockImplementation(
        (logged) => void log.push(`logged ${(logged as Error).message}`)
      );
    clock.now = 1000;
    const flash = g.customAction({ id: 'flash', payload: null });
    await flush();
    clock.now = 1616;
    made.flash!.fail(error);
    made.flash!.end(1600);
    const recovery = ['render Hello:undefined', 'reset'];
    expect(log).toEqual(recovery);
    expect(await flash).toEqual({
      statusCode: 500,
      statusMessage: error.message,
    });
    await flush();
    expect(log).toEqual([
      ...recovery,
      ...recovery,
      'recover',
      `logged ${error.message}`,
      `logged ${bind.message}`,
    ]);
    expectSame(loggedBy(report), [error, bind]);
    expect(g.onAir).toBe(false);
  }
);

// Item 355. In wait mode the next action starts at the cut, in the callback of
// the animation that ended there, though the clock is past it.
describe('wait: an action behind a takeout that fails', () => {
  const recovery = ['render Hello:undefined', 'reset'];
  const failedBind = { statusCode: 500, statusMessage: bind.message };

  /** Called at 100, during the first take, which ends at 510. */
  async function queued(
    call: (g: Awaited<ReturnType<typeof loaded>>['g']) => Promise<unknown>,
    thrown: Thrown = {},
    takeout: 'unbound' | 'throws' = 'unbound',
    stepCount = 1
  ) {
    const it = await loaded('wait', thrown, takeout, stepCount);
    await it.play(10);
    it.clock.now = 100;
    const failing = call(it.g);
    await flush();
    it.log.length = 0;
    return { ...it, failing };
  }

  type Call = Parameters<typeof queued>[0];
  const stop: Call = (g) => g.stopAction({});
  const callers: [string, Call, number][] = [
    ['a stop', stop, 1],
    ['a retake', (g) => g.updateAction({ data: { mode: 'b' } }), 1],
    ['a play past the last step', (g) => g.playAction({}), 1],
    ['a stepCount 0 replay', (g) => g.playAction({}), 0],
  ];

  test.each(callers)('%s: a play', async (_name, call, stepCount) => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { g, log, clock, made, caught, play, failing } = await queued(
      call,
      {},
      'unbound',
      stepCount
    );
    const { answer } = await play(200);
    clock.now = 526;
    made.take!.end(510);
    // Before any promise reaction.
    const cut = [...recovery, 'render Hello:Hello', 'take@510'];
    expect(log).toEqual(cut);
    expect(await failing).toMatchObject(failedBind);
    expectSame(caught, [bind]);
    await flush();
    // The action that failed has settled, and stopped nothing.
    clock.now = 1026;
    made.take!.end(1010);
    expect(await answer).toMatchObject({ statusCode: 200 });
    expect(log).toEqual(cut);
    expect(g.onAir).toBe(true);
    expect(g.data).toEqual({ text: 'Hello', mode: 'a' });
    expectSame(loggedBy(report), [bind]);
  });

  test('a retake: an update, whose data stays', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { g, log, made, failing } = await queued((g) =>
      g.updateAction({ data: { mode: 'b' } })
    );
    // Between the updates, so they don't merge.
    const nothing = g.customAction({ id: 'nothing', payload: null });
    const update = g.updateAction({ data: { text: 'B' } });
    await flush();
    made.take!.end(510);
    const drawn = [...recovery, 'render Hello:Hello', 'render B:B'];
    expect(log).toEqual(drawn);
    expect(await failing).toMatchObject(failedBind);
    expect(await nothing).toMatchObject({ statusCode: 200 });
    expect(await update).toMatchObject({ statusCode: 200 });
    expect(log).toEqual(drawn);
    expect(g.stage.textContent).toBe('B');
    expect(g.data).toEqual({ text: 'B', mode: 'a' });
  });

  test('the takeout after the hold: a play', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const it = await onAir('wait', {}, 'unbound', 0);
    const { g, log, clock, made, play, due } = it;
    clock.now = 1000;
    const flash = g.customAction({ id: 'flash', payload: null });
    await flush();
    due(1510, 1516);
    const { answer } = await play(1550);
    clock.now = 1616;
    made.flash!.end(1600);
    const cut = [...recovery, 'render Hello:Hello', 'take@1600'];
    expect(log).toEqual(cut);
    expect(await flash).toEqual({ statusCode: 200 });
    await flush();
    made.take!.end(2100);
    expect(await answer).toMatchObject({ statusCode: 200 });
    expect(log).toEqual(cut);
    expect(g.onAir).toBe(true);
    expectSame(loggedBy(report), [bind]);
  });

  // A refusal by the old data hands over too. An ordinary error, from the
  // recovery or the takeout() hook, is recovered from before the play.
  test.each<
    [string, Thrown, 'unbound' | 'throws', number, string, string[], string]
  >([
    [
      'the old data refuses',
      { render: { error: refusal } },
      'unbound',
      422,
      'not again',
      recovery,
      'take@510',
    ],
    [
      'the old data renders and reset() refuses',
      { reset: { error: refusal } },
      'unbound',
      422,
      'not again',
      recovery,
      'take@510',
    ],
    [
      'the recovery throws in render()',
      { render: { error: broken } },
      'unbound',
      500,
      'broken',
      [...recovery, ...recovery, 'recover'],
      'take@526',
    ],
    [
      'the recovery throws in reset()',
      { reset: { error: broken } },
      'unbound',
      500,
      'broken',
      [...recovery, ...recovery, 'recover'],
      'take@526',
    ],
    [
      'the takeout() hook throws',
      {},
      'throws',
      500,
      bind.message,
      [...recovery, 'recover'],
      'take@526',
    ],
  ])(
    'a stop: a play, when %s',
    async (_name, thrown, takeout, statusCode, statusMessage, before, take) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { log, clock, made, play, failing } = await queued(
        stop,
        { ...thrown },
        takeout
      );
      const { answer } = await play(200);
      clock.now = 526;
      made.take!.end(510);
      expect(await failing).toEqual({ statusCode, statusMessage });
      await flush();
      expect(log).toEqual([...before, 'render Hello:Hello', take]);
      made.take!.end(1026);
      expect(await answer).toMatchObject({ statusCode: 200 });
    }
  );
});
