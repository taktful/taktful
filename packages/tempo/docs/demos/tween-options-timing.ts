import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="box"></div><div class="box teal"></div>
    <div class="box blue"></div><div class="box red"></div>
  </div>`;

export default function (stage: HTMLElement) {
  return to(within(stage).all('.box'), {
    x: 300,
    // Of the index and the count, never of the target.
    duration: (i, n) => 400 + (i / (n - 1)) * 1200,
    delay: (i) => (i % 2) * 200,
    ease: 'inOutCubic',
  });
}
