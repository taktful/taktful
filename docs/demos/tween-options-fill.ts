import { hold, timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">'auto'</span><div class="box auto"></div></div>
    <div class="row"><span class="label">'forwards'</span><div class="box forwards"></div></div>
    <div class="row"><span class="label">'backwards'</span><div class="box backwards"></div></div>
    <div class="row"><span class="label">'both'</span><div class="box both"></div></div>
    <div class="row"><span class="label">'none'</span><div class="box none"></div></div>
  </div>`;

const fills = ['auto', 'forwards', 'backwards', 'both', 'none'] as const;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const tl = timeline();
  // Each tween runs from 600 to 1600 ms; the timeline lasts 2200.
  for (const fill of fills) {
    tl.fromTo(
      $.one(`.${fill}`),
      { x: 100 },
      { x: 300, delay: 600, duration: 1000, fill },
      0
    );
  }
  return tl.add(hold(2200), 0);
}
