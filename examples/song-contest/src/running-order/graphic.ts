import { collectRefs, html, tempoElement, timeline, to } from 'taktful';
import type { Country } from '../shared/contest.ts';
import { countryPill, preloadFlags } from '../shared/country.ts';
import { loadOutfit } from '../shared/font.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The running order, full screen: the entries come in one after another,
 * column by column. A new order or title is shown in place: the board fades
 * and the entries come in again.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="running-order">
        <div data-ref="backdrop" class="backdrop"></div>
        <h1 data-ref="heading" class="heading">
          <span data-ref="title" class="title"></span>
          <span data-ref="show" class="show"></span>
        </h1>
        <ol data-ref="list" class="list"></ol>
      </div>`,
      {
        root: HTMLDivElement,
        backdrop: HTMLDivElement,
        heading: HTMLHeadingElement,
        title: HTMLSpanElement,
        show: HTMLSpanElement,
        list: HTMLOListElement,
      }
    );
    graphic.stage.append(refs.root);

    /** One per place in the order, made by render as needed. */
    const slots: {
      el: HTMLLIElement;
      number: HTMLElement;
      show: (country: Country) => void;
    }[] = [];
    const entries = () => slots.map((s) => s.el).filter((el) => el.isConnected);

    const comeIn = (at: number) =>
      timeline()
        .fromTo(
          refs.heading,
          { opacity: 0, y: -24 },
          { opacity: 1, y: 0, duration: 500, ease: 'outCubic' },
          at
        )
        .fromTo(
          entries(),
          { opacity: 0, x: -40 },
          {
            opacity: 1,
            x: 0,
            duration: 400,
            ease: 'outCubic',
            stagger: { amount: 500 },
          },
          at + 200
        );

    return {
      build: async () => void (await loadOutfit(graphic.loadBudget)),

      prepare: (data, signal) =>
        preloadFlags(
          data.entries.map((e) => e.country),
          signal,
          graphic.loadBudget
        ),

      render(data) {
        refs.title.textContent = data.title;
        refs.show.textContent = data.show;
        data.entries.forEach(({ country }, i) => {
          if (!slots[i]) {
            const pill = countryPill();
            const el = html`<li class="entry">
              <span class="number"></span>
            </li>` as HTMLLIElement;
            el.append(pill.el);
            slots[i] = {
              el,
              number: el.querySelector('.number')!,
              show: pill.show,
            };
          }
          slots[i].number.textContent = pad(i + 1);
          slots[i].show(country);
        });
        const shown = slots.slice(0, data.entries.length).map((s) => s.el);
        if (
          shown.length !== refs.list.children.length ||
          shown.some((el, i) => refs.list.children[i] !== el)
        ) {
          refs.list.replaceChildren(...shown);
        }
        refs.list.style.setProperty(
          '--rows',
          String(Math.ceil(data.entries.length / 3))
        );
      },

      take: () =>
        timeline()
          .set(refs.root, { visibility: 'visible', opacity: 1 }, 0)
          .fromTo(
            refs.backdrop,
            { opacity: 0 },
            { opacity: 1, duration: 400, ease: 'linear' },
            0
          )
          .add(comeIn(200), 0),

      takeout: () =>
        timeline()
          .to(
            entries(),
            {
              opacity: 0,
              x: 40,
              duration: 250,
              ease: 'inCubic',
              stagger: { amount: 150 },
            },
            0
          )
          .to(refs.root, { opacity: 0, duration: 300, ease: 'linear' }, 200),

      update: () => ({
        out: () =>
          to([refs.heading, ...entries()], {
            opacity: 0,
            duration: 200,
            ease: 'linear',
          }),
        in: () => comeIn(0),
      }),
    };
  },
});
