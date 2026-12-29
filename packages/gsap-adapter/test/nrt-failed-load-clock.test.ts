import { gsap } from 'gsap';
import { afterEach, expect, test, vi } from 'vitest';
import { failing, load, withoutRepair, works } from './failed-load.ts';

withoutRepair();

/**
 * A load() that fails on a host that runs GSAP on a clock of its own, with
 * ticker.sleep() as a listener so that GSAP's own frames stop, on the real
 * clock. In a file of its own: nrt-failed-load-asleep.test.ts moves the clock
 * on by hand.
 */

vi.hoisted(() => void vi.stubGlobal('requestAnimationFrame', () => 0));

const pass = (ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end);
};
const { ticker, updateRoot } = gsap;
const frames = () => {
  const thrown: unknown[] = [];
  for (let i = 0; i < 5; i++) {
    pass(5);
    try {
      ticker.tick();
    } catch (error) {
      thrown.push(error);
    }
  }
  return thrown;
};
/** Work of the host's in each frame, so that time passes in it. */
const work = () => pass(1);

afterEach(() => {
  vi.restoreAllMocks();
  ticker.remove(work);
  ticker.remove(ticker.sleep);
  ticker.add(updateRoot);
});

test.each([
  ['a tween', 0, 'first'],
  ['one that moves a timeline whose setter throws too', 1, 'moved'],
] as const)(
  'a first draw put off: %s, with ticker.sleep() as a listener',
  async (_name, index, message) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { timelines, targets } = failing();
    ticker.remove(updateRoot);
    ticker.add(work);
    ticker.add(ticker.sleep);
    ticker.sleep();
    pass(16);
    const { frame } = ticker;
    const answer = await load(() => {
      pass(6);
      return [[timelines[index], { progress: 0.5, paused: true }]];
    });
    expect(answer).toEqual({ statusCode: 500, statusMessage: message });
    expect(ticker.frame - frame).toBeGreaterThan(1);
    ticker.remove(work);
    ticker.remove(ticker.sleep);
    ticker.add(updateRoot);
    for (const target of targets) target.writes = 0;
    // The host's own.
    updateRoot(ticker.time);
    expect(frames()).toEqual([]);
    expect(targets.map(({ writes }) => writes)).toEqual([0, 0, 0, 0]);
    await works(targets, frames);
  }
);
