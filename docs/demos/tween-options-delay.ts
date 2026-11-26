import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">delay 0</span><div class="box a"></div></div>
    <div class="row"><span class="label">delay 300</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">delay 600</span><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  // All three are placed at 0; the delay is part of each tween.
  return timeline({ defaults: { duration: 600 } })
    .to($.one('.a'), { x: 300 })
    .to($.one('.b'), { x: 300, delay: 300 }, 0)
    .to($.one('.c'), { x: 300, delay: 600 }, 0);
}
