import type { ScheduledAction } from './protocol.ts';
import { maxTimeout, resolveTargetStep } from './steps.ts';

/**
 * How a schedule of actions plays out, so every non-real-time graphic agrees
 * on what happens when. It follows the action queue in what each action
 * does, and differs in timing, so that every animation in a schedule is
 * shown in full:
 *
 * - One animation at a time: an action whose time falls inside another's
 *   animation starts when that ends. (In real time a newer action cuts the
 *   running one short.) On air, updates that arrive while one waits, or at
 *   the same time, are merged into it, as the newest data wins in real time.
 *   Off air an update runs no animation, so each takes its own turn, also
 *   when several wait for the same animation: as in real time when each call
 *   is answered before the next one comes.
 * - The data never changes inside an animation.
 * - `skipAnimation` makes the action's animation take no time.
 * - An update on air animates as `options.update` says, as `update()` does
 *   in real time: in place (`updateOut`, the new data, `updateIn`) or by a
 *   retake (a takeout, the new data, a take). Off air, or without
 *   `options.update`, the data changes without an animation.
 * - A `stepCount: 0` graphic takes itself out `hold` ms after its take; only
 *   a play or a stop moves or cancels that, not an update. The take-out
 *   waits for an animation still running, as any action does here.
 * - An action whose animation the graphic refuses changes nothing. An
 *   update refused in its second half, after the first has played, takes
 *   the graphic off air with the old data (a `cut`), as in real time. So
 *   does a takeout that fails (`duration` answers `'cut'`).
 * - Where real time renders the data shown again, the plan has a data
 *   change that changes nothing (`again`): an update off air whose render
 *   refuses, and, for a graphic with `prepare`, the first play or custom
 *   action after a cut or such a refusal.
 *
 * The planner asks how long each animation takes. gsapAnimator() answers by
 * building the timeline and placing it; a graphic that draws its own frames
 * answers with fixed lengths and asks `stateAt()` for the frame.
 */

export interface Segment<T> {
  kind:
    | 'take'
    | 'takeout'
    | 'step'
    | 'custom'
    | 'updateOut'
    | 'updateIn'
    /**
     * Off air at once: after an update refused in its second half (or by
     * prepare), or in place of a takeout that failed (`duration` `'cut'`).
     */
    | 'cut';
  /** When it starts, in ms, after any animation before it. */
  start: number;
  /** The step it goes to (take, step) or comes from (step). */
  step?: number;
  from?: number;
  /** The data in effect when it starts. */
  data: T;
  skip: boolean;
  /**
   * The action asked for `skipAnimation`; `skip` is also true for a segment
   * a newer action cut short before it started (`supersede`). Set only
   * then. An update's `onAir()` is drawn at its end under it (issue 1,
   * item 149).
   */
  skipAnimation?: true;
  /** For a custom action. */
  id?: string;
  payload?: unknown;
  /**
   * Part of an update: its two halves (updateOut and updateIn, or the
   * takeout and take of a retake), and a cut.
   */
  update?: { prev: T; next: T };
  /**
   * A cut after a retake's take, or its render, refused: real time reset
   * before that render, so the cut renders the old data over the rest
   * state, not over the takeout's end, and then resets as every cut does.
   * Set only on such a cut. Live ignores it; tempo's export resets before
   * the cut's render (§7), and the other animators' replay before the cut's
   * data is shown, unless the segment before already reset for the update.
   */
  afterReset?: boolean;
  /**
   * A cut on a graphic with prepare: as live's #offAir, render the old
   * data without its preparation, whatever failed or refused (item 285).
   */
  unprepared?: true;
  /**
   * The graphic's state when the segment starts, as real time has it while
   * the segment's hook runs (`graphic.onAir`, `graphic.currentStep`).
   */
  onAirBefore: boolean;
  stepBefore: number | undefined;
  /**
   * Set by `duration` when it answers `null`: what the segment's hook (or
   * its render) threw, an UnsupportedError, for the plan's `refusals`.
   */
  refusal?: unknown;
}

/**
 * Animation lengths in ms, per kind of segment; no animation when left out
 * (a length of 0 is an animation that takes no time). A function gives a
 * length that depends on the segment (an update that animates only when
 * some fields change); it may also say `undefined` (no animation) or
 * `null` (refused, as the segment's hook would refuse it).
 */
export type SegmentLengths = Partial<
  Record<
    Segment<unknown>['kind'],
    number | ((segment: Segment<any>) => number | null | undefined)
  >
>;

/** How the graphic shows new data on air; null when it refuses it. */
export type UpdateMode = 'in-place' | 'retake' | null;

export interface PlannedSegment<T> extends Segment<T> {
  /** In ms; 0 when skipped; up to where a newer action cut it, when superseded. */
  duration: number;
  /** Its hook returned an animation (of any length, skipped or not). */
  animated: boolean;
  /**
   * With `supersede`: a newer action finished it at `start + duration`,
   * before its own end, as the live queue does.
   */
  superseded?: boolean;
  /**
   * Its place in the order the planner made segments, finishes and data
   * changes in, which is the order they happen in at one time.
   */
  seq: number;
  /** When `superseded`: the place of its finish in that order. */
  finishSeq?: number;
}

export interface DataChange<T> {
  /** When the data changes: after a running animation, or mid-update. */
  at: number;
  /** When the update was scheduled. */
  requested: number;
  prev: T;
  next: T;
  /** Its place in the order of PlannedSegment's `seq`. */
  seq: number;
  /**
   * The graphic's state when the data changes, as real time has it while
   * it renders (`graphic.onAir`, `graphic.currentStep`): before any later
   * action at the same time, which `stateAt(at)` includes.
   */
  onAir: boolean;
  step: number | undefined;
  /**
   * Rendered by the update's second half (`updateIn`, or a retake's take),
   * a segment that starts at the same time, after the first half's rest
   * state: not a render of its own.
   */
  inSegment?: boolean;
  /**
   * Not a change: the data shown (`prev` and `next` alike) rendered again,
   * as real time renders it, off air (the state above). `'refused'`: an
   * update off air whose render refused, after which real time renders the
   * old data again (the refused data's own render is not in the plan, as
   * at a cut). `'prepared'`: the first play (one that goes or stays on air)
   * or custom action after a cut or such a refusal, which prepares the data
   * shown and renders it again before its hook, as real time does when the
   * graphic has `prepare` (`PlanOptions.prepares`); an update that changes
   * the data before it prepares it instead. A frame shows the same data
   * either way: only a render that reads more than its data sees it.
   */
  again?: 'refused' | 'prepared';
}

export interface ScheduleState<T> {
  /** The data in effect. */
  data: T;
  /** The step shown, undefined when off air or for `stepCount: 0`. */
  step: number | undefined;
  /** Anything on screen, taking out included. */
  onAir: boolean;
  /**
   * What is happening: an animation in progress (`in`, `out`, `step`, and
   * an in-place update's `updateOut` and `updateIn`), or resting on air
   * (`on`) or off it (`off`). A retake shows as `out` then `in`.
   */
  phase: 'off' | 'in' | 'on' | 'step' | 'out' | 'updateOut' | 'updateIn';
  /** How far the current animation is, 0 to 1; 1 when resting. */
  progress: number;
  /**
   * When the current animation started, in ms; resting, when the last one
   * started.
   */
  phaseStart: number;
  /** When the take of the current time on air started, in ms. */
  onAirSince: number | undefined;
  /** A custom action's animation in progress. */
  custom: { id: string; payload: unknown; progress: number } | undefined;
  /** The update in progress, in place or by a retake. */
  update: { prev: T; next: T } | undefined;
}

/**
 * A scheduled action the graphic refused: it changes nothing in the plan,
 * and live answers it with the refusal's status (issue 1, item 82).
 */
export interface Refusal {
  /** When the graphic refused it, in ms: when the action started. */
  at: number;
  /** When the action was scheduled. */
  requested: number;
  /**
   * What the graphic threw (an UnsupportedError); undefined when the
   * refusal came without one (a SegmentLengths function's `null`).
   */
  error: unknown;
}

// Off air the animator renders the old data again after updateTo has
// recorded the refusal. Keep the link by occurrence: several actions can
// refuse at the same time, even with the same data (item 286).
const recoveries = new WeakMap<DataChange<unknown>, Refusal>();

/** As live's #renderOffAir, answer a refusal of that render instead. */
export function refuseRecovery(change: DataChange<unknown>, error: unknown) {
  const refusal = recoveries.get(change);
  if (refusal) refusal.error = error;
}

export interface Plan<T> {
  segments: PlannedSegment<T>[];
  dataChanges: DataChange<T>[];
  /** The actions the graphic refused, in the order planned. */
  refusals?: readonly Refusal[];
  dataAt(ms: number): T;
  stateAt(ms: number): ScheduleState<T>;
}

export interface PlanOptions<T> {
  entries: readonly ScheduledAction[];
  initial: T;
  stepCount: number;
  merge(data: T, patch: unknown): T;
  /**
   * For `stepCount: 0`: ms on screen between the take and the takeout;
   * `null` when the graphic refuses the play (its `hold()` threw an
   * UnsupportedError). Asked before the take, for `stepCount: 0` only, as
   * in real time.
   */
  hold(data: T): number | null;
  /**
   * For `stepCount: -1`: the graphic's step count for `data` at a play, in
   * the state the plan has then (Infinity: no end); `null` when the graphic
   * refuses the play. Left out, such a graphic has no end.
   */
  stepCountFor?(
    data: T,
    state: { onAir: boolean; step: number | undefined }
  ): number | null;
  /**
   * How an update on air shows the new data. Without it, the data changes
   * without an animation.
   */
  update?(
    prev: T,
    next: T,
    state: { onAir: boolean; step: number | undefined }
  ): UpdateMode;
  /**
   * Whether the graphic refuses to show `data`, and which hook refused
   * (`true` counts as `prepare`). Off air, an update to it changes nothing.
   * On air, as in real time: a `prepare` refusal takes the graphic off air
   * if the update's first half animated; a `render` refusal does after the
   * first half in any case.
   */
  refused?(
    data: T,
    cancelled?: boolean
  ): 'prepare' | 'render' | boolean | undefined;
  /**
   * What the graphic threw (an UnsupportedError) when `hold`,
   * `stepCountFor` or `update` last answered `null`, or `refused` last
   * answered a refusal; asked right after that answer, for the plan's
   * `refusals`.
   */
  refusal?(): unknown;
  /**
   * How long the segment's animation takes, in ms; `undefined` when its
   * hook returned no animation; `null` when the graphic refuses it (its
   * hook threw an UnsupportedError, which it sets as the segment's
   * `refusal`), which leaves the graphic as it was;
   * for a takeout, `'cut'` when its animation can't start (a tempo bind
   * error, an ordinary error thrown as it binds, or a hook that returned a
   * promise or another value that isn't an animation): a takeout with no
   * animation, the graphic off air at once with the data shown, and a `cut`
   * in its place (the stop, play or retake fails, as in real time, and
   * answers the `refusal` set on that cut, if any). Asked for every segment
   * in order, a cut too, whose answer is ignored. `plan` is the plan so far:
   * its data changes are every one before the segment in the plan's order
   * (only an update's own change at the end may still be taken back, see
   * cut()).
   */
  duration(
    segment: Segment<T>,
    plan: Plan<T>
  ): number | null | undefined | 'cut';
  /**
   * Plan as the live queue plays instead of one animation at a time: an
   * action cuts short the animation still running when it comes (a finish
   * at its time) and starts then; what is left of a superseded action runs
   * at once, skipped; updates are not merged. The take-out after the hold
   * still waits for a running animation, as it does live.
   */
  supersede?: boolean;
  /**
   * With `supersede`: live asks `update()` at an update's time, before it
   * cuts anything short (a chained animator, Animator `after`), so an
   * update on air that `update` refuses then cuts nothing short here
   * either (see refusedFirst in createPlanner). Without it, every update
   * cuts short what runs, refused or not, as such an animator does live.
   */
  asksUpdateFirst?: boolean;
  /**
   * Whether an error thrown out of `update` is the animator's own (tempo's
   * stage watch), not the hook's: refusedFirst throws it on, where it
   * leaves a hook's own error for the ask after the cut.
   */
  ownsError?(error: unknown): boolean;
  /**
   * With `supersede`: `segment` (the object `duration` was asked with) was
   * finished early at `at` by a newer action.
   */
  superseded?(segment: PlannedSegment<T>, at: number): void;
  /**
   * The graphic has a `prepare` hook: after a cut, or an update off air
   * whose render refused, the next play or custom action renders the data
   * shown again (DataChange's `again: 'prepared'`).
   */
  prepares?: boolean;
  /**
   * Called before the planner asks the graphic (`hold`, `update`,
   * `stepCountFor`) at `at`, after every segment, finish and data change
   * before it in the plan's order, with the data in effect and the
   * graphic's state then: an animator that measures by building brings the
   * page there first (a data change with no segment rendered too), so a
   * hook that reads it sees what real time shows then. `plan` is the plan
   * so far, as for `duration`.
   */
  reach?(
    at: number,
    data: T,
    state: { onAir: boolean; step: number | undefined },
    plan: Plan<T>
  ): void;
  /**
   * Called as `reach`, right after an update changed the data off air
   * (`dataChanges` ends with it): real time renders the data then, also when
   * a later update replaces it before the graphic is asked anything. Not for
   * an update that is refused, that changes nothing, or that is merged into
   * the next one. It may render the data, which can still refuse then.
   */
  changed?: PlanOptions<T>['reach'];
}

/**
 * A plan made an iteration at a time (an entry, with the auto-out due before
 * it; after the last entry, the auto-out after it), its state kept between
 * calls, so a caller plans only as far as it needs and goes on later. The
 * segments and data changes are the plan's so far; with `supersede`, every
 * event made by a later iteration is at or after the next entry's time, and a
 * later iteration changes only the last segment's end (a cut at a later
 * entry's time).
 */
export interface Planner<T> extends Plan<T> {
  refusals: Refusal[];
  /** Runs the next iteration; false when none is left. */
  step(): boolean;
  /** Every iteration has run. */
  readonly done: boolean;
  /** The iterations run so far. */
  readonly iterations: number;
  /** When the next entry comes; Infinity after the last. */
  readonly next: number;
  /** With waiting, when the last segment can next be cut. */
  nextCut?(): number;
  /**
   * Every event at or before `ms` is planned and final: `ms` is before the
   * next entry and before the pending auto-out deadline (or nothing is
   * left to plan).
   */
  covers(ms: number): boolean;
  /** The first time `covers()` is false; Infinity once done. */
  readonly covered: number;
}

export function planSchedule<T>(options: PlanOptions<T>): Plan<T> {
  const planner = createPlanner(options);
  while (planner.step());
  return planner;
}

/** A planner at the load, before its first iteration: see Planner. */
export function createPlanner<T>(
  options: PlanOptions<T> & {
    waits?: boolean;
    /** An update changes the data. True if a skip drained it and
     * cancelled its prepare, leaving it for a later action. */
    prepareUpdate?(data: T, index: number, drained: boolean): boolean;
    /** During set(), the entries whose prepare a skip cancelled. */
    drainedUpdates?: Set<number>;
  }
): Planner<T> {
  const { stepCount } = options;
  // Params are optional to callers: every action reads them. Entries
  // without a finite timestamp or an action are left out (the controller
  // reports them; a graphic drawing its own frames may pass any schedule).
  const entries = options.entries
    .filter((entry) => Number.isFinite(entry?.timestamp) && entry.action)
    .map(
      (entry) =>
        ({
          ...entry,
          action: { ...entry.action, params: entry.action.params ?? {} },
        }) as ScheduledAction
    )
    .sort((a, b) => a.timestamp - b.timestamp);
  const segments: PlannedSegment<T>[] = [];
  const dataChanges: DataChange<T>[] = [];
  const refusals: Refusal[] = [];
  /**
   * When the entry being planned was scheduled, until the graphic refuses
   * it; undefined for the auto-out (no action answers its refusal).
   */
  let requestedAt: number | undefined;
  /** The entry being planned is refused at `at`, with `error`. */
  const refuse = (at: number, error: unknown) => {
    if (requestedAt === undefined) return;
    const refusal = { at, requested: requestedAt, error };
    refusals.push(refusal);
    requestedAt = undefined;
    return refusal;
  };
  let data = options.initial;
  let onAir = false;
  let step: number | undefined;
  // Nothing runs before the first entry, at whatever time it comes (a
  // schedule may start before 0).
  let busyUntil = -Infinity;
  /** The auto-out deadline: set only on air, cleared on leaving it. */
  let autoOut: number | undefined;
  /**
   * With `supersede`: the take the deadline was set from, and its hold. A
   * newer action that cuts that take short moves the deadline to the hold
   * from the cut, as live, where it is set at the take's effective end.
   */
  let deadlineFrom: { take: PlannedSegment<T>; hold: number } | undefined;
  /**
   * With `supersede`: the time a newer action cut the running action short
   * at (its segment finished early, or skipped before it started), while
   * `busyUntil` is that time; undefined when it ended by itself.
   */
  let cutBy: number | undefined;
  const supersede = Boolean(options.supersede);
  // In the waiting queue only a skip cuts a finite animation. Look ahead
  // once so even a long run of waiting actions costs one pass. The cap
  // applies to both halves of the action and to everything waiting at it.
  const waits = supersede && Boolean(options.waits);
  const nextSkip: number[] = [];
  if (waits) {
    let next = Infinity;
    for (let k = entries.length - 1; k >= 0; k--) {
      const entry = entries[k]!;
      if (entry.action.params.skipAnimation) next = entry.timestamp;
      nextSkip[k] = next;
    }
  }
  /** With `supersede`: when the next action comes and cuts this one short. */
  let until = Infinity;
  /** The next place in the order of segments, finishes and data changes. */
  let seq = 0;
  /**
   * The data shown was rendered without what `prepare` makes (after a cut,
   * or an update off air whose render refused), as real time's flag: the
   * next play or custom action prepares it and renders it again. Only for
   * a graphic with `prepare`.
   */
  // A prepare cancelled by a skip also needs a retry if the next
  // update keeps the same data. Nothing retries while the skip drains.
  let unprepared: boolean | 'cancelled' = false;

  /** The state after each segment has ended, as far as stateAt() asked. */
  const ended: ScheduleState<T>[] = [];

  // An endless first half has no known end until an action actually
  // cuts it. In particular an update might refuse to do so. Keep the
  // rest of that action for the cut, with the data it will leave.
  let pending: { data: T; finish: () => void } | undefined;
  const afterFirst = (next: T, finish: () => void) => {
    if (!waits || busyUntil !== Infinity) return finish();
    const request = requestedAt;
    pending = {
      data: next,
      finish() {
        const current = requestedAt;
        const cap = until;
        requestedAt = request;
        until = busyUntil;
        finish();
        until = cap;
        requestedAt = current;
      },
    };
  };

  /** With `supersede`: the animation still running at `at` ends there. */
  const cutAt = (at: number) => {
    const last = segments.at(-1);
    if (!last || last.start + last.duration <= at) return;
    last.duration = Math.max(0, at - last.start);
    // The state after it ended changes with its end.
    if (ended.length >= segments.length) ended.length = segments.length - 1;
    last.superseded = true;
    last.finishSeq = seq++;
    busyUntil = last.start + last.duration;
    cutBy = at;
    if (deadlineFrom?.take === last && autoOut !== undefined) {
      autoOut = at + deadlineFrom.hold;
    }
    options.superseded?.(last, at);
    if (pending) {
      const { finish } = pending;
      pending = undefined;
      finish();
    }
  };
  /**
   * When the next segment of the same action starts: when the one before
   * ends, or, with `supersede`, when the next action cuts it short.
   */
  const chained = () => (supersede ? Math.min(busyUntil, until) : busyUntil);

  // A waiting call can reach an endless animation before it is even
  // built. It cuts there, or at its own time if later. Don't cut until
  // the updates waiting together have been asked as one.
  const turn = (at: number) =>
    Math.min(
      until,
      Math.max(at, busyUntil === Infinity ? segments.at(-1)!.start : busyUntil)
    );

  /**
   * Place a segment; undefined when the graphic refused it; `'cut'` when a
   * takeout failed, and a cut is placed instead.
   */
  const place = (
    segment: Omit<Segment<T>, 'start' | 'data' | 'onAirBefore' | 'stepBefore'>,
    at: number
  ) => {
    if (supersede) cutAt(at);
    const start = supersede ? at : Math.max(at, busyUntil);
    const full: Segment<T> = {
      ...segment,
      // Superseded before it starts: it runs at once, as it does live.
      skip: segment.skip || (supersede && start >= until),
      start,
      data,
      onAirBefore: onAir,
      stepBefore: step,
    };
    if (segment.skip) full.skipAnimation = true;
    const length = options.duration(full, planner);
    if (length === 'cut' && full.kind === 'takeout') {
      // When the old data's render refuses at that cut, live answers with it.
      const { refusal } = offAir(start, full.update);
      if (refusal) refuse(start, refusal);
      return 'cut';
    }
    if (length === null || length === 'cut') {
      const refusal = refuse(start, full.refusal);
      if (full.update && (full.kind === 'take' || full.kind === 'updateIn')) {
        // The second half refused. A retake reset before its render.
        const recovery = cut(full.update, {
          switched: true,
          afterReset: full.kind === 'take',
        });
        // When the old data's render refuses too, live answers with it.
        if (refusal && recovery.refusal) refusal.error = recovery.refusal;
      }
      return undefined;
    }
    const duration =
      full.skip || length === undefined ? 0 : Math.max(0, length);
    // The same object `duration` was asked with, so `superseded` names it.
    segments.push(
      Object.assign(full, {
        duration,
        animated: length !== undefined,
        seq: seq++,
      })
    );
    busyUntil = full.start + duration;
    // Superseded before it started: it ends where the next action comes.
    cutBy = full.skip && supersede && start >= until ? start : undefined;
    return busyUntil;
  };
  /**
   * Take out; false when the graphic refused and stays on air, with the
   * deadline it had (as in real time); `'cut'` when the takeout failed and
   * the graphic is off air (the action failed).
   */
  const out = (at: number, skip: boolean): boolean | 'cut' => {
    const placed = place({ kind: 'takeout', skip }, at);
    if (placed === undefined) return false;
    if (placed === 'cut') return 'cut';
    onAir = false;
    step = undefined;
    autoOut = undefined;
    return true;
  };
  const into = (target: number, at: number, skip: boolean) => {
    // As in real time: asked first, so a refusal refuses the play. Asked at
    // the take's start, after the takeout before it is cut short there.
    let hold: number | undefined;
    if (stepCount === 0) {
      if (supersede) cutAt(at);
      const start = supersede ? at : Math.max(at, busyUntil);
      options.reach?.(start, data, { onAir, step }, planner);
      const answer = options.hold(data);
      if (answer === null) {
        refuse(start, options.refusal?.());
        return;
      }
      hold = answer;
    }
    const end = place({ kind: 'take', step: target, skip }, at);
    if (end === undefined || end === 'cut') return;
    onAir = true;
    step = stepCount === 0 ? undefined : target;
    // As in real time: Infinity, NaN or longer than a timer can wait means
    // no auto-out; negative means at once.
    if (hold !== undefined && hold <= maxTimeout) {
      autoOut = end + Math.max(0, hold);
      deadlineFrom = { take: segments.at(-1)!, hold: Math.max(0, hold) };
    }
  };

  /** The data changes at `at` (or, `again`, is rendered again there). */
  const switchData = (
    at: number,
    requested: number,
    next: T,
    inSegment = false,
    again?: DataChange<T>['again']
  ) => {
    const change: DataChange<T> = {
      at,
      requested,
      prev: data,
      next,
      seq: seq++,
      onAir,
      step,
    };
    if (inSegment) change.inSegment = true;
    if (again) change.again = again;
    // Prepared by the update (dropped by a cut, which sets it again).
    else unprepared = false;
    dataChanges.push(change);
    data = next;
    return change;
  };
  /**
   * A play or a custom action at `at` (its entry's time): the data shown
   * prepared and rendered again first, when a cut or a refused render left
   * it unprepared, as real time's #reprepare does.
   */
  const reprepare = (at: number) => {
    if (!unprepared || (unprepared === 'cancelled' && at === until)) return;
    // A refused retry leaves the data as it was shown (#reprepare).
    if (unprepared === 'cancelled' && options.refused?.(data) === 'prepare') {
      unprepared = false;
      return;
    }
    switchData(
      supersede ? at : Math.max(at, busyUntil),
      at,
      data,
      false,
      'prepared'
    );
    unprepared = false;
  };
  /** Off air at once at `start`, showing `data`: a cut. */
  const offAir = (
    start: number,
    update: { prev: T; next: T } | undefined,
    afterReset = false
  ) => {
    const segment: Segment<T> = {
      kind: 'cut',
      start,
      data,
      skip: false,
      onAirBefore: onAir,
      stepBefore: step,
    };
    if (update) segment.update = update;
    if (afterReset) segment.afterReset = true;
    if (options.prepares) segment.unprepared = true;
    // Asked, though a cut has no length and cannot be refused, so a
    // measuring animator passes through it (and its rest state) in order.
    options.duration(segment, planner);
    segments.push(
      Object.assign(segment, { duration: 0, animated: false, seq: seq++ })
    );
    busyUntil = Math.max(busyUntil, start);
    onAir = false;
    step = undefined;
    autoOut = undefined;
    // Rendered without what prepare makes, as real time's #offAir.
    unprepared = Boolean(options.prepares);
    return segment;
  };
  /**
   * Off air at once, back to `prev`: an update refused after its first half
   * has played (and its data switched, when `switched`); `afterReset`
   * when a retake's take or its render refused, after the retake's reset.
   *
   * Invariant: this pop is the only place a change the planner made is
   * taken back, and the change it takes back is always the update's own,
   * pushed by `switchData(…, true)` just before (`inSegment`). Every other
   * change, once pushed, stays; a reader that keeps its place in
   * `dataChanges` by `seq` relies on it (tempo's planning walk, §7).
   */
  const cut = (
    update: { prev: T; next: T },
    { switched, afterReset }: { switched: boolean; afterReset: boolean }
  ) => {
    if (switched) dataChanges.pop();
    data = update.prev;
    // With `supersede`, a first half still running when the next action
    // comes ends there, as live, where that action cuts it short and the
    // refusal takes the graphic off air at its end: not at its full end.
    if (supersede) cutAt(chained());
    return offAir(chained(), update, afterReset);
  };
  const updateTo = (
    next: T,
    requested: number,
    skip: boolean,
    cancelled?: boolean
  ) => {
    const refusal = options.refused?.(next, cancelled);
    const refused = Boolean(refusal);
    const refusalError = refused ? options.refusal?.() : undefined;
    // Never inside an animation: when the one running ends.
    const at = Math.max(requested, busyUntil);
    // Off air, data the graphic refuses changes nothing. Its render
    // refusing, real time renders the old data again, unprepared.
    if (refused && !onAir) {
      const answer = refuse(at, refusalError);
      if (refusal === 'render') {
        const change = switchData(at, requested, data, false, 'refused');
        if (answer) recoveries.set(change, answer);
        unprepared = Boolean(options.prepares);
      }
      return;
    }
    if (onAir && options.update) {
      options.reach?.(at, data, { onAir, step }, planner);
    }
    const mode =
      onAir && options.update
        ? options.update(data, next, { onAir, step })
        : undefined;
    if (mode === undefined) {
      if (refused) refuse(at, refusalError);
      else {
        switchData(at, requested, next);
        if (!onAir) options.changed?.(at, next, { onAir, step }, planner);
      }
      return;
    }
    // Refused by update(): nothing changes.
    if (mode === null) {
      refuse(at, options.refusal?.());
      return;
    }
    const update = { prev: data, next };
    const first =
      mode === 'in-place'
        ? { kind: 'updateOut' as const, skip, update }
        : { kind: 'takeout' as const, skip, update };
    const placed = place(first, at);
    // Refused, or a retake's takeout that failed: off air with the old data.
    if (placed === undefined || placed === 'cut') return;
    afterFirst(next, () => {
      if (refused) {
        // As in real time, where prepare runs alongside the out or takeout:
        // refused after an animation played, off air with the old data; with
        // nothing played, nothing changes. A render refusal comes after the
        // first half in any case, and goes off air.
        const placed = segments.at(-1)!;
        // A retake resets before its render, which refuses: so the cut.
        if (placed.animated || refusal === 'render') {
          const recovery = cut(update, {
            switched: false,
            afterReset: mode === 'retake' && refusal === 'render',
          });
          // Refused where the cut takes the graphic off air.
          refuse(recovery.start, recovery.refusal ?? refusalError);
        } else {
          segments.pop();
          if (ended.length > segments.length) ended.length = segments.length;
          refuse(placed.start, refusalError);
        }
        return;
      }
      // Rendered by the second half; dropped again when it is refused.
      switchData(chained(), requested, next, true);
      // In place: the new data animates in. A retake keeps the step, the
      // deadline and the time on air.
      const second =
        mode === 'in-place'
          ? { kind: 'updateIn' as const, skip, update }
          : { kind: 'take' as const, step: step ?? 0, skip, update };
      place(second, chained());
    });
  };

  /**
   * With `supersede` and `asksUpdateFirst`: an update on air asks
   * `update()` before it cuts short the animation still running, as live
   * asks it when the update is called, if that animation can no longer
   * change: the last segment started before the update and runs past it.
   * In wait mode this includes an endless animation built at the turn,
   * even a first half (pending holds the data its second half will show).
   * Refused (true), the update does nothing: it cuts nothing short and
   * places nothing. Accepted, it runs as any update, and updateTo asks
   * again after the cut, on the page then. Asked on the page at the
   * update's time (`reach`), as live writes the frame there first. An
   * error from the hook that is not a refusal is left for that second ask,
   * as live leaves it for the update's run; `reach`'s own (a render
   * refusal, which plans again) and the animator's (`ownsError`, a stage
   * watch's) go through, as they would at the second ask.
   *
   * Not asked when the last segment starts at the update's time (a second
   * half placed skipped there, an action at the same time), which live has
   * not built by then: the update cuts it, as before. Nor when nothing
   * runs: there is nothing to cut, and updateTo asks at once, on the same
   * page (live asks then too, a second time once it runs).
   */
  const refusedFirst = (at: number, merge: () => T) => {
    if ((!onAir && !pending) || !options.update || !options.asksUpdateFirst)
      return false;
    const last = segments.at(-1);
    // In wait mode an endless animation built at this very time is
    // already playing when the update gets its turn.
    if (
      !last ||
      !(
        at < last.start + last.duration &&
        (last.start < at ||
          (waits && last.duration === Infinity && last.start === at))
      )
    ) {
      return false;
    }
    const next = merge();
    const prev = pending ? pending.data : data;
    if (JSON.stringify(next) === JSON.stringify(prev)) return false;
    options.reach?.(at, data, { onAir, step }, planner);
    try {
      if (options.update(prev, next, { onAir: true, step }) !== null)
        return false;
      refuse(at, options.refusal?.());
      return true;
    } catch (error) {
      if (options.ownsError?.(error)) throw error;
      return false;
    }
  };

  /** The next entry to plan. */
  let i = 0;
  let iterations = 0;
  let done = false;
  /** One entry, with the auto-out due before it (merged updates with it). */
  const iterate = () => {
    const { timestamp: requested, action } = entries[i]!;
    let at = requested;
    requestedAt = undefined;
    // The take-out after the hold goes first when its deadline is at or
    // before the entry's own time. An entry asked for earlier, but waiting
    // for an animation, runs first, as it is queued first in real time.
    if (autoOut !== undefined && autoOut <= at) {
      // With `supersede`, it waits for the animation running at its
      // deadline. Still running at this entry: it waits on, for this
      // action's end, unless this action moves it (a play or a stop). So
      // does an action this entry cuts short: live, its end is this
      // action's start, and what comes at its end is this action's.
      if (waits) {
        // A play or stop ahead of the deadline already moved it, unless
        // refused. Spend it here even when this take-out itself refuses.
        until = nextSkip[i]!;
        const when = turn(autoOut);
        autoOut = undefined;
        out(when, false);
      } else {
        const when = supersede ? Math.max(autoOut, busyUntil) : autoOut;
        const cut = supersede && cutBy === at && busyUntil === at;
        if (cut ? when < at : when <= at) {
          // A take-out after the hold that is refused is not tried again.
          autoOut = undefined;
          // Cut short by this entry, as live.
          until = at;
          out(when, false);
        }
      }
    }
    requestedAt = at;
    const skip = Boolean(action.params.skipAnimation);
    if (waits) {
      until = nextSkip[i + 1] ?? Infinity;
      if (!skip) at = turn(at);
      // Even a play that doesn't change the step cuts an endless take.
      if (action.type !== 'updateAction') cutAt(at);
    } else if (supersede) {
      until = entries[i + 1]?.timestamp ?? Infinity;
      if (
        action.type === 'updateAction' &&
        refusedFirst(at, () => options.merge(data, action.params.data))
      ) {
        i++;
        return;
      }
      // Every action supersedes what runs, even one that animates nothing.
      cutAt(at);
    }
    switch (action.type) {
      case 'updateAction': {
        const first = i;
        const base = pending ? pending.data : data;
        let next = options.merge(base, action.params.data);
        let skipMerged = skip;
        // On air, updates that arrive before this one can start are merged
        // into it: the newest data wins, and its skipAnimation, as in real
        // time. Not one after the auto-out deadline: the take-out is queued
        // between. Off air each update takes its own turn, as in real time
        // when it is answered before the next comes. It takes no time, so
        // none waits for another (item 351).
        const startsAt = waits ? at : Math.max(at, busyUntil);
        while (
          (supersede ? waits && !skip : onAir) &&
          entries[i + 1]?.action.type === 'updateAction' &&
          (waits
            ? entries[i + 1]!.timestamp < startsAt
            : entries[i + 1]!.timestamp <= startsAt) &&
          !(autoOut !== undefined && autoOut <= entries[i + 1]!.timestamp)
        ) {
          i++;
          const params = entries[i]!.action.params as {
            data?: unknown;
            skipAnimation?: boolean;
          };
          next = options.merge(next, params.data);
          skipMerged = Boolean(params.skipAnimation);
        }
        // At the natural end the waiting turn has already started when
        // the skip arrives. Only a turn brought forward by the skip (or
        // one behind such a turn) starts with its signal aborted.
        const drained =
          waits &&
          !skip &&
          at === until &&
          ((busyUntil !== Infinity && busyUntil > at) || cutBy === at);
        if (waits) {
          if ((skip || busyUntil === Infinity) && refusedFirst(at, () => next))
            break;
          cutAt(at);
          // An endless first half's render may have refused at the cut.
          // Apply the group to what actually remains on screen.
          if (base !== data) {
            next = data;
            for (let k = first; k <= i; k++) {
              const { params } = entries[k]!.action;
              next = options.merge(next, (params as { data?: unknown }).data);
            }
          }
        }
        if (drained && options.drainedUpdates) {
          for (let k = first; k <= i; k++) options.drainedUpdates.add(k);
        }
        if (JSON.stringify(next) !== JSON.stringify(data)) {
          const omitted = options.prepareUpdate?.(next, i, drained);
          updateTo(next, requested, skipMerged, omitted);
          if (omitted && data === next) unprepared = 'cancelled';
        } else if (unprepared === 'cancelled' && onAir) {
          reprepare(at);
        }
        break;
      }
      case 'playAction': {
        if (stepCount === 0) {
          // Played again: out and in. When the out is refused, no take, and
          // the deadline stays. The data shown prepared again first.
          if (!onAir) {
            reprepare(at);
            into(0, at, skip);
          } else if (out(at, skip) === true) {
            afterFirst(data, () => {
              reprepare(chained());
              into(0, chained(), skip);
            });
          }
          break;
        }
        // A graphic of unknown steps knows its end from the data, as in
        // real time, asked when the play's turn comes, on the page then
        // (as hold() in into()); a refusal changes nothing.
        let count: number | null = stepCount;
        if (stepCount === -1 && options.stepCountFor) {
          options.reach?.(
            supersede ? at : Math.max(at, busyUntil),
            data,
            { onAir, step },
            planner
          );
          count = options.stepCountFor(data, { onAir, step });
          if (count === null) {
            refuse(
              supersede ? at : Math.max(at, busyUntil),
              options.refusal?.()
            );
            break;
          }
        }
        const target = resolveTargetStep(step, count, action.params);
        // Going or staying on air: the data shown prepared again first.
        if (target !== undefined) reprepare(at);
        if (target === undefined) {
          if (onAir) out(at, skip);
        } else if (!onAir) {
          into(target, at, skip);
        } else if (step !== undefined && target !== step) {
          if (
            place({ kind: 'step', step: target, from: step, skip }, at) !==
            undefined
          ) {
            step = target;
          }
        }
        break;
      }
      case 'stopAction':
        // A refused stop keeps the deadline.
        if (onAir) out(at, skip);
        break;
      case 'customAction':
        reprepare(at);
        place(
          {
            kind: 'custom',
            id: action.params.id,
            payload: action.params.payload,
            skip,
          },
          at
        );
        break;
    }
    i++;
  };
  /** After the last entry: the auto-out still due. */
  const finalAutoOut = () => {
    requestedAt = undefined;
    if (autoOut !== undefined && (!waits || autoOut !== Infinity)) {
      const deadline = autoOut;
      autoOut = undefined;
      until = Infinity;
      out(
        waits
          ? turn(deadline)
          : supersede
            ? Math.max(deadline, busyUntil)
            : deadline,
        false
      );
    }
  };
  const next = () => {
    if (done) return false;
    if (i < entries.length) iterate();
    else {
      finalAutoOut();
      done = true;
    }
    iterations++;
    return true;
  };

  /** The index of the last item at or before `ms`; -1 for none. */
  const lastAt = <I>(
    items: readonly I[],
    at: (item: I) => number,
    ms: number
  ) => {
    let low = 0;
    let high = items.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (at(items[mid]!) <= ms) low = mid + 1;
      else high = mid;
    }
    return low - 1;
  };

  const dataAt = (ms: number): T => {
    const i = lastAt(dataChanges, (change) => change.at, ms);
    return i < 0 ? options.initial : dataChanges[i]!.next;
  };

  /**
   * One segment's effect on the state at `ms`: running or ended. Segments
   * never overlap (each starts when the one before ends), so only the last
   * one at or before a time can still be running.
   */
  const apply = (state: ScheduleState<T>, s: PlannedSegment<T>, ms: number) => {
    const running = ms < s.start + s.duration;
    const progress =
      s.duration === 0 ? 1 : Math.min(1, (ms - s.start) / s.duration);
    if (s.kind === 'custom') {
      state.custom = running
        ? { id: s.id!, payload: s.payload, progress }
        : undefined;
      return;
    }
    state.phaseStart = s.start;
    state.update = running ? s.update : undefined;
    if (s.kind === 'take') {
      state.onAir = true;
      // A retake's take keeps the time on air.
      if (!s.update) state.onAirSince = s.start;
      state.step = stepCount === 0 ? undefined : s.step;
      state.phase = running ? 'in' : 'on';
    } else if (s.kind === 'step') {
      state.step = s.step;
      state.phase = running ? 'step' : 'on';
    } else if (s.kind === 'updateOut' || s.kind === 'updateIn') {
      state.phase = running ? s.kind : 'on';
    } else if (s.kind === 'takeout' && s.update) {
      // A retake's takeout: the take follows at once.
      state.phase = running ? 'out' : 'on';
    } else {
      // A takeout, or a cut. The step stays shown until the takeout
      // ends, as in real time.
      if (!running) state.step = undefined;
      state.onAir = running;
      state.phase = running ? 'out' : 'off';
      if (!running) state.onAirSince = undefined;
    }
    state.progress = running ? progress : 1;
  };

  /**
   * The state after each segment has ended: stateAt() starts from the one
   * before the last segment it reaches, so a lookup is a search and one
   * step, not a walk from the start. Built as far as it is asked and never
   * again from the start: only the last segment can still change (a cut),
   * which drops its state.
   */
  const endedStates = (upTo: number) => {
    while (ended.length < upTo) {
      const state = { ...(ended.at(-1) ?? rest(options.initial)) };
      apply(state, segments[ended.length]!, Infinity);
      ended.push(state);
    }
    return ended;
  };
  const rest = (data: T): ScheduleState<T> => ({
    data,
    step: undefined,
    onAir: false,
    phase: 'off',
    progress: 1,
    phaseStart: 0,
    onAirSince: undefined,
    custom: undefined,
    update: undefined,
  });

  const stateAt = (ms: number): ScheduleState<T> => {
    const k = lastAt(segments, (s) => s.start, ms);
    const state: ScheduleState<T> =
      k > 0 ? { ...endedStates(k)[k - 1]! } : rest(options.initial);
    if (k >= 0) apply(state, segments[k]!, ms);
    state.data = dataAt(ms);
    return state;
  };

  const planner: Planner<T> = {
    segments,
    dataChanges,
    refusals,
    dataAt,
    stateAt,
    step: next,
    get done() {
      return done;
    },
    get iterations() {
      return iterations;
    },
    get next() {
      return entries[i]?.timestamp ?? Infinity;
    },
    get covered() {
      if (done) return Infinity;
      return Math.min(entries[i]?.timestamp ?? Infinity, autoOut ?? Infinity);
    },
    covers(ms: number) {
      return done || ms < this.covered;
    },
  };
  if (waits) {
    // Only a skip can cut a finite animation. An endless one may
    // still be cut by any call, even the last automatic take-out.
    planner.nextCut = () =>
      busyUntil === Infinity ? planner.covered : (nextSkip[i] ?? Infinity);
  }
  return planner;
}
