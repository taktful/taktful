import {
  back,
  collectRefs,
  html,
  preloadImage,
  tempoElement,
  timeline,
  UnsupportedError,
} from 'taktful';
import { loadInter } from '../shared/font.ts';
import { textSwap } from '../shared/text-swap.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

const hiddenLeft = 'inset(0% 100% 0% 0%)';
const hiddenRight = 'inset(0% 0% 0% 100%)';
const shown = 'inset(0% 0% 0% 0%)';

/** A back-out with overshoot parameter 2, GSAP's `back.out(2)`. */
const backOut2 = back(2);

/**
 * A name and a title. Shows what most graphics need: `take` and `takeout`
 * over a stylesheet that is the state off air, an in-place `update`, a
 * custom action, an image from the data preloaded in `prepare`, the font
 * and the image under one load budget, and a rule: no take without a name.
 * Non-real-time rendering needs nothing more.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="lower-third">
        <img data-ref="logo" class="logo" alt="" />
        <div data-ref="bar" class="bar"></div>
        <div class="text">
          <div data-ref="plate" class="plate">
            <div data-ref="name" class="name"></div>
          </div>
          <div data-ref="band" class="band">
            <div data-ref="title" class="title"></div>
          </div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        logo: HTMLImageElement,
        bar: HTMLDivElement,
        plate: HTMLDivElement,
        name: HTMLDivElement,
        band: HTMLDivElement,
        title: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.root);
    const text = [refs.name, refs.title];

    return {
      // docs:start prepare
      build: async () => void (await loadInter(graphic.loadBudget)),

      // Decode the logo before it is shown; true when it is ready.
      prepare: (data, signal) =>
        preloadImage(graphic.assetUrl(data.logo), {
          signal,
          budget: graphic.loadBudget,
        }),

      render(data, logoReady) {
        refs.name.textContent = data.name;
        refs.title.textContent = data.title;
        refs.root.classList.toggle('center', data.position === 'center');
        refs.root.style.setProperty('--accent', data.accent);
        const logo = graphic.assetUrl(data.logo);
        // A logo that failed to load is left out. No logo removes `src`:
        // the page after a render depends only on its data (the docs' tempo
        // graphics page, "The render contract").
        refs.logo.hidden = !logo || logoReady === false;
        if (!logo) refs.logo.removeAttribute('src');
        else if (refs.logo.getAttribute('src') !== logo) {
          refs.logo.setAttribute('src', logo);
        }
      },
      // docs:end prepare

      // A take refuses by throwing an UnsupportedError: the play gets a 400
      // and nothing changes. In a non-real-time schedule, the play is left
      // out the same way.
      take(_step, data) {
        if (!data.name.trim()) throw new UnsupportedError('No name to show');
        return timeline()
          .fromTo(
            refs.logo,
            { opacity: 0, scale: 0.6 },
            { opacity: 1, scale: 1, duration: 500, ease: backOut2 },
            0
          )
          .fromTo(
            refs.bar,
            { scaleY: 0 },
            { scaleY: 1, duration: 300, ease: 'outQuart' },
            0
          )
          .fromTo(
            refs.plate,
            { clipPath: hiddenLeft },
            { clipPath: shown, duration: 500, ease: 'outExpo' },
            150
          )
          .fromTo(
            refs.name,
            { opacity: 0, y: 20 },
            { opacity: 1, y: 0, duration: 400, ease: 'outQuart' },
            350
          )
          .fromTo(
            refs.band,
            { clipPath: hiddenLeft },
            { clipPath: shown, duration: 400, ease: 'outExpo' },
            300
          )
          .fromTo(
            refs.title,
            { opacity: 0, y: 20 },
            { opacity: 1, y: 0, duration: 400, ease: 'outQuart' },
            450
          );
      },

      // From wherever the take got to.
      takeout: () =>
        timeline()
          .to(
            [refs.plate, refs.band],
            { clipPath: hiddenRight, duration: 350, ease: 'inQuart' },
            0
          )
          .to(
            refs.logo,
            { opacity: 0, scale: 0.6, duration: 300, ease: 'inQuart' },
            0
          )
          .to(refs.bar, { scaleY: 0, duration: 300, ease: 'inQuart' }, 200),

      // Only the text changed: swap it in place. Otherwise out and in.
      update: (prev, next) =>
        prev.position === next.position &&
        prev.accent === next.accent &&
        prev.logo === next.logo
          ? textSwap(text)
          : undefined,

      actions: {
        highlight: () =>
          timeline()
            // To white and back to the accent three times. It lets go when
            // it ends, so the accent from the CSS shows again, and a later
            // accent change with it.
            .to(refs.bar, {
              backgroundColor: { to: '#ffffff', space: 'srgb' },
              duration: 150,
              iterations: 6,
              yoyo: true,
              ease: 'linear',
              fill: 'none',
            })
            .fromTo(
              refs.plate,
              { scale: 1 },
              {
                scale: 1.04,
                duration: 150,
                iterations: 2,
                yoyo: true,
                ease: 'inOutQuad',
              },
              0
            ),
      },
    };
  },
});
