import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

const boxes = '<div class="box small"></div>'.repeat(12);

export const html = `
  <div class="rows">
    <div class="row seed-1"><span class="label">seed: 1</span>${boxes}</div>
    <div class="row seed-2"><span class="label">seed: 2</span>${boxes}</div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  // The same seed gives the same order on every bind and every frame.
  return timeline({ defaults: { duration: 300, ease: 'outBack' } })
    .from($.all('.seed-1 .box'), {
      scale: 0,
      stagger: { each: 80, from: 'random', seed: 1 },
    })
    .from(
      $.all('.seed-2 .box'),
      { scale: 0, stagger: { each: 80, from: 'random', seed: 2 } },
      0
    );
}
