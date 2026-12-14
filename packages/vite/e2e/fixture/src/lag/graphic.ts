import { UnsupportedError } from '@taktful/core';
import { tempoElement } from '@taktful/tempo-adapter';
import { timeline } from '@taktful/tempo';
import descriptor from './manifest.ts';

/**
 * The ticket's box, linear, with a prepare() that waits `prepareMs` real ms
 * in real time, as a picture loading slowly would, before it hands its text
 * to render(); with a negative `prepareMs` it never ends. In non-real time
 * it hands it at once: export waits for a
 * prepare whatever it takes, so only live's timing is under test. An update
 * fades the old text out while the prepare runs, and the new one in.
 */
export default tempoElement(descriptor, {
  styles: `.box { position: absolute; top: 96px; left: 96px; opacity: 0; }`,
  url: import.meta.url,
  setup(graphic) {
    const live = graphic.renderType === 'realtime';
    const box = document.createElement('div');
    box.className = 'box';
    graphic.stage.append(box);
    return {
      prepare: async (data) => {
        const clock = (
          graphic.renderCharacteristics as { v_clock?: { now(): number } }
        ).v_clock;
        const start = clock?.now();
        if (live && data.prepareMs < 0) await new Promise(() => {});
        if (live && data.prepareMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, data.prepareMs));
        }
        // A refusal that tells the conformance test whether the clock
        // moved during prepare(). Export prepares before it draws.
        if (data.text === 'Refused') {
          const elapsed =
            clock && start !== undefined ? clock.now() - start : 0;
          throw new UnsupportedError(
            `Refused after ${elapsed} ms on the clock`
          );
        }
        return data.text;
      },
      // Refuse in place, before a takeout would leave the graphic off air.
      update: (_prev, next) => (next.text === 'Refused' ? {} : undefined),
      render(data, text) {
        box.textContent = text ?? data.text;
      },
      take: () =>
        timeline().to(box, { opacity: 1, duration: 500, ease: 'linear' }),
      takeout: () =>
        timeline().to(box, { opacity: 0, duration: 400, ease: 'linear' }),
    };
  },
});
