import { fromTo, reverse, seq } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="plate">Breaking news</div>`;

export default function (stage: HTMLElement) {
  const plate = within(stage).one('.plate');
  const take = fromTo(
    plate,
    { x: -300, opacity: 0 },
    { x: 0, opacity: 1, duration: 700, ease: 'outCubic' }
  );

  // The take-out is the take played backwards: its ease mirrored too.
  return seq(take, reverse(take));
}
