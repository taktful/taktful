import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { GraphicController, type Animator } from '../src/controller.ts';
import { preloadImage } from '../src/dom.ts';
import type { AnimationHandle } from '../src/queue.ts';

const descriptor = defineGraphic({
  id: 'picture',
  name: 'Picture',
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'one' }) }),
});
const url = 'https://x/one.png';
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const { decode } = HTMLImageElement.prototype;
const decodes: {
  image: HTMLImageElement;
  finish: (broken?: boolean) => void;
}[] = [];
const warnings: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.spyOn(console, 'warn').mockImplementation((message) =>
    warnings.push(message)
  );
  HTMLImageElement.prototype.decode = function () {
    return new Promise<void>((resolve, reject) =>
      decodes.push({
        image: this,
        finish: (broken = false) => {
          Object.defineProperties(this, {
            complete: { value: true },
            naturalWidth: { value: broken ? 0 : 12 },
          });
          if (broken) reject(new Error('broken'));
          else resolve();
        },
      })
    );
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  HTMLImageElement.prototype.decode = decode;
  warnings.length = decodes.length = 0;
  document.body.replaceChildren();
});

function make(
  chained: boolean,
  { budget = 2500, build = 0, prepare = 0, atLoad = true, preload = false } = {}
) {
  const waits: Promise<unknown>[] = [];
  const image = new Image();
  let inside = false;
  let probedInside = false;
  const animator = (): Animator<AnimationHandle> => ({
    toHandle: (a) => a,
    async after(_, next) {
      inside = true;
      try {
        return next(0);
      } finally {
        inside = false;
      }
    },
  });
  const controller = new GraphicController(
    document.body.appendChild(document.createElement('div')),
    descriptor,
    {
      url: 'https://x/graphic.mjs',
      loadBudgetMs: budget,
      animator: chained ? animator : undefined,
      setup(g) {
        const host = g.stage.appendChild(document.createElement('div'));
        host.attachShadow({ mode: 'open' }).append(image);
        return {
          build: () => (build ? sleep(build) : undefined),
          async prepare(data, signal) {
            if (data.text === 'one' && !atLoad) return;
            if (prepare) await sleep(prepare);
            if (preload)
              await preloadImage(url, { signal, budget: g.loadBudget });
          },
          render(data) {
            // Subsequent updates leave this image alone.
            if ((atLoad || data.text !== 'one') && !image.src) image.src = url;
          },
          seek() {},
        };
      },
    }
  );
  const load = (renderType: 'realtime' | 'non-realtime' = 'realtime') =>
    controller.load({
      renderType,
      renderCharacteristics: {
        v_prepareProbe: (p: Promise<unknown>) => {
          probedInside ||= inside;
          waits.push(p);
        },
      },
    });
  return {
    controller,
    image,
    waits,
    load,
    update: (text = 'two') => controller.updateAction({ data: { text } }),
    probedInside: () => probedInside,
  };
}

for (const chained of [false, true])
  describe(chained ? 'chained' : 'ordinary', () => {
    test('load waits for the image in the shadow root and refuses a play meanwhile', async () => {
      const g = make(chained);
      const loading = g.load();
      await tick(100);
      expect(await g.controller.playAction({})).toMatchObject({
        statusCode: 409,
      });
      expect(decodes[0]!.image).toBe(g.image);
      expect(g.waits).toHaveLength(2);
      decodes[0]!.finish();
      await tick();
      expect(await loading).toEqual({ statusCode: 200 });
      expect(await g.controller.playAction({})).toMatchObject({
        statusCode: 200,
      });
      await g.controller.dispose();
    });

    test('the off-air update reports a wait after render, outside the chain, until even a broken image settles', async () => {
      const g = make(chained, { atLoad: false });
      await g.load();
      const done = vi.fn();
      void g.update().then(done);
      await tick(100);
      expect(done).not.toHaveBeenCalled();
      expect(g.waits).toHaveLength(3);
      expect(g.probedInside()).toBe(false);
      decodes[0]!.finish(true);
      await tick();
      expect(done).toHaveBeenCalledWith({ statusCode: 200 });
      expect(warnings).toEqual([]);
      await g.controller.dispose();
    });

    for (const [action, ms] of [
      ['load()', 900],
      ['infinite budget', 3200],
      ['off-air update', 3000],
    ] as const) {
      test(`${action}: only the remaining time, one warning per source and one wait per attempt`, async () => {
        const update = action === 'off-air update';
        const g = make(chained, {
          atLoad: !update,
          budget: action === 'infinite budget' ? Infinity : 900,
          build: 200,
          prepare: 400,
        });
        if (update) {
          const loading = g.load();
          await tick(200);
          await loading;
        }
        const done = vi.fn();
        void (update ? g.update() : g.load()).then(done);
        await tick(ms - 1);
        expect(done).not.toHaveBeenCalled();
        await tick(1);
        expect(done).toHaveBeenCalledWith({ statusCode: 200 });
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(update ? 'off-air update' : 'load()');
        expect(warnings[0]).not.toContain('seek');
        expect(decodes).toHaveLength(2);
        const copy = decodes[1]!;
        expect(copy.image).not.toBe(g.image);
        expect(copy.image.src).toBe(url);
        // Another update while the same unrelated image is pending.
        const again = g.update('three');
        await tick(400);
        expect(decodes).toHaveLength(2);
        await again;
        copy.finish();
        const retry = g.update('four');
        await tick(400);
        expect(decodes).toHaveLength(3);
        await tick(2600);
        await retry;
        expect(warnings).toHaveLength(1);
        await g.controller.dispose();
      });
    }

    test('a play supersedes the image wait, as does disposal', async () => {
      for (const dispose of [false, true]) {
        const g = make(chained, { atLoad: false });
        await g.load();
        const done = vi.fn();
        void g.update().then(done);
        await tick(10);
        expect(done).not.toHaveBeenCalled();
        const next = dispose
          ? g.controller.dispose()
          : g.controller.playAction({});
        await tick();
        expect(done).toHaveBeenCalledWith({ statusCode: 200 });
        expect(await next).toMatchObject({ statusCode: 200 });
        expect(warnings).toEqual([]);
        if (!dispose) await g.controller.dispose();
      }
    });

    test('dispose during the image wait ends load with 409', async () => {
      const g = make(chained);
      const loading = g.load();
      await tick(100);
      const disposed = g.controller.dispose();
      await tick();
      expect(await loading).toMatchObject({ statusCode: 409 });
      await disposed;
      expect(warnings).toEqual([]);
    });

    test('the image bound does not cut short prepare or add a second wait', async () => {
      const g = make(chained, { atLoad: false, prepare: 3200 });
      await g.load();
      const done = vi.fn();
      void g.update().then(done);
      await tick(3100);
      expect(done).not.toHaveBeenCalled();
      await tick(100);
      expect(done).toHaveBeenCalledWith({ statusCode: 200 });
      expect(decodes).toEqual([]);
      expect(warnings).toEqual([]);
      await g.controller.dispose();
    });

    test('a preload that used the load budget gets no second warning', async () => {
      const g = make(chained, { budget: 250, preload: true });
      const done = vi.fn();
      void g.load().then(done);
      await tick(250);
      expect(done).toHaveBeenCalledWith({ statusCode: 200 });
      expect(decodes).toHaveLength(1);
      expect(warnings).toEqual([
        `Image ${url} not loaded within the load budget of 250 ms`,
      ]);
      await g.controller.dispose();
    });

    test('an on-air update adds no stage wait', async () => {
      const g = make(chained, { atLoad: false });
      await g.load();
      await g.controller.playAction({});
      const done = vi.fn();
      void g.update().then(done);
      await tick();
      expect(g.image.src).toBe(url);
      expect(done).toHaveBeenCalledWith({ statusCode: 200 });
      expect(decodes).toEqual([]);
      await g.controller.dispose();
    });
  });

test('a non-real-time load leaves the wait to the seek', async () => {
  const g = make(false);
  await g.load('non-realtime');
  expect(decodes).toEqual([]);
  await g.controller.dispose();
});
