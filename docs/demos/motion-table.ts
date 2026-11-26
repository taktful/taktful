import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div style="height: 240px; display: flex; align-items: end; padding-left: 280px;
    border-bottom: 2px solid #8b8f96">
    <div class="ball" style="width: 24px; height: 24px; border-radius: 50%;
      background: #ffb000"></div>
  </div>`;

// Quadratic drag and a floor, stepped once at 1 kHz over 2 s: 2,001 rows.
const DT = 0.001;
const ys = new Float64Array(2001);
let y = 0;
let v = -900;
for (let k = 0; k < ys.length; k++) {
  ys[k] = y;
  v += (1200 - 0.002 * v * Math.abs(v)) * DT;
  y += v * DT;
  if (y > 0) {
    y = 0; // the floor
    v = -0.6 * v;
  }
}

// Linear interpolation between rows: a pure function of the time.
const sampleY = (s: number) => {
  const f = Math.min(Math.max(s / DT, 0), ys.length - 1);
  const k = Math.min(Math.floor(f), ys.length - 2);
  return ys[k]! + (ys[k + 1]! - ys[k]!) * (f - k);
};

export default function (stage: HTMLElement) {
  return to(within(stage).one('.ball'), {
    y: { from: 0, to: 2, map: sampleY },
    duration: 2000,
    ease: 'linear',
  });
}
