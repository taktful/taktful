import { collectRefs, fromTo, html, tempoElement, timeline, to } from 'taktful';
import { loadOutfit } from '../shared/font.ts';
import { mark } from '../shared/mark.ts';
import tokens from '../shared/tokens.css?inline';
import descriptor from './manifest.ts';
import styles from './style.css?inline';

const closed = 'inset(0% 0% 100% 0%)';
const open = 'inset(0% 0% 0% 0%)';

export default tempoElement(descriptor, {
  styles: tokens + styles,
  url: import.meta.url,
  setup(graphic) {
    const refs = collectRefs(
      html`<div data-ref="root" class="frame">
        <div class="header">
          <div class="title">${mark()} Breakaway</div>
          <span class="lead" data-ref="lead"></span>
        </div>
        <div class="riders" data-ref="riders"></div>
      </div>`,
      { root: HTMLDivElement, lead: HTMLSpanElement, riders: HTMLDivElement }
    );
    graphic.stage.append(refs.root);
    const expand = () =>
      fromTo(
        refs.riders,
        { clipPath: closed },
        { clipPath: open, duration: 450, ease: 'outQuart' }
      );

    return {
      build: async () => void (await loadOutfit(graphic.loadBudget)),
      render({ lead, riders }) {
        refs.lead.textContent = `${Math.floor(lead / 60)}:${String(lead % 60).padStart(2, '0')}`;
        refs.riders.replaceChildren(
          ...riders.map(
            ({ bib, name, team, jersey }) =>
              html` <div class="rider">
                <svg
                  viewBox="0 0 48 44"
                  width="46"
                  height="42"
                  aria-hidden="true"
                >
                  <path
                    fill=${jersey}
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linejoin="round"
                    d="M17 3q7 9 14 0l10 4 6 12-8 4-3-5v23H12V18l-3 5-8-4L7 7z"
                  />
                  <path
                    fill="currentColor"
                    d="M12 24h24v6H12zM23 7h2v13h-2zM3 15l8 4-2 4-8-4zm42 0-8 4 2 4 8-4z"
                  />
                </svg>
                <span class="bib">${bib}</span>
                <span class="name crop">${name}</span>
                <span class="team crop">${team}</span>
              </div>`
          )
        );
      },
      take(step) {
        const take = timeline()
          .set(refs.root, { visibility: 'visible' }, 0)
          .set(refs.riders, { clipPath: closed }, 0)
          .fromTo(
            refs.root,
            { x: -115, opacity: 0 },
            { x: 0, opacity: 1, duration: 550, ease: 'outQuart' },
            0
          );
        if (step === 1) take.add(expand());
        return take;
      },
      step: (step) =>
        step === 1
          ? expand()
          : to(refs.riders, {
              clipPath: closed,
              duration: 300,
              ease: 'inCubic',
            }),
      takeout: () =>
        to(refs.root, { opacity: 0, x: -80, duration: 350, ease: 'inQuad' }),
      update(prev, next) {
        // A timing feed can change the gap alone. Leave the list in view.
        const sameRiders =
          prev.riders.length === next.riders.length &&
          prev.riders.every((rider, i) => {
            const other = next.riders[i]!;
            return (
              rider.bib === other.bib &&
              rider.name === other.name &&
              rider.team === other.team &&
              rider.jersey === other.jersey
            );
          });
        const changed = sameRiders ? [refs.lead] : [refs.riders, refs.lead];
        return {
          out: () =>
            to(changed, { opacity: 0, y: -8, duration: 160, ease: 'inQuad' }),
          in: () =>
            fromTo(
              changed,
              { opacity: 0, y: 8 },
              { opacity: 1, y: 0, duration: 240, ease: 'outCubic' }
            ),
        };
      },
    };
  },
});
