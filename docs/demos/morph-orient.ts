import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';
import { morph } from '@taktful/tempo/path';

// The same line, drawn the other way round and lower.
const A = 'M20 30 L180 30';
const B = 'M180 170 L20 170';

export const html = `
  <svg width="600" height="200" fill="none" stroke-width="8" stroke-linecap="round">
    <path d="${A}" stroke="#ffb000" />
    <path d="${A}" stroke="#3ed6b5" transform="translate(300 0)" />
  </svg>`;

export default function (stage: HTMLElement) {
  const [auto, keep] = within(stage).all('path');
  const opts = { duration: 1400, ease: 'inOutCubic' } as const;

  return (
    timeline()
      // 'auto' reverses B to match A: the line slides down.
      .to(auto, { 'attr:d': { to: B, morph: morph() }, ...opts })
      // 'keep' interpolates each end as drawn: the line turns over.
      .to(
        keep,
        { 'attr:d': { to: B, morph: morph({ orient: 'keep' }) }, ...opts },
        0
      )
  );
}
