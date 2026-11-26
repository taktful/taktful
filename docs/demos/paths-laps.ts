import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { motionPath } from '@taktful/tempo/path';

// A closed path: it ends in Z.
const RING = 'M100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z';

export const html = `
  <div style="position: relative; height: 200px">
    <svg width="600" height="200" style="position: absolute">
      <path d="${RING}" fill="none" stroke="#8b8f96" stroke-dasharray="4 6" />
      <path d="${RING}" transform="translate(300 0)" fill="none"
        stroke="#8b8f96" stroke-dasharray="4 6" />
    </svg>
    <div class="arrow" style="position: absolute; left: -12px; top: -8px;
      width: 24px; height: 16px; background: #ffb000;
      clip-path: polygon(0 0, 100% 50%, 0 100%)"></div>
    <div class="arrow" style="position: absolute; left: -12px; top: -8px;
      width: 24px; height: 16px; background: #3ed6b5;
      clip-path: polygon(0 0, 100% 50%, 0 100%)"></div>
  </div>`;

export default function (stage: HTMLElement) {
  const [a, b] = within(stage).all('.arrow');
  const opts = { duration: 3000, ease: 'inOutSine' } as const;

  return (
    timeline()
      // Twice round: the angle keeps turning, with no jump at the seam.
      .to(a, { ...motionPath(RING, { end: 2, rotate: true }), ...opts })
      // From half way round back to the start, the arrow turned by 180°.
      .to(
        b,
        {
          ...motionPath(RING, {
            start: 0.5,
            end: 0,
            rotate: 180,
            offset: [300, 0],
          }),
          ...opts,
        },
        0
      )
  );
}
