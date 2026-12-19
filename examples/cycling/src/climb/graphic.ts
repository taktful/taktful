import {
  collectRefs,
  drawTarget,
  html,
  tempoElement,
  timeline,
  to,
} from 'taktful';
import { loadOutfit } from '../shared/font.ts';
import { mark } from '../shared/mark.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

const gradeColor = (grade: number) =>
  grade < 6 ? 'var(--mint)' : grade < 9 ? 'var(--sun)' : 'var(--coral)';

export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="frame">
        <div class="summary">
          <div class="label">${mark()} Final 10 km</div>
          <div data-ref="finish" class="finish crop"></div>
          <div data-ref="average" class="average"></div>
        </div>
        <div class="profile" data-ref="profile">
          <div class="sections" data-ref="sections"></div>
          <div class="track"><div class="marker" data-ref="marker"></div></div>
        </div>
        <div class="distance">
          <strong data-ref="remaining"></strong>km to go
        </div>
      </div>`,
      {
        root: HTMLDivElement,
        finish: HTMLDivElement,
        average: HTMLDivElement,
        profile: HTMLDivElement,
        sections: HTMLDivElement,
        marker: HTMLDivElement,
        remaining: HTMLElement,
      }
    );
    graphic.stage.append(refs.root);

    // Heights above the baseline at km 0…10. Interpolate on the same
    // slopes we draw, including when an update moves the rider back.
    let heights: number[] = [];
    const rider = {
      remaining: 10,
      [drawTarget]() {
        const km = 10 - rider.remaining;
        const index = Math.min(Math.floor(km), 9);
        const y =
          heights[index]! +
          (km - index) * (heights[index + 1]! - heights[index]!);
        refs.marker.style.left = `${km * 10}%`;
        refs.marker.style.bottom = `${y}px`;
        refs.remaining.textContent = rider.remaining.toFixed(1);
      },
    };

    return {
      build: async () => void (await loadOutfit(graphic.loadBudget)),
      render({ finish, grades }) {
        const sum = grades.reduce((total, grade) => total + grade, 0);
        refs.finish.textContent = finish;
        refs.average.textContent = `${(sum / 10).toFixed(1)}% average`;
        // Reserve 56 px for labels below the marker and 74 px for the ascent.
        heights = [56];
        refs.sections.replaceChildren(
          ...grades.map((grade, i) => {
            const start = heights[i]!;
            const end = start + (74 * grade) / Math.max(1, sum);
            heights.push(end);
            return html`<div
              style=${{
                background: gradeColor(grade),
                clipPath: `polygon(0 calc(100% - ${start}px), 100% calc(100% - ${end}px), 100% 100%, 0 100%)`,
              }}
            >
              ${grade}%
            </div>`;
          })
        );
        // A different profile can move the marker at the same distance.
        rider[drawTarget]();
      },
      take: (_, data) =>
        timeline()
          .set(rider, { remaining: data.remaining }, 0)
          .set(refs.root, { visibility: 'visible' }, 0)
          .fromTo(
            refs.root,
            { opacity: 0, y: 70 },
            { opacity: 1, y: 0, duration: 500, ease: 'outQuart' },
            0
          )
          .fromTo(
            refs.profile,
            { clipPath: 'inset(0% 100% 0% 0%)' },
            { clipPath: 'inset(0% 0% 0% 0%)', duration: 700, ease: 'outCubic' },
            200
          ),
      takeout: () =>
        to(refs.root, { opacity: 0, y: 45, duration: 350, ease: 'inQuad' }),
      update: (_, next) => ({
        in: () =>
          to(rider, {
            remaining: next.remaining,
            duration: 600,
            ease: 'inOutCubic',
          }),
      }),
    };
  },
});
