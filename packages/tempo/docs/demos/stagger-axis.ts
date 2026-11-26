import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

const cells = '<div class="box small blue"></div>'.repeat(49);

export const html = `
  <div class="row" style="gap: 56px; align-items: flex-start">
    <div><div class="label">axis: 'x'</div>
      <div class="grid x" style="grid-template-columns: repeat(7, 22px)">${cells}</div></div>
    <div><div class="label">axis: 'y'</div>
      <div class="grid y" style="grid-template-columns: repeat(7, 22px)">${cells}</div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const pulse = { scale: [1, 0.2, 1], duration: 700 };

  // Only the column distance counts, or only the row distance.
  return timeline()
    .to($.all('.x .box'), {
      ...pulse,
      stagger: { each: 150, from: 'center', grid: [7, 7], axis: 'x' },
    })
    .to(
      $.all('.y .box'),
      {
        ...pulse,
        stagger: { each: 150, from: 'center', grid: [7, 7], axis: 'y' },
      },
      0
    );
}
