import { gsap } from 'gsap';
import { defineGraphic, gdd } from '@taktful/schema';
import type { OgrafGraphic, ScheduledAction } from '@taktful/core';
import { afterEach, describe, expect, test } from 'vitest';
import { gsapElement, type GsapHooks } from '../src/gsap.ts';

/**
 * `repeatRefresh` in an export. Live, GSAP reads the values again each time
 * a round begins. Export draws a frame with one seek, so the rounds passed
 * over aren't read.
 */

afterEach(() => document.body.replaceChildren());

const ok = { statusCode: 200 };
const play = {
  timestamp: 1000,
  action: { type: 'playAction', params: {} },
} as ScheduledAction;

type Target = { v: number };
type Make = (target: Target) => gsap.core.Timeline;

let count = 0;
/**
 * A graphic in export whose take is made by `make`, once or in each call of
 * the hook. Gives a seek that answers the value drawn.
 */
async function exported(make: Make, kept = false) {
  const target: Target = { v: 0 };
  let made: gsap.core.Timeline | undefined;
  const hooks: Partial<GsapHooks<any, any>> = {
    rest: () => [[target, { v: 0 }]],
    take: () => (kept ? (made ??= make(target)) : make(target)),
  };
  const Element = gsapElement(
    defineGraphic({
      id: 'repeat-refresh',
      name: 'Repeat refresh',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
      stepCount: 1,
      supportsNonRealTime: true,
    }),
    {
      url: 'https://x/repeat-refresh.mjs',
      setup: () =>
        ({ render() {}, takeout: () => gsap.timeline(), ...hooks }) as any,
    }
  );
  const tag = `repeat-refresh-${++count}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<any>;
  document.body.append(element);
  expect(
    await element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    })
  ).toEqual(ok);
  await element.setActionsSchedule!({ schedule: [play] });
  return async (timestamp: number) => {
    expect(await element.goToTime!({ timestamp })).toEqual(ok);
    return target.v;
  };
}

/** What `make` draws at each of `times`, in seconds, moved there forward. */
function forward(make: Make, times: number[]) {
  const target: Target = { v: 0 };
  const timeline = make(target).pause();
  const drawn: number[] = [];
  for (let ms = 0; ms <= 400; ms += 10) {
    timeline.totalTime(ms / 1000);
    if (times.includes(ms)) drawn.push(target.v);
  }
  timeline.kill();
  return drawn;
}

const once = { duration: 0.1, ease: 'none' };
const refresh = { repeat: 3, repeatRefresh: true };
const relative: Make = (target) =>
  gsap.timeline().to(target, { v: '+=5', ...once, ...refresh });
const onTimeline: Make = (target) =>
  gsap.timeline(refresh).to(target, { v: '+=5', ...once });
const fixed: Make = (target) =>
  gsap.timeline().to(target, { v: 5, ...once, ...refresh });
const fixedBoth: Make = (target) =>
  gsap.timeline().fromTo(target, { v: 0 }, { v: 5, ...once, ...refresh });

/** What an export of `make` draws at 1350, 1100, 1350 and 1100. */
async function backAndForth(make: Make, kept: boolean) {
  const seek = await exported(make, kept);
  const drawn: number[] = [];
  for (const timestamp of [1350, 1100, 1350, 1100]) {
    drawn.push(await seek(timestamp));
  }
  return drawn;
}

describe('repeatRefresh', () => {
  test.each([
    ['a relative value', relative, [5, 17.5]],
    ['a relative value, on the timeline', onTimeline, [5, 17.5]],
    ['a fixed value in a to()', fixed, [5, 5]],
    ['fixed values in a fromTo()', fixedBoth, [5, 2.5]],
  ])('GSAP alone, played forward: %s', (_name, make, values) => {
    expect(forward(make, [100, 350])).toEqual(values);
  });

  // Known limitations (gsap.html#nrt), not what is wanted: live draws the
  // values above. Item 420 has a fix that steps through the rounds; it
  // changes these values.
  test.each([
    ['a relative value, kept', relative, true, [7.5, 10, 12.5, 15]],
    ['a relative value, made anew', relative, false, [2.5, 5, 7.5, 5]],
    ['on the timeline, kept', onTimeline, true, [2.5, 5, 2.5, 5]],
    ['on the timeline, made anew', onTimeline, false, [7.5, 5, 7.5, 5]],
    ['a fixed value in a to(), made anew', fixed, false, [2.5, 5, 5, 5]],
  ])(
    'known limitation, other frames than live: %s',
    async (_name, make, kept, values) => {
      expect(await backAndForth(make, kept)).toEqual(values);
    }
  );

  test.each([
    ['kept', true],
    ['made anew in the hook', false],
  ])(
    'fixed values in a fromTo(), as the docs recommend: the same frames as live, %s',
    async (_name, kept) => {
      expect(await backAndForth(fixedBoth, kept)).toEqual([2.5, 5, 2.5, 5]);
    }
  );
});

describe('the rounds written out as tweens, as the docs recommend', () => {
  const written: Make = (target) => {
    const timeline = gsap.timeline();
    for (let round = 0; round < 4; round++) {
      timeline.to(target, { v: '+=5', ...once });
    }
    return timeline;
  };
  const times = [1100, 1350];
  const live = [5, 17.5];

  test('GSAP alone, played forward', () => {
    expect(forward(written, [100, 350])).toEqual(live);
  });

  describe.each([
    ['made anew in the hook', false],
    ['kept', true],
  ])('%s', (_kept, kept) => {
    test.each([
      ['1350 first', [1350, 1100, 1350, 1100]],
      ['1100 first', [1100, 1350, 1100, 1350]],
      ['1350 alone', [1350]],
      ['1100 alone', [1100]],
      ['past the end first', [2000, 1350, 1100]],
      ['from before the play', [500, 1350, 500, 1100]],
      [
        'forward in 10 ms steps, and back',
        [...Array(51).keys()].map((i) => 1000 + i * 10).concat(1350, 1100),
      ],
    ])('the same frames as live: %s', async (_name, seeks) => {
      const seek = await exported(written, kept);
      for (const timestamp of seeks) {
        const drawn = await seek(timestamp);
        const at = times.indexOf(timestamp);
        if (at >= 0) expect(drawn, `${timestamp}`).toBeCloseTo(live[at]!, 6);
      }
    });
  });
});
