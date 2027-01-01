// The published .d.ts names GSAP's global namespace (gsap.core.Timeline),
// which only gsap's types declare: kept in it, as tsc drops the import.
/// <reference types="gsap" preserve="true" />
import type { DataOf, GraphicDescriptor } from '@taktful/schema';
import { gsap } from 'gsap';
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
import { replay, type ReplayParts } from '@taktful/core/animator';

type Timeline = gsap.core.Timeline;

// On air, a stalled frame must not shift the timings of what follows.
gsap.ticker.lagSmoothing(0);

/**
 * The rest state, nothing on screen, as `gsap.set()` calls: pairs of
 * targets and vars. Applied for `reset()`: after every takeout and after
 * an update off air, among others, with a copy of the vars each time,
 * since GSAP writes into the vars it is given. They are written at once: a
 * `delay`, a `stagger` or another timing var doesn't put them off, and
 * `keyframes` are left out. A callback in the vars may not run.
 */
export type GsapRestState = ReadonlyArray<
  readonly [targets: gsap.TweenTarget, vars: gsap.TweenVars]
>;

/**
 * Run `run` with GSAP's overwrites off: the replay holds every earlier
 * part paused at its end, so `overwrite: 'auto'` or `true` (tweenTo() has
 * 'auto' built in) would kill their tweens, which revert() then misses,
 * and 'auto' would depend on the clock between seeks. That covers
 * reverts too, which first-render the tweens a seek never reached.
 * `suppressOverwrites` is undocumented (ScrollTrigger uses it) and has no
 * getter: suppression is turned off after, GSAP's default.
 */
let suppressing = false;
const withoutOverwrites = <T>(run: () => T): T => {
  if (suppressing) return run();
  const core = gsap.core as unknown as {
    suppressOverwrites(value: boolean): void;
  };
  suppressing = true;
  core.suppressOverwrites(true);
  try {
    return run();
  } finally {
    core.suppressOverwrites(false);
    suppressing = false;
  }
};

/**
 * `gsap.set()` now, off GSAP's root. On the root, one with a `delay` or a
 * `stagger` waits, and a stopped root (paused, or at `timeScale(0)`) holds
 * any set() back. It is then written on GSAP's clock: live, over what a
 * skipped play has drawn since, so that the graphic is on air and blank, and
 * in export between seeks. One that throws stays on the root too, with no
 * handle to it. So this one is made in a paused timeline that is off the root
 * before the set() is in it, and it is written as it is made, whatever its
 * timing vars or its `parent` say: forwards, as GSAP writes the start of a
 * `reversed` one. Without `keyframes`: GSAP makes tweens of them, which write
 * each value as they are made, and may wait in its lazy queue and write after
 * this has returned.
 */
const setNow = (targets: unknown[], vars: gsap.TweenVars) => {
  const values = {
    ...vars,
    immediateRender: true,
    lazy: false,
    reversed: false,
  };
  delete values.keyframes;
  const parent = gsap.timeline({ paused: true });
  gsap.globalTimeline.remove(parent);
  try {
    parent.set(targets, values, 0);
  } finally {
    parent.clear();
  }
};

const applyRest = (
  rest: GsapRestState,
  write: (targets: unknown[], vars: gsap.TweenVars) => void
) => {
  for (const [targets, vars] of rest) {
    // What render() has not made yet (rest() first runs before it) is
    // skipped, as Web Animations' does: GSAP warns at a null target, an
    // empty list, and throws at a null in an array.
    const list = (targets == null ? [] : gsap.utils.toArray(targets)).filter(
      (target) => target != null
    );
    if (list.length === 0) continue;
    write(list, vars);
  }
};

/**
 * A timeline as an AnimationHandle. A timeline returned paused is played;
 * one returned killed counts as done, and so does one returned completed
 * (its `then()` resolves at once): `restart()` a kept timeline to play it
 * again. A reversed one ends at its start. Waits with the timeline's
 * `then()`; GSAP chains each pending `then()` to the one before, so the
 * graphic may call `then()` on it too. After `cancel` (a kill) `finished`
 * never settles; nothing waits on it then. See gsap-then.test.ts.
 * It has no `holds()`: any code holding the timeline may play it again
 * (`play()`, `resume()`, `restart()`), so the controller keeps an update's
 * `onAir()` timeline until the takeout's end and kills it then (one handle
 * per update in memory until then). So is one returned completed or
 * killed: a later hook may restart it.
 */
export function timelineHandle(timeline: Timeline): AnimationHandle {
  return handleOf(timeline);
}

/**
 * Per handle made for a timeline on GSAP's root: the frame before it was
 * handed over (GSAP's time then), and when it was handed over (Date.now())
 * if its start moves by the stall since that frame; null for one handed
 * over part way, which goes on from that frame's time and is not moved. A
 * loop made after the same frame is placed as the take is (handleOf()).
 * Also per mark startMark() made: the frame before it, and when it was
 * made. `floor`: the earliest GSAP time its start may move back to: the
 * frame before the take or mark it starts with, or its own frame (`tick`),
 * so a timeline placed by its own stall never moves back.
 */
interface Handover {
  made: number | null;
  tick: number;
  floor: number;
}
const handedOver = new WeakMap<AnimationHandle, Handover>();

/** An error with no caller to throw to: to the page, as an uncaught one. */
const report = (error: unknown) => {
  const page = globalThis as { reportError?: (error: unknown) => void };
  if (page.reportError) page.reportError(error);
  else console.error(error);
};

/** What guardFrame() uses of a timeline that GSAP's types leave out. */
interface Inner {
  render(time: number, muted?: boolean, force?: boolean): unknown;
  totalTime(...args: unknown[]): unknown;
  /** Where the one around it has it now, also before its start. */
  rawTime(wrapRepeats?: boolean): number;
  /** Where it was last drawn: in this iteration, and in all. */
  _time: number;
  _tTime: number;
  /** Its speed on its parent: 0 while it is held. */
  _ts: number;
  /** Below 0 when GSAP is to draw it again, also at the time it is at. */
  _zTime: number;
  /** 0 once GSAP has ended it. */
  _act: unknown;
  /** Falsy until GSAP draws it: false at first, and 0 after invalidate(). */
  _initted: unknown;
  /** In a tween, the first of the values it draws: made anew after invalidate(). */
  _pt?: unknown;
  /** Set while GSAP is to reckon its length again, as it is read. */
  _dirty: unknown;
  /** Set while GSAP draws a repeat; it ends nothing while it is. */
  _lock: number;
  /** Set in a seek, which passes the markers of addPause(). */
  _forcing: number;
  /** Its own `onUpdate`, as GSAP calls it. */
  _onUpdate?: unknown;
  /**
   * The tween with its start values, if it has one. Its `ratio` is 1 once they
   * are drawn, and 0 once what was there before them is put back.
   */
  _startAt?: { ratio: number } | 0;
  /** What then() left, which GSAP calls each time it has ended it. */
  _prom?: (() => void) | 0;
  /** The context it was made in. GSAP reads it as it calls a callback of its. */
  _ctx?: unknown;
}

/** GSAP's reading of a callback, to call it. */
interface Read {
  /** The guarded one it is for, if it is for one; false if it is for none. */
  by?: object | false;
  /** The one before it: GSAP may draw others between the reading and the call. */
  before?: Read;
}

/** A place in a timeline that repeats: the round, from 0, and the time in it. */
interface Place {
  round: number;
  at: number;
}
/** What is kept of a finish() called in a draw, until that draw returns. */
interface Asked {
  /** It ran backwards then. */
  back: boolean;
  /** Its length then. */
  total: number;
  /** Where it ended, forward. None if its rounds have no length. */
  place?: Place;
  /** Where the last call would end it: one made longer since goes on there. */
  next?: Place;
  /** Its startTime() as that finish() has sought it. */
  start?: number;
  /** What was added to it last, as it was last sought to its end. */
  last?: unknown;
  /**
   * Its children then. Of each its startTime(), how long it lasts at its speed,
   * and the first of the values it draws, if it had been drawn.
   */
  children: Map<
    gsap.core.Animation,
    { at: number; lasts: number; first?: unknown }
  >;
  /** A callback has set its startTime() since. */
  moved?: boolean;
  /**
   * What had been added to it last, as play() sought it since. If that is newer
   * than `last`, that seek didn't draw it: GSAP hadn't marked it to be drawn
   * again, as it was held when that was added.
   */
  still?: unknown;
  /** A seek left it longer since, as when something is added to it. */
  grew?: boolean;
  /**
   * A seek drew it at its end since, while it was shorter, or ended elsewhere
   * than where it had ended.
   */
  shown?: boolean;
  /** It is drawn at its new end, whatever else is done to it. */
  again?: boolean;
}

/** What guardFrames() keeps: one for all copies of this module. */
interface Frames {
  /** Per guarded timeline: the handles that wait for its end. */
  waiting: WeakMap<object, Set<() => void>>;
  /** Per guarded timeline: what a handle's finish() does. */
  finish: WeakMap<object, () => void>;
  /** What has a totalTime() of guardSeek()'s. */
  seeks: WeakSet<object>;
  /** The guarded timeline that a frame of GSAP's draws now, the innermost. */
  drawn?: object;
  /** The last reading of a noted callback that isn't called yet: see noting(). */
  read?: Read;
  /**
   * For each function noting() made for a draw that is over: the graphic's. For
   * each object it put between vars and what they inherit from: the latter.
   */
  noted: WeakMap<object, unknown>;
  /**
   * For each getter of noting()'s that is read after its draw: gives what was
   * there, for a property that has that getter now.
   */
  kept: WeakMap<object, (now: PropertyDescriptor) => PropertyDescriptor>;
  /** The timelines killed since a frame last began to draw them. */
  killed: WeakSet<object>;
  /** What a caller seeks now, the innermost. */
  sought?: object;
  /** The same, until it is drawn: GSAP draws a repeat in more than one draw. */
  moved?: object;
  /** A timeline is drawn for the last time, without callbacks. */
  ending?: boolean;
  /** The timeline that a handle's finish() seeks to its end. */
  skipped?: object;
  /**
   * The timelines whose finish() was called in the draw they are in. Until that
   * draw returns, or a callback moves the timeline off that end or kills it.
   */
  asked: Map<object, Asked>;
}
// Once for each GSAP, as revert() below: copies of this module that share one
// guard a timeline once, and their handles all settle. A later copy that keeps
// something else here takes a key of its own, as this one did (2): it guards a
// timeline that an older copy has guarded once more, around or inside that.
const frames = ((key: symbol) =>
  ((gsap.core.Animation as unknown as Record<symbol, Frames>)[key] ??= {
    waiting: new WeakMap(),
    finish: new WeakMap(),
    seeks: new WeakSet(),
    noted: new WeakMap(),
    kept: new WeakMap(),
    killed: new WeakSet(),
    asked: new Map(),
  }))(Symbol.for('@taktful/gsap-adapter:frames:2'));

/**
 * then() back on it, where GSAP leaves null when a function that waits throws:
 * it calls them one in the other, so those after that one still wait.
 */
const thenBack = (animation: gsap.core.Animation): boolean => {
  if (animation.then as unknown) return false;
  animation.then = gsap.core.Animation.prototype.then;
  return true;
};

/**
 * GSAP's root draws what is on it in a loop without a `catch`. What throws
 * there keeps everything after it on the page from being drawn, in every frame
 * it throws in, and a timeline that throws in its last frame never ends: its
 * time is at the end already, so GSAP doesn't draw it again. So a timeline a
 * hook returned catches what it throws in a frame, the error goes to the page,
 * and the timeline still ends. Each timeline in it does the same (also the one
 * GSAP makes in a tween with a stagger or keyframes), so that what comes after
 * it in the one around it is drawn.
 * GSAP's page state is put back as it was found, for what is drawn next.
 * An error in a seek goes to its caller: every seek goes through totalTime(),
 * which a frame doesn't call. Nor is one caught in a timeline that isn't
 * guarded: its caller may be seeking that one. A seek of the root is a frame.
 *
 * GSAP doesn't end every timeline that repeats either, without an error: one
 * that a single draw takes from before its last repeat to its end is left there
 * (item 391). A stalled frame does that, and so does a handle's finish(). Such
 * a one is drawn there once more, and GSAP ends it.
 *
 * And a callback may call a handle's finish() while GSAP draws its timeline, as
 * core does when the callback calls an action. GSAP then goes on with the draw
 * it was in, at a repeat back to where that was, and leaves the timeline on its
 * root, to draw it over whatever comes after it: the reset of a stop, say (item
 * 398). So as that draw returns, before any promise job, the timeline is drawn
 * at its end again (closeAsked()).
 */
const guardFrames = (timeline: Timeline) => {
  guardSeek(timeline);
  guardFrame(timeline);
  // Untyped code may return a tween, which has none.
  for (const child of timeline.getChildren?.(false) ?? []) {
    // One with a stagger or keyframes draws the timeline in it.
    if (!frames.seeks.has(child) && child instanceof gsap.core.Tween) {
      guardTween(child);
    }
    guardSeek(child);
    const inside = insideOf(child);
    if (inside) guardFrames(inside);
  }
};
/**
 * What a tween throws goes to the timeline around it, which draws nothing after
 * it in that frame. In the last draw of the timeline there is no later frame
 * for the rest, so there it goes to the page at once. A first draw GSAP puts
 * off isn't caught here: drawn at the end of the frame it is uncaught, and
 * drawn early, inside a returned timeline's render (before one of its
 * callbacks, or as another tween of the same target starts), it goes to that
 * timeline (item 393). In all of these the page state is put back as found.
 */
const guardTween = (tween: gsap.core.Animation) => {
  const inner = tween as unknown as Inner;
  const { render } = inner;
  inner.render = function (this: Inner, time, muted, force) {
    const found = pageState();
    try {
      return render.call(this, time, muted, force);
    } catch (error) {
      thenBack(tween);
      putBackTo(found);
      // Only the timeline in its last draw sends it to the page: a seek of
      // another one, such as a host's that was never handed over, still throws.
      if (!frames.ending || frames.drawn !== tween.parent) throw error;
      report(error);
      return this;
    }
  };
};
const guardSeek = (animation: gsap.core.Animation) => {
  if (frames.seeks.has(animation)) return;
  frames.seeks.add(animation);
  const inner = animation as unknown as Inner;
  const { totalTime } = inner;
  inner.totalTime = function (this: Inner, ...args) {
    if (args.length === 0) return totalTime.call(this);
    const { drawn, sought, moved, ending } = frames;
    const found = pageState();
    // Before the call: a callback in it may add something.
    const had = (animation as Timeline).recent?.();
    Object.assign(frames, {
      drawn: undefined,
      sought: animation,
      moved: animation,
      ending: false,
    });
    try {
      return totalTime.apply(this, args);
    } catch (error) {
      putBackTo(found);
      throw error;
    } finally {
      Object.assign(frames, { drawn, sought, moved, ending });
      // Not before the call: reading the length changes what GSAP does in it.
      const asked = frames.asked.get(animation);
      if (asked) {
        asked.start ??= animation.startTime();
        // play() seeks with two arguments, and an add() with one, before it marks
        // it.
        if (args.length > 1) asked.still = had;
        // Turned round since, it is on the root again outside a draw, also if it is
        // turned back after.
        if (
          animation.reversed() !== asked.back &&
          animation.parent === gsap.globalTimeline
        ) {
          asked.again = true;
        }
        // Nor while GSAP is to reckon it again, as when a child was changed.
        if (!inner._dirty && animation.totalDuration() > asked.total + 1e-6) {
          asked.grew = true;
        }
      }
    }
  };
};
/** The graphic's own, for what a callback kept of noting()'s from a draw. */
const original = (value: unknown) => {
  while (frames.noted.has(value as object)) {
    value = frames.noted.get(value as object);
  }
  return value;
};
/** Whether for...in finds it there. */
const isListed = (object: object | null, name: string) => {
  for (const key in object) if (key === name) return true;
  return false;
};
/** The handles that wait for its end in an older copy, if that has guarded it. */
const olderWaiting = (timeline: Timeline) =>
  (gsap.core.Animation as unknown as Record<symbol, Partial<Frames>>)[
    Symbol.for('@taktful/gsap-adapter:frames')
  ]?.waiting?.get(timeline);
const guardFrame = (timeline: Timeline) => {
  if (frames.waiting.has(timeline)) return;
  // Only the innermost guard catches what throws in a frame.
  const olderInside = olderWaiting(timeline);
  const waiting = new Set<() => void>();
  frames.waiting.set(timeline, waiting);
  const inner = timeline as unknown as Inner;
  /** Something was caught since the frame began to draw it. */
  let failed = false;
  /** By a function that waits with then(): GSAP has called them. */
  let called = false;
  /** It is being drawn: a draw from here on is made inside that one. */
  let inDraw = false;
  /**
   * In this draw, before a finish() in it, a callback put it on the root, moved it
   * with a seek, invalidated it, or gave its rounds another length. Outside a draw
   * the same calls can leave it at its end, so that finish() does nothing there,
   * or end it once more.
   */
  let placed = false;
  /** Its length as that draw began. */
  let lasted = 0;
  /**
   * It is at its end, or was put there by a callback's finish(), and hasn't
   * ended: the next frame ends it if it is there still, though that frame
   * doesn't move it.
   */
  let due = false;
  /**
   * GSAP has ended it, and it hasn't been drawn off that end since. Not whether
   * a handle waits: a restart() plays it again with none that does.
   */
  let over = false;
  /** What waited with then() as GSAP last ended it: `_prom` as it was called. */
  let heard: Inner['_prom'];
  /**
   * What waits with then(): GSAP keeps the last here, which calls the one before
   * it, and so on. GSAP calls it as it has ended the timeline, and so does a
   * then() at its end, also a callback's before GSAP has ended it, when its own
   * onComplete hasn't run. But only GSAP's end calls it on the timeline: so
   * `this` tells, whichever then() that is, and whoever has put it back.
   */
  let { _prom: chain } = inner;
  const settled = chain;
  Object.defineProperty(inner, '_prom', {
    configurable: true,
    enumerable: true,
    get: () => chain,
    set(call: Inner['_prom']) {
      chain =
        call &&
        function (this: unknown) {
          if (this === timeline) over = true;
          call();
        };
    },
  });
  inner._prom = () => {
    heard = chain;
    if (!inDraw) over = true;
    if (settled) settled();
  };
  // GSAP gives it a parent again as a callback puts it on the root. Noted here:
  // the rest of the draw around that callback leaves no trace of it. Not in a
  // seek of its own, where GSAP does that itself, as for a play().
  let { parent: around } = timeline;
  /** It is in another timeline, or was before it was taken out of that. */
  let hosted = !!around && around !== gsap.globalTimeline;
  Object.defineProperty(timeline, 'parent', {
    configurable: true,
    enumerable: true,
    get: () => around,
    set(next: typeof around) {
      around = next;
      const asked = frames.asked.get(timeline);
      if (next === gsap.globalTimeline && frames.moved !== timeline) {
        if (asked) asked.again = true;
        else if (inDraw) placed ||= hosted;
      }
      if (next) hosted = next !== gsap.globalTimeline;
    },
  });
  // A start that is the same leaves no trace either, and puts it on the root again
  // outside a draw.
  const { startTime } = timeline;
  timeline.startTime = function (this: Timeline, ...args: [number?]) {
    const asked = frames.asked.get(timeline);
    if (args.length && asked) asked.moved = true;
    return (startTime as (...args: [number?]) => never).apply(this, args);
  } as Timeline['startTime'];
  // To call a callback, GSAP reads these first. So a reading from before that
  // nothing has claimed isn't for this one: a callback looked it up, say.
  let { vars: current } = timeline;
  Object.defineProperty(timeline, 'vars', {
    configurable: true,
    enumerable: true,
    get() {
      if (frames.read) frames.read.by ??= false;
      return current;
    },
    set(vars: gsap.TimelineVars) {
      current = vars;
    },
  });
  let { _ctx: context } = inner;
  Object.defineProperty(inner, '_ctx', {
    configurable: true,
    get() {
      if (frames.read) frames.read.by ??= timeline;
      return context;
    },
    set(made: unknown) {
      context = made;
    },
  });
  /** After a function that waits threw: GSAP doesn't call those after it. */
  const settleAll = () => {
    // An older copy may have guarded it after this one, around this guard.
    for (const handles of new Set([waiting, olderWaiting(timeline)])) {
      for (const settle of handles ?? []) settle();
      handles?.clear();
    }
  };
  /** Where it ends, or its start if it runs backwards. */
  const isThere = (back = timeline.reversed()) =>
    back
      ? !timeline.totalTime()
      : timeline.totalTime() >= timeline.totalDuration();
  if (olderInside) {
    // Its guard catches what throws. At an end, it then settles its handles and
    // clears this. For one that a callback paused at its start, GSAP doesn't
    // call those that wait: nothing else tells this guard.
    const clear = olderInside.clear.bind(olderInside);
    olderInside.clear = () => {
      clear();
      for (const settle of waiting) settle();
      waiting.clear();
    };
  }
  /**
   * Runs `draw`, and `note` before that callback of the timeline's own. What is
   * in it may have the same vars, and the same callbackScope, so GSAP may call
   * the callback for that, with nothing in the call to tell. But to call one,
   * GSAP reads it in the vars, and next the `_ctx` of what it is for.
   */
  const noting = <T>(
    name: 'onComplete' | 'onReverseComplete',
    note: () => void,
    draw: () => T
  ): T => {
    // Before own is read here, which counts too if this draws within another.
    const { read } = frames;
    const { vars } = timeline;
    let own: unknown;
    try {
      own = original(vars[name]);
    } catch {
      // A getter that needs what a callback in this draw sets: GSAP reads it
      // only as it calls it.
    }
    if (!own) {
      frames.read = read;
      return draw();
    }
    const marks = new Map<unknown, gsap.Callback>();
    /** The same one each time, as a callback may compare what it reads. */
    const marked = (callback: gsap.Callback) => {
      const made =
        marks.get(callback) ??
        function noted(this: unknown, ...args: unknown[]) {
          const { by, before } = frames.read ?? {};
          if (by === timeline) note();
          try {
            callback.apply(this, args);
          } finally {
            frames.read = before;
          }
        };
      marks.set(callback, made);
      return made;
    };
    /** The graphic's own function, for one of those. */
    const unmarked = (value: unknown) => {
      for (const [callback, made] of marks) if (made === value) return callback;
      return original(value);
    };
    let was = Object.getOwnPropertyDescriptor(vars, name);
    // A copy made with descriptors in an earlier draw has the getter from then.
    const kept = was?.get && frames.kept.get(was.get);
    if (was && kept) was = kept(was);
    if (was?.value) was.value = own;
    let above: object | null = Object.getPrototypeOf(vars);
    // A copy made in an earlier draw may inherit from the object put there then.
    // Not skipped once the graphic has put something in it.
    while (above && frames.noted.has(above) && !Reflect.ownKeys(above).length) {
      above = Object.getPrototypeOf(above);
    }
    /**
     * What has the accessor. For one that the vars inherit, an object put
     * between them and what they inherit from: a copy of them has a key for it
     * only if made with for...in, as without this.
     */
    const holder: object = was ? vars : Object.create(above);
    /** Read as it would be without this, or a draw before this one. */
    const plainly = (reader: unknown) => {
      if (!was) return original(Reflect.get(above!, name, reader));
      return original(was.get ? was.get.call(reader) : was.value);
    };
    /**
     * What was there, with what a callback has changed since: whether it is
     * listed, or the setter. One without a getter gets one then.
     */
    const restored = (now: PropertyDescriptor): PropertyDescriptor => {
      const { enumerable, set } = now;
      if (set === accessor.set) return { ...was, enumerable };
      const { value, get = () => value } = was!;
      return { ...now, get };
    };
    let drawing = true;
    /** A callback has set one that the vars inherit: a setter may keep it. */
    let changed = false;
    /** What the vars have now, without the note. */
    const held = () => (changed ? plainly(vars) : own);
    /** What a callback has set in vars that were sealed in the draw. */
    let sealed: { value: unknown } | undefined;
    /**
     * What one that inherits these gets, as a callback may make from them. A
     * getter of the graphic's may find another callback in that one, which is
     * the timeline's own only if a callback made that one its vars.
     */
    const inherited = (reader: unknown) => {
      const { read } = frames;
      const found = plainly(reader);
      if (!drawing || typeof found !== 'function') return found;
      if (found !== own && reader !== current) return found;
      // Read as own itself was, in a draw around this one.
      frames.read = { before: read };
      return marked(found as gsap.Callback);
    };
    const accessor = {
      configurable: true,
      enumerable: was ? was.enumerable : isListed(above, name),
      get(this: unknown) {
        if (sealed) return sealed.value;
        if (was && !drawing) frames.kept.set(accessor.get, restored);
        if (this !== vars) return inherited(this);
        // Still there: a callback froze them in the draw.
        if (!drawing) return plainly(vars);
        const found = held();
        if (typeof found !== 'function') return found;
        frames.read = { before: frames.read };
        return marked(found as gsap.Callback);
      },
      set(given: unknown) {
        // What the vars, or what they inherit from, are given is the graphic's.
        const between = this === holder && holder !== vars;
        const value = between || this === vars ? unmarked(given) : given;
        const back = value !== given && this === vars;
        if (!was || between) {
          // One that they inherit is their own from here on, as without this,
          // also in a draw around this one, and what throws there does here.
          if (!Reflect.set(above!, name, value, between ? above : this)) {
            throw new TypeError(`Cannot set ${name}`);
          }
          changed = true;
          if (back) was = Object.getOwnPropertyDescriptor(vars, name);
          // A setter may have made one that can't be defined again.
          if (back && was?.configurable) {
            const { enumerable } = was;
            Object.defineProperty(vars, name, { ...accessor, enumerable });
          }
          return;
        }
        if (back && value === held()) {
          sealed = undefined;
          return;
        }
        const data = {
          configurable: true,
          enumerable: this !== vars || was.enumerable,
          writable: true,
        };
        // With no other key, frozen ones look the same as sealed ones.
        const frozen =
          Object.isFrozen(vars) && Reflect.ownKeys(vars).length > 1;
        if (this !== vars || frozen) {
          Object.defineProperty(this, name, { ...data, value });
        } else if (!Reflect.defineProperty(vars, name, { ...data, value })) {
          sealed = { value };
        }
      },
    };
    // Frozen or sealed ones can't have it, nor ones whose callback isn't
    // configurable, or is inherited when they aren't extensible. That runs
    // without the note then, so in a few cases twice if it throws: when a
    // callback skips the take and pauses it, for one.
    if (
      !Reflect.defineProperty(holder, name, accessor) ||
      (!was && !Reflect.setPrototypeOf(vars, holder))
    ) {
      frames.read = read;
      return draw();
    }
    try {
      return draw();
    } finally {
      drawing = false;
      for (const [callback, made] of marks) frames.noted.set(made, callback);
      // Unless a callback has put another there. It may have taken it off and
      // put back what it read, or given the timeline a copy that has that, or
      // the accessor. Left there, each draw would wrap it once more. Nothing
      // here throws if one froze them in the draw.
      for (const object of new Set<object>([vars, Object(current)])) {
        const now = Object.getOwnPropertyDescriptor(object, name);
        const value = original(now?.value);
        if (was && now?.get === accessor.get) {
          Reflect.defineProperty(object, name, restored(now));
        } else if (value !== now?.value) {
          Reflect.defineProperty(object, name, { value });
        }
        if (holder !== vars && Object.getPrototypeOf(object) === holder) {
          Reflect.setPrototypeOf(object, above);
        }
      }
      // It stays if a callback closed them in the draw: with nothing in it.
      if (holder !== vars) {
        Reflect.deleteProperty(holder, name);
        frames.noted.set(holder, above);
      }
      frames.read = read;
    }
  };
  const { render: plain } = inner;
  /**
   * GSAP has ended it as it calls its own onComplete, also if that throws and
   * GSAP doesn't get to those that wait. One that is held there is ended too,
   * though GSAP leaves it active. Not one that runs backwards, which a seek
   * took to where it began: that is active, and not held.
   */
  const render: Inner['render'] = function (this: Inner, ...args) {
    const note = () => {
      if (!inner._act || !inner._ts) over = true;
    };
    return noting('onComplete', note, () => plain.apply(this, args));
  };
  /** Something in it was invalidated, and hasn't been drawn since. */
  const isUnset = () =>
    (timeline.getChildren?.(false) ?? []).some(
      (child) => (child as unknown as Inner)._initted === 0
    );
  /**
   * Whether one of these was taken out, moved or invalidated, or lasts longer or
   * shorter. Outside a draw it is off the root once it has ended. There GSAP
   * doesn't tell it that a child lasts otherwise, and killTweensOf() doesn't find
   * its children. And drawn where it ended, before a child that starts later now,
   * it would put back what was there before that one.
   */
  const changed = (children: Asked['children']) =>
    [...children].some(
      ([child, { at, first, lasts }]) =>
        child.parent !== timeline ||
        Math.abs(child.startTime() - at) > 1e-6 ||
        Math.abs(child.totalDuration() / child.timeScale() - lasts) > 1e-6 ||
        (!!first && (child as unknown as Inner)._pt !== first)
    );
  /** closeAsked() draws it at its end now. */
  let closing = false;
  /**
   * In closeAsked()'s draw its own onReverseComplete has run. Drawn at 0 exactly
   * it stays active: an error of that one's looks like a tween's, after which it
   * is drawn once more.
   */
  let told = false;
  frames.finish.set(timeline, () => {
    const { skipped } = frames;
    const back = timeline.reversed();
    const was = frames.asked.get(timeline);
    if (inDraw) {
      const total = timeline.totalDuration();
      const length = timeline.duration();
      const round = timeline.repeat();
      const at = timeline.yoyo() && round % 2 ? 0 : length;
      const place = length ? { round, at } : undefined;
      // A graphic may return a tween, which has no recent() or getChildren().
      const last = timeline.recent?.();
      // In place of an earlier call's, without what was noted since that one.
      // But if it is as long as at that call, this one draws nothing: it is still
      // at the place where that one left it, also if its yoyo has changed since.
      // Unless it grew in between, or was drawn at its new end.
      const still =
        was &&
        was.back === back &&
        !was.grew &&
        !was.shown &&
        Math.abs(was.total - total) < 1e-6;
      if (!still) {
        const children: Asked['children'] = new Map();
        for (const child of timeline.getChildren?.(false) ?? []) {
          const { _initted, _pt } = child as unknown as Inner;
          const first = _initted ? _pt : undefined;
          children.set(child, {
            at: child.startTime(),
            first,
            lasts: child.totalDuration() / child.timeScale(),
          });
        }
        // Or it is at its end only as its rounds are shorter now: this seek won't
        // draw it there.
        placed ||= isUnset() || (Math.abs(length - lasted) > 1e-6 && isThere());
        // With more rounds than at an earlier call, and GSAP hasn't ended it yet.
        // Outside a draw that call had, and this seek goes on from there. Which
        // round that is in, and so where this one ends, is up to rounding.
        const more = !!was?.place && round > was.place.round;
        // In another timeline this seek ends it once more, or that timeline does.
        const again = !!was?.again || placed || more || (!!was && hosted);
        frames.asked.set(timeline, { back, total, place, children, again });
      }
      const asked = frames.asked.get(timeline)!;
      asked.next = place && { ...place };
      // In its own onComplete, as GSAP ends it in a seek. That is made in a draw
      // also when the seek isn't: between frames the calls after this one leave it
      // where they should already.
      if (over && (closing || frames.sought === timeline)) asked.again = true;
      // Outside a draw this seek would end it once more, at its new end.
      if (was && changed(was.children)) asked.again = true;
      asked.last = last;
    }
    // It is on its way there. With repeatRefresh, GSAP would end it in this
    // seek, and again in the draw around it.
    if (closing) return;
    const asked = frames.asked.get(timeline);
    const there = over || isThere();
    frames.skipped = timeline;
    try {
      timeline.totalProgress(back ? 0 : 1);
      // Where it is: one that was at its end already is not drawn, also if its
      // yoyo has changed since.
      if (there && asked?.place) asked.place.at = timeline.time();
      // For one without a length that does nothing: it is at 0 already. So it
      // is drawn before its start, as GSAP's next frame would.
      if (back && !inDraw && !timeline.totalDuration()) {
        timeline.totalTime(-1e-3);
      }
    } catch (error) {
      // The caller has the error: drawn there again, it would be told twice.
      frames.asked.delete(timeline);
      throw error;
    } finally {
      frames.skipped = skipped;
      if (!inDraw) leaveStart();
    }
  });
  /** Takes it off the one around it, if that is the root or removes its own. */
  const remove = () => {
    const { parent } = timeline;
    // One that a callback paused stays on it.
    if (parent && 'autoRemoveChildren' in parent && !timeline.paused()) {
      if (parent.autoRemoveChildren) parent.remove(timeline);
    }
  };
  /**
   * After a finish(): GSAP leaves one that ran backwards, and has ended at 0
   * exactly, on its root. The next frame would draw it before its start, and
   * write its start values over what has come after it (item 398). One without a
   * length that has ended already is put back on the root by the seek.
   */
  const leaveStart = () => {
    const ends = timeline.reversed() || !timeline.totalDuration();
    if (over && ends && !timeline.totalTime()) remove();
  };

  /**
   * Whether a frame has ended it at 0 exactly, backwards, and GSAP has left it
   * on its root (item 407). GSAP's next frame would draw it before its start,
   * over a reset too, and leave it there still. That draw is part of its end:
   * it puts back what was there before a `.set()` at 0, or a fromTo() with
   * `immediateRender: false`, as when a frame passes 0. So it is made as this
   * frame returns, without callbacks, since they have run. Only if GSAP's next
   * frame would make it: not for one that is paused, or that a callback holds
   * at timeScale(0), itself or with the root. One with `repeat: Infinity` is
   * left: GSAP plays it on from there.
   */
  const restsAtStart = () => {
    const { globalTimeline: root } = gsap;
    if (!over || timeline.totalTime() || timeline.parent !== root) return false;
    if (timeline.repeat() === Infinity) return false;
    // Below 0 while it runs backwards, and 0 while it is held, though reversed()
    // can be true then.
    const { _ts: speed } = inner;
    if (speed >= 0 || (root as unknown as Inner)._ts <= 0) return false;
    // Where the root has it now, as GSAP reckons it: past 0 if a callback gave it
    // a later start or more repeats, and GSAP plays that. GSAP rounds a start to
    // 1e-7, and with `repeat: -1` it is 1e10 off.
    const at = (root.time() - timeline.startTime()) * speed;
    return at + timeline.totalDuration() < 1e-4;
  };

  /** Sets `key` of `it`, and returns what undoes that. */
  const swap = <K extends 'render' | 'rawTime'>(
    it: Inner,
    key: K,
    value: Inner[K]
  ) => {
    const own = Object.getOwnPropertyDescriptor(it, key);
    it[key] = value;
    return () => {
      if (own) Object.defineProperty(it, key, own);
      else delete (it as Partial<Inner>)[key];
    };
  };

  /**
   * Runs `draw`, a draw at `at`, before its start, without callbacks, so that
   * it leaves what GSAP's next frame would. Three things differ from a frame:
   *
   * - Without callbacks, GSAP puts a tween back to what was there before it only
   *   if it has no `onUpdate`. In a frame it does it for one that has, if its
   *   start values are drawn and not put back since. So `onUpdate` is taken off
   *   such a tween meanwhile. They aren't put back twice, though the timeline
   *   runs back again, and those of a from() without a `startAt` are never
   *   drawn: such a tween keeps its `onUpdate`, and stays at its start.
   * - Without callbacks, GSAP doesn't note that one without a length is at 0
   *   when it draws it there, which it does on the way to before its start in a
   *   timeline without a length that repeats. Such a timeline with a yoyo and an
   *   odd `repeat` ends at 0 in a frame, and GSAP doesn't draw a set() in it
   *   when the timeline plays again. So it is noted here, before and after
   *   the draw (GSAP notes it before for a timeline and after for a tween).
   * - The root's clock still has the timeline at 0. GSAP asks it whether a tween
   *   without a length at 0 is before its start.
   */
  const asInFrame = (at: number, draw: (at: number) => void) => {
    const undo = [swap(inner, 'rawTime', () => at)];
    for (const each of allIn(timeline)) {
      const it = each as unknown as Inner;
      const { render, _onUpdate: call, _startAt: start } = it;
      if (!each.duration()) {
        const drawn: Inner['render'] = function (this: Inner, time, ...rest) {
          if (!time && this._zTime < 0) this._zTime = 0;
          render.call(this, time, ...rest);
          if (!time && this._zTime === 1e-8) this._zTime = 0;
          return this;
        };
        undo.push(swap(it, 'render', drawn));
      } else if (call && start && start.ratio) {
        it._onUpdate = 0;
        undo.push(() => void (it._onUpdate ||= call));
      }
    }
    try {
      draw(at);
    } finally {
      for (const putBack of undo) putBack();
    }
  };

  /**
   * To be called before a draw. What it returns says after the draw whether
   * that moved it to its end (its start, if it runs backwards itself) and GSAP
   * left it there without ending it: then the time to draw it at once more.
   * Not one that a callback paused, killed or turned round, nor one that GSAP
   * plays on, as a callback gave it a later start, another speed or, running
   * backwards, more repeats. Nor, in a frame, one that GSAP ends in the next
   * frame: ended sooner, its onComplete would run before those of others that
   * end in this one.
   */
  const watchEnd = (time: number, frame: boolean) => {
    const before = timeline.totalTime();
    const start = timeline.startTime();
    const speed = timeline.timeScale();
    const total = timeline.totalDuration();
    const back = timeline.reversed();
    return (): number | undefined => {
      const { parent } = timeline;
      const moved = due || timeline.totalTime() !== before;
      due = false;
      // One that doesn't repeat is left to GSAP. It ends it, unless a callback
      // called finish() in its last frame.
      if (!(timeline.repeat() > 0) || !parent || timeline.paused()) return;
      const now = timeline.totalTime();
      const end = timeline.totalDuration();
      if (!moved || !end || (back ? now : now < end)) return;
      if (
        timeline.startTime() !== start ||
        timeline.timeScale() !== speed ||
        end !== total
      ) {
        // Changed by a callback, which may have called finish(): where the one
        // around it has it now, also if it was turned round. GSAP rounds a start
        // to 1e-7.
        const at =
          (parent.time() - timeline.startTime()) * timeline.timeScale();
        if (back ? end + at > 1e-6 : at < end - 1e-6) {
          // With less than a frame left, the next one finds it at its end too.
          // Not when GSAP has ended it already.
          due = !!(inner._act || inner._lock);
          return;
        }
      }
      // Drawn at 0 exactly, GSAP ends one that runs backwards but leaves it
      // active: whether it called those that wait says it then.
      if (back && time >= 0 ? !waiting.size : !inner._act && !inner._lock) {
        return;
      }
      // GSAP draws it once more in the next frame, unless the one around it is
      // at its own end: so too when a callback made it shorter.
      const redrawn = now > end || (inner._zTime < 0 && !inner._lock);
      if (frame && !back && redrawn) {
        const root = parent === gsap.globalTimeline;
        if (root || parent.totalTime() < parent.totalDuration()) {
          due = true;
          return;
        }
      }
      // A finish() in the draw took it further than `time`.
      return back ? Math.min(time, 0) : Math.max(time, end);
    };
  };
  /** As if it weren't drawn at its end (or start) yet: GSAP draws it again. */
  const stepOff = (animation: gsap.core.Animation = timeline) => {
    const it = animation as unknown as Inner;
    // Left set by a repeat that GSAP didn't finish, with repeatRefresh.
    if (animation === timeline) it._lock = 0;
    // Less than GSAP's precision (1e-7) off, or it wouldn't be drawn.
    it._tTime += it._tTime ? -1e-8 : 1e-8;
    if (animation.duration()) it._time += it._time ? -1e-8 : 1e-8;
  };

  /**
   * What is in it, at any depth, and isn't where the one around it has it: GSAP
   * went on with a draw of it after the finish() that had moved both (item 395).
   * Also what is in a tween with a stagger or keyframes. Not one that is paused
   * or held at timeScale(0), nor what is in that: GSAP doesn't move those.
   */
  const strayed = (inside = insideOf(timeline)): gsap.core.Animation[] =>
    (inside?.getChildren(false) ?? []).flatMap((child) => {
      const speed = child.timeScale();
      if (child.paused() || !speed) return [];
      const total = child.totalDuration();
      const at =
        (inside!.time() - child.startTime()) * speed + (speed < 0 ? total : 0);
      const there = Math.max(0, Math.min(at, total));
      const astray = Math.abs(child.totalTime() - there) > 1e-6;
      const deeper = insideOf(child);
      return [...(astray ? [child] : []), ...(deeper ? strayed(deeper) : [])];
    });

  /**
   * The total time at which it is at `at` in that round, its time in the round
   * then, and the total time at which the round starts, as long as it is now and
   * as often as it repeats now: in its last round, if it has fewer.
   */
  const placeOf = ({ round, at }: { round: number; at: number }) => {
    const length = timeline.duration();
    const cycle = length + timeline.repeatDelay();
    const repeats = timeline.repeat();
    // Below 0, it repeats for ever.
    const nth = repeats < 0 ? round : Math.min(round, repeats);
    const into = Math.min(at, length);
    const within = timeline.yoyo() && nth % 2 ? length - into : into;
    // Where a round starts, GSAP draws the end of the one before. It rounds a
    // time, and how many rounds that is, to 1e-7.
    const start = nth * cycle;
    const end = start + (within || (nth && 2e-7 * Math.max(1, cycle)));
    return { start, end, into };
  };

  /**
   * Calls what waits with then(), at an end that GSAP drew without callbacks,
   * for those that began to wait after it had ended. Those from before that
   * aren't called again. An error of one's goes to the page, as in a frame.
   */
  const tellLate = () => {
    const found = pageState();
    try {
      if (inner._prom) inner._prom();
    } catch (error) {
      // Called here, though not by GSAP when its own onComplete threw.
      called = thenBack(timeline) || called;
      putBackTo(found);
      report(error);
      // Unless one of them has played it again.
      if (!isThere()) return;
      settleAll();
    }
  };

  /**
   * As its outermost draw returns, and the one that watchEnd() asks for after
   * it: what a finish() called in it asked for. If GSAP hasn't ended it, it is
   * drawn at its end with callbacks, which can take more than one draw, as they
   * may call finish() again. Once it has ended, it is drawn there without them,
   * if GSAP moved it on or something in it has strayed; at most once, after the
   * last draw with callbacks too. Not otherwise: backwards, that would write
   * its start values over what the callback did after the call. Nor one that a
   * callback has killed or turned round since. Forward, one that a callback
   * made longer plays what was added. It is drawn at the place in a round where
   * it ended, if something in it has strayed or the next frame would play that
   * round up to there again. One that a callback gave fewer rounds or another
   * yoyo stays where it ended too, if it ends elsewhere now. One that a callback
   * paused is ended, as finish() and then pause() end it outside a draw, unless
   * it was made longer too. What began to wait for its end after it had ended is
   * told, if it stays at its end now: no later frame ends it.
   * `drawAt` returns false for a draw that threw. Returns whether it has ended,
   * or threw; if not, or if it plays again, it is as if not asked.
   */
  const closeAsked = (drawAt: (at: number, silent: boolean) => boolean) => {
    const { _forcing } = inner;
    let swept = false;
    let fresh = false;
    try {
      for (let i = 0; i < 4; i++) {
        const asked = frames.asked.get(timeline);
        if (!asked || timeline.reversed() !== asked.back) break;
        const { back, total } = asked;
        const now = timeline.totalDuration();
        const longer = !back && now > total + 1e-6;
        const place = longer ? asked.next : asked.place;
        const ended = over;
        if (!ended && (longer || !timeline.parent)) break;
        // Its rounds were cut, or its yoyo changed, and it ends elsewhere now than
        // where it ended: it stays there, once GSAP has ended it. Not one that
        // something was added to before the cut, which plays that (a yoyo that
        // ended at its start doesn't), nor one drawn at its new end since, nor
        // one with a child that is longer now: there it would be part way
        // through it. Nor one with a child that runs backwards. One that repeated
        // for ever had no last round to stay in.
        const { grew, shown } = asked;
        const length = timeline.duration();
        const repeats = timeline.repeat();
        const flips = timeline.yoyo() && repeats % 2 !== 0;
        const endsAt = flips ? 0 : length;
        const children = timeline.getChildren?.(false) ?? [];
        const added = timeline.recent?.() !== asked.last;
        const marked = timeline.recent?.() !== asked.still;
        const newer = children.filter((child) => !asked.children.has(child));
        // Drawn where it ended, these would look otherwise than outside a draw, or
        // a later call would end them more or less often:
        // - one put on the root again, or another one in Asked's `again`;
        // - one with a child that was changed or invalidated. Its draw at its end
        //   sets that up again, and a later resume() would end it once more;
        // - one that is held, with a child that was sought;
        // - one with several things added, if one has its start drawn at once, as
        //   from() has: drawn again, it would hide the later ones;
        // - one that ends at its start now, with something without a length, as a
        //   call(), where it ended: it is drawn just before that.
        fresh ||=
          !!asked.again ||
          changed(asked.children) ||
          isUnset() ||
          (ended && !swept && !inner._ts && strayed().length > 0) ||
          (newer.length > 1 &&
            newer.some(({ vars }) => vars.immediateRender)) ||
          children.some(
            (child) =>
              !child.duration() &&
              flips &&
              !!place &&
              child.startTime() > place.at - 1e-6
          );
        // And GSAP, or a later call, may draw these at their new end anyway:
        // - one with repeatRefresh, whose rounds don't look the same;
        // - on the root, one that a callback moved, also to where it was. Or one
        //   with something added and fewer rounds, each as long as before, if it
        //   ends at its start now: a later .to() draws it there;
        // - one moved from another timeline to the root;
        // - in another timeline, which draws it in the next frame: one that is
        //   shorter, or has a later start, or a new yoyo with a repeatDelay or with
        //   something added. Or one as long with another number of repeats: its
        //   rounds have another length then. Or one that had ended at its start, if
        //   that timeline ends with it: only rounding says whether a later .to()
        //   plays. What is in that timeline is asked: reading its length can move
        //   it, and then a later finish() doesn't call onComplete.
        const { parent } = timeline;
        const starts = timeline.startTime();
        const redrawn =
          !!timeline.vars.repeatRefresh ||
          fresh ||
          (parent
            ? parent === gsap.globalTimeline ||
              now < total - 1e-6 ||
              (!!asked.moved &&
                (parent.time() - starts) * timeline.timeScale() < now - 1e-6) ||
              repeats !== place?.round ||
              (flips && (added || timeline.repeatDelay() > 0)) ||
              (!place.at &&
                !parent
                  .getChildren?.(false)
                  .some((each) => each.endTime() > timeline.endTime() + 1e-6))
            : asked.moved ||
              Math.abs(starts - (asked.start ?? starts)) > 1e-6 ||
              (added &&
                now < total - 1e-6 &&
                length <= (place?.at ?? 0) + 1e-6));
        const cut =
          !longer &&
          !back &&
          ended &&
          !grew &&
          !shown &&
          !redrawn &&
          !!place &&
          place.round >= 0 &&
          place.round < Infinity &&
          Math.abs(Math.min(place.at, length) - endsAt) > 1e-6 &&
          !children.some(
            (child) =>
              child.reversed() ||
              (child.startTime() < place.at - 1e-6 &&
                child.startTime() + child.totalDuration() / child.timeScale() >
                  place.at + 1e-6)
          );
        const stays = longer || cut;
        const { start, end, into } =
          stays && place
            ? placeOf(place)
            : { start: 0, end: total, into: undefined };
        const astray = ended && !swept ? strayed() : [];
        // GSAP leaves its time past its end if it is shorter now.
        const elsewhere =
          cut && Math.abs(Math.min(timeline.time(), length) - into!) > 1e-6;
        let drawn = true;
        // Its end was in that round, before that place: the next frame would play
        // what is between them. Held, it isn't played (`_ts` is 0).
        const early = total > start + 1e-6 && end > total + 1e-6;
        const moves =
          ended && early && !!inner._ts && !!timeline.parent?.smoothChildTiming;
        if (
          !ended ||
          !(longer || isThere(back)) ||
          astray.length ||
          ((moves || elsewhere) && !swept)
        ) {
          stepOff();
          // Those between it and one of these may be at their ends already.
          for (const child of astray) {
            let up: gsap.core.Animation | null = child.parent;
            for (; up && up !== timeline; up = up.parent) stepOff(up);
          }
          closing = true;
          // As a seek: past the markers of addPause().
          inner._forcing = 1;
          const tell = () => {
            told = true;
          };
          drawn = noting('onReverseComplete', tell, () =>
            drawAt(back ? 0 : end, ended)
          );
          // No test needs it: without it, this ends after four.
          swept = ended;
          // Drawn there, it plays on from there, or else from where its end was,
          // with the rounds that are left, as if it hadn't been drawn again.
          if (moves) timeline.totalTime(timeline.totalTime(), true);
          else if (into !== undefined) inner._tTime = total;
          if (cut) {
            // As the same calls leave it outside a draw: a later resume() draws
            // it at its new end, without callbacks. That is how it does so when
            // it is at its length, and GSAP hasn't marked it as not fully drawn.
            // One that something was added to stays where it ended, or a later .to()
            // would have it play on from its old end. GSAP marks that one, unless
            // it was held then.
            const at = added ? into : 0;
            inner._time = at || (into ? length : 0);
            inner._zTime = at && marked ? -1e-8 : total;
          }
          if (drawn) continue;
        }
        // Played again since, by its own onComplete, and left at its end at a
        // repeat: GSAP hasn't ended it again, so watchEnd() sees to it.
        if (!back && inner._act) break;
        // Of a finish() at a repeat. No test needs it: with leaveStart() the
        // next frame doesn't draw it.
        due = false;
        leaveStart();
        if (inner._prom === heard || !isThere()) return true;
        // It may play it again, or call finish() again.
        tellLate();
      }
      return false;
    } finally {
      frames.asked.delete(timeline);
      closing = false;
      // No test needs it: every seek of GSAP's clears it.
      inner._forcing = _forcing;
    }
  };

  /** Whether a frame draws it: not a caller, nor GSAP as a caller moves it. */
  const inFrame = (muted: boolean | undefined) => {
    const { drawn, sought } = frames;
    if (sought === timeline) return false;
    const { parent } = timeline;
    if (parent === gsap.globalTimeline && !muted) return true;
    if (!drawn) return false;
    // By itself, as it repeats, or by the one around it.
    return (
      drawn === timeline ||
      drawn === (parent instanceof gsap.core.Tween ? parent.parent : parent)
    );
  };

  inner.render = function (this: Inner, time, muted, force) {
    const found = pageState();
    if (!inFrame(muted)) {
      const inside = inDraw;
      const own = frames.moved === timeline;
      if (own) {
        frames.moved = undefined;
        // A callback's seek or restart(), after a finish() of its own. Not the
        // seek to where it is that GSAP makes as something is added to it.
        const asked = frames.asked.get(timeline);
        const now = timeline.totalDuration();
        const end = asked && !asked.back ? Math.min(asked.total, now) : 0;
        if (Math.abs(Math.max(0, Math.min(time, now)) - end) > 1e-6) {
          frames.asked.delete(timeline);
        } else if (asked) {
          // Less than that before its end, as by rounding from a progress(1): a
          // later finish() ends it again.
          if (time < end) asked.again = true;
          asked.last = timeline.recent?.();
          const flips = timeline.yoyo() && timeline.repeat() % 2 !== 0;
          const endsAt = flips ? 0 : timeline.duration();
          const { place } = asked;
          if (
            now < asked.total - 1e-6 ||
            (place && Math.abs(place.at - endsAt) > 1e-6)
          ) {
            asked.shown = true;
          }
        }
      }
      // In a handle's finish(), also one in it. Not when a callback called that
      // as this one is drawn: GSAP may be at a repeat, and goes on with it after
      // this. Ended here, it would stay at the next round's first frame. The
      // draw around this one ends it.
      const finishing = !!frames.skipped && frames.skipped === frames.sought;
      const left = !inside && finishing && watchEnd(time, false);
      if (!inside) due = false;
      else if (finishing) due = true;
      // No test needs it: the next frame does the same. It takes a restart()
      // and a seek over a repeat before that one to tell.
      if (!inside && !isThere()) over = false;
      /** closeAsked(), as finish() outside a draw does it. */
      const close = () => {
        const { sought, skipped, drawn, ending } = frames;
        Object.assign(frames, { sought: timeline, skipped: timeline });
        try {
          return closeAsked((at, silent) => {
            if (!silent) {
              render.call(this, at, silent, force);
              return true;
            }
            // It has ended, so nobody waits for this draw: an error in it goes
            // to the page, as in a frame. The caller may be one of GSAP's too,
            // with this timeline in one of the host's.
            Object.assign(frames, { drawn: timeline, ending: true });
            try {
              render.call(this, at, silent, force);
              return true;
            } catch (error) {
              thenBack(timeline);
              putBackTo(found);
              report(error);
              return false;
            }
          });
        } finally {
          Object.assign(frames, { sought, skipped, drawn, ending });
        }
      };
      const before = timeline.totalTime();
      const first = inside && own && !frames.asked.has(timeline);
      if (!inside) lasted = timeline.duration();
      inDraw = true;
      try {
        render.call(this, time, muted, force);
        if (first && !frames.asked.has(timeline)) {
          placed ||= Math.abs(timeline.totalTime() - before) > 1e-6;
        }
        const closed = !inside && close();
        const again = left && !closed ? left() : undefined;
        if (again !== undefined) {
          stepOff();
          render.call(this, again, muted, force);
          close();
        }
        return this;
      } catch (error) {
        thenBack(timeline);
        putBackTo(found);
        try {
          if (!inside) close();
        } catch (another) {
          thenBack(timeline);
          putBackTo(found);
          report(another);
        }
        throw error;
      } finally {
        inDraw = inside;
        if (!inside) placed = false;
      }
    }
    const draw = (silent: boolean | undefined, at = time) => {
      try {
        render.call(this, at, silent, force);
        return true;
      } catch (error) {
        failed = true;
        called = thenBack(timeline) || called;
        putBackTo(found);
        report(error);
        return false;
      }
    };
    // Caught here too, GSAP goes on with the repeat.
    if (frames.drawn === timeline) {
      draw(muted);
      return this;
    }
    const outer = frames.drawn;
    frames.drawn = timeline;
    failed = called = told = false;
    frames.killed.delete(timeline);
    const back = timeline.reversed();
    /** Drawn to its end in this frame, or back to its start, to stay there. */
    const atEnd = () => {
      if (timeline.reversed() !== back) return false;
      const now = timeline.totalTime();
      const end = timeline.totalDuration();
      if (now > 0) return now >= end;
      return !end || time < 1e-6;
    };
    const left = watchEnd(time, true);
    const inside = inDraw;
    if (!inside && !isThere()) over = false;
    if (!inside) lasted = timeline.duration();
    inDraw = true;
    try {
      draw(muted);
      const closeAt = (at: number, silent: boolean) => {
        time = at;
        failed = false;
        const { ending } = frames;
        frames.ending = silent;
        try {
          return draw(silent);
        } finally {
          frames.ending = ending;
          // It has ended already: there is nothing left to settle, but for the
          // handles after a function that waited and threw as GSAP ended it.
          if (silent) failed = called;
        }
      };
      const closed = !inside && closeAsked(closeAt);
      const again = failed || closed ? undefined : left();
      if (again !== undefined) {
        stepOff();
        draw(muted, again);
        if (!inside) closeAsked(closeAt);
      }
      if (!failed) {
        // An older copy's guard in this one catches what throws, and settles
        // its own handles only. Off its parent, no later frame ends it: GSAP
        // has ended it, or taken it off as a callback paused and played it. A
        // kill() takes it off too, and settles nothing.
        const off = !timeline.parent && !frames.killed.has(timeline);
        const ended = over || off;
        if (olderInside && ended && isThere()) settleAll();
        if (!inside && restsAtStart()) {
          asInFrame(-1e-3, (at) => closeAt(at, true));
          leaveStart();
        }
        return this;
      }
      if (!atEnd()) {
        // An onRepeat that throws leaves `_time` where the iteration before
        // ended: at 0, for one that goes back. Were its start next, GSAP would
        // take it for drawn there already, and never end it.
        if (inner._tTime && !inner._time && timeline.duration()) {
          inner._time = 1e-8;
        }
        return this;
      }
      // Drawn there again: what is there already does nothing, what the error
      // skipped is drawn, and GSAP ends it. When that throws too, once more
      // without callbacks, and past each tween that throws: at its start GSAP
      // draws every tween again, so one that always throws would hide those
      // before it. Not when its own onComplete threw: it has ended.
      for (const silent of [muted, true]) {
        if (!inner._act || told || !atEnd()) break;
        stepOff();
        const { ending } = frames;
        frames.ending = silent;
        try {
          if (draw(silent) && !silent && !inner._act) return this;
        } finally {
          frames.ending = ending;
        }
      }
      if (!atEnd()) return this;
      // Back at its start, GSAP ends only one that runs backwards itself: not
      // one that a new delay or start puts there, nor the one around it.
      if (!back && !timeline.totalTime() && timeline.totalDuration()) {
        return this;
      }
      over = true;
      remove();
      if (!called) {
        // then() of a timeline at its end calls those that wait.
        const { then } = gsap.core.Animation.prototype;
        (
          kept(() => then.call(timeline, () => undefined)) as Promise<unknown>
        ).catch(report);
        thenBack(timeline);
      }
      settleAll();
      return this;
    } finally {
      frames.drawn = outer;
      inDraw = inside;
      // Of a finish() in the draws after an error. No test needs it.
      if (!inside) frames.asked.delete(timeline);
      if (!inside) placed = false;
    }
  };
};

/**
 * timelineHandle(), and `start`: for a loop, the take's handle, made just
 * before it in the same task; for an in-place update's loop and in(), the
 * mark startMark() made before either was built. Then the timeline's start
 * moves as the take's did: as if it were made when the take was handed
 * over (or the mark made), or not at all after a take handed over part
 * way, which went on from the last frame's time. So it starts where the
 * take starts or went on from, or at the mark, as the replay draws them,
 * rather than as late as building it took.
 */
function handleOf(
  timeline: Timeline,
  start?: AnimationHandle
): AnimationHandle {
  // One that is done too: a restart() plays it without a new handle.
  guardFrames(timeline);
  // Killed, or completed (GSAP takes a completed timeline off its parent):
  // done, it would never complete again. Still killed with what plays on
  // air, as a later hook may restart it.
  if (!timeline.parent) {
    return {
      finished: Promise.resolve(),
      finish() {},
      cancel: () => kept(() => void timeline.kill()),
    };
  }
  // A paused one would wait for whoever paused it.
  if (timeline.paused()) timeline.paused(false);
  let handover: Handover | undefined;
  if (timeline.parent === gsap.globalTimeline) {
    const tick = gsap.ticker.time;
    const first = start && handedOver.get(start);
    if (first && first.made !== null) {
      // As if made when the take was handed over (the mark made). That
      // may be before this frame: building it (the first timeline built
      // after GSAP's ticker went to sleep) can wake the ticker, whose
      // frame moves GSAP's time on past it. Then the start moves back, to
      // no earlier than the frame before the take (the mark).
      handover = { made: first.made, tick, floor: first.floor };
    } else if (first && first.tick === tick) {
      // After a take handed over part way, after the same frame: at the
      // same root time.
      handover = { made: null, tick, floor: tick };
    } else {
      handover = {
        made: timeline.totalTime() === 0 ? Date.now() : null,
        tick,
        floor: tick,
      };
    }
  }
  // GSAP's clock moves on animation frames: a timeline made between frames
  // starts at the last frame's time, so a stall since then (a busy
  // renderer) would be cut from its start, and lagSmoothing(0) does not
  // cap it. So before the next frame renders (a prioritized listener runs
  // ahead of GSAP's root), its start moves later by that stall, on GSAP's
  // own clock (Date.now()) and at the root's speed; a delay or a position
  // stays as it was. Nothing is paused: one cancelled, finished, paused, or
  // given another start meanwhile is left alone. Under a paused root
  // (`gsap.globalTimeline.pause()`, whose timeScale() still reads its
  // speed) nothing moves: its clock stood still, so the timeline starts
  // where it stood once GSAP resumes. The listener is added from a
  // microtask: added while the ticker dispatches, it would run the
  // dispatching listener again.
  if (handover?.made != null && timeline.totalTime() === 0) {
    const { made, tick, floor } = handover;
    const start = timeline.startTime();
    queueMicrotask(() =>
      gsap.ticker.add(
        (time: number) => {
          if (
            timeline.parent !== gsap.globalTimeline ||
            timeline.totalTime() !== 0 ||
            timeline.paused() ||
            timeline.startTime() !== start
          ) {
            return;
          }
          // From the frame before it was made to when it was made (or the
          // take handed over, the mark made), back to `floor` at most: back
          // only to a take's or mark's time when a wake moved GSAP's time
          // past it, never for one placed by its own stall (lag smoothing
          // turned back on, or a slow listener ahead of this one, can make
          // the difference go below 0).
          const stall = Math.max(
            floor - tick,
            time - tick - (Date.now() - made) / 1000
          );
          const root = gsap.globalTimeline;
          const speed = root.paused() ? 0 : root.timeScale();
          timeline.startTime(start + stall * speed);
        },
        true,
        true
      )
    );
  }
  const waiting = frames.waiting.get(timeline)!;
  const finished = new Promise<void>((resolve, reject) => {
    waiting.add(resolve);
    const done = () => {
      waiting.delete(resolve);
      resolve();
    };
    (timeline.then(done) as Promise<unknown>).catch(reject);
  });
  const handle: AnimationHandle = {
    finished,
    // The whole timeline, repeats included, not only this iteration; a
    // reversed one to its start, where it ends.
    finish: () => frames.finish.get(timeline)!(),
    cancel: () => kept(() => void timeline.kill()),
    // Unless it, or a tween or timeline in it, repeats for ever (repeat:
    // -1). Not its total duration: a repeating child sped up makes it
    // shorter than GSAP's 1e10 s for one that never ends (issue 1, item
    // 149).
    // Nor if the timeline itself is held at timeScale(0), which never gets
    // there (as Web Animations' rate 0). A child held so, or paused, stays
    // where it is while the timeline reaches its end, which finish() draws
    // too; the timeline itself was resumed above.
    ends: () =>
      timeline.timeScale() !== 0 &&
      [timeline, ...timeline.getChildren(true, true, true)].every(
        (each) => each.repeat() >= 0
      ),
  };
  if (handover) handedOver.set(handle, handover);
  return handle;
}

/** The hooks of a GSAP graphic: timelines, and the rest state declared once. */
export interface GsapHooks<
  D extends GraphicDescriptor,
  P = unknown,
> extends GraphicHooks<D, Timeline, P> {
  /** The rest state, see GsapRestState. Used when there is no `reset()`. */
  rest?(): GsapRestState;
}

/**
 * Plays timelines for a GraphicController, and draws non-real-time frames
 * from the same hooks by replaying the schedule (see replay()): each part
 * is a timeline, paused, placed with `totalTime()`, callbacks muted.
 *
 * - A hook builds its timeline from what is on screen when it is called, as
 *   in real time, so from() tweens and animations "from where it is" work.
 * - Callbacks in timelines (`.call()`, `onComplete`) do not run when a frame
 *   is drawn; change the DOM with tweens, or in `render`.
 */
export function gsapAnimator<D extends GraphicDescriptor>(
  graphic: AnimatorHost<D, Timeline>
): Animator<Timeline> {
  // Read when needed: the hooks exist once setup() has run, in load().
  const rest = () => (graphic.hooks as GsapHooks<D>).rest?.() ?? [];
  const replayed = timelinePartsOf();
  // The hooks the controller calls in a pass or a frame, as the replay's own.
  const whole = <T>(run: () => T): T =>
    graphic.renderType === 'non-realtime' ? replayed.hook!(run) : kept(run);
  // The replay undoes a frame in a job of its own too. Undoing it may wake
  // GSAP and run a frame of the host's, so what an error left goes first.
  const undo = (run: () => void) => {
    if (guards === 0) clearLeft();
    run();
  };
  return {
    toHandle: (timeline, _role, start) => handleOf(timeline, start),
    // As startMark() does, before a hook builds an animation: woken by
    // building it, a sleeping ticker's second wake can draw it part way
    // before its handle is made, so it is not moved and its first frames
    // are cut, and a loop after a take, placed at that frame's time, starts
    // out of phase with the take (issue 1, item 137).
    beforeBuild: () => void gsap.ticker.add(() => {}, true),
    startMark: () => {
      const mark: AnimationHandle = {
        finished: Promise.resolve(),
        finish() {},
      };
      // GSAP's ticker kept awake until a frame has run. A ticker gone to
      // sleep (autoSleep, with nothing running) wakes here, on adding the
      // listener, before the loop and in() are built: woken by building
      // them, its frames would run before their handles are made, one with
      // the root still empty that can put it to sleep again, and the next,
      // woken by a tween, drawing the timeline part way already, so it
      // would not be moved (handleOf()). Adding the listener wakes a
      // sleeping ticker now, and its wake frame, seeing two listeners,
      // doesn't put it back to sleep; an awake ticker runs no frame in
      // this task, so building the loop and in() draws nothing. Added at
      // the end of the listeners, not first: added while the ticker
      // dispatches, first would run the dispatching listener again.
      gsap.ticker.add(() => {}, true);
      const tick = gsap.ticker.time;
      handedOver.set(mark, { made: Date.now(), tick, floor: tick });
      return mark;
    },
    hookKeys: ['rest'],
    restAfterOffAirRender: true,
    // Not guardedAfresh(): in export only the controller's guardHook() and the
    // replay's around() call it, so it is never the outermost.
    reset: () =>
      graphic.renderType === 'non-realtime'
        ? // Each value too: a setter it moves may catch an error.
          whole(() =>
            guarded(() =>
              applyRest(whole(rest), (targets, vars) =>
                whole(() => setNow(targets, vars))
              )
            )
          )
        : kept(() => applyRest(rest(), setNow)),
    render: whole,
    userHook: whole,
    guardHook,
    wrapHooks: (hooks) =>
      graphic.renderType === 'non-realtime' ? hooks : keeping(hooks),
    ...replay(graphic, {
      ...replayed,
      revert: (part) => undo(() => replayed.revert(part)),
      revertUnbuilt: () => undo(() => replayed.revertUnbuilt?.()),
    }),
  };
}

/**
 * What the replay knows of a part (a timeline a hook returned), kept with
 * the timeline: how it was handed over the last time it was built (where
 * it stood, how long real time would wait before it moves), where,
 * which way, how fast and after what delay a hook first returned it,
 * whether the replay's revert() put it back since, and whether the
 * graphic killed it since.
 * A timeline a part's tweens move, and no hook has returned, is marked in
 * `released` instead when revert() takes it off the root, until a kill()
 * of the graphic's.
 *
 * @internal Not in the package's entry; exported for tests.
 */
export interface Part {
  from: number;
  wait: number;
  first: { time: number; reversed: boolean; speed: number; delay: number };
  /**
   * Put back by revert(), and since neither returned by a hook nor killed
   * by the graphic: build() puts it back where a hook first returned it,
   * the first time it comes back.
   */
  reverted: boolean;
  /**
   * Killed by the graphic since it was last built, through its own `kill`,
   * wrapped by watchKill() when it is first built. revert() kills too, and
   * clears it after.
   */
  killed: boolean;
  /**
   * Put back by revert() at 0 (it reads 0), where a hook first returned
   * it part way or at its end, and not moved by the graphic since. Real
   * time has it where it was, so the graphic's first call that moves it
   * (watchMoves()) puts it back there first, as does build() when a hook
   * returns it as it is; unless it stood at its end, which real time ends
   * at once without drawing: it stays parked then, and place() and
   * toEnd() leave it. Until then, its time reads 0.
   */
  parked: boolean;
}
const parts = new WeakMap<Timeline, Part>();
/** Timelines a part's tweens move, taken off the root by revert(). */
const released = new WeakSet<gsap.core.Animation>();
/**
 * The killed timeline a hook returned, by the empty one build() played in
 * its place: what it drew before the kill stays drawn, as in real time,
 * until revert() reverts it with the empty one. Only one killed through
 * kill(): one that completed has left its parent too, and is not moved
 * (a kept one stays at its end, where real time finds it next).
 */
const standIns = new WeakMap<Timeline, Timeline>();
/**
 * Timelines killed through kill() (the graphic's, or GSAP's own, as
 * revert() does) since the replay last reverted them. Timeline has no
 * kill() of its own: the wrapper, for timelines only, calls what kill()
 * resolved to on Timeline's prototype, Animation's or a wrapper already
 * there (Tween's below likewise).
 */
const killedTimelines = new WeakSet<gsap.core.Animation>();
/** GSAP's `_interrupt()`'s callback: onInterrupt, while it has not ended. */
const interrupted = (animation: gsap.core.Timeline | gsap.core.Tween) => {
  const { onInterrupt, onInterruptParams, callbackScope } = animation.vars;
  if (onInterrupt && animation.progress() < 1) {
    inContextOf(animation, () =>
      onInterrupt.apply(callbackScope ?? animation, onInterruptParams ?? [])
    );
  }
};
{
  const { kill } = gsap.core.Timeline.prototype;
  gsap.core.Timeline.prototype.kill = function (
    this: Timeline,
    ...args: unknown[]
  ) {
    // It isn't drawn at the end that a finish() before it asked for.
    frames.asked.delete(this);
    frames.killed.add(this);
    // A nested timeline taken off by an earlier kill in this pass: noted
    // once, but GSAP's kill of a timeline calls onInterrupt at every call
    // while it has not ended, parent or none, so this one does too. One the
    // hook added back with add() has a parent again, and GSAP's kill takes
    // it off that parent: so does this one (see KilledTween).
    if (takenOff.has(this)) {
      this.parent?.remove(this);
      interrupted(this);
      return this;
    }
    killedTimelines.add(this);
    // A timeline nested in a part, killed while a replay runs a hook: taken
    // off its parent and noted, as a tween killed whole (Kills.tweens), so
    // the replay puts it back. GSAP's kill of a timeline only takes it off
    // and calls onInterrupt, so nothing it holds is lost meanwhile.
    const { parent } = this;
    if (hooking && parent && parent !== gsap.globalTimeline) {
      const top = topOf(this);
      if (parts.has(top as Timeline)) {
        const siblings = parent.getChildren(false, true, true);
        const later = siblings.slice(siblings.indexOf(this) + 1);
        const killed = hooking.tweens.get(top) ?? [];
        killed.push({
          tween: this,
          parent,
          at: startOf(this),
          later,
          recent: parent.recent(),
        });
        hooking.tweens.set(top, killed);
        takenOff.add(this);
        takenFrom.set(this, parent);
        parent.remove(this);
        killedTimelines.delete(this);
        interrupted(this);
        return this;
      }
    }
    return (kill as (...a: unknown[]) => Timeline).apply(this, args);
  } as Timeline['kill'];
}

/**
 * A tween killed whole while a replay ran a hook (`gsap.killTweensOf()` or
 * the tween's own `kill()`), inside a timeline a hook returned, with the
 * timeline it was in and its place in it. GSAP's kill drops what a tween
 * recorded (its start and end values), and a kept timeline would lose the
 * tween for good: the next pass, or a seek back, would not move its
 * targets. So the tween is taken off its timeline instead, which keeps
 * them, and revert() puts it back before it reverts the timeline (or
 * revertUnbuilt(), when the pass did not build it), at its place: its
 * start, and before the siblings that came
 * after it (`later`, in their order), since of two tweens that start
 * together the later one renders last and wins. GSAP's add() puts a child
 * after the siblings that start with it, so these are put back after it.
 * Each add() makes the child its parent's recent(), which a later hook may
 * pick, or place after with '<' or '>': the parent's `recent` before the
 * kill is put back after (see setRecent()).
 * As GSAP's kill, the wrapper calls the tween's onInterrupt when it had
 * not ended, and a second kill finds it killed already and is silent, as
 * GSAP's kill of a tween with no parent is. A timeline nested in a part is
 * taken off the same way, but GSAP calls a timeline's onInterrupt at every
 * kill, so its second kill does too (see the Timeline wrapper). A kill of
 * some of its targets or properties only is GSAP's own: it cannot be undone
 * (docs/pages/gsap.html, "Kills").
 * A hook may add a killed child back with add(), to its timeline or
 * another, at any start: a second whole kill then takes it off that parent
 * and calls onInterrupt, as GSAP's kill of a child with a parent does, and
 * is not noted again. The first kill's note puts it back where it was then:
 * its start is noted (`at`), since add() moved it, and add() takes it off
 * whatever parent it has. The parent the hook added it to is left with its
 * children as before that add(), and its recent() at its last child, as
 * GSAP's remove() leaves it in real time.
 */
interface KilledTween {
  tween: gsap.core.Animation;
  parent: Timeline;
  /** Its start in `parent` when killed, without its delay (see putBack()). */
  at: number;
  later: gsap.core.Animation[];
  recent: unknown;
}
/**
 * What one replay's hooks killed in its passes and frames, until it undoes
 * them: revert() of a part what was killed in it, and revertUnbuilt(),
 * after the reverts of a pass or a frame, the rest, in the parts the pass
 * did not build (kept from an earlier pass), which no revert() reaches.
 * Each replay its own, so that undoing one graphic's pass leaves another's
 * frame as it is.
 */
interface Kills {
  /** The tweens killed whole (see KilledTween), by the part they were in. */
  tweens: Map<gsap.core.Animation, KilledTween[]>;
  /**
   * Parts and released timelines the graphic killed (see watchKill()),
   * with what the replay knew of them before the first kill.
   */
  timelines: Map<
    gsap.core.Animation,
    {
      flags: Pick<Part, 'reverted' | 'killed' | 'parked'> | undefined;
      released: boolean;
      killed: boolean;
    }
  >;
}
/**
 * The kills of the replay running a pass or a frame (around()), undefined
 * outside them: revert() runs outside them.
 */
let hooking: Kills | undefined;
/**
 * Tweens, and timelines nested in a part, taken off their timeline by a
 * kill, until revert() puts them back; with the timeline each was taken
 * from, so what is inside one taken off still leads up to its part.
 */
const takenOff = new WeakSet<gsap.core.Animation>();
const takenFrom = new WeakMap<gsap.core.Animation, gsap.core.Timeline>();
/** Where add() puts `child` back at its start (add() adds its delay). */
const startOf = (child: gsap.core.Animation) =>
  child.startTime() - child.delay();
/** Off and back on its timeline at its start, as it was, or at `at`. */
const putBack = (
  parent: Timeline,
  child: gsap.core.Animation,
  at = startOf(child)
) => parent.add(child, at);
/**
 * `parent.recent()` back to `recent`. GSAP has no setter: its private
 * `_recent`, which GSAP sets at every child added but its own internal
 * start tweens, so a timeline with a child to kill has it: the check that
 * it is there only catches a rename in GSAP, which leaves it alone.
 */
const setRecent = (parent: Timeline, recent: unknown) => {
  if (parent.recent() === recent) return;
  const fields = parent as unknown as { _recent?: unknown };
  if (Object.hasOwn(fields, '_recent')) fields._recent = recent;
};
/** The timeline on the root, or off any, that `animation` is in. */
const topOf = (animation: gsap.core.Animation) => {
  let top = animation;
  for (;;) {
    // Through a timeline a kill took off: what is inside it is the part's.
    const up = top.parent ?? takenFrom.get(top);
    if (!up || up === gsap.globalTimeline) return top;
    top = up;
  }
};
/**
 * `run` with the gsap.context() `animation` was made in current, as GSAP
 * runs an animation's callbacks: what it makes is that context's. GSAP
 * keeps the context in the private `_ctx`, and has no public way to make
 * one current but add(), which also takes it into the context current then
 * (ignore() leaves none), keeps a function `run` returns for its revert()
 * (`run` returns nothing), and sets `last` and `isReverted` (put back).
 * Without a `_ctx` (none, or GSAP renamed it), `run` as it is.
 */
const inContextOf = (animation: gsap.core.Animation, run: () => void) => {
  const ctx = (animation as unknown as { _ctx?: unknown })._ctx as
    (gsap.Context & { last?: unknown }) | undefined;
  if (typeof ctx?.add !== 'function' || typeof ctx.ignore !== 'function') {
    run();
    return;
  }
  const { last, isReverted } = ctx;
  try {
    ctx.ignore(() =>
      ctx.add(() => {
        run();
      })
    );
  } finally {
    ctx.last = last;
    ctx.isReverted = isReverted;
  }
};
{
  const { kill } = gsap.core.Tween.prototype;
  gsap.core.Tween.prototype.kill = function (
    this: gsap.core.Tween,
    ...args: unknown[]
  ) {
    const [targets, vars = 'all'] = args as [gsap.TweenTarget?, unknown?];
    const { parent } = this;
    // Whole, as GSAP has it: all its properties, of all its targets.
    const whole =
      (!vars || vars === 'all') &&
      (targets == null ||
        this.targets().every((target) =>
          gsap.utils.toArray(targets).includes(target)
        ));
    // Killed already, whole or in part: GSAP's kill would drop what it
    // recorded. Real time's finds no parent and changes nothing seen. One
    // the hook added back with add() has a parent again, and GSAP's kill
    // of it whole takes it off that parent and interrupts it (see
    // KilledTween).
    if (takenOff.has(this)) {
      if (whole && parent) {
        parent.remove(this);
        interrupted(this);
      }
      return this;
    }
    const top = topOf(this);
    if (hooking && whole && parent && parts.has(top as Timeline)) {
      const siblings = parent.getChildren(false, true, true);
      const later = siblings.slice(siblings.indexOf(this) + 1);
      const killed = hooking.tweens.get(top) ?? [];
      killed.push({
        tween: this,
        parent,
        at: startOf(this),
        later,
        recent: parent.recent(),
      });
      hooking.tweens.set(top, killed);
      takenOff.add(this);
      takenFrom.set(this, parent);
      parent.remove(this);
      interrupted(this);
      return this;
    }
    return (kill as (...a: unknown[]) => gsap.core.Tween).apply(this, args);
  } as gsap.core.Tween['kill'];
}

/** The tweens killed in `part` back at their places, see KilledTween. */
const unkillTweens = (part: gsap.core.Animation, kills: Kills) => {
  const killed = kills.tweens.get(part);
  if (!killed) return;
  kills.tweens.delete(part);
  // The last killed first: the siblings after an earlier one include it,
  // and the recent() before the first kill on a parent is put back last.
  for (const { tween, parent, at, later, recent } of killed.reverse()) {
    takenOff.delete(tween);
    takenFrom.delete(tween);
    putBack(parent, tween, at);
    const still = later.filter((sibling) => sibling.parent === parent);
    for (const sibling of still) parent.remove(sibling);
    for (const sibling of still) putBack(parent, sibling);
    setRecent(parent, recent);
  }
};

/**
 * The animations the tweens in `animation` move (at any depth), outer
 * first, each once: a tween may move its own timeline, or two timelines
 * each other. The tweens a hook killed in each are put back first (see
 * KilledTween), so the timelines they move are found, and reverted.
 */
const movedBy = (
  animation: gsap.core.Animation,
  kills: Kills,
  seen = new Set<gsap.core.Animation>([animation])
): gsap.core.Animation[] => {
  if (!(animation instanceof gsap.core.Timeline)) return [];
  unkillTweens(animation, kills);
  return animation
    .getChildren(true, true, false)
    .flatMap((tween) => (tween as gsap.core.Tween).targets())
    .filter(
      (target): target is gsap.core.Animation =>
        target instanceof gsap.core.Animation &&
        !seen.has(target) &&
        !!seen.add(target)
    )
    .flatMap((inner) => [inner, ...movedBy(inner, kills, seen)]);
};

/**
 * A kill() of the graphic's marks a part killed, no longer as revert() left
 * it, and a released timeline no longer released. One in a pass or a frame
 * is undone with it (see Kills): what the replay knew before is noted.
 */
const watchKill = (animation: gsap.core.Animation) => {
  if (Object.hasOwn(animation, 'kill')) return;
  const { kill } = animation;
  animation.kill = function (this: gsap.core.Animation, ...args: unknown[]) {
    if (hooking && !hooking.timelines.has(this)) {
      const known = parts.get(this as Timeline);
      hooking.timelines.set(this, {
        flags: known && {
          reverted: known.reverted,
          killed: known.killed,
          parked: known.parked,
        },
        released: released.has(this),
        killed: killedTimelines.has(this),
      });
    }
    released.delete(this);
    const known = parts.get(this as Timeline);
    if (known) {
      Object.assign(known, { killed: true, reverted: false, parked: false });
    }
    return (kill as (...a: unknown[]) => gsap.core.Animation).apply(this, args);
  } as gsap.core.Animation['kill'];
};

/** A parked part back where a hook first returned it, see Part.parked. */
const unpark = (part: Timeline, known = parts.get(part)) => {
  if (!known?.parked) return;
  known.parked = false;
  part.totalTime(known.first.time, true);
};

/**
 * Whether a call moves a timeline, by method. GSAP's setters are its
 * getters called with a value. pause() and paused(true) leave it where it
 * is (pause(time) seeks, through seek()). GSAP's own calls inside these
 * find the part unparked already.
 */
const always = () => true;
const given = (args: unknown[]) => args.length > 0;
const moving: Record<string, (args: unknown[]) => boolean> = {
  play: always,
  resume: always,
  reverse: always,
  restart: always,
  seek: always,
  paused: (args) => given(args) && !args[0],
  reversed: given,
  totalTime: given,
  time: given,
  progress: given,
  totalProgress: given,
  timeScale: given,
  iteration: given,
};

/**
 * A call of the graphic's that moves a parked part puts it back first, so
 * play() resumes it, reverse() runs it back, and restart() or pause(0)
 * render back from where real time has it. Not the replay's own calls:
 * revert() and build() unpark it first.
 */
const watchMoves = (part: Timeline) => {
  if (Object.hasOwn(part, 'play')) return;
  const methods = part as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  for (const [name, moves] of Object.entries(moving)) {
    const method = methods[name]!;
    methods[name] = function (this: Timeline, ...args: unknown[]) {
      if (moves(args)) unpark(this);
      return method.apply(this, args);
    };
  }
};

/**
 * Back before its delay, as a timeline just made stands (which renders
 * nothing): play() then waits the delay, restart() none (revert() itself
 * leaves it at -0.01, which play() would wait instead). Without a delay
 * (or with a negative one, which would put it past 0), a nanosecond
 * before 0: GSAP skips a totalTime() to where it reads it is already, and
 * it reads 0. And uninitialised, as a timeline just made: GSAP then drops
 * the delay when it is sought to 0 (play(0), seek(0), pause(0)), as it
 * did when the hook first ran. Only the timeline's own invalidate():
 * Timeline's also invalidates its children, which then show their ends
 * during the delay.
 */
const asJustMade = (animation: gsap.core.Animation) => {
  animation.totalTime(-(Math.max(0, animation.delay()) || 1e-9), true);
  gsap.core.Animation.prototype.invalidate.call(animation);
};

/** What GSAP is reverting with, falsy when it isn't. GSAP only lets it be read. */
const reverting = () =>
  (gsap.core as unknown as { reverting(): unknown }).reverting();

/**
 * `run` with GSAP's reverting flag at `flag`. revert() sets the flag to the
 * config it is given before it reads anything of the animation, and puts it
 * back last: this is one of nothing, that runs `run` as it is read. When
 * `run` throws, the flag stays at `flag`: the wrapper of revert() below only
 * repairs an animation's.
 */
const revertingWith = (flag: unknown, run: () => void) =>
  gsap.core.Animation.prototype.revert.call(
    {
      // Nothing to revert or kill.
      data: 'nested',
      get _initted() {
        run();
        return false;
      },
    } as unknown as gsap.core.Animation,
    flag as object
  );

/** What `run` does up to its throw, which is not an error of the graphic's. */
const upToThrow = (run: (stop: () => never) => void) => {
  try {
    run(() => {
      throw new Error('stop');
    });
  } catch {
    // Its own.
  }
};

/** The frame of GSAP's in which drawAtOnce() last ran. */
let eagerIn = -1;
/**
 * GSAP's tweens drawn as they are sought for the rest of this frame, as they
 * are once GSAP has rendered its root in it. Before that, a tween's first
 * draw waits in a queue of the whole page's until the seek ends: when a later
 * tween throws, it stays there, and the next frame draws it, outside any seek.
 * GSAP has no way to empty the queue without drawing what is in it. So the
 * frame counts as rendered from here on: updateRoot() with a root that draws
 * nothing and isn't paused (paused, it does nothing), and as in a revert, in
 * which it leaves the queue alone, with what the host has in it. What the host
 * makes later in the frame is drawn at once too.
 * GSAP's ticker is woken first, if it sleeps: the frame that runs then is over
 * before anything is drawn. guarded() marks the ones that run after this.
 */
const drawAtOnce = () => {
  const { ticker } = gsap;
  // Adding a listener wakes a sleeping ticker only; ticker.wake() could run a
  // frame of one that is awake. There are two, kept until the frame is marked:
  // updateRoot() may put a ticker with fewer listeners to sleep, and a host
  // with a clock of its own may have taken GSAP's off. Added at the end, as in
  // startMark().
  const awake = [() => {}, () => {}];
  try {
    for (const listener of awake) ticker.add(listener);
    if (ticker.frame !== eagerIn) markFrame();
  } finally {
    for (const listener of awake) ticker.remove(listener);
  }
};
const markFrame = () => {
  const { frame, time } = gsap.ticker;
  eagerIn = frame;
  const root = gsap.globalTimeline as unknown as {
    _ts: number;
    render: () => unknown;
  };
  const { _ts: speed } = root;
  const own = Object.getOwnPropertyDescriptor(root, 'render');
  root._ts = 1;
  root.render = () => root;
  try {
    revertingWith({}, () => gsap.updateRoot(time));
  } finally {
    root._ts = speed;
    if (own) Object.defineProperty(root, 'render', own);
    else delete (root as { render?: unknown }).render;
  }
};

/** `context` current again (falsy: none). GSAP only lets it be read. */
const setContext = (context: gsap.Context | null | undefined) => {
  const now = gsap.context() as gsap.Context | null | undefined;
  // ignore() has none current while it runs, add() its own, and neither puts
  // back the one before when what it runs throws.
  if (now) upToThrow((stop) => now.ignore(stop));
  if (!context) return;
  const { last } = context as { last?: unknown };
  upToThrow((stop) => context.add(stop));
  (context as { last?: unknown }).last = last;
};

/** The state GSAP keeps for the whole page while it renders. */
interface PageState {
  flag: unknown;
  context: gsap.Context | null | undefined;
}
const pageState = (): PageState => ({
  flag: reverting(),
  context: gsap.context() as gsap.Context | null | undefined,
});
const putBackTo = ({ flag, context }: PageState) => {
  // 0 for undefined, which revert() reads as its default config. The same
  // here: GSAP starts at undefined, and what is put back once is 0 from then.
  if ((reverting() || 0) !== (flag || 0)) {
    upToThrow((stop) => revertingWith(flag || 0, stop));
  }
  if ((gsap.context() || null) !== (context || null)) setContext(context);
};

/**
 * `run`, with GSAP's page state after it as it was before, live: a context the
 * graphic left current, by an error it caught or not, would take in what the
 * page draws after. As found, not cleared: the host may have one current. What
 * runs after an `await` is outside it.
 */
const kept = <T>(run: () => T): T => {
  const found = pageState();
  try {
    return run();
  } finally {
    putBackTo(found);
  }
};
/**
 * `source` with each function in it in kept(). In the hooks themselves also
 * those in `actions` and in what update() answers.
 */
const keeping = <O extends object>(source: O, hooks = true): O => {
  const made = new Map<PropertyKey, { from: unknown; to: unknown }>();
  const proxy: O = new Proxy(Object.create(null) as O, {
    has: (_, key) => Reflect.has(source, key),
    ownKeys: () => Reflect.ownKeys(source),
    getOwnPropertyDescriptor: (_, key) => {
      const own = Reflect.getOwnPropertyDescriptor(source, key);
      return own && { ...own, configurable: true };
    },
    set: (_, key, value) => Reflect.set(source, key, value, source),
    get(_, key) {
      const from: unknown = Reflect.get(source, key, source);
      const known = made.get(key);
      if (known && known.from === from) return known.to;
      let to = from;
      if (typeof from === 'function') {
        to = function (this: unknown, ...args: unknown[]) {
          const self = this === proxy ? source : this;
          const got: unknown = kept(() => from.apply(self, args));
          // A Promise as it is: the controller refuses it.
          return hooks &&
            key === 'update' &&
            got &&
            typeof got === 'object' &&
            !(got instanceof Promise)
            ? keeping(got, false)
            : got;
        };
      } else if (key === 'actions' && from && typeof from === 'object') {
        to = keeping(from, false);
      }
      made.set(key, { from, to });
      return to;
    },
  });
  return proxy;
};

/**
 * revert() with GSAP's page state put back as it was found when it throws, in
 * real time too: GSAP has no `finally` there, and only revert() sets the
 * reverting flag. Left set, it breaks every graphic on the page (see
 * guarded()). GSAP reverts a from() or fromTo() tween's start itself the first
 * time it draws it past that, also on its own ticker, where no hook is on the
 * stack. As found, not cleared: the host may be in a revert() of its own.
 * Only for animations: revertingWith() needs the flag left, also that of
 * another copy of this module. Once for each GSAP: the first copy marks it
 * with the original, and serves the copies after it. The key has no version: a
 * later wrapper that does something else takes a key of its own, and then goes
 * around this one. In real time kept() and guardFrame() put back a context that
 * anything else left.
 */
{
  const wrapped = Symbol.for('@taktful/gsap-adapter:revert');
  const { prototype } = gsap.core.Animation;
  const { revert } = prototype;
  if (!(wrapped in revert)) {
    const kept = function (this: gsap.core.Animation, ...args: [object?]) {
      if (!(this instanceof gsap.core.Animation)) {
        return revert.apply(this, args);
      }
      const found = pageState();
      try {
        return revert.apply(this, args);
      } catch (error) {
        putBackTo(found);
        throw error;
      }
    };
    prototype.revert = Object.assign(kept, { [wrapped]: revert });
  }
}

/** The calls of guarded() that are running, one inside the other. */
let guards = 0;

/**
 * `run`, with nothing of it left in GSAP when it throws. GSAP keeps state for
 * the whole page while it renders, and puts it back after, with no `finally`:
 * a setter or a callback of the graphic's that throws leaves it there. So
 * this goes around whatever may render in export: a pass or a frame, the rest
 * state (load() resets outside both, and it may move a timeline), the handover
 * of a timeline, and each step of a revert. It sees to:
 * - the reverting flag. Left set, every graphic's CSS set() on the page
 *   writes nothing, attr tweens draw their start and some callbacks don't
 *   run. A from() or fromTo() tween reverts its start too, the first time it
 *   is drawn past it.
 * - the queue of first draws (see drawAtOnce()).
 * - the current gsap.context(). Left at the one of an animation whose
 *   callback threw, it takes in every animation made on the page after, and
 *   reverts them with its own.
 * What is on the root is up to those who put it there: see setNow(), revert()
 * and build().
 * It throws without `run` when a listener or an animation of the host's throws
 * as GSAP's ticker wakes. With `failed`, that error goes there, and `run` runs
 * with all of the above.
 */
const guarded = <T>(run: () => T, failed?: (error: unknown) => void): T => {
  const found = pageState();
  // A new frame can run during `run`: when a listener of the host's or the
  // graphic calls ticker.tick(), or puts the ticker to sleep and the next
  // animation wakes it. Each call has a listener of its own: ticker.add() first
  // takes off one that is there already, which would be an outer call's. Added
  // at the end, as in drawAtOnce().
  const markNew = () => {
    if (gsap.ticker.frame !== eagerIn) markFrame();
  };
  guards++;
  try {
    // In here, as both may run a frame of the host's, which may throw.
    try {
      drawAtOnce();
      gsap.ticker.add(markNew);
    } catch (error) {
      if (!failed) throw error;
      failed(error);
      // What the host's frame left in GSAP goes first: adding the listener
      // again may wake the ticker and run a frame of the host's, which must
      // not find the failed frame's flag or context. Then again what was cut
      // short: the listener (GSAP adds it before it wakes a ticker the host
      // has put to sleep again, so it is on also if that throws) and the mark
      // of this frame, and once more what those left, before `run`.
      putBackTo(found);
      for (const step of [() => gsap.ticker.add(markNew), markNew]) {
        try {
          step();
        } catch {
          // The first one is told.
        }
      }
      putBackTo(found);
    }
    return run();
  } finally {
    guards--;
    gsap.ticker.remove(markNew);
    putBackTo(found);
  }
};

/**
 * No reverting flag and no current context, where nothing of GSAP's is on the
 * stack: GSAP sets both for the length of one call of its own, so what is set
 * then was left by one that threw, whoever made it. So nothing need be known
 * of how a hook found them, or held while one waits.
 */
const clearLeft = () => {
  if (reverting()) upToThrow((stop) => revertingWith(0, stop));
  if (gsap.context()) setContext(undefined);
};

/**
 * guarded(), for the calls the controller and the replay start: each in a job
 * of its own, after an await, so nothing of GSAP's is on the stack. What an
 * error left before is cleared first: put back as found, a graphic would draw
 * wrong frames while another's hook that caught its error still waits. One
 * inside another puts back what it found.
 */
const guardedAfresh = <T>(
  run: () => T,
  failed?: (error: unknown) => void
): T => {
  if (guards === 0) clearLeft();
  return guarded(run, failed);
};

/**
 * A hook the controller calls in export. After its first await it runs outside
 * the guard, and what it leaves in GSAP is cleared as its promise settles,
 * before the controller goes on: it awaits the same promise, later (a native
 * one is its own resolve(), and a thenable's then() is called once). Not the
 * queue of first draws, which GSAP can't empty without drawing it: one put off
 * there, in a frame GSAP hasn't drawn its root in, is drawn by a later frame.
 */
const guardHook = <T>(run: () => T, failed?: (error: unknown) => void): T => {
  const returned = guardedAfresh(run, failed);
  if (typeof (returned as PromiseLike<unknown> | null)?.then !== 'function') {
    return returned;
  }
  const work = Promise.resolve(returned);
  work.then(clearLeft, clearLeft);
  return work as T;
};

/**
 * The timeline whose children `animation` draws: itself, or the one GSAP
 * makes inside a tween with a stagger or keyframes.
 */
const insideOf = (animation: gsap.core.Animation) =>
  animation instanceof gsap.core.Timeline
    ? animation
    : (animation as { timeline?: Timeline }).timeline || undefined;

/**
 * `animation.revert(config)`, each step through `attempt`. GSAP reverts the
 * last child first and stops at one that throws. The ones it didn't reach
 * keep the time they were drawn at, and GSAP doesn't draw a tween where it
 * already is: a kept timeline sought there next would leave them out. So
 * after a throw each child is reverted on its own, in GSAP's order. Not a
 * paused one, which GSAP's revert of its parent leaves too.
 */
const revertEach = (
  animation: gsap.core.Animation,
  attempt: (step: () => void) => void,
  config?: object
) => {
  let done = false;
  attempt(() => {
    animation.revert(config);
    done = true;
  });
  const inside = insideOf(animation);
  if (done || !inside) return;
  // Or a child moved by itself is given another start.
  const { smoothChildTiming } = inside;
  inside.smoothChildTiming = false;
  for (const child of inside.getChildren(false).reverse()) {
    if (child.paused()) continue;
    revertEach(child, attempt, { suppressEvents: true, kill: false });
  }
  inside.smoothChildTiming = smoothChildTiming;
  // The tween around the inner timeline, which its revert() moves last.
  if (inside !== animation) attempt(() => animation.totalTime(-0.01, true));
};

/** `animation` and what is in it, at any depth (see insideOf()). */
const allIn = (animation: gsap.core.Animation): gsap.core.Animation[] => [
  animation,
  ...(insideOf(animation)?.getChildren(false).flatMap(allIn) ?? []),
];

/**
 * What GSAP keeps in private of a tween: whether it has initialised it, which
 * targets and properties a kill has taken out of it, and the tween that draws
 * its `startAt` or the first values of a from() or fromTo().
 */
type TweenState = { _initted?: unknown; _op?: unknown; _startAt?: unknown };

/**
 * The tweens in `animation` that no draw has initialised: GSAP records a
 * tween's start values the first time it draws it. Not those with
 * `immediateRender` (a from() or fromTo() has it by default): GSAP recorded
 * what they start from as they were made, and goes by that in a revert too.
 * None, if GSAP has renamed `_initted` or `_op` (see TweenState).
 */
const undrawnIn = (animation: gsap.core.Animation) =>
  allIn(animation).filter((each): each is gsap.core.Tween => {
    const { _initted: made, _op: killed } = each as TweenState;
    return (
      each instanceof gsap.core.Tween &&
      made !== undefined &&
      killed !== undefined &&
      !made &&
      !each.vars.immediateRender
    );
  });

/**
 * Has the tweens of `undrawn` (see undrawnIn()) that left nothing on the page
 * draw nothing, until the function it returns is called. Not one with a step
 * GSAP drew or recorded as it was made, or whose first draw stopped after its
 * `startAt`: that has something to put back. Nor one that stands past its
 * start: a hook invalidated it after it was drawn, which leaves its time, and
 * the revert puts that back.
 */
const holdBack = (undrawn: gsap.core.Tween[]) => {
  const all = new Set<gsap.core.Animation>(undrawn);
  const held = undrawn.filter((tween) =>
    allIn(tween).every(
      (each) =>
        !each.totalTime() &&
        (each instanceof gsap.core.Timeline ||
          (all.has(each) && !(each as TweenState)._startAt))
    )
  );
  for (const tween of held) tween.render = () => tween;
  return () => {
    for (const tween of held) Reflect.deleteProperty(tween, 'render');
  };
};

/**
 * `tween` as before its first draw, so that it records its start anew at the
 * next. invalidate() would also reach the steps and staggered tweens inside
 * it, one with `immediateRender` too, so without its timeline: undrawnIn()
 * has them on their own. And it forgets what the graphic killed of the
 * tween, which would then move again: put back.
 */
const forgetStart = (tween: gsap.core.Tween) => {
  const state = tween as unknown as TweenState & { timeline?: unknown };
  const { timeline, _op } = state;
  state.timeline = undefined;
  tween.invalidate();
  Object.assign(state, { timeline, _op });
};

/**
 * Takes out of `animation` what a throwing `startAt` (or the first values of
 * a fromTo()) left in it. GSAP draws those with a tween of its own, which it
 * puts in the timeline and takes out once it is drawn: left there, it would
 * draw them again at the timeline's end. The graphic's own can have the same
 * `data`, but not also a `startAt` of null, which GSAP gives only these.
 */
const removeStarts = (animation: gsap.core.Animation) => {
  for (const each of allIn(animation)) {
    const { data, vars } = each as gsap.core.Tween;
    if (data === 'isStart' && vars.startAt === null) {
      each.parent?.remove(each);
    }
  }
};

// With overwrites off throughout: a revert first-renders the tweens a
// seek never reached, and the restore below renders too. A step that throws
// (a setter of the graphic's) doesn't stop the ones after it: a timeline a
// hook played again would run on the clock between frames. The first error
// is thrown at the end.
const revert = (part: Timeline, kills: Kills) =>
  withoutOverwrites(() => {
    let failed: { error: unknown } | undefined;
    const attempt = (step: () => void) => {
      try {
        guarded(step);
      } catch (error) {
        failed ??= { error };
      }
    };
    // Wakes GSAP's ticker, see drawAtOnce(): on its own, so that a listener
    // of the host's that throws then skips none of the steps below.
    attempt(() => {});
    const known = parts.get(part);
    // Its own calls below must not put a parked part back.
    if (known) known.parked = false;
    // revert() calls kill() itself, through the wrapper: marked after it.
    // A timeline whose time a tween moves (a speed ramp) is put back to its
    // start by that, not reverted: its from() tweens would stay drawn at
    // their start, and the next pass's take, built from there, end there.
    // So each is reverted too, after the part that moves it, without
    // being killed: a kept timeline a later hook returns must not read as
    // killed, nor a nested one leave its parent. One on the root is taken
    // off it (a hook that made it is done with it; a hook that keeps it
    // puts it back by playing it), and marked, so it does not read as
    // killed either.
    // movedBy() puts back the tweens a hook killed in it first, so they are
    // reverted with it (see KilledTween).
    let moved: gsap.core.Animation[] = [];
    attempt(() => (moved = movedBy(part, kills)));
    // The tweens no draw has reached. GSAP's revert draws them too, and they
    // record their start from the page as it is then: a kept timeline would
    // run from there in every later pass. And a setter that throws there would
    // leave their first values on the page. So they are held back, and what
    // the others of them record is forgotten again below. After a throw
    // those are the ones after it. Without one they are what the pass drew
    // nothing of: a yoyo timeline ends where it starts, and one that came
    // reversed is drawn at its start, but a frame or a later hook can play
    // both. Those a draw initialised keep what they recorded.
    const drawn = [part, ...moved];
    const undrawn = drawn.flatMap(undrawnIn);
    const letGo = holdBack(undrawn);
    revertEach(part, attempt);
    // Its own kill, not the graphic's.
    killedTimelines.delete(part);
    // Paused, whatever a hook did: one played again after it ended has
    // left the root, and the restore below would put it back, running on
    // the clock between frames.
    part.pause();
    // Off the root as GSAP's kill leaves it, which a revert() that threw
    // didn't get to.
    part.parent?.remove(part);
    for (const inner of moved) {
      revertEach(inner, attempt, {
        suppressEvents: true,
        isStart: true,
        kill: false,
      });
      // As a part that came at 0 is put: a later hook may return it.
      if (inner.paused() && !inner.totalTime()) {
        attempt(() => asJustMade(inner));
      }
      if (inner.parent === gsap.globalTimeline) {
        gsap.globalTimeline.remove(inner);
        released.add(inner);
        watchKill(inner);
      }
    }
    // Back the way it first came: a hook that reversed a kept timeline or
    // changed its speed or delay (a takeout) must not leave it so for the
    // next pass's take, and it is put as a timeline just made stands, so a
    // hook's play(0) or seek(0) moves it. One that came part way or at its
    // end is parked (see Part.parked), and put back there when the graphic
    // next moves it or a hook returns it: a render here, after the revert,
    // would show in earlier frames.
    const { time, reversed } = known?.first ?? { time: 0, reversed: false };
    attempt(() => {
      if (known) part.timeScale(known.first.speed).delay(known.first.delay);
      part.reversed(reversed);
      asJustMade(part);
    });
    letGo();
    undrawn.forEach(forgetStart);
    drawn.forEach(removeStarts);
    if (known) {
      Object.assign(known, { reverted: true, killed: false, parked: !!time });
    }
    // A kill of it in the pass is undone: it is as revert() leaves it.
    kills.timelines.delete(part);
    // An empty timeline played for a killed one: the killed one is
    // reverted too, or what the hook drew of it before the kill (a tween
    // moved part way, a from() or set() rendered) would show in earlier
    // frames and in the next pass, which builds from it.
    const killed = standIns.get(part);
    if (killed) {
      standIns.delete(part);
      attempt(() => revert(killed, kills));
    }
    if (failed) throw failed.error;
  });

/** How a hook first returned `part`, see Part.first. */
const firstOf = (part: Timeline): Part['first'] => ({
  time: part.totalTime(),
  reversed: part.reversed(),
  speed: Math.abs(part.timeScale()),
  delay: part.delay(),
});

/**
 * @internal The handover of a timeline a hook returned, not killed, as
 * real time plays it: `known` is what the replay knew of it before (none
 * the first time). Returns what it knows of it now, and leaves it paused.
 * Not in the package's entry; exported for tests.
 */
export const handOver = (part: Timeline, known: Part | undefined): Part => {
  // A kept timeline returned as it is, still parked where the revert left
  // it: back where a hook first returned it, now, at its segment's start
  // (a render in revert() would show it in earlier frames). Not one the
  // graphic moved since, which watchMoves() put back first. At its end,
  // real time ends it at once and draws nothing (GSAP skips a seek to
  // where it is): it stays parked, and a later return or move finds it so.
  if (known?.parked) {
    if (!part.reversed() && known.first.time >= part.totalDuration()) {
      const end = part.totalDuration();
      return { ...known, from: end, wait: 0, reverted: false, killed: false };
    }
    unpark(part, known);
  }
  // How it was handed over, read anew each time: a kept timeline may
  // come back the other way round, already on its way, or restarted.
  // A paused one is played first, as timelineHandle() does in real
  // time, so GSAP itself says where it resumes (its delay, at its own
  // speed, unless it was sought). The wait is then its start on its
  // parent's clock still ahead (none after restart(), its delay after
  // play(), more if the graphic moved its start). One of no length is
  // left paused, waiting its delay: resumed, GSAP would render it at
  // once, its callbacks running, in a planning pass. Returned again in
  // the same pass, it has ended (placed past its end, or finished by
  // the action after it), and ends at once, as it left its parent in
  // real time.
  if (part.paused() && part.totalDuration()) part.paused(false);
  const ended = known !== undefined && !known.reverted;
  const wait = part.paused()
    ? ended
      ? 0
      : Math.max(0, part.delay()) / (Math.abs(part.timeScale()) || 1)
    : part.parent
      ? Math.max(0, part.startTime() - part.parent.time())
      : 0;
  // Where it stands; one running forwards may be further along its own
  // clock than it has drawn (a negative delay starts it that far in),
  // up to its end.
  const from = Math.min(
    part.totalDuration(),
    Math.max(
      0,
      part.totalTime(),
      !part.paused() && part.parent && !part.reversed()
        ? (part.parent.time() - part.startTime()) * Math.abs(part.timeScale())
        : 0
    )
  );
  const now: Part = {
    from,
    wait,
    first: known?.first ?? firstOf(part),
    reverted: false,
    killed: false,
    parked: false,
  };
  part.pause();
  return now;
};

/**
 * How a part plays, as in real time: from where it stood when it was
 * built, back to 0 when reversed, else on to its end; after the wait it
 * had then, only when it starts from 0 forwards (one already on its way,
 * kept or returned completed, goes on at once).
 */
const playOf = (part: Timeline) => {
  const { from, wait } = parts.get(part) ?? {
    from: 0,
    wait: Math.max(0, part.delay()),
  };
  const reversed = part.reversed();
  return {
    from,
    to: reversed ? 0 : part.totalDuration(),
    delay: reversed || from > 0 ? 0 : wait,
    speed: Math.abs(part.timeScale()),
  };
};

/** A part's length in seconds, from where it starts. */
const lengthOf = (part: Timeline) => {
  const { from, to, delay, speed } = playOf(part);
  return delay + Math.abs(to - from) / speed;
};

/** Parked at its end: real time draws nothing of it, see Part.parked. */
const parkedOf = (part: Timeline) => parts.get(part)?.parked ?? false;

/**
 * To where it ends, callbacks muted, and off GSAP's root: real time takes
 * a timeline that ended (or that a newer action finished) off the root
 * (autoRemoveChildren), where `gsap.killTweensOf()` no longer finds it.
 */
const toEnd = (part: Timeline) => {
  if (!parkedOf(part)) part.totalTime(playOf(part).to, true);
  if (part.parent === gsap.globalTimeline) gsap.globalTimeline.remove(part);
};

/**
 * Undone, what a replay's passes and frames killed in the parts no revert()
 * reached (see Kills): the tweens put back, and each timeline killed whole
 * as the replay knew it before.
 */
const revertUnbuilt = (kills: Kills) => {
  for (const part of [...kills.tweens.keys()]) unkillTweens(part, kills);
  for (const [timeline, before] of kills.timelines) {
    const known = parts.get(timeline as Timeline);
    if (known && before.flags) Object.assign(known, before.flags);
    if (before.released) released.add(timeline);
    else released.delete(timeline);
    if (before.killed) killedTimelines.add(timeline);
    else killedTimelines.delete(timeline);
  }
  kills.timelines.clear();
};

/** How the replay makes and draws a part, the same for every replay. */
const drawing: Pick<
  ReplayParts<Timeline, Timeline>,
  'build' | 'length' | 'place' | 'toEnd'
> = {
  /** The timeline as real time plays it, paused at its start. */
  build(part) {
    // Killed: done at once, as timelineHandle() has it in real time. An
    // animation of no length, played (unlike none at all). A part, by a
    // kill() of the graphic's since it was last built, and still off its
    // parent (played again, GSAP puts it back); a timeline not yet built,
    // by having no parent. Not one revert() took off the root, which a
    // later hook may return. Reverted with the empty one (see standIns).
    const known = parts.get(part);
    if ((known?.killed ?? true) && !part.parent && !released.has(part)) {
      const standIn = gsap.timeline({ paused: true });
      if (killedTimelines.has(part)) standIns.set(standIn, part);
      return standIn;
    }
    // Returned by a hook, it is the graphic's again: back on the root once
    // played (or ended at once), and a part from now on, whose kill() and
    // moves the replay hears of.
    released.delete(part);
    killedTimelines.delete(part);
    if (!known) watchKill(part);
    watchMoves(part);
    parts.set(part, handOver(part, known));
    return part;
  },
  length: (part) => lengthOf(part) * 1000,
  place(part, elapsed) {
    if (parkedOf(part)) return;
    const { from, to, delay, speed } = playOf(part);
    // Still waiting: real time draws nothing of it yet (for one of no
    // length, from is its end).
    if (elapsed / 1000 < delay) return;
    const time = from + Math.sign(to - from) * (elapsed / 1000 - delay) * speed;
    // Between where it starts and where it ends.
    const clamped = Math.min(
      Math.max(time, Math.min(from, to)),
      Math.max(from, to)
    );
    part.totalTime(clamped, true);
  },
  toEnd,
};

/**
 * What a replay makes of the timelines hooks return, and how it draws
 * them, with the kills of its passes and frames its own (see Kills).
 */
const timelinePartsOf = (): ReplayParts<Timeline, Timeline> => {
  const kills: Kills = { tweens: new Map(), timelines: new Map() };
  /**
   * What the pass or the frame that runs started with. Nothing of GSAP's is
   * on the stack when the replay calls a hook, so any other state then was
   * left there by an error the graphic caught.
   */
  let base: PageState | undefined;
  /**
   * One call into the graphic, with that state before and after it: a hook
   * that catches an error of GSAP's then leaves the same frame, whether the
   * next hook runs in this pass or in a later one. Before it too, for a setter
   * that caught one while place() or toEnd() drew it: a call or the end of the
   * pass comes after those. Outside a pass (the rest state at load), what it
   * finds is put back.
   */
  const whole = <T>(run: () => T): T => {
    const state = base ?? pageState();
    putBackTo(state);
    try {
      return run();
    } finally {
      putBackTo(state);
    }
  };
  return {
    ...drawing,
    hook: whole,
    // After it the replay leaves the timeline and resets: a setter that caught
    // while it drew must not reach the reset, nor a getter of the graphic's
    // reset that core reads before userHook().
    toEnd: (part) => whole(() => drawing.toEnd(part)),
    // Handing a timeline over resumes it, which draws one with a negative
    // delay part way: a setter may throw there. The replay hasn't got the
    // part then, so it is undone here, or it would run on GSAP's clock. An
    // error of the undoing goes before the one that led to it.
    build(part) {
      // Those of a draw in the hook, which throws before this is a part.
      removeStarts(part);
      try {
        return guarded(() => drawing.build(part));
      } catch (error) {
        // Known from now on, so a kept one a later hook returns is put back
        // where it first came (GSAP moves a timeline before what is in it).
        if (!parts.has(part)) {
          parts.set(part, {
            from: 0,
            wait: 0,
            first: firstOf(part),
            reverted: false,
            killed: false,
            parked: false,
          });
        }
        revert(part, kills);
        throw error;
      }
    },
    revert: (part) => revert(part, kills),
    revertUnbuilt: () => guarded(() => revertUnbuilt(kills)),
    // Every render, reset and hook of a pass or a frame with overwrites
    // off, what they kill undone with the pass (see Kills), and guarded(). The
    // replay calls build(), place() and toEnd() in here only, and a throw of
    // the last two ends it.
    around: (run) =>
      withoutOverwrites(() => {
        const wasHooking = hooking;
        hooking = kills;
        try {
          return guardedAfresh(() => {
            const wasBase = base;
            base = pageState();
            try {
              return run();
            } finally {
              base = wasBase;
            }
          });
        } finally {
          hooking = wasHooking;
        }
      }),
  };
};

/**
 * @internal The parts of one replay, see timelinePartsOf(); not in the
 * package's entry, exported for tests. Each GSAP graphic's replay has its
 * own.
 */
export const timelineParts = timelinePartsOf();

/** The options of a GSAP graphic. */
export type GsapOptions<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
> = SetupOptions<D, Timeline, GsapHooks<D, P>, H>;

/**
 * The controller of a GSAP graphic, for an element written by hand: hooks
 * return timelines, `rest()` declares the rest state, and non-real-time
 * frames come from the same hooks.
 */
export function createGsapGraphic<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(
  host: HTMLElement,
  descriptor: D,
  options: GsapOptions<D, P, H>
): GraphicController<D, Timeline> {
  return new GraphicController(host, descriptor, {
    ...options,
    animator: gsapAnimator<D>,
  });
}

/**
 * A GSAP setup on its own, typed for `descriptor`, to share between an
 * element and a hand-written class, or to test.
 */
export function gsapSetup<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(_descriptor: D, setup: GsapOptions<D, P, H>['setup']): typeof setup {
  return setup;
}

/**
 * The element of a GSAP graphic:
 *
 *   export default gsapElement(descriptor, {
 *     styles,
 *     url: import.meta.url,
 *     setup(graphic) { ...; return { rest, take, takeout }; },
 *   });
 */
export function gsapElement<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(descriptor: D, options: GsapOptions<D, P, H>): OgrafElementConstructor<D> {
  return elementOf(descriptor, (host) =>
    createGsapGraphic(host, descriptor, options)
  );
}
