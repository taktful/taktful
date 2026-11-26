import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row" style="height: 120px"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  return to(within(stage).one('.box'), {
    keyframes: [
      { x: 300, duration: 600, ease: 'outCubic' },
      { y: -40, rotate: 90 }, // a share of what is left: 400 ms
      { x: 0, y: 0, rotate: 180 }, // 400 ms
      { scale: 1.4, duration: 300, ease: 'outBack' },
    ],
    duration: 1700,
    ease: 'inOutQuad',
  });
}
