import { duration, par, spring, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label"></span><div class="box"></div></div>
    <div class="row"><span class="label"></span><div class="box teal"></div></div>
    <div class="row"><span class="label"></span><div class="box blue"></div></div>
  </div>`;

const springs = [
  spring(),
  spring({ stiffness: 300, damping: 30 }),
  spring({ stiffness: 80, damping: 4, velocity: 10 }),
];

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const boxes = $.all('.box');

  // No duration: each tween takes its spring's.
  const tweens = springs.map((ease, i) => to(boxes[i], { x: 300, ease }));
  $.all('.label').forEach((label, i) => {
    label.textContent = `${duration(tweens[i]!)} ms`;
  });
  return par(...tweens);
}
