import { UnsupportedError } from '@taktful/core';
import { describe, expect, test, vi } from 'vitest';
import { Schedule } from '../../core/src/schedule.ts';
import { hosts, makeGraphic } from './support/harness.ts';
import { at, liveEqualsExport, type Action, type O } from './support/probes.ts';

// Item 283. Make both the data and the preparation visible, including
// when the skip leaves the graphic off air.
const wait = { whileAnimating: 'wait' } as const;
const hooks =
  (refuse?: string): NonNullable<O['hooks']> =>
  (box) => ({
    prepare(data) {
      const value = data.text + '/' + data.hold;
      if (value === refuse) throw new UnsupportedError('no ' + value);
      return value;
    },
    render(data, made) {
      box.firstElementChild!.textContent =
        data.text + '/' + data.hold + ':' + String(made);
    },
  });
const play: Action = [10, (g) => g.playAction({})];
const patch = { data: { text: 'X' } };
const update: Action = [310, (g) => g.updateAction(patch)];
const skip = { skipAnimation: true };
const stop: Action = [350, (g) => g.stopAction(skip)];

describe.each([false, true])(
  'a skip drains waiting data (late timers %s)',
  (lateTimers) => {
    for (const refused of [false, true]) {
      test(
        'one patch, then a play, refused ' + refused,
        async () => {
          const { frames } = await liveEqualsExport(
            [
              play,
              update,
              stop,
              [410, (g) => g.updateAction(patch)],
              [510, (g) => g.playAction({})],
            ],
            1100,
            {
              ...wait,
              lateTimers,
              hooks: hooks(refused ? 'X/1000' : undefined),
            }
          );
          const at = new Map(frames);
          expect(at.get(360)).toContain('X/1000:undefined');
          expect(at.get(500)).toContain('X/1000:undefined');
          expect(at.get(520)).toContain(
            refused ? 'X/1000:undefined' : 'X/1000:X/1000'
          );
        },
        30_000
      );
      test(
        'a merged patch, refused ' + refused,
        async () => {
          const { live } = await liveEqualsExport(
            [
              play,
              update,
              [330, (g) => g.updateAction({ data: { hold: 7 } })],
              stop,
            ],
            460,
            { ...wait, lateTimers, hooks: hooks(refused ? 'X/7' : undefined) }
          );
          expect(live.label.textContent).toBe('X/7:undefined');
        },
        30_000
      );
    }

    test('a refused retry leaves the on-air render in place', async () => {
      const { frames } = await liveEqualsExport(
        [play, update, stop, [510, (g) => g.playAction({})]],
        1100,
        {
          ...wait,
          lateTimers,
          hooks: (box, graphic) => ({
            prepare(data) {
              if (data.text === 'X') throw new UnsupportedError('no X');
              return data.text;
            },
            render(data, made) {
              // A second render before the play would see onAir false.
              box.firstElementChild!.textContent =
                data.text + ':' + String(made) + ':' + graphic.onAir;
            },
          }),
        }
      );
      expect(new Map(frames).get(520)).toContain('X:undefined:true');
    }, 30_000);

    test('a stop ahead of the update, then the same skip', async () => {
      const { live } = await liveEqualsExport(
        [play, [210, (g) => g.stopAction({})], update, stop],
        460,
        { ...wait, lateTimers, hooks: hooks() }
      );
      expect(live.label.textContent).toBe('X/1000:undefined');
    }, 30_000);

    test('a skipping custom action retries after the drain', async () => {
      const { live } = await liveEqualsExport(
        [
          play,
          update,
          [350, (g) => g.customAction({ id: 'flash', payload: null, ...skip })],
        ],
        460,
        { ...wait, lateTimers, hooks: hooks() }
      );
      expect(live.label.textContent).toBe('X/1000:X/1000');
    }, 30_000);

    test('a skipping update builds on a patch whose prepare would refuse', async () => {
      const { live } = await liveEqualsExport(
        [
          play,
          update,
          [350, (g) => g.updateAction({ data: { hold: 7 }, ...skip })],
        ],
        460,
        {
          ...wait,
          lateTimers,
          hooks: (box, liveGraphic) => ({
            ...hooks()(box, liveGraphic),
            prepare(data) {
              if (data.text === 'X' && data.hold === 1000)
                throw new UnsupportedError('no X');
              if (data.text === 'Hello' && data.hold === 7)
                throw new Error('unused fallback');
              return data.text + '/' + data.hold;
            },
          }),
        }
      );
      expect(live.label.textContent).toBe('X/7:X/7');
    }, 30_000);

    test('a skip at the natural turn cuts an update that already prepared', async () => {
      const { live } = await liveEqualsExport(
        [play, update, [510, (g) => g.stopAction(skip)]],
        600,
        { ...wait, lateTimers, hooks: hooks() }
      );
      expect(live.label.textContent).toBe('X/1000:X/1000');
    }, 30_000);
  }
);

test.each([false, true])(
  'only the drained occurrence loses its refusal (whole %s)',
  async (whole) => {
    const g = makeGraphic({
      ...wait,
      renderType: 'non-realtime',
      characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
      hooks: hooks('X/1000'),
    });
    hosts.push(g.host);
    await g.loaded;
    const schedule = [
      at(10, 'playAction'),
      at(310, 'updateAction', patch),
      at(350, 'stopAction', skip),
      at(375, 'updateAction', patch),
      at(410, 'updateAction', { data: { text: 'Y' } }),
      at(450, 'updateAction', patch),
      at(650, 'stopAction', skip),
    ];
    expect(
      (await g.graphic.setActionsSchedule({ schedule }))?.v_problems
    ).toEqual([
      'At 450 ms: no X/1000; left out unless merged with a later update',
    ]);
    for (const timestamp of [450, 349, 350, 449, 650, 350]) {
      expect(await g.graphic.goToTime({ timestamp })).toEqual(
        timestamp < 450
          ? { statusCode: 200 }
          : { statusCode: 400, statusMessage: 'no X/1000' }
      );
      expect(g.label.textContent).toBe(
        timestamp < 350
          ? 'Hello/1000:Hello/1000'
          : timestamp < 410
            ? 'X/1000:undefined'
            : 'Y/1000:Y/1000'
      );
    }
  }
);

test.each([false, true])(
  'a refused unprepared render off air leaves the prepared value usable (late timers %s)',
  async (lateTimers) => {
    const { live } = await liveEqualsExport(
      [
        play,
        [210, (g) => g.stopAction({})],
        update,
        stop,
        [410, (g) => g.updateAction(patch)],
      ],
      460,
      {
        ...wait,
        lateTimers,
        statuses: [200, 200, 400, 200, 200],
        hooks: (box) => ({
          prepare(data) {
            return data.text;
          },
          render(data, made) {
            if (data.text === 'X' && made === undefined)
              throw new UnsupportedError('need X');
            box.firstElementChild!.textContent = data.text;
          },
        }),
      }
    );
    expect(live.label.textContent).toBe('X');
  },
  30_000
);

test('a refusal right after a skip needs no planning at set time', async () => {
  const take = vi.fn(() => undefined);
  const g = makeGraphic({
    ...wait,
    renderType: 'non-realtime',
    hooks: (box, graphic) => ({ ...hooks('X/1000')(box, graphic), take }),
  });
  hosts.push(g.host);
  await g.loaded;
  const schedule = [
    at(10, 'playAction'),
    at(210, 'stopAction', skip),
    at(310, 'updateAction', patch),
    at(350, 'stopAction', skip),
  ];
  expect(
    (await g.graphic.setActionsSchedule({ schedule }))?.v_problems
  ).toEqual([
    'At 310 ms: no X/1000; left out unless merged with a later update',
  ]);
  expect(take).not.toHaveBeenCalled();
  await g.graphic.goToTime({ timestamp: 400 });
  expect(take).toHaveBeenCalled();
});

test('rendering drained data leaves its prepared render unchecked', async () => {
  // Ask the schedule for a check directly. A second update would run
  // render in the walk itself, even if the check had been marked done.
  const planning = vi.spyOn(Schedule.prototype, 'planning', 'get');
  try {
    const g = makeGraphic({
      ...wait,
      renderType: 'non-realtime',
      hooks: (box) => ({
        prepare: (data) => data.text,
        render(data, made) {
          if (made === 'X') throw new UnsupportedError('no prepared X');
          box.firstElementChild!.textContent = data.text + ':' + String(made);
        },
      }),
    });
    hosts.push(g.host);
    await g.loaded;
    await g.graphic.setActionsSchedule({
      schedule: [
        at(10, 'playAction'),
        at(310, 'updateAction', patch),
        at(350, 'stopAction', skip),
      ],
    });
    expect(await g.graphic.goToTime({ timestamp: 400 })).toEqual({
      statusCode: 200,
    });
    expect(g.label.textContent).toBe('X:undefined');
    const data = g.graphic.data;
    const walk = planning.mock.results[0]!.value;
    expect(await walk.check([{ data, onAir: false, step: undefined }])).toEqual(
      [{ key: JSON.stringify(data), by: 'render' }]
    );
  } finally {
    planning.mockRestore();
  }
});
