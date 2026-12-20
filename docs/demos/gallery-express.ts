import { within } from '@taktful/html';
import { hash, timeline } from '@taktful/tempo';

// The same skyline and night sky on every restart.
const stars = Array.from(
  { length: 64 },
  (_, i) =>
    `<circle cx="${800 * hash(1, i)}" cy="${165 * hash(2, i)}" r="${0.5 + hash(3, i)}"/>`
).join('');

const city = Array.from({ length: 54 }, (_, i) => {
  const top = 212 - Math.round(hash(4, i) * 62);
  return `<g transform="translate(${i * 21} ${top})">
    <path fill="#342966" d="M0 0h19v80H0zM4 0v-5h8v5z"/>
    <path stroke="#ffab82" stroke-width="3" stroke-dasharray="2 7"
      d="M4 6v33M9 15v42M14 6v15"/>
  </g>`;
}).join('');

const reflections = Array.from(
  { length: 100 },
  (_, i) =>
    `<path d="M${hash(6, i) * 1100} ${266 + hash(7, i) * 94}h${12 + hash(8, i) * 60}"
    stroke="${i % 3 ? '#6e539d' : '#ff929e'}"/>`
).join('');

const windows = Array.from(
  { length: 8 },
  (_, i) => `<rect x="${i * 19}" width="14" height="13" rx="2"/>`
).join('');

const coach = `<rect width="190" height="43" rx="5" fill="#ffe8c6"/>
  <path fill="#ef4160" d="M0 24h190v9H0z"/>
  <path fill="#713865" d="M0 35h190v6H0z"/>
  <g transform="translate(20 7)" fill="#372b61">${windows}</g>
  <path fill="#ffab52" d="M39 8h14v11H39zM115 8h14v11h-14z"/>
  <path fill="#a26b7d" d="M9 4h2v35H9zM178 4h2v35h-2z"/>`;

const poles = Array.from(
  { length: 7 },
  (_, i) =>
    `<path transform="translate(${i * 270} 0)" d="M0 264V103h5v161zM-15 120h34v5h-34z
    M4 116q135 70 270 0v2q-135 70-270 0zM4 125q135 88 270 0v1q-135 88-270 0z"/>`
).join('');

export const html = `
  <svg viewBox="0 0 760 360" role="img" aria-label="An express train crosses a viaduct as stars appear above the city">
    <defs>
      <linearGradient id="express-sky" x2="0" y2="1">
        <stop stop-color="#833e91"/><stop offset=".55" stop-color="#ff6677"/>
        <stop offset="1" stop-color="#ffcc84"/>
      </linearGradient>
      <linearGradient id="express-night" x2="0" y2="1">
        <stop stop-color="#111344"/><stop offset=".55" stop-color="#534299"/>
        <stop offset="1" stop-color="#ff8294"/>
      </linearGradient>
      <pattern id="arches" width="136" height="108" patternUnits="userSpaceOnUse" y="264">
        <path fill="#100f32" d="M0 0h136v108h-10V76a58 58 0 0 0-116 0v32H0Z"/>
      </pattern>
    </defs>
    <path fill="url(#express-sky)" d="M0 0H760V360H0Z"/>
    <path class="night" fill="url(#express-night)" d="M0 0H760V360H0Z"/>
    <g fill="#fff5d6" class="stars">${stars}</g>
    <g class="moon" fill="#fff4cc">
      <circle cx="514" cy="93" r="91" opacity=".09"/>
      <circle cx="514" cy="93" r="75" opacity=".15"/>
      <circle cx="514" cy="93" r="63"/>
    </g>
    <g class="hills">
      <path fill="#67428a" d="M0 121L92 70L158 128L202 107L315 165L414 134L469 148L615 90L669 119L786 48L920 98V240H0Z"/>
      <path fill="#482e73" d="M0 83L112 154L212 127L335 190L509 152L563 163L780 96L920 136V240H0Z"/>
    </g>
    <g class="skyline">${city}</g>
    <path fill="#493576" d="M0 220H760V360H0Z"/>
    <g class="water" stroke-width="3">${reflections}</g>
    <g class="train">
      <path fill="#19173e" d="M-820 214H-79L-23 249H-820Z"/>
      ${[1, 2, 3, 4].map((i) => `<g transform="translate(${-85 - i * 194} 200)">${coach}</g>`).join('')}
      <path fill="#ffe8c6" d="M-85 200H-72Q-50 200-27 218L-3 234Q5 243-11 243H-85Z"/>
      <path fill="#372b61" d="M-56 204Q-44 205-27 218H-43Z"/>
      <path fill="#ef4160" d="M-85 224H-31L-7 233H-85Z"/>
      <path fill="#713865" d="M-85 235H-3L-8 241H-85Z"/>
      <path fill="#fff5cf" d="M-17 230L128 223V243L-17 233Z" opacity=".32"/>
      <path stroke="#fffbe3" stroke-width="4" d="M-22 231h12"/>
    </g>
    <g class="bridge">
      <path fill="#100f32" d="M0 248H1550V265H0Z"/>
      <path fill="url(#arches)" d="M0 264H1550V360H0Z"/>
      <path stroke="#b85781" stroke-width="3" d="M0 252H1550"/>
    </g>
    <g class="wires" fill="#100f32">${poles}</g>
  </svg>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  // All layers travel for the same time. A longer trip means a nearer layer.
  return timeline({ defaults: { duration: 5600, ease: 'linear' } })
    .from($.one('.night'), { opacity: 0, ease: 'inOutSine' }, 0)
    .from($.one('.moon'), { y: 103, ease: 'outQuad' }, 0)
    .from(
      $.all('.stars circle'),
      {
        opacity: 0,
        duration: 1300,
        stagger: { amount: 2900, from: 'random', seed: 5 },
      },
      900
    )
    .to($.one('.hills'), { x: -120 }, 0)
    .to($.all('.skyline, .water'), { x: -340 }, 0)
    .to($.one('.train'), { x: 650 }, 0)
    .to($.one('.bridge'), { x: -704 }, 0)
    .to($.one('.wires'), { x: -810 }, 0);
}
