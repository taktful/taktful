import { par, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><div class="box a"></div></div>
    <div class="row"><div class="box teal b"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  // Both start at 0; the whole lasts as long as the longest, 1500 ms.
  return par(
    to($.one('.a'), { x: 300, duration: 800 }),
    to($.one('.b'), { x: 300, duration: 1500 })
  );
}
