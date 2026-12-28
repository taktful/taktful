// Issue 1, item 82: a seek at or after a scheduled action the graphic
// refused answers the refusal, as live answers that action (its status and
// message), with the frame drawn; a seek before it answers 200. Here for a
// graphic that draws its own frames from the plan; the animators have their
// own tests.
import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { timedAnimation } from '../src/animation.ts';
import { ografElement } from '../src/create.ts';
import type { OgrafGraphic } from '../src/element.ts';
import type { GraphicHooks } from '../src/controller.ts';
import { UnsupportedError } from '../src/protocol.ts';
import type { ScheduledAction, SegmentLengths } from '../src/index.ts';

const schema = gdd.object({
  text: gdd.singleLine({ default: 'Hello' }),
  share: gdd.number({ default: 0.2 }),
});

let tagCount = 0;
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** A graphic whose seek() reads the plan with `lengths`, loaded on `schedule`. */
async function exported(
  stepCount: number,
  hooks: Omit<Partial<GraphicHooks<any, any>>, 'actions'>,
  schedule: ScheduledAction[],
  lengths: SegmentLengths = { take: 500, takeout: 400, custom: 100 }
) {
  const descriptor = defineGraphic({
    id: 'refused-seek',
    name: 'Refused seek',
    schema,
    stepCount,
    supportsNonRealTime: true,
    customActions: [{ id: 'flash', name: 'Flash', schema: null }],
  });
  const states: string[] = [];
  const drawn: object[] = [];
  const Element = ografElement(descriptor, {
    url: 'https://renderer.example/graphics/refused-seek.mjs',
    setup: (g) => ({
      seek(ms: number) {
        const state = g.stateAt(ms, lengths);
        states.push(`${state.phase} ${state.data.text}`);
        drawn.push(state.data);
      },
      ...hooks,
      actions: { flash: () => undefined },
    }),
  });
  const tag = `refused-seek-${++tagCount}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<
    typeof descriptor
  >;
  document.body.append(element);
  await element.load({ renderType: 'non-realtime', renderCharacteristics: {} });
  const set = await element.setActionsSchedule({ schedule });
  return { element, states, drawn, set };
}

const play = (timestamp: number): ScheduledAction => ({
  timestamp,
  action: { type: 'playAction', params: {} },
});
const stop = (timestamp: number): ScheduledAction => ({
  timestamp,
  action: { type: 'stopAction', params: {} },
});
const update = (timestamp: number, text: string): ScheduledAction => ({
  timestamp,
  action: { type: 'updateAction', params: { data: { text } } },
});

describe('a seek past a refused action, for a graphic that draws its own frames', () => {
  test('a play hold() refuses', async () => {
    const { element, states } = await exported(
      0,
      {
        hold: () => {
          throw new UnsupportedError('not now', 409, { later: true });
        },
      },
      [play(1000)]
    );
    const answers = [];
    for (const timestamp of [500, 1000, 2600, 500]) {
      answers.push(await element.goToTime({ timestamp }));
    }
    expect(answers).toEqual([
      { statusCode: 200 },
      // With the refusal's result, as live answers the play.
      { statusCode: 409, statusMessage: 'not now', result: { later: true } },
      { statusCode: 409, statusMessage: 'not now', result: { later: true } },
      { statusCode: 200 },
    ]);
    // Drawn each time, without the take.
    expect(states).toEqual([
      'off Hello',
      'off Hello',
      'off Hello',
      'off Hello',
    ]);
  });

  test('a seek past a refusal with an unreadable result keeps its status and message', async () => {
    const { element, states } = await exported(
      0,
      {
        hold() {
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
      },
      [play(1000)]
    );
    expect(await element.goToTime({ timestamp: 1200 })).toStrictEqual({
      statusCode: 409,
      statusMessage: 'later',
    });
    expect(states).toEqual(['off Hello']);
  });

  test('an update update() refuses on air', async () => {
    const { element, states } = await exported(
      1,
      {
        update: (_prev: unknown, next: { text: string }) => {
          if (next.text === 'BAD') throw new UnsupportedError('No BAD');
          return {};
        },
      },
      [play(0), update(800, 'BAD')]
    );
    const answers = [];
    for (const timestamp of [700, 800, 1200]) {
      answers.push(await element.goToTime({ timestamp }));
    }
    expect(answers).toEqual([
      { statusCode: 200 },
      { statusCode: 400, statusMessage: 'No BAD' },
      { statusCode: 400, statusMessage: 'No BAD' },
    ]);
    expect(states).toEqual(['on Hello', 'on Hello', 'on Hello']);
  });

  test('an update off air whose prepare() refuses', async () => {
    const { element, set, states } = await exported(
      1,
      {
        prepare: (data: { text: string }) => {
          if (data.text === 'BAD') throw new UnsupportedError('No BAD', 422);
        },
      },
      [update(800, 'BAD')]
    );
    expect(set).toEqual({
      v_problems: [
        'At 800 ms: No BAD; left out unless merged with a later update',
      ],
    });
    expect(await element.goToTime({ timestamp: 700 })).toEqual({
      statusCode: 200,
    });
    expect(await element.goToTime({ timestamp: 800 })).toEqual({
      statusCode: 422,
      statusMessage: 'No BAD',
    });
    expect(states).toEqual(['off Hello', 'off Hello']);
  });

  // Item 351. Each is answered on its own, so the plan shows neither the
  // refused text nor the load's share.
  test.each([
    ['at one time off air', [], 800, 800, 800],
    ['during a takeout', [play(0), stop(1000)], 1100, 1200, 1400],
  ])(
    'a refused update, then one of another field, %s',
    async (_, before, first, second, from) => {
      const { element, drawn } = await exported(
        1,
        {
          prepare: (data: { text: string }) => {
            if (data.text === 'BAD') throw new UnsupportedError('No BAD');
          },
        },
        [
          ...before,
          update(first, 'BAD'),
          {
            timestamp: second,
            action: { type: 'updateAction', params: { data: { share: 0.9 } } },
          },
        ]
      );
      expect(await element.goToTime({ timestamp: from - 1 })).toEqual({
        statusCode: 200,
      });
      expect(await element.goToTime({ timestamp: from })).toEqual({
        statusCode: 400,
        statusMessage: 'No BAD',
      });
      expect(drawn).toEqual([
        { text: 'Hello', share: 0.2 },
        { text: 'Hello', share: 0.9 },
      ]);
    }
  );

  test('a prepare refusal with an unreadable message keeps its status', async () => {
    const refusal = new UnsupportedError('bad', 422);
    Object.defineProperty(refusal, 'message', { value: Object.create(null) });
    const { element, set } = await exported(
      1,
      {
        prepare: (data: { text: string }) => {
          if (data.text === 'BAD') throw refusal;
        },
      },
      [update(800, 'BAD')]
    );
    expect(set).toEqual({
      v_problems: [
        'At 800 ms: a thrown object whose message cannot be read; left out unless merged with a later update',
      ],
    });
    expect(await element.goToTime({ timestamp: 800 })).toEqual({
      statusCode: 422,
      statusMessage: 'a thrown object whose message cannot be read',
    });
  });

  test('two refusals: the first at or before the time sought', async () => {
    const { element } = await exported(
      1,
      {
        update: (_prev: unknown, next: { text: string }) => {
          throw new UnsupportedError(`No ${next.text}`);
        },
      },
      [play(0), update(800, 'B'), update(1600, 'C')]
    );
    expect(await element.goToTime({ timestamp: 1000 })).toEqual({
      statusCode: 400,
      statusMessage: 'No B',
    });
    expect(await element.goToTime({ timestamp: 2000 })).toEqual({
      statusCode: 400,
      statusMessage: 'No B',
    });
  });

  test('a refusal from the lengths alone has no status to answer: 200', async () => {
    const { element, states } = await exported(1, {}, [play(1000)], {
      take: () => null,
    });
    expect(await element.goToTime({ timestamp: 2000 })).toEqual({
      statusCode: 200,
    });
    expect(states).toEqual(['off Hello']);
  });

  test('a seek() that reads no plan answers 200', async () => {
    const { element } = await exported(
      0,
      {
        seek: () => undefined,
        hold: () => {
          throw new UnsupportedError('not now');
        },
      },
      [play(1000)]
    );
    expect(await element.goToTime({ timestamp: 2000 })).toEqual({
      statusCode: 200,
    });
  });
});

// Item 359. The plan knows only the lengths the graphic gives, and live only
// the animations its hooks return, so the two agree on whether an update
// prepare() refuses takes the graphic off air when hooks and lengths do.
describe('an update prepare() refuses on air, live and planned', () => {
  const UPDATE_AT = 1000;
  const WATCHED = 400;
  type Mode = 'retake' | 'in place';

  /** The first half's animation takes `hook` ms live; none when undefined. */
  function make(
    mode: Mode,
    hook: number | undefined,
    length: number | undefined
  ) {
    const descriptor = defineGraphic({
      id: 'refused-on-air',
      name: 'Refused on air',
      schema,
      stepCount: 1,
      supportsNonRealTime: true,
    });
    const first = () => (hook === undefined ? undefined : timedAnimation(hook));
    const lengths: SegmentLengths =
      length === undefined
        ? {}
        : mode === 'retake'
          ? { takeout: length }
          : { updateOut: length };
    let onAir = () => false;
    let planned = (_ms: number) => false;
    const Element = ografElement(descriptor, {
      url: 'https://renderer.example/graphics/refused-on-air.mjs',
      setup: (g) => {
        onAir = () => g.onAir;
        planned = (ms) => g.stateAt(ms, lengths).onAir;
        return {
          prepare: (data) => {
            if (data.text === 'BAD') throw new UnsupportedError('No BAD');
          },
          ...(mode === 'retake'
            ? { takeout: first }
            : { update: () => ({ out: first }) }),
          seek: (ms: number) => void planned(ms),
        };
      },
    });
    const tag = `refused-on-air-${++tagCount}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as OgrafGraphic<
      typeof descriptor
    >;
    document.body.append(element);
    return {
      element,
      onAir: () => onAir(),
      planned: (ms: number) => planned(ms),
    };
  }

  /**
   * In ms after the update: when it is first off air and when it is first
   * answered 400, looking at every ms; undefined for never.
   */
  interface Seen {
    offAir: number | undefined;
    refused: number | undefined;
  }

  async function live(...graphic: Parameters<typeof make>): Promise<Seen> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { element, onAir } = make(...graphic);
    await element.load({ renderType: 'realtime', renderCharacteristics: {} });
    expect(await element.playAction({})).toMatchObject({ statusCode: 200 });
    await vi.advanceTimersByTimeAsync(UPDATE_AT);
    expect(onAir()).toBe(true);
    const seen: Seen = { offAir: undefined, refused: undefined };
    let ms = 0;
    const answer = element
      .updateAction({ data: { text: 'BAD' } })
      .then((answer) => {
        seen.refused = ms;
        return answer;
      });
    await vi.advanceTimersByTimeAsync(0);
    while (true) {
      if (!onAir()) seen.offAir ??= ms;
      // Once off air, it stays off air.
      else expect(seen.offAir).toBeUndefined();
      if (ms === WATCHED) break;
      ms++;
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(await answer).toEqual({ statusCode: 400, statusMessage: 'No BAD' });
    vi.useRealTimers();
    return seen;
  }

  async function plan(...graphic: Parameters<typeof make>): Promise<Seen> {
    const { element, planned } = make(...graphic);
    await element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await element.setActionsSchedule({
      schedule: [play(0), update(UPDATE_AT, 'BAD')],
    });
    expect(planned(UPDATE_AT - 1)).toBe(true);
    const seen: Seen = { offAir: undefined, refused: undefined };
    for (let ms = 0; ms <= WATCHED; ms++) {
      const timestamp = UPDATE_AT + ms;
      const answer = await element.goToTime({ timestamp });
      if (answer?.statusCode === 400) seen.refused ??= ms;
      else expect(seen.refused).toBeUndefined();
      if (!planned(timestamp)) seen.offAir ??= ms;
      else expect(seen.offAir).toBeUndefined();
    }
    return seen;
  }

  describe.each<Mode>(['retake', 'in place'])('%s', (mode) => {
    test('no animation and no length: both stay on air', async () => {
      const stays = { offAir: undefined, refused: 0 };
      expect(await live(mode, undefined, undefined)).toEqual(stays);
      expect(await plan(mode, undefined, undefined)).toEqual(stays);
    });

    // Live doesn't wait for the animation to end; the plan does.
    test('an animation and its length: both go off air', async () => {
      expect(await live(mode, 300, 300)).toEqual({ offAir: 0, refused: 0 });
      expect(await plan(mode, 300, 300)).toEqual({ offAir: 300, refused: 300 });
    });

    test('an animation of no time and a length of 0: both go off air', async () => {
      const goes = { offAir: 0, refused: 0 };
      expect(await live(mode, 0, 0)).toEqual(goes);
      expect(await plan(mode, 0, 0)).toEqual(goes);
    });

    // What the docs say not to do: a length for an animation live hasn't got.
    test('a length and no animation: only the plan goes off air', async () => {
      expect(await live(mode, undefined, 300)).toEqual({
        offAir: undefined,
        refused: 0,
      });
      expect(await plan(mode, undefined, 300)).toEqual({
        offAir: 300,
        refused: 300,
      });
    });
  });
});
