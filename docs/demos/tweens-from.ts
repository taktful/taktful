import { from } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="row">
    <div class="box"></div><div class="box teal"></div><div class="box blue"></div>
  </div>`;

export default function (stage: HTMLElement) {
  // From these values to what the page shows: the boxes' own styles.
  return from(within(stage).all('.box'), {
    y: -60,
    opacity: 0,
    duration: 700,
    stagger: 120,
    ease: 'outBack',
  });
}
