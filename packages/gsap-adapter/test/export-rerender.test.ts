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
    schema: gdd.object({
      text: gdd.singleLine({ default: 'A' }),
      share: gdd.number({ default: 0.2 }),
    }),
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
 * written. With `refuseTaken`, it refuses the text `takenText` off air while
 * `x` is where a take over the rest state left it: any, or only with what
 * prepare() made; nothing is written. With `hold`, the graphic has no steps
 * and hold() gives 5 s. With `retake`, it has no update(), take() refuses a
 * text with X, and the takeout leaves `v` at 0.2. With `restFromText`, `x`
 * rests at 8 for the text B, at 0 otherwise, and `seen` has `x`, not `v`.
 */
function gsapGraphic({
  prepare = false,
  takeFromSeen = false,
  refuseRecovery = false,
  refuseLeftover = false,
  countFromSeen = false,
  refuseRetry = false,
  refuseTaken = undefined as 'any' | 'prepared' | undefined,
  takenText = 'A',
  hold = false,
  retake = false,
  restFromText = false,
} = {}) {
  const model = {
    v: 0,
    x: 0,
    text: '',
    share: 0,
    seen: '',
    prepared: undefined as unknown,
    /** A text render() refuses from now on. */
    refuse: undefined as string | undefined,
  };
  /** The renders refused by an option, renders, rest states and takes, in order. */
  const log: string[] = [];
  let renders = 0;
  const steps = countFromSeen ? -1 : hold ? 0 : 1;
  const Element = gsapElement(describeWith(steps), {
    url: 'https://renderer.example/export-rerender.mjs',
    setup: (g: Graphic<D>) => {
      const hooks: GsapHooks<D> = {
        render(data, made) {
          // A planning pass that starts over for ever never gives the
          // test's timeout a turn.
          if (++renders > 1000) throw new Error('rendered for ever');
          if (data.text === model.refuse) throw new UnsupportedError('No more');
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
          if (
            data.text === takenText &&
            !g.onAir &&
            model.x === 20 &&
            (refuseTaken === 'any' ||
              (refuseTaken === 'prepared' && made !== undefined))
          ) {
            log.push('refused');
            throw new UnsupportedError('taken already');
          }
          model.prepared = made;
          log.push('render');
          if (data.text.includes('R')) throw new UnsupportedError('No R');
          model.text = data.text;
          model.share = data.share;
          model.seen = `${g.onAir ? 'on' : 'off'}/${restFromText ? model.x : model.v}`;
        },
        rest: () => {
          log.push('rest');
          if (!restFromText) return [[model, { v: 0 }]];
          return [[model, { v: 0, x: g.data.text === 'B' ? 8 : 0 }]];
        },
        stepCount: () => (model.seen === 'off/0' ? 2 : 1),
        take: () => {
          if (retake && g.data.text.includes('X'))
            throw new UnsupportedError('No X');
          log.push('take');
          const atRest = model.seen === 'off/0';
          const duration = takeFromSeen && !atRest ? 1 : 0.5;
          return gsap
            .timeline()
            .fromTo(model, { v: 0 }, { v: 1, duration, ease: 'none' })
            .to(model, { x: atRest ? 20 : 120, duration, ease: 'none' }, 0);
        },
        takeout: () =>
          gsap
            .timeline()
            .to(model, { v: retake ? 0.2 : 0, duration: 0.4, ease: 'none' }),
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
      if (hold) hooks.hold = () => 5000;
      if (retake) delete hooks.update;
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

const at = (timestamp: number, type: string, params = {}) =>
  ({ timestamp, action: { type, params } }) as ScheduledAction;
const fill = (timestamp: number) =>
  at(timestamp, 'customAction', { id: 'fill', payload: null });
const update = (
  timestamp: number,
  data: string | { text?: string; share?: number }
) =>
  at(timestamp, 'updateAction', {
    data: typeof data === 'string' ? { text: data } : data,
  });
const play = (timestamp: number, params = {}) =>
  at(timestamp, 'playAction', params);
const stop = (timestamp: number) => at(timestamp, 'stopAction');

/** The seeks up to a frame at `t`, each route on a graphic of its own. */
const routes: [string, (t: number) => number[]][] = [
  ['straight past', () => []],
  ['stepped', (t) => [...Array(Math.ceil(t / 100)).keys()].map((i) => i * 100)],
  ['by way of the refusal', () => [2000, 2500, 2600]],
  ['backward', () => [9000]],
  ['backward to the refusal, then on', () => [9000, 2500]],
  ['by way of a later update', () => [5100]],
  ['repeated', (t) => [t, t]],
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
  element: Pick<ReturnType<typeof gsapGraphic>['element'], 'load'>,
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

// Item 288. The recovery that refuses still puts back the rest state, in the
// planning pass and in the replay, also on a seek straight past it. So what
// the next action reads and how long it is planned don't depend on the
// frames drawn before.
describe('replay: the frames after a refusal off air, whatever the seek order', () => {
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
  // state between, and so does export.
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

// Item 345. Where live renders data that is shown already (the old data at a
// cut, after a refused update off air, or prepared again before the next
// hook) and that render refuses, live goes on with what is on the page.
// Export renders it no more often, plans the same take and draws it.
describe('replay: data shown already keeps refusing, whatever the seek order', () => {
  type Frame = { t: number; v: number; x: number; text?: string; seen: string };
  const cut = [play(1000), update(2000, 'X'), play(3000), stop(3700)];
  const offAir = [
    play(1000),
    stop(1600),
    update(2300, 'R'),
    play(3000),
    stop(3700),
  ];
  const first = { t: 1250, v: 0.5, x: 10, seen: 'off/0' };
  /** The take over anything but the rest state, which the stop waits for. */
  const long = (seen: string, text?: string): Frame[] => [
    first,
    { t: 2500, v: 0, x: 20, text, seen },
    { t: 3250, v: 0.25, x: 45, text, seen },
    { t: 3900, v: 0.9, x: 110, text, seen },
    { t: 4200, v: 0.5, x: 120, text, seen },
    { t: 4500, v: 0, x: 120, text, seen },
  ];
  /** The take over the rest state, which ends before the stop. */
  const short: Frame[] = [
    first,
    { t: 2500, v: 0, x: 20, seen: 'off/0' },
    { t: 3250, v: 0.5, x: 20, seen: 'off/0' },
    { t: 3600, v: 1, x: 20, seen: 'off/0' },
    { t: 3900, v: 0.5, x: 20, seen: 'off/0' },
    { t: 4200, v: 0, x: 20, seen: 'off/0' },
  ];
  const cases: {
    name: string;
    options: Parameters<typeof gsapGraphic>[0];
    schedule: ScheduledAction[];
    /** The refused update's, and the seeks' from `from` on. */
    refusal: string;
    /** When live refuses: an update's second half, a retake's take. */
    from?: number;
    frames: Frame[];
    /** Why export renders more often than live, where it does. */
    tries?: string;
  }[] = [
    {
      name: 'prepared again before a take',
      options: { prepare: true, refuseTaken: 'prepared' },
      schedule: cut,
      refusal: 'No X',
      frames: long('off/0.5'),
    },
    {
      name: 'prepared again before a take, with hold()',
      options: { prepare: true, refuseTaken: 'prepared', hold: true },
      schedule: cut,
      refusal: 'No X',
      frames: long('off/0.5'),
    },
    {
      // 400 ms from 3000: the play waits for it.
      name: 'prepared again before a custom action',
      options: { prepare: true, refuseTaken: 'prepared' },
      schedule: [play(1000), update(2000, 'X'), fill(3000), play(3300)],
      refusal: 'No X',
      frames: [
        { t: 3200, v: 0.35, x: 20, seen: 'off/0.5' },
        { t: 3900, v: 0.5, x: 70, seen: 'off/0.5' },
        { t: 4500, v: 1, x: 120, seen: 'off/0.5' },
      ],
    },
    {
      // B and A off air leave and return to the same JSON value. A is then
      // new: rendered at rest, and the last take is the short one.
      name: 'prepared again, then the same data from later updates',
      options: { prepare: true, refuseTaken: 'prepared' },
      schedule: [
        play(1000),
        update(2000, 'X'),
        play(3000),
        stop(4300),
        update(5050, 'B'),
        update(5500, 'A'),
        play(6000),
      ],
      refusal: 'No X',
      frames: [{ t: 6250, v: 0.5, x: 70, seen: 'off/0' }],
    },
    {
      // Live leaves the refused update's own render on the page: text X.
      name: 'at a cut, without prepare()',
      options: { refuseTaken: 'any' },
      schedule: cut,
      refusal: 'taken already',
      frames: long('on/0.5', 'X'),
    },
    {
      name: 'at a cut, without prepare(), with hold()',
      options: { refuseTaken: 'any', hold: true },
      schedule: cut,
      refusal: 'taken already',
      frames: long('on/0.5', 'X'),
    },
    {
      name: 'at a cut and prepared again',
      options: { prepare: true, refuseTaken: 'any' },
      schedule: cut,
      refusal: 'taken already',
      frames: long('on/0.5', 'X'),
    },
    {
      name: 'at the cut after a refused retake',
      // The rest state comes before X is rendered, over the takeout's 0.2.
      options: { refuseTaken: 'any', retake: true },
      schedule: cut,
      refusal: 'taken already',
      from: 2400,
      frames: long('on/0', 'X').map((f) =>
        f.t === 4200 ? { ...f, v: 0.6 } : f
      ),
    },
    {
      // Refuses without what prepare() made, whatever the page.
      name: 'at a cut, until prepared again',
      options: { prepare: true, refuseRecovery: true },
      schedule: cut,
      refusal: 'need preparation',
      frames: [
        { t: 2500, v: 0, x: 20, text: 'X', seen: 'on/0.5' },
        ...short.filter(({ t }) => t > 3000),
      ],
    },
    {
      name: 'after a refused update off air, without prepare()',
      options: { refuseTaken: 'any' },
      schedule: offAir,
      refusal: 'taken already',
      from: 2300,
      frames: short,
    },
    {
      name: 'after a refused update off air, and prepared again',
      options: { prepare: true, refuseTaken: 'any' },
      schedule: offAir,
      refusal: 'taken already',
      from: 2300,
      frames: short,
    },
    {
      // The frame was right before item 345 too: B is drawn when it refuses.
      name: 'control: an accepted update off air before the refused one',
      options: { prepare: true, refuseRecovery: true },
      schedule: [play(1000), stop(1600), update(2100, 'B'), update(2300, 'R')],
      refusal: 'need preparation',
      from: 2300,
      frames: [{ t: 2700, v: 0, x: 20, text: 'B', seen: 'off/0' }],
    },
    {
      // Only the page refuses B, so the plan has it as accepted. The seek
      // tries B before R's recovery, and that refusal ends nothing.
      name: 'an update off air only the page refuses, then a refused one',
      options: { refuseTaken: 'any', takenText: 'B' },
      schedule: [
        play(1000),
        stop(1600),
        update(2100, 'B'),
        update(2300, 'R'),
        play(3000),
        stop(3700),
      ],
      refusal: 'taken already',
      from: 2100,
      frames: short,
      tries: 'B is tried again at R',
    },
  ];
  for (const {
    name,
    options,
    schedule,
    refusal,
    from = 2200,
    frames,
    tries,
  } of cases) {
    const all = { takeFromSeen: true, ...options };
    const answer = { statusCode: 400, statusMessage: refusal };
    test.each(routes)(`${name}: %s`, async (_route, before) => {
      const seek = async (
        element: ReturnType<typeof gsapGraphic>['element'],
        timestamp: number
      ) =>
        expect(
          await element.goToTime({ timestamp }),
          `answer at ${timestamp}`
        ).toEqual(timestamp < from ? { statusCode: 200 } : answer);
      for (const t of [from - 1, from, 3000]) {
        const { element } = await exported(all, schedule);
        for (const timestamp of [...before(t), t])
          await seek(element, timestamp);
      }
      for (const { t, v, x, text = 'A', seen } of frames) {
        const { element, model } = await exported(all, schedule);
        for (const timestamp of [...before(t), t])
          await seek(element, timestamp);
        expect(model, `frame at ${t}`).toMatchObject({
          v: expect.closeTo(v, 5),
          x: expect.closeTo(x, 5),
          text,
          seen,
        });
      }
    });

    test(`${name}: as live, ${tries ?? 'and rendered no more often'}`, async () => {
      const live = gsapGraphic(all);
      const results = await playLive(live.element, schedule);
      const refused = results.filter(({ statusCode }) => statusCode !== 200);
      expect(refused[0]).toMatchObject(answer);
      expect(refused).toHaveLength(tries ? 2 : 1);
      const nrt = await exported(all, schedule);
      nrt.log.length = 0;
      expect(await nrt.element.goToTime({ timestamp: 9000 })).toEqual(answer);
      const { v, x, text, seen } = live.model;
      expect(nrt.model).toMatchObject({ v, x, text, seen });
      if (tries) return;
      // Up to the next hook: a seek renders less of what comes later.
      const since = (log: string[]) =>
        log
          .slice(log.lastIndexOf('refused'))
          .join()
          .replace(/(take|fill).*/, '$1');
      expect(since(nrt.log)).toEqual(since(live.log));
      // The replay alone, planned already: as many refusals in all.
      await nrt.element.goToTime({ timestamp: 0 });
      nrt.log.length = 0;
      await nrt.element.goToTime({ timestamp: 9000 });
      const refusals = (log: string[]) =>
        log.filter((entry) => entry === 'refused').length;
      expect(refusals(nrt.log)).toBe(refusals(live.log));
    });
  }
});

// Item 345. Planning and every replay start as load() does: the rest state
// is the load data's, not that of the data the last pass or frame left.
test('replay: the rest state at the start is of the load data', async () => {
  const options = { takeFromSeen: true, restFromText: true };
  const live = gsapGraphic(options);
  await playLive(live.element, [play(1000)]);
  expect(live.model).toMatchObject({ seen: 'off/0', x: 20 });

  const { element, model } = await exported(options, [
    play(1000),
    update(2000, 'B'),
  ]);
  const start = { seen: 'off/0', v: 0.5, x: 10 };
  for (const timestamp of [1250, 2600, 1250, 2600]) {
    expect(await element.goToTime({ timestamp })).toEqual({ statusCode: 200 });
    if (timestamp === 1250) expect(model).toMatchObject(start);
  }
  // Planned anew while B is shown. The stop comes after the short take.
  await element.setActionsSchedule({ schedule: [play(1000), stop(1700)] });
  await element.goToTime({ timestamp: 1250 });
  expect(model).toMatchObject(start);
  await element.goToTime({ timestamp: 1900 });
  expect(model.v).toBeCloseTo(0.5, 5);
});

// Item 345. Between a retake's takeout and its new data, live applies the new
// data's rest state, and so does export, in planning and in every replay: the
// renders after it read it, and what the take doesn't animate stays there.
describe("replay: a retake's rest state is of the new data", () => {
  const descriptor = defineGraphic({
    id: 'export-retake',
    name: 'export retake',
    stepCount: 1,
    supportsNonRealTime: true,
    schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
  });

  /**
   * `y` rests at 8 for the text B, at 0 otherwise. render() reads it: the
   * text B places `offset` by it, the text A keeps `offset` in `x`, so both
   * are 0 when B was rendered at its own rest state. A take lasts 500 ms
   * then, 1000 ms otherwise. No update(): an update on air is a retake,
   * whose take() or render() can refuse B.
   */
  function retakeGraphic(refuse?: 'take' | 'render') {
    const model = { v: 0, y: 0, offset: 0, x: 0, text: '', seen: 0 };
    const log: string[] = [];
    const refuseB = (by: typeof refuse, text: string) => {
      if (by === refuse && text === 'B') throw new UnsupportedError('No B');
    };
    const Element = gsapElement(descriptor, {
      url: 'https://renderer.example/export-retake.mjs',
      setup: (g) => ({
        render({ text }) {
          log.push(`render ${text}`);
          refuseB('render', text);
          model.text = text;
          model.seen = model.y;
          if (text === 'B') model.offset = model.y - 8;
          else model.x = model.offset;
        },
        rest() {
          log.push(`rest ${g.data.text}`);
          return [[model, { v: 0, offset: 0, y: g.data.text === 'B' ? 8 : 0 }]];
        },
        take() {
          refuseB('take', g.data.text);
          const duration = model.offset === 0 && model.x === 0 ? 0.5 : 1;
          return gsap.timeline().to(model, { v: 1, duration, ease: 'none' });
        },
        takeout: () =>
          gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' }),
      }),
    });
    const tag = `export-retake-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    document.body.append(element);
    return { element, model, log };
  }

  const refused = [play(1000), update(2000, 'B'), play(3000), stop(3700)];
  // What the old data's render reads at the cut is the new data's rest state.
  const kept = { y: 0, offset: 0, x: 0, text: 'A', seen: 8 };
  const cases: {
    name: string;
    refuse?: 'take' | 'render';
    schedule: ScheduledAction[];
    /** Halfway through the take, and through the stop's takeout. */
    frames: [number, number];
    shown: Partial<ReturnType<typeof retakeGraphic>['model']>;
  }[] = [
    {
      name: 'accepted',
      schedule: [play(1000), update(2000, 'B'), stop(3100)],
      frames: [2650, 3300],
      shown: { y: 8, offset: 0, x: 0, text: 'B', seen: 8 },
    },
    {
      name: 'its take refused',
      refuse: 'take',
      schedule: refused,
      frames: [3250, 3900],
      shown: kept,
    },
    {
      name: 'its render refused',
      refuse: 'render',
      schedule: refused,
      frames: [3250, 3900],
      shown: kept,
    },
  ];
  const seeks = [
    ...routes,
    ["across the takeout's end", () => [2399, 2400, 3000]],
  ] as typeof routes;

  for (const { name, refuse, schedule, frames, shown } of cases) {
    const answer = refuse
      ? { statusCode: 400, statusMessage: 'No B' }
      : { statusCode: 200 };
    test.each(seeks)(`${name}: %s`, async (_route, before) => {
      for (const t of frames) {
        const { element, model } = retakeGraphic(refuse);
        await element.load({
          renderType: 'non-realtime',
          renderCharacteristics: {},
        });
        await element.setActionsSchedule({ schedule });
        for (const timestamp of [...before(t), t])
          expect(
            await element.goToTime({ timestamp }),
            `answer at ${timestamp}`
          ).toEqual(timestamp < 2400 ? { statusCode: 200 } : answer);
        expect(model, `frame at ${t}`).toMatchObject({
          ...shown,
          v: expect.closeTo(0.5, 5),
        });
      }
    });

    test(`${name}: as live`, async () => {
      const { element, model } = retakeGraphic(refuse);
      const results = await playLive(element, schedule.slice(0, -1));
      expect(results[1]).toEqual(answer);
      expect(model).toMatchObject({ ...shown, v: 1 });
    });
  }

  // The cut's render of the new data stands for the one the plan leaves out,
  // so a planning pass, which has just made that one, doesn't repeat it.
  test('its take refused: the new data is rendered once at each', async () => {
    const { element, log } = retakeGraphic('take');
    await element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await element.setActionsSchedule({ schedule: refused });
    await element.goToTime({ timestamp: 9000 });
    const ofB = log.filter((entry) => entry.endsWith('B'));
    expect(ofB.length).toBeGreaterThan(2);
    expect(ofB).toEqual(
      ofB.map((_, i) => (i % 2 === 0 ? 'rest B' : 'render B'))
    );
  });
});

// Item 348. Live renders every accepted update off air when it comes, with the
// rest state after it, also one a later update replaces before anything plays.
// So does export, in planning and in every replay. Item 351: also those that
// come at one time, or wait for the same animation. Each is answered on its
// own, as live when it is answered before the next comes.
describe('replay: every accepted update off air is rendered', () => {
  const take = [play(3000), stop(3700)];
  /** What the custom action left, then B, replaced by C. */
  const replaced = [fill(1000), update(2000, 'B'), update(2300, 'C')];
  type Case = {
    name: string;
    options?: Parameters<typeof gsapGraphic>[0];
    schedule: ScheduledAction[];
    /** The refused update's, and the seeks' from `from` on. */
    refusal?: string;
    from?: number;
    text?: string;
    share?: number;
  };
  const cases: Case[] = [
    { name: 'one replaced', schedule: [...replaced, ...take] },
    {
      name: 'one replaced, with prepare() and hold()',
      options: { prepare: true, hold: true },
      schedule: [...replaced, ...take],
    },
    {
      name: 'two replaced',
      options: { prepare: true },
      schedule: [...replaced, update(2700, 'D'), ...take],
      text: 'D',
    },
    {
      // v is 0 before the take: the rest state after B.
      name: 'one replaced by the data shown before it',
      schedule: [fill(1000), update(2000, 'B'), update(2300, 'A'), ...take],
      text: 'A',
    },
    {
      name: 'one replaced, and a step count read from the page',
      options: { countFromSeen: true },
      schedule: [...replaced, play(3000, { goto: 1 }), stop(3700)],
    },
    {
      name: 'a refused one between two accepted',
      options: { prepare: true },
      schedule: [
        fill(1000),
        update(2000, 'B'),
        update(2300, 'R'),
        update(2700, 'C'),
        ...take,
      ],
      refusal: 'No R',
      from: 2300,
    },
    {
      // Without the replaced data in the plan's own order, planning charges
      // R's refusal to C, which the play then doesn't show.
      name: 'one that keeps its own data after a refused one, with hold()',
      options: { prepare: true, hold: true },
      schedule: [update(1000, 'R'), update(1500, 'C'), ...take],
      refusal: 'No R',
      from: 1000,
    },
    // Item 351. The custom action is from 1000 to 1200.
    ...(
      [
        ['at one time', 2000, 2000, 2000],
        ['during a custom action', 1050, 1100, 1200],
      ] as const
    ).flatMap(([when, first, second, start]): Case[] => [
      {
        name: `two ${when}`,
        schedule: [
          fill(1000),
          update(first, 'B'),
          update(second, 'C'),
          ...take,
        ],
      },
      {
        name: `two ${when}, with prepare() and hold()`,
        options: { prepare: true, hold: true },
        schedule: [
          fill(1000),
          update(first, 'B'),
          update(second, 'C'),
          ...take,
        ],
      },
      {
        name: `two ${when}, and a step count read from the page`,
        options: { countFromSeen: true },
        schedule: [
          fill(1000),
          update(first, 'B'),
          update(second, 'C'),
          play(3000, { goto: 1 }),
          stop(3700),
        ],
      },
      {
        // v is 0 before the take: the rest state after B.
        name: `two ${when}, back to the data shown before`,
        schedule: [
          fill(1000),
          update(first, 'B'),
          update(second, 'A'),
          ...take,
        ],
        text: 'A',
      },
      ...[false, true].flatMap((prepare): Case[] => [
        {
          name: `one of another field, then a refused one, ${when}, prepare() ${prepare}`,
          options: { prepare },
          schedule: [
            fill(1000),
            update(first, { share: 0.9 }),
            update(second, 'R'),
            update(2700, 'C'),
            ...take,
          ],
          refusal: 'No R',
          from: start,
          share: 0.9,
        },
        {
          name: `a refused one, then an accepted one, ${when}, prepare() ${prepare}`,
          options: { prepare },
          schedule: [
            fill(1000),
            update(first, { text: 'R', share: 0.9 }),
            update(second, 'C'),
            ...take,
          ],
          refusal: 'No R',
          from: start,
        },
      ]),
    ]),
  ];
  for (const {
    name,
    options,
    schedule,
    refusal,
    from = Infinity,
    text = 'C',
    share = 0.2,
  } of cases) {
    const all = { takeFromSeen: true, ...options };
    const refused = { statusCode: 400, statusMessage: refusal };
    test.each(routes)(`${name}: %s`, async (_route, before) => {
      // The take over the rest state, which ends before the stop.
      for (const [t, v, x] of [
        [2950, 0, 0],
        [3250, 0.5, 10],
        [3600, 1, 20],
        [3900, 0.5, 20],
        [4200, 0, 20],
      ] as const) {
        const { element, model } = await exported(all, schedule);
        for (const timestamp of [...before(t), t])
          expect(
            await element.goToTime({ timestamp }),
            `answer at ${timestamp}`
          ).toEqual(timestamp < from ? { statusCode: 200 } : refused);
        expect(model, `frame at ${t}`).toMatchObject({
          v: expect.closeTo(v, 5),
          x: expect.closeTo(x, 5),
          text,
          share,
          seen: 'off/0',
        });
      }
    });

    test(`${name}: as live, and rendered no more often`, async () => {
      const live = gsapGraphic(all);
      const results = await playLive(live.element, schedule);
      expect(results.filter(({ statusCode }) => statusCode !== 200)).toEqual(
        refusal ? [refused] : []
      );
      const nrt = await exported(all, schedule);
      await nrt.element.goToTime({ timestamp: 9000 });
      const { v, x, seen } = live.model;
      expect(live.model).toMatchObject({ text, share });
      expect(nrt.model).toMatchObject({ v, x, text, share, seen });
      // The replay alone, planned and loaded already. A refused update's own
      // render is not in the plan.
      await nrt.element.goToTime({ timestamp: 0 });
      nrt.log.length = 0;
      await nrt.element.goToTime({ timestamp: 9000 });
      const renders = (log: string[]) =>
        log.filter((entry) => entry === 'render').length;
      expect(renders(nrt.log)).toBe(renders(live.log) - (refusal ? 2 : 1));
    });
  }

  // No custom action after the stop: B and C are off air all the same. C reads
  // the rest state B left (8), so its take is the long one, and the stop waits
  // for its end.
  // Item 351: also at one time, and during the takeout (2000 to 2400).
  test.each(
    [
      [2500, 2700],
      [2500, 2500],
      [2100, 2200],
    ].flatMap(([b, c]) =>
      routes.map(([route, before]) => [b!, c!, route, before] as const)
    )
  )('after a take and a stop, %i and %i: %s', async (b, c, _route, before) => {
    const options = { takeFromSeen: true, restFromText: true };
    const schedule = [
      play(1000),
      stop(2000),
      update(b, 'B'),
      update(c, 'C'),
      ...take,
    ];
    const live = gsapGraphic(options);
    await playLive(live.element, schedule);
    expect(live.model.seen).toBe('off/8');
    for (const [t, v, x] of [
      [2950, 0, 0],
      [3250, 0.25, 30],
      [3900, 0.9, 108],
      [4200, 0.5, 120],
    ] as const) {
      const { element, model } = await exported(options, schedule);
      for (const timestamp of [...before(t), t])
        expect(await element.goToTime({ timestamp })).toEqual({
          statusCode: 200,
        });
      expect(model, `frame at ${t}`).toMatchObject({
        v: expect.closeTo(v, 5),
        x: expect.closeTo(x, 5),
        text: 'C',
        seen: 'off/8',
      });
    }
  });

  // Only a render() that answers differently from one pass to the next gets
  // here: planning has rendered B already. The seek fails, also when C has
  // replaced B at its time, and the next one starts over.
  test('a refusal planning did not meet fails the seek', async () => {
    const { element, model } = await exported({}, [
      update(1000, 'B'),
      update(2000, 'C'),
    ]);
    const seek = (timestamp: number) => element.goToTime({ timestamp });
    expect(await seek(0)).toEqual({ statusCode: 200 });
    model.refuse = 'B';
    expect(await seek(2500)).toEqual({
      statusCode: 400,
      statusMessage: 'No more',
    });
    model.refuse = undefined;
    expect(await seek(2500)).toEqual({ statusCode: 200 });
    expect(model.text).toBe('C');
  });

  // C reads the rest state B left (8). A forward seek before the first
  // animation goes on from the page as it is.
  test('before the first animation, whatever the seek order', async () => {
    const options = { restFromText: true };
    const schedule = [update(1000, 'B'), update(2000, 'C')];
    const live = gsapGraphic(options);
    await playLive(live.element, schedule);
    expect(live.model.seen).toBe('off/8');
    const { element, model } = await exported(options, schedule);
    for (const [timestamp, seen] of [
      [1500, 'off/0'],
      [2000, 'off/8'],
      [2100, 'off/8'],
      [500, 'off/0'],
      [2500, 'off/8'],
    ] as const) {
      await element.goToTime({ timestamp });
      expect(model.seen, `read at ${timestamp}`).toBe(seen);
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
