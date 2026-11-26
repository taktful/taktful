import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">px → %</span><div class="box bar" style="width: 60px"></div></div>
    <div class="row"><span class="label">x: '500%'</span><div class="box teal pct"></div></div>
    <div class="row"><span class="label">rotate: '1turn'</span><div class="box blue turn"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return (
    timeline({ defaults: { duration: 1500, ease: 'inOutQuad' } })
      // 60px to 70%: written as calc(), no layout read.
      .to($.one('.bar'), { width: '70%' })
      // A percentage of the box's own width, as translate takes it.
      .to($.one('.pct'), { x: '500%' }, 0)
      .to($.one('.turn'), { rotate: '1turn' }, 0)
  );
}
