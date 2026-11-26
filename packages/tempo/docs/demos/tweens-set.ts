import { timeline } from '@taktful/tempo';
import { html } from '@taktful/html';

export default function (stage: HTMLElement) {
  const box = html`<div class="box"></div>`;
  stage.append(html`<div class="row">${box}</div>`);

  return (
    timeline()
      .to(box, { x: 200, duration: 600 })
      // A set has no length: from here on, the box is red.
      .set(box, { backgroundColor: '#ff4136' })
      .to(box, { x: 400, duration: 600 }, '+=300')
  );
}
