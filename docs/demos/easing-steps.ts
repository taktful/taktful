import { steps, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">'end'</span><div class="box a"></div></div>
    <div class="row"><span class="label">'start'</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">'both'</span><div class="box blue c"></div></div>
    <div class="row"><span class="label">'none'</span><div class="box red d"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 2000 } })
    .to($.one('.a'), { x: 400, ease: steps(4) })
    .to($.one('.b'), { x: 400, ease: steps(4, 'start') }, 0)
    .to($.one('.c'), { x: 400, ease: steps(4, 'both') }, 0)
    .to($.one('.d'), { x: 400, ease: steps(4, 'none') }, 0);
}
