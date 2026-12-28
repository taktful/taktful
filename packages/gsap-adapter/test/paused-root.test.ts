import type { OgrafGraphic } from '@taktful/core';
import { gsap } from 'gsap';
import { afterEach, describe, expect, test } from 'vitest';
import type { GsapHooks } from '../src/gsap.ts';
import { element } from './failed-load.ts';

/**
 * taktful#148 item 379. While the page has GSAP's root paused, GSAP holds a
 * `gsap.set()` in the graphic's own reset() back until the root resumes, live
 * and in export. The GSAP page says so, and what writes at once: export's
 * rest(), but not live's.
 */

const root = gsap.globalTimeline;
let later = 0;
/** GSAP draws its root, a second on. */
const draw = () => gsap.updateRoot(gsap.ticker.time + ++later);

afterEach(() => {
  root.resume();
  document.body.replaceChildren();
});

const own = (vars: gsap.TweenVars) => (box: HTMLElement) => ({
  reset: () => void gsap.set(box, vars),
});
const rest = (vars: gsap.TweenVars) => (box: HTMLElement) => ({
  rest: () => [[box, vars]] as [HTMLElement, gsap.TweenVars][],
});
const atOnce = { opacity: 0.2, immediateRender: true };

interface Case {
  hooks: (box: HTMLElement) => GsapHooks<any, any>;
  /** The render types in which the value waits for the root. */
  held: string[];
}
const cases: Record<string, Case> = {
  'gsap.set() in its own reset()': {
    hooks: own({ opacity: 0.2 }),
    held: ['realtime', 'non-realtime'],
  },
  'the same with immediateRender: true': { hooks: own(atOnce), held: [] },
  'its own reset() writing the style': {
    hooks: (box) => ({ reset: () => void (box.style.opacity = '0.2') }),
    held: [],
  },
  'rest()': { hooks: rest({ opacity: 0.2 }), held: ['realtime'] },
  'rest() with immediateRender: true': { hooks: rest(atOnce), held: [] },
};

describe.each(['realtime', 'non-realtime'] as const)('%s', (renderType) => {
  /** Resets the graphic again, off air: an update, or a seek before a play. */
  const again = async (graphic: OgrafGraphic<any>) => {
    if (renderType === 'realtime') {
      return graphic.updateAction({ data: { text: 'B' } });
    }
    await graphic.setActionsSchedule!({
      schedule: [
        { timestamp: 1000, action: { type: 'playAction', params: {} } },
      ],
    });
    return graphic.goToTime!({ timestamp: 500 });
  };

  test.each(Object.entries(cases))(
    "%s, with GSAP's root paused",
    async (_name, { hooks, held }) => {
      const box = document.body.appendChild(document.createElement('div'));
      const graphic = element(() => ({
        takeout: () => gsap.timeline(),
        ...hooks(box),
      }));
      const drawn = held.includes(renderType) ? '0.9' : '0.2';
      root.pause();
      box.style.opacity = '0.9';
      expect(
        await graphic.load({ renderType, renderCharacteristics: {} })
      ).toEqual({ statusCode: 200 });
      expect(box.style.opacity).toBe(drawn);
      box.style.opacity = '0.9';
      expect(await again(graphic)).toMatchObject({ statusCode: 200 });
      expect(box.style.opacity).toBe(drawn);
      draw();
      expect(box.style.opacity).toBe(drawn);
      root.resume();
      draw();
      expect(box.style.opacity).toBe('0.2');
      await graphic.dispose({});
    }
  );
});
