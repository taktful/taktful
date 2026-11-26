import type { Clock } from '../../src/clock.ts';

/**
 * A clock driven by the test. `frame(stamp)` runs every frame callback, in
 * subscription order (the player's first, then any registered later), and
 * then `paint()` runs the afterFrame callbacks. Timers run when `advance()`
 * passes their time, never between a frame callback and its paint.
 */
export class FakeClock implements Clock {
  t = 0;
  #frames: { cb: (now: number) => void }[] = [];
  #timers: { at: number; cb: () => void; seq: number }[] = [];
  #after: (() => void)[] = [];
  #seq = 0;
  next?: (t: number) => number;

  now(): number {
    return this.t;
  }

  frame(cb: (now: number) => void): () => void {
    const entry = { cb };
    this.#frames.push(entry);
    return () => {
      this.#frames = this.#frames.filter((e) => e !== entry);
    };
  }

  timeout(at: number, cb: () => void): () => void {
    const timer = { at, cb, seq: this.#seq++ };
    this.#timers.push(timer);
    return () => {
      this.#timers = this.#timers.filter((x) => x !== timer);
    };
  }

  afterFrame(cb: () => void): void {
    this.#after.push(cb);
  }

  get pendingTimers(): number {
    return this.#timers.length;
  }

  /** Moves the clock to `to`, running due timers in time order. */
  advance(to: number): void {
    for (;;) {
      const due = this.#timers
        .filter((x) => x.at <= to)
        .sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!due) break;
      this.#timers = this.#timers.filter((x) => x !== due);
      this.t = Math.max(this.t, due.at);
      due.cb();
    }
    this.t = Math.max(this.t, to);
  }

  /** Moves the clock to `to` without running timers, as a busy event loop would. */
  moveTo(to: number): void {
    this.t = Math.max(this.t, to);
  }

  /** Runs one frame's callbacks with `stamp` (default: now), without painting. */
  frameOnly(stamp = this.t): void {
    for (const { cb } of [...this.#frames]) cb(stamp);
  }

  /** The paint: runs the afterFrame callbacks. */
  paint(): void {
    const cbs = this.#after;
    this.#after = [];
    for (const cb of cbs) cb();
  }

  /** A whole frame: callbacks, then the paint. */
  tick(stamp = this.t): void {
    this.frameOnly(stamp);
    this.paint();
  }
}
