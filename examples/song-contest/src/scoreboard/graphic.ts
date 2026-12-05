import {
  back,
  collectRefs,
  html,
  tempoElement,
  timeline,
  UnsupportedError,
} from 'taktful';
import {
  sheetProblem,
  standings,
  type Country,
  type Row,
  type Standings,
} from '../shared/contest.ts';
import { countryPill, preloadFlags } from '../shared/country.ts';
import { loadOutfit } from '../shared/font.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

/** The distance between two columns and between two rows, as in style.css. */
const COLUMN = 540;
const LINE = 66;

/** A small overshoot, for points coming out from behind the total. */
const outBack12 = back(1.2);

interface RowParts {
  el: HTMLDivElement;
  glow: HTMLDivElement;
  name: HTMLSpanElement;
  total: HTMLSpanElement;
  chip: HTMLDivElement;
  /** Writes the flag and the name. */
  show(country: Country): void;
}

/** Column and line of a place on the board, filled column by column. */
const cell = (place: number, count: number) => {
  const perColumn = Math.ceil(count / 2);
  return {
    column: Math.floor(place / perColumn),
    line: place % perColumn,
  };
};

/**
 * The results board. Its data is the whole result sheet and how far the
 * reveal has come (`reveal`), so a render draws the board at that step from
 * the data alone (`standings()` in shared/contest.ts), and an update
 * animates from one step to the next, however far apart: the points coming
 * out from behind the totals, then added up and the rows moving to their
 * new places. Every update animation ends where the stylesheet and the
 * render already are, and lets go there, so a board loaded at a step looks
 * the same as one updated to it.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="scoreboard">
        <div data-ref="backdrop" class="backdrop"></div>
        <div data-ref="board" class="board"></div>
        <div data-ref="window" class="window">
          <div data-ref="caption" class="caption">
            <span data-ref="title" class="title"></span>
            <span data-ref="detail" class="detail"></span>
          </div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        backdrop: HTMLDivElement,
        board: HTMLDivElement,
        window: HTMLDivElement,
        caption: HTMLDivElement,
        title: HTMLSpanElement,
        detail: HTMLSpanElement,
      }
    );
    graphic.stage.append(refs.root);

    /**
     * The rows of the countries in the data shown, made by render. A row
     * keeps its element while its country stays in the final, so an update
     * can move it.
     */
    const rows = new Map<Country, RowParts>();

    const makeRow = (): RowParts => {
      const pill = countryPill();
      const total = html`<span class="total"></span>` as HTMLSpanElement;
      pill.el.append(total);
      const el = html`<div class="row">
        <div class="glow"></div>
        <div class="chip"></div>
      </div>` as HTMLDivElement;
      el.append(pill.el);
      return {
        el,
        glow: el.querySelector<HTMLDivElement>('.glow')!,
        name: pill.name,
        total,
        chip: el.querySelector<HTMLDivElement>('.chip')!,
        show: pill.show,
      };
    };

    const partsOf = (row: Row) => rows.get(row.country);

    /** The rows of `b` that are in `a` too, with both states. */
    const pairs = (a: Standings, b: Standings) =>
      b.rows.flatMap((next) => {
        const prev = a.rows.find((r) => r.country === next.country);
        const parts = partsOf(next);
        return prev && parts ? [{ prev, next, parts }] : [];
      });

    const captionChanged = (a: Standings, b: Standings) =>
      a.caption !== b.caption || a.detail !== b.detail;

    return {
      build: async () => void (await loadOutfit(graphic.loadBudget)),

      prepare: (data, signal) =>
        preloadFlags(
          data.entries.map((e) => e.country),
          signal,
          graphic.loadBudget
        ),

      render(data) {
        // A sheet that cannot be right is refused: the update answers 400
        // and the board stays as it was.
        const problem = sheetProblem(data);
        if (problem) throw new UnsupportedError(problem);
        const board = standings(data, data.reveal);

        for (const [country, parts] of rows) {
          if (!board.rows.some((r) => r.country === country)) {
            parts.el.remove();
            rows.delete(country);
          }
        }
        for (const row of board.rows) {
          let parts = rows.get(row.country);
          if (!parts) {
            // A row is one country's: its name and flag are written once.
            parts = makeRow();
            parts.show(row.country);
            parts.el.dataset.country = row.country;
            rows.set(row.country, parts);
          }
          const { column, line } = cell(row.place, board.rows.length);
          parts.el.style.setProperty('--column', String(column));
          parts.el.style.setProperty('--line', String(line));
          parts.el.classList.toggle('pending', row.pending !== undefined);
          parts.el.classList.toggle('twelve', row.pending === 12);
          parts.el.classList.toggle('current', row.current);
          parts.el.classList.toggle('done', row.done);
          parts.el.classList.toggle('winner', row.winner);
          parts.total.textContent = String(row.total);
          parts.chip.textContent =
            row.pending === undefined ? '' : String(row.pending);
        }
        // In running order, moved only when the final changes.
        const order = board.rows.map((r) => rows.get(r.country)!.el);
        if (order.some((el, i) => refs.board.children[i] !== el)) {
          refs.board.replaceChildren(...order);
        }

        refs.title.textContent = board.caption;
        refs.detail.textContent = board.detail;
      },

      take(_step, data) {
        const board = standings(data, data.reveal);
        const fromTop = [...board.rows]
          .sort((a, b) => a.place - b.place)
          .flatMap((r) => partsOf(r)?.el ?? []);
        return timeline()
          .set(refs.root, { visibility: 'visible', opacity: 1 }, 0)
          .fromTo(
            refs.backdrop,
            { opacity: 0 },
            { opacity: 1, duration: 400, ease: 'linear' },
            0
          )
          .fromTo(
            refs.window,
            { opacity: 0, scale: 0.94 },
            { opacity: 1, scale: 1, duration: 500, ease: 'outCubic' },
            150
          )
          .fromTo(
            refs.caption,
            { clipPath: 'inset(0% 100% 0% 0%)' },
            { clipPath: 'inset(0% 0% 0% 0%)', duration: 450, ease: 'outExpo' },
            450
          )
          .fromTo(
            fromTop,
            { opacity: 0, x: -40 },
            {
              opacity: 1,
              x: 0,
              duration: 400,
              ease: 'outCubic',
              stagger: { amount: 600 },
            },
            200
          );
      },

      takeout: () =>
        timeline()
          .to(
            [...rows.values()].map((r) => r.el),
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

      update(prev, next) {
        const a = standings(prev, prev.reveal);
        const b = standings(next, next.reveal);
        return {
          // Before the render: points about to be added slide into their
          // totals, and a caption about to change fades.
          out() {
            const out = timeline();
            const leaving = a.rows.flatMap((row) => {
              const after = b.rows.find((r) => r.country === row.country);
              const parts = partsOf(row);
              return row.pending !== undefined &&
                after?.pending !== row.pending &&
                parts
                ? [parts.chip]
                : [];
            });
            if (leaving.length > 0) {
              out.fromTo(
                leaving,
                { x: 0, opacity: 1 },
                {
                  x: -60,
                  opacity: 0,
                  duration: 250,
                  ease: 'inCubic',
                  fill: 'none',
                },
                0
              );
            }
            if (captionChanged(a, b)) {
              out.fromTo(
                [refs.title, refs.detail],
                { opacity: 1 },
                { opacity: 0, duration: 200, ease: 'linear', fill: 'none' },
                0
              );
            }
            return out;
          },

          // After the render, which has put everything where it ends: each
          // tween starts where the board was and lets go at its end
          // (`fill: 'backwards'`).
          in() {
            const into = timeline({ defaults: { fill: 'backwards' } });
            const both = pairs(a, b);

            // New points, from the lowest: out from behind the total.
            const arriving = both
              .filter(
                ({ prev, next }) =>
                  next.pending !== undefined && prev.pending !== next.pending
              )
              .sort((x, y) => x.next.pending! - y.next.pending!)
              .map(({ parts }) => parts.chip);
            if (arriving.length > 0) {
              into.fromTo(
                arriving,
                { opacity: 0, x: -60 },
                {
                  opacity: 1,
                  x: 0,
                  duration: 350,
                  ease: outBack12,
                  stagger: 70,
                },
                0
              );
            }

            // New totals pop as they change.
            const grown = both
              .filter(({ prev, next }) => prev.total !== next.total)
              .map(({ parts }) => parts.total);
            if (grown.length > 0) {
              into.fromTo(
                grown,
                { scale: 1.35 },
                { scale: 1, duration: 450, ease: 'outCubic' },
                0
              );
            }

            // Rows to their new places.
            for (const { prev, next, parts } of both) {
              const from = cell(prev.place, a.rows.length);
              const to = cell(next.place, b.rows.length);
              const x = (from.column - to.column) * COLUMN;
              const y = (from.line - to.line) * LINE;
              if (x === 0 && y === 0) continue;
              into.fromTo(
                parts.el,
                { x, y },
                { x: 0, y: 0, duration: 800, ease: 'inOutCubic' },
                150
              );
            }

            // The row being given its televote lights up; the one before
            // goes out, and turns lilac once its points are in.
            const lit = (r: Row) => r.current || r.winner;
            const lighting = both.filter(
              ({ prev, next }) => lit(prev) !== lit(next)
            );
            for (const { next, parts } of lighting) {
              const on = lit(next) ? 1 : 0;
              into.fromTo(
                parts.glow,
                { opacity: 1 - on },
                { opacity: on, duration: 350, ease: 'linear' },
                0
              );
            }
            const finished = both
              .filter(({ prev, next }) => next.done && !prev.done)
              .map(({ parts }) => parts.name);
            if (finished.length > 0) {
              into.fromTo(
                finished,
                { backgroundColor: 'var(--paper)' },
                {
                  backgroundColor: 'var(--lilac)',
                  duration: 500,
                  ease: 'linear',
                },
                150
              );
            }
            const winner = both.find(
              ({ prev, next }) => next.winner && !prev.winner
            );
            // The winner pulses: an even yoyo ends at scale 1, which the
            // stylesheet already shows, so the pulse fills neither way. A
            // fill that holds after an end ('auto', 'forwards' or 'both')
            // would hold scale 1 past the reversed last copy, and keep the
            // step on air.
            if (winner) {
              into.fromTo(
                winner.parts.el,
                { scale: 1 },
                {
                  scale: 1.06,
                  duration: 300,
                  iterations: 4,
                  yoyo: true,
                  ease: 'inOutQuad',
                  fill: 'none',
                },
                950
              );
            }

            if (captionChanged(a, b)) {
              into.fromTo(
                [refs.title, refs.detail],
                { opacity: 0, y: 12 },
                {
                  opacity: 1,
                  y: 0,
                  duration: 300,
                  ease: 'outCubic',
                  stagger: 60,
                },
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
