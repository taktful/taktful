import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row" style="height: 120px"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  // Four values, three segments of 500 ms; each segment is eased on its own.
  return to(within(stage).one('.box'), {
    x: [0, 300, 300, 0],
    y: [0, 0, -40, 0],
    duration: 1500,
    ease: 'inOutQuad',
  });
}
