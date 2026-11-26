import { back, collectRefs, html, tempoElement, timeline } from 'taktful';
import { split } from 'taktful/split';
import { loadOutfit } from '../shared/font.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import { messages } from './messages.ts';
import styles from './style.css?inline';

/** A back-out with overshoot parameter 1.4. */
const outBack14 = back(1.4);

/**
 * The message in large letters, split into one span per letter in
 * `render()` (`tempo/split`), never in a hook: hooks write the page only
 * through their animations. The letters come up from the middle out.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="voting">
        <div data-ref="detail" class="detail"></div>
        <div data-ref="message" class="message"></div>
        <div data-ref="line" class="line"></div>
      </div>`,
      {
        root: HTMLDivElement,
        detail: HTMLDivElement,
        message: HTMLDivElement,
        line: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.root);

    const letters = () =>
      Array.from(refs.message.querySelectorAll<HTMLElement>('.char'));

    const lettersIn = () =>
      timeline().fromTo(
        letters(),
        { opacity: 0, y: 70 },
        {
          opacity: 1,
          y: 0,
          duration: 450,
          ease: outBack14,
          stagger: { amount: 300, from: 'center' },
        }
      );

    return {
      build: async () => void (await loadOutfit()),

      render(data) {
        refs.message.textContent = messages[data.message];
        split(refs.message);
        refs.detail.textContent = data.detail;
      },

      take: () =>
        timeline()
          .set(refs.root, { visibility: 'visible', opacity: 1 }, 0)
          .add(lettersIn(), 0)
          .fromTo(
            refs.line,
            { scaleX: 0 },
            { scaleX: 1, duration: 600, ease: 'outExpo' },
            200
          )
          .fromTo(
            refs.detail,
            { opacity: 0, y: 16 },
            { opacity: 1, y: 0, duration: 400, ease: 'outCubic' },
            450
          ),

      takeout: () =>
        timeline()
          .to(
            letters(),
            {
              opacity: 0,
              y: -40,
              duration: 250,
              ease: 'inCubic',
              stagger: { amount: 150, from: 'edges' },
            },
            0
          )
          .to(
            [refs.detail, refs.line],
            { opacity: 0, duration: 250, ease: 'linear' },
            200
          ),

      // In place: the letters go and come up again; the detail fades.
      update: () => ({
        out: () =>
          timeline().to(
            [...letters(), refs.detail],
            { opacity: 0, duration: 200, ease: 'linear' },
            0
          ),
        in: () =>
          timeline()
            .add(lettersIn(), 0)
            .fromTo(
              refs.detail,
              { opacity: 0 },
              { opacity: 1, duration: 400, ease: 'linear' },
              350
            ),
      }),
    };
  },
});
