import { fromTo, html, tempoElement, timeline } from 'taktful';
import { defineGraphic, gdd } from 'taktful/schema';

// A table whose rows move to their new places when the order changes.
const descriptor = defineGraphic({
  id: 'standings',
  name: 'Standings',
  supportsNonRealTime: true,
  schema: gdd.object({
    teams: gdd.list(gdd.singleLine({ label: 'Team' }), {
      label: 'Teams',
      default: ['Red', 'Blue', 'Green'],
    }),
  }),
});

export default tempoElement(descriptor, {
  styles: 'ol { opacity: 0; }',
  url: import.meta.url,
  setup(graphic) {
    const box = html`<ol></ol>`;
    graphic.stage.append(box);
    return {
      render(data) {
        box.replaceChildren(
          ...data.teams.map((team) => html`<li data-key=${team}>${team}</li>`)
        );
      },
      take: () => timeline().to(box, { opacity: 1, duration: 300 }),
      takeout: () => timeline().to(box, { opacity: 0, duration: 300 }),
      update: () => {
        // Data, not elements: each row's box by its key, before the render.
        const rows = [...box.children] as HTMLElement[];
        const before = new Map(
          rows.map((el) => [el.dataset.key, el.getBoundingClientRect()])
        );
        return {
          in: () => {
            const moves = timeline();
            for (const [key, b] of before) {
              // Found in the page at in()'s call, after the render.
              const el = box.querySelector<HTMLElement>(`[data-key="${key}"]`);
              if (!el) continue;
              const dy = b.top - el.getBoundingClientRect().top;
              moves.add(fromTo(el, { y: dy }, { y: 0, duration: 300 }), 0);
            }
            return moves;
          },
        };
      },
    };
  },
});
