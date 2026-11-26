import { defineGraphic, gdd } from '@taktful/schema';
import { gsap } from 'gsap';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type Graphic,
  ografElement,
  type OgrafElementConstructor,
  type OgrafGraphic,
  UnsupportedError,
  withResult,
  type AnimationHandle,
} from '@taktful/core';
import { gsapElement } from '../src/gsap.ts';

/** `result` in action return payloads, as the spec has it (ebu/ograf#82). */

const schema = gdd.object({ text: gdd.singleLine({ default: 'A' }) });
const load = { renderType: 'realtime', renderCharacteristics: {} } as const;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

let count = 0;
function create<D extends Parameters<typeof ografElement>[0]>(
  Element: OgrafElementConstructor<D>
): OgrafGraphic<D> {
  const tag = `result-${++count}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<D>;
  document.body.append(element);
  return element;
}

const done = (): AnimationHandle => ({
  finished: Promise.resolve(),
  finish() {},
});

function graphic(options: { stepCount?: number; hold?: number } = {}) {
  const descriptor = defineGraphic({
    id: 'result',
    name: 'Result',
    schema,
    stepCount: options.stepCount ?? 1,
    customActions: [
      { id: 'count', name: 'Count', schema: null },
      { id: 'pick', name: 'Pick', schema: null },
    ],
  });
  let graphic!: Graphic<typeof descriptor>;
  let counted = 0;
  const element = create(
    ografElement(descriptor, {
      url: 'https://x/r.mjs',
      setup(g) {
        graphic = g;
        return {
          take: () => {
            g.setResult({ shown: g.data.text });
            return done();
          },
          takeout: () => {
            g.setResult('out');
            return done();
          },
          update: (_prev, next) => ({
            in: () => {
              g.setResult({ now: next.text });
              return done();
            },
          }),
          hold: () => options.hold ?? 5000,
          actions: {
            count: () => {
              g.setResult({ counted: ++counted });
              return done();
            },
            pick: () => {
              g.setResult('ignored on a refusal');
              throw new UnsupportedError('Pick what?', 400, {
                allowed: ['a', 'b'],
              });
            },
          },
        };
      },
    })
  );
  return { element, graphic: () => graphic };
}

describe('result', () => {
  test('a custom action handler gives its action a result', async () => {
    const { element } = graphic();
    await element.load(load);
    expect(await element.customAction({ id: 'count', payload: null })).toEqual({
      statusCode: 200,
      result: { counted: 1 },
    });
    expect(await element.customAction({ id: 'count', payload: null })).toEqual({
      statusCode: 200,
      result: { counted: 2 },
    });
  });

  test('the lifecycle hooks give play, update and stop theirs', async () => {
    const { element } = graphic();
    await element.load(load);
    expect(await element.playAction({})).toEqual({
      statusCode: 200,
      currentStep: 0,
      result: { shown: 'A' },
    });
    expect(await element.updateAction({ data: { text: 'B' } })).toEqual({
      statusCode: 200,
      result: { now: 'B' },
    });
    expect(await element.stopAction({})).toEqual({
      statusCode: 200,
      result: 'out',
    });
  });

  test('no key when nothing set one, or when it was cleared', async () => {
    const { element } = graphic();
    await element.load(load);
    // Off air: no hook runs for a stop.
    expect(await element.stopAction({})).toEqual({ statusCode: 200 });
    await element.playAction({});
    const clearing = element.customAction({ id: 'count', payload: null });
    expect(await clearing).toMatchObject({ result: { counted: 1 } });
    expect(Object.keys((await element.updateAction({ data: {} }))!)).toEqual([
      'statusCode',
    ]);
  });

  test('a refusal carries its own result, not one set before it', async () => {
    const { element } = graphic();
    await element.load(load);
    expect(await element.customAction({ id: 'pick', payload: null })).toEqual({
      statusCode: 400,
      statusMessage: 'Pick what?',
      result: { allowed: ['a', 'b'] },
    });
  });

  test('a failure has no result, and recovery cannot set one', async () => {
    const descriptor = defineGraphic({ id: 'fails', name: 'F', schema });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/f.mjs',
        setup: (g) => ({
          take() {
            g.setResult('half way');
            throw new Error('broken');
          },
          render: () => g.setResult('from recovery'),
        }),
      })
    );
    await element.load(load);
    expect(await element.playAction({})).toEqual({
      statusCode: 500,
      statusMessage: 'broken',
    });
  });

  test('a call after the action ended warns and goes nowhere', async () => {
    const { element, graphic: controller } = graphic();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await element.load(load);
    controller().setResult('late');
    expect(warn).toHaveBeenCalledOnce();
    expect(await element.stopAction({})).toEqual({ statusCode: 200 });
  });

  test('the take-out after a hold gives no result to a later action', async () => {
    vi.useFakeTimers();
    const { element } = graphic({ stepCount: 0, hold: 100 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await element.load(load);
    await element.playAction({});
    await vi.advanceTimersByTimeAsync(200);
    expect(warn).not.toHaveBeenCalled();
    expect(await element.customAction({ id: 'count', payload: null })).toEqual({
      statusCode: 200,
      result: { counted: 1 },
    });
  });

  test('non-real time ignores results, silently', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-result',
      name: 'N',
      schema,
      supportsNonRealTime: true,
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/n.mjs',
        setup: (g) => ({
          rest: () => [[model, { v: 0 }]],
          take: () => {
            g.setResult('scheduled');
            return gsap.timeline().to(model, { v: 1, duration: 0.5 });
          },
        }),
      })
    );
    await element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await element.setActionsSchedule!({
      schedule: [{ timestamp: 0, action: { type: 'playAction', params: {} } }],
    });
    expect(await element.goToTime!({ timestamp: 1000 })).toEqual({
      statusCode: 200,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  test('withResult() for hand-written elements', () => {
    expect(withResult({ statusCode: 200 }, { a: 1 })).toEqual({
      statusCode: 200,
      result: { a: 1 },
    });
    expect(withResult({ statusCode: 200 }, undefined)).toEqual({
      statusCode: 200,
    });
  });

  test('a hook that returns a Promise fails clearly', async () => {
    const descriptor = defineGraphic({
      id: 'async',
      name: 'Async',
      schema,
      customActions: [{ id: 'ask', name: 'Ask', schema: null }],
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/a.mjs',
        setup: (g) => ({
          actions: {
            // Not allowed: the type says so, and so does the controller.
            ask: (async () => {
              g.setResult('later');
              return done();
            }) as never,
          },
        }),
      })
    );
    await element.load(load);
    const result = await element.customAction({ id: 'ask', payload: null });
    expect(result?.statusCode).toBe(500);
    expect(result?.statusMessage).toMatch(
      /returned a Promise: hooks are synchronous/
    );
  });
});
