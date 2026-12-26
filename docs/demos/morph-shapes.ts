import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { morph } from '@taktful/tempo/path';

const CIRCLE = 'M100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z';
const STAR =
  'M100 10 L120 75 L190 75 L135 115 L155 185 L100 145 L45 185 L65 115 L10 75 L80 75 Z';
const SQUARE = 'M30 30 H170 V170 H30 Z';
// A square with a square hole: two subpaths.
const FRAME = 'M20 20 H180 V180 H20 Z M60 60 V140 H140 V60 Z';

export const html = `
  <svg width="600" height="200">
    <path class="a" d="${CIRCLE}" fill="#ffb000" />
    <path class="b" d="${CIRCLE}" fill="#6aa7ff" transform="translate(200 0)" />
    <path class="c" d="${FRAME}" fill="#3ed6b5" transform="translate(400 0)" />
  </svg>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const opts = { duration: 1400, ease: 'inOutCubic' } as const;

  return (
    timeline()
      .to($.one('.a'), { 'attr:d': { to: STAR, morph: morph() }, ...opts })
      .to($.one('.b'), { 'attr:d': { to: SQUARE, morph: morph() }, ...opts }, 0)
      // The hole has no partner in the circle: it shrinks to a point.
      .to($.one('.c'), { 'attr:d': { to: CIRCLE, morph: morph() }, ...opts }, 0)
  );
}
