import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { split } from '@taktful/tempo/split';

export const html = `<div class="headline">Ålesund wins the cup</div>`;

export default function (stage: HTMLElement) {
  const title = within(stage).one('.headline')!;
  const chars = split(title);

  // One clip for the whole line, open on every side but the bottom.
  return timeline()
    .set(title, { clipPath: 'inset(-0.5em -0.5em 0 -0.5em)' })
    .from(chars, { y: '100%', duration: 400, stagger: 25, ease: 'outCubic' });
}
