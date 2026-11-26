import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  const box = within(stage).one('.box');

  return (
    timeline()
      .to(box, { x: 400, duration: 2000, ease: 'linear' })
      // Starts at 800 from wherever the slide has got to: 160 px.
      .to(box, { x: 0, y: 40, duration: 600 }, 800)
  );
}
