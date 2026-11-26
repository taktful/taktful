import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `<div class="row"><div class="box"></div></div>`;

export default function (stage: HTMLElement) {
  const box = within(stage).one('.box');

  return (
    timeline({ defaults: { duration: 2000, ease: 'linear' } })
      .to(box, { x: { from: 0, to: 150 } })
      // NaN in the middle third: there this track is left out, the box
      // shows the tween below it, and the player logs one warning.
      .to(
        box,
        {
          x: {
            from: 0,
            to: 1,
            map: (v: number) => (v > 0.33 && v < 0.66 ? NaN : v * 300),
          },
        },
        0
      )
  );
}
