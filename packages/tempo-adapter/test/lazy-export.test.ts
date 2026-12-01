import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { manualClock } from './support/harness.ts';

// A non-real-time load imports the export walk (src/export.ts) in the
// animator's beforeSetup(), after the controller's render-type checks and
// before setup(); a real-time load never imports it
// (docs/pages/tempo-graphics.html, "What loads when"). Each test mocks the
// module its own way and imports the adapter again, so the animator's import()
// meets that mock.

const descriptor = defineGraphic({
  id: 'lazy',
  name: 'Lazy',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'Hello' }) }),
});
const url = 'https://renderer.example/graphics/lazy.mjs';
const realtime = () => ({
  renderType: 'realtime' as const,
  renderCharacteristics: { v_clock: manualClock().clock } as never,
});
const nonRealtime = {
  renderType: 'non-realtime' as const,
  renderCharacteristics: {},
};

let host: HTMLElement;
beforeEach(() => {
  vi.resetModules();
  host = document.body.appendChild(document.createElement('div'));
});
afterEach(() => {
  vi.doUnmock('../src/export.ts');
  vi.doUnmock('../../core/src/schedule.ts');
  host.remove();
});

/** The adapter, imported again after the test's mock. */
const adapter = () => import('../src/tempo.ts');

test('dispose() during the import: the load answers 409 and setup() never runs', async () => {
  let release: (() => void) | undefined;
  vi.doMock('../src/export.ts', async (importOriginal) => {
    await new Promise<void>((resolve) => (release = resolve));
    return importOriginal();
  });
  const { createTempoGraphic } = await adapter();
  const setup = vi.fn(() => ({}));
  const graphic = createTempoGraphic(host, descriptor, { url, setup });
  const loading = graphic.load(nonRealtime);
  await vi.waitFor(() => expect(release).toBeDefined());
  const disposing = graphic.dispose();
  release!();
  expect(await loading).toEqual({
    statusCode: 409,
    statusMessage: 'Disposed during load()',
  });
  expect(await disposing).toMatchObject({ statusCode: 200 });
  expect(setup).not.toHaveBeenCalled();
});

test('a failed import leaves the element new', async () => {
  vi.doMock('../src/export.ts', () => {
    throw new Error('the chunk did not load');
  });
  const { createTempoGraphic } = await adapter();
  const setup = vi.fn(() => ({}));
  const graphic = createTempoGraphic(host, descriptor, { url, setup });
  // (vitest wraps the factory's error in one of its own.)
  expect(await graphic.load(nonRealtime)).toMatchObject({ statusCode: 500 });
  expect(setup).not.toHaveBeenCalled();
  // New again: a real-time load, which imports nothing, works.
  expect(await graphic.load(realtime())).toMatchObject({ statusCode: 200 });
  expect(setup).toHaveBeenCalledOnce();
  expect(await graphic.dispose()).toMatchObject({ statusCode: 200 });
});

test('the adapter does not keep a failed import', async () => {
  let calls = 0;
  vi.doMock('../src/export.ts', async (importOriginal) => {
    if (++calls === 1) throw new Error('the chunk did not load');
    return importOriginal();
  });
  const { createTempoGraphic } = await adapter();
  const graphic = createTempoGraphic(host, descriptor, {
    url,
    setup: () => ({}),
  });
  expect(await graphic.load(nonRealtime)).toMatchObject({ statusCode: 500 });
  // The second load imports again; whether a browser's second import can
  // succeed is the browser's (docs/pages/tempo-graphics.html, "What loads
  // when").
  expect(await graphic.load(nonRealtime)).toMatchObject({ statusCode: 200 });
  expect(await graphic.goToTime({ timestamp: 0 })).toMatchObject({
    statusCode: 200,
  });
  expect(calls).toBe(2);
  expect(await graphic.dispose()).toMatchObject({ statusCode: 200 });
});

test('a real-time load imports nothing', async () => {
  const factory = vi.fn(() => {
    throw new Error('imported in real time');
  });
  vi.doMock('../src/export.ts', factory);
  const { createTempoGraphic } = await adapter();
  const graphic = createTempoGraphic(host, descriptor, {
    url,
    setup: () => ({}),
  });
  expect(await graphic.load(realtime())).toMatchObject({ statusCode: 200 });
  expect(await graphic.playAction({ skipAnimation: true })).toMatchObject({
    statusCode: 200,
  });
  expect(await graphic.dispose()).toMatchObject({ statusCode: 200 });
  expect(factory).not.toHaveBeenCalled();
});

test("the walk's import resolves and core's planner import fails: a real-time load after it makes no walk", async () => {
  // The walk's module kept from the failed load: a real-time load must not
  // make the walk, which reads graphic.planning (there is no schedule).
  const nonRealTime = vi.fn();
  vi.doMock('../src/export.ts', () => ({ nonRealTime }));
  vi.doMock('../../core/src/schedule.ts', () => {
    throw new Error('the chunk did not load');
  });
  const { createTempoGraphic } = await adapter();
  const setup = vi.fn(() => ({}));
  const graphic = createTempoGraphic(host, descriptor, { url, setup });
  // (vitest wraps the factory's error in one of its own.)
  expect(await graphic.load(nonRealtime)).toMatchObject({ statusCode: 500 });
  expect(setup).not.toHaveBeenCalled();
  expect(await graphic.load(realtime())).toMatchObject({ statusCode: 200 });
  expect(setup).toHaveBeenCalledOnce();
  expect(await graphic.playAction({ skipAnimation: true })).toMatchObject({
    statusCode: 200,
  });
  expect(nonRealTime).not.toHaveBeenCalled();
  expect(await graphic.dispose()).toMatchObject({ statusCode: 200 });
});
