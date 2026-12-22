import {
  collectRefs,
  hash,
  html,
  spring,
  tempoElement,
  timeline,
} from 'taktful';
import { physics, squash, wiggle } from 'taktful/motion';
import { split } from 'taktful/split';
import { loadInter } from '../shared/font.ts';
import { star } from '../shared/star.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

/** Pieces of confetti. */
const BITS = 24;
/** How long the confetti flies, in ms. */
const FLIGHT_MS = 2400;

/** A loose spring: the badge overshoots and settles. */
const loose = spring({ stiffness: 170, damping: 11 });

/**
 * A winner. Three of tempo's motion helpers, each a pure function of the
 * time, so export draws every frame live did:
 *
 * - `physics()` throws the confetti: each piece's speed and angle from the
 *   seeded `hash()`, under gravity and drag.
 * - `wiggle()` on `scaleY` flips each piece as it falls.
 * - `squash()` flattens each letter of the name on the impacts of its
 *   `outBounce` drop.
 *
 * The badge lands on a `spring()`, and the rays behind it turn for as long
 * as the graphic is on air (`whileOnAir()`).
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="winner">
        <div class="medal">
          <div data-ref="rays" class="rays"></div>
          <div data-ref="burst" class="burst"></div>
          <div data-ref="badge" class="badge">
            <svg viewBox="0 0 200 200" width="180" height="180">
              <circle cx="100" cy="100" r="92" />
              <path d="${star(100, 100, 66, 28, 5)}" />
            </svg>
          </div>
        </div>
        <div data-ref="label" class="label"></div>
        <div data-ref="name" class="name"></div>
        <div data-ref="detail" class="detail"></div>
      </div>`,
      {
        root: HTMLDivElement,
        rays: HTMLDivElement,
        burst: HTMLDivElement,
        badge: HTMLDivElement,
        label: HTMLDivElement,
        name: HTMLDivElement,
        detail: HTMLDivElement,
      }
    );
    // The same confetti for any data, made once.
    for (let i = 0; i < BITS; i++) refs.burst.append(html`<i></i>`);
    graphic.stage.append(refs.root);

    const bits = [...refs.burst.children] as HTMLElement[];
    const letters = () =>
      Array.from(refs.name.querySelectorAll<HTMLElement>('.char'));

    /**
     * The confetti from the badge's middle: thrown up and out, falling,
     * turning, flipping and fading. `again` puts each piece back in the
     * middle first, for a burst after an earlier one: physics() adds its
     * motion to where the piece is.
     */
    const burst = (again: boolean) => {
      const tl = timeline();
      if (again) tl.set(bits, { x: 0, y: 0, rotate: 0 }, 0);
      return tl.to(
        bits,
        {
          ...physics({
            velocity: (i) => 650 + hash(1, i) * 900,
            angle: (i) => -90 + (hash(2, i) - 0.5) * 170,
            gravity: 1600,
            drag: 1.2,
            duration: FLIGHT_MS,
          }),
          scaleY: wiggle({ amplitude: 0.9, wiggles: 14, type: 'uniform' }),
          rotate: (_bit: Element, i: number) => (hash(3, i) - 0.5) * 1080,
          opacity: { from: 1, to: 0, ease: 'inQuart' },
          duration: FLIGHT_MS,
          ease: 'outCubic',
        },
        0
      );
    };

    /**
     * The name's letters dropping into their line, over a fixed time
     * together: each falls from above the line's clipping box and bounces
     * on its baseline.
     */
    const drop = () =>
      timeline().fromTo(
        letters(),
        // From above the name's clipping box (its stylesheet).
        { y: -180 },
        {
          y: { to: 0, ease: 'outBounce' },
          ...squash({ amount: 0.32 }),
          duration: 1100,
          stagger: { amount: 300 },
        }
      );

    return {
      build: async () => void (await loadInter(graphic.loadBudget)),

      render(data) {
        refs.root.style.setProperty('--accent', data.accent);
        refs.label.textContent = data.label;
        refs.name.textContent = data.name;
        split(refs.name);
        refs.detail.textContent = data.detail;
      },

      take: () =>
        timeline()
          .set(refs.root, { opacity: 1 }, 0)
          .fromTo(
            refs.rays,
            { opacity: 0, scale: 0.4 },
            { opacity: 1, scale: 1, duration: 800, ease: 'outCubic' },
            0
          )
          .fromTo(
            refs.badge,
            { scale: 0, rotate: -200 },
            // No duration: the spring's own (about 1.3 s).
            { scale: 1, rotate: 0, ease: loose },
            0
          )
          .add(burst(false), 250)
          .fromTo(
            refs.label,
            { opacity: 0, letterSpacing: '1em' },
            {
              opacity: 1,
              letterSpacing: '0.4em',
              duration: 900,
              ease: 'outExpo',
            },
            300
          )
          .add(drop(), 400)
          .fromTo(
            refs.detail,
            { opacity: 0, y: 20 },
            { opacity: 1, y: 0, duration: 500, ease: 'outCubic' },
            1300
          ),

      // For as long as it is on air: the rays turn and the badge floats.
      whileOnAir: () =>
        timeline()
          .fromTo(
            refs.rays,
            { rotate: 0 },
            {
              rotate: 360,
              duration: 30_000,
              ease: 'linear',
              iterations: Infinity,
            },
            0
          )
          .fromTo(
            refs.badge,
            { y: 0 },
            {
              y: -12,
              duration: 1600,
              ease: 'inOutSine',
              iterations: Infinity,
              yoyo: true,
            },
            0
          ),

      takeout: () =>
        timeline()
          .to(
            letters(),
            {
              y: 200,
              duration: 350,
              ease: 'inCubic',
              stagger: { amount: 150, from: 'end' },
            },
            0
          )
          .to(
            [refs.label, refs.detail],
            { opacity: 0, duration: 300, ease: 'linear' },
            0
          )
          .to(refs.rays, { opacity: 0, duration: 400, ease: 'linear' }, 100)
          .to(refs.badge, { scale: 0, duration: 450, ease: 'inBack' }, 150),

      // In place: the old name falls out of its line, the new one drops in,
      // and the confetti flies again. The rays and the badge keep moving.
      update: () => ({
        whileOnAir: 'keep',
        out: () =>
          timeline()
            .to(
              letters(),
              {
                // Out of the line below, as the new letters fall in above.
                y: 200,
                duration: 300,
                ease: 'inCubic',
                stagger: { amount: 120 },
              },
              0
            )
            .to(refs.detail, { opacity: 0, duration: 250, ease: 'linear' }, 0),
        in: () =>
          timeline()
            .add(burst(true), 0)
            .add(drop(), 0)
            .fromTo(
              refs.detail,
              { opacity: 0, y: 20 },
              { opacity: 1, y: 0, duration: 500, ease: 'outCubic' },
              900
            ),
      }),
    };
  },
});
