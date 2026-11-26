import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { lines, split } from '@taktful/tempo/split';

export const html = `
  <div class="headline" style="max-width: 420px">
    The bridge stays closed until the wind drops below gale force overnight
  </div>`;

export default function (stage: HTMLElement) {
  const words = split(within(stage).one('.headline')!, {
    by: 'words',
    mask: true,
  });
  const tl = timeline({ defaults: { duration: 600, ease: 'outCubic' } });

  // lines() reads layout: in a graphic, call it in render() or a hook.
  // 130%: past the mask's 0.25em margin too, so nothing shows at the start.
  lines(words).forEach((line, k) => tl.from(line, { y: '130%' }, k * 180));
  return tl;
}
