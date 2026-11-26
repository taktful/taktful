import { within } from '@taktful/html';
import { collectRefs, html, tempoElement, timeline } from 'taktful';
import descriptor from './manifest.ts';

export default tempoElement(descriptor, {
  // Off air: the panel is hidden, and the take starts from there.
  styles: '.panel { opacity: 0; }',
  url: import.meta.url,
  setup(graphic) {
    const { panel, title, list } = collectRefs(
      html`<section data-ref="panel" class="panel">
        <h2 data-ref="title"></h2>
        <ul data-ref="list"></ul>
      </section>`,
      { panel: HTMLElement, title: HTMLHeadingElement, list: HTMLUListElement }
    );
    graphic.stage.append(panel);
    // The rows change with the data: find them when an animation is built.
    const $ = within(list);

    return {
      render(data) {
        title.textContent = data.title;
        // Each item is text, never markup.
        list.replaceChildren(
          ...data.items.map((item) => html`<li>${item}</li>`)
        );
      },
      take: () =>
        timeline().to(panel, { opacity: 1, duration: 300 }).from($.all('li'), {
          opacity: 0,
          x: -24,
          duration: 300,
          stagger: 50,
        }),
      takeout: () => timeline().to(panel, { opacity: 0, duration: 300 }),
    };
  },
});
