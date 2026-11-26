import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { customEase } from '@taktful/tempo/ease';

const paths = [
  'M0,0 C0.25,0 0.3,1.15 0.6,1.1 C0.8,1.06 0.85,1 1,1',
  'M0,0 L0.4,0.2 L0.4,0.7 L1,1', // a vertical piece is a jump
];

// The plots draw the same path data, flipped so y goes up.
const W = 160;
const H = 90;
export const html = `
  <div class="row" style="gap: 48px">
    ${paths
      .map(
        (d) => `
      <div style="position: relative; padding: 20px 0">
        <svg width="${W}" height="${H}" style="display: block">
          <path d="${d}" transform="translate(0 ${H}) scale(${W} ${-H})"
            vector-effect="non-scaling-stroke" stroke="#6aa7ff" stroke-width="1.5" fill="none" />
        </svg>
        <div class="dot" style="position: absolute; left: -7px; top: ${20 + H - 7}px"></div>
      </div>`
      )
      .join('')}
  </div>`;

export default function (stage: HTMLElement) {
  const dots = within(stage).all('.dot');
  const tl = timeline({ defaults: { duration: 1800 } });
  paths.forEach((path, i) =>
    tl.to(
      dots[i],
      { x: { to: W, ease: 'linear' }, y: { to: -H, ease: customEase(path) } },
      0
    )
  );
  return tl;
}
