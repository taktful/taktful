import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">outBack</span><div class="box a"></div></div>
    <div class="row"><span class="label">outElastic</span><div class="box b"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  // x overshoots 300 px; the colour stops at red.
  return timeline({ defaults: { duration: 1400 } })
    .to($.one('.a'), { x: 300, backgroundColor: '#ff4136', ease: 'outBack' })
    .to(
      $.one('.b'),
      { x: 300, backgroundColor: '#ff4136', ease: 'outElastic' },
      0
    );
}
