/**
 * Follow mode's classification (the media target on a real clock): which
 * records play, pause, seek, speed up or slow down the clip. Pure: it reads
 * and moves the element only through a `FollowPort`, so it runs on a modelled
 * element and a fake clock in a test. The media target wires it to the element.
 *
 * A turn a player marked unbound ends in a stop (`end()`). Each other
 * acted-on record (a turn's last write) is classified in order: the
 * first record; a time that went back; an unchanged value (a stop); no time
 * between records; in the fallback; 1×; off-rate. The reference is the
 * previous record that carried information; `Δt` is the change in the
 * write's time, `Δv` in the value (modulo the loop's length on a `loop`
 * element), `r = Δv / Δt`.
 */

/** Why a seek is made: its verdict follows from it. */
export type SeekKind = 'jump' | 'stop' | 'fallback' | 'watchdog';

/** What the classification reads and moves. */
export interface FollowPort {
  /** One frame (ms). */
  readonly frameMs: number;
  /** The loop's length (ms) on a `loop` element, else undefined. */
  loopMs(): number | undefined;
  /** The frame a timeline value shows (clamped). */
  frameOf(value: number): number;
  /** The clip's position now (ms): `currentTime`. */
  position(): number;
  /**
   * Whether a clip without `loop` has played to its end. `positionMs` is its
   * position as `position()` gave it.
   */
  atEnd(positionMs: number): boolean;
  /**
   * Where a clip without `loop` ends (ms): by its frame count or by the file,
   * whichever is first. Undefined on a `loop` element.
   */
  endMs(): number | undefined;
  /** The element makes no sound now: `muted`, or `volume` 0. */
  silent(): boolean;
  /**
   * A seek the target didn't make on its looping play (a native wrap, a page
   * seek) runs: a record after it is judged.
   */
  toJudge(): boolean;
  /** The frame the last requested seek fetches, while one runs or is queued. */
  pendingSeek(): number | undefined;
  /**
   * Whether the rate may be corrected now, either way (`sync`, and for
   * `'auto'` silence).
   */
  correctionAllowed(): boolean;
  pause(): void;
  play(): void;
  /** Latest-wins; a frame already shown or already coming starts nothing. */
  seek(frame: number, kind: SeekKind): void;
  rate(r: number): void;
  warn(message: string): void;
}

interface Point {
  /** The write's time. */
  t: number;
  /** The value. */
  v: number;
}

/** A 1× line: value `v` at time `t`. */
type Line = Point;

/** Within this of 1 is 1× (0.1 %). */
const ONE_X = 0.001;
/** An unchanged value: at most 1 µs apart (ms). */
const UNCHANGED = 1e-3;
/**
 * A clip within this of where a catch-up found it stands still (ms). The
 * `currentTime` of a clip that starts creeps by a small step before it
 * repeats exactly.
 */
const STANDS = 1;
/** The rate a lagging clip catches up at. */
const CATCH_UP = 1.25;
/** The rate a clip that is ahead is held back at. */
const HOLD_BACK = 0.75;
/** What one second at 1.25× or 0.75× closes against a 1× line (ms): §6's limit. */
const CORRECTION_LIMIT = 250;
/**
 * How long after a correction gives up the next one may start, in record time
 * (ms). Each further give-up doubles it, until a correction ends normally or
 * the play ends.
 */
const RETRY_AFTER = 10_000;
/**
 * How much further from the timeline than its start left it a playing clip may
 * get, when no correction can act, before it is sought (ms): silent, and
 * audible, where a seek also breaks the sound. Never less than two frames. The
 * start's own distance isn't counted, so a slow seek isn't the reason for the
 * next one.
 */
const SEEK_LIMIT = 500;
const SEEK_LIMIT_AUDIBLE = 1000;
/** The least time between two such seeks, in record time (ms). */
const SEEK_AFTER = 10_000;
/** A clip without `loop` isn't sought this close to its end (ms). */
const SEEK_TAIL = 1000;
/**
 * How long after a play's first check its landing may be read (ms): a clip
 * with a sound track stands still for 50 to 100 ms after `play()`.
 */
const LANDS_AFTER = 100;

/** A running rate correction: a catch-up or a hold-back. */
interface Correction {
  readonly rate: typeof CATCH_UP | typeof HOLD_BACK;
  /** The progress check's start: the record's time, and how far off it was. */
  readonly since: number;
  readonly by: number;
  /**
   * A catch-up's, until the clip first moves: where the clip was when it
   * started, and whether a later record found it still there.
   */
  readonly start?: { readonly position: number; readonly stood: boolean };
  /**
   * In the second that a clip which stood still gets once it moves: how far
   * behind it was at that second's start, when it was read.
   */
  readonly resumed?: number;
}

/**
 * What decides a record's seek beside its value: where the clip is against the
 * play's line (ms), and what holds for it. Read once per record.
 */
interface Sample {
  /** Whether the clip was at its end, and whether it was silent. */
  ended: boolean;
  silent: boolean;
  /** The position as read. */
  position: number;
  /** How long after the record's time it was read. */
  late: number;
  /** The line less the position as read: above 0, the clip is behind. */
  off: number;
  /**
   * How far ahead the clip was at the record's time: what it played between
   * that time and the read is taken off. 0 when it isn't ahead.
   */
  ahead: number;
  /** Whether the play's rate might be corrected then. */
  allowed: boolean;
  /** `toJudge()` and `endMs()` of the port. */
  toJudge: boolean;
  end: number | undefined;
}

/**
 * What a record goes by, read once: by its first prediction, if it has one, so
 * that a verdict captured before the record is the record's own, also when the
 * page or an event changed the element between them.
 */
interface Reading {
  /** The record it is for. */
  readonly t: number;
  readonly v: number;
  /** `loopMs()` of the port, and the frame the value shows. */
  readonly loopMs: number | undefined;
  readonly frame: number;
  /** The frame at the position of a clip at rest, once it is asked for. */
  rest?: number;
  /** A playing clip against its line, once it is asked for. */
  playing?: { readonly line: Line; readonly sample: Sample };
}

/** How far off a play is, from check to check. Replaced, never changed. */
interface Drift {
  /** The play's first check: the record's time. */
  readonly since: number;
  /** The position at the last check. */
  readonly position: number;
  /**
   * How far off the start left the clip, either way: undefined until it is
   * read, then the same until the next `play()`.
   */
  readonly landing: number | undefined;
  /** Past the limit at the last check: 1 behind, -1 ahead, 0 not past it. */
  readonly past: number;
}

/** The classification's state, saved around a prediction. */
interface Saved {
  ref: Point | undefined;
  mode: 'paused' | 'waiting' | 'playing';
  jump: Line | undefined;
  line: Line | undefined;
  offRate: number;
  fallback: { slope: number; ones: number; cut: boolean } | undefined;
  warned: boolean;
  refused: boolean;
  allowed: boolean;
  correction: Correction | undefined;
  aheads: number;
  retryAt: number | undefined;
  retryAfter: number;
  warnedRate: boolean;
  last: Point | undefined;
  drift: Drift | undefined;
  seekAt: number;
  warnedSeek: boolean;
}

/** What a record would do, as `Follower.predict()` gives it. */
export type Predicted =
  { kind: 'play' } | { kind: 'seek'; frame: number; seek: SeekKind };

export class Follower {
  #port: FollowPort;
  #ref: Point | undefined;
  /** paused; waiting for a seek before it plays; playing. */
  #mode: 'paused' | 'waiting' | 'playing' = 'paused';
  /** The jump's line, while it stands. */
  #jump: Line | undefined;
  /** The play's line, while waiting or playing. */
  #line: Line | undefined;
  #offRate = 0;
  #fallback: { slope: number; ones: number; cut: boolean } | undefined;
  /** The fallback's warning was given since the last stop. */
  #warned = false;
  /** play() was refused: no start again until the history is cleared. */
  #refused = false;
  /** Whether this play's rate may be corrected. */
  #allowed = false;
  #correction: Correction | undefined;
  /** 1× records in a row more than two frames ahead, with no correction. */
  #aheads = 0;
  /**
   * The last correction gave up: the record time from which the next may
   * start. It stays set through that one, until one ends normally or the
   * play does.
   */
  #retryAt: number | undefined;
  /**
   * How long the next give-up waits. A correction that ends normally, or the
   * end of the play (a stop, a reset, an interruption, the watchdog), puts it
   * back; a jump or a cut doesn't: a loop that is jumped each lap would
   * otherwise never get past the first wait.
   */
  #retryAfter = RETRY_AFTER;
  /** The give-up's warning was given since the last stop. */
  #warnedRate = false;
  /** The last record, for the watchdog. */
  #last: Point | undefined;
  /** This play's distance from its line, from its first check. */
  #drift: Drift | undefined;
  /**
   * The record time from which a clip that drifted may be sought again. A jump
   * or a cut leaves it, as it leaves `#retryAfter`.
   */
  #seekAt = -Infinity;
  /** The warning of such a seek was given since the last stop. */
  #warnedSeek = false;
  /** The record's reading. Not saved around `predict()`: the record uses it. */
  #read: Reading | undefined;

  constructor(port: FollowPort) {
    this.#port = port;
  }

  /** Whether the clip plays or waits for a seek to play (for the watchdog). */
  get active(): boolean {
    return this.#mode !== 'paused';
  }

  get mode(): 'paused' | 'waiting' | 'playing' {
    return this.#mode;
  }

  get inFallback(): boolean {
    return this.#fallback !== undefined;
  }

  /**
   * What `record(v, t, judge, now)` would do, with nothing done: the plays
   * and seeks it would ask for, in order. The state is put back after.
   * `pendsAfter(f)` says which frame a seek it asked for leaves pending
   * (undefined when the frame already shows).
   */
  predict(
    v: number,
    t: number,
    pendsAfter: (frame: number) => number | undefined,
    judge = false,
    now?: () => number
  ): Predicted[] {
    const real = this.#port;
    const out: Predicted[] = [];
    let pending: { frame: number | undefined } | undefined;
    this.#port = {
      frameMs: real.frameMs,
      loopMs: () => real.loopMs(),
      frameOf: (x) => real.frameOf(x),
      position: () => real.position(),
      atEnd: (positionMs) => real.atEnd(positionMs),
      endMs: () => real.endMs(),
      silent: () => real.silent(),
      toJudge: () => real.toJudge(),
      pendingSeek: () => (pending ? pending.frame : real.pendingSeek()),
      correctionAllowed: () => real.correctionAllowed(),
      pause: () => {},
      play: () => void out.push({ kind: 'play' }),
      seek: (frame, seek) => {
        out.push({ kind: 'seek', frame, seek });
        pending = { frame: pendsAfter(frame) };
      },
      rate: () => {},
      warn: () => {},
    };
    const saved = this.#save();
    try {
      this.#record(v, t, judge, now);
    } finally {
      this.#restore(saved);
      this.#port = real;
    }
    return out;
  }

  #save(): Saved {
    return {
      ref: this.#ref,
      mode: this.#mode,
      jump: this.#jump,
      line: this.#line,
      offRate: this.#offRate,
      fallback: this.#fallback && { ...this.#fallback },
      warned: this.#warned,
      refused: this.#refused,
      allowed: this.#allowed,
      correction: this.#correction,
      aheads: this.#aheads,
      retryAt: this.#retryAt,
      retryAfter: this.#retryAfter,
      warnedRate: this.#warnedRate,
      last: this.#last,
      drift: this.#drift,
      seekAt: this.#seekAt,
      warnedSeek: this.#warnedSeek,
    };
  }

  #restore(s: Saved): void {
    this.#ref = s.ref;
    this.#mode = s.mode;
    this.#jump = s.jump;
    this.#line = s.line;
    this.#offRate = s.offRate;
    this.#fallback = s.fallback;
    this.#warned = s.warned;
    this.#refused = s.refused;
    this.#allowed = s.allowed;
    this.#correction = s.correction;
    this.#aheads = s.aheads;
    this.#retryAt = s.retryAt;
    this.#retryAfter = s.retryAfter;
    this.#warnedRate = s.warnedRate;
    this.#last = s.last;
    this.#drift = s.drift;
    this.#seekAt = s.seekAt;
    this.#warnedSeek = s.warnedSeek;
  }

  /**
   * Forgets everything, the give-up's wait too: a seek-mode record came, or
   * the target is gone.
   */
  reset(): void {
    if (this.#mode === 'playing') this.#port.pause();
    this.#read = undefined;
    this.#ref = undefined;
    this.#last = undefined;
    this.#mode = 'paused';
    this.#clearHistory();
  }

  /**
   * Classifies a record. With `judge`, it is the first record after a
   * `seeking` the target didn't cause on its looping play (a native wrap, a
   * page seek) reached `seeked`: if the record leaves the play running (no
   * stop, jump, discontinuity or fallback), the clip is judged against the
   * play's line (§6). `now` reads the clock `t` is on; without it the clip
   * is taken as read at `t`.
   */
  record(v: number, t: number, judge = false, now?: () => number): void {
    this.#record(v, t, judge, now);
    this.#read = undefined;
  }

  #record(v: number, t: number, judge: boolean, now?: () => number): void {
    const kept = this.#read;
    if (!kept || kept.t !== t || kept.v !== v) {
      const port = this.#port;
      this.#read = { t, v, loopMs: port.loopMs(), frame: port.frameOf(v) };
    }
    const before = this.#mode;
    this.#checkDue = false;
    this.#classify(v, t);
    const checked = this.#checkDue;
    const line = this.#line;
    if (before !== 'playing' || this.#mode !== 'playing' || !line) return;
    if (!judge && !checked) return;
    const s = this.#sample(line, t, now);
    // At every check, also one a correction takes: the landing is read, and the
    // record after a give-up is the second of two.
    const drifted = checked && this.#drifted(v, t, s);
    // The rate is corrected after the judgement: within two frames a wrap
    // starts and ends nothing, and a jump ends the play.
    if (judge && this.#judge(v, t, s) !== 'left') return;
    if (!checked) return;
    // Whether to seek is decided by what was allowed at the read. A correction
    // needs it now: an unmute since then has ended it.
    if (drifted && !this.#correctable(t, s.allowed)) this.#seekDrifted(t, s);
    else if (this.#correctable(t, this.#allowed)) this.#correct(t, s);
  }

  /**
   * Set by a 1× record on a playing clip: its distance is to be checked. Not
   * saved around `predict()`, as `record()` resets it first.
   */
  #checkDue = false;

  /** The rate may be corrected at `t`: allowed, and no give-up's wait runs. */
  #correctable(t: number, allowed: boolean): boolean {
    return allowed && (this.#retryAt === undefined || t >= this.#retryAt);
  }

  /**
   * The position and the time it is read at, side by side: once for a record,
   * at its first prediction if it has one.
   */
  #sample(line: Line, t: number, now: (() => number) | undefined): Sample {
    const reading = this.#read!;
    if (reading.playing?.line === line) return reading.playing.sample;
    const position = this.#port.position();
    const read = now ? now() - t : 0;
    // Not `Math.max()`: a clock that gives no number counts as on time.
    const late = read > 0 ? read : 0;
    const off = this.#wrap(line.v + (t - line.t) - position);
    const played = late * (this.#correction?.rate ?? 1);
    const sample: Sample = {
      position,
      late,
      off,
      ahead: Math.max(0, -off - played),
      ended: this.#port.atEnd(position),
      silent: this.#port.silent(),
      allowed: this.#allowed,
      toJudge: this.#port.toJudge(),
      end: this.#port.endMs(),
    };
    reading.playing = { line, sample };
    return sample;
  }

  /**
   * A loop's wrap or a page seek, judged by its effect: within two frames
   * of the play's line, nothing; further off, at most 250 ms and with a
   * correction trusted, left to the correction; otherwise a jump of the
   * record's frame. A correction is trusted when it is allowed and the last
   * one didn't give up: a retry isn't until it ends normally, so a clip whose
   * rate does nothing is still jumped. A clip that is ahead is measured at the
   * record's time when a correction is trusted, else as read.
   */
  #judge(v: number, t: number, s: Sample): 'none' | 'left' | 'jump' {
    const trusted = s.allowed && this.#retryAt === undefined;
    const d = s.off < 0 && trusted ? s.ahead : Math.abs(s.off);
    if (d <= 2 * this.#port.frameMs) {
      this.#aheads = 0;
      return 'none';
    }
    if (d <= CORRECTION_LIMIT && trusted) return 'left';
    this.#jumpTo(t);
    // A jump's record is the new reference (§7 point 3), also when it came
    // with no time since the one before.
    this.#ref = { t, v };
    return 'jump';
  }

  /**
   * Whether the clip has drifted so far that a seek should bring it back, when
   * no correction can: at two checks in a row, on the same side, further off
   * than its start left it by more than the limit, and moving between them. A
   * clip that stands (a stall, a pause by the page) isn't sought: a seek
   * wouldn't start it. Nor is one at its end or with the timeline in its last
   * second: past the end, by its frames or by the file, a jump would be to a
   * frame the timeline isn't at, and each later record would ask for another.
   */
  #drifted(v: number, t: number, s: Sample): boolean {
    const w = this.#drift;
    const { position, off, ahead, end } = s;
    const since = w?.since ?? t;
    const moved =
      w !== undefined &&
      !s.toJudge &&
      this.#wrap(position - w.position) > STANDS;
    const by = Math.max(off, ahead);
    const landing =
      w?.landing ?? (moved && t - since >= LANDS_AFTER ? by : undefined);
    const limit = Math.max(
      s.silent ? SEEK_LIMIT : SEEK_LIMIT_AUDIBLE,
      2 * this.#port.frameMs
    );
    const past =
      landing !== undefined && by > landing + limit ? Math.sign(off) : 0;
    this.#drift = { since, position, landing, past };
    if (past === 0 || past !== w?.past || !moved || s.ended) return false;
    return end === undefined || (v >= 0 && v + SEEK_TAIL < end);
  }

  /**
   * A jump of a clip that drifted, at most once in SEEK_AFTER, also when the
   * seek fails. What the seek takes is the next play's landing.
   */
  #seekDrifted(t: number, { off, ahead }: Sample): void {
    if (t < this.#seekAt) return;
    this.#seekAt = t + SEEK_AFTER;
    this.#jumpTo(t);
    if (this.#warnedSeek) return;
    this.#warnedSeek = true;
    this.#port.warn(
      `media: the clip was ${Math.round(Math.max(off, ahead))} ms ${off < 0 ? 'ahead of' : 'behind'} the timeline, with no rate correction to bring it back; it is paused and sought, at most once in ${SEEK_AFTER / 1000} s`
    );
  }

  #classify(v: number, t: number): void {
    this.#last = { t, v };
    const ref = this.#ref;
    // 0. The first record: compared with the frame shown.
    if (!ref) {
      this.#ref = { t, v };
      if (this.#far(v, t)) this.#jumpTo(t);
      return;
    }
    const dt = t - ref.t;
    const raw = v - ref.v;
    // 1. Time went back: a discontinuity.
    if (dt < -1) {
      if (this.#mode !== 'paused') this.#port.pause();
      this.#mode = 'paused';
      this.#clearHistory();
      this.#ref = { t, v };
      if (this.#far(v, t)) this.#jumpTo(t);
      return;
    }
    // 2. Unchanged: a stop once 1 ms has passed since the reference.
    if (Math.abs(raw) <= UNCHANGED) {
      if (dt >= 1) {
        this.#stop(this.#read!.frame);
        this.#ref = { t, v };
      }
      return;
    }
    // A refused play stays silent until the next start. Seek even a
    // change too small to count as a jump, keeping the refusal's verdict.
    if (this.#refused) {
      this.#port.seek(this.#read!.frame, 'fallback');
      this.#ref = { t, v };
      return;
    }
    const dv = this.#wrap(raw);
    // 3. No time between them: no rate. Before point 4, so in the fallback
    // too: a jump only when more than two frames off.
    if (Math.abs(dt) < 1) {
      if (this.#far(v, t)) {
        this.#jumpTo(t);
        this.#ref = { t, v };
      }
      return;
    }
    const r = dv / dt;
    const oneX = Math.abs(r - 1) <= ONE_X;
    // 4. In the fallback: seek every record.
    if (this.#fallback) {
      this.#inFallback(v, t, dt, r, oneX, ref);
      return;
    }
    if (oneX) {
      // 5. 1×.
      this.#offRate = 0;
      if (this.#far(v, t)) this.#jumpTo(t);
      else if (this.#mode === 'paused') this.#start(t);
      else if (this.#mode === 'playing') this.#checkDue = true;
    } else {
      // 6. Off-rate.
      this.#offRate++;
      this.#aheads = 0;
      if (this.#offRate >= 3) this.#enterFallback(r);
      else if (this.#far(v, t)) this.#jumpTo(t);
    }
    this.#ref = { t, v };
  }

  /**
   * The play that bound the target ended (an unbound turn, §7): a stop at
   * `v` at any distance and any `Δt`. A play or a pending start ends, the
   * history is cleared, and the record is the reference: a later measured
   * 1× interval starts the play again, after the stop's seek. `frame` is the
   * one `v` shows, when it was read before.
   */
  end(v: number, t: number, frame = this.#port.frameOf(v)): void {
    this.#read = undefined;
    this.#last = { t, v };
    this.#stop(frame);
    this.#ref = { t, v };
  }

  /** The target's seek confirmed and none runs or is queued. */
  seekConfirmed(): void {
    if (this.#mode !== 'waiting') return;
    this.#mode = 'playing';
    this.#port.play();
  }

  /** A seek failed: a wait ends without a play. */
  seekFailed(): void {
    if (this.#mode === 'waiting') this.#mode = 'paused';
    this.#jump = undefined;
    this.#line = undefined;
    this.#endCorrection();
  }

  /**
   * The frame shown was lost (a source change, a seek someone else made):
   * a play stops, and the history is cleared, as at a stop, with the seek
   * the target queues again in place of the stop's.
   */
  interrupted(): void {
    if (this.#mode === 'playing') this.#port.pause();
    this.#mode = 'paused';
    this.#clearHistory();
  }

  /** play() was refused: retried only at the next start. */
  playRefused(): void {
    this.#mode = 'paused';
    this.#refused = true;
    this.#line = undefined;
    this.#clearCorrection();
    // The promise can settle after the last draw.
    if (this.#last) {
      this.#port.seek(this.#port.frameOf(this.#last.v), 'fallback');
    }
  }

  /** No write for a while: pause and seek the last record's frame. */
  watchdog(): void {
    if (this.#mode === 'paused') return;
    this.#port.pause();
    this.#mode = 'paused';
    this.#clearHistory();
    if (this.#last) {
      this.#port.seek(this.#port.frameOf(this.#last.v), 'watchdog');
    }
  }

  /** `sync: 'auto'` decides again: an unmute ends a correction at once. */
  volumeChanged(): void {
    if (this.#mode === 'paused') return;
    this.#allowed = this.#port.correctionAllowed();
    if (!this.#allowed) this.#endCorrection();
  }

  // ---- the line -----------------------------------------------------------

  /** The nearest representative modulo the loop's length, in a record. */
  #wrap(d: number): number {
    const L = this.#read!.loopMs;
    if (!L) return d;
    return d - L * Math.round(d / L);
  }

  /** A frame's centre (ms). */
  #centre(f: number): number {
    return (f + 0.5) * this.#port.frameMs;
  }

  /** Where the clip is, or will be, for a record at `t`. */
  #base(t: number): number {
    if (this.#jump) return this.#jump.v + (t - this.#jump.t);
    if (this.#mode !== 'paused' && this.#line) {
      return this.#line.v + (t - this.#line.t);
    }
    const pending = this.#port.pendingSeek();
    if (pending !== undefined) return this.#centre(pending);
    const rest = (this.#read!.rest ??= this.#port.frameOf(
      this.#port.position()
    ));
    return this.#centre(rest);
  }

  /** More than two frames off the play's line. */
  #far(v: number, t: number): boolean {
    return Math.abs(this.#wrap(v - this.#base(t))) > 2 * this.#port.frameMs;
  }

  // ---- moves --------------------------------------------------------------

  #clearHistory(): void {
    this.#offRate = 0;
    this.#fallback = undefined;
    this.#jump = undefined;
    this.#line = undefined;
    this.#warned = false;
    this.#warnedRate = false;
    this.#refused = false;
    // A stop, a reset, an interruption or the watchdog ends the play, which a
    // give-up doesn't cause, so the next play starts at the first wait. A
    // jump keeps it: on a loop a give-up leads to one at the next wrap.
    this.#retryAfter = RETRY_AFTER;
    this.#seekAt = -Infinity;
    this.#warnedSeek = false;
    this.#clearCorrection();
  }

  /** Back to 1×, with no count towards a hold-back. */
  #endCorrection(): void {
    if (this.#correction) this.#port.rate(1);
    this.#correction = undefined;
    this.#aheads = 0;
  }

  /** As `#endCorrection()`, and the next may start at once. */
  #clearCorrection(): void {
    this.#endCorrection();
    this.#retryAt = undefined;
  }

  /** Pause, two frames, seek; paused until a 1× interval. */
  #jumpTo(t: number): void {
    if (this.#mode === 'playing') this.#port.pause();
    this.#mode = 'paused';
    const f = this.#read!.frame;
    this.#jump = { t, v: this.#centre(f) };
    this.#line = undefined;
    this.#clearCorrection();
    this.#port.seek(f, 'jump');
  }

  /** Pause, two frames, seek the exact frame; the history is cleared. */
  #stop(frame: number): void {
    if (this.#mode === 'playing') this.#port.pause();
    this.#mode = 'paused';
    this.#clearHistory();
    this.#port.seek(frame, 'stop');
  }

  /**
   * A 1× record starts the play, now or when the running seek confirms. What
   * may be corrected, and where the play starts, are read now, also after a
   * prediction: they decide nothing of this record's, and the next ones go by
   * where the clip is.
   */
  #start(t: number): void {
    this.#drift = undefined;
    this.#allowed = this.#port.correctionAllowed();
    this.#clearCorrection();
    const pending = this.#port.pendingSeek();
    if (pending !== undefined) {
      this.#line = this.#jump ?? { t, v: this.#centre(pending) };
      this.#mode = 'waiting';
      return;
    }
    this.#line = this.#jump ?? { t, v: this.#port.position() };
    this.#mode = 'playing';
    this.#port.play();
  }

  /**
   * The rate, checked at a 1× record. More than two frames behind the line:
   * 1.25× until less than one frame behind. More than two frames ahead at
   * two such records in a row: 0.75× until less than one frame ahead as
   * read, or not ahead at the record's time, so late reads don't slow a clip
   * that is behind. The record that ends one correction starts no other. One
   * that makes no headway through a second gives up: 1×, and none until its
   * wait is over. No headway is a lag that grew or a lead that didn't shrink.
   *
   * A catch-up that starts on a clip standing still, as while the page or the
   * element is held up, gets a second from the clip's first move forward, once
   * (`#resumed()`). A host that ignores the rate keeps the lag as it was then,
   * but for noise in the reads and a clock a little off the page's, so that
   * second must close more than a frame of it.
   *
   * A clip at its end can't follow a line that goes on: its rate is put back
   * to 1×, and that is no give-up.
   */
  #correct(t: number, s: Sample): void {
    const { position, late, off, ahead } = s;
    if (s.ended) {
      this.#endCorrection();
      return;
    }
    const F = this.#port.frameMs;
    if (!this.#correction) {
      if (off > 2 * F) {
        const start = { position, stood: false };
        this.#begin({ rate: CATCH_UP, since: t, by: off, start });
      } else if (ahead <= 2 * F) this.#aheads = 0;
      else if (++this.#aheads === 2) {
        this.#begin({ rate: HOLD_BACK, since: t, by: -off });
      }
      return;
    }
    const holding = this.#correction.rate === HOLD_BACK;
    const by = holding ? -off : off;
    if (by < F || (holding && ahead === 0)) {
      this.#clearCorrection();
      this.#retryAfter = RETRY_AFTER;
      return;
    }
    const c = (this.#correction = this.#resumed(this.#correction, t, s));
    if (t - c.since < 1000) return;
    // A host that ignores the rate keeps a lead as it is, so an unchanged
    // lead is no headway either.
    const headway =
      c.resumed !== undefined
        ? by + late < c.resumed - F
        : holding
          ? by < c.by
          : by <= c.by;
    if (headway) {
      this.#correction = { rate: c.rate, since: t, by };
      return;
    }
    this.#endCorrection();
    const wait = this.#retryAfter;
    this.#retryAt = t + wait;
    this.#retryAfter = 2 * wait;
    if (this.#warnedRate) return;
    this.#warnedRate = true;
    const what =
      c.resumed !== undefined
        ? 'came no more than a frame closer to the timeline'
        : holding
          ? 'came no closer to the timeline'
          : 'fell further behind';
    const where = `${Math.round(by)} ms${holding ? ' ahead' : ''}`;
    this.#port.warn(
      `media: the clip ${what} (${where}) through a second at ${c.rate}×; it plays at 1×, and may be corrected again after ${wait / 1000} s, then after twice as long each time that fails`
    );
  }

  /**
   * The running correction after a record that found the clip at `position`. A
   * catch-up's clip that stood still and now moves forward, with more to make
   * up than at the start, has its second start again; any first move ends the
   * wait for one. A new object, never a change to `c`: `predict()` keeps `c`.
   */
  #resumed(c: Correction, t: number, { position, late, off }: Sample) {
    const { rate, since, by, start } = c;
    if (!start) return c;
    const moved = this.#wrap(position - start.position);
    if (Math.abs(moved) <= STANDS) {
      return start.stood ? c : { ...c, start: { ...start, stood: true } };
    }
    return start.stood && moved > 0 && off > by
      ? { rate, since: t, by: off, resumed: off + late }
      : { rate, since, by };
  }

  #begin(c: Correction): void {
    this.#correction = c;
    this.#aheads = 0;
    this.#port.rate(c.rate);
  }

  #enterFallback(r: number): void {
    if (this.#mode === 'playing') this.#port.pause();
    this.#mode = 'paused';
    this.#jump = undefined;
    this.#line = undefined;
    this.#clearCorrection();
    this.#fallback = { slope: r, ones: 0, cut: false };
    if (!this.#warned) {
      this.#warned = true;
      this.#port.warn(
        `media: the timeline moves the clip at ${formatRate(r)}×, which follow mode does not play; it seeks each frame until three intervals measure 1×`
      );
    }
    this.#port.seek(this.#read!.frame, 'fallback');
  }

  #inFallback(
    v: number,
    t: number,
    dt: number,
    r: number,
    oneX: boolean,
    ref: Point
  ): void {
    const fb = this.#fallback!;
    const predicted = ref.v + fb.slope * dt;
    const near = Math.abs(this.#wrap(v - predicted)) <= 2 * this.#port.frameMs;
    this.#port.seek(this.#read!.frame, 'fallback');
    this.#ref = { t, v };
    if (oneX) {
      fb.ones++;
      if (fb.cut || fb.ones >= 3) {
        this.#exitFallback(t);
        return;
      }
    } else {
      fb.ones = 0;
      if (near) fb.slope = r;
    }
    fb.cut = !near;
  }

  /** Seek and confirm the current frame, then play: a jump's line. */
  #exitFallback(t: number): void {
    this.#fallback = undefined;
    this.#offRate = 0;
    const f = this.#read!.frame;
    this.#jump = { t, v: this.#centre(f) };
    this.#port.seek(f, 'fallback');
    this.#start(t);
  }
}

function formatRate(r: number): string {
  return Number.isFinite(r) ? String(Math.round(r * 1000) / 1000) : String(r);
}
