import type {
  ActionHandlers,
  DataOf,
  GraphicDescriptor,
} from '@taktful/schema';
import type { EmptyPayload, RenderCharacteristics } from 'ograf';
import { GraphicData, PayloadChecker } from './data.ts';
import {
  detachedCopy,
  imagesDecoded,
  loadBudget,
  preloadedImages,
  type ImageGivenUp,
  type LoadBudget,
  type LoadBudgetControl,
} from './dom.ts';
import type {
  Plan,
  ScheduleState,
  SegmentLengths,
  UpdateMode,
} from './plan.ts';
import {
  assertNotPromise,
  handlerOf,
  failure,
  isErrorOf,
  ok,
  played,
  refusedAction,
  thrownMessage,
  UnsupportedError,
  whileOnAirOf,
  withResult,
  type CustomParams,
  type GoToTimeParams,
  type InPlaceUpdate,
  type LoadParams,
  type PlayActionResult,
  type PlayParams,
  type RenderType,
  type ReturnPayload,
  type ScheduledAction,
  type ScheduleParams,
  type StopParams,
  type UpdateParams,
} from './protocol.ts';
import {
  ActionQueue,
  failedFinishes,
  WaitingQueue,
  type Patch,
  type ActionContext,
  type AnimationHandle,
} from './queue.ts';
import type {
  FrameState,
  PlanningPass,
  Prepared,
  Schedule,
  StretchPlanning,
} from './schedule.ts';
import { attachStage, type Stage } from './stage.ts';
import { maxTimeout, resolveTargetStep } from './steps.ts';

/**
 * What a graphic looks like, as functions the controller calls; what a
 * graphic's `setup()` returns. All optional. `R` is the type of animation
 * they return: an AnimationHandle by default, a GSAP timeline with GSAP.
 * `P` is what `prepare` hands to `render`.
 *
 * A hook refuses an action by throwing an UnsupportedError: the caller gets
 * its status code and nothing changes. A take, step, takeout or custom action
 * that refuses is also left out of a non-real-time schedule. A refusal
 * comes at the action's turn, after the animation ahead has ended or been
 * cut short (by default). An update refused before a cut leaves the
 * animation playing (see `update`). If an update on air refuses after it
 * started (`render`, `in` or the take, or `prepare` when the update has an
 * animation out), the graphic goes off air with the old data rendered. A
 * `stepCount: 0` graphic played again stays off air if its take (or
 * `hold()`) refuses after its takeout ran.
 */
export interface GraphicHooks<D extends GraphicDescriptor, R, P = unknown> {
  /**
   * Async work once, before the first render, such as loading fonts.
   * `signal` lives as long as the graphic: it aborts when `dispose()`
   * starts, before `teardown()`, or when `load()` fails. Pass it to
   * listeners (`addEventListener(…, { signal })`), fetches and timers that
   * should end with the graphic. Give its fonts `graphic.loadBudget`.
   */
  build?(signal: AbortSignal): void | Promise<void>;
  /**
   * Async work before data is shown; the result goes to `render`. Give its
   * images `graphic.loadBudget`: the one `load()` runs shares the budget
   * with `build()`, later ones wait their own timeouts.
   */
  prepare?(data: DataOf<D>, signal: AbortSignal): P | Promise<P>;
  /** Put the data into the DOM, without animating. */
  render?(data: DataOf<D>, prepared: P | undefined): void;
  /** The rest state, nothing on screen. */
  reset?(): void;
  take?(step: number, data: DataOf<D>): R | undefined;
  takeout?(data: DataOf<D>): R | undefined;
  step?(to: number, from: number, data: DataOf<D>): R | undefined;
  /**
   * New data in place, or undefined to take out and in again. It only
   * decides: animations are built in `out` and `in`, when they run. Non-real
   * time asks it again to plan and to replay, so it has no side effects.
   *
   * With whileAnimating: 'wait', consecutive waiting updates are asked
   * together at their turn, with the merged data. An update that would
   * cut an endless animation is asked before the cut even at its start.
   * A skipping update still follows the rules below.
   *
   * By default, on air, it is asked first when the update is called, so
   * a refusal cuts nothing short, if the state the update will run in can no
   * longer change: nothing is queued, or only one action runs and has built
   * its last animation (a take, a step, `in`, a retake's take, a custom
   * action's). That call runs while the page may be mid-animation: decide
   * from `prev`, `next` and `graphic.data`, `onAir` and `currentStep` (set
   * to the state the update will run in), not by reading the page. Refused
   * there, the update answers once a failure of that animation that has
   * happened already would be seen (if it has, or a newer action is called
   * before the answer, the update is queued instead, ahead of that action,
   * and asked again if it runs on air); a failure after the answer does not
   * change it. Accepted (or any other throw), the update is queued, and
   * asked again when it runs on air with changed data, with the `prev` and
   * `next` of then; a result set in the first call is dropped. So it is
   * asked twice for an update it accepts early, once for one it refuses
   * early (twice if that refusal is queued after all and runs on air).
   * With an action queued ahead, or one running that can still refuse or
   * fail, it is asked only when the update runs, once, after the update has
   * cut short what ran before it.
   *
   * With tempo, the same, with three differences. The first call comes at
   * the update's time with the frame there written first, and tempo's
   * export asks it at that time too, so it may read the page: it sees the
   * same page live and in export. A last animation that starts at the
   * update's time (an action called at the same time, an `in` or a
   * retake's take starting just then) does not count: the update cuts it
   * short and asks when it runs. The answer is not held back for a
   * failure (a tempo animation's failure is known by then).
   */
  update?(prev: DataOf<D>, next: DataOf<D>): InPlaceUpdate<R> | undefined;
  /** Ms on screen for a `stepCount: 0` graphic. */
  hold?(data: DataOf<D>): number;
  /**
   * For a `stepCount: -1` graphic: how many steps `data` has, asked at each
   * play, so a play to or past the last one is the end, as with a fixed
   * `stepCount`. `Infinity`: no end. Without it, such a graphic has no end.
   * It only decides, from the data and the state (`graphic.onAir`,
   * `graphic.currentStep`): non-real time asks it again to plan.
   */
  stepCount?(data: DataOf<D>): number;
  /**
   * An animation from the start of the take to the end of the takeout.
   * Each in-place update builds it again over the new data unless its
   * result keeps it (`whileOnAir: 'keep'`) or stops it (`whileOnAir: 'stop'`).
   */
  whileOnAir?(data: DataOf<D>): R | undefined;
  /** One handler per custom action, typed from the descriptor. */
  actions?: ActionHandlers<D, R>;
  /** Non-real time: draw the frame at `ms`. */
  seek?(ms: number): void | Promise<void>;
  /** Free resources, on `dispose()`. */
  teardown?(): void | Promise<void>;
  /**
   * After an action threw, once the controller has stopped the animations,
   * rendered the data and put the rest state back: anything more to undo.
   */
  recover?(): void;
}

/** How the controller plays animations of type `R`. */
export interface Animator<R> {
  /**
   * A handle for an animation a hook built. `role` is `'loop'` for
   * `whileOnAir()`'s, which the controller cancels when it stops or
   * restarts the loop or leaves the air; `'onAir'` for an update's `onAir()`,
   * which it cancels only when it leaves the air, and whose cancel ends
   * what the handle ever played that no newer live handle plays now (an
   * animator that knows no `'onAir'` may treat it as `'loop'`); `'takeout'`
   * for a takeout's (chained only), where an error that is not a refusal
   * (tempo: a bind error, the author's bug) takes the graphic off air at
   * once, as a takeout with no animation, and fails the action (500).
   *
   * `start`, where the animation starts: for a loop built right after a
   * take, in the same task, the take's handle; for an in-place update's
   * loop, its `onAir()` and its `in()`, what `startMark()` returned before
   * any was built. An animator that can start an animation at a time it
   * gives starts it there, as non-real time draws them, rather than as
   * late as building it (and what was built before it) took.
   */
  toHandle(
    animation: R,
    role?: 'loop' | 'onAir' | 'takeout',
    start?: AnimationHandle
  ): AnimationHandle;
  /**
   * A handle for now, given to `toHandle()` as `start`. An in-place update
   * takes one after its render, once the old loop is stopped (none is when
   * it keeps the loop), and builds its loop, its `onAir()` and then its
   * `in()` in the same task, all with it. It has
   * nothing to wait for and nothing to stop. Without it, each starts as
   * late as building it and what was built before it took (Web Animations
   * needs none: everything played in one task starts on the same frame).
   */
  startMark?(): AnimationHandle;
  /**
   * Real time, unchained (an animator without `after()`): right before a
   * hook builds an animation the action plays, in the same task as its
   * `toHandle()`: a take (a play's or a retake's, and its loop after it;
   * the loop, when there is no take hook),
   * a step, a takeout (a stop's or a retake's), an in-place update's
   * `out`, a custom action's. Not before `in`, the update's loop or its
   * `onAir()`, which `startMark()` comes before. GSAP wakes a sleeping
   * ticker here, as in `startMark()`, so building the animation runs no
   * frame that draws it part way before its handle is made. An animator
   * that chains builds inside its own pinned commands and is not called.
   */
  beforeBuild?(): void;
  /** Hooks this animator adds, such as GSAP's `rest`. */
  hookKeys?: readonly string[];
  /**
   * In `load()`, once the render type is known and accepted (the host's
   * `renderType`), before `setup()`: a promise to wait for, or undefined
   * not to wait for it. Called once per load attempt, so again on a load
   * after one that failed. Tempo imports its non-real-time code here, so a
   * real-time graphic never loads it. In non-real time the load waits
   * anyway, for its own import of the schedule and the planner, started
   * right after this is called; the two settle together, and the load
   * goes on once both have. So `host.planning` and `measuredPlan()` exist
   * from `setup()` on, not inside this promise's `.then`: make what needs
   * them at its first use. The load budget runs meanwhile. A rejection
   * (of this or of the import) fails the load before `setup()`, so the
   * element stays new and may be loaded again. `dispose()` meanwhile
   * waits for both, then ends the load (409) before `setup()`; a module
   * `import()` cannot be aborted, so a stalled request delays both
   * `load()` and `dispose()` until the browser gives up on it.
   */
  beforeSetup?(): Promise<void> | undefined;
  /**
   * Before every reset, the hooks' own `reset()` included: what the animator
   * holds that would hide the rest state (Web Animations filling forwards).
   * Not before the rest state `load()` applies right after `setup()`, when
   * it holds nothing yet: its first call is the load's reset.
   */
  clear?(): void;
  /** The rest state, when the hooks have no `reset()`. */
  reset?(): void;
  /**
   * The rest state (the hooks' `reset()`, or `reset` above) applied again
   * after a render off air that no reset follows: an update off air, and
   * the data rendered again with what `prepare` made, in real time; data
   * a non-real-time frame shows off air. Without `clear()` first, so what
   * the animator holds stays: Web Animations' fills (an animation a custom
   * action left filling), which sit above the inline rest styles. GSAP's
   * `rest()`, and a `reset()` hook, write over what an off-air custom
   * action left on the elements they name: off air is at rest. Elements
   * `render` makes anew get the rest state so. GSAP and
   * Web Animations; not tempo, whose rest animation is placed only at a
   * reset (§7).
   */
  restAfterOffAirRender?: boolean;
  /** Measure which prepares a skip cancels before accepting a schedule
   * and check repeated failures by entry index and data JSON (tempo, wait mode only). */
  checkUpdates?(repeats: ReadonlyMap<number, string>): Promise<void>;
  /** Non-real-time frames, when the hooks have no `seek()`. */
  seek?(ms: number): void | Promise<void>;
  /**
   * Non-real time, right after `seek()`: the plan the frame was drawn
   * from. `goToTime()` answers the first action at or before the time
   * sought that the plan's `refusals` hold, as live answers that action
   * (issue 1, item 82).
   */
  drawnPlan?(): Plan<unknown> | undefined;
  teardown?(): void;
  /**
   * Every render goes through this, for an animator that must see it
   * (tempo's `update()`): it calls `render` once, synchronously. `data` is
   * the data rendered.
   */
  render?(render: () => void, data: unknown): void;
  /**
   * Non-real time: a hook, a render, a bind or other code called
   * `graphic.planned()` or `graphic.stateAt()` while the animator's `seek()`
   * ran (the redraw after `setActionsSchedule()` included). `note()`
   * notes the read in the schedule and returns whether it is the first;
   * the animator calls it only while its own seek runs, so a read after
   * that seek returned, before the controller's await resumes, is a call
   * outside the seek and is not noted. Tempo makes its plan whole (§7,
   * planning in stretches).
   */
  readPlan?(note: () => boolean): void;
  /**
   * The graphic's own `reset()` goes through this, in real time too: it
   * calls `run` once, at once, and returns what it returns. In non-real time
   * tempo runs it as user code, inside its read window (§7, a read of the
   * plan), and GSAP with its state for the page put back.
   */
  userHook?<T>(run: () => T): T;
  /**
   * Non-real time only: around each call the controller makes into the
   * graphic outside the animator's own `seek()`, which guards its own:
   * `setup()`, the rest state at load, `build()`, `prepare()`, the load's
   * `render()`, a schedule's check of one, the hooks' own `seek()`, and
   * `teardown()`. For a library that keeps state for the whole page while it
   * draws (GSAP), which a hook that throws leaves behind. Not around `hold()`,
   * `stepCount()` and `update()` when `planned()` asks them outside a hook.
   *
   * It calls `run` once, at once, and returns what `run` returns, or throws
   * what it throws. Of a promise, or another object with a `then()`, it may
   * return `Promise.resolve()` instead: the controller only awaits it. A hook
   * goes on after its first `await` outside it. The controller calls it with
   * nothing else of the page's on the stack.
   *
   * It may throw before it calls `run`: the call then fails without the hook.
   * Not for `teardown()`, which has to run: `failed` is given for it alone, to
   * be called with such an error, and `run` is then called all the same. The
   * controller calls a `teardown()` that `guardHook()` didn't, unguarded.
   */
  guardHook?<T>(run: () => T, failed?: (error: unknown) => void): T;
  /**
   * Real time, for an animator that chains exactly (tempo): run `next`
   * synchronously at the effective end of `first`, with the time pinned
   * there, where the planner puts what follows; at once (at the command
   * time) when `first` has ended or is undefined; at a time when given a
   * number. Resolves with what `next` returns. With it, the controller
   * builds what follows an animation (an update's second half, a
   * takeout's rest state, a retake's take) inside `next`, and runs every
   * render through it too. With whileAnimating: 'wait', a ready
   * successor starts inside the last animation's callback.
   */
  after?<T>(
    first: AnimationHandle | number | undefined,
    next: (time: number) => T
  ): Promise<T | undefined>;
  /**
   * Plan as the live queue plays. By default a newer action cuts the
   * running animation short. With `after` (tempo), an update on air asks
   * `update()` at its time, before it cuts anything short, when what it
   * would cut can no longer change (nothing is queued, or one action runs
   * whose last animation was built before that time), and a refusal then
   * cuts nothing short, as with the other animators; the plan asks it
   * there too, on the page at the update's time. Without `after`, real
   * time and the plan ask only when the update runs, so a refused update
   * cuts short what ran before it (PlanOptions' `asksUpdateFirst`; see
   * #askUpdate and `refusals` in docs/pages/hooks.html).
   */
  supersedes?: boolean;
  /**
   * Non-real time: whether `error`, thrown out of a hook call, is the
   * animator's own (tempo's stage watch), not the hook's. Such an error is
   * never passed over as a hook's own may be: the plan's early ask of
   * `update()` (refusedFirst in plan.ts) leaves a hook's error for the
   * second ask, and throws the animator's on.
   */
  ownsError?(error: unknown): boolean;
  /** Non-real time draws `whileOnAir()` loops too: no `seek()` needed for them. */
  exportsLoops?: boolean;
  /**
   * The hooks as the controller calls them from then on: applied once in
   * `load()`, after the load's render and its reset, so a hook the
   * controller calls itself (`hold()`, the planner's `update()`) goes
   * through what this returns, as one the animator calls does. Tempo's
   * stage watch wraps them (packages/tempo-adapter/src/export.ts), and in real
   * time the GSAP adapter does, to put the current `gsap.context()` back after
   * each (packages/gsap-adapter/src/gsap.ts); both return `hooks` otherwise.
   * It may refuse the load by throwing: in non-real time tempo's does when the
   * loaded stage holds a media target's element.
   */
  wrapHooks?<H extends object>(hooks: H): H;
}

/**
 * What an animator gets from the controller: the graphic's parts it plays
 * and, for non-real time, the frame state and a measured plan. Not the
 * controller: its protocol methods are the element's.
 */
export interface AnimatorHost<D extends GraphicDescriptor, R> {
  readonly descriptor: D;
  readonly stage: HTMLDivElement;
  /** What `setup()` returned; read when needed, once `load()` has run it. */
  readonly hooks: GraphicHooks<D, R, any>;
  /** Set by `load()`. */
  readonly renderType: RenderType;
  /** What the renderer gave `load()`, its vendor keys included. */
  readonly renderCharacteristics: RenderCharacteristics;
  /**
   * Non-real time: one more at each `setActionsSchedule()`, whether it
   * succeeds or fails. Tempo keys its plan in stretches on it.
   */
  readonly scheduleVersion: number;
  /** The rest state: the hooks' `reset()`, or the animator's. */
  reset(): void;
  /**
   * Non-real time: what `onAir` and `currentStep` say while a frame is
   * drawn, as the schedule has them, for hooks that read them.
   */
  setFrameState(onAir: boolean, step: number | undefined): void;
  /**
   * Non-real time: `data` rendered, with what `prepare` made for it, and
   * off air the rest state after it (Animator.restAfterOffAirRender),
   * unless `resetFollows` (a cut, which resets right after its render).
   * `unprepared` renders without it, when a skip drained a waiting update
   * or when showing the old data again after a refusal or a failure. The
   * rest state, where it applies (off air, for an animator that asks for
   * it, no reset following), then follows even a render that throws, as in
   * real time.
   */
  showFrame(
    data: DataOf<D>,
    resetFollows?: boolean,
    unprepared?: boolean
  ): void;
  /**
   * Run `run` with `graphic.data` set to `data`, without rendering it (an
   * update's first half is built with the new data, as in real time).
   */
  withData<T>(data: DataOf<D>, run: () => T): T;
  /**
   * Non-real time: the plan with each segment's length from `measure`.
   * `pass(initial, plan)` is one planning pass: it starts from `initial`
   * (the load data) at rest and calls `plan(measure)`, measuring segments
   * in order as replay would play them. The controller prepares and checks
   * the data each segment shows before measuring it, and passes again
   * until a pass shows no data that is new. Cached until the schedule is
   * set again: the same plan object until then, and a new one after.
   * `ms` is the time a seek draws: a step after it that fails as live
   * fails its action (a hook, a render, `hold()` or `update()` throwing)
   * ends the plan there; at or before it, the error is thrown, and the
   * plan is measured again at the next call (issue 1, item 161). Without
   * `ms`, any such failure throws.
   */
  measuredPlan(
    pass: PlanningPass<DataOf<D>>,
    ms?: number
  ): Promise<Plan<DataOf<D>>>;
  /**
   * Non-real time, for an animator that plans in stretches (tempo): the
   * schedule's resumable planner and knowledge.
   */
  readonly planning: StretchPlanning<DataOf<D>>;
}

/**
 * The graphic as `setup()` and its hooks see it: what is shown, where, and
 * how it is rendered. The controller behind it also drives the protocol
 * for the element and serves animators; those parts are not here, so a
 * hook cannot start an action from inside one or change what the
 * controller tracks. At run time it is a frozen object reading from the
 * controller, not the controller.
 */
export interface Graphic<D extends GraphicDescriptor> {
  readonly descriptor: D;
  /** Where the content goes, laid out at the descriptor's resolution. */
  readonly stage: HTMLDivElement;
  /**
   * The data shown, or about to be. Changed only through the protocol.
   * While a schedule's prepares run (non-real time), it is the data of the
   * prepare called last, right only during a hook call: read after an
   * `await` in `prepare`, it may be another prepare's data. Such a read
   * warns, once per graphic, when the data may be another's: two or more
   * prepares run, or one runs and the prepare called last has settled.
   * Use prepare's `data` argument there.
   */
  readonly data: DataOf<D>;
  /** Something is on screen. True for a `stepCount: 0` graphic while it plays. */
  readonly onAir: boolean;
  /** The step shown, undefined in the start and end states. */
  readonly currentStep: number | undefined;
  readonly renderType: RenderType;
  readonly renderCharacteristics: RenderCharacteristics;
  /** Non-real time: the schedule last set, sorted by time. */
  readonly scheduled: readonly ScheduledAction[];
  /** See GraphicController.setResult(). */
  setResult(value: unknown, signal?: AbortSignal): void;
  /** See GraphicController.assetUrl(). */
  assetUrl(path: string): string;
  /**
   * One deadline for the loads of `load()`, for `loadFont()` and
   * `preloadImage()` as their `budget`: made when `load()` starts, with
   * the graphic's `loadBudgetMs`, and ended when it resolves, however it
   * ends. A font in `build()` and the images of the first `prepare()` then
   * wait that long in all, not the sum of their timeouts; the loads of a
   * later `prepare()` wait their own.
   */
  readonly loadBudget: LoadBudget;
  /**
   * Non-real time, for a `seek()` of your own: the schedule planned with
   * these animation lengths per kind of segment.
   */
  planned(lengths: SegmentLengths): Plan<DataOf<D>>;
  /** Non-real time, for a `seek()` of your own: what shows at `ms`. */
  stateAt(ms: number, lengths: SegmentLengths): ScheduleState<DataOf<D>>;
}

export interface ControllerOptions<D extends GraphicDescriptor, R> {
  /**
   * What an action does while another action's animation plays. By
   * default ('supersede') it cuts that animation short. With 'wait',
   * ready actions start at the previous animation's end, live and in
   * export. Consecutive waiting updates merge. A prepare promise can
   * delay the live start. A skip or an endless animation still allows
   * a cut. 'wait' needs tempo. Without Animator.after(), load fails.
   */
  whileAnimating?: 'supersede' | 'wait';
  /** CSS for the shadow root. */
  styles?: string;
  /** `import.meta.url` of the graphic's own module, for `assetUrl()`. */
  url: string;
  /**
   * Render into this root instead of a shadow root of the controller's own,
   * for an element that owns its root already (attached in its constructor
   * or by its base class).
   */
  root?: ShadowRoot | HTMLElement;
  /**
   * Builds the graphic's DOM in `graphic.stage` and returns its hooks. Runs
   * once in `load()`, after the render-type checks, the data merge and, in
   * non-real time, the import of the schedule and the planner and the
   * animator's `beforeSetup()`; async work goes in the `build` hook.
   */
  setup(graphic: Graphic<D>): GraphicHooks<D, R, any>;
  /**
   * Ms that the loads of `load()` given `graphic.loadBudget` wait in all,
   * counted from the start of `load()`; a number of 0 or more. Default
   * 2500, under DevTool's 3 s for `load()`. `Infinity`: each load waits
   * its own timeout.
   */
  loadBudgetMs?: number;
  /**
   * How animations are played, made from what the controller gives an
   * animator (GSAP's replays the schedule for non-real time). Default:
   * they are AnimationHandles.
   */
  animator?: (host: AnimatorHost<D, R>) => Animator<R>;
}

/** Stop an animation for good: cancel it if it can be, else finish it. */
const cancel = (handle: AnimationHandle | undefined) => {
  if (!handle) return;
  if (handle.cancel) handle.cancel();
  else handle.finish();
};

/** Once the screen has changed, a refusal needs recovery like any failure. */
const onAirFailure = (where: string, error: unknown): unknown =>
  isErrorOf(error, UnsupportedError)
    ? new Error(`${where} refused: ${thrownMessage(error)}`, { cause: error })
    : error;

/**
 * What a failed takeout throws once the graphic is off air with its data
 * rendered back and the rest state applied: `cause` is the takeout's own
 * error. #takeoutError unwraps it and records the recovery for the action
 * that failed, inside the callback the animator runs: an animator that kept
 * this could fail a later action with it.
 */
class FailedTakeout extends Error {
  constructor(cause: unknown) {
    super('A takeout failed', { cause });
  }
}

const handles: Animator<AnimationHandle> = { toHandle: (a) => a };

/** `scheduled` without a schedule: one array, as a schedule keeps one. */
const noEntries: readonly ScheduledAction[] = Object.freeze([]);

/**
 * What a seek to `ms` answers besides its frame (issue 1, item 82): the
 * refusal of the first action at or before `ms` that `plans` refused, the
 * earliest of them (by time, then as planned). A refusal with no
 * UnsupportedError (a SegmentLengths function's `null`) has no status to
 * answer, and is passed over.
 */
const refusalAt = (
  plans: readonly (Plan<unknown> | undefined)[],
  ms: number
): UnsupportedError | undefined => {
  let first: { at: number; error: UnsupportedError } | undefined;
  for (const plan of plans) {
    for (const { at, error } of plan?.refusals ?? []) {
      if (at > ms || !isErrorOf(error, UnsupportedError)) continue;
      if (!first || at < first.at) first = { at, error };
    }
  }
  return first?.error;
};

/** Why a graphic that is not loaded refuses a call. */
const notLoaded = {
  new: 'load() has not been called',
  loading: 'load() has not finished',
  failed: 'load() failed',
  disposed: 'Disposed',
  loaded: '',
} as const;

/** A takeout started, and its end chained (see #startExit). */
interface Exit<T> {
  takeout: AnimationHandle | undefined;
  done: Promise<T | undefined>;
  /** An automatic takeout starts before the queue gives it a context. */
  ctx?: ActionContext;
}

/**
 * What the running action leaves once it has built its last animation
 * (if it has one): past every hook that can refuse or fail, so only a
 * failure of that animation can still change `state` (see #askUpdate).
 */
interface Leaves<D> {
  state: FrameState<D>;
  /** The last animation, played next (#playHandle). */
  handle: AnimationHandle | undefined;
  /**
   * Set when its `finished` rejects (#passed), or when playing it fails at
   * once (a skip whose finish() throws, #playHandle).
   */
  failed: boolean;
  /**
   * Chained: the command time it was built at (the time `after` or #now
   * pinned). An update at that same time asks `update()` only when it
   * runs, as the plan has the animation start at the update and cut there.
   */
  at?: number;
}

/** The signal of a slot nothing aborts. */
const neverAborted = new AbortController().signal;

interface PrepareSignals {
  signal: AbortSignal;
  /** A second prepare for data left unprepared by a superseded action. */
  retry?: AbortSignal;
}

/** What #prepare's race resolves to when the action is superseded. */
const SUPERSEDED = Symbol('superseded');

/** Every GraphicHooks key: tsc refuses one missing or misspelt here. */
const hookKeys: readonly string[] = Object.keys({
  build: true,
  prepare: true,
  render: true,
  reset: true,
  take: true,
  takeout: true,
  step: true,
  update: true,
  hold: true,
  stepCount: true,
  whileOnAir: true,
  actions: true,
  seek: true,
  teardown: true,
  recover: true,
} satisfies Record<keyof GraphicHooks<GraphicDescriptor, unknown>, true>);

/**
 * The OGraf protocol for a graphic's element, as an object the element owns:
 * the shadow root and stage, the action queue (one action at a time, a newer
 * one skipping the older ahead), steps, data merging and checking, payload
 * checks, return payloads, the take-out of a `stepCount: 0` graphic,
 * non-real-time schedules, and the graphic's lifecycle through the hooks
 * `setup()` returns.
 *
 * Its methods `load`, `dispose`, `playAction`, `stopAction`, `updateAction`,
 * `customAction`, `goToTime` and `setActionsSchedule` are the element's. Get
 * one with `createGraphic()`, or `createTempoGraphic()`,
 * `createWaapiGraphic()` or `createGsapGraphic()` from an adapter package
 * (`@taktful/tempo-adapter`, `/waapi-adapter`, `/gsap-adapter`), or let
 * `ografElement()` or an adapter's `tempoElement()`, `waapiElement()` or
 * `gsapElement()` write the element around it.
 */
export class GraphicController<
  D extends GraphicDescriptor = GraphicDescriptor,
  R = AnimationHandle,
> {
  readonly descriptor: D;
  /** Where the content goes, laid out at the descriptor's resolution. */
  readonly stage: HTMLDivElement;

  readonly #url: string;
  readonly #setup: ControllerOptions<D, R>['setup'];
  #hooks: GraphicHooks<D, R, any> = {};
  readonly #stageControl: Stage;
  readonly #animator: Animator<R>;
  #data: DataOf<D>;
  #step: number | undefined;
  #onAir = false;
  #type: RenderType = 'realtime';
  #characteristics: RenderCharacteristics = {};
  readonly #store: GraphicData<D['schema']>;
  /** Checks the custom actions' payloads. */
  readonly #payloads: PayloadChecker;
  readonly #queue = new ActionQueue();
  readonly #waiting: WaitingQueue | undefined;
  /** Handles the waiting queue started watching inside their build. */
  readonly #playingEarly = new WeakMap<AnimationHandle, Promise<void>>();
  /**
   * A failed finish can leave an after() pending past recovery. A valid
   * cut also aborts the signal, but must still build the second half.
   */
  readonly #failed = new WeakSet<ActionContext>();
  /** Actions whose takeout failed and was recovered from (FailedTakeout). */
  readonly #recovered = new WeakSet<ActionContext>();
  /** A refused play or stop puts back the deadline it moved, before handover. */
  readonly #restoreDeadline = new WeakMap<ActionContext, () => void>();
  /** A refused play answers with the step it left, even after another play. */
  readonly #leftStep = new WeakMap<ActionContext, number | undefined>();
  /**
   * The state the running action leaves, set when it has built its last
   * animation (see #askUpdate).
   */
  #leaves: Leaves<DataOf<D>> | undefined;
  /**
   * Queues the update an early refusal holds back while it checks that the
   * running animation has not failed (see updateAction): called first by
   * any newer action, so the update keeps its place ahead of it.
   */
  #held: (() => void) | undefined;
  /** Each animation an action is playing, with that action. */
  readonly #running = new Map<AnimationHandle, ActionContext>();
  #loop: AnimationHandle | undefined;
  /**
   * In-place updates' `onAir()` animations, in the order placed: let go of
   * when the graphic leaves the air, or dropped once ended holding nothing.
   * Stopping or restarting the loop leaves them running.
   */
  #onAirs: AnimationHandle[] = [];
  #autoOut:
    | { timer: ReturnType<typeof setTimeout>; id: number; at: number }
    | undefined;
  #autoOutId = 0;
  /**
   * Chained: the auto-out deadline, in the animator's time, once the take
   * has ended; `id` is the `#autoOutId` it belongs to.
   */
  #deadline: { id: number; at: number; queued?: boolean } | undefined;
  /**
   * Chained: an action whose last animation ended before the deadline, so
   * it has nothing left to animate, though its promise (delivered after
   * the paint) has not settled yet.
   */
  #animated: ActionContext | undefined;
  #loading: Promise<unknown> = Promise.resolve();
  /**
   * Where `setResult()` puts the result of the action running now. `signal`
   * is the one the action's prepares get (see #act).
   */
  #slot: { value: unknown; signal: AbortSignal } | undefined;
  /**
   * Per action, the signal its prepares get: aborted when a newer action
   * comes, as the action's own, and when the action fails.
   */
  readonly #prepareSignals = new WeakMap<ActionContext, PrepareSignals>();
  /** The plans `planned()` gives a graphic, without the `again` changes. */
  readonly #plansRead = new WeakMap<Plan<DataOf<D>>, Plan<DataOf<D>>>();
  /** The data on screen was rendered without what `prepare` makes. */
  #unprepared = false;
  /**
   * Aborted by dispose(), or by a load() that failed after setup() ran:
   * build() gets it, and prepares outside an action race against it.
   */
  readonly #lifetime = new AbortController();
  readonly #loadBudgetMs: number;
  /** The budget of the load() running or last run; ended once it resolves. */
  #budget: LoadBudgetControl = loadBudget(Infinity);
  /** What hooks see of it: no end(), which is the controller's. */
  readonly #budgetView: LoadBudget = ((controller) =>
    Object.freeze({
      get ms() {
        return controller.#budget.ms;
      },
      remaining: () => controller.#budget.remaining(),
    }))(this);
  #disposing: Promise<ReturnPayload> | undefined;
  #nonRealTime: Promise<unknown> = Promise.resolve();
  /** `failed`: load() failed; the graphic does nothing more. */
  #state: 'new' | 'loading' | 'loaded' | 'failed' | 'disposed' = 'new';

  // Non-real time.
  #initialData: DataOf<D> | undefined;
  #lastSeek: number | undefined;
  /**
   * The plans a graphic's own `seek()` asked for (`planned()`, `stateAt()`)
   * while it ran, for the refusal goToTime() answers; undefined outside it.
   */
  #seekPlans: Plan<DataOf<D>>[] | undefined;
  /**
   * The schedule: made by a non-real-time load(), once its import of
   * schedule.ts resolves; undefined in real time, before a load and after
   * a failed import, when `planned()` answers with #noSchedule().
   */
  #schedule: Schedule<DataOf<D>> | undefined;
  /** #noSchedule()'s plan and the initial data it was made with. */
  #emptyPlan: { initial: DataOf<D>; plan: Plan<DataOf<D>> } | undefined;
  /**
   * The schedule's prepares running (#schedulePrepare), and the frame
   * state from before the first, put back after the last. `last` is the
   * token of the prepare called last, whose data `graphic.data` holds;
   * undefined once that prepare has settled.
   */
  #preparing:
    | {
        count: number;
        before: FrameState<DataOf<D>>;
        last: object | undefined;
      }
    | undefined;
  /**
   * Hook calls on the stack: the synchronous part of a prepare call, or of
   * a run with the frame state set (#inFrameState). Read by `data`.
   */
  #hookCalls = 0;
  /** `data` was read where it could be another prepare's: warned once. */
  #warnedPreparing = false;
  /** The animator's seek runs (reads of the plan are noted, §7). */
  #seeking = false;
  /**
   * Image sources a seek, load or update gave up on, skipped until a copy
   * has loaded or failed (#imagesTimedOut).
   */
  #timedOutImages = new Set<string>();
  /** Image sources warned of as given up on: once each. */
  #warnedImages = new Set<string>();

  constructor(
    host: HTMLElement,
    descriptor: D,
    options: ControllerOptions<D, R>
  ) {
    const { whileAnimating } = options;
    if (
      whileAnimating !== undefined &&
      whileAnimating !== 'supersede' &&
      whileAnimating !== 'wait'
    ) {
      throw new TypeError('whileAnimating must be "supersede" or "wait"');
    }
    if (whileAnimating === 'wait')
      this.#waiting = new WaitingQueue(() => this.#now((time) => time));
    this.descriptor = descriptor;
    this.#setup = options.setup;
    this.#url = options.url;
    this.#loadBudgetMs = options.loadBudgetMs ?? 2500;
    this.#store = new GraphicData(descriptor.schema);
    this.#payloads = new PayloadChecker(descriptor.customActions);
    this.#data = this.#store.defaults;
    this.#stageControl = attachStage(
      host,
      descriptor.resolution,
      options.styles,
      options.root
    );
    this.stage = this.#stageControl.element;
    this.#animator = options.animator
      ? options.animator(this.#host())
      : (handles as unknown as Animator<R>);
  }

  /**
   * The schedule, with the class from schedule.ts (load() imports it in
   * non-real time).
   */
  #makeSchedule(ScheduleClass: typeof Schedule): Schedule<DataOf<D>> {
    return new ScheduleClass({
      stepCount: this.descriptor.stepCount,
      initial: () => this.#initialData ?? this.#data,
      merge: (data, patch) => this.#store.merge(data, patch),
      // Off air, with `graphic.data` the data played, as in real time,
      // where a play clears onAir before it asks.
      hold: (data) =>
        this.#inFrameState({ data, onAir: false, step: undefined }, () =>
          this.#hold(data)
        ),
      // In the state the plan has at the play, as in real time.
      stepCountFor: (data, state) =>
        this.#inFrameState({ data, ...state }, () => this.#stepCountFor(data)),
      updateMode: (prev, next, state) => this.#updateMode(prev, next, state),
      prepare: (data, signal) => this.#schedulePrepare(data, signal),
      // With `graphic.data` the data checked, and the state the plan shows
      // it in, as in real time, for a render() that reads them.
      render: (data, prepared, state) =>
        this.#guard(() =>
          this.#inFrameState(state, () => this.#render(data, prepared))
        ),
      checkedPayload: (id, payload) => this.#payloads.check(id, payload),
      checkUpdates: async (repeats) => {
        this.#seeking = true;
        try {
          await this.#animator.checkUpdates?.(repeats);
        } finally {
          this.#seeking = false;
        }
      },
      redraw: async () => {
        if (this.#state === 'disposed' || this.#lastSeek === undefined) return;
        await this.#seek(this.#lastSeek);
      },
      supersedes: () => Boolean(this.#animator.supersedes),
      waits: () => !!this.#waiting,
      hasOwnSeek: () => !!this.#hooks.seek,
      // As live, where only a chained animator asks before it cuts
      // (#askUpdate).
      asksUpdateFirst: () => Boolean(this.#animator.after),
      ownsError: (error) => Boolean(this.#animator.ownsError?.(error)),
      prepares: () => Boolean(this.#hooks?.prepare),
    });
  }

  /** The schedule: non-real time, from load()'s import on. */
  get #scheduleSet(): Schedule<DataOf<D>> {
    if (!this.#schedule) {
      throw new Error(`"${this.descriptor.id}": no schedule (real time)`);
    }
    return this.#schedule;
  }

  // ------------------------------------------------------------ the state

  /**
   * The data shown, or about to be. Changed only through the protocol.
   * While a schedule's prepares run (non-real time), it is the data of the
   * prepare called last, right only during a hook call: read after an
   * `await` in `prepare`, it may be another prepare's data. Such a read
   * warns, once per graphic, when the data may be another's: two or more
   * prepares run, or one runs and the prepare called last has settled.
   * Use prepare's `data` argument there.
   */
  get data(): DataOf<D> {
    const preparing = this.#preparing;
    if (
      preparing &&
      (preparing.count >= 2 ||
        (preparing.count === 1 && preparing.last === undefined)) &&
      this.#hookCalls === 0 &&
      !this.#warnedPreparing
    ) {
      this.#warnedPreparing = true;
      console.warn(
        `"${this.descriptor.id}": graphic.data was read outside a hook call while a schedule's prepares ran together (after an await in prepare(), say); it is the data of the prepare called last, which may be another's. Use prepare's data argument`
      );
    }
    return this.#data;
  }

  /** Something is on screen. True for a `stepCount: 0` graphic while it plays. */
  get onAir(): boolean {
    return this.#onAir;
  }

  /** The step shown, undefined in the start and end states. */
  get currentStep(): number | undefined {
    return this.#step;
  }

  get renderType(): RenderType {
    return this.#type;
  }

  get renderCharacteristics(): RenderCharacteristics {
    return this.#characteristics;
  }

  /** The schedule last set, sorted by time. */
  get scheduled(): readonly ScheduledAction[] {
    return this.#schedule?.entries ?? noEntries;
  }

  // -------------------------------------------------------------- helpers

  /**
   * Unchained, right before a hook builds an animation: the animator told,
   * when there is such a hook (Animator.beforeBuild()).
   */
  #beforeBuild(hook: unknown): void {
    if (typeof hook === 'function') this.#animator.beforeBuild?.();
  }

  /** An animation a hook returned, as a handle; undefined for none. */
  #handle(
    animation: R | undefined,
    hook = 'A hook',
    role?: 'loop' | 'onAir' | 'takeout',
    start?: AnimationHandle
  ): AnimationHandle | undefined {
    if (animation === undefined || animation === null) return undefined;
    assertNotPromise(animation, `${hook} of "${this.descriptor.id}"`);
    return start === undefined
      ? this.#animator.toHandle(animation, role)
      : this.#animator.toHandle(animation, role, start);
  }

  /** Play an animation as part of the action `ctx`. */
  async #play(ctx: ActionContext, animation: R | undefined): Promise<void> {
    await this.#playHandle(ctx, this.#handle(animation));
  }

  /** Play a handle made already as part of the action `ctx`. */
  async #playHandle(
    ctx: ActionContext,
    handle: AnimationHandle | undefined
  ): Promise<void> {
    if (!handle) return;
    const early = this.#waiting && this.#playingEarly.get(handle);
    if (early) this.#playingEarly.delete(handle);
    // A whole animation may already have run in a single drain. Its
    // early wait still belongs to this context, never to the next.
    if (!this.#owns(ctx)) return early;
    this.#running.set(handle, ctx);
    const leaves = this.#leaves;
    try {
      const playing = early ?? ctx.animate(handle);
      // A skip whose finish() throws rejects this at once, before
      // `finished` says anything: seen by updateAction's check too.
      if (leaves?.handle === handle) {
        playing.then(undefined, () => {
          leaves.failed = true;
        });
      }
      await playing;
    } catch (error) {
      // Cancelling can itself deliver the pending after(). A finish that
      // resolved finished before it threw won animate's race and isn't here.
      if (this.#waiting || failedFinishes.has(ctx)) this.#failed.add(ctx);
      // Failed (a finish that threw): stopped here, since recovery and
      // dispose no longer see it. The first error is the one reported.
      try {
        cancel(handle);
      } catch {
        // Already reported.
      }
      throw error;
    } finally {
      if (this.#running.get(handle) === ctx) this.#running.delete(handle);
    }
  }

  /**
   * The result of the action running now: `result` in its return payload
   * (the spec's "Graphics-specific response object"). Call it from a hook
   * while the action runs, synchronously; from async work in `prepare`,
   * pass its signal, so the result goes only to that action. The last value
   * wins, and `undefined` clears it. A custom action handler always runs;
   * the lifecycle hooks run for whichever action needs them (a takeout for
   * a stop, a play past the last step, a retake), and not at all when the
   * action has nothing to animate. Not part of a failure: a refusal says
   * more with `new UnsupportedError(message, status, result)`. Outside an
   * action (load, non-real time) it does nothing.
   */
  setResult(value: unknown, signal?: AbortSignal): void {
    const slot = this.#slot;
    // From async work, with the signal it was given (prepare's): only into
    // its own action's result, and not once that action was superseded or
    // failed.
    if (signal && (signal.aborted || slot?.signal !== signal)) return;
    if (!slot) {
      // In real time, a call after the action ended: it would otherwise go
      // to whichever action runs next.
      if (this.#state === 'loaded' && this.#type === 'realtime') {
        console.warn(
          `"${this.descriptor.id}": setResult() outside an action is ignored; call it while the action runs`
        );
      }
      return;
    }
    slot.value = value;
  }

  /** A call into the graphic, through Animator.guardHook in export. */
  #guard<T>(run: () => T, failed?: (error: unknown) => void): T {
    return this.#type === 'non-realtime' && this.#animator.guardHook
      ? this.#animator.guardHook(run, failed)
      : run();
  }

  /** The rest state: the hooks' `reset()`, or the animator's. */
  #reset(): void {
    this.#animator.clear?.();
    this.#rest();
  }

  /**
   * The rest state without `Animator.clear()` first: right after
   * `setup()`, when the animator holds nothing yet. (Web Animations reads
   * what the graphic keeps paused at its first clear, the load's reset.)
   */
  #rest(): void {
    const reset = this.#hooks.reset;
    if (reset) {
      const call = () =>
        assertNotPromise(
          reset.call(this.#hooks),
          `reset() of "${this.descriptor.id}"`
        );
      if (this.#animator.userHook) this.#animator.userHook(call);
      else call();
    } else this.#animator.reset?.();
  }

  /**
   * After a render off air that no reset follows: the rest state again,
   * for an animator that asks (see Animator.restAfterOffAirRender).
   */
  #restAfterOffAirRender(): void {
    if (!this.#onAir && this.#animator.restAfterOffAirRender) this.#rest();
  }

  /**
   * The URL of an asset named in the data, such as a GDD `image-path`.
   * Absolute URLs, `data:` URLs and paths from the root are used as they
   * are; a relative path is resolved against the graphic's folder. Empty
   * stays empty.
   */
  assetUrl(path: string): string {
    if (!path) return '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('/')) return path;
    return new URL(path, this.#url).href;
  }

  /**
   * Take the graphic out by itself `ms` from now. Done after the take of a
   * `stepCount: 0` graphic, with `hold()`. Only a play or a stop moves or
   * cancels it: an update or a custom action leaves the deadline.
   */
  #autoOutAfter(ms: number): void {
    this.#cancelAutoOut();
    if (this.#state === 'disposed') return;
    // Infinity, NaN, or longer than a timer can wait (24.8 days): no
    // auto-out. Negative: at once, as 0.
    if (!(ms <= maxTimeout)) return;
    ms = Math.max(0, ms);
    const id = this.#autoOutId;
    const timer = setTimeout(() => {
      if (this.#autoOut?.id !== id) return;
      this.#autoOut = undefined;
      // Queued like any action. A play or stop queued before it runs moves
      // the deadline, and this take-out then does nothing.
      void this.#act(
        false,
        async (ctx) => {
          if (this.#autoOutId !== id || !this.#onAir) return ok();
          await this.#exit(ctx);
          this.#onAir = false;
          this.#step = undefined;
          return ok();
        },
        // Behind what is queued, without cutting it short: nobody asked.
        { supersede: false }
      );
    }, ms);
    this.#autoOut = { timer, id, at: Date.now() + ms };
  }

  /**
   * Run a play or a stop, which moves the auto-out deadline: cancelled
   * first, and put back if the action refuses while the graphic stays on.
   */
  async #movingDeadline<T>(
    ctx: ActionContext,
    action: () => Promise<T>
  ): Promise<T> {
    const at = this.#autoOut?.at;
    const deadline = this.#deadline;
    this.#cancelAutoOut();
    const restore = () => {
      if (!this.#onAir) return;
      // A deadline already in the queue keeps its place on refusal.
      if (deadline?.queued) this.#deadline = deadline;
      else if (deadline) this.#deadlineAt(deadline.at);
      else if (at !== undefined)
        this.#autoOutAfter(Math.max(0, at - Date.now()));
    };
    if (this.#waiting) this.#restoreDeadline.set(ctx, restore);
    try {
      return await action();
    } catch (error) {
      if (this.#owns(ctx) && isErrorOf(error, UnsupportedError)) restore();
      throw error;
    }
  }

  // --------------------------------------- chained (tempo, real time)

  /**
   * Real time with an animator that chains exactly (`after`, tempo): what
   * follows an animation is built at its end, inside `after`, and every
   * render runs outside the player's frame window.
   */
  get #chained(): boolean {
    return Boolean(this.#animator.after) && this.#type === 'realtime';
  }

  /**
   * Chained: run `fn` now, at the command time, outside the frame window,
   * with the frame at that time written first, so a hook in it reads the
   * page as export does. Every hook that builds an animation, and the play
   * of what it built, runs in one such call (or in an `after`). Resolves
   * with what `fn` returns; undefined when the player is disposed first.
   */
  #now<T>(fn: (time: number) => T): Promise<T | undefined> {
    return this.#animator.after!(undefined, fn);
  }

  #owns(ctx: ActionContext): boolean {
    return !this.#waiting || this.#waiting.owns(ctx);
  }

  #commit(ctx: ActionContext, onAir: boolean, step?: number): void {
    if (!this.#owns(ctx)) return;
    this.#onAir = onAir;
    this.#step = step;
  }

  /** Commit the screen once, leaving only the answer to the promise tail. */
  #handover(
    ctx: ActionContext,
    time: number,
    state = this.#frameState()
  ): void {
    if (!this.#waiting || !this.#owns(ctx) || this.#failed.has(ctx)) return;
    this.#commit(ctx, state.onAir, state.step);
    const last = this.#leaves?.handle;
    if (last && this.#running.get(last) === ctx) this.#running.delete(last);
    this.#leftStep.set(ctx, state.step);
    this.#waiting.handover(time);
  }

  /** The error of `ctx`: a FailedTakeout's own, its recovery recorded. */
  #takeoutError(ctx: ActionContext, thrown: unknown): unknown {
    if (!isErrorOf(thrown, FailedTakeout)) return thrown;
    this.#recovered.add(ctx);
    return thrown.cause;
  }

  /**
   * A first build can refuse without placing anything at this time, or its
   * takeout fail to start: the graphic is then off air already. The next
   * action starts here either way. Another error hands nothing over, as
   * #settle must recover from it first.
   */
  #first<T>(ctx: ActionContext, build: () => T): T {
    try {
      return build();
    } catch (thrown) {
      const error = this.#takeoutError(ctx, thrown);
      if (
        this.#waiting &&
        (isErrorOf(error, UnsupportedError) || this.#recovered.has(ctx)) &&
        this.#owns(ctx)
      ) {
        // Does nothing once off air, as after a failed takeout.
        this.#restoreDeadline.get(ctx)?.();
        // Inside a pin this runs before the enclosing callback returns.
        this.#now((time) => this.#handover(ctx, time)).catch(console.error);
      }
      throw error;
    }
  }

  #build<T>(
    ctx: ActionContext,
    fn: (time: number) => T
  ): Promise<T | undefined> {
    return this.#now((time) => this.#first(ctx, () => fn(time)));
  }

  /**
   * The default queue waits for after() first, even if finished rejects.
   * Only a thrown finish() breaks that wait. A successful cut still needs
   * the callback, even though ActionContext has stopped waiting already.
   */
  #afterOrFailedFinish<T>(
    ctx: ActionContext,
    after: Promise<T>,
    playing: Promise<void>
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      after.then(resolve, reject);
      playing.catch((error: unknown) => {
        if (failedFinishes.has(ctx)) reject(error);
      });
    });
  }

  /**
   * Chained: play `first` while preparing; once prepared, build what
   * follows with `second` at `first`'s effective end, or at once if it has
   * ended by then (a late `prepare`), so it starts where the planner puts
   * it. Resolves with what `second` returns.
   */
  async #halves<P, T>(
    ctx: ActionContext,
    first: AnimationHandle | undefined,
    preparing: Promise<P> | { ready: P },
    second: (prepared: P, time: number) => T
  ): Promise<T | undefined> {
    const playing = this.#playHandle(ctx, first);
    // Awaited below; a failure meanwhile is the action's either way.
    playing.catch(() => undefined);
    const prepared =
      'ready' in preparing
        ? preparing.ready
        : await Promise.race([preparing, playing.then(() => preparing)]);
    const built = this.#animator.after!(first, (time) => {
      if (!this.#waiting && this.#failed.has(ctx)) return;
      // Cutting an endless second half here must not finish the first
      // again while its finished promise is still being delivered.
      if (this.#waiting) {
        // Only a failure can retire this turn before the second half.
        if (this.#failed.has(ctx)) return;
        if (first) ctx.release(first);
      }
      return second(prepared, time);
    });
    // A failed finish may leave the handle's after() pending forever.
    if (this.#waiting) return (await Promise.all([built, playing]))[0];
    const result = await this.#afterOrFailedFinish(ctx, built, playing);
    await playing;
    return result;
  }

  /**
   * Chained: the takeout started, and at its end the loop let go of, the
   * rest state, and `then` (a stepCount 0 graphic's take played again).
   */
  #startExit<T>(
    ctx?: ActionContext,
    at?: number,
    then?: (time: number) => T
  ): Exit<T> {
    const takeout = this.#takeout(this.#data);
    let exit: Exit<T> | undefined;
    const done = this.#animator.after!(takeout, (time) => {
      const owner = ctx ?? exit?.ctx;
      if (!this.#waiting && owner && this.#failed.has(owner)) return;
      if (this.#waiting && ctx) {
        if (!this.#owns(ctx) || this.#failed.has(ctx)) return;
        if (takeout) ctx.release(takeout);
      }
      this.#stopLoop();
      this.#reset();
      if (then) return ctx ? this.#first(ctx, () => then(time)) : then(time);
      if (ctx && this.#waiting)
        this.#handover(ctx, time, {
          ...this.#frameState(),
          onAir: false,
          step: undefined,
        });
      return undefined;
    });
    // Awaited by #finishExit.
    done.catch(() => undefined);
    if (this.#waiting && ctx && this.#owns(ctx) && at !== undefined) {
      this.#watchEndless(takeout, { ...this.#frameState(), onAir: !!then }, at);
    }
    exit = { takeout, done };
    return exit;
  }

  /**
   * Chained: the takeout of `data` (the data shown) as a handle. One whose
   * handle fails to build with an Error that is not a refusal (a tempo
   * bind error, one thrown by a function value or a getter, a hook that
   * returned a promise) is a takeout with no animation: off air at once, at the
   * time pinned now, showing `data`, and the error thrown on in a
   * FailedTakeout, as a failure (logged, 500) that needs no recovery. The
   * planner has a `cut` there, and in the waiting queue the next action
   * starts there (#first, once the caller has undone what it changed). A
   * refusal (an UnsupportedError from the hook, or from a function value as
   * the handle is built) leaves the graphic on air.
   */
  #takeout(data: DataOf<D>): AnimationHandle | undefined {
    const animation = this.#hooks.takeout?.(data);
    try {
      return this.#handle(animation, 'The takeout hook', 'takeout');
    } catch (error) {
      if (isErrorOf(error, UnsupportedError) || !isErrorOf(error, Error)) {
        throw error;
      }
      try {
        this.#offAir(data);
      } catch (again) {
        // The action answers with this one: the first is only logged.
        console.error(error);
        throw again;
      }
      throw new FailedTakeout(error);
    }
  }

  /** Chained: wait for an exit #startExit started, as part of `ctx`. */
  async #finishExit<T>(
    ctx: ActionContext,
    exit: Exit<T>
  ): Promise<T | undefined> {
    exit.ctx = ctx;
    const playing = this.#playHandle(ctx, exit.takeout);
    if (this.#waiting) return (await Promise.all([exit.done, playing]))[0];
    try {
      return await this.#afterOrFailedFinish(ctx, exit.done, playing);
    } finally {
      await playing;
    }
  }

  /**
   * Chained: the take built with its loop, and for a stepCount 0 graphic
   * the auto-out deadline set from the take's end, synchronously.
   */
  #buildTake(step: number, ctx: ActionContext): AnimationHandle | undefined {
    // Asked before the take, so a hold() that refuses does so while
    // nothing has changed.
    const hold =
      this.descriptor.stepCount === 0 ? this.#hold(this.#data) : undefined;
    const take = this.#handle(this.#hooks.take?.(step, this.#data));
    this.#startLoopAfter(take);
    if (hold === undefined) return take;
    this.#cancelAutoOut();
    // Infinity, NaN, or longer than a timer can wait: no auto-out, as
    // unchained. Negative: at once, as 0.
    if (this.#state === 'disposed' || !(hold <= maxTimeout)) return take;
    const id = this.#autoOutId;
    this.#animator.after!(take, (end) => {
      if (this.#autoOutId === id) this.#deadlineAt(end + Math.max(0, hold));
    }).catch(console.error);
    this.#autoOutAfterAction(ctx, take);
    return take;
  }

  /**
   * Chained: the auto-out deadline at `at`. Then the graphic goes out if
   * no action runs; otherwise at the end of the action running past it
   * (#autoOutAfterAction, #autoOutCatchUp).
   */
  #deadlineAt(at: number): void {
    const id = this.#autoOutId;
    this.#deadline = { id, at };
    const deadline = this.#deadline;
    this.#animator.after!(at, () => {
      if (this.#waiting) {
        if (this.#deadline !== deadline) return;
        deadline.queued = true;
        void this.#act(
          false,
          async (ctx) => {
            this.#cancelAutoOut();
            await this.#exit(ctx);
            this.#commit(ctx, false);
            return ok();
          },
          { supersede: false, at, current: () => this.#deadline === deadline }
        );
        return;
      }
      // Nothing runs, or only an action whose last animation ended before
      // this (in the same drain, when one frame reaches both).
      if (
        this.#autoOutId === id &&
        (this.#queue.size === 0 || this.#queue.isOnly(this.#animated))
      ) {
        this.#autoOutNow();
      }
    }).catch(console.error);
  }

  /**
   * Chained, stepCount 0: when `handle`, the last animation of the action
   * `ctx`, ends at or after the auto-out deadline, the graphic goes out
   * right then, unless a newer action came meanwhile.
   */
  #autoOutAfterAction(
    ctx: ActionContext,
    handle: AnimationHandle | undefined
  ): void {
    if (this.#waiting || this.descriptor.stepCount !== 0 || !handle) return;
    this.#animator.after!(handle, (end) => {
      const deadline = this.#deadline;
      if (deadline?.id !== this.#autoOutId || ctx.signal.aborted) return;
      if (end >= deadline.at) this.#autoOutNow();
      else this.#animated = ctx;
    }).catch(console.error);
  }

  /**
   * Chained: after an action, the auto-out if its deadline passed while
   * the action ran and nothing took the graphic out at its last
   * animation's end (an action with no animation, or a refused one).
   */
  #autoOutCatchUp(): void {
    if (this.#waiting) return;
    const deadline = this.#deadline;
    if (!deadline) return;
    this.#animator.after!(undefined, (time) => {
      if (
        this.#deadline === deadline &&
        deadline.id === this.#autoOutId &&
        time >= deadline.at &&
        this.#queue.size <= 1
      ) {
        this.#autoOutNow();
      }
    }).catch(console.error);
  }

  /**
   * Chained: the take-out after the hold, its takeout started now (at the
   * pinned time), and queued like any action behind what runs, without
   * cutting it short. A play or a stop that comes meanwhile finishes it.
   */
  #autoOutNow(): void {
    this.#deadline = undefined;
    this.#autoOutId++;
    let exit: Exit<unknown>;
    try {
      exit = this.#startExit();
    } catch (error) {
      // As an action that did: refused, the graphic stays on air (400);
      // failed, it is off air already (a takeout that did not bind went
      // off air in #takeout) or the failure takes it off air (500).
      void this.#act(
        false,
        (ctx) => Promise.reject(this.#takeoutError(ctx, error)),
        { supersede: false }
      );
      return;
    }
    void this.#act(
      false,
      async (ctx) => {
        await this.#finishExit(ctx, exit);
        this.#onAir = false;
        this.#step = undefined;
        return ok();
      },
      { supersede: false }
    );
  }

  /**
   * Render `data`, through the animator's `render` if it has one; a
   * render() that returns a Promise fails clearly.
   */
  #render(data: DataOf<D>, prepared: unknown): void {
    const render = () =>
      assertNotPromise(
        this.#hooks.render?.(data, prepared),
        `render() of "${this.descriptor.id}"`
      );
    if (this.#animator.render) this.#animator.render(render, data);
    else render();
  }

  /**
   * `prepare` for an action. Once the action is superseded, or has failed
   * while the prepare runs (the first half of an update on air failed), it
   * prepared nothing, whatever the hook does: it is not waited for (a
   * prepare that ignores the signal would hold up every action behind it,
   * and dispose), and what it resolves to is not used (a preload cut short
   * resolves as if the image failed). A rejection after that is not a
   * failure.
   */
  async #prepare(data: DataOf<D>, ctx: ActionContext): Promise<unknown> {
    const signal = this.#prepareSignals.get(ctx)!.signal;
    const { prepared, aborted } = await this.#prepareWith(data, signal);
    // Rendered without what prepare makes: the next action prepares it. Only
    // while this action runs: one that already failed has set the flag in
    // its recovery, which a late prepare must not clear.
    if (this.#slot?.signal === signal) this.#unprepared = aborted;
    return prepared;
  }

  /**
   * `prepare(data, signal)`, raced against `signal`: once it aborts, nothing
   * waits for the hook, and what it resolves or rejects with is not used.
   * With `settledFirst`, what it settled with before the abort is used,
   * though the signal aborted before the race was read: a value returned
   * at once, or a promise whose settling ran before the abort. Not one
   * settled in the abort itself (the hook's own abort listener runs before
   * the race's, so what it resolves or rejects there would win the race).
   */
  #prepareWith(
    data: DataOf<D>,
    signal: AbortSignal,
    settledFirst = false
  ): Promise<{ prepared: unknown; aborted: boolean }> {
    const waiting = this.#racePrepare(data, signal, settledFirst);
    this.#probePrepare(waiting);
    return waiting;
  }

  // Test only. ografLiveEqualsExport moves its manual clock on once the
  // action's prepares and the wait for the rendered images are over.
  #probePrepare(waiting: Promise<unknown>): void {
    const probe = (this.#characteristics as { v_prepareProbe?: unknown })
      .v_prepareProbe;
    if (typeof probe === 'function') probe(waiting);
  }

  #invokePrepare(
    prepare: NonNullable<GraphicHooks<D, R, unknown>['prepare']>,
    data: DataOf<D>,
    signal: AbortSignal
  ) {
    preloadedImages.set(signal, []);
    return this.#guard(() => {
      this.#hookCalls++;
      try {
        return prepare(data, signal);
      } finally {
        this.#hookCalls--;
      }
    });
  }

  /**
   * At a waiting turn, keep the pin through a synchronous prepare. Only
   * a promise needs the abort race and a fresh command when it settles.
   */
  #prepareTurn(
    data: DataOf<D>,
    ctx: ActionContext,
    signal = this.#prepareSignals.get(ctx)!.signal
  ) {
    const prepare = this.#hooks.prepare;
    const ready = ({
      prepared,
      aborted,
    }: {
      prepared: unknown;
      aborted: boolean;
    }) => {
      this.#unprepared = aborted;
      return { prepared, aborted };
    };
    if (!prepare || signal.aborted)
      return ready({ prepared: undefined, aborted: !!prepare });
    const returned = this.#invokePrepare(prepare, data, signal);
    if (typeof (returned as PromiseLike<unknown> | null)?.then !== 'function')
      return ready({
        prepared: signal.aborted ? undefined : returned,
        aborted: signal.aborted,
      });
    const waiting = this.#racePrepare(data, signal, false, { returned });
    this.#probePrepare(waiting);
    return waiting.then(ready);
  }

  /** #prepareWith's race. */
  async #racePrepare(
    data: DataOf<D>,
    signal: AbortSignal,
    settledFirst: boolean,
    started?: { returned: unknown }
  ): Promise<{ prepared: unknown; aborted: boolean }> {
    let returned: unknown;
    if (started) returned = started.returned;
    else {
      const prepare = this.#hooks.prepare;
      if (!prepare) return { prepared: undefined, aborted: false };
      if (signal.aborted) return { prepared: undefined, aborted: true };
      returned = this.#invokePrepare(prepare, data, signal);
    }
    const work = Promise.resolve(returned);
    let before =
      typeof (returned as PromiseLike<unknown> | null)?.then !== 'function';
    // Ahead of the race's own: run by the time the race is read.
    const note = () => void (before = !signal.aborted);
    if (!before) work.then(note, note);
    // Settles later than the race when aborted; nothing waits for it.
    work.catch(() => undefined);
    let onAbort!: () => void;
    const aborted = new Promise<typeof SUPERSEDED>((resolve) => {
      onAbort = () => resolve(SUPERSEDED);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    if (started && signal.aborted) onAbort();
    const unused = () => signal.aborted && !(settledFirst && before);
    try {
      const result = await Promise.race([work, aborted]);
      return result === SUPERSEDED || unused()
        ? { prepared: undefined, aborted: true }
        : { prepared: result, aborted: false };
    } catch (error) {
      if (unused()) return { prepared: undefined, aborted: true };
      throw error;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  #cancelAutoOut(): void {
    this.#autoOutId++;
    if (this.#autoOut) clearTimeout(this.#autoOut.timer);
    this.#autoOut = undefined;
    this.#deadline = undefined;
  }

  /**
   * `start`: where the loop starts (Animator.toHandle()); `'mark'` for the
   * animator's startMark(), taken once the old loop is stopped (an in-place
   * update's). Returns the start it used, for the update's `in`.
   */
  #startLoop(start?: AnimationHandle | 'mark'): AnimationHandle | undefined {
    // The hook's loop only: updates' onAir() animations run on.
    this.#releaseLoop();
    const from = start === 'mark' ? this.#animator.startMark?.() : start;
    const loop = this.#handle(
      this.#hooks.whileOnAir?.(this.#data),
      'whileOnAir()',
      'loop',
      from
    );
    if (loop) {
      this.#loop = loop;
      loop.finished.catch((error: unknown) => {
        // Stopped or replaced by the controller (its cancel may reject with
        // an AbortError): no failure.
        if (this.#loop !== loop) return;
        // Disposing: reported; dispose() stops it.
        if (this.#state !== 'loaded') {
          console.error(error);
          return;
        }
        // A failure, as an action's (off air, recovered, reported): queued
        // behind what runs, without cutting it short, so it does not race
        // it. It stays the loop until then; an action that stops or
        // replaces it meanwhile (a stop, a retake, an in-place update, a
        // failure) has dealt with it, and its own outcome stands: the error
        // is only reported.
        // A loop that refuses once on air (an UnsupportedError) fails as
        // well: thrown as is, #settle would read it as a refusal, which
        // neither recovers nor reports.
        const failure = onAirFailure('whileOnAir()', error);
        void this.#act(
          false,
          async () => {
            if (this.#loop === loop) throw failure;
            console.error(error);
            return ok();
          },
          { supersede: false }
        );
      });
    }
    return from;
  }

  /**
   * Start the loop after the take's handle is made; if it fails, cancel the
   * take. The take's handle comes first, so its animations are the take's
   * before the loop's handle is made (a whileOnAir() that returns
   * getAnimations() would list them), and the animator gets it to start
   * the loop where the take starts (Animator.toHandle()); an in-place
   * update has no take, and gives `'mark'` (see #startLoop) instead. A
   * refusal here is a failure: building the take may have changed the
   * screen already (a CSS transition applies its change when built), so
   * "nothing changed" would not hold; the controller recovers instead.
   */
  #startLoopAfter(
    take: AnimationHandle | undefined,
    start: AnimationHandle | 'mark' | undefined = take
  ): AnimationHandle | undefined {
    try {
      return this.#startLoop(start);
    } catch (error) {
      cancel(take);
      throw onAirFailure('whileOnAir()', error);
    }
  }

  /**
   * What plays on air let go of: the loop, then updates' onAir()s. Every
   * one is cancelled though an earlier cancel() throws; the first error is
   * then thrown on, as a loop's alone was.
   */
  #stopLoop() {
    const errors: unknown[] = [];
    try {
      this.#releaseLoop();
    } catch (error) {
      errors.push(error);
    }
    const onAirs = this.#onAirs;
    this.#onAirs = [];
    for (const handle of onAirs) {
      try {
        cancel(handle);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      for (const error of errors.slice(1)) console.error(error);
      throw errors[0];
    }
  }

  /** The hook's loop let go of. */
  #releaseLoop() {
    // Cleared first, so a handle that throws is not cancelled again.
    const loop = this.#loop;
    this.#loop = undefined;
    cancel(loop);
  }

  /**
   * An in-place update's second half, after its render and before its
   * `in()`: the loop restarted, kept or stopped, then the update's
   * `onAir()`, all at one start (Animator.startMark(), taken after
   * releasing the old loop on a restart or stop). Returns
   * that start, for `in()`, and the `onAir()` handle. Either one failing
   * to build (a throw, a refusal, tempo's bind) fails the update, as after
   * a take.
   */
  #onAirAfterRender(inPlace: InPlaceUpdate<R>): {
    start: AnimationHandle | undefined;
    onAir: AnimationHandle | undefined;
  } {
    const where = `update() of "${this.descriptor.id}"`;
    const mode = whileOnAirOf(inPlace, where);
    if (mode === 'stop') this.#releaseLoop();
    const start =
      mode === 'restart'
        ? this.#startLoopAfter(undefined, 'mark')
        : this.#animator.startMark?.();
    if (!inPlace.onAir) return { start, onAir: undefined };
    let handle: AnimationHandle | undefined;
    try {
      handle = this.#handle(
        inPlace.onAir(),
        'update().onAir()',
        'onAir',
        start
      );
    } catch (error) {
      throw onAirFailure('update().onAir()', error);
    }
    if (handle) this.#ownOnAir(handle);
    return { start, onAir: handle };
  }

  /**
   * Under the update's `skipAnimation`, its `onAir()` at its end, as the
   * update's own animations, when it ends by itself
   * (AnimationHandle.ends()); an endless one, or one whose handle can't
   * say, plays on (issue 1, item 149). Not for an update a newer action
   * cuts short: its `onAir()` runs on, as the plan has it (Segment's
   * `skipAnimation`). Before `in` is played, so a finish that throws fails
   * the update as a skipped `in` would.
   */
  #finishOnAir(ctx: ActionContext, handle: AnimationHandle | undefined) {
    if (!handle || !ctx.skipAnimation || handle.ends?.() !== true) return;
    handle.finish();
  }

  /**
   * An update's onAir() handle, kept until what plays on air is let go of.
   * Dropped sooner once it ends holding nothing (AnimationHandle.holds()).
   * Its failure is the graphic's, as the loop's.
   */
  #ownOnAir(handle: AnimationHandle): void {
    this.#onAirs.push(handle);
    const owned = () => this.#onAirs.includes(handle);
    handle.finished.then(
      () => {
        if (owned() && handle.holds?.() === false) {
          this.#onAirs = this.#onAirs.filter((h) => h !== handle);
        }
      },
      (error: unknown) => {
        // Let go of by the controller (a cancel may reject): no failure.
        if (!owned()) return;
        if (this.#state !== 'loaded') {
          console.error(error);
          return;
        }
        // As the loop's failure (#startLoop): queued behind what runs, and
        // only reported when an action let go of it meanwhile; a refusal
        // fails too.
        const failure = onAirFailure('update().onAir()', error);
        void this.#act(
          false,
          async () => {
            if (owned()) throw failure;
            console.error(error);
            return ok();
          },
          { supersede: false }
        );
      }
    );
  }

  /**
   * Data a superseded action rendered without what `prepare` makes is
   * prepared and rendered again by the next action that shows it (a play,
   * a custom action, an update that keeps the data), so what goes or stays
   * on air is prepared. A stop does not wait for it.
   */
  #reprepare(ctx: ActionContext): Promise<void> | undefined {
    const pinned = this.#waiting?.pinned;
    if (!this.#unprepared) return pinned ? undefined : Promise.resolve();
    // A signal of its own that follows the action's, and a result slot of
    // its own while it runs: the data is an earlier action's, so a result
    // set from this prepare, with its signal or without, goes nowhere.
    const own = new AbortController();
    const signals = this.#prepareSignals.get(ctx)!;
    signals.retry = own.signal;
    const action = signals.signal;
    if (action.aborted) own.abort();
    action.addEventListener('abort', () => own.abort(), { once: true });
    const slot = this.#slot;
    this.#slot = { value: undefined, signal: own.signal };
    const refused = (error: unknown) => {
      // Data the graphic now refuses stays as it was shown.
      if (!isErrorOf(error, UnsupportedError)) throw error;
      this.#unprepared = false;
    };
    const render = (prepared: unknown) => {
      this.#render(this.#data, prepared);
      this.#restAfterOffAirRender();
    };
    const later = async (
      waiting: Promise<{ prepared: unknown; aborted: boolean }>
    ) => {
      try {
        const { prepared, aborted } = await waiting;
        this.#unprepared = aborted;
        if (!aborted) {
          if (this.#chained) await this.#now(() => render(prepared));
          else render(prepared);
        }
      } catch (error) {
        refused(error);
      } finally {
        this.#slot = slot;
      }
    };
    if (!pinned) return later(this.#prepareWith(this.#data, own.signal));
    // A synchronous retry after a refusal still belongs to this pin.
    let asyncRetry = false;
    try {
      const result = this.#prepareTurn(this.#data, ctx, own.signal);
      if (result instanceof Promise) {
        asyncRetry = true;
        return later(result);
      }
      if (!result.aborted) render(result.prepared);
    } catch (error) {
      refused(error);
    } finally {
      if (!asyncRetry) this.#slot = slot;
    }
  }

  /** `hold(data)`, 5000 ms without the hook. */
  #hold(data: DataOf<D>): number {
    const hold = this.#hooks.hold?.(data);
    assertNotPromise(hold, `hold() of "${this.descriptor.id}"`);
    return hold ?? 5000;
  }

  /**
   * The step count a play goes by: the descriptor's, or for `stepCount: -1`
   * the `stepCount(data)` hook's (-1, no end, without it). A count that is
   * not a whole number of 0 or more, or Infinity, fails (500).
   */
  #stepCountFor(data: DataOf<D>): number {
    const { stepCount } = this.descriptor;
    if (stepCount !== -1 || !this.#hooks.stepCount) return stepCount;
    const count: unknown = this.#hooks.stepCount(data);
    const where = `stepCount() of "${this.descriptor.id}"`;
    assertNotPromise(count, where);
    if (count === Infinity) return -1;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
      throw new TypeError(
        `${where} returned ${String(count)}: a whole number of 0 or more, or Infinity`
      );
    }
    return count;
  }

  /** `update(prev, next)`; one that returns a Promise fails clearly. */
  #update(prev: DataOf<D>, next: DataOf<D>): InPlaceUpdate<R> | undefined {
    const update = this.#hooks.update?.(prev, next);
    const where = `update() of "${this.descriptor.id}"`;
    assertNotPromise(update, where);
    // A bad whileOnAir fails here, before out(), live as in the plan.
    if (update) whileOnAirOf(update, where);
    return update;
  }

  #handlerFor(id: string) {
    return handlerOf<(payload: unknown, data: DataOf<D>) => R | undefined>(
      this.#hooks.actions,
      id
    );
  }

  // ------------------------------------------------------ the action steps

  /** Animate to `step`, from the start state when `from` is undefined. */
  async #enter(step: number, from: number | undefined, ctx: ActionContext) {
    // Built, the last animation: the play leaves the graphic on air there.
    const passed = (handle: AnimationHandle | undefined, at?: number) =>
      this.#passed(
        ctx,
        handle,
        {
          onAir: true,
          step: this.descriptor.stepCount === 0 ? undefined : step,
        },
        at
      );
    if (this.#chained) {
      const handle = await this.#build(ctx, (time) => {
        let handle: AnimationHandle | undefined;
        if (from === undefined) handle = this.#buildTake(step, ctx);
        else {
          handle = this.#handle(this.#hooks.step?.(step, from, this.#data));
          this.#autoOutAfterAction(ctx, handle);
        }
        passed(handle, time);
        return handle;
      });
      await this.#playHandle(ctx, handle);
      return;
    }
    if (from !== undefined) {
      this.#beforeBuild(this.#hooks.step);
      const handle = this.#handle(this.#hooks.step?.(step, from, this.#data));
      passed(handle);
      await this.#playHandle(ctx, handle);
      return;
    }
    // Asked before the take, so a hold() that refuses (throws) does so
    // while nothing has changed.
    const hold =
      this.descriptor.stepCount === 0 ? this.#hold(this.#data) : undefined;
    // Built first: a take that refuses (throws) starts nothing.
    // The take, or with none the loop, is the first the play builds.
    this.#beforeBuild(this.#hooks.take ?? this.#hooks.whileOnAir);
    const take = this.#handle(this.#hooks.take?.(step, this.#data));
    this.#startLoopAfter(take);
    passed(take);
    await this.#playHandle(ctx, take);
    // Even when a newer action cut the take short: that action runs after
    // this one and moves the deadline if it is a play or a stop.
    if (hold !== undefined) this.#autoOutAfter(hold);
  }

  /** Animate out, then the rest state. */
  async #exit(ctx: ActionContext) {
    if (this.#chained) {
      const exit = await this.#build(ctx, (time) => this.#startExit(ctx, time));
      if (exit) await this.#finishExit(ctx, exit);
      return;
    }
    this.#beforeBuild(this.#hooks.takeout);
    const takeout = this.#hooks.takeout?.(this.#data);
    await this.#play(ctx, takeout);
    this.#stopLoop();
    this.#reset();
  }

  /**
   * An update off air: `next` rendered, or `prev` again when render()
   * refuses, and the rest state after it (see #restAfterOffAirRender).
   */
  #renderOffAir(prev: DataOf<D>, next: DataOf<D>, prepared: unknown): void {
    try {
      this.#render(next, prepared);
    } catch (error) {
      // Refused: the old data shown again, as on air.
      if (isErrorOf(error, UnsupportedError)) {
        this.#data = prev;
        this.#unprepared = Boolean(this.#hooks.prepare);
        try {
          this.#render(prev, undefined);
        } finally {
          // As in #offAir, rest even when the old data refuses too.
          this.#restAfterOffAirRender();
        }
      }
      throw error;
    }
    this.#restAfterOffAirRender();
  }

  /** Show new data: rendered off air, in place or by a retake on air. */
  async #change(prev: DataOf<D>, next: DataOf<D>, ctx: ActionContext) {
    if (!this.#onAir) {
      // Only the image wait is bounded. A prepare can take longer.
      const deadline = performance.now() + 3000;
      if (this.#waiting) {
        const preparation = this.#first(ctx, () => {
          try {
            return this.#prepareTurn(next, ctx);
          } catch (error) {
            this.#data = prev;
            throw error;
          }
        });
        const { prepared } =
          preparation instanceof Promise ? await preparation : preparation;
        await this.#build(ctx, (time) => {
          this.#renderOffAir(prev, next, prepared);
          const images = this.#liveImages(
            'the off-air update',
            deadline - performance.now(),
            ctx.signal
          );
          if (images) return images;
          this.#handover(ctx, time);
        });
        return;
      }
      const prepared = await this.#prepare(next, ctx);
      const render = () => this.#renderOffAir(prev, next, prepared);
      if (this.#chained) await this.#now(render);
      else render();
      // Outside the player's command, so a play can supersede the wait.
      const waiting = this.#liveImages(
        'the off-air update',
        deadline - performance.now(),
        ctx.signal
      );
      if (waiting) await waiting;
      return;
    }
    if (this.#chained) return this.#changeChained(prev, next, ctx);
    const hooks = this.#hooks;
    // Once something on screen has changed, a refusal (from prepare,
    // render, in or take) cannot leave things as they were: the graphic
    // then goes off air, with the old data rendered.
    let changed = false;
    try {
      const inPlace = this.#update(prev, next);
      if (inPlace) {
        this.#beforeBuild(inPlace.out);
        const out = inPlace.out?.();
        changed = out !== undefined && out !== null;
        const [, prepared] = await Promise.all([
          this.#play(ctx, out),
          this.#prepare(next, ctx),
        ]);
        changed = true;
        this.#render(next, prepared);
        // A loop over the old data starts again over the new (unless the
        // update keeps it), and one the new data asks for starts, then the
        // update's onAir(); refused, a failure, as after a take. They and
        // `in` start at one time, taken once the old loop is let go, as
        // non-real time draws them (Animator.startMark()).
        const { start, onAir } = this.#onAirAfterRender(inPlace);
        const into = this.#handle(inPlace.in?.(), 'A hook', undefined, start);
        this.#passed(ctx, into);
        this.#finishOnAir(ctx, onAir);
        await this.#playHandle(ctx, into);
        return;
      }
      this.#beforeBuild(hooks.takeout);
      const takeout = hooks.takeout?.(prev);
      changed = takeout !== undefined && takeout !== null;
      const [, prepared] = await Promise.all([
        this.#play(ctx, takeout),
        this.#prepare(next, ctx),
      ]);
      changed = true;
      this.#stopLoop();
      this.#reset();
      this.#render(next, prepared);
      // Built before the loop starts: a take that refuses starts nothing.
      this.#beforeBuild(hooks.take ?? hooks.whileOnAir);
      const take = this.#handle(hooks.take?.(this.#step ?? 0, next));
      this.#startLoopAfter(take);
      this.#passed(ctx, take);
      await this.#playHandle(ctx, take);
    } catch (error) {
      if (isErrorOf(error, UnsupportedError) && changed) this.#offAir(prev);
      throw error;
    }
  }

  /**
   * #change on air, chained: the second half (the render, the loop, `in` or the
   * retake's take) built at the first half's end, inside `after`. A
   * refusal there, or by `prepare` once the first half has animated, takes
   * the graphic off air at that time, as the planner's cut has it.
   */
  async #changeChained(prev: DataOf<D>, next: DataOf<D>, ctx: ActionContext) {
    let changed = false;
    /** The second half refused, and went off air where it did. */
    let recovered = false;
    /** The update's onAir(), built with the second half. */
    let onAir: AnimationHandle | undefined;
    type Outcome = { prepared: unknown } | { refused: unknown };
    const halves = (
      inPlace: InPlaceUpdate<R> | undefined,
      first: AnimationHandle | undefined
    ) => {
      changed = first !== undefined;
      // Refused after an animation started: go off air at its end.
      const refused = (error: unknown) => {
        if (isErrorOf(error, UnsupportedError) && changed)
          return { refused: error };
        throw error;
      };
      let preparing: Promise<Outcome> | { ready: Outcome };
      if (this.#waiting) {
        try {
          const result = this.#prepareTurn(next, ctx);
          preparing =
            result instanceof Promise
              ? result.catch(refused)
              : { ready: result };
        } catch (error) {
          if (!changed) throw error;
          preparing = isErrorOf(error, UnsupportedError)
            ? { ready: { refused: error } }
            : Promise.reject(error);
        }
      } else {
        preparing = this.#prepare(next, ctx).then(
          (prepared) => ({ prepared }),
          refused
        );
      }
      return this.#halves<Outcome, AnimationHandle | undefined>(
        ctx,
        first,
        preparing,
        (outcome, time) => {
          changed = true;
          let second: AnimationHandle | undefined;
          try {
            // Refused by prepare after the first half animated: off air
            // here, at its end, as the planner's cut.
            if ('refused' in outcome) throw outcome.refused;
            if (inPlace) {
              this.#render(next, outcome.prepared);
              const after = this.#onAirAfterRender(inPlace);
              onAir = after.onAir;
              second = this.#handle(
                inPlace.in?.(),
                'A hook',
                undefined,
                after.start
              );
            } else {
              this.#stopLoop();
              this.#reset();
              this.#render(next, outcome.prepared);
              second = this.#handle(this.#hooks.take?.(this.#step ?? 0, next));
              this.#startLoopAfter(second);
            }
          } catch (error) {
            if (!isErrorOf(error, UnsupportedError)) throw error;
            let answer = error;
            recovered = true;
            try {
              this.#offAir(prev);
            } catch (again) {
              // Not a refusal: the action fails, and #settle recovers from
              // that before the next action starts.
              if (!isErrorOf(again, UnsupportedError)) throw again;
              // The old data refused too: off air at rest all the same.
              answer = again;
            }
            if (this.#waiting) this.#handover(ctx, time);
            throw answer;
          }
          // Registered here, at the first half's end: registered after
          // awaiting, a second half that ended in the same drain (none, or
          // a short one) would have it run at the command time.
          this.#autoOutAfterAction(ctx, second ?? first);
          // The last animation, none too: an update after this time asks
          // update() when it is called.
          if (this.#waiting) this.#finishOnAir(ctx, onAir);
          this.#passed(ctx, second, {}, time);
          return second;
        }
      );
    };
    try {
      const built = await this.#build(ctx, (time) => {
        try {
          const inPlace = this.#update(prev, next);
          const first = inPlace
            ? this.#handle(inPlace.out?.())
            : this.#takeout(prev);
          if (this.#waiting)
            this.#watchEndless(first, this.#frameState(), time);
          // Register now: there may be no first animation, or both ends
          // may be due in this very drain.
          return {
            inPlace,
            first,
            early: this.#waiting && halves(inPlace, first),
          };
        } catch (error) {
          if (this.#waiting) this.#data = prev;
          throw error;
        }
      });
      if (!built) return;
      const second = await (built.early ?? halves(built.inPlace, built.first));
      if (!this.#waiting) this.#finishOnAir(ctx, onAir);
      await this.#playHandle(ctx, second);
    } catch (error) {
      if (
        isErrorOf(error, UnsupportedError) &&
        changed &&
        this.#owns(ctx) &&
        !recovered
      ) {
        await this.#now(() => this.#offAir(prev));
      }
      throw error;
    }
  }

  /**
   * Every animation stopped for good, the loop first. One whose `cancel()`
   * throws is reported and passed over: the others are still stopped, and
   * what follows (render, reset, recover) still runs. Each leaves its
   * action, whose wait for it ends, so a newer action that supersedes that
   * one does not finish it after the cancel (`webAnimation()` would play
   * it to its end).
   */
  #stopAll(): unknown[] {
    const handles = [this.#loop, ...this.#onAirs, ...this.#running.keys()];
    for (const [handle, ctx] of this.#running) ctx.release(handle);
    this.#loop = undefined;
    this.#onAirs = [];
    this.#running.clear();
    const errors: unknown[] = [];
    for (const handle of handles) {
      try {
        cancel(handle);
      } catch (error) {
        errors.push(error);
      }
    }
    return errors;
  }

  /** Off air at once, showing `data`: after a refusal partway through. */
  #offAir(data: DataOf<D>) {
    this.#cancelAutoOut();
    for (const error of this.#stopAll()) console.error(error);
    this.#onAir = false;
    this.#step = undefined;
    // The old data, in `graphic.data` too, for a view that reads it.
    this.#data = data;
    // Rendered without what prepare makes: the next play prepares it.
    this.#unprepared = Boolean(this.#hooks.prepare);
    try {
      this.#render(data, undefined);
    } finally {
      // At rest, as the state says, even when render() throws.
      this.#reset();
    }
  }

  /** Run the handler for a custom action. */
  async #custom(id: string, payload: unknown, ctx: ActionContext) {
    const handler = this.#first(ctx, () => {
      const handler = this.#handlerFor(id);
      if (!handler) throw new UnsupportedError(`No handler for "${id}"`, 501);
      return handler;
    });
    if (this.#chained) {
      const handle = await this.#build(ctx, (time) => {
        const handle = this.#handle(handler(payload, this.#data));
        this.#autoOutAfterAction(ctx, handle);
        this.#passed(ctx, handle, {}, time);
        return handle;
      });
      await this.#playHandle(ctx, handle);
      return;
    }
    this.#beforeBuild(handler);
    const handle = this.#handle(handler(payload, this.#data));
    this.#passed(ctx, handle);
    await this.#playHandle(ctx, handle);
  }

  /** After a failure: stop everything, render the data, rest state. */
  #recover() {
    for (const error of this.#stopAll()) console.error(error);
    this.#unprepared = Boolean(this.#hooks.prepare);
    try {
      this.#render(this.#data, undefined);
    } finally {
      try {
        this.#reset();
      } finally {
        assertNotPromise(
          this.#hooks.recover?.(),
          `recover() of "${this.descriptor.id}"`
        );
      }
    }
  }

  // ------------------------------------------------- non-real-time helpers

  /**
   * How an update on air shows, as real time's #change would decide it:
   * asked of `update()` for each update, in the state the plan has then
   * (it may depend on `graphic.currentStep`). A refusal is thrown on, as
   * `hold()`'s is.
   */
  #updateMode(
    prev: DataOf<D>,
    next: DataOf<D>,
    state: { onAir: boolean; step: number | undefined }
  ): UpdateMode {
    // As in real time, where `graphic.data` is the new data by then.
    return this.#inFrameState({ ...state, data: next }, () =>
      this.#update(prev, next) ? 'in-place' : 'retake'
    );
  }

  /**
   * Non-real time: `prepare` for a schedule, off air, with `graphic.data`
   * the data prepared when the hook is called, as in real time. Several
   * run at once (Schedule.set()): they share the frame state, off air
   * while any runs, `graphic.data` set by each as it is called, and put
   * back once the last one settles. Non-real-time work runs one task at a
   * time, so nothing else reads the frame state meanwhile. A read of
   * `graphic.data` outside a hook call meanwhile (after an await in a
   * prepare) gets the data of the prepare called last, which may be
   * another prepare's whenever a prepare other than that one still runs:
   * with two or more running, or one once the prepare called last has
   * settled, it warns once per graphic (see `data`). Raced against the
   * lifetime signal and `signal` (another prepare of the schedule failed):
   * once either aborts, it throws, not waited for. Such an abandoned
   * prepare has left the count, so a read from it later is silent; its
   * result is not used.
   */
  async #schedulePrepare(
    data: DataOf<D>,
    signal: AbortSignal | undefined
  ): Promise<Prepared> {
    const shared = (this.#preparing ??= {
      count: 0,
      before: { data: this.#data, onAir: this.#onAir, step: this.#step },
      last: undefined,
    });
    const token = {};
    shared.count++;
    shared.last = token;
    this.#data = data;
    this.#onAir = false;
    this.#step = undefined;
    const either = new AbortController();
    const abort = () => either.abort();
    const signals = [this.#lifetime.signal, ...(signal ? [signal] : [])];
    for (const s of signals) {
      if (s.aborted) either.abort();
      else s.addEventListener('abort', abort, { once: true });
    }
    try {
      // The hook is called before #prepareWith's first await, while
      // `graphic.data` is `data`. What it settled with before the abort
      // counts: the schedule keeps what a prepare it no longer waited for
      // made by then (Schedule.#prepareAll).
      const { prepared, aborted } = await this.#prepareWith(
        data,
        either.signal,
        true
      ).catch((error: unknown) => {
        if (this.#lifetime.signal.aborted) throw new Error('Disposed');
        throw error;
      });
      // Disposed meanwhile: the schedule is not set, the frame not drawn.
      if (aborted || this.#lifetime.signal.aborted) {
        throw new Error(
          this.#lifetime.signal.aborted ? 'Disposed' : 'Another prepare failed'
        );
      }
      return {
        value: prepared,
        images: preloadedImages.get(either.signal) ?? [],
      };
    } finally {
      preloadedImages.delete(either.signal);
      for (const s of signals) s.removeEventListener('abort', abort);
      if (shared.last === token) shared.last = undefined;
      if (--shared.count === 0) {
        this.#preparing = undefined;
        this.#data = shared.before.data;
        this.#onAir = shared.before.onAir;
        this.#step = shared.before.step;
      }
    }
  }

  /**
   * Run `run` with the frame state (`graphic.data`, `onAir`, `currentStep`)
   * set to `state`, and put back after, when its promise settles if it
   * returns one. For non-real-time work that calls hooks reading them.
   */
  #inFrameState<T>(state: FrameState<DataOf<D>>, run: () => T): T {
    const before = { data: this.#data, onAir: this.#onAir, step: this.#step };
    const restore = () => {
      this.#data = before.data;
      this.#onAir = before.onAir;
      this.#step = before.step;
    };
    this.#data = state.data;
    this.#onAir = state.onAir;
    this.#step = state.step;
    let result: T;
    this.#hookCalls++;
    try {
      result = run();
    } catch (error) {
      restore();
      throw error;
    } finally {
      this.#hookCalls--;
    }
    if (result instanceof Promise) return result.finally(restore) as T;
    restore();
    return result;
  }

  /** See AnimatorHost.setFrameState(); real time ignores it. */
  #setFrameState(onAir: boolean, step: number | undefined): void {
    if (this.#type !== 'non-realtime') return;
    this.#onAir = onAir;
    this.#step = step;
  }

  /**
   * The schedule planned with animation lengths per kind of segment,
   * cached while the schedule and the lengths stay the same.
   */
  planned(lengths: SegmentLengths): Plan<DataOf<D>> {
    const schedule = this.#schedule;
    if (!schedule) return this.#readable(this.#noSchedule());
    // A read during the animator's seek, wherever it comes from (a hook, a
    // render, a bind, code resuming during its awaits): noted (§7).
    if (this.#seeking) {
      this.#animator.readPlan?.(() => schedule.planning.noteRead());
    }
    const plan = schedule.planned(lengths);
    this.#seekPlans?.push(plan);
    return this.#readable(plan);
  }

  /**
   * The plan without a schedule (real time, before a load, after a failed
   * import): no segments and no data changes, the initial data, off air.
   * The planner plans the same for no entries, whatever the lengths, so
   * this is one plan for any lengths; the controller does not import the
   * planner for it. Like a schedule's plans, it keeps the initial data it
   * was made with: a plan saved before a load still answers the defaults
   * after it, and planned() gives a new plan once the load sets the data.
   */
  #noSchedule(): Plan<DataOf<D>> {
    const initial = this.#initialData ?? this.#data;
    if (this.#emptyPlan?.initial === initial) return this.#emptyPlan.plan;
    const plan: Plan<DataOf<D>> = {
      segments: [],
      dataChanges: [],
      dataAt: () => initial,
      stateAt: () => ({
        data: initial,
        step: undefined,
        onAir: false,
        phase: 'off',
        progress: 1,
        phaseStart: 0,
        onAirSince: undefined,
        custom: undefined,
        update: undefined,
      }),
    };
    this.#emptyPlan = { initial, plan };
    return plan;
  }

  /**
   * The plan as a graphic reads it: its data changes without the ones that
   * change nothing (`again`, the data shown rendered again), which only
   * export draws by; its segments, dataAt() and stateAt() are the plan's
   * own (not the planner's step() or progress). Kept per plan, and
   * filtered again when planning in stretches adds or drops changes.
   */
  #readable(plan: Plan<DataOf<D>>): Plan<DataOf<D>> {
    let view = this.#plansRead.get(plan);
    if (!view) {
      let length = -1;
      let last: unknown;
      let list: Plan<DataOf<D>>['dataChanges'] = [];
      // A plain object, its parts enumerable (keys, a spread, JSON), read
      // from the plan when asked, since planning in stretches extends it.
      view = {
        get segments() {
          return plan.segments;
        },
        get dataChanges() {
          const all = plan.dataChanges;
          if (all.length !== length || all.at(-1) !== last) {
            length = all.length;
            last = all.at(-1);
            list = all.filter((change) => !change.again);
          }
          return list;
        },
        dataAt: (ms) => plan.dataAt(ms),
        stateAt: (ms) => plan.stateAt(ms),
      };
      this.#plansRead.set(plan, view);
    }
    return view;
  }

  /** What the schedule shows at `ms`, for a graphic that draws its own frames. */
  stateAt(ms: number, lengths: SegmentLengths): ScheduleState<DataOf<D>> {
    return this.planned(lengths).stateAt(ms);
  }

  /** What the animator gets: see AnimatorHost. */
  #host(): AnimatorHost<D, R> {
    const controller = this;
    return Object.freeze({
      descriptor: this.descriptor,
      stage: this.stage,
      get hooks() {
        return controller.#hooks;
      },
      get renderType() {
        return controller.#type;
      },
      get renderCharacteristics() {
        return controller.#characteristics;
      },
      get scheduleVersion() {
        return controller.#schedule?.version ?? 0;
      },
      reset: () => this.#reset(),
      setFrameState: (onAir: boolean, step: number | undefined) =>
        this.#setFrameState(onAir, step),
      showFrame: (
        data: DataOf<D>,
        resetFollows?: boolean,
        unprepared?: boolean
      ) => this.#showFrame(data, resetFollows, unprepared),
      withData: <T>(data: DataOf<D>, run: () => T): T =>
        this.#type === 'non-realtime'
          ? this.#inFrameState(
              { data, onAir: this.#onAir, step: this.#step },
              run
            )
          : run(),
      measuredPlan: (pass: PlanningPass<DataOf<D>>, ms?: number) =>
        this.#scheduleSet.measuredPlan(pass, ms),
      get planning() {
        return controller.#scheduleSet.planning;
      },
    });
  }

  /** What `setup()` gets: the Graphic, reading from this controller. */
  #graphic(): Graphic<D> {
    const controller = this;
    return Object.freeze({
      descriptor: this.descriptor,
      stage: this.stage,
      get data() {
        return controller.data;
      },
      get onAir() {
        return controller.onAir;
      },
      get currentStep() {
        return controller.currentStep;
      },
      get renderType() {
        return controller.renderType;
      },
      get renderCharacteristics() {
        return controller.renderCharacteristics;
      },
      get scheduled() {
        return controller.scheduled;
      },
      setResult: (value: unknown, signal?: AbortSignal) =>
        controller.setResult(value, signal),
      assetUrl: (path: string) => controller.assetUrl(path),
      loadBudget: this.#budgetView,
      planned: (lengths: SegmentLengths) => controller.planned(lengths),
      stateAt: (ms: number, lengths: SegmentLengths) =>
        controller.stateAt(ms, lengths),
    });
  }

  /**
   * Show `data` for a non-real-time frame: it becomes `data` and is rendered,
   * with what `prepare` made for it when the schedule was set.
   */
  #showFrame(data: DataOf<D>, resetFollows = false, unprepared = false): void {
    if (this.#type !== 'non-realtime') return;
    this.#data = data;
    try {
      this.#render(
        data,
        unprepared ? undefined : this.#scheduleSet.prepared(data)?.value
      );
    } catch (error) {
      // The old data shown again off air refuses too: rest all the same, as
      // real time's #renderOffAir, so what comes next reads the rest state
      // whether or not a frame was drawn in between.
      if (unprepared && !resetFollows) this.#restAfterOffAirRender();
      throw error;
    }
    // Off air in the frame state, as real time rests after an update off
    // air. (Where a reset follows, as after the load data, it draws the
    // same; a cut's, as #offAir, has none.)
    if (!resetFollows) this.#restAfterOffAirRender();
  }

  /**
   * Draw the frame at `ms` (non-real time), then wait for the images in the
   * stage to decode before the seek answers: every `<img>` with a source in
   * the stage, in its open shadow roots too, until it is loaded and decoded
   * or has failed, so the frame shows each image drawn. A `render()` makes
   * new elements, and an image `prepare()` preloaded is decoded on another
   * element. The wait follows the stage (dom.ts imagesDecoded()), and ends
   * at `dispose()`. A broken image doesn't hold the seek (it draws as broken
   * at any time); one still not decoded after 3 s doesn't either: it is
   * warned of once, and skipped while its detached copy loads. With
   * every image ready, the seek answers without another await.
   */
  async #seek(ms: number): Promise<UnsupportedError | undefined> {
    // load() made sure there is one: #check() for the graphic, and no
    // non-real-time load of a graphic that does not support it.
    let plans: readonly (Plan<unknown> | undefined)[];
    if (this.#hooks.seek) {
      const read: Plan<DataOf<D>>[] = [];
      this.#seekPlans = read;
      try {
        await this.#guard(() => this.#hooks.seek!(ms));
      } finally {
        this.#seekPlans = undefined;
      }
      plans = read;
    } else {
      this.#seeking = true;
      try {
        await this.#animator.seek?.(ms);
      } finally {
        this.#seeking = false;
      }
      plans = [this.#animator.drawnPlan?.()];
    }
    const waiting = imagesDecoded(this.stage, {
      skip: this.#timedOutImages,
      signal: this.#lifetime.signal,
    });
    if (waiting) this.#imagesTimedOut(await waiting, ms);
    return refusalAt(plans, ms);
  }

  /** After render, before the answer. No extra await with the images ready. */
  #liveImages(
    action: 'load()' | 'the off-air update',
    timeoutMs: number,
    signal: AbortSignal
  ): Promise<void> | undefined {
    // With no time left there is nothing to wait for, and no warning:
    // either the load budget ran out, and preloadImage() warned of any
    // image it gave up on, or prepare() took the whole 3 s.
    if (timeoutMs <= 0) return;
    const waiting = imagesDecoded(this.stage, {
      skip: this.#timedOutImages,
      signal,
      timeoutMs,
    });
    if (!waiting) return;
    this.#probePrepare(waiting);
    return waiting.then((images) => this.#imagesTimedOut(images, action));
  }

  /**
   * Pay the wait once per load attempt and warn once per source. Later
   * calls skip the source while a load of its own runs: a copy of
   * the element out of the page (dom.ts detachedCopy()), so the browser
   * picks the same candidate of a `srcset` or `<picture>`. Once that load
   * has loaded or failed, they wait for the source again: Chrome 115 gives
   * a new `<img>` an image that has loaded only after a moment, so a source
   * skipped for good would be drawn 0 px high after it had arrived. A copy
   * of a `loading="lazy"` image doesn't load out of the page, so a lazy
   * image given up on stays skipped. `dispose()` stops the loads.
   */
  #imagesTimedOut(
    givenUp: ImageGivenUp[],
    action: number | 'load()' | 'the off-air update'
  ): void {
    const { signal } = this.#lifetime;
    if (signal.aborted) return;
    for (const { source, image } of givenUp) {
      if (this.#timedOutImages.has(source)) continue;
      this.#timedOutImages.add(source);
      const load = detachedCopy(image);
      const done = () => {
        this.#timedOutImages.delete(source);
        signal.removeEventListener('abort', stop);
      };
      const stop = () => {
        // Without a source left: its <picture>'s too.
        load.parentElement?.replaceChildren(load);
        load.removeAttribute('srcset');
        load.removeAttribute('src');
      };
      signal.addEventListener('abort', stop, { once: true });
      load.decode().then(done, done);
      if (this.#warnedImages.has(source)) continue;
      this.#warnedImages.add(source);
      const seek = typeof action === 'number';
      const when = seek
        ? `3 s after the seek to ${action} ms; the seek`
        : `in time for ${action}; ${action === 'load()' ? 'load()' : 'the update'}`;
      const calls = seek ? 'later seeks' : 'later off-air updates';
      const later =
        image.loading === 'lazy'
          ? `${calls} don't wait for it (a loading="lazy" image doesn't load out of the page)`
          : `${calls} don't wait for it until it has loaded or failed`;
      console.warn(
        `"${this.descriptor.id}": the image ${source} was not decoded ${when} answered without it, and ${later}`
      );
    }
  }

  // -------------------------------------------------------------- protocol

  /**
   * Why a call for `type` rendering is refused now, if it is: not loaded,
   * or loaded for the other render type.
   */
  #notReadyFor(type: RenderType): ReturnPayload | undefined {
    if (this.#state !== 'loaded') {
      return { statusCode: 409, statusMessage: notLoaded[this.#state] };
    }
    if (this.#type !== type) {
      return {
        statusCode: 409,
        statusMessage:
          type === 'realtime'
            ? 'Rendering non-real-time: use setActionsSchedule()'
            : 'Rendering real-time: use the actions',
      };
    }
    return undefined;
  }

  /**
   * Queue an action, mapping its outcome to a return payload with the
   * result set while it ran. In the waiting queue only a skip supersedes
   * the actions ahead of it. Internal calls with `supersede` false are
   * already at their place in the player's command order.
   */
  #act(
    skipAnimation: boolean | undefined,
    action: (ctx: ActionContext, patches: Patch[]) => Promise<ReturnPayload>,
    options: {
      supersede?: boolean;
      at?: number;
      patch?: Patch;
      current?: () => boolean;
    } = {}
  ): Promise<ReturnPayload> {
    const { supersede = true } = options;
    const notReady = this.#notReadyFor('realtime');
    if (notReady) return Promise.resolve(notReady);
    this.#held?.();
    const body = async (ctx: ActionContext, patches: Patch[] = []) => {
      // Aborted by a newer action, as ctx.signal, or by a failure.
      const preparing = new AbortController();
      if (ctx.signal.aborted) preparing.abort();
      ctx.signal.addEventListener('abort', () => preparing.abort(), {
        once: true,
      });
      const signals: PrepareSignals = {
        signal: preparing.signal,
      };
      this.#prepareSignals.set(ctx, signals);
      const release = () => {
        preloadedImages.delete(signals.signal);
        if (signals.retry) preloadedImages.delete(signals.retry);
      };
      preparing.signal.addEventListener('abort', release, { once: true });
      const slot = {
        value: undefined as unknown,
        signal: preparing.signal,
      };
      this.#slot = slot;
      this.#leaves = undefined;
      try {
        return await this.#settle(action, ctx, slot, preparing, patches);
      } finally {
        preparing.signal.removeEventListener('abort', release);
        release();
        if (this.#slot === slot) {
          this.#slot = undefined;
          this.#leaves = undefined;
        }
        if (this.#chained) this.#autoOutCatchUp();
      }
    };
    const run = (at: number) =>
      this.#waiting
        ? this.#waiting.run(Boolean(skipAnimation), body, options, at)
        : this.#queue.run(Boolean(skipAnimation), body, supersede);
    // Chained, an action that supersedes enters the player first: the frame
    // at its time is written, so what was due by then (the deadline, the
    // end of the running action's last animation) happens before the
    // action cuts anything short, as the planner has it. The auto-out
    // supersedes nothing, and is queued from inside an `after` already.
    if (!this.#chained || !supersede) return run(options.at ?? 0);
    return this.#now(run).then(
      (result) => result ?? { statusCode: 409, statusMessage: 'Disposed' }
    );
  }

  /** `graphic.data`, `onAir` and `currentStep` now. */
  #frameState(): FrameState<DataOf<D>> {
    return { data: this.#data, onAir: this.#onAir, step: this.#step };
  }

  /**
   * The running action has built its last animation, `handle`: the state
   * it leaves is the state now with `state` (#leaves). Its failure is
   * watched from now on: a promise's intrinsic `then` queues the reaction
   * when it rejects (or at once, if it has), so an updateAction check queued
   * after the rejection sees it, whatever kind of promise `finished` is.
   */
  #passed(
    ctx: ActionContext,
    handle: AnimationHandle | undefined,
    state: Partial<FrameState<DataOf<D>>> = {},
    at?: number
  ): void {
    const leaves: Leaves<DataOf<D>> = {
      state: { ...this.#frameState(), ...state },
      handle,
      failed: false,
      at,
    };
    try {
      const finished = handle?.finished;
      // The intrinsic then, not one a subclass or a thenable defines, which
      // could see the rejection late.
      if (finished != null) {
        Promise.prototype.then.call(finished, undefined, () => {
          leaves.failed = true;
        });
      }
    } catch {
      // Not a promise (a thenable), so its failure can't be seen in time:
      // taken as failed, and an update refused early is queued instead.
      leaves.failed = true;
    }
    this.#leaves = leaves;
    if (this.#waiting && at !== undefined) {
      this.#watchEndless(handle, leaves.state, at);
      if (!handle) this.#handover(ctx, at, leaves.state);
      else
        this.#animator.after!(handle, (end) => {
          // A rejection can be visible here before #playHandle catches it.
          if (!leaves.failed) this.#handover(ctx, end, leaves.state);
        }).catch(console.error);
    }
  }

  /**
   * An endless action doesn't block the next turn. Decide a waiting
   * update group first, in the state this action leaves. A cut aborts
   * the whole action, including any second half still to come.
   */
  #watchEndless(
    handle: AnimationHandle | undefined,
    state: FrameState<DataOf<D>>,
    at: number
  ): void {
    if (!handle || !this.#waiting) return;
    const playing = this.#waiting.watch(handle, at, (patches) =>
      this.#askPatches(patches, state)
    );
    if (playing) this.#playingEarly.set(handle, playing);
  }

  /** Run an action and map its outcome to a return payload. */
  async #settle(
    action: (ctx: ActionContext, patches: Patch[]) => Promise<ReturnPayload>,
    ctx: ActionContext,
    slot: { value: unknown; signal: AbortSignal },
    preparing: AbortController,
    patches: Patch[]
  ): Promise<ReturnPayload> {
    try {
      const payload = await action(ctx, patches);
      return withResult(payload, slot.value);
    } catch (error) {
      if (this.#waiting) this.#failed.add(ctx);
      // A prepare still running for it (beside an update's first half) has
      // prepared nothing: aborted now, before the recovery, and not waited
      // for. What a prepare that finished made is not on screen after a
      // failure either: the recovery and #offAir render without it.
      preparing.abort();
      // Not the state it was to leave.
      if (!this.#owns(ctx)) {
        return isErrorOf(error, UnsupportedError)
          ? refusedAction(error)
          : failure(error);
      }
      this.#leaves = undefined;
      // A failure has no result from setResult(): a refusal has its own,
      // and anything set before an error describes what did not happen.
      // A refused request changed nothing (or went off air, see #change).
      if (isErrorOf(error, UnsupportedError)) {
        return refusedAction(error);
      }
      // Whatever the action left on screen, the graphic goes off air
      // (unless it went off air already: a takeout that failed).
      this.#cancelAutoOut();
      this.#onAir = false;
      this.#step = undefined;
      if (!this.#recovered.has(ctx)) {
        try {
          if (this.#chained) await this.#now(() => this.#recover());
          else this.#recover();
        } catch (recoverError) {
          console.error(recoverError);
        }
      }
      return failure(error);
    }
  }

  /** Mistakes in the graphic itself, found when setup() has run. */
  #check(): void {
    const { descriptor } = this;
    const hooks = this.#hooks;
    if (this.#waiting && typeof this.#animator.after !== 'function') {
      throw new Error(
        `"${descriptor.id}": whileAnimating "wait" needs an animator with after()`
      );
    }
    const known = new Set([...hookKeys, ...(this.#animator.hookKeys ?? [])]);
    const unknown = Object.keys(hooks).filter((key) => !known.has(key));
    if (unknown.length > 0) {
      throw new Error(
        `"${descriptor.id}": setup() returned unknown hooks ${unknown.map((k) => `"${k}"`).join(', ')}`
      );
    }
    if (descriptor.supportsNonRealTime && !hooks.seek && !this.#animator.seek) {
      throw new Error(
        `"${descriptor.id}" declares supportsNonRealTime but has no seek()`
      );
    }
    if (
      descriptor.supportsNonRealTime &&
      hooks.whileOnAir &&
      !hooks.seek &&
      !this.#animator.exportsLoops
    ) {
      throw new Error(
        `"${descriptor.id}": whileOnAir() is real time only; a non-real-time graphic with it needs its own seek()`
      );
    }
    const missing = descriptor.customActions
      .map((a) => a.id)
      .filter((id) => !this.#handlerFor(id));
    if (missing.length > 0) {
      throw new Error(
        `"${descriptor.id}" has no handler for custom action ${missing.map((id) => `"${id}"`).join(', ')}`
      );
    }
  }

  load(params: LoadParams): Promise<ReturnPayload> {
    if (this.#state !== 'new') {
      return Promise.resolve({
        statusCode: 409,
        statusMessage:
          this.#state === 'loaded'
            ? 'Already loaded'
            : this.#state === 'loading'
              ? 'Already loading'
              : notLoaded[this.#state],
      });
    }
    this.#state = 'loading';
    const result = this.#loadOnce(params);
    this.#loading = result;
    return result;
  }

  async #loadOnce(params: LoadParams): Promise<ReturnPayload> {
    let setupRan = false;
    const preparing = new AbortController();
    try {
      const ms = this.#loadBudgetMs;
      if (typeof ms !== 'number' || !(ms >= 0)) {
        throw new Error(
          `"${this.descriptor.id}": loadBudgetMs must be a number of 0 or more, not ${String(ms)}`
        );
      }
      // From now until load() resolves, whatever the graphic does.
      this.#budget = loadBudget(ms);
      this.#type = params?.renderType;
      this.#characteristics = params?.renderCharacteristics ?? {};
      if (this.#type !== 'realtime' && this.#type !== 'non-realtime') {
        throw new UnsupportedError(
          `Unknown renderType ${JSON.stringify(this.#type)}`
        );
      }
      const { supportsRealTime, supportsNonRealTime } = this.descriptor;
      if (this.#type === 'realtime' && !supportsRealTime) {
        throw new UnsupportedError('Real-time rendering not supported');
      }
      if (this.#type === 'non-realtime' && !supportsNonRealTime) {
        throw new UnsupportedError('Non-real-time rendering not supported');
      }
      const { data, problems } = this.#store.merge(
        this.#store.defaults,
        params?.data
      );
      this.#data = data;
      this.#stageControl.observe(this.#characteristics.resolution);
      // What the animator needs for this render type (tempo's export walk,
      // in non-real time), and in non-real time the schedule and the
      // planner, fetched together. beforeSetup() first, so a synchronous
      // throw from it leaves no import running that nothing waits for.
      // A real-time load whose animator has nothing to fetch runs on
      // without an await. The import is not kept when it fails, so another
      // load() imports it again.
      const before = this.#animator.beforeSetup?.();
      const planner =
        this.#type === 'non-realtime' ? import('./schedule.ts') : undefined;
      if (before || planner) {
        // Both settle before the load goes on or fails, so dispose() still
        // waits for beforeSetup()'s promise, as its doc says.
        const [b, p] = await Promise.allSettled([before, planner]);
        if (this.#state === 'disposed') {
          return { statusCode: 409, statusMessage: 'Disposed during load()' };
        }
        if (b.status === 'rejected') throw b.reason;
        if (p.status === 'rejected') throw p.reason;
        if (p.value) this.#schedule = this.#makeSchedule(p.value.Schedule);
      }
      this.#hooks = this.#guard(() => {
        setupRan = true;
        return this.#setup(this.#graphic());
      });
      assertNotPromise(this.#hooks, `setup() of "${this.descriptor.id}"`);
      this.#check();
      // At rest from here on, so build() and prepare() see the elements as
      // they stand off air (GSAP's and Web Animations' rest(),
      // a reset() hook, tempo's rest animation). The load's render is
      // followed by a reset again, which draws the same.
      const rest = () => this.#guard(() => this.#rest());
      if (this.#chained) await this.#now(rest);
      else rest();
      await this.#guard(() => this.#hooks.build?.(this.#lifetime.signal));
      // The signal of build() lasts for the graphic. Only prepare()'s
      // signal holds decoded images, and only until the load answers.
      if (this.#lifetime.signal.aborted) preparing.abort();
      else
        this.#lifetime.signal.addEventListener(
          'abort',
          () => preparing.abort(),
          { once: true }
        );
      const deadline = performance.now() + 3000;
      const { prepared } = await this.#prepareWith(data, preparing.signal);
      // Disposed meanwhile (in build() or prepare()): nothing more is drawn.
      if (this.#lifetime.signal.aborted) {
        return { statusCode: 409, statusMessage: 'Disposed during load()' };
      }
      // Each in a guard of its own: a render() that caught its error may have
      // left something too, and the rest state is written after it.
      const first = () => {
        this.#guard(() => this.#render(data, prepared));
        this.#guard(() => this.#reset());
      };
      if (this.#chained) await this.#now(first);
      else first();
      if (this.#animator.wrapHooks) {
        this.#hooks = this.#animator.wrapHooks(this.#hooks);
      }
      this.#initialData = data;
      this.#schedule?.loaded(data, {
        value: prepared,
        images: preloadedImages.get(preparing.signal) ?? [],
      });
      if (this.#type === 'realtime') {
        const left = this.#budget.remaining();
        const waiting = this.#liveImages(
          'load()',
          left === Infinity ? deadline - performance.now() : left,
          this.#lifetime.signal
        );
        if (waiting) await waiting;
      }
      // dispose() may have been called meanwhile. It waits for this load and
      // then tears down what was built.
      if (this.#state === 'disposed') {
        return { statusCode: 409, statusMessage: 'Disposed during load()' };
      }
      this.#state = 'loaded';
      return ok(problems);
    } catch (error) {
      // Failed before setup() ran (a render type the graphic does not
      // support, a failed beforeSetup() or import of the planner, a
      // guardHook() that threw first): nothing was built, so it may be loaded
      // again. The data goes back to the defaults, which planned() reads until
      // the next load.
      if (this.#state === 'loading' && !setupRan) {
        this.#state = 'new';
        this.#schedule = undefined;
        this.#data = this.#store.defaults;
        this.#stageControl.disconnect();
        return failure(error);
      }
      // Not to be loaded again: setup() would build a second graphic. What
      // build() tied to the lifetime signal ends with it.
      if (this.#state === 'loading') {
        this.#state = 'failed';
        this.#lifetime.abort();
        this.#stageControl.disconnect();
        this.stage.replaceChildren();
        return failure(error);
      }
      // Disposed meanwhile, as when it succeeds: what threw may be a fetch
      // the abort cut short.
      return { statusCode: 409, statusMessage: 'Disposed during load()' };
    } finally {
      preloadedImages.delete(preparing.signal);
      // load() is over, however it ended: a load given the budget from now
      // on, such as an update's prepare(), waits its own timeout.
      this.#budget.end();
    }
  }

  /** Resolves once everything is torn down; a second call shares the first. */
  dispose(): Promise<ReturnPayload> {
    if (!this.#disposing) {
      // Set before the disposal starts: an abort listener it calls may call
      // dispose() again.
      let settle!: (answer: Promise<ReturnPayload>) => void;
      this.#disposing = new Promise((resolve) => (settle = resolve));
      settle(this.#disposeOnce());
    }
    return this.#disposing;
  }

  async #disposeOnce(): Promise<ReturnPayload> {
    // Queued as before the dispose, which then cuts it short.
    this.#held?.();
    this.#state = 'disposed';
    // A prepare still running in load() or for a schedule is not waited for.
    this.#lifetime.abort();
    this.#cancelAutoOut();
    const settling = this.#waiting?.dispose();
    this.#queue.supersedeAll();
    // Every step is tried, whatever an earlier one threw, so one cleanup
    // that fails does not leave the others' resources alive; the first
    // error is reported.
    const errors: unknown[] = [];
    const attempt = async (step: () => unknown) => {
      try {
        await step();
      } catch (error) {
        errors.push(error);
      }
    };
    try {
      await attempt(() => this.#loading);
      await attempt(() => settling ?? this.#queue.idle());
      await attempt(() => this.#nonRealTime);
      // Nothing keeps what a schedule's prepares made alive.
      this.#schedule?.clear();
      errors.push(...this.#stopAll());
      await attempt(() => this.#animator.teardown?.());
      // Once, whatever guardHook() does. Guarded without a teardown() too: what
      // the graphic's abort listeners left goes.
      let entered = false;
      const teardown = () => {
        entered = true;
        return this.#hooks.teardown?.();
      };
      await attempt(() =>
        this.#guard(teardown, (error) => void errors.push(error))
      );
      if (!entered) await attempt(teardown);
    } finally {
      this.#stageControl.disconnect();
      this.stage.replaceChildren();
    }
    return errors.length > 0 ? failure(errors[0]) : ok();
  }

  playAction(params: PlayParams = {}): Promise<PlayActionResult> {
    params ??= {};
    let context: ActionContext | undefined;
    // Refused or failed too, a play says where it left the graphic.
    return this.#act(params.skipAnimation, (ctx) =>
      // A play moves the deadline of a graphic that takes itself out.
      this.#movingDeadline(ctx, async () => {
        context = ctx;
        const { stepCount } = this.descriptor;
        if (stepCount === 0 && this.#chained) {
          // As below, with the take at the takeout's end (inside its
          // `after`), unless the data waits to be prepared again.
          let built = false;
          let take: AnimationHandle | undefined;
          // The take, the last animation, built at `time` (see #askUpdate).
          const passed = (take: AnimationHandle | undefined, time: number) => {
            this.#passed(ctx, take, { onAir: true, step: undefined }, time);
            return take;
          };
          if (this.#onAir) {
            const exit = await this.#build(ctx, (at) =>
              this.#startExit(ctx, at, (time) => {
                this.#onAir = false;
                if (this.#unprepared) return undefined;
                built = true;
                return passed(this.#buildTake(0, ctx), time);
              })
            );
            take = exit && (await this.#finishExit(ctx, exit));
          }
          if (!built) {
            this.#commit(ctx, false);
            const retry = this.#reprepare(ctx);
            if (retry) await retry;
            take = await this.#build(ctx, (time) =>
              passed(this.#buildTake(0, ctx), time)
            );
          }
          await this.#playHandle(ctx, take);
          this.#commit(ctx, true);
          return played(undefined);
        }
        if (stepCount === 0) {
          // Plays once: in, and out by itself. Played again, it starts over
          // (a take that refuses then leaves it off air; see GraphicHooks).
          if (this.#onAir) await this.#exit(ctx);
          this.#onAir = false;
          await this.#reprepare(ctx);
          await this.#enter(0, undefined, ctx);
          this.#onAir = true;
          return played(undefined);
        }
        const target = resolveTargetStep(
          this.#step,
          this.#first(ctx, () => this.#stepCountFor(this.#data)),
          params
        );
        if (target === undefined) {
          if (this.#onAir) await this.#exit(ctx);
          else if (this.#waiting)
            await this.#now((time) => this.#handover(ctx, time));
          this.#commit(ctx, false);
          return played(undefined);
        }
        // Going or staying on air: the data shown is prepared first. (A play
        // that takes the graphic out does not wait for that.)
        const retry = this.#reprepare(ctx);
        if (retry) await retry;
        if (this.#onAir && target === this.#step) {
          if (this.#waiting)
            await this.#now((time) => this.#handover(ctx, time));
          return played(target);
        }
        await this.#enter(target, this.#onAir ? this.#step : undefined, ctx);
        this.#commit(ctx, true, target);
        return played(target);
      })
    ).then((payload) =>
      context && this.#leftStep.has(context)
        ? { ...payload, currentStep: this.#leftStep.get(context) }
        : this.#withStep(payload)
    );
  }

  /** A play's payload with `currentStep`: the step it left the graphic at. */
  #withStep(payload: ReturnPayload): PlayActionResult {
    return 'currentStep' in payload
      ? (payload as PlayActionResult)
      : { ...payload, currentStep: this.#step };
  }

  stopAction(params: StopParams = {}): Promise<ReturnPayload> {
    params ??= {};
    return this.#act(params.skipAnimation, (ctx) =>
      this.#movingDeadline(ctx, async () => {
        if (this.#onAir) await this.#exit(ctx);
        else if (this.#waiting)
          await this.#now((time) => this.#handover(ctx, time));
        this.#commit(ctx, false);
        return ok();
      })
    );
  }

  updateAction(params: UpdateParams = { data: {} }): Promise<ReturnPayload> {
    params ??= { data: {} };
    // One held back for its check keeps its place ahead of this one.
    this.#held?.();
    const waiting = this.#waiting && !params.skipAnimation;
    const queue = () =>
      this.#act(
        params.skipAnimation,
        async (ctx, patches) => {
          const prev = this.#data;
          let next = prev;
          let problems: string[] | undefined;
          if (waiting) {
            for (const patch of patches) {
              const merged = this.#store.merge(next, patch.params.data);
              next = merged.data;
              patch.problems = merged.problems;
            }
          } else {
            const merged = this.#store.merge(prev, params.data);
            next = merged.data;
            problems = merged.problems;
          }
          if (JSON.stringify(prev) !== JSON.stringify(next)) {
            this.#data = next;
            try {
              await this.#change(prev, next, ctx);
            } catch (error) {
              // The data the graphic last showed without failing.
              if (this.#owns(ctx)) this.#data = prev;
              throw error;
            }
          } else {
            // The same data again, as controllers often send it: prepared now
            // if a superseded update left it unprepared on air.
            if (this.#onAir && (!this.#waiting || this.#unprepared)) {
              const retry = this.#reprepare(ctx);
              if (retry) await retry;
            }
            if (this.#waiting)
              await this.#now((time) => this.#handover(ctx, time));
          }
          return ok(problems);
        },
        waiting ? { patch: { params } } : {}
      );
    // A waiting update is asked at its turn, with all the patches that
    // waited together. A skip still asks before it cuts, as usual.
    if (waiting) return queue();
    if (this.#chained && this.#hooks.update && !this.#notReadyFor('realtime')) {
      // Asked at the command time, with the frame there written first, so
      // update() reads the page as the plan's ask does. Queued from inside
      // that call, so commands keep their order (in a frame window, the
      // player runs these calls in call order at its end). No check held
      // back for a failure, as below: a tempo playback's `finished` only
      // resolves, and its finish() goes through a command that catches, so
      // `failed` is only ever set at once (a `finished` that is not a
      // promise, #passed). With tempo, `leaves` is still `this.#leaves`
      // and not failed here, always: the check is kept as a guard for
      // another chained animator, whose animation's failure may be seen by
      // then.
      return this.#now((time) => {
        const early = this.#askUpdate(params, time);
        if (
          early &&
          (!early.leaves ||
            (early.leaves === this.#leaves && !early.leaves.failed))
        ) {
          return early.refused;
        }
        return queue();
      }).then(
        (result) => result ?? { statusCode: 409, statusMessage: 'Disposed' }
      );
    }
    const early = this.#notReadyFor('realtime')
      ? undefined
      : this.#askUpdate(params);
    if (!early) return queue();
    // Refused now, it is not queued, and cuts nothing short.
    if (!early.leaves) return Promise.resolve(early.refused);
    // Answered once a failure of the running animation that has happened
    // already is seen: #passed watches it, and a rejection's reaction is
    // queued before this check. Then queued instead, as when anything else
    // changed the state or a newer action came first.
    const leaves = early.leaves;
    return new Promise((resolve) => {
      const held = () => {
        this.#held = undefined;
        resolve(queue());
      };
      this.#held = held;
      queueMicrotask(() => {
        if (this.#held !== held) return;
        if (leaves.failed || this.#leaves !== leaves) {
          held();
          return;
        }
        this.#held = undefined;
        resolve(early.refused);
      });
    });
  }

  /**
   * `update(prev, next)` for an update of `patch`, asked when the update is
   * called, so a refusal cuts nothing short, if the state it will run in can
   * no longer change: nothing is queued, or only one action runs and has
   * built its last animation (#leaves, returned as `leaves`: updateAction
   * checks it has not failed before it answers). Asked in that state, on
   * air. Otherwise the update asks when it runs: off air, where it only
   * renders; an action queued ahead, or one running that can still refuse
   * or fail (a loop failure queued, a play not started or still preparing);
   * data that does not change.
   *
   * Chained (tempo), at the command time `time`, inside #now: the frame
   * there is written first, so `update()` may read the page, as the plan
   * asks it at the update's time (refusedFirst in plan.ts). A last
   * animation counts only when built before `time` (`leaves.at`): one
   * built at `time` (a second half starting there, a play at the same
   * time) the plan has start at the update and cut there, so the update
   * asks when it runs, as before. Not for an animator that plans as the
   * queue plays (Animator.supersedes) but does not chain: only a chained
   * one writes the frame at the update's time first, where that plan asks.
   *
   * Only a refusal is answered here: an update it accepts is queued and
   * asks again when it runs, with the `prev` and `next` of then, and a
   * result set now is dropped (so `update()` may be called twice for one
   * update). Anything else that throws here (reading the request, the
   * merge, even a refusal from them, an error from `update()` that is not
   * a refusal) is left for the update to meet when it runs, as before.
   */
  #askUpdate(
    params: UpdateParams,
    time?: number
  ):
    | { refused: ReturnPayload; leaves: Leaves<DataOf<D>> | undefined }
    | undefined {
    if (!this.#hooks.update) return undefined;
    if (!this.#chained && this.#animator.supersedes) return undefined;
    const size = this.#waiting?.size ?? this.#queue.size;
    let leaves = size === 1 ? this.#leaves : undefined;
    if (
      this.#chained &&
      leaves &&
      !(
        leaves.at !== undefined &&
        time !== undefined &&
        (leaves.at < time ||
          (this.#waiting &&
            leaves.at === time &&
            leaves.handle?.ends?.() === false))
      )
    ) {
      leaves = undefined;
    }
    const state = size === 0 ? this.#frameState() : leaves?.state;
    if (!state?.onAir) return undefined;
    const refused = this.#askPatches([{ params }], state);
    return refused ? { refused, leaves } : undefined;
  }

  #askPatches(
    patches: Patch[],
    state: FrameState<DataOf<D>>
  ): ReturnPayload | undefined {
    if (!this.#hooks.update || !state.onAir) return undefined;
    // A slot of its own, from reading the request on: a result set now is
    // neither the running action's nor, as the update asks again when it
    // runs, the update's.
    const outer = this.#slot;
    this.#slot = { value: undefined, signal: neverAborted };
    try {
      const prev = state.data;
      let next: DataOf<D>;
      try {
        next = prev;
        for (const patch of patches)
          next = this.#store.merge(next, patch.params.data).data;
        if (JSON.stringify(prev) === JSON.stringify(next)) return undefined;
      } catch {
        // Even a refusal from the request or the merge: the run's to meet.
        return undefined;
      }
      try {
        // As when it runs: `graphic.data` is the new data by then.
        this.#inFrameState({ ...state, data: next }, () =>
          this.#update(prev, next)
        );
        return undefined;
      } catch (error) {
        if (!isErrorOf(error, UnsupportedError)) return undefined;
        return refusedAction(error);
      }
    } finally {
      this.#slot = outer;
    }
  }

  customAction(
    params: CustomParams = { id: '', payload: undefined }
  ): Promise<ReturnPayload> {
    params ??= { id: '', payload: undefined };
    // Refused before it is queued, so it does not cut short what is running.
    const notReady = this.#notReadyFor('realtime');
    if (notReady) return Promise.resolve(notReady);
    let payload: unknown;
    try {
      payload = this.#payloads.check(params.id, params.payload);
    } catch (error) {
      return Promise.resolve(failure(error));
    }
    return this.#act(params.skipAnimation, async (ctx) => {
      const retry = this.#reprepare(ctx);
      if (retry) await retry;
      await this.#custom(params.id, payload, ctx);
      return ok();
    });
  }

  goToTime(
    params: GoToTimeParams = { timestamp: NaN }
  ): Promise<ReturnPayload> {
    params ??= { timestamp: NaN };
    const notReady = this.#notReadyFor('non-realtime');
    if (notReady) return Promise.resolve(notReady);
    return this.#nonRealTimeTask(async () => {
      if (!Number.isFinite(params.timestamp)) {
        throw new UnsupportedError('goToTime() needs a timestamp in ms');
      }
      this.#lastSeek = params.timestamp;
      return this.#seek(params.timestamp);
    }).then(
      // Drawn, past an action the graphic refused: answered as live
      // answers that action.
      (refused) => (refused ? refusedAction(refused) : ok()),
      (error: unknown) => failure(error)
    );
  }

  /**
   * Resolves to `undefined`, as the spec's empty payload; when custom
   * actions or updates were left out, to `{ v_problems }` saying why (a
   * vendor key, which the empty payload allows). Rejects when the schedule
   * cannot be set: not loaded, rendering real-time, or a `prepare` or the
   * redraw failing (the schedule before then stays).
   */
  setActionsSchedule(
    params: ScheduleParams = { schedule: [] }
  ): Promise<EmptyPayload | undefined> {
    const schedule = Array.isArray(params?.schedule) ? params.schedule : [];
    const notReady = this.#notReadyFor('non-realtime');
    if (notReady) {
      return Promise.reject(
        new UnsupportedError(notReady.statusMessage ?? '', notReady.statusCode)
      );
    }
    return this.#nonRealTimeTask(() => this.#scheduleSet.set(schedule)).then(
      (problems) => (problems.length > 0 ? { v_problems: problems } : undefined)
    );
  }

  /** Non-real-time calls run one after another, outside the action queue. */
  #nonRealTimeTask<T>(task: () => Promise<T>): Promise<T> {
    // One queued before dispose() runs after it: refused, as one made after.
    const result = this.#nonRealTime.then(() => {
      if (this.#state === 'disposed') {
        throw new UnsupportedError(notLoaded.disposed, 409);
      }
      return task();
    });
    // The next call runs after this one, whether it failed or not. Its
    // result isn't kept: a refusal a seek answered may hold the whole walk
    // by its unread stack, also after dispose().
    const nothing = () => undefined;
    this.#nonRealTime = result.then(nothing, nothing);
    return result;
  }
}
