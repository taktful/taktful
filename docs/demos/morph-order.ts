import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { morph } from '@taktful/tempo/path';

const CIRCLE = 'M100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z';
const SQUARES =
  'M20 20 h70 v70 h-70 Z M110 20 h70 v70 h-70 Z M20 110 h70 v70 h-70 Z M110 110 h70 v70 h-70 Z';

export const html = `
  <svg width="600" height="200">
    <path d="${CIRCLE}" fill="#ffb000" />
    <path d="${CIRCLE}" fill="#6aa7ff" transform="translate(300 0)" />
  </svg>`;

export default function (stage: HTMLElement) {
  const [a, b] = within(stage).all('path');
  const opts = { duration: 1400, ease: 'inOutCubic' } as const;

  return (
    timeline()
      // The areas tie, so the circle becomes the first square.
      .to(a, { 'attr:d': { to: SQUARES, morph: morph() }, ...opts })
      // order: the circle (from's subpath 0) becomes to's subpath 3.
      .to(
        b,
        { 'attr:d': { to: SQUARES, morph: morph({ order: [3] }) }, ...opts },
        0
      )
  );
}
