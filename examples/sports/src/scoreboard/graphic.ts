import { collectRefs, fromTo, html, tempoElement, timeline, to } from 'taktful';
import { loadInter } from '../shared/font.ts';
import tokens from '../shared/tokens.css?inline';
import styles from './style.css?inline';
import descriptor, { type Data } from './manifest.ts';

const periodLabels: Record<Data['period'], string> = {
  '1h': '1st half',
  ht: 'Half time',
  '2h': '2nd half',
  et: 'Extra time',
  pen: 'Penalties',
};

const rowHidden = 'inset(0% 0% 100% 0%)';
const rowShown = 'inset(0% 0% 0% 0%)';

/**
 * A score bug with two steps, to show `step(to, from)` and `goto`/`delta`.
 * Every update is in place: a new score rolls, other changes fade. The
 * `celebrate` action takes a typed payload, checked against its schema
 * before the handler runs. The stylesheet is the state off air.
 */
export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="scoreboard">
        <div class="bar">
          <div data-ref="homeSide" class="team">
            <span data-ref="homeChip" class="chip"></span>
            <span data-ref="homeName"></span>
          </div>
          <div data-ref="homeBox" class="score">
            <span data-ref="homeScore"></span>
          </div>
          <div data-ref="awayBox" class="score">
            <span data-ref="awayScore"></span>
          </div>
          <div data-ref="awaySide" class="team">
            <span data-ref="awayName"></span>
            <span data-ref="awayChip" class="chip"></span>
          </div>
        </div>
        <div data-ref="periodRow" class="period">
          <span data-ref="period"></span>
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        homeSide: HTMLDivElement,
        homeChip: HTMLSpanElement,
        homeName: HTMLSpanElement,
        homeBox: HTMLDivElement,
        homeScore: HTMLSpanElement,
        awayBox: HTMLDivElement,
        awayScore: HTMLSpanElement,
        awaySide: HTMLDivElement,
        awayName: HTMLSpanElement,
        awayChip: HTMLSpanElement,
        periodRow: HTMLDivElement,
        period: HTMLSpanElement,
      }
    );
    graphic.stage.append(refs.root);
    const celebrations = { home: 0, away: 0 };
    const items = [refs.homeSide, refs.homeBox, refs.awayBox, refs.awaySide];

    const expand = () =>
      fromTo(
        refs.periodRow,
        { clipPath: rowHidden },
        { clipPath: rowShown, duration: 350, ease: 'outQuart' }
      );
    const collapse = () =>
      to(refs.periodRow, {
        clipPath: rowHidden,
        duration: 300,
        ease: 'inQuart',
      });

    return {
      build: async () => void (await loadInter()),

      render(data) {
        refs.homeName.textContent = data.homeName.toUpperCase();
        refs.awayName.textContent = data.awayName.toUpperCase();
        refs.homeScore.textContent = String(data.homeScore);
        refs.awayScore.textContent = String(data.awayScore);
        refs.homeChip.style.background = data.homeColor;
        refs.awayChip.style.background = data.awayColor;
        refs.period.textContent = periodLabels[data.period];
      },

      take(step) {
        const take = timeline()
          .set(refs.root, { visibility: 'visible' }, 0)
          .fromTo(
            refs.root,
            { opacity: 0, y: -60 },
            { opacity: 1, y: 0, duration: 450, ease: 'outQuart' },
            0
          )
          .fromTo(
            items,
            { opacity: 0, y: 10 },
            { opacity: 1, y: 0, duration: 300, stagger: 50, ease: 'outCubic' },
            200
          );
        // Straight into step 1: the score, then the period.
        if (step >= 1) take.add(expand());
        return take;
      },

      step: (to) => (to >= 1 ? expand() : collapse()),

      takeout: () =>
        to(refs.root, { opacity: 0, y: -60, duration: 400, ease: 'inQuart' }),

      // In place: a new score rolls up, other changes fade out and in.
      update(prev, next) {
        const rolling = [
          prev.homeScore !== next.homeScore && refs.homeScore,
          prev.awayScore !== next.awayScore && refs.awayScore,
        ].filter((el) => el !== false);
        const fading = [
          (prev.homeName !== next.homeName ||
            prev.homeColor !== next.homeColor) &&
            refs.homeSide,
          (prev.awayName !== next.awayName ||
            prev.awayColor !== next.awayColor) &&
            refs.awaySide,
          prev.period !== next.period && refs.period,
        ].filter((el) => el !== false);
        return {
          out() {
            const out = timeline();
            if (rolling.length)
              out.to(
                rolling,
                { y: -30, opacity: 0, duration: 200, ease: 'inCubic' },
                0
              );
            if (fading.length)
              out.to(fading, { opacity: 0, duration: 200, ease: 'linear' }, 0);
            return out;
          },
          in() {
            const into = timeline();
            if (rolling.length)
              into.fromTo(
                rolling,
                { y: 30, opacity: 0 },
                { y: 0, opacity: 1, duration: 250, ease: 'outCubic' },
                0
              );
            if (fading.length)
              into.to(fading, { opacity: 1, duration: 250, ease: 'linear' }, 0);
            return into;
          },
        };
      },

      actions: {
        // `team` is 'home' | 'away', from the action's schema.
        celebrate({ team }, data) {
          // A result the controller does not have: `result` in the return
          // payload. (It does not change the animation, so non-real time,
          // which replays this handler, is unaffected.)
          celebrations[team]++;
          graphic.setResult({ team, celebrations: celebrations[team] });
          const box = team === 'home' ? refs.homeBox : refs.awayBox;
          const score = team === 'home' ? refs.homeScore : refs.awayScore;
          const color = team === 'home' ? data.homeColor : data.awayColor;
          // Four plays there and back, so the score ends at 1. The box
          // lets go of its colour when it ends, back to the stylesheet's.
          return timeline()
            .to(
              box,
              {
                backgroundColor: { to: color, space: 'srgb' },
                duration: 200,
                iterations: 4,
                yoyo: true,
                ease: 'inOutQuad',
                fill: 'none',
              },
              0
            )
            .fromTo(
              score,
              { scale: 1 },
              {
                scale: 1.4,
                duration: 200,
                iterations: 4,
                yoyo: true,
                ease: 'inOutCubic',
              },
              0
            );
        },
      },
    };
  },
});
