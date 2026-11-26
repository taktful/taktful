import { discreteProps, drawTarget, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">plain</span><span class="big plain"></span></div>
    <div class="row"><span class="label">discrete</span><span class="big discrete"></span></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const show = (el: Element | null) =>
    function (this: { label: string }) {
      el!.textContent = this.label;
    };

  // A plain string with a number in it interpolates as a structured value.
  const plain = { label: 'Top 10', [drawTarget]: show($.one('.plain')) };
  // Named under discreteProps, it is kept as written and switches half way.
  const discrete = {
    label: 'Top 10',
    [discreteProps]: new Set(['label']),
    [drawTarget]: show($.one('.discrete')),
  };

  return timeline({ defaults: { duration: 2000, ease: 'linear' } })
    .to(plain, { label: 'Top 20' })
    .to(discrete, { label: 'Top 20' }, 0);
}
