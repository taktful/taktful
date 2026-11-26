import { fromTo, to, type Animation } from 'taktful';
import type { InPlaceUpdate } from 'taktful';

/**
 * What an `update` hook returns to swap text in place: fade the old out, and
 * the new in once rendered. A function, so graphics can share it.
 */
export function textSwap(targets: HTMLElement[]): InPlaceUpdate<Animation> {
  return {
    out: () =>
      to(targets, { opacity: 0, y: -12, duration: 200, ease: 'inCubic' }),
    in: () =>
      fromTo(
        targets,
        { opacity: 0, y: 12 },
        { opacity: 1, y: 0, duration: 300, ease: 'outCubic' }
      ),
  };
}
