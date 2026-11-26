import { to } from '@taktful/tempo';
import { within } from '@taktful/html';
import { motionPath } from '@taktful/tempo/path';

const D = 'M20 160 C120 -20 240 -20 300 100 S480 220 580 40';

export const html = `
  <div style="position: relative; height: 200px">
    <svg width="600" height="200" style="position: absolute">
      <path d="${D}" fill="none" stroke="#8b8f96" stroke-dasharray="4 6" />
    </svg>
    <div class="arrow" style="position: absolute; left: -16px; top: -10px;
      width: 32px; height: 20px; background: #ffb000;
      clip-path: polygon(0 0, 100% 50%, 0 100%)"></div>
  </div>`;

export default function (stage: HTMLElement) {
  // The path's (0, 0) is where the arrow rests: the corner of the box.
  return to(within(stage).one('.arrow'), {
    ...motionPath(D, { rotate: true }),
    duration: 2400,
    ease: 'inOutSine',
  });
}
