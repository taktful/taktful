import {
  back,
  collectRefs,
  html,
  tempoElement,
  timeline,
  to,
  UnsupportedError,
} from 'taktful';
import { loadInter } from '../shared/font.ts';
import { percent, signed } from '../shared/parties.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor, { type Data } from './manifest.ts';
import styles from './style.css?inline';

/** The height of the chart, from 0 to the axis, as in style.css. */
const CHART = 400;

/** A small overshoot, for the change chips. */
const outBack14 = back(1.4);

interface Column {
  el: HTMLDivElement;
  bar: HTMLDivElement;
  share: HTMLSpanElement;
  change: HTMLSpanElement;
  ghost: HTMLDivElement;
}

/** The px of a share on the chart. */
const px = (value: number, axis: number) =>
  Math.round((value / axis) * CHART * 100) / 100;

/** What makes the columns: rebuilt when it changes, retaken on air. */
const columnsKey = (data: Data) =>
  data.parties.map((p) => `${p.short}|${p.name}|${p.color}`).join('\n');

/**
 * A bar chart with two steps. Render writes every bar's height and the
 * line where the party was as custom properties the stylesheet reads
 * (`height: var(--height)`), and the labels, from the data alone. The take
 * grows the bars from 0 and an update from the old shares, tweening
 * `height` and letting go at the end (`fill: 'backwards'`), so the
 * stylesheet shows the height render wrote. The shares count up in their
 * text, which has no second property to read: those tweens hold their end,
 * the text render wrote, and an update's count ranks over the take's.
 * Step 1 shows the change; the stylesheet hides it.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="results">
        <div data-ref="panel" class="panel">
          <div data-ref="heading" class="heading">
            <div data-ref="title" class="title"></div>
            <div data-ref="subtitle" class="subtitle"></div>
          </div>
          <div class="chart">
            <div data-ref="grid" class="grid"></div>
            <div data-ref="columns" class="columns"></div>
          </div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        panel: HTMLDivElement,
        heading: HTMLDivElement,
        title: HTMLDivElement,
        subtitle: HTMLDivElement,
        grid: HTMLDivElement,
        columns: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.root);

    let columns: Column[] = [];

    const drawColumns = (data: Data) => {
      if (refs.columns.dataset.key === columnsKey(data)) return;
      columns = data.parties.map((p) => {
        const el = html`<div class="column">
          <div class="well">
            <div class="ghost"></div>
            <div class="bar">
              <div class="label">
                <span class="change"></span>
                <span class="share"></span>
              </div>
            </div>
          </div>
          <div class="party">
            <span class="short"></span>
            <span class="name"></span>
          </div>
        </div>` as HTMLDivElement;
        el.style.setProperty('--party', p.color);
        el.querySelector('.short')!.textContent = p.short;
        el.querySelector('.name')!.textContent = p.name;
        const part = <T extends HTMLElement>(selector: string) =>
          el.querySelector<T>(selector)!;
        return {
          el,
          bar: part('.bar'),
          share: part('.share'),
          change: part('.change'),
          ghost: part('.ghost'),
        };
      });
      refs.columns.replaceChildren(...columns.map((c) => c.el));
      refs.columns.dataset.key = columnsKey(data);
    };

    const drawGrid = (axis: number) => {
      if (refs.grid.dataset.axis === String(axis)) return;
      const lines = [];
      for (let value = 0; value <= axis; value += 10) {
        const line = html`<div class="line"><span></span></div>` as HTMLElement;
        line.style.bottom = `${px(value, axis)}px`;
        line.querySelector('span')!.textContent = `${value}%`;
        lines.push(line);
      }
      refs.grid.replaceChildren(...lines);
      refs.grid.dataset.axis = String(axis);
    };

    const changes = () => columns.flatMap((c) => [c.ghost, c.change]);
    const showChange = () =>
      timeline()
        .fromTo(
          columns.map((c) => c.ghost),
          { opacity: 0, scaleX: 0 },
          {
            opacity: 1,
            scaleX: 1,
            duration: 400,
            ease: 'outCubic',
            stagger: 70,
          },
          0
        )
        .fromTo(
          columns.map((c) => c.change),
          { opacity: 0, y: 16, scale: 0.6 },
          {
            opacity: 1,
            y: 0,
            scale: 1,
            duration: 450,
            ease: outBack14,
            stagger: 70,
          },
          150
        );
    const hideChange = () =>
      to(changes(), { opacity: 0, duration: 250, ease: 'linear' });

    return {
      build: async () => void (await loadInter()),

      render(data) {
        const over = data.parties.find(
          (p) => p.share > data.axis || p.previous > data.axis
        );
        if (over) {
          throw new UnsupportedError(
            `${over.short} has more than the axis, ${data.axis}%.`
          );
        }
        drawGrid(data.axis);
        drawColumns(data);
        for (const [i, p] of data.parties.entries()) {
          const c = columns[i]!;
          c.bar.style.setProperty('--height', `${px(p.share, data.axis)}px`);
          c.ghost.style.setProperty('--was', `${px(p.previous, data.axis)}px`);
          c.share.textContent = percent(p.share);
          const change = p.share - p.previous;
          c.change.textContent = signed(change);
          c.change.dataset.way =
            signed(change) === '0.0' ? 'none' : change > 0 ? 'up' : 'down';
        }
        refs.title.textContent = data.title;
        refs.subtitle.textContent = data.subtitle;
      },

      take(step, data) {
        const take = timeline()
          .set(refs.root, { visibility: 'visible' }, 0)
          .fromTo(
            refs.panel,
            { opacity: 0, y: 60 },
            { opacity: 1, y: 0, duration: 500, ease: 'outCubic' },
            0
          )
          .fromTo(
            refs.heading,
            { clipPath: 'inset(0% 100% 0% 0%)' },
            { clipPath: 'inset(0% 0% 0% 0%)', duration: 500, ease: 'outExpo' },
            150
          )
          .fromTo(
            refs.grid,
            { opacity: 0 },
            { opacity: 1, duration: 400, ease: 'linear' },
            200
          );
        for (const [i, p] of data.parties.entries()) {
          const c = columns[i]!;
          const at = 300 + i * 90;
          take
            .fromTo(
              c.bar,
              { height: '0px' },
              {
                height: `${px(p.share, data.axis)}px`,
                duration: 900,
                ease: 'outQuart',
                fill: 'backwards',
              },
              at
            )
            .to(
              c.share,
              {
                text: { from: 0, to: p.share, format: percent },
                duration: 900,
                ease: 'outQuart',
              },
              at
            )
            .fromTo(
              c.el.querySelector('.party')!,
              { opacity: 0, y: 20 },
              { opacity: 1, y: 0, duration: 400, ease: 'outCubic' },
              at - 100
            );
        }
        // Straight into step 1: the shares, then the change.
        if (step >= 1)
          take.add(showChange(), 300 + data.parties.length * 90 + 600);
        return take;
      },

      step: (to) => (to >= 1 ? showChange() : hideChange()),

      takeout: () =>
        timeline()
          .to(
            columns.map((c) => c.bar),
            {
              scaleY: 0,
              duration: 300,
              ease: 'inCubic',
              stagger: 40,
            },
            0
          )
          .to(
            refs.panel,
            { opacity: 0, y: 40, duration: 350, ease: 'inCubic' },
            150
          ),

      update(prev, next) {
        // Other parties: taken out and in again.
        if (columnsKey(prev) !== columnsKey(next) || prev.axis !== next.axis) {
          return undefined;
        }
        const retitle = prev.title !== next.title;
        const resub = prev.subtitle !== next.subtitle;
        const text = [retitle && refs.title, resub && refs.subtitle].filter(
          (el) => el !== false
        );
        return {
          out:
            text.length > 0
              ? () =>
                  to(text, {
                    opacity: 0,
                    duration: 200,
                    ease: 'linear',
                    fill: 'none',
                  })
              : undefined,

          in() {
            const into = timeline();
            for (const [i, p] of next.parties.entries()) {
              const was = prev.parties[i]!;
              const c = columns[i]!;
              if (was.share !== p.share) {
                into
                  .fromTo(
                    c.bar,
                    { height: `${px(was.share, prev.axis)}px` },
                    {
                      height: `${px(p.share, next.axis)}px`,
                      duration: 800,
                      ease: 'inOutCubic',
                      fill: 'backwards',
                    },
                    i * 40
                  )
                  .to(
                    c.share,
                    {
                      text: { from: was.share, to: p.share, format: percent },
                      duration: 800,
                      ease: 'inOutCubic',
                    },
                    i * 40
                  );
              }
              if (was.previous !== p.previous) {
                into.fromTo(
                  c.ghost,
                  { bottom: `${px(was.previous, prev.axis)}px` },
                  {
                    bottom: `${px(p.previous, next.axis)}px`,
                    duration: 800,
                    ease: 'inOutCubic',
                    fill: 'backwards',
                  },
                  i * 40
                );
              }
              if (
                signed(was.share - was.previous) !==
                signed(p.share - p.previous)
              ) {
                into.fromTo(
                  c.change,
                  { scale: 1.3 },
                  { scale: 1, duration: 500, ease: 'outCubic' },
                  300 + i * 40
                );
              }
            }
            if (text.length > 0) {
              into.fromTo(
                text,
                { opacity: 0, y: 10 },
                { opacity: 1, y: 0, duration: 300, ease: 'outCubic' },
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
