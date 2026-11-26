import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row">${'<div class="box teal"></div>'.repeat(7)}</div>`;

export default function (stage: HTMLElement) {
  // Offsets that grow: 0, 15, 60, 135, 240, 375, 540 ms.
  return to(within(stage).all('.box'), {
    y: 50,
    duration: 500,
    stagger: (i) => 15 * i * i,
  });
}
