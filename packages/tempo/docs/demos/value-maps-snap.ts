import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">no map</span><div class="box a"></div></div>
    <div class="row"><span class="label">snapped to 80</span><div class="box teal b"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 2000, ease: 'inOutSine' } })
    .to($.one('.a'), { x: { from: 0, to: 320 } })
    .to(
      $.one('.b'),
      { x: { from: 0, to: 320, map: (v: number) => Math.round(v / 80) * 80 } },
      0
    );
}
