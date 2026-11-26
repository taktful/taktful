import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

const boxes = '<div class="box small"></div>'.repeat(9);

export const html = `
  <div class="rows">
    <div class="row"><span class="label">'start'</span>${boxes}</div>
    <div class="row"><span class="label">'center'</span>${boxes}</div>
    <div class="row"><span class="label">'end'</span>${boxes}</div>
    <div class="row"><span class="label">'edges'</span>${boxes}</div>
    <div class="row"><span class="label">2</span>${boxes}</div>
  </div>`;

export default function (stage: HTMLElement) {
  const rows = within(stage).all('.row');
  const froms = ['start', 'center', 'end', 'edges', 2] as const;
  const tl = timeline({ defaults: { duration: 400, ease: 'outBack' } });

  froms.forEach((from, i) => {
    tl.from(
      within(rows[i]!).all('.box'),
      { scale: 0, stagger: { each: 120, from } },
      0
    );
  });
  return tl;
}
