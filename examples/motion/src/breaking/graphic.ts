import {
  collectRefs,
  html,
  spring,
  tempoElement,
  timeline,
  type Timeline,
} from 'taktful';
import { wiggle } from 'taktful/motion';
import { split } from 'taktful/split';
import { scramble, typewriter } from 'taktful/text';
import { loadInter } from '../shared/font.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

/** A stiff spring with a little bounce left in it. */
const slam = spring({ stiffness: 300, damping: 14 });

const closed = 'inset(0% 100% 0% 0%)';
const open = 'inset(0% 0% 0% 0%)';
const gone = 'inset(0% 0% 0% 100%)';

/** The detail types out over this many ms, however long it is. */
const TYPE_MS = 600;

/**
 * Breaking news. The tag lands on a spring (`spring()`), then shakes:
 * `wiggle()` adds a decaying oscillation on top of the rotation, so it
 * needs no start or end value of its own. The headline unscrambles
 * (`scramble()`), and the detail types out (`typewriter()` over the
 * letters `split()` made in `render()`). A ring round the live dot pulses
 * for as long as the banner is on air (`whileOnAir()`).
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="breaking">
        <div data-ref="tag" class="tag">
          <span class="live"
            ><i data-ref="pulse" class="pulse"></i><i class="dot"></i
          ></span>
          <span data-ref="label"></span>
        </div>
        <div data-ref="bar" class="bar">
          <div data-ref="headline" class="headline"></div>
          <div data-ref="detail" class="detail"></div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        tag: HTMLDivElement,
        pulse: HTMLElement,
        label: HTMLSpanElement,
        bar: HTMLDivElement,
        headline: HTMLDivElement,
        detail: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.root);

    const shake = (amplitude: number, duration: number) =>
      timeline().to(refs.tag, {
        rotate: wiggle({ amplitude, wiggles: 8 }),
        duration,
      });

    const unscramble = (text: string, duration: number) =>
      timeline().to(refs.headline, {
        text: scramble(text, { seed: 11, revealDelay: 0.15 }),
        duration,
      });

    /** The detail's letters one at a time, over TYPE_MS together. */
    const typeDetail = (): Timeline => {
      const letters = Array.from(
        refs.detail.querySelectorAll<HTMLElement>('.char')
      );
      const tl = timeline().set(refs.detail, { opacity: 1 }, 0);
      if (letters.length > 0) {
        tl.add(typewriter(letters, { each: TYPE_MS / letters.length }), 0);
      }
      return tl;
    };

    return {
      build: async () => void (await loadInter(graphic.loadBudget)),

      render(data) {
        refs.root.style.setProperty('--accent', data.accent);
        refs.label.textContent = data.label;
        refs.headline.textContent = data.headline;
        refs.detail.textContent = data.detail;
        split(refs.detail);
      },

      take: (_step, data) =>
        timeline()
          .set(refs.root, { opacity: 1 }, 0)
          .fromTo(
            refs.tag,
            { scale: 2.6, opacity: 0 },
            {
              scale: 1,
              opacity: { to: 1, duration: 150, ease: 'linear' },
              // No duration: the spring's own (about 1.1 s).
              ease: slam,
            },
            0
          )
          .add(shake(5, 500), 380)
          .fromTo(
            refs.bar,
            { clipPath: closed },
            { clipPath: open, duration: 600, ease: 'outExpo' },
            200
          )
          .add(unscramble(data.headline, 900), 300)
          .add(typeDetail(), 700),

      // The live dot's ring, for as long as the banner is on air.
      whileOnAir: () =>
        timeline().fromTo(
          refs.pulse,
          { scale: 1, opacity: 0.9 },
          {
            scale: 3,
            opacity: 0,
            duration: 1200,
            ease: 'outCubic',
            iterations: Infinity,
          }
        ),

      takeout: () =>
        timeline()
          .to(refs.bar, { clipPath: gone, duration: 400, ease: 'inQuart' }, 0)
          .to(refs.detail, { opacity: 0, duration: 200, ease: 'linear' }, 0)
          .to(
            refs.tag,
            { scale: 0, opacity: 0, duration: 350, ease: 'inBack' },
            150
          ),

      // In place: the tag shakes, the new headline unscrambles over the old
      // one and the new detail types out. The live dot keeps pulsing.
      update: (_prev, next) => ({
        whileOnAir: 'keep',
        out: () =>
          timeline()
            .to(refs.detail, { opacity: 0, duration: 200, ease: 'linear' }, 0)
            .add(shake(4, 300), 0),
        in: () =>
          timeline()
            .add(unscramble(next.headline, 800), 0)
            .add(typeDetail(), 200),
      }),
    };
  },
});
