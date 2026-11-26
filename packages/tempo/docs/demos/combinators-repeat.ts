import { par, repeat, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">3</span><div class="box a"></div></div>
    <div class="row"><span class="label">yoyo</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">2.5, gap</span><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const slide = (box: Element | null) => to(box, { x: 300, duration: 500 });

  return par(
    repeat(slide($.one('.a')), { iterations: 3 }),
    repeat(slide($.one('.b')), { iterations: 4, yoyo: true }),
    // Two and a half plays, 250 ms apart: the last stops half way.
    repeat(slide($.one('.c')), { iterations: 2.5, gap: 250 })
  );
}
