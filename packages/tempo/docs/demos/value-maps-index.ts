import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="row" style="height: 140px; align-items: end">
    ${'<div class="dot"></div>'.repeat(8)}
  </div>`;

export default function (stage: HTMLElement) {
  // One arc per dot: i and n are fixed when the tween is placed.
  return to(within(stage).all('.dot'), {
    y: {
      from: 0,
      to: 1,
      map: (v: number, i: number, n: number) =>
        -Math.sin(v * Math.PI) * (20 + (100 * i) / (n - 1)),
    },
    duration: 1600,
    ease: 'linear',
  });
}
