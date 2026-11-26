import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { motionPath } from '@taktful/tempo/path';

// Drawn in its own units, 0 to 100.
const D = 'M0 50 C25 0 75 0 100 50 S175 100 200 50';

export const html = `
  <div style="position: relative; height: 200px">
    <svg width="600" height="200" style="position: absolute">
      <path d="${D}" transform="translate(20 10)" fill="none"
        stroke="#8b8f96" stroke-dasharray="4 6" />
      <path d="${D}" transform="matrix(1.5 0 0 -1.5 280 190)" fill="none"
        stroke="#8b8f96" stroke-dasharray="4 6" />
    </svg>
    <div class="dot" style="position: absolute; left: -7px; top: -7px"></div>
    <div class="dot" style="position: absolute; left: -7px; top: -7px; background: #3ed6b5"></div>
  </div>`;

export default function (stage: HTMLElement) {
  const [a, b] = within(stage).all('.dot');
  const opts = { duration: 2000, ease: 'inOutSine' } as const;

  return (
    timeline()
      // Moved by 20, 10.
      .to(a, { ...motionPath(D, { offset: [20, 10] }), ...opts })
      // Scaled by 1.5, flipped vertically and moved: an SVG matrix.
      .to(
        b,
        { ...motionPath(D, { align: [1.5, 0, 0, -1.5, 280, 190] }), ...opts },
        0
      )
  );
}
