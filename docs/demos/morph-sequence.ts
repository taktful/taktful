import { seq, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import { morph } from '@taktful/tempo/path';

const CIRCLE = 'M100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z';
const STAR =
  'M100 10 L120 75 L190 75 L135 115 L155 185 L100 145 L45 185 L65 115 L10 75 L80 75 Z';
const DROP =
  'M100 10 C100 10 170 100 170 130 A70 70 0 0 1 30 130 C30 100 100 10 100 10 Z';

export const html = `
  <svg width="600" height="200">
    <path d="${CIRCLE}" fill="#6aa7ff" transform="translate(200 0)" />
  </svg>`;

export default function (stage: HTMLElement) {
  const shape = within(stage).one('path');
  const step = (d: string) =>
    to(shape, {
      'attr:d': { to: d, morph: morph() },
      duration: 900,
      ease: 'inOutCubic',
    });

  // One tween per shape: keyframes cannot take a morph.
  return seq(step(STAR), step(DROP), step(CIRCLE));
}
