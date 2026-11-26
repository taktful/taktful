import { cubicBezier, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">CSS ease</span><div class="box a"></div></div>
    <div class="row"><span class="label">sharp</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">anticipate</span><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 1200 } })
    .to($.one('.a'), { x: 400, ease: cubicBezier(0.25, 0.1, 0.25, 1) })
    .to($.one('.b'), { x: 400, ease: cubicBezier(0.9, 0, 0.1, 1) }, 0)
    .to($.one('.c'), { x: 400, ease: cubicBezier(0.68, -0.6, 0.32, 1.6) }, 0);
}
