import { at, par, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">at(0, …)</span><div class="box a"></div></div>
    <div class="row"><span class="label">at(400, …)</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">at(-400, …)</span><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const slide = (box: Element | null) =>
    to(box, { x: 300, duration: 1000, ease: 'linear' });

  return par(
    at(0, slide($.one('.a'))),
    at(400, slide($.one('.b'))), // starts 400 ms later
    at(-400, slide($.one('.c'))) // starts 400 ms in, already part way
  );
}
