import { drawTarget, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <canvas width="640" height="120"></canvas>
  <div class="readout"></div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const canvas = $.one('canvas') as HTMLCanvasElement;
  const g = canvas.getContext('2d')!;

  // A plain object that draws itself after each write that changed it.
  const meter = {
    level: 0,
    hue: 40,
    [drawTarget]() {
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.fillStyle = `hsl(${this.hue} 100% 55%)`;
      for (let i = 0; i < 32; i++) {
        if (i / 32 < this.level) g.fillRect(i * 20, 20, 16, 80);
      }
    },
  };

  // The same numbers as text, on an element beside it.
  const readout = $.one('.readout');
  const percent = (from: number, to: number) => ({
    text: { from, to, format: (n: number) => `level ${Math.round(n)} %` },
  });

  return timeline({ defaults: { duration: 1200, ease: 'inOutCubic' } })
    .to(meter, { level: 1, hue: 160 })
    .to(readout, percent(0, 100), '<')
    .to(meter, { level: 0.35, duration: 800 })
    .to(readout, { ...percent(100, 35), duration: 800 }, '<');
}
