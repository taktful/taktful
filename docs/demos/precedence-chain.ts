import { repeat, seq, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  const box = within(stage).one('.box');

  // The second to starts from the end of the first, in every copy.
  return repeat(
    seq(
      to(box, { x: 150, duration: 500 }),
      to(box, { x: 300, rotate: 90, duration: 500 })
    ),
    { iterations: 3, gap: 300 }
  );
}
