import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  const box = within(stage).one('.box');

  // Each step starts from where the last one left the box.
  return timeline({ defaults: { duration: 400, ease: 'outCubic' } })
    .to(box, { x: '+=100' })
    .to(box, { x: '+=100', rotate: '+=90' })
    .to(box, { x: '+=100', rotate: '+=90' })
    .to(box, { x: '-=150', rotate: '-=180' });
}
