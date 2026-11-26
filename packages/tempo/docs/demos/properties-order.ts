import { fromTo } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  // translate, then rotate, then scale: the box travels in a straight line
  // and spins about its own centre, whatever order the vars are in.
  return fromTo(
    within(stage).one('.box'),
    { rotate: 0, scale: 0.5, x: 0 },
    { rotate: 360, scale: 1.5, x: 400, duration: 1600, ease: 'inOutSine' }
  );
}
