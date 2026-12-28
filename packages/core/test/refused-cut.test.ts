// taktful#148 item 353. A chained update whose second half refuses goes off
// air where its first half ended: the old data rendered once, without its
// preparation, then the rest state. That recovery can refuse or fail itself.
// The animator is a fake whose animations end when the test ends them, at a
// time before the clock's, as under a timer that runs late.
import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { GraphicController, type Animator } from '../src/controller.ts';
import { UnsupportedError } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

const descriptor = defineGraphic({
  id: 'refused-cut',
  name: 'Refused cut',
  schema: gdd.object({
    text: gdd.singleLine({ default: 'Hello' }),
    mode: gdd.singleLine({ default: 'a' }),
  }),
  stepCount: 1,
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
const bind = new Error('does not bind');

async function onAir(
  whileAnimating: 'supersede' | 'wait',
  thrown: Thrown = {},
  unbound = false
) {
  const log: string[] = [];
  const clock = { now: 0, pinned: undefined as number | undefined };
  const time = () => clock.pinned ?? clock.now;
  const made: Record<string, Fake> = {};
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
            reject(error);
          }
        };
        if (typeof first === 'object') (first as Fake).after(run);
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
  const g = new GraphicController(host, descriptor, {
    url: 'https://x/refused-cut.mjs',
    whileAnimating,
    animator,
    setup: () => ({
      prepare: (data) => data.text,
      render(data, prepared) {
        log.push(`render ${data.text}:${String(prepared)}`);
        recovering = prepared === undefined;
        if (recovering) once('render');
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
      takeout: () => (unbound ? ('unbound' as never) : animation('first')),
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
  const { answer } = await play(10);
  made.take!.end(510);
  expect(await answer).toMatchObject({ statusCode: 200 });
  log.length = 0;
  return { g, log, clock, made, play };
}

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
  // error of the takeout.
  describe.each([
    ['a stop', 'stopAction', {}],
    ['a retake', 'updateAction', { data: { mode: 'b' } }],
  ] as const)('%s whose takeout does not bind', (_action, type, params) => {
    test.each<[string, Thrown, number, unknown[]]>([
      ['is accepted', {}, 500, [bind]],
      ['refuses', { render: { error: refusal } }, 422, [bind]],
      ['fails', { render: { error: broken } }, 500, [bind, broken]],
    ])('the recovery %s', async (_name, thrown, statusCode, logged) => {
      const report = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { g } = await onAir(whileAnimating, thrown, true);
      expect(await g[type](params as never)).toMatchObject({ statusCode });
      expect(report.mock.calls).toEqual(logged.map((error) => [error]));
      expect(g.onAir).toBe(false);
    });
  });
});
