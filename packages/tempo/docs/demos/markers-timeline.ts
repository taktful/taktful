import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="plate">Goal</div>
  <div class="headline" style="margin-top: 12px">Norway 2 – 1 Sweden</div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  // Press Play: each marker crossed is logged under the stage.
  return timeline({ defaults: { duration: 500, ease: 'outCubic' } })
    .from($.one('.plate'), { x: -300, opacity: 0 })
    .marker('plate-in')
    .from($.one('.headline'), { y: 30, opacity: 0 }, '+=200')
    .marker('score', { home: 2, away: 1 }, '<+=250')
    .marker('done', null, '+=500');
}
