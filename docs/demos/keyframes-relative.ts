import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">array</span><div class="box a"></div></div>
    <div class="row"><span class="label">object</span><div class="box teal b"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return (
    timeline({ defaults: { duration: 1500, ease: 'inOutQuad' } })
      // 0 → 100 → 200 → 300: each step adds to the keyframe before it.
      .to($.one('.a'), { x: [0, '+=100', '+=100', '+=100'] })
      // The first keyframe adds to the captured start; the rest chain.
      .to(
        $.one('.b'),
        { keyframes: [{ x: '+=200' }, { x: '-=100' }, { x: '+=200' }] },
        0
      )
  );
}
