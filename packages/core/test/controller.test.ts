import {
  defineGraphic,
  gdd,
  Type,
  type GraphicDescriptor,
} from '@taktful/schema';
import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import type { Graphic, GraphicHooks } from '../src/controller.ts';
import { createGraphic, ografElement, ografSetup } from '../src/create.ts';
import type {
  OgrafElementConstructor,
  OgrafElementOf,
  OgrafGraphic,
} from '../src/element.ts';
import { UnsupportedError, type ReturnPayload } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

/** An animation the test ends by hand, or that ends early when finished. */
class FakeAnimation implements AnimationHandle {
  readonly finished: Promise<void>;
  cutShort = false;
  cancelled = false;
  private resolve!: () => void;

  readonly name: string;

  constructor(name: string) {
    this.name = name;
    this.finished = new Promise((resolve) => (this.resolve = resolve));
  }

  finish(): void {
    this.cutShort = true;
    this.resolve();
  }

  cancel(): void {
    this.cancelled = true;
    this.resolve();
  }

  end(): void {
    this.resolve();
  }
}

const schema = gdd.object({
  text: gdd.singleLine({ default: 'Hello', maxLength: 20 }),
  size: gdd.integer({ default: 32, minimum: 16, maximum: 56 }),
});

let tagCount = 0;
function create<D extends GraphicDescriptor>(
  Element: OgrafElementConstructor<D>
): OgrafGraphic<D> {
  const tag = `test-graphic-${++tagCount}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<D>;
  document.body.append(element);
  return element;
}

function makeGraphic(
  options: {
    stepCount?: number;
    /** Ms on screen for stepCount 0. */
    hold?: number;
    fail?: string;
    /** build() waits for this, to test dispose() during load(). */
    buildGate?: Promise<void>;
    /** prepare() waits for this, so an update stays busy. */
    changeGate?: Promise<void>;
    /** Updates take out and in again instead of animating in place. */
    retake?: boolean;
    /** A loop runs while on air. */
    loop?: boolean;
  } = {}
) {
  const descriptor = defineGraphic({
    id: 'test',
    name: 'Test',
    schema,
    stepCount: options.stepCount ?? 1,
    customActions: [
      { id: 'flash', name: 'Flash', schema: null },
      {
        id: 'celebrate',
        name: 'Celebrate',
        schema: gdd.object({
          team: gdd.select(['home', 'away'], { default: 'home' }),
          times: gdd.integer({ default: 1, minimum: 1 }),
        }),
      },
    ],
  });
  const log: string[] = [];
  const animations: FakeAnimation[] = [];
  let gated = false;
  const animation = (name: string) => {
    if (options.fail === name) throw new Error(`${name} failed`);
    const fake = new FakeAnimation(name);
    animations.push(fake);
    log.push(name);
    return fake;
  };

  let graphic!: Graphic<typeof descriptor>;
  let loopAnimation: FakeAnimation | undefined;
  const Element = ografElement(descriptor, {
    url: 'https://renderer.example/graphics/test.mjs',
    setup(g) {
      graphic = g;
      return {
        async build() {
          await options.buildGate;
          g.stage.append(document.createElement('p'));
          log.push(`build ${g.data.text}`);
        },
        async prepare(data) {
          // Only the first update waits, so the test can open the gate.
          if (options.changeGate && gated) await options.changeGate;
          gated = true;
          return `prepared ${data.text}`;
        },
        render(data, prepared) {
          // `prepared` is typed from prepare(): a string.
          log.push(`render ${data.text} (${prepared?.toUpperCase() ?? ''})`);
        },
        recover: () => void log.push('recover'),
        take: (step) => animation(`take ${step}`),
        step: (to, from) => animation(`step ${to} from ${from}`),
        takeout: () => animation('takeout'),
        update(prev, next) {
          if (options.retake) return undefined;
          return { in: () => animation(`update ${prev.text} -> ${next.text}`) };
        },
        hold: () => options.hold ?? 5000,
        whileOnAir() {
          if (!options.loop) return undefined;
          loopAnimation = new FakeAnimation('loop');
          log.push('loop');
          return loopAnimation;
        },
        actions: {
          flash: () => animation('custom flash'),
          // The payload is typed from the action's schema.
          celebrate: (payload) =>
            animation(`custom celebrate ${JSON.stringify(payload)}`),
        },
      };
    },
  });

  const element = create(Element);
  /** The log without the render lines, which most tests do not care for. */
  const actions = () => log.filter((l) => !l.startsWith('render'));
  return {
    element,
    log,
    actions,
    animations,
    graphic: () => graphic,
    loop: () => loopAnimation,
  };
}

/** Wait for animation number `n` (1-based) to start, then end it. */
async function endNth(animations: FakeAnimation[], n: number) {
  await vi.waitFor(() => expect(animations.length).toBeGreaterThanOrEqual(n));
  animations[n - 1]!.end();
}

const load = { renderType: 'realtime', renderCharacteristics: {} } as const;

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('GraphicController', () => {
  test('actions before load() are refused', async () => {
    const { element } = makeGraphic();
    expect(await element.playAction({})).toMatchObject({ statusCode: 409 });
  });

  test('load merges data, reports bad fields, then play and stop', async () => {
    const { element, actions, animations, graphic } = makeGraphic();
    const loaded = await element.load({
      ...load,
      data: { text: 'Hi', size: 99 },
    });
    expect(loaded?.statusCode).toBe(200);
    expect(loaded?.statusMessage).toMatch(/^size must be/);
    expect(actions()).toEqual(['build Hi']);

    const played = element.playAction({});
    await endNth(animations, 1);
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });

    const stopped = element.stopAction({});
    await endNth(animations, 2);
    expect(await stopped).toEqual({ statusCode: 200 });
    expect(actions()).toEqual(['build Hi', 'take 0', 'takeout']);
    expect(graphic().onAir).toBe(false);
  });

  test('play past the last step goes to the end', async () => {
    const { element, actions } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    const end = await element.playAction({ skipAnimation: true });
    // At the end there is no step: the key is there, undefined, as the
    // spec's types have it.
    expect(end).toHaveProperty('currentStep', undefined);
    expect(Object.keys(end)).toEqual(['statusCode', 'currentStep']);
    expect(actions().at(-1)).toBe('takeout');
  });

  test('skipAnimation cuts the animation short', async () => {
    const { element, animations } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    expect(animations[0]?.cutShort).toBe(true);
  });

  test('a newer action supersedes the running one, and both resolve', async () => {
    const { element, actions, animations } = makeGraphic();
    await element.load(load);
    const played = element.playAction({});
    await vi.waitFor(() => expect(animations).toHaveLength(1));
    const stopped = element.stopAction({});
    await endNth(animations, 2);
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    expect(await stopped).toEqual({ statusCode: 200 });
    expect(animations.map((a) => [a.name, a.cutShort])).toEqual([
      ['take 0', true],
      ['takeout', false],
    ]);
    expect(actions().slice(1)).toEqual(['take 0', 'takeout']);
  });

  test('stop with nothing on screen does nothing', async () => {
    const { element, actions } = makeGraphic();
    await element.load(load);
    expect(await element.stopAction({})).toEqual({ statusCode: 200 });
    expect(actions()).toEqual(['build Hello']);
  });

  test('updates merge partially and skip when nothing changed', async () => {
    const { element, actions } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await element.updateAction({ data: { text: 'A' }, skipAnimation: true });
    await element.updateAction({ data: { text: 'A' }, skipAnimation: true });
    const result = await element.updateAction({
      // Not the data's type: as from a renderer.
      data: { size: 'big' } as never,
      skipAnimation: true,
    });
    expect(result?.statusMessage).toMatch(/^size must be/);
    expect(actions().slice(2)).toEqual(['update Hello -> A']);
  });

  test('custom actions: known ids run, unknown ids are refused', async () => {
    const { element, actions } = makeGraphic();
    await element.load(load);
    expect(
      await element.customAction({
        id: 'flash',
        payload: null,
        skipAnimation: true,
      })
    ).toEqual({ statusCode: 200 });
    expect(
      await element.customAction({ id: 'nope', payload: null })
    ).toMatchObject({ statusCode: 400 });
    expect(actions().at(-1)).toBe('custom flash');
  });

  test('a payload is checked against its schema, defaults filled in', async () => {
    const { element, actions, graphic } = makeGraphic();
    await element.load(load);
    expect(
      await element.customAction({
        id: 'celebrate',
        payload: { team: 'away' },
        skipAnimation: true,
      })
    ).toEqual({ statusCode: 200 });
    expect(actions().at(-1)).toBe('custom celebrate {"team":"away","times":1}');
    const refused = await element.customAction({
      id: 'celebrate',
      payload: { team: 'nobody' },
    });
    expect(refused?.statusCode).toBe(400);
    expect(refused?.statusMessage).toMatch(/^payload\.team must be one of/);
    expect(graphic().onAir).toBe(false);
  });

  test('an anyOf refusal names the fields, in an update and in a payload', async () => {
    const nameOrTitle = gdd.object(
      {
        name: Type.Optional(gdd.singleLine()),
        title: Type.Optional(gdd.singleLine()),
      },
      { anyOf: [{ required: ['name'] }, { required: ['title'] }] }
    );
    const descriptor = defineGraphic({
      id: 'either',
      name: 'Either',
      schema: nameOrTitle,
      customActions: [{ id: 'set', name: 'Set', schema: nameOrTitle }],
    });
    const element = create(
      ografElement(descriptor, {
        url: 'https://renderer.example/graphics/either.mjs',
        setup: () => ({ render() {}, actions: { set() {} } }),
      })
    );
    await element.load({ ...load, data: { name: 'N' } });
    const updated = await element.updateAction({
      data: { name: null } as never,
      skipAnimation: true,
    });
    expect(updated).toEqual({
      statusCode: 200,
      statusMessage: 'data needs name or title, kept the data before',
    });
    const refused = await element.customAction({ id: 'set', payload: {} });
    expect(refused).toMatchObject({
      statusCode: 400,
      statusMessage: 'payload needs name or title',
    });
  });

  test('assetUrl resolves relative paths against the module', () => {
    const host = document.createElement('div');
    const graphic = createGraphic(
      host,
      defineGraphic({ id: 'a', name: 'A', schema }),
      {
        url: 'https://renderer.example/graphics/lower-third.mjs',
        setup: () => ({}),
      }
    );
    const asset = (path: string) => graphic.assetUrl(path);
    expect(asset('images/logo.svg')).toBe(
      'https://renderer.example/graphics/images/logo.svg'
    );
    expect(asset('https://cdn.example/a.png')).toBe(
      'https://cdn.example/a.png'
    );
    expect(asset('data:image/png;base64,AA')).toBe('data:image/png;base64,AA');
    expect(asset('/root.png')).toBe('/root.png');
    expect(asset('')).toBe('');
  });

  test('a hook that throws gives 500 and goes off air', async () => {
    const { element, actions, graphic } = makeGraphic({
      fail: 'take 0',
    });
    await element.load(load);
    expect(await element.playAction({})).toEqual({
      statusCode: 500,
      statusMessage: 'take 0 failed',
    });
    expect(actions().at(-1)).toBe('recover');
    expect(graphic().onAir).toBe(false);
  });

  const unreadable = (error: Error) =>
    Object.defineProperty(error, 'message', {
      get() {
        throw new Error('reading the message');
      },
    });
  test.each([
    ['a value with no string form', () => Object.create(null) as unknown, 500],
    [
      'an Error with a throwing message getter',
      () => unreadable(new Error()),
      500,
    ],
    [
      'a revoked Proxy',
      () => {
        const { proxy, revoke } = Proxy.revocable({}, {});
        revoke();
        return proxy;
      },
      500,
    ],
    [
      'a refusal with a throwing message getter',
      () => unreadable(new UnsupportedError('later', 409, { later: true })),
      409,
    ],
  ] as const)(
    'a hook that throws %s still answers',
    async (_name, make, statusCode) => {
      const reason = make();
      const element = create(
        ografElement(defineGraphic({ id: 'throws', name: 'Throws', schema }), {
          url: 'https://x/throws.mjs',
          setup: () => ({
            take() {
              throw reason;
            },
          }),
        })
      );
      await element.load(load);
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const answer = await element.playAction({});
        expect(answer).toMatchObject({
          statusCode,
          statusMessage: 'a thrown object whose message cannot be read',
        });
        if (statusCode === 409) expect(answer.result).toEqual({ later: true });
        else expect(logged.mock.calls[0]?.[0]).toBe(reason);
      } finally {
        logged.mockRestore();
      }
    }
  );

  test.each(['statusCode', 'result'] as const)(
    'a refusal with an unreadable %s still answers',
    async (field) => {
      const reason = Object.defineProperty(
        new UnsupportedError('later', 409, { later: true }),
        field,
        {
          get() {
            throw new Error('reading ' + field);
          },
        }
      );
      const element = create(
        ografElement(
          defineGraphic({ id: 'refuses', name: 'Refuses', schema }),
          {
            url: 'https://x/refuses.mjs',
            setup: () => ({
              take() {
                throw reason;
              },
            }),
          }
        )
      );
      await element.load(load);
      expect(await element.playAction({})).toEqual({
        statusMessage: 'later',
        currentStep: undefined,
        ...(field === 'statusCode'
          ? { statusCode: 400, result: { later: true } }
          : { statusCode: 409 }),
      });
    }
  );

  test('a failed update on air keeps the old data and goes off air', async () => {
    const { element, actions, graphic } = makeGraphic({
      fail: 'update Hello -> Boom',
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    expect(
      await element.updateAction({
        data: { text: 'Boom' },
        skipAnimation: true,
      })
    ).toMatchObject({ statusCode: 500 });
    expect(graphic().data.text).toBe('Hello');
    expect(graphic().onAir).toBe(false);
    expect(actions().at(-1)).toBe('recover');
    // Played again, it takes in from the start.
    await element.playAction({ skipAnimation: true });
    expect(actions().at(-1)).toBe('take 0');
  });

  test('stepCount 0: plays once, takes itself out, starts over when played again', async () => {
    vi.useFakeTimers();
    const { element, actions, animations, graphic } = makeGraphic({
      stepCount: 0,
      hold: 8000,
    });
    await element.load(load);
    expect(await element.playAction({ skipAnimation: true })).toEqual({
      statusCode: 200,
    });
    expect(graphic().onAir).toBe(true);
    await vi.advanceTimersByTimeAsync(4000);
    // Played again during the hold: out, in, and a new hold.
    await element.playAction({ skipAnimation: true });
    expect(actions().slice(1)).toEqual(['take 0', 'takeout', 'take 0']);
    await vi.advanceTimersByTimeAsync(7000);
    expect(graphic().onAir).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    // The take-out after the hold animates.
    await endNth(animations, 4);
    await vi.waitFor(() => expect(graphic().onAir).toBe(false));
    expect(actions().at(-1)).toBe('takeout');
  });

  test.each([
    ['an update that changes nothing', { data: { text: 'Hello' } }],
    ['an update with an invalid field', { data: { size: 'big' } as never }],
    ['an update that changes the data', { data: { text: 'New' } }],
  ])('%s during the hold keeps the deadline', async (_name, update) => {
    vi.useFakeTimers();
    const { element, actions, graphic } = makeGraphic({
      stepCount: 0,
      hold: 8000,
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await vi.advanceTimersByTimeAsync(4000);
    await element.updateAction({ ...update, skipAnimation: true });
    await element.customAction({
      id: 'flash',
      payload: null,
      skipAnimation: true,
    });
    // The take-out comes at 8 s from the take, not from the update.
    await vi.advanceTimersByTimeAsync(3900);
    expect(graphic().onAir).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(actions().at(-1)).toBe('takeout'));
  });

  test('a play cut short by an update still takes itself out', async () => {
    vi.useFakeTimers();
    const { element, actions, animations } = makeGraphic({
      stepCount: 0,
      hold: 8000,
    });
    await element.load(load);
    const results = Promise.all([
      element.playAction({}),
      element.updateAction({ data: {} }),
    ]);
    await results;
    expect(animations[0]?.cutShort).toBe(true);
    await vi.advanceTimersByTimeAsync(8100);
    await vi.waitFor(() => expect(actions().at(-1)).toBe('takeout'));
  });

  test('a take-out that fires while a play is queued does not stop the new play', async () => {
    vi.useFakeTimers();
    const { element, actions, graphic } = makeGraphic({
      stepCount: 0,
      hold: 1000,
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await vi.advanceTimersByTimeAsync(990);
    // A play is queued, and the deadline passes before it runs: the take-out
    // is queued behind the play.
    const play = element.playAction({ skipAnimation: true });
    vi.advanceTimersByTime(20);
    await play;
    await vi.advanceTimersByTimeAsync(0);
    expect(graphic().onAir).toBe(true);
    // The takeout of the play starting over, not the auto take-out.
    expect(actions().slice(-2)).toEqual(['takeout', 'take 0']);
  });

  test('a stop during the hold cancels the take-out timer', async () => {
    vi.useFakeTimers();
    const { element, actions } = makeGraphic({ stepCount: 0, hold: 8000 });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await element.stopAction({ skipAnimation: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(actions().filter((l) => l === 'takeout')).toHaveLength(1);
  });

  test('dispose during load wins: the graphic stays disposed and empty', async () => {
    let open!: () => void;
    const buildGate = new Promise<void>((resolve) => (open = resolve));
    const { element } = makeGraphic({ buildGate });
    const loaded = element.load(load);
    const disposed = element.dispose({});
    open();
    expect(await loaded).toMatchObject({ statusCode: 409 });
    expect(await disposed).toEqual({ statusCode: 200 });
    expect(await element.playAction({})).toMatchObject({ statusCode: 409 });
    const stage = element.shadowRoot!.querySelector('.ograf-stage')!;
    expect(stage.children).toHaveLength(0);
  });

  test('dispose during an action resolves both', async () => {
    const { element } = makeGraphic();
    await element.load(load);
    const played = element.playAction({});
    const disposed = element.dispose({});
    expect(await disposed).toEqual({ statusCode: 200 });
    expect(await played).toMatchObject({ statusCode: 200 });
    expect(await element.playAction({})).toMatchObject({ statusCode: 409 });
  });

  test('non-real-time is refused when not supported', async () => {
    const { element } = makeGraphic();
    expect(
      await element.load({
        renderType: 'non-realtime',
        renderCharacteristics: {},
      })
    ).toMatchObject({ statusCode: 400 });
  });

  test('the stage is scaled to the renderer resolution before layout', async () => {
    const { element } = makeGraphic();
    await element.load({
      renderType: 'realtime',
      renderCharacteristics: { resolution: { width: 1280, height: 720 } },
    });
    const stage =
      element.shadowRoot!.querySelector<HTMLElement>('.ograf-stage');
    expect(stage?.style.transform).toBe(
      'translate(0px, 0px) scale(0.6666666666666666)'
    );
  });
  test('an in-place update renders between its out and in animations', async () => {
    const { element, log } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    log.length = 0;
    await element.updateAction({ data: { text: 'B' }, skipAnimation: true });
    expect(log).toEqual(['render B (PREPARED B)', 'update Hello -> B']);
  });

  test('an update that is not in place takes out, renders, takes in', async () => {
    const { element, log } = makeGraphic({ retake: true });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    log.length = 0;
    await element.updateAction({ data: { text: 'B' }, skipAnimation: true });
    expect(log).toEqual(['takeout', 'render B (PREPARED B)', 'take 0']);
  });

  test('off air, an update renders without animating', async () => {
    const { element, log } = makeGraphic();
    await element.load(load);
    log.length = 0;
    await element.updateAction({ data: { text: 'B' } });
    expect(log).toEqual(['render B (PREPARED B)']);
  });

  test('whileOnAir runs from the take to the end of the takeout', async () => {
    const { element, actions, loop: loopOf } = makeGraphic({ loop: true });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    // The take is built first: one that refuses starts no loop.
    expect(actions().slice(1)).toEqual(['take 0', 'loop']);
    const loop = loopOf()!;
    expect(loop.cancelled).toBe(false);
    await element.stopAction({ skipAnimation: true });
    expect(loop.cancelled).toBe(true);
  });

  test('a graphic without a handler for a declared action fails to load', async () => {
    const descriptor = defineGraphic({
      id: 'missing',
      name: 'Missing',
      schema,
      customActions: [{ id: 'flash', name: 'Flash', schema: null }],
    });
    const element = create(
      ografElement(descriptor, { url: 'https://x/m.mjs', setup: () => ({}) })
    );
    const loaded = await element.load(load);
    expect(loaded?.statusCode).toBe(500);
    expect(loaded?.statusMessage).toMatch(
      /no handler for custom action "flash"/
    );
  });

  test('an action named like an Object method needs its own handler', async () => {
    const descriptor = defineGraphic({
      id: 'inherited',
      name: 'Inherited',
      schema,
      customActions: [{ id: 'toString', name: 'To string', schema: null }],
    });
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/i.mjs',
        // As plain JavaScript would have it, past the types.
        setup: () => ({ actions: {} }) as never,
      })
    );
    const loaded = await element.load(load);
    expect(loaded?.statusCode).toBe(500);
    expect(loaded?.statusMessage).toMatch(
      /no handler for custom action "toString"/
    );
  });

  test('setup() gets the Graphic, which reads the controller, and nothing more', async () => {
    const descriptor = defineGraphic({ id: 'view', name: 'View', schema });
    let seen!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/v.mjs',
        setup(g) {
          seen = g;
          return { take: () => undefined };
        },
      })
    );
    await element.load(load);
    expect(Object.isFrozen(seen)).toBe(true);
    // The protocol and what animators use stay with the controller.
    for (const key of [
      'load',
      'dispose',
      'playAction',
      'stopAction',
      'updateAction',
      'customAction',
      'goToTime',
      'setActionsSchedule',
      'hooks',
      'reset',
      'setFrameState',
      'plan',
      'prepareFor',
      'hasChecked',
      'showFrame',
    ]) {
      expect(key in seen, key).toBe(false);
    }
    expectTypeOf<Graphic<typeof descriptor>>().not.toHaveProperty('playAction');
    expectTypeOf<Graphic<typeof descriptor>>().not.toHaveProperty(
      'setFrameState'
    );

    // Read as the controller has it now, not as it was at setup().
    expect([seen.data.text, seen.onAir, seen.currentStep]).toEqual([
      'Hello',
      false,
      undefined,
    ]);
    await element.updateAction({ data: { text: 'New' } });
    await element.playAction({});
    expect([seen.data.text, seen.onAir, seen.currentStep]).toEqual([
      'New',
      true,
      0,
    ]);
    expect(seen.renderType).toBe('realtime');
    expect(seen.assetUrl('a.png')).toBe('https://x/a.png');
  });

  test('a handler written as a method can call another through this', async () => {
    const descriptor = defineGraphic({
      id: 'methods',
      name: 'Methods',
      schema,
      customActions: [
        { id: 'flash', name: 'Flash', schema: null },
        { id: 'pulse', name: 'Pulse', schema: null },
      ],
    });
    const pulses: string[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/m.mjs',
        setup: () => ({
          actions: {
            // As plain JavaScript would have it: TypeScript does not
            // resolve `this` here.
            flash() {
              return (this as unknown as { pulse(): undefined }).pulse();
            },
            pulse() {
              pulses.push('pulse');
              return undefined;
            },
          },
        }),
      })
    );
    await element.load(load);
    const result = await element.customAction({ id: 'flash', payload: null });
    expect(result?.statusCode).toBe(200);
    expect(pulses).toEqual(['pulse']);
  });

  test('a non-real-time graphic without seek() fails to load', async () => {
    const descriptor = defineGraphic({
      id: 'no-seek',
      name: 'No seek',
      schema,
      supportsNonRealTime: true,
    });
    const element = create(
      ografElement(descriptor, { url: 'https://x/n.mjs', setup: () => ({}) })
    );
    expect((await element.load(load))?.statusMessage).toMatch(
      /has no seek\(\)/
    );
  });

  test('a misspelt hook fails to compile, and to load', async () => {
    const descriptor = defineGraphic({ id: 'typo', name: 'Typo', schema });
    const log: string[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/t.mjs',
        setup: () => ({
          prepare: (data) => data.text.length,
          // @ts-expect-error: not a hook
          takeOut: () => undefined,
          render: (_data, prepared) =>
            void log.push(String(prepared?.toFixed())),
        }),
      })
    );
    expect((await element.load(load))?.statusMessage).toMatch(
      /unknown hooks "takeOut"/
    );
    expect(log).toEqual([]);
  });

  test('render gets what prepare made, typed', () => {
    const descriptor = defineGraphic({ id: 'typed', name: 'Typed', schema });
    ografElement(descriptor, {
      url: 'https://x/t.mjs',
      setup: () => ({
        prepare: async (data) => ({ width: data.size * 2 }),
        render(_data, prepared) {
          const width: number | undefined = prepared?.width;
          // @ts-expect-error: prepare() made no height
          void prepared?.height;
          void width;
        },
      }),
    });
    expect(true).toBe(true);
  });

  test('a take that refuses changes nothing and starts no loop', async () => {
    const descriptor = defineGraphic({ id: 'refuse', name: 'Refuse', schema });
    const log: string[] = [];
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/r.mjs',
        setup(g) {
          graphic = g;
          return {
            take(_step, data) {
              if (!data.text.trim())
                throw new UnsupportedError('No text to show');
              log.push(`take ${data.text}`);
              return undefined;
            },
            whileOnAir: () => {
              log.push('loop');
              return undefined;
            },
            recover: () => void log.push('recover'),
          };
        },
      })
    );
    await element.load({ ...load, data: { text: ' ' } });
    expect(await element.playAction({})).toEqual({
      statusCode: 400,
      statusMessage: 'No text to show',
    });
    expect(graphic.onAir).toBe(false);
    expect(log).toEqual([]);
    await element.updateAction({ data: { text: 'Now' } });
    expect(await element.playAction({})).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
    expect(log).toEqual(['take Now', 'loop']);
  });

  test('the root option renders into a root the element owns', async () => {
    const descriptor = defineGraphic({ id: 'rooted', name: 'Rooted', schema });
    class Rooted extends HTMLElement {
      readonly renderRoot = this.attachShadow({ mode: 'open' });
      readonly graphic = createGraphic(this, descriptor, {
        url: 'https://x/r.mjs',
        root: this.renderRoot,
        setup: (g) => ({
          render: (data) => {
            g.stage.textContent = data.text;
          },
        }),
      });
    }
    customElements.define('rooted-graphic', Rooted);
    const element = document.createElement('rooted-graphic') as Rooted;
    document.body.append(element);
    await element.graphic.load(load);
    expect(element.shadowRoot).toBe(element.renderRoot);
    expect(element.renderRoot.querySelector('.ograf-stage')?.textContent).toBe(
      'Hello'
    );
  });

  test('a failed load() is not retried: setup() would build a second graphic', async () => {
    const descriptor = defineGraphic({ id: 'fails', name: 'Fails', schema });
    let setups = 0;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/f.mjs',
        setup(g) {
          setups++;
          g.stage.append(document.createElement('p'));
          return {
            build() {
              throw new Error('No fonts');
            },
          };
        },
      })
    );
    expect(await element.load(load)).toEqual({
      statusCode: 500,
      statusMessage: 'No fonts',
    });
    expect(await element.load(load)).toEqual({
      statusCode: 409,
      statusMessage: 'load() failed',
    });
    expect(await element.playAction({})).toMatchObject({ statusCode: 409 });
    expect(setups).toBe(1);
    const stage = element.shadowRoot!.querySelector('.ograf-stage')!;
    expect(stage.children).toHaveLength(0);
  });

  describe("build()'s lifetime signal", () => {
    /** A graphic whose build() keeps its signal and listens on window. */
    function listening(
      hooks: {
        build?: (signal: AbortSignal) => void | Promise<void>;
        prepare?: () => Promise<void>;
      } = {}
    ) {
      const descriptor = defineGraphic({ id: 'life', name: 'Life', schema });
      const log: string[] = [];
      let signal: AbortSignal | undefined;
      const element = create(
        ografElement(descriptor, {
          url: 'https://x/l.mjs',
          setup: () => ({
            async build(s) {
              signal = s;
              s.addEventListener('abort', () => void log.push('abort'));
              addEventListener('ping', () => void log.push('ping'), {
                signal: s,
              });
              await hooks.build?.(s);
            },
            prepare: hooks.prepare,
            teardown: () => void log.push('teardown'),
          }),
        })
      );
      const ping = () => dispatchEvent(new Event('ping'));
      return { element, log, ping, signal: () => signal };
    }

    test('aborts when dispose() starts, before teardown(); its listener is removed', async () => {
      const { element, log, ping, signal } = listening();
      expect(await element.load(load)).toEqual({ statusCode: 200 });
      ping();
      expect(signal()?.aborted).toBe(false);
      await element.playAction({});
      expect(signal()?.aborted).toBe(false);
      expect(await element.dispose({})).toEqual({ statusCode: 200 });
      ping();
      expect(signal()?.aborted).toBe(true);
      expect(log).toEqual(['ping', 'abort', 'teardown']);
    });

    test('aborts when build() throws: load() failed for good', async () => {
      const { element, log, ping, signal } = listening({
        build() {
          throw new Error('No fonts');
        },
      });
      expect(await element.load(load)).toEqual({
        statusCode: 500,
        statusMessage: 'No fonts',
      });
      expect(signal()?.aborted).toBe(true);
      ping();
      expect(await element.dispose({})).toEqual({ statusCode: 200 });
      expect(log).toEqual(['abort', 'teardown']);
    });

    test('aborts when prepare() fails in load()', async () => {
      const { element, signal } = listening({
        prepare: () => Promise.reject(new Error('No image')),
      });
      expect(await element.load(load)).toMatchObject({ statusCode: 500 });
      expect(signal()?.aborted).toBe(true);
    });

    test('does not abort when load() is refused before setup() ran', async () => {
      const { element, signal } = listening();
      expect(
        await element.load({ ...load, renderType: 'non-realtime' })
      ).toMatchObject({ statusCode: 400 });
      expect(signal()).toBeUndefined();
      expect(await element.load(load)).toEqual({ statusCode: 200 });
      expect(signal()?.aborted).toBe(false);
    });

    test('aborts on a dispose() during build(): a fetch it cuts short gives 409', async () => {
      let started!: () => void;
      const building = new Promise<void>((resolve) => (started = resolve));
      const { element, log, ping } = listening({
        // As fetch(url, { signal }) rejects once the signal aborts.
        build: (signal) =>
          new Promise<void>((_resolve, reject) => {
            started();
            signal.addEventListener('abort', () => reject(signal.reason));
          }),
      });
      const loaded = element.load(load);
      await building;
      const disposed = element.dispose({});
      expect(await loaded).toEqual({
        statusCode: 409,
        statusMessage: 'Disposed during load()',
      });
      expect(await disposed).toEqual({ statusCode: 200 });
      ping();
      expect(log).toEqual(['abort', 'teardown']);
    });

    test('aborts on a dispose() during prepare() in load()', async () => {
      let open!: () => void;
      const gate = new Promise<void>((resolve) => (open = resolve));
      let preparing!: () => void;
      const prepared = new Promise<void>((resolve) => (preparing = resolve));
      const { element, log, ping, signal } = listening({
        prepare: () => {
          preparing();
          return gate;
        },
      });
      const loaded = element.load(load);
      await prepared;
      const disposed = element.dispose({});
      expect(signal()?.aborted).toBe(true);
      ping();
      open();
      expect(await loaded).toMatchObject({ statusCode: 409 });
      expect(await disposed).toEqual({ statusCode: 200 });
      expect(log).toEqual(['abort', 'teardown']);
    });

    test('build() is typed with it, and may leave it out', () => {
      type Build = NonNullable<
        GraphicHooks<GraphicDescriptor, unknown>['build']
      >;
      expectTypeOf<Parameters<Build>>().toEqualTypeOf<[signal: AbortSignal]>();
      const descriptor = defineGraphic({ id: 'typed', name: 'Typed', schema });
      ografElement(descriptor, {
        url: 'https://x/t.mjs',
        setup: () => ({
          build(signal) {
            expectTypeOf(signal).toEqualTypeOf<AbortSignal>();
          },
        }),
      });
      ografElement(descriptor, {
        url: 'https://x/t.mjs',
        setup: () => ({ build: async () => undefined }),
      });
      ografElement(descriptor, {
        url: 'https://x/t.mjs',
        // @ts-expect-error: build() gets the signal only
        setup: () => ({ build: (_signal: AbortSignal, _more: number) => {} }),
      });
      expect(true).toBe(true);
    });
  });

  test('scheduled custom actions are checked like real-time ones', async () => {
    const descriptor = defineGraphic({
      id: 'scheduled',
      name: 'Scheduled',
      schema,
      supportsNonRealTime: true,
      customActions: [
        {
          id: 'celebrate',
          name: 'Celebrate',
          schema: gdd.object({
            team: gdd.select(['home', 'away'], { default: 'home' }),
            times: gdd.integer({ default: 1, minimum: 1 }),
          }),
        },
      ],
    });
    const payloads: unknown[] = [];
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/s.mjs',
        setup(g) {
          graphic = g;
          return {
            seek(ms) {
              payloads.push(g.stateAt(ms, { custom: 100 }).custom?.payload);
            },
            actions: { celebrate: () => undefined },
          };
        },
      })
    );
    await element.load({ ...load, renderType: 'non-realtime' });
    const custom = (timestamp: number, id: string, payload: unknown) => ({
      timestamp,
      action: { type: 'customAction' as const, params: { id, payload } },
    });
    // The spec's empty payload, with why in a vendor key.
    const result = (await element.setActionsSchedule({
      schedule: [
        custom(0, 'celebrate', { team: 'away' }),
        custom(500, 'celebrate', { team: 'referee' }),
        custom(600, 'nope', null),
      ],
    })) as { v_problems?: string[] } | undefined;
    expect(Object.keys(result ?? {})).toEqual(['v_problems']);
    expect(result?.v_problems).toEqual([
      expect.stringMatching(
        /^At 500 ms: payload\.team must be one of.*; left out$/
      ),
      'At 600 ms: No custom action "nope"; left out',
    ]);
    expect(graphic.scheduled).toHaveLength(1);
    await element.goToTime({ timestamp: 50 });
    expect(payloads).toEqual([{ team: 'away', times: 1 }]);
  });

  test('the element has goToTime and setActionsSchedule only for non-real time', () => {
    const realTime = defineGraphic({ id: 'rt', name: 'RT', schema });
    const nonRealTime = defineGraphic({
      id: 'nrt',
      name: 'NRT',
      schema,
      supportsNonRealTime: true,
    });
    const rt = create(
      ografElement(realTime, { url: 'https://x/r.mjs', setup: () => ({}) })
    );
    const nrt = create(
      ografElement(nonRealTime, {
        url: 'https://x/n.mjs',
        setup: () => ({ seek() {} }),
      })
    );
    expect(['goToTime' in rt, 'setActionsSchedule' in rt]).toEqual([
      false,
      false,
    ]);
    expect(['goToTime' in nrt, 'setActionsSchedule' in nrt]).toEqual([
      true,
      true,
    ]);
  });

  test('ografSetup types a setup on its own, for an element and a controller', async () => {
    const descriptor = defineGraphic({ id: 'shared', name: 'Shared', schema });
    const setup = ografSetup(descriptor, (g) => ({
      prepare: (data) => data.text.length,
      render: (_data, length) => {
        g.stage.textContent = String(length?.toFixed(0));
      },
    }));
    const element = create(
      ografElement(descriptor, { url: 'https://x/s.mjs', setup })
    );
    await element.load(load);
    expect(element.shadowRoot!.querySelector('.ograf-stage')?.textContent).toBe(
      '5'
    );
    const graphic = createGraphic(document.createElement('div'), descriptor, {
      url: 'https://x/s.mjs',
      setup,
    });
    expect((await graphic.load(load)).statusCode).toBe(200);
  });
});

describe('the rest state at load', () => {
  test('a reset() hook runs right after setup(), before build() and prepare(), and again after the load render', async () => {
    const descriptor = defineGraphic({ id: 'rest', name: 'Rest', schema });
    const log: string[] = [];
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/r.mjs',
        setup: () => {
          log.push('setup');
          return {
            build: () => void log.push('build'),
            prepare: () => void log.push('prepare'),
            render: () => void log.push('render'),
            reset: () => void log.push('reset'),
          };
        },
      })
    );
    expect((await element.load(load))?.statusCode).toBe(200);
    expect(log).toEqual([
      'setup',
      'reset',
      'build',
      'prepare',
      'render',
      'reset',
    ]);
  });
});

describe('defaults inside a nested object', () => {
  const descriptor = defineGraphic({
    id: 'clock',
    name: 'Clock',
    schema: gdd.object({
      clock: gdd.object({
        start: gdd.number({ default: 0 }),
        stop: gdd.number({ default: 0 }),
      }),
    }),
  });
  const mountClock = () => {
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://renderer.example/graphics/clock.mjs',
        setup(g) {
          graphic = g;
          return { render() {} };
        },
      })
    );
    return { element, data: () => graphic.data };
  };

  test('the data a call carries is partial at every depth, a list whole', () => {
    type Data = NonNullable<
      Parameters<
        OgrafElementOf<{
          a: { b: { c: number; d: number } };
          l: { e: number }[];
        }>['load']
      >[0]['data']
    >;
    expectTypeOf<{ a: { b: { c: 1 } } }>().toExtend<Data>();
    expectTypeOf<{ l: { e: 1 }[] }>().toExtend<Data>();
    expectTypeOf<{ l: {}[] }>().not.toExtend<Data>();
  });

  test('load() fills in what a nested object leaves out', async () => {
    const { element, data } = mountClock();
    const loaded = await element.load({
      ...load,
      data: { clock: { stop: 5 } },
    });
    expect(loaded).toEqual({ statusCode: 200 });
    expect(data()).toEqual({ clock: { start: 0, stop: 5 } });
  });

  test('an update gives the whole object, with the defaults for what it leaves out', async () => {
    const { element, data } = mountClock();
    await element.load({ ...load, data: { clock: { start: 2, stop: 5 } } });
    const updated = await element.updateAction({
      data: { clock: { stop: 9 } },
      skipAnimation: true,
    });
    expect(updated).toMatchObject({ statusCode: 200 });
    expect(updated?.statusMessage).toBeUndefined();
    // Not merged with the clock before: start is its default again.
    expect(data()).toEqual({ clock: { start: 0, stop: 9 } });
  });
});
