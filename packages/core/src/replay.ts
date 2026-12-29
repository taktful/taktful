import type { DataOf, GraphicDescriptor } from '@taktful/schema';
import type { AnimatorHost, GraphicHooks } from './controller.ts';
import type { DataChange, Plan, PlannedSegment, Segment } from './plan.ts';
import {
  assertNotPromise,
  handlerOf,
  isErrorOf,
  UnsupportedError,
} from './protocol.ts';
import type { PlanningPass } from './schedule.ts';

/**
 * What an animation library gives the replay: how to make a part of what a
 * hook returned, and how to draw it. A part is placed only forwards within
 * a replay; an earlier frame reverts every part and replays from the start.
 */
export interface ReplayParts<R, P> {
  /**
   * The part a hook's return makes, ready to be placed at its segment's
   * start. Called right after the hook, from the state the parts before it
   * left.
   */
  build(returned: R): P;
  /** How long it plays, in ms, from its segment's start; Infinity, never ends. */
  length(part: P): number;
  /** Drawn as it is `elapsed` ms after its segment's start (before its end). */
  place(part: P, elapsed: number): void;
  /** Drawn as it is once ended, as a newer action leaves it in real time. */
  toEnd(part: P): void;
  /** Undo what it drew and how it was handed over; newest first. */
  revert(part: P): void;
  /**
   * After the reverts that undo a pass or a frame: undo what its hooks did
   * to the parts it did not build (built in an earlier pass, and kept).
   */
  revertUnbuilt?(): void;
  /** Around every synchronous step of a pass or a frame. */
  around?<T>(run: () => T): T;
  /**
   * Inside around(): around the hook of each segment, `update()` (inside that
   * of the half that asks for it), and what the planner asks in a pass:
   * `hold()`, `stepCount()` and `update()`. Also for a segment with no hook to
   * call, such as a cut. For a library with state for the whole page, which a
   * hook that catches an error can leave broken.
   * The graphic's render() and reset() go through `Animator.render` and
   * `Animator.userHook`. Call `run` once, at once, and return what it returns.
   */
  hook?<T>(run: () => T): T;
}

/**
 * Run a hook that may refuse; null when it did, with the refusal set as
 * the segment's (the plan's `refusals`).
 */
const unlessRefused = <T>(
  segment: Segment<unknown>,
  build: () => T
): T | null => {
  try {
    return build();
  } catch (error) {
    if (!isErrorOf(error, UnsupportedError)) throw error;
    segment.refusal = error;
    return null;
  }
};

/**
 * Non-real-time frames from the hooks an animator plays in real time, by
 * replaying the schedule up to the frame's time, as real time would have
 * played it: from the rest state, every animation that has started by then,
 * in order, each built after its own data is rendered, the finished ones
 * run to their end and the running one to its place.
 *
 * - A hook builds its animation from what is on screen when it is called,
 *   as in real time, so animations "from where it is" work.
 * - An update's halves are built from one `update()` call, with the new
 *   data rendered between them.
 * - A frame later than the last one builds only what started since; an
 *   earlier one replays from the start.
 * - A part that refuses (throws an UnsupportedError) stays out of the
 *   schedule, as it would in real time; a seek at or after it answers the
 *   refusal (`drawnPlan`).
 * - A step that fails as live fails its action (a hook or a render that
 *   throws) ends the plan: a seek before it draws as live does then, and
 *   a seek at or after it fails with that error (issue 1, item 161).
 * - An update whose result gives `onAir` fails the same way from its
 *   second half, where live starts it: replay can't draw it (item 163).
 */
export function replay<D extends GraphicDescriptor, R, P>(
  graphic: AnimatorHost<D, R>,
  parts: ReplayParts<R, P>
): {
  seek(ms: number): Promise<void>;
  drawnPlan(): Plan<DataOf<D>> | undefined;
  teardown(): void;
} {
  type Planned = PlannedSegment<DataOf<D>>;
  // Read when needed: the hooks exist once setup() has run, in load().
  const hooks = () => graphic.hooks as GraphicHooks<D, R>;
  const around = <T>(run: () => T): T =>
    parts.around ? parts.around(run) : run();
  const call = <T>(run: () => T): T => (parts.hook ? parts.hook(run) : run());

  /** The segment's part; undefined for none, null if refused. */
  const build = (segment: Segment<DataOf<D>>): P | undefined | null => {
    const { data } = segment;
    // The first half of an update (its out, or a retake's takeout) is built
    // with `graphic.data` already the new data, as in real time; the old
    // data stays rendered.
    const firstHalf =
      segment.update &&
      (segment.kind === 'updateOut' || segment.kind === 'takeout');
    const hook = () =>
      unlessRefused(segment, (): R | undefined => {
        switch (segment.kind) {
          case 'take':
            return hooks().take?.(segment.step ?? 0, data);
          case 'takeout':
            return hooks().takeout?.(data);
          case 'step':
            return hooks().step?.(segment.step ?? 0, segment.from ?? 0, data);
          case 'custom':
            return handlerOf<(p: unknown, d: DataOf<D>) => R | undefined>(
              hooks().actions,
              segment.id ?? ''
            )?.(segment.payload, data);
          case 'updateOut':
          case 'updateIn': {
            const update = updateOf(segment.update!);
            if (segment.kind === 'updateOut') return update?.out?.();
            // Live starts onAir here, after the render and before in().
            // End the plan here (item 161) without starting an animation
            // replay can't draw or revert (item 163). Read as live reads it
            // (an onAir that is undefined is none), never called.
            if (update?.onAir) {
              throw new Error(
                `"${graphic.descriptor.id}": this animator can't export update().onAir(). Export fails from the update's second half whenever onAir is given, without calling it: leave it out for export, or use tempo, whose export draws it.`
              );
            }
            return update?.in?.();
          }
          case 'cut':
            return undefined;
        }
      });
    const returned = firstHalf
      ? graphic.withData(segment.update!.next, () => call(hook))
      : call(hook);
    if (returned === null) return null;
    assertNotPromise(
      returned,
      `The ${segment.kind} hook of "${graphic.descriptor.id}"`
    );
    return returned === undefined ? undefined : parts.build(returned);
  };

  /**
   * One `update()` call per update in a pass, shared by its two halves (the
   * planner gives both the same `update` object), against the DOM of that
   * pass: render() may have replaced what an earlier pass, or an earlier
   * update with the same data, animated.
   */
  let updates = new Map<
    object,
    ReturnType<NonNullable<GraphicHooks<D, R>['update']>>
  >();
  const updateOf = (update: { prev: DataOf<D>; next: DataOf<D> }) => {
    // First asked when the first half is built, with `graphic.data` the
    // new data then (see build()), as in real time.
    if (!updates.has(update)) {
      updates.set(
        update,
        call(() => hooks().update?.(update.prev, update.next))
      );
    }
    return updates.get(update);
  };

  // `only`: rendered without its preparation, or refused when rendered
  // again, which counts for this occurrence of the data only. Later off-air
  // updates can leave and return to the same JSON value between seeks, and
  // it is then rendered again, prepared.
  let shown: { key: string; only?: DataOf<D> } | undefined;
  /**
   * `data` rendered, unless it is shown; `again`, even then. Refused then,
   * it still counts as shown: real time goes on with what is on the page,
   * and doesn't render it again before the next hook (item 345).
   */
  const show = (
    data: DataOf<D>,
    again?: DataChange<DataOf<D>>['again'],
    resetFollows = false
  ) => {
    const key = JSON.stringify(data);
    if (!again && key === shown?.key && (!shown.only || shown.only === data))
      return;
    // Forgotten first: a render() that refuses may have written half of
    // its data, so the data before is rendered again, not skipped.
    shown = undefined;
    try {
      graphic.showFrame(data, resetFollows, again === 'refused');
    } catch (error) {
      if (again && isErrorOf(error, UnsupportedError))
        shown = { key, only: data };
      throw error;
    }
    shown = { key, only: again === 'refused' ? data : undefined };
  };

  /**
   * The start of a replay or a planning pass, as load(): off air, the load
   * data rendered over the rest state, whatever a hook wrote by itself
   * before, then at rest again. The rest state is the load data's from the
   * first reset on: reset() and rest() may read it.
   */
  const load = (data: DataOf<D>) => {
    graphic.setFrameState(false, undefined);
    graphic.withData(data, () => graphic.reset());
    show(data);
    graphic.reset();
  };

  /**
   * The data changes, each rendered at its own time, in the state the plan
   * has then, as real time renders them: an update off air, also one a
   * later update replaces before anything plays, and the data shown rendered
   * again (`again`: after an update off air whose render refused,
   * and at the play or custom action after it or a cut that prepares it
   * again). The rest state follows each. A second half's data (`inSegment`)
   * is rendered in enter(), after a retake's reset.
   * `next` is the first change not looked at yet. A planning pass passes
   * the plan so far, whose last change (an update's own, never `again`)
   * the planner may take back: `next` then steps back to its end.
   */
  let next = 0;
  const renderChanges = (
    plan: Plan<DataOf<D>>,
    before: (change: DataChange<DataOf<D>>) => boolean
  ) => {
    const changes = plan.dataChanges;
    next = Math.min(next, changes.length);
    for (; next < changes.length && before(changes[next]!); next++) {
      const change = changes[next]!;
      if (change.inSegment) continue;
      graphic.setFrameState(change.onAir, change.step);
      if (!change.again) {
        show(change.next);
        continue;
      }
      try {
        show(change.next, change.again);
      } catch (error) {
        if (!isErrorOf(error, UnsupportedError)) throw error;
        // A trailing recovery may first run at the seek, after measuring.
        if (change.again === 'refused')
          graphic.planning.refuseRecovery(change, error);
      }
    }
  };

  /**
   * The updates whose second half rendered the new data before its hook
   * refused, as a planning pass found. The plan leaves that half out.
   */
  const renderedNext = new WeakSet<object>();

  /** The update whose retake enter() reset for, in the segment just entered. */
  let retakeReset: { prev: DataOf<D>; next: DataOf<D> } | undefined;

  /**
   * A cut renders the old data in the off-air state, even when it is the
   * data shown, then resets (leave()), as real time's #offAir: no rest
   * state between.
   *
   * The rest state where real time applies it: after the load data is
   * rendered (the start of a replay or a planning pass), after a takeout or
   * a cut (leave()), and in a retake between its takeout and the new data
   * (enter() of its take), never between a render and a take. A retake's
   * takeout the planner drops (nothing played, the data refused) so leaves
   * no rest state behind.
   *
   * In a retake it is the new data's rest state, over which real time
   * renders the new data: reset() and rest() may read the data.
   *
   * A cut after a retake's take, or its render, refused (`afterReset`):
   * real time reset before that render, so the cut resets first, as
   * tempo's export does (§7). A planning pass, which entered the refused
   * take and made its reset there, does not reset again; a replay, whose
   * plan leaves the take out, does.
   *
   * In real time, and in a planning pass, a refused second half (or
   * retake's take) has just rendered the new data when the cut comes. The
   * replay's plan leaves that half out, so the replay renders the new data
   * here, on air, after the retake's reset. What it writes can outlast the
   * cut: all of it when the cut's own render refuses, else what that render
   * doesn't write over.
   */
  const enter = (segment: Segment<DataOf<D>>) => {
    const resetBefore = retakeReset;
    retakeReset = undefined;
    graphic.setFrameState(segment.onAirBefore, segment.stepBefore);
    if (segment.kind === 'take' && segment.update) {
      graphic.withData(segment.update.next, () => graphic.reset());
      retakeReset = segment.update;
    }
    if (
      segment.kind === 'cut' &&
      segment.afterReset &&
      resetBefore !== segment.update
    ) {
      graphic.withData(segment.update!.next, () => graphic.reset());
    }
    if (segment.kind === 'cut') {
      const { update } = segment;
      if (update && renderedNext.has(update)) show(update.next);
      graphic.setFrameState(false, undefined);
      try {
        show(segment.data, segment.unprepared ? 'refused' : 'prepared', true);
      } catch (error) {
        // The old data can itself refuse. Live answers that refusal and
        // still resets the graphic.
        if (!isErrorOf(error, UnsupportedError)) throw error;
        segment.refusal = error;
      }
    } else show(segment.data);
  };
  /** After a segment has ended: see enter(). */
  const leave = (segment: Segment<DataOf<D>>) => {
    if (
      segment.kind === 'cut' ||
      (segment.kind === 'takeout' && !segment.update)
    ) {
      graphic.reset();
    }
  };

  /**
   * The plan, with each segment's length from its part, built in order
   * from the state the ones before leave, as replay builds it.
   */
  const planPass: PlanningPass<DataOf<D>> = (initial, plan) => {
    // Measuring starts from a clean page: what the last plan built goes.
    // (The schedule runs a pass only when its plan is out of date.)
    revertAll();
    const built: P[] = [];
    shown = undefined;
    retakeReset = undefined;
    updates = new Map();
    try {
      return around(() => {
        // From the start, as replay.
        load(initial);
        return plan(
          (segment, planned) => {
            try {
              // The data rendered before the segment, as the replay renders
              // it (seek()), so the hook is built from the same page.
              renderChanges(planned, (c) => c.at <= segment.start);
              enter(segment);
            } catch (error) {
              // render() refusing the segment's data refuses the segment.
              if (!isErrorOf(error, UnsupportedError)) throw error;
              segment.refusal = error;
              return null;
            }
            const part = build(segment);
            if (part === null) {
              const { kind, update } = segment;
              if (update && (kind === 'updateIn' || kind === 'take'))
                renderedNext.add(update);
              return null;
            }
            if (part !== undefined) {
              built.push(part);
              parts.toEnd(part);
            }
            leave(segment);
            return part === undefined ? undefined : parts.length(part);
          },
          undefined,
          // At an accepted update off air, and before the planner asks
          // hold() or update(): the page at `at`, as real time has it then,
          // the data changes rendered there first (the data shown prepared
          // again after a cut, before the play's hold()), and the data in
          // effect in its state. A render() that refuses there is recorded
          // by the schedule, which plans again.
          (at, data, state, planned) => {
            renderChanges(planned, (c) => c.at <= at);
            graphic.setFrameState(state.onAir, state.step);
            show(data);
          },
          true,
          // A setter drawn by toEnd(), or the query before, may have left the
          // library's state broken, and a wrong answer stays in the plan.
          call
        );
      });
    } finally {
      try {
        revertParts(built);
      } finally {
        next = 0;
        shown = undefined;
        updates = new Map();
        graphic.setFrameState(false, undefined);
      }
    }
  };

  /**
   * Undo what was built, the newest first, then what the hooks did to the
   * parts not built. Every part is tried, also after one threw (what else
   * is in the one that threw is up to its adapter), and then the first error
   * is thrown, whatever its value, also over what the pass or the frame threw,
   * since the page is not as it was.
   */
  function revertParts(built: readonly (P | undefined)[]) {
    let failed: { error: unknown } | undefined;
    const attempt = (undo: () => void) => {
      try {
        undo();
      } catch (error) {
        failed ??= { error };
      }
    };
    for (const part of [...built].reverse()) {
      if (part !== undefined) attempt(() => parts.revert(part));
    }
    attempt(() => parts.revertUnbuilt?.());
    if (failed) throw failed.error;
  }

  /** The parts built for the frame on screen, in order. */
  let live: { segment: Planned; part: P | undefined; ended: boolean }[] = [];
  /** The plan `live` was built from, as the schedule last measured it. */
  let current: Plan<DataOf<D>> | undefined;
  let lastMs = -Infinity;

  function revertAll() {
    const built = live.map(({ part }) => part);
    live = [];
    next = 0;
    shown = undefined;
    retakeReset = undefined;
    updates = new Map();
    revertParts(built);
  }

  /** Run a built part to where it is at `ms`. */
  const place = (entry: (typeof live)[number], ms: number) => {
    if (entry.ended) return;
    const { segment, part } = entry;
    if (segment.skip || ms >= segment.start + segment.duration) {
      if (part !== undefined) parts.toEnd(part);
      entry.ended = true;
      leave(segment);
      return;
    }
    if (part !== undefined) parts.place(part, ms - segment.start);
  };

  return {
    async seek(ms) {
      // The schedule caches the plan until it changes: a new plan object
      // is a changed schedule, and the replay starts over.
      let planned: Plan<DataOf<D>>;
      try {
        planned = await graphic.measuredPlan(planPass, ms);
      } catch (error) {
        // Planning failed, or a step at or before `ms` failed as live fails
        // its action (issue 1, item 161): the plan is dropped, and what
        // was built with it too. A pass has tried to undo its own parts
        // already: only a frame still shown is left to undo.
        if (shown || live.length > 0) revertAll();
        current = undefined;
        lastMs = -Infinity;
        throw error;
      }
      if (planned !== current) {
        revertAll();
        current = planned;
        lastMs = -Infinity;
      }
      if (ms < lastMs) revertAll();
      try {
        // Every render, reset and hook of a frame inside around().
        around(() => {
          // Nothing shown: the replay starts over. A forward seek goes on
          // from the page as it is, also before the first segment.
          if (!shown) {
            // From the start, as in planPass().
            load(planned.dataAt(-Infinity));
          }
          const { segments } = planned;
          // Only the last part built can still be running.
          const last = live.at(-1);
          if (last) place(last, ms);
          while (
            live.length < segments.length &&
            segments[live.length]!.start <= ms
          ) {
            const segment = segments[live.length]!;
            renderChanges(
              planned,
              (c) =>
                c.at < segment.start ||
                (c.at === segment.start && c.seq < segment.seq)
            );
            enter(segment);
            const entry = {
              segment,
              part: build(segment) ?? undefined,
              ended: false,
            };
            live.push(entry);
            place(entry, ms);
          }
          // The state at this frame, for whoever reads it, render() included:
          // data that changed with nothing to animate (off air) shows from its
          // time on, in the state at that time, as render() was checked in it.
          // Inside a segment the data is the segment's already.
          renderChanges(planned, (c) => c.at <= ms);
          const state = planned.stateAt(ms);
          graphic.setFrameState(state.onAir, state.step);
          show(planned.dataAt(ms));
        });
      } catch (error) {
        // What was built is thrown away: the next seek replays from the start.
        revertAll();
        lastMs = -Infinity;
        throw error;
      }
      lastMs = ms;
    },
    drawnPlan: () => current,
    teardown() {
      // Real time drew nothing here, and the undoing may do work of its own
      // (GSAP's wakes its ticker).
      if (graphic.renderType === 'non-realtime') revertAll();
      current = undefined;
    },
  };
}
