import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">400</span><div class="box a"></div></div>
    <div class="row"><span class="label">500 (default)</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">1200</span><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline()
    .to($.one('.a'), { x: 300, duration: 400 })
    .to($.one('.b'), { x: 300 }, 0)
    .to($.one('.c'), { x: 300, duration: 1200 }, 0);
}
