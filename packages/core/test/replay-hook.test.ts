import { defineGraphic, gdd } from '@taktful/schema';
import { expect, test } from 'vitest';
import type { GraphicHooks } from '../src/controller.ts';
import { UnsupportedError, type ScheduledAction } from '../src/protocol.ts';
import { replay, type ReplayParts } from '../src/replay.ts';
import { Schedule } from '../src/schedule.ts';

/**
 * `ReplayParts.hook` goes around each hook of a pass and of a frame, and
 * around what the planner asks in the pass.
 */

type Data = { text: string };
type Part = { name: string; then(): never };
const descriptor = defineGraphic({
  id: 'hooked',
  name: 'Hooked',
  schema: gdd.object({ text: gdd.singleLine() }),
  stepCount: 2,
});
const schedule: ScheduledAction[] = [
  { timestamp: 0, action: { type: 'playAction', params: {} } },
  {
    timestamp: 100,
    action: { type: 'updateAction', params: { data: { text: 'B' } } },
  },
  {
    timestamp: 200,
    action: { type: 'customAction', params: { id: 'flash', payload: 1 } },
  },
  { timestamp: 300, action: { type: 'playAction', params: {} } },
  { timestamp: 400, action: { type: 'stopAction', params: {} } },
];

/**
 * A replay that tells its calls, its parts with or without `hook`, and its
 * schedule, whose host `asked` changes.
 */
async function frames(
  parts: Partial<ReplayParts<Part, Part>>,
  events: string[],
  some: Partial<GraphicHooks<typeof descriptor, Part>> = {},
  asked: Partial<ConstructorParameters<typeof Schedule<Data>>[0]> = {}
) {
  const initial: Data = { text: 'A' };
  const prepared = { value: undefined, images: [] };
  let data = initial;
  const withData = <T>(now: Data, run: () => T): T => {
    const before = data;
    data = now;
    try {
      return run();
    } finally {
      data = before;
    }
  };
  const s = new Schedule<Data>({
    initial: () => initial,
    stepCount: 2,
    hold: () => 0,
    stepCountFor: () => 2,
    merge: (old, patch) => ({
      data: Object.assign({}, old, patch),
      problems: [],
    }),
    updateMode: () => {
      events.push('mode');
      return 'in-place';
    },
    prepare: async () => prepared,
    render() {},
    redraw: async () => {},
    checkedPayload: (_, payload) => payload,
    supersedes: () => false,
    asksUpdateFirst: () => false,
    ownsError: () => false,
    prepares: () => true,
    ...asked,
  });
  s.loaded(initial, prepared);
  await s.set(schedule);
  // As a GSAP timeline, a part has a then(), which nothing may call.
  const part = (name: string) => (): Part => {
    events.push(`${name} ${data.text}`);
    return {
      name,
      then() {
        throw new Error('then() called');
      },
    };
  };
  const hooks: Partial<GraphicHooks<typeof descriptor, Part>> = {
    take: part('take'),
    takeout: part('takeout'),
    step: part('step'),
    update: () => {
      events.push(`update ${data.text}`);
      return { out: part('out'), in: part('in') };
    },
    actions: { flash: part('flash') },
    ...some,
  };
  const replayed = replay<typeof descriptor, Part, Part>(
    {
      descriptor,
      stage: document.createElement('div'),
      renderType: 'non-realtime',
      renderCharacteristics: {},
      scheduleVersion: s.version,
      planning: s.planning,
      hooks: hooks as never,
      reset() {},
      setFrameState() {},
      withData,
      showFrame(now) {
        data = now as Data;
      },
      measuredPlan: (pass, ms) => s.measuredPlan(pass, ms),
    },
    {
      build(returned) {
        events.push(`build ${returned.name}`);
        return returned;
      },
      length: () => 10,
      place() {},
      toEnd() {},
      revert() {},
      ...parts,
    }
  );
  return { replayed, schedule: s };
}
/** Parts that tell where a call of hook() starts and ends. */
const telling = (events: string[]) => ({
  hook<T>(run: () => T): T {
    events.push('(');
    try {
      return run();
    } finally {
      events.push(')');
    }
  },
});

test('each hook is called in hook(), and what it returned is built after it', async () => {
  const events: string[] = [];
  let around = 0;
  const { hook } = telling(events);
  const { replayed } = await frames(
    {
      around(run) {
        around++;
        try {
          return run();
        } finally {
          around--;
        }
      },
      hook(run) {
        expect(around).toBe(1);
        return hook(run);
      },
    },
    events
  );
  await replayed.seek(1000);
  // The pass that measures the plan, then the frame.
  const drawn = (asked: string) =>
    `( take A ) build take ${asked}` +
    '( ( update B ) out B ) build out ( in B ) build in ' +
    '( flash B ) build flash ( step B ) build step ' +
    '( takeout B ) build takeout';
  expect(events.join(' ')).toBe(`${drawn('( mode ) ')} ${drawn('')}`);
});

test('what the planner asks in the pass is asked in hook(), once for each', async () => {
  const count = async (stepCount: number) => {
    const events: string[] = [];
    const tells =
      <T>(name: string, answer: T) =>
      () => (events.push(name), answer);
    const { replayed, schedule } = await frames(
      telling(events),
      events,
      {},
      {
        stepCount,
        hold: tells('hold', 1000),
        stepCountFor: tells('count', 2),
      }
    );
    await replayed.seek(0);
    const inPass = events.splice(0);
    // Asked outside a pass, there is no hook() to ask them in.
    schedule.planned({});
    return { inPass, outside: events };
  };
  for (const [stepCount, names] of [
    [0, ['hold', 'mode']],
    [-1, ['count', 'mode']],
  ] as const) {
    const { inPass, outside } = await count(stepCount);
    for (const name of names) {
      const at = inPass.flatMap((event, i) => (event === name ? [i] : []));
      expect(at.length).toBeGreaterThan(0);
      for (const i of at) {
        expect(inPass.slice(i - 1, i + 2)).toEqual(['(', name, ')']);
      }
      expect(outside).toContain(name);
    }
    expect(outside).not.toContain('(');
  }
});

test('without hook(), the hooks are called as they are', async () => {
  const events: string[] = [];
  await (await frames({}, events)).replayed.seek(0);
  expect(events.slice(0, 6)).toEqual([
    'take A',
    'build take',
    'mode',
    'update B',
    'out B',
    'build out',
  ]);
});

test('a refusal goes through hook() as a refusal', async () => {
  let ended = 0;
  const { replayed } = await frames(
    {
      hook(run) {
        try {
          return run();
        } finally {
          ended++;
        }
      },
    },
    [],
    {
      actions: {
        flash: () => {
          throw new UnsupportedError('no');
        },
      },
    }
  );
  await replayed.seek(1000);
  expect(replayed.drawnPlan()!.refusals).toHaveLength(1);
  // Eight in the pass, one of them the planner's; the frame leaves that one
  // and the refused one out.
  expect(ended).toBe(14);
});
