import { timeline } from '@taktful/tempo';

export const html = `
  <div class="rows">
    <div class="row"><span class="label">element</span><div class="box one"></div></div>
    <div class="row"><span class="label">array</span><div class="box teal a"></div><div class="box teal b"></div></div>
    <div class="row"><span class="label">NodeList</span><div class="box blue"></div><div class="box blue"></div><div class="box blue"></div></div>
  </div>`;

export default function (stage: HTMLElement) {
  const one = stage.querySelector('.one');
  const pair = [stage.querySelector('.a'), stage.querySelector('.b')];
  const list = stage.querySelectorAll('.blue');

  return timeline({ defaults: { duration: 800 } })
    .to(one, { x: 300 })
    .to(pair, { x: 300 }, 0)
    .to(list, { x: 300 }, 0);
}
