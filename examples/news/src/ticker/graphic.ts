import { collectRefs, fromTo, html, tempoElement, timeline, to } from 'taktful';
import { loadInter } from '../shared/font.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

const hiddenRight = 'inset(0% 0% 0% 100%)';
const shown = 'inset(0% 0% 0% 0%)';
const hiddenLeft = 'inset(0% 100% 0% 0%)';

/**
 * A crawl that runs after the play has resolved, as the spec asks: the play
 * resolves once the bar is in, not after an endless animation. The crawl is
 * `whileOnAir()`, which the controller runs from the start of the take to
 * the end of the takeout, places again when the data changes in place, and
 * stops on failure and dispose. With tempo, the crawl is a function of the
 * time like everything else, so non-real time draws it too.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="ticker">
        <div data-ref="label" class="label"></div>
        <div class="window">
          <div data-ref="track" class="track"></div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        label: HTMLDivElement,
        track: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.root);

    return {
      build: async () => void (await loadInter()),

      render(data) {
        refs.label.textContent = data.label;
        refs.root.style.setProperty('--accent', data.accent);
        // The items twice, so the crawl can loop by moving one copy's width.
        refs.track.replaceChildren(
          ...[...data.items, ...data.items].map(
            (text) => html`<span>${text}</span>`
          )
        );
      },

      whileOnAir(data) {
        const distance = refs.track.scrollWidth / 2;
        return fromTo(
          refs.track,
          { x: 0 },
          {
            x: -distance,
            duration: (distance / data.speed) * 1000,
            ease: 'linear',
            iterations: Infinity,
          }
        );
      },

      take: () =>
        timeline()
          .fromTo(
            refs.root,
            { clipPath: hiddenLeft },
            { clipPath: shown, duration: 500, ease: 'outExpo' },
            0
          )
          .fromTo(
            refs.label,
            { x: -60, opacity: 0 },
            { x: 0, opacity: 1, duration: 400, ease: 'outQuart' },
            100
          ),

      takeout: () =>
        timeline().to(refs.root, {
          clipPath: hiddenRight,
          duration: 400,
          ease: 'inQuart',
        }),

      // New items, label or speed: fade the crawl out and in over the new ones.
      update: () => ({
        out: () =>
          to(refs.track, { opacity: 0, duration: 250, ease: 'linear' }),
        in: () => to(refs.track, { opacity: 1, duration: 250, ease: 'linear' }),
      }),
    };
  },
});
