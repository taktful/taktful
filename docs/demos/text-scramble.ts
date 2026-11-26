import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { scramble } from '@taktful/tempo/text';

export const html = `
  <div class="rows" style="font: 700 30px var(--mono)">
    <div class="a">&nbsp;</div>
    <div class="b">&nbsp;</div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 1600 } })
    .to($.one('.a'), { text: scramble('BREAKING NEWS', { seed: 7 }) }, 0)
    .to(
      $.one('.b'),
      {
        text: scramble('BRANN 2 – 1 MOLDE', {
          seed: 3,
          chars: '0123456789',
          flicker: 1,
          revealDelay: 0.4,
        }),
      },
      0
    );
}
