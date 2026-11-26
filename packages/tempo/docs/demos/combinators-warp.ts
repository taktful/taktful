import { par, timeline, warp } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="rows">
    <div class="row a">${'<div class="box small"></div>'.repeat(8)}</div>
    <div class="row b">${'<div class="box small teal"></div>'.repeat(8)}</div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const wave = (sel: string) =>
    timeline().to($.all(sel), {
      y: -30,
      duration: 400,
      ease: 'linear',
      stagger: 150,
    });

  return par(
    wave('.a .box'), // 1450 ms at a steady rate
    // The same, squeezed into 1450 ms: slow, then fast, then slow.
    warp(wave('.b .box'), 1450, 'inOutCubic')
  );
}
