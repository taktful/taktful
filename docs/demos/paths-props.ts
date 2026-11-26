import { to } from '@taktful/tempo';
import { within } from '@taktful/html';
import { motionPath } from '@taktful/tempo/path';

const D = 'M40 160 Q300 -80 560 160';

export const html = `
  <svg width="600" height="200">
    <path d="${D}" fill="none" stroke="#8b8f96" stroke-dasharray="4 6" />
    <circle cx="40" cy="160" r="12" fill="#6aa7ff" />
  </svg>`;

export default function (stage: HTMLElement) {
  // The circle's own attributes take the point: no transform at all.
  return to(within(stage).one('circle'), {
    ...motionPath(D, { props: ['attr:cx', 'attr:cy'] }),
    duration: 1600,
    ease: 'inOutQuad',
  });
}
