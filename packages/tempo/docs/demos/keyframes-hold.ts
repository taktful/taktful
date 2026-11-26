import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="plate" style="opacity: 0">Breaking</div>`;

export default function (stage: HTMLElement) {
  // Every keyframe gives a duration, so the tween lasts their sum: 2000.
  return to(within(stage).one('.plate'), {
    keyframes: [
      { opacity: 1, x: 40, duration: 400, ease: 'outCubic' },
      { duration: 1200 }, // sets nothing: holds every property
      { opacity: 0, x: 80, duration: 400, ease: 'inCubic' },
    ],
  });
}
