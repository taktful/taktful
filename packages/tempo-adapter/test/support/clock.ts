import type { Clock } from '@taktful/tempo';

/**
 * Per clock manualClock() made, a function that moves it on by `ms` at
 * once, with no frame or timer: as a task that long would.
 */
export const stalls = new WeakMap<Clock, (ms: number) => void>();

/** Lets promise continuations and posted work run. */
export const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A clock the test moves: frames on a 20 ms grid, timers at their own
 * times (before a frame at the same time), the window ended right after
 * each frame, and promise continuations run between.
 *
 * Like the renderer's manual clock, `holdFrame` leaves the frame at `to`
 * for the next advance, after the timers due by then (without
 * `lateTimers`; with it, timers wait for the frame). All actions at
 * that time can start before the paint. After it, the player only accepts
 * commands strictly later, which can put their ends a fraction late too.
 *
 * With `lateTimers`, a timer runs as setTimeout may: after the frame that
 * covers its time, not at it. `advance(to, painted, { holdWindow: true })`
 * leaves the window of the last frame open (as a page whose task after the
 * paint has not run yet), so an action can be delivered inside it;
 * `endWindow()` ends it.
 */
export function manualClock({ lateTimers = false, realTime = true } = {}) {
  let now = 0;
  let heldFrame: number | undefined;
  const frames = new Set<(t: number) => void>();
  let timers: { at: number; cb: () => void }[] = [];
  let afterFrame: (() => void)[] = [];
  const clock: Clock = {
    now: () => now,
    frame(cb) {
      frames.add(cb);
      return () => frames.delete(cb);
    },
    timeout(at, cb) {
      const timer = { at, cb };
      timers.push(timer);
      return () => {
        timers = timers.filter((t) => t !== timer);
      };
    },
    afterFrame(cb) {
      afterFrame.push(cb);
    },
    ...(!realTime && { realTime }),
  };
  stalls.set(clock, (ms) => (now += ms));
  const endWindow = () => {
    const ends = afterFrame;
    afterFrame = [];
    for (const cb of ends) cb();
  };
  const runTimers = async () => {
    const due = timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at);
    timers = timers.filter((t) => t.at > now);
    for (const t of due) {
      t.cb();
      await flush();
    }
  };
  return {
    clock,
    get now() {
      return now;
    },
    endWindow,
    /** Move to `to`, calling `painted(t)` after each frame, as it is painted. */
    async advance(
      to: number,
      painted?: (t: number) => void,
      { holdWindow = false, holdFrame = false } = {}
    ) {
      // What was called before runs at the time it was called.
      await flush();
      let held = false;
      for (;;) {
        const frame = heldFrame ?? Math.floor(now / 20) * 20 + 20;
        const timer = Math.min(...timers.map((t) => t.at));
        const next = lateTimers ? frame : Math.min(frame, Math.max(timer, now));
        if (next > to) break;
        now = next;
        if (!lateTimers) await runTimers();
        if (now === frame) {
          if (holdFrame && frame === to) {
            heldFrame = frame;
            break;
          }
          heldFrame = undefined;
          for (const cb of [...frames]) cb(now);
          // A hook can advance the wall clock in this frame's drain.
          painted?.(frame);
          const nextFrame = Math.floor(now / 20) * 20 + 20;
          const last = holdFrame ? nextFrame >= to : nextFrame > to;
          if (holdWindow && last) held = true;
          else endWindow();
        }
        await flush();
        if (lateTimers && !held) await runTimers();
      }
      now = to;
      await flush();
    },
    /**
     * Move to `to` at once: timers and frames run in order, with no promise
     * continuation between, so nothing queued before runs meanwhile. It
     * does not support `lateTimers` and throws when it is set.
     */
    tick(to: number) {
      if (lateTimers) throw new Error('tick() does not support lateTimers');
      for (;;) {
        const frame = heldFrame ?? Math.floor(now / 20) * 20 + 20;
        const timer = Math.min(...timers.map((t) => t.at));
        const next = Math.min(frame, Math.max(timer, now));
        if (next > to) break;
        now = next;
        const due = timers.filter((t) => t.at <= now);
        timers = timers.filter((t) => t.at > now);
        for (const t of due.sort((a, b) => a.at - b.at)) t.cb();
        if (now === frame) {
          heldFrame = undefined;
          for (const cb of [...frames]) cb(now);
          endWindow();
        }
      }
      now = to;
    },
  };
}
