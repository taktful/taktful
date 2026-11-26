import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">yoyo, 4</span><div class="box a"></div></div>
    <div class="row"><span class="label">yoyo, 3</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">no yoyo, 4</span><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 600, ease: 'inOutQuad' } })
    .to($.one('.a'), { x: 300, iterations: 4, yoyo: true }) // ends at the start
    .to($.one('.b'), { x: 300, iterations: 3, yoyo: true }, 0) // ends at 300
    .to($.one('.c'), { x: 300, iterations: 4 }, 0);
}
