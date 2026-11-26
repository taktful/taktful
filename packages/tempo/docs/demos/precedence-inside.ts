import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  const box = within(stage).one('.box');
  const lin = { ease: 'linear' } as const;

  const nested = timeline()
    .to(box, { x: 100, duration: 300, ...lin })
    .to(box, { x: 400, duration: 400, ...lin }, 800);

  return (
    timeline()
      .add(nested)
      // From 500 on, this ranks above the whole nested timeline, its
      // tween at 800 included: the box never goes to 400.
      .to(box, { x: 200, y: 40, duration: 600, ...lin }, 500)
  );
}
