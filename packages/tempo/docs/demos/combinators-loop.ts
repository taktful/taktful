import { loop, seq, to } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="dot"></div><span class="label">On air</span></div>`;

export const span = 2500;

export default function (stage: HTMLElement) {
  const dot = within(stage).one('.dot');

  return loop(
    seq(
      to(dot, { scale: 1.6, duration: 300, ease: 'outQuad' }),
      to(dot, { scale: 1, duration: 300, ease: 'inQuad' })
    ),
    { gap: 400 }
  );
}
