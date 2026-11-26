import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { wiggle, type WiggleType } from '@taktful/tempo/motion';

const TYPES: WiggleType[] = [
  'uniform',
  'easeOut',
  'easeInOut',
  'anticipate',
  'random',
];

export const html = `
  <div class="rows">
    ${TYPES.map(
      (t) => `<div class="row" style="min-height: 0">
        <span class="label">${t}</span>
        <div class="box small" style="margin-left: 120px"></div>
      </div>`
    ).join('')}
  </div>`;

export default function (stage: HTMLElement) {
  const boxes = within(stage).all('.box');
  const tl = timeline({ defaults: { duration: 2000 } });

  TYPES.forEach((type, i) => {
    const seed = type === 'random' ? 1 : undefined;
    tl.to(
      boxes[i],
      { x: wiggle({ amplitude: 100, wiggles: 6, type, seed }) },
      0
    );
  });
  return tl;
}
