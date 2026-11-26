import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row four">${'<div class="box"></div>'.repeat(4)}</div>
    <div class="row nine">${'<div class="box small"></div>'.repeat(9)}</div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  // amount is the whole spread: the last target starts 600 ms after the
  // first, however many there are.
  return timeline({ defaults: { duration: 500 } })
    .to($.all('.four .box'), {
      rotate: 180,
      scale: 0.4,
      stagger: { amount: 600 },
    })
    .to(
      $.all('.nine .box'),
      { rotate: 180, scale: 0.4, stagger: { amount: 600 } },
      0
    );
}
