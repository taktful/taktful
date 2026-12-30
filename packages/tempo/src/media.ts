import type { Animation } from './anim.ts';
import { ownOptions, shownValue, TempoError, thrownMessage } from './errors.ts';
import {
  acceptsValue,
  drawEachWrite,
  drawFailure,
  drawTarget,
  drawVerdict,
  type DrawInfo,
} from './keys.ts';
import { Follower, type FollowPort, type SeekKind } from './media-follow.ts';
import { fromTo } from './tween.ts';

/**
 * A `<video>` or `<audio>` driven by a timeline (`@taktful/tempo/media`).
 *
 * `createMedia(element, options)` gives a plain-object target with one
 * property, `time`: milliseconds into the clip. tempo binds, captures and
 * restores it as any plain object's property. The target draws itself
 * after every write (`drawEachWrite`) and only records what it was given;
 * a microtask acts on each turn's last record:
 *
 * - **Seek mode**, for a write that is not on a real clock (every program,
 *   and a player on a clock that says `realTime: false`, such as a manual
 *   clock in a test):
 *   the element is paused and sought to the centre of the frame `time`
 *   gives, one seek at a time, each confirmed two animation frames after
 *   `seeked`. The verdict (`drawVerdict`, on the element) says when the
 *   frame is there.
 *
 * - **Follow mode**, for a write on a real clock (a player on a clock
 *   whose `realTime` is not `false`): the element plays natively while the
 *   timeline moves it at 1×, its rate corrected when it drifts from the
 *   timeline, and is paused and sought at a stop, a jump or a rate it
 *   doesn't play, and when it drifts far off while its rate can't be
 *   corrected (the classification in `media-follow.ts`).
 *
 * Its `drawVerdict` and `drawFailure` live on the element, so a host that
 * sees only the page (an export, `frame()`) finds them, and they mark the
 * element as having a target, across copies of the library.
 *
 * An OGraf export by `@taktful/tempo-adapter` plays no media: it refuses a
 * graphic with a media target (the docs' "Video in an export").
 */

/**
 * Whether to correct a playing clip's rate when it is off the timeline: 1.25×
 * while it is behind, 0.75× while it is ahead.
 */
export type MediaSync = 'auto' | 'catch-up' | 'none';

export interface MediaOptions {
  /**
   * Frames per second of the picture. Required for a `<video>`; an
   * `<audio>` without it is timed on a grid of 50 per second.
   */
  frameRate?: number;
  /**
   * The number of frames, when known: it sets `duration` and the last
   * frame, instead of `round(duration × frameRate)` from the file.
   */
  frames?: number;
  /**
   * `'auto'` (default): correct the rate, up when the clip is behind the
   * timeline and down when it is ahead, while the element is silent (`muted`
   * or `volume` 0), not while it is audible. `'catch-up'` always corrects it,
   * both ways, and `'none'` never does.
   * With every setting, a moving clip whose rate can't be corrected then (also
   * for a time after a correction that didn't help) is paused and sought when
   * it is more than 500 ms while silent, or 1 s while audible, further off
   * than its start left it, and never for less than two frames: at most once
   * in 10 s, and not in the last second of a clip without `loop`.
   */
  sync?: MediaSync;
  /**
   * How long each wait for the element may take (ms): for its data, for a
   * seek already in flight to end, and for the target's own seek to reach
   * `seeked`. Then the seek fails with a `'draw'` error, in `failure` until
   * the next draw or a later seek that shows its frame, and as the draw's
   * verdict when that draw sought. A live fallback or watchdog seek has no
   * verdict of its own: the one that stood before it stays, even when the
   * seek times out. A failed seek's verdict stands until a later seek shows
   * its frame, a fallback or watchdog one too; the verdict is then that
   * seek's.
   * An error of the element stands until a new load starts (`src` or
   * `srcObject` is set, or `load()` called). The target sees the load at the
   * next draw, at the next verdict capture or at `emptied`, whichever is
   * first; only at `emptied` when it had seen neither metadata nor an error of
   * the old source. The seek that waits for the new source's data, this long,
   * is then the verdict, also after a fallback or watchdog seek.
   * On a playing `loop` element it also limits how long a seek the target
   * didn't make (a wrap, the page's) may go without its `seeked` and a draw
   * after it: then the clip is paused and the last value drawn is sought,
   * which isn't itself a failure. At most 2 147 483 647 (24.8 days), the
   * longest delay a timer keeps; more is a build error. Default 10 000.
   */
  timeoutMs?: number;
  /**
   * How long a wait for animation frames, before a seek or after `seeked`,
   * may go without one (ms), counted in ticks of a 50 ms timer, so a blocked
   * main thread does not count. Each frame starts the count again. Then the
   * seek fails, as after `timeoutMs`; on a hidden page it fails at once.
   * It has no maximum. Default 2000.
   */
  renderTimeoutMs?: number;
}

/** A media target (`createMedia()`). */
export interface Media {
  /** Milliseconds into the clip: the one property a timeline animates. */
  time: number;
  readonly element: HTMLMediaElement;
  /**
   * The clip's length in ms: `frames / frameRate × 1000` when `frames` was
   * given, else the element's duration once its metadata is there, and
   * undefined before.
   */
  readonly duration: number | undefined;
  /** The failure that keeps the element from showing `time`, or undefined. */
  readonly failure: TempoError | undefined;
  /** Takes the target off the element; pending work resolves as a failure. */
  dispose(): void;
}

/** The grid an `<audio>` without `frameRate` is timed on (frames per second). */
const AUDIO_FRAME_RATE = 50;
/** A frame index a hair under a whole number is that number (frames). */
const EPSILON = 1e-6;
/** The longest delay a timer keeps (ms): with a longer one it fires at once. */
const MAX_DELAY = 2 ** 31 - 1;
/** The render deadline's tick (ms). */
const TICK = 50;
/** After a load: no seek for this many animation frames, and LOAD_MS. */
const LOAD_FRAMES = 4;
/** After a showing: no seek for this many animation frames, and LOAD_MS. */
const SHOWING_FRAMES = 8;
/** After a load or a showing: no seek for at least this long (ms). */
const LOAD_MS = 70;
/** After seeked or pause(), and from seeked to a verdict: animation frames. */
const DELIVERY_FRAMES = 2;

/**
 * Whether the picture is rendered after a record (§5, a showing): read at
 * the record (connected, `checkVisibility`), and the answer of the target's
 * own IntersectionObserver, asked anew at the record.
 */
interface Ask {
  /** `performance.now()` when asked: an answer older than it is not this one's. */
  readonly at: number;
  /** The animation frame count when asked. */
  readonly frame: number;
  /** Connected and `checkVisibility` true at the record. */
  readonly visible: boolean;
  /** It can be a showing: its seek waits for its answer. */
  readonly holding: boolean;
  answered: boolean;
  /** The answer had an intersection with area. */
  area: boolean;
}

interface Deferred {
  promise: Promise<TempoError | undefined>;
  resolve(v: TempoError | undefined | Promise<TempoError | undefined>): void;
}

function deferred(): Deferred {
  let resolve!: Deferred['resolve'];
  const promise = new Promise<TempoError | undefined>((r) => (resolve = r));
  return { promise, resolve };
}

/** A seek: the frame it fetches and the verdict of the draws it services. */
interface Work {
  /** Undefined while it waits for metadata (the value decides it then). */
  frame: number | undefined;
  value: number;
  readonly d: Deferred;
  state: 'queued' | 'before' | 'seeking' | 'after';
  timer?: ReturnType<typeof setTimeout>;
}

interface Judgement {
  /** Its latest seeking has reached seeked. */
  seeked: boolean;
  /** timeoutMs from the first seeking: then a void. */
  timer: ReturnType<typeof setTimeout>;
}

interface Record_ {
  value: number;
  info: DrawInfo | undefined;
  /**
   * Whether it judges a seek (`#judgement`), once a capture has predicted it:
   * a `seeking` or `seeked` after the capture leaves that to a later record.
   */
  judge?: boolean;
  /**
   * The frame its value shows, once a capture has given that frame's verdict
   * (off real time, or at an unbound turn's stop): the record's seek is for
   * it, also when `loop` or the duration changed since. A follow-mode record's
   * is the follower's to keep.
   */
  frame?: number;
}

function mediaError(message: string, options?: { cause: unknown }): TempoError {
  return new TempoError('draw', `media: ${message}`, options);
}

function isMediaElement(el: unknown): el is HTMLMediaElement {
  const e = el as Partial<HTMLMediaElement> | null;
  return (
    !!e &&
    typeof e === 'object' &&
    (e.localName === 'video' || e.localName === 'audio') &&
    typeof e.play === 'function' &&
    typeof e.pause === 'function' &&
    typeof e.addEventListener === 'function'
  );
}

function positive(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/** The targets made with `frames`, whose duration `mediaTime()` may default to. */
const withFrames = new WeakSet<object>();

/**
 * A registered brand every media target carries, `true`: a host tells a
 * media target from an object of the same shape by it, across copies of the
 * library (an export refuses an animation of a live one, and takes a
 * disposed one as a target that draws nothing). It is not one of `keys.ts`'
 * drawing keys: no write or draw reads it.
 */
const mediaBrand: unique symbol = Symbol.for('tempo.media');

class MediaTarget implements Media {
  time = 0;

  readonly #element: HTMLMediaElement;
  readonly #frameRate: number;
  readonly #frames: number | undefined;
  readonly #sync: MediaSync;
  readonly #timeoutMs: number;
  readonly #renderTimeoutMs: number;
  readonly #abort = new AbortController();
  readonly #verdictKey: () => Promise<TempoError | undefined>;
  readonly #failureKey: () => TempoError | undefined;

  #disposed = false;
  #disposedVerdict: Promise<undefined> | undefined;
  /** Before the first draw: resolved with the failure outstanding when made. */
  readonly #beforeFirst: Promise<TempoError | undefined>;
  /** What a capture gives when the last record started no work. */
  #standing: Promise<TempoError | undefined>;
  /** The failure outstanding, and the element's own error. */
  #failure: TempoError | undefined;
  /** The seek verdicts that ended in a failure, a forwarded one's too. */
  readonly #failedVerdicts = new WeakSet<Promise<TempoError | undefined>>();
  #elementError: TempoError | undefined;
  /** The `element.error` it came with; a refused stream's has none. */
  #mediaError: MediaError | undefined;
  /** A refused play(): it stands until the next start. */
  #playFailure: TempoError | undefined;

  /** Follow mode's classification, and the play's own verdict. */
  readonly #follower: Follower;
  readonly #playOk: Promise<TempoError | undefined> = Object.freeze(
    Promise.resolve(undefined)
  );
  /**
   * A seeking the target didn't cause on its looping play, waiting for its
   * seeked and the first record after it (§6).
   */
  #judgement: Judgement | undefined;
  /** A late play() outcome after a pause or disposal is ignored. */
  #playGen = 0;
  /** The writes on a real clock, for the watchdog. */
  #writeAt: number | undefined;
  #writeIntervals: number[] = [];
  #framesSinceWrite = 0;

  /** The turn's last record, not yet acted on. */
  #pending: Record_ | undefined;
  /**
   * An unbound turn (§7): a record in it came from a player's draw with
   * `unbound` on a real clock. The mark is the turn's, not a record's; it
   * acts when the turn's last record follows, and seek mode ignores it.
   */
  #unboundTurn = false;
  #scheduled = false;
  /** The last record acted on (its value), for a re-queue. */
  #lastValue = 0;

  #metadata = false;
  /** The element has had metadata since its last load, a stream's too. */
  #loaded = false;
  /** A load was handled before its `emptied`, which is then no second one. */
  #emptiedEarly = false;
  /**
   * The element has data (`readyState` 2 or more at the making, at
   * `loadeddata`, or at `seeked`): no seek before it. A seek drops
   * `readyState` to 1 and fires no `loadeddata` when its data comes back.
   */
  #data = false;
  /**
   * The element was seeking when the target was made, and that seek has not
   * reached `seeked`: its `seeking` is not the target's and voids nothing.
   */
  #seekAtMaking = false;
  #dataTimer: ReturnType<typeof setTimeout> | undefined;
  #running: Work | undefined;
  #queued: Work | undefined;
  /** The frame the element shows, confirmed; undefined when not known. */
  #confirmed: number | undefined;
  /** The verdict of the work that confirmed it. */
  #shownVerdict: Promise<TempoError | undefined>;
  /** `seeking` events our own seeks will fire. */
  #ours = 0;
  /** A void re-queued the last record and its seek has not ended. */
  #voidPending = false;
  /**
   * A seek a capture reserved for the pending record, before the record is
   * acted on: the record's work takes it, so the capture's promise is that
   * work's verdict.
   */
  #reserved: Work | undefined;
  /** The element's error as a verdict: one promise while it stands. */
  #errorVerdict: { error: TempoError; p: Promise<TempoError> } | undefined;

  /** Animation frames counted while the target waits for them. */
  #frameCount = 0;
  /** No seek before this frame count and this `performance.now()`. */
  #gateFrame = 0;
  #gateMs = -Infinity;
  /** The frame count at the last seeked: the verdict two frames on. */
  #seekedFrame = 0;
  /** The last record's question: is the picture rendered after it? */
  #ask: Ask | undefined;
  #observer: IntersectionObserver | undefined;
  /** A wait for animation frames: before a seek, after seeked. */
  #wait:
    | {
        kind: 'before' | 'after';
        done: () => void;
        fail: (e: TempoError) => void;
      }
    | undefined;
  #raf: number | undefined;
  #ticker: ReturnType<typeof setInterval> | undefined;
  #ticks = 0;

  constructor(
    element: HTMLMediaElement,
    o: Required<Omit<MediaOptions, 'frames'>> & { frames: number | undefined }
  ) {
    this.#element = element;
    this.#frameRate = o.frameRate;
    this.#frames = o.frames;
    this.#sync = o.sync;
    this.#timeoutMs = o.timeoutMs;
    this.#renderTimeoutMs = o.renderTimeoutMs;
    this.#beforeFirst = Promise.resolve(undefined);
    this.#standing = this.#beforeFirst;
    this.#shownVerdict = this.#beforeFirst;
    this.#verdictKey = () => this.#capture();
    this.#failureKey = () => this.failure;
    Object.defineProperty(element, drawVerdict, {
      value: this.#verdictKey,
      configurable: true,
      enumerable: false,
      writable: false,
    });
    Object.defineProperty(element, drawFailure, {
      get: this.#failureKey,
      configurable: true,
      enumerable: false,
    });
    this.#follower = new Follower(this.#port());
    this.#seekAtMaking = element.seeking === true;
    this.#listen();
    // The making asks whether the picture is rendered; it is no showing.
    this.#askRendered(false);
    if (element.readyState >= 1) this.#onMetadata();
    // Once made and data is there (a making on an element with data counts
    // as its load): the initial time, after the paint rule's wait. A draw
    // before data waits for it, within timeoutMs. On an element that is
    // seeking, the data comes at that seek's seeked (#onSeeked).
    this.#initial = true;
    if (element.readyState >= 2) this.#onLoadedData();
  }

  /** The initial seek waits for data. */
  #initial = false;

  get element(): HTMLMediaElement {
    return this.#element;
  }

  get duration(): number | undefined {
    if (this.#frames !== undefined) {
      return (this.#frames / this.#frameRate) * 1000;
    }
    const d = this.#element.duration;
    return this.#metadata && Number.isFinite(d) ? d * 1000 : undefined;
  }

  get failure(): TempoError | undefined {
    if (this.#disposed) return undefined;
    return this.#failure ?? this.#playFailure ?? this.#elementError;
  }

  get [drawFailure](): TempoError | undefined {
    return this.failure;
  }

  get [drawEachWrite](): true {
    return true;
  }

  get [mediaBrand](): true {
    return true;
  }

  /**
   * The same function as the element's own key while this target owns the
   * element: a host tells the element's live target from a disposed one by
   * `element[drawVerdict] === target[drawVerdict]` (an export refuses the
   * live one only).
   */
  get [drawVerdict](): () => Promise<TempoError | undefined> {
    return this.#verdictKey;
  }

  [acceptsValue](prop: string, value: number | string | boolean): void {
    if (prop !== 'time') {
      throw new TempoError(
        'bind',
        `media: a media target animates only time, not ${prop}`
      );
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TempoError(
        'bind',
        `media: time must be a finite number of ms, got ${shownValue(value)}`
      );
    }
  }

  [drawTarget](info?: DrawInfo): void {
    if (this.#disposed) return;
    const value = this.time;
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    this.#pending = { value, info };
    if (info?.realTime === true) {
      if (info.unbound === true) this.#unboundTurn = true;
      const t = now();
      if (this.#writeAt !== undefined) {
        this.#writeIntervals.push(t - this.#writeAt);
        if (this.#writeIntervals.length > 8) this.#writeIntervals.shift();
      }
      this.#writeAt = t;
      this.#framesSinceWrite = 0;
    }
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => {
      this.#scheduled = false;
      this.#flush();
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    // A clip the target plays is paused.
    this.#follower.reset();
    this.#dropJudgement();
    this.#playGen++;
    this.#disposed = true;
    this.#disposedVerdict = Object.freeze(Promise.resolve(undefined));
    this.#abort.abort();
    this.#stopFrames();
    if (this.#dataTimer !== undefined) clearTimeout(this.#dataTimer);
    this.#observer?.disconnect();
    this.#observer = undefined;
    this.#ask = undefined;
    const gone = mediaError('the target was disposed before its seek showed');
    // A seek a capture reserved settles too: every captured verdict ends.
    for (const w of [this.#running, this.#queued, this.#reserved]) {
      if (!w) continue;
      if (w.timer !== undefined) clearTimeout(w.timer);
      w.d.resolve(gone);
    }
    this.#running = this.#queued = this.#reserved = undefined;
    this.#pending = undefined;
    this.#unboundTurn = false;
    this.#wait = undefined;
    const el = this.#element as unknown as Record<symbol, unknown>;
    const v = Object.getOwnPropertyDescriptor(el, drawVerdict);
    if (v?.value === this.#verdictKey) delete el[drawVerdict];
    const f = Object.getOwnPropertyDescriptor(el, drawFailure);
    if (f?.get === this.#failureKey) delete el[drawFailure];
  }

  // ---- records ------------------------------------------------------------

  /**
   * A capture schedules nothing (§6): before the turn's record is acted on,
   * it gives the verdict that record will get, reserving its seek's
   * promise when it will need one.
   */
  #capture(): Promise<TempoError | undefined> {
    if (this.#disposed) return this.#disposedVerdict!;
    const r = this.#pending;
    if (this.#replaced()) {
      // What #onEmptied, and then the record, will give. With a seek a void
      // queued still pending, the load is a second loss: that seek fails, and
      // the record gets a new one.
      const w =
        r && this.#voidPending ? undefined : (this.#queued ?? this.#running);
      return (w ?? this.#reserve(undefined, r?.value ?? this.#lastValue)).d
        .promise;
    }
    if (r) {
      if (!this.#follows(r)) return this.#peek(r);
      // An unbound turn ends in a stop: its seek's verdict.
      return this.#unboundTurn
        ? this.#peekFrame(this.#capturedFrame(r), r.value)
        : this.#predictFollow(r);
    }
    // Before any draw too: the initial seek's verdict once it is queued, else
    // the one made with the target.
    return this.#standing;
  }

  /** The frame of a record's value, kept for when the record is acted on. */
  #capturedFrame(r: Record_): number {
    return (r.frame ??= this.#frameOf(r.value));
  }

  /** What `#want()` will give for the record, with nothing started. */
  #peek(r: Record_): Promise<TempoError | undefined> {
    if (this.#elementError) return this.#elementVerdict(this.#elementError);
    const queued = this.#queued;
    if (!this.#metadata || !this.#data) {
      return queued?.d.promise ?? this.#reserve(undefined, r.value).d.promise;
    }
    return this.#peekFrame(this.#capturedFrame(r), r.value);
  }

  /** What `#wantFrame(f)` will give, with nothing started. */
  #peekFrame(f: number, value: number): Promise<TempoError | undefined> {
    const queued = this.#queued;
    const running = this.#running;
    if (running && running.state === 'before') return running.d.promise;
    const last = queued ?? running;
    if (last && last.frame === f) return last.d.promise;
    if (queued && running && running.frame === f) return running.d.promise;
    if (!running && this.#confirmed === f) return this.#shownVerdict;
    if (queued) return queued.d.promise;
    return this.#reserve(f, value).d.promise;
  }

  #reserve(frame: number | undefined, value: number): Work {
    this.#reserved ??= this.#work(frame, value);
    return this.#reserved;
  }

  /** A new seek: the one a capture reserved, if any. */
  #take(frame: number | undefined, value: number): Work {
    const w = this.#reserved ?? this.#work(frame, value);
    this.#reserved = undefined;
    w.frame = frame;
    w.value = value;
    return w;
  }

  #elementVerdict(error: TempoError): Promise<TempoError> {
    if (this.#errorVerdict?.error !== error) {
      this.#errorVerdict = { error, p: Promise.resolve(error) };
    }
    return this.#errorVerdict.p;
  }

  #flush(): void {
    const r = this.#pending;
    const unbound = this.#unboundTurn;
    this.#pending = undefined;
    this.#unboundTurn = false;
    if (!r || this.#disposed) return;
    this.#act(r, unbound);
  }

  #act(r: Record_, unbound: boolean): void {
    this.#lastValue = r.value;
    this.#readLoad();
    // A seek failure stands until the next record, or until a later seek
    // shows its frame (#settle).
    this.#failure = undefined;
    this.#askRendered(true);
    if (this.#follows(r)) {
      if (unbound) {
        // The player reset or was disposed. Stop at the last record's
        // value, at any distance (§7).
        this.#dropJudgement();
        this.#follower.end(r.value, r.info!.time, r.frame);
        this.#unreserve();
        this.#check();
        return;
      }
      // The first record after a judged seek's seeked judges it. A further
      // seek since the capture keeps the judgement for the record after it.
      const seeked = this.#judgement?.seeked === true;
      const judge = r.judge ?? seeked;
      if (judge && seeked) this.#dropJudgement();
      const { time, now } = r.info!;
      this.#follower.record(r.value, time, judge, now);
      this.#unreserve();
      this.#check();
      return;
    }
    // Seek mode: a playing clip is paused first, and follow mode forgets.
    this.#dropJudgement();
    this.#follower.reset();
    const el = this.#element;
    if (!el.paused) this.#pause();
    this.#want(r.value, r.frame);
    this.#unreserve();
    this.#check();
  }

  /** A reserved seek the record didn't need goes with the record's verdict. */
  #unreserve(): void {
    const w = this.#reserved;
    if (!w) return;
    this.#reserved = undefined;
    w.d.resolve(this.#standing);
  }

  // ---- follow mode --------------------------------------------------------

  /**
   * A record follow mode acts on: on a real clock, with data, and no element
   * error standing (while one stands, a record keeps its failure and plays
   * nothing).
   */
  #follows(r: Record_): boolean {
    return (
      r.info?.realTime === true &&
      this.#metadata &&
      this.#data &&
      !this.#elementError
    );
  }

  /**
   * The verdict a follow-mode record will get, with nothing started: its
   * classification run as a prediction. A jump's or a stop's seek gives that
   * seek's verdict (reserved when it will be new work), a play the play's,
   * and anything else the standing promise.
   */
  #predictFollow(r: Record_): Promise<TempoError | undefined> {
    const v = r.value;
    const { time, now } = r.info!;
    r.judge ??= this.#judgement?.seeked === true;
    const actions = this.#follower.predict(
      v,
      time,
      // As #wantFrame() has it, also when the page plays the clip.
      (f) => (!this.#running && this.#confirmed === f ? undefined : f),
      r.judge,
      now
    );
    let verdict = this.#standing;
    for (const a of actions) {
      if (a.kind === 'play') verdict = this.#playOk;
      else if (a.seek === 'jump' || a.seek === 'stop') {
        verdict = this.#peekFrame(a.frame, v);
      }
    }
    return verdict;
  }

  /** What the classification reads and moves. */
  #port(): FollowPort {
    const el = this.#element;
    const silent = () => el.muted || el.volume === 0;
    return {
      frameMs: 1000 / this.#frameRate,
      loopMs: () =>
        el.loop ? (this.#count() / this.#frameRate) * 1000 : undefined,
      frameOf: (v) => this.#frameOf(v),
      position: () => el.currentTime * 1000,
      // The file's own duration, not `frames`: it is where the element stops.
      // `ended` can come after the position gets there, and a file can end a
      // little short of its duration.
      atEnd: (positionMs) =>
        !el.loop &&
        !el.seeking &&
        (el.ended ||
          (Number.isFinite(el.duration) &&
            el.duration > 0 &&
            positionMs >= el.duration * 1000 - 1e-3)),
      endMs: () => {
        if (el.loop) return undefined;
        const picture = (this.#count() / this.#frameRate) * 1000;
        const file = el.duration * 1000;
        return file > 0 ? Math.min(picture, file) : picture;
      },
      silent,
      toJudge: () => this.#judgement !== undefined && !this.#judgement.seeked,
      pendingSeek: () => {
        const w = this.#queued ?? this.#running;
        if (!w) return undefined;
        return w.frame ?? (this.#metadata ? this.#frameOf(w.value) : undefined);
      },
      correctionAllowed: () =>
        this.#sync === 'catch-up' || (this.#sync === 'auto' && silent()),
      pause: () => {
        this.#playGen++;
        // The target's own seek fetches the frame now.
        this.#dropJudgement();
        if (!el.paused) this.#pause();
      },
      play: () => this.#play(),
      seek: (frame, kind) => this.#followSeek(frame, kind),
      rate: (r) => {
        el.playbackRate = r;
      },
      warn,
    };
  }

  /**
   * A seek follow mode asks for: a jump's or a stop's is pending work with
   * a verdict of its own; a fallback's or the watchdog's has none, and the
   * standing verdict stays (the play's, a jump's or stop's, a refused
   * play()'s), also when the seek fails (`#fail`). One that shows its frame
   * takes the place of a failed seek's (`#settle`).
   */
  #followSeek(frame: number, kind: SeekKind): void {
    if (this.#elementError) {
      // The element's error stands: no seek can show the frame.
      this.#standing = this.#elementVerdict(this.#elementError);
      return;
    }
    const standing = this.#standing;
    this.#wantFrame(frame, this.#lastValue);
    if (kind === 'fallback' || kind === 'watchdog') this.#standing = standing;
  }

  #play(): void {
    if (this.#disposed) return;
    const el = this.#element;
    this.#playFailure = undefined;
    this.#confirmed = undefined;
    this.#standing = this.#playOk;
    // The target plays at the rate it measured, 1×, whatever the element had.
    if (el.playbackRate !== 1) el.playbackRate = 1;
    const gen = ++this.#playGen;
    let started: Promise<void>;
    try {
      started = Promise.resolve(el.play());
    } catch (e) {
      started = Promise.reject(e);
    }
    started.then(undefined, (e: unknown) => {
      if (gen !== this.#playGen || this.#disposed) return;
      // A load rejects a play still to start, which is no refusal.
      if (this.#readLoad()) return;
      // Published at once, with no later draw; retried at the next start.
      const failure = mediaError(
        `play() was refused: ${thrownMessage(e, 'withName')}`,
        { cause: e }
      );
      this.#playFailure = failure;
      this.#standing = Promise.resolve(failure);
      this.#follower.playRefused();
      warn(
        `${failure.message}. Seeking each frame without sound until the next start.`
      );
    });
    this.#startFrames();
  }

  // ---- seek mode ----------------------------------------------------------

  /** The number of frames: `frames`, else from the duration. */
  #count(): number {
    if (this.#frames !== undefined) return this.#frames;
    return Math.max(1, Math.round(this.#element.duration * this.#frameRate));
  }

  /** The frame a timeline value shows, clamped (and wrapped on a loop). */
  #frameOf(value: number): number {
    const count = this.#count();
    let v = value;
    if (this.#element.loop) {
      const period = (count / this.#frameRate) * 1000;
      v = ((v % period) + period) % period;
    }
    const f = Math.floor((v * this.#frameRate) / 1000 + EPSILON);
    return Math.min(count - 1, Math.max(0, f));
  }

  /**
   * Asks for the frame `value` shows: no work if it shows or is coming. With
   * data, `frame` is that frame when a capture has read it.
   */
  #want(value: number, frame?: number): void {
    if (this.#elementError) {
      // The element's error stands: no seek can show the frame.
      this.#standing = this.#elementVerdict(this.#elementError);
      return;
    }
    if (!this.#metadata || !this.#data) {
      const queued = this.#queued;
      if (queued) {
        // Aimed anew, its frame decided once data is there.
        queued.value = value;
        queued.frame = undefined;
      } else {
        this.#queued = this.#take(undefined, value);
      }
      this.#standing = this.#queued!.d.promise;
      this.#armDataTimer();
      return;
    }
    this.#wantFrame(frame ?? this.#frameOf(value), value);
  }

  #wantFrame(f: number, value: number): void {
    const running = this.#running;
    const queued = this.#queued;
    if (running && running.state === 'before') {
      // Not sought yet: the seek is aimed anew. Nothing is queued behind a
      // seek not sent: a seek is queued only behind one in flight, and a
      // seek waits before it is sent only once data and metadata are there,
      // so no record queues one then (#want).
      running.frame = f;
      running.value = value;
      this.#standing = running.d.promise;
      return;
    }
    const last = queued ?? running;
    if (last && last.frame === f) {
      this.#standing = last.d.promise;
      return;
    }
    if (queued && running && running.frame === f) {
      // The replacement needs no seek: the queued draw's verdict goes with it.
      this.#queued = undefined;
      queued.d.resolve(running.d.promise);
      this.#standing = running.d.promise;
      return;
    }
    if (!running && this.#confirmed === f) {
      if (queued) {
        this.#queued = undefined;
        queued.d.resolve(this.#shownVerdict);
      }
      this.#standing = this.#shownVerdict;
      return;
    }
    if (queued) {
      queued.frame = f;
      queued.value = value;
    } else {
      this.#queued = this.#take(f, value);
    }
    this.#standing = this.#queued!.d.promise;
    this.#pump();
  }

  #work(frame: number | undefined, value: number): Work {
    const d = deferred();
    // By how it ends, so one that was forwarded to another seek's is noted too.
    void d.promise.then((failure) => {
      if (failure) this.#failedVerdicts.add(d.promise);
    });
    return { frame, value, d, state: 'queued' };
  }

  /** Starts the queued seek when none runs. */
  #pump(): void {
    if (this.#disposed || this.#running || !this.#queued) return;
    if (!this.#metadata || !this.#data) {
      this.#armDataTimer();
      return;
    }
    const w = this.#queued;
    this.#queued = undefined;
    w.frame ??= this.#frameOf(w.value);
    if (this.#confirmed === w.frame && this.#element.paused) {
      this.#settle(w, undefined);
      this.#idle();
      return;
    }
    this.#running = w;
    w.state = 'before';
    this.#confirmed = undefined;
    this.#waitQuiet(
      'before',
      () => this.#seekNow(w),
      (e) => this.#fail(w, e)
    );
  }

  #seekNow(w: Work): void {
    if (this.#running !== w || this.#readLoad()) return;
    // A seek still in flight (someone else's, or one of the target's that
    // ran out of time): wait for its seeked, then the paint rule's wait
    // (#onSeeked), within timeoutMs.
    if (this.#element.seeking) {
      w.timer ??= setTimeout(() => {
        if (this.#running !== w || w.state !== 'before') return;
        this.#fail(
          w,
          mediaError(
            `the element's seek in flight did not reach seeked within ${this.#timeoutMs} ms, so the seek to frame ${w.frame} could not start`
          )
        );
      }, this.#timeoutMs);
      return;
    }
    // A frame the element came to show while it waited needs no seek.
    if (this.#confirmed === w.frame && this.#element.paused) {
      this.#running = undefined;
      this.#settle(w, undefined);
      this.#pump();
      this.#idle();
      return;
    }
    const el = this.#element;
    if (!el.paused) {
      // Paused now: the seek waits the paint rule's frames after it.
      this.#pause();
      this.#waitQuiet(
        'before',
        () => this.#seekNow(w),
        (e) => this.#fail(w, e)
      );
      return;
    }
    w.state = 'seeking';
    this.#ours++;
    w.timer = setTimeout(() => {
      if (this.#running !== w || w.state !== 'seeking') return;
      this.#fail(
        w,
        mediaError(
          `the seek to frame ${w.frame} did not reach seeked within ${this.#timeoutMs} ms`
        )
      );
    }, this.#timeoutMs);
    try {
      el.currentTime = (w.frame! + 0.5) / this.#frameRate;
    } catch (e) {
      this.#ours--;
      this.#fail(
        w,
        mediaError(
          `the seek to frame ${w.frame} threw: ${thrownMessage(e, 'string')}`,
          { cause: e }
        )
      );
    }
  }

  #onSeeked(): void {
    this.#delivered(DELIVERY_FRAMES, 0);
    if (!this.#element.seeking) this.#seekAtMaking = false;
    // A target made on an element that was seeking (readyState 1, its data
    // dropped by the seek) gets no loadeddata: the data comes back here,
    // and the making's load wait counts from now.
    if (!this.#data && !this.#disposed && this.#element.readyState >= 2) {
      this.#onLoadedData();
    }
    // The latest seek's seeked: none still in flight (a further seek aborts
    // the one before, whose seeked may then not come).
    if (this.#judgement && !this.#element.seeking) {
      this.#judgement.seeked = true;
    }
    this.#seekedFrame = this.#frameCount;
    const w = this.#running;
    if (w && w.state === 'before') {
      if (w.timer !== undefined) clearTimeout(w.timer);
      w.timer = undefined;
      // Waiting to seek: the wait counts from this delivery on.
      this.#waitQuiet(
        'before',
        () => this.#seekNow(w),
        (e) => this.#fail(w, e)
      );
      return;
    }
    if (!w || w.state !== 'seeking') return;
    if (w.timer !== undefined) clearTimeout(w.timer);
    w.timer = undefined;
    w.state = 'after';
    this.#waitQuiet(
      'after',
      () => this.#confirm(w),
      (e) => this.#fail(w, e)
    );
  }

  #confirm(w: Work): void {
    if (this.#running !== w || this.#readLoad()) return;
    this.#running = undefined;
    this.#settle(w, undefined);
    this.#pump();
    this.#idle();
  }

  /** No seek runs or is queued: a play that waited for one starts. */
  #idle(): void {
    if (!this.#running && !this.#queued) this.#follower.seekConfirmed();
  }

  /**
   * Settles a seek; a success confirms its frame, and ends the failure an
   * earlier seek left, in `failure` and as the standing verdict.
   */
  #settle(w: Work, failure: TempoError | undefined): void {
    if (w.timer !== undefined) clearTimeout(w.timer);
    w.timer = undefined;
    w.d.resolve(failure);
    // The seek a void queued has ended, shown or failed: a later void is a
    // first loss again.
    this.#voidPending = false;
    if (failure) return;
    // The element shows this frame, so an earlier seek's failure is over, and
    // so is #failAll's copy of an element error, which a new load or new
    // metadata cleared before this seek. A refused play has its own field, and
    // shows again.
    this.#failure = undefined;
    this.#confirmed = w.frame;
    this.#shownVerdict = w.d.promise;
    // A failed seek's standing verdict gives way to this one's, also when this
    // is a fallback or watchdog seek. A pending one (a newer draw's), a play's
    // and a refused play's stay.
    if (this.#failedVerdicts.has(this.#standing)) this.#standing = w.d.promise;
  }

  /**
   * A seek that failed: its failure stands until the next record, or until a
   * later seek shows its frame. The standing verdict is left alone: it is
   * this seek's own (which then stands as long), a newer draw's, or, for a
   * fallback or watchdog seek, the one that stood before it.
   */
  #fail(w: Work, failure: TempoError): void {
    // The old source's failure: the seek waits for the new one's data.
    if (this.#readLoad()) return;
    if (this.#running === w) {
      this.#running = undefined;
      if (this.#wait) this.#wait = undefined;
    } else if (this.#queued === w) {
      this.#queued = undefined;
    } else return;
    this.#settle(w, failure);
    this.#confirmed = undefined;
    this.#failure = failure;
    this.#follower.seekFailed();
    this.#pump();
  }

  #armDataTimer(): void {
    if (this.#dataTimer !== undefined || this.#disposed) return;
    this.#dataTimer = setTimeout(() => {
      this.#dataTimer = undefined;
      if ((this.#data && this.#metadata) || !this.#queued) return;
      this.#fail(
        this.#queued,
        mediaError(
          this.#element.seeking
            ? `no data within ${this.#timeoutMs} ms: the element's seek in flight did not reach seeked`
            : `no data (loadeddata) within ${this.#timeoutMs} ms`
        )
      );
    }, this.#timeoutMs);
  }

  #clearDataTimer(): void {
    clearTimeout(this.#dataTimer);
    this.#dataTimer = undefined;
  }

  // ---- the element --------------------------------------------------------

  #listen(): void {
    const on = (type: string, fn: () => void) =>
      this.#element.addEventListener(type, fn, { signal: this.#abort.signal });
    on('loadedmetadata', () => this.#onMetadata());
    on('loadeddata', () => this.#onLoadedData());
    on('seeking', () => this.#onSeeking());
    on('seeked', () => this.#onSeeked());
    on('emptied', () => {
      if (this.#emptiedEarly) this.#emptiedEarly = false;
      else this.#onEmptied();
    });
    on('error', () => this.#onError());
    on('volumechange', () => this.#follower.volumeChanged());
    on('pause', () => this.#delivered(DELIVERY_FRAMES, 0));
    if (typeof document !== 'undefined') {
      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.visibilityState === 'hidden') this.#hidden();
        },
        { signal: this.#abort.signal }
      );
    }
  }

  /**
   * A load has started and its `emptied` is still to come. A load sets
   * `readyState` and `error` back at once, and fires `emptied` in a later
   * task. A failed source may have had no metadata, so its error counts too.
   */
  #replaced(): boolean {
    if (this.#emptiedEarly) return false;
    const el = this.#element;
    return (
      (this.#loaded && el.readyState < 1) ||
      (this.#mediaError !== undefined && el.error !== this.#mediaError)
    );
  }

  /**
   * Handles a load before its `emptied`; true when there was one. Called
   * before a record is acted on, and before a seek, a play or a timer of the
   * old source's ends: what a capture gave since the load is the new one's.
   */
  #readLoad(): boolean {
    if (!this.#replaced()) return false;
    // Set first: what follows asks again.
    this.#emptiedEarly = true;
    this.#onEmptied();
    return true;
  }

  #onEmptied(): void {
    // A load starts over: no seek before its loadeddata (a seek's own
    // drop in readyState is not one). It ends a seek in flight.
    this.#data = false;
    this.#loaded = false;
    this.#seekAtMaking = false;
    // An element error was the old source's: a draw waits for the new one.
    this.#elementError = undefined;
    this.#mediaError = undefined;
    // The new source's data gets the full wait.
    this.#clearDataTimer();
    this.#onVoid('it was emptied (a source change or load())');
    // The seek that waits for that data is the verdict, also when it was a
    // fallback or watchdog seek, which had none of its own.
    if (this.#queued) this.#standing = this.#queued.d.promise;
  }

  #onMetadata(): void {
    // The load's `emptied` has been, or never comes.
    this.#emptiedEarly = false;
    this.#loaded = true;
    this.#mediaError = undefined;
    const el = this.#element;
    const d = el.duration;
    if (!Number.isFinite(d)) {
      this.#elementError = mediaError(streamMessage(d));
      this.#failAll(this.#elementError);
      return;
    }
    this.#metadata = true;
    this.#elementError = undefined;
    const frames = d * this.#frameRate;
    if (this.#frames === undefined) {
      if (Math.abs(frames - Math.round(frames)) > 0.25) {
        warn(
          `media: the clip's duration (${ms(d)} ms) is ${frames.toFixed(2)} frames at ${this.#frameRate} fps, not a whole number; its last frame is taken as ${Math.round(frames) - 1}. A file with sound pads its duration: give createMedia() frames.`
        );
      }
    } else if (el.loop && Math.abs(d * this.#frameRate - this.#frames) > 0.5) {
      warn(
        `media: the element loops by its duration (${ms(d)} ms), ${(d * this.#frameRate).toFixed(2)} frames, while frames says ${this.#frames}: a native loop wraps at the duration, and only a seek wraps at frames / frameRate.`
      );
    }
    this.#pump();
  }

  /** A load: no seek for four animation frames and 70 ms. */
  #onLoadedData(): void {
    if (this.#disposed) return;
    if (!this.#metadata && this.#element.readyState >= 1) this.#onMetadata();
    const load = !this.#data;
    this.#data = true;
    this.#clearDataTimer();
    this.#delivered(LOAD_FRAMES, LOAD_MS);
    // Every load ends in a seek: the one queued already, or, when none is (the
    // first load, a wait for data that failed, a frame lost twice), one for
    // the last value. Once a load, so another loadeddata stops no play.
    if (load && !this.#queued && !this.#running) {
      if (this.#initial) this.#lastValue = this.time;
      this.#want(this.#lastValue);
    }
    this.#initial = false;
    this.#pump();
  }

  #onSeeking(): void {
    if (this.#ours > 0) {
      this.#ours--;
      return;
    }
    this.#delivered(DELIVERY_FRAMES, 0);
    // The seek in flight when the target was made: the target has shown no
    // frame yet (none is confirmed, and no play starts, before a seek of its
    // own, which waits for this one's seeked), so nothing is lost.
    if (this.#seekAtMaking) return;
    const el = this.#element;
    // Only while the target plays a loop element; paused by anyone, or no
    // longer loop, a seeking it didn't cause is the void (§6).
    const looping = el.loop && !el.paused && this.#follower.mode === 'playing';
    const j = this.#judgement;
    if (j && looping) {
      // A further one joins it: judged after the latest seeked.
      j.seeked = false;
      return;
    }
    if (!j && looping) {
      // A native wrap or a page seek on the looping play: judged by its
      // effect at the first record after its seeked (§6), not a void; with
      // no judgement within timeoutMs, a void after all.
      const judgement: Judgement = {
        seeked: false,
        timer: setTimeout(() => {
          if (this.#judgement !== judgement) return;
          this.#judgement = undefined;
          if (!this.#readLoad()) this.#onVoid('a seek the target did not make');
        }, this.#timeoutMs),
      };
      this.#judgement = judgement;
      return;
    }
    this.#onVoid('a seek the target did not make');
  }

  /** The judgement is dropped: the target paused the clip, or a load. */
  #dropJudgement(): void {
    const j = this.#judgement;
    if (!j) return;
    clearTimeout(j.timer);
    this.#judgement = undefined;
  }

  /**
   * The frame shown is no longer known: the last record is queued again,
   * once; a second such void before that seek ends is a failure. Once it has
   * ended, shown or failed (two source changes with a `timeoutMs` without data
   * between them), the next void starts a wait of its own. While an error of
   * the element stands there is no void: no frame is shown.
   */
  #onVoid(why: string): void {
    if (this.#disposed) return;
    this.#dropJudgement();
    this.#confirmed = undefined;
    if (this.#element.readyState < 1) this.#metadata = false;
    // No seek can show a frame while the element's error stands, so the error
    // stays the verdict. A new load ends the error before it comes here.
    if (this.#elementError) return;
    // A queued seek's frame is decided again (a new source, a new duration).
    if (this.#queued) this.#queued.frame = undefined;
    if (this.#voidPending) {
      this.#failAll(
        mediaError(
          `the frame shown was lost twice before a seek showed it again: ${why}`
        )
      );
      return;
    }
    this.#voidPending = true;
    // A play stops: the re-queued seek waits two frames after the pause, and
    // the next 1× record starts the play again from the frame it fetches.
    this.#follower.interrupted();
    const w = this.#running;
    if (w) {
      this.#running = undefined;
      this.#wait = undefined;
      if (w.timer !== undefined) clearTimeout(w.timer);
      w.timer = undefined;
      if (w.state === 'seeking') this.#ours = 0;
      if (this.#queued) {
        w.d.resolve(this.#queued.d.promise);
      } else {
        w.state = 'queued';
        w.frame = undefined;
        w.value = this.#lastValue;
        this.#queued = w;
      }
    } else if (!this.#queued) {
      this.#queued = this.#take(undefined, this.#lastValue);
      this.#standing = this.#queued.d.promise;
    }
    this.#pump();
  }

  #onError(): void {
    this.#emptiedEarly = false;
    const e = this.#element.error;
    const failure = mediaError(
      `the element failed: ${e?.message || (e ? `error code ${e.code}` : 'an error event')}`
    );
    this.#elementError = failure;
    this.#mediaError = e ?? undefined;
    this.#failAll(failure);
    // The failure stands: follow mode forgets, so no watchdog seeks again.
    this.#dropJudgement();
    this.#follower.reset();
  }

  /** Every pending seek fails with `failure`, which stands. */
  #failAll(failure: TempoError): void {
    const works = [this.#running, this.#queued].filter((w): w is Work => !!w);
    this.#running = this.#queued = undefined;
    // No seek waits for data any more: the next one gets the full wait.
    this.#clearDataTimer();
    this.#wait = undefined;
    this.#confirmed = undefined;
    this.#failure = failure;
    const failed = Promise.resolve(failure);
    this.#failedVerdicts.add(failed);
    for (const w of works) this.#settle(w, failure);
    this.#standing = works.at(-1)?.d.promise ?? failed;
    this.#follower.seekFailed();
  }

  #pause(): void {
    this.#element.pause();
    this.#delivered(DELIVERY_FRAMES, 0);
  }

  // ---- the paint rule -----------------------------------------------------

  /**
   * A delivery (a load, a showing, seeked, pause()): no seek until `frames`
   * more animation frames and `ms` have passed, counted from `fromFrame`
   * and `fromMs` (a showing counts from its record).
   */
  #delivered(
    frames: number,
    ms: number,
    fromFrame = this.#frameCount,
    fromMs = now()
  ): void {
    this.#gateFrame = Math.max(this.#gateFrame, fromFrame + frames);
    this.#gateMs = Math.max(this.#gateMs, fromMs + ms);
    this.#startFrames();
  }

  /** Whether a seek may start now. */
  #mayStart(): boolean {
    const ask = this.#ask;
    return (
      this.#data &&
      this.#frameCount >= this.#gateFrame &&
      now() >= this.#gateMs &&
      !(ask && ask.holding && !ask.answered)
    );
  }

  /**
   * A record asks anew whether the picture is rendered after it: connected
   * and `checkVisibility` read now, after the author's write, and the
   * observer's answer after the next animation frame. A record that can be
   * a showing (visible now, and the picture not rendered after the record
   * before, or after the making) holds its seek until its own answer.
   */
  #askRendered(record: boolean): void {
    const el = this.#element;
    const before = this.#ask;
    const rendered =
      !!before && before.answered && before.area && before.visible;
    const visible = el.isConnected !== false && checkVisible(el);
    const ask: Ask = {
      at: now(),
      frame: this.#frameCount,
      visible,
      holding: record && visible && !rendered,
      answered: !visible,
      area: false,
    };
    this.#ask = ask;
    const observer = this.#observe();
    if (!visible) {
      observer?.unobserve(el);
      return;
    }
    if (!observer) {
      // No observer here: the reads at the record decide. A record's own
      // seek is asked for first (#act checks the wait after it), so the
      // answer can't start an older seek ahead of it.
      this.#answer(ask, true, !record);
      return;
    }
    observer.unobserve(el);
    observer.observe(el);
    if (ask.holding) this.#startFrames();
  }

  #observe(): IntersectionObserver | undefined {
    if (this.#observer) return this.#observer;
    if (typeof IntersectionObserver !== 'function') return undefined;
    this.#observer = new IntersectionObserver((entries) => {
      const ask = this.#ask;
      if (!ask || ask.answered || this.#disposed) return;
      // Tied to the record that asked: an answer older than it is not its.
      const entry = entries
        .filter((e) => e.target === this.#element && e.time >= ask.at)
        .at(-1);
      if (!entry) return;
      const r = entry.intersectionRect;
      this.#answer(ask, entry.isIntersecting && r.width > 0 && r.height > 0);
    });
    return this.#observer;
  }

  /** An answer with area makes a holding record a showing. */
  #answer(ask: Ask, area: boolean, check = true): void {
    ask.answered = true;
    ask.area = area;
    if (ask.holding && area) {
      this.#delivered(SHOWING_FRAMES, LOAD_MS, ask.frame, ask.at);
    }
    if (check) this.#check();
  }

  #waitQuiet(
    kind: 'before' | 'after',
    done: () => void,
    fail: (e: TempoError) => void
  ): void {
    this.#wait = { kind, done, fail };
    if (this.#check()) return;
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      this.#hidden();
      return;
    }
    this.#ticks = 0;
    this.#startFrames();
    this.#ticker ??= setInterval(() => this.#tick(), TICK);
  }

  /** Ends a wait that is over; true when one ended. */
  #check(): boolean {
    const w = this.#wait;
    if (!w) return false;
    const over =
      w.kind === 'before'
        ? this.#mayStart()
        : this.#frameCount >= this.#seekedFrame + DELIVERY_FRAMES;
    if (!over) return false;
    this.#wait = undefined;
    w.done();
    return true;
  }

  #hidden(): void {
    const w = this.#wait;
    if (!w || (w.kind === 'before' && !this.#data)) return;
    this.#wait = undefined;
    w.fail(
      mediaError(
        `the page is hidden, so no animation frame comes ${w.kind === 'before' ? 'before the seek' : 'after seeked'}`
      )
    );
  }

  #tick(): void {
    const w = this.#wait;
    if (!w) {
      clearInterval(this.#ticker);
      this.#ticker = undefined;
      return;
    }
    // Before data the wait is for data, under timeoutMs.
    if (w.kind === 'before' && !this.#data) {
      this.#ticks = 0;
      return;
    }
    this.#ticks++;
    if (this.#ticks * TICK < this.#renderTimeoutMs) return;
    this.#wait = undefined;
    w.fail(
      mediaError(
        `no animation frame came for ${this.#renderTimeoutMs} ms while waiting ${w.kind === 'before' ? 'before the seek' : 'after seeked'}`
      )
    );
  }

  /**
   * More than four of the target's own animation frames with no write, and
   * not before twice the longest recent write interval, while it plays:
   * pause and seek (a bend with no record after, a stalled clock, a writer
   * that doesn't flag `unbound`).
   */
  #watchdog(): void {
    this.#framesSinceWrite++;
    if (!this.#follower.active || this.#writeAt === undefined) return;
    const longest = Math.max(0, ...this.#writeIntervals);
    if (this.#framesSinceWrite > 4 && now() - this.#writeAt >= 2 * longest) {
      if (!this.#readLoad()) this.#follower.watchdog();
    }
  }

  #startFrames(): void {
    if (this.#raf !== undefined || this.#disposed) return;
    if (typeof requestAnimationFrame !== 'function') return;
    this.#raf = requestAnimationFrame(() => this.#frame());
  }

  #stopFrames(): void {
    if (this.#raf !== undefined) cancelAnimationFrame(this.#raf);
    this.#raf = undefined;
    if (this.#ticker !== undefined) clearInterval(this.#ticker);
    this.#ticker = undefined;
  }

  /** Whether frames still need counting. */
  #needFrames(): boolean {
    const ask = this.#ask;
    return (
      !!this.#wait ||
      this.#follower.active ||
      this.#frameCount < this.#gateFrame ||
      now() < this.#gateMs ||
      (!!ask && ask.holding && !ask.answered)
    );
  }

  #frame(): void {
    this.#raf = undefined;
    if (this.#disposed) return;
    this.#ticks = 0;
    this.#frameCount++;
    this.#check();
    this.#watchdog();
    if (this.#needFrames()) this.#startFrames();
    else if (this.#ticker !== undefined && !this.#wait) {
      clearInterval(this.#ticker);
      this.#ticker = undefined;
    }
  }
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** `checkVisibility` with opacity and `visibility`, where the browser has it. */
function checkVisible(el: HTMLMediaElement): boolean {
  const check = (el as Partial<HTMLMediaElement>).checkVisibility;
  if (typeof check !== 'function') return true;
  return check.call(el, { checkOpacity: true, checkVisibilityCSS: true });
}

/** Seconds as ms, to the µs, for a message. */
function ms(seconds: number): number {
  return Math.round(seconds * 1e6) / 1e3;
}

function warn(message: string): void {
  console.warn(message);
}

function streamMessage(d: number): string {
  return `the element's duration is ${String(d)}: a stream, which has no frames to seek`;
}

/**
 * A target that drives `element` from a timeline's `time` (ms): played on
 * a real clock, and exact frames, a seek per frame, in a program and on a
 * clock that is not real time (a manual clock). `@taktful/tempo-adapter`
 * refuses a graphic with one in an OGraf export (the docs' "Video in an
 * export"). Refuses an element with `autoplay`, a `<video>` without a
 * positive finite `frameRate`, `frames` that isn't a positive integer, an
 * element that already has a target, and, once metadata is there, a
 * stream (a duration that isn't finite). Writes no attribute or style;
 * reads `loop`.
 */
export function createMedia(
  element: HTMLMediaElement,
  options: MediaOptions = {}
): Media {
  const o = ownOptions('createMedia', options, [
    'frameRate',
    'frames',
    'sync',
    'timeoutMs',
    'renderTimeoutMs',
  ]) as MediaOptions;
  if (!isMediaElement(element)) {
    throw new TempoError(
      'build',
      'createMedia: the element must be a <video> or an <audio>'
    );
  }
  if (element.autoplay) {
    throw new TempoError(
      'build',
      'createMedia: the element has autoplay, which plays it on its own clock; take the attribute off and let the timeline play it'
    );
  }
  const video = element.localName === 'video';
  let frameRate = o.frameRate;
  if (frameRate === undefined && !video) frameRate = AUDIO_FRAME_RATE;
  if (!positive(frameRate)) {
    throw new TempoError(
      'build',
      `createMedia: frameRate must be a finite number of frames per second above 0${video ? ' for a <video>' : ''}, got ${shownValue(o.frameRate)}`
    );
  }
  if (
    o.frames !== undefined &&
    !(Number.isInteger(o.frames) && (o.frames as number) > 0)
  ) {
    throw new TempoError(
      'build',
      `createMedia: frames must be a whole number above 0, got ${shownValue(o.frames)}`
    );
  }
  const sync = o.sync ?? 'auto';
  if (sync !== 'auto' && sync !== 'catch-up' && sync !== 'none') {
    throw new TempoError(
      'build',
      `createMedia: sync must be 'auto', 'catch-up' or 'none', got ${shownValue(sync)}`
    );
  }
  if (
    o.timeoutMs !== undefined &&
    !(positive(o.timeoutMs) && o.timeoutMs <= MAX_DELAY)
  ) {
    throw new TempoError(
      'build',
      `createMedia: timeoutMs must be a finite number of ms above 0 and at most ${MAX_DELAY}, got ${shownValue(o.timeoutMs)}`
    );
  }
  // Counted in ticks, so it is no timer's delay and has no maximum.
  if (o.renderTimeoutMs !== undefined && !positive(o.renderTimeoutMs)) {
    throw new TempoError(
      'build',
      `createMedia: renderTimeoutMs must be a finite number of ms above 0, got ${shownValue(o.renderTimeoutMs)}`
    );
  }
  if (drawVerdict in element || drawFailure in element) {
    throw new TempoError(
      'build',
      'createMedia: the element already has a target; dispose() it first'
    );
  }
  if (element.readyState >= 1 && !Number.isFinite(element.duration)) {
    throw new TempoError(
      'build',
      `createMedia: ${streamMessage(element.duration)}`
    );
  }
  const media = new MediaTarget(element, {
    frameRate,
    frames: o.frames,
    sync,
    timeoutMs: o.timeoutMs ?? 10_000,
    renderTimeoutMs: o.renderTimeoutMs ?? 2000,
  });
  if (o.frames !== undefined) withFrames.add(media);
  return media;
}

/**
 * `fromTo(media, { time: from }, { time: to, duration: |to − from|, ease:
 * 'linear' })`: the clip plays at 1× from `from` to `to` (ms). Equal ends
 * are refused: hold a frame with `set(media, { time })`. `to` defaults to
 * `media.duration` when `createMedia()` was given `frames`.
 */
export function mediaTime(
  media: Media,
  options: { from?: number; to?: number } = {}
): Animation {
  const o = ownOptions('mediaTime', options, ['from', 'to']) as {
    from?: number;
    to?: number;
  };
  const from = o.from ?? 0;
  let to = o.to;
  if (to === undefined) {
    if (!withFrames.has(media as object)) {
      throw new TempoError(
        'build',
        'mediaTime: to is required; it defaults to the duration only when createMedia() was given frames'
      );
    }
    to = media.duration;
  }
  for (const [name, v] of [
    ['from', from],
    ['to', to],
  ] as const) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new TempoError(
        'build',
        `mediaTime: ${name} must be a finite number of ms, got ${shownValue(v)}`
      );
    }
  }
  const end = to as number;
  if (from === end) {
    throw new TempoError(
      'build',
      `mediaTime: from and to are both ${from} ms, which plays nothing; hold a frame with set(media, { time: ${from} })`
    );
  }
  return fromTo(
    media,
    { time: from },
    { time: end, duration: Math.abs(end - from), ease: 'linear' }
  );
}
