import { drawTarget, to } from '@taktful/tempo';
import { measurePath } from '@taktful/tempo/path';

const D = 'M20 160 C120 -20 240 -20 300 100 S480 220 580 40';

export const html = `<canvas width="600" height="200"></canvas><div class="readout"></div>`;

export default function (stage: HTMLElement) {
  const ctx = stage.querySelector('canvas')!.getContext('2d')!;
  const readout = stage.querySelector('.readout')!;
  const m = measurePath(D);
  const line = new Path2D(D);

  // A plain object that draws itself after each write (drawTarget).
  const probe = {
    u: 0,
    [drawTarget]() {
      const { x, y, angle } = m.at(this.u);
      const a = (angle * Math.PI) / 180;
      ctx.clearRect(0, 0, 600, 200);
      ctx.strokeStyle = '#8b8f96';
      ctx.stroke(line);
      ctx.strokeStyle = '#3ed6b5';
      ctx.beginPath();
      ctx.moveTo(x - 40 * Math.cos(a), y - 40 * Math.sin(a));
      ctx.lineTo(x + 40 * Math.cos(a), y + 40 * Math.sin(a));
      ctx.stroke();
      ctx.fillStyle = '#ffb000';
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, 2 * Math.PI);
      ctx.fill();
      readout.textContent =
        `length ${m.length.toFixed(2)}  closed ${m.closed}\n` +
        `at(${this.u.toFixed(2)}) = { x: ${x.toFixed(1)}, y: ${y.toFixed(1)}, angle: ${angle.toFixed(1)} }`;
    },
  };

  return to(probe, { u: 1, duration: 2400, ease: 'linear' });
}
