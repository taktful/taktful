import { checkFlag, nodeOf, type Animation } from './anim.ts';
import {
  bindTree,
  checkAddsOverAbsent,
  checkEnds,
  checkResolved,
  decideEnds,
  mismatchReason,
  type BindContext,
} from './bind.ts';
import { chanOnElement, type Channel, type Decl } from './channels.ts';
import {
  TempoError,
  bindError,
  describeTarget,
  drawError,
  report,
  shownText,
  throwFirst,
} from './errors.ts';
import {
  drawEachWrite,
  drawFailure,
  drawTarget,
  drawsEachWrite,
  drawsItself,
  type DrawInfo,
  type DrawTarget,
} from './keys.ts';
import {
  capturedStart,
  endsOf,
  keywordKey,
  Evaluator,
  heldPastBound,
  momentLocal,
  morphPairing,
  quietControlled,
  quietRemoved,
  spentAt,
  steadyControlled,
  steadyRemoved,
  steadySpan,
  type WarnReason,
} from './evaluate.ts';
import { DeferredDraws, type DrawnFor } from './deferred.ts';
import { warpForward, warpInverse } from './ease.ts';
import { Heap } from './heap.ts';
import { placementMarkers, sortReports, type MarkerReport } from './markers.ts';
import {
  BASELINE,
  type BAt,
  type BNode,
  type BRepeat,
  type BReverse,
  type BSpeed,
  type BWarp,
  type BPart,
  type BTrack,
  type Control,
  type Entry,
  type MorphChecked,
  type Period,
  type Placement,
  type Reset,
  type Sampled,
  type StoredCapture,
  type Unstored,
} from './model.ts';
import {
  compatible,
  finiteValue,
  formatValue,
  isAbsent,
  isBeyond,
  mismatchHint,
  type Value,
} from './values.ts';
import {
  readDecl,
  shownValue,
  toDesired,
  Writer,
  WriteFailures,
  type Violation,
  type WriterSnapshot,
} from './writer.ts';

/** @internal What a live run did, for replaying it as an export. */
export type JournalEntry =
  | { kind: 'place'; anim: Animation; at: number; ref: Placement }
  | { kind: 'finish' | 'cancel' | 'release'; ref: Placement; at: number }
  | { kind: 'reset'; at: number }
  | { kind: 'update'; at: number; render: (() => void) | undefined };

/** A placed animation (§5.4). */
export interface Placed {
  readonly at: number;
  readonly duration: number;
}

/** @internal The state a frame window puts back. */
export interface CoreSnapshot {
  readonly writer: WriterSnapshot;
  readonly wentDormant: Set<object>;
}

/** A reset entry (§5.4.4). */
export interface ResetHandle {
  readonly at: number;
}

/**
 * A place in a program's entries, for `rewind()` (§5.7): the entries
 * appended before it. Opaque apart from their count.
 */
export interface Mark {
  /** How many entries there were. */
  readonly entries: number;
}

/** What a mark holds besides its count. */
interface MarkRecord extends Mark {
  /** The program it was taken on. */
  readonly core: Core;
  /** The last entry, so a mark an earlier truncate or rewind passed is refused. */
  readonly last: Entry | undefined;
  /** Core's drops then, so a mark taken before a `dropBefore` is refused. */
  readonly drops: number;
  /** The program's last time then: a later entry may come before `last`. */
  readonly lastAt: number;
}

/**
 * What `sample(T)` returns: per target, per channel, a value or "baseline".
 * Where a set of `absent` wins it is a discrete value with `absent: true`
 * (§4.3).
 */
export type Sample = Map<object, Map<string, Value | 'baseline'>>;

export interface UpdateResult {
  readonly time: number;
  readonly check: Violation[];
}

export interface ProgramOptions {
  /** Every captured channel needs an inline, attribute or property baseline (§5.5). */
  strict?: boolean;
  /** Called after every write of targets, for canvas graphics (§5.7). */
  draw?: (time: number) => void;
  /**
   * @internal Writes draw nothing: `drawPending()` draws what they changed,
   * and `place()` does before it binds, which runs user code (§5.7). The
   * value is the time of the writes before the timeline: a draw then is
   * told the time sought (`seekTo`).
   */
  deferDraws?: number;
  /** @internal After the pre-bind write and its draws, before any capture. */
  beforeBind?: () => void;
  /** Warnings (§5.3.3): a capture that stopped fitting its track. Default: `console.warn`. */
  onWarning?: (message: string) => void;
  /**
   * @internal For a host that plays on past a draw error, as a player does
   * (§5.7): asked with each error of this program's own draws. True: the
   * host has it, and the command that drew returns as if nothing failed.
   * False: thrown out of the command, as without it. `target` is what failed
   * (none for the program's own `draw`). `putBack`: as a `restore()` put its
   * values back, not as the program played. `at`: the time of the write the
   * draw is for, which with `deferDraws` can be before the last one.
   *
   * With it, a pass in which a draw threw is drawn once more (`#doDraw`), and
   * `leftFailed()` says whether the picture can be trusted.
   */
  onDrawError?: (
    error: TempoError,
    target: object | undefined,
    putBack: boolean,
    at: number
  ) => boolean;
}

function unstoredHeap(): Heap<Unstored> {
  return new Heap((a, b) => a.key < b.key);
}

function newPeriod(at: number): Period {
  return {
    at,
    targets: new WeakMap(),
    placements: [],
    byChan: new Map(),
    unordered: new Set(),
    firstAt: new Map(),
    byTarget: new Map(),
    keptBound: new Set(),
    awake: new Set(),
    dormant: new Set(),
    withMarkers: [],
    unstored: unstoredHeap(),
    unstoredStale: 0,
    quiet: new Map(),
    steady: new Map(),
    drawers: new Set(),
  };
}

/** Empties a period's indexes and bindings. */
function clearPeriod(period: Period): void {
  period.targets = new WeakMap();
  period.placements.length = 0;
  period.byChan.clear();
  period.unordered.clear();
  period.firstAt.clear();
  period.byTarget.clear();
  period.keptBound.clear();
  period.awake.clear();
  period.dormant.clear();
  period.withMarkers.length = 0;
  period.unstored = unstoredHeap();
  period.unstoredStale = 0;
  period.quiet.clear();
  period.steady.clear();
  period.drawers.clear();
}

interface StoredEntry {
  readonly P: Placement;
  readonly part: BPart;
  readonly rec: StoredCapture;
}

/**
 * Adds a placement to its period's indexes. `drawers` are its targets new to
 * the period that draw themselves, asked before: no user code runs here.
 * The first time and the order mark it changes on a channel the period had
 * bound are kept on the placement, for `unindex`. In time order it changes
 * neither, and nothing is kept.
 */
function index(P: Placement, drawers: ReadonlySet<object>): void {
  const period = P.period;
  for (const chan of P.chans) {
    let list = period.byChan.get(chan);
    if (!list) period.byChan.set(chan, (list = []));
    const last = list[list.length - 1];
    const first = period.firstAt.get(chan);
    // `last` starts at or after `first`. There is none when live compaction
    // dropped every placement that bound the channel.
    if (first !== undefined && P.at < (last ? last.at : first)) {
      (P.timesBefore ??= new Map()).set(chan, {
        firstAt: first,
        unordered: period.unordered.has(chan),
      });
    }
    if (last && P.at < last.at) period.unordered.add(chan);
    list.push(P);
    if (first === undefined) {
      let l = period.byTarget.get(chan.target);
      if (!l) {
        period.byTarget.set(chan.target, (l = []));
        period.awake.add(chan.target);
        if (drawers.has(chan.target)) period.drawers.add(chan.target);
      }
      l.push(chan);
    }
    if (first === undefined || P.at < first) period.firstAt.set(chan, P.at);
  }
  if (P.hasMarkers) period.withMarkers.push(P);
}

/**
 * Removes a placement from its period's indexes. With `keepBound`, its
 * channels stay bound in the period (a dropped released or spent
 * placement, which may be old: live compaction), and are recorded in
 * `keptBound`. Without, it must be the last placement in the order of the
 * entries (a failed bind, or a rewind's, which drops them newest first), so
 * what it added to the indexes is at their ends: searched from the end, a
 * rewind that drops N placements searches N entries, not N² (§5.6). It
 * unbinds only the channels it bound first: not one in `keptBound`, whose
 * binding came from a placement compaction dropped, with nothing left in
 * `byChan` to show it. The last entry need not be the latest in time: a
 * channel that stays bound gets back the first time and the order mark it
 * had before `index` added this placement (`timesBefore`). Every later
 * placement is out by then, so those are the ones of the entries left.
 */
export function unindex(
  P: Placement,
  keepBound: boolean,
  onDormantUnbound?: (target: object, period: Period) => void
): void {
  quietRemoved(P);
  steadyRemoved(P);
  const period = P.period;
  const i = period.placements.lastIndexOf(P);
  if (i >= 0) period.placements.splice(i, 1);
  let freed: Channel[] | undefined;
  for (const chan of P.chans) {
    const list = period.byChan.get(chan);
    if (list) {
      const j = list.lastIndexOf(P);
      if (j >= 0) list.splice(j, 1);
      if (list.length === 0) {
        period.byChan.delete(chan);
        period.unordered.delete(chan);
        period.quiet.delete(chan);
        period.steady.delete(chan);
      }
    }
    if (keepBound) period.keptBound.add(chan);
    else if (
      !period.byChan.has(chan) &&
      !period.keptBound.has(chan) &&
      period.firstAt.delete(chan)
    ) {
      (freed ??= []).push(chan);
    }
  }
  // The channels P freed, which P bound first, unbound in reverse binding
  // order: P is the latest placement, so each is then the last of its
  // target's list.
  if (freed) {
    for (let c = freed.length - 1; c >= 0; c--) {
      const chan = freed[c]!;
      const l = period.byTarget.get(chan.target)!;
      l.splice(l.lastIndexOf(chan), 1);
      if (l.length === 0) {
        period.byTarget.delete(chan.target);
        period.awake.delete(chan.target);
        period.drawers.delete(chan.target);
        if (period.dormant.delete(chan.target))
          onDormantUnbound?.(chan.target, period);
      }
    }
  }
  if (!keepBound && P.timesBefore) {
    for (const [chan, { firstAt, unordered }] of P.timesBefore) {
      period.firstAt.set(chan, firstAt);
      // `index` only adds the mark, so one that was there still is.
      if (!unordered) period.unordered.delete(chan);
    }
  }
  if (P.hasMarkers) {
    // Newest first from the end; live compaction's released placements are
    // old, so from the front as before.
    const k = keepBound
      ? period.withMarkers.indexOf(P)
      : period.withMarkers.lastIndexOf(P);
    if (k >= 0) period.withMarkers.splice(k, 1);
  }
}

/**
 * Whether the target is an element in the period: the answer of the builds
 * that bound its channels there (chanOnElement), not its prototype now.
 * Bind keeps one answer per target in a period (§4.3), so its first
 * channel gives it.
 */
function onElement(period: Period, target: object): boolean {
  const first = period.byTarget.get(target)?.[0];
  return first !== undefined && chanOnElement(first);
}

/** Whether a write reaches the target: a plain object, or an element in the page. */
function connected(period: Period, target: object): boolean {
  return !onElement(period, target) || (target as Element).isConnected;
}

function checkTimeArg(at: unknown, what: string): number {
  if (typeof at !== 'number' || !Number.isFinite(at)) {
    throw new TempoError(
      'time',
      `${what}: at must be a finite number, got ${String(at)}`
    );
  }
  return at;
}

/**
 * A bound of a time range (§5.2): a number, `-Infinity` and `Infinity`
 * included, never `NaN`. Nothing is coerced, and the value is shown with
 * `shownText` (errors.ts's `shownValue`, with a long string cut), so no
 * author code runs.
 */
function checkBound(v: unknown, what: string): number {
  if (typeof v !== 'number' || Number.isNaN(v)) {
    throw new TempoError(
      'time',
      `${what} must be a number or ±Infinity, got ${shownText(v)}`
    );
  }
  return v;
}

/** No parts: shared by every placement without a morph. */
const NO_PARTS: readonly BPart[] = [];

/** A channel whose value cannot hold yet (item 183). */
const UNSTEADY: unique symbol = Symbol('unsteady');

/** A channel's kept value and the times it holds over (item 183). */
interface Kept {
  readonly v: Sampled | typeof UNSTEADY;
  readonly from: number;
  readonly until: number;
}

/**
 * @internal Off, every write samples every channel it visits and writes
 * every target, as before item 183: for tests that compare the two.
 */
export const steadySwitch = { on: true };

/** A placement's absent channels (§4.3, issue 1, item 75), if any. */
function absentOf(parts: readonly BPart[]): {
  absent?: ReadonlySet<Channel>;
} {
  const chans = new Set<Channel>();
  for (const p of parts)
    if (p.end.k === 'v' && isAbsent(p.end.v)) chans.add(p.chan);
  return chans.size > 0 ? { absent: chans } : {};
}

/**
 * Idle periods a morph's estimate may miss before idle work stops asking for
 * it until the next command; it then pairs at its first sample, as without
 * idle work (§5.12).
 */
const IDLE_TRIES = 3;

/** A warning's text (§5.3.3, §5.3.5, §4.3, §5.12). */
function warningText(reason: WarnReason, detail: string | undefined): string {
  switch (reason) {
    case 'relative':
      return 'the relative value no longer adds to the captured base, so the track shows the captured value';
    case 'add':
      return 'the add value cannot be added to the value below it, so it is left out';
    case 'ease':
      return 'the ease returned a value that is not a finite number, so the track is left out where it does';
    case 'map':
      return 'the value map threw or returned a value that is not a finite number, so the track is left out where it does';
    case 'morph':
      return `the morph's check fails on the captured end${detail ? ` (${detail})` : ''}, so the track is discrete`;
    case 'pins':
      return `the morph's pins are dropped and it pairs automatically${detail ? `: ${detail}` : ''}`;
    case 'overflow':
      return 'the morph is at an eased progress outside ±1e150, so the track is left out there';
    case 'absent':
      return `there is no value to capture (the value below is absent), so ${detail}`;
    case 'missing':
      return `there is no value to capture (no track below has a value, and the page had none at bind), so ${detail}`;
    case 'discrete':
      return 'the captured value no longer matches the authored end, so the track is discrete';
    case 'bound':
      return "the captured value has a number past ±1e38, the path grammar's bound, so it is not path data to tween and the track is discrete";
  }
}

/** The targets of a placement's channels: what appending or controlling it can change. */
function targetsOf(P: Placement): Set<object> {
  const out = new Set<object>();
  for (const chan of P.chans) out.add(chan.target);
  return out;
}

/** Whether a placement at or before `T` binds `target` in `period`. */
function startedAt(period: Period, target: object, T: number): boolean {
  return (period.byTarget.get(target) ?? []).some(
    (chan) => period.firstAt.get(chan)! <= T
  );
}

/** A reset or disposal needs an explicit opt-in for its extra draw. */
function wantsUnboundDraw(t: object): boolean {
  try {
    return drawsEachWrite(t);
  } catch {
    return false;
  }
}

/** The core's record of its last write. */
interface LastWrite {
  readonly T: number;
  readonly version: number;
  readonly generation: number;
  readonly clean: boolean;
  /** A clean walk and, when available, its declarations in write order. */
  sample: Map<Channel, Sampled> | undefined;
  desired: ReturnType<typeof toDesired> | undefined;
}

/**
 * The model shared by both modes: an ordered list of entries, the store of
 * baselines, the evaluator and the writer. `createProgram()` wraps it for
 * non-real time, and the live player appends to one.
 */
export class Core {
  readonly entries: Entry[] = [];
  /**
   * The periods the entries make, oldest first. Core alone adds and removes
   * them (`reset`, `truncate`, `truncateTo`, `dropBefore`), so every index
   * of them stays exact; others read the list.
   */
  readonly #periods: Period[] = [];
  get periods(): readonly Period[] {
    return this.#periods;
  }
  /**
   * How many times `dropBefore` dropped entries from the front: a mark
   * records it, so one taken before a drop is refused (§5.7).
   */
  #drops = 0;
  get drops(): number {
    return this.#drops;
  }
  /**
   * Per dormant target, the periods it is dormant in: exactly the pairs
   * with the target in `period.dormant`. A place and a wake of one target
   * look up only that target, and a render's pass visits each dormant
   * target once, not every held period (§5.5 rule 4). Core alone adds and
   * removes periods, so every period it drops leaves this index.
   */
  #dormantOf = new Map<object, Set<Period>>();
  /** A target is dormant in a period: index it. */
  #linkDormant(target: object, period: Period): void {
    let set = this.#dormantOf.get(target);
    if (!set) this.#dormantOf.set(target, (set = new Set()));
    set.add(period);
  }
  /** A target is no longer dormant in a period. */
  #unlinkDormant = (target: object, period: Period): void => {
    const set = this.#dormantOf.get(target);
    if (set?.delete(period) && set.size === 0) this.#dormantOf.delete(target);
  };
  /** The index, for tests: per dormant target, its periods. @internal */
  dormantIndex(): ReadonlyMap<object, ReadonlySet<Period>> {
    return this.#dormantOf;
  }
  /** A period goes: its dormant targets leave the index. */
  #dropPeriod(period: Period): void {
    for (const t of period.dormant) this.#unlinkDormant(t, period);
  }
  readonly writer = new Writer();
  readonly evaluator: Evaluator;
  readonly strict: boolean;
  /**
   * The latest `at` among the entries, below which none is appended. Not
   * always the last entry's: a placement comes after the entries its first
   * write appended, which may be later than it. While place() checks its
   * captures, the placement is already among the entries and this is raised
   * to its `at` only once the check has passed.
   */
  lastAt = -Infinity;
  /**
   * When set, every appended entry and update is recorded here, in order,
   * even if the player later drops it. Used by tests to replay a live run.
   */
  journal: JournalEntry[] | undefined;
  /** Called with a part whose captured start stopped matching its end. */
  onWarning: ((message: string) => void) | undefined;
  /**
   * Parts warned about, once per bound track (§5.12): a pins drop, a notice
   * on a track that still morphs, apart from every other warning, so a
   * drop does not hide a later failure.
   */
  #warned = new WeakSet<BPart>();
  #warnedPins = new WeakSet<BPart>();
  /** Stored captures, latest moment first, to drop those at or after c. */
  #stored = new Heap<StoredEntry>((a, b) => a.rec.m > b.rec.m);
  /** Stored-heap entries whose capture was dropped another way. */
  #stale = 0;
  /** Changes with every entry appended or dropped. */
  #version = 0;
  /**
   * The last write, to skip writing the same sample again. `clean`: no
   * command ran during it (none changed the writer or the version), so the
   * record it left is the one its sample makes (issue 1, item 183). A
   * write skips, or writes the touched targets only, only over a clean
   * record (item 215).
   */
  #lastWrite: LastWrite | null = null;
  /**
   * Targets whose channels an entry appended since the last write may have
   * changed, or null when anything may have. An entry appended at T changes
   * `sample(T)` only on the channels it binds or controls, so a write at the
   * same T right after it samples only those targets.
   */
  #touched: Set<object> | null = null;
  /**
   * Per channel, its value in the sample at every T from `from` until
   * `until`, while the version stays: every placement on it that has started
   * by `from` no longer changes there, and none starts before `until`. Or,
   * with `v` UNSTEADY, a time before which it cannot hold so: a write
   * samples it as before and does not look again (issue 1, item 183).
   * Replaced by an empty map whenever the version changes, and filled only
   * by a write that started at the current version, so the kept values
   * never outlive the entries they were sampled from.
   */
  #steady = new Map<Channel, Kept>();
  /**
   * @internal For the tests: counts the placements and steady-index nodes
   * a write visits to find where a composed value holds (issue 1, item 196).
   */
  steadyWork: { n: number } | undefined;

  /**
   * The one place the program's version changes: an entry appended or
   * dropped. `targets` are those whose channels it can change, or null
   * when it can change any.
   */
  #changed(targets: Iterable<object> | null): void {
    this.#version++;
    if (this.#lastWrite) {
      this.#lastWrite.sample = undefined;
      this.#lastWrite.desired = undefined;
    }
    if (this.#steady.size > 0) this.#steady = new Map();
    if (!targets) this.#touched = null;
    else if (this.#touched) for (const t of targets) this.#touched.add(t);
  }

  constructor(strict: boolean) {
    this.strict = strict;
    this.#periods.push(newPeriod(-Infinity));
    this.evaluator = new Evaluator((T) => this.periodAt(T));
    this.evaluator.warn = (part, reason, detail) => {
      if (this.#held?.parts.has(part)) {
        this.#held.list.push([part, reason, detail]);
        return;
      }
      const warned = reason === 'pins' ? this.#warnedPins : this.#warned;
      if (warned.has(part)) return;
      warned.add(part);
      this.#pending.push(`${part.where}: ${warningText(reason, detail)}`);
    };
    this.evaluator.onStore = (P, part, rec) => {
      this.#stored.push({ P, part, rec });
    };
    // A capture is resolved again whenever a later entry can move it, so
    // whether the values round, or may be refused, is decided with it and
    // stored with it: a frame depends only on the entries, never on what
    // was sampled or written before it (§5.3.3). The bind check throws for
    // the first one.
    this.evaluator.decide = decideEnds;
    this.evaluator.onCycle = (part) => {
      this.#pending.push(
        `${part.where}: a capture needs its own value; the baseline is used`
      );
    };
  }

  /**
   * Warnings found since the last delivery, in order. Evaluation only
   * records them; writes and the bind deliver them, so sampling runs no user
   * code (R6).
   */
  #pending: string[] = [];
  /**
   * While the bind checks captures: the new placement's parts, and their
   * warnings, kept until it is appended. Warnings on earlier placements'
   * parts, from captures the check computes and stores, are recorded as
   * any are, since a refusal does not compute them again.
   */
  #held: {
    parts: ReadonlySet<BPart>;
    list: [BPart, WarnReason, string | undefined][];
  } | null = null;

  /**
   * Delivers the recorded warnings to `onWarning`. Every one is delivered,
   * and a handler's error is reported as a listener's is, so it never
   * breaks the write or the placement that delivers it.
   */
  deliverWarnings(): void {
    if (this.#pending.length === 0) return;
    const list = this.#pending;
    this.#pending = [];
    for (const message of list) {
      try {
        this.onWarning?.(message);
      } catch (e) {
        report(e);
      }
    }
  }

  get period(): Period {
    return this.#periods[this.#periods.length - 1]!;
  }

  periodAt(T: number): Period | null {
    for (let i = this.#periods.length - 1; i >= 0; i--) {
      const p = this.#periods[i]!;
      if (p.at <= T) return p;
    }
    return null;
  }

  /** Whether a placement at or before `T`, of the period there, binds it. */
  started(target: object, T: number): boolean {
    const period = this.periodAt(T);
    return period !== null && startedAt(period, target, T);
  }

  checkAt(at: unknown, what: string): number {
    const t = checkTimeArg(at, what);
    if (t < this.lastAt) {
      throw new TempoError(
        'time',
        `${what}: at ${t} is before the last entry's at ${this.lastAt}; entries are appended in time order`
      );
    }
    return t;
  }

  /** The moment a part's capture is taken at, a finish included (§5.4.3). */
  #momentOf(P: Placement, part: BPart): number {
    const m = P.at + momentLocal(part);
    const c = P.control;
    return c?.kind === 'finish' && c.at <= m ? c.at : m;
  }

  /**
   * Drops stored captures an entry at c can change (§5.4.3): a control, a
   * reset or a drop. A placement changes none, so `place` does not call it.
   * `targets` are the targets whose channels the entry can change: a
   * control's own, or null (a reset, a truncate) for every one. A write at
   * c right after it samples only those; at another time, everything.
   */
  invalidateFrom(c: number, targets: Iterable<object> | null): void {
    this.#changed(this.#lastWrite?.T === c ? targets : null);
    const heap = this.#stored;
    for (let top = heap.peek(); top && top.rec.m >= c; top = heap.peek()) {
      heap.pop();
      const { P, part, rec } = top;
      if (P.captures.get(part) !== rec) {
        this.#stale = Math.max(0, this.#stale - 1);
        continue;
      }
      P.captures.delete(part);
      Core.#enqueue(P, part, this.#momentOf(P, part));
    }
  }

  /**
   * Queues a capture not stored, at most once per part and key: its moment,
   * or a finish's time (§5.7). Otherwise every control, reset or truncate
   * at or before a stored capture's moment queued its part again, once
   * more each time.
   */
  static #enqueue(P: Placement, part: BPart, key: number): void {
    const keys = part.queued;
    if (keys === null) part.queued = [key];
    else if (keys.includes(key)) return;
    else keys.push(key);
    P.period.unstored.push({ P, part, key });
  }

  /** An entry taken off the queue: its part no longer has that key. */
  static #dequeued(e: Unstored): void {
    const keys = e.part.queued;
    const i = keys ? keys.indexOf(e.key) : -1;
    if (i >= 0) keys!.splice(i, 1);
  }

  #storedAfterPrune = 0;

  /**
   * Forgets the stored-heap entries of captures with a moment before c: the
   * player calls it with its append floor, below which no entry can come, so
   * those captures are never dropped again (memory per bound part). The heap
   * is filtered once it has doubled since the last time.
   */
  pruneStored(c: number): void {
    const heap = this.#stored;
    if (heap.size < 256 || heap.size < 2 * this.#storedAfterPrune) return;
    heap.filter((e) => e.rec.m >= c && e.P.captures.get(e.part) === e.rec);
    this.#stale = 0;
    this.#storedAfterPrune = heap.size;
  }

  /**
   * Stores every capture of the period with a moment up to c (§5.7), except
   * those of placements about to be dropped.
   */
  storeCapturesUpTo(period: Period, c: number, skip: Set<Placement>): void {
    const heap = period.unstored;
    for (let top = heap.peek(); top && top.key <= c; top = heap.peek()) {
      heap.pop();
      Core.#dequeued(top);
      const { P, part } = top;
      if (this.entries[P.index] !== P) {
        // Counted as stale when P left the program.
        if (period.unstoredStale > 0) period.unstoredStale--;
        continue;
      }
      if (skip.has(P)) continue;
      if (P.captures.has(part)) continue;
      this.evaluator.capture(P, part);
    }
  }

  /**
   * A placement leaves the program: dropped by the player after
   * `storeCapturesUpTo` took its entries up to then off the queue, or a
   * bind that failed. The keys its parts still have in the queue are stale
   * entries, which refer to it and its tree until their moments come; the
   * period counts them exactly (§5.7).
   */
  countStale(P: Placement): void {
    for (const part of P.captureParts)
      P.period.unstoredStale += part.queued?.length ?? 0;
  }

  /**
   * Filters the period's queue once its stale entries are more than 64 and
   * at least half of it, so each filter is paid for by the stale entries
   * that made it due. Entries' `index` must be current.
   */
  sweepUnstored(period: Period): void {
    const stale = period.unstoredStale;
    if (stale <= 64 || stale * 2 < period.unstored.size) return;
    period.unstored.filter((e) => {
      if (this.entries[e.P.index] === e.P) return true;
      Core.#dequeued(e);
      return false;
    });
    period.unstoredStale = 0;
  }

  /**
   * Forgets a placement the player drops: its stored captures become stale
   * entries, swept once they are half the heap.
   */
  forget(P: Placement): void {
    this.#changed(null);
    this.#stale += P.captures.size;
    P.captures.clear();
    if (this.#stale > 64 && this.#stale * 2 > this.#stored.size) this.sweep();
  }

  /**
   * Drops stale stored-heap entries. The player calls it after dropping the
   * entries before a reset, since one stale entry would keep its placement,
   * and through it the whole old period, alive.
   */
  sweep(): void {
    this.#stored.filter((e) => e.P.captures.get(e.part) === e.rec);
    this.#stale = 0;
  }

  /** The command binding an animation, or null: `notBinding` refuses then. */
  #binding: 'place' | 'play' | null = null;

  /**
   * Refuses a command run by user code a bind calls. Every command that can
   * change the program calls it first, before it reads an option, checks an
   * argument or does anything else.
   */
  notBinding(command: string): void {
    if (this.#binding === null) return;
    throw new TempoError(
      'state',
      `${command}: not allowed while ${this.#binding}() is binding an animation; a function value, a getter, an ease, a value map or a value check that the bind calls cannot run a command`
    );
  }

  /**
   * Binds and appends a placement (§5.4.1). `prepare(at)` writes the
   * program's state at `at` first; commands its user code runs are entries
   * before the placement. From then until the placement is appended the
   * program's commands are refused (`notBinding`). Atomic: on a bind error
   * the placement is not appended and no baseline is kept. `command` names
   * the public command in the refusals.
   */
  place(
    anim: Animation,
    at: number,
    prepare: (at: number) => void,
    command: 'place' | 'play' = 'place'
  ): Placement {
    // `in`, not a read: reading `node` would freeze a timeline (§4).
    if (!anim || typeof anim !== 'object' || !('node' in anim)) {
      throw new TempoError('state', 'place: expected an animation');
    }
    prepare(at);
    let P: Placement;
    this.#binding = command;
    try {
      P = this.#bind(anim, at);
    } finally {
      this.#binding = null;
    }
    // A handler may run commands.
    this.deliverWarnings();
    return P;
  }

  #bind(anim: Animation, at: number): Placement {
    // Placing uses it: a timeline freezes (§4), bound or not.
    const node = nodeOf(anim, 'placing it (play() or place())');
    if (typeof node !== 'object' || node === null) {
      throw new TempoError('state', 'place: expected an animation');
    }
    const period = this.period;
    const ctx: BindContext = {
      period,
      strict: this.strict,
      newChans: new Map(),
      newDecls: new Map(),
      created: { chans: [], decls: [] },
      nextPart: 0,
      nextMarker: 0,
      parts: [],
      ends: new Map(),
      segEnds: new Map(),
      chains: new Map(),
      passed: new Map(),
      mapProbed: new Map(),
    };
    const root = bindTree(node, ctx);
    checkAddsOverAbsent(ctx, root, at);
    const chans = new Set<Channel>(ctx.parts.map((p) => p.chan));
    const P: Placement = {
      kind: 'place',
      at,
      root,
      duration: node.d,
      period,
      index: this.entries.length,
      control: null,
      chans,
      created: ctx.created,
      captures: new Map(),
      captureParts: ctx.parts.filter((p) => p.needsCapture),
      morphParts: ctx.parts.some((p) => p.morph)
        ? ctx.parts.filter((p) => p.morph)
        : NO_PARTS,
      ...absentOf(ctx.parts),
      hasMarkers: ctx.nextMarker > 0,
      quiet: null,
      quietOverflow: false,
      timesBefore: null,
    };
    // Whether a target draws itself is asked once, when it is first bound in
    // the period, and before anything is kept: the getter is user code.
    const asked = new Set<object>();
    const drawers = new Set<object>();
    for (const { target } of chans) {
      if (asked.has(target) || period.byTarget.has(target)) continue;
      asked.add(target);
      if (drawsItself(target)) drawers.add(target);
    }
    // Commit the new channels so captures can read their baselines.
    for (const [target, m] of ctx.newChans) {
      const rec = this.#record(period, target);
      for (const [name, chan] of m) rec.chans.set(name, chan);
    }
    for (const [target, m] of ctx.newDecls) {
      const rec = this.#record(period, target);
      for (const [key, decl] of m) rec.decls.set(key, decl);
    }
    // A capture reads only what ranks below its track, and P ranks above
    // every earlier placement (§5.4.2, §5.4.3): appending it moves no
    // stored capture, so none is dropped. Dropping them made the bind check
    // take every earlier capture of a chain again, `n(n+1)/2` captures for
    // `n` overlapping delayed captures on one channel.
    this.#changed(this.#lastWrite?.T === at ? targetsOf(P) : null);
    this.entries.push(P);
    period.placements.push(P);
    index(P, drawers);
    if (drawers.size > 0) this.hasDrawers = true;
    if (this.writer.deferred && !this.hasEachWrite) {
      // No getter here: only a draw asks for the key's value. A proxy
      // that won't say whether the key exists gets the safe replay too.
      for (const t of drawers) {
        try {
          if (!(drawEachWrite in t)) continue;
        } catch {
          // It may be present.
        }
        this.hasEachWrite = true;
        break;
      }
    }
    try {
      this.#checkCaptures(P, ctx.parts);
    } catch (e) {
      // P is still the last entry: commands are refused during the check.
      this.entries.pop();
      unindex(P, false, this.#unlinkDormant);
      this.#forgetCreated(P);
      // The captures the check stored below P stay right without it; P's
      // own become stale entries, as a dropped placement's do.
      this.forget(P);
      this.countStale(P);
      this.sweepUnstored(P.period);
      throw e;
    }
    // A target bound again may be back in the page: the next write looks,
    // in every period that skipped it (§5.5 rule 4).
    for (const chan of chans) {
      const set = this.#dormantOf.get(chan.target);
      if (set) for (const p of [...set]) this.#wake(p, chan.target);
    }
    // The page shows the baselines the bind just read (§5.5 rule 1).
    for (const decl of ctx.created.decls) this.writer.noteBaseline(decl);
    // The first write's user code may have appended a later entry.
    this.lastAt = Math.max(this.lastAt, at);
    this.journal?.push({ kind: 'place', anim, at, ref: P });
    this.#idleAgain();
    return P;
  }

  #record(period: Period, target: object) {
    let rec = period.targets.get(target);
    if (!rec)
      period.targets.set(
        target,
        (rec = { chans: new Map(), decls: new Map() })
      );
    return rec;
  }

  #forgetCreated(P: Placement): void {
    for (const chan of P.created.chans) {
      const rec = P.period.targets.get(chan.target);
      if (rec?.chans.get(chan.name) === chan) rec.chans.delete(chan.name);
    }
    for (const decl of P.created.decls) {
      const rec = P.period.targets.get(decl.target);
      if (rec?.decls.get(decl.key) === decl) rec.decls.delete(decl.key);
    }
  }

  /**
   * A captured end is checked against the capture as the entries so far
   * resolve it (§5.3.3), and a check that fails throws. One failure does
   * not: a morph from or to a captured morph's value whose written path is
   * over its cap plays as the discrete track, with a warning. Warnings found
   * on the way are kept, and reported only once the placement is appended: a
   * capture stored here is not computed again.
   */
  #checkCaptures(P: Placement, parts: readonly BPart[]): void {
    const held = {
      parts: new Set(parts),
      list: [] as [BPart, WarnReason, string | undefined][],
    };
    this.#held = held;
    try {
      // A morph whose authored ends dropped its pins at bind (§5.12).
      for (const part of parts) {
        const m = part.morph?.check;
        if (m?.ok && m.dropped) this.evaluator.warn?.(part, 'pins', m.dropped);
      }
      this.#checkEach(P);
    } finally {
      this.#held = null;
    }
    for (const [part, reason, detail] of held.list)
      this.evaluator.warn?.(part, reason, detail);
  }

  #checkEach(P: Placement): void {
    for (const part of P.captureParts) {
      const where = part.where;
      const C = this.evaluator.capture(P, part);
      const stored = P.captures.get(part);
      if (stored?.missing) {
        throw bindError(
          `${where}: there is no value to capture; give a from value or set the property on the element`
        );
      }
      // A later control can let the capture fall through to the baseline,
      // so a non-finite baseline is refused as well as a non-finite capture.
      for (const [what, v] of [
        ['captured value', C],
        ['baseline', part.chan.base],
      ] as const) {
        if (v && !finiteValue(v)) {
          throw bindError(
            `${where}: the ${what} ${v.text ?? formatValue(v)} is not a finite number`
          );
        }
      }
      if (part.morph) {
        // A morph's ends are checked as a pairing, with no probes (§5.12):
        // a capture that is not path data, or fails the check, is a bind
        // error here and the discrete switch after. A captured morph's value
        // whose written path alone is over its cap switches here too: it
        // grew with the redirects before, so an author cannot rule it out,
        // and a throw would leave a live graphic without its redirect.
        const m = stored?.morph;
        if (m && !m.ok && !(C?.type === 'path' && m.limit === 'written')) {
          const atStart = capturedStart(part);
          const captured = `captured ${atStart ? 'start' : 'end'}`;
          if (m.over) {
            // One path alone is over its cap: the captured one, or the one
            // given at the other end, which the hint below would not help.
            const path =
              (m.limit === 'from') === atStart ? captured : `${m.limit} path`;
            throw bindError(`${where}: the ${path} has ${m.over}`);
          }
          const keyword = keywordHint(part, C);
          throw bindError(
            `${where}: the ${captured} does not morph: ${m.why}; give a ${atStart ? 'from' : 'to'} value${keyword ? `, or ${keyword}` : ''}`
          );
        }
        continue;
      }
      // The capture just stored ran the checks leniently; run them again,
      // to throw, only where it refused something, so a capture's page
      // probes run once. !stored is a guard: Evaluator.captured returns a
      // capture unstored only to the inner call of a cycle, and the call
      // above is an outer one, which stores; if that changes, check here.
      if (!stored || stored.refused)
        checkEnds(part.chan, part.start, part.end, part.spec, where, C);
      const { start, end } = endsOf(part, C);
      if (part.chan.kind === 'object') {
        // A relative value over the capture, resolved (§5.3.1): a relative
        // start, an end relative to it, or an end over a captured start.
        const relStart = part.start.k === 'c+';
        if (relStart && start)
          checkResolved(part.chan.target, part.chan, start);
        if (part.end.k === 'c+' || (part.end.k === 's+' && relStart))
          checkResolved(part.chan.target, part.chan, end);
      }
      if (part.switchAt !== undefined) continue;
      if (start === undefined) continue;
      if (start.type === 'discrete' && end.type === 'discrete') continue;
      // A morph's held value past the path grammar's bound is no path data
      // (§5.3.3), even where its tokens match the other end's. The hint
      // suggests morph() only where both ends read as paths.
      const held = [start, end].find(heldPastBound);
      if (held) {
        throw bindError(
          `${where}: the captured value ${shownText(held.text ?? formatValue(held))} has a number past ±1e38, the path grammar's bound, so it is not path data to tween; ${mismatchHint(start, end)}`
        );
      }
      if (!compatible(start, end)) {
        if (part.chan.kind === 'text') {
          throw bindError(
            `${where}: the text is not a number, so it cannot count`
          );
        }
        // The captured value's text: the author may not have written it,
        // as a morph's held value (§5.3.3).
        const captured = C ? ` ${shownText(C.text ?? formatValue(C))}` : '';
        const reason = mismatchReason(start, end);
        // A `from()` captures its end: the value it does not match is the
        // authored start, the value the track plays from.
        if (part.end.k === 'c') {
          throw bindError(
            `${where}: the from value ${shownText(start.text ?? formatValue(start))} does not match the captured value${captured} it plays to${reason}`
          );
        }
        // A captured keyword can be given a stand-in to start from (§4.3).
        const keyword = keywordHint(part, C);
        const from = part.spec.fromTo ? 'give it a from value, or ' : '';
        throw bindError(
          `${where}: the captured value${captured} does not match ${shownText(end.text ?? formatValue(end))}${keyword ? `; ${from}${keyword}, or ${mismatchHint(start, end)}` : reason}`
        );
      }
    }
  }

  /**
   * Each placement's morph tracks by when they play in placement-local
   * time, with their span, for idle work.
   */
  #trackSpans = new WeakMap<Placement, Map<BTrack, TrackSpan>>();
  /**
   * Idle periods each morph part's estimate did not fit since the last
   * command (§5.12).
   */
  #idleMisses = new WeakMap<BPart, number>();

  /**
   * A command (a placement, a control, a reset, an update) clears the
   * misses, so a busy stretch does not keep a part out of idle work for
   * good.
   */
  #idleAgain(): void {
    this.#idleMisses = new WeakMap();
  }

  /**
   * Idle work's scan (§5.12). Its candidates are the morph parts of the
   * current period's placements with no control yet that are not paired for
   * their ends, whose ends are known without evaluating anything (authored,
   * or a capture already stored that passed the check), whose track has a
   * length, plays at all and stops playing after `now`, and whose estimate
   * missed fewer than `IDLE_TRIES` idle periods since the last command.
   * With `fits`, the candidate whose next playing moment after `now` comes
   * first whose estimate in ms fits is paired, and each that plays before
   * it, or every one when none fits, counts a miss, but only when the
   * period fits `short` ms: a shorter one is not held against a part.
   * Returns whether a candidate is left for another idle period. It computes
   * no capture, stores nothing but the pairing and never warns.
   */
  idleMorph(
    now: number,
    fits: ((ms: number) => boolean) | null,
    short = 0
  ): boolean {
    const found: {
      at: number;
      part: BPart;
      from: Value;
      to: Value;
      checked: MorphChecked;
    }[] = [];
    for (const P of this.period.placements) {
      if (P.morphParts.length === 0 || P.control !== null) continue;
      for (const part of P.morphParts) {
        if ((this.#idleMisses.get(part) ?? 0) >= IDLE_TRIES) continue;
        const m = part.morph!;
        let start: Value | undefined;
        let end: Value | undefined;
        let check = m.check;
        if (part.needsCapture) {
          const rec = P.captures.get(part);
          if (!rec) continue;
          check = rec.morph ?? null;
          ({ start, end } = endsOf(part, rec.value));
        } else {
          start = part.start.k === 'v' ? part.start.v : undefined;
          end = part.end.k === 'v' ? part.end.v : undefined;
        }
        if (!check?.ok || start === undefined || end === undefined) continue;
        const c = m.cache;
        if (c && m.binding.same(c.from, start) && m.binding.same(c.to, end))
          continue;
        if (part.track.s === part.track.e) continue;
        const { plays, s, e } = this.#spanOf(P, part.track);
        if (s === Infinity || P.at + e <= now) continue;
        // The next moment it plays at or after now; before its first start
        // that is the first start, so the walk is asked only once it began.
        const local = now - P.at;
        const next = local > s ? plays.first(local) : s;
        // Stopped for good (behind a warp's plateau, say; Fable).
        if (next === Infinity) continue;
        found.push({
          at: P.at + next,
          part,
          from: start,
          to: end,
          checked: check.checked,
        });
      }
    }
    if (!fits) return found.length > 0;
    found.sort((a, b) => a.at - b.at);
    let left = found.length;
    let counts: boolean | undefined;
    for (const f of found) {
      const binding = f.part.morph!.binding;
      if (fits(binding.idleMs(f.checked))) {
        morphPairing(f.part, f.from, f.to, f.checked);
        left--;
        break;
      }
      counts ??= fits(short);
      if (!counts) continue;
      const misses = (this.#idleMisses.get(f.part) ?? 0) + 1;
      this.#idleMisses.set(f.part, misses);
      if (misses >= IDLE_TRIES) left--;
    }
    return left > 0;
  }

  /**
   * When a track plays in its placement's time, through the tree above it,
   * with its span (when it first starts playing and when it last stops),
   * walked through each node by `Plays` (`liftPlays`), so through every copy
   * of a `repeat`, its direction and its cut, at any nesting, and through a
   * `warp`'s ease. A track that never plays (cut off by a repeat's
   * fractional end or a start cut) starts at Infinity.
   */
  #spanOf(P: Placement, track: BTrack): TrackSpan {
    let spans = this.#trackSpans.get(P);
    if (!spans) {
      const out = new Map<BTrack, TrackSpan>();
      // Only morph tracks are ordered; a placement can hold many others.
      const morphs = new Set(P.morphParts.map((part) => part.track));
      type Up = (p: Plays) => Plays;
      const visit = (n: BNode, up: Up): void => {
        switch (n.kind) {
          case 'track': {
            if (!morphs.has(n)) return;
            const plays = up(trackPlays(n.s, n.e));
            const s = plays.first(-Infinity);
            out.set(n, { plays, s, e: plays.last(Infinity) });
            return;
          }
          case 'seq':
            n.children.forEach((c, i) => {
              const o = n.offsets[i]!;
              visit(c, (p) => up(shiftPlays(p, o)));
            });
            return;
          case 'par':
            for (const c of n.children) visit(c, up);
            return;
          case 'at':
          case 'speed':
          case 'reverse':
          case 'repeat':
          case 'warp':
            visit(n.child, (p) => up(liftPlays(n, p)));
            return;
          default:
            return;
        }
      };
      visit(P.root, (p) => p);
      this.#trackSpans.set(P, (spans = out));
    }
    return (
      spans.get(track) ?? { plays: trackPlays(0, Infinity), s: 0, e: Infinity }
    );
  }

  control(P: Placement, kind: Control['kind'], at: number): Control | null {
    if (!this.entries.includes(P)) {
      throw new TempoError('state', `${kind}: unknown placement`);
    }
    if (P.control) return null;
    const c: Control = { kind, at, placement: P, index: this.entries.length };
    this.invalidateFrom(at, targetsOf(P));
    this.entries.push(c);
    P.control = c;
    quietControlled(P);
    steadyControlled(P);
    if (kind === 'finish') {
      // Captures not taken by the finish now resolve at it.
      for (const part of P.captureParts) {
        if (!P.captures.has(part) && P.at + momentLocal(part) >= at)
          Core.#enqueue(P, part, at);
      }
    }
    this.lastAt = at;
    this.journal?.push({ kind, ref: P, at });
    this.#idleAgain();
    return c;
  }

  reset(at: number): Reset {
    const period: Period = newPeriod(at);
    const r: Reset = { kind: 'reset', at, period, index: this.entries.length };
    // The earlier periods' dormant targets wake (§5.5 rule 4): only a write
    // in their period reads them, and it looks again. So a render's pass
    // visits the targets dormant since the last reset, not every one a
    // program kept across many resets holds.
    this.#wakeAll();
    this.invalidateFrom(at, null);
    this.entries.push(r);
    this.#periods.push(period);
    this.lastAt = at;
    this.journal?.push({ kind: 'reset', at });
    this.#idleAgain();
    return r;
  }

  /**
   * Drops every entry after `r` (all, when omitted), and the baselines they
   * read. Every placement in r's period comes after r, so that period is
   * emptied and later ones removed; without r the program starts fresh.
   */
  truncate(r?: Reset): void {
    if (!r) {
      this.entries.length = 0;
      this.#periods.length = 0;
      this.#dormantOf.clear();
      this.#periods.push(newPeriod(-Infinity));
      this.#stored = new Heap<StoredEntry>((a, b) => a.rec.m > b.rec.m);
      this.#stale = 0;
      this.#changed(null);
      this.lastAt = -Infinity;
      return;
    }
    const idx = this.entries.indexOf(r) + 1;
    if (idx === 0) throw new TempoError('state', 'truncate: unknown reset');
    const dropped = this.entries.splice(idx);
    if (dropped.length === 0) return;
    for (const e of dropped) {
      if (e.kind === 'place') this.forget(e);
      else if (e.kind !== 'reset' && e.placement.control === e) {
        e.placement.control = null;
        quietControlled(e.placement);
        steadyControlled(e.placement);
      }
    }
    const pi = this.#periods.indexOf(r.period);
    for (const p of this.#periods.splice(pi + 1)) this.#dropPeriod(p);
    this.#dropPeriod(r.period);
    clearPeriod(r.period);
    this.invalidateFrom(dropped[0]!.at, null);
    this.lastAt = this.entries.length
      ? this.entries[this.entries.length - 1]!.at
      : -Infinity;
  }

  /**
   * Drops every entry after the first `n`, newest first, and what each
   * bound: its channels and declarations when it read them first, its
   * stored and queued captures, a control's effect on its placement, a
   * reset's period. The program is then the one those `n` entries make
   * (§5.6, an on-air checkpoint). The writer puts back, at its next write,
   * every channel it wrote that no longer has a binding. `lastAt` is the last
   * time those `n` entries had.
   */
  truncateTo(n: number, lastAt: number): void {
    if (n >= this.entries.length) return;
    const dropped = this.entries.splice(n);
    const periods = new Set<Period>();
    for (let i = dropped.length - 1; i >= 0; i--) {
      const e = dropped[i]!;
      if (e.kind === 'place') {
        unindex(e, false, this.#unlinkDormant);
        this.#forgetCreated(e);
        this.forget(e);
        this.countStale(e);
        periods.add(e.period);
      } else if (e.kind === 'reset') {
        // Newest first, so the later resets' periods are gone and this
        // one's is the last: found from the end.
        const pi = this.#periods.lastIndexOf(e.period);
        if (pi >= 0)
          for (const p of this.#periods.splice(pi)) this.#dropPeriod(p);
      } else if (e.placement.control === e) {
        e.placement.control = null;
        quietControlled(e.placement);
        steadyControlled(e.placement);
      }
    }
    // A dropped placement's period that is kept is the current one: every
    // reset after it was dropped too, with its period.
    if (periods.has(this.period)) this.sweepUnstored(this.period);
    this.invalidateFrom(dropped[0]!.at, null);
    this.lastAt = lastAt;
  }

  /**
   * Drops the entries before reset `r` and the periods before r's, with
   * every index that names them: none can show again where nothing is
   * written before `r` (the live player at each reset, §5.7; an adapter's
   * walk that starts over, §7). Core owns the removal, so no index keeps a
   * dropped period.
   */
  dropBefore(r: Reset): void {
    const i = this.entries.indexOf(r);
    if (i < 0) throw new TempoError('state', 'dropBefore: unknown reset');
    this.#drops++;
    for (const e of this.entries.splice(0, i))
      if (e.kind === 'place') this.forget(e);
    this.sweep();
    for (const p of this.#periods.splice(0, this.#periods.indexOf(r.period)))
      this.#dropPeriod(p);
    this.entries.forEach((e, k) => (e.index = k));
  }

  /** Whether `target` is bound in a period and draws itself. */
  draws(target: object): boolean {
    return this.#periods.some((p) => p.drawers.has(target));
  }

  /** The targets bound in the current period, in the order first bound. */
  boundTargets(): object[] {
    return [...this.period.byTarget.keys()];
  }

  /**
   * The draws that end a write (§5.7): each target that draws itself whose
   * properties the write changed, in the order first changed, then each one
   * bound in the written period that asks to be drawn after every write
   * (`drawEachWrite`), changed or not, or whose `drawFailure` gives an
   * error, in the order first bound. So the targets drawn after every write
   * keep one order on a canvas they share, over the others, whichever of
   * them a write changes (item 389). After a seek back a program can write
   * before the first placement of one of them, where live has not bound it:
   * it is drawn only when the write changed it, before the others. For a
   * program the written period is the one in force at
   * `info.time`, which can be earlier than the last period (item 221). For
   * a player it is the last period: its writes are in it, and its frame
   * window's redraw at the painted frame's time comes after a reset from
   * the window, whose period starts later. Each is told `info`. Every one
   * runs, until `stop` says to (a draw, or a read of a `drawFailure`,
   * disposed the player); `result` hears each outcome, an error included, and
   * whether it was the target's turn: false for one drawn only because of its
   * `drawFailure`, which a graphic whose draws all succeed wouldn't draw.
   *
   * A write run from user code in the pass (a draw, a read of a drawer's
   * `drawEachWrite` or `drawFailure`, `before`; a reset's write included)
   * draws in its own pass, at its own time, what it changed and its
   * period's drawers. This pass then draws only its changed targets that
   * pass did not draw, and stops before the drawers, so none is drawn after
   * it at this write's earlier time (item 222). A change of the last period
   * also stops the drawers. Return true only when another pass ran and
   * took care of the host draw (item 235).
   *
   * With `player`, a player's pass (§5.7): a target with no binding in the
   * current period, the player's (a player never resets ahead of what it
   * writes), is told `info` with `unbound: true`; and then each target left
   * in `closedDrawers` that asks to be drawn after every write and isn't
   * bound again is drawn once with it. Every draw of the pass takes its
   * target out of the set, so none is drawn twice for it. A reset from a
   * draw adds to the same set, and its own write, which runs inside this
   * pass, draws what the set still holds. A program's pass does neither:
   * its writes may be in an earlier period than the last one.
   */
  drawTargets(
    info: DrawInfo,
    result: (
      source: object,
      error: unknown,
      failed: boolean,
      turn: boolean,
      drawn: DrawInfo
    ) => void,
    before?: (target: DrawTarget) => void,
    stop?: () => boolean,
    player = false
  ): boolean {
    const changed = this.writer.takeChanged();
    const pass = ++this.#passCount;
    const last = this.period;
    // A write from a draw starts its own pass. A program's truncate()
    // can drop the last period without running a write (item 229).
    const nested = () => this.#passCount !== pass;
    const moved = () => nested() || this.period !== last;
    // The targets drawn by this pass and by any pass run from its draws.
    const drawn = new Set<object>();
    this.#passes.push(drawn);
    let unboundInfo: DrawInfo | undefined;
    // Set once the changed targets are drawn: a write from user code then
    // ends the pass.
    let drawers = false;
    /** The changed targets with a turn among the drawers. */
    const late = new Set<DrawTarget>();
    const draw = (t: DrawTarget, turn = true) => {
      if (stop?.()) return;
      before?.(t);
      // User code ran since the pass last looked: `before`, which reads the
      // target's `drawFailure`, and for a drawer the read of its keys. It
      // may have stopped the pass, run a write whose pass drew the target,
      // or, for a drawer, run a write that ends this pass.
      if (stop?.() || drawn.has(t) || (drawers && moved())) return;
      // Drawn in this write: its extra draw, if a reset closed it, is done.
      if (player) this.closedDrawers?.delete(t);
      for (const set of this.#passes) set.add(t);
      const deferred = this.writer.deferred;
      deferred?.drew(t);
      // Started each-write targets follow the pass itself. The others
      // draw for the write that changed them, even after a reset.
      let own = info;
      if (deferred && !drawers) own = deferred.infoFor(t, info);
      else if (player && !this.period.drawers.has(t))
        own = unboundInfo ??= { ...info, unbound: true };
      try {
        t[drawTarget](own);
      } catch (e) {
        result(t, e, true, turn, own);
        return;
      }
      result(t, undefined, false, turn, own);
    };
    /** The drawers, until a write or a reset from user code ends them. */
    const drawDrawers = (): void => {
      // The written period's (item 221), read after the changed draws: one
      // of them may have bound. A program's write before the first period
      // it kept (`dropBefore`) has none, and nothing bound.
      const period = player ? this.period : this.periodAt(info.time);
      if (!period) return;
      const bound = period.drawers;
      if (bound.size === 0 && !(player && this.closedDrawers)) return;
      drawers = true;
      for (const t of bound) {
        if (stop?.() || moved()) return;
        if (drawn.has(t)) continue;
        let turn = late.has(t as DrawTarget);
        let wanted: unknown = turn;
        try {
          if (!turn) {
            turn =
              drawsEachWrite(t) && (player || startedAt(period, t, info.time));
            wanted = turn || (t as DrawTarget)[drawFailure];
          }
        } catch (e) {
          wanted = e;
        }
        if (wanted) draw(t as DrawTarget, turn);
      }
      // Read here: a reset from a draw before this pass began may have
      // added to it.
      const closed = player ? this.closedDrawers : null;
      if (!closed) return;
      for (const t of closed) {
        // After a draw disposes the player, only dispose reads the
        // remaining drawers' keys (items 229, 220).
        if (stop?.()) return;
        // `drawers` is read again: a draw may have bound.
        if (this.period.drawers.has(t)) {
          closed.delete(t);
          continue;
        }
        // A write or disposal from a key must still find this target.
        // draw() takes it out of the set just before calling its draw.
        if (wantsUnboundDraw(t)) draw(t as DrawTarget);
        else if (!stop?.()) closed.delete(t);
      }
      if (this.closedDrawers === closed && closed.size === 0)
        this.closedDrawers = null;
    };
    try {
      // Reserve the changed targets for this pass so a nested reset
      // doesn't draw them twice. If disposal cuts the pass short, leave
      // the ones still waiting for the final draw.
      const waiting = player && this.closedDrawers;
      const reserved = waiting && changed.filter((t) => waiting.delete(t));
      const period = player ? this.period : this.periodAt(info.time);
      const early: DrawTarget[] = [];
      for (const t of changed) {
        if (stop?.() || moved()) break;
        if (!period?.drawers.has(t)) continue;
        let asks = true;
        try {
          asks = drawsEachWrite(t);
        } catch {
          // Drawn among the drawers, as any whose key throws.
        }
        if (!asks) continue;
        if (player || startedAt(period, t, info.time)) late.add(t);
        else early.push(t);
      }
      for (const t of early) if (!drawn.has(t)) draw(t);
      for (const t of changed) if (!drawn.has(t) && !late.has(t)) draw(t);
      if (!nested()) drawDrawers();
      // A write from a draw, a reset or a disposal ended the drawers before
      // the turn of a target this write changed: drawn as one whose turn
      // came first.
      drawers = false;
      for (const t of changed) if (!drawn.has(t)) draw(t);
      if (reserved && stop?.())
        for (const t of reserved)
          if (!drawn.has(t)) (this.closedDrawers ??= new Set()).add(t);
      return nested();
    } finally {
      this.#passes.pop();
    }
  }

  /** A target that draws itself was bound, in any period. */
  hasDrawers = false;
  /** One with a `drawEachWrite` was. */
  hasEachWrite = false;

  /** The targets drawn by each draw pass running, outermost first. */
  #passes: Set<object>[] = [];
  /** Counts the draw passes begun: a pass knows when another ran inside it. */
  #passCount = 0;

  /**
   * The drawers of the periods a player's resets closed, to be drawn once,
   * unbound, by the next draw pass (`drawTargets`), which empties it. Only
   * a player fills it (`closeDrawers`).
   */
  closedDrawers: Set<object> | null = null;

  /** A player's dispose draws each remaining drawEachWrite target once. */
  drawEnd(
    info: DrawInfo,
    failed: (target: object, error: unknown) => void
  ): void {
    const drawers = new Set(this.period.drawers);
    if (this.closedDrawers) for (const t of this.closedDrawers) drawers.add(t);
    const end = { ...info, unbound: true };
    for (const t of drawers) {
      if (!wantsUnboundDraw(t)) continue;
      try {
        (t as DrawTarget)[drawTarget](end);
      } catch (e) {
        failed(t, e);
      }
    }
    this.closedDrawers = null;
  }

  /** A player's reset: keeps `period`'s drawers for the next draw pass. */
  closeDrawers(period: Period): void {
    if (period.drawers.size === 0) return;
    const set = (this.closedDrawers ??= new Set());
    for (const t of period.drawers) set.add(t);
  }

  /** Placements that show at T: in T's period, `at <= T`. */
  sampleChannels(T: number): Map<Channel, Sampled> {
    return this.evaluator.sample(T);
  }

  sample(T: number): Sample {
    const out: Sample = new Map();
    for (const [chan, v] of this.sampleChannels(T)) {
      let m = out.get(chan.target);
      if (!m) out.set(chan.target, (m = new Map()));
      m.set(chan.name, v === BASELINE ? 'baseline' : v);
    }
    return out;
  }

  /** Targets visited by the last write, for the benchmark. @internal */
  visited = 0;

  /**
   * Whether a write reaches the target. One that does not is put back once
   * and made dormant, so later writes do not visit it (§5.5 rule 4).
   */
  #reaches(
    period: Period,
    target: object,
    T: number,
    failed: WriteFailures
  ): boolean {
    this.visited++;
    const inPage = this.#inPage;
    if (inPage ? inPage.has(target) : connected(period, target)) {
      this.#wake(period, target);
      return true;
    }
    period.awake.delete(target);
    period.dormant.add(target);
    this.#linkDormant(target, period);
    // The baselines of the sampled period (§5.5 rule 4).
    const decls = new Map<string, Decl>();
    for (const chan of period.byTarget.get(target) ?? [])
      if (period.firstAt.get(chan)! <= T) decls.set(chan.decl.key, chan.decl);
    this.writer.detach(target, decls, failed);
    this.#wentDormant?.add(target);
    return false;
  }

  /**
   * For the first write of `update(t, render, { inPage })`: the targets that
   * write counts as in the page, whether they are or not (§5.6, a rewind).
   */
  #inPage: ReadonlySet<object> | null = null;

  #wake(period: Period, target: object): boolean {
    if (!period.dormant.delete(target)) return false;
    this.#unlinkDormant(target, period);
    period.awake.add(target);
    return true;
  }

  /**
   * Writes visit the dormant targets again: `restore()`, `invalidate()` or
   * a window put-back may have put them back in the page (§5.5 rule 4).
   * Of one target, or of every one, in every period.
   */
  wake(target: object | null): void {
    let woke = false;
    if (target) {
      const set = this.#dormantOf.get(target);
      if (set) for (const p of [...set]) woke = this.#wake(p, target) || woke;
    } else woke = this.#wakeAll().size > 0;
    // The same sample is written again, now to them.
    if (woke) this.writer.touch();
  }

  /** Every dormant target awake, in every period; returns them. */
  #wakeAll(): Set<object> {
    const woke = new Set(this.#dormantOf.keys());
    for (const [t, set] of this.#dormantOf) {
      for (const p of set) {
        p.dormant.delete(t);
        p.awake.add(t);
      }
    }
    this.#dormantOf.clear();
    return woke;
  }

  /**
   * After a render: wakes the dormant targets that are in the page again,
   * in every period, so a later write in any of them reaches them, and
   * returns them. One pass over the dormant sets; the targets still
   * detached are left as they are. The caller touches the writer.
   */
  #wakeConnected(): Set<object> {
    const woke = new Set<object>();
    for (const [t, periods] of this.#dormantOf) {
      for (const p of periods) {
        if (connected(p, t)) {
          woke.add(t);
          break;
        }
      }
    }
    for (const t of woke)
      for (const p of [...this.#dormantOf.get(t)!]) this.#wake(p, t);
    return woke;
  }

  /** Targets made dormant since the last snapshot. */
  #wentDormant: Set<object> | null = null;

  /** The writer's state at a frame, to put back after a command in its window (§5.7). */
  snapshot(): CoreSnapshot {
    this.#wentDormant = new Set();
    return { writer: this.writer.snapshot(), wentDormant: this.#wentDormant };
  }

  /**
   * Puts the targets back as they were at the snapshot. A target the
   * window's writes found detached is skipped and stays forgotten, and
   * writes visit it again, as they would have without the window.
   */
  putBack(snap: CoreSnapshot, commandErrors?: unknown[]): void {
    const errors = commandErrors ?? [];
    for (const t of this.writer.putBack(snap.writer, errors)) this.wake(t);
    for (const t of snap.wentDormant) this.wake(t);
    snap.wentDormant.clear();
    this.#wentDormant = snap.wentDormant;
    if (!commandErrors) throwFirst(errors);
  }

  /** The window is over: nothing more is put back. */
  dropSnapshot(): void {
    this.#wentDormant = null;
    this.writer.dropSnapshot();
  }

  /**
   * Writes sample(T), diffed (§5.5 rule 4). The caller delivers the
   * warnings found once its own bookkeeping is done.
   */
  writeTargets(T: number): unknown[] {
    // The same sample over an untouched record writes nothing (R1). Only
    // over a clean record: a write run from user code inside the last one
    // (a setter, a getter, isConnected) may have left a target at its own
    // time, or a place() from it an entry unwritten, with the version and
    // generation the last write records (item 215).
    const w = this.#lastWrite;
    const writer = this.writer;
    this.visited = 0;
    if (
      w &&
      w.clean &&
      w.T === T &&
      w.version === this.#version &&
      w.generation === writer.generation
    )
      return [];
    // The detachments while sampling and both loops of the writer share
    // failed keys and targets. A nested write gets its own (item 234).
    const failed = new WriteFailures();
    // The sample in w belongs to this write alone. A write run from a
    // getter while it samples starts with no previous write (item 189).
    this.#lastWrite = null;
    try {
      this.#writeTargets(T, w, failed);
    } catch (e) {
      // An error outside a target can still stop the write. Deliver any
      // errors already collected first.
      failed.errors.push(e);
      this.#lastWrite = null;
      throwFirst(failed.errors);
    }
    // A write run from a setter may have left a record of its own. After
    // a failure the next write must sample in full (item 207).
    if (failed.errors.length) this.#lastWrite = null;
    return failed.errors;
  }

  #writeTargets(T: number, w: LastWrite | null, failed: WriteFailures): void {
    const writer = this.writer;
    // Whether a command runs while this write samples or writes: a setter,
    // a draw or an element's reaction to a write may run one (item 183).
    const changes = writer.changes;
    // The generation before the targets are written: a target a write run
    // from a setter invalidated moves it on, so the next write at T is not
    // skipped, nor taken as one over the touched targets only (item 207).
    const generation = writer.generation;
    // And the invalidations before it samples: sampling runs user code (a
    // getter, isConnected), which can run a write whose setter throws; the
    // mark it leaves is kept.
    const since = writer.invalidations;
    const version = this.#version;
    let resting = false;
    let sample: Map<Channel, Sampled> | undefined;
    let desired: ReturnType<typeof toDesired> | undefined;
    let period = this.periodAt(T);
    const touched = this.#touched;
    const reaches = (t: object) =>
      !!period && this.#reaches(period, t, T, failed);
    // Over a clean write at T, when only entries at T were appended since,
    // the touched targets alone are sampled and written (item 215: not over
    // a record a write run from inside the last one left).
    let done = false;
    if (
      w &&
      w.clean &&
      w.T === T &&
      w.generation === writer.generation &&
      touched
    ) {
      const sample = new Map<Channel, Sampled>();
      this.#sample(T, touched, reaches, null, version, sample, failed);
      // A command run while they were sampled (a getter or isConnected that
      // writes, places or invalidates) may have changed targets outside
      // them: the write is then a full one, so it leaves every target at T
      // at once, not only at the next write (item 215).
      if (writer.changes === changes && this.#version === version) {
        writer.write(toDesired(sample, failed), touched, since, failed);
        done = true;
      } else period = this.periodAt(T);
    }
    if (!done && period) {
      // The awake targets of T's period; the dormant ones are skipped. Over
      // the record a clean write left, in the same period, when every
      // target's every channel holds the value it had then, and no command
      // ran while they were sampled, the writer would write nothing: it is
      // not called (issue 1, item 183). With the same channels in the
      // same order, a moving frame can keep the declarations of the
      // targets at rest in their original positions too (item 188).
      const prev =
        steadySwitch.on &&
        w &&
        w.clean &&
        w.T < T &&
        w.version === this.#version &&
        w.generation === writer.generation &&
        this.periodAt(w.T) === period
          ? w.T
          : null;
      sample = w?.sample ?? new Map<Channel, Sampled>();
      const { held, refresh } = this.#sample(
        T,
        period.awake,
        reaches,
        prev,
        version,
        sample,
        failed
      );
      const unchanged = writer.changes === changes && this.#version === version;
      if (unchanged && refresh) desired = w?.desired;
      resting = held && unchanged;
      if (!resting) {
        const partial = desired && refresh;
        desired = toDesired(sample, failed, desired, partial);
        // A text formatter can itself run a write.
        writer.write(
          desired,
          undefined,
          since,
          failed,
          writer.changes === changes ? partial : undefined
        );
      }
    } else if (!done) writer.write(new Map(), undefined, since, failed);
    const clean =
      writer.changes === changes + (resting ? 0 : 1) &&
      this.#version === version;
    this.#lastWrite = {
      T,
      sample: clean ? sample : undefined,
      desired: clean ? desired : undefined,
      version: this.#version,
      generation,
      clean,
    };
    this.#touched = new Set();
  }

  /**
   * The sample at T on the channels of some targets, into `out`, as the
   * evaluator's `sampleTargets` takes it: each target's channels and values
   * read when it is visited, in the same order (item 183). Whether `prev`
   * is given and every channel sampled read a kept value that held from
   * `prev` to T, when it was read. Only if the keys match in order,
   * return the targets whose declarations need to be computed again.
   */
  #sample(
    T: number,
    targets: Iterable<object>,
    keep: (target: object) => boolean,
    prev: number | null,
    version: number,
    out: Map<Channel, Sampled>,
    failed: WriteFailures
  ): { held: boolean; refresh?: Set<object> } {
    let held = prev !== null;
    const period = this.periodAt(T);
    if (!period) return { held };
    const size = out.size;
    const refresh = prev !== null && size ? new Set<object>() : undefined;
    const firstAt = period.firstAt;
    // Reuse the map while its keys match in order. At the first difference
    // (a detach, a channel starting), drop the rest before adding any key:
    // setting an existing key would leave it in its old place (item 189).
    let rest = out.size ? out.keys() : null;
    for (const target of targets) {
      const chans = period.byTarget.get(target);
      // A touched-only pass may already have tried this target.
      if (!chans || failed.held?.has(target)) continue;
      try {
        if (!keep(target)) continue;
        for (const chan of chans) {
          // Not `> T`: a command run while sampling can drop the channel,
          // and a full write leaves out a channel with no first time.
          if (!(firstAt.get(chan)! <= T)) continue;
          if (rest) {
            const next = rest.next().value;
            if (next !== chan) {
              if (next) out.delete(next);
              for (const key of rest) out.delete(key);
              rest = null;
            }
          }
          // Read now: a command run while sampling replaces the map.
          const e = prev !== null ? this.#steady.get(chan) : undefined;
          if (e && e.v !== UNSTEADY && e.from <= prev! && T < e.until) {
            out.set(chan, e.v);
            // A counter runs its formatter, and a CSS value outside its
            // range may ask the page which form it accepts.
            if (
              chan.kind === 'text' ||
              (chan.kind === 'css' && e.v !== BASELINE && isBeyond(e.v))
            )
              refresh?.add(target);
          } else {
            held = false;
            refresh?.add(target);
            out.set(chan, this.#valueAt(chan, T, period, version));
          }
        }
      } catch (e) {
        // Drop even the channels already sampled for this target, and
        // stop reusing the map's remaining keys (item 234).
        failed.hold(target, e);
        held = false;
        for (const chan of chans) out.delete(chan);
        if (rest) for (const key of rest) out.delete(key);
        rest = null;
      }
    }
    if (rest) for (const key of rest) out.delete(key);
    return rest && size === out.size && refresh ? { held, refresh } : { held };
  }

  /**
   * The channel's value in sample(T): the steady one where it holds. A
   * value composed is kept only while the version is the one the write
   * started at: after a command changed it, `period` and its channels may
   * be gone, and a kept value could hold a target the program has dropped.
   */
  #valueAt(chan: Channel, T: number, period: Period, version: number): Sampled {
    if (!steadySwitch.on) return this.evaluator.composite(chan, T);
    const e = this.#steady.get(chan);
    if (e && e.from <= T && T < e.until) {
      if (e.v !== UNSTEADY) return e.v;
      return this.evaluator.composite(chan, T);
    }
    const v = this.evaluator.composite(chan, T);
    if (this.#version !== version) return v;
    // From T the value holds while every placement on the channel that has
    // started no longer changes, until the next one starts or the period
    // ends: found from the channel's steady index, not by visiting each
    // placement (item 196).
    const { lo, hi } = steadySpan(
      period,
      chan,
      period.byChan.get(chan) ?? [],
      T,
      this.#periodEnd(period),
      this.steadyWork
    );
    this.#steady.set(
      chan,
      lo < T
        ? { v, from: T, until: hi }
        : { v: UNSTEADY, from: T, until: Math.min(lo, hi) }
    );
    return v;
  }

  /**
   * Where the period ends: the next reset's time, or Infinity. A guard
   * nothing reaches today: channels are per period, so the next placement
   * on one is never in a later period.
   */
  #periodEnd(period: Period): number {
    const periods = this.#periods;
    const i = periods.lastIndexOf(period);
    return i >= 0 && i + 1 < periods.length ? periods[i + 1]!.at : Infinity;
  }

  /**
   * Declarations owned in T's period: bound there by entries with at <= T.
   * From the period's bindings, which outlive a dropped released placement.
   * Of the awake targets, or of the targets given; detached ones included,
   * since reading skips them and a render may put them back.
   */
  owned(T: number, targets?: Iterable<object>): Set<Decl> {
    const out = new Set<Decl>();
    const period = this.periodAt(T);
    if (!period) return out;
    for (const target of targets ?? period.awake) {
      for (const chan of period.byTarget.get(target) ?? []) {
        if (period.firstAt.get(chan)! <= T) out.add(chan.decl);
      }
    }
    return out;
  }

  /**
   * The host-render transaction (§5.6): write, render, check, write again.
   * The caller throws the first error in `acted` after both writes.
   */
  update(
    t: number,
    render: (() => void) | undefined,
    write: (t: number, errors: unknown[]) => void,
    acted: unknown[],
    inPage?: ReadonlySet<object>
  ): UpdateResult {
    this.journal?.push({ kind: 'update', at: t, render });
    this.#idleAgain();
    if (inPage) {
      // The first write reaches exactly these targets (§5.7, a rewind): one
      // that writes no longer visit is visited again.
      for (const target of inPage) {
        const set = this.#dormantOf.get(target);
        if (set) for (const p of [...set]) this.#wake(p, target);
      }
      this.#inPage = inPage;
      this.writer.touch();
      try {
        write(t, acted);
      } finally {
        this.#inPage = null;
      }
    } else write(t, acted);
    const writer = this.writer;
    const owned = this.owned(t);
    // Keep errors from the render, reads and second write after any from
    // the first write (items 205 and 216).
    let before: ReturnType<Writer['read']>;
    try {
      before = writer.read(owned);
    } catch (e) {
      // No values to compare the render against. Stop here as before.
      acted.push(e);
      return { time: t, check: [] };
    }
    try {
      render?.();
    } catch (e) {
      acted.push(e);
    }
    const check: Violation[] = [];
    // The second write puts back what the render changed: the targets of
    // owned declarations whose value moved are rewritten whole.
    const changed = new Set<object>();
    const moved = (decl: Decl, expected: unknown, actual: unknown) => {
      changed.add(decl.target);
      check.push({ target: decl.target, channel: decl.key, expected, actual });
    };
    // Dormant targets the render put back in the page: they show what the
    // writer left when it found them detached, and are rewritten whole. They
    // are woken before the reads, which run getters, so a getter that throws
    // leaves none of them out of the second write (item 206).
    let woke = new Set<object>();
    let waking = true;
    try {
      // Reads isConnected, which an element may override with a getter.
      woke = this.#wakeConnected();
      waking = false;
      const after = writer.read(owned);
      for (const [decl, now] of after) {
        if (before.has(decl)) {
          if (before.get(decl) !== now) moved(decl, before.get(decl), now);
          continue;
        }
        // Detached since the last write and put back by the render: the
        // page read before it is what the writer last left there.
        const shown = writer.expected(decl);
        if ((now ?? null) !== (shown ?? null)) moved(decl, shown, now);
      }
      for (const [decl, now] of writer.read(this.owned(t, woke))) {
        // Already compared above when it was awake in this period too.
        if (after.has(decl)) continue;
        const shown = writer.expected(decl);
        if ((now ?? null) !== (shown ?? null)) moved(decl, shown, now);
      }
    } catch (e) {
      // A getter threw: what the render changed is unknown, so every owned
      // target is rewritten whole, as every woken one is. One that threw
      // while the dormant targets were looked at leaves unknown which of
      // them the render put back: every one is woken, and the second write
      // makes those still detached dormant again.
      acted.push(e);
      for (const decl of owned) changed.add(decl.target);
      if (waking) woke = this.#wakeAll();
    }
    for (const target of woke) changed.add(target);
    for (const target of changed) writer.invalidate(target);
    writer.touch();
    try {
      write(t, acted);
    } catch (e) {
      acted.push(e);
    }
    return { time: t, check };
  }

  /**
   * Owned channels whose value is not what the writer last wrote (§5.5
   * rule 3), and the channels of targets back in the page that writes no
   * longer visit (§5.6). A development call: it looks at every dormant target.
   */
  check(T: number): Violation[] {
    const out = this.writer.check(this.owned(T));
    const period = this.periodAt(T);
    if (!period) return out;
    const back = [...period.dormant].filter((t) => connected(period, t));
    if (back.length === 0) return out;
    const desired = toDesired(
      this.evaluator.sampleTargets(T, back, () => true)
    );
    for (const target of back) {
      const name = describeTarget(target, onElement(period, target));
      const cause = this.writer.detachFailure(target);
      const message = cause
        ? `${name} is in the page again. A write found it out of the page. On the last attempt, ${cause === 'getter' ? 'the drawTarget getter' : 'a setter'} threw while putting back the baseline. Call invalidate(target) to have writes visit it again.`
        : `${name} is in the page again, but writes no longer visit it: it was put back outside update(). A host render goes through update() (§5.6); otherwise call invalidate(target).`;
      for (const [key, { decl, value }] of desired.get(target) ?? []) {
        out.push({
          target,
          channel: key,
          expected: shownValue(decl, value),
          actual: readDecl(decl),
          message,
        });
      }
    }
    return out;
  }

  /** The next write rewrites every channel of the target (§5.5 rule 3). */
  invalidate(target: object): void {
    this.wake(target);
    this.writer.invalidate(target);
  }

  /** The time of the reset that ends a period, or null. */
  resetAfter(period: Period): number | null {
    const i = this.#periods.indexOf(period);
    const next = i >= 0 ? this.#periods[i + 1] : undefined;
    return next ? next.at : null;
  }

  /**
   * Markers in (t0, t1] (§5.8). Live passes the placements that can still
   * report, where each one's interval starts, and which finishes are due.
   */
  markers(
    t0: number,
    t1: number,
    live?: {
      readonly placements: Iterable<Placement>;
      readonly lo: (P: Placement) => { lo: number; included: boolean };
      readonly finishDue: (c: Control) => boolean;
    }
  ): MarkerReport[] {
    const reports: Parameters<typeof sortReports>[0] = [];
    const each = (P: Placement, resetAt: number | null) => {
      const range = live ? live.lo(P) : { lo: t0, included: false };
      reports.push(
        ...placementMarkers(
          P,
          P.index,
          range.lo,
          range.included,
          t1,
          resetAt,
          live?.finishDue
        )
      );
    };
    if (live) {
      for (const P of live.placements) each(P, this.resetAfter(P.period));
    } else {
      for (let pi = 0; pi < this.#periods.length; pi++) {
        const period = this.#periods[pi]!;
        const next = this.#periods[pi + 1];
        for (const P of period.withMarkers) each(P, next ? next.at : null);
      }
    }
    return sortReports(reports);
  }
}

/** A target whose last draw in its turn threw (`Program.leftFailed`). */
interface LeftFailed {
  error: TempoError;
  /** Whether its `drawFailure` gave an error once the draw had thrown. */
  signalled: boolean;
}

/** Whether the target's `drawFailure` gives an error; `threw` if it throws. */
function signalsFailure(target: object, threw: boolean): boolean {
  try {
    return Boolean((target as Partial<DrawTarget>)[drawFailure]);
  } catch {
    return threw;
  }
}

/**
 * A manual program, for non-real time (§5.7): entries are appended with an
 * explicit `at`, and `write(T)` draws any time in any order.
 */
export class Program {
  readonly #core: Core;
  readonly #draw: ((time: number) => void) | undefined;
  /** The draw errors of the command running, or null outside one (§5.7). */
  #drawErrors: TempoError[] | null = null;
  readonly #beforeBind: ProgramOptions['beforeBind'];
  readonly #onDrawError: ProgramOptions['onDrawError'];
  /** With `onDrawError`: the targets left failed (`leftFailed`), in order. */
  readonly #left = new Map<object, LeftFailed>();
  /**
   * With `deferDraws` and `onDrawError`: each target's last turn, oldest
   * first, with the write it was drawn for. A retry repeats them from the
   * first target left failed on (`retryDraws`).
   */
  readonly #turns = new Map<object, DrawnFor>();
  /** A write run from a draw cut the last pass short: no retry of it. */
  #cut = false;
  /** Entries were dropped since `#forgetTurns()` last forgot any. */
  #dropped = false;
  /** Counts the draw passes, for a replay to see a write run from a draw. */
  #draws = 0;

  readonly #loadTime: number | undefined;

  constructor(options: ProgramOptions = {}) {
    this.#core = new Core(checkFlag(options.strict, 'createProgram: strict'));
    this.#draw = options.draw;
    this.#loadTime = options.deferDraws;
    if (this.#loadTime !== undefined)
      this.#core.writer.deferred = new DeferredDraws(this.#loadTime);
    this.#onDrawError = options.onDrawError;
    this.#beforeBind = options.beforeBind;
    this.#core.onWarning =
      options.onWarning ?? ((message) => console.warn(message));
  }

  /** @internal */
  get core(): Core {
    return this.#core;
  }

  #placement(p: Placed, what: string): Placement {
    const P = p as Placement;
    if (!P || P.kind !== 'place' || !this.#core.entries.includes(P)) {
      throw new TempoError('state', `${what}: not a placement of this program`);
    }
    return P;
  }

  /**
   * Targets that draw themselves, then the host's `draw(time)`: every one
   * runs, and each error is kept for the command (§5.7).
   *
   * With `onDrawError`, a pass in which a draw threw is drawn once more, in
   * the same order at the same time. A draw that throws may have painted
   * part of its picture or none, and others may share its output. If every
   * draw of the second pass succeeds, the picture is the one the pass leaves
   * when none throws. That holds for targets whose draw depends only on
   * their values and the time. A target that throws again is left failed.
   */
  #doDraw(time: number, putBack = false): void {
    this.#undrawn = false;
    const playsOn = this.#onDrawError;
    this.#endRepaired();
    const held = this.#left.values().next().value?.error;
    const failed = (error: TempoError, target?: object) => {
      // Deferred, the write that last changed the target is the one live
      // drew it for.
      const by = target && this.#core.writer.deferred?.writeOf(target);
      // A write back in time to before the target started puts it back too.
      const back = by
        ? by.kind === 'restore' ||
          (by.kind === 'back' && !this.#core.started(target, by.time))
        : putBack;
      if (playsOn?.(error, target, back, by?.time ?? time)) return;
      if (this.#drawErrors) this.#drawErrors.push(error);
      else report(error);
    };
    const info: DrawInfo = { time, realTime: false };
    this.#draws++;
    const pass: { target: DrawTarget; turn: boolean; drawn: DrawInfo }[] = [];
    // The errors of the pass, by target: each reported as it is thrown.
    const threw = new Map<object, TempoError>();
    let nested = this.#core.drawTargets(info, (t, e, isError, turn, drawn) => {
      const error = isError ? drawError(e) : undefined;
      if (playsOn) {
        pass.push({ target: t as DrawTarget, turn, drawn });
        this.#drew(t, error, turn, drawn);
      }
      if (!error) return;
      threw.set(t, error);
      failed(error, t);
    });
    // Not after a write run from the pass: that drew later targets at its own
    // time, and what failed here stays failed.
    if (playsOn && threw.size > 0 && !nested) {
      const draws = this.#draws;
      for (const { target, turn, drawn } of pass) {
        let error: TempoError | undefined;
        try {
          target[drawTarget](drawn);
        } catch (e) {
          // As reported, if it threw in the pass too.
          error = threw.get(target) ?? drawError(e);
        }
        this.#drew(target, error, turn, drawn);
        if (error && !threw.has(target)) failed(error, target);
        if (this.#draws === draws) continue;
        // This draw ran a write: the rest isn't drawn over what it drew, so
        // what failed in the pass counts as failed, drawn since or not.
        for (const [t, e] of threw) this.#drew(t, e, false);
        nested = true;
        break;
      }
    }
    // Targets drawn for a `drawFailure` they share with one that failed:
    // their own draws succeed, but painted over what the pass drew before.
    const cause = threw.values().next().value ?? held;
    if (cause) {
      for (const { target, turn } of pass) {
        if (turn || this.#left.has(target)) continue;
        this.#left.set(target, { error: cause, signalled: false });
      }
    }
    this.#cut = nested;
    if (this.#dropped && !nested) this.#forgetTurns();
    // A write run from the pass called it at its own time (item 227).
    if (!this.#draw || nested) return;
    try {
      this.#draw(time);
    } catch (e) {
      failed(drawError(e));
    }
  }

  /**
   * Notes how a draw of `target` ended. Only one in its turn ends its
   * failure: one drawn for its `drawFailure` paints over targets that a
   * graphic whose draws all succeed draws after it. Such a draw clears the
   * `drawFailure` too, so from then on that isn't the author's repair.
   */
  #drew(
    target: object,
    error: TempoError | undefined,
    turn: boolean,
    drawn?: DrawInfo
  ): void {
    const { deferred } = this.#core.writer;
    if (turn && drawn && deferred) {
      this.#turns.delete(target);
      this.#turns.set(
        target,
        deferred.drawnFor(target, error ? undefined : drawn.time)
      );
    }
    const left = this.#left.get(target);
    if (error) {
      const signalled =
        (turn || left?.signalled === true) && signalsFailure(target, false);
      this.#left.set(target, { error, signalled });
    } else if (turn) {
      this.#left.delete(target);
    } else if (left) {
      left.signalled = false;
    }
  }

  /** Ends the failures whose `drawFailure` reported them and no longer does. */
  #endRepaired(): void {
    for (const [target, { signalled }] of this.#left) {
      if (signalled && !signalsFailure(target, true)) this.#left.delete(target);
    }
  }

  /**
   * @internal With `onDrawError`: the error of the first target left failed,
   * or undefined if the picture is the one the program leaves when no draw
   * throws. A target is left failed when its draw threw again as the pass was
   * drawn once more. That ends when it is drawn in its turn, as a change of
   * its values, `drawEachWrite` or a retry asks, and succeeds. It also ends
   * when its `drawFailure`, which reported the failure, reports none: its
   * author's word that it is repaired.
   */
  leftFailed(): TempoError | undefined {
    for (const [target, { error, signalled }] of this.#left) {
      if (!signalled || signalsFailure(target, true)) return error;
      this.#left.delete(target);
    }
    return undefined;
  }

  /**
   * @internal The host stopped at a failed pass. Queue the target left failed
   * whose last turn came first, and every target that had a turn since, in
   * the order of those turns: the program can't tell which of them painted
   * over a failed one. A target left failed that never had a turn goes
   * first, with every target that had one after it. They are queued before
   * what writes not drawn yet changed (a target drawn after each write keeps
   * its own group). A later write may still change them before the next draw.
   */
  retryDraws(): boolean {
    const deferred = this.#core.writer.deferred;
    if (!deferred || this.#cut || !this.leftFailed()) return false;
    const again = new Map<object, DrawnFor | undefined>();
    for (const target of this.#left.keys())
      if (!this.#turns.has(target)) again.set(target, undefined);
    let since = again.size > 0;
    for (const [target, by] of this.#turns) {
      since ||= this.#left.has(target);
      if (since) again.set(target, by);
    }
    deferred.again(again);
    this.#undrawn = true;
    return true;
  }

  /**
   * After entries were dropped, forgets the turns of targets no longer
   * bound: a program that places new ones after each drop stays bounded, and
   * a retry doesn't draw one its author has closed. At the end of a pass, not
   * at the drop, since the pass that puts such a target back is its last
   * turn. Only while none is left failed: until then any of them may have
   * painted over the failed one.
   */
  #forgetTurns(): void {
    if (this.#left.size > 0) return;
    this.#dropped = false;
    for (const target of this.#turns.keys())
      if (!this.#core.draws(target)) this.#turns.delete(target);
  }

  /**
   * Runs a command whose writes may fail to draw (§5.7): the command
   * finishes, then the first draw error is thrown, with `handle` given the
   * command's result to attach (`placed`, `reset`), and the others go to
   * `reportError`. When the command fails for its own reason, that error is
   * thrown and every draw error goes to `reportError`. A command inside
   * another runs as part of it.
   */
  #command<T>(
    run: () => T,
    handle?: (error: TempoError, result: T) => void
  ): T {
    if (this.#drawErrors) return run();
    const errors: TempoError[] = [];
    this.#drawErrors = errors;
    let result: T;
    try {
      result = run();
    } catch (e) {
      this.#drawErrors = null;
      for (const d of errors) report(d);
      throw e;
    }
    this.#drawErrors = null;
    if (errors.length === 0) return result;
    const [first, ...rest] = errors as [TempoError, ...TempoError[]];
    for (const d of rest) report(d);
    handle?.(first, result);
    throw first;
  }

  /**
   * Places an animation at `at` (§5.4.1). Writes the program's state at `at`
   * first, then binds the animation. While it binds, a command on the
   * program (from a function value, a getter, an ease, a value map or a
   * value check) throws a `state` error before it does anything.
   */
  place(anim: Animation, options: { at: number }): Placed {
    this.#core.notBinding('place');
    const at = this.#core.checkAt(options?.at, 'place');
    return this.#command(
      () =>
        this.#core.place(anim, at, (t) => {
          this.#write(t);
          this.#drawPending();
          this.#beforeBind?.();
        }),
      (e, placed) => (e.placed = placed)
    );
  }

  finish(p: Placed, options: { at: number }): void {
    this.#core.notBinding('finish');
    const at = this.#core.checkAt(options?.at, 'finish');
    this.#core.control(this.#placement(p, 'finish'), 'finish', at);
  }

  cancel(p: Placed, options: { at: number }): void {
    this.#core.notBinding('cancel');
    const at = this.#core.checkAt(options?.at, 'cancel');
    this.#core.control(this.#placement(p, 'cancel'), 'cancel', at);
  }

  release(p: Placed, options: { at: number }): void {
    this.#core.notBinding('release');
    const at = this.#core.checkAt(options?.at, 'release');
    this.#core.control(this.#placement(p, 'release'), 'release', at);
  }

  /**
   * @internal When `p` can show nothing more (§5.7, memory), whatever comes
   * after: Infinity while it can (a forward fill, a loop, a frozen value).
   */
  spentAt(p: Placed): number {
    return spentAt(this.#placement(p, 'spentAt'));
  }

  /**
   * @internal The targets `p` writes (its channels'), in the order first
   * bound.
   */
  targetsOf(p: Placed): object[] {
    return [...targetsOf(this.#placement(p, 'targetsOf'))];
  }

  /**
   * @internal The targets `p` has a contribution on at `T`, in the order
   * first bound: its own stack on one of their channels is not empty there,
   * under its control, as the composition at `T` would take it (an item
   * whose `out()` is true is left out, as the composition leaves it out).
   * No value is read, other than the capture an item's `out()` needs,
   * which is read quietly and not kept, and no warning is given (a
   * composition that reaches the item later gives its warnings as before).
   * None before `p` starts, after a reset that came after it, or from its
   * release on; a cancelled placement answers as frozen. Whatever
   * placements above `p` show is not asked.
   */
  presentOn(p: Placed, T: number): object[] {
    const P = this.#placement(p, 'presentOn');
    const core = this.#core;
    if (P.at > T || core.periodAt(T) !== P.period) return [];
    const ev = core.evaluator;
    const out = new Set<object>();
    for (const chan of P.chans) {
      if (out.has(chan.target)) continue;
      const items = ev.placementItems(P, chan, T, true);
      if (items.some((it) => !it.out?.())) out.add(chan.target);
    }
    return [...out];
  }

  /** Appends a reset and writes sample(r), so the host renders onto the rest state. */
  reset(options: { at: number }): ResetHandle {
    this.#core.notBinding('reset');
    const at = this.#core.checkAt(options?.at, 'reset');
    return this.#command(
      () => {
        const closed = this.#core.period.drawers;
        const r = this.#core.reset(at);
        this.#write(at);
        if (this.#core.hasEachWrite) this.#core.writer.deferred?.close(closed);
        return r;
      },
      (e, r) => (e.reset = r)
    );
  }

  /**
   * The host-render transaction at t (§5.6). With `inPage`, its first write
   * counts exactly those targets as in the page, whether they are or not, so
   * it writes to a target out of the page and puts back one in it; the
   * render, the check and the second write are as without it (§5.7, for a
   * rewind to an on-air checkpoint).
   */
  update(
    t: number,
    render?: () => void,
    options?: { inPage?: ReadonlySet<object> }
  ): UpdateResult {
    this.#core.notBinding('update');
    checkTimeArg(t, 'update');
    return this.#command(() => {
      const acted: unknown[] = [];
      const result = this.#core.update(
        t,
        render,
        (time, errors) => this.#write(time, errors),
        acted,
        options?.inPage
      );
      throwFirst(acted);
      return result;
    });
  }

  /** Drops every entry after r (all, when omitted). */
  truncate(r?: ResetHandle): void {
    this.#core.notBinding('truncate');
    this.#core.truncate(r as Reset | undefined);
    this.#dropped = true;
  }

  /**
   * Drops every entry before reset `r`, and the periods before r's, as the
   * live player does at each reset (§5.7): the program is then the one that
   * starts at `r`. Nothing may be written before `r` after it. A mark of one
   * or more entries taken before the drop is refused; the mark of 0 entries
   * is not.
   */
  dropBefore(r: ResetHandle): void {
    this.#core.notBinding('dropBefore');
    this.#core.dropBefore(r as Reset);
    this.#dropped = true;
  }

  /** The entries so far, for `rewind()` (§5.7). */
  mark(): Mark {
    this.#core.notBinding('mark');
    const core = this.#core;
    const entries = core.entries;
    const mark: MarkRecord = {
      entries: entries.length,
      core,
      last: entries[entries.length - 1],
      drops: core.drops,
      lastAt: core.lastAt,
    };
    return mark;
  }

  /**
   * Drops every entry appended after `mark`, newest first, as if they had
   * never been appended (§5.7): a placement leaves its period's lists and
   * quiet index, and the channels and declarations it read first are
   * forgotten with their baselines; its stored captures go and its queued
   * ones are counted stale; a control comes off its placement; a reset takes
   * its period. Then, as `restore()`, every written channel is put back, in
   * the page or not, and every target is woken. A mark that a truncate, an
   * earlier rewind or a `dropBefore` passed is refused (a `state` error).
   * Rewinding to a mark of 0 entries is `restore()` and `truncate()`.
   */
  rewind(mark: Mark): void {
    this.#core.notBinding('rewind');
    this.#command(() => this.#rewind(mark));
  }

  #rewind(mark: Mark): void {
    const core = this.#core;
    const m = mark as MarkRecord | undefined;
    const entries = core.entries;
    if (!m || m.core !== core) {
      throw new TempoError('state', 'rewind: not a mark of this program');
    }
    if (m.entries === 0) {
      this.#restore();
      core.truncate();
      this.#dropped = true;
      return;
    }
    if (
      m.drops !== core.drops ||
      m.entries > entries.length ||
      entries[m.entries - 1] !== m.last
    ) {
      throw new TempoError(
        'state',
        'rewind: a truncate, a rewind or a dropBefore passed this mark'
      );
    }
    core.truncateTo(m.entries, m.lastAt);
    this.#dropped = true;
    // Every written channel put back, in the page or not, and every target
    // woken, as restore() does (§5.7).
    this.#restore();
  }

  /**
   * The targets bound in the current period, in the order first bound, so
   * after a rewind the targets of the entries kept come first, in the same
   * order (§5.7).
   */
  targets(): object[] {
    return this.#core.boundTargets();
  }

  /** Pure (R1). */
  sample(T: number): Sample {
    return this.#core.sample(checkTimeArg(T, 'sample'));
  }

  /**
   * Markers in (t0, t1]; either bound may be ±Infinity, and the result is
   * empty unless t0 < t1; pure (§5.8).
   */
  markersBetween(t0: number, t1: number): MarkerReport[] {
    checkBound(t0, 'markersBetween: t0');
    checkBound(t1, 'markersBetween: t1');
    if (!(t0 < t1)) return [];
    return this.#core.markers(t0, t1);
  }

  /** Writes sample(T) to the targets, diffed. */
  write(T: number): void {
    this.#core.notBinding('write');
    checkTimeArg(T, 'write');
    this.#command(() => this.#write(T));
  }

  #write(T: number, acted?: unknown[]): void {
    // Before the targets: a setter that throws partway leaves them partly
    // at T (item 207). Set again once they are written or a setter threw:
    // a write run from a setter sets its own time, and this write goes on
    // writing after it.
    const kind = T < this.#lastWritten ? 'back' : 'on';
    this.#lastWritten = T;
    this.#core.writer.deferred?.begin(
      kind === 'back' ? (target) => this.#core.started(target, T) : undefined,
      T,
      kind,
      this.#sought
    );
    let failed: unknown[];
    try {
      failed = this.#core.writeTargets(T);
    } finally {
      this.#lastWritten = T;
    }
    try {
      this.#afterWrite(T);
    } finally {
      this.#core.deliverWarnings();
    }
    if (acted) acted.push(...failed);
    else throwFirst(failed);
  }

  #lastWritten = -Infinity;

  /** A write's draws, or with `deferDraws` left for `drawPending()`. */
  #afterWrite(time: number, putBack = false): void {
    if (this.#core.writer.deferred) this.#undrawn = true;
    else this.#doDraw(time, putBack);
  }

  /** With `deferDraws`: a write or a put-back came since the last draw. */
  #undrawn = false;
  /** With `deferDraws`: the time sought, for a draw at the load. */
  #sought = Infinity;

  /**
   * @internal With `deferDraws`, use the time sought for draws before the timeline.
   */
  seekTo(T: number): void {
    this.#sought = T;
  }

  /**
   * @internal Whether a target that draws itself was ever bound: with none,
   * `deferDraws` changes nothing.
   */
  get hasDrawers(): boolean {
    return this.#core.hasDrawers;
  }

  /** @internal Whether one with a `drawEachWrite` was ever bound. */
  get hasEachWrite(): boolean {
    return this.#core.hasEachWrite;
  }

  /** @internal With `deferDraws`: the draws of the writes since the last. */
  drawPending(): void {
    this.#command(() => this.#drawPending());
  }

  #drawPending(): void {
    if (!this.#undrawn) return;
    const last = this.#lastWritten;
    this.#doDraw(last === this.#loadTime ? this.#sought : last);
  }

  /** @internal With `deferDraws`: the number of the last write. */
  get lastWrite(): number {
    return this.#core.writer.deferred?.lastWrite ?? 0;
  }

  /**
   * @internal With `deferDraws`: the targets that draw themselves that
   * writes after `write` changed and the last one did not.
   */
  settledSince(write: number): ReadonlySet<object> {
    return this.#core.writer.deferred?.settledSince(write) ?? new Set();
  }

  /**
   * @internal The last write was at the reset `r`, and did in one what other
   * writes and then `r` did when it was appended: of the targets it changed,
   * draw `first`, those `r` did not change, before the others. One placed
   * again after `r` at the same time stays: that placement changed it last.
   * Nothing when the write shows something else than `r`: `r` was dropped, or
   * a control or another reset came after it at the same time.
   */
  drawFirstAtReset(r: ResetHandle, first: ReadonlySet<object>): void {
    const { entries, writer } = this.#core;
    const i = entries.lastIndexOf(r as Reset);
    if (i < 0 || entries[i]!.at !== this.#lastWritten) return;
    const own = new Set(first);
    for (const e of entries.slice(i + 1)) {
      if (e.at > this.#lastWritten) break;
      if (e.kind !== 'place') return;
      for (const target of targetsOf(e)) own.delete(target);
    }
    writer.deferred?.drawFirst(own);
  }

  /** Puts back every written channel's baseline and forgets what was written. */
  restore(): void {
    this.#core.notBinding('restore');
    this.#command(() => this.#restore());
  }

  #restore(): void {
    this.#core.writer.deferred?.begin(
      undefined,
      this.#lastWritten,
      'restore',
      this.#sought
    );
    const failed = this.#core.writer.restoreAll();
    this.#core.wake(null);
    this.#afterWrite(this.#lastWritten, true);
    throwFirst(failed);
  }

  /** Owned channels whose value is not what the writer last wrote (§5.5 rule 3). */
  check(): Violation[] {
    return this.#core.check(this.#lastWritten);
  }

  /** The next write rewrites every channel of the target. */
  invalidate(target: object): void {
    this.#core.notBinding('invalidate');
    this.#core.invalidate(target);
  }
}

export function createProgram(options: ProgramOptions = {}): Program {
  return new Program(options);
}

/**
 * When a track plays, in one node's time, for idle work's order (§5.12),
 * over the intervals it plays in: `last(c)` is the latest moment at or
 * before `c` at which it is playing (the end of the last interval starting
 * before `c`, cut at `c`), or -Infinity; `first(c)` is the earliest moment
 * at or after `c` at which it is playing (the start of the first interval
 * ending after `c`, from `c` on), or Infinity. Its span is
 * `[first(-Infinity), last(Infinity)]`.
 */
interface Plays {
  last(c: number): number;
  first(c: number): number;
}

/** A track's `Plays` in its placement's time, and its span. */
interface TrackSpan {
  readonly plays: Plays;
  readonly s: number;
  readonly e: number;
}

function trackPlays(s: number, e: number): Plays {
  return {
    last: (c) => (s < c ? Math.min(e, c) : -Infinity),
    first: (c) => (e > c ? Math.max(s, c) : Infinity),
  };
}

const neverPlays: Plays = { last: () => -Infinity, first: () => Infinity };

function shiftPlays(p: Plays, o: number): Plays {
  return { last: (c) => p.last(c - o) + o, first: (c) => p.first(c - o) + o };
}

/** A child's `Plays` in its parent's time, through one node. */
function liftPlays(
  n: BAt | BSpeed | BReverse | BRepeat | BWarp,
  p: Plays
): Plays {
  switch (n.kind) {
    case 'at': {
      // Before a start cut (offset < 0) nothing plays.
      const o = n.offset;
      return {
        last: (c) => {
          const r = p.last(c - o) + o;
          return r > 0 ? r : -Infinity;
        },
        first: (c) => p.first(Math.max(c, 0) - o) + o,
      };
    }
    case 'speed':
      return {
        last: (c) => p.last(c * n.f) / n.f,
        first: (c) => p.first(c * n.f) / n.f,
      };
    case 'reverse':
      return {
        last: (c) => n.d - p.first(n.d - c),
        first: (c) => n.d - p.last(n.d - c),
      };
    case 'warp':
      return warpPlays(n, p);
    case 'repeat':
      return repeatPlays(n, p);
  }
}

/**
 * A child's `Plays` through a repeat (§5.4.2). Copy i starts at
 * `i · (d + gap)` and plays backward under `yoyo` when i is odd; the last
 * copy is cut at `(k − ⌈k⌉ + 1) · d` of its own playback, so an interval
 * starting at or after the cut is not played and one across it stops
 * there. A query looks in the copy its moment falls in, then in the copy
 * next to it: every copy but the last is whole, and a whole copy plays the
 * child's intervals (mirrored when backward), so if it has none, none has.
 *
 * Looking in the next copy queries the child again, so through nested
 * repeats the queries would double per level. A child that never plays is
 * `neverPlays` here, and each repeat keeps its answers (`remembered`): the
 * second query per copy asks the child again at a moment it has already
 * answered for. The early `neverPlays` keeps Astra's case (a track that
 * never plays under twenty two-copy repeats) flat; the kept answers are a
 * guard with no known case of their own, so the timing test fails only
 * with both removed.
 */
function repeatPlays(n: BRepeat, p: Plays): Plays {
  const d = n.child.d;
  if (!(n.k > 0) || !(d > 0) || !Number.isFinite(d)) return p;
  if (p.first(-Infinity) === Infinity) return neverPlays;
  const period = d + n.gap;
  const lastCopy = n.k === Infinity ? Infinity : Math.ceil(n.k) - 1;
  // A loop has no last copy, so no cut.
  const cut = lastCopy === Infinity ? d : (n.k - lastCopy) * d;
  const back = (i: number) => n.yoyo && i % 2 === 1;
  const end = (i: number) => (i === lastCopy ? cut : d);
  // In copy i's own playback time.
  const copyLast = (i: number, u: number): number => {
    const v = Math.min(u, end(i));
    return back(i) ? d - p.first(d - v) : p.last(v);
  };
  const copyFirst = (i: number, u: number): number => {
    const L = end(i);
    if (u >= L) return Infinity;
    const r = back(i) ? d - p.last(d - u) : p.first(u);
    return r < L ? r : Infinity;
  };
  return remembered({
    last: (c) => {
      // The child plays (checked above), so a loop plays to the end.
      if (c === Infinity && lastCopy === Infinity) return Infinity;
      const i = Math.min(Math.max(Math.floor(c / period), 0), lastCopy);
      const r = copyLast(i, c - i * period);
      if (r > -Infinity) return i * period + r;
      if (i === 0) return -Infinity;
      const q = copyLast(i - 1, Infinity);
      return q > -Infinity ? (i - 1) * period + q : -Infinity;
    },
    first: (c) => {
      if (c === Infinity) return Infinity;
      const i = Math.max(Math.floor(c / period), 0);
      if (i > lastCopy) return Infinity;
      const r = copyFirst(i, c - i * period);
      if (r < Infinity) return i * period + r;
      if (i + 1 > lastCopy) return Infinity;
      const q = copyFirst(i + 1, -Infinity);
      return q < Infinity ? (i + 1) * period + q : Infinity;
    },
  });
}

/**
 * A child's `Plays` through a warp (§5.2): the warp maps outer time onto
 * the child's through a non-decreasing ease, so a moment the child plays at
 * or after the mapped `c` is reached first at its earliest outer time
 * (`warpInverse`), as markers in a warp are (§5.8). So a start cut over a
 * warp leaves out what the ease has passed by the cut. Under a plateau at a
 * track's start this is when the plateau begins, so it may be ordered
 * early by up to the plateau's length, and a track inside a jump of the ease (a `linear()` with a
 * repeated stop, or an author's own warpable function) is taken to play at
 * the jump: both cost idle work's order or a pairing, never values.
 */
function warpPlays(n: BWarp, p: Plays): Plays {
  if (p.first(-Infinity) === Infinity) return neverPlays;
  const dc = n.child.d;
  const fwd = (t: number) => warpForward(t, n.D, n.ease, dc);
  const inv = (u: number) => warpInverse(u, n.D, n.ease, dc);
  return {
    last: (c) => {
      const u = fwd(c);
      const r = p.last(u);
      if (r === -Infinity) return -Infinity;
      return r >= u ? c : Math.min(inv(r), c);
    },
    first: (c) => {
      const u = fwd(c);
      const r = p.first(u);
      if (r === Infinity) return Infinity;
      return r <= u ? c : Math.max(inv(r), c);
    },
  };
}

/**
 * Answers a `remembered` keeps for each of `last` and `first`, past which it
 * starts again: idle work asks at a new moment each period, and the kept
 * answers are needed only within one walk.
 */
const REMEMBERED_MAX = 1024;

/** `p` with each answer kept by its moment, for a span walk's queries. */
function remembered(p: Plays): Plays {
  const lasts = new Map<number, number>();
  const firsts = new Map<number, number>();
  return {
    last: (c) => {
      let r = lasts.get(c);
      if (r === undefined) {
        if (lasts.size >= REMEMBERED_MAX) lasts.clear();
        lasts.set(c, (r = p.last(c)));
      }
      return r;
    },
    first: (c) => {
      let r = firsts.get(c);
      if (r === undefined) {
        if (firsts.size >= REMEMBERED_MAX) firsts.clear();
        firsts.set(c, (r = p.first(c)));
      }
      return r;
    },
  };
}

/**
 * The hint for a captured keyword a part's start does not tween from, or
 * null: `captured` gives it a stand-in (§4.3). Only on a captured start
 * that is not relative, where `captured` is allowed: on a `fromTo()`, which
 * refuses it, the hint is to write the property in a `to()`.
 */
function keywordHint(part: BPart, C: Value | undefined): string | null {
  if (part.start.k !== 'c' || C === undefined) return null;
  if (part.spec.keyframe || part.spec.chained) return null;
  const key = keywordKey(part.chan.kind, C);
  if (key === null) return null;
  const shown = /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
  const given = `captured: { ${shown}: … }`;
  return part.spec.fromTo
    ? `write it in a to() with ${given}`
    : `give ${given} to say what to start from`;
}
