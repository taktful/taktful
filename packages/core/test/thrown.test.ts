import { defineGraphic, gdd } from '@taktful/schema';
import { describe, expect, test } from 'vitest';
import { UnsupportedError, type ScheduledAction } from '../src/protocol.ts';
import { replay } from '../src/replay.ts';
import {
  Schedule,
  type PlanningPass,
  type ScheduleHost,
} from '../src/schedule.ts';

// A bare instanceof would throw the trap's error instead of passing this on.
const reason = new Proxy(
  {},
  {
    getPrototypeOf() {
      throw new Error('reading the prototype');
    },
  }
);
const fail = (): never => {
  throw reason;
};

const descriptor = defineGraphic({
  id: 'throws',
  name: 'Throws',
  schema: gdd.object({ text: gdd.singleLine() }),
});
type Data = { text: string };
const initial = { text: 'initial' };
const prepared = { value: undefined, images: [] };
function schedule(overrides: Partial<ScheduleHost<Data>> = {}) {
  const schedule = new Schedule<Data>({
    initial: () => initial,
    stepCount: 1,
    hold: () => 100,
    stepCountFor: () => 1,
    merge: (data, patch) => ({
      data: Object.assign({}, data, patch),
      problems: [],
    }),
    updateMode: () => 'in-place',
    prepare: async () => prepared,
    render() {},
    redraw: async () => {},
    checkedPayload: (_, payload) => payload,
    supersedes: () => false,
    asksUpdateFirst: () => false,
    ownsError: () => false,
    prepares: () => true,
    ...overrides,
  });
  schedule.loaded(initial, prepared);
  return schedule;
}
const play: ScheduledAction = {
  timestamp: 10,
  action: { type: 'playAction', params: {} },
};
const update = (timestamp: number, text: string): ScheduledAction => ({
  timestamp,
  action: { type: 'updateAction', params: { data: { text } } },
});

test('setting a schedule preserves a payload check failure', async () => {
  const s = schedule({ checkedPayload: fail });
  await expect(
    s.set([
      {
        timestamp: 0,
        action: {
          type: 'customAction',
          params: { id: 'flash', payload: null },
        },
      },
    ])
  ).rejects.toBe(reason);
});

test('setting a schedule preserves a prepare failure', async () => {
  await expect(
    schedule({ prepare: fail }).set([update(0, 'new')])
  ).rejects.toBe(reason);
});

test('only the last planning pass can drop a prepare refusal after a skip', async () => {
  const drained: boolean[] = [];
  const s = schedule({
    waits: () => true,
    supersedes: () => true,
    prepare: async (data) => {
      if (data.text === 'X') throw new UnsupportedError('no X');
      return prepared;
    },
    checkUpdates: async () => {
      // The long take leaves X waiting at the skip. Once the render of
      // 'long' refuses, the next pass plays the short initial take.
      const measure = () => {
        const planner = s.planning.planner(
          (segment) => (segment.data.text === 'long' ? 500 : 100),
          undefined,
          undefined,
          (data, _, cancelled) => {
            if (data.text === 'X') drained.push(cancelled);
            return cancelled;
          }
        );
        while (planner.step());
      };
      measure();
      s.planning.refuseRender(
        { text: 'long' },
        new UnsupportedError('no long'),
        0
      );
      measure();
    },
  });
  const problems = await s.set([
    update(0, 'long'),
    play,
    update(310, 'X'),
    {
      timestamp: 350,
      action: { type: 'stopAction', params: { skipAnimation: true } },
    },
  ]);
  expect(drained).toEqual([true, false]);
  expect(problems).toEqual([
    'At 310 ms: no X; left out unless merged with a later update',
  ]);
});

test.each(['prepare', 'render'] as const)(
  'checking a frame preserves a %s failure',
  async (hook) => {
    const s = schedule({ [hook]: fail });
    await expect(
      s.planning.check([
        { data: { text: 'new' }, onAir: false, step: undefined },
      ])
    ).rejects.toBe(reason);
  }
);

test('measuring preserves a failure reaching a hold and in the hold itself', async () => {
  const s = schedule({ stepCount: 0, hold: fail });
  await s.set([play]);
  await expect(
    s.measuredPlan((_, plan) => plan(() => 0, undefined, fail))
  ).rejects.toBe(reason);
  await expect(s.measuredPlan((_, plan) => plan(() => 0))).rejects.toBe(reason);
});

// Item 348. An animator that doesn't ask for them gets no calls it didn't
// get before.
test.each([
  [undefined, ['C@10', 'C@20']],
  [true, ['B@1', 'C@2', 'C@10', 'C@20']],
])('measuring reaches the updates off air on request (%s)', async (on, at) => {
  const s = schedule({ stepCount: 0 });
  await s.set([update(1, 'B'), update(2, 'C'), play, update(20, 'D')]);
  const reached: string[] = [];
  await s.measuredPlan((_, plan) =>
    plan(
      () => 0,
      undefined,
      (time, { text }) => reached.push(`${text}@${time}`),
      on
    )
  );
  expect(reached).toEqual(at);
});

// Item 348. Tempo steps the planner itself and renders those updates in its
// own walk.
test('a planner the animator steps gets no reach at an update off air', async () => {
  const s = schedule({ stepCount: 0 });
  await s.set([update(1, 'B'), update(2, 'C'), play, update(20, 'D')]);
  const reached: string[] = [];
  const planner = s.planning.planner(
    () => 0,
    undefined,
    (time, { text }) => reached.push(`${text}@${time}`)
  );
  while (planner.step());
  expect(reached).toEqual(['C@10', 'C@20']);
});

// Item 348. The pass undoes what it built after the planner's last question,
// or after a hook failed. When that throws, the page isn't the start's again,
// so no seek may draw it: not the failure of an action at the last time asked.
test.each([
  ['after the last update off air', []],
  ['after a hold() that fails', [{ ...play, timestamp: 600 }]],
])('a replay that fails to revert %s fails the seek', async (_, last) => {
  const s = schedule({
    stepCount: 0,
    hold: ({ text }) => {
      if (text === 'B') throw new Error('hold');
      return 100;
    },
  });
  await s.set([play, update(500, 'B'), ...last]);
  const frames = replay(
    {
      descriptor,
      stage: document.createElement('div'),
      renderType: 'non-realtime',
      renderCharacteristics: {},
      scheduleVersion: s.version,
      planning: s.planning,
      hooks: { take: () => ({}) },
      reset() {},
      setFrameState() {},
      withData: (_, run) => run(),
      showFrame() {},
      measuredPlan: (pass, ms) => s.measuredPlan(pass, ms),
    },
    {
      build: (part) => part,
      length: () => 0,
      place() {},
      toEnd() {},
      revert: fail,
    }
  );
  await expect(frames.seek(0)).rejects.toBe(reason);
});

// A revert that throws keeps no other part from being undone. The first error
// is the one that comes out, unchanged, and a planning pass is off air after it.
describe.each(['planning', 'a seek back', 'teardown'])(
  'a part that fails to revert at %s',
  (when) => {
    test.each<[string, string[], unknown]>([
      ['alone', [], reason],
      ['and those after it', ['take', 'unbuilt'], reason],
      ['alone, throwing undefined', [], undefined],
      [
        'throwing undefined, and those after it',
        ['take', 'unbuilt'],
        undefined,
      ],
    ])('%s', async (_, others, thrown) => {
      const s = schedule();
      await s.set([
        play,
        {
          timestamp: 100,
          action: { type: 'customAction', params: { id: 'flash', payload: 1 } },
        },
      ]);
      const events: string[] = [];
      let broken = when === 'planning';
      const undo = (part: string) => {
        events.push(part);
        if (!broken) return;
        if (part === 'flash') throw thrown;
        // Not the undo before anything is built.
        if (events.includes('flash') && others.includes(part))
          throw new Error(part);
      };
      const frames = replay(
        {
          descriptor,
          stage: document.createElement('div'),
          renderType: 'non-realtime',
          renderCharacteristics: {},
          scheduleVersion: s.version,
          planning: s.planning,
          hooks: { take: () => 'take', actions: { flash: () => 'flash' } },
          reset() {},
          setFrameState: (onAir, step) => events.push(`${onAir} ${step}`),
          withData: (_, run) => run(),
          showFrame() {},
          measuredPlan: (pass, ms) => s.measuredPlan(pass, ms),
        },
        {
          build: (part) => part as string,
          length: () => 10,
          place() {},
          toEnd() {},
          revert: undo,
          revertUnbuilt: () => undo('unbuilt'),
        }
      );
      if (!broken) await frames.seek(200);
      broken = true;
      events.length = 0;
      await expect(
        (async () =>
          when === 'teardown' ? frames.teardown() : await frames.seek(0))()
      ).rejects.toBe(thrown);
      const undone = events.slice(events.indexOf('flash'));
      expect(undone).toEqual([
        'flash',
        'take',
        'unbuilt',
        ...(when === 'planning' ? ['false undefined'] : []),
      ]);
      // Once it reverts again, a seek starts over.
      broken = false;
      await frames.seek(200);
      expect(frames.drawnPlan()).toBeDefined();
    });
  }
);

// The plan knows the action fails, so this seek doesn't plan again: nothing but
// the seek itself takes the frame shown off the page.
test('a seek past an action that fails undoes the frame shown', async () => {
  const s = schedule();
  await s.set([
    play,
    {
      timestamp: 100,
      action: { type: 'customAction', params: { id: 'flash', payload: 1 } },
    },
  ]);
  const events: string[] = [];
  const frames = replay(
    {
      descriptor,
      stage: document.createElement('div'),
      renderType: 'non-realtime',
      renderCharacteristics: {},
      scheduleVersion: s.version,
      planning: s.planning,
      hooks: { take: () => 'take', actions: { flash: fail } },
      reset() {},
      setFrameState() {},
      withData: (_, run) => run(),
      showFrame() {},
      measuredPlan: (pass, ms) => s.measuredPlan(pass, ms),
    },
    {
      build: (part) => (events.push(`build ${part}`), part as string),
      length: () => 10,
      place() {},
      toEnd() {},
      revert: (part) => events.push(`undo ${part}`),
    }
  );
  await frames.seek(50);
  events.length = 0;
  await expect(frames.seek(200)).rejects.toBe(reason);
  expect(events).toEqual(['undo take']);
});

// Item 345. Planning again can't leave the load data out, so a refusal of it
// known already must end the measuring. The pass counts itself, as a loop
// here never gives the test's timeout a turn.
test('measuring ends when the load data refuses again where a hold is asked', async () => {
  const s = schedule({ stepCount: 0 });
  await s.set([play]);
  const refusal = new UnsupportedError('no', 409, { retry: true });
  let passes = 0;
  const pass: PlanningPass<Data> = (_, plan) => {
    if (++passes > 10) throw new Error('measured for ever');
    return plan(
      () => 0,
      undefined,
      () => {
        throw refusal;
      }
    );
  };
  expect((await s.measuredPlan(pass, 9)).dataAt(9)).toEqual(initial);
  await expect(s.measuredPlan(pass, 10)).rejects.toMatchObject({
    message: expect.stringMatching(/^no \(planning stopped at 10 ms: /),
    statusCode: 409,
    result: { retry: true },
    cause: refusal,
  });
  expect(passes).toBe(2);
});

test('measuring preserves a prepare failure after the first unprepared value', async () => {
  let measuring = false;
  const s = schedule({
    prepare: async (data) =>
      measuring && data.text === 'last' ? fail() : prepared,
  });
  // The walk prepares each new value it encounters, even after the first.
  await s.set([update(0, 'first'), play, update(20, 'last')]);
  measuring = true;
  s.loaded(initial, prepared);
  await expect(
    s.measuredPlan((_, plan) =>
      plan(
        () => 0,
        undefined,
        () => {}
      )
    )
  ).rejects.toBe(reason);
});

test.each(['take', 'render', 'render again'] as const)(
  'replay preserves a failure in %s',
  async (where) => {
    const s = schedule();
    const next = { text: 'new' };
    await s.set([update(0, next.text), play]);
    if (where === 'render again')
      s.planning.refuseRender(next, new UnsupportedError('no'), 0);
    let shown = false;
    const frames = replay(
      {
        descriptor,
        stage: document.createElement('div'),
        renderType: 'non-realtime',
        renderCharacteristics: {},
        scheduleVersion: s.version,
        planning: s.planning,
        hooks: { take: where === 'take' ? fail : undefined },
        reset() {},
        setFrameState() {},
        withData: (_, run) => run(),
        showFrame() {
          if (shown && where !== 'take') fail();
          shown = true;
        },
        measuredPlan: (pass, ms) => s.measuredPlan(pass, ms),
      },
      {
        build: (part) => part,
        length: () => 0,
        place() {},
        toEnd() {},
        revert() {},
      }
    );
    await expect(frames.seek(10)).rejects.toBe(reason);
  }
);

test('a render refusal the plan already knew stops planning', () => {
  const { planning } = schedule();
  const refusal = new UnsupportedError('bad', 422, { tried: true });
  // Rolled back with the pass that found it, it is not known.
  planning.journal.open();
  planning.refuseRender(initial, refusal, 1200);
  planning.journal.rollback();
  planning.refuseRender(initial, refusal, 1200);
  // Without its preparation, the same data is another render.
  planning.refuseRender(initial, refusal, 1200, true);
  for (const cancelled of [false, true]) {
    expect(() =>
      planning.refuseRender(initial, refusal, 1500, cancelled)
    ).toThrowError(
      expect.objectContaining({
        message: expect.stringContaining(
          'bad (planning stopped at 1500 ms:'
        ) as string,
        statusCode: 422,
        result: { tried: true },
        cause: refusal,
      }) as Error
    );
  }
});
