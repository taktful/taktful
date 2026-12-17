import { defineGraphic, gdd, type GraphicDescriptor } from '@taktful/schema';
import {
  fromTo,
  to,
  type Animation,
  type Playback,
  type Player,
} from '@taktful/tempo';
import {
  afterEach,
  describe,
  expect,
  expectTypeOf,
  test,
  vi,
  type MockInstance,
} from 'vitest';
import {
  UnsupportedError,
  type ControllerOptions,
  type Graphic,
  type GraphicOptions,
  type OgrafElementConstructor,
  type OgrafGraphic,
} from '@taktful/core';
import {
  createTempoGraphic,
  tempoElement,
  tempoSetup,
  type TempoHooks,
  type TempoOptions,
  type TempoProbe,
} from '../src/index.ts';
import { manualClock } from './support/harness.ts';

// The controller's protocol, on chained tempo graphics (moved from core2's
// controller tests): every hook's animation is a 100 ms tempo tween on the
// test's manual clock. What a test read from a hand-made handle it reads from
// the player (`v_tempoProbe`): each playback `player.play()` returned, with
// spies on its finish, cancel and release. Ending an animation is moving the
// clock to its end.

/** A playback the player made, by the name of the hook's animation. */
interface Played {
  name: string;
  playback: Playback;
  /** finish(): cut short, as by skipAnimation or a newer action. */
  finish: MockInstance<Playback['finish']>;
  cancel: MockInstance<Playback['cancel']>;
  /** release(): how a loop is stopped. */
  release: MockInstance<Playback['release']>;
}

/** Each animation's length. */
const LENGTH = 100;

/**
 * A probe that records every playback of the player, named by `names`
 * (the animation each hook returned).
 */
function recordPlays(names: WeakMap<Animation, string>) {
  const plays: Played[] = [];
  const probe = (made: TempoProbe) => {
    const player: Player | undefined = made.player;
    if (!player) return;
    const play = player.play.bind(player);
    vi.spyOn(player, 'play').mockImplementation((animation, options) => {
      const playback = play(animation, options);
      plays.push({
        name: names.get(animation) ?? '?',
        playback,
        finish: vi.spyOn(playback, 'finish'),
        cancel: vi.spyOn(playback, 'cancel'),
        release: vi.spyOn(playback, 'release'),
      });
      return playback;
    });
  };
  return { plays, probe };
}

/** A real-time load on a manual clock of its own. */
function realtime(characteristics: Record<string, unknown> = {}) {
  const clock = manualClock();
  return {
    clock,
    load: {
      renderType: 'realtime',
      renderCharacteristics: { v_clock: clock.clock, ...characteristics },
    } as const as { renderType: 'realtime'; renderCharacteristics: never },
  };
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

test.each([undefined, 'supersede', 'wait'] as const)(
  'tempoElement passes whileAnimating to the controller (%s)',
  async (whileAnimating) => {
    const descriptor = defineGraphic({ id: 'timing', name: 'Timing', schema });
    type D = typeof descriptor;
    type Timing = 'wait' | 'supersede' | undefined;
    expectTypeOf<
      ControllerOptions<D, Animation>['whileAnimating']
    >().toEqualTypeOf<Timing>();
    expectTypeOf<GraphicOptions<D>['whileAnimating']>().toEqualTypeOf<Timing>();
    expectTypeOf<TempoOptions<D>['whileAnimating']>().toEqualTypeOf<Timing>();
    const { clock, load } = realtime();
    const renders: string[] = [];
    const element = create(
      tempoElement(descriptor, {
        url: 'https://x/m.mjs',
        whileAnimating,
        setup(graphic) {
          const box = document.createElement('div');
          graphic.stage.append(box);
          return {
            take: () =>
              fromTo(box, { opacity: 0 }, { opacity: 1, duration: 100 }),
            update: () => ({}),
            render(data) {
              renders.push(data.text);
            },
          };
        },
      })
    );
    expect(await element.load(load)).toMatchObject({ statusCode: 200 });
    const play = element.playAction({});
    await clock.advance(30);
    const update = element.updateAction({ data: { text: 'B' } });
    await clock.advance(60);
    expect(renders).toEqual(
      whileAnimating === 'wait' ? ['Hello'] : ['Hello', 'B']
    );
    await clock.advance(120);
    expect(renders).toEqual(['Hello', 'B']);
    await Promise.all([play, update]);
    await element.dispose({});
  }
);

function makeGraphic(
  options: {
    stepCount?: number;
    /** Ms on screen for stepCount 0. */
    hold?: number;
    fail?: string;
    /** build() waits for this, to test dispose() during load(). */
    buildGate?: Promise<void>;
    /** Updates take out and in again instead of animating in place. */
    retake?: boolean;
    /** A loop runs while on air. */
    loop?: boolean;
    /** Timers run after the frame that covers their time. */
    lateTimers?: boolean;
    /** prepare() waits for what this returns. */
    prepare?: (data: { text: string }) => Promise<void> | undefined;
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
  const names = new WeakMap<Animation, string>();
  const { plays, probe } = recordPlays(names);
  const clock = manualClock({ lateTimers: options.lateTimers });
  let box!: HTMLElement;
  const animation = (name: string) => {
    if (options.fail === name) throw new Error(`${name} failed`);
    const tween = fromTo(
      box,
      { opacity: 0 },
      { opacity: 1, duration: LENGTH, ease: 'linear' }
    );
    names.set(tween, name);
    log.push(name);
    return tween;
  };

  let graphic!: Graphic<typeof descriptor>;
  const Element = tempoElement(descriptor, {
    url: 'https://renderer.example/graphics/test.mjs',
    setup(g) {
      graphic = g;
      box = document.createElement('div');
      g.stage.append(box);
      return {
        async build() {
          await options.buildGate;
          g.stage.append(document.createElement('p'));
          log.push(`build ${g.data.text}`);
        },
        async prepare(data) {
          await options.prepare?.(data);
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
          const loop = to(box, {
            x: 100,
            duration: 1000,
            ease: 'linear',
            iterations: Infinity,
          });
          names.set(loop, 'loop');
          log.push('loop');
          return loop;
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
  const load = {
    renderType: 'realtime',
    renderCharacteristics: { v_clock: clock.clock, v_tempoProbe: probe },
  } as const as { renderType: 'realtime'; renderCharacteristics: never };
  return {
    element,
    log,
    actions,
    plays,
    clock,
    load,
    graphic: () => graphic,
    loop: () => plays.find((p) => p.name === 'loop'),
  };
}

/**
 * Wait for playback number `n` (1-based) to start, then move the clock to
 * its end.
 */
async function endNth(
  g: { plays: Played[]; clock: ReturnType<typeof manualClock> },
  n: number
) {
  await vi.waitFor(() => expect(g.plays.length).toBeGreaterThanOrEqual(n));
  const { playback } = g.plays[n - 1]!;
  await g.clock.advance(Math.max(g.clock.now, playback.end));
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('GraphicController', () => {
  test('actions before load() are refused', async () => {
    const { element } = makeGraphic();
    expect(await element.playAction({})).toMatchObject({ statusCode: 409 });
  });

  test('load merges data, reports bad fields, then play and stop', async () => {
    const g = makeGraphic();
    const { element, actions, graphic, load } = g;
    const loaded = await element.load({
      ...load,
      data: { text: 'Hi', size: 99 },
    });
    expect(loaded?.statusCode).toBe(200);
    expect(loaded?.statusMessage).toMatch(/^size must be/);
    expect(actions()).toEqual(['build Hi']);

    const played = element.playAction({});
    await endNth(g, 1);
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });

    const stopped = element.stopAction({});
    await endNth(g, 2);
    expect(await stopped).toEqual({ statusCode: 200 });
    expect(actions()).toEqual(['build Hi', 'take 0', 'takeout']);
    expect(graphic().onAir).toBe(false);
  });

  test('play past the last step goes to the end', async () => {
    const { element, actions, load } = makeGraphic();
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
    const { element, plays, load } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    expect(plays[0]?.name).toBe('take 0');
    expect(plays[0]?.finish).toHaveBeenCalledTimes(1);
  });

  test('a newer action supersedes the running one, and both resolve', async () => {
    const g = makeGraphic();
    const { element, actions, plays, load } = g;
    await element.load(load);
    const played = element.playAction({});
    await vi.waitFor(() => expect(plays).toHaveLength(1));
    const stopped = element.stopAction({});
    await endNth(g, 2);
    expect(await played).toEqual({ statusCode: 200, currentStep: 0 });
    expect(await stopped).toEqual({ statusCode: 200 });
    expect(plays.map((p) => [p.name, p.finish.mock.calls.length > 0])).toEqual([
      ['take 0', true],
      ['takeout', false],
    ]);
    expect(actions().slice(1)).toEqual(['take 0', 'takeout']);
  });

  test('stop with nothing on screen does nothing', async () => {
    const { element, actions, load } = makeGraphic();
    await element.load(load);
    expect(await element.stopAction({})).toEqual({ statusCode: 200 });
    expect(actions()).toEqual(['build Hello']);
  });

  test('updates merge partially and skip when nothing changed', async () => {
    const { element, actions, load } = makeGraphic();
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
    const { element, actions, load } = makeGraphic();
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
    const { element, actions, graphic, load } = makeGraphic();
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

  test('assetUrl resolves relative paths against the module', () => {
    const host = document.createElement('div');
    const graphic = createTempoGraphic(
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
    const { element, actions, graphic, load } = makeGraphic({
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

  test('a failed update on air keeps the old data and goes off air', async () => {
    const { element, actions, graphic, load } = makeGraphic({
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
    const g = makeGraphic({ stepCount: 0, hold: 8000 });
    const { element, actions, graphic, clock, load } = g;
    await element.load(load);
    expect(await element.playAction({ skipAnimation: true })).toEqual({
      statusCode: 200,
    });
    expect(graphic().onAir).toBe(true);
    await clock.advance(4000);
    // Played again during the hold: out, in, and a new hold.
    await element.playAction({ skipAnimation: true });
    expect(actions().slice(1)).toEqual(['take 0', 'takeout', 'take 0']);
    await clock.advance(11_000);
    expect(graphic().onAir).toBe(true);
    await clock.advance(12_000);
    // The take-out after the hold animates.
    await endNth(g, 4);
    await vi.waitFor(() => expect(graphic().onAir).toBe(false));
    expect(actions().at(-1)).toBe('takeout');
  });

  test.each([
    ['an update that changes nothing', { data: { text: 'Hello' } }],
    ['an update with an invalid field', { data: { size: 'big' } as never }],
    ['an update that changes the data', { data: { text: 'New' } }],
  ])('%s during the hold keeps the deadline', async (_name, update) => {
    const { element, actions, graphic, clock, load } = makeGraphic({
      stepCount: 0,
      hold: 8000,
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await clock.advance(4000);
    await element.updateAction({ ...update, skipAnimation: true });
    await element.customAction({
      id: 'flash',
      payload: null,
      skipAnimation: true,
    });
    // The take-out comes at 8 s from the take, not from the update.
    await clock.advance(7900);
    expect(graphic().onAir).toBe(true);
    await clock.advance(8100);
    await vi.waitFor(() => expect(actions().at(-1)).toBe('takeout'));
  });

  test('a play cut short by an update still takes itself out', async () => {
    const { element, actions, plays, clock, load } = makeGraphic({
      stepCount: 0,
      hold: 8000,
    });
    await element.load(load);
    const results = Promise.all([
      element.playAction({}),
      element.updateAction({ data: {} }),
    ]);
    await results;
    expect(plays[0]?.finish).toHaveBeenCalled();
    await clock.advance(8100);
    await vi.waitFor(() => expect(actions().at(-1)).toBe('takeout'));
  });

  test('a take-out that comes due while a play is queued does not stop the new play', async () => {
    const { element, actions, graphic, clock, load } = makeGraphic({
      stepCount: 0,
      hold: 1010,
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await clock.advance(1005);
    // The play is queued, and the deadline (1010) passes before it runs:
    // the take-out does not start. A browser's rAF clock cannot run a
    // timer and a frame before the queued play's continuation as tick()
    // does; this checks the guard directly, and the update test below
    // covers the case a browser can reach.
    const play = element.playAction({ skipAnimation: true });
    clock.tick(1020);
    await play;
    await clock.advance(1100);
    expect(graphic().onAir).toBe(true);
    // The takeout of the play starting over, not the auto take-out.
    expect(actions().slice(-2)).toEqual(['takeout', 'take 0']);
    expect(actions().filter((l) => l === 'takeout')).toHaveLength(1);
  });

  test('a play just after the deadline, before its timer ran, takes the graphic in again', async () => {
    // The deadline is 1010, the play comes at 1015, and the deadline's timer
    // runs late, after the frame at 1020. The play's frame write at 1015
    // reaches the deadline first, with nothing queued: the take-out is
    // queued before the play, and the play takes the graphic in again.
    const { element, actions, graphic, clock, load } = makeGraphic({
      stepCount: 0,
      hold: 1010,
      lateTimers: true,
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await clock.advance(1015);
    const play = element.playAction({ skipAnimation: true });
    await clock.advance(1100);
    await play;
    expect(graphic().onAir).toBe(true);
    expect(actions().slice(-2)).toEqual(['takeout', 'take 0']);
  });

  test('a take-out due during an update does not start when a play is queued behind it', async () => {
    let release!: () => void;
    const { element, actions, graphic, clock, load } = makeGraphic({
      stepCount: 0,
      hold: 1000,
      prepare: (data) =>
        data.text === 'slow'
          ? new Promise<void>((resolve) => (release = resolve))
          : undefined,
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await clock.advance(900);
    // The update's prepare still runs when the deadline (1000) passes.
    const updating = element.updateAction({ data: { text: 'slow' } });
    await clock.advance(1100);
    expect(actions().filter((l) => l === 'takeout')).toHaveLength(0);
    // A play queued behind the update: at the update's end the take-out due
    // since 1000 is not started.
    const playing = element.playAction({ skipAnimation: true });
    await clock.advance(1200);
    // The play superseded the update at 1100, which settled then; release()
    // frees the play's re-prepare (of the same data), not the update's.
    release();
    expect(await updating).toMatchObject({ statusCode: 200 });
    expect(await playing).toMatchObject({ statusCode: 200 });
    await clock.advance(1300);
    expect(graphic().onAir).toBe(true);
    // The play's own takeout, then its take; its hold runs from 1200.
    expect(actions().filter((l) => l === 'takeout')).toHaveLength(1);
    expect(actions().at(-1)).toBe('take 0');
    await clock.advance(2100);
    expect(graphic().onAir).toBe(true);
    await clock.advance(2400);
    expect(actions().at(-1)).toBe('takeout');
    expect(graphic().onAir).toBe(false);
  });

  test('a stop during the hold cancels the take-out timer', async () => {
    const { element, actions, clock, load } = makeGraphic({
      stepCount: 0,
      hold: 8000,
    });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    await element.stopAction({ skipAnimation: true });
    await clock.advance(10_000);
    expect(actions().filter((l) => l === 'takeout')).toHaveLength(1);
  });

  test('dispose during load wins: the graphic stays disposed and empty', async () => {
    let open!: () => void;
    const buildGate = new Promise<void>((resolve) => (open = resolve));
    const { element, load } = makeGraphic({ buildGate });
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
    const { element, load } = makeGraphic();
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
    const { element, clock } = makeGraphic();
    await element.load({
      renderType: 'realtime',
      renderCharacteristics: {
        resolution: { width: 1280, height: 720 },
        v_clock: clock.clock,
      } as never,
    });
    const stage =
      element.shadowRoot!.querySelector<HTMLElement>('.ograf-stage');
    expect(stage?.style.transform).toBe(
      'translate(0px, 0px) scale(0.6666666666666666)'
    );
  });
  test('an in-place update renders between its out and in animations', async () => {
    const { element, log, load } = makeGraphic();
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    log.length = 0;
    await element.updateAction({ data: { text: 'B' }, skipAnimation: true });
    expect(log).toEqual(['render B (PREPARED B)', 'update Hello -> B']);
  });

  test('an update that is not in place takes out, renders, takes in', async () => {
    const { element, log, load } = makeGraphic({ retake: true });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    log.length = 0;
    await element.updateAction({ data: { text: 'B' }, skipAnimation: true });
    expect(log).toEqual(['takeout', 'render B (PREPARED B)', 'take 0']);
  });

  test('off air, an update renders without animating', async () => {
    const { element, log, load } = makeGraphic();
    await element.load(load);
    log.length = 0;
    await element.updateAction({ data: { text: 'B' } });
    expect(log).toEqual(['render B (PREPARED B)']);
  });

  test('whileOnAir runs from the take to the end of the takeout', async () => {
    const {
      element,
      actions,
      loop: loopOf,
      load,
    } = makeGraphic({ loop: true });
    await element.load(load);
    await element.playAction({ skipAnimation: true });
    // The take is built first: one that refuses starts no loop.
    expect(actions().slice(1)).toEqual(['take 0', 'loop']);
    const loop = loopOf()!;
    expect(loop.release).not.toHaveBeenCalled();
    await element.stopAction({ skipAnimation: true });
    expect(loop.release).toHaveBeenCalledTimes(1);
  });

  test('a graphic without a handler for a declared action fails to load', async () => {
    const descriptor = defineGraphic({
      id: 'missing',
      name: 'Missing',
      schema,
      customActions: [{ id: 'flash', name: 'Flash', schema: null }],
    });
    const element = create(
      tempoElement(descriptor, { url: 'https://x/m.mjs', setup: () => ({}) })
    );
    const loaded = await element.load(realtime().load);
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
      tempoElement(descriptor, {
        url: 'https://x/i.mjs',
        // As plain JavaScript would have it, past the types.
        setup: () => ({ actions: {} }) as never,
      })
    );
    const loaded = await element.load(realtime().load);
    expect(loaded?.statusCode).toBe(500);
    expect(loaded?.statusMessage).toMatch(
      /no handler for custom action "toString"/
    );
  });

  test('setup() gets the Graphic, which reads the controller, and nothing more', async () => {
    const descriptor = defineGraphic({ id: 'view', name: 'View', schema });
    let seen!: Graphic<typeof descriptor>;
    const element = create(
      tempoElement(descriptor, {
        url: 'https://x/v.mjs',
        setup(g) {
          seen = g;
          return { take: () => undefined };
        },
      })
    );
    await element.load(realtime().load);
    expect(Object.isFrozen(seen)).toBe(true);
    // The protocol and what the export module uses stay with the controller.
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
      tempoElement(descriptor, {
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
    await element.load(realtime().load);
    const result = await element.customAction({ id: 'flash', payload: null });
    expect(result?.statusCode).toBe(200);
    expect(pulses).toEqual(['pulse']);
  });

  test('a misspelt hook fails to compile, and to load', async () => {
    const descriptor = defineGraphic({ id: 'typo', name: 'Typo', schema });
    const log: string[] = [];
    const element = create(
      tempoElement(descriptor, {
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
    expect((await element.load(realtime().load))?.statusMessage).toMatch(
      /unknown hooks "takeOut"/
    );
    expect(log).toEqual([]);
  });

  test('render gets what prepare made, typed', () => {
    const descriptor = defineGraphic({ id: 'typed', name: 'Typed', schema });
    tempoElement(descriptor, {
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
      tempoElement(descriptor, {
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
    await element.load({ ...realtime().load, data: { text: ' ' } });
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
      readonly graphic = createTempoGraphic(this, descriptor, {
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
    await element.graphic.load(realtime().load);
    expect(element.shadowRoot).toBe(element.renderRoot);
    expect(element.renderRoot.querySelector('.ograf-stage')?.textContent).toBe(
      'Hello'
    );
  });

  test('a failed load() is not retried: setup() would build a second graphic', async () => {
    const descriptor = defineGraphic({ id: 'fails', name: 'Fails', schema });
    let setups = 0;
    const element = create(
      tempoElement(descriptor, {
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
    const { load } = realtime();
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
        tempoElement(descriptor, {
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
      expect(await element.load(realtime().load)).toEqual({ statusCode: 200 });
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
      expect(await element.load(realtime().load)).toEqual({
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
      expect(await element.load(realtime().load)).toMatchObject({
        statusCode: 500,
      });
      expect(signal()?.aborted).toBe(true);
    });

    test('does not abort when load() is refused before setup() ran', async () => {
      const { element, signal } = listening();
      const { load } = realtime();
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
      const loaded = element.load(realtime().load);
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
      const loaded = element.load(realtime().load);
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
      type Build = NonNullable<TempoHooks<GraphicDescriptor>['build']>;
      expectTypeOf<Parameters<Build>>().toEqualTypeOf<[signal: AbortSignal]>();
      const descriptor = defineGraphic({ id: 'typed', name: 'Typed', schema });
      tempoElement(descriptor, {
        url: 'https://x/t.mjs',
        setup: () => ({
          build(signal) {
            expectTypeOf(signal).toEqualTypeOf<AbortSignal>();
          },
        }),
      });
      tempoElement(descriptor, {
        url: 'https://x/t.mjs',
        setup: () => ({ build: async () => undefined }),
      });
      tempoElement(descriptor, {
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
    // What tempo's walk calls the handler with; how often is the walk's.
    const payloads: unknown[] = [];
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      tempoElement(descriptor, {
        url: 'https://x/s.mjs',
        setup(g) {
          graphic = g;
          return {
            actions: {
              celebrate: (payload) => {
                payloads.push(payload);
                return undefined;
              },
            },
          };
        },
      })
    );
    await element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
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
    expect(graphic.stateAt(50, { custom: 100 }).custom?.payload).toEqual({
      team: 'away',
      times: 1,
    });
    expect(payloads.length).toBeGreaterThan(0);
    for (const payload of payloads) {
      expect(payload).toEqual({ team: 'away', times: 1 });
    }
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
      tempoElement(realTime, { url: 'https://x/r.mjs', setup: () => ({}) })
    );
    const nrt = create(
      tempoElement(nonRealTime, {
        url: 'https://x/n.mjs',
        setup: () => ({}),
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

  test('tempoSetup types a setup on its own, for an element and a controller', async () => {
    const descriptor = defineGraphic({ id: 'shared', name: 'Shared', schema });
    const setup = tempoSetup(descriptor, (g) => ({
      prepare: (data) => data.text.length,
      render: (_data, length) => {
        g.stage.textContent = String(length?.toFixed(0));
      },
    }));
    const element = create(
      tempoElement(descriptor, { url: 'https://x/s.mjs', setup })
    );
    await element.load(realtime().load);
    expect(element.shadowRoot!.querySelector('.ograf-stage')?.textContent).toBe(
      '5'
    );
    const graphic = createTempoGraphic(
      document.createElement('div'),
      descriptor,
      {
        url: 'https://x/s.mjs',
        setup,
      }
    );
    expect((await graphic.load(realtime().load)).statusCode).toBe(200);
  });
});

describe('the rest state at load', () => {
  test('a reset() hook runs right after setup(), before build() and prepare(), and again after the load render', async () => {
    const descriptor = defineGraphic({ id: 'rest', name: 'Rest', schema });
    const log: string[] = [];
    const element = create(
      tempoElement(descriptor, {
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
    expect((await element.load(realtime().load))?.statusCode).toBe(200);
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
