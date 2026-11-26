import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">x, y</span><div class="box move"></div></div>
    <div class="row"><span class="label">rotate</span><div class="box teal spin"></div></div>
    <div class="row"><span class="label">scaleX, scaleY</span><div class="box blue grow"></div></div>
    <div class="row"><span class="label">skewX</span><div class="box red lean"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  // Each moves to x 300 as it changes, so they end in one column.
  return timeline({ defaults: { duration: 1200, ease: 'inOutCubic' } })
    .to($.one('.move'), { x: 300, y: -10 })
    .to($.one('.spin'), { x: 300, rotate: 135 }, 0)
    .to($.one('.grow'), { x: 300, scaleX: 2.5, scaleY: 0.5 }, 0)
    .to($.one('.lean'), { x: 300, skewX: -30 }, 0);
}
