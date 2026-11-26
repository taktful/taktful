import { delay, hold, par, seq, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">delay()</span><div class="box a"></div></div>
    <div class="row"><span class="label">seq(hold())</span><div class="box teal b"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  // A slow slide to the right, and, from 500 ms, a move back to the start.
  const slide = (box: Element | null) =>
    to(box, { x: 400, duration: 2500, ease: 'linear' });
  const back = (box: Element | null) => to(box, { x: 0, duration: 600 });

  return par(
    // Starts at 500 ms, after the slide: it wins, and the box turns back.
    par(delay(back($.one('.a')), 500), slide($.one('.a'))),
    // Starts at 0 like the slide, and comes first: the slide wins, and the
    // box never turns back.
    par(seq(hold(500), back($.one('.b'))), slide($.one('.b')))
  );
}
