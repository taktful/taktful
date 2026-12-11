import { TempoError, report } from './errors.ts';

/** Milliseconds on an absolute, monotonic clock. */
export type Ms = number;

/**
 * The clock a live player runs on (§5.7). It is owned by the caller: the
 * library has no global ticker (R7).
 */
export interface Clock {
  /** Absolute, monotonic time. */
  now(): Ms;
  /** Calls `cb` on every frame, with the frame's time, until unsubscribed. */
  frame(cb: (now: Ms) => void): () => void;
  /**
   * Calls `cb` at `at`, not before; must not run between a frame callback
   * and its paint. The player never asks for a wait further off than
   * setTimeout's 2^31 - 1 ms: it chains longer ones itself, so a clock built
   * on plain setTimeout needn't (`defaultClock()`'s `timeout` chains them
   * too, for other callers).
   */
  timeout(at: Ms, cb: () => void): () => void;
  /** The next time after t; default: the next double. */
  next?(t: Ms): Ms;
  /**
   * Called after the paint, ahead of waiting timers and messages; default: a
   * task posted to run first (`postFirst`). Input events can still run
   * before it (§5.7).
   */
  afterFrame?(cb: () => void): void;
  /**
   * Calls `cb` in an idle period, with the milliseconds left in it, and
   * returns a cancel function. Optional, and only for work that gives the
   * same values done or not (a morph's pairing, §5.12): a clock without it
   * gets no idle work. The default clock's uses `requestIdleCallback` where
   * it exists.
   */
  idle?(cb: (remaining: () => Ms) => void): () => void;
  /**
   * Whether the clock follows real time, read once when a player is made:
   * a target that draws on the page's own clock, such as a media target,
   * plays along with a real clock and seeks each frame on one that is not
   * (§5.7). Absent means real time; a clock a test moves by hand, or one
   * that runs faster than real time, says `false`.
   */
  readonly realTime?: boolean;
}

const buffer = new DataView(new ArrayBuffer(8));

/** The next representable double after t. */
export function nextUp(t: number): number {
  if (Number.isNaN(t) || t === Infinity) return t;
  if (t === 0) return Number.MIN_VALUE;
  buffer.setFloat64(0, t);
  let bits = buffer.getBigUint64(0);
  bits = t > 0 ? bits + 1n : bits - 1n;
  buffer.setBigUint64(0, bits);
  return buffer.getFloat64(0);
}

interface PostTaskScheduler {
  postTask(cb: () => void, options: { priority: string }): Promise<unknown>;
}

/**
 * Posts `cb` as a task to run ahead of waiting timers, messages and
 * `user-visible` tasks (§5.7): a `user-blocking` `scheduler.postTask` where
 * it exists. It does not run ahead of everything: Chromium runs input
 * events first, an earlier `user-blocking` task stays ahead of it, and so
 * can a `scheduler.yield()` continuation inside one. Where `postTask` is
 * missing, throws, or rejects without running `cb` (a polyfill), the
 * fallback is a `MessageChannel` message, which runs after a task queued
 * before it, such as a timer set by an earlier rAF callback in the same
 * frame or one due before the frame. `cb` runs once on every path.
 */
export function postFirst(cb: () => void): void {
  let ran = false;
  const once = () => {
    if (ran) return;
    ran = true;
    cb();
  };
  const scheduler = (globalThis as { scheduler?: Partial<PostTaskScheduler> })
    .scheduler;
  if (typeof scheduler?.postTask === 'function') {
    let posted: Promise<unknown> | undefined;
    try {
      posted = scheduler.postTask(once, { priority: 'user-blocking' });
    } catch {
      // A polyfill that refuses the call: post the message instead.
      postMessage(once);
      return;
    }
    if (typeof posted?.then === 'function')
      posted.then(undefined, (e: unknown) => {
        report(e);
        // Refused without running (a polyfill): post the message instead.
        if (!ran) postMessage(once);
      });
    return;
  }
  postMessage(once);
}

function postMessage(cb: () => void): void {
  if (typeof MessageChannel !== 'undefined') {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      cb();
    };
    ch.port2.postMessage(null);
  } else {
    setTimeout(cb, 0);
  }
}

/** The longest delay setTimeout keeps (longer ones fire at once, ms). */
const LONGEST_TIMEOUT = 2 ** 31 - 1;

/**
 * `clock.timeout(at, cb)` as a run of waits of at most 2^31 - 1 ms (24.8
 * days), each set from `clock.now()` until `at` is that close: a clock built
 * on setTimeout fires a longer one at once. A wait that close is one plain
 * call. The returned function cancels the wait in progress.
 */
export function chainTimeout(
  clock: Pick<Clock, 'now' | 'timeout'>,
  at: Ms,
  cb: () => void
): () => void {
  let cancelled = false;
  let cancel = () => {};
  const step = () => {
    if (cancelled) return;
    // 1 ms short: now() + LONGEST_TIMEOUT - now() can round to just over it.
    const stop = clock.now() + (LONGEST_TIMEOUT - 1);
    cancel = at > stop ? clock.timeout(stop, step) : clock.timeout(at, cb);
  };
  step();
  return () => {
    cancelled = true;
    cancel();
  };
}

/** A 50 Hz frame, the longest frame `frameTime` measures with (ms). */
const LONGEST_FRAME = 20;
/** A 240 Hz frame, the shortest frame `frameTime` measures with (ms). */
const SHORTEST_FRAME = 1000 / 240;
/** How many intervals between stamps `frameTime` measures a frame from. */
const INTERVALS = 8;

/**
 * What the default clocks share (§5.7): the last intervals between rising
 * rAF stamps, the frame measured from them, the last stamp, the time
 * decided for it and the latest time handed. Every subscription in a frame
 * gets one stamp, so they share one decision and the same time.
 */
const frames = {
  intervals: [] as number[],
  frame: LONGEST_FRAME,
  stamp: NaN,
  time: NaN,
  /** `performance.now()` when the stamp was last judged. */
  at: NaN,
  latest: -Infinity,
};

/** The median of the intervals, between a 240 Hz frame and a 50 Hz one. */
function measuredFrame(intervals: readonly number[]): Ms {
  if (intervals.length === 0) return LONGEST_FRAME;
  const sorted = [...intervals].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  const median =
    sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.max(SHORTEST_FRAME, Math.min(LONGEST_FRAME, median));
}

/**
 * The default clock's time for a rAF stamp (§5.7). The first rAF after a
 * main-thread block has a stamp from early in the block, so a stamp more
 * than two frames older than `performance.now()` is replaced by a frame
 * before `performance.now()`: the rAF that often follows 1–2 ms later,
 * with the vsync stamp from the end of the block, then keeps its stamp, a
 * frame on. A rising stamp at or below a time already handed is replaced
 * by `performance.now()`, so the time is not repeated. A stamp seen again
 * (another subscription's callback in the frame, or a stamp the browser
 * hands twice) gets the time decided for it, unless more than two frames
 * have passed since it was judged or the time is more than three frames
 * old, where it is judged again: a block in one player's callback does not
 * leave the next with a stale time. A frame is the median of the last 8
 * intervals between rising stamps, between a 240 Hz frame and a 50 Hz one: the median, so neither a block's long
 * interval nor a stray short one is taken for a frame; at most 20 ms, so a
 * run of blocks, a throttled rAF or the first stamp (no interval yet)
 * can't make it longer than the slowest broadcast rate's; at least
 * 1000/240 ms. A throttled rAF calls back soon after its stamp, which is
 * kept. A stamp below the last (a new timeline, as a test's fake rAF
 * starts) starts the measuring over.
 */
function frameTime(stamp: Ms): Ms {
  const now = performance.now();
  if (stamp === frames.stamp) {
    // Judged again when more than two frames have passed since it was
    // judged, not since its time: a kept stamp can be nearly two frames
    // old, and slow writes in a busy frame would split the players. And
    // when its time is more than three frames old, so no player is handed
    // a time more than three frames old.
    if (
      now - frames.at > 2 * frames.frame ||
      now - frames.time > 3 * frames.frame
    ) {
      frames.time = Math.max(now - frames.frame, frames.latest);
      frames.latest = frames.time;
      frames.at = now;
    }
    return frames.time;
  }
  const { intervals } = frames;
  if (stamp < frames.stamp) {
    intervals.length = 0;
    frames.latest = -Infinity;
  } else if (stamp > frames.stamp) {
    intervals.push(stamp - frames.stamp);
    if (intervals.length > INTERVALS) intervals.shift();
  }
  const frame = measuredFrame(intervals);
  const time =
    now - stamp > 2 * frame
      ? Math.max(now - frame, frames.latest)
      : stamp <= frames.latest
        ? Math.max(now, frames.latest)
        : stamp;
  frames.frame = frame;
  frames.stamp = stamp;
  frames.time = time;
  frames.at = now;
  frames.latest = Math.max(frames.latest, time);
  return time;
}

/**
 * performance.now, requestAnimationFrame (its stamps through `frameTime`)
 * and setTimeout; after the paint, a task that runs ahead of waiting timers
 * and messages (`postFirst`).
 */
export function defaultClock(): Clock {
  const now = () => performance.now();
  // A wait of at most 2^31 - 1 ms (`chainTimeout`; `wait`'s cap is only a
  // guard). setTimeout drops a delay's fraction: a wait is a run of whole-ms
  // waits, each set for what is left, and the callback runs only once the
  // time has come (a NaN time at once).
  const timeout = (at: Ms, cb: () => void): (() => void) => {
    let id: ReturnType<typeof setTimeout>;
    const wait = () => Math.min(LONGEST_TIMEOUT, Math.ceil(at - now()));
    const step = () => {
      if (!(at - now() > 0)) return cb();
      id = setTimeout(step, wait());
    };
    id = setTimeout(step, Math.max(0, wait()) || 0);
    return () => clearTimeout(id);
  };
  return {
    now,
    frame(cb) {
      let active = true;
      let id = 0;
      const tick = (stamp: number) => {
        if (!active) return;
        id = requestAnimationFrame(tick);
        cb(frameTime(stamp));
      };
      id = requestAnimationFrame(tick);
      return () => {
        active = false;
        cancelAnimationFrame(id);
      };
    },
    // A wait further off than setTimeout keeps is chained here too, for
    // callers of the default clock other than the player.
    timeout: (at, cb) => chainTimeout({ now, timeout }, at, cb),
    afterFrame: postFirst,
    ...(typeof requestIdleCallback === 'function' && {
      idle(cb: (remaining: () => Ms) => void): () => void {
        const id = requestIdleCallback((deadline) =>
          cb(() => deadline.timeRemaining())
        );
        return () => cancelIdleCallback(id);
      },
    }),
  };
}

export interface QuantizeOptions {
  /** Frames per second as a rational: `[50, 1]`, `[30000, 1001]`. */
  rate: [number, number];
  /** A time on the grid; default 0. */
  origin?: Ms;
}

/**
 * Snaps a clock to a frame grid (§8.5): frame callbacks get grid times,
 * `now()` is rounded down to the grid and `next(t)` is the next grid time.
 * `realTime` is the given clock's.
 */
export function quantize(clock: Clock, options: QuantizeOptions): Clock {
  const [num, den] = options.rate;
  if (
    !(num > 0) ||
    !(den > 0) ||
    !Number.isFinite(num) ||
    !Number.isFinite(den)
  ) {
    throw new TempoError(
      'state',
      'quantize: rate must be two finite numbers > 0'
    );
  }
  const origin = options.origin ?? 0;
  const step = (1000 * den) / num;
  const grid = (n: number) => origin + (n * 1000 * den) / num;
  const index = (t: number) => {
    let n = Math.floor((t - origin) / step);
    // Guard against rounding at a grid time.
    if (grid(n + 1) <= t) n += 1;
    else if (grid(n) > t) n -= 1;
    return n;
  };
  const down = (t: number) => grid(index(t));
  return {
    now: () => down(clock.now()),
    frame: (cb) => clock.frame((t) => cb(down(t))),
    timeout: (at, cb) => clock.timeout(at, cb),
    next: (t) => grid(index(t) + 1),
    ...(clock.afterFrame && {
      afterFrame: (cb: () => void) => clock.afterFrame!(cb),
    }),
    ...(clock.idle && {
      idle: (cb: (remaining: () => Ms) => void) => clock.idle!(cb),
    }),
    ...(clock.realTime !== undefined && { realTime: clock.realTime }),
  };
}
