import { gsap } from 'gsap';
import { expect, test, vi } from 'vitest';
import { failing, load, withoutRepair, works } from './failed-load.ts';

withoutRepair();

/**
 * A load() that fails before GSAP has rendered its first frame, in which it
 * puts off every tween's first draw (see drawAtOnce()). In a file of its own:
 * GSAP has a first frame once.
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

test('a rest state that fails leaves no first draw for the first frame', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { timelines, targets } = failing();
  expect(gsap.ticker.frame).toBe(0);
  const answers = [];
  for (const timeline of timelines) {
    answers.push(
      await load(() => [[timeline, { progress: 0.5, paused: true }]])
    );
  }
  expect(gsap.ticker.frame).toBe(0);
  expect(answers.map((answer) => answer?.statusCode)).toEqual([500, 500]);
  for (const target of targets) target.writes = 0;
  expect(frames()).toEqual([]);
  expect(targets.map(({ writes }) => writes)).toEqual([0, 0, 0, 0]);
  await works(targets, frames);
});
