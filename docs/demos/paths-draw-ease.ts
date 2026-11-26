import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { drawPath } from '@taktful/tempo/path';

const D = 'M120 20 L580 20';

export const html = `
  <div style="position: relative">
    <span class="label" style="position: absolute; top: 12px">outQuad</span>
    <span class="label" style="position: absolute; top: 62px">linear</span>
    <span class="label" style="position: absolute; top: 112px">inOutCubic</span>
    <svg width="600" height="140">
      <path d="${D}" fill="none" stroke="#ffb000" stroke-width="6" />
      <path d="${D}" transform="translate(0 50)" fill="none" stroke="#3ed6b5" stroke-width="6" />
      <path d="${D}" transform="translate(0 100)" fill="none" stroke="#6aa7ff" stroke-width="6" />
    </svg>
  </div>`;

export default function (stage: HTMLElement) {
  const [a, b, c] = within(stage).all('path');
  const on = (ease?: 'linear' | 'inOutCubic') =>
    drawPath('0% 0%', '0% 100%', ease ? { ease } : {});

  // With no ease of its own, the first draw takes the tween's, here the
  // built-in 'outQuad'; the others keep theirs whatever the tween's is.
  return timeline({ defaults: { duration: 1400 } })
    .to(a, on(), 0)
    .to(b, on('linear'), 0)
    .to(c, on('inOutCubic'), 0);
}
