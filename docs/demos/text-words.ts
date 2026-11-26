import { from } from '@taktful/tempo';
import { within } from '@taktful/html';
import { split } from '@taktful/tempo/split';

export const html = `<div class="headline">Storm closes the bridge for the night</div>`;

export default function (stage: HTMLElement) {
  const words = split(within(stage).one('.headline')!, { by: 'words' });

  return from(words, {
    scale: 0,
    opacity: 0,
    duration: 400,
    stagger: 90,
    ease: 'outBack',
  });
}
