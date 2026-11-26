import { delay, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  const move = to(within(stage).one('.box'), { x: 400, duration: 800 });

  // The same move, starting 500 ms in.
  return delay(move, 500);
}
