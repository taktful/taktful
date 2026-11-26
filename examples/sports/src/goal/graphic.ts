import { back, collectRefs, html, tempoElement, timeline, to } from 'taktful';
import { loadInter } from '../shared/font.ts';
import tokens from '../shared/tokens.css?inline';
import styles from './style.css?inline';
import descriptor from './manifest.ts';

/** The headline's letters start over this many ms, however many there are. */
const LETTERS_MS = 180;

/** GSAP's `back.out(1.7)`; tempo's `outBack` has overshoot parameter 1.70158. */
const outBack17 = back(1.7);

/**
 * A goal: the take is a timeline, its letters staggered over a fixed time
 * (`stagger: { amount }`), whatever their number. A staggered `fromTo()`
 * shows its from values from the timeline's 0, each letter before its
 * turn, so the letters need no start state of their own. The stylesheet
 * hides the whole graphic off air, so letters `render` makes anew need no
 * rest state either.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="goal">
        <div data-ref="stripe" class="stripe"></div>
        <div data-ref="bar" class="bar">
          <div data-ref="headline" class="headline"></div>
        </div>
        <div data-ref="line" class="line"></div>
      </div>`,
      {
        root: HTMLDivElement,
        stripe: HTMLDivElement,
        bar: HTMLDivElement,
        headline: HTMLDivElement,
        line: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.root);

    /** The headline's letters as `render` made them last. */
    const letters = () => [...refs.headline.children] as HTMLElement[];
    const spread = { amount: LETTERS_MS };

    return {
      build: async () => void (await loadInter()),

      render(data) {
        refs.headline.replaceChildren(
          ...[...data.headline].map((letter) =>
            Object.assign(document.createElement('span'), {
              textContent: letter,
            })
          )
        );
        refs.line.textContent = `${data.scorer} ${data.minute}'`;
        refs.stripe.style.background = data.teamColor;
      },

      take: () =>
        timeline()
          .set(refs.root, { opacity: 1 }, 0)
          .set(refs.headline, { opacity: 1 }, 0)
          .fromTo(
            refs.bar,
            { scaleX: 0 },
            { scaleX: 1, duration: 400, ease: 'outExpo' },
            0
          )
          .fromTo(
            letters(),
            { opacity: 0, y: 80 },
            {
              opacity: 1,
              y: 0,
              duration: 450,
              ease: outBack17,
              stagger: spread,
            },
            150
          )
          .fromTo(
            refs.line,
            { opacity: 0, x: -24 },
            { opacity: 1, x: 0, duration: 350, ease: 'outCubic' },
            450
          ),

      takeout: () =>
        to(refs.root, { opacity: 0, y: 24, duration: 300, ease: 'inQuad' }),

      // In place: the text fades out, then the new letters come up again.
      update: () => ({
        out: () =>
          to([refs.headline, refs.line], {
            opacity: 0,
            duration: 150,
            ease: 'linear',
          }),
        in: () =>
          timeline()
            .set(refs.headline, { opacity: 1 }, 0)
            .fromTo(
              letters(),
              { opacity: 0, y: 40 },
              {
                opacity: 1,
                y: 0,
                duration: 300,
                ease: 'outCubic',
                stagger: spread,
              },
              0
            )
            .to(refs.line, { opacity: 1, duration: 300, ease: 'linear' }, 180),
      }),
    };
  },
});
