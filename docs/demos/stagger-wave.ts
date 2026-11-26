import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

const boxes = '<div class="box small teal"></div>'.repeat(10);

export const html = `
  <div class="rows">
    <div class="row wave"><span class="label">stagger's</span>${boxes}</div>
    <div class="row group"><span class="label">tween's</span>${boxes}</div>
  </div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);

  return (
    timeline({ defaults: { duration: 300, ease: 'inOutSine' } })
      // Each target repeats on its own: a wave that keeps moving.
      .to($.all('.wave .box'), {
        y: -20,
        stagger: { each: 60, iterations: 6, yoyo: true },
      })
      // The whole group repeats: every target waits for the last one.
      .to(
        $.all('.group .box'),
        { y: -20, iterations: 6, yoyo: true, stagger: 60 },
        0
      )
  );
}
