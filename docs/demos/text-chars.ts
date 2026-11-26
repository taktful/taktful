import { from } from '@taktful/tempo';
import { within } from '@taktful/html';
import { split } from '@taktful/tempo/split';

export const html = `<div class="headline">Storm closes the bridge</div>`;

export default function (stage: HTMLElement) {
  // In a graphic, split() goes in render(): it changes the DOM.
  const chars = split(within(stage).one('.headline')!);

  return from(chars, {
    y: -40,
    rotate: -30,
    opacity: 0,
    duration: 500,
    stagger: 30,
    ease: 'outBack',
  });
}
