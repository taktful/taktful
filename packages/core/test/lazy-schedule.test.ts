import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Animator, Graphic } from '../src/controller.ts';
import { planSchedule } from '../src/plan.ts';
import type { AnimationHandle } from '../src/queue.ts';

// A non-real-time load imports the schedule and the planner (schedule.ts)
// after the render-type checks, the data merge and the stage observe,
// together with the animator's beforeSetup(), before setup(); a real-time
// load never imports it (docs/retire-core2.md §1.3). Each test mocks the
// module its own way and imports the controller again, so the controller's
// import() meets that mock.

const descriptor = defineGraphic({
  id: 'lazy',
  name: 'Lazy',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Hello' }) }),
});
const url = 'https://renderer.example/graphics/lazy.mjs';
const realtime = {
  renderType: 'realtime' as const,
  renderCharacteristics: {},
};
const nonRealtime = {
  renderType: 'non-realtime' as const,
  renderCharacteristics: {},
};
const lengths = { take: 100, takeout: 100 };

let host: HTMLElement;
beforeEach(() => {
  vi.resetModules();
  host = document.body.appendChild(document.createElement('div'));
});
afterEach(() => {
  vi.doUnmock('../src/schedule.ts');
  vi.useRealTimers();
  host.remove();
});

/** A promise and the function that resolves it. */
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

/** Whether `promise` has settled, read after the event loop has run. */
async function settled(promise: Promise<unknown>) {
  let done = false;
  void promise.then(
    () => (done = true),
    () => (done = true)
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  return done;
}

/**
 * A controller, imported again after the test's mock, on an animator with
 * a seek (so non-real time passes the check) and the given beforeSetup().
 */
async function make(
  options: {
    beforeSetup?: () => Promise<void> | undefined;
    loadBudgetMs?: number;
    setup?: (graphic: Graphic<typeof descriptor>) => void;
  } = {}
) {
  const { GraphicController } = await import('../src/controller.ts');
  const setup = vi.fn((graphic: Graphic<typeof descriptor>) => {
    options.setup?.(graphic);
    return {};
  });
  const graphic = new GraphicController(host, descriptor, {
    url,
    setup,
    loadBudgetMs: options.loadBudgetMs,
    animator: (): Animator<AnimationHandle> => ({
      toHandle: (a) => a,
      seek: () => undefined,
      beforeSetup: options.beforeSetup,
    }),
  });
  return { graphic, setup };
}

test('dispose() during the import: the load answers 409 and setup() never runs', async () => {
  const held = gate();
  let importing = false;
  vi.doMock('../src/schedule.ts', async (importOriginal) => {
    importing = true;
    await held.promise;
    return importOriginal();
  });
  const { graphic, setup } = await make();
  const loading = graphic.load(nonRealtime);
  await vi.waitFor(() => expect(importing).toBe(true));
  const disposing = graphic.dispose();
  held.release();
  expect(await loading).toEqual({
    statusCode: 409,
    statusMessage: 'Disposed during load()',
  });
  expect(await disposing).toMatchObject({ statusCode: 200 });
  expect(setup).not.toHaveBeenCalled();
});

test('a failed import leaves the element new, its data back to the defaults', async () => {
  vi.doMock('../src/schedule.ts', () => {
    throw new Error('the chunk did not load');
  });
  const { graphic, setup } = await make();
  // (vitest wraps the factory's error in one of its own.)
  expect(
    await graphic.load({ ...nonRealtime, data: { text: 'Loaded' } })
  ).toMatchObject({ statusCode: 500 });
  expect(setup).not.toHaveBeenCalled();
  expect(graphic.data).toEqual({ text: 'Hello' });
  expect(graphic.planned(lengths).dataAt(0)).toEqual({ text: 'Hello' });
  expect(graphic.scheduled).toEqual([]);
  // New again: a real-time load, which imports nothing, works.
  expect(await graphic.load(realtime)).toMatchObject({ statusCode: 200 });
  expect(setup).toHaveBeenCalledOnce();
  await graphic.dispose();
});

test('the controller does not keep a failed import', async () => {
  let calls = 0;
  vi.doMock('../src/schedule.ts', async (importOriginal) => {
    if (++calls === 1) throw new Error('the chunk did not load');
    return importOriginal();
  });
  const { graphic } = await make();
  expect(await graphic.load(nonRealtime)).toMatchObject({ statusCode: 500 });
  // The second load imports again; whether a browser's second import can
  // succeed is the browser's (Chrome 115 keeps the failure).
  expect(await graphic.load(nonRealtime)).toMatchObject({ statusCode: 200 });
  expect(calls).toBe(2);
  await graphic.setActionsSchedule({ schedule: [] });
  await graphic.dispose();
});

test('a real-time load imports nothing', async () => {
  const factory = vi.fn(() => {
    throw new Error('imported in real time');
  });
  vi.doMock('../src/schedule.ts', factory);
  const { graphic } = await make();
  expect(await graphic.load(realtime)).toMatchObject({ statusCode: 200 });
  expect(await graphic.playAction({ skipAnimation: true })).toMatchObject({
    statusCode: 200,
  });
  expect(graphic.scheduled).toEqual([]);
  expect(graphic.scheduled).toBe(graphic.scheduled);
  expect(await graphic.dispose()).toMatchObject({ statusCode: 200 });
  expect(factory).not.toHaveBeenCalled();
});

test('planned() without a schedule is the plan for no entries, before a load and in real time', async () => {
  const { graphic } = await make();
  const planOf = (initial: { text: string }) =>
    planSchedule({
      entries: [],
      initial,
      stepCount: descriptor.stepCount,
      merge: (data) => data,
      hold: () => 0,
      duration: () => 100,
    });
  const same = (initial: { text: string }) => {
    const plan = graphic.planned(lengths);
    const expected = planOf(initial);
    expect(plan.segments).toEqual(expected.segments);
    expect(plan.dataChanges).toEqual(expected.dataChanges);
    for (const ms of [0, 1000]) {
      expect(plan.dataAt(ms)).toEqual(expected.dataAt(ms));
      expect(plan.stateAt(ms)).toEqual(expected.stateAt(ms));
      expect(graphic.stateAt(ms, lengths)).toEqual(expected.stateAt(ms));
    }
  };
  same({ text: 'Hello' });
  expect(
    await graphic.load({ ...realtime, data: { text: 'Loaded' } })
  ).toMatchObject({ statusCode: 200 });
  same({ text: 'Loaded' });
  await graphic.dispose();
});

test('planned() without a schedule: a plan keeps the data it was made with, and the load data stays the initial data after an update', async () => {
  const { graphic } = await make();
  const before = graphic.planned(lengths);
  expect(graphic.planned(lengths)).toBe(before);
  // One plan for any lengths.
  expect(graphic.planned({ take: 1, takeout: 2 })).toBe(before);
  expect(before.dataAt(0)).toEqual({ text: 'Hello' });
  expect(
    await graphic.load({ ...realtime, data: { text: 'Loaded' } })
  ).toMatchObject({ statusCode: 200 });
  const after = graphic.planned(lengths);
  expect(after).not.toBe(before);
  expect(after.dataAt(0)).toEqual({ text: 'Loaded' });
  // The plan saved before the load still answers the defaults.
  expect(before.dataAt(0)).toEqual({ text: 'Hello' });
  expect(before.stateAt(0).data).toEqual({ text: 'Hello' });
  // An update in real time changes the data shown, not the initial data.
  expect(
    await graphic.updateAction({
      data: { text: 'Updated' },
      skipAnimation: true,
    })
  ).toMatchObject({ statusCode: 200 });
  expect(graphic.data).toEqual({ text: 'Updated' });
  expect(graphic.planned(lengths).dataAt(0)).toEqual({ text: 'Loaded' });
  expect(graphic.stateAt(0, lengths).data).toEqual({ text: 'Loaded' });
  expect(after.dataAt(0)).toEqual({ text: 'Loaded' });
  await graphic.dispose();
});

test('the combined wait: beforeSetup() rejects while the import is pending, and neither load() nor dispose() ends before the import settles', async () => {
  const held = gate();
  let importing = false;
  vi.doMock('../src/schedule.ts', async (importOriginal) => {
    importing = true;
    await held.promise;
    return importOriginal();
  });
  const { graphic, setup } = await make({
    beforeSetup: () => Promise.reject(new Error('the walk did not load')),
  });
  const loading = graphic.load(nonRealtime);
  await vi.waitFor(() => expect(importing).toBe(true));
  expect(await settled(loading)).toBe(false);
  const disposing = graphic.dispose();
  expect(await settled(disposing)).toBe(false);
  expect(await settled(loading)).toBe(false);
  held.release();
  expect(await loading).toEqual({
    statusCode: 409,
    statusMessage: 'Disposed during load()',
  });
  expect(await disposing).toMatchObject({ statusCode: 200 });
  expect(setup).not.toHaveBeenCalled();
});

test('the combined wait: the import fails while beforeSetup() is pending, and neither load() nor dispose() ends before beforeSetup() settles', async () => {
  vi.doMock('../src/schedule.ts', () => {
    throw new Error('the chunk did not load');
  });
  const held = gate();
  let asked = false;
  const { graphic, setup } = await make({
    beforeSetup: () => {
      asked = true;
      return held.promise;
    },
  });
  const loading = graphic.load(nonRealtime);
  expect(asked).toBe(true);
  expect(await settled(loading)).toBe(false);
  const disposing = graphic.dispose();
  expect(await settled(disposing)).toBe(false);
  expect(await settled(loading)).toBe(false);
  held.release();
  expect(await loading).toEqual({
    statusCode: 409,
    statusMessage: 'Disposed during load()',
  });
  expect(await disposing).toMatchObject({ statusCode: 200 });
  expect(setup).not.toHaveBeenCalled();
});

test('the budget: the import spends it and does not time out; setup() gets what is left', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const held = gate();
  let importing = false;
  vi.doMock('../src/schedule.ts', async (importOriginal) => {
    importing = true;
    await held.promise;
    return importOriginal();
  });
  const left: number[] = [];
  const { graphic } = await make({
    loadBudgetMs: 1000,
    setup: (g) => void left.push(g.loadBudget.remaining()),
  });
  const start = performance.now();
  const loading = graphic.load(nonRealtime);
  // (vi.waitFor advances fake time as it polls.)
  await vi.waitFor(() => expect(importing).toBe(true));
  await vi.advanceTimersByTimeAsync(600 - (performance.now() - start));
  expect(performance.now() - start).toBe(600);
  held.release();
  expect(await loading).toMatchObject({ statusCode: 200 });
  expect(left).toEqual([400]);
  await graphic.dispose();
});

test('the budget: an import held beyond all of it leaves load() pending, then the load succeeds with nothing left', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const held = gate();
  let importing = false;
  vi.doMock('../src/schedule.ts', async (importOriginal) => {
    importing = true;
    await held.promise;
    return importOriginal();
  });
  const left: number[] = [];
  const { graphic, setup } = await make({
    loadBudgetMs: 1000,
    setup: (g) => void left.push(g.loadBudget.remaining()),
  });
  let done = false;
  const loading = graphic.load(nonRealtime).finally(() => (done = true));
  await vi.waitFor(() => expect(importing).toBe(true));
  await vi.advanceTimersByTimeAsync(1500);
  expect(done).toBe(false);
  expect(setup).not.toHaveBeenCalled();
  held.release();
  expect(await loading).toMatchObject({ statusCode: 200 });
  expect(left).toEqual([0]);
  await graphic.dispose();
});
