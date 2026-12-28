import { fromTo, to } from '@taktful/tempo';
import { UnsupportedError } from '@taktful/core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type TempoProbe } from '../src/tempo.ts';
import { at, exportOf, liveOf, type O, type Step } from './support/probes.ts';

// A takeout whose animation can't start is a cut in export, whose seeks
// answer 200 (or the refusal of the old data's render), so export logs its
// error. Live logs the same error: each test clears the spy after its live
// run, so live's log can't stand in for export's.

vi.setConfig({ testTimeout: 60_000 });

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** An animation of an element out of the document, which doesn't bind. */
const nowhere = () =>
  to(document.createElement('i'), { opacity: 0, duration: 300 });
const schedule = (steps: Step[]) => steps.map(([t, type, p]) => at(t, type, p));

const exported = async (options: O, steps: Step[]) => {
  logged.mockClear();
  const { nrt } = await exportOf(options, schedule(steps), undefined);
  return {
    styles: nrt.styles,
    set: (next: Step[]) =>
      nrt.graphic.setActionsSchedule({ schedule: schedule(next) }),
    seek: (t: number) => nrt.graphic.goToTime({ timestamp: t }),
    status: async (t: number) =>
      (await nrt.graphic.goToTime({ timestamp: t })).statusCode,
  };
};

/** The takeouts export logged: each one's time, with its bind error. */
const reports = () =>
  logged.mock.calls
    .filter((call: unknown[]) => call.length === 2)
    .map(([message, error]: unknown[]) => {
      expect(error).toMatchObject({ code: 'bind' });
      const found =
        /^tempo: the takeout\(\) animation of "tempo-test" could not start at (-?\d+) ms;/.exec(
          String(message)
        );
      return Number(found?.[1]);
    });
/** Everything else logged: the errors seeks answer with 500. */
const failures = () =>
  logged.mock.calls
    .filter((call: unknown[]) => call.length !== 2)
    .map(([error]: unknown[]) => (error as Error).message);

/** Each action that takes out; its time comes from the test. */
const actions: [string, O, Step][] = [
  ['a stop', {}, [0, 'stopAction']],
  ['a retake', {}, [0, 'updateAction', { data: { mode: 'b' } }]],
  [
    'a stepCount 0 replay',
    { stepCount: 0, data: { hold: 5000 } },
    [0, 'playAction'],
  ],
];

describe.each([
  ['default', {}],
  ['whole', { v_tempoPlanning: 'whole' }],
])('%s planning', (_planning, characteristics) => {
  describe.each(['supersede', 'wait'] as const)('%s', (whileAnimating) => {
    const base: O = {
      characteristics,
      whileAnimating,
      hooks: () => ({ takeout: nowhere }),
    };
    const during = whileAnimating === 'wait' ? 510 : 300;

    describe.each(actions)('%s', (_action, more, [, type, params]) => {
      const steps = (called: number): Step[] => [
        [10, 'playAction'],
        [called, type, params],
        [1700, 'playAction'],
      ];

      test.each([
        ['after the take', 1000, 1000],
        ['during the take', 300, during],
      ])('%s: once, from its cut', async (_when, called, cut) => {
        const options = { ...base, ...more };
        const live = await liveOf(options, steps(called), 2300);
        expect(live.statuses).toEqual([200, 500, 200]);
        expect(failures()).toEqual([live.messages[1]]);

        const x = await exported(options, steps(called));
        const seek = async (t: number) => {
          expect(await x.seek(t)).toEqual({ statusCode: 200 });
          const frame = live.want(t);
          if (frame !== undefined) expect(x.styles(), `${t}`).toBe(frame);
        };
        // Before the cut nothing, though planning has met it by then.
        for (const t of [0, 280, cut - 1]) await seek(t);
        expect(logged).not.toHaveBeenCalled();
        await seek(cut);
        expect(reports()).toEqual([cut]);
        expect(logged.mock.calls[0]![1]).toMatchObject({
          message: live.messages[1],
        });
        // Again, forward and backward.
        for (const t of [cut, cut + 20, 1600, 2200, 1680, cut, 0, 1200])
          await seek(t);
        expect(logged).toHaveBeenCalledTimes(1);

        // The same entries set again are a new schedule. set() draws the last
        // frame sought again: here one before the cut, then one after it.
        await seek(cut - 1);
        await x.set(steps(called));
        await seek(cut - 1);
        expect(logged).toHaveBeenCalledTimes(1);
        await seek(2200);
        expect(reports()).toEqual([cut, cut]);
        await x.set(steps(called));
        expect(reports()).toEqual([cut, cut, cut]);
        await seek(2200);
        expect(logged).toHaveBeenCalledTimes(3);

        // A fresh graphic, straight past the cut.
        const fresh = await exported(options, steps(called));
        expect(logged).not.toHaveBeenCalled();
        expect(await fresh.status(2200)).toBe(200);
        expect(await fresh.status(cut)).toBe(200);
        expect(reports()).toEqual([cut]);
        expect(logged).toHaveBeenCalledTimes(1);
      });

      // The old data's render, unprepared at the cut, refuses or throws: the
      // seeks answer that, and the takeout's error is logged beside it.
      describe.each([
        ['refuses', () => new UnsupportedError('not prepared', 422), 422],
        ['throws', () => new Error('broken'), 500],
      ])('the old data %s', (_what, error, status) => {
        const options: O = {
          ...base,
          ...more,
          hooks: () => ({
            takeout: nowhere,
            prepare: (data) => data.text,
            render(_data, prepared) {
              if (prepared === undefined) throw error();
            },
          }),
        };

        test('live logs it too', async () => {
          const live = await liveOf(options, steps(1000), 2300);
          expect(live.statuses[1]).toBe(status);
          expect(
            logged.mock.calls.filter(
              ([e]: unknown[]) => (e as { code?: string }).code === 'bind'
            )
          ).toHaveLength(1);
        });

        test.each([
          ['from before the cut', [999, 1000, 1500, 2200, 1000]],
          ['at the cut', [1000, 999, 1500, 2200]],
          ['straight past the cut', [2200, 1000, 999, 2200]],
        ])('%s: once', async (_order, seeks) => {
          const x = await exported(options, steps(1000));
          let failed = 0;
          for (const t of seeks) {
            const answer = await x.seek(t);
            if (t < 1000) {
              expect(answer).toEqual({ statusCode: 200 });
              continue;
            }
            expect(answer).toEqual({
              statusCode: status,
              statusMessage: error().message,
            });
            if (status === 500) failed++;
            // Before the seek's own failure, as live logs them.
            expect(logged.mock.calls[0]).toHaveLength(2);
            expect(reports()).toEqual([1000]);
          }
          expect(failures()).toEqual(Array(failed).fill('broken'));
          // A new schedule: again. (set() draws the last frame sought, and
          // fails if that fails.)
          await x.seek(999);
          await x.set(steps(1000));
          await x.seek(1000);
          expect(reports()).toEqual([1000, 1000]);
        });
      });
    });

    // No action asked for this takeout: the log is its only sign, live too.
    test('an automatic takeout', async () => {
      const options: O = { ...base, stepCount: 0, data: { hold: 500 } };
      const steps: Step[] = [[10, 'playAction']];
      const live = await liveOf(options, steps, 2300);
      expect(live.statuses).toEqual([200]);
      expect(logged).toHaveBeenCalledTimes(1);

      const x = await exported(options, steps);
      expect(await x.status(1009)).toBe(200);
      expect(logged).not.toHaveBeenCalled();
      for (const t of [1010, 1020, 2000, 500, 1010])
        expect(await x.status(t)).toBe(200);
      expect(reports()).toEqual([1010]);
      expect(logged).toHaveBeenCalledTimes(1);
    });

    test('several: each once, two at one time too', async () => {
      const steps: Step[] = [
        [10, 'playAction'],
        [1000, 'stopAction'],
        [1000, 'playAction', { skipAnimation: true }],
        [1000, 'stopAction'],
        [1500, 'playAction'],
        [2200, 'stopAction'],
      ];
      const live = await liveOf(base, steps, 2600);
      expect(live.statuses).toEqual([200, 500, 200, 500, 200, 500]);
      expect(logged).toHaveBeenCalledTimes(3);

      const x = await exported(base, steps);
      for (const t of [999, 1000, 1000, 2199])
        expect(await x.status(t)).toBe(200);
      expect(reports()).toEqual([1000, 1000]);
      for (const t of [2200, 1000, 2500]) expect(await x.status(t)).toBe(200);
      expect(reports()).toEqual([1000, 1000, 2200]);

      const fresh = await exported(base, steps);
      expect(await fresh.status(2500)).toBe(200);
      expect(reports()).toEqual([1000, 1000, 2200]);
    });

    // render() refuses X off air: planning starts over, and meets the
    // takeouts again.
    test('rounds planned again: once', async () => {
      let takeouts = 0;
      const x = await exported(
        {
          ...base,
          hooks: () => ({
            takeout: () => (takeouts++, nowhere()),
            render(data) {
              if (data.text === 'X') throw new UnsupportedError('no X', 409);
            },
          }),
        },
        [
          [10, 'playAction'],
          [1000, 'stopAction'],
          [1300, 'updateAction', { data: { text: 'X' } }],
          [1700, 'playAction'],
          [2500, 'stopAction'],
        ]
      );
      expect(await x.status(1000)).toBe(200);
      for (const t of [1320, 2600, 1000, 2500]) await x.seek(t);
      expect(takeouts).toBeGreaterThan(2);
      expect(reports()).toEqual([1000, 2500]);
      expect(logged).toHaveBeenCalledTimes(2);
    });
  });

  // The first takeout() call fails, and later ones don't: only a round that
  // was planned again met a takeout that can't start.
  test('one met only in a round planned again: not logged', async () => {
    let calls = 0;
    let rounds = 0;
    const x = await exported(
      {
        characteristics: {
          ...characteristics,
          v_tempoProbe(made: TempoProbe) {
            if (made.planned) rounds = made.planned().rounds;
          },
        },
        hooks: () => ({
          takeout: () => (++calls === 1 ? nowhere() : undefined),
          render(data) {
            if (data.text === 'X') throw new UnsupportedError('no X', 409);
          },
        }),
      },
      [
        [10, 'playAction'],
        [1000, 'stopAction'],
        [1200, 'updateAction', { data: { text: 'X' } }],
      ]
    );
    expect(await x.status(1500)).toBe(409);
    expect(calls).toBeGreaterThan(1);
    expect(rounds).toBeGreaterThan(1);
    expect(logged).not.toHaveBeenCalled();
  });

  // A failure after the cut drops the plan at each seek past it.
  test.each([
    ['from the cut', [1000, 1800, 1000, 1800]],
    ['straight past both', [1800, 1000, 1800]],
  ])('a later action that throws, %s: once', async (_order, seeks) => {
    const x = await exported(
      {
        characteristics,
        hooks: (box) => ({
          takeout: nowhere,
          take(_step, data) {
            if (data.text === 'B') throw new Error('later');
            return fromTo(box, { opacity: 0 }, { opacity: 1, duration: 500 });
          },
        }),
      },
      [
        [10, 'playAction'],
        [1000, 'stopAction'],
        [1200, 'updateAction', { data: { text: 'B' } }],
        [1700, 'playAction'],
      ]
    );
    for (const t of seeks) expect(await x.status(t)).toBe(t < 1700 ? 200 : 500);
    expect(reports()).toEqual([1000]);
    expect(failures()).toEqual(['later', 'later']);
  });

  // An UnsupportedError thrown while the animation binds refuses the action,
  // live too (refused-takeout-bind.test.ts): no cut, so nothing to log. Only
  // the takeout after it, which can't start, is one.
  test('an UnsupportedError from the bind: not logged', async () => {
    const options: O = {
      characteristics,
      hooks: (box) => ({
        takeout: (data) =>
          data.text === 'B'
            ? nowhere()
            : to(box, {
                opacity: () => {
                  throw new UnsupportedError('not bound', 409);
                },
                duration: 300,
              }),
      }),
    };
    const steps: Step[] = [
      [10, 'playAction'],
      [1000, 'stopAction'],
      [1000, 'playAction', { skipAnimation: true }],
      [1000, 'stopAction'],
      [1200, 'updateAction', { data: { text: 'B' } }],
      [2000, 'stopAction'],
    ];
    const live = await liveOf(options, steps, 2300);
    expect(live.statuses).toEqual([200, 409, 409, 409, 200, 500]);
    expect(failures()).toEqual([live.messages[5]]);

    const x = await exported(options, steps);
    const seek = async (t: number) => {
      expect(await x.seek(t)).toEqual(
        t < 1000
          ? { statusCode: 200 }
          : { statusCode: 409, statusMessage: 'not bound' }
      );
      const frame = live.want(t);
      if (frame !== undefined) expect(x.styles(), `${t}`).toBe(frame);
    };
    for (const t of [999, 1000, 1000, 1500, 0, 1980]) await seek(t);
    expect(logged).not.toHaveBeenCalled();
    for (const t of [2000, 2200, 1000, 2200]) await seek(t);
    expect(reports()).toEqual([2000]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  // With a refused update that a skip may start early, set() plans to check
  // its updates. That is no seek: it logs nothing, even for a cut at the
  // earliest time there is, the one the check plans to.
  test("set()'s check of its updates: not logged", async () => {
    const first = Number.MIN_SAFE_INTEGER;
    let takeouts = 0;
    const x = await exported(
      {
        characteristics,
        whileAnimating: 'wait',
        hooks: () => ({
          takeout: () => (takeouts++, nowhere()),
          prepare(data) {
            if (data.text === 'X') throw new UnsupportedError('no X', 409);
            return data.text;
          },
        }),
      },
      [
        [first, 'playAction', { skipAnimation: true }],
        [first, 'stopAction'],
        [1000, 'playAction'],
        [1200, 'updateAction', { data: { text: 'X' } }],
        [
          1300,
          'customAction',
          { id: 'nothing', payload: null, skipAnimation: true },
        ],
      ]
    );
    expect(takeouts).toBeGreaterThan(0);
    expect(logged).not.toHaveBeenCalled();
    expect(await x.seek(first)).toEqual({ statusCode: 200 });
    expect(reports()).toEqual([first]);
  });

  // The error live logs, and not the refusal made of it.
  test.each<[string, NonNullable<O['hooks']>, number, string[]]>([
    ['a takeout that binds', () => ({}), 200, []],
    [
      'a takeout() that refuses',
      () => ({
        takeout() {
          throw new UnsupportedError('stay', 409);
        },
      }),
      409,
      [],
    ],
    [
      'a takeout() that throws',
      () => ({
        takeout() {
          throw new Error('hook');
        },
      }),
      500,
      ['hook'],
    ],
    ["a take that can't start", () => ({ take: nowhere }), 400, []],
  ])('%s: no takeout logged', async (_what, hooks, status, thrown) => {
    const x = await exported({ characteristics, hooks }, [
      [10, 'playAction'],
      [1000, 'stopAction'],
    ]);
    expect(await x.status(1500)).toBe(status);
    expect(logged.mock.calls.map(([e]: unknown[]) => e)).toEqual(
      thrown.map((message) => expect.objectContaining({ message }))
    );
  });
});
