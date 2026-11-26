import { maxTimeout } from './steps.ts';
import type { AnimationHandle } from './queue.ts';

/**
 * Adapters from the browser's own animations to the action queue, for
 * graphics written without GSAP.
 */

/**
 * A Web Animation, from `element.animate()`. `finish()` jumps it to its end.
 * A cancelled animation counts as finished, so an action never waits on it.
 */
export function webAnimation(animation: Animation): AnimationHandle {
  return {
    finished: animation.finished.then(
      () => undefined,
      () => undefined
    ),
    finish() {
      try {
        animation.finish();
      } catch {
        // An animation with an infinite end cannot finish; cancel it.
        animation.cancel();
      }
    },
    cancel: () => animation.cancel(),
  };
}

/**
 * Every animation now running in `root` and below it that ends: CSS
 * transitions, CSS animations and Web Animations. Endless ones (a looping
 * CSS animation, `whileOnAir`) are left out, so an action does not wait for
 * them. Call it right after changing what they animate (a class, a style)
 * and the browser has started them.
 */
export function runningAnimations(root: Element): AnimationHandle {
  const animations = root
    .getAnimations({ subtree: true })
    .filter(
      (a) =>
        a.playState !== 'finished' &&
        a.effect?.getComputedTiming().endTime !== Infinity
    );
  return {
    finished: Promise.all(
      animations.map((a) =>
        a.finished.then(
          () => undefined,
          () => undefined
        )
      )
    ).then(() => undefined),
    finish() {
      for (const animation of animations) {
        try {
          animation.finish();
        } catch {
          animation.cancel();
        }
      }
    },
    cancel() {
      for (const animation of animations) animation.cancel();
    },
  };
}

/**
 * Apply a change that starts CSS transitions (a class, a data attribute, a
 * style) and wrap the transitions it started. Reading `getAnimations()`
 * makes the browser compute styles, which is what starts them.
 */
export function cssTransition(
  root: Element,
  change: () => void
): AnimationHandle {
  change();
  return runningAnimations(root);
}

/**
 * An animation that is only a length of time, for graphics that draw each
 * frame themselves (a canvas): `progress()` says how far it has come, from
 * 0 to 1, and `finish()` jumps to 1.
 */
export function timedAnimation(
  ms: number,
  now: () => number = () => performance.now()
): AnimationHandle & { progress(): number } {
  const start = now();
  // Not a positive length (0, negative, NaN): finished at once.
  let done = !(ms > 0);
  let resolve!: () => void;
  const finished = new Promise<void>((r) => (resolve = r));
  // Longer than a timer can wait (24.8 days): it would fire at once.
  const timer =
    !done && ms <= maxTimeout
      ? setTimeout(() => {
          done = true;
          resolve();
        }, ms)
      : undefined;
  if (done) resolve();
  return {
    finished,
    progress: () => (done ? 1 : Math.min(1, (now() - start) / ms)),
    finish() {
      done = true;
      clearTimeout(timer);
      resolve();
    },
  };
}
