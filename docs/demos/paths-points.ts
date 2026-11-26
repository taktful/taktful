import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { motionPath } from '@taktful/tempo/path';

const POINTS: [number, number][] = [
  [20, 160],
  [160, 30],
  [300, 150],
  [440, 40],
  [580, 120],
];

export const html = `
  <div style="position: relative; height: 200px">
    <svg width="600" height="200" style="position: absolute">
      <polyline points="${POINTS.join(' ')}" fill="none" stroke="#2a2e34" />
      ${POINTS.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4" fill="#8b8f96" />`).join('')}
    </svg>
    <div class="dot" style="position: absolute; left: -7px; top: -7px"></div>
    <div class="dot" style="position: absolute; left: -7px; top: -7px; background: #3ed6b5"></div>
    <div class="dot" style="position: absolute; left: -7px; top: -7px; background: #6aa7ff"></div>
  </div>`;

export default function (stage: HTMLElement) {
  const [straight, smooth, loose] = within(stage).all('.dot');
  const opts = { duration: 2400, ease: 'inOutSine' } as const;

  return timeline()
    .to(straight, { ...motionPath(POINTS, { curviness: 0 }), ...opts })
    .to(smooth, { ...motionPath(POINTS), ...opts }, 0) // curviness 1
    .to(loose, { ...motionPath(POINTS, { curviness: 2 }), ...opts }, 0);
}
