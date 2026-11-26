import { describe, expect, test } from 'vitest';
import { defineGraphic, gdd } from '@taktful/schema';
import {
  createGraphic,
  forwardOgrafMethods,
  type OgrafMethod,
  type OgrafMethods,
} from '../src/create.ts';
import type { OgrafGraphic } from '../src/element.ts';
import type { PlayParams } from '../src/protocol.ts';

const schema = gdd.object({ text: gdd.singleLine({ default: 'A' }) });
const realTime = defineGraphic({ id: 'rt', name: 'RT', schema });
const nonRealTime = defineGraphic({
  id: 'nrt',
  name: 'NRT',
  schema,
  supportsNonRealTime: true,
});

const ALL: OgrafMethod[] = [
  'load',
  'dispose',
  'playAction',
  'stopAction',
  'updateAction',
  'customAction',
  'goToTime',
  'setActionsSchedule',
];

/** A stand-in controller that records each call and returns its own result. */
function recorder() {
  const calls: { name: string; params: unknown; self: unknown }[] = [];
  const results = new Map<string, Promise<unknown>>();
  const controller = Object.fromEntries(
    ALL.map((name) => {
      const result = Promise.resolve({ statusCode: 200, name });
      results.set(name, result);
      return [
        name,
        function (this: unknown, params: unknown) {
          calls.push({ name, params, self: this });
          return result;
        },
      ];
    })
  ) as unknown as OgrafMethods;
  return { controller, calls, results };
}

const realtime = {
  renderType: 'realtime',
  renderCharacteristics: { resolution: { width: 1920, height: 1080 } },
} as const;

let count = 0;
function make<T extends HTMLElement>(Class: new () => T): T {
  const tag = `forward-${++count}`;
  customElements.define(tag, Class);
  return document.createElement(tag) as T;
}

describe('forwardOgrafMethods', () => {
  test('hands each method its params and returns its result', async () => {
    const { controller, calls, results } = recorder();
    interface Box extends OgrafGraphic<typeof nonRealTime> {}
    class Box extends HTMLElement {
      readonly #graphic = controller;
      static {
        forwardOgrafMethods(this, nonRealTime, (box) => box.#graphic);
      }
    }
    const box = make(Box);
    const params: Record<OgrafMethod, object> = {
      load: { data: { text: 'B' }, ...realtime },
      dispose: {},
      playAction: { delta: 1 },
      stopAction: { skipAnimation: true },
      updateAction: { data: { text: 'C' } },
      customAction: { id: 'x', payload: null },
      goToTime: { timestamp: 10 },
      setActionsSchedule: { schedule: [] },
    };
    for (const name of ALL) {
      const call = box[name] as (p: object) => Promise<unknown>;
      expect(call.call(box, params[name]), name).toBe(results.get(name));
      expect(calls.at(-1), name).toEqual({
        name,
        params: params[name],
        self: controller,
      });
      // The same object, not a copy.
      expect(calls.at(-1)!.params, name).toBe(params[name]);
    }
    expect(calls).toHaveLength(8);
    await Promise.all(results.values());
  });

  test('writes the methods as a class would: named, not enumerable', () => {
    class Box extends HTMLElement {
      static {
        forwardOgrafMethods(this, nonRealTime, () => recorder().controller);
      }
    }
    for (const name of ALL) {
      const property = Object.getOwnPropertyDescriptor(Box.prototype, name);
      expect(property, name).toMatchObject({
        writable: true,
        enumerable: false,
        configurable: true,
      });
      expect((property!.value as () => void).name).toBe(name);
    }
    expect(Object.keys(Box.prototype)).toEqual([]);
  });

  test('leaves out goToTime and setActionsSchedule for a real-time graphic', () => {
    class Box extends HTMLElement {
      static {
        forwardOgrafMethods(this, realTime, () => recorder().controller);
      }
    }
    const own = Object.getOwnPropertyNames(Box.prototype).sort();
    expect(own).toEqual(
      [
        'constructor',
        'load',
        'dispose',
        'playAction',
        'stopAction',
        'updateAction',
        'customAction',
      ].sort()
    );
    expect('goToTime' in make(Box)).toBe(false);
  });

  test('keeps a method the class writes itself', async () => {
    const { controller, calls } = recorder();
    interface Box extends OgrafGraphic<typeof realTime> {}
    class Box extends HTMLElement {
      readonly #graphic = controller;
      log: string[] = [];
      playAction(params: PlayParams) {
        this.log.push('play');
        return this.#graphic.playAction(params);
      }
      static {
        forwardOgrafMethods(this, realTime, (box) => box.#graphic);
      }
    }
    const box = make(Box);
    await box.playAction({});
    expect(box.log).toEqual(['play']);
    expect(calls.map((c) => c.name)).toEqual(['playAction']);
  });

  test('forwards to a real controller', async () => {
    interface Box extends OgrafGraphic<typeof realTime> {}
    class Box extends HTMLElement {
      readonly #graphic = createGraphic(this, realTime, {
        url: 'https://x/rt.mjs',
        setup: () => ({}),
      });
      get text(): string {
        return this.#graphic.data.text;
      }
      static {
        forwardOgrafMethods(this, realTime, (box) => box.#graphic);
      }
    }
    const box = make(Box);
    document.body.append(box);
    expect((await box.load({ data: {}, ...realtime }))?.statusCode).toBe(200);
    expect(await box.playAction({})).toMatchObject({
      statusCode: 200,
      currentStep: 0,
    });
    expect(await box.updateAction({ data: { text: 'B' } })).toMatchObject({
      statusCode: 200,
    });
    expect(box.text).toBe('B');
    expect((await box.dispose({})).statusCode).toBe(200);
    box.remove();
  });

  test('types the methods from the descriptor', () => {
    interface Box extends OgrafGraphic<typeof realTime> {}
    class Box extends HTMLElement {
      static {
        forwardOgrafMethods(this, realTime, () => recorder().controller);
      }
    }
    const checks = (box: Box) => {
      void box.updateAction({ data: { text: 'A' } });
      // @ts-expect-error: not a field of the data
      void box.updateAction({ data: { txet: 'A' } });
      // @ts-expect-error: a real-time graphic has no goToTime()
      void box.goToTime({ timestamp: 0 });
      const element: OgrafGraphic<typeof realTime> = box;
      return element;
    };
    expect(checks).toBeTypeOf('function');
    // The controller must have the methods.
    class Bad extends HTMLElement {
      static {
        // @ts-expect-error: not a controller
        forwardOgrafMethods(this, realTime, () => ({ load() {} }));
      }
    }
    expect(Bad).toBeTypeOf('function');
  });
});
