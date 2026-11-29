import { tempoElement } from '@taktful/tempo-adapter';
import { trialStyles } from '@taktful/core';
import { fromTo, set, timeline } from '@taktful/tempo';
import descriptor from './manifest.ts';

// For e2e/testing.spec.ts: the helper itself, to try on elements a test
// makes in the page.
(window as unknown as { __trialStyles: typeof trialStyles }).__trialStyles =
  trialStyles;

/**
 * A text squeezed to fit its box, as a port of an older renderer does it:
 * measured under a trial letter spacing, starting from the spacing the last
 * take or update left. A new text updates in place, a new width retakes.
 * `eased` puts a transition on the letter spacing, which trialStyles()
 * holds at zero while it measures.
 */
export default tempoElement(descriptor, {
  styles: `
    .box { position: absolute; top: 96px; left: 96px; opacity: 0;
      font: 24px/1 monospace; white-space: nowrap; }
    .label { display: inline-block; }
    .eased .label { transition: letter-spacing 1s linear; }
  `,
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    box.className = 'box';
    const label = document.createElement('span');
    label.className = 'label';
    box.append(label);
    graphic.stage.append(box);
    let max = 0;
    /** The spacing the label has now, in px: what the last animation left. */
    const current = () => parseFloat(label.style.letterSpacing) || 0;
    /** The label's width with a letter spacing of `px`, in a trial. */
    const widthAt = (px: number): number =>
      trialStyles(
        label,
        { letterSpacing: `${px}px` },
        () => label.getBoundingClientRect().width
      );
    /**
     * One pass from `from` px: the widest spacing at which the text fits,
     * in steps of 0.25, from -4 to 0. A letter spacing adds after each
     * character, so the width moves by the text's length per px.
     */
    const fit = (from: number): number => {
      const chars = Math.max(1, label.textContent?.length ?? 0);
      const px = from + (max - widthAt(from)) / chars;
      return Math.min(0, Math.max(-4, Math.floor(px * 4) / 4));
    };
    return {
      render(data) {
        label.textContent = data.text;
        max = data.width;
        box.classList.toggle('eased', data.eased);
      },
      take: () => {
        // Two passes, the second from where the first ended.
        const spacing = fit(fit(current()));
        return timeline()
          .add(set(label, { letterSpacing: `${spacing}px` }))
          .to(box, { opacity: 1, duration: 400, ease: 'linear' });
      },
      takeout: () =>
        timeline().to(box, { opacity: 0, duration: 300, ease: 'linear' }),
      update: (prev, next) =>
        prev.width === next.width && prev.eased === next.eased
          ? {
              in: () =>
                timeline()
                  .add(set(label, { letterSpacing: `${fit(current())}px` }))
                  .add(
                    fromTo(
                      label,
                      { opacity: 0 },
                      { opacity: 1, duration: 700, ease: 'linear' }
                    )
                  ),
            }
          : undefined,
    };
  },
});
