import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GraphicController } from '../src/controller.ts';
import type { GraphicOptions } from '../src/create.ts';
import { preloadImage, preloadedImages } from '../src/dom.ts';
import { Schedule } from '../src/schedule.ts';

const descriptor = defineGraphic({
  id: 'picture',
  name: 'Picture',
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'one' }) }),
});
const live = { renderType: 'realtime', renderCharacteristics: {} } as const;
const url = 'https://x/one.png';
const decoded: HTMLImageElement[] = [];
const { decode } = HTMLImageElement.prototype;

beforeEach(() => {
  HTMLImageElement.prototype.decode = async function () {
    if (this.src.endsWith('broken')) throw new Error('broken');
    decoded.push(this);
  };
});

afterEach(() => {
  HTMLImageElement.prototype.decode = decode;
  decoded.length = 0;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function make(
  hooks: ReturnType<GraphicOptions<typeof descriptor, unknown>['setup']>
) {
  return new GraphicController(
    document.body.appendChild(document.createElement('div')),
    descriptor,
    {
      url: 'https://x/graphic.mjs',
      setup: () => ({ seek() {}, ...hooks }),
    }
  );
}

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

test('only a prepare signal holds decoded copies through render, until the answer', async () => {
  let lifetime!: AbortSignal;
  let preparing!: AbortSignal;
  const other = new AbortController().signal;
  const renders: HTMLImageElement[][] = [];
  const graphic = make({
    build(signal) {
      lifetime = signal;
    },
    async prepare(_, signal) {
      preparing = signal;
      await preloadImage(url, { signal });
      await preloadImage(url, { signal });
      await preloadImage(url + '/broken', { signal });
      await preloadImage(url, { signal: lifetime });
      await preloadImage(url, { signal: other });
      await preloadImage(url);
    },
    render() {
      renders.push([...(preloadedImages.get(preparing) ?? [])]);
    },
  });
  for (const action of [
    () => graphic.load(live),
    () => graphic.updateAction({ data: { text: 'two' } }),
  ]) {
    decoded.length = 0;
    expect(await action()).toEqual({ statusCode: 200 });
    expect(preparing).not.toBe(lifetime);
    expect(renders.at(-1)).toHaveLength(2);
    expect(renders.at(-1)![0]).toBe(decoded[0]);
    expect(renders.at(-1)![1]).toBe(decoded[1]);
    for (const signal of [preparing, lifetime, other]) {
      expect(preloadedImages.has(signal)).toBe(false);
    }
  }
  await graphic.dispose();
});

test('the load prepare follows disposal, independently of another graphic', async () => {
  const signals: AbortSignal[] = [];
  const ready = gate();
  const makeOne = () =>
    make({
      async prepare(_, signal) {
        await preloadImage(url, { signal });
        signals.push(signal);
        if (signals.length === 2) ready.release();
        await new Promise(() => {});
      },
    });
  const a = makeOne();
  const b = makeOne();
  const loading = [a.load(live), b.load(live)];
  await ready.promise;
  expect(preloadedImages.get(signals[0]!)).toHaveLength(1);
  await a.dispose();
  expect(signals[0]!.aborted).toBe(true);
  expect(preloadedImages.has(signals[0]!)).toBe(false);
  expect(preloadedImages.get(signals[1]!)).toHaveLength(1);
  await b.dispose();
  expect(preloadedImages.has(signals[1]!)).toBe(false);
  await Promise.all(loading);
});

test('supersession releases at once, and the next play holds its own prepare through the take', async () => {
  const ready = gate();
  const taking = gate();
  const end = gate();
  const signals: AbortSignal[] = [];
  const graphic = make({
    async prepare(data, signal) {
      if (data.text === 'one') return;
      signals.push(signal);
      await preloadImage(url, { signal });
      if (signals.length === 1) {
        ready.release();
        await new Promise(() => {});
      }
    },
    take() {
      taking.release();
      return { finished: end.promise, finish: end.release };
    },
  });
  await graphic.load(live);
  const update = graphic.updateAction({ data: { text: 'two' } });
  await ready.promise;
  expect(preloadedImages.get(signals[0]!)).toHaveLength(1);
  const play = graphic.playAction({});
  expect(preloadedImages.has(signals[0]!)).toBe(false);
  await taking.promise;
  expect(signals[1]).not.toBe(signals[0]);
  expect(preloadedImages.get(signals[1]!)).toHaveLength(1);
  end.release();
  await Promise.all([update, play]);
  expect(preloadedImages.has(signals[1]!)).toBe(false);
  await graphic.dispose();
});

test('a failed action releases before recovery', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let signal!: AbortSignal;
  let held: boolean[] = [];
  const graphic = make({
    async prepare(_, own) {
      signal = own;
      await preloadImage(url, { signal });
    },
    render(data) {
      held.push(preloadedImages.has(signal));
      if (data.text === 'two') throw new Error('two');
    },
  });
  await graphic.load(live);
  held = [];
  expect(await graphic.updateAction({ data: { text: 'two' } })).toMatchObject({
    statusCode: 500,
  });
  expect(held).toEqual([true, false]);
  expect(preloadedImages.has(signal)).toBe(false);
  await graphic.dispose();
});

test('a late decode cannot add to a released hold', async () => {
  const slow = gate();
  let late!: Promise<boolean>;
  let preparing!: AbortSignal;
  let images!: HTMLImageElement[];
  const graphic = make({
    async prepare(_, signal) {
      preparing = signal;
      await preloadImage(url, { signal });
      images = preloadedImages.get(signal)!;
      HTMLImageElement.prototype.decode = () => slow.promise;
      late = preloadImage(url, { signal });
    },
  });
  await graphic.load(live);
  slow.release();
  expect(await late).toBe(true);
  expect(images).toHaveLength(1);
  expect(preloadedImages.has(preparing)).toBe(false);
  await graphic.dispose();
});

test('the schedule keeps the images with each result across a carry or a failed replacement and drops them together', async () => {
  const loaded = vi.spyOn(Schedule.prototype, 'loaded');
  const signals: AbortSignal[] = [];
  let fail = false;
  const graphic = make({
    async prepare(data, signal) {
      signals.push(signal);
      await preloadImage(url, { signal });
      if (data.text === 'bad') throw new Error('prepare');
      return data.text;
    },
    seek() {
      if (fail) {
        fail = false;
        throw new Error('redraw');
      }
    },
  });
  const set = (text: string) =>
    graphic.setActionsSchedule({
      schedule: [
        {
          timestamp: 10,
          action: { type: 'updateAction', params: { data: { text } } },
        },
      ],
    });
  await graphic.load({ ...live, renderType: 'non-realtime' });
  const schedule = loaded.mock.contexts[0] as Schedule<{ text: string }>;
  const result = (text: string) => schedule.prepared({ text });
  const first = result('one');
  expect(first?.images[0]).toBe(decoded[0]);
  await set('two');
  const second = result('two');
  expect(second?.images[0]).toBe(decoded[1]);
  await set('two');
  expect(result('two')).toBe(second);
  await expect(set('bad')).rejects.toThrow('prepare');
  expect(result('two')).toBe(second);
  expect(result('bad')).toBeUndefined();
  await graphic.goToTime({ timestamp: 20 });
  fail = true;
  await expect(set('three')).rejects.toThrow('redraw');
  expect(result('two')).toBe(second);
  expect(result('three')).toBeUndefined();
  await set('four');
  expect(result('one')).toBe(first);
  expect(result('two')).toBeUndefined();
  expect(result('four')?.images[0]).toBe(decoded[4]);
  for (const signal of signals) expect(preloadedImages.has(signal)).toBe(false);
  schedule.loaded({ text: 'next' }, { value: undefined, images: [] });
  expect(result('one')).toBeUndefined();
  expect(result('four')).toBeUndefined();
  await graphic.dispose();
  expect(result('next')).toBeUndefined();
});
