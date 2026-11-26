import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="plate">Breaking news</div>
  <div class="headline">
    <span class="word">Storm</span> <span class="word">closes</span>
    <span class="word">the</span> <span class="word">bridge</span>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 500, ease: 'outCubic' } })
    .from($.one('.plate'), { x: -300, opacity: 0 })
    .from($.all('.word'), { y: 30, opacity: 0, stagger: 80 }, '<+=200')
    .to($.one('.plate'), { backgroundColor: '#3ed6b5' }, '+=300');
}
