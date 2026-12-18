import { failure, ok, type ReturnPayload } from './protocol.ts';

/**
 * A running animation the queue can wait for or cut short. GSAP timelines,
 * Web Animations and CSS transitions all fit behind it.
 */
export interface AnimationHandle {
  readonly finished: Promise<void>;
  /**
   * Jump to the end state now. The queue counts the animation as ended once
   * this returns, whether or not `finished` resolves.
   */
  finish(): void;
  /**
   * Stop for good, where it is, for an animation that never ends by itself
   * (a crawl, a clock). Without it, stopping finishes the animation.
   */
  cancel?(): void;
  /**
   * Read once `finished` has resolved: whether a later `cancel()` would
   * still change anything (an end it fills forwards, a value it froze, an
   * animation the graphic may play again). False lets the controller drop
   * an update's `onAir()` handle that ended; without it, the controller
   * keeps the handle until it lets go of what plays on air. It saves
   * memory only: the reset at the takeout's end clears what the animation
   * left. Only tempo's handles have it: the graphic can't play a tempo
   * placement again, where it can a GSAP timeline or a Web Animation it
   * keeps, so those are kept until the takeout's end.
   */
  holds?(): boolean;
  /**
   * Whether the animation ends by itself: false for one that repeats for
   * ever. An update's `onAir()` handle that says true is finished with the
   * update under `skipAnimation`; without it, it plays on (issue 1, item
   * 149).
   */
  ends?(): boolean;
}

/**
 * A chained animator can leave after() pending when finish() throws.
 * Distinguish that from a rejection of finished, which needn't stop the
 * animator delivering the callback. Mark the cut before cancellation can
 * deliver it, including when the action was already fast at the build.
 */
export const failedFinishes = new WeakMap<ActionContext, unknown>();

function finish(ctx: ActionContext, handle: AnimationHandle): void {
  try {
    handle.finish();
  } catch (error) {
    failedFinishes.set(ctx, error);
    throw error;
  }
}

/** What an action can see of the queue while it runs. */
export class ActionContext {
  private readonly controller = new AbortController();
  /** Each running animation, with how to end or fail the wait for it. */
  private readonly live = new Map<
    AnimationHandle,
    { done: () => void; fail: (error: unknown) => void }
  >();

  readonly skipAnimation: boolean;

  constructor(skipAnimation: boolean) {
    this.skipAnimation = skipAnimation;
  }

  /** Aborted when a newer action has been queued. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Animations should end at once: skipped, or overtaken by a newer action. */
  get fast(): boolean {
    return this.skipAnimation || this.controller.signal.aborted;
  }

  /** Run an animation to its end, or straight to its end when `fast`. */
  async animate(handle: AnimationHandle | undefined): Promise<void> {
    if (!handle) return;
    // Once finish() has returned, the end state is there: the wait ends
    // then, rather than on `finished`, which some animations never resolve
    // when finished early (a GSAP timeline with `repeat`).
    let done!: () => void;
    let fail!: (error: unknown) => void;
    const ended = new Promise<void>((resolve, reject) => {
      done = resolve;
      fail = reject;
    });
    this.live.set(handle, { done, fail });
    try {
      if (this.fast) {
        finish(this, handle);
        done();
      }
      await Promise.race([handle.finished, ended]);
    } finally {
      this.live.delete(handle);
    }
  }

  /**
   * @internal Called by the controller when it stops `handle` for good
   * (after a failure or a refusal): the wait for it ends, and a newer
   * action's supersede does not finish it again.
   */
  release(handle: AnimationHandle): void {
    const entry = this.live.get(handle);
    if (!entry) return;
    this.live.delete(handle);
    entry.done();
  }

  /** @internal Called by the queue when a newer action arrives. */
  supersede(): void {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    for (const [handle, { done, fail }] of this.live) {
      // A finish that throws (a timeline callback) fails this action, which
      // then recovers, rather than the call that queued the newer one.
      try {
        finish(this, handle);
        done();
      } catch (error) {
        fail(error);
      }
    }
  }
}

/**
 * Runs actions one at a time, in the order they were queued. Queuing an
 * action supersedes every earlier one still running or waiting: their
 * animations jump to the end and their async waits are aborted, so they
 * finish quickly, in order, with the right end state. Only the newest
 * action animates, and every action's promise resolves.
 */
export class ActionQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly pending = new Set<ActionContext>();

  /**
   * Queue an action. It supersedes every action ahead of it, unless
   * `supersede` is false (an action nobody asked for, such as a take-out
   * after a hold).
   */
  run<T>(
    skipAnimation: boolean,
    action: (ctx: ActionContext) => Promise<T>,
    supersede = true
  ): Promise<T> {
    if (supersede) this.supersedeAll();
    const ctx = new ActionContext(skipAnimation);
    this.pending.add(ctx);
    const result = this.tail
      .then(() => action(ctx))
      .finally(() => this.pending.delete(ctx));
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** How many actions are queued or running. */
  get size(): number {
    return this.pending.size;
  }

  /** Whether `ctx` is the only action queued or running. */
  isOnly(ctx: ActionContext | undefined): boolean {
    return (
      ctx !== undefined && this.pending.size === 1 && this.pending.has(ctx)
    );
  }

  /** Cut every queued action short, as a newer one would. */
  supersedeAll(): void {
    for (const ctx of this.pending) ctx.supersede();
  }

  /** Resolves once every queued action has finished. */
  idle(): Promise<void> {
    return this.tail.then(() => undefined);
  }
}

/** One update's data and the problems found applying it at its turn. */
export interface Patch {
  params: { data: unknown };
  problems?: string[];
}

interface WaitingCall {
  at: number;
  skip: boolean;
  patch?: Patch;
  /** The hold's take-out is spent if a play or stop moved its deadline. */
  current?: () => boolean;
  run(ctx: ActionContext, patches: Patch[]): Promise<ReturnPayload>;
  answer(result: ReturnPayload): void;
}

/** A turn, frozen when it starts (or when asked before an endless cut). */
interface Turn {
  first: WaitingCall;
  patches: Patch[];
  answer(result: ReturnPayload): void;
}

/**
 * The controller's alternative to ActionQueue. Only the running action
 * owns a context. Waiting calls have no side effects, so disposal can
 * answer them without starting them. A skip keeps its place and speeds
 * up everything ahead of it, including each still-waiting group.
 */
export class WaitingQueue {
  readonly #calls: WaitingCall[] = [];
  #ready: Turn | undefined;
  /** The first pending skip caps every turn ahead of it at its call time. */
  readonly #skips: number[] = [];
  readonly #now: () => Promise<number | undefined>;
  #running: ActionContext | undefined;
  // The last animation can end before the body answers. Disposal waits
  // for those answers as well as for the action currently on screen.
  readonly #settling = new Set<Promise<void>>();
  #starting = false;
  /** Only true while starting a successor in the player's callback. */
  pinned = false;
  #disposed = false;
  #endless: ((patches: Patch[]) => ReturnPayload | undefined) | undefined;

  constructor(now: () => Promise<number | undefined>) {
    this.#now = now;
  }

  get size(): number {
    return Number(!!this.#running) + Number(!!this.#ready) + this.#calls.length;
  }

  run(
    skip: boolean,
    run: WaitingCall['run'],
    options: Pick<WaitingCall, 'patch' | 'current'>,
    at: number
  ): Promise<ReturnPayload> {
    if (this.#disposed) return Promise.resolve(disposed);
    return new Promise((answer) => {
      this.#calls.push({ skip, run, answer, ...options, at });
      if (skip) {
        this.#skips.push(at);
        this.#running?.supersede();
      }
      this.#advance(at);
    });
  }

  /**
   * Register an endless handle in its build, so even a cut before the
   * controller awaits it goes through ActionContext. A throwing finish()
   * then fails the action it belongs to. After an endless first half was
   * cut, finish the second half in its pinned build too, before any await.
   */
  watch(
    handle: AnimationHandle,
    at: number,
    ask: (patches: Patch[]) => ReturnPayload | undefined
  ): Promise<void> | undefined {
    const ctx = this.#running;
    if (!ctx || (!this.#ready && handle.ends?.() !== false)) return;
    const playing = ctx.animate(handle);
    playing.catch(() => undefined);
    // A skipped action already finishes at once. Its successor keeps
    // its own turn and mustn't be asked as an endless cut.
    if (!ctx.fast) {
      this.#endless = ask;
      this.#advance(at);
    }
    return playing;
  }

  /** A moved deadline doesn't separate the updates on either side. */
  #head(): WaitingCall | undefined {
    while (this.#calls[0]?.current?.() === false) {
      this.#calls.shift()!.answer(ok());
    }
    return this.#calls[0];
  }

  #take(at: number): Turn | undefined {
    const first = this.#head();
    if (!first) return;
    this.#calls.shift();
    const calls = [first];
    const patches: Patch[] = [];
    if (first.patch) {
      // As in the planner, a patch called at the start waits behind
      // this group. Guard the start here too in case a skip arrived
      // while the previous turn was awaiting #now().
      const start = Math.min(at, this.#skips[0] ?? Infinity);
      patches.push(first.patch);
      for (;;) {
        const next = this.#head();
        if (!next?.patch || next.at >= start) break;
        this.#calls.shift();
        calls.push(next);
        patches.push(next.patch);
      }
    }
    return {
      first,
      patches,
      answer(result) {
        for (const call of calls) {
          // A refusal or failure belongs to the group. A success shares
          // setResult(), but each patch has its own data problems.
          call.answer(
            call.patch && result.statusCode === 200
              ? { ...result, ...ok(call.patch.problems) }
              : result
          );
        }
      },
    };
  }

  owns(ctx: ActionContext): boolean {
    return this.#running === ctx;
  }

  /** Called in after(), before the player's pin is released. */
  handover(at: number): void {
    this.#running = undefined;
    this.#endless = undefined;
    this.#advance(at, true);
  }

  #advance(at: number, pinned = false): void {
    if (this.#disposed) return;
    if (this.#running) {
      const endless = this.#endless;
      if (!endless) return;
      // Leave the watch installed after a refusal. The next call can
      // still cut, even a stop already waiting behind that group.
      for (;;) {
        const turn = this.#take(at);
        if (!turn) return;
        // While asking the graphic, another call can arrive or dispose
        // can cancel the queue. This turn has left the list but hasn't
        // started, so it still needs its own cancellation answer.
        this.#endless = undefined;
        const refusal = turn.patches.length ? endless(turn.patches) : undefined;
        if (this.#disposed) {
          turn.answer(disposed);
          return;
        }
        if (refusal) {
          this.#endless = endless;
          turn.answer(refusal);
          continue;
        }
        this.#ready = turn;
        this.#running.supersede();
        return;
      }
    }
    // A turn with no animation (even a refusal) may hand over before
    // run returns. Drain it here, without nesting one build in another.
    if (this.#starting) return;
    this.#starting = true;
    try {
      while (!this.#running && !this.#disposed) {
        const turn = this.#ready ?? this.#take(at);
        if (!turn) break;
        this.#start(turn, at, pinned);
        pinned = true;
      }
    } finally {
      this.#starting = false;
      this.pinned = false;
    }
  }

  #start(turn: Turn, at: number, pinned: boolean): void {
    this.#ready = undefined;
    const ctx = new ActionContext(turn.first.skip);
    this.pinned = pinned;
    this.#running = ctx;
    if (turn.first.skip) this.#skips.shift();
    if (this.#skips.length) ctx.supersede();
    const settled = turn.first
      .run(ctx, turn.patches)
      .catch(failure)
      .then(async (result) => {
        turn.answer(result);
        // A retired context now owns only its answer.
        if (!this.owns(ctx)) return;
        this.#endless = undefined;
        // When a group can form, use the animator's time at this turn.
        // An endless cut already froze its group. A skip has its own time.
        let time = this.#skips[0];
        if (
          !this.#ready &&
          time === undefined &&
          this.#head()?.patch &&
          this.#calls.length > 1
        ) {
          try {
            time = await this.#now();
          } catch (error) {
            // If writing the frame failed, don't strand the queue or
            // guess which calls to merge. Let each run see its own error.
            console.error(error);
          }
        }
        this.#running = undefined;
        this.#advance(time ?? at);
      });
    this.#settling.add(settled);
    void settled.then(() => this.#settling.delete(settled));
  }

  dispose(): Promise<void> {
    this.#disposed = true;
    this.#ready?.answer(disposed);
    this.#ready = undefined;
    for (const call of this.#calls.splice(0)) call.answer(disposed);
    this.#running?.supersede();
    // dispose() may itself be called from the synchronous start of run().
    return Promise.resolve().then(async () => {
      await Promise.all(this.#settling);
    });
  }
}

const disposed = { statusCode: 409, statusMessage: 'Disposed' };
