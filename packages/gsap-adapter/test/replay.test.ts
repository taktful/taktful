import { defineGraphic, gdd } from '@taktful/schema';
import { gsap } from 'gsap';
import { afterEach, expect, test, vi } from 'vitest';
import type {
  OgrafElementConstructor,
  OgrafGraphic,
  ScheduledAction,
  PlanningPass,
} from '@taktful/core';
// Core's internals, patched from outside the package (the test counts
// assert the patch took).
import { Schedule } from '../../core/src/schedule.ts';
import { gsapElement } from '../src/gsap.ts';

/** Replay measures its plan once per schedule, not once per seek. */

const play = (timestamp: number): ScheduledAction => ({
  timestamp,
  action: { type: 'playAction', params: {} },
});
const stop = (timestamp: number): ScheduledAction => ({
  timestamp,
  action: { type: 'stopAction', params: {} },
});
const update = (timestamp: number, text: string): ScheduledAction => ({
  timestamp,
  action: { type: 'updateAction', params: { data: { text } } },
});

const schema = gdd.object({ text: gdd.singleLine({ default: 'A' }) });
const nonRealTime = {
  renderType: 'non-realtime',
  renderCharacteristics: {},
} as const;

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

let count = 0;
function create<D extends Parameters<typeof gsapElement>[0]>(
  Element: OgrafElementConstructor<D>
): OgrafGraphic<D> {
  const tag = `replay-${++count}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<D>;
  document.body.append(element);
  return element;
}

/**
 * Counts the planning passes the schedule runs. The wrapper is one per
 * pass, so the schedule's cache sees the same pass each seek.
 */
function countPasses() {
  const counter = { passes: 0 };
  const original = Schedule.prototype.measuredPlan;
  const wrapped = new WeakMap<object, PlanningPass<unknown>>();
  vi.spyOn(Schedule.prototype, 'measuredPlan').mockImplementation(function (
    this: Schedule<unknown>,
    pass: PlanningPass<unknown>
  ) {
    let counting = wrapped.get(pass);
    if (!counting) {
      counting = (initial, plan) => {
        counter.passes++;
        return pass(initial, plan);
      };
      wrapped.set(pass, counting);
    }
    return original.call(this, counting);
  });
  return counter;
}

function graphic() {
  const descriptor = defineGraphic({
    id: 'replay-count',
    name: 'Replay count',
    schema,
    supportsNonRealTime: true,
  });
  const model = { v: 0, text: '' };
  const prepared: string[] = [];
  const element = create(
    gsapElement(descriptor, {
      url: 'https://x/r.mjs',
      setup: () => ({
        prepare: (data: { text: string }) => {
          prepared.push(data.text);
        },
        render: (data: { text: string }) => {
          model.text = data.text;
        },
        rest: () => [[model, { v: 0 }]],
        take: () =>
          gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' }),
        takeout: () =>
          gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' }),
      }),
    })
  );
  return { element, model, prepared };
}

test('the plan is measured once per schedule set, not on each seek', async () => {
  const counter = countPasses();
  const { element, model, prepared } = graphic();
  await element.load(nonRealTime);
  await element.setActionsSchedule({ schedule: [play(0), stop(1000)] });
  const first = counter.passes;
  expect(first).toBeLessThanOrEqual(1);

  // Forwards, backwards and forwards again: measured once in all.
  for (const ms of [0, 250, 500, 1200, 100, 1600]) {
    await element.goToTime({ timestamp: ms });
  }
  expect(counter.passes).toBe(1);
  expect(model.v).toBeCloseTo(0, 3);
  await element.goToTime({ timestamp: 250 });
  expect(model.v).toBeCloseTo(0.5, 3);
  expect(counter.passes).toBe(1);

  // A new schedule: measured once more (in its redraw), then no more.
  await element.setActionsSchedule({
    schedule: [play(0), update(600, 'B'), stop(1000)],
  });
  expect(counter.passes).toBe(2);
  // (Without an update() hook the update retakes: takeout from 600 ms, B
  // rendered and taken in from 1000 ms.)
  for (const ms of [700, 300, 800, 1200]) {
    await element.goToTime({ timestamp: ms });
  }
  expect(counter.passes).toBe(2);
  expect(model.text).toBe('B');
  expect(model.v).toBeCloseTo(0.4, 3);
  expect(prepared.filter((text) => text === 'B')).toHaveLength(1);

  // One that keeps what prepare() made for B (c77e150) but changes the
  // entries is a change all the same: measured again, once.
  await element.setActionsSchedule({
    schedule: [play(0), update(400, 'B'), stop(1000)],
  });
  expect(prepared.filter((text) => text === 'B')).toHaveLength(1);
  expect(counter.passes).toBe(3);
  for (const ms of [500, 100, 1000]) {
    await element.goToTime({ timestamp: ms });
  }
  expect(counter.passes).toBe(3);
  expect(model.text).toBe('B');

  // The same entries set again: a new array, so measured again, as before.
  await element.setActionsSchedule({
    schedule: [play(0), update(400, 'B'), stop(1000)],
  });
  await element.goToTime({ timestamp: 300 });
  await element.goToTime({ timestamp: 5000 });
  expect(counter.passes).toBe(4);
  expect(model.v).toBeCloseTo(0, 3);
});
