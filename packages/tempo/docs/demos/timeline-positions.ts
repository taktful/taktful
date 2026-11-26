import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">first</span><div class="box a"></div></div>
    <div class="row"><span class="label">omitted</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">'-=200'</span><div class="box blue c"></div></div>
    <div class="row"><span class="label">'&lt;'</span><div class="box blue d"></div></div>
    <div class="row"><span class="label">'&lt;+=150'</span><div class="box teal e"></div></div>
    <div class="row"><span class="label">0</span><div class="box red f"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const move = { x: 300, duration: 600 };

  return timeline()
    .to($.one('.a'), move) // 0 to 600
    .to($.one('.b'), move) // the end so far: 600
    .to($.one('.c'), move, '-=200') // 1200 - 200 = 1000
    .to($.one('.d'), move, '<') // the last tween's start: 1000
    .to($.one('.e'), move, '<+=150') // 1000 + 150
    .to($.one('.f'), move, 0); // 0 ms from the start
}
