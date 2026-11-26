import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { drawPath } from '@taktful/tempo/path';

const D = 'M40 40 L560 40';

// Both strokes have round caps in their style.
export const html = `
  <svg width="600" height="140">
    <path d="${D}" fill="none" stroke="#ffb000" stroke-width="18"
      stroke-linecap="round" />
    <path d="${D}" transform="translate(0 60)" fill="none" stroke="#ff4136"
      stroke-width="18" stroke-linecap="round" />
  </svg>`;

export default function (stage: HTMLElement) {
  const [good, dotted] = within(stage).all('path');

  return (
    timeline({ defaults: { duration: 1200 } })
      .to(good, drawPath('0% 0%', '0% 100%', { caps: 'round' }), 600)
      // Without caps, the zero-length dash shows a round dot before it draws.
      .to(dotted, drawPath('0% 0%', '0% 100%'), 600)
  );
}
