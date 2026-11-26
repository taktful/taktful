import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><div class="box a"></div></div>
    <div class="row"><div class="box teal b"></div></div>
    <div class="row"><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline()
    .from($.one('.a'), { x: -60, opacity: 0, duration: 400 })
    .to($.one('.b'), { x: 300, duration: 600 })
    .label('across')
    .fromTo($.one('.c'), { x: 300 }, { x: 0, duration: 600 }, 'across')
    .set($.one('.a'), { backgroundColor: '#ff4136' })
    .marker('done', { step: 3 });
}
