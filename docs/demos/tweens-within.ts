import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row graphic-a"><span class="label">graphic A</span><div class="box"></div><div class="box"></div></div>
    <div class="row graphic-b"><span class="label">graphic B</span><div class="box teal"></div><div class="box teal"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  // Each graphic queries under its own root, so '.box' in A never matches B.
  const a = within(stage.querySelector('.graphic-a')!);

  return timeline().to(a.all('.box'), { y: -20, rotate: 45, stagger: 150 });
}
