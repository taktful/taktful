import { gsap } from 'gsap';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { timelineParts } from '../src/gsap.ts';
import { failing, load, scored, works } from './failed-load.ts';

/**
 * Export with GSAP's ticker asleep, as GSAP leaves it when nothing runs. The
 * first animation made wakes it, which can run a new frame, in which GSAP puts
 * off every tween's first draw if it doesn't render its root (see
 * drawAtOnce()).
 */

/** GSAP's clock, moved on by hand: its own frames never come. */
const { idle, tick } = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  /** Time passes, and no frame. */
  const idle = () => void (now += 16);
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
const thrownBy = (run: () => void) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};
const reverting = () =>
  !!(gsap.core as unknown as { reverting(): unknown }).reverting();
const root = gsap.globalTimeline;

/** Frames until GSAP puts its ticker to sleep itself. */
const autoSleep = () => {
  const sleep = vi.spyOn(gsap.ticker, 'sleep');
  for (let i = 0; i < 300 && sleep.mock.calls.length === 0; i++) tick();
  expect(sleep).toHaveBeenCalledTimes(1);
  sleep.mockRestore();
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  expect(reverting()).toBe(false);
});

const cases = [
  ['a tween', 0, 'first'],
  ['one that moves a timeline whose setter throws too', 1, 'moved'],
] as const;

describe.each(cases)('a first draw put off: %s', (_name, index, message) => {
  /**
   * Runs `before`, loads with the failing rest state a while later, and runs
   * `after`, then frames: neither writes anything or throws.
   */
  const fails = async (before: () => unknown, after: () => void) => {
    // Made first: making an animation wakes GSAP.
    const { timelines, targets } = failing();
    await before();
    const { frame } = gsap.ticker;
    idle();
    const answer = await load(() => [
      [timelines[index], { progress: 0.5, paused: true }],
    ]);
    expect(answer).toEqual({ statusCode: 500, statusMessage: message });
    const ran = gsap.ticker.frame - frame;
    for (const target of targets) target.writes = 0;
    expect(thrownBy(after)).toBeUndefined();
    expect(frames()).toEqual([]);
    expect(targets.map(({ writes }) => writes)).toEqual([0, 0, 0, 0]);
    await works(targets, frames);
    return ran;
  };

  // resume() renders the root.
  test('GSAP went to sleep while the host had its root paused', async () => {
    root.pause();
    expect(await fails(autoSleep, () => root.resume())).toBe(1);
  });

  test('it went to sleep in a frame that export has drawn in', async () => {
    root.pause();
    const before = async () => {
      frames(1);
      const answer = await load(() => [[{ v: 0 }, { v: 1 }]]);
      expect(answer?.statusCode).toBe(200);
      gsap.ticker.sleep();
    };
    expect(await fails(before, () => root.resume())).toBe(1);
  });

  describe('a host that runs GSAP on a clock of its own', () => {
    const own = () => gsap.ticker.remove(gsap.updateRoot);
    const back = () => {
      gsap.ticker.add(gsap.updateRoot);
      gsap.updateRoot(gsap.ticker.time);
    };
    afterEach(() => void gsap.ticker.add(gsap.updateRoot));

    test('asleep', async () => {
      const before = () => {
        own();
        gsap.ticker.sleep();
      };
      expect(await fails(before, back)).toBe(1);
    });

    // updateRoot() looks every 120 frames whether to put the ticker to sleep.
    test('awake, and due to be put to sleep', async () => {
      const before = () => {
        own();
        frames(130);
      };
      expect(await fails(before, back)).toBe(0);
    });
  });
});

test('a load that draws nothing wakes GSAP, which goes to sleep again', async () => {
  const model = { v: 0 };
  const tween = gsap.to(model, { v: 1, duration: 0.1, paused: true });
  autoSleep();
  idle();
  expect((await load(() => []))?.statusCode).toBe(200);
  autoSleep();
  expect(model.v).toBe(0);
  tween.kill();
});

test('a load runs no frame of a GSAP that is awake', async () => {
  gsap.ticker.wake();
  frames(1);
  const { frame } = gsap.ticker;
  idle();
  expect((await load(() => [[{ v: 0 }, { v: 1 }]]))?.statusCode).toBe(200);
  expect(gsap.ticker.frame).toBe(frame);
});

describe("waking GSAP runs a frame of the host's that throws", () => {
  test('at load: GSAP works after', async () => {
    const target = scored('host');
    // Drawn past its start, it reverts that, in GSAP's reverting state.
    const from = { score: 10, duration: 0.1, lazy: false };
    const tween = gsap.from(target, from);
    expect(target.score).toBe(10);
    gsap.ticker.sleep();
    idle();
    const answer = await load(() => []);
    expect(answer).toEqual({ statusCode: 500, statusMessage: 'host' });
    expect(reverting()).toBe(false);
    tween.kill();
    await works([target], frames);
    autoSleep();
  });

  test('in a revert: every step of it is still taken', () => {
    const model = { v: 0 };
    const inner = gsap.timeline({ paused: true }).to(model, { v: 1 });
    const part = timelineParts.build(
      gsap.timeline().to(inner, { progress: 1, duration: 0.1, ease: 'none' })
    );
    timelineParts.toEnd(part);
    expect(model.v).toBe(1);
    const listener = () => {
      throw new Error('host');
    };
    gsap.ticker.add(listener);
    gsap.ticker.sleep();
    idle();
    const thrown = thrownBy(() => timelineParts.revert(part));
    gsap.ticker.remove(listener);
    expect(thrown).toEqual(new Error('host'));
    expect(model.v).toBe(0);
    expect(inner.parent).toBeNull();
    expect(frames()).toEqual([]);
  });
});
