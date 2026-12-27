// Where live renders the data again (or the old data again) at a refusal or
// a cut, and export must too (issue #1, A to D): an update off air whose
// render refuses, also one that comes during a takeout (live renders the old
// data again off air, #renderOffAir); the next play after a cut or such a
// refusal, which prepares and renders the data shown again (#reprepare);
// and the cut's own render of the old data, in the off-air state, even when
// that data is the data shown (#offAir). Replay (GSAP); tempo's are in
// packages/tempo-adapter/test/export-rerender.test.ts.
import { defineGraphic, gdd } from '@taktful/schema';
import { gsap } from 'gsap';
import { afterEach, describe, expect, test } from 'vitest';
import {
  type Graphic,
  UnsupportedError,
  type ScheduledAction,
} from '@taktful/core';
import { gsapElement, type GsapHooks } from '../src/gsap.ts';

const describeWith = (stepCount: number) =>
  defineGraphic({
    id: 'export-rerender',
    name: 'export rerender',
    stepCount,
    supportsNonRealTime: true,
    schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    customActions: [{ id: 'fill', name: 'Fill', schema: null }],
  });
type D = ReturnType<typeof describeWith>;

/**
 * A GSAP graphic over a plain object: `v` rests at 0 and is 1 on air; an
 * update in place takes it to 0.5 and back to 1; the custom action `fill`
 * takes it to 0.7 and leaves it there. render() writes the data and what it
 * reads (`seen`: on or off air, and `v`); the take slides `x` to 20 when the
 * render last read the rest state off air, to 120 otherwise. render()
 * refuses a text with R, in() one with X, prepare() (when there is one) one
 * with P. With `takeFromSeen`, the take also lasts 500 ms when the render
 * last read the rest state off air, 1000 ms otherwise, and `fill` 200 ms or
 * 400 ms. With `refuseRecovery`, render() refuses data without what prepare()
 * made. With `refuseLeftover`, it refuses any data off air while `v` is not at
 * rest. With `countFromSeen`, the graphic has two steps when the render last
 * read the rest state off air, one otherwise. With `refuseRetry`, it refuses
 * prepared data off air at rest once a take has moved `x`, with `v` already
 * written.
 */
function gsapGraphic({
  prepare = false,
  takeFromSeen = false,
  refuseRecovery = false,
  refuseLeftover = false,
  countFromSeen = false,
  refuseRetry = false,
} = {}) {
  const model = {
    v: 0,
    x: 0,
    text: '',
    seen: '',
    prepared: undefined as unknown,
  };
  /** The renders refused by an option, renders, rest states and takes, in order. */
  const log: string[] = [];
  const Element = gsapElement(describeWith(countFromSeen ? -1 : 1), {
    url: 'https://renderer.example/export-rerender.mjs',
    setup: (g: Graphic<D>) => {
      const hooks: GsapHooks<D> = {
        render(data, made) {
          if (refuseRecovery && made === undefined) {
            log.push('refused');
            throw new UnsupportedError('need preparation');
          }
          if (refuseLeftover && !g.onAir && model.v !== 0) {
            log.push('refused');
            throw new UnsupportedError('not at rest');
          }
          if (
            refuseRetry &&
            made !== undefined &&
            !g.onAir &&
            model.x !== 0 &&
            model.v === 0
          ) {
            model.v = 0.3;
            log.push('refused');
            throw new UnsupportedError('half written');
          }
          model.prepared = made;
          log.push('render');
          if (data.text.includes('R')) throw new UnsupportedError('No R');
          model.text = data.text;
          model.seen = `${g.onAir ? 'on' : 'off'}/${model.v}`;
        },
        rest: () => {
          log.push('rest');
          return [[model, { v: 0 }]];
        },
        stepCount: () => (model.seen === 'off/0' ? 2 : 1),
        take: () => {
          log.push('take');
          const atRest = model.seen === 'off/0';
          const duration = takeFromSeen && !atRest ? 1 : 0.5;
          return gsap
            .timeline()
            .fromTo(model, { v: 0 }, { v: 1, duration, ease: 'none' })
            .to(model, { x: atRest ? 20 : 120, duration, ease: 'none' }, 0);
        },
        takeout: () =>
          gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' }),
        update: (_prev, next) => ({
          out: () =>
            gsap.timeline().to(model, { v: 0.5, duration: 0.2, ease: 'none' }),
          in: () => {
            if (next.text.includes('X')) throw new UnsupportedError('No X');
            return gsap
              .timeline()
              .to(model, { v: 1, duration: 0.3, ease: 'none' });
          },
        }),
        actions: {
          fill: () => {
            log.push('fill');
            const duration = takeFromSeen && model.seen !== 'off/0' ? 0.4 : 0.2;
            return gsap
              .timeline()
              .to(model, { v: 0.7, duration, ease: 'none' });
          },
        },
      };
      if (prepare) {
        hooks.prepare = (data) => {
          if (data.text.includes('P')) throw new UnsupportedError('No P');
          return data.text;
        };
      }
      return hooks;
    },
  });
  const tag = `export-rerender-${Math.random().toString(36).slice(2)}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as InstanceType<typeof Element>;
  document.body.append(element);
  return { element, model, log };
}

afterEach(() => document.body.replaceChildren());

type Call = [type: string, params?: object];

/**
 * The model after `calls` live, each awaited, every animation skipped, and
 * in an export frame after the same calls scheduled a second apart.
 */
async function liveAndExport(calls: Call[], options = {}) {
  const live = gsapGraphic(options);
  await live.element.load({
    renderType: 'realtime',
    renderCharacteristics: {},
  });
  const statuses: number[] = [];
  /** The first call live refused, answered by the export seek past it. */
  let refused: { statusCode: number; statusMessage?: string } | undefined;
  for (const [type, params = {}] of calls) {
    const result = await (
      live.element as unknown as Record<
        string,
        (p: object) => Promise<{ statusCode: number; statusMessage?: string }>
      >
    )[type]!({ ...params, skipAnimation: true });
    statuses.push(result.statusCode);
    if (result.statusCode !== 200 && result.statusCode !== 500) {
      refused ??= {
        statusCode: result.statusCode,
        statusMessage: result.statusMessage,
      };
    }
  }
  const nrt = gsapGraphic(options);
  await nrt.element.load({
    renderType: 'non-realtime',
    renderCharacteristics: {},
  });
  const schedule = calls.map(
    ([type, params = {}], i) =>
      ({
        timestamp: 1000 * (i + 1),
        action: { type, params: { ...params, skipAnimation: true } },
      }) as ScheduledAction
  );
  await nrt.element.setActionsSchedule({ schedule });
  // Past a refused action, the seek answers it (issue 1, item 82).
  expect(
    await nrt.element.goToTime({ timestamp: 1000 * (calls.length + 1) })
  ).toEqual(refused ?? { statusCode: 200 });
  // The model's fields, not GSAP's cache on it.
  const fields = ({ v, x, text, seen }: typeof live.model) => ({
    v,
    x,
    text,
    seen,
  });
  return {
    live: fields(live.model),
    export: fields(nrt.model),
    statuses,
    prepared: [live.model.prepared, nrt.model.prepared],
  };
}

// Item 285. GSAP and Web Animations share this replay.
test.each(['P', 'R', 'off-air R', 'X'])(
  'the old data renders without preparation after a refusal (%s)',
  async (text) => {
    const calls: Call[] = [];
    if (text !== 'off-air R') calls.push(['playAction']);
    calls.push(['updateAction', { data: { text } }]);
    const got = await liveAndExport(calls, { prepare: true });
    expect(got.statuses.at(-1)).toBe(400);
    expect(got.live.text).toBe('A');
    expect(got.export).toEqual(got.live);
    expect(got.prepared).toEqual([undefined, undefined]);
    const retry = await liveAndExport([...calls, ['playAction']], {
      prepare: true,
    });
    expect(retry.prepared).toEqual(['A', 'A']);
  }
);

test('the cut still resets when the old data also refuses', async () => {
  const got = await liveAndExport(
    [['playAction'], ['updateAction', { data: { text: 'P' } }]],
    { prepare: true, refuseRecovery: true }
  );
  expect(got.statuses).toEqual([200, 400]);
  expect(got.live.v).toBe(0);
  expect(got.export).toEqual(got.live);
});

describe('replay: an update off air whose render refuses', () => {
  // Item 286. With no later segment the recovery runs only at the seek.
  test('the recovery refusal answers the update', async () => {
    const got = await liveAndExport(
      [['updateAction', { data: { text: 'R' } }]],
      {
        prepare: true,
        refuseRecovery: true,
      }
    );
    expect(got.statuses).toEqual([400]);
    expect(got.export).toEqual(got.live);
  });

  // Item 287. The recovery puts back the rest state even when it
  // refuses. The next play renders the old data over that state.
  test('the play after both renders refuse off air', async () => {
    const options = { prepare: true, refuseRecovery: true };
    const live = gsapGraphic(options);
    const nrt = gsapGraphic(options);
    await live.element.load({
      renderType: 'realtime',
      renderCharacteristics: {},
    });
    await nrt.element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    const fill = { id: 'fill', payload: null, skipAnimation: true };
    const update = { data: { text: 'R' }, skipAnimation: true };
    const play = { skipAnimation: true };
    await nrt.element.setActionsSchedule({
      schedule: [
        { timestamp: 1000, action: { type: 'customAction', params: fill } },
        { timestamp: 2000, action: { type: 'updateAction', params: update } },
        { timestamp: 3000, action: { type: 'playAction', params: play } },
      ],
    });
    const refusal = { statusCode: 400, statusMessage: 'need preparation' };
    for (let timestamp = 0; timestamp <= 4000; timestamp += 100) {
      if (timestamp === 1000)
        expect(await live.element.customAction(fill)).toEqual({
          statusCode: 200,
        });
      if (timestamp === 2000)
        expect(await live.element.updateAction(update)).toEqual(refusal);
      if (timestamp === 3000)
        expect(await live.element.playAction(play)).toMatchObject({
          statusCode: 200,
        });
      expect(await nrt.element.goToTime({ timestamp })).toEqual(
        timestamp < 2000 ? { statusCode: 200 } : refusal
      );
      const { v, x, text } = live.model;
      expect(nrt.model, `frame at ${timestamp}`).toMatchObject({ v, x, text });
    }
    for (const { model } of [live, nrt])
      expect(model).toMatchObject({ prepared: 'A', seen: 'off/0', x: 20 });
  });

  test('the custom action after both renders refuse off air', async () => {
    const got = await liveAndExport(
      [
        ['updateAction', { data: { text: 'R' } }],
        ['customAction', { id: 'fill', payload: null }],
      ],
      { prepare: true, refuseRecovery: true }
    );
    expect(got.statuses).toEqual([400, 200]);
    expect(got.prepared).toEqual(['A', 'A']);
    expect(got.live.v).toBe(0.7);
    expect(got.export).toEqual(got.live);
  });

  // A: live renders the old data again off air, over what was rendered on
  // air; export kept what was rendered on air.
  test('after a takeout, the old data again off air (A)', async () => {
    const got = await liveAndExport([
      ['playAction'],
      ['updateAction', { data: { text: 'B' } }],
      ['stopAction'],
      ['updateAction', { data: { text: 'BR' } }],
    ]);
    expect(got.statuses).toEqual([200, 200, 200, 400]);
    expect(got.live.seen).toBe('off/0');
    expect(got.export).toEqual(got.live);
  });
  // C: what a custom action left filling off air is read by the render of
  // the old data, and the rest state comes after it.
  test('after a custom action that fills, the old data again (C)', async () => {
    const got = await liveAndExport([
      ['customAction', { id: 'fill', payload: null }],
      ['updateAction', { data: { text: 'R' } }],
    ]);
    expect(got.statuses).toEqual([200, 400]);
    expect(got.live.seen).toBe('off/0.7');
    expect(got.export).toEqual(got.live);
  });
});

// Item 288. The recovery that refuses still puts back the rest state, in the
// planning pass and in the replay, also on a seek straight past it. So what
// the next action reads and how long it is planned don't depend on the
// frames drawn before.
describe('replay: the frames after a refusal off air, whatever the seek order', () => {
  const at = (timestamp: number, type: string, params = {}) =>
    ({ timestamp, action: { type, params } }) as ScheduledAction;
  const fill = (timestamp: number) =>
    at(timestamp, 'customAction', { id: 'fill', payload: null });
  const update = (timestamp: number, text: string) =>
    at(timestamp, 'updateAction', { data: { text } });
  const play = (timestamp: number, params = {}) =>
    at(timestamp, 'playAction', params);
  const stop = (timestamp: number) => at(timestamp, 'stopAction');

  /** The seeks up to a frame at `t`, each route on a graphic of its own. */
  const routes: [string, (t: number) => number[]][] = [
    ['straight past', () => []],
    [
      'stepped',
      (t) => [...Array(Math.ceil(t / 100)).keys()].map((i) => i * 100),
    ],
    ['by way of the refusal', () => [2000, 2500, 2600]],
    ['backward', () => [5000]],
    ['backward to the refusal, then on', () => [5000, 2500]],
    ['repeated', (t) => [t, t]],
  ];
  // The take reads the rest state: 500 ms, x to 20. The stop comes between
  // its end and that of the take over anything else (1000 ms, x to 120).
  const take = [
    { t: 3250, v: 0.5, x: 10 },
    { t: 3500, v: 1, x: 20 },
    { t: 3700, v: 1, x: 20 },
    { t: 3900, v: 0.5, x: 20 },
    { t: 4200, v: 0, x: 20 },
  ];
  const both = { prepare: true, takeFromSeen: true, refuseRecovery: true };
  const cases: {
    name: string;
    options: Parameters<typeof gsapGraphic>[0];
    schedule: ScheduledAction[];
    refusal: string;
    frames: { t: number; v: number; x: number }[];
    text?: string;
  }[] = [
    {
      name: 'the take after both renders refuse',
      options: both,
      schedule: [fill(1000), update(2000, 'R'), play(3000), stop(3700)],
      refusal: 'need preparation',
      frames: take,
    },
    {
      name: 'the refused update and the play at one time',
      options: both,
      schedule: [fill(1000), update(3000, 'R'), play(3000), stop(3700)],
      refusal: 'need preparation',
      frames: take,
    },
    {
      name: 'an update off air shown before the refused one',
      options: both,
      schedule: [
        update(500, 'B'),
        fill(1000),
        update(2000, 'R'),
        play(3000),
        stop(3700),
      ],
      refusal: 'need preparation',
      frames: take,
      text: 'B',
    },
    {
      name: 'an update off air between the refused one and the take',
      options: both,
      schedule: [
        fill(1000),
        update(2000, 'R'),
        update(2700, 'B'),
        play(3000),
        stop(3700),
      ],
      refusal: 'need preparation',
      frames: take,
      text: 'B',
    },
    {
      // 200 ms from 3000, so the play at 3300 starts at once.
      name: 'the custom action after both renders refuse',
      options: both,
      schedule: [fill(1000), update(2000, 'R'), fill(3000), play(3300)],
      refusal: 'need preparation',
      frames: [
        { t: 3100, v: 0.35, x: 0 },
        { t: 3200, v: 0.7, x: 0 },
        { t: 3550, v: 0.5, x: 10 },
        { t: 3900, v: 1, x: 20 },
      ],
    },
    {
      // Two steps over the rest state, so the play goes to the second one.
      name: 'a step count that depends on what was rendered',
      options: { ...both, countFromSeen: true },
      schedule: [
        fill(1000),
        update(2000, 'R'),
        play(3000, { goto: 1 }),
        stop(3700),
      ],
      refusal: 'need preparation',
      frames: take,
    },
    {
      // Without prepare(), nothing renders the old data again before the
      // take. Over what the custom action left it would refuse once more,
      // and the export would leave the take out.
      name: 'without prepare(), both refuse what the custom action left',
      options: { takeFromSeen: true, refuseLeftover: true },
      schedule: [fill(1000), update(2000, 'R'), play(3000), stop(3700)],
      refusal: 'not at rest',
      frames: take,
    },
    {
      name: 'control: one render refuses',
      options: { ...both, refuseRecovery: false },
      schedule: [fill(1000), update(2000, 'R'), play(3000), stop(3700)],
      refusal: 'No R',
      frames: take,
    },
    {
      name: 'control: the take after a cut whose render refuses',
      options: both,
      schedule: [play(0), update(2000, 'X'), play(3000), stop(3700)],
      refusal: 'need preparation',
      // The first take left x at 20.
      frames: take.map((frame) => ({ ...frame, x: 20 })),
    },
  ];

  async function exported(
    options: Parameters<typeof gsapGraphic>[0],
    schedule: ScheduledAction[]
  ) {
    const graphic = gsapGraphic(options);
    await graphic.element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await graphic.element.setActionsSchedule({ schedule });
    return graphic;
  }

  /** Load the element live and call `schedule`'s actions, each skipped. */
  async function playLive(
    element: ReturnType<typeof gsapGraphic>['element'],
    schedule: ScheduledAction[]
  ) {
    await element.load({ renderType: 'realtime', renderCharacteristics: {} });
    const results: { statusCode: number }[] = [];
    for (const { action } of schedule) {
      const { type, params } = action;
      results.push(
        await (
          element as unknown as Record<
            string,
            (p: object) => Promise<{ statusCode: number }>
          >
        )[type]!({ ...params, skipAnimation: true })
      );
    }
    return results;
  }

  for (const { name, options, schedule, refusal, frames, text } of cases) {
    test.each(routes)(`${name}: %s`, async (_route, before) => {
      const answer = { statusCode: 400, statusMessage: refusal };
      for (const { t, v, x } of frames) {
        const { element, model } = await exported(options, schedule);
        for (const timestamp of before(t))
          await element.goToTime({ timestamp });
        expect(await element.goToTime({ timestamp: t })).toEqual(answer);
        expect(model, `frame at ${t}`).toMatchObject({
          v: expect.closeTo(v, 5),
          x: expect.closeTo(x, 5),
          text: text ?? 'A',
          seen: 'off/0',
          prepared: options?.prepare ? (text ?? 'A') : undefined,
        });
      }
    });
  }

  test('without prepare(), the take live plays after both renders refuse', async () => {
    const options = { takeFromSeen: true, refuseLeftover: true };
    const live = gsapGraphic(options);
    await live.element.load({
      renderType: 'realtime',
      renderCharacteristics: {},
    });
    const skipAnimation = true;
    await live.element.customAction({
      id: 'fill',
      payload: null,
      skipAnimation,
    });
    const refused = { statusCode: 400, statusMessage: 'not at rest' };
    expect(
      await live.element.updateAction({ data: { text: 'R' }, skipAnimation })
    ).toEqual(refused);
    expect(await live.element.playAction({ skipAnimation })).toMatchObject({
      statusCode: 200,
      currentStep: 0,
    });
    const shown = { v: 1, x: 20, text: 'A', seen: 'off/0' };
    expect(live.model).toMatchObject(shown);

    const nrt = await exported(options, [
      fill(1000),
      update(2000, 'R'),
      play(3000),
    ]);
    expect(await nrt.element.goToTime({ timestamp: 4000 })).toEqual(refused);
    expect(nrt.model).toMatchObject(shown);
  });

  // A cut resets after its render, so the refusal adds no rest state there.
  test.each([
    ['off air', [fill(1000), update(2000, 'R'), play(3000)]],
    ['at a cut', [play(1000), update(2000, 'X'), play(3000)]],
  ])(
    'the rest state once at the refused recovery, as live: %s',
    async (_name, schedule) => {
      const live = gsapGraphic(both);
      await playLive(live.element, schedule);
      const since = (log: string[]) => log.slice(log.lastIndexOf('refused'));
      const expected = ['refused', 'rest', 'render', 'rest', 'take'];
      expect(since(live.log)).toEqual(expected);

      // Straight past: the planning pass and the replay each do the same.
      const nrt = await exported(both, schedule);
      nrt.log.length = 0;
      await nrt.element.goToTime({ timestamp: 4000 });
      expect(since(nrt.log)).toEqual(expected);
      const recoveries = nrt.log.flatMap((entry, i) =>
        entry === 'refused' ? [nrt.log.slice(i, i + expected.length)] : []
      );
      expect(recoveries.length).toBeGreaterThan(1);
      for (const each of recoveries) expect(each).toEqual(expected);
    }
  );

  // The play after a cut prepares the old data and renders it again. When
  // that render refuses, live plays the take over what it left, with no rest
  // state between. Export renders the data once more before the take. This
  // render refuses only at rest, so after a rest state it would refuse again:
  // export would leave the take out, and the seek would fail.
  test('no rest state when the prepared data refuses, as live', async () => {
    const options = { prepare: true, refuseRetry: true };
    const schedule = [play(1000), update(2000, 'X'), play(3000)];
    const live = gsapGraphic(options);
    const results = await playLive(live.element, schedule);
    expect(results.map(({ statusCode }) => statusCode)).toEqual([
      200, 400, 200,
    ]);
    const nrt = await exported(options, schedule);
    expect(await nrt.element.goToTime({ timestamp: 4500 })).toEqual({
      statusCode: 400,
      statusMessage: 'No X',
    });
    for (const { log, model } of [live, nrt]) {
      const since = log.slice(log.lastIndexOf('refused'));
      expect(since[0]).toBe('refused');
      expect(since[1]).not.toBe('rest');
      expect(since.at(-1)).toBe('take');
      expect(model).toMatchObject({ v: 1, x: 120, text: 'A' });
    }
  });
});

describe('replay: the next play after a cut prepares and renders again (B)', () => {
  // Live's next play renders the data shown again at rest, off air, and
  // the take reads it: 20, where the cut's render read the update's out.
  const cuts: [string, Call][] = [
    ['in() refuses', ['updateAction', { data: { text: 'CX' } }]],
    ['render refuses', ['updateAction', { data: { text: 'CR' } }]],
    ['prepare refuses', ['updateAction', { data: { text: 'CP' } }]],
  ];
  for (const [name, cut] of cuts) {
    test(name, async () => {
      const got = await liveAndExport(
        [
          ['playAction'],
          ['updateAction', { data: { text: 'B' } }],
          cut,
          ['playAction'],
        ],
        { prepare: true }
      );
      expect(got.statuses).toEqual([200, 200, 400, 200]);
      expect(got.live.x).toBe(20);
      expect(got.export).toEqual(got.live);
    });
  }
});

describe('replay: the cut renders the old data off air (D)', () => {
  // Without prepare: nothing renders again at the next play, so the cut's
  // own render is what stays: off air, over the update's out.
  test('in() refuses after an out', async () => {
    const got = await liveAndExport([
      ['playAction'],
      ['updateAction', { data: { text: 'B' } }],
      ['updateAction', { data: { text: 'BX' } }],
    ]);
    expect(got.statuses).toEqual([200, 200, 400]);
    expect(got.live.seen).toBe('off/0.5');
    expect(got.export).toEqual(got.live);
  });
  test('then taken again, the take reads it', async () => {
    const got = await liveAndExport([
      ['playAction'],
      ['updateAction', { data: { text: 'B' } }],
      ['updateAction', { data: { text: 'BX' } }],
      ['playAction'],
    ]);
    expect(got.statuses).toEqual([200, 200, 400, 200]);
    expect(got.live.x).toBe(120);
    expect(got.export).toEqual(got.live);
  });
});

describe('replay: the planning pass renders again as the frame does', () => {
  // The take's length depends on what render() last read: the planning
  // pass must render the data again where the replay does, or the plan has
  // the take as long as a page the replay never builds.
  // The refusal the seeks past the refused update answer (item 82).
  const cases: [string, ScheduledAction[], boolean, string][] = [
    [
      'the next play after a cut prepares and renders again (B)',
      [
        { timestamp: 0, action: { type: 'playAction', params: {} } },
        {
          timestamp: 2000,
          action: { type: 'updateAction', params: { data: { text: 'B' } } },
        },
        // in() refuses after the out: a cut at 4200.
        {
          timestamp: 4000,
          action: { type: 'updateAction', params: { data: { text: 'BX' } } },
        },
        { timestamp: 6000, action: { type: 'playAction', params: {} } },
        { timestamp: 6600, action: { type: 'stopAction', params: {} } },
      ],
      true,
      'No X',
    ],
    [
      'an update off air whose render refuses renders the old data (A)',
      [
        { timestamp: 0, action: { type: 'playAction', params: {} } },
        {
          timestamp: 2000,
          action: { type: 'updateAction', params: { data: { text: 'B' } } },
        },
        { timestamp: 3000, action: { type: 'stopAction', params: {} } },
        {
          timestamp: 4000,
          action: { type: 'updateAction', params: { data: { text: 'BR' } } },
        },
        { timestamp: 6000, action: { type: 'playAction', params: {} } },
        { timestamp: 6600, action: { type: 'stopAction', params: {} } },
      ],
      false,
      'No R',
    ],
  ];
  for (const [name, schedule, prepare, refusal] of cases) {
    test(name, async () => {
      const nrt = gsapGraphic({ prepare, takeFromSeen: true });
      await nrt.element.load({
        renderType: 'non-realtime',
        renderCharacteristics: {},
      });
      await nrt.element.setActionsSchedule({ schedule });
      // The take at 6000 reads the rest state off air: 500 ms long, so the
      // stop at 6600 runs its 400 ms takeout from 6600, half way at 6800.
      // Measured 1000 ms long, the takeout waits for 7000: v=1 at 6800.
      const refused = { statusCode: 400, statusMessage: refusal };
      expect(await nrt.element.goToTime({ timestamp: 6300 })).toEqual(refused);
      expect(nrt.model.seen).toBe('off/0');
      expect(await nrt.element.goToTime({ timestamp: 6800 })).toEqual(refused);
      expect(nrt.model.v).toBeCloseTo(0.5, 5);
    });
  }
});

describe('replay: the planning pass renders again before hold()', () => {
  // After a cut, live's next play prepares and renders the data shown again
  // at rest, then asks hold(), which here reads what render() last saw:
  // 10 s at rest, none over the cut's render (the update's out, v=0.5). A
  // planning pass that asked hold() first took the graphic out at once.
  const holdDescriptor = defineGraphic({
    id: 'export-rerender-hold',
    name: 'export rerender hold',
    stepCount: 0,
    supportsNonRealTime: true,
    schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
  });
  const holding = () => {
    const model = { v: 0, seen: 0 };
    const holds: number[] = [];
    const Element = gsapElement(holdDescriptor, {
      url: 'https://renderer.example/export-rerender-hold.mjs',
      setup: () => ({
        prepare: (data) => data,
        render() {
          model.seen = model.v;
        },
        rest: () => [[model, { v: 0 }]],
        hold() {
          holds.push(model.seen === 0 ? 10_000 : 0);
          return holds.at(-1)!;
        },
        take: () =>
          gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' }),
        takeout: () =>
          gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' }),
        update: () => ({
          out: () =>
            gsap.timeline().to(model, { v: 0.5, duration: 0.2, ease: 'none' }),
          in: () => {
            throw new UnsupportedError('cut');
          },
        }),
      }),
    });
    const tag = `export-rerender-hold-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    document.body.append(element);
    return { element, model, holds };
  };

  test('the play after a cut', async () => {
    const live = holding();
    await live.element.load({
      renderType: 'realtime',
      renderCharacteristics: {},
    });
    await live.element.playAction({ skipAnimation: true });
    await live.element.updateAction({
      data: { text: 'B' },
      skipAnimation: true,
    });
    await live.element.playAction({ skipAnimation: true });
    expect(live.holds).toEqual([10_000, 10_000]);
    await live.element.dispose({});

    const nrt = holding();
    await nrt.element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await nrt.element.setActionsSchedule({
      schedule: [
        { timestamp: 0, action: { type: 'playAction', params: {} } },
        {
          timestamp: 2000,
          action: { type: 'updateAction', params: { data: { text: 'B' } } },
        },
        { timestamp: 6000, action: { type: 'playAction', params: {} } },
      ],
    });
    // On air from the take at 6000 for 10 s, as live; past the update in()
    // refused, which the seek answers (item 82).
    expect(await nrt.element.goToTime({ timestamp: 7000 })).toEqual({
      statusCode: 400,
      statusMessage: 'cut',
    });
    expect(nrt.model.v).toBeCloseTo(1, 5);
    expect(nrt.holds.at(-1)).toBe(10_000);
  });
});

describe('replay: the planning pass brings the page to a play before stepCount()', () => {
  // A stepCount: -1 graphic whose stepCount() reads what render() made:
  // live asks it when the play comes, over the update off air rendered
  // before (2 rows, so step 1 is there); a planning pass that asked it
  // first read the load's render (1 row), and the play went past the end.
  const countDescriptor = defineGraphic({
    id: 'export-rerender-count',
    name: 'export rerender count',
    stepCount: -1,
    supportsNonRealTime: true,
    schema: gdd.object({ n: gdd.integer({ default: 1 }) }),
  });
  const counting = () => {
    const model = { v: 0, rows: 0 };
    const counts: number[] = [];
    const Element = gsapElement(countDescriptor, {
      url: 'https://renderer.example/export-rerender-count.mjs',
      setup: () => ({
        render(data) {
          model.rows = data.n;
        },
        rest: () => [[model, { v: 0 }]],
        stepCount() {
          counts.push(model.rows);
          return model.rows;
        },
        take: () =>
          gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' }),
        step: () => gsap.timeline(),
        takeout: () =>
          gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' }),
      }),
    });
    const tag = `export-rerender-count-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    document.body.append(element);
    return { element, model, counts };
  };

  test('a play with goto after an update off air', async () => {
    const live = counting();
    await live.element.load({
      renderType: 'realtime',
      renderCharacteristics: {},
    });
    await live.element.updateAction({ data: { n: 2 }, skipAnimation: true });
    await live.element.playAction({ goto: 1, skipAnimation: true });
    expect(live.counts).toEqual([2]);
    expect(live.model.v).toBe(1);
    await live.element.dispose({});

    const nrt = counting();
    await nrt.element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await nrt.element.setActionsSchedule({
      schedule: [
        {
          timestamp: 500,
          action: { type: 'updateAction', params: { data: { n: 2 } } },
        },
        {
          timestamp: 1000,
          action: { type: 'playAction', params: { goto: 1 } },
        },
      ],
    });
    expect(await nrt.element.goToTime({ timestamp: 3000 })).toEqual({
      statusCode: 200,
    });
    expect(nrt.counts.every((count) => count === 2)).toBe(true);
    expect(nrt.model.v).toBeCloseTo(1, 5);
  });
});
