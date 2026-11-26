import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="plate" style="padding: 4px 8px">Live</div>`;

export default function (stage: HTMLElement) {
  // padding is expanded into padding-top, -right, -bottom and -left.
  return to(within(stage).one('.plate'), {
    padding: '20px 80px',
    duration: 1000,
    ease: 'outBack',
  });
}
