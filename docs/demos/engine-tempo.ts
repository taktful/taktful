// The text box as tempo timelines. The stylesheet is the rest state: off
// air, where the take starts from.
import { collectRefs, html, tempoElement, timeline } from 'taktful';
import descriptor from '../snippets/engines/manifest.ts';
import look from '../snippets/engines/style.css?inline';

const styles = `${look}
.box { opacity: 0; translate: -40px 0; }`;

export default tempoElement(descriptor, {
  styles,
  url: import.meta.url,
  setup(graphic) {
    const { box } = collectRefs(html`<div data-ref="box" class="box"></div>`, {
      box: HTMLDivElement,
    });
    graphic.stage.append(box);
    return {
      render(data) {
        box.textContent = data.text;
      },
      take: () =>
        timeline().to(box, {
          opacity: 1,
          x: 0,
          duration: 500,
          ease: 'outQuart',
        }),
      takeout: () =>
        timeline().to(box, {
          opacity: 0,
          x: 40,
          duration: 400,
          ease: 'inQuart',
        }),
    };
  },
});

export const updates = [{ text: 'Updated' }, { text: 'One text box' }];
