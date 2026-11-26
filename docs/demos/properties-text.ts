import { timeline } from '@taktful/tempo';
import { within } from '@taktful/html';

export const html = `
  <div class="row"><div class="big score">0</div></div>
  <div class="row"><div class="big share">0</div></div>
  <div class="label status">Counting</div>`;

export default function (stage: HTMLElement) {
  const $ = within(stage);
  const kr = new Intl.NumberFormat('nb-NO');

  return (
    timeline({ defaults: { duration: 1500, ease: 'outCubic' } })
      // A number to count to; the start is parsed from the text ("0").
      .to($.one('.score'), {
        text: { to: 48250, format: (n: number) => kr.format(Math.round(n)) },
      })
      .to(
        $.one('.share'),
        {
          text: {
            from: 0,
            to: 0.62,
            format: (n: number) => `${(n * 100).toFixed(1)} %`,
          },
        },
        0
      )
      // A string is discrete: it switches at eased progress 0.5.
      .to($.one('.status'), { text: 'Final', duration: 400 })
  );
}
