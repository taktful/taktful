import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">oklab</span><div class="box oklab" style="width: 300px"></div></div>
    <div class="row"><span class="label">srgb</span><div class="box srgb" style="width: 300px"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const from = { backgroundColor: '#1f5bff' };

  return timeline({ defaults: { duration: 2000, ease: 'linear' } })
    .fromTo($.one('.oklab'), from, { backgroundColor: '#ffd400' })
    .fromTo(
      $.one('.srgb'),
      from,
      { backgroundColor: { to: '#ffd400', space: 'srgb' } },
      0
    );
}
