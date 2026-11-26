import { hold, seq, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="plate">Live</div></div>`;

export default function (stage: HTMLElement) {
  const plate = within(stage).one('.plate');

  return seq(
    to(plate, { x: 200, duration: 500 }),
    hold(1000), // nothing for a second
    to(plate, { x: 0, duration: 500 })
  );
}
