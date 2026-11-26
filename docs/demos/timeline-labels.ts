import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="plate">Election night</div>
  <div class="headline">
    <span class="word">Polls</span> <span class="word">close</span>
    <span class="word">at</span> <span class="word">nine</span>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 500, ease: 'outCubic' } })
    .from($.one('.plate'), { x: -300, opacity: 0 })
    .label('words', '-=200')
    .from($.all('.word'), { y: 30, opacity: 0, stagger: 80 }, 'words')
    .to($.one('.plate'), { backgroundColor: '#3ed6b5' }, 'words+=600');
}
