import { from, hash } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="grid" style="grid-template-columns: repeat(12, 22px); margin: 40px auto">
    ${'<div class="box small"></div>'.repeat(36)}
  </div>`;

export default function (stage: HTMLElement) {
  // The same values at every bind, live and in export; Math.random() is not.
  return from(within(stage).all('.box'), {
    x: (_el: unknown, i: number) => (hash(1, i) - 0.5) * 400,
    y: (_el: unknown, i: number) => (hash(2, i) - 0.5) * 160,
    rotate: (_el: unknown, i: number) => hash(3, i) * 360,
    opacity: 0,
    duration: 900,
    stagger: { each: 20, from: 'random', seed: 4 },
    ease: 'outCubic',
  });
}
