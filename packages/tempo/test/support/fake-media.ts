import { vi } from 'vitest';

/**
 * A `<video>` or `<audio>` for the media target's tests: it keeps
 * `currentTime`, plays in fake time (`Date.now()` under fake timers) at
 * `playbackRate`, and fires its events as a browser does, each in a task of
 * its own: `seeking` at once, `seeked` `seekMs` after a seek, `pause`
 * after `pause()`. `load()` gives it metadata and its first frame.
 */
export class FakeMedia extends EventTarget {
  readonly localName: 'video' | 'audio';
  readyState = 0;
  duration = NaN;
  loop = false;
  autoplay = false;
  muted = false;
  volume = 1;
  error: { code: number; message: string } | null = null;
  currentSrc = 'clip.webm';
  /** The time from setting currentTime to `seeked` (ms). */
  seekMs = 30;
  /**
   * A seek drops `readyState` from 2 or more to 1 at once, and puts it back
   * at `seeked`, firing no `loadeddata`, as a browser does.
   */
  seekDropsData = false;
  /** Each seek's target, in seconds. */
  readonly seeks: number[] = [];
  /** play() refuses, as a browser does without a gesture for an audible clip. */
  refusePlay = false;
  plays = 0;
  pauses = 0;
  /** Seeks fired but not yet at seeked. */
  #inFlight = 0;
  #time = 0;
  #paused = true;
  #rate = 1;
  /** While playing: where it started (s) and when (ms). */
  #anchor = { time: 0, at: 0 };

  /** In the page (`isConnected`). */
  isConnected = true;
  /** What `checkVisibility()` answers. */
  visible = true;
  /** Whether the observer answers with an intersection that has area. */
  area = true;
  /** The options checkVisibility() was last called with. */
  visibilityOptions: unknown;

  checkVisibility(options?: unknown): boolean {
    this.visibilityOptions = options;
    return this.visible;
  }

  constructor(kind: 'video' | 'audio' = 'video') {
    super();
    this.localName = kind;
  }

  get paused(): boolean {
    return this.#paused;
  }

  get playbackRate(): number {
    return this.#rate;
  }

  set playbackRate(r: number) {
    // Where it is now (a stall still to run out stays), then the new rate.
    if (!this.#paused) {
      const at = Math.max(Date.now(), this.#anchor.at);
      const time =
        this.#anchor.time + ((at - this.#anchor.at) / 1000) * this.#rate;
      this.#anchor = { time, at };
    }
    this.#rate = r;
  }

  get currentTime(): number {
    if (this.#paused) return this.#time;
    const t = Math.max(
      0,
      this.#anchor.time + ((Date.now() - this.#anchor.at) / 1000) * this.#rate
    );
    if (this.loop && Number.isFinite(this.duration)) return t % this.duration;
    return Number.isFinite(this.duration) ? Math.min(t, this.duration) : t;
  }

  /** Played to its end: a clip with `loop` never is. */
  get ended(): boolean {
    return !this.loop && this.currentTime >= this.duration;
  }

  set currentTime(t: number) {
    this.seeks.push(t);
    if (!Number.isFinite(t)) throw new TypeError('The value is non-finite');
    // Before metadata it only says where playback will start: no seek.
    if (this.readyState === 0) return;
    this.#time = t;
    this.#reanchor();
    this.#inFlight++;
    const restore = this.#dropData();
    this.#later(() => this.#fire('seeking'), 0);
    this.#later(() => {
      this.#inFlight--;
      restore();
      this.#fire('seeked');
    }, this.seekMs);
  }

  /** The readyState a seek dropped, put back when none is in flight. */
  #heldState: number | undefined;

  /** With `seekDropsData`: readyState 1 until the last seek's seeked. */
  #dropData(): () => void {
    if (this.seekDropsData && this.readyState >= 2) {
      this.#heldState = this.readyState;
      this.readyState = 1;
    }
    return () => {
      if (this.#inFlight > 0 || this.#heldState === undefined) return;
      if (this.readyState === 1) this.readyState = this.#heldState;
      this.#heldState = undefined;
    };
  }

  get seeking(): boolean {
    return this.#inFlight > 0;
  }

  /** Metadata (and, with `data`, the first frame) arrive, each its own task. */
  load({ duration, data = true }: { duration: number; data?: boolean }): void {
    this.duration = duration;
    this.readyState = 1;
    this.#fire('loadedmetadata');
    if (data) {
      this.readyState = 2;
      this.#fire('loadeddata');
    }
  }

  /** The element's source is replaced: emptied, then nothing until load(). */
  empty(): void {
    this.readyState = 0;
    this.duration = NaN;
    this.#time = 0;
    this.#paused = true;
    this.#fire('emptied');
  }

  /**
   * A new load starts, as setting `src` or `srcObject` or calling `load()`
   * does: the element's state goes back at once and the events still to come
   * are dropped, also a seek's in flight, while `emptied` comes in a task of
   * its own. Then nothing until load(), which is to come after `emptied`.
   */
  setSource(): void {
    for (const id of this.#timers) clearTimeout(id);
    this.#timers.clear();
    this.#inFlight = 0;
    this.#heldState = undefined;
    this.error = null;
    this.readyState = 0;
    this.duration = NaN;
    this.#time = 0;
    this.#paused = true;
    this.#later(() => this.#fire('emptied'), 0);
  }

  /**
   * A native loop's wrap (§9 of the stage 2 design), fired by `checkWrap()`
   * when a playing `loop` clip reaches its duration less `early` ms: as a
   * browser's, `seeking` with `currentTime` 0, then `seeked` `seekMs` later;
   * with `loss`, the wrap comes that many ms late, so the clip lands that
   * far behind.
   */
  nativeWrap: { early?: number; loss?: number; seekMs?: number } | undefined;
  wraps = 0;

  /** Fires the native wrap when it is due. */
  checkWrap(): void {
    const w = this.nativeWrap;
    if (!w || !this.loop || this.#paused) return;
    const u =
      this.#anchor.time + ((Date.now() - this.#anchor.at) / 1000) * this.#rate;
    const late = (w.loss ?? 0) - (w.early ?? 0);
    if (u >= this.duration + late / 1000) this.wrap(w);
  }

  /** A wrap now: `seeking` (currentTime 0), then `seeked`. */
  wrap({ seekMs = 10 }: { seekMs?: number } = {}): void {
    this.#time = 0;
    this.#anchor = { time: 0, at: Date.now() };
    this.wraps++;
    this.#inFlight++;
    this.#later(() => this.#fire('seeking'), 0);
    this.#later(() => {
      this.#inFlight--;
      this.#fire('seeked');
    }, seekMs);
  }

  /** A seek made by someone else. */
  foreignSeek(t: number): void {
    this.#time = t;
    this.#reanchor();
    this.#inFlight++;
    const restore = this.#dropData();
    this.#fire('seeking');
    this.#later(() => {
      this.#inFlight--;
      restore();
      this.#fire('seeked');
    }, this.seekMs);
  }

  /**
   * A seek someone else starts, whose `seeking` comes in a task of its own,
   * as a browser's does.
   */
  pageSeek(t: number): void {
    this.#time = t;
    this.#reanchor();
    this.#inFlight++;
    const restore = this.#dropData();
    this.#later(() => this.#fire('seeking'), 0);
    this.#later(() => {
      this.#inFlight--;
      restore();
      this.#fire('seeked');
    }, this.seekMs);
  }

  fail(message: string): void {
    this.error = { code: 3, message };
    this.#fire('error');
  }

  setVolume(v: { muted?: boolean; volume?: number }): void {
    if (v.muted !== undefined) this.muted = v.muted;
    if (v.volume !== undefined) this.volume = v.volume;
    this.#fire('volumechange');
  }

  play(): Promise<void> {
    if (this.refusePlay) {
      return Promise.reject(
        new DOMException('play() needs a gesture', 'NotAllowedError')
      );
    }
    if (this.#paused) {
      this.#anchor = { time: this.#time, at: Date.now() };
      this.#paused = false;
      this.plays++;
      this.#later(() => this.#fire('play'), 0);
    }
    return Promise.resolve();
  }

  /** The clip falls `ms` behind, as a decoder stall leaves it. */
  stall(ms: number): void {
    if (!this.#paused) this.#anchor.at += ms;
  }

  pause(): void {
    if (this.#paused) return;
    this.#time = this.currentTime;
    this.#paused = true;
    this.pauses++;
    this.#later(() => this.#fire('pause'), 0);
  }

  #reanchor(): void {
    if (this.#paused) return;
    this.#anchor = { time: this.#time, at: Date.now() };
  }

  #fire(type: string): void {
    this.dispatchEvent(new Event(type));
  }

  /** The events still to come. */
  #timers = new Set<ReturnType<typeof setTimeout>>();

  #later(fn: () => void, ms: number): void {
    const id = setTimeout(() => {
      this.#timers.delete(id);
      fn();
    }, ms);
    this.#timers.add(id);
  }
}

/**
 * requestAnimationFrame driven by the test: `frame()` runs one. It also
 * stands in for IntersectionObserver: a target observed before a frame
 * gets its answer right after that frame's callbacks (as a browser's comes
 * after the next animation frame), with area when the element's `area` is
 * true. `hold` keeps answers back until `release()`.
 */
export class Frames {
  #cbs = new Map<number, (t: number) => void>();
  #id = 0;
  count = 0;
  hold = false;
  #observed: {
    io: FakeObserver;
    el: { area?: boolean };
    at: number;
  }[] = [];
  #held: (() => void)[] = [];

  install(): void {
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => {
      const id = ++this.#id;
      this.#cbs.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      this.#cbs.delete(id);
    });
    const frames = this;
    class Observer implements FakeObserver {
      readonly cb: (entries: unknown[]) => void;
      constructor(cb: (entries: unknown[]) => void) {
        this.cb = cb;
      }
      observe(el: { area?: boolean }): void {
        frames.#observed.push({ io: this, el, at: performance.now() });
      }
      unobserve(el: unknown): void {
        frames.#observed = frames.#observed.filter(
          (o) => !(o.io === this && o.el === el)
        );
      }
      disconnect(): void {
        frames.#observed = frames.#observed.filter((o) => o.io !== this);
      }
    }
    vi.stubGlobal('IntersectionObserver', Observer);
  }

  get waiting(): number {
    return this.#cbs.size;
  }

  /** Observations not yet answered. */
  get observing(): number {
    return this.#observed.length;
  }

  frame(): void {
    this.count++;
    const cbs = [...this.#cbs.values()];
    this.#cbs.clear();
    for (const cb of cbs) cb(performance.now());
    const answers = this.#observed;
    this.#observed = [];
    // An entry's time is when it was computed, not when it is delivered.
    const time = performance.now();
    for (const { io, el } of answers) {
      const area = el.area !== false;
      const deliver = () =>
        io.cb([
          {
            target: el,
            time,
            isIntersecting: area,
            intersectionRect: { width: area ? 10 : 0, height: area ? 10 : 0 },
          },
        ]);
      if (this.hold) this.#held.push(deliver);
      else deliver();
    }
  }

  /** Delivers the answers held back. */
  release(): void {
    const held = this.#held;
    this.#held = [];
    for (const d of held) d();
  }
}

interface FakeObserver {
  readonly cb: (entries: unknown[]) => void;
}

/** Lets promise reactions and microtasks run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
