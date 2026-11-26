import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  GraphicController,
  type Animator,
  type AnimatorHost,
} from '../src/controller.ts';
import type { AnimationHandle } from '../src/queue.ts';

// Animator.beforeSetup(): in load(), once the render type is accepted and
// before setup(), a promise the load waits for (tempo imports its export
// walk there), or undefined, and the load runs on in the same task.

const descriptor = defineGraphic({
  id: 'before',
  name: 'Before',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Hello' }) }),
});
const url = 'https://renderer.example/graphics/before.mjs';
const realtime = {
  renderType: 'realtime' as const,
  renderCharacteristics: {},
};
const nonRealtime = {
  renderType: 'non-realtime' as const,
  renderCharacteristics: {},
};

let host: HTMLElement;
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
});
afterEach(() => host.remove());

/** A controller whose animator's beforeSetup() is `before`. */
function make(
  before: (
    graphic: AnimatorHost<typeof descriptor, AnimationHandle>
  ) => Promise<void> | undefined
) {
  const setup = vi.fn(() => ({}));
  const calls: string[] = [];
  const graphic = new GraphicController(host, descriptor, {
    url,
    setup,
    animator: (g): Animator<AnimationHandle> => ({
      toHandle: (a) => a,
      // A seek, so the descriptor's supportsNonRealTime passes the check.
      seek: () => undefined,
      beforeSetup() {
        calls.push(g.renderType);
        return before(g);
      },
    }),
  });
  return { graphic, setup, calls };
}

test('undefined: the load runs on in the same task, setup() included', async () => {
  const { graphic, setup, calls } = make(() => undefined);
  const loading = graphic.load(realtime);
  expect(calls).toEqual(['realtime']);
  expect(setup).toHaveBeenCalledOnce();
  expect(await loading).toMatchObject({ statusCode: 200 });
  await graphic.dispose();
});

test('a promise: setup() runs once it resolves, with the render type known', async () => {
  let release!: () => void;
  const { graphic, setup, calls } = make(
    () => new Promise<void>((resolve) => (release = resolve))
  );
  const loading = graphic.load(nonRealtime);
  expect(calls).toEqual(['non-realtime']);
  await Promise.resolve();
  expect(setup).not.toHaveBeenCalled();
  release();
  expect(await loading).toMatchObject({ statusCode: 200 });
  expect(setup).toHaveBeenCalledOnce();
  await graphic.dispose();
});

test('a render type the graphic refuses never reaches it', async () => {
  const { graphic, calls } = make(() => undefined);
  expect(
    await graphic.load({
      renderType: 'other' as never,
      renderCharacteristics: {},
    })
  ).toMatchObject({
    statusCode: 400,
  });
  expect(calls).toEqual([]);
  await graphic.dispose();
});

test('a rejection fails the load before setup(), and the element stays new', async () => {
  let fail = true;
  const { graphic, setup, calls } = make(() =>
    fail ? Promise.reject(new Error('the chunk did not load')) : undefined
  );
  expect(await graphic.load(nonRealtime)).toMatchObject({
    statusCode: 500,
    statusMessage: 'the chunk did not load',
  });
  expect(setup).not.toHaveBeenCalled();
  // New again: the next load asks again, and goes on.
  fail = false;
  expect(await graphic.load(nonRealtime)).toMatchObject({ statusCode: 200 });
  expect(calls).toEqual(['non-realtime', 'non-realtime']);
  expect(setup).toHaveBeenCalledOnce();
  await graphic.dispose();
});

test('dispose() while it is pending: the load answers 409 and setup() never runs', async () => {
  let release!: () => void;
  const { graphic, setup } = make(
    () => new Promise<void>((resolve) => (release = resolve))
  );
  const loading = graphic.load(nonRealtime);
  const disposing = graphic.dispose();
  release();
  expect(await loading).toEqual({
    statusCode: 409,
    statusMessage: 'Disposed during load()',
  });
  expect(await disposing).toMatchObject({ statusCode: 200 });
  expect(setup).not.toHaveBeenCalled();
});
