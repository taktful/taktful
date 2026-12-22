import {
  back,
  collectRefs,
  html,
  tempoElement,
  timeline,
  UnsupportedError,
} from 'taktful';
import { loadInter } from '../shared/font.ts';
import { majorityOf } from '../shared/parties.ts';
import tokens from '../shared/tokens.css?inline';
import { hemicycle } from './hemicycle.ts';
import { COALITION_MS } from './coalition.ts';
import descriptor, { type Data } from './manifest.ts';
import styles from './style.css?inline';

const SVG = 'http://www.w3.org/2000/svg';

/** The outer radius of the chamber, in the stage's pixels. */
const OUTER = 500;

/** A seat not declared yet. */
const UNDECLARED = '#343c5e';

/** A small overshoot, for dots popping in. */
const outBack16 = back(1.6);

/** The take's sweep: when the first dot pops in, the time to the last, and how long each pops. */
const DOTS_AT = 250;
const SWEEP_MS = 1000;
const POP_MS = 380;

interface LegendItem {
  el: HTMLDivElement;
  count: HTMLSpanElement;
}

/** Each seat's colour, from left to right: the parties, then the rest. */
const seatColors = (data: Data): string[] => {
  const colors = data.parties.flatMap((p) =>
    Array.from({ length: p.seats }, () => p.color)
  );
  while (colors.length < data.total) colors.push(UNDECLARED);
  return colors;
};

const declared = (data: Data) =>
  data.parties.reduce((sum, p) => sum + p.seats, 0);

const subtitleOf = (data: Data) => {
  const n = declared(data);
  return n === data.total
    ? `All ${data.total} seats declared`
    : `${n} of ${data.total} seats declared`;
};

/** What makes the legend: rebuilt when it changes, counted when only seats do. */
const legendKey = (data: Data) =>
  data.parties.map((p) => `${p.short}|${p.name}|${p.color}`).join('\n');

/**
 * The chamber, a dot per seat. Render draws it from the data alone: the
 * dots of a chamber that size (hemicycle.ts), coloured party by party from
 * the left. An update in place sweeps the new colours across the seats that
 * changed, left to right, and counts each party's seats on from the old
 * number. Those tweens end where the render already is and hold it: when a
 * tween lets go, tempo shows the value it read when the property was first
 * animated, not the one a later render wrote.
 *
 * The `coalition` action lights some parties up for a few seconds and
 * counts their seats in the middle of the chamber. All of it is keyframes
 * with `fill: 'none'`, so when it ends the chamber is as the render left
 * it, and an export that replays the action draws the same frames.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="seats">
        <div data-ref="panel" class="panel">
          <div data-ref="heading" class="heading">
            <div data-ref="title" class="title"></div>
            <div data-ref="subtitle" class="subtitle"></div>
          </div>
          <div class="house">
            <svg
              data-ref="chamber"
              class="chamber"
              viewBox="-520 -520 1040 530"
            >
              <line data-ref="tick" class="tick" x1="0" x2="0" />
              <g data-ref="dots"></g>
            </svg>
            <div data-ref="centre" class="centre">
              <div data-ref="majorityLayer" class="layer">
                <span data-ref="majority" class="big"></span>
                <span class="small">for a majority</span>
              </div>
              <div data-ref="blocLayer" class="layer bloc">
                <span data-ref="blocNames" class="names"></span>
                <span data-ref="blocSeats" class="big"></span>
                <span data-ref="blocVerdict" class="small verdict"></span>
              </div>
            </div>
          </div>
          <div data-ref="legend" class="legend"></div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        panel: HTMLDivElement,
        heading: HTMLDivElement,
        title: HTMLDivElement,
        subtitle: HTMLDivElement,
        chamber: SVGSVGElement,
        tick: SVGLineElement,
        dots: SVGGElement,
        centre: HTMLDivElement,
        majorityLayer: HTMLDivElement,
        majority: HTMLSpanElement,
        blocLayer: HTMLDivElement,
        blocNames: HTMLSpanElement,
        blocSeats: HTMLSpanElement,
        blocVerdict: HTMLSpanElement,
        legend: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.root);

    /** The dots of the chamber drawn last, left to right. */
    let dots: SVGCircleElement[] = [];
    let dotRadius = 0;
    let legend: LegendItem[] = [];

    const drawChamber = (total: number) => {
      if (dots.length === total) return;
      const chamber = hemicycle(total, OUTER);
      dotRadius = Math.round(chamber.dot * 100) / 100;
      dots = chamber.seats.map((seat) => {
        const dot = document.createElementNS(SVG, 'circle');
        dot.setAttribute('cx', seat.x.toFixed(2));
        dot.setAttribute('cy', seat.y.toFixed(2));
        dot.setAttribute('r', String(dotRadius));
        return dot;
      });
      refs.dots.replaceChildren(...dots);
      // The majority line runs from inside the hollow to above the top row.
      refs.tick.setAttribute('y1', String(-(chamber.inner - 24)));
      refs.tick.setAttribute('y2', String(-(OUTER + 18)));
    };

    const drawLegend = (data: Data) => {
      if (refs.legend.dataset.key === legendKey(data)) return;
      legend = data.parties.map((p) => {
        const el = html`<div class="party">
          <span class="chip"></span>
          <span class="short"></span>
          <span class="count"></span>
          <span class="name"></span>
        </div>` as HTMLDivElement;
        el.querySelector<HTMLElement>('.chip')!.style.background = p.color;
        el.querySelector('.short')!.textContent = p.short;
        el.querySelector('.name')!.textContent = p.name;
        return { el, count: el.querySelector<HTMLSpanElement>('.count')! };
      });
      refs.legend.replaceChildren(...legend.map((item) => item.el));
      refs.legend.dataset.key = legendKey(data);
    };

    /**
     * The dots of the parties named, and everything else: the other
     * parties' dots and legend items, and the seats not declared.
     */
    const partition = (data: Data, shorts: Set<string>) => {
      const lit: SVGCircleElement[] = [];
      const dim: Element[] = [];
      let seat = 0;
      for (const [i, p] of data.parties.entries()) {
        const mine = shorts.has(p.short.toUpperCase());
        const own = dots.slice(seat, seat + p.seats);
        seat += p.seats;
        if (mine) lit.push(...own);
        else dim.push(legend[i]!.el, ...own);
      }
      dim.push(...dots.slice(seat));
      return { lit, dim };
    };

    return {
      build: async () => void (await loadInter()),

      render(data) {
        const seats = declared(data);
        if (seats > data.total) {
          throw new UnsupportedError(
            `The parties have ${seats} seats, and the chamber ${data.total}.`
          );
        }
        const shorts = data.parties.map((p) => p.short.toUpperCase());
        if (new Set(shorts).size !== shorts.length) {
          throw new UnsupportedError('Two parties have the same short name.');
        }

        drawChamber(data.total);
        for (const [i, color] of seatColors(data).entries()) {
          dots[i]!.setAttribute('fill', color);
        }
        drawLegend(data);
        for (const [i, p] of data.parties.entries()) {
          legend[i]!.count.textContent = String(p.seats);
        }
        refs.title.textContent = data.title;
        refs.subtitle.textContent = subtitleOf(data);
        refs.majority.textContent = String(majorityOf(data.total));
        // What the coalition action shows, only while it plays.
        refs.blocNames.textContent = '';
        refs.blocSeats.textContent = '';
        refs.blocVerdict.textContent = '';
      },

      // The dots end at the radius render gave them, and let go there.
      // The counts hold their end, the text render wrote.
      take(_step, data) {
        const take = timeline()
          .set(refs.root, { visibility: 'visible' }, 0)
          .fromTo(
            refs.panel,
            { opacity: 0, y: 40 },
            { opacity: 1, y: 0, duration: 500, ease: 'outCubic' },
            0
          )
          .fromTo(
            refs.heading,
            { clipPath: 'inset(0% 100% 0% 0%)' },
            { clipPath: 'inset(0% 0% 0% 0%)', duration: 500, ease: 'outExpo' },
            200
          )
          // The seats pop in from left to right.
          .fromTo(
            dots,
            { opacity: 0, 'attr:r': 0 },
            {
              opacity: 1,
              'attr:r': dotRadius,
              duration: POP_MS,
              ease: outBack16,
              stagger: { amount: SWEEP_MS },
              fill: 'backwards',
            },
            DOTS_AT
          )
          .fromTo(
            refs.tick,
            { opacity: 0 },
            { opacity: 1, duration: 300, ease: 'linear' },
            1200
          )
          .fromTo(
            refs.centre,
            { opacity: 0, scale: 0.85 },
            { opacity: 1, scale: 1, duration: 450, ease: 'outCubic' },
            1000
          )
          .fromTo(
            legend.map((item) => item.el),
            { opacity: 0, y: 24 },
            {
              opacity: 1,
              y: 0,
              duration: 400,
              ease: 'outCubic',
              stagger: 60,
            },
            400
          );
        // Each party counts up to its seats while its wedge fills.
        const seatAt = (k: number) =>
          DOTS_AT + (SWEEP_MS * k) / Math.max(1, dots.length - 1);
        let first = 0;
        for (const [i, p] of data.parties.entries()) {
          const start = seatAt(first);
          first += p.seats;
          if (p.seats === 0) continue;
          take.fromTo(
            legend[i]!.count,
            { text: 0 },
            {
              text: p.seats,
              duration: seatAt(first - 1) + POP_MS - start,
              ease: 'outQuad',
            },
            start
          );
        }
        return take;
      },

      // The chamber as one: a tween per dot here would add 169 tracks to
      // the reset after it, and a skipped stop must answer at once.
      takeout: () =>
        timeline()
          .to(
            refs.chamber,
            { opacity: 0, scale: 0.96, duration: 300, ease: 'inCubic' },
            0
          )
          .to(
            refs.panel,
            { opacity: 0, y: 30, duration: 350, ease: 'inCubic' },
            250
          ),

      update(prev, next) {
        // Another chamber: taken out and in again.
        if (prev.total !== next.total) return undefined;
        const relegend = legendKey(prev) !== legendKey(next);
        const retitle = prev.title !== next.title;
        const resub = subtitleOf(prev) !== subtitleOf(next);
        const before = seatColors(prev);
        const after = seatColors(next);
        const changed = after.flatMap((color, i) =>
          color === before[i] ? [] : [i]
        );
        return {
          out() {
            const out = timeline();
            const fading = [
              relegend && refs.legend,
              retitle && refs.title,
              resub && refs.subtitle,
            ].filter((el) => el !== false);
            if (fading.length > 0) {
              out.fromTo(
                fading,
                { opacity: 1 },
                { opacity: 0, duration: 200, ease: 'linear', fill: 'none' },
                0
              );
            }
            return out;
          },

          in() {
            const into = timeline();
            if (changed.length > 0) {
              const swept = changed.map((i) => dots[i]!);
              into.fromTo(
                swept,
                {
                  'attr:fill': (_el: Element, k: number) =>
                    before[changed[k]!]!,
                },
                {
                  'attr:fill': (_el: Element, k: number) => after[changed[k]!]!,
                  duration: 350,
                  ease: 'linear',
                  stagger: { amount: 600 },
                },
                0
              );
              into.fromTo(
                swept,
                { 'attr:r': dotRadius * 1.6 },
                {
                  'attr:r': dotRadius,
                  duration: 450,
                  ease: 'outCubic',
                  stagger: { amount: 600 },
                },
                0
              );
            }
            if (relegend) {
              into.fromTo(
                refs.legend,
                { opacity: 0 },
                { opacity: 1, duration: 300, ease: 'linear' },
                0
              );
            } else {
              // The same parties: each count runs on from the old number.
              const counting = next.parties.flatMap((p, i) => {
                const from = prev.parties[i]!.seats;
                return p.seats === from
                  ? []
                  : [{ el: legend[i]!.count, from, to: p.seats }];
              });
              if (counting.length > 0) {
                into.fromTo(
                  counting.map((c) => c.el),
                  { text: (_el: Element, k: number) => counting[k]!.from },
                  {
                    text: (_el: Element, k: number) => counting[k]!.to,
                    duration: 900,
                    ease: 'outCubic',
                  },
                  0
                );
              }
            }
            const fadingIn = [
              retitle && refs.title,
              resub && refs.subtitle,
            ].filter((el) => el !== false);
            if (fadingIn.length > 0) {
              into.fromTo(
                fadingIn,
                { opacity: 0, y: 10 },
                { opacity: 1, y: 0, duration: 300, ease: 'outCubic' },
                0
              );
            }
            return into;
          },
        };
      },

      actions: {
        coalition({ parties }, data) {
          const shorts = new Set(
            parties
              .split(',')
              .map((s) => s.trim().toUpperCase())
              .filter((s) => s !== '')
          );
          const known = new Set(data.parties.map((p) => p.short.toUpperCase()));
          const unknown = [...shorts].filter((s) => !known.has(s));
          if (shorts.size === 0 || unknown.length > 0) {
            throw new UnsupportedError(
              shorts.size === 0
                ? 'Name at least one party.'
                : `No party is called ${unknown.join(', ')}.`
            );
          }
          const members = data.parties.filter((p) =>
            shorts.has(p.short.toUpperCase())
          );
          const seats = members.reduce((sum, p) => sum + p.seats, 0);
          const needed = majorityOf(data.total);
          const majority = seats >= needed;
          graphic.setResult({
            seats,
            majority,
            short: Math.max(0, needed - seats),
          });

          const { lit, dim } = partition(data, shorts);
          const names = members.map((p) => p.short).join(' + ');
          const verdict = majority
            ? 'Majority'
            : `${needed - seats} short of a majority`;

          // In, held, and back out; with `fill: 'none'` each lets go at the
          // end, back to what was there before.
          const IN = 350;
          const there = (prop: string, value: number, rest: number) => ({
            keyframes: [
              { [prop]: value, duration: IN },
              { duration: COALITION_MS - 2 * IN },
              { [prop]: rest, duration: IN },
            ],
          });
          // Texts held as long as the action plays.
          const held = (vars: Record<string, string>) => ({
            keyframes: [{ ...vars, duration: COALITION_MS }],
          });
          const nameText = { text: names };
          const verdictText = {
            text: verdict,
            'attr:data-majority': majority ? 'yes' : 'no',
          };
          return timeline({ defaults: { fill: 'none', ease: 'inOutCubic' } })
            .to(dim, there('opacity', 0.16, 1), 0)
            .to(lit, there('attr:r', dotRadius * 1.2, dotRadius), 0)
            .to(refs.majorityLayer, there('opacity', 0, 1), 0)
            .to(refs.blocLayer, there('opacity', 1, 0), 0)
            .fromTo(refs.blocNames, nameText, held(nameText), 0)
            .fromTo(refs.blocVerdict, verdictText, held(verdictText), 0)
            .fromTo(
              refs.blocSeats,
              { text: 0 },
              {
                keyframes: [
                  { text: seats, duration: 900, ease: 'outCubic' },
                  { duration: COALITION_MS - 900 },
                ],
              },
              0
            );
        },
      },
    };
  },
});
