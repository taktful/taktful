import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row">${'<div class="box"></div>'.repeat(3)}</div>
    <div class="row">${'<div class="box teal"></div>'.repeat(3)}</div>
  </div>`;

export default function (stage: HTMLElement) {
  const [top, bottom] = within(stage).all('.row');

  // A function that builds a part is the usual way to reuse one.
  const pop = (row: Element) =>
    timeline({ defaults: { duration: 400, ease: 'outBack' } })
      .from(within(row).all('.box'), { scale: 0, stagger: 100 })
      .to(within(row).all('.box'), { x: 200, stagger: 100 });

  return timeline().add(pop(top!)).add(pop(bottom!), '-=500');
}
