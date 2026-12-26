import { checkFlag, type Animation } from './anim.ts';
import {
  chainTimeout,
  defaultClock,
  nextUp,
  postFirst,
  type Clock,
  type Ms,
} from './clock.ts';
import {
  TempoError,
  drawError,
  report,
  throwFirst,
  thrownMessage,
  thrownName,
} from './errors.ts';
import { letGoSwitches, spentAt } from './evaluate.ts';
import { Heap } from './heap.ts';
import { drawFailure, type DrawInfo } from './keys.ts';
import type { MarkerReport } from './markers.ts';
import type { Control, Placement, Reset } from './model.ts';
import {
  Core,
  unindex,
  type CoreSnapshot,
  type UpdateResult,
} from './program.ts';
import type { Violation } from './writer.ts';

/**
 * The live player (§5.7). Every command appends to one program, so real time
 * and export use one model; frames write `sample(F)` and nothing
 * accumulates between them.
 *
 * Memory: the player drops the entries before its last reset, a released
 * placement once its release time is closed, and a placement that can show
 * nothing more once it has written a time after it is spent: its playback
 * has ended and every track has let go (`fill: 'none'` or `'backwards'`, no
 * loop), or a finish (or a cancel after its tracks let go) settled it. What
 * can still show is kept until the next reset: a forward fill, a loop, a
 * cancel that froze a value.
 */

export type Outcome = 'ended' | 'finished' | 'cancelled';
export type PlaybackState = 'running' | Outcome;

export interface PlayerOptions {
  clock?: Clock;
  strict?: boolean;
  draw?: (time: Ms) => void;
}

export interface FrameEvent {
  readonly time: Ms;
  /** Time since the previous frame callback's stamp; 0 for the first. */
  readonly gap: Ms;
}

type Events = {
  marker: MarkerReport;
  frame: FrameEvent;
  error: unknown;
  warning: string;
};

type DeliveryKind = 'settle' | 'promise' | 'marker' | 'frame' | 'error';

interface Delivery {
  readonly kind: DeliveryKind;
  readonly run: () => void;
}

interface PendingAfter {
  readonly seq: number;
  readonly playback: Playback | null;
  readonly at: Ms | null;
  readonly fn: (t: Ms) => unknown;
  readonly resolve: (v: unknown) => void;
  readonly reject: (e: unknown) => void;
  cancelTimer: (() => void) | null;
}

/** A playback by its natural end, for settling the ones that ended. */
interface EndEntry {
  readonly end: Ms;
  /** The order of its `play`, which is the order it settles in. */
  readonly seq: number;
  /** Null once the playback has left the running set, so the heap keeps nothing alive. */
  pb: Playback | null;
}

/**
 * @internal Tests: off, a write looks at every running playback to settle
 * the ones that ended, as before item 197; on, only at those whose natural
 * end it reached.
 */
export const settleIndexSwitch = { on: true };

interface FrameWindow {
  readonly F: Ms;
  /**
   * The state at the frame write, to put back after each command in the
   * window: taken at the first one, so a window with no command copies
   * nothing. Nothing writes in the window outside a command, so it is the
   * state the frame write left (§5.7).
   */
  snapshot: CoreSnapshot | null;
  readonly outside: {
    fn: () => unknown;
    resolve: (v: unknown) => void;
    reject: (e: unknown) => void;
  }[];
}

/** The host's `draw(time)`, as a source of draw errors (§5.7). */
const HOST_DRAW = {};

// An update reports both writes' errors in order, even on disposal.
function finishWrite(failed: unknown[], acted?: unknown[]): void {
  if (acted) acted.push(...failed);
  else throwFirst(failed);
}

function windowError(what: string): TempoError {
  return new TempoError(
    'window',
    `${what} is not allowed inside the frame window, because a host render cannot be rewritten after the paint; call it through player.outside()`
  );
}

/** A placed animation on a live player. Not thenable (R8). */
export class Playback {
  readonly #player: Player;
  /** @internal */
  readonly placement: Placement;
  #state: PlaybackState = 'running';
  #resolve!: (v: { outcome: Outcome }) => void;
  /** Resolves once, never rejects, on every path (R8). */
  readonly finished: Promise<{ outcome: Outcome }>;
  /** @internal */ released = false;
  /** @internal */ cutAt: Ms | null = null;
  /** @internal */ dropped = false;
  /**
   * @internal Dropped as spent before any control (§5.7): its first control
   * appends nothing but drains and writes as on the kept placement, and
   * clears this, so later ones do nothing.
   */
  spentUncontrolled = false;
  /** @internal */ cancelTimer: (() => void) | null = null;

  /** @internal */
  constructor(player: Player, placement: Placement) {
    this.#player = player;
    this.placement = placement;
    this.finished = new Promise((r) => (this.#resolve = r));
  }

  get state(): PlaybackState {
    return this.#state;
  }

  /** The placement's start. */
  get at(): Ms {
    return this.placement.at;
  }

  get duration(): Ms {
    return this.placement.duration;
  }

  /**
   * @internal When it can show nothing more (§5.7, memory), whatever comes
   * after: Infinity while it can (a forward fill, a loop, a frozen value).
   * Read by taktful's adapter once it has ended.
   */
  get spentAt(): Ms {
    return spentAt(this.placement);
  }

  /** The effective end: start + duration, a control's time, a reset's time, or Infinity. */
  get end(): Ms {
    const natural = this.placement.at + this.placement.duration;
    let end = natural;
    const c = this.placement.control;
    if (c && c.at < end) end = c.at;
    if (this.cutAt !== null && this.cutAt < end) end = this.cutAt;
    return end;
  }

  /**
   * @internal Settles once; returns whether it did. Its resolution is
   * delivered even when the clock's timer cancellation throws (a command
   * run from it that throws): the error goes on after.
   */
  settle(outcome: Outcome): boolean {
    if (this.#state !== 'running') return false;
    this.#state = outcome;
    const cancel = this.cancelTimer;
    this.cancelTimer = null;
    const resolve = this.#resolve;
    try {
      cancel?.();
    } finally {
      this.#player.deliver('settle', () => resolve({ outcome }));
    }
    return true;
  }

  /**
   * Jumps to the end of the whole animation, repeats included (§5.4.4).
   *
   * On a playback that has ended, its state and outcome stay `'ended'`. A
   * release still lets go of what it fills forwards; once every track has
   * let go, a control changes nothing shown. The first control still writes
   * at its time, as every command does, so other playbacks' markers and
   * settlements due by then are delivered, whether or not the player has
   * dropped the placement (§5.7). Only the first control counts: a release
   * after a cancel leaves `released` false.
   */
  finish(options: { at?: Ms } = {}): void {
    this.#player.control(this, 'finish', options);
  }

  /** Freezes it at the command time. On an ended playback, see `finish`. */
  cancel(options: { at?: Ms } = {}): void {
    this.#player.control(this, 'cancel', options);
  }

  /**
   * Lets go of its channels, so what is below shows. On an ended playback,
   * see `finish`.
   */
  release(options: { at?: Ms } = {}): void {
    this.#player.control(this, 'release', options);
  }
}

export class Player {
  readonly #core: Core;
  readonly #clock: Clock;
  /** Whether the clock is real time (`Clock.realTime`, read once: §5.7). */
  readonly #realTime: boolean;
  /** `DrawInfo.now`, one per player: reads the clock, on a real one. */
  readonly #now: (() => Ms) | undefined;
  readonly #draw: ((t: Ms) => void) | undefined;
  readonly #listeners: { [K in keyof Events]: Set<(e: Events[K]) => void> } = {
    marker: new Set(),
    frame: new Set(),
    error: new Set(),
    warning: new Set(),
  };
  #disposed = false;
  #writing = false;
  #latestWritten = -Infinity;
  #lastFrame = -Infinity;
  /**
   * The first time the command time may take; it only rises (§5.7). After a
   * frame at F it is `clock.next(F)`, the next grid time on a quantized clock.
   */
  #allowed = -Infinity;
  /**
   * The append floor itself: after a frame at F an entry must be after F,
   * after another write at w at or after w, and once a command at w has
   * settled a playback 'ended', at or after w. An explicit `at` is checked
   * against it, so a time pinned between F and `clock.next(F)` is allowed.
   */
  #floor = -Infinity;
  /**
   * The latest time a playback settled 'ended' at. It closes the times
   * before it as a write there does, so a frame or a timer writes no
   * earlier, even when the command that settled it threw before it wrote
   * (item 208). It is always at or below `#floor`, which is raised with it
   * and never goes down: it is the part of the floor a frame and a timer
   * keep to. They do not take `#floor` itself: after a frame at F it is
   * just past F, and a frame stamped F again writes at F.
   */
  #endedAt = -Infinity;
  #markerTime = -Infinity;
  readonly #written = new WeakSet<Placement>();
  /** Placements with markers that can still report (§5.8). */
  #reporting: Placement[] = [];
  /** Finishes whose skipped markers a write has reported. */
  readonly #finishReported = new WeakSet<Control>();
  #pinned: Ms | undefined;
  #inAfter = false;
  #afters: PendingAfter[] = [];
  #seq = 0;
  #window: FrameWindow | null = null;
  #held: Delivery[] | null = null;
  #prevStamp: Ms | undefined;
  readonly #playbacks = new Set<Playback>();
  /**
   * The playbacks in `#playbacks` with a finite natural end, by that end,
   * so a write settles the ended ones without looking at every running
   * one. The entry of one that leaves the set otherwise (a control, a
   * reset) lets go of it at once and stays until its end comes up, or
   * until such entries are half the heap (`#leave`).
   */
  readonly #ends = new Heap<EndEntry>(
    (a, b) => a.end < b.end || (a.end === b.end && a.seq < b.seq)
  );
  readonly #endOf = new WeakMap<Playback, EndEntry>();
  /** Entries in `#ends` whose playback has left. */
  #endsLeft = 0;
  #playSeq = 0;
  /** @internal Tests: counts the playbacks a write looks at to settle the ended ones. */
  settleWork: { n: number } | undefined;

  /** @internal Tests: the entries in the heap of natural ends, left ones included. */
  get settleIndexSize(): number {
    return this.#ends.size;
  }
  /** Released placements not yet dropped (§5.7 memory). */
  readonly #released = new Set<Placement>();
  /**
   * Placements that can be spent, with the time `E` they are spent at,
   * computed at `play` and again on a control (§5.7). `#spentMin` is at
   * most the least `E`, so a write before it looks at none of them.
   */
  readonly #spendable = new Map<Placement, Ms>();
  #spentMin = Infinity;

  /** @internal Tests: the placements with a spent-time record. */
  get spentRecords(): Placement[] {
    return [...this.#spendable.keys()];
  }
  readonly #byPlacement = new WeakMap<Placement, Playback>();
  readonly #unsubscribe: () => void;
  /** The idle period requested for morph pairings, or null (§5.12). */
  #idleCancel: (() => void) | null = null;

  constructor(options: PlayerOptions = {}) {
    this.#core = new Core(checkFlag(options.strict, 'createPlayer: strict'));
    this.#clock = options.clock ?? defaultClock();
    this.#realTime = this.#clock.realTime !== false;
    this.#now = this.#realTime ? () => this.#clock.now() : undefined;
    this.#draw = options.draw;
    this.#core.onWarning = (message) =>
      this.deliver('error', () => this.#emit('warning', message));
    this.#unsubscribe = this.#clock.frame((stamp) => this.#onFrame(stamp));
  }

  /** @internal The program this player appends to. */
  get core(): Core {
    return this.#core;
  }

  // Time.

  #next(t: Ms): Ms {
    return this.#clock.next ? this.#clock.next(t) : nextUp(t);
  }

  /** The command time (§5.7). */
  #commandTime(): Ms {
    if (this.#pinned !== undefined) return this.#pinned;
    if (this.#window)
      return Math.max(nextUp(this.#window.F), this.#core.lastAt);
    return Math.max(this.#clock.now(), this.#allowed, this.#core.lastAt);
  }

  #commandAt(at: Ms | undefined, what: string): Ms {
    const ct = this.#commandTime();
    if (at === undefined) return ct;
    if (typeof at !== 'number' || !Number.isFinite(at)) {
      throw new TempoError('time', `${what}: at must be a finite number`);
    }
    const lo = this.#window ? nextUp(this.#window.F) : this.#floor;
    if (at < lo || at < this.#core.lastAt || at > ct) {
      throw new TempoError(
        'time',
        `${what}: at ${at} is not allowed; it must be at or after ${Math.max(lo, this.#core.lastAt)} and at most the command time ${ct}`
      );
    }
    return at;
  }

  #guard(what: string): void {
    this.#core.notBinding(what);
    if (this.#disposed)
      throw new TempoError('state', `${what}: the player is disposed`);
  }

  // Deliveries.

  /** @internal Runs `run` after the write: at the window's end, or in a microtask. */
  deliver(kind: DeliveryKind, run: () => void): void {
    if (this.#held) {
      this.#held.push({ kind, run });
      return;
    }
    queueMicrotask(() => {
      try {
        run();
      } catch (e) {
        report(e);
      }
    });
  }

  #emit<K extends keyof Events>(event: K, value: Events[K]): void {
    const set = this.#listeners[event];
    if (set.size === 0) {
      if (event === 'error') report(value);
      else if (event === 'warning') console.warn(value);
      return;
    }
    for (const fn of [...set]) {
      try {
        fn(value);
      } catch (e) {
        report(e);
      }
    }
  }

  on<K extends keyof Events>(
    event: K,
    handler: (value: Events[K]) => void
  ): () => void {
    const set = this.#listeners[event] as Set<(value: Events[K]) => void>;
    set.add(handler);
    return () => set.delete(handler);
  }

  // Writes.

  #drawInfo(time: Ms): DrawInfo {
    const now = this.#now;
    return now
      ? { time, realTime: true, now }
      : { time, realTime: this.#realTime };
  }

  /**
   * Targets that draw themselves, then the host's `draw(time)`: every one
   * runs, and a draw error goes to `'error'`, never out of a command (§5.7).
   */
  #safeDraw(t: Ms): void {
    // A draw that disposes the player ends this pass. Dispose draws separately.
    const nested = this.#core.drawTargets(
      this.#drawInfo(t),
      (source, e, failed) => this.#drawn(source, e, failed),
      (t) => this.#beforeDraw(t),
      () => this.#disposed,
      true
    );
    // A nested pass already called the host at its own time (item 227).
    if (!this.#draw || this.#disposed || nested) return;
    try {
      this.#draw(t);
    } catch (e) {
      this.#drawn(HOST_DRAW, e, true);
      return;
    }
    this.#drawn(HOST_DRAW, undefined, false);
  }

  /**
   * The error each source (a target, or the host's draw) last reported,
   * until one of its draws succeeds: the same error again is not reported
   * (§5.7).
   */
  readonly #reported = new WeakMap<
    object,
    { name: string; message: string; failure: unknown }
  >();

  /**
   * A draw the player did not make (a shader's `set()`, a restore's) since
   * the error it reported: the target's `drawFailure` no longer gives the
   * failure it gave then (undefined after a success, or another object
   * after a success and a new failure), so the same error is reported
   * again (§5.7). A target that keeps its failure gives the same object
   * while it stands (§5.3.1).
   */
  #beforeDraw(t: object): void {
    const last = this.#reported.get(t);
    if (last === undefined) return;
    const failure = this.#failureOf(t, last.failure);
    if (failure !== last.failure) this.#reported.delete(t);
  }

  #failureOf(t: object, absent?: unknown): unknown {
    try {
      // Without the key there is no evidence of a draw outside the player.
      if (!(drawFailure in t)) return absent;
      return (t as { [drawFailure]?: unknown })[drawFailure];
    } catch {
      return undefined;
    }
  }

  #drawn(source: object, e: unknown, failed: boolean): void {
    if (!failed) {
      this.#reported.delete(source);
      return;
    }
    const name = thrownName(e);
    const message = thrownMessage(e);
    const last = this.#reported.get(source);
    if (last && last.name === name && last.message === message) return;
    this.#reported.set(source, {
      name,
      message,
      failure: this.#failureOf(source),
    });
    const error = drawError(e, message);
    this.deliver('error', () => this.#emit('error', error));
  }

  // A setter may dispose the player or start another write. The outer
  // write still assigns the remaining targets, even after a setter throws.
  // Draw their final values once, when the outermost write returns.
  #duringWrite(run: () => void): void {
    const outer = this.#writing;
    this.#writing = true;
    try {
      run();
    } finally {
      this.#writing = outer;
      if (!outer && this.#disposed) this.#drawEnd();
    }
  }

  /**
   * Writes sample(w), reports markers and settles what ended (§5.7, §5.8).
   * With `acted`, errors from sampling, setters and settlements go there
   * so an update can finish.
   */
  #write(w: Ms, frame: boolean, acted?: unknown[]): void {
    if (this.#disposed) return;
    this.#duringWrite(() => this.#writeAt(w, frame, acted));
  }

  #writeAt(w: Ms, frame: boolean, acted?: unknown[]): void {
    const core = this.#core;
    // The time is recorded before any target is written: a setter that
    // throws partway leaves the page partly at w, so no later entry may go
    // before it (item 207).
    if (w > this.#latestWritten) this.#latestWritten = w;
    // After a frame at F no entry may be at or before F; after another write
    // at w none may be before w. The floor never goes down.
    const allowed = frame ? this.#next(w) : w;
    if (allowed > this.#allowed) this.#allowed = allowed;
    const floor = frame ? nextUp(w) : w;
    if (floor > this.#floor) this.#floor = floor;
    const failed = core.writeTargets(w);
    // Nothing more runs after a setter or timer cancellation disposes the
    // player. Disposal in the first write stops update before its render.
    if (this.#disposed) return finishWrite(failed, acted);
    core.deliverWarnings();
    const prev = this.#markerTime;
    this.#settleEnded(w, failed);
    if (this.#disposed) return finishWrite(failed, acted);
    const due: Control[] = [];
    const reports = core.markers(prev, w, {
      placements: this.#reporting,
      lo: (P) =>
        this.#written.has(P)
          ? { lo: prev, included: false }
          : { lo: P.at, included: true },
      finishDue: (c) => {
        if (this.#finishReported.has(c) || c.at > w) return false;
        due.push(c);
        return true;
      },
    });
    for (const c of due) this.#finishReported.add(c);
    this.#pruneReporting(w);
    this.#markerTime = Math.max(prev, w);
    for (const r of reports)
      this.deliver('marker', () => this.#emit('marker', r));
    this.#safeDraw(w);
    this.#compact();
    core.pruneStored(this.#floor);
    finishWrite(failed, acted);
  }

  /**
   * Settles 'ended' every running playback whose natural end is at or
   * before w, in the order they were played.
   */
  #settleEnded(w: Ms, errors?: unknown[]): void {
    // A throw from a timer cancellation cuts none of the others short; the
    // first one is thrown once they have all settled.
    const failed = errors ?? [];
    const settle = (pb: Playback) => {
      // A playback that settles 'ended' at w closes the times before w, as a
      // write at w does before its settle step: an entry from its timer
      // cancellation (a reset to an earlier time) can no longer go before
      // w, and so cannot cut what has ended. A control or a reset that
      // settles nothing raises nothing.
      if (w > this.#allowed) this.#allowed = w;
      if (w > this.#floor) this.#floor = w;
      if (w > this.#endedAt) this.#endedAt = w;
      try {
        this.#settle(pb, 'ended');
      } catch (e) {
        failed.push(e);
      }
    };
    if (!settleIndexSwitch.on) {
      for (const pb of [...this.#playbacks]) {
        if (this.settleWork) this.settleWork.n++;
        if (this.#endedBy(pb, w)) settle(pb);
      }
      if (!errors) throwFirst(failed);
      return;
    }
    const ends = this.#ends;
    const top = ends.peek();
    if (top === undefined || top.end > w) return;
    // The due entries stay in the heap until their playbacks settle: a
    // settlement calls the clock's timer cancellation, and a command run
    // from it settles, in its own write, the due playbacks still running,
    // as when every running playback was looked at.
    const due: EndEntry[] = [];
    ends.visit(
      (e) => e.end <= w,
      (e) => {
        if (this.settleWork) this.settleWork.n++;
        if (e.pb !== null) due.push(e);
      }
    );
    // In the order they were played, which is the order the set iterates.
    due.sort((a, b) => a.seq - b.seq);
    for (const e of due) {
      const pb = e.pb;
      // Settled, or left, by a command run during an earlier settlement.
      if (pb === null || !this.#endedBy(pb, w)) continue;
      settle(pb);
    }
    for (let e = ends.peek(); e !== undefined && e.pb === null;) {
      ends.pop();
      this.#endsLeft--;
      e = ends.peek();
    }
    if (!errors) throwFirst(failed);
  }

  /**
   * Settles a running playback and takes it out of the running set, even
   * when the clock's timer cancellation throws.
   */
  #settle(pb: Playback, outcome: Outcome): void {
    if (pb.state !== 'running') return;
    try {
      pb.settle(outcome);
    } finally {
      this.#leave(pb);
    }
  }

  /** Takes a playback out of the running set, and lets its heap entry go of it. */
  #leave(pb: Playback): void {
    // A dispose emptied both.
    if (this.#disposed) return;
    this.#playbacks.delete(pb);
    const e = this.#endOf.get(pb);
    if (e === undefined) return;
    this.#endOf.delete(pb);
    e.pb = null;
    this.#endsLeft++;
    if (this.#endsLeft > 32 && 2 * this.#endsLeft > this.#ends.size) {
      this.#ends.filter((x) => x.pb !== null);
      this.#endsLeft = 0;
    }
  }

  #endedBy(pb: Playback, w: Ms): boolean {
    return (
      pb.state === 'running' &&
      pb.placement.control === null &&
      pb.at + pb.duration <= w
    );
  }

  /** Whether a write at w would settle a playback as ended. */
  #endsBy(w: Ms): boolean {
    if (!settleIndexSwitch.on)
      return [...this.#playbacks].some((pb) => this.#endedBy(pb, w));
    // A due entry counts only while its playback would still end by w: a
    // timer run from a settlement's cancellation finds the settling one
    // here, already ended, and must not write again for it.
    const ends = this.#ends;
    for (let top = ends.peek(); top !== undefined; top = ends.peek()) {
      if (top.end > w) return false;
      if (top.pb !== null) break;
      ends.pop();
      this.#endsLeft--;
    }
    let due = false;
    ends.visit(
      (e) => e.end <= w,
      (e) => {
        if (!due && e.pb !== null && this.#endedBy(e.pb, w)) due = true;
      }
    );
    return due;
  }

  /**
   * Marks placements written, and drops those that can report nothing more:
   * past their end, a control or a reset that cuts them off (§5.8).
   */
  #pruneReporting(w: Ms): void {
    const core = this.#core;
    this.#reporting = this.#reporting.filter((P) => {
      if (P.at <= w) this.#written.add(P);
      if (core.entries[P.index] !== P) return false;
      if (P.at > w) return true;
      if (P.at + P.duration <= w) return false;
      if (P.control && P.control.at <= w) return false;
      const resetAt = core.resetAfter(P.period);
      return resetAt === null || resetAt > w;
    });
  }

  // After callbacks.

  #afterTime(a: PendingAfter): Ms {
    return a.playback ? a.playback.end : a.at!;
  }

  /**
   * Whether a playback's `after` callbacks are dropped: released, cut off
   * by a reset, or dropped before its natural end (§5.7). One that ended
   * first keeps them.
   */
  #dropsAfters(pb: Playback): boolean {
    return (
      pb.state !== 'ended' && (pb.released || pb.cutAt !== null || pb.dropped)
    );
  }

  #isDropped(a: PendingAfter): boolean {
    return !!a.playback && this.#dropsAfters(a.playback);
  }

  #dropAfters(): void {
    // Only an `after` on a playback is dropped, and it has no timer to
    // cancel: only one on a time does.
    this.#afters = this.#afters.filter((a) => {
      if (!this.#isDropped(a)) return true;
      this.deliver('promise', () => a.resolve(undefined));
      return false;
    });
  }

  /** Runs pending callbacks due by `upTo`, one at a time (no nesting). */
  #drain(upTo: Ms): void {
    if (this.#inAfter) return;
    for (;;) {
      this.#dropAfters();
      let best: PendingAfter | null = null;
      for (const a of this.#afters) {
        const t = this.#afterTime(a);
        if (t > upTo) continue;
        if (
          !best ||
          t < this.#afterTime(best) ||
          (t === this.#afterTime(best) && a.seq < best.seq)
        )
          best = a;
      }
      if (!best) return;
      this.#afters.splice(this.#afters.indexOf(best), 1);
      const cancel = best.cancelTimer;
      best.cancelTimer = null;
      // User code in the timer cancellation acts at the callback's time, as
      // the callback and its write do; never before an entry already
      // appended (a control's own drain runs after its entry), nor at a
      // frame's time (a callback left pending by a throw in a frame's drain
      // runs after the frame's write).
      const at = Math.max(
        this.#afterTime(best),
        this.#latestWritten,
        this.#core.lastAt,
        this.#floor
      );
      try {
        this.#pinnedTo(at, () => cancel?.());
      } catch (e) {
        this.#notRun(best);
        throw e;
      }
      if (this.#disposed) return this.#notRun(best);
      this.#runAfter(best, Math.max(at, this.#latestWritten));
    }
  }

  /**
   * A callback taken out to run that user code before it (the clock's
   * timer cancellation, a settlement in its write) stopped: a dispose drops
   * it, resolving `undefined`, as it does the others; after a throw it is
   * pending again.
   */
  #notRun(a: PendingAfter): void {
    if (this.#disposed) this.deliver('promise', () => a.resolve(undefined));
    else this.#afters.push(a);
  }

  #runAfter(a: PendingAfter, T: Ms): void {
    // Run inside a command, the command's own pin holds again after it.
    const pinned = this.#pinned;
    this.#inAfter = true;
    this.#pinned = T;
    try {
      try {
        this.#write(T, false);
      } catch (e) {
        this.#notRun(a);
        throw e;
      }
      if (this.#disposed) return this.#notRun(a);
      let result: unknown;
      try {
        result = a.fn(T);
      } catch (e) {
        this.deliver('promise', () => a.reject(e));
        return;
      }
      this.deliver('promise', () => a.resolve(result));
    } finally {
      this.#inAfter = false;
      this.#pinned = pinned;
    }
  }

  // Frames and the window.

  #onFrame(stamp: Ms): void {
    if (this.#disposed) return;
    if (this.#window) this.#endWindow();
    this.#held = [];
    // Never before the last entry: user code that threw after a command
    // appended can leave it unwritten. Nor before a time a playback settled
    // 'ended' at: a command that threw before it acted can leave that
    // unwritten too (item 208).
    let F = Math.max(
      stamp,
      this.#latestWritten,
      this.#core.lastAt,
      this.#endedAt
    );
    const gap = this.#prevStamp === undefined ? 0 : stamp - this.#prevStamp;
    this.#prevStamp = stamp;
    try {
      // A throw from user code in the drain, or once the frame is written (a
      // settlement's timer cancellation), cuts none of the frame short; the
      // first one is thrown after.
      const failed: unknown[] = [];
      try {
        this.#drain(F);
      } catch (e) {
        failed.push(e);
      }
      if (this.#disposed) return throwFirst(failed);
      // A callback the drain ran after F (one a throw left pending) wrote
      // past it: the frame is written, sent and opens its window there.
      F = Math.max(F, this.#latestWritten, this.#core.lastAt);
      try {
        this.#write(F, true);
      } catch (e) {
        failed.push(e);
      }
      // Disposed from user code in the write: no 'frame' event.
      if (this.#disposed) return throwFirst(failed);
      this.#lastFrame = F;
      this.#compact();
      const event: FrameEvent = { time: F, gap };
      this.deliver('frame', () => this.#emit('frame', event));
      throwFirst(failed);
    } finally {
      // A dispose inside the drain opens no window.
      if (!this.#disposed) this.#openWindow(F);
    }
  }

  /** The frame write opens the window; its first command takes the snapshot to put back (§5.7). */
  #openWindow(F: Ms): void {
    const win: FrameWindow = { F, snapshot: null, outside: [] };
    this.#window = win;
    const end = () => {
      if (this.#window === win) this.#endWindow();
    };
    // The window ends in a task after the paint that runs ahead of waiting
    // timers and messages (input events can still come first, §5.7). An
    // afterFrame that throws is reported and the default ends the window,
    // so no path leaves it open.
    const clock = this.#clock;
    if (!clock.afterFrame) return postFirst(end);
    try {
      clock.afterFrame(end);
    } catch (e) {
      report(e);
      postFirst(end);
    }
  }

  #endWindow(): void {
    const win = this.#window;
    if (!win) return;
    this.#window = null;
    if (win.snapshot) this.#core.dropSnapshot();
    const held = this.#held ?? [];
    this.#held = null;
    // A handler may dispose the player: settlements are still delivered,
    // the other notifications and the outside functions are dropped.
    for (const d of held) {
      if (this.#disposed && d.kind !== 'settle' && d.kind !== 'promise')
        continue;
      try {
        d.run();
      } catch (e) {
        report(e);
      }
    }
    for (const o of win.outside) {
      if (this.#disposed) {
        o.resolve(undefined);
        continue;
      }
      try {
        o.resolve(o.fn());
      } catch (e) {
        o.reject(e);
      }
    }
  }

  #onTimer(at: Ms): void {
    if (this.#disposed) return;
    if (this.#window) this.#endWindow();
    // Never before the last entry, nor a time a playback settled 'ended'
    // at, as a command's time (see #onFrame).
    const w = Math.max(
      at,
      this.#latestWritten,
      this.#core.lastAt,
      this.#endedAt
    );
    const due =
      this.#afters.some((a) => this.#afterTime(a) <= w) || this.#endsBy(w);
    if (!due && w <= this.#latestWritten) return;
    // A throw from user code in the drain (a callback's timer cancellation,
    // a setter in its write) still leaves the timer its write; the first
    // error is thrown after.
    const failed: unknown[] = [];
    try {
      this.#drain(w);
    } catch (e) {
      failed.push(e);
    }
    if (this.#disposed) return throwFirst(failed);
    try {
      // Not before what a callback in the drain wrote.
      this.#write(Math.max(w, this.#latestWritten, this.#core.lastAt), false);
    } catch (e) {
      failed.push(e);
    }
    throwFirst(failed);
  }

  /** Runs a command inside the frame window, then puts the painted frame back (§5.7). */
  #inWindow<T>(what: string, run: () => T, reaches: (at: Ms) => boolean): T {
    const win = this.#window!;
    const at = Math.max(nextUp(win.F), this.#core.lastAt);
    if (
      reaches(at) ||
      this.#afters.some((a) => !this.#isDropped(a) && this.#afterTime(a) <= at)
    ) {
      throw windowError(`${what} reaching a pending after`);
    }
    const snapshot = (win.snapshot ??= this.#core.snapshot());
    const failed: unknown[] = [];
    let result: T;
    try {
      result = run();
    } catch (e) {
      failed.push(e);
    }
    // Disposed from user code in the command: the page is left as it is.
    if (!this.#disposed) {
      this.#duringWrite(() => {
        this.#core.putBack(snapshot, failed);
        if (!this.#disposed) this.#safeDraw(win.F);
      });
    }
    throwFirst(failed);
    return result!;
  }

  #closed(m: Ms): boolean {
    return this.#lastFrame >= m || this.#latestWritten > m;
  }

  /**
   * Memory (§5.7): drops released placements once their release time is
   * closed, and spent placements once a time after `E` is written, after
   * storing every capture with a moment up to then.
   */
  #compact(): void {
    if (this.#released.size === 0 && this.#spendable.size === 0) return;
    const core = this.#core;
    const period = core.period;
    const released = [...this.#released].filter(
      (P) => P.period === period && this.#closed(P.control!.at)
    );
    for (const P of this.#released) {
      if (P.period !== period) this.#released.delete(P);
    }
    let c = -Infinity;
    for (const P of released) c = Math.max(c, P.control!.at);
    // A spent placement can still show its end values at E itself, and the
    // next frame can be drawn at the latest written time again: so it goes
    // once a time after E is written, not at a frame at E.
    const spent: Placement[] = [];
    if (this.#latestWritten > this.#spentMin) {
      let min = Infinity;
      for (const [P, E] of this.#spendable) {
        // An earlier period's go with it, in #dropBefore.
        if (P.period !== period) continue;
        if (this.#latestWritten > E) {
          spent.push(P);
          this.#spendable.delete(P);
          c = Math.max(c, E);
        } else if (E < min) min = E;
      }
      this.#spentMin = min;
    }
    if (released.length === 0 && spent.length === 0) return;
    const drop = [...released, ...spent];
    core.storeCapturesUpTo(period, c, new Set(drop));
    for (const P of drop) {
      core.countStale(P);
      unindex(P, true);
      core.forget(P);
      const i = core.entries.indexOf(P);
      if (i >= 0) core.entries.splice(i, 1);
      if (P.control) {
        const j = core.entries.indexOf(P.control);
        if (j >= 0) core.entries.splice(j, 1);
      }
      const pb = this.#byPlacement.get(P);
      if (this.#released.delete(P)) {
        if (pb) pb.dropped = true;
      } else if (pb && P.control === null) {
        // Not "dropped": its playback has ended, so its `after` callbacks
        // still run, late.
        pb.spentUncontrolled = true;
      }
    }
    core.entries.forEach((e, i) => (e.index = i));
    core.sweepUnstored(period);
  }

  /**
   * Caches when P is spent (§5.7), at `play` and after a control: the later
   * of its playback's end and every effective quiet time, when that is
   * finite. A released placement follows the release rule instead.
   */
  #spendableUpdate(P: Placement): void {
    if (!letGoSwitches.drop) return;
    const E = spentAt(P);
    if (P.control?.kind === 'release' || !Number.isFinite(E)) {
      this.#spendable.delete(P);
      return;
    }
    this.#spendable.set(P, E);
    if (E < this.#spentMin) this.#spentMin = E;
  }

  /**
   * Drops the entries before a reset; they can never show again (§5.7).
   * Playbacks the reset cut off already have their `cutAt`; the others ended
   * at or before it, so their `after` callbacks still run.
   */
  #dropBefore(r: Reset): void {
    this.#core.dropBefore(r);
    // The spent-time records go with their placements, so one still running
    // at the reset does not keep its period until its E passes. Released
    // ones went in the reset's own write (#compact).
    let min = Infinity;
    for (const [P, E] of this.#spendable) {
      if (P.period !== r.period) this.#spendable.delete(P);
      else if (E < min) min = E;
    }
    this.#spentMin = min;
  }

  // Idle work (§5.12).

  /**
   * Requests one idle period when a morph of a placement with no control
   * yet is not paired and its ends are known: authored, or captures already
   * stored. Only a clock with `idle` gets idle work, so a supplied clock
   * without it stays deterministic in time.
   */
  #requestIdle(): void {
    const clock = this.#clock;
    if (this.#disposed || this.#idleCancel || !clock.idle) return;
    if (!this.#core.idleMorph(this.#latestWritten, null)) return;
    this.#askIdle();
  }

  #askIdle(): void {
    this.#idleCancel = this.#clock.idle!((remaining) => {
      this.#idleCancel = null;
      this.#onIdle(remaining);
    });
  }

  /**
   * Pairs one morph ahead: the one that plays next whose estimate, which
   * the check made from its counts, fits the time left. A miss counts only
   * in a period of `IDLE_SHORT_MS` or more. Asks for the next idle period
   * while one is left. It computes no capture, never warns and writes
   * nothing.
   */
  #onIdle(remaining: () => Ms): void {
    if (this.#disposed) return;
    const left = this.#core.idleMorph(
      this.#latestWritten,
      (ms) => remaining() >= ms,
      IDLE_SHORT_MS
    );
    if (left) this.#askIdle();
  }

  // Commands.

  /**
   * Runs a command's steps with the player's time pinned at the command's
   * time, as an `after` runs (§5.7): user code they call (the clock's timer
   * cancellation as a playback settles) acts at that time, so its entries
   * and writes stay in time order with the command's.
   */
  #pinnedTo<T>(at: Ms, run: () => T): T {
    const pinned = this.#pinned;
    this.#pinned = at;
    try {
      return run();
    } finally {
      this.#pinned = pinned;
    }
  }

  /**
   * Places an animation at the command time, or at an allowed `at`. Writes
   * the state there first, then binds the animation. While it binds, a
   * command on the player or its playbacks (from a function value, a getter,
   * an ease, a value map or a value check) throws a `state` error before it
   * does anything, `after()` and `outside()` included.
   */
  play(anim: Animation, options: { at?: Ms } = {}): Playback {
    this.#guard('play');
    const steps = (at: Ms): Playback => {
      const prepare = (t: Ms) => {
        this.#write(t, false);
        // A settlement in it calls the clock's timer cancellation: as after
        // the drain, before anything is appended.
        this.#guard('play');
      };
      const P = this.#core.place(anim, at, prepare, 'play');
      const pb = new Playback(this, P);
      this.#byPlacement.set(P, pb);
      this.#spendableUpdate(P);
      this.#playbacks.add(pb);
      const natural = P.at + P.duration;
      if (Number.isFinite(natural)) {
        const e: EndEntry = { end: natural, seq: this.#playSeq++, pb };
        this.#ends.push(e);
        this.#endOf.set(pb, e);
      }
      if (P.hasMarkers) this.#reporting.push(P);
      // Once it has appended, a throw from the write (user code: a setter, a
      // settlement's timer cancellation) still leaves the playback its end
      // timer; the first error, the write's or the clock's timeout's, is
      // thrown after.
      const failed: unknown[] = [];
      try {
        this.#write(at, false);
      } catch (e) {
        failed.push(e);
      }
      const end = P.at + P.duration;
      if (pb.state === 'running' && Number.isFinite(end)) {
        try {
          pb.cancelTimer = chainTimeout(this.#clock, end, () =>
            this.#onTimer(end)
          );
        } catch (e) {
          failed.push(e);
        }
      }
      throwFirst(failed);
      this.#requestIdle();
      return pb;
    };
    const run = (at: Ms): Playback => this.#pinnedTo(at, () => steps(at));
    if (this.#window) {
      return this.#inWindow(
        'play',
        () => run(this.#commandAt(options.at, 'play')),
        () => false
      );
    }
    const at = this.#commandAt(options.at, 'play');
    this.#drain(at);
    this.#guard('play'); // an after in the drain may have disposed
    return run(at);
  }

  /** @internal */
  control(
    pb: Playback,
    kind: 'finish' | 'cancel' | 'release',
    options: { at?: Ms }
  ): void {
    this.#guard(kind);
    const { at } = options;
    // Dropped as spent with no control, in the current period: what the
    // control would append shows nothing, so it appends nothing, but it
    // drains and writes as on the kept placement (§5.7).
    const spent = () =>
      pb.spentUncontrolled && pb.placement.period === this.#core.period;
    // Dropped, cut off by a reset, or already controlled: nothing to do.
    const gone = () =>
      !spent() &&
      (pb.dropped ||
        pb.cutAt !== null ||
        pb.placement.control !== null ||
        this.#core.entries.indexOf(pb.placement) < 0);
    if (gone()) return;
    const steps = (t: Ms, drainAfter: boolean) => {
      // The command's write is the first at or after an end it passes, so
      // those playbacks end before the control settles anything (§5.7).
      this.#settleEnded(t);
      // A settlement calls the clock's timer cancellation, which may have
      // disposed the player or reset it: as after the drain.
      this.#guard(kind);
      if (gone()) return;
      // Once it has acted, a throw from user code (its own playback's timer
      // cancellation, a callback's in the drain) cuts none of the rest
      // short: the first one is thrown after the write.
      const failed: unknown[] = [];
      if (spent()) {
        // It counts as the playback's control, as on the kept placement:
        // cleared before the drain, so a control from an `after` in it, and
        // every later one, does nothing. Its playback has ended already.
        pb.spentUncontrolled = false;
        if (kind === 'release') pb.released = true;
      } else {
        const c = this.#core.control(pb.placement, kind, t);
        if (!c) return;
        if (kind === 'release') {
          pb.released = true;
          this.#released.add(pb.placement);
        }
        this.#spendableUpdate(pb.placement);
        const endless = pb.duration === Infinity;
        try {
          this.#settle(
            pb,
            kind === 'finish' && !endless ? 'finished' : 'cancelled'
          );
        } catch (e) {
          failed.push(e);
        }
      }
      if (drainAfter) {
        try {
          this.#drain(t);
        } catch (e) {
          failed.push(e);
        }
      }
      try {
        this.#write(t, false);
        this.#requestIdle();
      } catch (e) {
        failed.push(e);
      }
      throwFirst(failed);
    };
    const run = (t: Ms, drainAfter: boolean) =>
      this.#pinnedTo(t, () => steps(t, drainAfter));
    if (this.#window) {
      const hasAfter = this.#afters.some((a) => a.playback === pb);
      this.#inWindow(
        kind,
        () => run(this.#commandAt(at, kind), false),
        () => hasAfter && kind !== 'release'
      );
      return;
    }
    const t = this.#commandAt(at, kind);
    this.#drain(t);
    this.#guard(kind);
    // The drain may have reset the player or controlled the playback.
    if (gone()) return;
    run(t, true);
  }

  /** Appends a reset: earlier placements show nothing, and their channels go back to their baselines. */
  reset(options: { at?: Ms } = {}): void {
    this.#guard('reset');
    const steps = (at: Ms) => {
      this.#settleEnded(at);
      // A settlement calls the clock's timer cancellation: as after the drain.
      this.#guard('reset');
      const closed = this.#core.period;
      const r = this.#core.reset(at);
      // Its drawers are drawn once more, unbound, at the next draw pass
      // (§5.7): a target that follows the writes learns the play ended.
      this.#core.closeDrawers(closed);
      const cut = [...this.#playbacks].filter(
        (pb) => pb.placement.index < r.index
      );
      for (const pb of cut) if (pb.end > at) pb.cutAt = at;
      // A reset or a dispose from a timer cancellation does the rest.
      const done = () => this.#disposed || this.#core.period !== r.period;
      // A throw from one cuts none of the others short; it is thrown once
      // the reset is done.
      const failed: unknown[] = [];
      for (const pb of cut) {
        try {
          this.#settle(pb, 'cancelled');
        } catch (e) {
          failed.push(e);
        }
        if (done()) break;
      }
      if (!done()) {
        try {
          this.#write(at, false);
        } catch (e) {
          failed.push(e);
        }
      }
      // A throw from the write (a setter) leaves the entries before the
      // reset and the cut playbacks' callbacks to drop.
      if (!done()) {
        try {
          this.#dropBefore(r);
          this.#dropAfters();
          this.#requestIdle();
        } catch (e) {
          failed.push(e);
        }
      }
      throwFirst(failed);
    };
    const run = (at: Ms) => this.#pinnedTo(at, () => steps(at));
    if (this.#window) {
      this.#inWindow(
        'reset',
        () => run(this.#commandAt(options.at, 'reset')),
        () => false
      );
      return;
    }
    const at = this.#commandAt(options.at, 'reset');
    this.#drain(at);
    this.#guard('reset');
    run(at);
  }

  /**
   * Runs `fn` at a playback's effective end, or at a time, with the player's
   * time pinned there (§5.7). Returns a promise of its result.
   */
  after<T>(previous: Playback | Ms, fn: (t: Ms) => T): Promise<T | undefined> {
    this.#core.notBinding('after');
    let resolve!: (v: unknown) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T | undefined>((res, rej) => {
      resolve = res as (v: unknown) => void;
      reject = rej;
    });
    if (this.#disposed) {
      resolve(undefined);
      return promise;
    }
    const pb = previous instanceof Playback ? previous : null;
    // One that ended first runs late, below.
    if (pb && this.#dropsAfters(pb)) {
      resolve(undefined);
      return promise;
    }
    if (!pb && (typeof previous !== 'number' || Number.isNaN(previous))) {
      throw new TempoError('state', 'after: expects a playback or a time');
    }
    const time = pb ? pb.end : (previous as Ms);
    // A time is late when no entry may be appended there: at or before the
    // last frame, or before another write. Like an explicit `at`, it is
    // checked against the floor itself, not the next grid time (§5.7).
    const late = pb ? pb.state !== 'running' : time < this.#floor;
    const entry: PendingAfter = {
      seq: this.#seq++,
      playback: late ? null : pb,
      at: late ? null : pb ? null : time,
      fn: fn as (t: Ms) => unknown,
      resolve,
      reject,
      cancelTimer: null,
    };
    if (late) {
      if (this.#window) throw windowError('a late after registration');
      const T = this.#commandTime();
      (entry as { at: Ms | null }).at = T;
      if (this.#inAfter) {
        this.#afters.push(entry);
        return promise;
      }
      this.#drain(T);
      if (this.#disposed) {
        resolve(undefined);
        return promise;
      }
      this.#afters.push(entry);
      this.#drain(T);
      return promise;
    }
    this.#afters.push(entry);
    if (!pb && Number.isFinite(time)) {
      entry.cancelTimer = chainTimeout(this.#clock, time, () =>
        this.#onTimer(time)
      );
    }
    return promise;
  }

  /**
   * The host-render transaction at the command time (§5.6). A player has no
   * `inPage` (nor `mark()`, `rewind()`, `targets()` or `dropBefore()`): those
   * are for export checkpoints, on a manual program (§5.7).
   */
  update(render?: () => void): UpdateResult {
    this.#core.notBinding('update');
    if (arguments.length > 1) {
      throw new TempoError(
        'state',
        'update: a player takes only a render; inPage is for a manual program (§5.7)'
      );
    }
    this.#guard('update');
    if (this.#window) throw windowError('update');
    const t = this.#commandTime();
    this.#drain(t);
    this.#guard('update');
    const acted: unknown[] = [];
    let firstFailed: boolean | undefined;
    const result = this.#core.update(
      t,
      render,
      (time, errors) => {
        this.#write(time, false, errors);
        if (firstFailed === undefined) {
          firstFailed = errors.length > 0;
          // A draw may have disposed the player after a failure.
          if (this.#disposed) throwFirst(errors);
          this.#guard('update');
        }
      },
      acted
    );
    // A first-write failure still leaves the update its idle work (item 205).
    if (!firstFailed) throwFirst(acted);
    try {
      this.#requestIdle();
    } catch (e) {
      acted.push(e);
    }
    throwFirst(acted);
    return result;
  }

  /** Runs `fn` now, or at the end of the frame window; returns a promise of its result. */
  outside<T>(fn: () => T): Promise<T | undefined> {
    this.#core.notBinding('outside');
    if (this.#window) {
      return new Promise<T | undefined>((resolve, reject) => {
        this.#window!.outside.push({
          fn,
          resolve: resolve as (v: unknown) => void,
          reject,
        });
      });
    }
    try {
      return Promise.resolve(fn());
    } catch (e) {
      return Promise.reject(e);
    }
  }

  /** Writes the sample at the command time; returns that time. */
  write(): Ms {
    this.#guard('write');
    const t = this.#commandTime();
    if (this.#window) return t;
    this.#drain(t);
    this.#guard('write');
    this.#write(t, false);
    return t;
  }

  check(): Violation[] {
    return this.#core.check(this.#latestWritten);
  }

  invalidate(target: object): void {
    this.#core.notBinding('invalidate');
    this.#core.invalidate(target);
  }

  /**
   * Cancels playbacks, drops pending callbacks and stops writing. Targets
   * drawn after every write get one last draw with `unbound: true`.
   */
  dispose(): void {
    this.#core.notBinding('dispose');
    if (this.#disposed) return;
    this.#disposed = true;
    // A throw from the clock's code (the frame unsubscribe, the idle
    // cancellation, a timer cancellation, or a command run from one that
    // throws, the player being disposed) cuts none of the rest short; the
    // first one is thrown at the end.
    const failed: unknown[] = [];
    const idleCancel = this.#idleCancel;
    this.#idleCancel = null;
    for (const stop of [this.#unsubscribe, idleCancel]) {
      try {
        stop?.();
      } catch (e) {
        failed.push(e);
      }
    }
    const playbacks = [...this.#playbacks];
    this.#playbacks.clear();
    this.#ends.filter(() => false);
    this.#endsLeft = 0;
    for (const pb of playbacks) {
      try {
        pb.settle('cancelled');
      } catch (e) {
        failed.push(e);
      }
    }
    const afters = this.#afters;
    this.#afters = [];
    for (const a of afters) {
      try {
        a.cancelTimer?.();
      } catch (e) {
        failed.push(e);
      }
      this.deliver('promise', () => a.resolve(undefined));
    }
    this.#reporting = [];
    // Held deliveries, in a window or in a frame callback's drain: the
    // settlements are delivered, markers and 'frame' events dropped.
    const held = this.#held ?? [];
    this.#held = null;
    for (const d of held) {
      if (d.kind === 'settle' || d.kind === 'promise') {
        try {
          d.run();
        } catch (e) {
          report(e);
        }
      }
    }
    const win = this.#window;
    if (win) {
      this.#window = null;
      for (const o of win.outside) o.resolve(undefined);
    }
    if (!this.#writing) this.#drawEnd();
    throwFirst(failed);
  }

  #drawEnd(): void {
    if (this.#latestWritten > -Infinity)
      this.#core.drawEnd(this.#drawInfo(this.#latestWritten), (target, e) =>
        this.#drawn(target, e, true)
      );
  }
}

/**
 * The idle period, in ms, a morph's miss needs to count (§5.12): a period
 * on a busy page too short for most pairings is not held against a part.
 */
const IDLE_SHORT_MS = 5;

export function createPlayer(options: PlayerOptions = {}): Player {
  return new Player(options);
}
