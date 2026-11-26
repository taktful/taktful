import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">'auto'</span><div class="box a"></div></div>
    <div class="row"><span class="label">'none'</span><div class="box teal b"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const slide = { x: 400, duration: 2400, ease: 'linear' } as const;
  const dip = { x: 0, duration: 500 } as const;

  return timeline()
    .to($.all('.box'), slide)
    .to($.one('.a'), dip, 800) // stays at 0: it fills forwards
    .to($.one('.b'), { ...dip, fill: 'none' }, 800); // lets go at 1300
}
