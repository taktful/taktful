import { to } from '@taktful/tempo';
import { within } from '@taktful/html';
import { drawPath } from '@taktful/tempo/path';

// The stylesheet sets no dash: drawPath writes it, and lets go at the end.
export const html = `
  <svg width="600" height="200">
    <path d="M20 160 C120 -20 240 -20 300 100 S480 220 580 40"
      fill="none" stroke="#ffb000" stroke-width="6" />
  </svg>`;

export default function (stage: HTMLElement) {
  return to(within(stage).one('path'), {
    ...drawPath('0% 0%', '0% 100%'),
    duration: 1600,
  });
}
