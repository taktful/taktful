import { from } from '@taktful/tempo';
import { within } from '@taktful/html';
import { split } from '@taktful/tempo/split';

export const html = `<div class="headline">Storm closes the bridge</div>`;

export default function (stage: HTMLElement) {
  // Each word in its own clipping mask; split() returns the words inside.
  const words = split(within(stage).one('.headline')!, {
    by: 'words',
    mask: true,
  });

  // 100% is a word's height; 130% also clears the mask's 0.25em margin,
  // so no tops show before the words rise.
  return from(words, {
    y: '130%',
    duration: 600,
    stagger: 80,
    ease: 'outCubic',
  });
}
