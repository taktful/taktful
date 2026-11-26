import { collectRefs, html, tempoElement, timeline, to } from 'taktful';
import { countries } from '../shared/contest.ts';
import { countryPill, preloadFlags } from '../shared/country.ts';
import { loadOutfit } from '../shared/font.ts';
import { textSwap } from '../shared/text-swap.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

const clipped = 'inset(0% 100% 0% 0% round 42px)';
const open = 'inset(0% 0% 0% 0% round 42px)';

/**
 * "12 points from Malta", and the country that gets them. A shine crosses
 * the pill once it is open; it lets go at its end (`fill: 'none'`), back to
 * the stylesheet, which hides it.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="twelve-points">
        <div data-ref="heading" class="heading">
          <span data-ref="points" class="points"></span>
          <span data-ref="from" class="from"></span>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        heading: HTMLDivElement,
        points: HTMLSpanElement,
        from: HTMLSpanElement,
      }
    );
    const pill = countryPill();
    const shine = html`<div class="shine"></div>`;
    pill.el.append(shine);
    refs.root.append(pill.el);
    graphic.stage.append(refs.root);

    return {
      build: async () => void (await loadOutfit(graphic.loadBudget)),

      prepare: (data, signal) =>
        preloadFlags([data.to], signal, graphic.loadBudget),

      render(data) {
        refs.points.textContent = `${data.points} ${data.points === 1 ? 'point' : 'points'}`;
        refs.from.textContent = `from ${countries[data.from]}`;
        pill.show(data.to);
      },

      take: () =>
        timeline()
          .set(refs.root, { visibility: 'visible', opacity: 1 }, 0)
          .fromTo(
            refs.heading,
            { opacity: 0, y: 24 },
            { opacity: 1, y: 0, duration: 400, ease: 'outCubic' },
            0
          )
          .fromTo(
            pill.el,
            { clipPath: clipped },
            { clipPath: open, duration: 550, ease: 'outExpo' },
            150
          )
          .fromTo(
            pill.flag,
            { scale: 1.4 },
            { scale: 1, duration: 600, ease: 'outCubic' },
            150
          )
          .add(shineAcross(shine), 500),

      takeout: () =>
        to(refs.root, { opacity: 0, y: 20, duration: 350, ease: 'inQuad' }),

      update: (prev, next) =>
        textSwap(
          [
            (prev.points !== next.points || prev.from !== next.from) &&
              refs.heading,
            prev.to !== next.to && pill.el,
          ].filter((el) => el !== false)
        ),
    };
  },
});

/** Across the pill and gone, back to the stylesheet's hidden shine. */
const shineAcross = (shine: HTMLElement) =>
  timeline().fromTo(
    shine,
    { x: -200, opacity: 1 },
    { x: 900, opacity: 1, duration: 700, ease: 'inOutQuad', fill: 'none' }
  );
