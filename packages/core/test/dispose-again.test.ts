// taktful#148 item 378. A listener of a signal that dispose() aborts may call
// dispose() again, while the first call is still running: both calls share one
// disposal. (With GSAP and with tempo: a test in each adapter's package.)
import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { GraphicController, type Animator } from '../src/controller.ts';
import type { ReturnPayload } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

const descriptor = defineGraphic({
  id: 'again',
  name: 'Again',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
});

afterEach(() => document.body.replaceChildren());

type Hooks = Record<string, (...args: any[]) => unknown>;

describe.each([
  ['realtime', false],
  ['non-realtime', false],
  ['non-realtime', true],
] as const)('%s, an animator with guardHook(): %s', (renderType, guarded) => {
  /** A graphic, and the dispose() an abort listener of `listen()` made. */
  function make(own: Hooks = {}) {
    const host = document.body.appendChild(document.createElement('div'));
    const teardown = vi.fn();
    const animatorTeardown = vi.fn();
    const inner: Promise<ReturnPayload>[] = [];
    const graphic = new GraphicController(host, descriptor, {
      url: 'https://x/again.mjs',
      setup: ((g: { stage: HTMLElement }) => {
        g.stage.append(document.createElement('p'));
        return { seek() {}, teardown, ...own };
      }) as never,
      animator: (): Animator<AnimationHandle> => ({
        toHandle: () => ({ finished: Promise.resolve(), finish() {} }),
        teardown: animatorTeardown,
        ...(guarded && { guardHook: (run) => run() }),
      }),
    });
    const listen = (signal: AbortSignal) =>
      signal.addEventListener(
        'abort',
        () => void inner.push(graphic.dispose())
      );
    const load = () => graphic.load({ renderType, renderCharacteristics: {} });
    /** The one disposal's promise, and what it did. */
    const check = async (outer: Promise<ReturnPayload>, answer: object) => {
      // Before anything is awaited: the abort is part of the call.
      expect(inner).toHaveLength(1);
      expect(inner[0]).toBe(outer);
      expect(await outer).toEqual(answer);
      expect(graphic.dispose()).toBe(outer);
      expect(await graphic.dispose()).toEqual(answer);
      expect(inner).toHaveLength(1);
      expect(teardown).toHaveBeenCalledTimes(1);
      expect(animatorTeardown).toHaveBeenCalledTimes(1);
      expect(graphic.stage.childElementCount).toBe(0);
    };
    return { graphic, listen, load, check, teardown };
  }

  test("a listener of build()'s signal", async () => {
    const made = make({ build: (signal) => made.listen(signal) });
    expect(await made.load()).toEqual({ statusCode: 200 });
    expect(made.graphic.stage.childElementCount).toBe(1);
    await made.check(made.graphic.dispose(), { statusCode: 200 });
  });

  test('a teardown() that throws: both answer its error', async () => {
    const made = make({ build: (signal) => made.listen(signal) });
    made.teardown.mockImplementation(() => {
      throw new Error('No teardown');
    });
    expect(await made.load()).toEqual({ statusCode: 200 });
    await made.check(made.graphic.dispose(), {
      statusCode: 500,
      statusMessage: 'No teardown',
    });
  });

  test("a listener of prepare()'s signal, disposed during the load", async () => {
    let started!: () => void;
    const preparing = new Promise<void>((resolve) => (started = resolve));
    const made = make({
      prepare(_data, signal: AbortSignal) {
        made.listen(signal);
        started();
        return new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        );
      },
    });
    const loaded = made.load();
    await preparing;
    const outer = made.graphic.dispose();
    await made.check(outer, { statusCode: 200 });
    expect(await loaded).toEqual({
      statusCode: 409,
      statusMessage: 'Disposed during load()',
    });
  });

  // The load aborts here, not dispose(), which the listener is first to call.
  test('a load that fails', async () => {
    const made = make({
      build(signal) {
        made.listen(signal);
        throw new Error('No fonts');
      },
    });
    expect(await made.load()).toEqual({
      statusCode: 500,
      statusMessage: 'No fonts',
    });
    await made.check(made.graphic.dispose(), { statusCode: 200 });
  });
});
