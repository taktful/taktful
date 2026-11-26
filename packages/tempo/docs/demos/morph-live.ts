import { createPlayer, to } from '@taktful/tempo';
import { within } from '@taktful/html';
import { morph } from '@taktful/tempo/path';
import type { Live } from '../src/harness.ts';

const SHAPES = {
  Circle: 'M100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z',
  Star: 'M100 10 L120 75 L190 75 L135 115 L155 185 L100 145 L45 185 L65 115 L10 75 L80 75 Z',
  Square: 'M30 30 H170 V170 H30 Z',
};

export const html = `
  <svg width="600" height="200">
    <path d="${SHAPES.Circle}" fill="#ffb000" transform="translate(200 0)" />
  </svg>`;

export default function (stage: HTMLElement): Live {
  const shape = within(stage).one('path');
  const player = createPlayer();
  // No from value: each morph starts from the shape on screen, mid-morph too.
  const go = (d: string) => () => {
    player.play(
      to(shape, { 'attr:d': { to: d, morph: morph() }, duration: 1200 })
    );
  };

  return {
    controls: {
      Star: go(SHAPES.Star),
      Square: go(SHAPES.Square),
      Circle: go(SHAPES.Circle),
    },
    dispose: () => player.dispose(),
  };
}
