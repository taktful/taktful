import {
  createPlanner,
  planSchedule,
  refuseRecovery,
  type DataChange,
  type Plan,
  type PlanOptions,
  type Planner,
  type SegmentLengths,
  type UpdateMode,
} from './plan.ts';
import {
  isErrorOf,
  refusedAction,
  thrownMessage,
  UnsupportedError,
  type ScheduledAction,
} from './protocol.ts';

/** The frame state a non-real-time check or hook runs in. */
export interface FrameState<T> {
  data: T;
  onAir: boolean;
  step: number | undefined;
}

/** A segment's animation measured: as PlanOptions' `duration`. */
export type Measure<T> = PlanOptions<T>['duration'];

/** A segment finished early by a newer action: as PlanOptions' `superseded`. */
export type Superseded<T> = NonNullable<PlanOptions<T>['superseded']>;

/**
 * The planner about to ask the graphic at a time: as PlanOptions' `reach`.
 * With `reachChanges` (PlanningPass), also right after an update changed the
 * data off air, when nothing is asked: as PlanOptions' `changed`. An
 * animator that renders there throws the UnsupportedError of a render() that
 * refuses: the schedule records the refusal and plans again, before any
 * other hook runs on the half-changed page.
 */
export type Reach<T> = NonNullable<PlanOptions<T>['reach']>;

/** Thrown out of a planning pass that `reach` found a refusal in. */
const restart = Symbol('restart the planning pass');
/** Thrown out of a planning pass at a step that failed (issue 1, item 161). */
const stopped = Symbol('stop the planning pass');

/**
 * `error`, a refusal at `at` that planning again can't leave out, with why
 * the export goes no further in its message.
 */
const planningStopped = (at: number, error: UnsupportedError) => {
  const { statusCode, statusMessage, result } = refusedAction(error);
  const told = new UnsupportedError(
    `${statusMessage} (planning stopped at ${at} ms: render() refused data the plan can't leave out; base its refusals only on the data and what prepare() made)`,
    statusCode,
    result
  );
  told.cause = error;
  return told;
};

/**
 * One planning pass for `Schedule.measuredPlan()`: it starts from `initial`
 * (the load data) at rest and calls `plan(measure)`, with `superseded` when
 * the animator plans as the live queue plays (Animator `supersedes`), and
 * `reach` when it brings the page to the time the planner asks the graphic
 * at. With `reachChanges` (false by default), `reach` is also called right
 * after each update that changed the data off air, for an animator that
 * renders there as live does: a later update can replace the data before the
 * planner asks anything. `ask` goes around each call of `hold()`,
 * `stepCount()` and `update()` the planner makes in this pass; it calls `run`
 * once, at once, and returns what it returns.
 */
export type PlanningPass<T> = (
  initial: T,
  plan: (
    measure: Measure<T>,
    superseded?: Superseded<T>,
    reach?: Reach<T>,
    reachChanges?: boolean,
    ask?: <A>(run: () => A) => A
  ) => Plan<T>
) => Plan<T>;

/**
 * Keep the decoded copies with the result, even when the hook returns
 * undefined. Carrying, restoring or dropping a result does the same to
 * its images, including on a rollback of a planning pass.
 */
export interface Prepared {
  value: unknown;
  images: HTMLImageElement[];
}

/** What a Schedule needs of the graphic it plans for. */
export interface ScheduleHost<T> {
  readonly stepCount: number;
  /** The data a schedule starts from: the load data. */
  initial(): T;
  merge(data: T, patch: unknown): { data: T; problems: string[] };
  /** `hold()`; throws an UnsupportedError to refuse the play. */
  hold(data: T): number;
  /**
   * For `stepCount: -1`: the step count for `data` at a play, in the state
   * the plan has then (Infinity: no end); throws an UnsupportedError to
   * refuse the play.
   */
  stepCountFor(
    data: T,
    state: { onAir: boolean; step: number | undefined }
  ): number;
  /**
   * How an update on air shows, in the state the plan has then; throws an
   * UnsupportedError to refuse the update.
   */
  updateMode(
    prev: T,
    next: T,
    state: { onAir: boolean; step: number | undefined }
  ): UpdateMode;
  /**
   * `prepare()`, off air; throws an UnsupportedError to refuse. Several
   * may run at once (`Schedule.set()`). Once `signal` aborts (another of
   * them failed), it throws and is not waited for.
   */
  prepare(data: T, signal?: AbortSignal): Promise<Prepared>;
  /** `render()` in `state`; throws an UnsupportedError to refuse. */
  render(data: T, prepared: unknown, state: FrameState<T>): void;
  /** A custom action's payload checked, or an UnsupportedError. */
  checkedPayload(id: string, payload: unknown): unknown;
  /** The frame last sought, drawn again; nothing before the first seek. */
  redraw(): Promise<void>;
  /** Measure possible cancellations and repeated failures before set returns. */
  checkUpdates?(repeats: ReadonlyMap<number, string>): Promise<void>;
  /** Plan as the live queue plays (PlanOptions' `supersede`). */
  supersedes(): boolean;
  /** A chained graphic can wait for finite animations unless skipping. */
  waits?(): boolean;
  /** A graphic with its own seek never runs the animator's planning walk. */
  hasOwnSeek?(): boolean;
  /**
   * Live asks `update()` at an update's time, before it cuts anything
   * short (PlanOptions' `asksUpdateFirst`).
   */
  asksUpdateFirst(): boolean;
  /** The error is the animator's own (PlanOptions' `ownsError`). */
  ownsError(error: unknown): boolean;
  /** The hooks have `prepare` (PlanOptions' `prepares`). */
  prepares(): boolean;
}

/**
 * What a schedule knows of one data value: what `prepare` made for it, or
 * which hook refused it and why; and whether render() was checked in the
 * state the plan first shows it in (or a prepare refusal decided it).
 */
interface Known {
  prepared?: Prepared;
  refusal?: {
    by: 'prepare' | 'render';
    message: string;
    error: UnsupportedError;
  };
  checked: boolean;
}

// A render without what prepare made may refuse where the prepared
// render succeeds, or the other way round. Keep it in the same journal,
// under a key no JSON value can have.
const renderKey = (data: unknown, cancelled?: boolean) =>
  (cancelled ? 'unprepared:' : '') + JSON.stringify(data);

interface ScheduledUpdate {
  index: number;
  timestamp: number;
  patch: unknown;
  mayMerge: boolean;
  maySkip: boolean;
  canDrain: boolean;
  skipsBefore: number;
}

/** A step of a measured plan that failed as live fails its action. */
interface Failed {
  at: number;
  error: unknown;
}

/**
 * The data a plan shows, each with the state it shows it in, in the plan's
 * order, of the segments from `segments` on and the data changes from
 * `changes` on: the states a stretch of planning added (planning in
 * stretches, §7), with the load data's first when `load`; only those
 * before `before` (a step that failed there, issue 1, item 151).
 */
export const statesFrom = <T>(
  plan: Plan<T>,
  segments: number,
  changes: number,
  load: boolean,
  before = Infinity
): FrameState<T>[] =>
  timedStatesFrom(plan, segments, changes, load, before).map(
    ({ state }) => state
  );

/** As statesFrom(), each with its time (the load data's -Infinity). */
const timedStatesFrom = <T>(
  plan: Plan<T>,
  segments: number,
  changes: number,
  load: boolean,
  before = Infinity
): { at: number; state: FrameState<T> }[] => {
  const timed = [
    ...plan.segments.slice(segments).map((s) => ({
      at: s.start,
      seq: s.seq,
      state: { data: s.data, onAir: s.onAirBefore, step: s.stepBefore },
    })),
    ...plan.dataChanges.slice(changes).map((c) => ({
      at: c.at,
      seq: c.seq,
      state: { data: c.next, onAir: c.onAir, step: c.step },
    })),
  ];
  timed.sort((a, b) => a.at - b.at || a.seq - b.seq);
  const states = timed
    .filter(({ at }) => at < before)
    .map(({ at, state }) => ({ at, state }));
  if (load) {
    states.unshift({
      at: -Infinity,
      state: { data: plan.dataAt(-Infinity), onAir: false, step: undefined },
    });
  }
  return states;
};

/**
 * A data value the schedule's check found refused (its `prepare` or its
 * render threw an UnsupportedError), and by which hook.
 */
export interface Refused {
  /** The data value as `JSON.stringify()` writes it. */
  key: string;
  by: 'prepare' | 'render';
}

/**
 * What a planning walk in stretches needs of the schedule (tempo's
 * adapter): a resumable planner, the schedule's knowledge of data values, a
 * journal of it for a walk whose findings are tentative, the note of a read
 * of the plan, and the data values whose render set a `rest()` or `reset()`
 * key, or `checkpoints: false`.
 */
export interface StretchPlanning<T> {
  /** A planner from the load, asking the graphic through these. */
  planner(
    duration: Measure<T>,
    superseded?: Superseded<T>,
    reach?: Reach<T>,
    prepareUpdate?: (data: T, index: number, drained: boolean) => boolean
  ): Planner<T>;
  /** First walk only: prepare failures set() left for the plan to decide. */
  takeFailures(): Map<string, unknown>;
  /** The schedule knows the data value: prepared, or refused. */
  known(data: T): boolean;
  /** Prepared (or found refused by `prepare`), once per schedule. */
  prepare(data: T): Promise<void>;
  /**
   * A render refusal of `data` (an UnsupportedError) at `at`, kept by its
   * value. When the plan knew it already and shows the data all the same (the
   * load data, say), planning again would find the same, for ever: it throws
   * the refusal instead, saying that planning stopped there. No known
   * schedule gets that far: it guards against a planner that does.
   */
  refuseRender(data: T, error: unknown, at: number, cancelled?: boolean): void;
  /** The old data refused on recovery: answer it for this update alone. */
  refuseRecovery(change: DataChange<T>, error: unknown): void;
  /**
   * `#prepareFor`: each state's data prepared and its render checked where
   * it is first shown; the values found refused, in order. A prepare or
   * render that throws what is not an UnsupportedError, which `stopsAt`
   * takes, ends the checks: that data is left as it was (what prepare()
   * made kept, unchecked), and the error is not thrown.
   */
  check(
    states: readonly FrameState<T>[],
    stopsAt?: (
      index: number,
      error: unknown,
      by: 'prepare' | 'render'
    ) => boolean
  ): Promise<Refused[]>;
  /**
   * The planning walk rendered `data` and it did not refuse: its check is done
   * (on-air checkpoints). A render's refusal, its keys and its reads depend
   * only on its data (§7), so the walk's own render answers what
   * `#prepareFor`'s would. Journaled, as a check is.
   */
  rendered(data: T): void;
  /**
   * The data value, as JSON, whose prepare or render check threw out of
   * the last `check()`; undefined when it returned.
   */
  readonly checking: string | undefined;
  /** The journal of the knowledge (see Schedule.journal). */
  readonly journal: Journal;
  /** A call to `graphic.planned()` or `stateAt()` was seen in a seek. */
  readonly read: boolean;
  /** Notes such a call; true when it is the first. */
  noteRead(): boolean;
  /** The data values whose render was seen to set a key, as JSON. */
  readonly keys: ReadonlySet<string>;
  noteKey(key: string): void;
}

/**
 * A journal of the schedule's knowledge, for a walk whose findings are
 * tentative until its stretch settles (§7): each entry as it was before the
 * stretch first changed it, the read note and the key values added.
 */
export interface Journal {
  readonly isOpen: boolean;
  open(): void;
  /** Everything back as it was when it opened; `planned()` plans again. */
  rollback(): void;
  /**
   * Back, except what `prepare()` gave or refused, the read note and the
   * key values: a resumed walk that met data not prepared.
   */
  rollbackKeepingPrepared(): void;
  /** What the stretch found is settled. */
  drop(): void;
}

const actionTypes = new Set<string>([
  'playAction',
  'stopAction',
  'updateAction',
  'customAction',
]);

/**
 * Non-real time: the schedule last set, the data it shows prepared and
 * checked ahead of drawing it, and plans of it. The controller owns one;
 * an animator reaches it through AnimatorHost.
 */
export class Schedule<T> {
  readonly #host: ScheduleHost<T>;
  #entries: readonly ScheduledAction[] = [];
  #version = 0;
  /** By data, like #known, but never carried into another schedule. */
  #deferred = new Map<string, unknown>();
  /** What this schedule knows of each data value, by its JSON. */
  readonly #known = new Map<string, Known>();
  /**
   * Kept beside #known, journaled, cleared and restored with it (§7,
   * planning in stretches): a call to `graphic.planned()` or `stateAt()`
   * was seen during a non-real-time seek, and the data values whose render
   * was seen to set a `rest()` or `reset()` key, or `checkpoints: false`.
   */
  #read = false;
  readonly #keys = new Set<string>();
  /** See StretchPlanning.checking. */
  #checking: string | undefined;
  #journal:
    | { known: Map<string, Known | undefined>; read: boolean; keys: string[] }
    | undefined;
  #cached:
    | {
        version: number;
        lengths: SegmentLengths;
        key: string | undefined;
        plan: Plan<T>;
      }
    | undefined;
  /** See measuredPlan(): the last measured plan, of the pass that measured it. */
  #measured:
    | {
        version: number;
        pass: PlanningPass<T>;
        plan: Plan<T>;
        failed: Failed | undefined;
      }
    | undefined;

  constructor(host: ScheduleHost<T>) {
    this.#host = host;
  }

  /** The schedule last set, sorted by time (a new array for each). */
  get entries(): readonly ScheduledAction[] {
    return this.#entries;
  }

  /**
   * Counts the schedules set: one more at each `set()`, whether it succeeds
   * or fails, so what was planned of the schedule can be keyed on it.
   */
  get version(): number {
    return this.#version;
  }

  /**
   * What `prepare` made for the load data, so the first frame needs none.
   * A load starts the knowledge over.
   */
  loaded(data: T, prepared: Prepared): void {
    this.clear();
    this.#known.set(JSON.stringify(data), { prepared, checked: false });
  }

  /** Before an entry of #known first changes while a journal is open. */
  #touch(key: string): void {
    const journal = this.#journal;
    if (!journal || journal.known.has(key)) return;
    const known = this.#known.get(key);
    // A copy: #prepareFor sets `checked` in place.
    journal.known.set(key, known && { ...known });
  }

  /** See StretchPlanning: made once, as `planned()` reads it in a seek. */
  get planning(): StretchPlanning<T> {
    return (this.#planning ??= this.#stretchPlanning());
  }
  #planning: StretchPlanning<T> | undefined;
  /** Only while checking the refusal lines of a new schedule. */
  #drainedUpdates?: Set<number>;

  #stretchPlanning(): StretchPlanning<T> {
    const schedule = this;
    const journal: Journal = {
      get isOpen() {
        return schedule.#journal !== undefined;
      },
      open: () => {
        this.#journal = { known: new Map(), read: this.#read, keys: [] };
      },
      rollback: () => {
        const journal = this.#journal;
        this.#journal = undefined;
        if (!journal) return;
        for (const [key, known] of journal.known) {
          if (known) this.#known.set(key, known);
          else this.#known.delete(key);
        }
        this.#read = journal.read;
        for (const key of journal.keys) this.#keys.delete(key);
        this.#cached = undefined;
      },
      rollbackKeepingPrepared: () => {
        const journal = this.#journal;
        this.#journal = undefined;
        if (!journal) return;
        for (const [key, known] of journal.known) {
          const now = this.#known.get(key);
          if (known) this.#known.set(key, known);
          else if (now?.refusal?.by === 'prepare') continue;
          else if (now && 'prepared' in now) {
            this.#known.set(key, { prepared: now.prepared, checked: false });
          } else this.#known.delete(key);
        }
        this.#cached = undefined;
      },
      drop: () => {
        this.#journal = undefined;
      },
    };
    return {
      planner: (duration, superseded, reach, prepareUpdate) => {
        // A restart replaces the previous walk's decisions.
        this.#drainedUpdates?.clear();
        return createPlanner({
          ...this.#options(duration, superseded, reach),
          prepareUpdate,
          drainedUpdates: this.#drainedUpdates,
        });
      },
      takeFailures: () => {
        const failures = this.#deferred;
        this.#deferred = new Map();
        return failures;
      },
      known: (data) => this.#known.has(JSON.stringify(data)),
      prepare: async (data) => {
        try {
          await this.#prepareOne(data);
        } catch (error) {
          this.#refuse(JSON.stringify(data), 'prepare', error);
        }
      },
      refuseRecovery,
      refuseRender: (data, error, at, cancelled) => {
        const key = renderKey(data, cancelled);
        if (
          isErrorOf(error, UnsupportedError) &&
          this.#known.get(key)?.refusal?.by === 'render'
        ) {
          throw planningStopped(at, error);
        }
        this.#refuse(key, 'render', error);
      },
      check: (states, stopsAt) => this.#prepareFor(states, stopsAt),
      rendered: (data) => {
        const key = JSON.stringify(data);
        const known = this.#known.get(key);
        if (!known || known.refusal || known.checked) return;
        this.#touch(key);
        known.checked = true;
      },
      get checking() {
        return schedule.#checking;
      },
      journal,
      get read() {
        return schedule.#read;
      },
      noteRead: () => {
        if (this.#read) return false;
        this.#read = true;
        return true;
      },
      get keys() {
        return schedule.#keys;
      },
      noteKey: (key) => {
        if (this.#keys.has(key)) return;
        this.#keys.add(key);
        this.#journal?.keys.push(key);
      },
    };
  }

  /** What `prepare` made for `data`, if anything. */
  prepared(data: T): Prepared | undefined {
    return this.#known.get(JSON.stringify(data))?.prepared;
  }

  /**
   * How the schedule plays out; see planSchedule(). With `reachChanges`,
   * `reach` is `changed` too. That is not in #options(), which a planner of
   * the animator's own (`StretchPlanning.planner`) also gets: tempo renders
   * the data changes off air in its own walk.
   */
  #plan(
    duration: Measure<T>,
    superseded?: Superseded<T>,
    reach?: Reach<T>,
    reachChanges = false,
    ask?: <A>(run: () => A) => A
  ): Plan<T> {
    return planSchedule({
      ...this.#options(duration, superseded, reach, ask),
      changed: reachChanges ? reach : undefined,
    });
  }

  #options(
    duration: Measure<T>,
    superseded?: Superseded<T>,
    reach?: Reach<T>,
    ask: <A>(run: () => A) => A = (run) => run()
  ): PlanOptions<T> & { waits?: boolean } {
    const host = this.#host;
    /** The error behind the last refusal answered (PlanOptions.refusal). */
    let refusal: unknown;
    /** `run()`, or null when it refuses (an UnsupportedError, noted). */
    const unlessRefused = <A>(run: () => A): A | null => {
      try {
        return ask(run);
      } catch (error) {
        if (!isErrorOf(error, UnsupportedError)) throw error;
        refusal = error;
        return null;
      }
    };
    return {
      entries: this.#entries,
      initial: host.initial(),
      stepCount: host.stepCount,
      merge: (data, patch) => host.merge(data, patch).data,
      hold: (data) => unlessRefused(() => host.hold(data)),
      stepCountFor: (data, state) =>
        unlessRefused(() => host.stepCountFor(data, state)),
      update: (prev, next, state) =>
        unlessRefused(() => host.updateMode(prev, next, state)),
      refused: (data, cancelled) => {
        const known = this.#known.get(renderKey(data, cancelled))?.refusal;
        if (known) refusal = known.error;
        return known?.by;
      },
      refusal: () => refusal,
      duration,
      supersede: host.supersedes(),
      waits: host.waits?.(),
      asksUpdateFirst: host.asksUpdateFirst(),
      ownsError: (error) => host.ownsError(error),
      prepares: host.prepares(),
      superseded,
      reach,
    };
  }

  /**
   * The schedule planned with animation lengths per kind of segment,
   * cached while the schedule and the lengths stay the same.
   */
  planned(lengths: SegmentLengths): Plan<T> {
    const hasFunctions = Object.values(lengths).some(
      (length) => typeof length === 'function'
    );
    // Lengths with functions are the same only as the same object; plain
    // numbers by what they say (one object may be changed and passed again).
    const key = hasFunctions ? undefined : JSON.stringify(lengths);
    const cached = this.#cached;
    const same =
      cached?.version === this.#version &&
      (key === undefined ? cached.lengths === lengths : cached.key === key);
    if (!same) {
      this.#cached = {
        version: this.#version,
        lengths,
        key,
        plan: this.#plan((segment) => {
          const length = lengths[segment.kind];
          // No length for a kind: no animation.
          return typeof length === 'function' ? length(segment) : length;
        }),
      };
    }
    return this.#cached!.plan;
  }

  /**
   * The plan with each segment's length measured by `pass`, as replay
   * would play it. The data each segment shows is prepared and checked
   * before it is measured, and the schedule is passed again until a pass
   * shows no data that is new.
   *
   * A step that fails as live fails its action (a hook, a render, `hold()`
   * or `update()` throwing an error that is not an UnsupportedError nor
   * the animator's own) ends the plan there (issue 1, item 161): the plan
   * covers the time before it, and a seek at `ms` before it gets that plan.
   * A seek at or after it throws the error, as live fails the action, and
   * the plan is dropped, so the next call measures again from the load.
   * Without `ms`, any such failure throws.
   *
   * Cached while the schedule and the pass stay the same: `pass` runs again
   * only after `set()` (whether it succeeds or fails), `loaded()` or
   * `clear()`, and a pass that throws stores nothing. Each measuring makes
   * a new plan object, so a caller tells a new plan by its identity.
   */
  async measuredPlan(pass: PlanningPass<T>, ms = Infinity): Promise<Plan<T>> {
    let cached = this.#measured;
    if (cached?.version !== this.#version || cached.pass !== pass) {
      // The version measured: a set() meanwhile leaves this plan stale.
      const version = this.#version;
      const { plan, failed } = await this.#measure(pass);
      cached = this.#measured = { version, pass, plan, failed };
    }
    if (cached.failed && ms >= cached.failed.at) {
      // As a pass that throws: nothing kept.
      if (this.#measured === cached) this.#measured = undefined;
      throw cached.failed.error;
    }
    return cached.plan;
  }

  async #measure(
    pass: PlanningPass<T>
  ): Promise<{ plan: Plan<T>; failed: Failed | undefined }> {
    // The data the plan shows is prepared before it is rendered to measure
    // its animations: each update's when the schedule was set, and data no
    // entry gives directly (updates merged, or after a refused one) when a
    // pass first reaches it.
    const initial = this.#host.initial();
    // Not the pass's own throws, nor the animator's (tempo's stage watch).
    const fails = (error: unknown) =>
      error !== restart && error !== stopped && !this.#host.ownsError(error);
    /**
     * Data whose `prepare()` failed as live fails the action that shows it
     * (an error that is not an UnsupportedError), by its JSON, with the
     * error (issue 1, item 173): not known, so it is not refused, and the
     * next pass ends where it first shows it. Data the plan never shows
     * fails nothing. Kept for this measuring only, so the next one tries
     * the prepare again.
     */
    const failing = new Map<string, unknown>();
    // Until a pass marks no new refusal, the only thing that changes a
    // plan. It ends: every round makes at least one more data value known
    // (prepared), refused or failing, of finitely many (a pass that finds
    // only a refusal it knew, at `reach`, fails there instead).
    // Each data value found refused at `reach` costs a pass of its own, which
    // renders the updates off air before it again, so the renders grow with
    // refused values times updates (400 updates, half of them refused: about
    // 41,000). Accepted: only the first seek after a change pays it, and
    // going on past a refusal would measure on a half-changed page.
    for (;;) {
      // Data not prepared yet is noted, and from the first of it on nothing
      // is measured (so nothing renders unprepared); the pass plans on, so
      // it is found in one pass, not one per pass. (Not all of it: a
      // refusal from a hook that only measuring calls, an update's out(),
      // shows only when that segment is measured, so each such refusal
      // costs one more pass.) Data prepared but
      // not checked yet is rendered by the pass itself (a render() that
      // refuses refuses its segment there), and checked after it.
      const unprepared: FrameState<T>[] = [];
      /**
       * A step that failed as live fails its action (issue 1, item 161):
       * when, why, and the plan up to it. The planner makes its segments
       * and data changes in time order, and the failing segment is never
       * placed, so the plan then holds what comes before the failure (and
       * at most an update's own data change at its time, which no seek
       * before it shows).
       */
      let failed: (Failed & { plan: Plan<T> }) | undefined;
      /**
       * After `reach` brought the page to `at`: the planner asks `hold()`,
       * `stepCountFor()` or `update()` there next, whose throw fails there.
       * (At an update off air, `reachChanges`, it asks nothing.) Only for
       * what the planner throws: the pass still undoes what it built once
       * the plan ends, and a failure there leaves a page no seek may draw,
       * so it fails the measuring.
       */
      let asking: { at: number; plan: Plan<T> } | undefined;
      /**
       * A step at `at` that shows `data`, or whose update prepares it
       * alongside its first half, as live does (`next`): when one of them
       * is failing, the pass ends there, as at a step that fails; otherwise
       * data not known yet is noted. True when nothing is to be measured
       * from here on (data not prepared yet, here or before).
       */
      const unknown = (
        at: number,
        state: FrameState<T>,
        plan: Plan<T>,
        next?: T
      ): boolean => {
        const key = JSON.stringify(state.data);
        const fail = [key, ...(next ? [JSON.stringify(next)] : [])].find(
          (key) => failing.has(key)
        );
        if (fail !== undefined) {
          if (unprepared.length > 0) return true;
          failed = { at, error: failing.get(fail), plan };
          throw stopped;
        }
        if (!this.#known.has(key)) unprepared.push(state);
        return unprepared.length > 0;
      };
      let plan: Plan<T>;
      try {
        plan = pass(initial, (measure, superseded, reach, changes, ask) => {
          try {
            return this.#plan(
              (segment, plan) => {
                asking = undefined;
                const state = {
                  data: segment.data,
                  onAir: segment.onAirBefore,
                  step: segment.stepBefore,
                };
                if (unknown(segment.start, state, plan, segment.update?.next)) {
                  return 0;
                }
                try {
                  return measure(segment, plan);
                } catch (error) {
                  if (!fails(error)) throw error;
                  failed = { at: segment.start, error, plan };
                  throw stopped;
                }
              },
              superseded,
              // As measure: data not prepared yet is noted, and the page is not
              // brought there (nothing renders unprepared). A render() that
              // refuses there is recorded, and the pass ends at once: the
              // planner would ask hold() or update() next, on a page the
              // refusal left half changed. An update off air is reached at its
              // own time, so the refusal is recorded for its data, not for a
              // later update's.
              reach &&
                ((at, data, state, plan) => {
                  asking = undefined;
                  const key = JSON.stringify(data);
                  if (unknown(at, { data, ...state }, plan)) return;
                  try {
                    reach(at, data, state, plan);
                  } catch (error) {
                    if (isErrorOf(error, UnsupportedError)) {
                      if (this.#known.get(key)?.refusal?.by !== 'render') {
                        this.#refuse(key, 'render', error);
                        throw restart;
                      }
                      // Refused before, and the plan still shows it (the load
                      // data, say): planning again would find the same.
                      failed = { at, error: planningStopped(at, error), plan };
                      throw stopped;
                    }
                    if (!fails(error)) throw error;
                    failed = { at, error, plan };
                    throw stopped;
                  }
                  asking = { at, plan };
                }),
              changes,
              ask
            );
          } catch (error) {
            if (!asking || !fails(error)) throw error;
            failed = { ...asking, error };
            throw stopped;
          }
        });
      } catch (error) {
        if (error === restart) continue;
        if (error !== stopped) throw error;
        plan = failed!.plan;
      }
      if (unprepared.length > 0) {
        // The first in its state, as the plan has it up to there; the rest
        // prepared only, their states a plan's that measured nothing. A
        // prepare that fails (not refuses) marks its data failing; a render
        // that fails leaves it prepared, unchecked, for the next pass to
        // render where it shows it, and fail there.
        const [first, ...rest] = unprepared;
        await this.#prepareFor([first!], (_index, error, by) => {
          if (!fails(error)) return false;
          if (by === 'prepare') failing.set(JSON.stringify(first!.data), error);
          return true;
        });
        // (Their data may be data the real plan never shows: prepared all
        // the same, which costs a prepare.)
        for (const { data } of rest) {
          const key = JSON.stringify(data);
          // Known by now (listed twice, or decided by the first): kept as
          // it is, a render refusal not rewritten as a prepare one.
          if (this.#known.has(key) || failing.has(key)) continue;
          try {
            await this.#prepareOne(data);
          } catch (error) {
            if (isErrorOf(error, UnsupportedError) || !fails(error)) {
              this.#refuse(key, 'prepare', error);
            } else failing.set(key, error);
          }
        }
        continue;
      }
      // Not the states at or after a step that failed: no seek draws them.
      // A prepare or render check that fails as live fails the action that
      // shows its data (throwing, not refusing) ends the plan there too,
      // unless it is the load data's; so does data found failing before.
      let timed = timedStatesFrom(plan, 0, 0, true, failed?.at ?? Infinity);
      let checkFailed: Failed | undefined;
      const first = timed.findIndex(({ state }) =>
        failing.has(JSON.stringify(state.data))
      );
      if (first >= 0) {
        const { at, state } = timed[first]!;
        checkFailed = { at, error: failing.get(JSON.stringify(state.data)) };
        timed = timed.slice(0, first);
      }
      const refused = await this.#prepareFor(
        timed.map(({ state }) => state),
        (index, error) => {
          const { at } = timed[index]!;
          if (at === -Infinity || !fails(error)) return false;
          checkFailed = { at, error };
          return true;
        }
      );
      if (refused.length > 0) continue;
      const failure = checkFailed ?? failed;
      return {
        plan,
        failed: failure && { at: failure.at, error: failure.error },
      };
    }
  }

  /**
   * Set the schedule. A custom action is checked as `customAction()` would
   * check it, and left out when refused; returns why. The data it shows is
   * prepared now, and the frame last sought drawn again. When that fails,
   * the schedule before stays in effect, its frame drawn again.
   */
  async set(entries: readonly ScheduledAction[]): Promise<string[]> {
    const host = this.#host;
    const problems: string[] = [];
    const accepted: ScheduledAction[] = [];
    for (const raw of entries) {
      if (!Number.isFinite(raw?.timestamp) || !raw.action) {
        problems.push(
          'An entry without a timestamp in ms or an action; left out'
        );
        continue;
      }
      // Params are optional to the planner: every action reads them.
      const entry = {
        ...raw,
        action: { ...raw.action, params: raw.action.params ?? {} },
      } as ScheduledAction;
      const { type } = entry.action;
      if (!actionTypes.has(type)) {
        problems.push(
          `At ${entry.timestamp} ms: no action type ${JSON.stringify(type)}; left out`
        );
        continue;
      }
      if (type !== 'customAction') {
        accepted.push(entry);
        continue;
      }
      const { params } = entry.action;
      try {
        const payload = host.checkedPayload(params.id, params.payload);
        accepted.push({
          ...entry,
          action: { ...entry.action, params: { ...params, payload } },
        });
      } catch (error) {
        if (!isErrorOf(error, UnsupportedError)) throw error;
        problems.push(
          `At ${entry.timestamp} ms: ${thrownMessage(error)}; left out`
        );
      }
    }
    const previous = {
      entries: this.#entries,
      known: new Map(this.#known),
      deferred: this.#deferred,
      read: this.#read,
      keys: new Set(this.#keys),
    };
    this.#journal = undefined;
    accepted.sort((a, b) => a.timestamp - b.timestamp);
    try {
      // The data the schedule shows is prepared now, so a frame can be drawn
      // without waiting: each update's, in order. An update whose prepare
      // refuses is left out, so the ones after it build on the data before.
      // What prepare() made or refused depends only on the data (§7), so
      // what the schedule before knew of it is kept: that data is not
      // prepared again. Render checks depend on where the plan shows the
      // data: done again.
      this.#keepPrepared();
      // What the schedule before made, which goes unless this one shows it.
      const carried = new Set(this.#known.keys());
      this.#read = false;
      this.#keys.clear();
      // Only consecutive waiting updates can merge. A skip drains all
      // waiting groups with preparation cancelled, even across intervening
      // actions. Only the measured plan knows when each turn comes (item 279).
      const waits = host.waits?.() && host.supersedes() && !host.hasOwnSeek?.();
      const lastSkip = waits
        ? accepted.findLastIndex(({ action }) => action.params.skipAnimation)
        : -1;
      const updates: ScheduledUpdate[] = [];
      let canWait = false;
      let skips = 0;
      for (const [i, { timestamp, action }] of accepted.entries()) {
        if (action.type === 'playAction' || action.type === 'customAction')
          canWait = true;
        const skipsBefore = skips;
        if (action.params.skipAnimation) skips++;
        if (action.type !== 'updateAction') continue;
        const waiting = Boolean(
          waits && canWait && !action.params.skipAnimation
        );
        const next = accepted[i + 1]?.action;
        updates.push({
          index: i,
          timestamp,
          patch: action.params.data,
          mayMerge: Boolean(
            waiting &&
            next?.type === 'updateAction' &&
            !next.params.skipAnimation
          ),
          maySkip: waiting && i < lastSkip,
          // A skip has just emptied the queue. The very next action
          // cannot wait, even if a later skip follows it.
          canDrain:
            waiting &&
            i < lastSkip &&
            !accepted[i - 1]?.action.params.skipAnimation,
          skipsBefore,
        });
      }
      const { deferred, repeats, checkDrains } = await this.#prepareAll(
        host.initial(),
        updates
      );
      this.#deferred = deferred;
      // Of what the schedule before made, only what this one may show
      // stays, so results a schedule no longer shows (images, say) are let
      // go. What this set() prepared stays, and what it would have
      // prepared knowing nothing (see #walked): a value prepared as if a
      // refused update were accepted is one the plan shows when it merges
      // that update with a later one, and would be prepared again there.
      const walked = this.#walked(host.initial(), updates);
      for (const key of carried) {
        if (!walked.has(key)) this.#known.delete(key);
      }
      // Its version with its entries: a plan asked for meanwhile is of the
      // entries then. (prepare()'s result does not depend on the plan, §7;
      // a read from it during a seek is noted all the same.)
      this.#entries = accepted;
      this.#version++;
      // Only the measured turns tell which prepares the skip cancelled.
      // A refused patch that merges at its natural turn keeps its line.
      const drained = checkDrains ? new Set<number>() : undefined;
      if (repeats.size || drained) {
        this.#drainedUpdates = drained;
        try {
          await host.checkUpdates?.(repeats);
        } finally {
          this.#drainedUpdates = undefined;
        }
      }
      // Each update as one after another would have met it, now that its
      // data is prepared or refused.
      let data = host.initial();
      for (const { timestamp, patch, index } of updates) {
        const merged = host.merge(data, patch);
        const key = JSON.stringify(merged.data);
        // As updateAction() reports them in its status message.
        for (const problem of merged.problems) {
          problems.push(`At ${timestamp} ms: ${problem}`);
        }
        const refusal = this.#known.get(key)?.refusal;
        if (
          refusal?.by !== 'prepare' ||
          drained?.has(index) ||
          (drained?.size && key === JSON.stringify(data))
        ) {
          data = merged.data;
          continue;
        }
        // Marked, not dropped: the planner leaves the update out, unless it
        // merges it with a later one into data the graphic accepts, as real
        // time would supersede it. GSAP and Web Animations merge only on air
        // (item 351); the message is written before the plan is made.
        problems.push(
          `At ${timestamp} ms: ${refusal.message}; left out unless merged with a later update`
        );
      }
      // The frame on screen belongs to the old schedule. A renderer may not
      // ask for the same time again (DevTool skips a goToTime() to the time
      // it last sought), so draw it now.
      await host.redraw();
    } catch (error) {
      // The schedule before stays in effect, and its frame is drawn again:
      // planning the new one may have reverted it.
      this.#entries = previous.entries;
      this.#deferred = previous.deferred;
      this.#version++;
      // What it knew of that schedule, as it was: the entries it was
      // checked against are back.
      this.#journal = undefined;
      this.#known.clear();
      for (const [key, known] of previous.known) this.#known.set(key, known);
      this.#read = previous.read;
      this.#keys.clear();
      for (const key of previous.keys) this.#keys.add(key);
      try {
        await host.redraw();
      } catch (redraw) {
        console.error(redraw);
      }
      throw error;
    }
    return problems;
  }

  /**
   * Prepare the data `set()` shows: the load data, then each update's
   * merged onto the data before it, which is the data before that when
   * the update's prepare refuses. Which data comes next depends on the
   * refusals, so each round takes the data not known yet as accepted and
   * prepares all of it together (each hook called in schedule order); a
   * refusal changes the data after it, which the next round prepares. A
   * prepare of data the refusal made unreachable is aborted and not waited
   * for; what it settled with before then is kept, nothing after.
   *
   * The prepare that fails first in schedule order, as one after another
   * would have met it, fails the schedule: the others' signals are aborted,
   * and they are waited for (raced against the signal, so at once) before
   * it throws, so none records anything after the schedule before is put
   * back. A failure in data only taken as accepted fails nothing, and the
   * load data refused fails the schedule, as before. An ordinary failure
   * on data a merge or skip may leave unused waits for the walk: it fails only
   * if the plan actually uses that data. A drained patch loses its refusal line.
   */
  async #prepareAll(
    initial: T,
    updates: readonly ScheduledUpdate[]
  ): Promise<{
    deferred: Map<string, unknown>;
    repeats: Map<number, string>;
    checkDrains: boolean;
  }> {
    const failures = new Map<string, unknown>();
    const loadKey = JSON.stringify(initial);
    /**
     * The data in schedule order, as one after another would meet it with
     * what is known now, the data not known yet taken as accepted.
     */
    const walk = (): { keys: string[]; values: Map<string, T> } => {
      const keys = [loadKey];
      const values = new Map<string, T>([[loadKey, initial]]);
      let data = initial;
      for (const { patch } of updates) {
        const next = this.#host.merge(data, patch).data;
        const key = JSON.stringify(next);
        keys.push(key);
        values.set(key, next);
        if (!this.#known.get(key)?.refusal) data = next;
      }
      return { keys, values };
    };
    /** #prepareAll has returned or thrown: nothing is recorded after. */
    let over = false;
    try {
      for (;;) {
        // `pending` is the data not known yet, each value once.
        const { keys, values } = walk();
        const pending = new Map<string, T>();
        for (const [key, data] of values) {
          if (!this.#known.has(key) && !failures.has(key))
            pending.set(key, data);
        }
        // How far one after another would get with what is known now: up to
        // a failure (the schedule fails), data still being prepared (wait), a
        // refusal of data taken as accepted (the data after it is another:
        // the next round), or the end.
        const taken = new Set(pending.keys());
        const deferred = new Map<string, unknown>();
        // Leaving out a refusal that may merge makes the data built on
        // that fallback speculative too, even at the end of the group.
        let fallback = false;
        let checkDrains = false;
        // An intervening update may refuse in update() or render(). Only
        // the measured plan knows if it actually replaced a skipped value.
        // Keep the first possible cancellation for each value, and check
        // later, otherwise unconditional uses by entry, even at a tie.
        const waiting = new Map<string, number>();
        const repeats = new Map<number, string>();
        let frontier = 0;
        const failure = (): { error: unknown } | undefined => {
          for (; frontier < keys.length; frontier++) {
            const key = keys[frontier]!;
            const refusal = this.#known.get(key)?.refusal;
            if (refusal && frontier === 0) {
              return { error: new UnsupportedError(refusal.message) };
            }
            if (refusal && taken.has(key)) return undefined;
            const update = updates[frontier - 1];
            if (refusal && update?.mayMerge) fallback = true;
            if (refusal && update?.canDrain) checkDrains = true;
            if (this.#known.has(key)) continue;
            if (!failures.has(key)) return undefined;
            const error = failures.get(key);
            // Check each occurrence: a later update may need the same
            // value outright. Only the settled round's failures survive.
            if (!update || this.#host.ownsError(error)) return { error };
            const before = waiting.get(key);
            if (!fallback && !update.mayMerge && !update.maySkip) {
              // A refusal a skip may cancel also makes the value built
              // without that patch speculative. Check a fresh use of it
              // just as we check a repeat after an intervening update.
              if (
                !checkDrains &&
                (before === undefined || update.skipsBefore <= before)
              )
                return { error };
              // Consecutive copies already agree. The walk will retry
              // on air, or leave the current value alone off air.
              if (keys[frontier - 1] !== key) repeats.set(update.index, key);
            }
            if (before === undefined) waiting.set(key, update.skipsBefore);
            deferred.set(key, error);
          }
          return undefined;
        };
        const first = failure();
        if (first) throw first.error;
        if (pending.size === 0) return { deferred, repeats, checkDrains };
        // Set by the prepares as they settle (an object: they set it later).
        const round: { failed?: { error: unknown } } = {};
        const batch = new AbortController();
        /**
         * Each prepare running, by its data: `drop` aborts its own signal
         * (which follows the batch's) and stops waiting for it.
         */
        const running = new Map<string, () => void>();
        /**
         * A refusal of data taken as accepted changes the data after it: a
         * value no longer in the walk is never shown, so its prepare is
         * aborted and not waited for (a fetch for it may never settle), and
         * the next round prepares the data that is.
         */
        const dropUnreachable = () => {
          const reachable = new Set(walk().keys);
          for (const [key, drop] of running) {
            if (!reachable.has(key)) drop();
          }
        };
        await Promise.all(
          [...pending].map(([key, value]) => {
            const controller = new AbortController();
            const follow = () => controller.abort();
            batch.signal.addEventListener('abort', follow, { once: true });
            let drop!: () => void;
            const dropped = new Promise<void>((resolve) => {
              drop = () => {
                running.delete(key);
                controller.abort();
                resolve();
              };
            });
            running.set(key, drop);
            const work = (async () => {
              try {
                // A dropped prepare that settled before the abort, or before
                // set() is done preparing, is kept (set() keeps what it
                // prepared: a plan that merges the refused update with a
                // later one shows it); one that settles later, not.
                await this.#prepareOne(value, controller.signal, () => !over);
              } catch (error) {
                // Dropped: unreachable, its failure or refusal not recorded.
                if (!running.has(key)) return;
                // Aborted by the failure, or after it: the schedule fails.
                if (round.failed) return;
                if (isErrorOf(error, UnsupportedError) && key !== loadKey) {
                  this.#refuse(key, 'prepare', error);
                } else failures.set(key, error);
              } finally {
                batch.signal.removeEventListener('abort', follow);
              }
              if (!running.delete(key) || round.failed) return;
              round.failed = failure();
              if (round.failed) batch.abort();
              else dropUnreachable();
            })();
            return Promise.race([work, dropped]);
          })
        );
        if (round.failed) throw round.failed.error;
      }
    } finally {
      over = true;
    }
  }

  /**
   * The data a set() of these updates would prepare knowing nothing, with
   * what is known now: each round's walk (see #prepareAll), the first
   * taking every update as accepted, each next one leaving out the data
   * the rounds before found refused, until a round finds no refusal. Data
   * only a plan that merges several updates with refused ones between
   * shows is not in it: the plan prepares it where it first shows it.
   */
  #walked(initial: T, updates: readonly ScheduledUpdate[]): Set<string> {
    const walked = new Set([JSON.stringify(initial)]);
    const refused = new Set<string>();
    for (let found = true; found;) {
      found = false;
      const before = new Set(refused);
      let data = initial;
      for (const { patch } of updates) {
        const next = this.#host.merge(data, patch).data;
        const key = JSON.stringify(next);
        walked.add(key);
        if (before.has(key)) continue;
        data = next;
        if (this.#known.get(key)?.refusal && !refused.has(key)) {
          refused.add(key);
          found = true;
        }
      }
    }
    return walked;
  }

  /**
   * Of what is known, only what `prepare()` made or refused: each value
   * prepared, unchecked, and each prepare refusal. New records, so the
   * schedule before's (kept to restore it) are not changed in place.
   */
  #keepPrepared(): void {
    for (const [key, known] of this.#known) {
      if (known.refusal?.by === 'prepare') {
        this.#known.set(key, { refusal: known.refusal, checked: true });
      } else if ('prepared' in known) {
        this.#known.set(key, { prepared: known.prepared, checked: false });
      } else this.#known.delete(key);
    }
  }

  /**
   * Forget everything known of data values: dispose(), so nothing keeps
   * what `prepare()` made alive, and a new load.
   */
  clear(): void {
    this.#journal = undefined;
    this.#known.clear();
    this.#deferred.clear();
    this.#read = false;
    this.#keys.clear();
    this.#cached = undefined;
    this.#measured = undefined;
  }

  /**
   * Check data a frame will show, ahead of drawing it: prepare it, and see
   * that render() accepts it, as an update in real time would. Data either
   * refuses is marked, and the plan leaves out the update that would show
   * it. True when it marked a refusal: the only thing that changes a plan.
   *
   * Each state says where the plan first shows the data (on air, step), and
   * render() is checked there, so the answer depends on the schedule, not
   * on the frame drawn last. Data is checked once per schedule. Returns the
   * values it found refused: a refusal is the only thing that changes a
   * plan.
   *
   * A prepare or render that throws what is not a refusal, which `stopsAt`
   * takes, ends the checks: that data is left as it was (what prepare()
   * made kept, unchecked).
   */
  async #prepareFor(
    states: readonly FrameState<T>[],
    stopsAt?: (
      index: number,
      error: unknown,
      by: 'prepare' | 'render'
    ) => boolean
  ): Promise<Refused[]> {
    const refused: Refused[] = [];
    for (const [index, state] of states.entries()) {
      const key = JSON.stringify(state.data);
      if (this.#known.get(key)?.checked) continue;
      // Left set when a check throws out (the fallback compares it, §7).
      this.#checking = key;
      try {
        await this.#prepareOne(state.data);
      } catch (error) {
        if (
          !isErrorOf(error, UnsupportedError) &&
          stopsAt?.(index, error, 'prepare')
        ) {
          break;
        }
        this.#refuse(key, 'prepare', error);
        refused.push({ key, by: 'prepare' });
        continue;
      }
      try {
        this.#host.render(state.data, this.prepared(state.data)?.value, state);
        this.#touch(key);
        this.#known.get(key)!.checked = true;
      } catch (error) {
        if (
          !isErrorOf(error, UnsupportedError) &&
          stopsAt?.(index, error, 'render')
        ) {
          break;
        }
        this.#refuse(key, 'render', error);
        refused.push({ key, by: 'render' });
      }
    }
    this.#checking = undefined;
    return refused;
  }

  /**
   * Mark `key` refused by `by`: decided, whatever the state (a key refused
   * already is never asked again). An error that is not a refusal decides
   * nothing: forgotten, so the next seek tries again, and thrown on.
   */
  #refuse(key: string, by: 'prepare' | 'render', error: unknown): void {
    this.#touch(key);
    if (!isErrorOf(error, UnsupportedError)) {
      this.#known.delete(key);
      throw error;
    }
    const known = this.#known.get(key);
    this.#known.set(key, {
      // What prepare() made stays known, for a journal rolled back except
      // for what prepare() found (§7).
      ...(known && 'prepared' in known && { prepared: known.prepared }),
      refusal: { by, message: thrownMessage(error), error },
      checked: true,
    });
    // A refusal changes the plan: planned() plans again.
    this.#cached = undefined;
  }

  /**
   * Prepared once per schedule, off air: a schedule is prepared ahead of
   * time, before the plan says where the data shows, so the answer does not
   * depend on the frame drawn last. Refused (again) if it refused before.
   */
  async #prepareOne(
    data: T,
    signal?: AbortSignal,
    wanted: () => boolean = () => true
  ): Promise<void> {
    const key = JSON.stringify(data);
    const known = this.#known.get(key);
    if (known?.refusal) throw new UnsupportedError(known.refusal.message);
    if (known) return;
    const prepared = await this.#host.prepare(data, signal);
    // No longer wanted: settled after set() stopped waiting for it.
    if (!wanted()) throw new Error('Not waited for');
    this.#touch(key);
    this.#known.set(key, { prepared, checked: false });
  }
}
