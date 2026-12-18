import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { GraphicController, type Animator } from '../src/controller.ts';
import type { GraphicOptions } from '../src/create.ts';
import { UnsupportedError } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

/**
 * `prepare(data, signal)`: the signal aborts once its action has failed,
 * not only once a newer action came; an aborted prepare's result is not
 * used and not waited for.
 */

const schema = gdd.object({ text: gdd.singleLine({ default: 'Hello' }) });
const load = { renderType: 'realtime', renderCharacteristics: {} } as const;
const descriptor = defineGraphic({ id: 'prep-abort', name: 'P', schema });
type Options = GraphicOptions<typeof descriptor, unknown>;

/** A controller for `setup`, chained when given an animator with `after`. */
function make(
  setup: Options['setup'],
  animator?: () => Animator<AnimationHandle>
) {
  const host = document.createElement('div');
  document.body.append(host);
  return new GraphicController(host, descriptor, {
    url: 'https://x/p.mjs',
    setup,
    animator,
  });
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** An animation that has ended. */
const ended = (): AnimationHandle => ({
  finished: Promise.resolve(),
  finish() {},
});

/** An animation that fails after `ms`, as a GSAP callback that throws. */
const failing = (ms = 0): AnimationHandle => {
  const finished = new Promise<void>((_, reject) =>
    setTimeout(() => reject(new Error('Animation failed')), ms)
  );
  finished.catch(() => undefined);
  return { finished, finish() {} };
};

/**
 * A graphic whose prepare of `slow` keeps its signal and settles only when
 * the test says, and whose render logs what it was given.
 */
function slowPrepare(hooks: Partial<ReturnType<Options['setup']>> = {}) {
  const log: string[] = [];
  const signals: AbortSignal[] = [];
  let release: (value: string) => void = () => {};
  const setup: Options['setup'] = () => ({
    prepare: (data, signal) => {
      signals.push(signal);
      if (data.text !== 'slow') return `img:${data.text}`;
      return new Promise<string>((resolve) => (release = resolve));
    },
    render: (data, prepared) =>
      void log.push(`render ${data.text} ${String(prepared)}`),
    take: () => ended(),
    takeout: () => ended(),
    ...hooks,
  });
  return {
    log,
    /** The signal the last prepare got. */
    signal: () => signals.at(-1)!,
    release: (value: string) => release(value),
    setup,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('prepare: aborted when its action fails while it runs', () => {
  test("an update's out animation that fails", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = slowPrepare({ update: () => ({ out: () => failing(10) }) });
    const element = make(g.setup);
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    g.log.length = 0;
    const result = await element.updateAction({ data: { text: 'slow' } });
    // Not waited for: the prepare has not settled.
    expect(result).toMatchObject({ statusCode: 500 });
    expect(g.signal().aborted).toBe(true);
    // Settling now, its result is not used.
    g.release('img:slow');
    await flush();
    expect(g.log).toEqual(['render Hello undefined']);
    expect(element.onAir).toBe(false);
    // The data shown is prepared again by the next play.
    await element.playAction({ skipAnimation: true });
    expect(g.log).toEqual(['render Hello undefined', 'render Hello img:Hello']);
  });

  test("a retake's takeout hook that returns a Promise", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let onAir = false;
    const g = slowPrepare({
      // Fine for the play's take, a Promise (an author's mistake) for the
      // retake's takeout.
      takeout: () => (onAir ? (Promise.resolve() as never) : ended()),
    });
    const element = make(g.setup);
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    onAir = true;
    g.log.length = 0;
    const result = await element.updateAction({ data: { text: 'slow' } });
    expect(result).toMatchObject({ statusCode: 500 });
    expect(result.statusMessage).toMatch(/returned a Promise/);
    expect(g.signal().aborted).toBe(true);
    g.release('img:slow');
    await flush();
    expect(g.log).toEqual(['render Hello undefined']);
  });

  test('a prepare that ignores the signal: the failure does not wait for it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = slowPrepare({ update: () => ({ out: () => failing() }) });
    const element = make(g.setup);
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    // Never released.
    expect(
      await element.updateAction({ data: { text: 'slow' } })
    ).toMatchObject({ statusCode: 500 });
    // Nor does what comes after, or dispose.
    expect(await element.playAction({ skipAnimation: true })).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
    expect(await element.dispose()).toEqual({ statusCode: 200 });
  });

  test('chained: the first half failing while it prepares', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = slowPrepare({ update: () => ({ out: () => failing(10) }) });
    // `after` as tempo's, without the clock: `next` at `first`'s end.
    const animator = (): Animator<AnimationHandle> => ({
      toHandle: (a) => a,
      async after(first, next) {
        if (typeof first === 'object') {
          await first.finished.catch(() => undefined);
        }
        return next(0);
      },
    });
    const controller = make(g.setup, animator);
    await controller.load(load);
    await controller.playAction({ skipAnimation: true });
    g.log.length = 0;
    const result = await controller.updateAction({ data: { text: 'slow' } });
    expect(result).toMatchObject({ statusCode: 500 });
    expect(g.signal().aborted).toBe(true);
    g.release('img:slow');
    await flush();
    expect(g.log).toEqual(['render Hello undefined']);
    expect(controller.onAir).toBe(false);
  });

  test('dispose()', async () => {
    const g = slowPrepare({ update: () => ({}) });
    const element = make(g.setup);
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const updated = element.updateAction({ data: { text: 'slow' } });
    await flush();
    const disposed = element.dispose();
    expect(g.signal().aborted).toBe(true);
    // Never released: neither waits for it.
    expect(await updated).toEqual({ statusCode: 200 });
    expect(await disposed).toEqual({ statusCode: 200 });
  });
});

describe('prepare: its signal aborts once its action has failed', () => {
  test('a render that refuses', async () => {
    const g = slowPrepare({
      render: (data, prepared) => {
        if (data.text === 'bad') throw new UnsupportedError('Bad text');
        g.log.push(`render ${data.text} ${String(prepared)}`);
      },
    });
    const element = make(g.setup);
    await element.load(load);
    g.log.length = 0;
    expect(await element.updateAction({ data: { text: 'bad' } })).toEqual({
      statusCode: 400,
      statusMessage: 'Bad text',
    });
    expect(g.signal().aborted).toBe(true);
    expect(g.log).toEqual(['render Hello undefined']);
  });

  // Item 287. A refused recovery leaves the old data to prepare again.
  test.each([false, true])(
    'both renders refuse off air (rest after render %s)',
    async (restAfterOffAirRender) => {
      const log: string[] = [];
      const controller = make(
        () => ({
          prepare(data) {
            log.push('prepare ' + data.text);
            return data.text;
          },
          render(data, made) {
            log.push('render ' + data.text + ':' + String(made));
            if (data.text === 'bad') throw new UnsupportedError('bad', 409);
            if (made === undefined)
              throw new UnsupportedError('need preparation', 422);
          },
          reset: () => void log.push('rest'),
          take: () => (log.push('take'), ended()),
        }),
        () => ({ toHandle: (a) => a, restAfterOffAirRender })
      );
      await controller.load(load);
      log.length = 0;
      expect(await controller.updateAction({ data: { text: 'bad' } })).toEqual({
        statusCode: 422,
        statusMessage: 'need preparation',
      });
      expect(controller.data.text).toBe('Hello');
      expect(controller.onAir).toBe(false);
      expect(controller.currentStep).toBeUndefined();
      expect(log).toEqual([
        'prepare bad',
        'render bad:bad',
        'render Hello:undefined',
        ...(restAfterOffAirRender ? ['rest'] : []),
      ]);
      log.length = 0;
      expect(await controller.playAction({})).toEqual({
        statusCode: 200,
        currentStep: 0,
      });
      expect(log).toEqual([
        'prepare Hello',
        'render Hello:Hello',
        ...(restAfterOffAirRender ? ['rest'] : []),
        'take',
      ]);
    }
  );

  test('the play after a failed take whose recovery render refuses', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let first = true;
    const g = slowPrepare({
      render(data, made) {
        g.log.push(`render ${data.text} ${String(made)}`);
        if (made === undefined) throw new UnsupportedError('need preparation');
      },
      take() {
        g.log.push('take');
        if (!first) return ended();
        first = false;
        return failing();
      },
    });
    const element = make(g.setup);
    await element.load(load);
    g.log.length = 0;
    expect(await element.playAction({})).toEqual({
      statusCode: 500,
      statusMessage: 'Animation failed',
    });
    expect(element.onAir).toBe(false);
    expect(g.log).toEqual(['take', 'render Hello undefined']);
    g.log.length = 0;
    expect(await element.playAction({})).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
    expect(g.log).toEqual(['render Hello img:Hello', 'take']);
  });

  test('a load() that fails: the signal of its prepare', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = slowPrepare({
      render: () => {
        throw new Error('Broken');
      },
    });
    const element = make(g.setup);
    expect(await element.load(load)).toMatchObject({ statusCode: 500 });
    expect(g.signal().aborted).toBe(true);
  });

  test('a superseded action, as before', async () => {
    const g = slowPrepare({ update: () => ({}) });
    const element = make(g.setup);
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    g.log.length = 0;
    const updated = element.updateAction({ data: { text: 'slow' } });
    await flush();
    const signal = g.signal();
    const stopped = element.stopAction({ skipAnimation: true });
    expect(signal.aborted).toBe(true);
    expect(await updated).toEqual({ statusCode: 200 });
    expect(await stopped).toEqual({ statusCode: 200 });
    g.release('img:slow');
    await flush();
    expect(g.log).toEqual(['render slow undefined']);
  });
});

describe('prepare: what does not abort it', () => {
  test('a prepare that finished before the failure: its result was used, the outcome as before', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = slowPrepare({
      update: () => ({ in: () => failing() }),
    });
    const element = make(g.setup);
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    g.log.length = 0;
    const updating = element.updateAction({ data: { text: 'slow' } });
    await flush();
    const signal = g.signal();
    g.release('img:slow');
    await flush();
    // Rendered with what it made, before `in` failed.
    expect(g.log).toEqual(['render slow img:slow']);
    expect(signal.aborted).toBe(false);
    const result = await updating;
    expect(result).toEqual({
      statusCode: 500,
      statusMessage: 'Animation failed',
    });
    // The recovery shows the data it last showed without failing.
    expect(g.log).toEqual(['render slow img:slow', 'render Hello undefined']);
    expect(element.onAir).toBe(false);
  });

  test("a stepCount 0 graphic's deadline passing while it prepares", async () => {
    const d0 = defineGraphic({
      id: 'prep-abort-0',
      name: 'P',
      schema,
      stepCount: 0,
    });
    const log: string[] = [];
    const signals: AbortSignal[] = [];
    let release!: () => void;
    const host = document.createElement('div');
    document.body.append(host);
    const controller = new GraphicController(host, d0, {
      url: 'https://x/p.mjs',
      setup: () => ({
        prepare: (data, signal) => {
          signals.push(signal);
          if (data.text !== 'slow') return data.text;
          return new Promise<string>((r) => (release = () => r('img:slow')));
        },
        render: (data, prepared) =>
          void log.push(`render ${data.text} ${String(prepared)}`),
        take: () => ended(),
        takeout: () => (log.push('takeout'), ended()),
        update: () => ({}),
        hold: () => 20,
      }),
    });
    await controller.load(load);
    await controller.playAction({ skipAnimation: true });
    log.length = 0;
    const updating = controller.updateAction({ data: { text: 'slow' } });
    // Past the deadline: the take-out waits behind the update.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(signals.at(-1)!.aborted).toBe(false);
    expect(log).toEqual([]);
    release();
    expect(await updating).toEqual({ statusCode: 200 });
    expect(log[0]).toBe('render slow img:slow');
    await flush();
    expect(log).toEqual(['render slow img:slow', 'takeout']);
  });
});

describe('v_prepareProbe (test only, issue 1, item 230)', () => {
  test("is handed each prepare's wait as it starts, settled once the controller stops waiting", async () => {
    const g = slowPrepare();
    const element = make(g.setup);
    const waits: Promise<unknown>[] = [];
    const over = new Set<Promise<unknown>>();
    const v_prepareProbe = (waiting: Promise<unknown>) => {
      waits.push(waiting);
      void waiting.then(() => over.add(waiting));
    };
    await element.load({
      renderType: 'realtime',
      renderCharacteristics: { v_prepareProbe },
    });
    // The load's.
    expect(waits).toHaveLength(1);
    // The play keeps what the load prepared.
    await element.playAction({ skipAnimation: true });
    expect(waits).toHaveLength(1);
    const slow = element.updateAction({ data: { text: 'slow' } });
    await flush();
    expect(waits).toHaveLength(2);
    expect(over.has(waits[1]!)).toBe(false);
    g.release('img:slow');
    await slow;
    expect(over.has(waits[1]!)).toBe(true);
    // A prepare that never settles, superseded: its wait is over at the
    // newer action, which no longer waits for it.
    await element.updateAction({ data: { text: 'other' } });
    const hung = element.updateAction({ data: { text: 'slow' } });
    await flush();
    expect(waits).toHaveLength(4);
    expect(over.has(waits[3]!)).toBe(false);
    await element.updateAction({ data: { text: 'next' } });
    await hung;
    expect(waits).toHaveLength(5);
    expect(waits.every((w) => over.has(w))).toBe(true);
  });
});
