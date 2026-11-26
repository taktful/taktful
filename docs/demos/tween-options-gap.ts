import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="dot"></div></div>`;

export default function (stage: HTMLElement) {
  // Grow, rest 600 ms, shrink, rest 600 ms: in a gap the dot holds the end
  // its last play reached.
  return to(within(stage).one('.dot'), {
    scale: 2.5,
    duration: 400,
    iterations: 4,
    yoyo: true,
    gap: 600,
  });
}
