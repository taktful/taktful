import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { easeFromCss } from '@taktful/tempo/ease';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">linear()</span><div class="box a"></div></div>
    <div class="row"><span class="label">cubic-bezier()</span><div class="box teal b"></div></div>
    <div class="row"><span class="label">steps()</span><div class="box blue c"></div></div>
  </div>`;

// A bounce from a CSS linear() generator, pasted as it came.
const bounce = easeFromCss(
  'linear(0, 0.25 18%, 1 36%, 0.8 50%, 1 63%, 0.94 73%, 1 82%, 0.98 91%, 1)'
);

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return timeline({ defaults: { duration: 1500 } })
    .to($.one('.a'), { x: 400, ease: bounce })
    .to(
      $.one('.b'),
      { x: 400, ease: easeFromCss('cubic-bezier(0.34, 1.56, 0.64, 1)') },
      0
    )
    .to($.one('.c'), { x: 400, ease: easeFromCss('steps(5, jump-none)') }, 0);
}
