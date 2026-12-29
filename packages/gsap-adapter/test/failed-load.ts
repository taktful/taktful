import { gsap } from 'gsap';
import { defineGraphic, gdd } from '@taktful/schema';
import type { OgrafGraphic } from '@taktful/core';
import { expect, vi } from 'vitest';
import {
  gsapElement,
  type GsapHooks,
  type GsapRestState,
} from '../src/gsap.ts';

/** For the nrt-failed-load-* and nrt-failed-hooks-* tests. */

/** Throws `message` when it is put back from 10 to 1, while it is `armed`. */
export const scored = (message: string) => {
  let score = 1;
  const it = {
    armed: true,
    writes: 0,
    get score() {
      return score;
    },
    set score(value: number) {
      it.writes++;
      if (it.armed && score === 10 && value === 1) throw new Error(message);
      score = value;
    },
  };
  return it;
};

/**
 * For export's guards on their own: takes the repair of a revert() that throws
 * (item 381) off this file's GSAP, so that a setter that throws in one leaves
 * the reverting flag set. The repair is in live-page-state.test.ts.
 */
export const withoutRepair = () => {
  const { prototype } = gsap.core.Animation;
  const { [Symbol.for('@taktful/gsap-adapter:revert')]: original } =
    prototype.revert as unknown as Record<symbol, typeof prototype.revert>;
  expect(original).toBeTypeOf('function');
  prototype.revert = original!;
};

let count = 0;
/** An element of a graphic with these hooks, in the document; `some` of its descriptor. */
export function element(
  setup: () => GsapHooks<any, any>,
  some: Partial<Parameters<typeof defineGraphic>[0]> = {}
) {
  const Element = gsapElement(
    defineGraphic({
      id: 'failed-load',
      name: 'Failed load',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
      stepCount: 1,
      supportsNonRealTime: true,
      ...some,
    }),
    { url: 'https://x/failed-load.mjs', setup: setup as never }
  );
  const tag = `failed-load-${++count}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const made = document.createElement(tag) as OgrafGraphic<any>;
  document.body.append(made);
  return made;
}

/** What load() of a graphic in export answers. */
export const load = (rest: () => GsapRestState) =>
  loadExport(
    element(() => ({ render() {}, rest, takeout: () => gsap.timeline() }))
  );
export const loadExport = (graphic: OgrafGraphic<any>) =>
  graphic.load({ renderType: 'non-realtime', renderCharacteristics: {} });

/**
 * Two paused timelines whose setters throw as a rest state moves them, each
 * after a tween whose first draw GSAP can put off: one of a value, and one
 * that moves a timeline whose setter throws too.
 */
export const failing = () => {
  const lazy = { score: 10, duration: 0.2, ease: 'none' };
  const from = { score: 10, duration: 0.2, lazy: false };
  const paused = { paused: true };
  const [first, second] = [scored('first'), scored('second')];
  const [alone, moved] = [scored('alone'), scored('moved')];
  const timelines = [
    gsap.timeline(paused).to(alone, lazy).from(first, from, 0),
    gsap
      .timeline(paused)
      .to(gsap.timeline(paused).from(moved, from), {
        progress: 1,
        duration: 0.2,
        ease: 'none',
      })
      .from(second, from, 0),
  ] as const;
  return { timelines, targets: [first, second, alone, moved] };
};

/** Checks that the host's animations, and another graphic, work. */
export async function works(
  targets: { armed: boolean }[],
  frames: () => unknown[]
) {
  for (const target of targets) target.armed = false;
  const make = () => {
    const element = document.createElement('div');
    document.body.append(element);
    element.style.opacity = '0.5';
    element.setAttribute('width', '4');
    return element;
  };
  const [host, box] = [make(), make()];
  const called = vi.fn();
  gsap.set(host, { opacity: 0.3, attr: { width: 3 }, onComplete: called });
  gsap.delayedCall(0.01, called);
  const tweened = make();
  gsap.to(tweened, { attr: { width: 9 }, duration: 0.01 });
  expect(frames()).toEqual([]);
  expect(tweened.getAttribute('width')).toBe('9');
  expect(host.style.opacity).toBe('0.3');
  expect(host.getAttribute('width')).toBe('3');
  expect(called).toHaveBeenCalledTimes(2);
  const answer = await load(() => [
    [box, { opacity: 0.2, attr: { width: 2 } }],
  ]);
  expect(answer?.statusCode ?? 200).toBe(200);
  expect(box.style.opacity).toBe('0.2');
  expect(box.getAttribute('width')).toBe('2');
  // And its frames: one drawn on a page GSAP is broken on is 1 here.
  const shown = make();
  const graphic = element(() => ({
    render() {},
    rest: () => [[shown, { opacity: 0.2 }]],
    take: () =>
      gsap.timeline().to(shown, { opacity: 1, duration: 1, ease: 'none' }),
    takeout: () => gsap.timeline(),
  }));
  expect((await loadExport(graphic))?.statusCode ?? 200).toBe(200);
  await graphic.setActionsSchedule!({
    schedule: [{ timestamp: 0, action: { type: 'playAction', params: {} } }],
  });
  const seek = await graphic.goToTime!({ timestamp: 500 });
  expect(seek?.statusCode ?? 200).toBe(200);
  expect(shown.style.opacity).toBe('0.6');
}
