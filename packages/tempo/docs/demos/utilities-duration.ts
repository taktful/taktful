import { duration, loop, par, repeat, timeline, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import type { DemoContext, Live } from '../src/harness.ts';

export const html = `<div class="row"><div class="box"></div><div class="box"></div><div class="box"></div></div>`;

export default function (stage: HTMLElement, { log }: DemoContext): Live {
  const boxes = within(stage).all('.box');
  const move = to(boxes[0], { x: 100 }); // 500 ms by default
  const tl = timeline()
    .to(boxes, { y: 20, duration: 300, stagger: 100 })
    .to(boxes, { y: 0 }, '+=200');

  log(`to(): ${duration(move)}`);
  log(
    `three targets, stagger 100: ${duration(to(boxes, { x: 100, stagger: 100 }))}`
  );
  log(`timeline: ${duration(tl)} (tl.duration ${tl.duration})`);
  log(`par(): ${duration(par(move, tl))}`);
  log(
    `repeat 3 times with a 100 ms gap: ${duration(repeat(move, { iterations: 3, gap: 100 }))}`
  );
  log(`loop(): ${duration(loop(move))}`);
  return {};
}
