import type { GraphicDescriptor } from '@taktful/schema';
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

/**
 * What a hook of a Web Animations graphic returns: what `element.animate()`
 * returns, or several of them, played together. One that is not running
 * (made with `new Animation()`, paused, cancelled, or finished) is played,
 * except a finished one the animator holds that still shows its end, which
 * is left as it is, not waited for: an action that returns nothing else
 * ends at once (to run a kept one again, call `play()` on it before
 * returning it, or give it `fill: 'none'`). So `element.getAnimations()`
 * can be returned as it is:
 *
 * - Animations the browser made for CSS are the CSS's: never played,
 *   cancelled or given a fill. A finite running one is waited for, and
 *   finished by `skipAnimation` or a newer action (a transition shows its
 *   end); one not running (paused, cancelled, finished) or endless is not
 *   waited for. (One the CSS pauses after it is returned is waited for
 *   until the skip or the newer action.)
 * - One another action still plays (the `whileOnAir` loop) is that
 *   action's: not waited for, finished or cancelled by this one.
 * - Every other animation in it (not one shown finished, above) becomes
 *   the action's, as if a hook had made it: leave out animations `render`
 *   started, or filter the list.
 */
export type WaapiAnimation = Animation | readonly Animation[];

/**
 * The rest state, nothing on screen, as inline styles: pairs of elements
 * and styles. Property names are written as in keyframes (`opacity`,
 * `backgroundColor`), in CSS (`background-color`), or custom (`--x`);
 * values as in CSS, numbers as they are (`opacity: 0`, not `width: 10`),
 * without `!important`. A value CSS refuses (`width: 10`, or GSAP's
 * `rotation: 10`: its shorthands are not CSS) is not set, and is reported
 * on the console once. (GSAP's `x` is accepted, as SVG's `x` attribute,
 * and does nothing on an HTML element.) A missing element (null,
 * undefined) is skipped. Applied again after an update off air, so an
 * element `render` makes anew gets its inline rest styles then; in an update
 * on air played in place it has none until the next reset.
 */
export type WaapiRestState = ReadonlyArray<
  readonly [
    targets: Element | Iterable<Element> | null | undefined,
    styles: Readonly<Record<string, string | number>>,
  ]
>;

/**
 * A keyframe property name as the CSS property `setProperty()` takes.
 * Exported for its test; not part of the package.
 */
export const cssName = (name: string) =>
  name.startsWith('--')
    ? name
    : name === 'cssFloat'
      ? 'float'
      : name === 'cssOffset'
        ? 'offset'
        : name
            .replace(/^(webkit|moz|ms)(?=[A-Z])/, '-$1')
            .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** A scratch declaration, to try a value on without one already set. */
let probe: CSSStyleDeclaration | undefined;

/**
 * CSS refuses the property or the value: set alone, nothing is declared.
 * (Not read back by name: a custom property set to a space reads as empty.)
 */
const refused = (property: string, text: string) => {
  if (text === '') return false;
  probe ??= document.createElement('div').style;
  probe.cssText = '';
  probe.setProperty(property, text);
  return probe.length === 0;
};

const applyRest = (rest: WaapiRestState, warn: (message: string) => void) => {
  for (const [targets, styles] of rest) {
    if (!targets) continue;
    // A node first: a <form> or a <select> is iterable too. Not instanceof,
    // which an element from another document fails.
    const elements =
      typeof (targets as Node).nodeType === 'number'
        ? [targets as Element]
        : (targets as Iterable<Element>);
    for (const element of elements) {
      // A missing element in a list, as one alone, is skipped.
      if (!element) continue;
      const { style } = element as Partial<ElementCSSInlineStyle>;
      if (!style) {
        warn('rest() names an element without inline styles');
        continue;
      }
      for (const [name, value] of Object.entries(styles)) {
        const property = cssName(name);
        const text = String(value);
        // Tried on its own: refused, setProperty() would keep the value
        // already there, and the element would show that.
        if (refused(property, text)) {
          warn(
            `rest() sets ${name}: ${text}, and this browser's CSS refuses the property or the value; write both as in CSS, without !important`
          );
          continue;
        }
        style.setProperty(property, text);
      }
    }
  }
};

/** A time in ms, or null: CSS numbers are not used by document timelines. */
const time = (value: CSSNumberish | null | undefined): number | null =>
  value == null ? null : Number(value);

/** What a hook returned, for an error message. */
const describe = (value: unknown) =>
  value === null
    ? 'null'
    : typeof value === 'object'
      ? `an object (${value.constructor?.name ?? 'no class'})`
      : typeof value;

/**
 * What a hook returned, as a list of Web Animations, or a TypeError: a
 * JavaScript setup can return anything (a leftover handle from
 * `webAnimation()`, a GSAP timeline). Said plainly, before it is played.
 */
const animationsOf = (
  id: string,
  returned: WaapiAnimation
): readonly Animation[] => {
  const animations: readonly Animation[] = Array.isArray(returned)
    ? returned
    : [returned as Animation];
  for (const each of animations) {
    if (
      typeof (each as Partial<Animation> | null)?.play !== 'function' ||
      !('playState' in (each as object))
    ) {
      throw new TypeError(
        `"${id}": a hook returned ${describe(each)}, not a Web Animation (what element.animate() returns, or an array of them)`
      );
    }
  }
  return animations;
};

/**
 * Adds to what is under it: its effect's composite, or a keyframe's, is
 * not `replace`.
 */
const adds = (animation: Animation) => {
  const effect = animation.effect as Partial<KeyframeEffect> | null;
  if (effect?.composite !== undefined && effect.composite !== 'replace') {
    return true;
  }
  return (
    effect
      ?.getKeyframes?.()
      .some(
        (keyframe) =>
          keyframe.composite !== undefined &&
          keyframe.composite !== 'auto' &&
          keyframe.composite !== 'replace'
      ) ?? false
  );
};

/**
 * Adds to what is under it, and fills (shows once finished, whichever way
 * it played).
 */
const addsFilling = (animation: Animation) =>
  adds(animation) && animation.effect?.getTiming().fill !== 'none';

/**
 * `a` comes before `b` in the browser's composite order: under it. Read
 * from `b`'s element, which lists its animations (pseudo-elements' too)
 * in that order.
 */
const under = (a: Animation, b: Animation) => {
  const target = (b.effect as Partial<KeyframeEffect> | null)?.target;
  const order = target?.getAnimations?.({ subtree: true }) ?? [];
  const i = order.indexOf(a);
  return i !== -1 && i < order.indexOf(b);
};

/** On the same element and pseudo-element. */
const sameTarget = (a: Animation, b: Animation) => {
  const x = a.effect as Partial<KeyframeEffect> | null;
  const y = b.effect as Partial<KeyframeEffect> | null;
  return (
    !!x?.target &&
    x.target === y?.target &&
    (x.pseudoElement ?? null) === (y.pseudoElement ?? null)
  );
};

/**
 * The animations on `element`'s tree and in the open shadow roots under
 * it (a tree's getAnimations() does not look into nested shadow roots).
 */
const animationsUnder = (element: Element): Animation[] => {
  const root = element.getRootNode() as Partial<DocumentOrShadowRoot>;
  const nested = (from: ParentNode): Animation[] =>
    [...from.querySelectorAll('*')].flatMap((el) =>
      el.shadowRoot
        ? [...(el.shadowRoot.getAnimations?.() ?? []), ...nested(el.shadowRoot)]
        : []
    );
  return [...(root.getAnimations?.() ?? []), ...nested(element)];
};

/** A CSS animation or transition (not instanceof: some DOMs lack them). */
const madeByCss = (animation: Animation) =>
  'animationName' in animation || 'transitionProperty' in animation;

/** The hooks of a Web Animations graphic, and the rest state declared once. */
export interface WaapiHooks<
  D extends GraphicDescriptor,
  P = unknown,
> extends GraphicHooks<D, WaapiAnimation, P> {
  /**
   * The rest state, see WaapiRestState. Applied for every reset, after the
   * animations are cancelled, unless the hooks have a `reset()` of their own.
   */
  rest?(): WaapiRestState;
}

/**
 * Plays Web Animations for a GraphicController, and draws non-real-time
 * frames from the same hooks by replaying the schedule (see replay()): each
 * animation a hook returns is played as below, paused at once, and placed
 * with `currentTime`; a revert cancels it. CSS animations and transitions,
 * and animations started elsewhere, run on the clock in non-real time.
 *
 * - An animation without a `fill` fills forwards, so it holds its end
 *   until the next reset; one with a fill keeps it (`fill: 'none'` for an
 *   animation that ends where it started, a pulse).
 * - An animation that is not running (paused, idle, finished) is played,
 *   as GSAP's animator plays a paused timeline, so a hook may keep an
 *   animation and return it again. Not a finished one held that still
 *   shows its end (a take in `getAnimations()`): to run it again, the hook
 *   calls `play()` on it first (a hook that returns one alone, so that
 *   nothing plays, is warned about once). Nor one CSS made, nor one
 *   another live action plays (the loop): see WaapiAnimation.
 * - A kept animation stays where it was made in the browser's order: one
 *   made later that fills the same property hides it. Keep one only for
 *   properties no newer animation fills, or make it in the hook.
 * - Every reset first cancels each animation a hook returned that has not
 *   gone yet (back to the inline and CSS styles underneath), the hooks' own
 *   `reset()` included, then applies `rest()`. Animations started anywhere
 *   else (in `render`, or not returned) are left alone.
 * - An animation is let go once it shows nothing: cancelled, removed by the
 *   browser since a later one replaced it, finished outside its fill, or
 *   finished on an element `render` has since thrown away (one out of the
 *   stage when another animation is returned counts as thrown away, so an
 *   element taken out and put back loses its finished animations).
 * - `skipAnimation` and a newer action finish an animation; an infinite one,
 *   which cannot be finished, is cancelled. A handle ends only what it
 *   took last: a late `finish()` or `cancel()` (the loop's, restarted in
 *   place) leaves alone what a newer action has taken since. Not an
 *   update's `onAir()` (role `'onAir'`), cancelled only when the graphic
 *   leaves the air: it ends everything it played, though a later action
 *   took it since, unless a newer handle plays it now.
 */
export function waapiAnimator<D extends GraphicDescriptor>(
  graphic: AnimatorHost<D, WaapiAnimation>
): Animator<WaapiAnimation> {
  const hooks = () => graphic.hooks as WaapiHooks<D>;
  /** Returned by a hook, and still showing (or about to). */
  const held = new Set<Animation>();
  /** Listened to already; once per animation, however often returned. */
  const watched = new WeakSet<Animation>();
  /** What rest() was warned about: once each, not at every reset. */
  const warned = new Set<string>();
  const warnOnce = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    console.warn(`"${graphic.descriptor.id}": ${message}`);
  };

  /**
   * Thrown away: its element is in a tree of its own, through shadow roots
   * too, not the stage's tree nor a document. (A stage out of the document
   * is in a tree of its own as well, the one its elements share.)
   */
  const detached = (animation: Animation) => {
    const target = (animation.effect as KeyframeEffect | null)?.target;
    if (!target) return false;
    const root = target.getRootNode({ composed: true });
    return (
      root.nodeType !== Node.DOCUMENT_NODE &&
      root !== graphic.stage.getRootNode({ composed: true })
    );
  };

  /** Finished on an element thrown away: it shows nothing, and holds it. */
  const prune = () => {
    for (const animation of held) {
      if (animation.playState === 'finished' && detached(animation)) {
        held.delete(animation);
        animation.cancel();
      }
    }
  };

  // The browser fires these a frame later: by then the animation may have
  // been returned and played again, so each reads its state as it is now.
  const listen = (animation: Animation) => {
    if (watched.has(animation)) return;
    watched.add(animation);
    animation.addEventListener('cancel', () => {
      if (animation.playState === 'idle') held.delete(animation);
    });
    animation.addEventListener('remove', () => {
      if (animation.replaceState === 'removed') held.delete(animation);
    });
    animation.addEventListener('finish', () => {
      finishedRate.set(animation, animation.playbackRate);
      // Finished outside its fill (no fill, or a reversed one filling
      // forwards only): its progress is null.
      if (
        animation.playState === 'finished' &&
        animation.effect?.getComputedTiming().progress == null
      ) {
        held.delete(animation);
      }
    });
  };

  /**
   * Held, finished and still showing its end: part of what is on screen
   * (returned again in a getAnimations() list), left as it is, and no
   * handle's. A pulse that ended shows nothing, and plays again. (Removed
   * by the browser, its remove event not come yet: not showing.)
   */
  const showing = (animation: Animation) =>
    held.has(animation) &&
    animation.playState === 'finished' &&
    animation.replaceState !== 'removed' &&
    animation.effect?.getComputedTiming().progress != null &&
    // Not one given another rate since (updatePlaybackRate(-1) on a
    // finished one, which Chromium finishes at its other end at once).
    (finishedRate.get(animation) ?? animation.playbackRate) ===
      animation.playbackRate;
  /** The rate each animation had when it last finished. */
  const finishedRate = new WeakMap<Animation, number>();
  /**
   * A hook returned a held animation still showing its end alone, so
   * nothing plays: likely a kept one it meant to run again. Not said of
   * one in an array, which may be a getAnimations() list returned as it
   * is, where a finished take is left as it is by design.
   */
  const warnLeftShowing = (returned: WaapiAnimation) => {
    if (Array.isArray(returned)) return;
    warnOnce(
      'a hook returned an animation that already shows its end, so nothing plays: it is left as it is, and the action ends at once. To run a kept animation again, call play() on it before returning it; for an instant change, return an animation with duration: 0'
    );
  };

  /** Make an animation this action's: its fill, played, held. */
  const hold = (animation: Animation) => {
    const { effect } = animation;
    if (effect?.getTiming().fill === 'auto') {
      effect.updateTiming({ fill: 'forwards' });
    }
    // Idle or finished, played from the start (from its end, played
    // backwards); paused, resumed. Else its finished promise would wait for
    // whoever plays it, or be settled already.
    if (animation.playState !== 'running') animation.play();
    // Removed by the browser before, it would show nothing played again;
    // kept from now on, until a reset cancels it.
    if (animation.replaceState === 'removed') animation.persist();
    // One that adds to what is under it and fills keeps that, and itself,
    // until a reset, whichever was held first: the browser removes a
    // finished animation once a later one fills the same property,
    // whatever it adds, and what was under it would be lost (the replay,
    // never finished, keeps it all). Not what is above it, which it does
    // not remove; nor anything for one without a fill.
    if (addsFilling(animation)) {
      animation.persist();
      for (const other of held) {
        if (sameTarget(other, animation) && under(other, animation)) {
          other.persist();
        }
      }
    } else if (
      [...held].some(
        (other) =>
          addsFilling(other) &&
          sameTarget(other, animation) &&
          under(animation, other)
      )
    ) {
      animation.persist();
    }
    held.add(animation);
    listen(animation);
  };

  /**
   * Which live handle plays an animation: the one that holds it until it
   * is finished, cancelled or settled. Another action's (the loop) is left
   * out of a handle.
   */
  const owner = new Map<Animation, object>();
  /**
   * The handle that took an animation last, kept after it gives it up: a
   * handle ends only what it took last, so it leaves alone one a newer
   * action has taken over since, settled or not. Weak: only a handle's
   * own list asks, and it holds its animations itself, so one
   * nobody holds any more is not kept alive here (a graphic on air for
   * hours makes many). A new map at every reset.
   */
  let takenBy = new WeakMap<Animation, object>();

  const clear = () => {
    // At the first clear, the load's reset after its render, before any
    // hook that animates: what stands paused then was kept paused by the
    // graphic (see Known).
    keptPaused ??= new WeakMap(
      animationsUnder(graphic.stage)
        .filter((animation) => animation.playState === 'paused')
        .map((animation) => [
          animation,
          firstOf(animation, time(animation.currentTime) ?? 0),
        ])
    );
    const animations = [...held, ...placed];
    held.clear();
    placed.clear();
    owner.clear();
    takenBy = new WeakMap();
    for (const animation of animations) animation.cancel();
  };

  /**
   * Non-real time: what the replay knows of an animation a hook returned,
   * kept with it: how it stood when a hook first returned it (paused part
   * way by the graphic, at which time; its rate and timing), and where
   * the replay left it, at which rate.
   */
  interface Known {
    first: {
      pausedAt: number | null;
      rate: number;
      timing: OptionalEffectTiming | undefined;
      keyframes: Keyframe[] | undefined;
      composite: CompositeOperation | undefined;
    };
    leftAt: number | null;
    rate: number;
  }
  const known = new WeakMap<Animation, Known>();
  /**
   * Paused at the first clear, the load's reset, and how it stood then:
   * kept paused by the graphic.
   */
  let keptPaused: WeakMap<Animation, Known['first']> | undefined;
  /** How an animation stands now, for a revert to put back. */
  const firstOf = (
    animation: Animation,
    pausedAt: number | null
  ): Known['first'] => {
    const effect = animation.effect as Partial<KeyframeEffect> | null;
    return {
      pausedAt,
      rate: animation.playbackRate,
      // A document timeline's times are numbers.
      timing: effect?.getTiming?.() as OptionalEffectTiming | undefined,
      keyframes: effect
        ?.getKeyframes?.()
        .map(({ computedOffset: _computed, ...keyframe }) => keyframe),
      composite: effect?.composite,
    };
  };
  /** Non-real time: placed by the replay, not cancelled since. */
  const placed = new Set<Animation>();
  /** Where the replay left it, to tell it from one a hook moved since. */
  const leave = (animation: Animation) => {
    const record = known.get(animation);
    if (record) record.leftAt = time(animation.currentTime);
  };
  /** Where it ends at its rate, as its timing is now. */
  const endOf = (animation: Animation) =>
    animation.playbackRate < 0
      ? 0
      : (time(animation.effect?.getComputedTiming().endTime ?? 0) ?? 0);
  /**
   * Placed by the replay, run to its end and left there since: what real
   * time holds finished. Not one a hook has moved, given another rate or
   * timing (a finished one given a longer duration plays on), or cancelled.
   */
  const ended = (animation: Animation) => {
    const record = known.get(animation);
    return (
      record !== undefined &&
      placed.has(animation) &&
      (animation.playState === 'paused' ||
        animation.playState === 'finished') &&
      time(animation.currentTime) === record.leftAt &&
      animation.playbackRate === record.rate &&
      record.leftAt !== null &&
      // At its end or past it (a finished one given a shorter duration).
      (record.rate < 0 ? record.leftAt <= 0 : record.leftAt >= endOf(animation))
    );
  };
  /** How one animation of a part plays, in ms of its own time. */
  interface Played {
    animation: Animation;
    from: number;
    to: number;
    rate: number;
    /** Never ends: infinite, or at a rate of 0. */
    endless: boolean;
  }
  const frames: ReplayParts<WaapiAnimation, Played[]> = {
    /**
     * Each animation as real time holds it (see hold()), paused where it
     * starts: its fill forwards if it has none, played if it is not
     * running (so idle and finished ones start over and paused ones go
     * on), measured from there at its rate to its end.
     */
    build(returned) {
      // As real time's prune(), for what the replay ran to its end.
      for (const animation of placed) {
        if (ended(animation) && detached(animation)) {
          placed.delete(animation);
          animation.cancel();
        }
      }
      const part: Played[] = [];
      for (const animation of new Set(
        animationsOf(graphic.descriptor.id, returned)
      )) {
        if (madeByCss(animation)) {
          warnOnce(
            'non-real time draws only animations made with element.animate() or new Animation(): a CSS animation or transition a hook returns runs on the clock, and is not waited for'
          );
          continue;
        }
        // Ended and still showing its end: on screen, left as it is, as
        // real time leaves a finished one (see WaapiAnimation).
        if (
          ended(animation) &&
          animation.effect?.getComputedTiming().progress != null
        ) {
          warnLeftShowing(returned);
          continue;
        }
        const { effect } = animation;
        if (effect?.getTiming().fill === 'auto') {
          effect.updateTiming({ fill: 'forwards' });
        }
        const record = known.get(animation);
        // How it stood before any hook: one kept paused part way by the
        // graphic as at the load's reset (shown so until a
        // reset, and resumed there, in real time, whatever the hook does
        // before returning it); else as the hook returns it, its rate read
        // before a reverse() the hook called applies. (One a hook made and
        // paused did not exist at that reset: nothing to put back.)
        const first =
          record?.first ??
          keptPaused?.get(animation) ??
          firstOf(animation, null);
        if (animation.playState !== 'running') animation.play();
        if (animation.replaceState === 'removed') animation.persist();
        animation.pause();
        // reverse() and updatePlaybackRate() leave the rate pending, and
        // pause() does not apply it; setting the time does.
        const at = time(animation.currentTime);
        if (at !== null) animation.currentTime = at;
        const rate = animation.playbackRate;
        const from = at ?? 0;
        const end = time(effect?.getComputedTiming().endTime ?? 0) ?? 0;
        known.set(animation, { first, leftAt: from, rate });
        placed.add(animation);
        part.push({
          animation,
          from,
          to: rate < 0 ? 0 : end,
          rate,
          endless: rate === 0 || (rate > 0 && end === Infinity),
        });
      }
      return part;
    },
    length: (part) =>
      Math.max(
        0,
        ...part.map((each) =>
          each.endless
            ? Infinity
            : Math.abs(each.to - each.from) / Math.abs(each.rate)
        )
      ),
    place(part, elapsed) {
      for (const { animation, from, to, rate, endless } of part) {
        const at = from + rate * elapsed;
        animation.currentTime = endless
          ? at
          : Math.min(Math.max(at, Math.min(from, to)), Math.max(from, to));
        leave(animation);
      }
    },
    toEnd(part) {
      for (const { animation, to, endless } of part) {
        // One without an end is cancelled, as a newer action's finish()
        // cancels it in real time.
        if (endless) {
          animation.cancel();
          placed.delete(animation);
        } else {
          animation.currentTime = to;
          leave(animation);
        }
      }
    },
    revert(part) {
      for (const { animation } of part) {
        animation.cancel();
        placed.delete(animation);
        const record = known.get(animation);
        if (!record) continue;
        // Back the way a hook first returned it: a hook that reversed it
        // or changed its timing, keyframes or composite (a takeout) must
        // not leave it so for the next pass's take. One the graphic paused part way stands there
        // again, shown, as real time shows it until its first reset.
        const { pausedAt, rate, timing, keyframes, composite } = record.first;
        animation.playbackRate = rate;
        if (timing) animation.effect?.updateTiming(timing);
        const effect = animation.effect as Partial<KeyframeEffect> | null;
        if (keyframes) effect?.setKeyframes?.(keyframes);
        if (effect && composite !== undefined) effect.composite = composite;
        if (pausedAt !== null) animation.currentTime = pausedAt;
      }
    },
  };
  const replayed = replay(graphic, frames);

  return {
    toHandle(animation, role) {
      // Here, not only in hold(): an action that plays nothing of its own
      // lets go of what render() threw away too.
      prune();
      const animations = animationsOf(graphic.descriptor.id, animation);
      const token = {};
      /** Played by this action: held, waited for, finished, cancelled. */
      const own: Animation[] = [];
      /** The CSS's, finite and running: waited for, finished on a skip. */
      const css: Animation[] = [];
      for (const each of animations) {
        if (madeByCss(each)) {
          // Never cancelled: a cancelled CSS animation stays gone until its
          // CSS changes. Not running (paused, cancelled, finished) or
          // endless, nothing here would end it.
          const endless = each.effect?.getComputedTiming().endTime === Infinity;
          if (!endless && each.playState === 'running') css.push(each);
        } else if (owner.has(each)) {
          // Another live action's (the loop), or listed twice: not this
          // one's to end, or this one's already.
        } else if (showing(each)) {
          // On screen already, played by none: held, and only a reset
          // cancels it (a loop restarted in place must not take it along).
          warnLeftShowing(animation);
        } else {
          hold(each);
          own.push(each);
          owner.set(each, token);
          takenBy.set(each, token);
        }
      }
      /** This handle is done with its animations: others may play them. */
      const release = () => {
        for (const each of own) {
          if (owner.get(each) === token) owner.delete(each);
        }
      };
      /** Stops the waiting for the CSS's, which this handle cannot end. */
      let stopWaiting!: () => void;
      const stopped = new Promise<void>((resolve) => (stopWaiting = resolve));
      // A cancelled animation rejects its promise: done, as one finished.
      const settled = (each: Animation) =>
        each.finished.then(
          () => undefined,
          () => undefined
        );
      /**
       * Done once its promise settles, or once a frame sees it finished or
       * cancelled: Chromium sometimes never settles the promise of one
       * reversed as it finishes (a takeout's reverse() queued behind the
       * take), and runs it on past its start while saying it is finished.
       */
      const ended = (each: Animation) =>
        new Promise<void>((resolve) => {
          let done = false;
          const end = () => {
            done = true;
            // Before the next hook runs (the finish event comes a frame
            // later): showing() reads it.
            if (each.playState === 'finished') {
              finishedRate.set(each, each.playbackRate);
            }
            resolve();
          };
          void settled(each).then(end);
          const look = () => {
            if (done) return;
            if (each.playState === 'finished' || each.playState === 'idle') {
              end();
            } else requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        });
      const finished = Promise.all([
        ...own.map(ended),
        ...css.map((each) => Promise.race([settled(each), stopped])),
      ]).then(() => release());
      /**
       * What this handle may still end: its own, less any a newer action
       * has taken over since (played again by a hook). One it gave up that
       * nobody took over is still its to end.
       */
      const mine = () => own.filter((each) => takenBy.get(each) === token);
      /**
       * An update's onAir(), cancelled only when the graphic leaves the
       * air: everything it played, though a later action took it since and
       * let go of it (a hook may play it again without returning it, and
       * the reset after misses one that finished outside its fill), less
       * what a newer handle plays now, which that handle ends.
       */
      const left = () =>
        own.filter((each) => {
          const by = owner.get(each);
          return by === undefined || by === token;
        });
      return {
        finished,
        finish() {
          const ends = mine();
          release();
          stopWaiting();
          for (const each of css) {
            // Still running (its CSS may have changed since): to its end.
            // One at a rate of 0 cannot finish, and is left as it is.
            if (each.playState !== 'running') continue;
            try {
              each.finish();
            } catch {
              // Left to the CSS.
            }
          }
          for (const each of ends) {
            // Cancelled since it was played (by the hook or the browser):
            // finishing it would show its end again, and nothing would
            // cancel it.
            if (each.playState === 'idle') continue;
            try {
              each.finish();
              finishedRate.set(each, each.playbackRate);
            } catch {
              // An update's onAir() is finished only under its skip, once
              // ends() said it ends: one finish() can't end after all (a
              // rate of 0 that updatePlaybackRate() left pending) is left
              // as it is, as one that doesn't end, and stays this handle's,
              // so a later hook that returns it doesn't take it (and its
              // skip cancel it) before the graphic leaves the air (issue
              // 1, item 149). Any other: infinite, it has no end to jump to.
              if (role === 'onAir') owner.set(each, token);
              else each.cancel();
            }
          }
        },
        // Every animation it would finish reaches an end by itself: not an
        // endless one, nor one held at a playback rate of 0 (which finish()
        // can't end). A skipped update leaves such an onAir() running (issue
        // 1, item 149).
        ends: () =>
          mine().every(
            (each) =>
              each.playState === 'idle' ||
              (each.playbackRate !== 0 &&
                each.effect?.getComputedTiming().endTime !== Infinity)
          ),
        cancel() {
          const ends = role === 'onAir' ? left() : mine();
          release();
          // The CSS's are left to the CSS, not waited for any more.
          stopWaiting();
          for (const each of ends) each.cancel();
        },
      } satisfies AnimationHandle;
    },
    hookKeys: ['rest'],
    restAfterOffAirRender: true,
    clear,
    reset: () => applyRest(hooks().rest?.() ?? [], warnOnce),
    seek: replayed.seek,
    drawnPlan: replayed.drawnPlan,
    teardown() {
      replayed.teardown();
      clear();
    },
  };
}

/** The options of a Web Animations graphic. */
export type WaapiOptions<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
> = SetupOptions<D, WaapiAnimation, WaapiHooks<D, P>, H>;

/**
 * The controller of a Web Animations graphic, for an element written by
 * hand: hooks return what `element.animate()` returns, and `rest()`
 * declares the rest state.
 */
export function createWaapiGraphic<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(
  host: HTMLElement,
  descriptor: D,
  options: WaapiOptions<D, P, H>
): GraphicController<D, WaapiAnimation> {
  return new GraphicController(host, descriptor, {
    ...options,
    animator: waapiAnimator<D>,
  });
}

/**
 * A Web Animations setup on its own, typed for `descriptor`, to share
 * between an element and a hand-written class, or to test.
 */
export function waapiSetup<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(_descriptor: D, setup: WaapiOptions<D, P, H>['setup']): typeof setup {
  return setup;
}

/**
 * The element of a Web Animations graphic:
 *
 *   export default waapiElement(descriptor, {
 *     styles,
 *     url: import.meta.url,
 *     setup(graphic) {
 *       const box = ...;
 *       return {
 *         rest: () => [[box, { opacity: 0 }]],
 *         take: () => box.animate([{ opacity: 1 }], 500),
 *         takeout: () => box.animate([{ opacity: 0 }], 300),
 *       };
 *     },
 *   });
 */
export function waapiElement<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(descriptor: D, options: WaapiOptions<D, P, H>): OgrafElementConstructor<D> {
  return elementOf(descriptor, (host) =>
    createWaapiGraphic(host, descriptor, options)
  );
}
