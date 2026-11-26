import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

const cells = '<div class="box small"></div>'.repeat(49);

export const html = `
  <div class="row" style="gap: 56px; align-items: flex-start">
    <div><div class="label">from: 'center'</div>
      <div class="grid center" style="grid-template-columns: repeat(7, 22px)">${cells}</div></div>
    <div><div class="label">from: 'edges'</div>
      <div class="grid edges" style="grid-template-columns: repeat(7, 22px)">${cells}</div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const pulse = { scale: [1, 0.2, 1], duration: 700 };

  // Seven rows of seven: the distance is measured from cell to cell.
  return timeline()
    .to($.all('.center .box'), {
      ...pulse,
      stagger: { each: 120, from: 'center', grid: [7, 7] },
    })
    .to(
      $.all('.edges .box'),
      { ...pulse, stagger: { each: 200, from: 'edges', grid: [7, 7] } },
      0
    );
}
