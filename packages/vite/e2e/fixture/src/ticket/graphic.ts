import { tempoElement } from '@taktful/tempo-adapter';
import { UnsupportedError } from '@taktful/core';
import { timeline } from '@taktful/tempo';
import descriptor from './manifest.ts';

/** A value whose JSON form is what its toJSON() gives. */
class Stamp {
  readonly seen = 'not in the JSON form';
  toJSON() {
    return { stamp: 1 };
  }
}

/**
 * The result each refused text answers with: an Error, a class with
 * toJSON(), a Date (issue 1, item 82).
 */
const results: Record<string, () => unknown> = {
  'Refused error': () => ({ e: new Error('same') }),
  'Refused stamp': () => ({ v: new Stamp() }),
  'Refused date': () => ({ at: new Date('2026-01-01T00:00:00Z') }),
};

/**
 * The starter's text box as it was on core and the tempo adapter
 * (`a45a0c7c`), smaller: a box that fades in and out, linear, so a frame's
 * opacity follows from its time. The fixture's vite config aliases the
 * adapter and tempo, which this package does not depend on, so the
 * plugin's own test projects do not see them. It refuses to take the
 * text `Refused`, and the texts in `results` with that result (issue 1,
 * item 82).
 */
export default tempoElement(descriptor, {
  styles: `.box { position: absolute; top: 96px; left: 96px; opacity: 0; }`,
  url: import.meta.url,
  setup(graphic) {
    const box = document.createElement('div');
    box.className = 'box';
    graphic.stage.append(box);
    return {
      render(data) {
        box.textContent = data.text;
      },
      take: (_step, data) => {
        if (data.text === 'Refused') {
          throw new UnsupportedError('No take for Refused');
        }
        const result = results[data.text];
        if (result) {
          throw new UnsupportedError(`No take for ${data.text}`, 400, result());
        }
        return timeline().to(box, {
          opacity: 1,
          duration: 500,
          ease: 'linear',
        });
      },
      takeout: () =>
        timeline().to(box, { opacity: 0, duration: 400, ease: 'linear' }),
    };
  },
});
