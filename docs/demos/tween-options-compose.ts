import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  const box = within(stage).one('.box');

  return (
    timeline()
      .to(box, { x: 400, duration: 2400, ease: 'inOutSine' })
      // Added on top of the move: a delta from 0, not a value of its own.
      .to(
        box,
        {
          y: { from: 0, to: -30 },
          rotate: { from: -10, to: 10 },
          compose: 'add',
          duration: 300,
          iterations: 8,
          yoyo: true,
          ease: 'inOutSine',
        },
        0
      )
  );
}
