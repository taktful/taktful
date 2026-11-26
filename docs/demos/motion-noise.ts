import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { noise } from '@taktful/tempo/motion';

export const html = `
  <div class="row" style="height: 180px; justify-content: center; gap: 160px">
    <div class="box"></div><div class="box teal"></div>
  </div>`;

// Ten seconds of drift: the parameter is the time in seconds.
const drift = (seed: number, frequency: number) =>
  ({
    from: 0,
    to: 10,
    map: noise({ seed, amplitude: 50, frequency }),
    ease: 'linear',
    compose: 'add',
  }) as const;

export default function (stage: HTMLElement) {
  const [a, b] = within(stage).all('.box');

  // Each axis its own frequency, so they do not pass 0 together.
  return timeline({ defaults: { duration: 10_000 } })
    .to(a, { x: drift(1, 0.6), y: drift(2, 0.85) }, 0)
    .to(b, { x: drift(3, 0.6), y: drift(4, 0.85), rotate: drift(5, 0.4) }, 0);
}
