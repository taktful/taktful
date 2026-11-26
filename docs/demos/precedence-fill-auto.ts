import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

const boxes = '<div class="box small"></div>'.repeat(8);

export const html = `
  <div class="rows">
    <div class="row from"><span class="label">fromTo</span>${boxes}</div>
    <div class="row to"><span class="label">to</span>${boxes}</div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const each = { duration: 400, stagger: 150 };

  return (
    timeline()
      // An authored start fills backwards: every box drops at once.
      .fromTo($.all('.from .box'), { y: 30 }, { y: 0, ...each })
      // A captured start never shows early: each box waits at its own place.
      .to($.all('.to .box'), { y: 30, ...each }, 0)
  );
}
