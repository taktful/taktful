import { collectRefs, html, tempoElement, timeline } from 'taktful';
import styles from './style.css?inline';
import descriptor from './manifest.ts';

/**
 * The smallest graphic: one setup that builds the DOM and returns the hooks.
 * `render` puts the data in, `take` and `takeout` are tempo timelines, and
 * the stylesheet is the state off air. Updates, steps, the action queue,
 * skipAnimation and non-real-time rendering come from the library.
 */
export default tempoElement(descriptor, {
  styles,
  url: import.meta.url,
  setup(graphic) {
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
      // From where the box is: off air, where the stylesheet puts it.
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
