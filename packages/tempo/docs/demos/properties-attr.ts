import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <svg width="460" height="120" viewBox="0 0 460 120">
    <circle cx="40" cy="60" r="12" fill="#ffb000" />
    <rect x="380" y="20" width="20" height="80" fill="#6aa7ff" />
  </svg>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 1200, ease: 'inOutCubic' } })
    .to($.one('circle'), { 'attr:cx': 300, 'attr:r': 40 })
    .to($.one('rect'), { 'attr:width': 60, 'attr:fill': '#ff4136' }, 0);
}
