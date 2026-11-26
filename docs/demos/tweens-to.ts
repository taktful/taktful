import { to } from '@taktful/tempo';
import { collectRefs, html } from '@taktful/html';

export default function (stage: HTMLElement) {
  const { box } = collectRefs(
    stage.appendChild(
      html`<div class="row"><div data-ref="box" class="box"></div></div>`
    ),
    { box: HTMLDivElement }
  );

  // From wherever the box is to x 400 px and a quarter turn.
  return to(box, { x: 400, rotate: 90, duration: 1000, ease: 'inOutCubic' });
}
