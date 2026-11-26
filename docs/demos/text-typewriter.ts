import { within } from '@taktful/html';
import { split } from '@taktful/tempo/split';
import { typewriter } from '@taktful/tempo/text';

export const html = `
  <div class="headline" style="text-align: center">Live from the studio</div>`;

export default function (stage: HTMLElement) {
  const chars = split(within(stage).one('.headline')!);

  // Each character appears 60 ms after the one before; nothing reflows.
  return typewriter(chars, { each: 60 });
}
