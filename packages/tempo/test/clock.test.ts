import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Clock, defaultClock as DefaultClock } from '../src/clock.ts';
import { nextUp } from '../src/index.ts';

// §5.7: the default clock's frame times. The first rAF after a main-thread
// block has a stamp from early in the block; a stamp more than two frames
// older than performance.now() is replaced by a frame before it.

// The default clocks share their frame measuring, so each test loads its
// own clock module.
let defaultClock: typeof DefaultClock;
beforeEach(async () => {
  vi.resetModules();
  ({ defaultClock } = await import('../src/clock.ts'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * The default clock on a fake rAF and performance.now: `frame(stamp, now)`
 * runs one frame's rAF callbacks with `stamp` at `now` and returns the time
 * handed to the first subscription, performance.now() moving on by `step`
 * after each callback (a player's write); `subscribe()` adds one, whose
 * times `frame` puts in the list it returns.
 */
function fakeFrames(): {
  frame: (stamp: number, now: number, step?: number) => number;
  subscribe: () => number[];
  stop: () => void;
} {
  let pending: FrameRequestCallback[] = [];
  let now = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    pending.push(cb);
    return pending.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const handed: number[] = [];
  const stop = defaultClock().frame((t) => handed.push(t));
  return {
    frame(stamp, at, step = 0) {
      now = at;
      const cbs = pending;
      pending = [];
      const n = handed.length;
      for (const cb of cbs) {
        cb(stamp);
        now += step;
      }
      expect(handed.length).toBe(n + 1);
      return handed[n]!;
    },
    subscribe() {
      const mine: number[] = [];
      defaultClock().frame((t) => mine.push(t));
      return mine;
    },
    stop,
  };
}

/** Runs `count` frames `interval` apart from 0, each `age` ms late. */
function steady(
  f: ReturnType<typeof fakeFrames>,
  interval: number,
  count: number,
  age = 2
): number {
  let stamp = 0;
  for (let i = 0; i < count; i++) {
    stamp = i * interval;
    expect(f.frame(stamp, stamp + age)).toBe(stamp);
  }
  return stamp;
}

describe("the default clock's frame times", () => {
  test('a fresh stamp is kept', () => {
    const f = fakeFrames();
    steady(f, 1000 / 60, 20, 6);
  });

  test('a stamp from early in a 200 ms block is replaced by a frame before performance.now()', () => {
    const f = fakeFrames();
    const last = steady(f, 1000 / 60, 10);
    // The block starts 3 ms after the last frame; the next vsync's stamp is
    // from inside it, and its callback runs when it ends.
    const stamp = last + 1000 / 60;
    expect(f.frame(stamp, last + 203)).toBe(last + 203 - 1000 / 60);
    // The next frame's stamp is fresh again, and kept.
    expect(f.frame(last + 210, last + 212)).toBe(last + 210);
  });

  test.each([
    ['50 Hz', 20],
    ['59.94 Hz', 1001 / 60],
    ['60 Hz', 1000 / 60],
    ['120 Hz', 1000 / 120],
  ])(
    'at %s the threshold is two frames: an older stamp is replaced, one at it is kept',
    (_, interval) => {
      const f = fakeFrames();
      steady(f, interval, 10);
      const stamps = Array.from({ length: 12 }, (_, i) => i * interval);
      // A frame is the median of the last 8 intervals, which is the
      // display's interval up to rounding.
      const frame = (k: number) => {
        const seen = stamps.slice(k - 8, k + 1);
        const intervals = seen.slice(1).map((s, i) => s - seen[i]!);
        const sorted = intervals.sort((x, y) => x - y);
        const median = (sorted[3]! + sorted[4]!) / 2;
        expect(median).toBeCloseTo(interval, 9);
        return median;
      };
      // Exactly two frames old: kept.
      expect(f.frame(stamps[10]!, stamps[10]! + 2 * frame(10))).toBe(
        stamps[10]
      );
      // The next double past two frames: replaced, a frame before now.
      const now = nextUp(stamps[11]! + 2 * frame(11));
      expect(f.frame(stamps[11]!, now)).toBe(now - frame(11));
    }
  );

  test('before two stamps are seen a frame is 20 ms: 40 ms old is kept', () => {
    const f = fakeFrames();
    expect(f.frame(1000, 1040)).toBe(1000);
  });

  test('before two stamps are seen a frame is 20 ms: 41 ms old is replaced (Sol, round 3)', () => {
    // Each test loads its own clock module: no interval seen yet.
    const f = fakeFrames();
    expect(f.frame(1000, 1041)).toBe(1041 - 20);
  });

  test('a stamp below the last starts the measuring over', () => {
    const f = fakeFrames();
    steady(f, 1000 / 120, 10);
    // A new timeline from 0: no intervals, a frame of 20 ms, so 39 ms old
    // is kept (the 120 Hz frame would replace it), and the times start
    // again below the last.
    expect(f.frame(0, 39)).toBe(0);
    // One interval, 5 ms: 41 ms old is replaced, a frame before now.
    expect(f.frame(5, 46)).toBe(41);
  });

  test('throttled rAF at 30 Hz keeps its stamps, and a frame there is 20 ms', () => {
    const f = fakeFrames();
    const last = steady(f, 1000 / 30, 20, 8);
    const stamp = last + 1000 / 30;
    expect(f.frame(stamp, stamp + 40)).toBe(stamp);
    expect(f.frame(stamp + 1000 / 30, stamp + 1000 / 30 + 41)).toBe(
      stamp + 1000 / 30 + 21
    );
  });

  test('the long intervals of a run of blocks do not lengthen a frame', () => {
    const f = fakeFrames();
    let last = steady(f, 1000 / 60, 3);
    // Every frame comes 200 ms after the last, at the end of a block, with
    // a stamp from its start.
    for (let i = 0; i < 20; i++) {
      const stamp = last + 1000 / 60;
      const now = last + 200;
      // The intervals become 200 ms; a frame stays between the display's
      // and 20 ms, so the time is at most 20 ms before now.
      const t = f.frame(stamp, now);
      expect(t).toBeGreaterThanOrEqual(now - 20);
      expect(t).toBeLessThanOrEqual(now - 1000 / 60);
      last = now;
    }
  });

  test('a stray short interval does not shorten a frame', () => {
    const f = fakeFrames();
    const last = steady(f, 1000 / 60, 10);
    // A stamp 1 ms after the last: one short interval among 8.
    expect(f.frame(last + 1, last + 2)).toBe(last + 1);
    // 25 ms old is under two 60 Hz frames: kept.
    const stamp = last + 1 + 1000 / 60;
    expect(f.frame(stamp, stamp + 25)).toBe(stamp);
  });

  test("jitter at 60 Hz with one short interval keeps every stamp (Sol's trace)", () => {
    const f = fakeFrames();
    steady(f, 1000 / 60, 10);
    const base = 1000;
    // Intervals of 12–21 ms, stamps 23–25 ms old.
    for (const [stamp, age] of [
      [base, 23],
      [base + 12, 25],
      [base + 33, 23],
      [base + 50, 23],
    ] as const) {
      expect(f.frame(stamp, stamp + age)).toBe(stamp);
    }
  });

  test('a frame is at least 1000/240 ms', () => {
    const f = fakeFrames();
    let stamp = steady(f, 1000 / 60, 10);
    // Most of the last 8 intervals are 1 ms: the median is 1 ms.
    for (let i = 0; i < 6; i++) {
      stamp += 1;
      expect(f.frame(stamp, stamp + 1)).toBe(stamp);
    }
    // 8 ms old is under two 240 Hz frames: kept.
    stamp += 1;
    expect(f.frame(stamp, stamp + 8)).toBe(stamp);
    // Past two 240 Hz frames: replaced.
    stamp += 1;
    const now = nextUp(stamp + 2000 / 240);
    expect(f.frame(stamp, now)).toBe(now - 1000 / 240);
  });

  test('a frame is measured from the last 8 intervals only', () => {
    const f = fakeFrames();
    let stamp = steady(f, 1000 / 60, 10);
    // More short intervals than the 9 normal ones before them.
    for (let i = 0; i < 20; i++) {
      stamp += 1;
      f.frame(stamp, stamp + 1);
    }
    // With 4 normal intervals, 4 of the last 8 are 1 ms: the median is
    // their mean, so 20 ms old is replaced a median before now. With 7
    // intervals the median would be 16.7 ms (kept), with 9 1 ms (the
    // floor): this pins 8.
    for (let i = 0; i < 3; i++) {
      stamp += 1000 / 60;
      f.frame(stamp, stamp + 2);
    }
    stamp += 1000 / 60;
    expect(f.frame(stamp, stamp + 20)).toBeCloseTo(
      stamp + 20 - (1 + 1000 / 60) / 2,
      9
    );
    // 4 more and the short ones are gone: 20 ms old is kept.
    for (let i = 0; i < 3; i++) {
      stamp += 1000 / 60;
      f.frame(stamp, stamp + 2);
    }
    stamp += 1000 / 60;
    expect(f.frame(stamp, stamp + 20)).toBe(stamp);
  });

  test('a frame is the mean of the two middle intervals when there are 8', () => {
    const f = fakeFrames();
    let stamp = 0;
    f.frame(stamp, stamp + 1);
    // Intervals of 10 and 20 ms, four each: the median is 15 ms, so 31 ms
    // old is replaced and 30 ms kept (the upper median, 20, keeps both).
    for (const d of [10, 20, 10, 20, 10, 20, 10, 20]) {
      stamp += d;
      f.frame(stamp, stamp + 1);
    }
    stamp += 15;
    expect(f.frame(stamp, stamp + 30)).toBe(stamp);
    stamp += 15;
    expect(f.frame(stamp, stamp + 31)).toBe(stamp + 31 - 15);
  });

  test('equal stamps add no interval', () => {
    const f = fakeFrames();
    let stamp = steady(f, 1000 / 60, 10);
    // Equal stamps in a row, as Chromium hands a new loop's first two
    // callbacks: no interval of 0, which would make a frame 1000/240 ms.
    for (let i = 0; i < 6; i++) f.frame(stamp, stamp + 1);
    stamp += 1000 / 60;
    expect(f.frame(stamp, stamp + 10)).toBe(stamp);
  });

  test('a shorter stall after a long one is judged by the display, not the stall', () => {
    const f = fakeFrames();
    const last = steady(f, 1000 / 60, 10);
    const replaced = last + 203 - 1000 / 60;
    expect(f.frame(last + 1000 / 60, last + 203)).toBe(replaced);
    let stamp = last + 213;
    expect(f.frame(stamp, stamp + 2)).toBe(stamp);
    // A stamp 36 ms old: past two 60 Hz frames (33.3), under 40 ms.
    stamp += 1000 / 60;
    expect(f.frame(stamp, stamp + 36)).toBe(stamp + 36 - 1000 / 60);
  });

  test('the rAF after a replaced stamp moves on a frame, keeping its stamp (Opus, round 2)', () => {
    const f = fakeFrames();
    const last = steady(f, 1000 / 60, 10);
    const end = last + 203;
    expect(f.frame(last + 1000 / 60, end)).toBe(end - 1000 / 60);
    // The next rAF comes 1.5 ms later with the vsync stamp from the end of
    // the block: kept, about a frame after the replaced time.
    expect(f.frame(end - 4, end + 1.5)).toBe(end - 4);
    // Then fresh stamps are kept.
    expect(f.frame(end + 12.7, end + 14)).toBe(end + 12.7);
  });

  test('a rising stamp at or below a time handed gets performance.now() (Sol, round 2)', () => {
    const f = fakeFrames();
    const last = steady(f, 1000 / 60, 10);
    const end = last + 203;
    const replaced = end - 1000 / 60;
    expect(f.frame(last + 1000 / 60, end)).toBe(replaced);
    // A stamp equal to the replaced time, not a repeat of it.
    expect(f.frame(replaced, end + 1.5)).toBe(end + 1.5);
    // Below it: performance.now() again.
    expect(f.frame(replaced + 1, end + 3)).toBe(end + 3);
  });

  test('the time never goes below the last one handed', () => {
    const f = fakeFrames();
    const last = steady(f, 1000 / 60, 10);
    const end = last + 203;
    const replaced = end - 1000 / 60;
    expect(f.frame(last + 1000 / 60, end)).toBe(replaced);
    // A stamp before the replaced time, and performance.now() too (it can't
    // be on a page; a fake clock can): the replaced time.
    expect(f.frame(replaced - 4, replaced - 2)).toBe(replaced);
  });

  test('four stalls among the last 8 intervals make a frame 20 ms, so a threshold of 40 ms (Sol, round 2)', () => {
    const f = fakeFrames();
    let stamp = steady(f, 1000 / 60, 10);
    // Alone, a stamp 36 ms old is replaced.
    stamp += 1000 / 60;
    expect(f.frame(stamp, stamp + 36)).toBe(stamp + 36 - 1000 / 60);
    // After four stalls among the last 8 intervals, it is kept.
    const g = fakeFrames();
    let t = steady(g, 1000 / 60, 10);
    for (let i = 0; i < 4; i++) {
      t += 200;
      g.frame(t, t + 1);
    }
    t += 1000 / 60;
    expect(g.frame(t, t + 36)).toBe(t);
  });

  test('a stamp seen again is judged again when its time is stale (Sol, round 2)', () => {
    const f = fakeFrames();
    steady(f, 1000 / 60, 10);
    const g = f.subscribe();
    // A 200 ms block in the first subscription's callback: the second gets
    // a frame before performance.now(), not the first's time.
    const stamp = 10 * (1000 / 60);
    expect(f.frame(stamp, stamp + 2, 200)).toBe(stamp);
    expect(g).toEqual([stamp + 202 - 1000 / 60]);
    // The same stamp handed again a frame later, fresh: the same time.
    expect(f.frame(stamp, stamp + 210, 0)).toBe(stamp + 202 - 1000 / 60);
  });

  test('a stamp seen again is judged from when it was judged, not from its time (Opus, round 3)', () => {
    const f = fakeFrames();
    steady(f, 1000 / 60, 10);
    const g = f.subscribe();
    // Stamps 25 ms old (kept), the second subscription called 9 ms after
    // the first: 34 ms after its stamp, but 9 ms after it was judged.
    let stamp = 9 * (1000 / 60);
    for (let i = 0; i < 6; i++) {
      stamp += 1000 / 60;
      expect(f.frame(stamp, stamp + 25, 9)).toBe(stamp);
      expect(g.at(-1)).toBe(stamp);
    }
  });

  test('a stamp seen again is judged again once its time is more than three frames old (Sol, round 4)', () => {
    const f = fakeFrames();
    steady(f, 1000 / 60, 10);
    const g = f.subscribe();
    // A stamp 31 ms old (kept), the second subscription 25 ms later: 56 ms
    // after the stamp, past three frames (50 ms), though only 25 ms after
    // it was judged.
    const stamp = 10 * (1000 / 60);
    expect(f.frame(stamp, stamp + 31, 25)).toBe(stamp);
    expect(g.at(-1)).toBeCloseTo(stamp + 56 - 1000 / 60, 9);
  });

  test('a stamp seen again just under three frames old is kept (Opus, round 5)', () => {
    const f = fakeFrames();
    steady(f, 1000 / 60, 10);
    const g = f.subscribe();
    // 31 ms old and 18 ms later, 49 ms: kept (this pins three, not 2.5).
    const stamp = 10 * (1000 / 60);
    expect(f.frame(stamp, stamp + 31, 18)).toBe(stamp);
    expect(g.at(-1)).toBe(stamp);
  });

  test('every subscription gets the same time in a frame, and shares the measuring', () => {
    const f = fakeFrames();
    steady(f, 1000 / 120, 10);
    // A subscription made now has the 120 Hz frame: 20 ms old is replaced.
    const g = f.subscribe();
    const stamp = 9 * (1000 / 120) + 1000 / 120;
    const first = stamp + 20 - 1000 / 120;
    expect(f.frame(stamp, stamp + 20, 3)).toBe(first);
    expect(g).toEqual([first]);
    // A replaced stamp: the second subscription, called 3 ms later, gets
    // the first's time, not its own.
    const next = stamp + 200;
    const second = next + 150 - 1000 / 120;
    expect(f.frame(next, next + 150, 3)).toBe(second);
    expect(g).toEqual([first, second]);
  });
});

describe("the default clock's timeouts", () => {
  // setTimeout fires a delay over 2^31 - 1 ms at once (issue 1, item 30).
  const DAY = 86_400_000;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'performance'],
    });
    // No frames: what is written after a play is the timeout's.
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('a timeout over 2^31 - 1 ms away fires at its time, not at once', () => {
    const clock = defaultClock();
    const at = clock.now() + 2 ** 31 + 1000;
    const cb = vi.fn();
    clock.timeout(at, cb);
    vi.advanceTimersByTime(1);
    expect(cb).not.toHaveBeenCalled();
    vi.advanceTimersByTime(at - clock.now() - 1);
    expect(cb).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  test('a long timeout can be cancelled after its first wait', () => {
    const clock = defaultClock();
    const cb = vi.fn();
    const cancel = clock.timeout(clock.now() + 3 * 2 ** 31, cb);
    vi.advanceTimersByTime(2 ** 31);
    cancel();
    vi.advanceTimersByTime(3 * 2 ** 31);
    expect(cb).not.toHaveBeenCalled();
  });

  test('a long timeout can be cancelled on its last wait', () => {
    const clock = defaultClock();
    const cb = vi.fn();
    const cancel = clock.timeout(clock.now() + 2 ** 31 + 1000, cb);
    vi.advanceTimersByTime(2 ** 31);
    cancel();
    vi.advanceTimersByTime(2000);
    expect(cb).not.toHaveBeenCalled();
  });

  test('a timeout at a fractional time fires at it, not before (setTimeout drops the fraction)', () => {
    const clock = defaultClock();
    const cb = vi.fn();
    const at = clock.now() + 1000.75;
    clock.timeout(at, cb);
    vi.advanceTimersByTime(1000);
    expect(clock.now()).toBeLessThan(at);
    expect(cb).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  test('a timeout at a past or NaN time fires on the next turn, not during the call', () => {
    const clock = defaultClock();
    const past = vi.fn();
    const nan = vi.fn();
    clock.timeout(clock.now() - 5, past);
    clock.timeout(Number.NaN, nan);
    expect(past).not.toHaveBeenCalled();
    expect(nan).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(past).toHaveBeenCalledTimes(1);
    expect(nan).toHaveBeenCalledTimes(1);
  });

  test('a 30-day playback does not end at once, and ends at its end', async () => {
    const { createPlayer, to } = await import('../src/index.ts');
    const o = { x: 0 };
    createPlayer().play(to(o, { x: 1, duration: 30 * DAY }));
    vi.advanceTimersByTime(1);
    expect(o.x).toBe(0);
    vi.advanceTimersByTime(30 * DAY - 2);
    expect(o.x).toBe(0);
    vi.advanceTimersByTime(1);
    expect(o.x).toBe(1);
  });
});

describe("the player's long waits, on a clock built on plain setTimeout", () => {
  // A custom clock need not chain waits over 2^31 - 1 ms: the player does
  // (issue 1, item 32).
  const DAY = 86_400_000;
  const LONGEST = 2 ** 31 - 1;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'performance'],
    });
  });

  afterEach(() => {
    // Spies on the fake timers go first, or restoring them puts a fake back.
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /**
   * A clock whose `timeout` is setTimeout as browsers have it: a delay over
   * 2^31 - 1 ms fires at once, or, with `refuses`, throws. No frames.
   * `offset` is added to its time (a fraction, as performance.now() has).
   */
  const plainClock = (refuses: boolean, offset = 0): Clock => ({
    now: () => performance.now() + offset,
    frame: () => () => {},
    timeout(at, cb) {
      let delay = Math.max(0, at - (performance.now() + offset));
      if (delay > LONGEST) {
        if (refuses) throw new RangeError(`setTimeout: ${delay} ms`);
        delay = 1;
      }
      const id = setTimeout(cb, delay);
      return () => clearTimeout(id);
    },
  });

  for (const [what, refuses] of [
    ['fires a long wait at once', false],
    ['refuses a long wait', true],
  ] as const) {
    test(`a 30-day playback plays to its end and ends at it, on a clock that ${what}`, async () => {
      const { createPlayer, to } = await import('../src/index.ts');
      const player = createPlayer({ clock: plainClock(refuses) });
      const o = { x: 0 };
      const start = performance.now();
      const pb = player.play(to(o, { x: 1, duration: 30 * DAY }));
      const ended = vi.fn();
      void player.after(pb, ended);
      const later = vi.fn();
      void player.after(start + 40 * DAY, later);
      vi.advanceTimersByTime(1);
      expect(o.x).toBe(0);
      vi.advanceTimersByTime(30 * DAY - 2);
      expect(o.x).toBe(0);
      expect(pb.state).toBe('running');
      expect(ended).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(o.x).toBe(1);
      expect(pb.state).toBe('ended');
      expect(ended).toHaveBeenCalledWith(start + 30 * DAY);
      vi.advanceTimersByTime(10 * DAY - 1);
      expect(later).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(later).toHaveBeenCalledWith(start + 40 * DAY);
      expect(vi.getTimerCount()).toBe(0);
    });
  }

  test('a playback cancelled mid-chain stops there, and so does an after() at a time when the player is disposed mid-chain', async () => {
    const { createPlayer, to } = await import('../src/index.ts');
    const player = createPlayer({ clock: plainClock(false) });
    const o = { x: 0 };
    const start = performance.now();
    const pb = player.play(to(o, { x: 1, duration: 90 * DAY }));
    const later = vi.fn();
    void player.after(start + 90 * DAY, later);
    // Past the first wait, into the second.
    vi.advanceTimersByTime(30 * DAY);
    expect(vi.getTimerCount()).toBe(2);
    pb.cancel();
    expect(pb.state).toBe('cancelled');
    const frozen = o.x;
    expect(frozen).toBeGreaterThan(0);
    expect(frozen).toBeLessThan(1);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(30 * DAY);
    player.dispose();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60 * DAY);
    expect(o.x).toBe(frozen);
    expect(later).not.toHaveBeenCalled();
  });

  test('a step is never further off than 2^31 - 1 ms on a clock whose time has a fraction', async () => {
    // now + (2^31 - 1) - now rounds to just over 2^31 - 1 for many fractions.
    const { createPlayer, to } = await import('../src/index.ts');
    for (const offset of [0.123, 100.123, 0.1, 1e6 + 0.7]) {
      const player = createPlayer({ clock: plainClock(true, offset) });
      const o = { x: 0 };
      const pb = player.play(to(o, { x: 1, duration: 30 * DAY }));
      void player.after(pb, () => {});
      vi.advanceTimersByTime(30 * DAY);
      expect(o.x).toBe(1);
      player.dispose();
    }
  });

  test("defaultClock()'s timeout never asks setTimeout for more than 2^31 - 1 ms when the time has a fraction", () => {
    const real = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => real() + 100.123);
    const delays: number[] = [];
    const set = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      cb: () => void,
      ms?: number
    ) => {
      delays.push(ms ?? 0);
      return set(cb, ms);
    }) as typeof setTimeout);
    const fired = vi.fn();
    defaultClock().timeout(performance.now() + 30 * DAY, fired);
    vi.advanceTimersByTime(30 * DAY);
    expect(fired).toHaveBeenCalledOnce();
    expect(Math.max(...delays)).toBeLessThanOrEqual(LONGEST);
  });
});
