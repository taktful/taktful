import { drawTarget, to } from '@taktful/tempo';
import { morph } from '@taktful/tempo/path';

const CIRCLE = 'M100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z';
const STAR =
  'M100 10 L120 75 L190 75 L135 115 L155 185 L100 145 L45 185 L65 115 L10 75 L80 75 Z';

export const html = `<canvas width="600" height="200"></canvas><div class="readout"></div>`;

export default function (stage: HTMLElement) {
  const ctx = stage.querySelector('canvas')!.getContext('2d')!;
  const readout = stage.querySelector('.readout')!;

  // A plain object holding path data, drawn with Path2D after each write.
  const shape = {
    d: CIRCLE,
    [drawTarget]() {
      ctx.clearRect(0, 0, 600, 200);
      ctx.fillStyle = '#3ed6b5';
      ctx.fill(new Path2D(this.d));
      readout.textContent = this.d.slice(0, 64) + '…';
    },
  };

  return to(shape, {
    d: { to: STAR, morph: morph() },
    duration: 1400,
    ease: 'inOutCubic',
  });
}
