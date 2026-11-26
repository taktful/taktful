import { defineGraphic, gdd } from '@taktful/schema';
import { describe, expect, test } from 'vitest';
import type { Graphic, GraphicHooks } from '../src/controller.ts';
import { createGraphic } from '../src/create.ts';
import { planSchedule, type ScheduleState, type Segment } from '../src/plan.ts';
import { UnsupportedError, type ScheduledAction } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

// The `stepCount(data)` hook: a `stepCount: -1` graphic's end, from its data.

const schema = gdd.object({
  rows: gdd.integer({ default: 3, minimum: 0 }),
});

const ended: AnimationHandle = {
  finished: Promise.resolve(),
  finish() {},
};

type Descriptor = ReturnType<typeof descriptorOf>;
const descriptorOf = (stepCount: number, supportsNonRealTime = false) =>
  defineGraphic({
    id: 'rows',
    name: 'Rows',
    schema,
    stepCount,
    supportsNonRealTime,
  });

function makeGraphic(
  options: {
    stepCount?: number;
    nonRealTime?: boolean;
    /** The hook; the default counts the rows. */
    count?: GraphicHooks<Descriptor, AnimationHandle>['stepCount'] | null;
  } = {}
) {
  const descriptor = descriptorOf(options.stepCount ?? -1, options.nonRealTime);
  const log: string[] = [];
  /** What the hook saw: data, onAir, currentStep. */
  const asked: [number, boolean, number | undefined][] = [];
  const states: ScheduleState<{ rows: number }>[] = [];
  let graphic!: Graphic<Descriptor>;
  const count =
    options.count === undefined
      ? (data: { rows: number }) => data.rows
      : options.count;
  const host = document.createElement('div');
  document.body.append(host);
  const controller = createGraphic(host, descriptor, {
    url: 'https://renderer.example/graphics/rows.mjs',
    setup(g) {
      graphic = g;
      const hooks: GraphicHooks<Descriptor, AnimationHandle> = {
        take: (step) => (log.push(`take ${step}`), ended),
        step: (to, from) => (log.push(`step ${to} from ${from}`), ended),
        takeout: () => (log.push('takeout'), ended),
        seek(ms) {
          states.push(g.stateAt(ms, { take: 100, step: 100, takeout: 100 }));
        },
      };
      if (count) {
        hooks.stepCount = function (data) {
          asked.push([data.rows, g.onAir, g.currentStep]);
          return count.call(this, data);
        };
      }
      return hooks;
    },
  });
  return { controller, log, asked, states, graphic: () => graphic };
}

const load = { renderType: 'realtime', renderCharacteristics: {} } as const;
const skip = { skipAnimation: true };

describe('stepCount(data), real time', () => {
  test('a play past the last step takes the graphic out', async () => {
    const { controller, log, graphic } = makeGraphic();
    await controller.load(load);
    expect(await controller.playAction(skip)).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
    expect(await controller.playAction(skip)).toMatchObject({
      currentStep: 1,
    });
    expect(await controller.playAction(skip)).toMatchObject({
      currentStep: 2,
    });
    const end = await controller.playAction(skip);
    expect(end).toEqual({ statusCode: 200, currentStep: undefined });
    expect(Object.keys(end)).toEqual(['statusCode', 'currentStep']);
    expect(graphic().onAir).toBe(false);
    expect(log).toEqual([
      'take 0',
      'step 1 from 0',
      'step 2 from 1',
      'takeout',
    ]);
    // From the end, the next play starts over.
    expect(await controller.playAction(skip)).toMatchObject({
      currentStep: 0,
    });
    expect(log.at(-1)).toBe('take 0');
  });

  test('goto past the end: out on air, nothing off air', async () => {
    const { controller, log, graphic } = makeGraphic();
    await controller.load(load);
    expect(await controller.playAction({ ...skip, goto: 3 })).toEqual({
      statusCode: 200,
      currentStep: undefined,
    });
    expect(log).toEqual([]);
    expect(await controller.playAction({ ...skip, goto: 2 })).toMatchObject({
      currentStep: 2,
    });
    expect(await controller.playAction({ ...skip, goto: 7 })).toMatchObject({
      currentStep: undefined,
    });
    expect(log).toEqual(['take 2', 'takeout']);
    expect(graphic().onAir).toBe(false);
  });

  test('a skip lands on the last step or goes past it', async () => {
    const { controller, log } = makeGraphic();
    await controller.load(load);
    await controller.playAction(skip);
    expect(await controller.playAction({ ...skip, delta: 2 })).toMatchObject({
      currentStep: 2,
    });
    await controller.playAction({ ...skip, delta: -1 });
    expect(await controller.playAction({ ...skip, delta: 2 })).toMatchObject({
      currentStep: undefined,
    });
    expect(log).toEqual([
      'take 0',
      'step 2 from 0',
      'step 1 from 2',
      'takeout',
    ]);
  });

  test('asked at each play, with the data and state then', async () => {
    const { controller, asked, log } = makeGraphic();
    await controller.load({ ...load, data: { rows: 2 } });
    await controller.playAction(skip);
    await controller.updateAction({ ...skip, data: { rows: 1 } });
    // Step 0 of 1 is the last: the next play is the end.
    expect(await controller.playAction(skip)).toMatchObject({
      currentStep: undefined,
    });
    // Not asked by an update or a stop.
    await controller.stopAction(skip);
    expect(asked).toEqual([
      [2, false, undefined],
      [1, true, 0],
    ]);
    // The update retakes (no update hook), keeping step 0.
    expect(log).toEqual(['take 0', 'takeout', 'take 0', 'takeout']);
  });

  test('0 steps: a play does not take the graphic on air', async () => {
    const { controller, log } = makeGraphic();
    await controller.load({ ...load, data: { rows: 0 } });
    expect(await controller.playAction(skip)).toEqual({
      statusCode: 200,
      currentStep: undefined,
    });
    expect(log).toEqual([]);
  });

  test('Infinity, or no hook: no end', async () => {
    for (const count of [() => Infinity, null]) {
      const { controller, log } = makeGraphic({ count });
      await controller.load(load);
      await controller.playAction(skip);
      expect(
        await controller.playAction({ ...skip, goto: 1000 })
      ).toMatchObject({ currentStep: 1000 });
      expect(log).toEqual(['take 0', 'step 1000 from 0']);
    }
  });

  test('a fixed stepCount does not ask the hook', async () => {
    const { controller, asked, log } = makeGraphic({ stepCount: 2 });
    await controller.load({ ...load, data: { rows: 5 } });
    for (let i = 0; i < 3; i++) await controller.playAction(skip);
    expect(asked).toEqual([]);
    expect(log).toEqual(['take 0', 'step 1 from 0', 'takeout']);
  });

  test('a refusal is 400 and changes nothing', async () => {
    let refuse = false;
    const { controller, log, graphic } = makeGraphic({
      count: (data) => {
        if (refuse) throw new UnsupportedError('Not now', 403);
        return data.rows;
      },
    });
    await controller.load(load);
    await controller.playAction(skip);
    refuse = true;
    expect(await controller.playAction(skip)).toEqual({
      statusCode: 403,
      statusMessage: 'Not now',
      currentStep: 0,
    });
    expect(graphic().onAir).toBe(true);
    expect(log).toEqual(['take 0']);
  });

  test('a count that is not a whole number of 0 or more fails (500)', async () => {
    for (const bad of [1.5, -1, NaN, '3']) {
      const { controller, log, graphic } = makeGraphic({
        count: () => bad as number,
      });
      await controller.load(load);
      await controller.playAction(skip);
      const result = await controller.playAction(skip);
      expect(result).toMatchObject({
        statusCode: 500,
        statusMessage: expect.stringContaining(
          `stepCount() of "rows" returned ${String(bad)}`
        ),
        currentStep: undefined,
      });
      // As every failure: off air.
      expect(graphic().onAir).toBe(false);
      expect(log).toEqual([]);
    }
  });

  test('a count that is a Promise fails clearly', async () => {
    const { controller } = makeGraphic({
      count: (async () => 3) as unknown as () => number,
    });
    await controller.load(load);
    expect(await controller.playAction(skip)).toMatchObject({
      statusCode: 500,
      statusMessage: expect.stringContaining('stepCount() of "rows"'),
    });
  });
});

describe('stepCount(data), non-real time', () => {
  const play = (timestamp: number, params: object = {}) =>
    ({
      timestamp,
      action: { type: 'playAction', params },
    }) as ScheduledAction;
  const update = (timestamp: number, data: object) =>
    ({
      timestamp,
      action: { type: 'updateAction', params: { data } },
    }) as ScheduledAction;

  async function scheduled(
    schedule: ScheduledAction[],
    count?: (data: { rows: number }) => number
  ) {
    const g = makeGraphic({ nonRealTime: true, count });
    await g.controller.load({ ...load, renderType: 'non-realtime' });
    await g.controller.setActionsSchedule({ schedule });
    const at = async (timestamp: number) => {
      await g.controller.goToTime({ timestamp });
      return g.states.at(-1)!;
    };
    return { ...g, at };
  }

  test('plays, goto and a skip past the end, as in real time', async () => {
    const { at, asked } = await scheduled([
      play(0),
      play(1000, { delta: 2 }),
      play(2000),
      play(3000, { goto: 1 }),
      play(4000, { goto: 9 }),
      play(5000, { goto: 5 }),
    ]);
    expect(await at(500)).toMatchObject({ onAir: true, step: 0 });
    expect(await at(1500)).toMatchObject({ onAir: true, step: 2 });
    expect(await at(2500)).toMatchObject({ onAir: false, step: undefined });
    expect(await at(3500)).toMatchObject({ onAir: true, step: 1 });
    expect(await at(4500)).toMatchObject({ onAir: false });
    // Off air, goto past the end leaves it off.
    expect(await at(5500)).toMatchObject({ onAir: false, phase: 'off' });
    // Asked in the state the plan has at each play.
    expect(asked.slice(0, 6)).toEqual([
      [3, false, undefined],
      [3, true, 0],
      [3, true, 2],
      [3, false, undefined],
      [3, true, 1],
      [3, false, undefined],
    ]);
  });

  test('the count follows the data the schedule has at the play', async () => {
    const { at } = await scheduled([
      play(0),
      update(500, { rows: 1 }),
      play(1000),
    ]);
    expect(await at(1050)).toMatchObject({ phase: 'out', step: 0 });
    expect(await at(1500)).toMatchObject({ onAir: false });
  });

  test('a refused play is left out of the schedule', async () => {
    const { at } = await scheduled([play(0), play(1000)], (data) => {
      throw new UnsupportedError(`No rows: ${data.rows}`);
    });
    expect(await at(1500)).toMatchObject({ onAir: false, phase: 'off' });
  });

  test('Infinity: no end', async () => {
    const { at } = await scheduled(
      [play(0), play(1000, { goto: 50 })],
      () => Infinity
    );
    expect(await at(1500)).toMatchObject({ onAir: true, step: 50 });
  });
});

describe('planSchedule with stepCountFor', () => {
  const at = (timestamp: number, params: object = {}) =>
    ({ timestamp, action: { type: 'playAction', params } }) as ScheduledAction;
  const lengths = { take: 400, takeout: 300, step: 200 };
  const plan = (
    entries: ScheduledAction[],
    stepCountFor: (
      data: { rows: number },
      state: { onAir: boolean; step: number | undefined }
    ) => number | null,
    supersede = false
  ) =>
    planSchedule({
      entries,
      initial: { rows: 2 },
      stepCount: -1,
      merge: (data, patch) => ({ ...data, ...(patch as object) }),
      hold: () => 1000,
      stepCountFor,
      duration: (segment: Segment<{ rows: number }>) =>
        lengths[segment.kind as keyof typeof lengths],
      supersede,
    });

  test('the end, a refusal, and supersede', () => {
    for (const supersede of [false, true]) {
      const { segments } = plan(
        [at(0), at(1000), at(2000), at(3000, { goto: 1 })],
        (data) => data.rows,
        supersede
      );
      expect(segments.map((s) => [s.kind, s.step, s.start])).toEqual([
        ['take', 0, 0],
        ['step', 1, 1000],
        ['takeout', undefined, 2000],
        ['take', 1, 3000],
      ]);
    }
    const refused = plan([at(0), at(1000)], (_, state) =>
      state.onAir ? null : 2
    );
    expect(refused.segments.map((s) => s.kind)).toEqual(['take']);
  });

  test('a fixed stepCount does not ask it', () => {
    const asked: unknown[] = [];
    planSchedule({
      entries: [at(0), at(1000)],
      initial: { rows: 2 },
      stepCount: 1,
      merge: (data) => data,
      hold: () => 1000,
      stepCountFor: (data) => (asked.push(data), 5),
      duration: () => 100,
    });
    expect(asked).toEqual([]);
  });
});
