import { back, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">back(0.5)</span><div class="box a"></div></div>
    <div class="row"><span class="label">back()</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">back(3)</span><div class="box blue c"></div></div>
    <div class="row"><span class="label">back(2, 'inOut')</span><div class="box red d"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 1200 } })
    .to($.one('.a'), { x: 300, ease: back(0.5) })
    .to($.one('.b'), { x: 300, ease: back() }, 0) // the same as 'outBack'
    .to($.one('.c'), { x: 300, ease: back(3) }, 0)
    .to($.one('.d'), { x: 300, ease: back(2, 'inOut') }, 0);
}
