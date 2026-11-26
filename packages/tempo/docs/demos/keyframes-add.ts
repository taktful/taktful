import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row" style="height: 110px"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  const box = within(stage).one('.box');

  return (
    timeline()
      .to(box, { x: 400, duration: 2000, ease: 'linear' })
      // Hops added on top of the move: y is a delta, one segment at a time.
      .to(
        box,
        {
          y: [0, -50, 0],
          compose: 'add',
          duration: 500,
          ease: 'inOutSine',
          iterations: 4,
        },
        0
      )
  );
}
