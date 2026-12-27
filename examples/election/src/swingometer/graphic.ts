import {
  collectRefs,
  elastic,
  html,
  tempoElement,
  timeline,
  to,
} from 'taktful';
import { loadInter } from '../shared/font.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor, { type Data } from './manifest.ts';
import styles from './style.css?inline';

const SVG = 'http://www.w3.org/2000/svg';

/** The dial's radius, and where its ticks and their numbers go. */
const RADIUS = 330;
const TICK_IN = 392;
const TICK_OUT = 406;
const TICK_MAJOR = 420;
const NUMBERS = 446;

/** The needle swings past and settles, as a needle on a spring would. */
const settle = elastic(1, 0.42);

/** The needle's angle from straight up, in degrees, clamped to the dial. */
const angleOf = (data: Data) =>
  (Math.max(-data.range, Math.min(data.range, data.swing)) / data.range) * 90;

/** On the dial: a point at `r` from the pivot, `deg` from straight up. */
const polar = (r: number, deg: number) => {
  const rad = (deg * Math.PI) / 180;
  return { x: r * Math.sin(rad), y: -r * Math.cos(rad) };
};

const size = (data: Data) => Math.abs(Math.round(data.swing * 10) / 10);
const points = (n: number) => `${n.toFixed(1)}%`;

/** Who the swing is to, or none. */
const towards = (data: Data) =>
  size(data) === 0
    ? { text: 'No swing', color: 'var(--muted)' }
    : data.swing > 0
      ? { text: `Swing to ${data.rightName}`, color: data.rightColor }
      : { text: `Swing to ${data.leftName}`, color: data.leftColor };

/**
 * A swingometer. The needle's angle is the stylesheet's
 * `rotate: var(--angle)`, which render writes; the take and an update turn
 * the needle with the `rotate` property from where it was to there, and
 * let go at the end (`fill: 'backwards'`), so what shows is the render's.
 * The swing's size counts in its text, through 0 when it changes sides;
 * a text has no second property, so those tweens hold their end, the text
 * render wrote.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="swingometer">
        <div data-ref="panel" class="panel">
          <div data-ref="heading" class="heading">
            <div data-ref="title" class="title"></div>
          </div>
          <svg data-ref="dial" class="dial" viewBox="-470 -470 940 500">
            <path data-ref="leftArc" class="arc" pathLength="1" />
            <path data-ref="rightArc" class="arc" pathLength="1" />
            <g data-ref="ticks" class="ticks"></g>
            <g data-ref="needle" class="needle">
              <polygon points="-11,0 0,-372 11,0" />
            </g>
            <circle data-ref="pivot" class="pivot" r="30" />
          </svg>
          <div class="ends">
            <span data-ref="leftName" class="end"></span>
            <div data-ref="readout" class="readout">
              <span data-ref="size" class="size"></span>
              <span data-ref="towards" class="towards"></span>
            </div>
            <span data-ref="rightName" class="end"></span>
          </div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        panel: HTMLDivElement,
        heading: HTMLDivElement,
        title: HTMLDivElement,
        dial: SVGSVGElement,
        leftArc: SVGPathElement,
        rightArc: SVGPathElement,
        ticks: SVGGElement,
        needle: SVGGElement,
        pivot: SVGCircleElement,
        leftName: HTMLSpanElement,
        readout: HTMLDivElement,
        size: HTMLSpanElement,
        towards: HTMLSpanElement,
        rightName: HTMLSpanElement,
      }
    );
    graphic.stage.append(refs.root);

    // From each end of the dial up to the top.
    const top = polar(RADIUS, 0);
    refs.leftArc.setAttribute(
      'd',
      `M ${-RADIUS} 0 A ${RADIUS} ${RADIUS} 0 0 1 ${top.x} ${top.y}`
    );
    refs.rightArc.setAttribute(
      'd',
      `M ${RADIUS} 0 A ${RADIUS} ${RADIUS} 0 0 0 ${top.x} ${top.y}`
    );

    /** Ticks for a range: a long one with its number every half range. */
    const drawTicks = (range: number) => {
      if (refs.ticks.dataset.range === String(range)) return;
      const every = range <= 20 ? 1 : 5;
      const ticks: SVGElement[] = [];
      for (let v = -range; v <= range; v += every) {
        const major = v % (range / 2) === 0;
        const deg = (v / range) * 90;
        const a = polar(TICK_IN, deg);
        const b = polar(major ? TICK_MAJOR : TICK_OUT, deg);
        const line = document.createElementNS(SVG, 'line');
        line.setAttribute('x1', a.x.toFixed(2));
        line.setAttribute('y1', a.y.toFixed(2));
        line.setAttribute('x2', b.x.toFixed(2));
        line.setAttribute('y2', b.y.toFixed(2));
        line.classList.toggle('major', major);
        ticks.push(line);
        if (major) {
          const at = polar(NUMBERS, deg);
          const text = document.createElementNS(SVG, 'text');
          text.setAttribute('x', at.x.toFixed(2));
          text.setAttribute('y', at.y.toFixed(2));
          text.textContent = String(Math.abs(v));
          ticks.push(text);
        }
      }
      refs.ticks.replaceChildren(...ticks);
      refs.ticks.dataset.range = String(range);
    };

    return {
      build: async () => void (await loadInter()),

      render(data) {
        drawTicks(data.range);
        refs.leftArc.setAttribute('stroke', data.leftColor);
        refs.rightArc.setAttribute('stroke', data.rightColor);
        refs.needle.style.setProperty('--angle', `${angleOf(data)}deg`);
        refs.title.textContent = data.title;
        refs.leftName.textContent = data.leftName;
        refs.rightName.textContent = data.rightName;
        refs.size.textContent = points(size(data));
        const to = towards(data);
        refs.towards.textContent = to.text;
        refs.towards.style.setProperty('--towards', to.color);
      },

      take: (_step, data) =>
        timeline()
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
          // Both halves of the dial draw up from their ends.
          .fromTo(
            [refs.leftArc, refs.rightArc],
            { strokeDashoffset: 1 },
            { strokeDashoffset: 0, duration: 700, ease: 'inOutCubic' },
            200
          )
          .fromTo(
            [...refs.ticks.children],
            { opacity: 0 },
            {
              opacity: 1,
              duration: 250,
              ease: 'linear',
              stagger: { amount: 500, from: 'center' },
            },
            400
          )
          .fromTo(
            [refs.pivot, refs.needle],
            { scale: 0 },
            { scale: 1, duration: 400, ease: 'outBack' },
            600
          )
          // The needle comes up from 0 and settles on the swing.
          .fromTo(
            refs.needle,
            { rotate: 0 },
            {
              rotate: angleOf(data),
              duration: 1400,
              ease: settle,
              fill: 'backwards',
            },
            800
          )
          .to(
            refs.size,
            {
              text: { from: 0, to: size(data), format: points },
              duration: 900,
              ease: 'outCubic',
            },
            800
          )
          .fromTo(
            [refs.leftName, refs.readout, refs.rightName],
            { opacity: 0, y: 16 },
            {
              opacity: 1,
              y: 0,
              duration: 400,
              ease: 'outCubic',
              stagger: 80,
            },
            700
          ),

      takeout: () =>
        timeline()
          .to(refs.needle, { scale: 0, duration: 250, ease: 'inBack' }, 0)
          .to(
            refs.panel,
            { opacity: 0, y: 40, duration: 350, ease: 'inCubic' },
            150
          ),

      update(prev, next) {
        const sideChanged =
          prev.leftName !== next.leftName ||
          prev.rightName !== next.rightName ||
          prev.leftColor !== next.leftColor ||
          prev.rightColor !== next.rightColor;
        const fading = [
          prev.title !== next.title && refs.title,
          sideChanged && refs.leftName,
          sideChanged && refs.rightName,
          towards(prev).text !== towards(next).text && refs.towards,
        ].filter((el) => el !== false);
        return {
          out:
            fading.length > 0
              ? () =>
                  to(fading, {
                    opacity: 0,
                    duration: 200,
                    ease: 'linear',
                    fill: 'none',
                  })
              : undefined,

          in() {
            const into = timeline();
            if (angleOf(prev) !== angleOf(next)) {
              into.fromTo(
                refs.needle,
                { rotate: angleOf(prev) },
                {
                  rotate: angleOf(next),
                  duration: 1400,
                  ease: settle,
                  fill: 'backwards',
                },
                0
              );
            }
            const from = size(prev);
            const end = size(next);
            const crosses = Math.sign(prev.swing) * Math.sign(next.swing) < 0;
            if (crosses) {
              // To 0 on the old side, then up on the new one.
              into
                .to(
                  refs.size,
                  {
                    text: { from, to: 0, format: points },
                    duration: 350,
                    ease: 'inQuad',
                  },
                  0
                )
                .to(
                  refs.size,
                  {
                    text: { from: 0, to: end, format: points },
                    duration: 550,
                    ease: 'outCubic',
                  },
                  350
                );
            } else if (from !== end) {
              into.to(
                refs.size,
                {
                  text: { from, to: end, format: points },
                  duration: 900,
                  ease: 'outCubic',
                },
                0
              );
            }
            if (fading.length > 0) {
              into.fromTo(
                fading,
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
