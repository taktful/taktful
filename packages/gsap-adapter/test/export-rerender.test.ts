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

const descriptor = defineGraphic({
  id: 'export-rerender',
  name: 'export rerender',
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
  customActions: [{ id: 'fill', name: 'Fill', schema: null }],
});
type D = typeof descriptor;

/**
 * A GSAP graphic over a plain object: `v` rests at 0 and is 1 on air; an
 * update in place takes it to 0.5 and back to 1; the custom action `fill`
 * takes it to 0.7 and leaves it there. render() writes the data and what it
 * reads (`seen`: on or off air, and `v`); the take slides `x` to 20 when the
 * render last read the rest state off air, to 120 otherwise. render()
 * refuses a text with R, in() one with X, prepare() (when there is one) one
 * with P. With `takeFromSeen`, the take also lasts 500 ms when the render
 * last read the rest state off air, 1000 ms otherwise.
 */
function gsapGraphic({
  prepare = false,
  takeFromSeen = false,
  refuseRecovery = false,
} = {}) {
  const model = {
    v: 0,
    x: 0,
    text: '',
    seen: '',
    prepared: undefined as unknown,
  };
  const renders: string[] = [];
  const Element = gsapElement(descriptor, {
    url: 'https://renderer.example/export-rerender.mjs',
    setup: (g: Graphic<D>) => {
      const hooks: GsapHooks<D> = {
        render(data, made) {
          if (refuseRecovery && made === undefined)
            throw new UnsupportedError('need preparation');
          model.prepared = made;
          renders.push(`${data.text} ${g.onAir ? 'on' : 'off'}/${model.v}`);
          if (data.text.includes('R')) throw new UnsupportedError('No R');
          model.text = data.text;
          model.seen = `${g.onAir ? 'on' : 'off'}/${model.v}`;
        },
        rest: () => [[model, { v: 0 }]],
        take: () => {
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
          fill: () =>
            gsap.timeline().to(model, { v: 0.7, duration: 0.2, ease: 'none' }),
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
  return { element, model, renders };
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
