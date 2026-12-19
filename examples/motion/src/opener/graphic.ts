import { collectRefs, hash, html, tempoElement, timeline } from 'taktful';
import { drawPath, morph } from 'taktful/path';
import { split } from 'taktful/split';
import { scramble } from 'taktful/text';
import { loadInter } from '../shared/font.ts';
import { star } from '../shared/star.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

/**
 * The stage in tiles of 240 by 270 px: 4 rows of 8. Each tile is three
 * tracks in the take, and a play with skipAnimation builds them all at
 * once, which OGraf wants within 100 ms: 144 smaller tiles took longer.
 */
const ROWS = 4;
const COLS = 8;
const grid = [ROWS, COLS] as const;

/** The emblem's ring, a closed circle of radius 84 round (100, 100). */
const RING = 'M100 16 A84 84 0 1 1 100 184 A84 84 0 1 1 100 16 Z';
/** The emblem's core before the morph: a circle of radius 40. */
const DOT = 'M100 60 A40 40 0 0 1 100 140 A40 40 0 0 1 100 60 Z';
/** ...and after it: a five-pointed star. */
const STAR = star(100, 100, 58, 24, 5);

/**
 * The opener: one take that shows off five of tempo's tools at once.
 *
 * - A stagger over a grid (`stagger: { grid, from: 'center' }`): 32 tiles
 *   flip in as a ripple from the middle, and fold away from the edges.
 * - `drawPath()` draws the emblem's ring; `morph()` turns its circle into a
 *   star, two paths with different commands.
 * - `split()` with masks, in `render()`: the title's letters rise out of
 *   their own clipping boxes.
 * - `scramble()` unscrambles the subtitle, seeded, so export draws the same
 *   letters live did.
 * - `whileOnAir()` keeps the emblem turning for as long as it is on air.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="opener">
        <div data-ref="tiles" class="tiles"></div>
        <div class="center">
          <div data-ref="emblem" class="emblem">
            <div data-ref="spin" class="spin">
              <svg viewBox="0 0 200 200" width="200" height="200">
                <path data-ref="ring" class="ring" d="${RING}" />
                <path data-ref="core" class="core" d="${DOT}" />
              </svg>
            </div>
          </div>
          <div data-ref="title" class="title"></div>
          <div data-ref="rule" class="rule"></div>
          <div data-ref="subtitle" class="subtitle"></div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        tiles: HTMLDivElement,
        emblem: HTMLDivElement,
        spin: HTMLDivElement,
        ring: SVGPathElement,
        core: SVGPathElement,
        title: HTMLDivElement,
        rule: HTMLDivElement,
        subtitle: HTMLDivElement,
      }
    );
    // The tiles are the same for any data: made once, each a shade of the
    // accent from the seeded hash, so every take shows the same pattern.
    for (let i = 0; i < ROWS * COLS; i++) {
      const tile = document.createElement('div');
      tile.style.setProperty('--mix', `${Math.round(6 + hash(7, i) * 34)}%`);
      refs.tiles.append(tile);
    }
    graphic.stage.append(refs.root);

    const tiles = [...refs.tiles.children] as HTMLElement[];
    const letters = () =>
      Array.from(refs.title.querySelectorAll<HTMLElement>('.char'));

    /** The title's letters up out of their masks, over a fixed time. */
    const lettersIn = (spread: number, duration: number) =>
      timeline().fromTo(
        letters(),
        { y: '130%' },
        {
          y: '0%',
          duration,
          ease: 'outExpo',
          stagger: { amount: spread },
        }
      );

    const unscramble = (text: string) =>
      timeline()
        .set(refs.subtitle, { opacity: 1 }, 0)
        .to(
          refs.subtitle,
          {
            text: scramble(text, { seed: 5, revealDelay: 0.1 }),
            duration: 900,
          },
          0
        );

    return {
      build: async () => void (await loadInter(graphic.loadBudget)),

      render(data) {
        refs.root.style.setProperty('--accent', data.accent);
        // Split here, never in a hook: hooks write the page only through
        // their animations.
        refs.title.textContent = data.title;
        split(refs.title, { mask: true });
        refs.subtitle.textContent = data.subtitle;
      },

      take: (_step, data) =>
        timeline()
          .set(refs.root, { opacity: 1 }, 0)
          .fromTo(
            tiles,
            { opacity: 0, scale: 0.2, rotate: 90 },
            {
              opacity: 1,
              scale: 1,
              rotate: 0,
              duration: 600,
              ease: 'outBack',
              stagger: { amount: 400, from: 'center', grid },
            },
            0
          )
          .to(
            refs.ring,
            {
              ...drawPath('0% 0%', '0% 100%', { caps: 'round' }),
              duration: 1100,
              ease: 'inOutCubic',
            },
            0
          )
          .fromTo(
            refs.core,
            { scale: 0 },
            { scale: 1, duration: 700, ease: 'outBack' },
            250
          )
          .to(
            refs.core,
            {
              'attr:d': { to: STAR, morph: morph() },
              duration: 700,
              ease: 'inOutCubic',
            },
            900
          )
          .add(lettersIn(300, 800), 450)
          .fromTo(
            refs.rule,
            { scaleX: 0 },
            { scaleX: 1, duration: 700, ease: 'outExpo' },
            800
          )
          .add(unscramble(data.subtitle), 1000),

      // The emblem turns for as long as the opener is on air: a loop that is
      // a function of the time, so export draws it too.
      whileOnAir: () =>
        timeline().fromTo(
          refs.spin,
          { rotate: 0 },
          {
            rotate: 360,
            duration: 24_000,
            ease: 'linear',
            iterations: Infinity,
          }
        ),

      takeout: () =>
        timeline()
          .to(
            letters(),
            {
              y: '-130%',
              duration: 400,
              ease: 'inCubic',
              stagger: { amount: 150, from: 'edges' },
            },
            0
          )
          .to(
            [refs.subtitle, refs.rule],
            { opacity: 0, duration: 300, ease: 'linear' },
            0
          )
          .to(
            refs.emblem,
            { scale: 0, rotate: -120, duration: 500, ease: 'inBack' },
            100
          )
          .to(
            tiles,
            {
              opacity: 0,
              scale: 0,
              duration: 300,
              ease: 'inCubic',
              stagger: { amount: 350, from: 'edges', grid },
            },
            250
          ),

      // In place: the old title leaves upwards, the new one rises in, and
      // the subtitle unscrambles again. The emblem keeps turning.
      update: (_prev, next) => ({
        whileOnAir: 'keep',
        out: () =>
          timeline()
            .to(
              letters(),
              {
                y: '-130%',
                duration: 350,
                ease: 'inCubic',
                stagger: { amount: 150 },
              },
              0
            )
            .to(
              refs.subtitle,
              { opacity: 0, duration: 250, ease: 'linear' },
              0
            ),
        in: () =>
          timeline()
            .add(lettersIn(250, 650), 0)
            .add(unscramble(next.subtitle), 0),
      }),
    };
  },
});
