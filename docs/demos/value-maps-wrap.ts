import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

const digits = Array.from({ length: 11 }, (_, d) => `<div>${d % 10}</div>`);

export const html = `
  <div class="big" style="height: 48px; overflow: hidden">
    <div class="column">${digits.join('')}</div>
  </div>`;

export default function (stage: HTMLElement) {
  // One digit column, 48 px per digit. The parameter runs 0 → 27; the
  // map wraps it, so the column rolls round almost three times.
  return to(within(stage).one('.column'), {
    y: { from: 0, to: 27, map: (v: number) => -(v % 10) * 48 },
    duration: 3000,
    ease: 'inOutQuad',
  });
}
