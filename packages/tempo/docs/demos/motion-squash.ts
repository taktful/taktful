import { fromTo } from '@taktful/tempo';
import { within } from '@taktful/html';
import { squash } from '@taktful/tempo/motion';

// Squashed from the ground: transform-origin at the ball's bottom.
export const html = `
  <div style="height: 200px; display: flex; align-items: end; padding-left: 40px;
    border-bottom: 2px solid #8b8f96">
    <div class="ball" style="width: 48px; height: 48px; border-radius: 50%;
      background: #ffb000; transform-origin: 50% 100%"></div>
  </div>`;

export default function (stage: HTMLElement) {
  return fromTo(
    within(stage).one('.ball'),
    { y: -150 },
    {
      y: { to: 0, ease: 'outBounce' },
      ...squash({ amount: 0.35 }), // scaleX and scaleY, on the impacts
      duration: 1400,
    }
  );
}
