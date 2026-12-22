import { back, collectRefs, html, tempoElement, timeline } from 'taktful';
import { drawPath, measurePath, motionPath } from 'taktful/path';
import { loadInter } from '../shared/font.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import { routes } from './routes.ts';
import styles from './style.css?inline';

/** How long the arrow takes from start to finish, in the take. */
const TRAVEL_MS = 2000;

/** A pin's drop: a back-out with a big overshoot. */
const drop = back(3);

const km = (n: number) => n.toFixed(1);

/**
 * A route. The line is drawn with `drawPath()`, and an arrow rides the
 * same path with `motionPath()`, turned along it (`rotate: true`). Both
 * take the same duration and ease, so the arrow stays at the tip of the
 * line. The distance counts up as a `text` tween with a format. The pins
 * are placed in `render()` from `measurePath()`, so the hooks only animate.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="route">
        <div data-ref="card" class="card">
          <div class="head">
            <div>
              <div data-ref="name" class="name"></div>
              <div data-ref="title" class="title"></div>
            </div>
            <div class="distance">
              <span data-ref="km"></span><small>km</small>
            </div>
          </div>
          <div class="map">
            <svg viewBox="0 0 640 360" width="640" height="360">
              <path
                class="contour"
                d="M-20 120 C120 60 260 160 380 110 S580 40 660 90"
              />
              <path
                class="contour"
                d="M-20 230 C140 180 240 280 400 230 S560 160 660 210"
              />
              <path
                class="contour"
                d="M-20 330 C100 300 300 360 420 320 S600 280 660 310"
              />
              <path data-ref="trail" class="trail" />
              <path data-ref="line" class="line" />
            </svg>
            <div data-ref="start" class="pin start"></div>
            <div data-ref="finish" class="pin finish">
              <i data-ref="ripple" class="ripple"></i>
            </div>
            <div data-ref="arrow" class="arrow"></div>
          </div>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        card: HTMLDivElement,
        name: HTMLDivElement,
        title: HTMLDivElement,
        km: HTMLSpanElement,
        trail: SVGPathElement,
        line: SVGPathElement,
        start: HTMLDivElement,
        finish: HTMLDivElement,
        ripple: HTMLElement,
        arrow: HTMLDivElement,
      }
    );
    graphic.stage.append(refs.root);

    /**
     * The start pin, then the line, the arrow and the count together, then
     * the finish pin with a ripple. Reads the route from the page, as the
     * render left it.
     */
    const journey = (route: keyof typeof routes, travel: number) => {
      const { d, km: total } = routes[route];
      const ride = { duration: travel, ease: 'inOutSine' } as const;
      return (
        timeline()
          .fromTo(refs.trail, { opacity: 0 }, { opacity: 1, duration: 300 }, 0)
          .fromTo(
            refs.start,
            { scale: 0 },
            { scale: 1, duration: 450, ease: drop },
            0
          )
          .to(
            refs.line,
            { ...drawPath('0% 0%', '0% 100%', { caps: 'round' }), ...ride },
            200
          )
          .set(refs.arrow, { opacity: 1, scale: 1 }, 200)
          .to(refs.arrow, { ...motionPath(d, { rotate: true }), ...ride }, 200)
          .to(
            refs.km,
            { text: { from: 0, to: total, format: km }, ...ride },
            200
          )
          // The arrow hands over to the finish pin.
          .to(
            refs.arrow,
            { scale: 0, duration: 250, ease: 'inBack' },
            travel + 100
          )
          .fromTo(
            refs.finish,
            { scale: 0 },
            { scale: 1, duration: 500, ease: drop },
            travel + 100
          )
          .fromTo(
            refs.ripple,
            { scale: 1, opacity: 0.8 },
            { scale: 4, opacity: 0, duration: 700, ease: 'outCubic' },
            travel + 100
          )
      );
    };

    return {
      build: async () => void (await loadInter(graphic.loadBudget)),

      render(data) {
        const route = routes[data.route];
        refs.root.style.setProperty('--accent', data.accent);
        refs.name.textContent = route.name;
        refs.title.textContent = data.title;
        refs.km.textContent = km(route.km);
        refs.trail.setAttribute('d', route.d);
        refs.line.setAttribute('d', route.d);
        // The pins at the ends of the path, measured here, not in a hook.
        const path = measurePath(route.d);
        for (const [pin, u] of [
          [refs.start, 0],
          [refs.finish, 1],
        ] as const) {
          const { x, y } = path.at(u);
          pin.style.left = `${x}px`;
          pin.style.top = `${y}px`;
        }
      },

      take: (_step, data) =>
        timeline()
          .set(refs.root, { opacity: 1 }, 0)
          .fromTo(
            refs.card,
            { y: -60, opacity: 0 },
            { y: 0, opacity: 1, duration: 600, ease: 'outExpo' },
            0
          )
          .add(journey(data.route, TRAVEL_MS), 400),

      takeout: () =>
        timeline().to(refs.card, {
          y: -40,
          opacity: 0,
          duration: 500,
          ease: 'inCubic',
        }),

      // In place: the line rolls up from its start, then the new route is
      // ridden again, a little faster.
      update: (_prev, next) => ({
        out: () =>
          timeline()
            .to(
              refs.line,
              {
                ...drawPath('0% 100%', '100% 100%', { caps: 'round' }),
                duration: 500,
                ease: 'inCubic',
              },
              0
            )
            .to(
              [refs.arrow, refs.trail, refs.title, refs.name],
              { opacity: 0, duration: 300, ease: 'linear' },
              0
            )
            .to(
              [refs.start, refs.finish],
              { scale: 0, duration: 300, ease: 'inBack' },
              0
            ),
        in: () =>
          timeline()
            .to(
              [refs.title, refs.name],
              { opacity: 1, duration: 300, ease: 'linear' },
              0
            )
            .add(journey(next.route, 1400), 0),
      }),
    };
  },
});
