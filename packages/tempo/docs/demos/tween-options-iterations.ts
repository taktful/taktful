import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">2</span><div class="box a"></div></div>
    <div class="row"><span class="label">2.5</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">Infinity</span><div class="box blue c"></div></div>
  </div>`;

// The scrubber shows the first 4 s of the endless row.
export const span = 4000;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 800, ease: 'inOutQuad' } })
    .to($.one('.a'), { x: 300, iterations: 2 })
    .to($.one('.b'), { x: 300, iterations: 2.5 }, 0)
    .to($.one('.c'), { x: 300, iterations: Infinity }, 0);
}
