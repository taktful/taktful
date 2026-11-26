import { elastic, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">elastic()</span><div class="box a"></div></div>
    <div class="row"><span class="label">elastic(2)</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">elastic(1, 0.6)</span><div class="box blue c"></div></div>
    <div class="row"><span class="label">elastic(1, 0.3, 'in')</span><div class="box red d"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 1600 } })
    .to($.one('.a'), { x: 300, ease: elastic() }) // the same as 'outElastic'
    .to($.one('.b'), { x: 300, ease: elastic(2) }, 0)
    .to($.one('.c'), { x: 300, ease: elastic(1, 0.6) }, 0)
    .to($.one('.d'), { x: 300, ease: elastic(1, 0.3, 'in') }, 0);
}
