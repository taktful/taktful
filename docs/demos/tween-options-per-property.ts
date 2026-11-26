import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="plate" style="opacity: 0">Weather</div>`;

export default function (stage: HTMLElement) {
  return to(within(stage).one('.plate'), {
    x: { from: -300, to: 0, duration: 900, ease: 'outCubic' },
    opacity: { to: 1, duration: 300 },
    rotate: { from: -8, to: 0, delay: 600, duration: 600, ease: 'outBack' },
    // The tween's own options apply to every property that gives none.
    duration: 500,
    ease: 'outQuad',
  });
}
