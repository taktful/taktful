import { drawTarget, set, tempoElement, timeline, to } from 'taktful';
import { DENSITY, drawClock, SIZE } from './clock.ts';
import { loadInter } from '../shared/font.ts';
import tokens from '../shared/tokens.css?inline';
import styles from './style.css?inline';
import descriptor, { type Data } from './manifest.ts';

const IN_MS = 400;
const OUT_MS = 300;

/**
 * A graphic that draws every frame itself, on a canvas, from a model tempo
 * animates.
 *
 * The model holds what animates: `presence` (0 off screen, 1 fully in),
 * `remaining` (the ms left) and `countFor` (the duration the count runs
 * for, -1 at rest). Tempo calls its `[drawTarget]()` after each write that
 * changed it, which draws the clock with the label, colour, warning and
 * duration of the data last rendered. Tempo draws only after a change, so
 * `render()` draws too: once the count has stopped at 0:00, new data
 * writes nothing to the model and would not show otherwise.
 *
 * The count is `whileOnAir()`, from the take to the end of the takeout:
 * a linear run of `remaining` to 0. It is placed again at every update in
 * place, so `update().out()` pins what is shown, and the new loop goes on
 * from there (a label-only update) or starts again (a new duration). The
 * takeout pins `remaining` too, after the loop, so the time stands still
 * while the clock fades. Non-real time is tempo's: the same model, drawn
 * at any time.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const canvas = document.createElement('canvas');
    canvas.width = SIZE * DENSITY;
    canvas.height = SIZE * DENSITY;
    graphic.stage.append(canvas);
    const context = canvas.getContext('2d')!;

    // The data last rendered: what the model does not animate.
    let shown: Data | undefined;
    const clock = {
      presence: 0,
      remaining: 0,
      countFor: -1,
      [drawTarget]: () => draw(),
    };
    const draw = () =>
      drawClock(
        context,
        shown && {
          presence: clock.presence,
          remaining: clock.remaining,
          duration: shown.duration,
          label: shown.label,
          color: shown.color,
          warning: shown.warning,
        }
      );

    return {
      // The canvas draws text in Inter, which must be loaded first.
      build: async () => void (await loadInter()),

      render(data) {
        shown = data;
        draw();
      },
      // Off screen, and no count running: the next take starts one.
      rest: () => set(clock, { presence: 0, countFor: -1 }),

      take: () => to(clock, { presence: 1, duration: IN_MS, ease: 'linear' }),
      takeout: () =>
        timeline()
          .set(clock, { remaining: clock.remaining }, 0)
          .to(clock, { presence: 0, duration: OUT_MS, ease: 'linear' }, 0),
      // In place, drawn by render(). What is shown is held for the loop
      // placed again after it.
      update: () => ({
        out: () =>
          set(clock, { remaining: clock.remaining, countFor: clock.countFor }),
      }),
      whileOnAir: (data) =>
        clock.countFor === data.duration
          ? // The same count: on from the time shown.
            to(clock, {
              remaining: 0,
              duration: clock.remaining,
              ease: 'linear',
            })
          : // A take, or a new duration: the count starts again.
            timeline()
              .set(clock, { remaining: data.duration, countFor: data.duration })
              .to(clock, {
                remaining: 0,
                duration: data.duration,
                ease: 'linear',
              }),
    };
  },
});
