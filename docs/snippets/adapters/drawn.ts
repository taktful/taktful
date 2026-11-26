import {
  elementOf,
  GraphicController,
  type AnimationHandle,
  type Animator,
  type AnimatorHost,
  type GraphicHooks,
  type SetupOptions,
} from '@taktful/core';
import { replay, type ReplayParts } from '@taktful/core/animator';
import type { GraphicDescriptor } from '@taktful/schema';

/** A toy animation: how long it takes, and what it draws at a progress. */
export interface Drawn {
  duration: number;
  draw(progress: number): void;
}

const progressOf = (animation: Drawn, elapsed: number) =>
  animation.duration > 0 ? Math.min(1, elapsed / animation.duration) : 1;

/** Real time: drawn on animation frames until it ends. */
function toHandle(animation: Drawn): AnimationHandle {
  let done!: () => void;
  const finished = new Promise<void>((resolve) => (done = resolve));
  const start = performance.now();
  let frame = requestAnimationFrame(function tick(now) {
    const progress = progressOf(animation, now - start);
    animation.draw(progress);
    if (progress < 1) frame = requestAnimationFrame(tick);
    else done();
  });
  return {
    finished,
    finish() {
      cancelAnimationFrame(frame);
      animation.draw(1);
      done();
    },
    cancel() {
      cancelAnimationFrame(frame);
      done();
    },
  };
}

/**
 * Non-real time by replay: each animation a hook returned is one part,
 * drawn at its place in the frame. A real adapter's revert puts back what
 * was there before the part drew; this one draws its start.
 */
const parts: ReplayParts<Drawn, Drawn> = {
  build: (returned) => returned,
  length: (part) => part.duration,
  place: (part, elapsed) => part.draw(progressOf(part, elapsed)),
  toEnd: (part) => part.draw(1),
  revert: (part) => part.draw(0),
};

export function drawnAnimator<D extends GraphicDescriptor>(
  graphic: AnimatorHost<D, Drawn>
): Animator<Drawn> {
  return { toHandle, ...replay(graphic, parts) };
}

export type DrawnHooks<D extends GraphicDescriptor, P = unknown> = GraphicHooks<
  D,
  Drawn,
  P
>;

export type DrawnOptions<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
> = SetupOptions<D, Drawn, DrawnHooks<D, P>, H>;

/** The element function, as tempoElement() is tempo's. */
export function drawnElement<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(descriptor: D, options: DrawnOptions<D, P, H>) {
  return elementOf(
    descriptor,
    (host) =>
      new GraphicController(host, descriptor, {
        ...options,
        animator: drawnAnimator<D>,
      })
  );
}
