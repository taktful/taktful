// A take of two Web Animations, one after the other: chain() starts each
// when the one before ends, by adding to its delay, so non-real time draws
// them right too. stagger(animations, step) starts each step ms apart.
import { collectRefs, cssEase, html } from '@taktful/core';
import { chain, waapiElement } from '@taktful/waapi-adapter';
import descriptor from '../snippets/engines/manifest.ts';
import styles from '../snippets/engines/style.css?inline';

export default waapiElement(descriptor, {
  styles,
  url: import.meta.url,
  setup(graphic) {
    const { box, text } = collectRefs(
      html`<div data-ref="box" class="box"><span data-ref="text"></span></div>`,
      { box: HTMLDivElement, text: HTMLSpanElement }
    );
    graphic.stage.append(box);
    return {
      render(data) {
        text.textContent = data.text;
      },
      rest: () => [
        [box, { opacity: 0, transform: 'scaleX(0)', transformOrigin: 'left' }],
        [text, { opacity: 0 }],
      ],
      // The box opens, then the text fades in.
      take: () =>
        chain([
          box.animate([{ opacity: 1, transform: 'none' }], {
            duration: 300,
            easing: cssEase['expo.out'],
          }),
          text.animate([{ opacity: 1 }], 200),
        ]),
      takeout: () => box.animate([{ opacity: 0 }], 400),
    };
  },
});
