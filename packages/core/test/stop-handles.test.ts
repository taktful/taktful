import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { GraphicController, type Animator } from '../src/controller.ts';
import type { GraphicOptions } from '../src/create.ts';
import { UnsupportedError } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

/**
 * An animation the controller stops for good after a failure or a refusal
 * (`#recover`, `#offAir`) is not finished again by a newer action that
 * supersedes the failed one before it has settled: `webAnimation()` would
 * play a cancelled Web Animation to its end.
 */

const schema = gdd.object({ text: gdd.singleLine({ default: 'Hello' }) });
const load = { renderType: 'realtime', renderCharacteristics: {} } as const;
const descriptor = defineGraphic({ id: 'stop-handles', name: 'S', schema });
type Options = GraphicOptions<typeof descriptor, unknown>;

function make(
  setup: Options['setup'],
  animator?: () => Animator<AnimationHandle>
) {
  const host = document.createElement('div');
  document.body.append(host);
  return new GraphicController(host, descriptor, {
    url: 'https://x/s.mjs',
    setup,
    animator,
  });
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** An animation that has ended. */
const ended = (): AnimationHandle => ({
  finished: Promise.resolve(),
  finish() {},
});

/** An animation that runs until stopped, logging each call. */
const logged = (log: string[]): AnimationHandle => ({
  finished: new Promise<void>(() => {}),
  finish: () => void log.push('finish'),
  cancel: () => void log.push('cancel'),
});

/** A prepare of `data.text` that settles when the test says. */
function heldPrepare() {
  let fail: (error: unknown) => void = () => {};
  return {
    prepare: (data: { text: string }) =>
      data.text === 'Hello'
        ? undefined
        : new Promise<never>((_, reject) => (fail = reject)),
    fail: (error: unknown) => fail(error),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('a handle stopped for good is not finished by a newer action', () => {
  test('chained: #recover, with the newer action in the same frame window', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const log: string[] = [];
    const held = heldPrepare();
    // tempo's player.outside(): inside a frame window, functions run at its
    // end, in the order they came; otherwise at once.
    const frame = { open: false, queue: [] as (() => void)[] };
    const animator = (): Animator<AnimationHandle> => ({
      toHandle: (a) => a,
      async after(first, next) {
        if (typeof first === 'object') {
          await first.finished.catch(() => undefined);
          return next(0);
        }
        if (!frame.open) return next(0);
        return new Promise((resolve, reject) =>
          frame.queue.push(() => {
            try {
              resolve(next(0));
            } catch (error) {
              reject(error as Error);
            }
          })
        );
      },
    });
    const controller = make(
      () => ({
        prepare: held.prepare,
        render: () => {},
        take: () => ended(),
        takeout: () => ended(),
        update: () => ({ out: () => logged(log) }),
      }),
      animator
    );
    await controller.load(load);
    await controller.playAction({ skipAnimation: true });

    const updating = controller.updateAction({ data: { text: 'bad' } });
    await flush();
    // The prepare fails while the out animation runs, in a frame: the
    // recovery waits for the window's end, and so does a stop that comes.
    frame.open = true;
    held.fail(new Error('prepare failed'));
    await flush();
    const stopping = controller.stopAction({});
    frame.open = false;
    for (const run of frame.queue.splice(0)) run();

    expect(await updating).toMatchObject({ statusCode: 500 });
    await stopping;
    expect(log).toEqual(['cancel']);
  });

  test('#offAir, with the newer action before the refused one settles', async () => {
    const log: string[] = [];
    const held = heldPrepare();
    const controller = make(() => ({
      prepare: held.prepare,
      render: () => {},
      take: () => ended(),
      takeout: () => logged(log),
    }));
    await controller.load(load);
    await controller.playAction({ skipAnimation: true });

    const updating = controller.updateAction({ data: { text: 'refused' } });
    await flush();
    // Refused while the takeout runs: off air, the takeout cancelled.
    held.fail(new UnsupportedError('Not that'));
    while (!log.includes('cancel')) await Promise.resolve();
    const stopping = controller.stopAction({});

    expect(await updating).toMatchObject({ statusCode: 400 });
    await stopping;
    expect(log).toEqual(['cancel']);
  });
});

test('a chained takeout preserves a failure building its handle', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  const controller = make(
    () => ({ takeout: ended }),
    () => ({
      toHandle() {
        throw proxy;
      },
      after: async (_, next) => next(0),
    })
  );
  await controller.load(load);
  expect(await controller.playAction({})).toMatchObject({ statusCode: 200 });
  expect(await controller.stopAction({})).toEqual({
    statusCode: 500,
    statusMessage: 'a thrown object whose message cannot be read',
  });
  expect(logged.mock.calls[0]?.[0]).toBe(proxy);
});
