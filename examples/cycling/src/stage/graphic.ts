import {
  collectRefs,
  html,
  tempoElement,
  timeline,
  to,
  unsafeHTML,
} from 'taktful';
import { loadOutfit } from '../shared/font.ts';
import { mark } from '../shared/mark.ts';
import tokens from '../shared/tokens.css?inline';
import alps from './alps.svg?raw';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="frame">
        ${unsafeHTML(alps)}
        <div data-ref="heading" class="heading">
          ${mark()} Switchback <span class="stage" data-ref="stage"></span>
        </div>
        <div class="finish" data-ref="finish"></div>
        <div class="stats" data-ref="stats">
          <div>
            Distance<strong><span data-ref="distance"></span> km</strong>
          </div>
          <div>
            Total ascent<strong><span data-ref="ascent"></span> m</strong>
          </div>
          <div>
            Summit<strong><span data-ref="elevation"></span> m</strong>
          </div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        sky: SVGGElement,
        peaks: SVGGElement,
        road: SVGGElement,
        heading: HTMLDivElement,
        stage: HTMLSpanElement,
        finish: HTMLDivElement,
        stats: HTMLDivElement,
        distance: HTMLSpanElement,
        ascent: HTMLSpanElement,
        elevation: HTMLSpanElement,
      }
    );
    graphic.stage.append(refs.root);
    const copy = [refs.heading, refs.finish, refs.stats];

    return {
      build: async () => void (await loadOutfit(graphic.loadBudget)),
      render(data) {
        refs.stage.textContent = `Stage ${String(data.stage).padStart(2, '0')}`;
        refs.finish.textContent = data.finish;
        // Fit the summit in the open sky, including long, unbroken names.
        refs.finish.style.fontSize = '184px';
        const scale = Math.min(
          1,
          820 / refs.finish.scrollWidth,
          354 / refs.finish.scrollHeight
        );
        refs.finish.style.fontSize = `${184 * scale}px`;
        refs.distance.textContent = data.distance.toFixed(1);
        refs.ascent.textContent = data.ascent.toLocaleString('en-US');
        refs.elevation.textContent = data.elevation.toLocaleString('en-US');
      },
      take: () =>
        timeline()
          .set(refs.root, { visibility: 'visible' }, 0)
          .fromTo(
            refs.root,
            { opacity: 0 },
            { opacity: 1, duration: 300, ease: 'linear' },
            0
          )
          .fromTo(
            refs.sky,
            { y: 150 },
            { y: 0, duration: 1200, ease: 'outCubic' },
            0
          )
          .fromTo(
            refs.peaks,
            { y: 260 },
            { y: 0, duration: 1000, ease: 'outQuart' },
            0
          )
          .fromTo(
            refs.road,
            { y: 520 },
            { y: 0, duration: 850, ease: 'outQuart' },
            0
          )
          .fromTo(
            copy,
            { x: -90, opacity: 0 },
            { x: 0, opacity: 1, duration: 600, stagger: 140, ease: 'outQuart' },
            300
          ),
      takeout: () =>
        to(refs.root, { opacity: 0, duration: 450, ease: 'inQuad' }),
      update: () => ({
        out: () => to(copy, { opacity: 0, duration: 200, ease: 'linear' }),
        in: () => to(copy, { opacity: 1, duration: 400, ease: 'linear' }),
      }),
    };
  },
});
