import { par, speed, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">1</span><div class="box a"></div></div>
    <div class="row"><span class="label">2</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">0.5</span><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const part = (box: Element | null) =>
    timeline()
      .to(box, { x: 300, duration: 600 })
      .to(box, { rotate: 180, duration: 400 });

  return par(
    part($.one('.a')), // 1000 ms
    speed(part($.one('.b')), 2), // 500 ms
    speed(part($.one('.c')), 0.5) // 2000 ms
  );
}
