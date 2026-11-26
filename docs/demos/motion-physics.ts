import { hash, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import { physics } from '@taktful/tempo/motion';

export const html = `
  <div style="position: relative; height: 320px">
    ${'<div class="dot" style="position: absolute; left: 50%; top: 220px"></div>'.repeat(24)}
  </div>`;

export default function (stage: HTMLElement) {
  return to(within(stage).all('.dot'), {
    // Per target: each spark's speed and direction from the seeded hash.
    ...physics({
      velocity: (i) => 450 + hash(1, i) * 250,
      angle: (i) => -90 + (hash(2, i) - 0.5) * 90,
      gravity: 600,
      drag: 1.5,
      duration: 1200,
    }),
    opacity: { to: 0, duration: 1200, ease: 'inQuad' },
  });
}
