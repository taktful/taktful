import { collectRefs, html } from '@taktful/core';
import { defineGraphic, gdd } from '@taktful/schema';
import { drawnElement, type Drawn } from './drawn.ts';

const descriptor = defineGraphic({
  id: 'bar',
  name: 'Bar',
  supportsNonRealTime: true,
  schema: gdd.object({
    label: gdd.singleLine({ label: 'Label', default: 'Live' }),
  }),
});

export default drawnElement(descriptor, {
  url: import.meta.url,
  setup(graphic) {
    const { bar } = collectRefs(html`<div data-ref="bar" class="bar"></div>`, {
      bar: HTMLDivElement,
    });
    graphic.stage.append(bar);
    const grow = (from: number, to: number, duration: number): Drawn => ({
      duration,
      draw: (p) => {
        bar.style.scale = `${from + (to - from) * p} 1`;
      },
    });
    return {
      render(data) {
        bar.textContent = data.label;
      },
      reset() {
        bar.style.scale = '0 1';
      },
      take: () => grow(0, 1, 500),
      takeout: () => grow(1, 0, 300),
    };
  },
});
