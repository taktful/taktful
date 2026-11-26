import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  const box = within(stage).one('.box');

  return (
    timeline()
      .to(box, { x: 400, duration: 2400, ease: 'inOutSine' })
      // Adds to the value below it instead of replacing it.
      .to(
        box,
        {
          y: -40,
          rotate: 180,
          compose: 'add',
          duration: 300,
          iterations: 4,
          yoyo: true,
        },
        600
      )
  );
}
