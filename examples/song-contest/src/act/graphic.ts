import { collectRefs, html, tempoElement, timeline, to } from 'taktful';
import { countries } from '../shared/contest.ts';
import { preloadFlags, showFlag } from '../shared/country.ts';
import { loadOutfit } from '../shared/font.ts';
import { textSwap } from '../shared/text-swap.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

const hidden = 'inset(0% 0% 0% 100%)';
const shown = 'inset(0% 0% 0% 0%)';

/**
 * The act about to perform. The badge with its number comes in from the
 * right, then the bar with the artist and the song opens out of it. A new
 * act is swapped in place: only the text that changed.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="act">
        <div data-ref="bar" class="bar">
          <div data-ref="credits" class="credits">
            <div data-ref="artist" class="artist"></div>
            <div data-ref="song" class="song"></div>
          </div>
        </div>
        <div data-ref="badge" class="badge">
          <div data-ref="number" class="number"></div>
          <div data-ref="country" class="country">
            <span data-ref="name"></span>
            <img data-ref="flag" class="flag" alt="" />
          </div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        bar: HTMLDivElement,
        credits: HTMLDivElement,
        artist: HTMLDivElement,
        song: HTMLDivElement,
        badge: HTMLDivElement,
        number: HTMLDivElement,
        country: HTMLDivElement,
        name: HTMLSpanElement,
        flag: HTMLImageElement,
      }
    );
    graphic.stage.append(refs.root);

    return {
      build: async () => void (await loadOutfit(graphic.loadBudget)),

      prepare: (data, signal) =>
        preloadFlags([data.country], signal, graphic.loadBudget),

      render(data) {
        refs.number.textContent = String(data.number).padStart(2, '0');
        refs.name.textContent = countries[data.country];
        showFlag(refs.flag, data.country);
        refs.artist.textContent = data.artist;
        refs.song.textContent = data.song;
      },

      take: () =>
        timeline()
          .set(refs.root, { visibility: 'visible' }, 0)
          .fromTo(
            refs.badge,
            { clipPath: hidden },
            { clipPath: shown, duration: 450, ease: 'outExpo' },
            0
          )
          .fromTo(
            refs.number,
            { opacity: 0, y: 30 },
            { opacity: 1, y: 0, duration: 400, ease: 'outCubic' },
            150
          )
          .fromTo(
            refs.country,
            { opacity: 0, x: 20 },
            { opacity: 1, x: 0, duration: 400, ease: 'outCubic' },
            250
          )
          .fromTo(
            refs.bar,
            { clipPath: hidden },
            { clipPath: shown, duration: 600, ease: 'outExpo' },
            200
          )
          .fromTo(
            refs.credits,
            { opacity: 0, x: 40 },
            { opacity: 1, x: 0, duration: 450, ease: 'outCubic' },
            400
          ),

      takeout: () =>
        timeline()
          .to(refs.credits, { opacity: 0, duration: 200, ease: 'linear' }, 0)
          .to(
            refs.bar,
            { clipPath: hidden, duration: 350, ease: 'inQuart' },
            50
          )
          .add(
            to(refs.badge, {
              clipPath: hidden,
              duration: 300,
              ease: 'inQuart',
            }),
            200
          ),

      // Only the parts whose text changed.
      update: (prev, next) =>
        textSwap(
          [
            prev.number !== next.number && refs.number,
            prev.country !== next.country && refs.country,
            prev.artist !== next.artist && refs.artist,
            prev.song !== next.song && refs.song,
          ].filter((el) => el !== false)
        ),
    };
  },
});
