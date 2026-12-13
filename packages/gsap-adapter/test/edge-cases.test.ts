import { defineGraphic, gdd } from '@taktful/schema';
import { gsap } from 'gsap';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type Graphic,
  type GraphicController,
  createGraphic,
  elementOf,
  ografElement,
  type GraphicOptions,
  type OgrafElementConstructor,
  type OgrafGraphic,
  UnsupportedError,
  type ReturnPayload,
  type ScheduledAction,
  type AnimationHandle,
} from '@taktful/core';
import { gsapElement } from '../src/gsap.ts';

/** Edge cases found in review: states, refusals, schedules. */

const schema = gdd.object({ text: gdd.singleLine({ default: 'Hello' }) });
const load = { renderType: 'realtime', renderCharacteristics: {} } as const;
const nonRealTime = {
  renderType: 'non-realtime',
  renderCharacteristics: {},
} as const;

let count = 0;
function create<D extends Parameters<typeof ografElement>[0]>(
  Element: OgrafElementConstructor<D>
): OgrafGraphic<D> {
  const tag = `edge-${++count}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<D>;
  document.body.append(element);
  return element;
}

/** An animation that ends when the test says, or at once. */
const handle = (log: string[], name: string, ms = 0): AnimationHandle => {
  log.push(name);
  let end!: () => void;
  const finished = new Promise<void>((resolve) => {
    end = resolve;
    if (ms > 0) setTimeout(resolve, ms);
    else resolve();
  });
  return { finished, finish: end };
};

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('states', () => {
  test('a second load() while the first runs is refused; setup() runs once', async () => {
    const descriptor = defineGraphic({ id: 'twice', name: 'Twice', schema });
    let setups = 0;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/t.mjs',
        setup: () => {
          setups++;
          return { build: () => gate };
        },
      })
    );
    const first = element.load(load);
    expect(await element.load(load)).toEqual({
      statusCode: 409,
      statusMessage: 'Already loading',
    });
    open();
    expect(await first).toEqual({ statusCode: 200 });
    expect(setups).toBe(1);
  });

  test('a second dispose() resolves when the first has torn down', async () => {
    const descriptor = defineGraphic({ id: 'dispose', name: 'D', schema });
    const log: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/d.mjs',
        setup: () => ({
          teardown: async () => {
            await gate;
            log.push('teardown');
          },
        }),
      })
    );
    await element.load(load);
    const first = element.dispose({});
    const second = element.dispose({}).then(() => log.push('second'));
    open();
    await Promise.all([first, second]);
    expect(log).toEqual(['teardown', 'second']);
  });

  test('an unknown renderType fails load() with 400', async () => {
    const descriptor = defineGraphic({ id: 'type', name: 'T', schema });
    const element = create(
      ografElement(descriptor, { url: 'https://x/t.mjs', setup: () => ({}) })
    );
    const result = await element.load({
      renderType: 'sometimes' as never,
      renderCharacteristics: {},
    });
    expect(result).toEqual({
      statusCode: 400,
      statusMessage: 'Unknown renderType "sometimes"',
    });
  });

  test('calls without params are answered, not thrown', async () => {
    const descriptor = defineGraphic({
      id: 'bare',
      name: 'Bare',
      schema,
      supportsNonRealTime: true,
    });
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/b.mjs',
        setup: () => ({ seek() {} }),
      })
    ) as unknown as Record<
      string,
      (params?: unknown) => Promise<ReturnPayload>
    >;
    await element.load!(load);
    expect((await element.updateAction!()).statusCode).toBe(200);
    expect((await element.customAction!()).statusCode).toBe(400);
    expect((await element.goToTime!()).statusCode).toBe(409);
  });
});

describe('refusals', () => {
  test('a take refused after an update took the graphic out goes off air', async () => {
    const descriptor = defineGraphic({ id: 'retake', name: 'Retake', schema });
    const log: string[] = [];
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/r.mjs',
        setup(g) {
          graphic = g;
          return {
            render: (data) => void log.push(`render ${data.text}`),
            take(_step, data) {
              if (!data.text) throw new UnsupportedError('No text');
              return handle(log, 'take');
            },
            takeout: () => handle(log, 'takeout'),
          };
        },
      })
    );
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    log.length = 0;
    expect(await element.updateAction({ data: { text: '' } })).toEqual({
      statusCode: 400,
      statusMessage: 'No text',
    });
    expect(log).toEqual(['takeout', 'render ', 'render Hello']);
    expect(graphic.onAir).toBe(false);
    expect(graphic.currentStep).toBeUndefined();
    expect(graphic.data.text).toBe('Hello');
    // Played again, it takes in.
    await element.playAction({ skipAnimation: true });
    expect(log.at(-1)).toBe('take');
  });

  test('a prepare that rejects because it was superseded is not a failure', async () => {
    const descriptor = defineGraphic({ id: 'abort', name: 'Abort', schema });
    const log: string[] = [];
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/a.mjs',
        setup(g) {
          graphic = g;
          return {
            prepare: (data, signal) =>
              new Promise<string>((resolve, reject) => {
                if (data.text !== 'slow') return resolve(data.text);
                // As fetch(url, { signal }) does.
                const abort = () =>
                  reject(new DOMException('Aborted', 'AbortError'));
                if (signal.aborted) abort();
                signal.addEventListener('abort', abort);
              }),
            render: (data) => void log.push(`render ${data.text}`),
            take: () => handle(log, 'take'),
            update: () => ({}),
            recover: () => void log.push('recover'),
          };
        },
      })
    );
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const slow = element.updateAction({ data: { text: 'slow' } });
    const next = element.updateAction({ data: { text: 'next' } });
    expect(await slow).toEqual({ statusCode: 200 });
    expect(await next).toEqual({ statusCode: 200 });
    expect(log).not.toContain('recover');
    expect(graphic.onAir).toBe(true);
    expect(graphic.data.text).toBe('next');
  });

  test('a payload that is not an object is refused, not replaced', async () => {
    const descriptor = defineGraphic({
      id: 'payload',
      name: 'Payload',
      schema,
      customActions: [
        {
          id: 'celebrate',
          name: 'Celebrate',
          schema: gdd.object({
            team: gdd.select(['home', 'away'], { default: 'home' }),
          }),
        },
      ],
    });
    const log: string[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/p.mjs',
        setup: () => ({
          actions: { celebrate: ({ team }) => handle(log, team) },
        }),
      })
    );
    await element.load(load);
    expect(
      await element.customAction({ id: 'celebrate', payload: 42 })
    ).toEqual({ statusCode: 400, statusMessage: 'payload must be an object' });
    expect(
      (await element.customAction({ id: 'celebrate', payload: ['away'] }))
        ?.statusCode
    ).toBe(400);
    expect(
      await element.customAction({ id: 'celebrate', payload: null })
    ).toEqual({ statusCode: 200 });
    expect(log).toEqual(['home']);
  });

  test('a refused custom action does not cut the running animation short', async () => {
    const descriptor = defineGraphic({ id: 'cut', name: 'Cut', schema });
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/c.mjs',
        setup: () => ({ take: () => handle([], 'take', 200) }),
      })
    );
    await element.load(load);
    const started = Date.now();
    const play = element.playAction({});
    await element.customAction({ id: 'nope', payload: null });
    await play;
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
  });

  test('a stop whose takeout refuses keeps the auto-out deadline', async () => {
    vi.useFakeTimers();
    const descriptor = defineGraphic({
      id: 'stay',
      name: 'Stay',
      schema,
      stepCount: 0,
    });
    const log: string[] = [];
    let refuse = true;
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/s.mjs',
        setup(g) {
          graphic = g;
          return {
            take: () => handle(log, 'take'),
            takeout() {
              if (refuse) throw new UnsupportedError('Not now');
              return handle(log, 'takeout');
            },
            hold: () => 1000,
          };
        },
      })
    );
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    expect((await element.stopAction({}))?.statusCode).toBe(400);
    refuse = false;
    await vi.advanceTimersByTimeAsync(1100);
    await vi.waitFor(() => expect(graphic.onAir).toBe(false));
    expect(log).toEqual(['take', 'takeout']);
  });

  test('hold() of Infinity means no auto-out', async () => {
    vi.useFakeTimers();
    const descriptor = defineGraphic({
      id: 'forever',
      name: 'Forever',
      schema,
      stepCount: 0,
    });
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/f.mjs',
        setup(g) {
          graphic = g;
          return { hold: () => Infinity };
        },
      })
    );
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(graphic.onAir).toBe(true);
  });

  test('after a failure, an animation whose cancel() throws does not stop the reset', async () => {
    const descriptor = defineGraphic({
      id: 'edge-cancel-throws',
      name: 'Cancel throws',
      schema,
      customActions: [{ id: 'fail', name: 'Fail', schema: null }],
    });
    const log: string[] = [];
    const throwing = (name: string): AnimationHandle => ({
      finished: new Promise(() => {}),
      finish() {},
      cancel() {
        log.push(`cancel ${name}`);
        throw new Error(`${name} cannot cancel`);
      },
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/e.mjs',
        setup: () => ({
          reset: () => void log.push('reset'),
          recover: () => void log.push('recover'),
          take: () => handle(log, 'take'),
          whileOnAir: () => throwing('loop'),
          actions: {
            fail: () => {
              throw new Error('the action fails');
            },
          },
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    log.length = 0;
    expect(
      await element.customAction({ id: 'fail', payload: null })
    ).toMatchObject({
      statusCode: 500,
    });
    expect(log).toEqual(['cancel loop', 'reset', 'recover']);
    expect(errors).toHaveBeenCalledWith(new Error('loop cannot cancel'));
    errors.mockRestore();
  });

  test('a stepCount 0 play again refused after its takeout is left off air, as documented', async () => {
    const descriptor = defineGraphic({
      id: 'edge-replay-refused',
      name: 'Replay refused',
      schema,
      stepCount: 0,
    });
    const log: string[] = [];
    let plays = 0;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/e.mjs',
        setup: () => ({
          reset: () => void log.push('reset'),
          hold: () => Infinity,
          take: () => {
            if (++plays > 1) throw new UnsupportedError('once only');
            return handle(log, 'take');
          },
          takeout: () => handle(log, 'takeout'),
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    log.length = 0;
    expect(await element.playAction({})).toMatchObject({
      statusCode: 400,
      statusMessage: 'once only',
    });
    expect(log).toEqual(['takeout', 'reset']);
  });

  test('a loop whose promise rejects is a failure, reported, not left unhandled', async () => {
    const descriptor = defineGraphic({
      id: 'edge-loop-rejects',
      name: 'Loop rejects',
      schema,
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail!: (error: Error) => void;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/e.mjs',
        setup: () => ({
          take: () => handle([], 'take'),
          whileOnAir: () => ({
            finished: new Promise<void>((_, reject) => (fail = reject)),
            finish() {},
          }),
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    fail(new Error('loop broke'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    // (Vitest fails the run on an unhandled rejection.)
    expect(errors).toHaveBeenCalledWith(new Error('loop broke'));
    // Off air (loop-failure.test.ts has the rest), and plays again.
    expect(await element.playAction({})).toMatchObject({ statusCode: 200 });
    errors.mockRestore();
  });

  test('an in-place update starts a loop the new data asks for', async () => {
    const descriptor = defineGraphic({
      id: 'edge-loop-on-update',
      name: 'Loop on update',
      schema,
    });
    const log: string[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/e.mjs',
        setup: () => ({
          take: () => handle(log, 'take'),
          update: () => ({}),
          whileOnAir: (data) =>
            data.text === 'live' ? handle(log, 'loop', 60_000) : undefined,
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    expect(log).toEqual(['take']);
    await element.updateAction({ data: { text: 'live' } });
    expect(log).toEqual(['take', 'loop']);
  });

  test('a whileOnAir() that refuses after an in-place update is a failure, as after a take', async () => {
    const descriptor = defineGraphic({
      id: 'edge-loop-refuses-on-update',
      name: 'Loop refuses',
      schema,
    });
    const log: string[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/e.mjs',
        setup: () => ({
          recover: () => void log.push('recover'),
          take: () => handle([], 'take'),
          update: () => ({}),
          whileOnAir: (data) => {
            if (data.text === 'no') throw new UnsupportedError('No loop');
            return undefined;
          },
        }),
      })
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await element.load(load);
    await element.playAction({});
    expect(await element.updateAction({ data: { text: 'no' } })).toMatchObject({
      statusCode: 500,
      statusMessage: expect.stringMatching(/whileOnAir\(\) refused: No loop/),
    });
    expect(log).toEqual(['recover']);
  });

  test('a loop that rejects when the controller cancels it is not reported', async () => {
    const descriptor = defineGraphic({
      id: 'edge-loop-abort',
      name: 'Loop abort',
      schema,
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/e.mjs',
        setup: () => ({
          take: () => handle([], 'take'),
          whileOnAir: () => {
            let reject!: (error: Error) => void;
            const finished = new Promise<void>((_, r) => (reject = r));
            // As a handle passing a Web Animation's promise on does.
            return {
              finished,
              finish() {},
              cancel: () => reject(new DOMException('Cancelled', 'AbortError')),
            };
          },
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    await element.stopAction({});
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  test('dispose() while load() prepares: the load data is not drawn after it', async () => {
    const descriptor = defineGraphic({
      id: 'edge-dispose-in-prepare',
      name: 'Dispose in prepare',
      schema,
    });
    let release!: () => void;
    let renders = 0;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/e.mjs',
        setup: () => ({
          prepare: () => new Promise<void>((r) => (release = () => r())),
          render: () => void renders++,
        }),
      })
    );
    const loading = element.load(load);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const disposed = element.dispose({});
    release();
    expect(await loading).toMatchObject({ statusCode: 409 });
    await disposed;
    expect(renders).toBe(0);
  });

  test('dispose() while build() runs, without a prepare: nothing is drawn after it', async () => {
    const descriptor = defineGraphic({
      id: 'edge-dispose-in-build',
      name: 'Dispose in build',
      schema,
    });
    let release!: () => void;
    let renders = 0;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/e.mjs',
        setup: () => ({
          build: () => new Promise<void>((r) => (release = () => r())),
          render: () => void renders++,
        }),
      })
    );
    const loading = element.load(load);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const disposed = element.dispose({});
    release();
    expect(await loading).toMatchObject({ statusCode: 409 });
    await disposed;
    expect(renders).toBe(0);
  });

  test('whileOnAir returning null starts no loop', async () => {
    const descriptor = defineGraphic({ id: 'null', name: 'Null', schema });
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/n.mjs',
        setup: () => ({ whileOnAir: () => null as never }),
      })
    );
    await element.load(load);
    expect(await element.playAction({})).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
  });

  test('the recover hook runs even when reset() throws', async () => {
    const descriptor = defineGraphic({ id: 'rec', name: 'Rec', schema });
    const log: string[] = [];
    let broken = false;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/r.mjs',
        setup: () => ({
          reset() {
            if (broken) throw new Error('reset broke');
          },
          take() {
            broken = true;
            throw new Error('take broke');
          },
          recover: () => void log.push('recover'),
        }),
      })
    );
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await element.load(load);
    expect((await element.playAction({}))?.statusCode).toBe(500);
    expect(log).toEqual(['recover']);
    errors.mockRestore();
  });
});

describe('schedules', () => {
  const at = (
    timestamp: number,
    type: 'playAction' | 'stopAction',
    params = {}
  ): ScheduledAction =>
    ({ timestamp, action: { type, params } }) as ScheduledAction;

  /** A GSAP graphic tweening `model.v`, take 0.5 s, takeout 0.4 s. */
  function gsapGraphic(
    hooks: Partial<Parameters<typeof gsapElement>[1]['setup']> | object = {},
    stepCount = 1
  ) {
    const descriptor = defineGraphic({
      id: 'sched',
      name: 'Sched',
      schema,
      stepCount,
      supportsNonRealTime: true,
    });
    const model = { v: 0, shown: 1 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/s.mjs',
        setup: () => ({
          rest: () => [[model, { v: 0 }]],
          take: () =>
            gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' }),
          takeout: () =>
            gsap.timeline().to(model, { v: 0.5, duration: 0.4, ease: 'none' }),
          ...(hooks as object),
        }),
      })
    );
    return { element, model };
  }

  test('an action skipped at a time shows its end at exactly that time', async () => {
    const { element, model } = gsapGraphic();
    await element.load(nonRealTime);
    await element.setActionsSchedule({
      schedule: [at(0, 'playAction', { skipAnimation: true })],
    });
    await element.goToTime({ timestamp: 0 });
    expect(model.v).toBeCloseTo(1, 3);
  });

  test('a reset() hook is the rest state after a scheduled takeout', async () => {
    const { element, model } = gsapGraphic({
      rest: undefined,
      reset: () => {
        model.v = 0;
        model.shown = 0;
      },
      take: () =>
        gsap
          .timeline()
          .set(model, { shown: 1 })
          .to(model, { v: 1, duration: 0.5, ease: 'none' }),
    });
    await element.load(nonRealTime);
    await element.setActionsSchedule({
      schedule: [at(0, 'playAction'), at(1000, 'stopAction')],
    });
    await element.goToTime({ timestamp: 1200 });
    expect(model.shown).toBe(1);
    await element.goToTime({ timestamp: 2000 });
    expect([model.v, model.shown]).toEqual([0, 0]);
  });

  test('a stepCount 0 replay whose takeout refuses places no take', async () => {
    const descriptor = defineGraphic({
      id: 'replay',
      name: 'Replay',
      schema,
      stepCount: 0,
      supportsNonRealTime: true,
    });
    // The controller itself, to read its plan.
    let graphic!: GraphicController<typeof descriptor>;
    const element = create(
      elementOf(
        descriptor,
        (host) =>
          (graphic = createGraphic(host, descriptor, {
            url: 'https://x/r.mjs',
            setup: () => ({
              seek() {},
              take: () => undefined,
              takeout() {
                throw new UnsupportedError('Stays');
              },
              hold: () => 10_000,
            }),
          }))
      )
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule({
      schedule: [at(0, 'playAction'), at(1000, 'playAction')],
    });
    const plan = graphic.planned({ take: 100, takeout: () => null });
    expect(plan.segments.map((s) => s.kind)).toEqual(['take']);
  });

  test('a non-real-time GSAP graphic with whileOnAir and no seek fails to load', async () => {
    const { element } = gsapGraphic({
      whileOnAir: () => gsap.timeline({ repeat: -1 }),
    });
    expect((await element.load(load))?.statusMessage).toMatch(
      /whileOnAir\(\) is real time only/
    );
  });

  test('a schedule whose prepare throws leaves the schedule before', async () => {
    const descriptor = defineGraphic({
      id: 'prep',
      name: 'Prep',
      schema,
      supportsNonRealTime: true,
    });
    let graphic!: Graphic<typeof descriptor>;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const options: GraphicOptions<typeof descriptor, string> = {
      url: 'https://x/p.mjs',
      setup(g) {
        graphic = g;
        return {
          seek() {},
          prepare(data) {
            if (data.text === 'bad') throw new Error('Cannot prepare');
            return data.text;
          },
        };
      },
    };
    const host = document.createElement('div');
    const controller = createGraphic(host, descriptor, options);
    await controller.load(nonRealTime);
    await controller.setActionsSchedule({ schedule: [at(0, 'playAction')] });
    await expect(
      controller.setActionsSchedule({
        schedule: [
          {
            timestamp: 500,
            action: { type: 'updateAction', params: { data: { text: 'bad' } } },
          },
        ],
      })
    ).rejects.toThrow('Cannot prepare');
    expect(graphic.scheduled.map((e) => e.action.type)).toEqual(['playAction']);
    errors.mockRestore();
  });
});

describe('round 2', () => {
  const at = (
    timestamp: number,
    type: 'playAction' | 'stopAction',
    params = {}
  ): ScheduledAction =>
    ({ timestamp, action: { type, params } }) as ScheduledAction;

  /** A handle that records whether it was cut short. */
  const tracked = (log: string[], name: string, ms: number) => {
    log.push(name);
    let end!: () => void;
    const finished = new Promise<void>((resolve) => {
      end = resolve;
      setTimeout(resolve, ms);
    });
    return {
      finished,
      finish: () => {
        log.push(`${name} cut`);
        end();
      },
    } satisfies AnimationHandle;
  };

  test.each(['retake', 'in place'] as const)(
    'a prepare that refuses during an on-air update (%s) goes off air',
    async (kind) => {
      const descriptor = defineGraphic({ id: 'prep-r', name: 'P', schema });
      const log: string[] = [];
      let graphic!: Graphic<typeof descriptor>;
      const element = create(
        ografElement(descriptor, {
          url: 'https://x/p.mjs',
          setup(g) {
            graphic = g;
            return {
              prepare(data) {
                if (data.text === 'bad')
                  throw new UnsupportedError('Bad image');
                return data.text;
              },
              render: (data) => void log.push(`render ${data.text}`),
              take: () => handle(log, 'take'),
              takeout: () => handle(log, 'takeout', 300),
              update: () =>
                kind === 'in place'
                  ? { out: () => handle(log, 'out', 300) }
                  : undefined,
            };
          },
        })
      );
      await element.load(load);
      await element.playAction({ skipAnimation: true });
      log.length = 0;
      expect(await element.updateAction({ data: { text: 'bad' } })).toEqual({
        statusCode: 400,
        statusMessage: 'Bad image',
      });
      expect(log).toEqual([
        kind === 'retake' ? 'takeout' : 'out',
        'render Hello',
      ]);
      expect(graphic.onAir).toBe(false);
      expect(graphic.data.text).toBe('Hello');
    }
  );

  test('a prepare that refuses before anything moved changes nothing', async () => {
    const descriptor = defineGraphic({ id: 'prep-n', name: 'P', schema });
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/p.mjs',
        setup(g) {
          graphic = g;
          return {
            prepare(data) {
              if (data.text === 'bad') throw new UnsupportedError('Bad image');
              return data.text;
            },
            // In place, with nothing to animate out.
            update: () => ({}),
          };
        },
      })
    );
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    expect(
      (await element.updateAction({ data: { text: 'bad' } }))?.statusCode
    ).toBe(400);
    expect(graphic.onAir).toBe(true);
  });

  test('the auto-out does not cut short an action queued before it', async () => {
    const descriptor = defineGraphic({
      id: 'auto-q',
      name: 'A',
      schema,
      stepCount: 0,
    });
    const log: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/a.mjs',
        setup: () => ({
          async prepare(data) {
            if (data.text === 'slow') await gate;
          },
          take: () => tracked(log, 'take', 50),
          takeout: () => tracked(log, 'takeout', 50),
          update: () => ({}),
          hold: () => 30,
        }),
      })
    );
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    log.length = 0;
    const update = element.updateAction({ data: { text: 'slow' } });
    const replay = element.playAction({});
    // The deadline passes while both wait; its take-out queues behind them.
    await new Promise((resolve) => setTimeout(resolve, 60));
    open();
    await Promise.all([update, replay]);
    expect(log.filter((l) => l.endsWith(' cut'))).toEqual([]);
  });

  test('schedule entries without params or a timestamp', async () => {
    const descriptor = defineGraphic({
      id: 'entries',
      name: 'E',
      schema,
      supportsNonRealTime: true,
    });
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/e.mjs',
        setup(g) {
          graphic = g;
          // Reads the plan, which reads every entry's params.
          return { seek: (ms) => void g.stateAt(ms, { take: 100 }) };
        },
      })
    );
    await element.load(nonRealTime);
    const result = (await element.setActionsSchedule({
      schedule: [
        { timestamp: 0, action: { type: 'playAction' } },
        { timestamp: NaN, action: { type: 'stopAction', params: {} } },
        { timestamp: 500, action: { type: 'stopAction' } },
      ] as never,
    })) as { v_problems?: string[] };
    expect(result.v_problems).toEqual([
      expect.stringMatching(/without a timestamp/),
    ]);
    expect(graphic.scheduled.map((e) => e.timestamp)).toEqual([0, 500]);
    expect((await element.goToTime({ timestamp: 1000 }))?.statusCode).toBe(200);
  });

  test('a schedule whose redraw fails leaves the schedule before', async () => {
    const descriptor = defineGraphic({
      id: 'redraw',
      name: 'R',
      schema,
      supportsNonRealTime: true,
    });
    let graphic!: Graphic<typeof descriptor>;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/r.mjs',
        setup(g) {
          graphic = g;
          return {
            seek() {
              if (g.scheduled.length > 1) throw new Error('Cannot draw');
            },
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule({ schedule: [at(0, 'playAction')] });
    await element.goToTime({ timestamp: 100 });
    await expect(
      element.setActionsSchedule({
        schedule: [at(0, 'playAction'), at(50, 'stopAction')],
      })
    ).rejects.toThrow('Cannot draw');
    expect(graphic.scheduled).toHaveLength(1);
    expect((await element.goToTime({ timestamp: 200 }))?.statusCode).toBe(200);
    errors.mockRestore();
  });

  describe('GSAP timelines', () => {
    function gsapOne(hooks: object) {
      const descriptor = defineGraphic({
        id: 'tl',
        name: 'TL',
        schema,
        supportsNonRealTime: true,
        customActions: [{ id: 'flash', name: 'Flash', schema: null }],
      });
      const model = { v: 0, f: 0 };
      const element = create(
        gsapElement(descriptor, {
          url: 'https://x/t.mjs',
          setup: () => ({
            rest: () => [[model, { v: 0 }]],
            take: () =>
              gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' }),
            takeout: () =>
              gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' }),
            actions: {
              flash: () =>
                // GSAP never resolves this one when finished early.
                gsap
                  .timeline({ repeat: 1 })
                  .to(model, { f: 1, duration: 0.3, ease: 'none' }),
            },
            ...hooks,
          }),
        })
      );
      return { element, model };
    }

    test('skipAnimation finishes a repeating timeline, every repeat', async () => {
      const { element, model } = gsapOne({});
      await element.load(load);
      await element.playAction({ skipAnimation: true });
      const result = await Promise.race([
        element.customAction({
          id: 'flash',
          payload: null,
          skipAnimation: true,
        }),
        new Promise((resolve) => setTimeout(() => resolve('hung'), 150)),
      ]);
      expect(result).toEqual({ statusCode: 200 });
      expect(model.f).toBe(1);
    });

    test('a repeating timeline cut short by a newer action resolves', async () => {
      const { element, model } = gsapOne({});
      await element.load(load);
      await element.playAction({ skipAnimation: true });
      const flash = element.customAction({ id: 'flash', payload: null });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const stop = element.stopAction({ skipAnimation: true });
      const result = await Promise.race([
        Promise.all([flash, stop]),
        new Promise((resolve) => setTimeout(() => resolve('hung'), 300)),
      ]);
      expect(result).toEqual([{ statusCode: 200 }, { statusCode: 200 }]);
      expect(model.f).toBe(1);
    });

    test('a paused timeline plays in non-real time too', async () => {
      const { element, model } = gsapOne({
        take: () =>
          gsap
            .timeline({ paused: true })
            .to(model, { v: 1, duration: 0.5, ease: 'none' }),
      });
      await element.load(nonRealTime);
      await element.setActionsSchedule({ schedule: [at(0, 'playAction')] });
      await element.goToTime({ timestamp: 1000 });
      expect(model.v).toBeCloseTo(1, 3);
    });

    test('a skipped action of any length shows its end at its time', async () => {
      const { element, model } = gsapOne({
        take: () =>
          gsap.timeline().to(model, { v: 1, duration: 20, ease: 'none' }),
      });
      await element.load(nonRealTime);
      await element.setActionsSchedule({
        schedule: [at(0, 'playAction', { skipAnimation: true })],
      });
      await element.goToTime({ timestamp: 0 });
      expect(model.v).toBeCloseTo(1, 3);
    });

    test('a repeating timeline takes its whole length in a schedule', async () => {
      const { element, model } = gsapOne({});
      await element.load(nonRealTime);
      await element.setActionsSchedule({
        schedule: [
          at(0, 'playAction'),
          {
            timestamp: 1000,
            action: {
              type: 'customAction',
              params: { id: 'flash', payload: null },
            },
          },
          // Inside the flash and its repeat (1000-1600): waits for them.
          at(1150, 'stopAction'),
        ],
      });
      await element.goToTime({ timestamp: 1500 });
      expect(model.v).toBeCloseTo(1, 3);
      await element.goToTime({ timestamp: 1800 });
      expect(model.v).toBeCloseTo(0.5, 3);
    });
  });
});

describe("setActionsSchedule's result, as the spec has it", () => {
  test('undefined when set; a rejection when it cannot be', async () => {
    const descriptor = defineGraphic({
      id: 'empty-payload',
      name: 'E',
      schema,
      supportsNonRealTime: true,
    });
    const options = { url: 'https://x/e.mjs', setup: () => ({ seek() {} }) };
    const nrt = create(ografElement(descriptor, options));
    await nrt.load(nonRealTime);
    expect(
      await nrt.setActionsSchedule({
        schedule: [
          { timestamp: 0, action: { type: 'playAction', params: {} } },
        ],
      })
    ).toBeUndefined();
    const rt = create(ografElement(descriptor, options));
    await rt.load(load);
    await expect(rt.setActionsSchedule({ schedule: [] })).rejects.toThrow(
      'Rendering real-time'
    );
  });
});

describe("playAction's currentStep, always there", () => {
  test('a refused or failed play says where it left the graphic', async () => {
    const descriptor = defineGraphic({ id: 'step', name: 'S', schema });
    let refuse = false;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/s.mjs',
        setup: () => ({
          take() {
            if (refuse) throw new UnsupportedError('Not now');
            return undefined;
          },
          takeout() {
            throw new Error('broken');
          },
        }),
      })
    );
    // Before load: refused, nowhere.
    expect(await element.playAction({})).toEqual({
      statusCode: 409,
      statusMessage: 'load() has not been called',
      currentStep: undefined,
    });
    await element.load(load);
    refuse = true;
    expect(await element.playAction({})).toEqual({
      statusCode: 400,
      statusMessage: 'Not now',
      currentStep: undefined,
    });
    refuse = false;
    expect(await element.playAction({})).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
    // The takeout fails: off air.
    const failed = await element.playAction({});
    expect(failed).toHaveProperty('statusCode', 500);
    expect(failed).toHaveProperty('currentStep', undefined);
    errors.mockRestore();
  });
});

describe('review: moot 2, round 1 (controller)', () => {
  test('an async render() fails load clearly', async () => {
    const descriptor = defineGraphic({ id: 'async-render', name: 'A', schema });
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/a.mjs',
        setup: () => ({ async render() {} }),
      })
    );
    const loaded = await element.load(load);
    expect(loaded?.statusCode).toBe(500);
    expect(loaded?.statusMessage).toMatch(
      /render\(\) of "async-render" returned a Promise/
    );
  });

  test("a superseded prepare's result is not used, nor waited for", async () => {
    const descriptor = defineGraphic({ id: 'superseded', name: 'S', schema });
    const rendered: unknown[] = [];
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/s.mjs',
        setup(g) {
          graphic = g;
          return {
            // A preload that resolves false when cut short, as preloadImage
            // does, and one that never settles.
            prepare: (data, signal) =>
              data.text === 'never'
                ? new Promise(() => {})
                : new Promise((resolve) => {
                    if (signal.aborted) resolve(false);
                    signal.addEventListener('abort', () => resolve(false));
                    setTimeout(() => resolve(true), 50);
                  }),
            render: (_data, prepared) => void rendered.push(prepared),
          };
        },
      })
    );
    await element.load(load);
    rendered.length = 0;
    // An update, and a play right behind it.
    const updated = element.updateAction({ data: { text: 'B' } });
    const played = element.playAction({ skipAnimation: true });
    await Promise.all([updated, played]);
    // The update renders without the cut-short preload (not as failed);
    // the play then prepares the data on air and renders it again.
    expect(rendered).toEqual([undefined, true]);
    // A prepare that never settles holds up neither a stop nor dispose.
    void element.updateAction({ data: { text: 'never' } });
    // A wait on the prepare never ends; the bound leaves room for a
    // loaded machine (issue 1, item 218).
    const started = Date.now();
    await element.stopAction({ skipAnimation: true });
    expect(Date.now() - started).toBeLessThan(2000);
    void element.updateAction({ data: { text: 'never' } });
    expect(await element.dispose({})).toEqual({ statusCode: 200 });
    void graphic;
  });

  test('an off-air update is prepared without a render hook', async () => {
    const descriptor = defineGraphic({ id: 'no-render', name: 'N', schema });
    const prepared: string[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/n.mjs',
        setup: () => ({
          prepare: (data) => void prepared.push(data.text),
        }),
      })
    );
    await element.load(load);
    await element.updateAction({ data: { text: 'B' } });
    expect(prepared).toEqual(['Hello', 'B']);
  });

  test('a schedule reports unknown action types and data problems', async () => {
    const descriptor = defineGraphic({
      id: 'problems',
      name: 'P',
      schema,
      supportsNonRealTime: true,
    });
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/p.mjs',
        setup: () => ({ seek() {} }),
      })
    );
    await element.load(nonRealTime);
    const result = (await element.setActionsSchedule({
      schedule: [
        { timestamp: 0, action: { type: 'fooAction', params: {} } },
        {
          timestamp: 100,
          action: { type: 'updateAction', params: { data: { zzz: 1 } } },
        },
      ] as never,
    })) as { v_problems?: string[] };
    expect(result.v_problems).toEqual([
      'At 0 ms: no action type "fooAction"; left out',
      'At 100 ms: zzz: unknown, ignored',
    ]);
  });
});

describe('review: moot 2, round 2 (controller)', () => {
  test('setResult with its signal goes only to its own action', async () => {
    const descriptor = defineGraphic({ id: 'bound', name: 'B', schema });
    let graphic!: Graphic<typeof descriptor>;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/b.mjs',
        setup(g) {
          graphic = g;
          return {
            async prepare(data, signal) {
              if (data.text === 'slow') await gate;
              graphic.setResult({ from: `prepare ${data.text}` }, signal);
            },
            take() {
              g.setResult({ from: 'play' });
              return undefined;
            },
            update: () => ({}),
          };
        },
      })
    );
    await element.load(load);
    await element.playAction({});
    // An update that waits, superseded by a play; the update's prepare
    // finishes during the play and must not touch its result.
    const updated = element.updateAction({ data: { text: 'slow' } });
    const played = element.playAction({ goto: 0 });
    await updated;
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    // Not superseded, it reaches its own update.
    expect(await element.updateAction({ data: { text: 'C' } })).toEqual({
      statusCode: 200,
      result: { from: 'prepare C' },
    });
  });

  test('an async whileOnAir, update or hold fails clearly', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const [hook, call] of [
      ['whileOnAir', 'play'],
      ['update', 'update'],
      ['hold', 'play'],
    ] as const) {
      const descriptor = defineGraphic({
        id: `async-${hook}`,
        name: 'A',
        schema,
        stepCount: hook === 'hold' ? 0 : 1,
      });
      const element = create(
        ografElement(descriptor, {
          url: 'https://x/a.mjs',
          setup: () => ({ [hook]: async () => undefined }) as never,
        })
      );
      await element.load(load);
      if (call === 'update') await element.playAction({});
      const result =
        call === 'play'
          ? await element.playAction({})
          : await element.updateAction({ data: { text: 'B' } });
      expect(result?.statusMessage, hook).toMatch(
        new RegExp(`${hook}\\(\\) of "async-${hook}" returned a Promise`)
      );
    }
    errors.mockRestore();
  });

  test('dispose() does not wait for a prepare that load() is still waiting for', async () => {
    const descriptor = defineGraphic({ id: 'stuck', name: 'S', schema });
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/s.mjs',
        setup: () => ({ prepare: () => new Promise(() => {}) }),
      })
    );
    const loaded = element.load(load);
    expect(await element.dispose({})).toEqual({ statusCode: 200 });
    expect((await loaded)?.statusCode).toBe(409);
  });

  test('the same data sent again prepares what a superseded update left', async () => {
    const descriptor = defineGraphic({ id: 'again', name: 'A', schema });
    const rendered: unknown[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/a.mjs',
        setup: () => ({
          prepare: (data, signal) =>
            new Promise((resolve) => {
              signal.addEventListener('abort', () => resolve('cut'));
              setTimeout(() => resolve(`ready ${data.text}`), 20);
            }),
          render: (data, prepared) => void rendered.push(prepared),
          update: () => ({}),
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    rendered.length = 0;
    // A controller sends the same update twice: the second is a no-op for
    // the data, and prepares what the first, superseded, could not.
    const first = element.updateAction({ data: { text: 'B' } });
    const second = element.updateAction({ data: { text: 'B' } });
    await Promise.all([first, second]);
    expect(rendered).toEqual([undefined, 'ready B']);
  });

  test('a load refused before setup() can be tried again', async () => {
    const descriptor = defineGraphic({ id: 'retry', name: 'R', schema });
    let setups = 0;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/r.mjs',
        setup: () => {
          setups++;
          return {};
        },
      })
    );
    expect((await element.load(nonRealTime))?.statusCode).toBe(400);
    expect((await element.load(load))?.statusCode).toBe(200);
    expect(setups).toBe(1);
  });

  test('payload fields are converted as data fields are', async () => {
    const descriptor = defineGraphic({
      id: 'convert',
      name: 'C',
      schema,
      customActions: [
        {
          id: 'count',
          name: 'Count',
          schema: gdd.object({ n: gdd.integer({ default: 1 }) }),
        },
      ],
    });
    const seen: unknown[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/c.mjs',
        setup: () => ({ actions: { count: ({ n }) => void seen.push(n) } }),
      })
    );
    await element.load(load);
    expect(
      await element.customAction({ id: 'count', payload: { n: '2' } })
    ).toEqual({ statusCode: 200 });
    expect(seen).toEqual([2]);
    // An undefined field is absent, as in JSON: the default.
    expect(
      await element.customAction({ id: 'count', payload: { n: undefined } })
    ).toEqual({ statusCode: 200 });
    expect(seen).toEqual([2, 1]);
  });
});

describe('review: moot 2, round 2 (frames drawn by hand)', () => {
  test("an update whose prepare refuses is out of a hand-drawn graphic's plan", async () => {
    const descriptor = defineGraphic({
      id: 'hand',
      name: 'H',
      schema,
      supportsNonRealTime: true,
    });
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/h.mjs',
        setup(g) {
          graphic = g;
          return {
            prepare(data) {
              if (data.text === 'bad') throw new UnsupportedError('Bad');
              return data.text;
            },
            seek() {},
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule({
      schedule: [
        { timestamp: 0, action: { type: 'playAction', params: {} } },
        {
          timestamp: 1000,
          action: { type: 'updateAction', params: { data: { text: 'bad' } } },
        },
      ],
    });
    expect(graphic.stateAt(2000, { take: 100 }).data.text).toBe('Hello');
  });
});

describe('review: moot 2, round 3 (controller)', () => {
  test('after a refusal partway, the old data is prepared again before it goes on air', async () => {
    const descriptor = defineGraphic({ id: 'r3-offair', name: 'O', schema });
    const log: string[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/o.mjs',
        setup: () => ({
          prepare: (data) => `img:${data.text}`,
          render: (data, prepared) =>
            void log.push(`render ${data.text} ${prepared}`),
          take: (_step, data) => void log.push(`take ${data.text}`),
          update: () => ({
            in() {
              throw new UnsupportedError('No in');
            },
          }),
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    expect(
      (await element.updateAction({ data: { text: 'B' } }))?.statusCode
    ).toBe(400);
    log.length = 0;
    await element.playAction({});
    expect(log).toEqual(['render Hello img:Hello', 'take Hello']);
  });

  test('a finish that throws while superseded fails its own action, not the next', async () => {
    const descriptor = defineGraphic({ id: 'r3-throw', name: 'T', schema });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/t.mjs',
        setup: () => ({
          take: () => ({
            finished: new Promise<void>(() => {}),
            finish() {
              throw new Error('callback broke');
            },
          }),
        }),
      })
    );
    await element.load(load);
    const played = element.playAction({});
    // The take is running when the stop supersedes it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const stopped = element.stopAction({});
    expect((await played)?.statusCode).toBe(500);
    expect((await stopped)?.statusCode).toBe(200);
    expect(await element.dispose({})).toEqual({ statusCode: 200 });
    errors.mockRestore();
  });

  test('a take built before whileOnAir fails is cancelled', async () => {
    const descriptor = defineGraphic({ id: 'r3-loop', name: 'L', schema });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let cancelled = false;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/l.mjs',
        setup: () => ({
          take: () => ({
            finished: new Promise<void>(() => {}),
            finish() {},
            cancel: () => void (cancelled = true),
          }),
          whileOnAir() {
            throw new Error('loop broke');
          },
        }),
      })
    );
    await element.load(load);
    expect((await element.playAction({}))?.statusCode).toBe(500);
    expect(cancelled).toBe(true);
    errors.mockRestore();
  });

  test('data a superseded update left that prepare refuses does not block plays', async () => {
    const descriptor = defineGraphic({ id: 'r3-block', name: 'B', schema });
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/b.mjs',
        setup: () => ({
          prepare(data) {
            if (data.text === 'Bad') throw new UnsupportedError('bad data');
            return data.text;
          },
          update: () => ({}),
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    const first = element.updateAction({ data: { text: 'Bad' } });
    const second = element.playAction({ goto: 0 });
    await Promise.all([first, second]);
    expect(await element.playAction({ goto: 0 })).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
  });

  test('off air, data render() refuses is replaced by the old data again', async () => {
    const descriptor = defineGraphic({ id: 'r3-render', name: 'R', schema });
    const shown: string[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/r.mjs',
        setup: () => ({
          render(data) {
            shown.push(data.text);
            if (data.text === 'Bad') throw new UnsupportedError('bad');
          },
        }),
      })
    );
    await element.load(load);
    expect(
      (await element.updateAction({ data: { text: 'Bad' } }))?.statusCode
    ).toBe(400);
    expect(shown.at(-1)).toBe('Hello');
  });

  test('a result set without a signal during a re-prepare goes nowhere', async () => {
    const descriptor = defineGraphic({ id: 'r3-slot', name: 'S', schema });
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/s.mjs',
        setup(g) {
          graphic = g;
          return {
            prepare: (data, signal) =>
              new Promise((resolve) => {
                signal.addEventListener('abort', () => resolve('cut'));
                setTimeout(() => {
                  g.setResult({ from: `prepare ${data.text}` });
                  resolve(data.text);
                }, 10);
              }),
            update: () => ({}),
          };
        },
      })
    );
    await element.load(load);
    await element.playAction({});
    const updated = element.updateAction({ data: { text: 'B' } });
    const played = element.playAction({ goto: 0 });
    await updated;
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    void graphic;
  });
});

describe('review: moot 2, round 4', () => {
  test('a finish that throws: the failed animation is cancelled too', async () => {
    const descriptor = defineGraphic({ id: 'r4-cancel', name: 'C', schema });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let cancelled = false;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/c.mjs',
        setup: () => ({
          take: () => ({
            finished: new Promise<void>(() => {}),
            finish() {
              throw new Error('callback broke');
            },
            cancel: () => void (cancelled = true),
          }),
        }),
      })
    );
    await element.load(load);
    const played = element.playAction({});
    await new Promise((resolve) => setTimeout(resolve, 0));
    void element.stopAction({});
    expect((await played)?.statusCode).toBe(500);
    expect(cancelled).toBe(true);
    errors.mockRestore();
  });

  test('a result set with an aborted signal goes nowhere', async () => {
    const descriptor = defineGraphic({ id: 'r4-aborted', name: 'A', schema });
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/a.mjs',
        setup(g) {
          graphic = g;
          return {
            prepare: (data, signal) =>
              data.text !== 'B'
                ? undefined
                : new Promise((resolve) => {
                    signal.addEventListener('abort', () => {
                      graphic.setResult({ stale: true }, signal);
                      resolve(undefined);
                    });
                  }),
            update: () => ({}),
          };
        },
      })
    );
    await element.load(load);
    await element.playAction({});
    const updated = element.updateAction({ data: { text: 'B' } });
    // The update is waiting in prepare when the stop supersedes it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    void element.stopAction({ skipAnimation: true });
    expect(await updated).toEqual({ statusCode: 200 });
  });

  test('a rollback shows the old data in graphic.data too', async () => {
    const descriptor = defineGraphic({ id: 'r4-rollback', name: 'R', schema });
    const shown: string[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/r.mjs',
        setup: (g) => ({
          // A view that reads graphic.data, as Lit's does.
          render() {
            shown.push(g.data.text);
            if (g.data.text === 'bad') throw new UnsupportedError('bad');
          },
          update: () => ({}),
        }),
      })
    );
    await element.load(load);
    // Off air, and on air.
    expect(
      (await element.updateAction({ data: { text: 'bad' } }))?.statusCode
    ).toBe(400);
    expect(shown.at(-1)).toBe('Hello');
    await element.playAction({});
    expect(
      (await element.updateAction({ data: { text: 'bad' } }))?.statusCode
    ).toBe(400);
    expect(shown.at(-1)).toBe('Hello');
  });

  test('a prepare that outlives its failed update does not clear the re-prepare', async () => {
    const descriptor = defineGraphic({ id: 'r4-late', name: 'L', schema });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rendered: unknown[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/l.mjs',
        setup: () => ({
          prepare: (data) =>
            new Promise((resolve) =>
              setTimeout(() => resolve(`p:${data.text}`), 20)
            ),
          render: (data, prepared) =>
            void rendered.push(`${data.text} ${prepared}`),
          update: () => ({
            out: () => ({
              finished: new Promise<void>(() => {}),
              finish() {
                throw new Error('out broke');
              },
            }),
          }),
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    expect(
      (await element.updateAction({ data: { text: 'B' }, skipAnimation: true }))
        ?.statusCode
    ).toBe(500);
    // The update's prepare finishes after the update failed.
    await new Promise((resolve) => setTimeout(resolve, 40));
    rendered.length = 0;
    await element.playAction({});
    expect(rendered).toEqual(['Hello p:Hello']);
    errors.mockRestore();
  });

  test("prepares remove the lifetime signal's abort listener", async () => {
    const descriptor = defineGraphic({
      id: 'r4-listeners',
      name: 'L',
      schema,
      supportsNonRealTime: true,
    });
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/l.mjs',
        setup: () => ({ prepare: (data) => data.text, seek() {} }),
      })
    );
    await element.load(nonRealTime);
    const added = vi.spyOn(AbortSignal.prototype, 'addEventListener');
    const removed = vi.spyOn(AbortSignal.prototype, 'removeEventListener');
    for (let i = 0; i < 5; i++) {
      await element.setActionsSchedule({
        schedule: [
          {
            timestamp: 0,
            action: {
              type: 'updateAction',
              params: { data: { text: `t${i}` } },
            },
          },
        ],
      });
    }
    const aborts = (spy: typeof added) =>
      spy.mock.calls.filter(([type]) => type === 'abort').length;
    expect(aborts(added)).toBeGreaterThan(0);
    expect(aborts(removed)).toBe(aborts(added));
    added.mockRestore();
    removed.mockRestore();
  });
});

describe('review: moot 2, round 4 (frames drawn by hand)', () => {
  test('refused data twice in a schedule is refused both times', async () => {
    const descriptor = defineGraphic({
      id: 'r4-twice',
      name: 'T',
      schema,
      supportsNonRealTime: true,
    });
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/t.mjs',
        setup(g) {
          graphic = g;
          return {
            prepare(data) {
              if (data.text === 'X') throw new UnsupportedError('no X');
              return data.text;
            },
            seek() {},
          };
        },
      })
    );
    await element.load(nonRealTime);
    const update = (timestamp: number, data: object) => ({
      timestamp,
      action: { type: 'updateAction' as const, params: { data } },
    });
    const result = (await element.setActionsSchedule({
      schedule: [update(100, { text: 'X' }), update(200, { text: 'X' })],
    })) as { v_problems?: string[] };
    expect(result.v_problems).toEqual([
      'At 100 ms: no X; left out unless merged with a later update',
      'At 200 ms: no X; left out unless merged with a later update',
    ]);
    expect(graphic.stateAt(300, {}).data.text).toBe('Hello');
  });
});

describe('review: moot 2, round 10 (controller)', () => {
  const descriptor = (stepCount = 1) =>
    defineGraphic({ id: 'r10', name: 'R10', schema, stepCount });

  test('a hold() that refuses does so before the take changes anything', async () => {
    const log: string[] = [];
    const element = create(
      ografElement(descriptor(0), {
        url: 'https://x/h.mjs',
        setup: () => ({
          take: () => handle(log, 'take'),
          hold: () => {
            throw new UnsupportedError('No hold');
          },
        }),
      })
    );
    await element.load(load);
    expect(await element.playAction({})).toMatchObject({ statusCode: 400 });
    expect(log).toEqual([]);
  });

  test('a whileOnAir() that refuses after the take was built is a failure, recovered', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const log: string[] = [];
    const element = create(
      ografElement(descriptor(), {
        url: 'https://x/w.mjs',
        setup: () => ({
          take: () => handle(log, 'take'),
          whileOnAir: () => {
            throw new UnsupportedError('No loop');
          },
          reset: () => void log.push('reset'),
        }),
      })
    );
    await element.load(load);
    log.length = 0;
    const result = await element.playAction({});
    expect(result.statusCode).toBe(500);
    expect(log).toEqual(['take', 'reset']);
    vi.restoreAllMocks();
  });

  test('going off air puts the rest state back even when render() throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const log: string[] = [];
    let broken = false;
    const element = create(
      ografElement(descriptor(), {
        url: 'https://x/o.mjs',
        setup: () => ({
          render: (data) => {
            // A refusal, which no recovery follows.
            if (broken && data.text === 'Hello') {
              throw new UnsupportedError('Not again');
            }
          },
          take: () => handle(log, 'take'),
          update: () => ({
            out: () => handle(log, 'out'),
            in: () => {
              broken = true;
              throw new UnsupportedError('No in');
            },
          }),
          reset: () => void log.push('reset'),
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    log.length = 0;
    // The in refuses after the out played: off air with the old data,
    // whose render() throws; the rest state comes all the same.
    await element.updateAction({ data: { text: 'New' } });
    expect(log).toContain('reset');
    vi.restoreAllMocks();
  });

  test('every cleanup runs on dispose(), though one throws', async () => {
    const log: string[] = [];
    const element = create(
      ografElement(descriptor(), {
        url: 'https://x/d.mjs',
        setup: () => ({
          take: () => handle(log, 'take'),
          whileOnAir: () => ({
            finished: new Promise<void>(() => {}),
            finish() {},
            cancel() {
              throw new Error('Cannot stop');
            },
          }),
          teardown: () => void log.push('teardown'),
        }),
      })
    );
    await element.load(load);
    await element.playAction({});
    const result = await element.dispose({});
    expect(result).toMatchObject({ statusCode: 500 });
    expect(log).toContain('teardown');
  });

  test('a custom action payload is checked as it arrives over JSON', async () => {
    const counting = defineGraphic({
      id: 'r10-payload',
      name: 'R10',
      schema,
      customActions: [
        {
          id: 'count',
          name: 'Count',
          schema: gdd.object({ n: gdd.number({ default: 1 }) }),
        },
      ],
    });
    const seen: unknown[] = [];
    const element = create(
      ografElement(counting, {
        url: 'https://x/p.mjs',
        setup: () => ({
          actions: { count: (payload) => void seen.push(payload) },
        }),
      })
    );
    await element.load(load);
    // -Infinity is null over JSON, which a number field refuses.
    expect(
      await element.customAction({ id: 'count', payload: { n: -Infinity } })
    ).toMatchObject({ statusCode: 400 });
    expect(
      await element.customAction({ id: 'count', payload: { n: 1n } as never })
    ).toEqual({ statusCode: 400, statusMessage: 'payload is not JSON' });
    // A copy: changing the object afterwards changes nothing the handler got.
    const payload = { n: 2 };
    const call = element.customAction({ id: 'count', payload });
    payload.n = 3;
    await call;
    expect(seen).toEqual([{ n: 2 }]);
  });
});
