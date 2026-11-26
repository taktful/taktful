import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { drawPath } from '@taktful/tempo/path';

const D = 'M20 30 C200 -10 400 70 580 30';

export const html = `
  <svg width="600" height="200">
    <path d="${D}" fill="none" stroke="#ffb000" stroke-width="6" />
    <path d="${D}" transform="translate(0 70)" fill="none" stroke="#3ed6b5" stroke-width="6" />
    <path d="${D}" transform="translate(0 140)" fill="none" stroke="#6aa7ff" stroke-width="6" />
  </svg>`;

export default function (stage: HTMLElement) {
  const [a, b, c] = within(stage).all('path');

  return (
    timeline({ defaults: { duration: 1600 } })
      // Out from the middle.
      .to(a, drawPath('50% 50%', '0% 100%'), 0)
      // A tenth of the path travelling along it.
      .to(b, drawPath([0, 0.1], [0.9, 1], { ease: 'inOutSine' }), 0)
      // Drawn on, then off at the far end.
      .to(c, drawPath('0% 0%', '0% 100%'), 0)
      .to(c, drawPath('0% 100%', '100% 100%'), '+=400')
  );
}
