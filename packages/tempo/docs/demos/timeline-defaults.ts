import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><div class="box a"></div></div>
    <div class="row"><div class="box teal b"></div></div>
    <div class="row"><div class="box blue c"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return (
    timeline({ defaults: { duration: 1000, ease: 'inOutCubic' } })
      .to($.one('.a'), { x: 300 })
      .to($.one('.b'), { x: 300 }, 0)
      // A tween's own option beats the default.
      .to($.one('.c'), { x: 300, ease: 'outBounce' }, 0)
  );
}
