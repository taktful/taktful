import { eases, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">smootherstep</span><div class="box a"></div></div>
    <div class="row"><span class="label">two stage</span><div class="box teal b"></div></div>
  </div>`;

// Pure functions of progress that end at 1.
const smootherstep = (p: number) => p * p * p * (p * (6 * p - 15) + 10);
const twoStage = (p: number) =>
  p < 0.5
    ? 0.6 * eases.outCubic(p * 2)
    : 0.6 + 0.4 * eases.inOutCubic(p * 2 - 1);

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 1600 } })
    .to($.one('.a'), { x: 400, ease: smootherstep })
    .to($.one('.b'), { x: 400, ease: twoStage }, 0);
}
