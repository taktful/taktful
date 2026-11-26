import { to } from '@taktful/tempo';
import { within } from '@taktful/html';
import { wiggle } from '@taktful/tempo/motion';

export const html = `<div class="plate">Wrong answer</div>`;

export default function (stage: HTMLElement) {
  return to(within(stage).one('.plate'), {
    x: wiggle({ amplitude: 16, wiggles: 8 }),
    rotate: wiggle({ amplitude: 3, wiggles: 8, type: 'random', seed: 4 }),
    duration: 800,
  });
}
