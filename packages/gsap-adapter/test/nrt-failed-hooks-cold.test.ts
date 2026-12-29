import { gsap } from 'gsap';
import { expect, test, vi } from 'vitest';
import {
  element,
  failing,
  loadExport,
  withoutRepair,
  works,
} from './failed-load.ts';

withoutRepair();

/**
 * Hooks that fail before GSAP has rendered its first frame, in which it puts
 * off every tween's first draw (see drawAtOnce()). In a file of its own: GSAP
 * has a first frame once.
 */

/** GSAP's clock, moved on 16 ms by hand: its own frames never come. */
const tick = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  return () => {
    now += 16;
    gsap.ticker.tick();
  };
});
const frames = () => {
  const thrown: unknown[] = [];
  for (let i = 0; i < 15; i++) {
    try {
      tick();
    } catch (error) {
      thrown.push(error);
    }
  }
  return thrown;
};

test('a hook that fails leaves no first draw for the first frame', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const made = ['setup', 'build', 'prepare', 'render', 'reset'].map((hook) => {
    const { timelines, targets } = failing();
    const act = () => void timelines[0].progress(0.5);
    const graphic = element(() => {
      if (hook === 'setup') act();
      return { render() {}, takeout: () => gsap.timeline(), [hook]: act };
    });
    return { graphic, targets };
  });
  const later = ['prepare', 'seek', 'teardown'].map((hook) => {
    const { timelines, targets } = failing();
    const state = { on: false };
    const graphic = element(() => ({
      render() {},
      takeout: () => gsap.timeline(),
      [hook]: () => void (state.on && timelines[0].progress(0.5)),
    }));
    return { graphic, targets, state };
  });
  expect(gsap.ticker.frame).toBe(0);
  for (const { graphic } of made) {
    expect(await loadExport(graphic)).toMatchObject({ statusMessage: 'first' });
  }
  for (const { graphic, state } of later) {
    expect((await loadExport(graphic))?.statusCode ?? 200).toBe(200);
    state.on = true;
  }
  const [prepare, seek, teardown] = later.map(({ graphic }) => graphic);
  await expect(
    prepare!.setActionsSchedule!({
      schedule: [
        {
          timestamp: 0,
          action: { type: 'updateAction', params: { data: { text: 'B' } } },
        },
      ],
    } as never)
  ).rejects.toThrow('first');
  expect(await seek!.goToTime!({ timestamp: 0 })).toMatchObject({
    statusMessage: 'first',
  });
  expect(await teardown!.dispose({})).toMatchObject({ statusMessage: 'first' });
  expect(gsap.ticker.frame).toBe(0);
  const targets = [...made, ...later].flatMap((one) => one.targets);
  for (const target of targets) target.writes = 0;
  expect(frames()).toEqual([]);
  expect(targets.map(({ writes }) => writes)).toEqual(targets.map(() => 0));
  await works(targets, frames);
});
