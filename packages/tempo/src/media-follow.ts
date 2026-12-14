/**
 * Follow mode's classification (the media target on a real clock): which
 * records play, pause, seek or speed up the clip. Pure: it reads and moves
 * the element only through a `FollowPort`, so it runs on a modelled element
 * and a fake clock in a test. The media target wires it to the element.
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
  /** The frame the last requested seek fetches, while one runs or is queued. */
  pendingSeek(): number | undefined;
  /** Whether a catch-up is allowed now (`sync`, and for `'auto'` silence). */
  catchUpAllowed(): boolean;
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
/** The rate a lagging clip catches up at. */
const CATCH_UP = 1.25;
/** What one second at 1.25× closes against a 1× line (ms): §6's limit. */
const CATCH_UP_LIMIT = 250;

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
  catchUp: boolean;
  catching: { since: number; lag: number } | undefined;
  gaveUp: boolean;
  last: Point | undefined;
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
  #catchUp = false;
  #catching: { since: number; lag: number } | undefined;
  #gaveUp = false;
  /** The last record, for the watchdog. */
  #last: Point | undefined;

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
   * What `record(v, t)` would do, with nothing done: the plays and seeks it
   * would ask for, in order. The state is put back after. `pendsAfter(f)`
   * says which frame a seek it asked for leaves pending (undefined when the
   * frame already shows).
   */
  predict(
    v: number,
    t: number,
    pendsAfter: (frame: number) => number | undefined,
    judge = false
  ): Predicted[] {
    const real = this.#port;
    const out: Predicted[] = [];
    let pending: { frame: number | undefined } | undefined;
    this.#port = {
      frameMs: real.frameMs,
      loopMs: () => real.loopMs(),
      frameOf: (x) => real.frameOf(x),
      position: () => real.position(),
      pendingSeek: () => (pending ? pending.frame : real.pendingSeek()),
      catchUpAllowed: () => real.catchUpAllowed(),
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
      this.record(v, t, judge);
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
      catchUp: this.#catchUp,
      catching: this.#catching,
      gaveUp: this.#gaveUp,
      last: this.#last,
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
    this.#catchUp = s.catchUp;
    this.#catching = s.catching;
    this.#gaveUp = s.gaveUp;
    this.#last = s.last;
  }

  /** Forgets everything: a seek-mode record came, or the target is gone. */
  reset(): void {
    if (this.#mode === 'playing') this.#port.pause();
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
   * play's line (§6).
   */
  record(v: number, t: number, judge = false): void {
    const before = this.#mode;
    // On a judged record the catch-up waits for the judgement (§6 reads a
    // catch-up "running or allowed, not given up" before this record's own
    // check): left to the catch-up, it then runs; within two frames the
    // wrap starts or ends nothing; a jump ends the play.
    this.#deferCatch = judge;
    this.#catchDue = false;
    try {
      this.#classify(v, t);
    } finally {
      this.#deferCatch = false;
    }
    let due = this.#catchDue;
    this.#catchDue = false;
    if (judge && before === 'playing' && this.#mode === 'playing') {
      if (this.#judge(v, t) !== 'left') due = false;
    }
    if (due && this.#mode === 'playing') this.#catch(t);
  }

  /** A judged record's catch-up, held until after the judgement. */
  #deferCatch = false;
  #catchDue = false;

  /**
   * A loop's wrap or a page seek, judged by its effect: within two frames
   * of the play's line, nothing; behind by more than two frames and at most
   * 250 ms with a catch-up allowed and not given up, left to the catch-up;
   * otherwise a jump of the record's frame.
   */
  #judge(v: number, t: number): 'none' | 'left' | 'jump' {
    const line = this.#line;
    if (!line) return 'none';
    const F = this.#port.frameMs;
    const off = this.#wrap(line.v + (t - line.t) - this.#port.position());
    if (Math.abs(off) <= 2 * F) return 'none';
    if (off > 0 && off <= CATCH_UP_LIMIT && this.#catchUp && !this.#gaveUp) {
      return 'left';
    }
    this.#jumpTo(v, t);
    // A jump's record is the new reference (§7 point 3), also when it came
    // with no time since the one before.
    this.#ref = { t, v };
    return 'jump';
  }

  #classify(v: number, t: number): void {
    this.#last = { t, v };
    const ref = this.#ref;
    // 0. The first record: compared with the frame shown.
    if (!ref) {
      this.#ref = { t, v };
      if (this.#far(v, t)) this.#jumpTo(v, t);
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
      if (this.#far(v, t)) this.#jumpTo(v, t);
      return;
    }
    // 2. Unchanged: a stop once 1 ms has passed since the reference.
    if (Math.abs(raw) <= UNCHANGED) {
      if (dt >= 1) {
        this.#stop(v);
        this.#ref = { t, v };
      }
      return;
    }
    // A refused play stays silent until the next start. Seek even a
    // change too small to count as a jump, keeping the refusal's verdict.
    if (this.#refused) {
      this.#port.seek(this.#port.frameOf(v), 'fallback');
      this.#ref = { t, v };
      return;
    }
    const dv = this.#wrap(raw);
    // 3. No time between them: no rate. Before point 4, so in the fallback
    // too: a jump only when more than two frames off.
    if (Math.abs(dt) < 1) {
      if (this.#far(v, t)) {
        this.#jumpTo(v, t);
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
      if (this.#far(v, t)) this.#jumpTo(v, t);
      else if (this.#mode === 'paused') this.#start(t);
      else if (this.#mode === 'playing') {
        if (this.#deferCatch) this.#catchDue = true;
        else this.#catch(t);
      }
    } else {
      // 6. Off-rate.
      this.#offRate++;
      if (this.#offRate >= 3) this.#enterFallback(v, r);
      else if (this.#far(v, t)) this.#jumpTo(v, t);
    }
    this.#ref = { t, v };
  }

  /**
   * The play that bound the target ended (an unbound turn, §7): a stop at
   * `v` at any distance and any `Δt`. A play or a pending start ends, the
   * history is cleared, and the record is the reference: a later measured
   * 1× interval starts the play again, after the stop's seek.
   */
  end(v: number, t: number): void {
    this.#last = { t, v };
    this.#stop(v);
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
    this.#endCatchUp();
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

  /** `sync: 'auto'` decides again: an unmute ends a catch-up at once. */
  volumeChanged(): void {
    if (this.#mode === 'paused') return;
    this.#catchUp = this.#port.catchUpAllowed();
    if (!this.#catchUp && this.#catching) {
      this.#catching = undefined;
      this.#port.rate(1);
    }
  }

  // ---- the line -----------------------------------------------------------

  /** The nearest representative modulo the loop's length. */
  #wrap(d: number): number {
    const L = this.#port.loopMs();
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
    return this.#centre(this.#port.frameOf(this.#port.position()));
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
    this.#refused = false;
    this.#endCatchUp();
  }

  #endCatchUp(): void {
    if (this.#catching) this.#port.rate(1);
    this.#catching = undefined;
    this.#gaveUp = false;
  }

  /** Pause, two frames, seek; paused until a 1× interval. */
  #jumpTo(v: number, t: number): void {
    if (this.#mode === 'playing') this.#port.pause();
    this.#mode = 'paused';
    const f = this.#port.frameOf(v);
    this.#jump = { t, v: this.#centre(f) };
    this.#line = undefined;
    this.#endCatchUp();
    this.#port.seek(f, 'jump');
  }

  /** Pause, two frames, seek the exact frame; the history is cleared. */
  #stop(v: number): void {
    if (this.#mode === 'playing') this.#port.pause();
    this.#mode = 'paused';
    this.#clearHistory();
    this.#port.seek(this.#port.frameOf(v), 'stop');
  }

  /** A 1× record starts the play, now or when the running seek confirms. */
  #start(t: number): void {
    this.#catchUp = this.#port.catchUpAllowed();
    this.#catching = undefined;
    this.#gaveUp = false;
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

  /** 1.25× while more than two frames behind the line, 1× a frame early. */
  #catch(t: number): void {
    if (!this.#catchUp || this.#gaveUp || !this.#line) return;
    const F = this.#port.frameMs;
    const lag = this.#wrap(
      this.#line.v + (t - this.#line.t) - this.#port.position()
    );
    const c = this.#catching;
    if (!c) {
      if (lag > 2 * F) {
        this.#catching = { since: t, lag };
        this.#port.rate(CATCH_UP);
      }
      return;
    }
    if (lag < F) {
      this.#catching = undefined;
      this.#port.rate(1);
      return;
    }
    if (t - c.since >= 1000) {
      if (lag > c.lag) {
        this.#catching = undefined;
        this.#gaveUp = true;
        this.#port.rate(1);
        this.#port.warn(
          `media: the clip fell further behind (${Math.round(lag)} ms) through a second at ${CATCH_UP}×; it plays at 1× for the rest of this play`
        );
      } else {
        this.#catching = { since: t, lag };
      }
    }
  }

  #enterFallback(v: number, r: number): void {
    if (this.#mode === 'playing') this.#port.pause();
    this.#mode = 'paused';
    this.#jump = undefined;
    this.#line = undefined;
    this.#endCatchUp();
    this.#fallback = { slope: r, ones: 0, cut: false };
    if (!this.#warned) {
      this.#warned = true;
      this.#port.warn(
        `media: the timeline moves the clip at ${formatRate(r)}×, which follow mode does not play; it seeks each frame until three intervals measure 1×`
      );
    }
    this.#port.seek(this.#port.frameOf(v), 'fallback');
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
    this.#port.seek(this.#port.frameOf(v), 'fallback');
    this.#ref = { t, v };
    if (oneX) {
      fb.ones++;
      if (fb.cut || fb.ones >= 3) {
        this.#exitFallback(v, t);
        return;
      }
    } else {
      fb.ones = 0;
      if (near) fb.slope = r;
    }
    fb.cut = !near;
  }

  /** Seek and confirm the current frame, then play: a jump's line. */
  #exitFallback(v: number, t: number): void {
    this.#fallback = undefined;
    this.#offRate = 0;
    const f = this.#port.frameOf(v);
    this.#jump = { t, v: this.#centre(f) };
    this.#port.seek(f, 'fallback');
    this.#start(t);
  }
}

function formatRate(r: number): string {
  return Number.isFinite(r) ? String(Math.round(r * 1000) / 1000) : String(r);
}
