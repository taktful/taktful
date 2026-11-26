import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row">${'<div class="box"></div>'.repeat(7)}</div>`;

export default function (stage: HTMLElement) {
  // Each box starts 100 ms after the one before it.
  return to(within(stage).all('.box'), {
    y: 50,
    rotate: 90,
    duration: 600,
    stagger: 100,
  });
}
