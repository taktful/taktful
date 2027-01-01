import type { DataOf, GraphicDescriptor } from '@taktful/schema';
import {
  createProgram,
  drawTarget,
  duration,
  type Animation,
  type Mark,
  type Placed,
  type Program,
  type ResetHandle,
} from '@taktful/tempo';
import type { RenderCharacteristics } from 'ograf';
import {
  type AnimatorHost,
  type DataChange,
  type Plan,
  type PlannedSegment,
  type Segment,
  assertNotPromise,
  handlerOf,
  UnsupportedError,
  type InPlaceUpdate,
} from '@taktful/core';
import {
  isErrorOf,
  thrownMessage,
  trialWatches,
  whileOnAirOf,
  type Planner,
  type FrameState,
  type Refused,
  type TrialWatch,
} from '@taktful/core/animator';
import { statesFrom } from '@taktful/core/plan';
import {
  checkpointsOff,
  FlagError,
  isTempoError,
  probeOf,
  refusal,
} from './common.ts';
import type { PlannedSoFar, TempoHooks } from './tempo.ts';

// Non-real time for tempo graphics: the export walk, its canvas checks and
// its test modes. Only a non-real-time load imports this module, with a
// dynamic import in tempoAnimator's beforeSetup()
// (docs/pages/tempo-graphics.html, "What loads when"); every import of it from
// another module is `import type`.

/**
 * `note` (noteHooks) in the `finally` after code that may have failed
 * (`failed`). After a failure, a bad checkpoints flag it finds is dropped,
 * so the failure's own error is reported, as a render's is live; any other
 * error it throws is thrown, as before.
 */
const noteAfter = (failed: boolean, note: () => void): void => {
  if (!failed) return note();
  try {
    note();
  } catch (error) {
    if (!isErrorOf(error, FlagError)) throw error;
  }
};

/**
 * Test only: `renderCharacteristics.v_tempoCheckpoints` (a vendor key).
 * `'check'` builds every export frame from the load, checks at every
 * candidate it passes that the render runs with nothing placed since the
 * last reset, and watches the stage; `'watch'` keeps the normal builds and
 * watches the stage (docs/pages/tempo-graphics.html, "Finding a break").
 */
const checkpointModeOf = (
  characteristics: RenderCharacteristics
): 'check' | 'watch' | undefined => {
  const mode = (characteristics as { v_tempoCheckpoints?: unknown } | undefined)
    ?.v_tempoCheckpoints;
  return mode === 'check' || mode === 'watch' ? mode : undefined;
};

/**
 * Whether a seek checks kept loops (item 150): in the test mode, or with
 * `renderCharacteristics.v_tempoKeptLoops: 'check'`, a vendor key for
 * tests only. taktful/testing's `mount()` sets it on every non-real-time
 * mount, so the check stays on with `tempo: { stageWatch: false }`, which
 * leaves the test mode out.
 */
const keptLoopCheckOf = (characteristics: RenderCharacteristics): boolean =>
  checkpointModeOf(characteristics) !== undefined ||
  (characteristics as { v_tempoKeptLoops?: unknown } | undefined)
    ?.v_tempoKeptLoops === 'check';

/**
 * Test only: `renderCharacteristics.v_tempoStageWatch` (a vendor key).
 * `'hooks'` keeps the stage watch to the hooks' calls: a write between
 * calls into the graphic is dropped at the next seek, not checked, as a
 * test may write the stage between seeks (taktful/testing's `mount()`
 * asks for it with the `'watch'` it sets itself, issue 1). It is not
 * `mount()`'s `tempo.stageWatch` option, which turns the watch off.
 */
const stageWatchModeOf = (
  characteristics: RenderCharacteristics
): 'hooks' | undefined =>
  (characteristics as { v_tempoStageWatch?: unknown } | undefined)
    ?.v_tempoStageWatch === 'hooks'
    ? 'hooks'
    : undefined;

/**
 * Test only: `renderCharacteristics.v_tempoPlanning` (a vendor key).
 * `'whole'` plans the whole schedule at the first seek, as before planning
 * in stretches: the reference the tests compare stretches with (§7).
 */
const planningModeOf = (
  characteristics: RenderCharacteristics
): 'whole' | undefined =>
  (characteristics as { v_tempoPlanning?: unknown } | undefined)
    ?.v_tempoPlanning === 'whole'
    ? 'whole'
    : undefined;

/** Abort the seek even inside a tentative walk, an action or a rewind. */
class SeekError extends Error {}

/** Stop before the graphic can act on an incomplete picture (item 367). */
class UndrawnError extends SeekError {
  readonly draw: Error;
  constructor(draw: Error) {
    super(draw.message);
    this.draw = draw;
  }
}

/**
 * What the stage watch throws: an Error, not an UnsupportedError (the
 * planner would take that for a refusal), and never a drop.
 */
class StageWatchError extends SeekError {
  override name = 'StageWatchError';
}

/**
 * What the test mode throws for the adapter's own bug (§7): it fails the
 * seek as the watch's error does, never a drop, a fallback or a round.
 */
class AdapterBugError extends StageWatchError {
  override name = 'AdapterBugError';
}

/**
 * What a build throws when a hook answers otherwise than when export planned
 * (item 401): the plan's times and loops are for the other answer. A seek
 * error, so never a drop: no other start is tried.
 */
class PlanMismatchError extends SeekError {
  override name = 'PlanMismatchError';
}

/**
 * What a seek in the test mode throws after its draw when a loop an update
 * kept is animating, at the time sought, elements of which none is in the
 * page (item 150). Not the stage watch's: it fails that seek only, and is
 * never thrown in a build or the planning walk.
 */
class KeptLoopError extends Error {
  override name = 'KeptLoopError';
}

/**
 * What 'check' throws when a watched hook other than setup() or render()
 * adds a rest() or reset() key, or checkpoints: false: an Error, as the
 * stage watch's, and the walk's own (Animator.ownsError), so the plan's
 * early ask of update() doesn't pass it over as the hook's.
 */
class KeyedHookError extends Error {
  override name = 'KeyedHookError';
}

/**
 * What placeNow() throws for an animation that binds a media target (item
 * 370): an Error, not an UnsupportedError, which would leave the step out as
 * refused. A class of its own, so that a takeout fails its step for it and is
 * not cut, as for an ordinary error (cutsTakeout).
 */
class MediaTargetError extends Error {}

/** A node as a short selector, for the watch's messages. */
const nodeName = (node: Node): string => {
  if (!(node instanceof Element)) return node.nodeName.toLowerCase();
  const cls = node.getAttribute('class')?.trim().split(/\s+/).join('.');
  return `${node.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
};

const describeRecords = (records: MutationRecord[]): string => {
  const seen = new Set(
    records.map((r) =>
      r.type === 'attributes'
        ? `${r.attributeName} on ${nodeName(r.target)}`
        : r.type === 'childList'
          ? `children of ${nodeName(r.target)}`
          : `text in ${nodeName(r.target.parentNode ?? r.target)}`
    )
  );
  const list = [...seen];
  return list.length > 4
    ? `${list.slice(0, 4).join(', ')} and ${list.length - 4} more`
    : list.join(', ');
};

/**
 * A promise a watched call returned, which the watch's error replaces: its
 * later rejection is handled here, so it is not left unhandled (the
 * caller sees the watch's error).
 */
const quiet = (result: unknown): void => {
  if (result instanceof Promise) result.catch(() => {});
};

/**
 * The stage watch (docs/pages/tempo-graphics.html, "Finding a break"): a
 * MutationObserver on the stage. `call` takes the records right before a hook's
 * call and right after it, in a `finally`, and throws when the hook changed the
 * stage, even when it put the change back; the records before a call nested in
 * another are the outer one's. The records before an outermost call are checked
 * when `between()` says so (the full watch, outside a seek) and dropped
 * otherwise (inside a seek: tempo's own writes and the renders; with the watch
 * kept to the hooks: a test's writes). `drain` drops what is recorded (an end
 * of planning or of a seek); `check` throws on what arrived since, the stage
 * element's own `style` (fit()) left out.
 *
 * A `trialStyles()` call inside a watched call is a trial (the watch is in
 * core's registry of trial watches while it observes): at its entry the
 * records so far are the hook's as usual; while it runs, a record taken of
 * a `style` attribute on an element it named is dropped, and at its exit
 * each named element's `style` must be what it was at the entry. Every
 * other record in the trial stays the hook's write.
 */
function stageWatch(stage: HTMLElement, id: string, between: () => boolean) {
  let kept: MutationRecord[] = [];
  // Records delivered to the callback before the next takeRecords().
  const observer = new MutationObserver((records) => {
    kept.push(...records);
  });
  observer.observe(stage, {
    subtree: true,
    attributes: true,
    childList: true,
    characterData: true,
  });
  /** The elements of each trial running now, outermost first. */
  const trials: (readonly Element[])[] = [];
  /** A trial's own record: `style` on an element a running trial named. */
  const ofTrial = (r: MutationRecord): boolean =>
    r.type === 'attributes' &&
    r.attributeName === 'style' &&
    trials.some((named) => named.includes(r.target as Element));
  const take = () => {
    let records = kept.concat(observer.takeRecords());
    kept = [];
    if (trials.length > 0) records = records.filter((r) => !ofTrial(r));
    return records;
  };
  /** Throws on records that came between calls into the graphic. */
  const checkBetween = (taken: MutationRecord[]): void => {
    const records = taken.filter(
      (r) =>
        !(
          r.target === stage &&
          r.type === 'attributes' &&
          r.attributeName === 'style'
        )
    );
    if (records.length > 0) {
      throw new StageWatchError(
        `tempo: the stage of "${id}" changed between calls into the graphic (${describeRecords(records)}): ` +
          'a write deferred by a hook, render() or prepare() (a microtask, a timer, an event), ' +
          'or a write from outside the graphic, such as a test that writes the stage between seeks. ' +
          'Write the page in render(), synchronously. See https://taktful.github.io/taktful/#/tempo-graphics/stage-watch.'
      );
    }
  };
  /**
   * The records of each watched call running now, outermost first: a call
   * nested in another (a take() that asks `graphic.planned()`, which calls
   * hold()) hands what the outer one wrote before it back to that one.
   */
  const running: MutationRecord[][] = [];
  const trialWatch: TrialWatch = {
    enter(elements) {
      // Outside a watched call (render(), a write between calls), nothing.
      const call = running.at(-1);
      // Only the elements this watch observes: another graphic's are its.
      const named = elements.filter((el) => stage.contains(el));
      if (!call || named.length === 0) return undefined;
      // A write before the trial is the hook's, as usual.
      call.push(...take());
      const saved = named.map((el) => el.getAttribute('style'));
      trials.push(named);
      return () => {
        // The trial's own records dropped, every other one the hook's.
        call.push(...take());
        trials.splice(trials.lastIndexOf(named), 1);
        const changed = named.filter(
          (el, i) => el.getAttribute('style') !== saved[i]
        );
        if (changed.length > 0) {
          throw new StageWatchError(
            `tempo: trialStyles() in a hook of "${id}" left the style attribute of ${changed
              .map(nodeName)
              .join(', ')} other than it was before the trial ` +
              '(a write after the put-back, such as an attributeChangedCallback). See https://taktful.github.io/taktful/#/tempo-graphics/trial.'
          );
        }
      };
    },
  };
  // In the window's registry until disconnect(), which takes it out: a
  // host removed without an unload or a teardown keeps it, and its stage.
  trialWatches().add(trialWatch);
  return {
    /**
     * `run` watched under `name`. `animates`: the hook returns an animation
     * (take(), an update's halves, an action), not a plan (prepare(),
     * stepCount(), hold(), update()), which the error's advice follows.
     */
    call<R>(name: string, run: () => R, animates: boolean): R {
      const before = take();
      if (running.length > 0) running.at(-1)!.push(...before);
      else if (between()) checkBetween(before);
      const mine: MutationRecord[] = [];
      running.push(mine);
      let result: R | undefined;
      try {
        result = run();
        return result;
      } finally {
        running.pop();
        const records = mine.concat(take());
        if (records.length > 0) {
          quiet(result);
          // Replaces what the hook threw or returned (§7).
          throw new StageWatchError(
            `tempo: ${name} of "${id}" changed the stage (${describeRecords(records)}). ` +
              (animates
                ? 'Hooks write the page only through the animations they return: write it in render(), and measure there too'
                : 'It is called to plan and writes nothing: write the page in render()') +
              ' (a write put back in the same call counts). To measure under a style the page does not have, ' +
              'call trialStyles(element, styles, read), which writes the styles and puts them back. See https://taktful.github.io/taktful/#/tempo-graphics/contract.'
          );
        }
      }
    },
    drain(): void {
      take();
    },
    check(): void {
      checkBetween(take());
    },
    disconnect(): void {
      observer.disconnect();
      trialWatches().delete(trialWatch);
      kept = [];
    },
  };
}

/** The key under which a canvas gives its outstanding failure (§5.3.1). */
const DRAW_FAILURE = Symbol.for('tempo.drawFailure');
/** The key under which a canvas gives its last draw's verdict (§5.3.1). */
const DRAW_VERDICT = Symbol.for('tempo.drawVerdict');

/**
 * What hookOf answers for a takeout whose animation can't start. A symbol of
 * its own: a hook may return anything, also the planner's `'cut'`.
 */
const FAILED_START = Symbol('failed start');

/** Where the seek check lists: the graphic's shadow root, or the stage. */
function scopeOf(stage: Node): ParentNode {
  const root = stage.getRootNode();
  return (
    typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot
      ? root
      : stage
  ) as ParentNode;
}

/**
 * The canvases and media elements of the graphic's shadow root: the ones
 * `frame()` reads (a media target's verdicts are on its element). In an
 * export the media here is a `<video>` or `<audio>` with no target or a
 * disposed one, which has no verdict to wait for, or that of a live target
 * made on the stage after the load. Once such a clip has data the seek waits
 * for its first frame, and it fails if the clip or its seek does: also a seek
 * to a time before the step that made the target, once planning has reached
 * that step.
 */
function canvasesOf(stage: Node): Element[] {
  return [...scopeOf(stage).querySelectorAll('canvas, video, audio')];
}

/**
 * An element's local name, by the platform's own getter: a `localName` the
 * page defines on the element doesn't shadow it. An object that is no element
 * of the platform's (createMedia() takes one) is read as it is; undefined
 * when that throws.
 */
function localNameOf(el: Element): string | undefined {
  try {
    const name: unknown = Reflect.get(Element.prototype, 'localName', el);
    if (typeof name === 'string') return name;
  } catch {
    // Not an element of the platform's.
  }
  try {
    const name: unknown = el.localName;
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}

/** `a canvas`, or `a <video>`, for a message. */
function nameOf(el: Element | undefined): string {
  const name = el && localNameOf(el);
  return !name || name === 'canvas' ? 'a canvas' : `a <${name}>`;
}

/** The seek check's error for a failure: its message holds the failure's. */
function canvasError(id: string, failure: unknown, el?: Element): Error {
  return new Error(
    `tempo: ${nameOf(el)} of "${id}" does not show its current frame: ${thrownMessage(failure)}`,
    { cause: failure }
  );
}

/** The brand every media target carries (`true`), across copies of tempo. */
const MEDIA = Symbol.for('tempo.media');

/** A live media target's element, with its name as it was recognised. */
interface FoundMedia {
  readonly el: Element;
  /** Undefined when it can't be read. */
  readonly name: string | undefined;
}

/**
 * A live media target's element, for which an export refuses it: a target
 * with the media target's brand, live while its `element` carries the
 * target's own verdict key. `null` for a media target disposed (its
 * element's key is no longer its own: it never draws again), which a step
 * can bind, undefined for any other object, whatever its shape. The element
 * may be another document's (a same-origin iframe's `<video>`, which
 * createMedia() takes), so it is told by its key, not by this window's
 * `Element`; a disposed one by its name. Never throws, and so asks no `instanceof`
 * first, which a proxy's `getPrototypeOf` can make throw: a node has no
 * brand.
 */
function mediaOf(t: object): FoundMedia | null | undefined {
  const target = t as Record<symbol, unknown> & { element?: unknown };
  let el: Element;
  let live: boolean;
  try {
    if (target[MEDIA] !== true) return undefined;
    const key = target[DRAW_VERDICT];
    const element = target.element;
    if (
      typeof key !== 'function' ||
      typeof element !== 'object' ||
      element === null
    ) {
      return undefined;
    }
    el = element as Element;
    live = (element as Record<symbol, unknown>)[DRAW_VERDICT] === key;
  } catch {
    // Not one of createMedia()'s, whose getters read here don't throw. Live
    // never reads them, and plays the animation.
    return undefined;
  }
  const name = localNameOf(el);
  // A live key decides, whatever the name reads: createMedia() goes by the
  // element's own `localName`, which a custom element can set to 'video'.
  if (live) return { el, name };
  return name === 'video' || name === 'audio' ? null : undefined;
}

/** The error for a media target in an export; `where` names the target. */
const mediaMessage = (where: string): string =>
  `tempo: ${where}, and an export plays no video or audio: set supportsNonRealTime: false in the manifest, or make no media target when graphic.renderType is 'non-realtime', and show a still image there (see https://taktful.github.io/taktful/#/loading/video-export)`;

/** The first live media target's element among `targets`. Never throws. */
function mediaIn(targets: readonly object[]): FoundMedia | undefined {
  for (const t of targets) {
    const media = mediaOf(t);
    if (media) return media;
  }
  return undefined;
}

/**
 * `<video#clip>`, for a message. Never throws, so that it doesn't replace the
 * error named here: the id may be a getter of the page's, and is left out when
 * it throws.
 */
function tagOf(el: Element, name = localNameOf(el)): string {
  let id = '';
  try {
    const own = el.id;
    if (own) id = `#${own}`;
  } catch {
    // The bare tag.
  }
  return `<${name ?? 'video or audio'}${id}>`;
}

/**
 * A load refused for a media target the stage holds after the load's
 * render: a video or audio element with the verdict key, which on those two
 * is reserved for media targets. The scan is flat: an element in a shadow
 * root of its own, or off the stage, is found when an animation binds its
 * target instead. A graphic with a seek() of its own is refused here too.
 */
function refuseMediaOnStage(stage: Node, id: string): void {
  for (const el of scopeOf(stage).querySelectorAll('video, audio')) {
    const key = (el as unknown as Record<symbol, unknown>)[DRAW_VERDICT];
    if (typeof key !== 'function') continue;
    throw new UnsupportedError(
      mediaMessage(`"${id}" has a media target on ${tagOf(el)}`)
    );
  }
}

/** The brand every shader carries, across copies of tempo: `true` while live. */
const SHADER = Symbol.for('tempo.shader');

/**
 * A shader's canvas, which the checkpoints judge it by (§7, "Memory"): a
 * target with the shader's brand, `true` while it is live, `false` once
 * disposed. `null` for a shader disposed (it never draws again), undefined
 * for any other object, whatever its shape.
 */
function shaderCanvasOf(t: object): Element | null | undefined {
  const brand = (t as Record<symbol, unknown>)[SHADER];
  if (brand === false) return null;
  if (brand !== true) return undefined;
  const canvas = (t as { canvas?: unknown }).canvas;
  return typeof Element !== 'undefined' && canvas instanceof Element
    ? canvas
    : undefined;
}

/**
 * The element a target that is not a node is judged by: a shader's canvas.
 * `null` for a disposed shader or media target, undefined for any other
 * object. The program keeps no live media target: placeNow() refuses it.
 */
function elementOf(t: object): Element | null | undefined {
  return mediaOf(t) === undefined ? shaderCanvasOf(t) : null;
}

/**
 * Whether a target a kept loop animates is not shown (item 150, item 224,
 * item 223): an element out of the page, a disposed media target, or a
 * shader disposed or whose canvas is out of the page. Any other target is
 * taken as shown.
 */
function notShown(t: object): boolean {
  if (t instanceof Element) return !t.isConnected;
  if (t instanceof Node) return false;
  const el = elementOf(t);
  return el === null || (el !== undefined && !el.isConnected);
}

/** A kept loop's target, named in its error. */
function keptName(t: object): string {
  if (t instanceof Node) return nodeName(t);
  const canvas = shaderCanvasOf(t);
  if (canvas !== undefined) {
    const c = (t as { canvas?: unknown }).canvas;
    const of =
      typeof Element !== 'undefined' && c instanceof Element
        ? ` of ${nodeName(c)}`
        : '';
    return canvas === null ? `the shader${of} (disposed)` : `the shader${of}`;
  }
  const el = (t as { element?: unknown }).element;
  const of =
    typeof Element !== 'undefined' && el instanceof Element
      ? ` of ${nodeName(el)}`
      : '';
  return `the media target${of} (disposed)`;
}

/** The outstanding failure a canvas's getter gives, read once. */
function failureOf(canvas: Element): unknown {
  return (canvas as unknown as Record<symbol, unknown>)[DRAW_FAILURE];
}

/**
 * The verdict of a keyed canvas's last draw (§5.3.1), or undefined for a
 * canvas that is not keyed. The method is read once, into a local called
 * on the canvas, so a getter under the key runs once.
 */
function verdictOf(canvas: Element): { p: unknown } | undefined {
  const method = (canvas as unknown as Record<symbol, unknown>)[DRAW_VERDICT];
  return typeof method === 'function'
    ? { p: Reflect.apply(method, canvas, []) }
    : undefined;
}

/** The keyed canvases and the verdict captured for each, in their order. */
type Verdicts = Map<Element, unknown>;

/** The verdicts of the keyed canvases among `canvases`, captured now. */
function capture(canvases: Element[]): Verdicts {
  const verdicts: Verdicts = new Map();
  for (const canvas of canvases) {
    const v = verdictOf(canvas);
    if (v) verdicts.set(canvas, v.p);
  }
  return verdicts;
}

/** Whether a canvas drew, was disposed, arrived or left between a and b. */
function differs(a: Verdicts, b: Verdicts): boolean {
  if (a.size !== b.size) return true;
  for (const [canvas, p] of b) if (a.get(canvas) !== p) return true;
  return false;
}

/**
 * The seek check's first step (§7), in the seek's turn: each canvas that is
 * not keyed has its getter read once, and the first failure, in the order
 * of the canvases, throws with that read as `cause`; each keyed canvas has
 * its verdict captured instead. Gives the captured verdicts, or undefined
 * when no canvas is keyed.
 */
function checkCanvasesNow(stage: Node, id: string): Verdicts | undefined {
  let keyed: Verdicts | undefined;
  for (const canvas of canvasesOf(stage)) {
    const v = verdictOf(canvas);
    if (v) (keyed ??= new Map()).set(canvas, v.p);
    else {
      const failure = failureOf(canvas);
      if (failure) throw canvasError(id, failure, canvas);
    }
  }
  return keyed;
}

/** At most this many waits on verdicts in one check (§7). */
const WAITS = 3;

/**
 * The seek check's third step (§7), once the seek has ended: awaits the
 * captured verdicts and throws for the first failure; then, in one turn,
 * lists the canvases again and captures each keyed one's verdict. A
 * changed canvas (it drew, was disposed, or is new to the stage; or one
 * left) is waited on again. With none changed, every listed canvas's
 * getter is read once and the first failure throws, then the verdicts are
 * taken once more, so a getter that drew counts as a change. At most three
 * waits; a change after the third throws as a canvas that kept drawing.
 * Gives the verdicts it ended with.
 */
async function settleCanvases(
  stage: Node,
  id: string,
  captured: Verdicts
): Promise<Verdicts> {
  let keyed = captured;
  for (let wait = 1; ; wait++) {
    const list = await Promise.all(keyed.values());
    const at = list.findIndex(Boolean);
    if (at >= 0) throw canvasError(id, list[at], [...keyed.keys()][at]);
    const now = canvasesOf(stage);
    const next = capture(now);
    let changed = differs(keyed, next);
    keyed = next;
    if (!changed) {
      for (const canvas of now) {
        const f = failureOf(canvas);
        if (f) throw canvasError(id, f, canvas);
      }
      const after = capture(canvasesOf(stage));
      changed = differs(keyed, after);
      keyed = after;
      if (!changed) return keyed;
    }
    if (wait === WAITS) {
      throw new Error(
        `tempo: a canvas of "${id}" kept drawing during the seek check`
      );
    }
  }
}

/** Where a forward build starts: before any schedule time. */
const LOAD_TIME = Number.MIN_SAFE_INTEGER;

/**
 * Non-real time (§5.6, §7): a manual program, built forward with the seeks.
 *
 * The plan comes from a planning walk that goes only as far as the seeks
 * need (planning in stretches, §7; core's plan.ts): with tempo,
 * a segment's length is `duration()` of what its hook built, and a bind
 * error is a refusal, so the walk places every segment as it is planned. It
 * stops at the end of the planner's iteration that gives the plan a
 * candidate later than the time sought, and plans on from the build brought
 * to the last planned step's time when a later seek needs more. Then the
 * program is restored, emptied, and built forward from a checkpoint: each
 * event (a segment, a finish where a newer action cut one short, the rest
 * state after a takeout, data changing with no animation) once the seeks
 * reach its time, renders through `program.update(time, …)`.
 *
 * Checkpoints: a render that runs with nothing placed since the last reset
 * (the load; data changed off air after a rest state; a retake's take with
 * new data). The candidates are found from the final steps as they are
 * planned. A seek to T starts over (restore, truncate, the cursor at the
 * candidate) from the latest candidate at or before T when that is not the
 * build's start, when a render after T was performed, or after planning or
 * a seek that threw; any other seek back is one write. Something that throws
 * in a build that started over from a candidate after the load is a drop:
 * the same seek builds from the load, and the plan's candidates are off.
 */
export function nonRealTime<D extends GraphicDescriptor>(
  graphic: AnimatorHost<D, Animation>,
  hooks: () => TempoHooks<D>
) {
  type T = DataOf<D>;
  /**
   * The hooks as setup() returned them, and their reset() (see `rebuild`):
   * this runs at the load's first rest state, before any render, which may
   * set or remove the key by its data, and before wrapHooks(), whose object
   * can't be `this` for a method that reads a private field.
   */
  const setupHooks = hooks();
  const resetAtSetup = setupHooks.reset;
  /** `seq`: the order among steps at one time (see finalize). */
  type Step =
    | {
        kind: 'segment' | 'finish' | 'leave';
        at: number;
        seq: number;
        segment: Planned;
      }
    | { kind: 'data'; at: number; seq: number; change: DataChange<T> };
  type Planned = PlannedSegment<T>;
  /** Where a walk threw or refused, for the fallback's compare (§7). */
  type Where = {
    /** A throw in the walk, a render refusal in `reach`, a throw in #prepareFor. */
    kind: 'throw' | 'reach' | 'check';
    /** The planner's iteration it came in (0 the first). */
    iteration: number;
    /** The time of the event being made then, and the data refused. */
    at: number | undefined;
    key?: string;
    /** The plan's events made by then, `seq` and `finishSeq` left out. */
    events: string[];
  };
  /**
   * One planning walk from the load (a round), with what it found so far:
   * the planner, its final steps, the candidates among them, and the walk's
   * own state between stretches.
   */
  type Walk = {
    planner: Planner<T>;
    /** The final steps, in the order they are built. */
    steps: Step[];
    /** Step positions of the candidates after the load, ascending. */
    candidates: number[];
    /** Of them, the on-air ones (entered by a rewind), and the others. */
    onAir: Set<number>;
    resets: number[];
    /** The step position of each segment in `steps`. */
    stepOf: Map<Segment<T>, number>;
    /**
     * Where passData stands in the planner's data changes (an update's are
     * rendered by its second half): the `seq` of the last change it passed,
     * which decides, and its position, a hint (the planner takes back a
     * refused second half's change, §7).
     */
    changeSeq: number;
    /** The last change passed was an update's own (`inSegment`). */
    changeInSegment: boolean;
    changesDone: number;
    /** Step positions of the resets (a takeout's rest state, a cut, a retake). */
    resetSteps: number[];
    /** Segments whose step is in `steps`; whose finish and rest state are. */
    segments: number;
    tails: number;
    /** Data changes looked at. */
    changes: number;
    /** The candidate tracker: the data shown, something placed since a reset. */
    shownKey: string;
    placedSince: boolean;
    /** The first step that shows each data value, by its JSON. */
    firstShown: Map<string, number>;
    /** From here on no candidate counts: a key's cut-off (§7). */
    cutoff: number;
    /** Keys seen after a render of data the plan does not show yet. */
    unresolved: Map<string, number>;
    /** A takeout whose rest state the walk has not performed. */
    pending: Planned | undefined;
    /** Data not prepared, met in this round. */
    unprepared: FrameState<T>[];
    /** By occurrence, not JSON: a later update may need the same value. */
    cancelled: Set<T>;
    /** A fresh use of failed data, as opposed to a retry of the data shown. */
    repeated?: T;
    failedUpdate?: boolean;
    /** Not run yet: the round starts with the load. */
    fresh: boolean;
    /**
     * A step failed at `at` as live fails its action (item 151): the walk
     * stopped there, and a seek at or after it fails with `error`.
     */
    failed: { at: number; error: unknown } | undefined;
    /**
     * The takeouts whose animation could not start, in time order,
     * for reportUnbound: with the walk, so a round that is planned again
     * takes its own along. `nth` is which one at that time, from 0.
     */
    unbound: { at: number; nth: number; error: unknown }[];
    /**
     * The draw errors played on past and not logged yet, by message, the
     * earliest of each. `left`: as the seek to `at` put back what an earlier
     * seek or walk left.
     */
    undrawn: Map<string, { at: number; error: Error; left: boolean }>;
    /** This stretch plans on from a candidate: what it finds is tentative. */
    resumed: boolean;
    /** Where this stretch began. */
    from: {
      iteration: number;
      segments: number;
      changes: number;
      steps: number;
    };
    /** Render refusals at a segment in this stretch. */
    refusals: { iteration: number; at: number; key: string }[];
    where: Where | undefined;
    /** Where it throws or refuses is kept, for the fallback's compare. */
    trace: boolean;
    /*
     * What the walk found at its on-air candidates. Keyed by its own
     * segments, which a later walk makes anew, so no other walk reads them:
     * they go with the walk, when the plan's next round from the load
     * replaces it (on-air implementation moot, round 1, Fable).
     */
    /**
     * On-air candidates whose step the walk performed without a usable
     * mark (a target that is neither a node, a disposed media target nor a
     * shader, a bound target out of the page after the step, a shader whose
     * element is, a step that threw or was refused): they do not count
     * for where planning stops, or for a rewind. Emptied when a
     * miss turns the plan's on-air candidates off: nothing reads it then.
     */
    dead: Set<Segment<T>>;
    /**
     * The segments added to `dead` since listOf last looked, in the order
     * added: listOf takes them out of its list and lets them go.
     */
    deadOrder: Segment<T>[];
    /**
     * listOf's answer, kept as the walk appends: the first `n` candidates
     * are in it, so it is not rebuilt each time `dead` grows.
     */
    live: { n: number; list: number[] } | undefined;
    /** What the walk recorded at each on-air candidate (test mode). */
    walkRecs: Map<Segment<T>, WalkRec>;
    /**
     * The ends of takeouts that animate drawers, in time order. One is owed
     * until a frame at or after it is shown: a build has to perform that
     * takeout too. The walk doesn't write the ends after the time sought
     * (writeEnd), and a target that no frame has drawn stays as setup left it
     * (item 402). A seek back to before an end makes it owed again: the
     * target can be drawn for an earlier end then, and shows that one's time
     * until this one is performed (item 416). It can make an end before it
     * owed again too (oweAgain).
     */
    ends: TakeoutEnd[];
  };
  /**
   * `drawers`: the numbers of the targets (drawerNumbers), as the plan would
   * keep every target a hook has made. `shows`: whether the takeout still
   * shows on any of them at its end, and undefined if asking threw.
   */
  type TakeoutEnd = {
    at: number;
    takeout: Segment<T>;
    drawers: number[];
    shows: boolean | undefined;
    owed: boolean;
  };
  /** Where a rewind enters an on-air candidate. */
  type MarkRec = {
    segment: Segment<T>;
    mark: Mark;
    /** How many segments were placed (`placedOrder.length`). */
    placed: number;
    /** `keptOut.length` then. */
    keptOut: number;
    /** `periodStart` then. */
    periodStart: number;
    /**
     * The adapter's state then: the running loop, updates' onAir()s (less
     * those spent by then), the update's result.
     */
    loop: Placed | undefined;
    onAirs: Placed[];
    rested: Placed | undefined;
    /** Whether the first half asked update(), and what it returned. */
    asked: boolean;
    update: InPlaceUpdate<Animation> | undefined;
    /**
     * The positions in `program.targets()` of the targets bound out of the
     * page right before the step. Kept as numbers: a mark whose step leaves
     * a bound target out of the page goes, and pays for no string.
     */
    out: number[];
    /**
     * Where each target bound in the period stood right after the step, in
     * the history that took the mark; undefined until recorded.
     */
    places: string | undefined;
    /** 'check': the samples right after the step (the detour), hashed. */
    fp?: number;
    /** How many resets the history had performed. */
    period: number;
  };
  /** The plan of the schedule set, planned in stretches. */
  type Current = {
    /** The schedule's version it plans: a set() starts a new plan. */
    version: number;
    walk: Walk | undefined;
    cursor: number | undefined;
    /** Last frame built with this schedule, including before a restart. */
    previousFrame: number;
    /**
     * The ends of the animations a frame was drawn in before its end, since
     * the last seek back (writeEnded). Another animation with the same end is
     * not written either: it is left to the frames.
     */
    framed: Set<number>;
    /** The build goes on from the walk's page, and no frame came since. */
    handed: boolean;
    /** Where the build started: a candidate's position, or -1 the load. */
    start: number;
    /**
     * The start-over candidate (or -1, the load) at or before the build's
     * entry: a forward build that would pass a later one starts over there.
     * Moved past the entry when a frame settles a takeout (settleOwed).
     */
    base: number;
    /**
     * Marks at the on-air candidates the program's history performed in its
     * current period, in program order, and by segment.
     */
    marks: MarkRec[];
    markOf: Map<Segment<T>, MarkRec>;
    /** A miss turned the on-air candidates off for this plan. */
    onAirOff: boolean;
    /** The build was entered by a rewind, and no reset came since. */
    rewound: boolean;
    /** The build's rewind crossed a reset: its mark is of an earlier period. */
    crossed: boolean;
    /** A drop turned the candidates off for this plan. */
    dropped: boolean;
    /** Planned to the end: a read of the plan, a late key, the fallback. */
    whole: boolean;
    /**
     * Data whose `prepare()` failed as live fails the action that shows it
     * (an error that is not an UnsupportedError), by its JSON, with the
     * error (issue 1, item 176): not known, so not refused, and a walk from
     * the load stops where it first shows it. Data the walk never shows
     * fails nothing. Kept with the plan only, so a plan made again prepares
     * it again.
     */
    failing: Map<string, unknown>;
    /** The last stretch, for the probe: see PlannedSoFar. */
    last: {
      from: 'load' | 'candidate' | 'build';
      fallback: boolean;
      rounds: number;
    };
  };

  let program: Program | undefined;
  /** The time sought, while a seek runs. */
  let soughtAt: number | undefined;
  /** While teardown() puts the values back. */
  let tearingDown = false;
  /** The draw errors logged for the schedule `version`, by message. */
  let undrawnLogged = { version: -1, keys: new Set<string>() };
  const loggedFor = (version: number) => {
    if (undrawnLogged.version !== version) {
      undrawnLogged = { version, keys: new Set() };
    }
    return undrawnLogged.keys;
  };
  /**
   * A draw error of the program's (item 367): as live, the command and its
   * animation stand. A target left failed stops the seek before the next
   * reader or at the frame (`Program.leftFailed`), wherever it failed. `at` is the time of
   * the write live drew it for, earlier than the event it is drawn before.
   * At teardown the error is logged, as live reports it.
   */
  const playsOn = (error: Error, putBack: boolean, at: number): boolean => {
    if (tearingDown) {
      console.error(
        `tempo: a target of "${graphic.descriptor.id}" failed to draw at teardown:`,
        error
      );
      return true;
    }
    if (phase === undefined) return false;
    const w = phase === 'plan' ? active : current?.walk;
    if (!w) return true;
    // Put back as a seek starts over: of no step of the walk. Noted at the
    // time sought, unless this walk has the same error at a step.
    if (!putBack) {
      noteUndrawn(w, at, error);
    } else if (soughtAt !== undefined && !w.undrawn.has(error.message)) {
      noteUndrawn(w, soughtAt, error, true);
    }
    return true;
  };
  const noteUndrawn = (w: Walk, at: number, error: Error, left = false) => {
    const { message } = error;
    if (loggedFor(graphic.scheduleVersion).has(message)) return;
    const known = w.undrawn.get(message);
    if (!known || at < known.at) w.undrawn.set(message, { at, error, left });
  };
  const programOf = () => {
    if (program) return program;
    program = createProgram({
      deferDraws: LOAD_TIME,
      beforeBind: checkDraws,
      onDrawError: (error, _target, putBack, at) => playsOn(error, putBack, at),
    });
    probeOf(graphic.renderCharacteristics)?.({ program });
    return program;
  };
  const mode = () => checkpointModeOf(graphic.renderCharacteristics);
  /** Kept loops are checked (keptLoopCheckOf). */
  const keptCheck = () => keptLoopCheckOf(graphic.renderCharacteristics);
  const planning = graphic.planning;
  /** The stage watch, in `'check'` and `'watch'` (from wrapHooks). */
  let watch: ReturnType<typeof stageWatch> | undefined;
  /** Something was placed since the program's last reset (for the check). */
  let placedSinceReset = false;
  /** While a candidate is built in `'check'`: whether its render ran. */
  let checking: { at: number; ran: boolean; onAir: boolean } | undefined;
  /** In the planning walk, which empties the program after every reset. */
  let walking = false;
  /** The time of the event being built; renders go through update() there. */
  let time: number | undefined;
  /** The data rendered now, as JSON; undefined after a rebuild. */
  let shown: string | undefined;
  /** The latest time a render ran at in this build. */
  let renderedAt = -Infinity;
  /**
   * The takeouts that were placed already when the end of one before them was
   * performed again in this build (endsAgain).
   */
  const early = new Set<Placed>();
  let loop: Placed | undefined;
  /** In-place updates' onAir()s, in the order placed (as #onAirs live). */
  let onAirs: Placed[] = [];
  const placed = new Map<Segment<T>, Placed>();
  /** The segments in `placed`, in program order, for a rewind. */
  let placedOrder: Segment<T>[] = [];
  /**
   * The test mode, or `v_tempoKeptLoops` (item 150, keptLoopCheckOf):
   * each loop an update kept (`at`, its time)
   * when every target of the loop was an element and none was in the page
   * after its render, once per loop, in program order. The seek checks
   * them after its draw (checkKeptLoops). A list in the program's history,
   * as `placedOrder` is, and not the adapter's `loop`: a seek back to a
   * time on air after a takeout draws with `loop` undefined.
   */
  let keptOut: { loop: Placed; at: number }[] = [];

  /** One `update()` per update in a build, shared by its two halves. */
  let updates = new Map<object, InPlaceUpdate<Animation> | undefined>();
  /** The last render the walk performed at a segment refused its data. */
  let renderRefused = false;
  /**
   * The update whose retake's take was the segment performed last, which
   * reset before its render: a cut right after it, when the take or its
   * render refused, does not reset again.
   */
  let retakeReset: object | undefined;

  let current: Current | undefined;
  /** What the seek does now: planning, a build, the final draw. */
  let phase: 'plan' | 'build' | 'draw' | undefined;
  /** The walk planning now (or whose stretch #prepareFor checks). */
  let active: Walk | undefined;
  /** The step a build performs now, for messages. */
  let performing: Step | undefined;
  /** Inside user code: a hook's body, a render's, `place()` (§7). */
  let depth = 0;
  /** A read of the plan first seen in a build (§7, a read of the plan). */
  let buildRead: { drop: boolean; event: string } | undefined;

  /** This adapter's seek is running (§7: reads are noted only then). */
  let seeking = false;

  /**
   * User code that live runs at an event: a hook, a render, a bind. What
   * the writes up to it changed is drawn first, so it finds the page, a
   * canvas included, as live's is there (item 385). Nothing else but the
   * end of a seek draws: planning ahead of the frame, and putting targets
   * back to build again, are no writes of live's.
   */
  const user = <R>(run: () => R): R => {
    if (depth === 0) drawBefore();
    return asUser(run);
  };
  const drawBefore = () => {
    program?.drawPending();
    // Starting over can itself leave a put-back failed. Retry that pass
    // before the load's reset or render gets a chance to read it.
    if (time === LOAD_TIME && program?.retryDraws()) program.drawPending();
    checkDraws();
  };
  /**
   * Even an event after the frame can bind a target whose baseline will
   * paint over setup when the walk puts it back. Stop before the reader,
   * including after place() writes again just before capture.
   */
  const checkDraws = () => {
    const error = program?.leftFailed();
    if (error) throw new UndrawnError(error);
  };
  /** User code live has no event for: a checking render. */
  const asUser = <R>(run: () => R): R => {
    depth++;
    try {
      return run();
    } finally {
      depth--;
    }
  };

  const now = () => {
    if (time === undefined) throw new Error('tempo: no event is being built');
    return time;
  };

  /**
   * The frame at the event's time written, before a hook reads the page:
   * as live, where every hook runs after a write at its time (a command,
   * an `update()`, or the write that starts an `after`).
   */
  const fresh = () => programOf().write(now());
  /** The last placement of the build or the walk. */
  let lastBound: Placed | undefined;
  /**
   * What a step's last bind set, written at the step's time, as live writes
   * after a bind too (item 424). Without it a later step or the frame writes
   * it first, and a target that draws itself is drawn at that time. The write
   * draws nothing. Only the last placement can still need it: placing another
   * writes the ones before it first. One that still plays is left to the
   * frames: its first value can come back, and a frame that finds it
   * unchanged wouldn't draw it. A `skipped` step's own animation doesn't play
   * on, so both its first value and its end are written.
   */
  const writeSettled = (skipped?: Placed) => {
    if (!lastBound) return;
    if (lastBound.duration !== 0 && lastBound !== skipped) return;
    if (now() === LOAD_TIME || !programOf().hasDrawers) return;
    if (walking && now() > walkSeek) return;
    fresh();
  };
  /** The last placement, while it has a length and its end isn't written. */
  let ending: Placed | undefined;
  /** What the period's rest() placed. */
  let rested: Placed | undefined;
  /**
   * The last placement's end, written when it comes before `before`, the next
   * step or the frame (item 424). Live has a frame there. A build that skipped
   * it would write the end value at the later time, and a target that draws
   * itself would be drawn at that time. The write draws nothing.
   *
   * It writes the whole program, so not while anything else still plays on a
   * target that draws itself: a later frame can find a loop at the value it
   * had here, and wouldn't draw it. An earlier step's animation doesn't: the
   * step that placed the last one finished it. A frame drawn in the animation
   * leaves the end to the frames, so a forward export with frames there
   * doesn't change. An end after the frame sought, and one where no target
   * draws itself, need no write. Nor does one that rest() placed at the load:
   * its end is counted from the load's internal time.
   */
  const writeEnded = (before: number) => {
    const p = ending;
    if (!p) return;
    const end = p.at + p.duration;
    if (end >= before) return;
    ending = undefined;
    if (p.at === LOAD_TIME) return;
    if (walking && end > walkSeek) return;
    if (current?.framed.has(end)) return;
    if (drawersOf(p).length === 0) return;
    const others = [...onAirs, loop, rested];
    if (others.some((q) => q && q !== p && playsPast(q, end))) return;
    programOf().write(end);
  };
  /** Whether `p` still plays after `at`, on a target that draws itself. */
  const playsPast = (p: Placed, at: number) =>
    p.at + p.duration > at &&
    attempt(() =>
      programOf()
        .presentOn(p, at)
        .some((t) => drawTarget in t)
    ) !== false;

  /** The refusal of the last bind place() answered null for. */
  let bindRefusal: UnsupportedError | undefined;
  /**
   * What that bind threw, or the error that cut the last takeout
   * (cutsTakeout): the one live logs for a takeout.
   */
  let bindError: unknown;
  /**
   * `anim` placed at the event's time. One that binds a media target throws
   * a MediaTargetError: the step fails, and the plan covers the frames
   * before it. `ofRest` says that rest() returned it, for the message.
   *
   * Its placement is taken out of the program first. Planning runs ahead of
   * the seek's time, so the program outlives the failed step: the next
   * restore() would draw every target still bound, and seek the clip in a
   * frame before the step. A draw error that survives replay stops the
   * seek before binding, so no placement needs removing in that case.
   */
  const placeNow = (anim: Animation, ofRest = false): Placed => {
    const program = programOf();
    const mark = program.mark();
    // A bind's function values, its pre-write and a capture's ease are user
    // code too (§7, a read of the plan).
    const p = user(() => program.place(anim, { at: now() }));
    const media = mediaIn(program.targetsOf(p));
    if (media) {
      // First: the message reads the element, which is the page's.
      dropPlaced(mark);
      const id = `"${graphic.descriptor.id}"`;
      const when =
        now() === LOAD_TIME
          ? 'before the first scheduled action'
          : `after the reset at ${now()} ms`;
      const where = ofRest
        ? `rest() of ${id}, ${when},`
        : `at ${now()} ms ${id}`;
      throw new MediaTargetError(
        mediaMessage(
          `${where} animates a media target on ${tagOf(media.el, media.name)}`
        )
      );
    }
    placedSinceReset = true;
    lastBound = p;
    ending = p.duration > 0 ? p : undefined;
    return p;
  };
  /**
   * The program as it was at `mark`, with no draw of a target bound after
   * it. A rewind to a mark of 0 entries restores, and so draws, before it
   * drops them; with none before the mark, truncate() has nothing to put
   * back.
   */
  const dropPlaced = (mark: Mark) => {
    const program = programOf();
    try {
      if (mark.entries === 0) program.truncate();
      else program.rewind(mark);
    } catch {
      // Both drop the entries before they write, and neither refuses the
      // mark, taken just before the placement. So a setter of a target that
      // stays bound failed (a draw error goes to playsOn()); the step fails
      // for its media.
    }
  };
  /** Place `anim` now; null when tempo refuses to bind it. */
  const place = (anim: Animation, ofRest = false): Placed | null => {
    try {
      return placeNow(anim, ofRest);
    } catch (error) {
      const refused = refusal(error);
      if (!isErrorOf(refused, UnsupportedError)) throw error;
      bindRefusal = refused;
      bindError = error;
      return null;
    }
  };

  /** The step being built, named for a message. */
  const describe = (step: Step | undefined) =>
    step
      ? step.kind === 'data'
        ? `the data change at ${step.at} ms`
        : `the ${step.kind === 'segment' ? step.segment.kind : step.kind} at ${step.at} ms`
      : 'the final draw';

  /** The probe, when the test gives one. */
  const probe = () => probeOf(graphic.renderCharacteristics);

  // ------------------------------------------------- candidates and keys

  /** No candidate from here on: a drop's, or the walk's key cut-off. */
  const cutoffOf = (plan: Current, w: Walk) => {
    if (plan.dropped) return 0;
    let cut = w.cutoff;
    for (const p of w.unresolved.values()) cut = Math.min(cut, p);
    return cut;
  };
  /**
   * The candidates of both kinds, or of the first kind only once a miss
   * turned the on-air ones off.
   */
  const listOf = (plan: Current, w: Walk): number[] => {
    if (plan.onAirOff) return w.resets;
    if (w.dead.size === 0) return w.candidates;
    let c = w.live;
    if (!c) {
      c = w.live = { n: 0, list: [] };
      // The candidates appended below leave out every dead one.
      w.deadOrder.length = 0;
    }
    const isDead = (pos: number) => {
      const step = w.steps[pos]!;
      return (
        w.onAir.has(pos) && step.kind === 'segment' && w.dead.has(step.segment)
      );
    };
    // The candidates appended since, without the dead ones.
    for (; c.n < w.candidates.length; c.n++) {
      const pos = w.candidates[c.n]!;
      if (!isDead(pos)) c.list.push(pos);
    }
    // A candidate found dead after it was appended leaves the list (the
    // walk finds a candidate dead before finalize appends it, so rarely).
    // Each is looked at once: then no one reads it.
    for (const segment of w.deadOrder.splice(0)) {
      const pos = w.stepOf.get(segment);
      if (pos === undefined || !w.onAir.has(pos)) continue;
      let low = 0;
      let high = c.list.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (c.list[mid]! < pos) low = mid + 1;
        else high = mid;
      }
      if (c.list[low] === pos) c.list.splice(low, 1);
    }
    return c.list;
  };
  /** How many candidates count: those before the cut-off. */
  const countOf = (plan: Current, w: Walk) => {
    const cut = cutoffOf(plan, w);
    const list = listOf(plan, w);
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (list[mid]! < cut) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  /** The latest candidate at or before `ms` that counts; -1, the load. */
  const candidateAt = (plan: Current, w: Walk, ms: number) => {
    const list = listOf(plan, w);
    let low = 0;
    let high = countOf(plan, w);
    while (low < high) {
      const mid = (low + high) >> 1;
      if (w.steps[list[mid]!]!.at <= ms) low = mid + 1;
      else high = mid;
    }
    return low > 0 ? list[low - 1]! : -1;
  };
  /**
   * Every build starts from the load: in 'check', and with a target drawn
   * after every write. Which of those a reset closed last, and what was
   * drawn over it since, only the steps from the load tell.
   */
  const fromLoad = () => mode() === 'check' || programOf().hasEachWrite;
  /**
   * The last frame built on this graphic, across plans. A refusal before
   * the build leaves it alone: it didn't build a later frame whose draws
   * a seek back would have to undo.
   */
  let builtAt = -Infinity;
  /**
   * A seek back to a time after a reset, with a target drawn after every
   * write: writing the values back would draw the targets in the order of
   * the steps after `ms`, or leave out one the reset closed (item 389).
   */
  const reorders = (w: Walk, ms: number) =>
    ms < builtAt &&
    programOf().hasEachWrite &&
    w.resetSteps.length > 0 &&
    w.steps[w.resetSteps[0]!]!.at <= ms;
  /**
   * The time of the latest reset in the steps built so far that is after the
   * last frame and at or before `ms`: a seek back came before it.
   */
  const resetAhead = (plan: Current, w: Walk, ms: number) => {
    if (plan.handed) return undefined;
    let low = 0;
    let high = w.resetSteps.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const pos = w.resetSteps[mid]!;
      if (pos < plan.cursor! && w.steps[pos]!.at <= ms) low = mid + 1;
      else high = mid;
    }
    const at = low > 0 ? w.steps[w.resetSteps[low - 1]!]!.at : -Infinity;
    return at > plan.previousFrame ? at : undefined;
  };
  /**
   * A takeout can hold a take whose drawer a later render has closed.
   * After the reset, writing back or entering at an update would put the
   * next take back over it. Replay the take before that render instead.
   * A cut can leave the same picture until the next take. With no
   * in-place update there is no intervening render to close the drawer.
   */
  const held = (w: Walk, ms: number) => {
    if (ms >= builtAt || !programOf().hasDrawers || w.onAir.size === 0)
      return false;
    let low = 0;
    let high = w.steps.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (w.steps[mid]!.at <= ms) low = mid + 1;
      else high = mid;
    }
    const last = w.steps[low - 1];
    const next = w.steps[low];
    return (
      !!next &&
      next.at <= builtAt &&
      ((next.kind === 'leave' && next.segment.start <= ms) ||
        last?.kind === 'leave' ||
        (last?.kind === 'segment' && last.segment.kind === 'cut'))
    );
  };
  /**
   * The ends a build to `ms` makes owed again: those after it, and after a
   * seek back also the latest one before it of each target that a takeout
   * after it has animated since. That one drew the target, with its own end's
   * time or the time of a frame in it (item 419). The ends between the first
   * of those and `ms` come along: performing one end writes every target, and
   * would leave the others with its time.
   *
   * A takeout the last frame had not reached yet has drawn nothing. The
   * program can hold one: without this limit, every frame forward from a seek
   * back would perform the end before it again.
   */
  const oweAgain = (plan: Current, w: Walk, ms: number) => {
    let first = Infinity;
    if (ms < plan.previousFrame) {
      const reused = new Set<number>();
      for (const { at, drawers, owed } of w.ends)
        if (at > ms && !owed) for (const d of drawers) reused.add(d);
      for (const segment of placedOrder)
        if (
          segment.kind === 'takeout' &&
          segment.start > ms &&
          segment.start <= plan.previousFrame
        )
          for (const d of drawersOf(placed.get(segment)!))
            reused.add(drawerNumber(d));
      for (let i = w.ends.length - 1; i >= 0 && reused.size > 0; i--) {
        const { at, drawers } = w.ends[i]!;
        if (at > ms) continue;
        for (const d of drawers) if (reused.delete(d)) first = i;
      }
    }
    w.ends.forEach((end, i) => {
      if (end.at > ms || i >= first) end.owed = true;
    });
  };
  /** A frame was drawn at `ms`, and what the takeouts before it left shows. */
  const settleOwed = (plan: Current, w: Walk, ms: number) => {
    const settled = w.ends.filter((e) => e.owed && e.at <= ms);
    if (settled.length === 0) return;
    for (const end of settled) end.owed = false;
    // The build started early enough to perform those takeouts, and has
    // performed the resets since. With the takeouts settled the next build
    // may start later: unless the base moves along, the next frame starts the
    // build over there.
    if (!fromLoad()) plan.base = resetAt(plan, w, ms);
  };
  /**
   * The last step a build to `ms` may start at, so that it performs the
   * takeouts it owes (Walk.ends): the latest of each drawer.
   */
  const owedFrom = (w: Walk, ms: number) => {
    let from = Infinity;
    const seen = new Set<number>();
    for (let i = w.ends.length - 1; i >= 0; i--) {
      const { at, takeout, drawers, owed } = w.ends[i]!;
      if (!owed || at > ms || drawers.every((d) => seen.has(d))) continue;
      from = w.stepOf.get(takeout) ?? from;
      for (const d of drawers) seen.add(d);
    }
    return from;
  };
  /**
   * The ends owed for `ms` that the build performed before a seek back, which
   * left its steps in place.
   */
  const passedOwed = (plan: Current, w: Walk, ms: number) => {
    if (plan.handed) return [];
    const built = w.steps[plan.cursor! - 1]?.at ?? -Infinity;
    return w.ends.filter((e) => e.owed && e.at <= Math.min(ms, built));
  };
  /**
   * The ends of takeouts performed again in the steps built. An earlier
   * takeout can have left its target at rest, and the write of the reset
   * would find it unchanged. So each takeout is written once more just before
   * its end, which puts back what it shows then. Not one that has let go of
   * all its targets by its end.
   *
   * After a seek back the end's own time is written first: a target that only
   * the later frame had changed is put back then, and not just before.
   *
   * False when the build has to start over and perform the takeouts at their
   * own times. After a seek back, a render at the end or since can have closed
   * a drawer that the takeout animates, and the write just before the end
   * would draw it again.
   * The program may not hold one any more: a walk empties it at a reset, and
   * hands its page to the build. One that was skipped has no time before its
   * end. Another may not show on a target just before its end, as it sets it
   * at the end only, or has let go of it, and the target would be told that
   * time. No frame has that time, so an ease or a setter that throws there
   * must not fail the seek either. And the frame may be in a takeout after
   * them (drawsAtRest).
   */
  const endsAgain = (
    plan: Current,
    ends: TakeoutEnd[],
    ms: number
  ): boolean => {
    const p = programOf();
    const again = ends.filter(({ shows }) => shows !== false);
    const passed = again.filter(({ at }) => plan.previousFrame > at);
    if (passed.some(({ at }) => at <= renderedAt)) return false;
    if (!again.every(({ takeout }) => placed.has(takeout))) return false;
    // The targets of this build's takeout, not the numbers the end was
    // recorded with: a hook can make new targets each time it runs.
    const allShow = ({ at, takeout, shows }: TakeoutEnd) => {
      if (!shows) return false;
      const placement = placed.get(takeout)!;
      const shown = p.presentOn(placement, justBefore(at, takeout));
      return drawersOf(placement).every((d) => shown.includes(d));
    };
    if (!again.every((end) => attempt(() => allShow(end)))) return false;
    const from = Math.min(...again.map(({ at }) => at));
    for (const segment of placedOrder)
      if (segment.kind === 'takeout' && segment.start >= from)
        early.add(placed.get(segment)!);
    if (drawsAtRest(plan, ms)) return false;
    for (const { at, takeout } of again) {
      const wrote = attempt(() => {
        if (plan.previousFrame > at) p.write(at);
        p.write(justBefore(at, takeout));
        return true;
      });
      if (!wrote) return false;
      p.write(at);
      // That did the end and the reset in one.
      const end = settledAt.get(placed.get(takeout)!);
      if (end) p.drawFirstAtReset(end.reset, end.first);
    }
    return true;
  };
  /**
   * The frame at `ms` would draw a target at rest once more, over the others
   * on a canvas they share. It is in a takeout that does not show on the
   * target yet, or any more, and was placed before an earlier takeout's end
   * was performed again (`early`): the write finds the target as the earlier
   * one left it, and puts back the value it has. In a build that starts over,
   * the later takeout is bound after that end, as in live. One placed since is
   * bound after it already.
   */
  const drawsAtRest = (plan: Current, ms: number) =>
    early.size > 0 &&
    attempt(() =>
      placedOrder.some((segment) => {
        const placement = placed.get(segment)!;
        if (
          !early.has(placement) ||
          segment.start > ms ||
          plan.walk!.ends.some((e) => e.takeout === segment && e.at <= ms)
        )
          return false;
        const shown = programOf().presentOn(placement, ms);
        return drawersOf(placement).some((d) => !shown.includes(d));
      })
    ) === true;
  /** What `run` answers, and undefined if it throws. */
  const attempt = <R>(run: () => R): R | undefined => {
    try {
      return run();
    } catch {
      return undefined;
    }
  };
  const justBefore = (end: number, { start }: Segment<T>) =>
    end - Math.min(0.001, (end - start) / 2);
  /**
   * The latest start-over candidate at or before `ms`, no later than the step
   * `last`, that counts; -1.
   */
  const resetAt = (plan: Current, w: Walk, ms: number, last = Infinity) => {
    const cut = Math.min(cutoffOf(plan, w), last + 1);
    let low = 0;
    let high = w.resets.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const pos = w.resets[mid]!;
      if (pos < cut && w.steps[pos]!.at <= ms) low = mid + 1;
      else high = mid;
    }
    return low > 0 ? w.resets[low - 1]! : -1;
  };
  /**
   * The latest mark at an on-air candidate that counts, at or before `ms`
   * and after the start-over candidate `after`; no later than the step `last`.
   */
  const markAt = (
    plan: Current,
    w: Walk,
    ms: number,
    after: number,
    last: number
  ) => {
    if (plan.onAirOff) return undefined;
    const cut = cutoffOf(plan, w);
    for (let j = plan.marks.length - 1; j >= 0; j--) {
      const rec = plan.marks[j]!;
      // A mark whose step threw or was refused has no places: not used.
      if (rec.places === undefined) continue;
      const pos = w.stepOf.get(rec.segment);
      if (pos === undefined) continue;
      const step = w.steps[pos]!;
      if (step.at > ms || pos > last) continue;
      if (pos <= after) return undefined;
      if (pos < cut && w.onAir.has(pos) && !w.dead.has(rec.segment)) {
        return { rec, pos };
      }
    }
    return undefined;
  };
  /**
   * The plan has a candidate that counts later than `ms`. In 'check', which
   * builds from the load and never rewinds, only one of the first kind:
   * an on-air one ending a stretch would only make the next stretch build
   * from the load again.
   */
  const candidateAfter = (plan: Current, w: Walk, ms: number) => {
    if (mode() === 'check') {
      const pos = resetAt(plan, w, Infinity);
      return pos >= 0 && w.steps[pos]!.at > ms;
    }
    const n = countOf(plan, w);
    return n > 0 && w.steps[listOf(plan, w)[n - 1]!]!.at > ms;
  };
  /** Step `i` is a candidate of the first kind that counts. */
  const isFirstKind = (plan: Current, w: Walk, i: number) =>
    !w.onAir.has(i) && isCandidate(plan, w, i);
  const isCandidate = (plan: Current, w: Walk, position: number) => {
    const list = listOf(plan, w);
    const n = countOf(plan, w);
    let low = 0;
    let high = n;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (list[mid]! < position) low = mid + 1;
      else high = mid;
    }
    return low < n && list[low] === position;
  };

  /**
   * Whether the graphic has a `rest()` or `reset()` hook, or `checkpoints:
   * false` (§7). A hook counts when its key is there at all, `undefined` or
   * a getter included. Not a pure test: a checkpoints flag that is neither
   * `false` nor left out throws (checkpointsOff), with a `rest()` key too.
   * Three callers reach it from a `finally`. Two, through noteHooks, the
   * render here and the planning check, drop the flag's error when the code
   * before failed (noteAfter), so that code's error is the one reported, as
   * live. The third, the watched hooks' key check in 'check' (wrapHooks),
   * lets it replace a hook's own error, as its added-key error does.
   */
  const hasKey = () => {
    const h = hooks() as object;
    // The flag first, so a bad one throws beside a rest() key too.
    const off = checkpointsOff(h, graphic.descriptor.id);
    return off || 'rest' in h || 'reset' in h;
  };
  /** The key was there when the adapter last looked. */
  let keySeen = false;
  /**
   * Noted after every render (`data`: what it rendered), at every reset and
   * at the end of every stretch (§7, a key seen late). A key a render was
   * seen to set turns candidates off from the first step that shows its
   * data (for data the plan does not show, from where it was seen); a key
   * seen anywhere else, from the stretch's first step. A key that first
   * appears in a build that started over from a candidate is a drop: that
   * build may not hold; in 'check', in a plan that has candidates, the test
   * mode names it.
   */
  const noteHooks = (data?: { key: string }) => {
    if (!hasKey()) {
      keySeen = false;
      return;
    }
    if (!data && keySeen) return;
    keySeen = true;
    const plan = current;
    const w = active ?? plan?.walk;
    if (!plan || !w || phase === undefined) return;
    if (phase === 'plan') {
      if (data) {
        planning.noteKey(data.key);
        const shownAt = w.firstShown.get(data.key);
        if (shownAt !== undefined) w.cutoff = Math.min(w.cutoff, shownAt);
        else if (!w.unresolved.has(data.key)) {
          w.unresolved.set(data.key, w.steps.length);
        }
      } else w.cutoff = Math.min(w.cutoff, w.from.steps);
      return;
    }
    // In a build: known to the plan already, or first seen here.
    if (data && planning.keys.has(data.key)) return;
    if (plan.start >= 0 || (mode() === 'check' && countOf(plan, w) > 0)) {
      throw new Error(
        `tempo: "${graphic.descriptor.id}" has a rest() or reset() hook, or checkpoints: false, that was not there when the plan was made: whether the hooks have one must depend on the data alone (see https://taktful.github.io/taktful/#/tempo-graphics/contract)`
      );
    }
    // A build from the load: no candidate from here on.
    if (data) planning.noteKey(data.key);
    w.cutoff = Math.min(
      w.cutoff,
      (data && w.firstShown.get(data.key)) ??
        Math.max(0, (plan.cursor ?? 1) - 1)
    );
  };

  // ------------------------------------------------------------ building

  /** `data` rendered, unless it is the data shown; `again`, even then. */
  const show = (data: T, again?: DataChange<T>['again']) => {
    const key = JSON.stringify(data);
    if (!again && key === shown) return;
    // Forgotten first: a render() that refuses may have written half of
    // its data, so the data before is rendered again, not skipped.
    shown = undefined;
    if (checking) {
      // 'check': a candidate's render runs with nothing placed since the
      // last reset (§7, "What the detection rests on").
      if (placedSinceReset && !checking.onAir) {
        throw new Error(
          `tempo: the candidate at ${checking.at} ms of "${graphic.descriptor.id}" renders after a placement since the last reset`
        );
      }
      checking.ran = true;
    }
    // Performed once it starts: a seek back past a render that threw
    // starts over too.
    renderedAt = Math.max(renderedAt, now());
    // Its hooks are noted in nrt.render, which the render passes through.
    // Recovery shows the old data without preparation. The next play
    // or custom action renders it prepared, even after a drain.
    const withoutPreparation =
      again === 'refused' ||
      (!again && (active ?? current?.walk)?.cancelled.has(data));
    try {
      graphic.showFrame(data, false, withoutPreparation);
    } catch (error) {
      // Data already accepted, rendered again and refused, still counts as
      // the data shown: live goes on over the page as it is, and doesn't
      // render it before the next hook (item 347).
      if (again && isErrorOf(error, UnsupportedError)) shown = key;
      throw error;
    }
    shown = key;
    // The walk's own render is its data's check:
    // #prepareFor renders only data the walk never rendered.
    if (phase === 'plan' && walking && !withoutPreparation)
      planning.rendered(data);
  };

  /** As the controller's #stopLoop: the loop, then updates' onAir()s. */
  const stopLoop = () => {
    releaseLoop();
    const all = onAirs;
    onAirs = [];
    for (const p of all) programOf().release(p, { at: now() });
  };
  /**
   * What the hooks of each planned segment answered in the walk, by what is
   * compared: the plan's steps hold the same segments, so a build finds the
   * answers its own are compared with (item 401). Whether update() answered
   * an update in place, its loop policy, and whether each hook returned an
   * animation. Not how long one is: a hook can answer another length and the
   * frame still be live's.
   */
  const planned = new WeakMap<Segment<T>, Map<string, string>>();
  /**
   * A hook's answer, noted in the walk and compared in a build, before its
   * animation is bound. In the step a rewind entered a
   * difference is a miss: the hook ran before a page live doesn't have there,
   * and the replay compares it again.
   */
  const compare = (
    segment: Segment<T>,
    what: string,
    answer: string,
    rewound = false
  ) => {
    let answers = planned.get(segment);
    if (phase === 'plan') {
      if (!answers) planned.set(segment, (answers = new Map()));
      answers.set(what, answer);
      return;
    }
    const before = answers?.get(what);
    if (before === undefined || before === answer) return;
    if (rewound) throw new RewindMiss('refused');
    throw new PlanMismatchError(
      `tempo: ${what} of "${graphic.descriptor.id}" at ${now()} ms returned ${answer}, but ${before} when export planned the schedule; what a hook returns must depend on its data alone`
    );
  };
  /** The hook `segment` calls, for compare(). */
  const hookName = ({ kind, id }: Segment<T>): string =>
    kind === 'updateOut'
      ? 'update().out()'
      : kind === 'updateIn'
        ? 'update().in()'
        : kind === 'custom'
          ? `actions.${id}()`
          : `${kind}()`;
  /** The hook's loop let go of. */
  const releaseLoop = () => {
    if (!loop) return;
    programOf().release(loop, { at: now() });
    loop = undefined;
  };
  /**
   * As the controller's #startLoop: the running loop let go (updates'
   * onAir()s run on), a new one placed. In the step a rewind entered
   * (`rewound`), a bind that throws or is refused is a miss.
   */
  const startLoop = (segment: Segment<T>, rewound = false) => {
    releaseLoop();
    const none = () =>
      compare(segment, 'whileOnAir()', 'no animation', rewound);
    if (!hooks().whileOnAir) return none();
    fresh();
    const anim = refusedAs('whileOnAir()', () =>
      user(() => hooks().whileOnAir?.(segment.data))
    );
    assertNotPromise(anim, `whileOnAir() of "${graphic.descriptor.id}"`);
    if (anim === undefined || anim === null) return none();
    compare(segment, 'whileOnAir()', 'an animation', rewound);
    loop = placeOnAir('whileOnAir()', anim, rewound);
  };
  /**
   * `build()`, a refusal from it failing as the controller fails a loop or
   * an onAir() that refuses (`<name> refused: <message>`, 500), not as a
   * refusal (400).
   */
  const refusedAs = <R>(name: string, build: () => R): R => {
    try {
      return build();
    } catch (error) {
      if (!isErrorOf(error, UnsupportedError)) throw error;
      throw new Error(`${name} refused: ${thrownMessage(error)}`, {
        cause: error,
      });
    }
  };
  /**
   * A loop or an onAir() placed. A bind tempo refuses fails as live, where
   * the animator's refusal is wrapped (refusedAs); in the step a rewind
   * entered, any throw is a miss (bindIn).
   */
  const placeOnAir = (name: string, anim: Animation, rewound: boolean) => {
    if (rewound) {
      const p = bindIn(anim, rewound);
      if (p === null) throw new RewindMiss('refused');
      return p;
    }
    return refusedAs(name, () => {
      try {
        return placeNow(anim);
      } catch (error) {
        throw refusal(error);
      }
    });
  };
  /**
   * As the controller's #onAirAfterRender, in an update's second half after
   * its render: the loop restarted, kept or stopped, then the update's
   * onAir(), both at the step's time. Called again on the update's own
   * result when a rewind enters the step, as
   * in() is; a kept loop is the one the mark holds, built with its own data.
   * Returns the onAir() placement.
   */
  const onAirAfterRender = (
    segment: Segment<T>,
    rewound: boolean
  ): Placed | undefined => {
    const update = inPlace(segment, rewound);
    const where = `update() of "${graphic.descriptor.id}"`;
    const mode = update ? whileOnAirOf(update, where) : 'restart';
    compare(segment, 'whileOnAir of update()', `'${mode}'`, rewound);
    if (mode === 'restart') startLoop(segment, rewound);
    else if (mode === 'stop') releaseLoop();
    else noteKeptOut();
    const none = () => {
      compare(segment, 'update().onAir()', 'no animation', rewound);
      return undefined;
    };
    if (!update?.onAir) return none();
    fresh();
    const anim = refusedAs('update().onAir()', () =>
      user(() => update.onAir!())
    );
    assertNotPromise(anim, `update().onAir() of "${graphic.descriptor.id}"`);
    if (anim === undefined || anim === null) return none();
    compare(segment, 'update().onAir()', 'an animation', rewound);
    const p = placeOnAir('update().onAir()', anim, rewound);
    onAirs = [...onAirs, p];
    return p;
  };
  /**
   * With the check on (keptCheck), in the keep branch, after the update's render: the kept
   * loop noted when every target of it is an element and none is in the
   * page (keptOut). Nothing is thrown here: the seek decides (§7).
   */
  const noteKeptOut = () => {
    if (!keptCheck() || !loop) return;
    const kept = loop;
    if (keptOut.some((r) => r.loop === kept)) return;
    const targets = programOf().targetsOf(kept);
    if (targets.length === 0) return;
    if (targets.every(notShown)) keptOut.push({ loop: kept, at: now() });
  };
  /** place(), with a throw in the step a rewind entered a miss. */
  const bindIn = (anim: Animation, rewound: boolean) => {
    if (!rewound) return place(anim);
    try {
      return place(anim);
    } catch (error) {
      if (isErrorOf(error, SeekError)) throw error;
      throw new RewindMiss('refused');
    }
  };

  const updateOf = (segment: Segment<T>) => {
    const update = segment.update!;
    if (!updates.has(update)) {
      const result = user(() => hooks().update?.(update.prev, update.next));
      // A bad whileOnAir fails before out(), as live. One that differs from
      // the plan's fails there too, not once out() has ended.
      if (result) {
        const where = `update() of "${graphic.descriptor.id}"`;
        const mode = whileOnAirOf(result, where);
        if (segment.kind === 'updateOut') {
          compare(segment, 'whileOnAir of update()', `'${mode}'`);
        }
      }
      updates.set(update, result);
    }
    return updates.get(update);
  };

  /**
   * updateOf() for a half of an update planned in place: update() may
   * return nothing in a build, which asks for a retake.
   */
  const inPlace = (segment: Segment<T>, rewound = false) => {
    const update = updateOf(segment);
    const answer = update ? 'an update in place' : 'no update in place';
    compare(segment, 'update()', answer, rewound);
    return update;
  };

  /**
   * `run`, the hook of `segment` or its bind (function values are read
   * there), with the `graphic.data` real time has: for the first half of an
   * update the new data, with the old one still rendered.
   */
  const withDataOf = <R>({ kind, update }: Segment<T>, run: () => R): R =>
    update && (kind === 'updateOut' || kind === 'takeout')
      ? graphic.withData(update.next, run)
      : run();

  /**
   * Whether `error` cuts the takeout `segment`, whose hook has returned, as
   * live's `#takeout` goes off air without recover(): an Error thrown as
   * the takeout starts, by a function value, a getter or a check that the
   * hook returned an animation (item 363). place() answers null for a tempo
   * bind error, which cuts too. Everything else is thrown on:
   * - a refusal (an UnsupportedError), which leaves the graphic on air
   *   (place() answers null for one, with bindRefusal);
   * - what is thrown and is no Error, for which live calls recover();
   * - the walk's own errors;
   * - a media target's refusal (item 370), which is export's own: live plays
   *   the takeout, so a cut would be a frame live never shows;
   * - a tempo draw error: of a program of the author's own, as those of
   *   export's go to playsOn(). It fails its action;
   * - a tempo time error: place() checks the walk's own time before it binds,
   *   and a wrong one is a bug here, not in the takeout. A function value
   *   that uses a program of its own can throw one too, and fails the seeks
   *   as well, where live goes off air;
   * - an error in a build: the plan has the takeout placed, so no cut would
   *   be drawn or logged there.
   */
  const cutsTakeout = (segment: Segment<T>, error: unknown): boolean =>
    phase === 'plan' &&
    segment.kind === 'takeout' &&
    isErrorOf(error, Error) &&
    !isErrorOf(error, UnsupportedError) &&
    !walkOwns(error) &&
    !isErrorOf(error, MediaTargetError) &&
    !isTempoError(error, 'draw') &&
    !isTempoError(error, 'time');

  /**
   * The segment's animation, as its hook returns it; null if refused;
   * FAILED_START for a takeout() that returned a promise, as live, which
   * finds the promise where it starts the animation.
   */
  const hookOf = (
    segment: Segment<T>
  ): Animation | undefined | null | typeof FAILED_START => {
    const { data } = segment;
    const call = (): Animation | undefined => {
      const h = hooks();
      switch (segment.kind) {
        case 'take':
          return user(() => h.take?.(segment.step ?? 0, data));
        case 'takeout':
          return user(() => h.takeout?.(data));
        case 'step':
          return user(() =>
            h.step?.(segment.step ?? 0, segment.from ?? 0, data)
          );
        case 'custom':
          return user(() =>
            handlerOf<(p: unknown, d: T) => Animation | undefined>(
              h.actions,
              segment.id ?? ''
            )?.(segment.payload, data)
          );
        case 'updateOut':
        case 'updateIn': {
          const update = inPlace(segment);
          return user(() =>
            segment.kind === 'updateOut' ? update?.out?.() : update?.in?.()
          );
        }
        case 'cut':
          return undefined;
      }
    };
    try {
      fresh();
      // Drawn while the graphic's data is still the event's before, as live.
      drawBefore();
      const anim = withDataOf(segment, call);
      try {
        assertNotPromise(
          anim,
          `The ${segment.kind} hook of "${graphic.descriptor.id}"`
        );
      } catch (error) {
        if (!cutsTakeout(segment, error)) throw error;
        bindError = error;
        return FAILED_START;
      }
      return anim ?? undefined;
    } catch (error) {
      if (!isErrorOf(error, UnsupportedError)) throw error;
      // For the plan's refusals (issue 1, item 82).
      segment.refusal = error;
      return null;
    }
  };

  /**
   * The updates whose second half rendered the new data before its hook, or
   * its bind, refused, as the walk found. The plan leaves that half out, so a
   * build renders the data at the cut (item 347).
   */
  const renderedNext = new WeakSet<object>();
  /**
   * `segment`'s hook or bind refused, after `segment.data` was rendered: for
   * a second half, the new data. A refused first half, over the old data, is
   * noted too, but leaves the graphic on air, so no cut reads the note.
   */
  const refusedAfterRender = ({ update }: Planned): null => {
    if (update) renderedNext.add(update);
    return null;
  };

  /**
   * A segment at its start, in the order real time builds it: its length
   * as the planner wants it (undefined, no animation; null, refused;
   * `'cut'`, a takeout whose animation can't start, off air at once
   * instead).
   * `entered`: a start-over enters a retake's take after its reset.
   */
  const segmentStart = (
    segment: Planned,
    entered = false
  ): number | null | undefined | 'cut' => {
    renderRefused = false;
    const resetBefore = retakeReset;
    retakeReset = undefined;
    graphic.setFrameState(segment.onAirBefore, segment.stepBefore);
    if (segment.kind === 'cut') {
      const { update } = segment;
      // After a retake's take, or its render, refused: live reset before
      // that render, so the old data renders over the rest state, not over
      // the takeout's end. The walk performed that reset in the refused
      // take's segment, just before; a build, whose plan leaves the take
      // out, performs it here. The loop stops first, as live; no frame is
      // known to show whether it does.
      if (segment.afterReset && resetBefore !== update) {
        stopLoop();
        writeEnd(takeoutOf(segment));
        graphic.withData(update!.next, () => graphic.reset());
      }
      // Then the refused half's data, on air, in place over the loop too. The
      // walk has it shown.
      if (update && renderedNext.has(update)) show(update.next);
      // Off air at once, the old data rendered again in the off-air state
      // even when it is the data shown (a render that reads onAir), then
      // the rest state: as #offAir, whose render has no preparation. The old
      // data can itself refuse: live answers that and still resets.
      stopLoop();
      graphic.setFrameState(false, undefined);
      try {
        show(segment.data, 'refused');
      } catch (error) {
        // Any other error ends the walk or the build here, with no reset.
        if (!isErrorOf(error, UnsupportedError)) throw error;
        segment.refusal = error;
      }
      graphic.reset();
      return undefined;
    }
    // A retake: the rest state between its takeout and the new data, the
    // new data's, as live: rest() and reset() may read it (item 346).
    let emptyAt: ResetHandle | undefined;
    if (segment.kind === 'take' && segment.update && !entered) {
      stopLoop();
      writeEnd(takeoutOf(segment));
      graphic.withData(segment.update.next, () => graphic.reset());
      retakeReset = segment.update;
      // With new data a candidate of the first kind (§7), once its take is
      // accepted: the walk empties then, back to this reset, as a start-over
      // there would have it. A take or render that refuses leaves the take
      // out of the plan, so no candidate is there, and the walk keeps its
      // program and marks across the reset (§7), so the seek's build after
      // it rewinds into a mark before the retake.
      if (JSON.stringify(segment.data) !== shown && emptiesAt(now())) {
        emptyAt = lastReset;
      }
    }
    try {
      show(segment.data);
    } catch (error) {
      // render() refusing the segment's data refuses the segment.
      if (isErrorOf(error, UnsupportedError)) {
        renderRefused = true;
        segment.refusal = error;
        return null;
      }
      throw error;
    }
    // The step a rewind entered, before its place check (§5.6, §7): a
    // refused bind is a miss; a hook that throws or refuses is a miss when a
    // target bound so far stands elsewhere than the mark has it, and a drop
    // otherwise.
    const rewound =
      entered && segment.kind === 'updateIn' && current?.rewound === true;
    let anim: Animation | undefined | null | typeof FAILED_START;
    let onAir: Placed | undefined;
    try {
      // In place: restart, keep or stop the loop, then build onAir().
      if (segment.kind === 'updateIn') {
        onAir = onAirAfterRender(segment, rewound);
      }
      anim = hookOf(segment);
    } catch (error) {
      // A seek error is never a miss (§7).
      if (isErrorOf(error, RewindMiss) || isErrorOf(error, SeekError)) {
        throw error;
      }
      if (rewound && movedSoFar(segment)) throw new RewindMiss('refused');
      throw error;
    }
    if (anim === null) {
      if (rewound && movedSoFar(segment)) throw new RewindMiss('refused');
      return refusedAfterRender(segment);
    }
    if (anim === FAILED_START) return 'cut';
    // Before the bind, which can refuse an animation the plan doesn't have.
    const answer = anim === undefined ? 'no animation' : 'an animation';
    compare(segment, hookName(segment), answer, rewound);
    if (anim !== undefined) {
      const bound = anim;
      let p: Placed | null;
      try {
        p = withDataOf(segment, () => bindIn(bound, rewound));
      } catch (error) {
        if (!cutsTakeout(segment, error)) throw error;
        bindError = error;
        return 'cut';
      }
      if (p === null && rewound) throw new RewindMiss('refused');
      // A takeout tempo can't bind (a bind error) fails (choice 5): a cut,
      // as live and as for the errors caught above. One whose function value
      // refuses (an UnsupportedError) is refused, as live and as when its
      // hook refuses: the graphic stays on air.
      if (
        p === null &&
        segment.kind === 'takeout' &&
        !isErrorOf(bindError, UnsupportedError)
      ) {
        return 'cut';
      }
      if (p === null) {
        segment.refusal = bindRefusal;
        return refusedAfterRender(segment);
      }
      placed.set(segment, p);
      placedOrder.push(segment);
    }
    // Under the update's skipAnimation, a finite onAir() at its end, once
    // in() is built and placed, as live finishes it; an endless one plays
    // on (issue 1, item 149).
    if (onAir && segment.skipAnimation && Number.isFinite(onAir.duration)) {
      programOf().finish(onAir, { at: now() });
    }
    // The retake's take is accepted: the candidate the plan will list.
    if (emptyAt) emptyBackTo(emptyAt, segment);
    if (segment.kind === 'updateIn') afterStep(segment, entered);
    // The loop is built before a skipped take is finished, as live, where
    // the queue finishes the take once its action has built both.
    if (segment.kind === 'take') startLoop(segment);
    // Skipped, or cut short before it started: at its end at once. Its first
    // value is written before, as live: an earlier step can have left the
    // target at the end value, and the end alone would change nothing.
    const skipped = segment.skip ? placed.get(segment) : undefined;
    writeSettled(skipped);
    if (segment.skip) {
      finish(segment);
      writeSettled(skipped);
    }
    return anim === undefined ? undefined : duration(anim);
  };

  /** The targets `p` animates that draw themselves. */
  const drawersOf = (p: Placed) =>
    programOf().hasDrawers
      ? programOf()
          .targetsOf(p)
          .filter((t) => drawTarget in t)
      : [];
  const drawerNumbers = new WeakMap<object, number>();
  let drawerCount = 0;
  const drawerNumber = (drawer: object) => {
    let n = drawerNumbers.get(drawer);
    if (n === undefined) drawerNumbers.set(drawer, (n = drawerCount++));
    return n;
  };
  /**
   * The end of a takeout that animates a target that draws itself, written
   * before the reset after it (item 402). Live has written the takeout by
   * then, so the reset changes the target back and it is drawn at rest. A
   * build that skipped the frames of the takeout would find the target
   * unchanged, and leave setup's picture on it. The write draws nothing.
   * A walk past the time sought leaves the takeout owed to a later build
   * instead: written there, the target would be drawn at rest for the frame,
   * which comes before the takeout's end.
   */
  const writeEnd = (takeout: Segment<T> | undefined) => {
    const p = takeout && placed.get(takeout);
    const drawers = p ? drawersOf(p) : [];
    if (!takeout || drawers.length === 0) return;
    const ahead = walking && now() > walkSeek;
    const w = active ?? current?.walk;
    if (w && !w.ends.some((e) => e.takeout === takeout)) {
      // Nothing resets after the schedule's last takeout, so the walk doesn't
      // get to its end. The build that does records it.
      const at = now();
      const shows = attempt(() => {
        const shown = programOf().presentOn(p!, at);
        return drawers.some((d) => shown.includes(d));
      });
      w.ends.push({
        at,
        takeout,
        drawers: drawers.map(drawerNumber),
        shows,
        owed: ahead || !walking,
      });
    }
    if (!ahead) fresh();
  };
  /**
   * The takeout of the retake `segment` is part of, when it was placed: the
   * last one, as the reset between the two halves comes before the take.
   */
  const takeoutOf = ({ update }: Segment<T>) => {
    const last = placedOrder.at(-1);
    return last?.update === update ? last : undefined;
  };
  /**
   * By a takeout's placement: the reset at its end, and the targets that the
   * writes before it changed and the reset did not, such as a loop's that
   * had its rest value once let go of. Live draws them before those the
   * reset changed. A build that performs the end again does both in one
   * write, in the order bound (item 447).
   */
  const settledAt = new WeakMap<
    Placed,
    { reset: ResetHandle; first: ReadonlySet<object> }
  >();
  /** While leave() resets: its takeout, and the last write before its end. */
  let leaving: { placement: Placed; write: number } | undefined;
  /**
   * After a takeout: the loop let go of, and the rest state, in the
   * takeout's on-air state and step, as live, where `#exit()` resets
   * before the graphic goes off air.
   */
  const leave = (takeout: Planned) => {
    graphic.setFrameState(takeout.onAirBefore, takeout.stepBefore);
    const released = loop || onAirs.length;
    const write = programOf().lastWrite;
    stopLoop();
    writeEnd(takeout);
    // Live writes as it lets go of the loop before the reset, so a
    // drawer the release put back gets its extra draw after the others.
    // When rebuilding across a takeout a previous frame already showed,
    // its drawers must also be put back, even if the build skipped it.
    const previousFrame = current?.previousFrame ?? -Infinity;
    if (
      programOf().hasEachWrite &&
      ((released && !placed.has(takeout)) ||
        (takeout.start <= previousFrame && previousFrame < now()))
    )
      fresh();
    const placement = placed.get(takeout);
    // `released` only limits the change to an end that lets go of something.
    // No graphic was found that is drawn differently without it.
    if (released && placement) leaving = { placement, write };
    try {
      graphic.reset();
    } finally {
      leaving = undefined;
    }
  };

  const finish = (segment: Segment<T>) => {
    const p = placed.get(segment);
    if (p) programOf().finish(p, { at: now() });
  };

  const leaves = (segment: Segment<T>) =>
    segment.kind === 'takeout' && !segment.update;

  /**
   * A checking render ran while marks were held, and no forget came since:
   * a rewind to one of those marks would start from a page the render
   * changed. The test mode throws at such a rewind.
   */
  let checkedHeld = false;
  /** Checking renders in settle() that ran while marks were held (§7). */
  let checkTaint = 0;
  /** Every mark gone: the program's history starts again. */
  const forgetMarks = () => {
    checkedHeld = false;
    if (!current) return;
    current.marks = [];
    current.markOf.clear();
  };
  /** Interned strings, so equal records share one (memory). */
  const interned = new Map<string, string>();
  const intern = (x: string) => {
    const old = interned.get(x);
    if (old !== undefined) return old;
    if (interned.size > 4096) interned.clear();
    interned.set(x, x);
    return x;
  };
  /**
   * Each parent's child positions in a pass over the bound targets
   * (`placesOf`, `stageText`), read from the first child only as far as a
   * child asked for, and kept: a pass costs, per parent it crosses, the
   * highest position asked, where a scan of the siblings per target cost
   * B²/2 for B targets under one parent, and a read of every child cost
   * the parent's children for one bound target among them (§7, "Memory":
   * a mark costs the sum of the targets bound).
   */
  type Positions = Map<
    Node,
    { of: Map<Node, number>; next: Node | null; count: number }
  >;
  const positionIn = (p: Node, n: Node, positions: Positions) => {
    let read = positions.get(p);
    if (!read) {
      read = { of: new Map(), next: p.firstChild, count: 0 };
      positions.set(p, read);
    }
    let i = read.of.get(n);
    while (i === undefined && read.next) {
      read.of.set(read.next, read.count);
      if (read.next === n) i = read.count;
      read.next = read.next.nextSibling;
      read.count++;
    }
    return i ?? -1;
  };
  /**
   * Where a target stands: its path of child positions from the stage,
   * crossing from a shadow root to its host (`s`), or `-` out of the page.
   * A shader stands where its canvas does; a disposed shader or media
   * target stands at `x`. Undefined for any other target that is not a
   * node, or a node in the page that no path joins to the stage: the rewind
   * cannot check it.
   */
  const placeOf = (
    target: object,
    positions: Positions
  ): string | undefined => {
    if (!(target instanceof Node)) {
      const el = elementOf(target);
      if (el === undefined) return undefined;
      return el === null ? 'x' : placeOf(el, positions);
    }
    if (!target.isConnected) return '-';
    const stage = graphic.stage;
    // The stage's own place is ''.
    if (target === stage) return '';
    // Under the stage or not, by its parents alone, before any position is
    // read: a node outside it (an ancestor of the stage, or one beside it)
    // would read every sibling before it at each level on its way to the
    // root, and a node under it would walk the stage's own ancestors in
    // ancestorOf().
    for (let n: Node = target; n !== stage;) {
      const p: Node | null = n.parentNode;
      if (!p) return ancestorOf(target);
      n =
        p.nodeType === 11 && (p as ShadowRoot).host
          ? (p as ShadowRoot).host
          : p;
    }
    let path = '';
    for (let n: Node = target; n !== stage;) {
      const p = n.parentNode;
      // Not reached: the walk above passed the stage.
      if (!p) return undefined;
      const i = positionIn(p, n, positions);
      if (p.nodeType === 11 && (p as ShadowRoot).host) {
        path += `${i}s.`;
        n = (p as ShadowRoot).host;
      } else {
        path += `${i}.`;
        n = p;
      }
    }
    return path;
  };
  /**
   * A target outside the stage that is one of its ancestors (the host
   * element, the document's root, crossing from a shadow root to its
   * host): `^n`, n steps up from the stage. No render makes or replaces an
   * ancestor of the stage, so it is the same object in every history
   * Undefined for any other node.
   */
  const ancestorOf = (target: Node): string | undefined => {
    let n: Node | null = graphic.stage;
    for (let up = 0; n; up++) {
      if (n === target) return `^${up}`;
      const p: Node | null = n.parentNode;
      n = p && p.nodeType === 11 ? ((p as ShadowRoot).host ?? null) : p;
    }
    return undefined;
  };
  /**
   * The places of every target bound in the program's current period, in
   * the order first bound; undefined when one cannot be checked.
   */
  const placesOf = (): string | undefined => {
    const parts: string[] = [];
    const positions: Positions = new Map();
    for (const target of programOf().targets()) {
      const place = placeOf(target, positions);
      if (place === undefined) return undefined;
      parts.push(place);
    }
    // The count first: the stage's own place is '', and one target at the
    // stage is not no target.
    return intern(`${parts.length}:${parts.join('|')}`);
  };
  /** The places of a `placesOf()` string, in the order first bound. */
  const placeList = (places: string) => {
    const colon = places.indexOf(':');
    return Number(places.slice(0, colon)) === 0
      ? []
      : places.slice(colon + 1).split('|');
  };
  /**
   * The positions (in targets()) of the bound targets out of the page;
   * undefined when one is neither a node, a disposed media target nor a
   * shader. The last two are never among them: a write reaches every
   * target that is not a node, so the rewind's first write reaches it as
   * the marking history's did.
   */
  const outOfPage = (targets: readonly object[]): number[] | undefined => {
    const out: number[] = [];
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i]!;
      if (!(t instanceof Node)) {
        if (elementOf(t) === undefined) return undefined;
        continue;
      }
      if (!t.isConnected) out.push(i);
    }
    return out;
  };
  /**
   * Right after a step: whether a bound target is neither a node, a
   * disposed media target nor a shader, or is out of the page (a shader:
   * its canvas, while it is not disposed), so the step's mark goes; the
   * first one found decides, so a dead candidate pays for no target's place
   * (§7, "Memory").
   */
  const someOut = (targets: readonly object[]): 'none' | 'out' | undefined => {
    for (const t of targets) {
      if (!(t instanceof Node)) {
        const el = elementOf(t);
        if (el === undefined) return 'none';
        if (el !== null && !el.isConnected) return 'out';
        continue;
      }
      if (!t.isConnected) return 'out';
    }
    return undefined;
  };
  /**
   * Where the program's entries since its last reset start, for the test
   * mode's comparison of the walk's marks with the build's (§7, "The test
   * mode").
   */
  let periodStart = 0;
  /**
   * The resets the history performed, so a rewind knows whether it crossed one:
   * a mark keeps the count, a rewind puts it back.
   */
  let periodCount = 0;
  /**
   * What the planning walk recorded at each on-air candidate, for the test
   * mode's comparison with the build from the load (§7, "The test mode").
   */
  type WalkRec = {
    sinceReset: number;
    out: string;
    places?: string;
    /**
     * The samples right after the step (stepSamples), hashed: the values,
     * not only where the targets stand.
     */
    fp?: number;
  };
  /**
   * A mark removed right after its step: the step's own, so the last of the
   * marks, found from the end (a search from the front visits every mark
   * kept before it, §7 "Memory").
   */
  const dropMark = (plan: Current, rec: MarkRec) => {
    plan.marks.splice(plan.marks.lastIndexOf(rec), 1);
    plan.markOf.delete(rec.segment);
  };
  /** A mark before an on-air candidate's step. */
  const markHere = (segment: Planned) => {
    const plan = current;
    if (!plan || !segment.update) return;
    if (plan.onAirOff) return;
    // The walk performing the step, or the plan's, which a build performs.
    const w = active ?? plan.walk;
    // A candidate the walk found dead: no rewind uses its mark, so a build
    // takes none; the test mode still compares it.
    if (phase !== 'plan' && mode() !== 'check' && w?.dead.has(segment)) {
      return;
    }
    // No mark at or after a key's cut-off, or after a drop: no rewind would use
    // it. In the walk the step is the next one finalize appends.
    if (w) {
      const pos = w.stepOf.get(segment) ?? w.steps.length;
      if (pos >= cutoffOf(plan, w)) {
        return;
      }
    }
    const p = programOf();
    const out = outOfPage(p.targets());
    // A target that is neither a node, a disposed media target nor a shader:
    // no mark.
    if (out === undefined) {
      return;
    }
    const mark = p.mark();
    const sinceReset = mark.entries - periodStart;
    const old = plan.markOf.get(segment);
    if (old) {
      // Performed again after a rewind to it: the same entries.
      if (old.mark.entries === mark.entries) return;
      throw new AdapterBugError('tempo: a mark taken twice at one candidate');
    }
    if (mode() === 'check') {
      // The walk's marks are a build's: the test mode compares.
      const walkRec = w?.walkRecs.get(segment);
      const outs = out.join(',');
      if (phase === 'plan') {
        w?.walkRecs.set(segment, { sinceReset, out: outs });
      } else if (walkRec && phase === 'build') {
        if (walkRec.sinceReset !== sinceReset || walkRec.out !== outs) {
          throw new Error(
            `tempo: at the update in place at ${segment.start} ms of "${graphic.descriptor.id}", the planning walk's mark (${walkRec.sinceReset} entries since the reset, out of the page: ${walkRec.out || 'none'}) is not the build's (${sinceReset}, ${outs || 'none'})${detourNote()}`
          );
        }
      }
    }
    const rec: MarkRec = {
      segment,
      mark,
      placed: placedOrder.length,
      keptOut: keptOut.length,
      periodStart,
      loop,
      // One spent by the mark's time shows nothing, released or not.
      onAirs: onAirs.filter((p) => programOf().spentAt(p) >= segment.start),
      rested,
      asked: updates.has(segment.update),
      update: updates.get(segment.update),
      out,
      places: undefined,
      period: periodCount,
    };
    plan.marks.push(rec);
    plan.markOf.set(segment, rec);
  };
  /**
   * Right after an on-air candidate's whole step (its render, the loop
   * placed again, its in()): the history that took its mark records the
   * places; a build entered there by a rewind checks them, and when a
   * target stands elsewhere the rewind is not used.
   */
  const afterStep = (segment: Planned, entered: boolean) => {
    const plan = current;
    if (!plan) return;
    const rec = plan.markOf.get(segment);
    if (mode() !== 'check') {
      // Outside the test mode only the mark needs the places: none when
      // it has gone, and none when a bound target is out of the page right
      // after the step, which the first such target decides (a dead
      // candidate's cost, §7 "Memory").
      if (!rec || (!entered && rec.places !== undefined)) return;
      if (!entered) {
        const out = someOut(programOf().targets());
        if (out !== undefined) {
          dropMark(plan, rec);
          return;
        }
      }
    }
    const places = placesOf();
    const walkRec = (active ?? plan.walk)?.walkRecs.get(segment);
    if (phase === 'plan' && walkRec) {
      walkRec.places = places;
      if (mode() === 'check') walkRec.fp = stepSamples(segment.start);
    } else if (
      mode() === 'check' &&
      !entered &&
      walkRec?.places !== undefined &&
      phase === 'build'
    ) {
      if (places !== walkRec.places) {
        throw new Error(
          `tempo: after the update in place at ${segment.start} ms of "${graphic.descriptor.id}", the bound targets stand elsewhere in the planning walk than in the build${detourNote()}`
        );
      }
      // The values too: a walk whose entries animate to other values
      // passes the places.
      if (
        walkRec.fp !== undefined &&
        stepSamples(segment.start) !== walkRec.fp
      ) {
        throw new Error(
          `tempo: after the update in place at ${segment.start} ms of "${graphic.descriptor.id}", the planning walk's page differs from the build's: the graphic keeps state its render does not rebuild (a counter in a closure, a reset() hook's write that no render removes), which the walk leaves for the build, or the walk did not perform what the build performs (an adapter bug) (see https://taktful.github.io/taktful/#/tempo-graphics/contract)${detourNote()}`
        );
      }
    }
    if (!rec) return;
    if (entered && rec.places !== undefined) {
      if (places !== rec.places) throw new RewindMiss('at');
      return;
    }
    if (rec.places !== undefined) return;
    if (places === undefined || placeList(places).includes('-')) {
      // Not checkable, or a bound target out of the page right after the
      // step: the mark goes.
      dropMark(plan, rec);
      return;
    }
    rec.places = places;
  };
  /**
   * In the step a rewind entered, before its place check: whether a target
   * bound so far stands elsewhere than the mark's places have it.
   */
  const movedSoFar = (segment: Segment<T>) => {
    const rec = current?.markOf.get(segment);
    // '' is a place (the stage's), not none.
    if (rec?.places === undefined) return true;
    const now = placesOf();
    if (now === undefined) return true;
    const want = placeList(rec.places);
    return placeList(now).some((place, i) => place !== want[i]);
  };
  /**
   * Right after an on-air candidate's step, in the walk and in every build,
   * whether the step returned or threw: a mark whose step threw or was
   * refused has no places, and no rewind can use it, so it goes at once; it
   * neither holds the program across a reset nor counts as held. In a build
   * too: a build from the load that performs a refused in() the plan placed
   * (a contract break) kept one.
   */
  const dropUnplaced = (segment: Segment<T>) => {
    const plan = current;
    const rec = plan?.markOf.get(segment);
    if (!plan || !rec || rec.places !== undefined) return;
    dropMark(plan, rec);
  };
  /**
   * In the walk, right after an on-air candidate's step: without a usable
   * mark it is dead, and does not count for where planning stops (§7).
   */
  const deadUnlessMarked = (segment: Planned) => {
    const plan = current;
    if (!plan) return;
    dropUnplaced(segment);
    if (plan.onAirOff) return;
    const w = active ?? plan.walk;
    if (w && plan.markOf.get(segment)?.places === undefined) {
      w.dead.add(segment);
      w.deadOrder.push(segment);
    }
  };
  /** The step a rewind entered is rendering: its first write reaches these. */
  let entering: ReadonlySet<object> | undefined;
  /**
   * The program back to `rec`'s mark, and the adapter's state as it was
   * there: the loop, the placed handles, the update's result.
   */
  const rewindTo = (plan: Current, rec: MarkRec) => {
    if (checkedHeld && mode() === 'check') {
      throw new AdapterBugError(
        `tempo: a rewind of "${graphic.descriptor.id}" to the update in place at ${rec.segment.start} ms after a checking render that ran while its mark was held, with no forget between (an adapter bug)`
      );
    }
    const p = programOf();
    p.rewind(rec.mark);
    while (plan.marks.length > 0 && plan.marks.at(-1) !== rec) {
      plan.markOf.delete(plan.marks.pop()!.segment);
    }
    for (const seg of placedOrder.splice(rec.placed)) placed.delete(seg);
    keptOut.length = rec.keptOut;
    loop = rec.loop;
    onAirs = rec.onAirs;
    rested = rec.rested;
    ending = undefined;
    updates = new Map(
      rec.asked && rec.segment.update ? [[rec.segment.update, rec.update]] : []
    );
    periodStart = rec.periodStart;
    plan.crossed = periodCount !== rec.period;
    periodCount = rec.period;
    // A mark is taken only at an update's second half, which the planner
    // places only after its first half was accepted, a segment since the
    // reset. `walkKept` needs no putting back: emptiesAt() reads it only
    // with no segment since the reset or at a retake's reset, and either
    // comes after a clear() or a start-over, which set it.
    segmentSinceReset = true;
    // The first write of the candidate's render reaches the targets the
    // marking history had in the page there, and only those.
    const targets = p.targets();
    const out = new Set(rec.out);
    entering = new Set(targets.filter((_, i) => !out.has(i)));
    shown = undefined;
    renderedAt = -Infinity;
    early.clear();
    placedSinceReset = true;
    plan.rewound = true;
  };

  const startOver = () => {
    const p = programOf();
    p.restore();
    p.truncate();
    forgetMarks();
    segmentSinceReset = false;
    walkKept = false;
    periodStart = 0;
    entering = undefined;
    if (current) {
      current.rewound = false;
      current.crossed = false;
    }
    placedOrder = [];
    keptOut = [];
    placed.clear();
    loop = undefined;
    onAirs = [];
    rested = undefined;
    ending = undefined;
    shown = undefined;
    updates = new Map();
    renderedAt = -Infinity;
    early.clear();
    placedSinceReset = false;
  };

  /**
   * A rewind whose targets do not stand where they stood after the step
   * (`'at'`), or a refusal in the step a rewind entered, before its place
   * check (`'refused'`).
   */
  class RewindMiss extends Error {
    readonly where: 'at' | 'refused';
    constructor(where: 'at' | 'refused') {
      super(`rewind missed (${where})`);
      this.where = where;
    }
  }

  /**
   * Back to the load data at rest, from an empty program, as load(): a
   * reset() hook runs before the render too, as live's does right after
   * setup(), so the render finds the load data's rest state and not what the
   * hook wrote while planning or at an earlier seek (item 350). The hook
   * setup() returned, as live's, not the one a later render left. Not rest():
   * the program took its writes back, and live takes them back before the
   * load's render (leaveRestAtLoad in tempo.ts), which reads the stylesheet.
   */
  const rebuild = (initial: T) => {
    startOver();
    time = LOAD_TIME;
    graphic.setFrameState(false, undefined);
    if (resetAtSetup) {
      // The render's update normally supplies the load time. A reset
      // reads first, so a retry must already draw for this seek.
      if (program?.leftFailed()) program.write(LOAD_TIME);
      graphic.withData(initial, () =>
        user(() => resetAtSetup.call(setupHooks))
      );
    }
    show(initial);
    graphic.reset();
  };

  // ------------------------------------------------------------ planning

  /** Thrown out of a walk: a render refused in `reach`, recorded. */
  const restart = Symbol('restart the planning round');
  /** Thrown out of a walk that plans on from a candidate: data not prepared. */
  const unprepared = Symbol('data not prepared');

  /** The rest state after the walk's takeout, at its end, once it is known. */
  const flush = (w: Walk, upTo: number) => {
    const takeout = w.pending;
    if (!takeout) return;
    const end = takeout.start + takeout.duration;
    if (end > upTo) return;
    w.pending = undefined;
    writeEnded(end);
    time = end;
    leave(takeout);
  };

  /** The time the seek that planned sought (the walk's bound). */
  let walkSeek = Infinity;
  /** Only while setting a schedule with ambiguous repeated failures. */
  let checkingUpdates: ReadonlyMap<number, string> | undefined;
  /**
   * A segment came since the program's last reset: with the data shown, the
   * candidate tracker of finalize, kept at run time for the walk (§7: no
   * segment between the last reset and the render). Only the walk reads
   * it, and this one and `walkKept` are kept in every history (a reset, a
   * build's segment, a start-over; a rewind sets this one, rewindTo), so a
   * walk that plans on from a build starts from the build's.
   */
  let segmentSinceReset = false;
  /** The program, and the marks, were kept across the last reset. */
  let walkKept = false;
  /** The program's latest reset, for a retake's emptying (emptyBackTo). */
  let lastReset: ResetHandle | undefined;
  /**
   * The walk is at or past a key's cut-off (or a drop): the event it
   * performs now is appended at or after `w.steps.length`.
   */
  const pastCut = (plan: Current) => {
    const w = active ?? plan.walk;
    return w !== undefined && cutoffOf(plan, w) <= w.steps.length;
  };
  /**
   * The marks at or after a key's cut-off go (§7). A mark the walk took
   * before it saw the key (the step whose render sets it, or one before the
   * plan shows that data) is never used, and would keep the walk's program
   * across every later reset. Marks are in program order, so they go from
   * the end.
   */
  const dropMarksPastCut = (plan: Current) => {
    const w = active ?? plan.walk;
    if (!w || plan.marks.length === 0) return;
    const cut = cutoffOf(plan, w);
    while (plan.marks.length > 0) {
      const rec = plan.marks.at(-1)!;
      if ((w.stepOf.get(rec.segment) ?? w.steps.length) < cut) break;
      plan.marks.pop();
      plan.markOf.delete(rec.segment);
    }
  };
  /** Whether the walk empties at a candidate of the first kind at `at`. */
  const emptiesAt = (at: number) => {
    // Only a program kept across a reset, or one that holds marks (a walk
    // planning on from a build): otherwise the walk emptied it at the
    // reset, and what it holds is the period's own (a rest animation).
    if (!walking || !current) return false;
    if (!walkKept && current.marks.length === 0) return false;
    // After the time sought, only in a whole plan or from a key's cut-off
    // on: past the cut-off no candidate counts, so the stretch plans to the
    // end, and the walk empties before every candidate of the first kind,
    // counted or not, as a whole plan's walk does, so a key gone again at
    // the reset does not keep every period after the cut-off (§7).
    if (at > walkSeek && !current.whole && !pastCut(current)) return false;
    return true;
  };
  /**
   * After a retake's accepted take, in the walk: the entries before its
   * reset go, as the live player drops them (§5.7), and the marks with
   * them; the program is then a start-over's at the take, with the reset
   * first. Only the take's placement stays placed.
   */
  const emptyBackTo = (r: ResetHandle, take: Segment<T>) => {
    walkKept = false;
    const p = programOf();
    p.dropBefore(r);
    const kept = placed.get(take);
    placed.clear();
    placedOrder = [];
    keptOut = [];
    if (kept) {
      placed.set(take, kept);
      placedOrder.push(take);
    }
    updates = new Map();
    periodStart = 1;
    forgetMarks();
  };
  /**
   * In the walk, right before the render of a candidate of the first kind
   * as finalize finds it (a render that runs with no segment since the last
   * reset, not an update's second half; a retake's take after its reset),
   * at or before the time sought, or anywhere in a whole plan: the program
   * emptied, as the walk did at every reset before marks outlived one
   * (§7). This seek's build enters at that candidate or after it, so no
   * mark before it is used, and the walk's program holds what that build's
   * would. A whole plan's walk goes past the time sought and empties at
   * every one: the build for the time sought then starts over where it
   * would have rewound into marks the walk took before the next candidate
   * of the first kind, and the program stays bounded (§7, "Memory").
   */
  const emptyAtFirstKind = (at: number) => {
    if (!emptiesAt(at)) return;
    walkKept = false;
    rested = undefined;
    ending = undefined;
    const p = programOf();
    p.restore();
    p.truncate();
    placed.clear();
    placedOrder = [];
    keptOut = [];
    updates = new Map();
    periodStart = 0;
    forgetMarks();
  };
  /**
   * A step at `at` that shows `data`, or whose update prepares it alongside
   * its first half, as live does (`next`): when one of them is failing
   * (Current's `failing`), the walk stops there, as at a step that fails
   * (item 151): it throws what `prepare()` threw, at `at`. Not once data
   * not prepared was met in the round: from there on nothing is measured.
   */
  const stopIfFailing = (w: Walk, at: number, data: T, retry = false) => {
    const failing = current?.failing;
    if (!failing || failing.size === 0 || w.unprepared.length > 0) return;
    if (!retry && w.cancelled.has(data)) return;
    const key = JSON.stringify(data);
    if (!failing.has(key)) return;
    time = at;
    w.failedUpdate = data === w.repeated;
    throw failing.get(key);
  };

  /**
   * A `prepare()` of `data` that threw `error` (a refusal never throws out
   * of planning's prepare): noted failing in `plan`, as live fails the
   * action that shows it. What the walk owns (the stage watch's error, the
   * contract's checks) is thrown on.
   */
  const noteFailing = (plan: Current, data: T, error: unknown) => {
    if (walkOwns(error)) throw error;
    plan.failing.set(JSON.stringify(data), error);
  };

  /**
   * The walk performs every data change that is not an update's (each one
   * off air: on air the planner asks update(), and its second half renders
   * the data) at its own time and in its own state, the rest state before
   * it first, as a build performs the step (§7): right after the planner
   * makes it, and before any later event the walk performs. So the walk
   * renders what a build renders, in the same order and over the same
   * program, and its marks are a build's across a period off air too. A
   * render that refuses is handled as in `reach`; data not prepared is met
   * as at a segment.
   */
  const passData = (w: Walk, upTo: number) => {
    const changes = w.planner.dataChanges;
    // The walk keeps its place by the change, not by a count (§7). The
    // planner takes back a refused second half's change (cut() pops it)
    // after the walk passed it, and pushes the next change where it stood,
    // so a count would skip that next one. Changes
    // are in `seq` order and a `seq` is never reused: the next change to
    // pass is the first with a later `seq` than the last one passed. Only
    // the tail is ever taken back, so the position is found from the hint
    // by stepping back.
    let i = Math.min(w.changesDone, changes.length);
    while (i > 0 && changes[i - 1]!.seq > w.changeSeq) i--;
    // The planner's invariant (plan.ts, cut()): only an update's own change
    // is ever taken back. The test mode checks it.
    if (
      mode() === 'check' &&
      w.changeSeq !== -Infinity &&
      changes[i - 1]?.seq !== w.changeSeq &&
      !w.changeInSegment
    ) {
      throw new AdapterBugError(
        `tempo: the planner took back a data change of "${graphic.descriptor.id}" (seq ${w.changeSeq}) that was not an update's own (an adapter bug)`
      );
    }
    w.changesDone = i;
    while (w.changesDone < changes.length) {
      const c = changes[w.changesDone]!;
      if (c.at > upTo) return;
      w.changesDone++;
      w.changeSeq = c.seq;
      w.changeInSegment = c.inSegment === true;
      if (c.inSegment || w.unprepared.length > 0) continue;
      // A later play or custom action needs what the skip cancelled.
      const retry = c.again === 'prepared';
      stopIfFailing(w, c.at, c.next, retry);
      if ((retry || !w.cancelled.has(c.next)) && !planning.known(c.next)) {
        w.unprepared.push({ data: c.next, onAir: c.onAir, step: c.step });
        if (w.resumed) throw unprepared;
        continue;
      }
      flush(w, c.at);
      writeEnded(c.at);
      time = c.at;
      const key = JSON.stringify(c.next);
      if (!segmentSinceReset && key !== shown) emptyAtFirstKind(c.at);
      graphic.setFrameState(c.onAir, c.step);
      try {
        show(c.next, c.again);
      } catch (error) {
        if (!isErrorOf(error, UnsupportedError)) {
          // Where it threw names the value, so the fallback tells two
          // values at one time apart.
          if (w.trace && w.where === undefined) {
            w.where = {
              kind: 'throw',
              iteration: w.planner.iterations,
              at: c.at,
              key,
              events: eventsOf(w.planner),
            };
          }
          throw error;
        }
        if (c.again) {
          // The recovery's refusal answers this update alone. The old
          // data stays accepted, so nothing is planned again.
          if (c.again === 'refused') planning.refuseRecovery(c, error);
          continue;
        }
        planning.refuseRender(c.next, error, c.at, w.cancelled.has(c.next));
        if (w.trace) {
          w.where = {
            kind: 'reach',
            iteration: w.planner.iterations,
            at: c.at,
            key,
            events: eventsOf(w.planner),
          };
        }
        throw restart;
      }
    }
  };

  /** A walk from the load, before its first iteration. */
  const newWalk = (): Walk => {
    const w = {} as Walk;
    const planner = planning.planner(
      (segment) => {
        passData(w, segment.start);
        stopIfFailing(w, segment.start, segment.data);
        if (segment.update)
          stopIfFailing(w, segment.start, segment.update.next);
        if (!w.cancelled.has(segment.data) && !planning.known(segment.data)) {
          w.unprepared.push({
            data: segment.data,
            onAir: segment.onAirBefore,
            step: segment.stepBefore,
          });
          if (w.resumed) throw unprepared;
        }
        // From the first data not prepared on, nothing is measured, so
        // nothing renders unprepared, and the round plans on to the end,
        // noting all of it.
        if (w.unprepared.length > 0) return 0;
        flush(w, segment.start);
        writeEnded(segment.start);
        time = segment.start;
        // A candidate of the first kind (§7): never an update's second half,
        // whose result its first half asked for; a retake's take empties
        // after its reset, in segmentStart.
        if (
          !segmentSinceReset &&
          segment.kind !== 'updateIn' &&
          segment.kind !== 'cut' &&
          !(segment.kind === 'take' && segment.update) &&
          JSON.stringify(segment.data) !== shown
        ) {
          emptyAtFirstKind(segment.start);
        }
        if (segment.kind === 'updateIn') markHere(segment as Planned);
        let length;
        try {
          length = segmentStart(segment as Planned);
        } finally {
          if (segment.kind === 'updateIn') deadUnlessMarked(segment as Planned);
        }
        if (length !== null && length !== 'cut' && segment.kind !== 'cut') {
          segmentSinceReset = true;
        }
        if (length === 'cut') {
          const at = segment.start;
          const last = w.unbound.at(-1);
          const nth = last?.at === at ? last.nth + 1 : 0;
          w.unbound.push({ at, nth, error: bindError });
        }
        if (renderRefused) {
          w.refusals.push({
            iteration: w.planner.iterations,
            at: segment.start,
            key: JSON.stringify(segment.data),
          });
        }
        if (length !== null && length !== 'cut' && leaves(segment)) {
          w.pending = segment as Planned;
        }
        return length;
      },
      (segment, at) => {
        passData(w, at);
        writeEnded(at);
        time = at;
        finish(segment);
      },
      // Before the planner asks update(), hold() or stepCount(): the page at `at`, as
      // the forward build has it there (the takeout's rest state first, a
      // data change with no segment rendered), as live, where the hook runs
      // after a write at its time. A render() that refuses is recorded,
      // and the round ends at once: the planner would ask hold() or
      // update() next, on a page the refusal left half changed.
      (at, data, state) => {
        passData(w, at);
        // The walk has already stopped at the step that brought `data` (off
        // air passData, at the data change; on air the segment's start, by
        // its update's `next`), in every case the tests reach. This stop
        // stays so that update() or hold() is never asked with failing data
        // shown, however it came.
        stopIfFailing(w, at, data);
        if (!w.cancelled.has(data) && !planning.known(data)) {
          w.unprepared.push({ data, ...state });
          if (w.resumed) throw unprepared;
        }
        if (w.unprepared.length > 0) return;
        flush(w, at);
        writeEnded(at);
        time = at;
        graphic.setFrameState(state.onAir, state.step);
        try {
          show(data);
        } catch (error) {
          if (!isErrorOf(error, UnsupportedError)) throw error;
          planning.refuseRender(data, error, at, w.cancelled.has(data));
          if (w.trace) {
            w.where = {
              kind: 'reach',
              iteration: w.planner.iterations,
              at,
              key: JSON.stringify(data),
              events: eventsOf(w.planner),
            };
          }
          throw restart;
        }
        fresh();
        // Core calls the hook directly as soon as reach returns.
        drawBefore();
      },
      (data, index, drained) => {
        if (!drained) {
          const key = checkingUpdates?.get(index);
          if (key !== undefined && key === JSON.stringify(data))
            w.repeated = data;
          return false;
        }
        // The live turn renders with undefined when a skip has already
        // aborted its prepare, even if set() already knows the value.
        if (!graphic.hooks.prepare) return false;
        w.cancelled.add(data);
        return true;
      }
    );
    const loadKey = JSON.stringify(planner.dataAt(-Infinity));
    Object.assign(w, {
      planner,
      steps: [],
      candidates: [],
      onAir: new Set(),
      resets: [],
      stepOf: new Map(),
      changeSeq: -Infinity,
      changeInSegment: false,
      changesDone: 0,
      resetSteps: [],
      segments: 0,
      tails: 0,
      changes: 0,
      shownKey: loadKey,
      placedSince: false,
      // The load shows its data before any step.
      firstShown: new Map([[loadKey, 0]]),
      cutoff: planning.keys.has(loadKey) ? 0 : Infinity,
      unresolved: new Map(),
      pending: undefined,
      unprepared: [],
      cancelled: new Set(),
      fresh: true,
      failed: undefined,
      unbound: [],
      undrawn: new Map(),
      resumed: false,
      from: { iteration: 0, segments: 0, changes: 0, steps: 0 },
      refusals: [],
      where: undefined,
      trace: false,
      dead: new Set(),
      deadOrder: [],
      live: undefined,
      walkRecs: new Map(),
      ends: [],
    } satisfies Walk);
    return w;
  };

  /** A plan's events in order, `seq` and `finishSeq` left out (§7). */
  const eventsOf = (plan: Plan<T>): string[] =>
    [
      ...plan.segments.map((s) => ({
        at: s.start,
        seq: s.seq,
        event: JSON.stringify({ ...s, seq: undefined, finishSeq: undefined }),
      })),
      ...plan.dataChanges.map((c) => ({
        at: c.at,
        seq: c.seq,
        event: JSON.stringify({ ...c, seq: undefined }),
      })),
    ]
      .sort((a, b) => a.at - b.at || a.seq - b.seq)
      .map(({ event }) => event);

  /**
   * The steps the last iteration made final, appended in the order they
   * are built: by time, and at one time in the order the actions made them,
   * as live runs them (a data change off air before a take that comes
   * after it at that time). A finish comes where the newer action cut its
   * segment short; a takeout's rest state right after its end (its finish,
   * when cut short), before whatever a later action does then. A data
   * change that an update's second half renders is not built apart: the
   * segment renders it, after the rest state of a retake's takeout. Only
   * the last segment's end can still change (a cut at a later entry's
   * time), so its finish and rest state wait until the next entry cannot
   * cut it. The candidates of §7 are found as the steps are appended, with
   * the data shown tracked as `show()` tracks it.
   */
  const finalize = (w: Walk) => {
    const { planner } = w;
    const segments = planner.segments;
    const made: Step[] = [];
    for (; w.segments < segments.length; w.segments++) {
      const segment = segments[w.segments]!;
      made.push({
        kind: 'segment',
        at: segment.start,
        seq: segment.seq,
        segment,
      });
    }
    const tailFinal = (j: number) => {
      const segment = segments[j]!;
      return (
        j < segments.length - 1 ||
        planner.done ||
        segment.superseded ||
        // By default, even after a failed step (item 151), planner.next
        // is still the failing entry's time. Any segment running past it
        // was cut there.
        // Waiting calls can precede a takeout's end without cutting
        // it. Finalize its reset before a data change at that same end.
        // An endless segment can still be cut by any later call.
        segment.start + segment.duration <=
          (planner.nextCut?.() ?? planner.next)
      );
    };
    for (; w.tails < w.segments && tailFinal(w.tails); w.tails++) {
      const segment = segments[w.tails]!;
      const end = segment.start + segment.duration;
      const cut = segment.superseded && !segment.skip;
      if (cut) {
        made.push({
          kind: 'finish',
          at: end,
          seq: segment.finishSeq!,
          segment,
        });
      }
      if (leaves(segment) && end < Infinity) {
        const after = cut ? segment.finishSeq! : segment.seq;
        made.push({ kind: 'leave', at: end, seq: after + 0.5, segment });
      }
    }
    for (; w.changes < planner.dataChanges.length; w.changes++) {
      const change = planner.dataChanges[w.changes]!;
      if (!change.inSegment) {
        made.push({ kind: 'data', at: change.at, seq: change.seq, change });
      }
    }
    if (made.length === 0) return;
    made.sort((a, b) => a.at - b.at || a.seq - b.seq);
    const last = w.steps.at(-1);
    const head = made[0]!;
    if (
      last &&
      (head.at < last.at || (head.at === last.at && head.seq < last.seq))
    ) {
      // With supersede the planner makes its events in time order (§7).
      throw new Error(
        `tempo: the planner made a step at ${head.at} ms before a final one at ${last.at} ms`
      );
    }
    for (const step of made) {
      const i = w.steps.length;
      w.steps.push(step);
      let key: string | undefined;
      switch (step.kind) {
        case 'finish':
          break;
        case 'leave':
          w.placedSince = false;
          w.resetSteps.push(i);
          break;
        case 'data': {
          key = JSON.stringify(step.change.next);
          if (!w.placedSince && key !== w.shownKey) {
            w.candidates.push(i);
            w.resets.push(i);
          }
          w.shownKey = key;
          break;
        }
        case 'segment': {
          const segment = step.segment;
          w.stepOf.set(segment, i);
          key = JSON.stringify(segment.data);
          if (segment.kind === 'cut') {
            // Rendered over the on-air placements (over the rest state after
            // a retake's refused take or render), then the reset; the data
            // is the data shown, so never a candidate.
            w.shownKey = key;
            w.placedSince = false;
            w.resetSteps.push(i);
            break;
          }
          // A retake's take renders right after its reset.
          if (segment.kind === 'take' && segment.update) {
            w.placedSince = false;
            w.resetSteps.push(i);
          }
          if (
            !w.placedSince &&
            key !== w.shownKey &&
            segment.kind !== 'updateIn'
          ) {
            w.candidates.push(i);
            w.resets.push(i);
          } else if (segment.kind === 'updateIn' && key !== w.shownKey) {
            // On air: entered by a rewind to the mark before it.
            w.candidates.push(i);
            w.onAir.add(i);
          }
          w.shownKey = key;
          w.placedSince = true;
        }
      }
      if (key !== undefined && !w.firstShown.has(key)) {
        w.firstShown.set(key, i);
        if (planning.keys.has(key)) w.cutoff = Math.min(w.cutoff, i);
        if (w.unresolved.delete(key)) w.cutoff = Math.min(w.cutoff, i);
      }
    }
  };

  /** In iterate, inside the planner's step or the walk's own events. */
  let stepping = false;
  /**
   * What the walk throws that is not a step failing as live fails its
   * action: its own restarts, errors that abort the seek,
   * and the checks of the export contract.
   */
  const walkOwns = (error: unknown): boolean =>
    error === restart ||
    error === unprepared ||
    isErrorOf(error, SeekError) ||
    isErrorOf(error, KeyedHookError) ||
    isErrorOf(error, FlagError) ||
    isErrorOf(error, RewindMiss);

  /**
   * The walk's iterations, until the plan has a candidate later than
   * `until` (never, for Infinity), or to the end of the schedule, a pending
   * rest state there performed; with `bound`, exactly that many iterations
   * in all (the fallback's first round).
   */
  const iterate = (
    plan: Current,
    w: Walk,
    until: number,
    bound?: number
  ): void => {
    walking = true;
    phase = 'plan';
    active = w;
    try {
      if (w.fresh) {
        w.fresh = false;
        rebuild(w.planner.dataAt(-Infinity));
      }
      while (!w.planner.done) {
        if (bound !== undefined && w.planner.iterations >= bound) return;
        if (bound === undefined && enough(plan, w, until)) return;
        stepping = true;
        w.planner.step();
        stepping = false;
        finalize(w);
        // The data changes the step made, at their own times (passData).
        stepping = true;
        passData(w, Infinity);
        stepping = false;
        if (
          bound === undefined &&
          w.unprepared.length === 0 &&
          !plan.whole &&
          candidateAfter(plan, w, until)
        ) {
          return;
        }
      }
      stepping = true;
      if (w.unprepared.length === 0) flush(w, Number.MAX_VALUE);
      stepping = false;
    } catch (error) {
      if (
        w.trace &&
        error !== restart &&
        error !== unprepared &&
        w.where === undefined
      ) {
        w.where = {
          kind: 'throw',
          iteration: w.planner.iterations,
          at: time,
          events: eventsOf(w.planner),
        };
      }
      // A step after the time sought that fails as live fails its action (a
      // hook that throws, a loop or an onAir() that refuses): the walk stops
      // there, and the plan covers the time before it (item 151). At or
      // before the time sought it fails the seek, as before. Not in a walk
      // that planned on from a candidate, whose throw the fallback compares
      // with a walk from the load, which then stops here.
      if (
        stepping &&
        time !== undefined &&
        time > walkSeek &&
        !w.resumed &&
        !walkOwns(error)
      ) {
        w.failed = { at: time, error };
        // The steps the failing iteration made before the step: the planner
        // makes them in time order, so all before the failure.
        finalize(w);
        return;
      }
      throw error;
    } finally {
      stepping = false;
      walking = false;
      time = undefined;
    }
  };

  /** The planner's state, the plan and the candidates dropped (§7). */
  const dropPlan = () => {
    current = undefined;
    active = undefined;
  };

  /** A checking render ran (#prepareFor), since `settle` began. */
  let checkRendered = false;
  /** One ran since `planTo` began: the page is not the walk's any more. */
  let pageChecked = false;
  /** #prepareFor over the states a stretch added, then noteHooks. */
  const settle = async (w: Walk, all = false) => {
    phase = 'plan';
    active = w;
    checkRendered = false;
    // Not the states at or after a step that failed (item 151): no seek
    // builds them, and the failing render would run again.
    const before = w.failed?.at ?? Infinity;
    const states = all
      ? statesFrom(w.planner, 0, 0, true, before)
      : statesFrom(
          w.planner,
          w.from.segments,
          w.from.changes,
          w.from.iteration === 0,
          before
        );
    let held = false;
    let refused: Refused[];
    let failed = true;
    try {
      refused = await planning.check(
        w.cancelled.size
          ? states.filter(({ data }) => !w.cancelled.has(data))
          : states
      );
      failed = false;
    } finally {
      // The walk renders every value a stretch shows, at its segment or its
      // data change, so a checking render that runs while marks are held means
      // the walk skipped a value: the adapter's bug, never a graphic's. The
      // test mode throws on it; elsewhere it changes nothing: a rewind from the
      // page it leaves is exact, and a miss there is an ordinary miss.
      held = checkRendered && !!current && current.marks.length > 0;
      if (checkRendered) pageChecked = true;
      if (held) {
        checkTaint++;
        probe()?.({ checkTaint });
        checkedHeld = true;
      }
      checkRendered = false;
      // A guard: no test reaches a failing settle with the flag set (Fable,
      // review round 2), but it reports as the render and planning checks do.
      // After a step that failed (item 151), a bad flag its render left is
      // dropped, as at the render: the failure reports its own error.
      noteAfter(failed || w.failed !== undefined, noteHooks);
    }
    if (held && mode() === 'check') {
      throw new AdapterBugError(
        `tempo: a checking render of "${graphic.descriptor.id}" ran after a stretch of planning while marks were held: the planning walk did not render a value the stretch shows (an adapter bug)`
      );
    }
    return refused;
  };

  /**
   * Rounds until the stretch settles (§7, rounds): `w` the walk to go on
   * with (`resumed` when it plans on from a candidate) or undefined for a
   * round from the load.
   */
  const rounds = async (
    plan: Current,
    until: number,
    w: Walk | undefined,
    resumed: boolean,
    seek: number
  ): Promise<Walk> => {
    for (;;) {
      plan.last.rounds++;
      if (!w) {
        w = newWalk();
        plan.walk = w;
        resumed = false;
      }
      w.resumed = resumed;
      w.trace = resumed;
      w.where = undefined;
      w.refusals = [];
      w.from = {
        iteration: w.planner.iterations,
        segments: w.planner.segments.length,
        changes: w.planner.dataChanges.length,
        steps: w.steps.length,
      };
      try {
        iterate(plan, w, plan.whole ? Infinity : until);
      } catch (error) {
        if (error === unprepared) {
          // Ends the resumed walk: the data prepared (or noted failing),
          // nothing else kept.
          const { data } = w.unprepared[0]!;
          try {
            await planning.prepare(data);
          } catch (error) {
            noteFailing(plan, data, error);
          }
          planning.journal.rollbackKeepingPrepared();
          w = undefined;
          continue;
        }
        if (resumed && !isErrorOf(error, SeekError)) {
          return fallback(plan, w, seek, { error });
        }
        if (resumed) planning.journal.rollback();
        if (error === restart) {
          w = undefined;
          continue;
        }
        dropPlan();
        throw error;
      }
      if (w.unprepared.length > 0) {
        // The first in its state, as the plan has it up to there; the rest
        // prepared only, their states a plan's that measured nothing. A
        // prepare that fails (not refuses) notes its data failing; a render
        // that fails leaves it prepared, unchecked, for the next round's
        // walk to render where it shows it, and fail there (item 151).
        const [first, ...rest] = w.unprepared;
        try {
          // The walk stops at failing data before it notes it unprepared;
          // failing data first here is a stop missed, which would make the
          // next round meet it again, and again: fail with its error.
          const key = JSON.stringify(first!.data);
          if (plan.failing.has(key)) throw plan.failing.get(key);
          phase = 'plan';
          // A checking render while marks may be held (data a refused
          // update() left unprepared, merged into the next update): no
          // build uses them, since the next round is from the load, whose
          // rebuild forgets them.
          checkRendered = false;
          await planning.check([first!], (_index, error, by) => {
            if (walkOwns(error)) return false;
            if (by === 'prepare') noteFailing(plan, first!.data, error);
            return true;
          });
          if (checkRendered && current && current.marks.length > 0) {
            checkedHeld = true;
          }
          checkRendered = false;
          for (const { data } of rest) {
            if (planning.known(data)) continue;
            if (plan.failing.has(JSON.stringify(data))) continue;
            try {
              await planning.prepare(data);
            } catch (error) {
              noteFailing(plan, data, error);
            }
          }
        } catch (error) {
          dropPlan();
          throw error;
        }
        w = undefined;
        continue;
      }
      let refused;
      try {
        refused = await settle(w);
      } catch (error) {
        if (resumed && !isErrorOf(error, SeekError)) {
          w.where = {
            kind: 'check',
            iteration: w.planner.iterations,
            at: undefined,
            key: planning.checking,
            events: eventsOf(w.planner),
          };
          return fallback(plan, w, seek, { error });
        }
        if (resumed) planning.journal.rollback();
        dropPlan();
        throw error;
      }
      if (
        resumed &&
        (w.refusals.length > 0 || refused.some((r) => r.by === 'render'))
      ) {
        return fallback(plan, w, seek, undefined, refused);
      }
      if (resumed) {
        planning.journal.drop();
        resumed = false;
        w.resumed = false;
      }
      if (refused.length > 0) {
        w = undefined;
        continue;
      }
      // 4. A key the check found left no candidate after `until`, or a
      // render there read the plan: from the load to the end.
      if (
        !w.planner.done &&
        !w.failed &&
        (plan.whole ||
          (!candidateAfter(plan, w, until) && !enough(plan, w, until)))
      ) {
        plan.whole = true;
        w = undefined;
        continue;
      }
      return w;
    }
  };

  /**
   * A render refusal or a throw in a walk that planned on from a candidate
   * (§7): the journal rolled back, the first round from the load as far as
   * the walk got compared with it, then whole planning from the load.
   */
  const fallback = async (
    plan: Current,
    walk: Walk,
    seek: number,
    /** What the walk threw, boxed: a hook may throw undefined. */
    thrown: { error: unknown } | undefined,
    checked: Refused[] = []
  ): Promise<Walk> => {
    planning.journal.rollback();
    plan.whole = true;
    plan.last.fallback = true;
    plan.last.rounds++;
    const threw = walk.where;
    const bound =
      threw && threw.kind !== 'check'
        ? threw.iteration + 1
        : walk.planner.iterations;
    const events = threw ? threw.events : eventsOf(walk.planner);
    const first = newWalk();
    plan.walk = first;
    first.trace = true;
    first.from = { ...walk.from, segments: 0, changes: 0, steps: 0 };
    // Whether the first round threw is kept apart from what it threw: a
    // hook may throw undefined.
    let firstThrew = false;
    let firstError: unknown;
    let firstChecked: Refused[] = [];
    try {
      iterate(plan, first, Infinity, bound);
    } catch (e) {
      firstThrew = true;
      firstError = e;
    }
    // A step that failed as live (item 151): the walk stopped there, as a
    // throw.
    const firstFailed = first.failed !== undefined;
    if (first.failed) {
      firstThrew = true;
      firstError = first.failed.error;
    }
    if (!firstThrew && (!threw || threw.kind === 'check')) {
      try {
        firstChecked = await settle(first, true);
      } catch (e) {
        firstThrew = true;
        firstError = e;
        first.where = {
          kind: 'check',
          iteration: first.planner.iterations,
          at: undefined,
          key: planning.checking,
          events: eventsOf(first.planner),
        };
      }
    }
    if (firstThrew && isErrorOf(firstError, SeekError)) {
      dropPlan();
      throw firstError;
    }
    const where = first.where;
    const same = threw
      ? firstThrew &&
        where !== undefined &&
        where.kind === threw.kind &&
        where.iteration === threw.iteration &&
        where.at === threw.at &&
        where.key === threw.key &&
        sameList(where.events, threw.events)
      : !firstThrew &&
        first.unprepared.length === 0 &&
        sameList(eventsOf(first.planner), events) &&
        sameList(
          first.refusals
            .filter((r) => r.iteration >= walk.from.iteration)
            .map((r) => `${r.iteration}@${r.at}:${r.key}`),
          walk.refusals.map((r) => `${r.iteration}@${r.at}:${r.key}`)
        ) &&
        sameList(
          firstChecked.map((r) => `${r.by}:${r.key}`),
          checked.map((r) => `${r.by}:${r.key}`)
        );
    // A step that failed is planned again from the load, where the walk
    // stops at it.
    const failed = firstThrew && firstError !== restart && !firstFailed;
    if (!same) {
      plan.dropped = true;
      // A throw is reported as thrown, whatever its value (a string, or
      // undefined); a refusal by a message naming it.
      const refusedWhat = threw
        ? `the render of ${threw.key} at ${threw.at} ms refused`
        : `the render of ${[...walk.refusals.map((r) => r.key), ...checked.filter((r) => r.by === 'render').map((r) => r.key)].join(', ')} refused`;
      reportDrop(
        seek,
        thrown && threw && threw.kind !== 'reach'
          ? thrown.error
          : new Error(
              `tempo: in a walk that planned on from a candidate, ${refusedWhat}, which planning "${graphic.descriptor.id}" from the load did not repeat`
            ),
        failed || firstFailed
      );
    }
    if (failed) {
      dropPlan();
      throw firstError;
    }
    // Then from the load to the end, in rounds until it settles.
    return rounds(plan, Infinity, undefined, false, seek);
  };

  const sameList = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((x, i) => x === b[i]);

  /** Planned far enough for a seek to `ms`: every step at or before it final. */
  const plannedFor = (plan: Current, ms: number) => {
    const w = plan.walk;
    if (!w) return false;
    if (w.planner.done || w.failed) return true;
    if (plan.whole) return false;
    return w.planner.covers(ms) || (w.steps.at(-1)?.at ?? -Infinity) > ms;
  };

  /**
   * The walk can stop short of a candidate, once every step at or before
   * `ms` is final: hooks after it would see, and draw, the page ahead of
   * the frame (item 385). Only with a target that draws itself: elsewhere
   * planning on costs nothing that shows, and finds the candidates that
   * later seeks go back to.
   */
  const enough = (plan: Current, w: Walk, ms: number) =>
    !plan.whole &&
    ms !== Infinity &&
    programOf().hasDrawers &&
    w.planner.covers(ms);

  /**
   * Planning in stretches (§7): a seek to a time the plan does not cover
   * plans on, a stretch at a time.
   */
  const planTo = async (ms: number) => {
    if (!current || current.version !== graphic.scheduleVersion) {
      current = {
        version: graphic.scheduleVersion,
        walk: undefined,
        cursor: undefined,
        previousFrame: -Infinity,
        framed: new Set(),
        handed: false,
        start: -1,
        base: -1,
        marks: [],
        markOf: new Map(),
        onAirOff: false,
        rewound: false,
        crossed: false,
        dropped: false,
        // A plan whose knowledge has the read note plans whole from its
        // first stretch; so does the reference.
        whole:
          checkingUpdates !== undefined ||
          planning.read ||
          planningModeOf(graphic.renderCharacteristics) === 'whole',
        // Include speculative prepares of waiting patches. As with a
        // failure found here, a new plan after a failed seek tries again.
        failing: planning.takeFailures(),
        last: { from: 'load', fallback: false, rounds: 0 },
      };
    }
    const plan = current;
    sought = plan;
    if (plannedFor(plan, ms)) return;
    walkSeek = ms;
    pageChecked = false;
    let w = plan.walk;
    let resumed = false;
    if (w) {
      // 1. The build brought to the last planned step's time; the walk
      // takes its page from it.
      const at = w.steps.at(-1)?.at ?? LOAD_TIME;
      while (build(plan, at) === 'again');
      resumed = plan.start >= 0;
      if (resumed) planning.journal.open();
    }
    plan.last = {
      from: !w ? 'load' : resumed ? 'candidate' : 'build',
      fallback: false,
      rounds: 0,
    };
    probe()?.({ walking: true });
    try {
      w = await rounds(plan, ms, w, resumed, ms);
    } catch (error) {
      // Whatever a resumed walk found stays tentative, and the next seek
      // plans from the load: the planner's state, the plan and the
      // candidates dropped (§7), whichever way the error escaped.
      if (planning.journal.isOpen) planning.journal.rollback();
      dropPlan();
      throw error;
    } finally {
      phase = undefined;
      active = undefined;
    }
    if (current !== plan) return;
    // 5. A takeout whose rest state is a step: the build performs it.
    const { pending } = w;
    if (w.pending && w.planner.segments.lastIndexOf(w.pending) < w.tails) {
      w.pending = undefined;
    }
    const p = probe();
    if (p) {
      p({ candidates: countOf(plan, w) });
      const walk = w;
      p({ planned: () => plannedSoFar(plan, walk) });
    }
    plan.cursor = undefined;
    // A walk that stopped at `ms` (`enough`) leaves the page a build to `ms`
    // would: the build goes on from it. Built from the load again, a
    // forward export would replay the graphic for every stretch.
    const last = w.steps.at(-1);
    // The rest state just taken off the walk is the build's to perform.
    const rests = pending && last?.kind === 'leave' && last.segment === pending;
    const performed = rests ? w.steps.at(-2) : last;
    if (
      mode() !== 'check' &&
      enough(plan, w, ms) &&
      !w.pending &&
      (!pending || rests) &&
      !w.failed &&
      !pageChecked &&
      w.unprepared.length === 0 &&
      w.tails === w.segments &&
      (performed?.at ?? -Infinity) <= ms
    ) {
      plan.cursor = w.steps.length - (rests ? 1 : 0);
      plan.handed = true;
      plan.start = -1;
      plan.base = fromLoad() ? -1 : resetAt(plan, w, ms, owedFrom(w, ms));
    }
  };

  /** See PlannedSoFar. */
  const plannedSoFar = (plan: Current, w: Walk): PlannedSoFar => ({
    // First: `candidates` below reads the walk's list, which takes in
    // `deadOrder`.
    records: {
      dead: w.dead.size,
      deadOrder: w.deadOrder.length,
      walkRecs: w.walkRecs.size,
    },
    steps: w.steps.map((step) => ({
      kind: step.kind,
      at: step.at,
      event: JSON.stringify(
        step.kind === 'data'
          ? { ...step.change, seq: undefined }
          : step.kind === 'segment'
            ? {
                ...step.segment,
                seq: undefined,
                finishSeq: undefined,
                duration: undefined,
                superseded: undefined,
              }
            : {
                kind: step.segment.kind,
                start: step.segment.start,
                end: step.segment.start + step.segment.duration,
              }
      ),
    })),
    candidates: listOf(plan, w)
      .slice(0, countOf(plan, w))
      .map((c) => w.steps[c]!.at),
    covered: Math.max(w.planner.covered, w.steps.at(-1)?.at ?? -Infinity),
    whole: plan.whole,
    done: w.planner.done,
    ...plan.last,
  });

  /**
   * The plan of the running seek, also once a failure has dropped it. The
   * seek clears it as it ends, so a dropped plan isn't kept.
   */
  let sought: Current | undefined;
  /** The failed takeouts of the schedule `version` logged, by time and `nth`. */
  let reported = { version: -1, keys: new Set<string>() };
  /**
   * Logs the error of each takeout that could not start at or before `ms`,
   * as live logs it. Seeks answer 200 past the cut (or the refusal of the
   * old data's render), and no action asked for an automatic takeout, so
   * the log is all an export shows of it. Once for each such takeout of a
   * schedule, when a seek ends, drawn or failed. Not where the takeout is
   * planned: planning runs ahead of the seek, and a round may be planned
   * again. Nor kept with the plan, which a failed seek drops.
   */
  const reportUnbound = ({ version, walk }: Current, ms: number) => {
    if (reported.version !== version) reported = { version, keys: new Set() };
    for (const { at, nth, error } of walk?.unbound ?? []) {
      if (at > ms) break;
      const key = `${at} ${nth}`;
      if (reported.keys.has(key)) continue;
      reported.keys.add(key);
      console.error(
        `tempo: the takeout() animation of "${graphic.descriptor.id}" could not start at ${at} ms; export takes it off air there:`,
        error
      );
    }
  };

  /**
   * Logs each draw error at or before `ms`, as live reports it: when a seek
   * first reaches it, since planning runs ahead. Once per schedule for each
   * message, as a target that can't be drawn fails at every write. Not the
   * error the seek itself answers with, whose message is `answered`. Only the
   * message is kept then: an error holds what its stack and cause hold.
   */
  const reportUndrawn = (
    { version, walk }: Current,
    ms: number,
    answered: string | undefined
  ) => {
    const logged = loggedFor(version);
    for (const [message, { at, error, left }] of walk?.undrawn ?? []) {
      if (at > ms || message === answered) continue;
      walk!.undrawn.delete(message);
      if (logged.has(message)) continue;
      logged.add(message);
      const where = left
        ? `as the seek to ${at} ms started over`
        : at === LOAD_TIME
          ? 'at the load'
          : `at ${at} ms`;
      console.error(
        `tempo: a target of "${graphic.descriptor.id}" failed to draw ${where}; export plays on, as real time does:`,
        error
      );
    }
  };

  /** The step built; for a segment, segmentStart's answer. */
  const perform = (step: Step, entered: boolean) => {
    writeEnded(step.at);
    time = step.at;
    switch (step.kind) {
      case 'segment': {
        const length = segmentStart(step.segment, entered);
        // As the walk's segment callback keeps it.
        if (
          length !== null &&
          length !== 'cut' &&
          step.segment.kind !== 'cut'
        ) {
          segmentSinceReset = true;
        }
        return length;
      }
      case 'finish':
        finish(step.segment);
        return undefined;
      case 'leave':
        leave(step.segment);
        return undefined;
      case 'data':
        // In the state it changes in, not after later actions at its time.
        graphic.setFrameState(step.change.onAir, step.change.step);
        // The data shown rendered again, as live renders it (`again`: after
        // an update off air whose render refused; the play or custom
        // action after it or a cut, which prepares it again).
        if (step.change.again) {
          try {
            show(step.change.next, step.change.again);
          } catch (error) {
            // As the walk: a refusal there leaves the data as it is.
            if (!isErrorOf(error, UnsupportedError)) throw error;
          }
          return undefined;
        }
        show(step.change.next);
        return undefined;
    }
  };

  /** Outside tests (no probe, no test mode), a drop warns once per plan. */
  const reportDrop = (at: number, error: unknown, loadThrew: boolean) => {
    const p = probe();
    p?.({ dropped: { at, error, loadThrew } });
    if (!p && !mode()) {
      console.warn(
        `tempo: "${graphic.descriptor.id}" broke the render contract after a start-over at ${at} ms; export builds it from the load for the rest of this schedule (see https://taktful.github.io/taktful/#/tempo-graphics/contract):`,
        error
      );
    }
  };

  /**
   * 'check': the stage written at `t`, as text (shadow trees included,
   * declarations sorted), for the detour's comparison.
   */
  const stageText = (t: number) => {
    programOf().write(t);
    const out: string[] = [];
    const walk = (n: Node) => {
      if (n.nodeType === 3) {
        out.push(JSON.stringify(n.textContent));
        return;
      }
      if (n.nodeType !== 1) return;
      const el = n as Element;
      const attributes = [...el.attributes]
        .filter((a) => a.name !== 'style')
        .map((a) => `${a.name}=${a.value}`)
        .sort()
        .join(' ');
      const style = (el.getAttribute('style') ?? '')
        .split(';')
        .map((d) => d.trim())
        .filter(Boolean)
        .sort()
        .join(';');
      out.push(`<${el.tagName}[${attributes}]{${style}}`);
      if (el.shadowRoot) {
        out.push('#s');
        for (const c of el.shadowRoot.childNodes) walk(c);
        out.push('/s');
      }
      for (const c of el.childNodes) walk(c);
      out.push('>');
    };
    // The stage itself too, its attributes and inline style with its
    // children: a target animated by tempo or written by a hook.
    const stage = graphic.stage as Node;
    if (stage.nodeType === 1) walk(stage);
    else for (const c of stage.childNodes) walk(c);
    // Bound targets outside the stage (an ancestor's CSS variable, a node
    // beside the graphic): their own inline style, which the walk above
    // does not reach.
    const positions: Positions = new Map();
    for (const target of programOf().targets()) {
      if (!(target instanceof Element) || !target.isConnected) continue;
      const place = placeOf(target, positions);
      if (place !== undefined && !place.startsWith('^')) continue;
      out.push(`${place ?? '?'}{${styleText(target)}}`);
    }
    return out.join('');
  };
  /** An element's inline declarations, sorted. */
  const styleText = (el: Element) =>
    (el.getAttribute('style') ?? '')
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .sort()
      .join(';');
  /** A 53-bit hash of a string (cyrb53), so a record keeps a number. */
  const hash = (s: string) => {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  };
  /**
   * 'check': the stage right after step `i`, at its time and inside the
   * interval after it (a quarter, half and all of the way to the next step,
   * or to `until`, or 1000 ms on after the last step), so an animation's
   * destination is compared, not only its start. The page is
   * written back at the step's time after.
   */
  const sampleAfter = (w: Walk, i: number, until?: number) => {
    const t0 = w.steps[i]!.at;
    const next = w.steps[i + 1]?.at;
    const end = until ?? (next !== undefined && next > t0 ? next : t0 + 1000);
    const parts = [t0, t0 + (end - t0) / 4, t0 + (end - t0) / 2, end].map(
      stageText
    );
    programOf().write(t0);
    return hash(parts.join('\n'));
  };
  /**
   * 'check': the stage right after an on-air candidate's step, at its time and
   * 250, 500 and 1000 ms on, hashed, for the comparison of the walk's marks
   * with the build's. Fixed offsets, since in the walk the next step is not
   * known yet; nothing after the step is in the program in either history, so
   * the samples are the program's from the step on. The page is written back at
   * `t0` after.
   */
  const stepSamples = (t0: number) => {
    const parts = [t0, t0 + 250, t0 + 500, t0 + 1000].map(stageText);
    programOf().write(t0);
    return hash(parts.join('\n'));
  };
  /** In a detour (or its recovery): no detour inside it. */
  let detouring = false;
  /** The test mode's last rewind, for the messages after it. */
  let detoured: { at: number; to: number } | undefined;
  const detourNote = () =>
    detoured
      ? ` (the test mode rewound this build after the step at ${detoured.at} ms to the update in place at ${detoured.to} ms, and it went on from there)`
      : '';
  /**
   * 'check' (the test mode): the rewind export would make, made
   * in a forward build. The build rewinds to `recK`, performs the steps to
   * `j` again, and compares the samples after every on-air candidate's step
   * in between, and after `j`'s (to `until` when given), with what it
   * recorded on its way. A miss, or a refusal in the rewound step, is no
   * violation: the build goes again from the load to `j`. A difference
   * names the graphic.
   */
  const detourFrom = (
    plan: Current,
    w: Walk,
    j: number,
    recK: MarkRec,
    until?: number
  ) => {
    const posK = w.stepOf.get(recK.segment);
    if (posK === undefined || recK.fp === undefined) return false;
    // The budget first: the steps this rewind replays. A rewind it skips
    // costs nothing more.
    const length = j - posK + 1;
    if (budget.credit < length) {
      budget.skipped++;
      return false;
    }
    budget.credit -= length;
    budget.charged += length;
    const atK = w.steps[posK]!.at;
    const atJ = w.steps[j]!.at;
    // What the build recorded on its way, by segment: only the steps the
    // rewind replays, which its budget paid for. The rewind drops their
    // marks; those before `posK` stay.
    const recorded = new Map<Segment<T>, number>();
    for (let i = posK; i <= j; i++) {
      const s = w.steps[i]!;
      if (s.kind !== 'segment') continue;
      const fp = plan.markOf.get(s.segment)?.fp;
      if (fp !== undefined) recorded.set(s.segment, fp);
    }
    const fpJ = sampleAfter(w, j, until);
    const differs = (t: number) =>
      new Error(
        `tempo: a rewind to the update in place at ${atK} ms of "${graphic.descriptor.id}", made by the test mode after the step at ${atJ} ms, draws other than the build after the step at ${t} ms: the graphic keeps state from a later event that its render does not rebuild, an in() reads what a later update changed, or an in() reads an element kept from before the render that the render may replace (see https://taktful.github.io/taktful/#/tempo-graphics/checkpoints)`
      );
    detouring = true;
    try {
      rewindTo(plan, recK);
      for (let i = posK; i <= j; i++) {
        const s = w.steps[i]!;
        performing = s;
        budget.replayed++;
        const inPlace = s.kind === 'segment' && s.segment.kind === 'updateIn';
        if (inPlace) {
          time = s.at;
          markHere(s.segment);
        }
        // Keep a message even on plain objects, as before. A revoked
        // Proxy may throw on the read or the conversion.
        const detail = (threw: unknown) => {
          try {
            return String((threw as Error)?.message ?? threw);
          } catch {
            return thrownMessage(threw);
          }
        };
        const refusedAtK = (threw?: unknown) =>
          new Error(
            `tempo: a rewind to the update in place at ${atK} ms of "${graphic.descriptor.id}", made by the test mode after the step at ${atJ} ms, was refused${threw === undefined ? '' : ' (it threw: ' + detail(threw) + ')'} at that update with the bound targets where they stood: the render or a hook depends on state from a later event, or an in() reads an element kept from before the render that the render may replace (see https://taktful.github.io/taktful/#/tempo-graphics/checkpoints)`
          );
        let answer;
        try {
          if (i === posK) {
            // A throw is named as a refusal is, not let out raw.
            try {
              answer = perform(s, true);
            } catch (error) {
              if (isErrorOf(error, RewindMiss) || isErrorOf(error, SeekError)) {
                throw error;
              }
              throw refusedAtK(error ?? 'undefined');
            }
          } else answer = perform(s, false);
        } finally {
          if (inPlace) dropUnplaced(s.segment);
        }
        if (i === posK && (answer === null || answer === 'cut')) {
          throw refusedAtK();
        }
        if (inPlace && i !== j) {
          const rec = plan.markOf.get(s.segment);
          const want = recorded.get(s.segment);
          if (rec && rec.places !== undefined && want !== undefined) {
            if (sampleAfter(w, i) !== want) throw differs(s.at);
            rec.fp = want;
          }
        }
      }
      if (sampleAfter(w, j, until) !== fpJ) throw differs(atJ);
      const sj = w.steps[j]!;
      if (sj.kind === 'segment') {
        const rec = plan.markOf.get(sj.segment);
        const want = recorded.get(sj.segment);
        if (rec && want !== undefined) rec.fp = want;
      }
      detoured = { at: atJ, to: atK };
    } catch (error) {
      if (!isErrorOf(error, RewindMiss)) throw error;
      // Not a violation: back to `j` from the load.
      // The build from the load after a miss is paid from the budget too.
      budget.credit -= j + 1;
      budget.charged += j + 1;
      // That build retakes the marks before `posK` too: their fingerprints,
      // still on the marks the rewind kept, go with the others (paid by the
      // same j + 1).
      for (const rec of plan.marks) {
        if (rec.fp !== undefined && !recorded.has(rec.segment)) {
          recorded.set(rec.segment, rec.fp);
        }
      }
      entering = undefined;
      rebuild(w.planner.dataAt(-Infinity));
      for (let i = 0; i <= j; i++) {
        const s = w.steps[i]!;
        performing = s;
        if (isFirstKind(plan, w, i)) forgetMarks();
        budget.replayed++;
        if (s.kind === 'segment' && s.segment.kind === 'updateIn') {
          time = s.at;
          markHere(s.segment);
        }
        try {
          perform(s, false);
        } finally {
          if (s.kind === 'segment' && s.segment.kind === 'updateIn') {
            dropUnplaced(s.segment);
          }
        }
      }
      for (const rec of plan.marks) {
        const want = recorded.get(rec.segment);
        if (want !== undefined) rec.fp = want;
      }
      detoured = undefined;
    } finally {
      detouring = false;
    }
    return true;
  };
  /**
   * The test mode's budget: every step its builds perform
   * forward earns BUDGET steps of replay; each of its rewinds, and the
   * build from the load after a miss in one, spends the steps it replays.
   * A rewind the credit cannot pay is skipped. `long` is the step distance
   * of the last longer rewind of the period, `tails` the length of the
   * last end-of-seek tail checked from each mark.
   */
  const BUDGET = 3;
  const budget = {
    credit: 0,
    /**
     * What the rewinds were charged, each whole before it runs (and the
     * build from the load after a miss in one); `replayed`, the steps they
     * performed.
     */
    charged: 0,
    replayed: 0,
    /** Rewinds the credit could not pay, reported. */
    skipped: 0,
    long: 0,
    /** By the mark's segment, so a build from the load does not repeat it. */
    tails: new WeakMap<Segment<T>, number>(),
  };
  /** The on-air candidates whose rewinds the test mode made. */
  const tested = new WeakSet<Segment<T>>();
  /**
   * 'check', after the on-air candidate at step `j`: a rewind to the mark
   * before it; and a longer one to the period's first mark, first at the
   * period's 4th mark, then at the first candidate at least twice as many
   * steps from the first mark as the last longer rewind went (§7, "The
   * test mode": state from further ahead; the distances double, so the
   * longer rewinds replay at most about twice the period's steps).
   */
  const detour = (plan: Current, w: Walk, j: number) => {
    const step = w.steps[j]!;
    if (step.kind !== 'segment' || step.segment.kind !== 'updateIn') return;
    const recJ = plan.markOf.get(step.segment);
    if (!recJ || recJ.places === undefined) return;
    recJ.fp = sampleAfter(w, j);
    // Once per candidate per plan: a stretch's build from the load performs
    // the same history again, and the same rewinds would replay it again.
    if (tested.has(step.segment)) {
      return;
    }
    // Tested only when its rewinds ran: one the budget skipped is made
    // again in a later build from the load.
    const skippedBefore = budget.skipped;
    // The step's own mark, the last: found from the end.
    const index = plan.marks.lastIndexOf(recJ);
    if (index > 0) detourFrom(plan, w, j, plan.marks[index - 1]!);
    const first = plan.marks[0];
    const pos0 = first && w.stepOf.get(first.segment);
    if (index === 0) budget.long = 0;
    if (
      index >= 3 &&
      first?.fp !== undefined &&
      pos0 !== undefined &&
      j - pos0 >= 2 * budget.long
    ) {
      if (detourFrom(plan, w, j, first)) budget.long = j - pos0;
    }
    if (budget.skipped === skippedBefore) tested.add(step.segment);
  };
  /**
   * 'check', at the end of a seek that performed steps: a rewind to the
   * latest mark at or before the last step performed, and the steps to it
   * again, compared up to the time sought, so the events after the last
   * candidate are compared too.
   */
  const detourEnd = (plan: Current, w: Walk, ms: number) => {
    const j = (plan.cursor ?? 0) - 1;
    if (j < 0) return;
    for (let k = plan.marks.length - 1; k >= 0; k--) {
      const rec = plan.marks[k]!;
      const pos = w.stepOf.get(rec.segment);
      if (pos === undefined || pos > j || rec.fp === undefined) continue;
      // A tail checked from this mark before is checked again only once it
      // is twice as long.
      const tail = j - pos + 1;
      const last = budget.tails.get(rec.segment);
      if (last !== undefined && tail < 2 * last) {
        return;
      }
      if (detourFrom(plan, w, j, rec, Math.max(ms, w.steps[j]!.at))) {
        budget.tails.set(rec.segment, tail);
      }
      return;
    }
  };

  /** A reset step strictly between positions `a` and `b` (a = -1: the load). */
  const resetBetween = (w: Walk, a: number, b: number) => {
    const list = w.resetSteps;
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (list[mid]! <= a) low = mid + 1;
      else high = mid;
    }
    return low < list.length && list[low]! < b;
  };
  /** A miss: counted, reported, and the on-air candidates off. */
  const missed = (
    plan: Current,
    w: Walk,
    cause: 'at' | 'refused',
    at: number
  ) => {
    entering = undefined;
    // Free, with the on-air candidates left on (§5.6): a rewind that crossed
    // a reset into an earlier period, when the start-over it causes enters
    // that period (no reset step between the latest candidate of the first
    // kind at or before the time sought and the mark), so it replays only
    // that period, as it would have with the marks forgotten at the reset.
    // No miss is free for a checking render: none runs while marks are held.
    const free = plan.crossed && !resetBetween(w, plan.base, plan.start);
    if (!free) {
      plan.onAirOff = true;
      // No one reads the dead candidates now, nor does the walk add any.
      w.dead.clear();
      w.deadOrder.length = 0;
      w.live = undefined;
    }
    plan.crossed = false;
    plan.rewound = false;
    forgetMarks();
    probe()?.({ entered: { at, how: 'missed', cause, free } });
  };

  /** What a read of the plan first seen in a build inside user code throws. */
  class ReadError extends Error {}

  /**
   * The build brought to `ms` (steps 1 and 2 of a seek): from the latest
   * candidate at or before it, or forward from the cursor. `'again'` when a
   * read of the plan first seen in it made the plan whole: plan on to the
   * end, and build again.
   */
  const build = (plan: Current, ms: number): 'ok' | 'again' => {
    const w = plan.walk!;
    const check = mode() === 'check';
    const before = phase;
    phase = 'build';
    let drop: { error: unknown } | undefined;
    oweAgain(plan, w, ms);
    try {
      for (;;) {
        // 1. The latest candidate at or before ms; -1, the load. 'check'
        // builds from the load, and checks the candidates it passes.
        // The latest start-over candidate at or before ms (-1, the load),
        // and the latest on-air one after it that has a mark.
        const replay = held(w, ms);
        const load = replay || fromLoad();
        const last = owedFrom(w, ms);
        const s = load ? -1 : resetAt(plan, w, ms, last);
        const passed = plan.cursor === undefined ? [] : passedOwed(plan, w, ms);
        let entered = -1;
        try {
          if (
            plan.cursor === undefined ||
            renderedAt > ms ||
            s !== plan.base ||
            replay ||
            reorders(w, ms) ||
            // Forward again over takeouts this build has performed, or back
            // to between two of them.
            !endsAgain(plan, passed, ms)
          ) {
            builtAt = -Infinity;
            const r = load ? undefined : markAt(plan, w, ms, s, last);
            plan.cursor = undefined;
            if (r) {
              // A rewind: the program as it was before the candidate.
              plan.start = r.pos;
              plan.base = s;
              rewindTo(plan, r.rec);
              probe()?.({ entered: { at: w.steps[r.pos]!.at, how: 'rewind' } });
              plan.cursor = r.pos;
              entered = r.pos;
            } else {
              // The start first: a build from the load whose render or
              // reset throws is not a drop from the previous start.
              plan.start = s;
              plan.base = s;
              detoured = undefined;
              if (s < 0) {
                rebuild(w.planner.dataAt(-Infinity));
                plan.cursor = 0;
              } else {
                startOver();
                plan.cursor = s;
                entered = s;
              }
              probe()?.({
                entered: {
                  at: s < 0 ? LOAD_TIME : w.steps[s]!.at,
                  how: s < 0 ? 'load' : 'start-over',
                },
              });
            }
          } else if (programOf().hasDrawers) {
            // Forward again over a reset this build has performed: written at
            // its time first, which is when a drawer it puts back is drawn.
            const at = resetAhead(plan, w, ms);
            if (at !== undefined) programOf().write(at);
          }
          // 2. Build forward.
          const rebuilding =
            check && plan.cursor === 0 && programOf().hasDrawers;
          let performedAny = false;
          while (
            plan.cursor < w.steps.length &&
            w.steps[plan.cursor]!.at <= ms
          ) {
            const i: number = plan.cursor++;
            const step = w.steps[i]!;
            // When the test mode rebuilds a forward seek, include the last
            // frame between events. Otherwise a loop back at the same value
            // can lose the change (and its draw time) at the next event.
            // An animation's end is written in order with it, before or after.
            if (
              rebuilding &&
              i > 0 &&
              w.steps[i - 1]!.at < plan.previousFrame &&
              plan.previousFrame < step.at
            ) {
              writeEnded(plan.previousFrame);
              programOf().write(plan.previousFrame);
            }
            writeEnded(step.at);
            performing = step;
            performedAny = true;
            if (check) {
              budget.credit += BUDGET;
            }
            // 'check' builds from the load and never starts over: at a
            // candidate of the first kind it forgets its marks, so its
            // rewinds never cross one, as export's never do (§7).
            if (check && !detouring && isFirstKind(plan, w, i)) {
              forgetMarks();
            }
            if (step.kind === 'segment' && step.segment.kind === 'updateIn') {
              time = step.at;
              markHere(step.segment);
            }
            checking =
              check && isCandidate(plan, w, i)
                ? { at: step.at, ran: false, onAir: w.onAir.has(i) }
                : undefined;
            let answer;
            try {
              answer = perform(step, i === entered);
            } finally {
              // A step that threw leaves its mark without places too.
              if (step.kind === 'segment' && step.segment.kind === 'updateIn') {
                dropUnplaced(step.segment);
              }
            }
            if (checking && !checking.ran) {
              throw new Error(
                `tempo: the candidate at ${step.at} ms of "${graphic.descriptor.id}" did not render`
              );
            }
            checking = undefined;
            if (check && !detouring && answer !== null && answer !== 'cut') {
              detour(plan, w, i);
            }
            // Refused though the plan placed it: left out in a build from
            // the load, as before; a drop after a start-over.
            if (
              plan.start >= 0 &&
              step.kind === 'segment' &&
              (answer === null || answer === 'cut')
            ) {
              throw new Error(
                `tempo: the ${step.segment.kind} of "${graphic.descriptor.id}" at ${step.at} ms, which the plan placed, was refused after a start-over`
              );
            }
            if (buildRead) break;
          }
          if (check && !detouring && performedAny && !buildRead) {
            detourEnd(plan, w, ms);
          }
          if (check) {
            probe()?.({
              testMode: {
                charged: budget.charged,
                replayed: budget.replayed,
                skipped: budget.skipped,
              },
            });
          }
          // A read first seen in this build, at a step or in its start.
          if (buildRead) {
            const read = buildRead;
            buildRead = undefined;
            if (read.drop) {
              throw new ReadError(
                `tempo: ${read.event} of "${graphic.descriptor.id}" read graphic.planned() or stateAt(), which planning had not seen: whether a hook, a render or a bind reads the plan must depend on its data alone`
              );
            }
            // Not a drop: the plan made whole, the build again.
            plan.cursor = undefined;
            if (drop) reportDrop(ms, drop.error, false);
            return 'again';
          }
        } catch (error) {
          checking = undefined;
          if (isErrorOf(error, RewindMiss)) {
            // Not a drop: the seek starts over, and the plan's on-air
            // candidates are off, so a forward export misses at most once.
            missed(
              plan,
              w,
              error.where,
              plan.start >= 0 ? w.steps[plan.start]!.at : ms
            );
            plan.cursor = undefined;
            // A read of the plan first seen in the rewound step, before the
            // miss: the read wins. Whether a step reads the
            // plan depends on its data alone, so the walk, which performed
            // the step, would have seen it; one first seen here proves a
            // break whatever the page, and is a drop, as without the miss.
            // The plan is made whole and built again from the load.
            if (buildRead) {
              const read = buildRead;
              buildRead = undefined;
              if (read.drop) {
                plan.dropped = true;
                reportDrop(
                  ms,
                  new ReadError(
                    `tempo: ${read.event} of "${graphic.descriptor.id}" read graphic.planned() or stateAt(), which planning had not seen: whether a hook, a render or a bind reads the plan must depend on its data alone`
                  ),
                  false
                );
              }
              return 'again';
            }
            continue;
          }
          if (drop) {
            // The build from the load after a drop threw as well: its
            // load render, its reset or a step.
            reportDrop(ms, drop.error, true);
            throw error;
          }
          // A build from the load throws as before, and a seek error
          // always ends the seek: neither is a drop.
          if (plan.start < 0 || isErrorOf(error, SeekError)) {
            throw error;
          }
          // A drop: the same seek builds from the load, and the plan's
          // candidates are off.
          plan.dropped = true;
          plan.cursor = undefined;
          if (isErrorOf(error, ReadError)) {
            // The plan made whole first, then built from the load.
            reportDrop(ms, error, false);
            return 'again';
          }
          drop = { error };
          continue;
        }
        if (drop) reportDrop(ms, drop.error, false);
        return 'ok';
      }
    } catch (error) {
      // Built again, from a start-over, by the next seek.
      plan.cursor = undefined;
      throw error;
    } finally {
      checking = undefined;
      performing = undefined;
      time = undefined;
      phase = before;
    }
  };

  /**
   * After a seek's draw, in its turn (§7, "The seek check", step 1): the
   * verdicts captured for the keyed canvases, or undefined.
   */
  const checkCanvases = () =>
    checkCanvasesNow(graphic.stage, graphic.descriptor.id);

  /**
   * After a seek's draw, with the check on (item 150, keptCheck): a seek to `ms` fails
   * when an update before `ms` kept a loop (keptOut), still none of the
   * loop's targets is in the page, and at `ms` the loop has a contribution
   * on one of them (Program.presentOn()). No value is compared: a loop that
   * would show the value the new elements show is reported too. The frame
   * at the update's own time is not checked.
   */
  const checkKeptLoops = (ms: number) => {
    for (const { loop: kept, at } of keptOut) {
      if (!(ms > at)) continue;
      const p = programOf();
      const on = p.presentOn(kept, ms);
      if (on.length === 0) continue;
      const targets = p.targetsOf(kept);
      if (!targets.every(notShown)) continue;
      const names = on.map(keptName);
      const list =
        names.length > 4
          ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more`
          : names.join(', ');
      const id = graphic.descriptor.id;
      const see =
        'See https://taktful.github.io/taktful/#/tempo-graphics/stage-watch.';
      // Its targets are elements, disposed media targets and shaders
      // (notShown).
      const elements = targets.some((t) => t instanceof Element);
      if (elements && targets.every((t) => t instanceof Element)) {
        throw new KeptLoopError(
          `tempo: at ${ms} ms the whileOnAir() loop of "${id}" is animating ${list}, and none of the elements it animates is in the page: the update in place at ${at} ms kept the loop (whileOnAir: 'keep'), and after its render() none of them was in the page. ` +
            "Leave whileOnAir out (or 'restart') to build the loop again over the new elements, or have render() keep those elements. " +
            see
        );
      }
      const parts = [
        elements && 'each element it animates was out of the page',
        targets.some((t) => mediaOf(t) !== undefined) &&
          'each media target it animates was disposed',
        targets.some((t) => shaderCanvasOf(t) !== undefined) &&
          'each shader it animates was disposed or its canvas out of the page',
      ].filter(Boolean);
      throw new KeptLoopError(
        `tempo: at ${ms} ms the whileOnAir() loop of "${id}" is animating ${list}, and none of its targets is shown: the update in place at ${at} ms kept the loop (whileOnAir: 'keep'), and after its render() ${parts.join(', and ')}. ` +
          "Leave whileOnAir out (or 'restart') to build the loop again over the new targets, or have render() keep them. " +
          see
      );
    }
  };

  return {
    render(render: () => void, data: unknown) {
      if (phase === 'plan' && !walking) checkRendered = true;
      let failed = true;
      try {
        // The render body is user code; the writes around it are tempo's.
        if (time === undefined) {
          // A checking render has no event time, but can read the page too.
          if (seeking) checkDraws();
          asUser(render);
        } else {
          const inPage = entering;
          entering = undefined;
          programOf().update(
            time,
            () => user(render),
            inPage ? { inPage } : undefined
          );
        }
        failed = false;
      } finally {
        noteAfter(failed, () => noteHooks({ key: JSON.stringify(data) }));
      }
    },
    clear() {
      // A hook may set rest() or reset() too (a take that sets rest(), a
      // contract break): noted before the reset uses them.
      noteHooks();
      if (time === undefined) return;
      loop = undefined;
      onAirs = [];
      rested = undefined;
      ending = undefined;
      // The marks stay across the reset while the program holds their
      // period (§5.6, "Across a reset"), unless
      // the graphic has a rest() or reset() key here (a rest animation or a
      // reset() hook's page write, from a later period, that the rewound
      // render would start from) or has turned checkpoints off; and the
      // walk then keeps the program instead of emptying it.
      // The key test is the candidates' (hasKey: a key that is there at
      // all, undefined or a getter included, §7).
      // Marks at or after a key's cut-off go first, so they do not keep the
      // program.
      if (current) dropMarksPastCut(current);
      const keep =
        !!current &&
        current.marks.length > 0 &&
        !current.onAirOff &&
        !current.dropped &&
        !hasKey();
      if (!keep) forgetMarks();
      walkKept = keep;
      segmentSinceReset = false;
      if (current) current.rewound = false;
      periodCount++;
      lastReset = programOf().reset({ at: time });
      if (leaving) {
        const first = programOf().settledSince(leaving.write);
        if (first.size > 0)
          settledAt.set(leaving.placement, { reset: lastReset, first });
      }
      periodStart = programOf().mark().entries;
      placedSinceReset = false;
      // A reset() hook writes the page outside a render: its call counts
      // as a render performed, so a seek back across it builds again.
      if (hooks().reset) renderedAt = Math.max(renderedAt, time);
      if (walking && !keep) {
        // The walk never seeks back: what was placed before the reset shows
        // nothing after it, and the reset's write put the baselines back.
        // An update's two halves never straddle a reset.
        const p = programOf();
        p.restore();
        p.truncate();
        placed.clear();
        placedOrder = [];
        keptOut = [];
        updates = new Map();
        periodStart = 0;
        // A build that goes on from the walk starts over to seek back past it.
        renderedAt = Math.max(renderedAt, time);
      }
    },
    /** The rest animation, after a reset. */
    rest() {
      if (time === undefined || !hooks().rest) return;
      fresh();
      const anim = user(() => hooks().rest?.());
      const p = anim && place(anim, true);
      if (p === null) {
        throw new Error(`rest() of "${graphic.descriptor.id}" did not bind`);
      }
      rested = p;
      writeSettled();
    },
    /**
     * A call to `graphic.planned()` or `stateAt()` during a seek (§7, a read
     * of the plan): first seen in planning, or between planning and the
     * build, the plan becomes whole (the seek plans on to the end); first
     * seen in a build, inside a hook, a render or a bind after a start-over
     * from a candidate (or in the test mode), a drop; any other, the plan
     * made whole and the seek built again.
     */
    readPlan(note: () => boolean) {
      // A read after this adapter's seek returned is outside the seek.
      if (!seeking) return;
      if (!note() || !current) return;
      current.whole = true;
      if (phase === 'build' || phase === 'draw') {
        buildRead ??= {
          drop:
            phase === 'build' &&
            depth > 0 &&
            (current.start >= 0 || mode() === 'check'),
          event: describe(performing),
        };
      }
    },
    async seek(ms = LOAD_TIME, repeats?: ReadonlyMap<number, string>) {
      checkingUpdates = repeats;
      seeking = true;
      soughtAt = repeats ? undefined : ms;
      let answered: string | undefined;
      let keyed: Verdicts | undefined;
      try {
        // A write that landed between calls into the graphic: checked, or
        // with the watch kept to the hooks, dropped.
        if (stageWatchModeOf(graphic.renderCharacteristics)) watch?.drain();
        else watch?.check();
        if (!repeats) programOf().seekTo(ms);
        program?.retryDraws();
        if (current && ms < current.previousFrame) current.framed.clear();
        for (;;) {
          try {
            await planTo(ms);
          } finally {
            watch?.drain();
          }
          // A read of the plan in the await after planning (outside any
          // phase) made the plan whole: planned on to the end, and settled,
          // before this seek builds or draws.
          const plan = current!;
          if (!plannedFor(plan, ms)) continue;
          if (repeats) {
            // Restore the load before set() redraws the previous seek.
            // Only a fresh data change fails set(). Retries of the value
            // still shown, and other step failures, stay with the plan.
            const walk = plan.walk!;
            phase = 'build';
            rebuild(walk.planner.dataAt(-Infinity));
            if (walk.failedUpdate && walk.failed) throw walk.failed.error;
            return;
          }
          // At or after a step that failed: its action's failure, as live,
          // and the plan dropped, as when the walk throws, so the next seek
          // plans again from the load.
          const failed = plan.walk!.failed;
          if (failed && ms >= failed.at) {
            dropPlan();
            throw failed.error;
          }
          if (build(plan, ms) === 'again') continue;
          // 3. Draw. What throws here is the frame's own failure: the plan
          // and the build stand.
          phase = 'draw';
          writeEnded(ms);
          if (ending && ending.at <= ms && ms < ending.at + ending.duration)
            plan.framed.add(ending.at + ending.duration);
          plan.previousFrame = builtAt = ms;
          plan.handed = false;
          programOf().write(ms);
          programOf().drawPending();
          // A target that failed, here or on the way, and wasn't drawn since:
          // the frame may show part of its picture, or an old one.
          const undrawn = programOf().leftFailed();
          if (undrawn) throw undrawn;
          settleOwed(plan, plan.walk!, ms);
          const state = plan.walk!.planner.stateAt(ms);
          graphic.setFrameState(state.onAir, state.step);
          phase = undefined;
          if (buildRead) {
            // A read at the final draw: the plan made whole, built again.
            buildRead = undefined;
            plan.cursor = undefined;
            continue;
          }
          break;
        }
        if (keptCheck()) checkKeptLoops(ms);
        keyed = checkCanvases();
      } catch (error) {
        // Built again, from a start-over, by the next seek.
        if (current) current.cursor = undefined;
        buildRead = undefined;
        if (isErrorOf(error, UndrawnError)) {
          // The next seek must start over, even if a build was interrupted.
          dropPlan();
          answered = error.draw.message;
          throw error.draw;
        }
        if (isErrorOf(error, Error)) answered = error.message;
        throw error;
      } finally {
        // The seek ends here, before any wait on a verdict (§7, step 2).
        checkingUpdates = undefined;
        seeking = false;
        soughtAt = undefined;
        phase = undefined;
        time = undefined;
        const plan = sought;
        sought = undefined;
        watch?.drain();
        // Not for set()'s check of its updates, which is no seek.
        if (plan && !repeats) {
          reportUnbound(plan, ms);
          reportUndrawn(plan, ms, answered);
        }
      }
      if (!keyed) return;
      // Step 3: only with a keyed canvas, after the seek has ended.
      try {
        await settleCanvases(graphic.stage, graphic.descriptor.id, keyed);
      } catch (error) {
        if (current) current.cursor = undefined;
        throw error;
      }
    },
    /** The plan the last seek drew from, for its refusals (item 82). */
    drawnPlan: () => current?.walk?.planner,
    /** Runs `run` as user code, inside the read window (§7). */
    user,
    /**
     * What this walk throws out of a hook call, not the hook: a seek
     * error (including a draw that blocks a reader), 'check''s error for a key a
     * hook added and its flag check's for a `checkpoints` that isn't
     * false, a rewind's miss, and the walk's own restarts. Never passed
     * over as a hook's own error is (Animator.ownsError).
     */
    ownsError: walkOwns,
    /** Refuses the load whose rest animation binds a media target. */
    refuseMediaAtRest(targets: readonly object[]) {
      const media = mediaIn(targets);
      if (!media) return;
      throw new UnsupportedError(
        mediaMessage(
          `rest() of "${graphic.descriptor.id}" animates a media target on ${tagOf(media.el, media.name)}`
        )
      );
    },
    /** Refuses the load whose stage holds a media target's element. */
    refuseMediaOnStage: () =>
      refuseMediaOnStage(graphic.stage, graphic.descriptor.id),
    /** The hooks watched in 'check' and 'watch' (the stage watch, above). */
    wrapHooks<H extends object>(h: H): H {
      if (graphic.renderType !== 'non-realtime' || !mode()) return h;
      watch?.disconnect();
      // The full watch checks a write that came before a call made outside
      // a seek, as a seek does (a schedule's prepares, a planned()). Not for
      // a graphic with its own seek(ms), which renders where this adapter's
      // seek, and its check, never run.
      const w = stageWatch(
        graphic.stage,
        graphic.descriptor.id,
        () =>
          !seeking &&
          !stageWatchModeOf(graphic.renderCharacteristics) &&
          typeof (h as { seek?: unknown }).seek !== 'function'
      );
      watch = w;
      /**
       * 'check': a `rest()` or `reset()` key, or `checkpoints: false`, that
       * a watched hook adds is named (only setup() and render() set one, §7).
       */
      const keyed = <R>(name: string, run: () => R): R => {
        if (mode() !== 'check') return run();
        const before = hasKey();
        let result: R;
        try {
          result = run();
        } finally {
          if (!before && hasKey()) {
            // eslint-disable-next-line no-unsafe-finally
            throw new KeyedHookError(
              `tempo: ${name} of "${graphic.descriptor.id}" added a rest() or reset() hook, or checkpoints: false: only setup() and render() may set one (see https://taktful.github.io/taktful/#/tempo-graphics/contract)`
            );
          }
        }
        return result;
      };
      type Fn = (this: unknown, ...args: unknown[]) => unknown;
      /** The receiver a forwarded call runs on (forward, below). */
      type Recv = (self: unknown) => unknown;
      /**
       * `source` as setup() returned it, read when used: a hook a render
       * replaced or added is the one called. `wrap(key, value)` gives the
       * watched form of a value or `undefined`; every other function is
       * called on `source` (a class's private fields), and every other
       * property comes from `source`, its prototype too. The proxy's target
       * is an empty object, so a frozen `source` keeps the proxy's
       * invariants.
       */
      const forward = <O extends object>(
        source: O,
        wrap: (key: string, value: unknown, recv: Recv) => unknown
      ): O => {
        // A call on the proxy is a call on `source`; any other receiver,
        // none included (the controller calls prepare() with none), is
        // kept as the caller gave it.
        const recv: Recv = (self) => (self === proxy ? source : self);
        const forwarded = new WeakMap<Fn, Fn>();
        const proxy: O = new Proxy(Object.create(null) as O, {
          get(_, key) {
            const value: unknown = Reflect.get(source, key, source);
            if (typeof key === 'string') {
              const watched = wrap(key, value, recv);
              if (watched !== undefined) return watched;
            }
            if (typeof value !== 'function') return value;
            let fn = forwarded.get(value as Fn);
            if (!fn) {
              fn = function (this: unknown, ...args: unknown[]) {
                return (value as Fn).apply(recv(this), args);
              };
              forwarded.set(value as Fn, fn);
            }
            return fn;
          },
          has: (_, key) => Reflect.has(source, key),
          ownKeys: () => Reflect.ownKeys(source),
          getOwnPropertyDescriptor(_, key) {
            const d = Reflect.getOwnPropertyDescriptor(source, key);
            return d && { ...d, configurable: true };
          },
        });
        return proxy;
      };
      /**
       * `fn` watched under `name`, called on the receiver `recv` gives. Made
       * at each read, so it always holds the object and the name it was read
       * from (a function shared by two actions, or by an object a render
       * replaced).
       */
      const watched = (
        name: string,
        fn: unknown,
        recv: Recv,
        animates = true
      ) =>
        typeof fn === 'function'
          ? function (this: unknown, ...args: unknown[]) {
              return w.call(
                name,
                () => keyed(name, () => (fn as Fn).apply(recv(this), args)),
                animates
              );
            }
          : undefined;
      /** An object or a function with properties (a callable record). */
      const isRecord = (v: unknown): v is object =>
        (typeof v === 'object' || typeof v === 'function') &&
        v !== null &&
        !(v instanceof Promise);
      const halves = (result: object) =>
        forward(result, (key, value, recv) =>
          key === 'out' || key === 'in' || key === 'onAir'
            ? watched(`update().${key}()`, value, recv)
            : undefined
        );
      const actionsOf = (actions: object) =>
        // An action is found among the own keys (handlerOf), which the
        // proxy reports from `actions`.
        forward(actions, (id, fn, recv) =>
          Object.hasOwn(actions, id)
            ? watched(`the "${id}" action`, fn, recv)
            : undefined
        );
      // prepare() and stepCount() run outside a seek too (a schedule's
      // prepares, a planned()): watched, so a write there fails with the
      // watch kept to the hooks, which drops what lands between seeks.
      // Only the synchronous call is watched: a write after an async
      // prepare()'s first await lands between calls. Not watched: render()
      // and reset() write the page, and so may the graphic's own seek(ms),
      // which replaces the adapter's (the controller calls it instead);
      // build() and the load's prepare() run before this; teardown() after
      // it; marker() and recover() not in non-real time.
      const hookKeys = new Set([
        'take',
        'takeout',
        'step',
        'whileOnAir',
        'rest',
        'hold',
        'stepCount',
        'prepare',
      ]);
      /** The hooks that plan and return no animation. */
      const planKeys = new Set(['hold', 'stepCount', 'prepare']);
      return forward(h, (key, value, recv) => {
        if (hookKeys.has(key)) {
          return watched(`${key}()`, value, recv, !planKeys.has(key));
        }
        if (key === 'update' && typeof value === 'function') {
          return function (this: unknown, ...args: unknown[]) {
            const result = w.call(
              'update()',
              () =>
                keyed('update()', () => (value as Fn).apply(recv(this), args)),
              false
            );
            // A Promise as it is, for the controller's check; only the
            // halves of an update are watched.
            return isRecord(result) ? halves(result) : result;
          };
        }
        if (key === 'actions' && isRecord(value)) return actionsOf(value);
        return undefined;
      });
    },
    teardown() {
      watch?.disconnect();
      watch = undefined;
      tearingDown = true;
      try {
        // Throws what a setter of the graphic's throws.
        program?.restore();
        program?.drawPending();
        program?.truncate();
      } finally {
        tearingDown = false;
        current = undefined;
        // The last failed bind's. The refusal holds the whole walk, with
        // every error in it: V8 keeps the functions of an error's stack until
        // the stack is read.
        bindError = undefined;
        bindRefusal = undefined;
      }
    },
  };
}

/** The export walk of one graphic, as tempoAnimator holds it. */
export type NonRealTime<D extends GraphicDescriptor> = ReturnType<
  typeof nonRealTime<D>
>;
