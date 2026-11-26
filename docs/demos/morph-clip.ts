import { fromTo } from '@taktful/tempo';
import { within } from '@taktful/html';
import { morph } from '@taktful/tempo/path';

const CIRCLE = 'M100 20 A80 80 0 0 1 100 180 A80 80 0 0 1 100 20 Z';
const STAR =
  'M100 10 L120 75 L190 75 L135 115 L155 185 L100 145 L45 185 L65 115 L10 75 L80 75 Z';

export const html = `
  <div class="card" style="width: 200px; height: 200px; display: grid;
    place-items: center; font: 700 28px var(--sans); color: #111;
    background: linear-gradient(135deg, #ffb000, #ff4136)">GOAL</div>`;

export default function (stage: HTMLElement) {
  return fromTo(
    within(stage).one('.card'),
    { clipPath: `path("${CIRCLE}")` },
    {
      clipPath: { to: `path("${STAR}")`, morph: morph() },
      duration: 1200,
      ease: 'inOutCubic',
    }
  );
}
