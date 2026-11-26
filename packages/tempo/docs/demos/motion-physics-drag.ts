import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { physics } from '@taktful/tempo/motion';

export const html = `
  <div style="position: relative; height: 260px">
    <div class="dot" style="position: absolute; left: 20px; top: 180px"></div>
    <div class="dot" style="position: absolute; left: 20px; top: 180px; background: #3ed6b5"></div>
    <div class="dot" style="position: absolute; left: 20px; top: 180px; background: #6aa7ff"></div>
  </div>`;

export default function (stage: HTMLElement) {
  const dots = within(stage).all('.dot');
  // Up and to the right at 500 px/s, with no drag, a little and a lot.
  const throwWith = (drag: number) =>
    physics({ velocity: 500, angle: -45, gravity: 400, drag, duration: 1600 });

  return timeline()
    .to(dots[0], throwWith(0), 0)
    .to(dots[1], throwWith(1), 0)
    .to(dots[2], throwWith(3), 0);
}
