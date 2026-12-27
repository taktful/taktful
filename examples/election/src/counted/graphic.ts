import { collectRefs, html, tempoElement, timeline, to } from 'taktful';
import { loadInter } from '../shared/font.ts';
import { percent } from '../shared/parties.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor, { type Data } from './manifest.ts';
import styles from './style.css?inline';

const final = (data: Data) => data.counted >= 100;
const width = (data: Data) => `${data.counted}%`;

/**
 * The bar's width is the stylesheet's `var(--counted)`, which render
 * writes; the take and an update tween `width` from the old count and let
 * go at the end (`fill: 'backwards'`), so the stylesheet shows the new one.
 * A text has no such second property, so the count's tweens hold their
 * end, which is the text render wrote.
 *
 * A corner tag with a loop: the live light pulses from the take to the end
 * of the takeout (`whileOnAir()`), as a function of the time, so export
 * draws it too. The loop is placed again at each update in place and reads
 * the new data: at 100% there is none, and the light is gone.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="counted">
        <div data-ref="status" class="status">
          <span data-ref="light" class="light"></span>
          <span data-ref="state" class="state"></span>
        </div>
        <div data-ref="body" class="body">
          <div class="figures">
            <span data-ref="share" class="share"></span>
            <span data-ref="label" class="label"></span>
          </div>
          <span data-ref="time" class="time"></span>
          <div class="track"><div data-ref="bar" class="bar"></div></div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        status: HTMLDivElement,
        light: HTMLSpanElement,
        state: HTMLSpanElement,
        body: HTMLDivElement,
        share: HTMLSpanElement,
        label: HTMLSpanElement,
        time: HTMLSpanElement,
        bar: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.root);

    return {
      build: async () => void (await loadInter()),

      render(data) {
        refs.root.dataset.final = final(data) ? 'yes' : 'no';
        refs.state.textContent = final(data) ? 'Final' : 'Live';
        refs.share.textContent = percent(data.counted);
        refs.label.textContent = data.label;
        refs.time.textContent = data.time === '' ? '' : `As of ${data.time}`;
        refs.bar.style.setProperty('--counted', width(data));
      },

      take: (_step, data) =>
        timeline()
          .set(refs.root, { visibility: 'visible' }, 0)
          .fromTo(
            refs.root,
            { clipPath: 'inset(0% 0% 0% 100%)' },
            { clipPath: 'inset(0% 0% 0% 0%)', duration: 500, ease: 'outExpo' },
            0
          )
          .fromTo(
            [refs.status, refs.body],
            { opacity: 0, x: 30 },
            {
              opacity: 1,
              x: 0,
              duration: 400,
              ease: 'outCubic',
              stagger: 80,
            },
            100
          )
          .fromTo(
            refs.bar,
            { width: '0%' },
            {
              width: width(data),
              duration: 700,
              ease: 'outCubic',
              fill: 'backwards',
            },
            200
          )
          .to(
            refs.share,
            {
              text: { from: 0, to: data.counted, format: percent },
              duration: 700,
              ease: 'outCubic',
            },
            200
          ),

      takeout: () =>
        to(refs.root, {
          clipPath: 'inset(0% 0% 0% 100%)',
          duration: 400,
          ease: 'inQuart',
        }),

      // The light pulses while the count goes on.
      whileOnAir: (data) =>
        final(data)
          ? undefined
          : to(refs.light, {
              keyframes: [
                { opacity: 0.25, scale: 0.7, duration: 600 },
                { opacity: 1, scale: 1, duration: 600 },
              ],
              ease: 'inOutSine',
              iterations: Infinity,
            }),

      update(prev, next) {
        const fading = [
          final(prev) !== final(next) && refs.status,
          prev.label !== next.label && refs.label,
          prev.time !== next.time && refs.time,
        ].filter((el) => el !== false);
        return {
          out:
            fading.length > 0
              ? () =>
                  to(fading, {
                    opacity: 0,
                    duration: 150,
                    ease: 'linear',
                    fill: 'none',
                  })
              : undefined,
          in() {
            const into = timeline();
            if (prev.counted !== next.counted) {
              into
                .fromTo(
                  refs.bar,
                  { width: width(prev) },
                  {
                    width: width(next),
                    duration: 600,
                    ease: 'inOutCubic',
                    fill: 'backwards',
                  },
                  0
                )
                .to(
                  refs.share,
                  {
                    text: {
                      from: prev.counted,
                      to: next.counted,
                      format: percent,
                    },
                    duration: 600,
                    ease: 'inOutCubic',
                  },
                  0
                );
            }
            if (fading.length > 0) {
              into.fromTo(
                fading,
                { opacity: 0 },
                { opacity: 1, duration: 250, ease: 'linear' },
                0
              );
            }
            return into;
          },
        };
      },
    };
  },
});
