import { fromTo } from '@taktful/tempo';
import { html } from '@taktful/html';

export default function (stage: HTMLElement) {
  // html`…` builds an element; an element given as a value is placed as is.
  const box = html`<div class="box"></div>`;
  stage.append(html`<div class="row">${box}</div>`);

  return fromTo(
    box,
    { x: 0, scale: 0.5, backgroundColor: '#6aa7ff' },
    { x: 300, scale: 1.5, backgroundColor: '#ff4136', duration: 1200 }
  );
}
