import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="plate" style="--hue: 40; --pad: 10px;
    background: hsl(var(--hue) 90% 55%); padding: var(--pad) 18px">
    The stylesheet reads --hue and --pad
  </div>`;

export default function (stage: HTMLElement) {
  return to(within(stage).one('.plate'), {
    '--hue': 400,
    '--pad': '30px',
    duration: 2000,
    ease: 'inOutSine',
  });
}
