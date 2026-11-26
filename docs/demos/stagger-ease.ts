import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

const boxes = '<div class="box small"></div>'.repeat(12);

export const html = `
  <div class="rows">
    <div class="row even"><span class="label">no ease</span>${boxes}</div>
    <div class="row eased"><span class="label">'inQuad'</span>${boxes}</div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  // The same 1200 ms spread; the ease decides how it is shared out.
  return timeline({ defaults: { duration: 300 } })
    .to($.all('.even .box'), { y: -16, stagger: { amount: 1200 } })
    .to(
      $.all('.eased .box'),
      { y: -16, stagger: { amount: 1200, ease: 'inQuad' } },
      0
    );
}
