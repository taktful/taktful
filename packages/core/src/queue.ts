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
        handle.finish();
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
        handle.finish();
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
