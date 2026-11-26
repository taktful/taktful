import { seq, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  const box = within(stage).one('.box');

  // Each starts where the one before ends, and from its value.
  return seq(
    to(box, { x: 300, duration: 600 }),
    to(box, { y: 60, rotate: 90, duration: 400 }),
    to(box, { x: 0, duration: 600 })
  );
}
