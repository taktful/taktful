import { to } from '@taktful/tempo';
import { within } from '@taktful/html';
import { wiggle } from '@taktful/tempo/motion';

export const html = `
  <div class="row" style="gap: 40px; padding-left: 20px">
    <div class="box"></div><div class="box"></div>
    <div class="box"></div><div class="box"></div>
  </div>`;

export default function (stage: HTMLElement) {
  const w = wiggle({ amplitude: 0.1, wiggles: 4, type: 'easeInOut' });

  // scale is a factor: wrap the offset about 1. The amplitude grows with i.
  return to(within(stage).all('.box'), {
    scale: {
      ...w,
      map: (p: number, i: number, n: number) => 1 + (i + 1) * w.map(p, i, n),
    },
    duration: 1200,
  });
}
