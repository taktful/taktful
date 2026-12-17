// Issue 1, item 42: an update that update() refuses is refused before it is
// queued, so it cuts nothing short, when the state it will run in can no
// longer change: nothing is queued, or only one action runs and has built its
// last animation, which has not failed. Otherwise, and whenever update()
// accepts it then, update() is asked when the update runs, and a refusal
// comes after it has cut short what ran before it, as do refusals from
// prepare, out, takeout, render, in and take.
import { runInNewContext } from 'node:vm';
import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type Animator,
  type Graphic,
  GraphicController,
} from '../src/controller.ts';
import { ografElement } from '../src/create.ts';
import type { OgrafGraphic } from '../src/element.ts';
import { UnsupportedError } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

/** An animation the test ends by hand, or that ends early when finished. */
class FakeAnimation implements AnimationHandle {
  readonly finished: Promise<void>;
  cutShort = false;
  private resolve!: () => void;
  /** Fails the animation: `finished` rejects. */
  fail!: (error: Error) => void;
  readonly name: string;

  constructor(name: string, PromiseType: PromiseConstructor = Promise) {
    this.name = name;
    this.finished = new PromiseType((resolve, reject) => {
      this.resolve = resolve;
      this.fail = reject;
    });
  }

  /** Set to make finish() throw. */
  finishThrows?: Error;

  finish(): void {
    if (this.finishThrows) throw this.finishThrows;
    this.cutShort = true;
    this.resolve();
  }

  end(): void {
    this.resolve();
  }
}

const schema = gdd.object({
  text: gdd.singleLine({ default: 'Hello' }),
  n: gdd.number({ default: 0 }),
});

type Data = { text: string; n?: number };

let tagCount = 0;

function makeGraphic(
  options: {
    stepCount?: number;
    /** The kind of promise an animation's `finished` is. */
    PromiseType?: PromiseConstructor;
    /**
     * update() decides; refuses by default when the new text is BAD. It may
     * throw too.
     */
    update?: (
      prev: Data,
      next: Data,
      graphic: Graphic<any>
    ) => 'in-place' | 'retake';
    /** A hook to refuse with, for data with this text. */
    refuse?: { hook: 'out' | 'takeout' | 'take' | 'prepare'; text: string };
    /** A step that `step()` refuses to go to. */
    refuseStep?: number;
    /** Ms on screen, for a `stepCount: 0` graphic. */
    hold?: number;
    /** A `whileOnAir()` loop, which the test fails with `failLoop()`. */
    loop?: boolean;
    /** Called in the take hook, after the take is built. */
    onTake?: (graphic: Graphic<any>, take: FakeAnimation) => void;
  } = {}
) {
  const descriptor = defineGraphic({
    id: 'refused-update',
    name: 'Refused update',
    schema,
    stepCount: options.stepCount ?? 1,
    customActions: [{ id: 'flash', name: 'Flash', schema: null }],
  });
  let failLoop: ((error: Error) => void) | undefined;
  const log: string[] = [];
  const animations: FakeAnimation[] = [];
  const asked: string[] = [];
  const animation = (name: string) => {
    const fake = new FakeAnimation(name, options.PromiseType);
    animations.push(fake);
    log.push(name);
    return fake;
  };
  const refuses = (hook: string, data: Data) => {
    if (options.refuse?.hook === hook && options.refuse.text === data.text) {
      throw new UnsupportedError(`${hook} refuses ${data.text}`);
    }
  };
  let graphic!: Graphic<typeof descriptor>;
  const Element = ografElement(descriptor, {
    url: 'https://renderer.example/graphics/refused-update.mjs',
    setup(g) {
      graphic = g;
      return {
        prepare(data) {
          refuses('prepare', data);
          return undefined;
        },
        render: (data) => void log.push(`render ${data.text}`),
        take: (step, data) => {
          refuses('take', data);
          const take = animation(`take ${step}`);
          options.onTake?.(g, take);
          return take;
        },
        step: (to, from) => {
          if (to === options.refuseStep) {
            throw new UnsupportedError(`step refuses ${to}`);
          }
          return animation(`step ${to} from ${from}`);
        },
        ...(options.hold === undefined ? {} : { hold: () => options.hold! }),
        ...(options.loop
          ? {
              whileOnAir: (): AnimationHandle => {
                const finished = new Promise<void>((_, reject) => {
                  failLoop = reject;
                });
                return { finished, finish() {}, cancel() {} };
              },
            }
          : {}),
        actions: { flash: () => animation('flash') },
        takeout: (data) => {
          refuses('takeout', data);
          return animation(`takeout ${data.text}`);
        },
        update(prev, next) {
          asked.push(
            `${prev.text} -> ${next.text} (step ${g.currentStep}, ${g.onAir ? 'on' : 'off'} air, data ${g.data.text})`
          );
          if (next.text.startsWith('BAD')) {
            throw new UnsupportedError(`No ${next.text}`, 400, {
              refused: next.text,
            });
          }
          const mode = options.update?.(prev, next, g) ?? 'in-place';
          if (mode === 'retake') return undefined;
          return {
            out: () => {
              refuses('out', prev);
              return animation(`out ${prev.text}`);
            },
            in: () => animation(`in ${next.text}`),
          };
        },
      };
    },
  });
  const tag = `refused-update-${++tagCount}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<
    typeof descriptor
  >;
  document.body.append(element);
  /** The animation named `name`, once it has started. */
  const started = async (name: string) => {
    await vi.waitFor(() =>
      expect(animations.map((a) => a.name)).toContain(name)
    );
    return animations.find((a) => a.name === name)!;
  };
  return {
    element,
    log,
    animations,
    asked,
    started,
    graphic: () => graphic,
    cut: () => animations.filter((a) => a.cutShort).map((a) => a.name),
    failLoop: (error: Error) => failLoop!(error),
  };
}

const load = { renderType: 'realtime', renderCharacteristics: {} } as const;

afterEach(() => {
  document.body.replaceChildren();
});

describe('an update refused by update()', () => {
  test('during the take: 400, and the take plays on (the item)', async () => {
    const { element, started, cut, graphic, asked, log } = makeGraphic();
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    const refused = await element.updateAction({ data: { text: 'BAD' } });
    expect(refused).toMatchObject({
      statusCode: 400,
      statusMessage: 'No BAD',
      result: { refused: 'BAD' },
    });
    // Asked in the state the take leaves: on air, at step 0.
    expect(asked).toEqual(['Hello -> BAD (step 0, on air, data BAD)']);
    expect(cut()).toEqual([]);
    expect(graphic().data).toMatchObject({ text: 'Hello' });
    take.end();
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    expect(cut()).toEqual([]);
    expect(log).toEqual(['render Hello', 'take 0']);
    expect(graphic().data).toMatchObject({ text: 'Hello' });
  });

  test('an early refusal with an unreadable result leaves the take playing', async () => {
    const { element, started } = makeGraphic({
      update() {
        throw Object.defineProperty(
          new UnsupportedError('later', 409),
          'result',
          {
            get() {
              throw new Error('reading the result');
            },
          }
        );
      },
    });
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    try {
      expect(await element.updateAction({ data: { text: 'A' } })).toStrictEqual(
        {
          statusCode: 409,
          statusMessage: 'later',
        }
      );
      expect(take.cutShort).toBe(false);
    } finally {
      take.end();
      await played;
    }
  });

  test('during an in-place update: its animation plays on', async () => {
    const { element, started, cut, asked, graphic } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const updated = element.updateAction({ data: { text: 'A' } });
    (await started('out Hello')).end();
    const into = await started('in A');
    const refused = await element.updateAction({ data: { text: 'BAD' } });
    expect(refused).toMatchObject({ statusCode: 400 });
    // `prev` is the data the update ahead leaves.
    expect(asked.at(-1)).toBe('A -> BAD (step 0, on air, data BAD)');
    into.end();
    expect(await updated).toEqual({ statusCode: 200 });
    expect(cut()).toEqual(['take 0']);
    expect(graphic().data).toMatchObject({ text: 'A' });
  });

  test("during a retake's take: it plays on", async () => {
    const { element, started, cut, graphic, animations, asked } = makeGraphic({
      update: () => 'retake',
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const updated = element.updateAction({ data: { text: 'A' } });
    (await started('takeout Hello')).end();
    await vi.waitFor(() =>
      expect(animations.map((a) => a.name)).toEqual([
        'take 0',
        'takeout Hello',
        'take 0',
      ])
    );
    expect(await element.updateAction({ data: { text: 'BAD' } })).toMatchObject(
      { statusCode: 400 }
    );
    expect(asked.at(-1)).toBe('A -> BAD (step 0, on air, data BAD)');
    animations[2]!.end();
    expect(await updated).toEqual({ statusCode: 200 });
    // Only the first take, played with skipAnimation.
    expect(cut()).toEqual(['take 0']);
    expect(graphic().data).toMatchObject({ text: 'A' });
  });

  test("during a custom action's animation: it plays on", async () => {
    const { element, started, cut } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const flashed = element.customAction({ id: 'flash', payload: undefined });
    const flash = await started('flash');
    expect(await element.updateAction({ data: { text: 'BAD' } })).toMatchObject(
      { statusCode: 400 }
    );
    flash.end();
    expect(await flashed).toEqual({ statusCode: 200 });
    expect(cut()).toEqual(['take 0']);
  });

  test("the running play's result stays its own", async () => {
    const descriptor = defineGraphic({
      id: 'result-count',
      name: 'Result count',
      schema,
      stepCount: -1,
    });
    let take: FakeAnimation | undefined;
    const Element = ografElement(descriptor, {
      url: 'https://renderer.example/graphics/result-count.mjs',
      setup: (g) => ({
        stepCount() {
          g.setResult('count');
          return 1;
        },
        take() {
          g.setResult('take');
          take = new FakeAnimation('take');
          return take;
        },
        update() {
          throw new UnsupportedError('No updates');
        },
      }),
    });
    const tag = `result-count-${++tagCount}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as OgrafGraphic<
      typeof descriptor
    >;
    document.body.append(element);
    await element.load(load);
    const playing = element.playAction({});
    await vi.waitFor(() => expect(take).toBeDefined());
    expect(await element.updateAction({ data: { text: 'A' } })).toMatchObject({
      statusCode: 400,
    });
    expect(take!.cutShort).toBe(false);
    take!.end();
    expect(await playing).toEqual({
      statusCode: 200,
      currentStep: 0,
      result: 'take',
    });
  });

  test('asked at the step the play ahead goes to', async () => {
    const { element, started, cut, asked } = makeGraphic({
      stepCount: 3,
      // Refused at step 1 only.
      update: (_prev, _next, g) => {
        if (g.currentStep === 1) throw new UnsupportedError('Not at step 1');
        return 'in-place';
      },
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const stepped = element.playAction({});
    const step = await started('step 1 from 0');
    expect(await element.updateAction({ data: { text: 'A' } })).toMatchObject({
      statusCode: 400,
      statusMessage: 'Not at step 1',
    });
    expect(asked).toEqual(['Hello -> A (step 1, on air, data A)']);
    step.end();
    expect(await stepped).toEqual({ statusCode: 200, currentStep: 1 });
    expect(cut()).toEqual(['take 0']);
  });

  test('with skipAnimation: refused all the same, the take plays on', async () => {
    const { element, started, cut } = makeGraphic();
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    expect(
      await element.updateAction({
        data: { text: 'BAD' },
        skipAnimation: true,
      })
    ).toMatchObject({ statusCode: 400 });
    take.end();
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    expect(cut()).toEqual([]);
  });
});

describe('an update update() accepts', () => {
  test('cuts the take short, as before; update() is asked again when it runs', async () => {
    const { element, started, cut, asked, graphic } = makeGraphic();
    await element.load(load);
    const played = element.playAction({});
    await started('take 0');
    const updated = element.updateAction({ data: { text: 'A' } });
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    expect(cut()).toEqual(['take 0']);
    (await started('out Hello')).end();
    (await started('in A')).end();
    expect(await updated).toEqual({ statusCode: 200 });
    // When it was called, and when it ran.
    expect(asked).toEqual([
      'Hello -> A (step 0, on air, data A)',
      'Hello -> A (step 0, on air, data A)',
    ]);
    expect(graphic().data).toMatchObject({ text: 'A' });
  });

  test('gets the result update() set when it ran', async () => {
    const descriptor = defineGraphic({
      id: 'result-update',
      name: 'Result update',
      schema,
      stepCount: 1,
    });
    const Element = ografElement(descriptor, {
      url: 'https://renderer.example/graphics/result-update.mjs',
      setup: (g) => {
        let calls = 0;
        return {
          update(prev, next) {
            g.setResult(`${prev.text} -> ${next.text} (${++calls})`);
            return {};
          },
        };
      },
    });
    const tag = `result-update-${++tagCount}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as OgrafGraphic<
      typeof descriptor
    >;
    document.body.append(element);
    await element.load(load);
    await element.playAction({});
    // The second call's: the first, when it was called, is dropped.
    expect(await element.updateAction({ data: { text: 'A' } })).toEqual({
      statusCode: 200,
      result: 'Hello -> A (2)',
    });
  });

  test('asked again on air when the data changed before it ran', async () => {
    const { element, asked, log, graphic } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const data = { text: 'A' };
    const updated = element.updateAction({ data, skipAnimation: true });
    // Read when it runs, as before.
    data.text = 'B';
    expect(await updated).toEqual({ statusCode: 200 });
    expect(asked).toEqual([
      'Hello -> A (step 0, on air, data A)',
      'Hello -> B (step 0, on air, data B)',
    ]);
    // B, with the in-place update B was asked for.
    expect(log.slice(-3)).toEqual(['out Hello', 'render B', 'in B']);
    expect(graphic().data).toMatchObject({ text: 'B' });
  });

  test('refused when it runs, when its data changed to data update() refuses', async () => {
    const { element, asked, graphic } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const data = { text: 'A' };
    const updated = element.updateAction({ data, skipAnimation: true });
    data.text = 'BAD';
    expect(await updated).toMatchObject({ statusCode: 400 });
    expect(asked).toEqual([
      'Hello -> A (step 0, on air, data A)',
      'Hello -> BAD (step 0, on air, data BAD)',
    ]);
    expect(graphic().data).toMatchObject({ text: 'Hello' });
  });

  test('asked again when the data shown changed before it ran', async () => {
    const { element, asked, started, graphic } = makeGraphic({
      update: (prev) => {
        if (prev.text === 'MUTATED') {
          throw new UnsupportedError('Mutated prev');
        }
        return 'in-place';
      },
    });
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    // Cut short, the take changes the data object it shows.
    const finish = take.finish.bind(take);
    take.finish = () => {
      graphic().data.text = 'MUTATED';
      finish();
    };
    expect(
      await element.updateAction({ data: { text: 'A' }, skipAnimation: true })
    ).toMatchObject({ statusCode: 400, statusMessage: 'Mutated prev' });
    await played;
    expect(asked).toEqual([
      'Hello -> A (step 0, on air, data A)',
      'MUTATED -> A (step 0, on air, data A)',
    ]);
  });
});

describe('update() asked only when the update runs', () => {
  test('behind a play that has not started: refused after the cut', async () => {
    const { element, started, cut, asked } = makeGraphic();
    await element.load(load);
    const played = element.playAction({});
    const refused = element.updateAction({ data: { text: 'BAD' } });
    expect(asked).toEqual([]);
    (await started('take 0')).end();
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    expect(await refused).toMatchObject({ statusCode: 400 });
    expect(asked).toEqual(['Hello -> BAD (step 0, on air, data BAD)']);
    expect(cut()).toEqual(['take 0']);
  });

  test('behind a play whose step() refuses: decided in the state left', async () => {
    const { element, graphic, asked } = makeGraphic({
      stepCount: 3,
      refuseStep: 1,
      update: (_prev, _next, g) => {
        if (g.currentStep === 1) throw new UnsupportedError('Not at step 1');
        return 'in-place';
      },
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const stepped = element.playAction({ skipAnimation: true });
    const updated = element.updateAction({
      data: { text: 'A' },
      skipAnimation: true,
    });
    expect(await stepped).toEqual({
      statusCode: 400,
      statusMessage: 'step refuses 1',
      currentStep: 0,
    });
    expect(await updated).toEqual({ statusCode: 200 });
    expect(asked).toEqual(['Hello -> A (step 0, on air, data A)']);
    expect(graphic().data).toMatchObject({ text: 'A' });
  });

  test('behind an update that has not started: prev is its data', async () => {
    const { element, cut, asked, graphic } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const first = element.updateAction({ data: { text: 'A' } });
    const second = element.updateAction({ data: { text: 'BAD' } });
    expect(await first).toEqual({ statusCode: 200 });
    expect(await second).toMatchObject({ statusCode: 400 });
    // The first was asked when it was called (nothing ran) and when it ran.
    expect(asked).toEqual([
      'Hello -> A (step 0, on air, data A)',
      'Hello -> A (step 0, on air, data A)',
      'A -> BAD (step 0, on air, data BAD)',
    ]);
    expect(cut()).toEqual(['take 0', 'out Hello', 'in A']);
    expect(graphic().data).toMatchObject({ text: 'A' });
  });

  test("during an in-place update's out: refused after the cut", async () => {
    const { element, started, cut, asked, graphic } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const updated = element.updateAction({ data: { text: 'A' } });
    await started('out Hello');
    const refused = element.updateAction({ data: { text: 'BAD' } });
    expect(await updated).toEqual({ statusCode: 200 });
    expect(await refused).toMatchObject({ statusCode: 400 });
    expect(asked.at(-1)).toBe('A -> BAD (step 0, on air, data BAD)');
    expect(cut()).toEqual(['take 0', 'out Hello', 'in A']);
    expect(graphic().data).toMatchObject({ text: 'A' });
  });

  test("during a retake's takeout: refused after the cut", async () => {
    const { element, started, cut, graphic } = makeGraphic({
      update: () => 'retake',
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const updated = element.updateAction({ data: { text: 'A' } });
    await started('takeout Hello');
    const refused = element.updateAction({ data: { text: 'BAD' } });
    expect(await updated).toEqual({ statusCode: 200 });
    expect(await refused).toMatchObject({ statusCode: 400 });
    expect(cut()).toEqual(['take 0', 'takeout Hello', 'take 0']);
    expect(graphic().data).toMatchObject({ text: 'A' });
  });

  test('behind a custom action that has not started: refused after the cut', async () => {
    const { element, started, cut, asked } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const flashed = element.customAction({ id: 'flash', payload: undefined });
    const refused = element.updateAction({ data: { text: 'BAD' } });
    expect(asked).toEqual([]);
    await started('flash');
    expect(await flashed).toEqual({ statusCode: 200 });
    expect(await refused).toMatchObject({ statusCode: 400 });
    expect(cut()).toEqual(['take 0', 'flash']);
  });

  test('while the take-out after the hold runs: rendered off air', async () => {
    const { element, started, cut, asked, log, graphic } = makeGraphic({
      stepCount: 0,
      hold: 10,
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await started('takeout Hello');
    expect(await element.updateAction({ data: { text: 'BAD' } })).toEqual({
      statusCode: 200,
    });
    expect(asked).toEqual([]);
    expect(cut()).toEqual(['take 0', 'takeout Hello']);
    expect(log.at(-1)).toBe('render BAD');
    expect(graphic().onAir).toBe(false);
  });

  test('behind a loop failure: rendered off air', async () => {
    const { element, started, asked, log, graphic, failLoop } = makeGraphic({
      stepCount: 2,
      loop: true,
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const stepped = element.playAction({});
    await started('step 1 from 0');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    failLoop(new Error('Loop broke'));
    // The failure queued behind the step.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await element.updateAction({ data: { text: 'BAD' } })).toEqual({
      statusCode: 200,
    });
    expect(await stepped).toEqual({ statusCode: 200, currentStep: 1 });
    expect(asked).toEqual([]);
    expect(log.at(-1)).toBe('render BAD');
    expect(graphic().onAir).toBe(false);
  });
});

describe('an update off air', () => {
  test('is not asked: during a stop, it cuts the takeout short as before', async () => {
    const { element, started, cut, asked, log } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const stopped = element.stopAction({});
    await started('takeout Hello');
    expect(await element.updateAction({ data: { text: 'BAD' } })).toEqual({
      statusCode: 200,
    });
    expect(await stopped).toEqual({ statusCode: 200 });
    expect(asked).toEqual([]);
    expect(cut()).toEqual(['take 0', 'takeout Hello']);
    expect(log.at(-1)).toBe('render BAD');
  });
});

describe('a refusal once the update runs', () => {
  test('from out(): 400, and the take it cut short is at its end', async () => {
    const { element, started, cut, graphic } = makeGraphic({
      refuse: { hook: 'out', text: 'Hello' },
    });
    await element.load(load);
    const played = element.playAction({});
    await started('take 0');
    expect(await element.updateAction({ data: { text: 'A' } })).toMatchObject({
      statusCode: 400,
      statusMessage: 'out refuses Hello',
    });
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    expect(cut()).toEqual(['take 0']);
    expect(graphic().onAir).toBe(true);
    expect(graphic().data).toMatchObject({ text: 'Hello' });
  });

  test('from prepare: 400, and the take it cut short is at its end', async () => {
    const { element, started, cut, graphic } = makeGraphic({
      update: () => 'retake',
      refuse: { hook: 'prepare', text: 'A' },
    });
    await element.load(load);
    const played = element.playAction({});
    await started('take 0');
    expect(await element.updateAction({ data: { text: 'A' } })).toMatchObject({
      statusCode: 400,
      statusMessage: 'prepare refuses A',
    });
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    // The retake's takeout had started: off air, with the old data, its
    // takeout stopped there (the docs' first exception).
    expect(cut()).toEqual(['take 0', 'takeout Hello']);
    expect(graphic().onAir).toBe(false);
    expect(graphic().data).toMatchObject({ text: 'Hello' });
  });
});

describe('the early answer only refuses', () => {
  test("a throw from the merge is the run's: 500, as before", async () => {
    const { element, asked, graphic } = makeGraphic();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const data = {
      get text(): string {
        throw new Error('getter');
      },
    };
    expect(await element.updateAction({ data })).toEqual({
      statusCode: 500,
      statusMessage: 'getter',
    });
    expect(asked).toEqual([]);
    expect(graphic().onAir).toBe(false);
  });

  test("a throw reading the request is the run's: 500, as before", async () => {
    const { element, asked, graphic } = makeGraphic();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const params = {
      get data(): Record<string, unknown> {
        throw new Error('params getter');
      },
    };
    expect(await element.updateAction(params)).toEqual({
      statusCode: 500,
      statusMessage: 'params getter',
    });
    expect(asked).toEqual([]);
    expect(graphic().onAir).toBe(false);
  });

  test("a refusal from the merge is the run's: after the cut, as before", async () => {
    const { element, started, cut, asked } = makeGraphic();
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    const data = {
      get text(): string {
        throw new UnsupportedError('getter');
      },
    };
    expect(await element.updateAction({ data })).toMatchObject({
      statusCode: 400,
      statusMessage: 'getter',
    });
    expect(cut()).toEqual(['take 0']);
    expect(asked).toEqual([]);
    take.end();
    await played;
  });

  test("reading the request can't set the running play's result", async () => {
    const { element, started, graphic } = makeGraphic({
      onTake: (g) => g.setResult('take result'),
    });
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    const data = {
      get text(): string {
        graphic().setResult('request result');
        return 'BAD';
      },
    };
    expect(await element.updateAction({ data })).toMatchObject({
      statusCode: 400,
    });
    take.end();
    expect(await played).toMatchObject({
      statusCode: 200,
      result: 'take result',
    });
  });

  test('an update() that throws an Error: 500, asked when called and when it runs', async () => {
    let calls = 0;
    const { element, started } = makeGraphic({
      update: () => {
        calls++;
        throw new Error('broken update');
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await element.load(load);
    const played = element.playAction({});
    await started('take 0');
    const result = await element.updateAction({
      data: { text: 'A' },
      skipAnimation: true,
    });
    await played;
    expect(result).toEqual({ statusCode: 500, statusMessage: 'broken update' });
    expect(calls).toBe(2);
  });

  test('accepted, asked again with the prev the cut leaves (-0)', async () => {
    const { element, graphic, asked, started } = makeGraphic({
      update: (prev) => {
        if (Object.is(prev.n, -0)) throw new UnsupportedError('negative zero');
        return 'in-place';
      },
    });
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    // Cut short, the take writes -0, which JSON tells not from 0.
    const finish = take.finish.bind(take);
    take.finish = () => {
      graphic().data.n = -0;
      finish();
    };
    expect(
      await element.updateAction({ data: { text: 'A' }, skipAnimation: true })
    ).toMatchObject({ statusCode: 400, statusMessage: 'negative zero' });
    await played;
    expect(asked).toEqual([
      'Hello -> A (step 0, on air, data A)',
      'Hello -> A (step 0, on air, data A)',
    ]);
  });

  test('accepted, asked again with the prev the cut leaves (a key set to undefined)', async () => {
    const { element, graphic, started } = makeGraphic({
      update: (prev) => {
        if (Object.hasOwn(prev, 'extra')) throw new UnsupportedError('extra');
        return 'in-place';
      },
    });
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    const finish = take.finish.bind(take);
    take.finish = () => {
      (graphic().data as Record<string, unknown>).extra = undefined;
      finish();
    };
    expect(
      await element.updateAction({ data: { text: 'A' }, skipAnimation: true })
    ).toMatchObject({ statusCode: 400, statusMessage: 'extra' });
    await played;
  });
});

describe('an early refusal waits for a failure that has happened', () => {
  test('a take failed already: the update runs after the failure, off air', async () => {
    const { element, started, graphic, asked } = makeGraphic();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    take.fail(new Error('take failed'));
    const updated = element.updateAction({
      data: { text: 'BAD' },
      skipAnimation: true,
    });
    expect(await played).toMatchObject({ statusCode: 500 });
    expect(await updated).toEqual({ statusCode: 200 });
    // Asked when it was called; off air when it ran, so not again.
    expect(asked).toEqual(['Hello -> BAD (step 0, on air, data BAD)']);
    expect(graphic().onAir).toBe(false);
    expect(graphic().data).toMatchObject({ text: 'BAD' });
  });

  test.each([
    ['a Promise subclass', class Finished extends Promise<void> {}],
    ["another realm's Promise", runInNewContext('Promise')],
  ] as [string, PromiseConstructor][])(
    'a take failed already, its finished %s: the update runs after the failure, off air',
    async (_, PromiseType) => {
      const { element, started, graphic } = makeGraphic({ PromiseType });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await element.load(load);
      const played = element.playAction({});
      const take = await started('take 0');
      take.fail(new Error('take failed'));
      await Promise.resolve();
      const updated = element.updateAction({
        data: { text: 'BAD' },
        skipAnimation: true,
      });
      expect(await played).toMatchObject({ statusCode: 500 });
      expect(await updated).toEqual({ statusCode: 200 });
      expect(graphic().onAir).toBe(false);
      expect(graphic().data).toMatchObject({ text: 'BAD' });
    }
  );

  test('a take failed already, its finished a subclass whose then delays a rejection: the intrinsic then sees it', async () => {
    class Delayed extends Promise<void> {
      override then<A = void, B = never>(
        yes?: ((value: void) => A | PromiseLike<A>) | null,
        no?: ((reason: unknown) => B | PromiseLike<B>) | null
      ): Promise<A | B> {
        if (yes || !no) return super.then(yes, no);
        return super.then(yes, async (error) => {
          await Promise.resolve();
          await Promise.resolve();
          return no(error);
        });
      }
    }
    const { element, started, graphic } = makeGraphic({
      PromiseType: Delayed as PromiseConstructor,
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    take.fail(new Error('take failed'));
    await Promise.resolve();
    const updated = element.updateAction({
      data: { text: 'BAD' },
      skipAnimation: true,
    });
    expect(await played).toMatchObject({ statusCode: 500 });
    expect(await updated).toEqual({ statusCode: 200 });
    expect(graphic().data).toMatchObject({ text: 'BAD' });
  });

  test('a skipped take whose finish() throws: an update called meanwhile runs after the failure, off air', async () => {
    let updated: Promise<unknown> | undefined;
    const { element, graphic } = makeGraphic({
      onTake: (_, take) => {
        take.finishThrows = new Error('finish failed');
        queueMicrotask(() => {
          updated = element.updateAction({
            data: { text: 'BAD' },
            skipAnimation: true,
          });
        });
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await element.load(load);
    expect(await element.playAction({ skipAnimation: true })).toMatchObject({
      statusCode: 500,
    });
    expect(await updated).toEqual({ statusCode: 200 });
    expect(graphic().onAir).toBe(false);
    expect(graphic().data).toMatchObject({ text: 'BAD' });
  });

  test('a take failed already: a play called next runs after the update', async () => {
    const { element, started, graphic, log } = makeGraphic();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await element.load(load);
    const played = element.playAction({});
    const take = await started('take 0');
    take.fail(new Error('take failed'));
    const updated = element.updateAction({
      data: { text: 'BAD' },
      skipAnimation: true,
    });
    const replayed = element.playAction({ skipAnimation: true });
    expect(await played).toMatchObject({ statusCode: 500 });
    expect(await updated).toEqual({ statusCode: 200 });
    expect(await replayed).toEqual({ statusCode: 200, currentStep: 0 });
    // Taken with BAD, rendered off air by the update first.
    expect(log.slice(-2)).toEqual(['render BAD', 'take 0']);
    expect(graphic().data).toMatchObject({ text: 'BAD' });
  });

  test('a loop failed already: the update runs ahead of the failure, refused after the cut', async () => {
    const { element, started, cut, asked, graphic, failLoop } = makeGraphic({
      loop: true,
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await element.load(load);
    const played = element.playAction({});
    await started('take 0');
    failLoop(new Error('Loop broke'));
    expect(await element.updateAction({ data: { text: 'BAD' } })).toMatchObject(
      { statusCode: 400 }
    );
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    expect(cut()).toEqual(['take 0']);
    expect(asked).toEqual([
      'Hello -> BAD (step 0, on air, data BAD)',
      'Hello -> BAD (step 0, on air, data BAD)',
    ]);
    await vi.waitFor(() => expect(graphic().onAir).toBe(false));
  });

  test('a newer action called before the check: the update is queued ahead of it, refused after the cut', async () => {
    const { element, started, cut, asked } = makeGraphic();
    await element.load(load);
    const played = element.playAction({});
    await started('take 0');
    const refused = element.updateAction({ data: { text: 'BAD' } });
    const flashed = element.customAction({ id: 'flash', payload: undefined });
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    expect(await refused).toMatchObject({ statusCode: 400 });
    (await started('flash')).end();
    expect(await flashed).toEqual({ statusCode: 200 });
    expect(cut()).toEqual(['take 0']);
    expect(asked).toEqual([
      'Hello -> BAD (step 0, on air, data BAD)',
      'Hello -> BAD (step 0, on air, data BAD)',
    ]);
  });
});

describe('in a non-real-time schedule', () => {
  test('a refused update changes nothing: the take plays on', async () => {
    const descriptor = defineGraphic({
      id: 'refused-update-nrt',
      name: 'Refused update, non-real time',
      schema,
      stepCount: 1,
      supportsNonRealTime: true,
    });
    const states: string[] = [];
    const Element = ografElement(descriptor, {
      url: 'https://renderer.example/graphics/refused-update-nrt.mjs',
      setup: (g) => ({
        seek(ms) {
          const state = g.stateAt(ms, { take: 1000, updateIn: 300 });
          states.push(`${ms}: ${state.phase} ${state.data.text}`);
        },
        update(_prev, next) {
          if (next.text === 'BAD') throw new UnsupportedError('No BAD');
          return {};
        },
      }),
    });
    const tag = `refused-update-nrt-${++tagCount}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as OgrafGraphic<
      typeof descriptor
    >;
    document.body.append(element);
    await element.load({ ...load, renderType: 'non-realtime' });
    await element.setActionsSchedule({
      schedule: [
        { timestamp: 0, action: { type: 'playAction', params: {} } },
        {
          timestamp: 500,
          action: { type: 'updateAction', params: { data: { text: 'BAD' } } },
        },
      ],
    });
    for (const timestamp of [400, 700, 1200]) {
      await element.goToTime({ timestamp });
    }
    expect(states).toEqual([
      '400: in Hello',
      '700: in Hello',
      '1200: on Hello',
    ]);
  });
});

// Sol, item 42 with tempo, review round 1: the plan asks update() before
// the cut only for an animator that does so live (a chained one, `after`).
describe('an animator that plans as the queue plays, without after', () => {
  test('a refused update cuts the take short, live and planned', async () => {
    const descriptor = defineGraphic({
      id: 'unchained-supersede',
      name: 'unchained supersede',
      stepCount: 1,
      supportsNonRealTime: true,
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    });
    const takes: FakeAnimation[] = [];
    const make = async (renderType: 'realtime' | 'non-realtime') => {
      const host = document.body.appendChild(document.createElement('div'));
      const g = new GraphicController(host, descriptor, {
        url: 'https://renderer.example/unchained.mjs',
        animator: (): Animator<AnimationHandle> => ({
          supersedes: true,
          toHandle: (handle) => handle,
          seek: () => undefined,
        }),
        setup: () => ({
          take: () => {
            const take = new FakeAnimation('take');
            takes.push(take);
            return take;
          },
          update: () => {
            throw new UnsupportedError('No update');
          },
        }),
      });
      expect(
        await g.load({ renderType, renderCharacteristics: {} })
      ).toMatchObject({ statusCode: 200 });
      return { g, host };
    };
    const live = await make('realtime');
    const exported = await make('non-realtime');
    try {
      const playing = live.g.playAction();
      await vi.waitFor(() => expect(takes).toHaveLength(1));
      expect(await live.g.updateAction({ data: { text: 'B' } })).toMatchObject({
        statusCode: 400,
      });
      await playing;
      // Live asks when the update runs, after it cut the take short.
      expect(takes[0]!.cutShort).toBe(true);
      await exported.g.setActionsSchedule({
        schedule: [
          { timestamp: 0, action: { type: 'playAction', params: {} } },
          {
            timestamp: 210,
            action: { type: 'updateAction', params: { data: { text: 'B' } } },
          },
        ],
      });
      // So does the plan.
      expect(exported.g.planned({ take: 500 }).segments[0]!.duration).toBe(210);
    } finally {
      for (const { g, host } of [live, exported]) {
        await g.dispose();
        host.remove();
      }
    }
  });
});
