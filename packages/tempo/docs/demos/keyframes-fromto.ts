import { fromTo } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row" style="height: 110px"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  // The from values are the first start of x and rotate; the first
  // keyframe goes from there.
  return fromTo(
    within(stage).one('.box'),
    { x: 0, rotate: -90 },
    {
      keyframes: [{ x: 200, rotate: 0 }, { x: 160 }, { x: 400, rotate: 180 }],
      duration: 1800,
      ease: 'inOutCubic',
    }
  );
}
