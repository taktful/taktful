import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="box" style="width: 0%"></div>`;

export default function (stage: HTMLElement) {
  // The parameter is a share, 0 to 1; the map gives percent in whole steps.
  return to(within(stage).one('.box'), {
    width: {
      from: 0,
      to: 0.8,
      map: (v: number) => Math.floor(v * 10) * 10,
      unit: '%',
    },
    duration: 2000,
    ease: 'linear',
  });
}
