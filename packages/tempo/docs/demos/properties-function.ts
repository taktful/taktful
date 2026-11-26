import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="row" style="height: 170px; align-items: end">
    <div class="box" data-goal="80"></div>
    <div class="box teal" data-goal="20"></div>
    <div class="box blue" data-goal="110"></div>
    <div class="box red" data-goal="50"></div>
  </div>`;

export default function (stage: HTMLElement) {
  return to(within(stage).all('.box'), {
    // Called once per target, when the tween is placed.
    y: (box: HTMLElement) => -Number(box.dataset.goal),
    rotate: (_box: Element, i: number, n: number) => (i / (n - 1)) * 180,
    duration: 1200,
    ease: 'outBack',
  });
}
