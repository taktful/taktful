import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">default</span><div class="box a" style="border: 4px solid #fff"></div></div>
    <div class="row"><span class="label">switch: 0</span><div class="box teal b" style="visibility: hidden"></div></div>
    <div class="row"><span class="label">switch: 1</span><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return (
    timeline({ defaults: { duration: 1500, ease: 'linear' } })
      .to($.one('.a'), { x: 300, borderStyle: 'dashed' })
      // Visible from the first frame of the tween...
      .to($.one('.b'), { x: 300, visibility: { to: 'visible', switch: 0 } }, 0)
      // ...or hidden only at its end.
      .to($.one('.c'), { x: 300, visibility: { to: 'hidden', switch: 1 } }, 0)
  );
}
