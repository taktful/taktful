import { within } from '@taktful/html';
import { spring, timeline } from '@taktful/tempo';
import { drawPath, motionPath } from '@taktful/tempo/path';

const flowers = [
  { x: 78, y: 135, size: 0.8, count: 9, paper: '#ffc83e', fold: '#ff852b' },
  { x: 222, y: 204, size: 0.86, count: 12, paper: '#ffefe2', fold: '#ffadba' },
  { x: 380, y: 132, size: 1.14, count: 14, paper: '#ff819d', fold: '#f3385b' },
  { x: 538, y: 204, size: 0.86, count: 10, paper: '#ff7440', fold: '#e42b44' },
  { x: 682, y: 135, size: 0.8, count: 8, paper: '#dfc2ff', fold: '#a07dfd' },
];

const leaf = `<g class="leaf">
  <path fill="#5fdaa4" d="M0 0Q-6-60 71-66Q70 0 0 0Z"/>
  <path fill="#139980" d="M0 0L71-66Q70 0 0 0Z"/>
</g>`;

function flower({ x, y, size, count, paper, fold }: (typeof flowers)[number]) {
  // Rotate a wrapper so each petal can grow from its own base.
  const petals = Array.from(
    { length: count },
    (_, i) =>
      `<g transform="rotate(${(i * 360) / count})">
      <g class="petal">
        <path fill="${paper}" d="M0 0C-12-15-43-85 0-87C43-85 12-15 0 0Z"/>
        <path fill="${fold}" d="M0 0V-87C43-85 12-15 0 0Z"/>
      </g>
    </g>`
  ).join('');
  return `<g class="flower" transform="translate(${x} ${y})">
    <path class="stem" stroke="#5fdaa4" stroke-width="6" d="M0 ${360 - y}V0"/>
    <g transform="translate(0 ${360 - y - 5}) scale(-1 1)">${leaf}</g>
    <g transform="translate(0 ${360 - y - 38})">${leaf}</g>
    <g transform="scale(${size})">
      <g class="head">${petals}</g>
      <g class="heart">
        <circle r="30" fill="#162e38"/>
        <circle r="22" fill="none" stroke="#fff1c6" stroke-width="5" stroke-dasharray="4 5.2"/>
        <circle r="14" fill="#ffce41"/>
      </g>
    </g>
  </g>`;
}

export const html = `
  <svg viewBox="0 0 760 360" role="img" aria-label="Five paper flowers open in a wave and a bee lands on the last one">
    <path fill="#093c3e" d="M0 0H760V360H0Z"/>
    ${flowers.map(flower).join('')}
    <g class="bee">
      <g class="wings" fill="#dcffff">
        <ellipse rx="7" ry="13" transform="rotate(-48) translate(0 -12)"/>
        <ellipse rx="6" ry="12" transform="rotate(15) translate(0 -12)"/>
      </g>
      <rect x="-16" y="-10" width="32" height="20" rx="10" fill="#ffce41"/>
      <path stroke="#16232c" stroke-width="6" d="M-6-10v20M4-10v20"/>
      <circle cx="13" r="9" fill="#16232c"/>
      <circle cx="16" cy="-2" r="2" fill="#fff"/>
    </g>
  </svg>`;

export default function (stage: HTMLElement) {
  const garden = timeline();
  const pop = spring({ stiffness: 180, damping: 12 });
  const scene = within(stage);
  scene.all('.flower').forEach((plant, i) => {
    const $ = within(plant);
    const start = Math.abs(i - (flowers.length - 1) / 2) * 520;
    garden
      .to($.one('.stem'), { ...drawPath([0, 0], [0, 1]), duration: 720 }, start)
      .from($.all('.leaf'), { scale: 0, ease: pop, stagger: 130 }, start + 80)
      .from($.one('.heart'), { scale: 0, ease: pop }, start + 640)
      .from(
        $.all('.petal'),
        {
          scale: 0,
          ease: pop,
          stagger: { amount: 640 },
        },
        start + 680
      )
      .from(
        $.one('.head'),
        {
          rotate: i % 2 ? 70 : -70,
          duration: 1800,
          ease: 'outCubic',
        },
        start + 680
      );
  });
  return garden
    .to(
      scene.one('.bee'),
      {
        ...motionPath('M-35 50Q75 5 178 89T362 80T530 75T682 55'),
        duration: 3200,
        ease: 'inOutSine',
      },
      1600
    )
    .to(
      scene.one('.wings'),
      {
        scaleY: 0.2,
        duration: 50,
        iterations: 64,
        yoyo: true,
      },
      1600
    );
}
