import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">'outQuad'</span><div class="box a"></div></div>
    <div class="row"><span class="label">'linear'</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">'outBack'</span><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 1200 } })
    .to($.one('.a'), { x: 300 }) // the default ease
    .to($.one('.b'), { x: 300, ease: 'linear' }, 0)
    .to($.one('.c'), { x: 300, ease: 'outBack' }, 0);
}
