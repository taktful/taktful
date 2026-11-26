import { collectRefs, html, tempoSetup, timeline } from 'taktful';
import descriptor from './manifest.ts';

/**
 * The starter's text box setup on its own. `tempoSetup()` types it for the
 * descriptor without making an element, so the same function can go to
 * `tempoElement()`, to a class of your own (graphic.ts), or to a test.
 * The stylesheet is the state off air.
 */
export const setup = tempoSetup(descriptor, (graphic) => {
  const { box, text } = collectRefs(
    html`<div data-ref="box" class="box"><span data-ref="text"></span></div>`,
    { box: HTMLDivElement, text: HTMLSpanElement }
  );
  graphic.stage.append(box);

  return {
    render(data) {
      text.textContent = data.text;
      box.style.setProperty('--accent', data.color);
    },
    take: () =>
      timeline().to(box, { opacity: 1, x: 0, duration: 500, ease: 'outQuart' }),
    takeout: () =>
      timeline().to(box, { opacity: 0, x: 40, duration: 400, ease: 'inQuart' }),
  };
});
