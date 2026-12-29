import type { GraphicDescriptor } from '@taktful/schema';
import {
  createPlayer,
  createProgram,
  type Animation,
  type Clock,
  type MarkerReport,
  type Playback,
  type Program,
  type Player,
} from '@taktful/tempo';
import type { RenderCharacteristics } from 'ograf';
import {
  GraphicController,
  type Animator,
  type AnimatorHost,
  type GraphicHooks,
  elementOf,
  type SetupOptions,
  type OgrafElementConstructor,
  type AnimationHandle,
} from '@taktful/core';
import { checkpointsOff, isTempoError, probeOf, refusal } from './common.ts';
// Only types: export.ts is imported dynamically, by a non-real-time load
// alone (docs/pages/tempo-graphics.html, "What loads when").
import type { NonRealTime } from './export.ts';

/**
 * Graphics animated with tempo (`@taktful/tempo`), whose frame at a time
 * is a pure function of that time, so a non-real-time frame is the frame
 * real time showed. docs/pages/tempo-graphics.html has the rules a graphic
 * keeps.
 *
 * - Hooks return tempo animations (`timeline()`, `to()`, …), built from
 *   what is rendered, as with GSAP; tempo reads the page when it places
 *   them (in non-real time, in the build that first places them: see
 *   TempoHooks).
 * - The stylesheet is the rest state. A reset puts back every channel tempo
 *   wrote (`player.reset()`); `rest()` gives an animation for a rest state
 *   the stylesheet does not have.
 * - Every render goes through tempo's `update()`. A render must not write
 *   what an animation wrote since the last reset (a counted-up score): put
 *   such data in an update's `in` animation (`set(el, { text })`) or let
 *   the update retake.
 * - `whileOnAir()` loops are drawn in non-real time too.
 * - Non-real time builds each frame from the latest export checkpoint
 *   before it, so renders and hooks keep the render contract (TempoHooks,
 *   and docs/pages/tempo-graphics.html, "The render contract").
 */

/**
 * The hooks of a tempo graphic.
 *
 * Non-real time builds a frame from the latest export checkpoint at or
 * before it, skipping the events before it: a render with nothing placed
 * since the last reset, or, on air, an update in place, entered by
 * rewinding the program to the mark taken before it. The frame is live's
 * when the graphic keeps the render contract (docs/pages/tempo-graphics.html,
 * "The render contract"):
 *
 * - First part, for every export: the page after `render(data)` depends
 *   only on the data, the prepared data, `onAir` and `currentStep`, and
 *   what the animations show then, whatever page it starts from; hooks
 *   write the page only through the animations they return (split text
 *   and measure in `render()`); what a `reset()` hook writes depends only
 *   on the data shown, the state and the page, and it writes it again or
 *   removes it in every other state.
 * - Second part, for checkpoints: what a hook returns or reads depends
 *   only on the event's data and state, the prepared data, what is fixed
 *   for the schedule (`planned()` and `stateAt()` once planning is done)
 *   and in `setup()`, and the page at its time (the build that first
 *   places it, below); state a render or a hook keeps for later ones is
 *   rebuilt by the render from its data; a render's refusal does not depend
 *   on the page it starts from or on earlier events.
 * - Reading the plan: export plans in stretches, only as far as the seeks
 *   need. Whether a hook, a render or a bind (a function value tempo calls
 *   when it binds an animation a hook returns) reads `graphic.planned()`
 *   or `graphic.stateAt()` depends only on its data: once planning sees a
 *   read, it plans the whole schedule. A read in a hook, a render or a
 *   bind first seen in a build is a contract break (a drop). An ease or a
 *   formatter tempo samples at a write may read it; a read first seen
 *   there makes the plan whole and the seek builds again. An ease, a
 *   formatter or a bind's function value keeps no answer from the plan
 *   from one call to the next.
 * - On air (on-air checkpoints, entered by a rewind to the update before the
 *   time sought): what `in()` reads is its own update's. An `update()`
 *   result holds elements only as targets `in()` binds, or as elements no
 *   render replaces; `in()` finds any other element it reads in the page at
 *   its call, and what it reads through an element kept from before the
 *   render does not depend on which element the render made. A graphic
 *   that takes an animated element out of the page has no on-air
 *   checkpoint while it stays out. A rewind whose update finds an animated
 *   element elsewhere than where it stood misses: export starts over from
 *   the checkpoint before, which is reported (`TempoProbe.entered`) and is
 *   not a drop.
 * - What taktful asks besides, with checkpoints or without: a render's
 *   refusal depends only on its data and the prepared data (not on `onAir`
 *   or `currentStep`); what planning decides does not depend on the
 *   renders the planning walk performs; `reset()` is called at every
 *   reset of the schedule while it is planned; `hold()`, `update()` and
 *   `prepare()` write nothing and keep nothing beyond what they return,
 *   and `prepare()`'s result depends only on its data; only `setup()` and
 *   `render()` set a `rest()` or `reset()` key, or `checkpoints: false`,
 *   and a render by its data alone (the key counts from the first step
 *   that shows that data).
 *
 * `ografLiveEqualsExport()` over a schedule that reaches a checkpoint is
 * what finds a graphic that breaks the second part; it fails on a drop
 * (something threw after a start-over) and names a hook that writes the
 * stage. Its stage watch sees only synchronous writes inside the stage.
 *
 * In non-real time, a hook reads the page as the build that first places
 * its action left it. Later seeks reuse what that build placed, forward or
 * back. A seek builds again from a checkpoint, and calls the hooks of the
 * actions after it again, only after a seek back past a render, a seek past
 * a later checkpoint, a new schedule, or a seek after one that threw;
 * actions before that checkpoint keep what they were placed with. So a hook
 * that measures the page must not depend on changes the host makes to the
 * page between seeks.
 */
export interface TempoHooks<
  D extends GraphicDescriptor,
  P = unknown,
> extends GraphicHooks<D, Animation, P> {
  /**
   * An animation placed after every reset, for a rest state the stylesheet
   * does not give (a `set()` of what is off screen).
   */
  rest?(): Animation | undefined;
  /**
   * Real time: a marker an animation passed (`.marker(name)`). Never called
   * in non-real time, so it must not change what is on screen.
   */
  marker?(report: MarkerReport): void;
  /**
   * `false`: export builds this graphic from the load, as before
   * checkpoints, and promises no more than that. For a graphic that keeps
   * the first part of the render contract and what taktful asks besides,
   * but not the second part (state kept in a closure that a render does not
   * rebuild from its data). It relaxes nothing else. Default (left out, or
   * `undefined`): on. Any other value (`true`, `0`, `null`, `'false'`) is
   * an error, live and in export: from `setup()` it fails the load before
   * `build()`, `prepare()` or the load's render runs; set by a render, it
   * fails that render. Set by any other hook (a take, already a contract
   * break), it fails live at the next render, and in export every seek of a
   * schedule that runs that hook. See docs/pages/tempo-graphics.html,
   * "Checkpoints, and opting out".
   */
  checkpoints?: false;
}

/**
 * The clock a renderer gives in `renderCharacteristics.v_clock` (a vendor
 * key): a tempo Clock it owns, such as the station clock, or a test's.
 */
const clockOf = (characteristics: RenderCharacteristics): Clock | undefined => {
  const clock = (characteristics as { v_clock?: Partial<Clock> } | undefined)
    ?.v_clock;
  return clock &&
    typeof clock.now === 'function' &&
    typeof clock.frame === 'function' &&
    typeof clock.timeout === 'function'
    ? (clock as Clock)
    : undefined;
};

/** What `renderCharacteristics.v_tempoProbe` is handed, one key per call. */
export interface TempoProbe {
  /** Real time: the player, once, when the adapter makes it. */
  player?: Player;
  /** Non-real time: the program, once, when the adapter makes it. */
  program?: Program;
  /**
   * Non-real time, each time the adapter plans a schedule: how many
   * candidates (export checkpoints) after the load the plan has. With none,
   * every export frame is built from the load, and a frame comparison
   * finds no violation of the second part of the render contract.
   */
  candidates?: number;
  /**
   * Non-real time, at each drop: something threw (or a segment the plan
   * placed was refused) in a build that started over from a candidate, so
   * the seek built from the load and the plan's candidates are off. `at`
   * is the time sought, `error` what was thrown or a description of the
   * refused segment, `loadThrew` whether the build from the load threw as
   * well. A drop proves the graphic breaks the render contract or what
   * taktful asks besides it (docs/pages/tempo-graphics.html, "The render
   * contract").
   */
  dropped?: { at: number; error: unknown; loadThrew: boolean };
  /**
   * Non-real time, test only, when a stretch of planning starts its walk:
   * the program's calls in the seek before it are those of the build the
   * stretch plans on from, and those after it, to `planned`, the walk's.
   */
  walking?: true;
  /**
   * Non-real time, test only, after each stretch of planning (§7): the plan
   * so far, made when called (a probe that does not call it pays nothing).
   */
  planned?: () => PlannedSoFar;
  /**
   * Non-real time, test only: where each build entered (§7). `how`: from
   * the load, by a start-over at a candidate of the first kind, by a rewind
   * to an on-air candidate's mark, or a rewind that missed, after which the
   * same seek starts over (`cause`: `'at'`, the bound targets stood
   * elsewhere after the step; `'refused'`, the step was refused before its
   * place check). `at` is the time of the event entered, the candidate's for
   * a rewind and a miss alike. A miss is `free` when it leaves the plan's
   * on-air candidates on (§5.6).
   */
  entered?: {
    at: number;
    how: 'load' | 'start-over' | 'rewind' | 'missed';
    cause?: 'at' | 'refused';
    free?: boolean;
  };
  /**
   * Non-real time, test mode only (`v_tempoCheckpoints: 'check'`): after
   * each seek, the steps its rewinds were charged and replayed so far, and
   * how many rewinds its budget skipped (§7).
   */
  testMode?: { charged: number; replayed: number; skipped: number };
  /**
   * Non-real time, test only: how many checking renders after a stretch of
   * planning have run while marks were held, reported at each. Always an
   * adapter bug (the planning walk skipped a value), and in the test mode
   * an `AdapterBugError` too (§7), so a test asserts it never comes.
   */
  checkTaint?: number;
}

/** The plan so far, for the tests of planning in stretches. */
export interface PlannedSoFar {
  /**
   * The final steps in the order they are built: each event as JSON
   * (`seq`, `finishSeq` and a segment's `duration` left out; a finish and a
   * rest state carry the time it ends).
   */
  steps: {
    kind: 'segment' | 'finish' | 'leave' | 'data';
    at: number;
    event: string;
  }[];
  /** The times of the candidates after the load that count. */
  candidates: number[];
  /** Every event before this time is planned and final. */
  covered: number;
  /** Planned to the end, or to be (a read of the plan, a late key, the fallback). */
  whole: boolean;
  done: boolean;
  /**
   * Where the last stretch planned from: the load (a new plan or a round
   * from the load), on from a build whose start is a candidate, or on from
   * a build from the load.
   */
  from: 'load' | 'candidate' | 'build';
  /** The last stretch fell back to whole planning. */
  fallback: boolean;
  /** Rounds the last stretch took. */
  rounds: number;
  /**
   * Test only: what the plan's walk keeps of its on-air candidates, counted
   * before `candidates` reads the plan: the dead ones (`dead`), those found
   * dead that the list of candidates has not taken in yet (`deadOrder`),
   * and the test mode's walk records (`walkRecs`).
   */
  records: { dead: number; deadOrder: number; walkRecs: number };
}

/** A command outside the frame window; a disposed player ignores it. */
const command = (player: Player, run: () => void) => {
  player.outside(run).catch((error: unknown) => {
    if (!isTempoError(error, 'state')) {
      console.error(error);
    }
  });
};

/**
 * A tempo playback as a handle for taktful's `ActionQueue`, for a
 * graphic that plays tempo on a player of its own, without a controller:
 *
 * - `finished` resolves when the playback settles;
 * - `finish()` finishes it at the command time, through `player.outside()`,
 *   as a newer action does live;
 * - `cancel()` depends on `role`. A `'loop'` (as `whileOnAir()`) is let go
 *   of (`release()`), finite or not, so the next loop captures what is
 *   below it, as export has it. An `'action'` playback is let go of when
 *   endless and otherwise stopped where it is (`cancel()`), because
 *   `player.after()` drops its callback on a released playback. An
 *   update's `onAir()` is a `'loop'`;
 * - `holds()`, once it has ended: whether it can still show anything (a
 *   track that fills forwards, a loop, a frozen value).
 */
export function tempoHandle(
  player: Player,
  playback: Playback,
  role: 'action' | 'loop' = 'action'
): AnimationHandle & { cancel(): void; holds(): boolean; ends(): boolean } {
  return {
    finished: playback.finished.then(() => undefined),
    finish: () => command(player, () => playback.finish()),
    cancel: () =>
      command(player, () =>
        role === 'loop' || playback.duration === Infinity
          ? playback.release()
          : playback.cancel()
      ),
    // Ended, it shows nothing more once every track has let go.
    holds: () => playback.spentAt === Infinity,
    // An update's onAir() a skip finishes (issue 1, item 149).
    ends: () => Number.isFinite(playback.duration),
  };
}

/**
 * Plays tempo animations for a GraphicController: in real time on a
 * player, every call through `player.outside()`, what follows an animation
 * built inside `player.after()`, at its end; in non real time on a program,
 * built forward with the seeks.
 */
export function tempoAnimator<D extends GraphicDescriptor>(
  graphic: AnimatorHost<D, Animation>
): Animator<Animation> {
  // Read when needed: the hooks exist once setup() has run, in load().
  const hooks = () => graphic.hooks as TempoHooks<D>;
  const realtime = () => graphic.renderType === 'realtime';

  // Real time. The player is made on first use, so a non-real-time graphic
  // runs no frame loop.
  let player: Player | undefined;
  const live = (): Player => {
    if (player) return player;
    player = createPlayer({ clock: clockOf(graphic.renderCharacteristics) });
    player.on('marker', (report) => hooks().marker?.(report));
    probeOf(graphic.renderCharacteristics)?.({ player });
    return player;
  };
  const playbacks = new WeakMap<AnimationHandle, Playback>();
  /** Per handle startMark() made, the command time it was made at. */
  const marks = new WeakMap<AnimationHandle, number>();

  // Non-real time: the export walk's module, imported by beforeSetup() on
  // a non-real-time load (real time never imports it), and the walk, made
  // at its first use. Not when the import resolves: the walk reads
  // `graphic.planning` when it is made, which exists only once the
  // controller's own import of the planner has settled too, from setup()
  // on. The first use is the load's first rest state, after setup().
  let walkModule: typeof import('./export.ts') | undefined;
  let nrt: NonRealTime<D> | undefined;
  const exp = (): NonRealTime<D> => {
    if (nrt) return nrt;
    if (!walkModule) {
      // The controller did not call beforeSetup() (one older than the
      // adapter), or the walk is used before the load.
      throw new Error(
        'tempo: non-real time before its load (the controller did not call beforeSetup())'
      );
    }
    nrt = walkModule.nonRealTime(graphic, hooks);
    return nrt;
  };

  /**
   * No clear() yet: a reset() now is the rest state `load()` applies right
   * after setup(), before build() and prepare().
   */
  let loading = true;
  /**
   * The hooks as `setup()` returned them, where the adapter first sees
   * them: the load's first rest state, its `reset()` hook (through
   * `userHook`) or `reset` here, which the controller applies right after
   * `setup()`, before `build()`, `prepare()` and the load's render. A bad
   * checkpoints flag fails the load there, so no other hook runs with it,
   * and a render that removes it cannot let it through.
   */
  const checkSetupHooks = () => {
    if (loading) checkpointsOff(hooks(), graphic.descriptor.id);
  };
  /**
   * Puts back the rest animation placed then: before the load's render,
   * or the first clear() when no render comes, or teardown when the load
   * failed first. The load's render reads the
   * stylesheet, as export plans it (the load is a checkpoint, a render
   * with nothing placed since the last reset, §7), and as the render after
   * any other reset does; so the rest animation at load leaves no trace in
   * the program, live or in export.
   */
  let restAtLoad: ((teardown: boolean) => void) | undefined;
  const leaveRestAtLoad = (teardown = false) => {
    const putBack = restAtLoad;
    restAtLoad = undefined;
    putBack?.(teardown);
  };
  /**
   * The rest animation for build() and prepare() at load: on the player in
   * real time, which holds nothing yet; in non-real time, which builds
   * nothing at load, on a program of its own, written at once.
   */
  const placeRestAtLoad = () => {
    if (realtime()) {
      const rest = hooks().rest?.();
      if (!rest) return;
      const p = live();
      p.play(rest);
      restAtLoad = () => p.reset();
      return;
    }
    const rest = exp().user(() => hooks().rest?.());
    if (!rest) return;
    // Only build() and prepare() see the rest animation. Its values are
    // put back before render(), even on teardown after a failed load. The
    // export program can't see failures left by this separate program.
    const program = createProgram({
      onDrawError(error) {
        console.error(
          `tempo: a target of "${graphic.descriptor.id}" failed to draw in its rest animation at the load:`,
          error
        );
        return true;
      },
    });
    const p = exp().user(() => program.place(rest, { at: 0 }));
    exp().refuseMediaAtRest(program.targetsOf(p));
    program.write(0);
    restAtLoad = (teardown) => {
      program.restore();
      // At teardown there is no frame to refuse. onDrawError already
      // logged any draw error, just as the export walk does at teardown.
      if (teardown) return;
      const undrawn = program.leftFailed();
      if (undrawn) throw undrawn;
    };
    // Even looking up a missing hook can run code that reads the page.
    // Stop before the controller looks up build() or prepare().
    const failed = program.leftFailed();
    if (failed) throw failed;
  };

  return {
    hookKeys: ['rest', 'marker', 'checkpoints'],
    supersedes: true,
    exportsLoops: true,
    // A non-real-time load imports the export walk here, after the
    // controller's render-type checks and before setup(); real time
    // imports nothing and gets no promise, so it does not wait. A failed
    // import fails that load, and the next non-real-time load imports
    // again: nothing keeps the rejected promise.
    beforeSetup() {
      if (realtime()) return undefined;
      return import('./export.ts').then((module) => {
        walkModule = module;
      });
    },
    // Real time has no walk, and makes none: the module stays after a
    // non-real-time load that failed once it was in (core's import of the
    // planner failing), and a real-time load after it must not make the
    // walk, which reads `graphic.planning`.
    // The load has rendered: a media target on the stage refuses it here.
    wrapHooks(h) {
      if (realtime()) return h;
      exp().refuseMediaOnStage();
      return exp().wrapHooks(h);
    },
    // Only a walk throws errors of its own out of a hook call.
    ownsError: (error) =>
      !realtime() && nrt !== undefined && nrt.ownsError(error),
    // Called by the controller inside player.outside() or an after().
    toHandle(animation, role, start) {
      const p = live();
      // A loop at the take's time, and an in-place update's loop and in()
      // at the time of its mark, as export places them at the walk's:
      // building them (whileOnAir(), in(), the bind) takes time after that
      // command time, which would make them that much later.
      const at = start && (playbacks.get(start)?.at ?? marks.get(start));
      let playback: Playback;
      try {
        playback =
          at === undefined ? p.play(animation) : playAt(p, animation, at);
      } catch (error) {
        // A takeout that does not bind is a failure, not a refusal: the
        // controller takes the graphic off air.
        throw role === 'takeout' ? error : refusal(error);
      }
      const handle = tempoHandle(
        p,
        playback,
        role === 'loop' || role === 'onAir' ? 'loop' : 'action'
      );
      playbacks.set(handle, playback);
      return handle;
    },
    // The command time, written as play() writes it; inside an after(),
    // the time it is pinned to.
    startMark() {
      const mark: AnimationHandle = {
        finished: Promise.resolve(),
        finish() {},
      };
      if (realtime()) marks.set(mark, live().write());
      return mark;
    },
    after(first, next) {
      const p = live();
      return p.outside(() => {
        if (typeof first === 'number') return p.after(first, next);
        const playback = first && playbacks.get(first);
        return playback ? p.after(playback, next) : next(p.write());
      }) as Promise<ReturnType<typeof next> | undefined>;
    },
    render(render, data) {
      leaveRestAtLoad();
      // Every render goes through here: a bind error it throws (a
      // shader's set() refusing a value, §5.11) is a refusal, live, off
      // air, in planning and in builds. A draw error is not (§5.7).
      try {
        if (realtime()) live().update(render);
        else exp().render(render, data);
      } catch (error) {
        throw refusal(error);
      }
      // A checkpoints flag that is neither false nor left out, set by this
      // render or after the load by any other hook, fails the render, live
      // as in export (where nrt.render's key check has read it already).
      // One from setup() failed the load before this (checkSetupHooks).
      if (realtime()) checkpointsOff(hooks(), graphic.descriptor.id);
    },
    readPlan: (note) => exp().readPlan(note),
    userHook(run) {
      // The controller's only call: the load's reset() hook, and later ones.
      checkSetupHooks();
      return realtime() ? run() : exp().user(run);
    },
    clear() {
      loading = false;
      leaveRestAtLoad();
      if (realtime()) live().reset();
      else exp().clear();
    },
    reset() {
      if (loading) {
        checkSetupHooks();
        placeRestAtLoad();
        return;
      }
      if (!realtime()) {
        exp().rest();
        return;
      }
      // After clear()'s player.reset(), which wrote the frame.
      const rest = hooks().rest?.();
      if (rest) live().play(rest);
    },
    checkUpdates: (repeats) => exp().seek(undefined, repeats),
    seek: (ms) => exp().seek(ms),
    drawnPlan: () => nrt?.drawnPlan(),
    teardown() {
      // A load that failed before its render left the rest animation
      // placed. Finish teardown even if a setter throws on restoration.
      try {
        leaveRestAtLoad(true);
      } finally {
        player?.dispose();
        nrt?.teardown();
      }
    },
  };
}

/**
 * `p.play(animation)` at `at`, or at the command time when the player no
 * longer allows `at`. The controller makes the loop in the take's task, and
 * an in-place update's loop and in() in its mark's, so no frame comes
 * between them; only something that writes or places on the player at a
 * later time in between makes the fallback apply, which nothing in this
 * adapter does.
 */
function playAt(p: Player, animation: Animation, at: number): Playback {
  try {
    return p.play(animation, { at });
  } catch (error) {
    if (!isTempoError(error, 'time')) throw error;
    return p.play(animation);
  }
}

/**
 * The options of a tempo graphic. `setup()` returns its TempoHooks, which
 * keep the render contract (TempoHooks; docs/pages/tempo-graphics.html, "The
 * render contract"):
 * export plans in stretches and builds frames from checkpoints, and
 * `checkpoints: false` among the hooks builds a graphic that keeps only the
 * first part from the load, promising no more than that. A hook, a render
 * or a bind that reads `graphic.planned()` or `stateAt()` makes export plan
 * the whole schedule, and must do so by its data alone.
 */
export type TempoOptions<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
> = SetupOptions<D, Animation, TempoHooks<D, P>, H>;

/** The controller of a tempo graphic, for an element written by hand. */
export function createTempoGraphic<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(
  host: HTMLElement,
  descriptor: D,
  options: TempoOptions<D, P, H>
): GraphicController<D, Animation> {
  return new GraphicController(host, descriptor, {
    ...options,
    animator: tempoAnimator<D>,
  });
}

/**
 * A tempo setup on its own, typed for `descriptor`, to share between an
 * element and a hand-written class, or to test.
 */
export function tempoSetup<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(_descriptor: D, setup: TempoOptions<D, P, H>['setup']): typeof setup {
  return setup;
}

/**
 * The element of a tempo graphic:
 *
 *   export default tempoElement(descriptor, {
 *     styles,
 *     url: import.meta.url,
 *     setup(graphic) { ...; return { take, takeout }; },
 *   });
 */
export function tempoElement<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(descriptor: D, options: TempoOptions<D, P, H>): OgrafElementConstructor<D> {
  return elementOf(descriptor, (host) =>
    createTempoGraphic(host, descriptor, options)
  );
}
