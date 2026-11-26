import { eases, timeline, type EaseName } from '@taktful/tempo';
import { within } from '@taktful/html';

const kinds = ['in', 'out', 'inOut'] as const;
const families =
  'Quad Cubic Quart Quint Sine Expo Circ Back Elastic Bounce'.split(' ');
const names = families.flatMap((f) => kinds.map((k) => `${k}${f}` as EaseName));

// Each curve is drawn from eases[name] itself, at 50 points.
const W = 100;
const H = 50;
const curve = (name: EaseName) =>
  Array.from(
    { length: 51 },
    (_, i) => `${i ? 'L' : 'M'}${i * 2},${H - eases[name](i / 50) * H}`
  ).join(' ');

export const html = `
  <div class="grid" style="grid-template-columns: repeat(6, auto); gap: 6px 18px">
    ${names
      .map(
        (name) => `
      <div style="position: relative">
        <svg width="${W}" height="${H}" style="display: block; margin: 18px 0 10px">
          <path d="M0,${H} L${W},0" stroke="#2a2e34" stroke-dasharray="3 3" fill="none" />
          <path d="${curve(name)}" stroke="#6aa7ff" stroke-width="1.5" fill="none" />
        </svg>
        <div class="dot" style="position: absolute; left: -4px; top: ${18 + H - 4}px; width: 8px; height: 8px"></div>
        <span class="label">${name}</span>
      </div>`
      )
      .join('')}
  </div>`;

export default function (stage: HTMLElement) {
  const dots = within(stage).all('.dot');
  const tl = timeline({ defaults: { duration: 1500 } });
  // Time runs along x; y follows the ease.
  names.forEach((name, i) =>
    tl.to(
      dots[i],
      { x: { to: W, ease: 'linear' }, y: { to: -H, ease: name } },
      0
    )
  );
  return tl;
}
