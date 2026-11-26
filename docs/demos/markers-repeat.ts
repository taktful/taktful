import { hold, marker, par, repeat, reverse, seq, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">repeat, yoyo</span><div class="box a"></div></div>
    <div class="row"><span class="label">reverse</span><div class="box teal b"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const lap = (box: Element | null, name: string) =>
    seq(
      to(box, { x: 300, duration: 600, ease: 'linear' }),
      marker(name),
      hold(200)
    );

  return par(
    // Once per copy: at 600, at 1000 (the yoyo copy runs backwards), at 2200.
    repeat(lap($.one('.a'), 'lap'), { iterations: 3, yoyo: true }),
    // Mirrored: 800 - 600 = 200 ms in.
    reverse(lap($.one('.b'), 'reversed'))
  );
}
