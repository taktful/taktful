import { to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="box" style="width: 60px; opacity: 0.4"></div>`;

export default function (stage: HTMLElement) {
  // camelCase and kebab-case name the same property.
  return to(within(stage).one('.box'), {
    width: '400px',
    opacity: 1,
    'border-radius': '22px',
    backgroundColor: '#3ed6b5',
    duration: 1200,
    ease: 'inOutQuad',
  });
}
