/**
 * The delay each animation had when `stagger()` or `chain()` first saw it:
 * what they add to. A kept animation returned at every take, and staggered
 * every time, gets the same delay each time, not a longer one.
 */
const ownDelay = new WeakMap<Animation, number>();

const checked = (name: string, ms: number) => {
  if (!Number.isFinite(ms)) {
    throw new RangeError(`${name}: ${ms} is not a finite number of ms`);
  }
  return ms;
};

/**
 * Sets `animation`'s delay to its own delay plus `ms`; returns its end.
 * Left alone when that is its delay already: retimed once finished,
 * Chromium would put it where its clock says.
 */
const delayBy = (animation: Animation, ms: number) => {
  const { effect } = animation;
  if (!effect) return 0;
  let own = ownDelay.get(animation);
  if (own === undefined) {
    own = Number(effect.getTiming().delay ?? 0);
    ownDelay.set(animation, own);
  }
  const delay = own + ms;
  if (effect.getTiming().delay !== delay) effect.updateTiming({ delay });
  return Number(effect.getComputedTiming().endTime ?? 0);
};

/**
 * Starts each animation `step` ms after the one before it, by adding
 * `i * step` to the delay it was made with, and returns the same array: a
 * Web Animations hook returns it, and the animations still play together,
 * so the action ends when the last one does, a skip finishes them all,
 * and non-real time draws each where it is.
 *
 *   take: () => stagger(rows.map((row) => row.animate(keyframes, 400)), 80)
 *
 * Times are each animation's own, so give them a `playbackRate` of 1 (the
 * default). Give a kept animation to it before it plays, as for any
 * retiming: Chromium puts one retimed after it finished where its clock
 * says, which non-real time cannot know. During its delay an animation
 * shows what is under it, the rest state; give it `fill: 'both'` to show
 * its first keyframe instead. A negative step starts the later ones part
 * way in; to start from the last one, reverse the array.
 */
export function stagger<const T extends readonly Animation[]>(
  animations: T,
  step: number
): T {
  checked('stagger()', step);
  animations.forEach((animation, i) => delayBy(animation, i * step));
  return animations;
}

/**
 * Starts each animation when the one before it ends (its delay, its
 * iterations and its end delay), `gap` ms later, by adding to the delay it
 * was made with, and returns the same array, to return from a Web
 * Animations hook (see `stagger()`). A negative gap overlaps them.
 *
 *   take: () => chain([bar.animate(grow, 300), label.animate(fadeIn, 200)])
 *
 * Only the last may be endless: one that never ends would hold the rest
 * back for ever, so that throws a RangeError.
 */
export function chain<const T extends readonly Animation[]>(
  animations: T,
  gap = 0
): T {
  checked('chain()', gap);
  let start = 0;
  animations.forEach((animation, i) => {
    const end = delayBy(animation, start);
    if (end === Infinity && i < animations.length - 1) {
      throw new RangeError(
        `chain(): animation ${i} never ends, so the ones after it would never start`
      );
    }
    start = end + gap;
  });
  return animations;
}
