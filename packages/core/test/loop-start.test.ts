import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, expect, test } from 'vitest';
import { GraphicController, type Animator } from '../src/controller.ts';
import type { AnimationHandle } from '../src/queue.ts';

/**
 * The animator gets the take's handle with the loop's, so it can start the
 * loop where the take starts rather than as late as building the loop took
 * (issue 1, item 109); and an in-place update's loop and in() get one mark,
 * taken once the old loop is stopped, so it can start both there (item
 * 126).
 */

const schema = gdd.object({
  text: gdd.singleLine({ default: 'Hello' }),
  mode: gdd.singleLine({ default: 'a' }),
});
const load = { renderType: 'realtime', renderCharacteristics: {} } as const;
const descriptor = defineGraphic({ id: 'loop-start', name: 'L', schema });

/** An animation that has ended, named for the test. */
const ended = (name: string) =>
  ({
    name,
    finished: Promise.resolve(),
    finish() {},
  }) as AnimationHandle & { name: string };

afterEach(() => document.body.replaceChildren());

test.each([undefined, 'wait'] as const)(
  "the loop's handle is made with the take's, and an in-place update's loop and in() with one mark (%s)",
  checkStarts
);

async function checkStarts(whileAnimating?: 'wait') {
  const calls: [string, string | undefined, string | undefined][] = [];
  const animator = (): Animator<AnimationHandle & { name: string }> => ({
    after:
      whileAnimating &&
      (async (handle, next) => {
        if (handle && typeof handle !== 'number') await handle.finished;
        return next(0);
      }),
    toHandle(animation, role, start) {
      calls.push([
        animation.name,
        role,
        (start as { name?: string } | undefined)?.name,
      ]);
      return animation;
    },
    startMark() {
      calls.push(['mark', undefined, undefined]);
      return ended('mark');
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const controller = new GraphicController(host, descriptor, {
    ...{ whileAnimating },
    url: 'https://x/l.mjs',
    setup: () => ({
      render: () => {},
      take: () => ended('take'),
      takeout: () => ended('takeout'),
      // Its cancel is noted: the old loop is stopped before the mark.
      whileOnAir: () => ({
        ...ended('loop'),
        cancel: () => void calls.push(['cancel', 'loop', undefined]),
      }),
      update: (prev, next) =>
        prev.mode === next.mode
          ? { out: () => ended('out'), in: () => ended('in') }
          : undefined,
    }),
    animator,
  });
  await controller.load(load);
  await controller.playAction({});
  expect(calls).toEqual([
    ['take', undefined, undefined],
    ['loop', 'loop', 'take'],
  ]);
  calls.length = 0;
  await controller.updateAction({ data: { text: 'B' } });
  expect(calls).toEqual([
    ['out', undefined, undefined],
    ['cancel', 'loop', undefined],
    ['mark', undefined, undefined],
    ['loop', 'loop', 'mark'],
    ['in', undefined, 'mark'],
  ]);
  calls.length = 0;
  // A retake: the takeout, then the take and its loop.
  await controller.updateAction({ data: { mode: 'b' } });
  expect(calls).toEqual([
    ['takeout', whileAnimating ? 'takeout' : undefined, undefined],
    ['cancel', 'loop', undefined],
    ['take', undefined, undefined],
    ['loop', 'loop', 'take'],
  ]);
}
