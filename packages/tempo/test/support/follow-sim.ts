import {
  Follower,
  type FollowPort,
  type SeekKind,
} from '../../src/media-follow.ts';
import {
  createPlayer,
  drawEachWrite,
  drawTarget,
  quantize,
  type Clock,
  type DrawInfo,
  type Player,
} from '../../src/index.ts';
import { FakeClock } from './fake-clock.ts';

/**
 * Follow mode on a modelled element and a real player (the way the design
 * moot measured it): a display that ticks at `display` Hz; a player on a
 * clock that writes at every display frame, every `writeEvery`-th one, or on
 * a quantized grid; a target that records each write, the turn's last acted
 * on (every frame, timer and command is a turn), a turn with an unbound
 * record ending in a stop; and an element that plays
 * at `clipRate` × its playbackRate, seeks one at a time with one queued,
 * each seek two display frames after the last delivery or pause, then
 * `seekMs`, then two display frames to confirm.
 */
export interface SimOptions {
  display?: number;
  fps?: number;
  seekMs?: number;
  writeEvery?: number;
  grid?: [number, number];
  /** The element's own speed against real time (1 exact; under 1 lags). */
  clipRate?: number;
  catchUp?: boolean;
  loopMs?: number;
  /** Where the display's time starts (ms): a phase. */
  start?: number;
  /** Frames the clip has (clamping); default plenty. */
  frames?: number;
}

export interface SimEvent {
  t: number;
  kind: 'play' | 'pause' | SeekKind | 'rate' | 'warn' | 'confirm';
  value?: number;
}

export class Sim {
  readonly display: number;
  readonly fps: number;
  readonly frameMs: number;
  readonly seekMs: number;
  readonly clipRate: number;
  readonly events: SimEvent[] = [];
  readonly clock: FakeClock;
  readonly player: Player;
  readonly target: { time: number };
  readonly follower: Follower;
  t: number;
  #frame = 0;
  #writeEvery: number;
  #pending: { v: number; t: number } | undefined;
  /** The turn holds a player's unbound real-time record (§7). */
  #unboundTurn = false;
  /** The model element. */
  paused = true;
  pos = 0;
  rate = 1;
  #running:
    | { frame: number; stage: 'before' | 'seeking' | 'after'; until: number }
    | undefined;
  #queued: number | undefined;
  #confirmed: number | undefined = 0;
  #sinceEvent = 10;
  #lastWrite = -Infinity;
  #intervals: number[] = [];
  #framesSinceWrite = 0;
  #frames: number;
  #loopMs: number | undefined;
  catchUp: boolean;
  /** Each record acted on. */
  readonly records: { v: number; t: number }[] = [];

  constructor(o: SimOptions = {}) {
    this.display = o.display ?? 60;
    this.fps = o.fps ?? 50;
    this.frameMs = 1000 / this.fps;
    this.seekMs = o.seekMs ?? 50;
    this.clipRate = o.clipRate ?? 1;
    this.catchUp = o.catchUp ?? false;
    this.#writeEvery = o.writeEvery ?? 1;
    this.#frames = o.frames ?? 1_000_000;
    this.#loopMs = o.loopMs;
    this.t = o.start ?? 0;
    const fake = new FakeClock();
    fake.t = this.t;
    this.clock = fake;
    const wrapped: Clock = {
      now: () => fake.now(),
      frame: (cb) => fake.frame(cb),
      // Each timer is a turn of its own.
      timeout: (at, cb) =>
        fake.timeout(at, () => {
          cb();
          this.flush();
        }),
      afterFrame: (cb) =>
        fake.afterFrame(() => {
          cb();
          this.flush();
        }),
    };
    const clock = o.grid ? quantize(wrapped, { rate: o.grid }) : wrapped;
    this.player = createPlayer({ clock });
    const sim = this;
    const target = {
      time: 0,
      [drawEachWrite]: true as const,
      [drawTarget](info?: DrawInfo) {
        if (info!.unbound === true && info!.realTime) sim.#unboundTurn = true;
        sim.#write(target.time, info!.time);
      },
    };
    this.target = target;
    const port: FollowPort = {
      frameMs: this.frameMs,
      loopMs: () => this.#loopMs,
      frameOf: (v) => {
        let x = v;
        if (this.#loopMs)
          x = ((x % this.#loopMs) + this.#loopMs) % this.#loopMs;
        const f = Math.floor(x / this.frameMs + 1e-6);
        return Math.min(this.#frames - 1, Math.max(0, f));
      },
      position: () => this.pos,
      atEnd: () => false,
      endMs: () => undefined,
      silent: () => true,
      toJudge: () => false,
      pendingSeek: () => this.#queued ?? this.#running?.frame,
      correctionAllowed: () => this.catchUp,
      pause: () => {
        if (!this.paused) {
          this.paused = true;
          this.#sinceEvent = 0;
          this.#log('pause');
        }
      },
      play: () => {
        this.paused = false;
        this.#confirmed = undefined;
        this.#log('play');
      },
      seek: (frame, kind) => this.#seek(frame, kind),
      rate: (r) => {
        this.rate = r;
        this.#log('rate', r);
      },
      warn: () => this.#log('warn'),
    };
    this.follower = new Follower(port);
  }

  #log(kind: SimEvent['kind'], value?: number): void {
    this.events.push({ t: this.t, kind, value });
  }

  #write(v: number, t: number): void {
    this.#pending = { v, t };
    const now = this.t;
    if (Number.isFinite(this.#lastWrite)) {
      this.#intervals.push(now - this.#lastWrite);
      if (this.#intervals.length > 8) this.#intervals.shift();
    }
    this.#lastWrite = now;
    this.#framesSinceWrite = 0;
  }

  /** The end of a turn: the record acted on. */
  flush(): void {
    const p = this.#pending;
    const unbound = this.#unboundTurn;
    this.#pending = undefined;
    this.#unboundTurn = false;
    if (!p) return;
    this.records.push(p);
    if (unbound) this.follower.end(p.v, p.t);
    else this.follower.record(p.v, p.t);
  }

  #seek(frame: number, kind: SeekKind): void {
    const last = this.#queued ?? this.#running?.frame;
    if (last === frame) return;
    if (last === undefined && this.#confirmed === frame && this.paused) {
      return;
    }
    this.#log(kind, frame);
    if (this.#running) this.#queued = frame;
    else this.#start(frame);
  }

  #start(frame: number): void {
    this.#running = { frame, stage: 'before', until: 0 };
    this.#confirmed = undefined;
  }

  /** Runs a command between frames, as its own turn. */
  command(fn: (player: Player) => void): void {
    fn(this.player);
    this.flush();
  }

  /** Runs display frames until `until` (ms of display time). */
  run(until: number): void {
    const step = 1000 / this.display;
    while (this.t + step <= until + 1e-9) {
      this.t += step;
      this.#frame++;
      if (!this.paused) {
        this.pos += step * this.rate * this.clipRate;
        if (this.#loopMs) this.pos %= this.#loopMs;
      }
      this.#elementFrame();
      this.clock.advance(this.t);
      this.flush();
      if (this.#frame % this.#writeEvery === 0) {
        this.clock.tick(this.t);
        this.flush();
      }
      this.#watchdog();
    }
  }

  #elementFrame(): void {
    this.#sinceEvent++;
    const r = this.#running;
    if (!r) return;
    if (r.stage === 'before' && this.#sinceEvent >= 2) {
      r.stage = 'seeking';
      r.until = this.t + this.seekMs;
      this.pos = (r.frame + 0.5) * this.frameMs;
    } else if (r.stage === 'seeking' && this.t >= r.until) {
      r.stage = 'after';
      this.#sinceEvent = 0;
    } else if (r.stage === 'after' && this.#sinceEvent >= 2) {
      this.#running = undefined;
      this.#confirmed = r.frame;
      this.#log('confirm', r.frame);
      if (this.#queued !== undefined) {
        const q = this.#queued;
        this.#queued = undefined;
        if (q !== r.frame) this.#start(q);
        else this.follower.seekConfirmed();
      } else {
        this.follower.seekConfirmed();
      }
    }
  }

  #watchdog(): void {
    this.#framesSinceWrite++;
    if (!this.follower.active) return;
    const longest = Math.max(0, ...this.#intervals);
    if (this.#framesSinceWrite > 4 && this.t - this.#lastWrite >= 2 * longest) {
      this.follower.watchdog();
    }
  }

  get mode(): 'paused' | 'waiting' | 'playing' {
    return this.follower.mode;
  }

  /** The timeline's value now, as the player last wrote it. */
  get value(): number {
    return this.target.time;
  }

  count(kind: SimEvent['kind']): number {
    return this.events.filter((e) => e.kind === kind).length;
  }

  since(t: number): SimEvent[] {
    return this.events.filter((e) => e.t > t);
  }
}
