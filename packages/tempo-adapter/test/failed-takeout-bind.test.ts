// taktful#148 item 363. A takeout() that returned, and whose animation then
// can't start because of an ordinary error (thrown by a function value or a
// getter, or because the hook returned a promise or no animation), is a cut
// in export, as it is live: off air at once, with no recover(). Export logs
// the error as it logs a tempo bind error there (unbound-takeout-log.test.ts,
// item 356): once for each such takeout in a schedule, when a seek first
// reaches its cut. An UnsupportedError refuses the action instead
// (refused-takeout-bind.test.ts, item 361).
import { UnsupportedError } from '@taktful/core';
import {
  createProgram,
  drawEachWrite,
  drawTarget,
  fromTo,
  timeline,
  to,
} from '@taktful/tempo';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  at,
  exportOf,
  liveEqualsExport,
  liveOf,
  type Action,
  type O,
  type Step,
} from './support/probes.ts';

vi.setConfig({ testTimeout: 60_000 });

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

type Hooks = NonNullable<O['hooks']>;
type Box = Parameters<Hooks>[0];

/** Frozen: export may not write on the author's error. */
const broken = Object.freeze(new TypeError('no row'));
const fail = (): never => {
  throw broken;
};
const failing = (box: Box) =>
  to(box, { opacity: fail, duration: 400, ease: 'linear' });

/** What takeout() returns, and the message live answers the action with. */
const failures: [string, (box: Box) => unknown, RegExp][] = [
  ['a function value that throws', failing, /^no row$/],
  [
    'a getter that throws',
    () =>
      to(
        {
          get x(): number {
            return fail();
          },
        },
        { x: 1, duration: 400 }
      ),
    /^no row$/,
  ],
  [
    'a second tween that throws',
    (box) =>
      timeline()
        .to(box, { x: 50, duration: 200 })
        .to(box, { opacity: fail, duration: 200 }),
    /^no row$/,
  ],
  [
    'an object that is no animation',
    () => ({ opacity: 0 }),
    /expected an animation/,
  ],
  // The planner's own word for a cut, so that a string is no sign of one.
  ["the string 'cut'", () => 'cut', /expected an animation/],
  ['a promise', async (box: Box) => failing(box), /returned a Promise/],
];

const schedule = (steps: Step[]) => steps.map(([t, type, p]) => at(t, type, p));

const exported = async (options: O, steps: Step[]) => {
  logged.mockClear();
  const { nrt } = await exportOf(options, schedule(steps), undefined);
  return {
    styles: nrt.styles,
    set: (next: Step[]) =>
      nrt.graphic.setActionsSchedule({ schedule: schedule(next) }),
    seek: (t: number) => nrt.graphic.goToTime({ timestamp: t }),
  };
};

/** The takeouts export logged: each one's time and error. */
const reports = () =>
  logged.mock.calls
    .filter((call: unknown[]) => call.length === 2)
    .map(([message, error]: unknown[]) => {
      const found =
        /^tempo: the takeout\(\) animation of "tempo-test" could not start at (-?\d+) ms;/.exec(
          String(message)
        );
      return [Number(found?.[1]), error];
    });
/** Everything else logged: the errors seeks answer with 500. */
const seekErrors = () =>
  logged.mock.calls
    .filter((call: unknown[]) => call.length !== 2)
    .map(([error]: unknown[]) => error);

/** Each action that takes out; its time comes from the test. */
const actions: [string, O, Step][] = [
  ['a stop', {}, [0, 'stopAction']],
  ['a skipped stop', {}, [0, 'stopAction', { skipAnimation: true }]],
  ['a retake', {}, [0, 'updateAction', { data: { mode: 'b', text: 'New' } }]],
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
    // The loop shows that the next play is on air.
    const base: O = { characteristics, whileAnimating, loop: true };
    const triggers = [
      ...actions.flatMap(
        ([name, more, [, type, params]]) =>
          [
            [`${name} after the take`, more, type, params, 1000, 1000],
            [
              `${name} during the take`,
              more,
              type,
              params,
              300,
              // A waiting action runs once the take has ended; a skip
              // doesn't wait.
              whileAnimating === 'wait' && name !== 'a skipped stop'
                ? 510
                : 300,
            ],
          ] as const
      ),
      // No action asked for it: no answer says that it failed, live either.
      [
        'an automatic takeout',
        { stepCount: 0, data: { hold: 500 } },
        undefined,
        undefined,
        0,
        1010,
      ],
    ] as const;

    describe.each(triggers)('%s', (_name, more, type, params, called, cut) => {
      const steps: Step[] = [
        [10, 'playAction'],
        ...(type ? [[called, type, params] as Step] : []),
        [1700, 'playAction'],
      ];
      const statuses = type ? [200, 500, 200] : [200, 200];

      test.each(failures)('%s', async (_what, takeout, message) => {
        let recovered = 0;
        const options: O = {
          ...base,
          ...more,
          hooks: (box) => ({
            takeout: () => takeout(box) as never,
            recover: () => void recovered++,
          }),
        };
        const live = await liveOf(options, steps, 2300);
        expect(live.statuses).toEqual(statuses);
        if (type) expect(live.messages[1]).toMatch(message);
        expect(logged).toHaveBeenCalledTimes(1);
        expect(recovered).toBe(0);

        const x = await exported(options, steps);
        const seek = async (t: number) => {
          expect(await x.seek(t), `${t}`).toEqual({ statusCode: 200 });
          const frame = live.want(t);
          if (frame !== undefined) expect(x.styles(), `${t}`).toBe(frame);
        };
        for (const t of [0, 280, cut - 1]) await seek(t);
        // Planning has met the cut by now.
        expect(logged).not.toHaveBeenCalled();
        await seek(cut);
        const [report] = reports();
        expect(report![0]).toBe(cut);
        expect((report![1] as Error).message).toMatch(message);
        if (String(message) === '/^no row$/') expect(report![1]).toBe(broken);
        for (const t of [cut + 20, 1600, 1680, 2200, 1600, cut, 0, 1200])
          await seek(t);
        expect(logged).toHaveBeenCalledTimes(1);

        // The same entries set again are a new schedule.
        await seek(cut - 1);
        await x.set(steps);
        await seek(cut - 1);
        expect(logged).toHaveBeenCalledTimes(1);
        await seek(2200);
        expect(reports().map(([t]: unknown[]) => t)).toEqual([cut, cut]);

        // A fresh graphic, straight past the cut.
        const fresh = await exported(options, steps);
        expect(await fresh.seek(2200)).toEqual({ statusCode: 200 });
        // Then every frame, from the first.
        for (const [t, frame] of live.frames) {
          expect(await fresh.seek(t), `${t}`).toEqual({ statusCode: 200 });
          expect(fresh.styles(), `${t}`).toBe(frame);
        }
        expect(reports().map(([t]: unknown[]) => t)).toEqual([cut]);
        expect(logged).toHaveBeenCalledTimes(1);
        expect(recovered).toBe(0);
      });
    });

    // Every frame, in every order, and the test mode; a retake and then a
    // stop that fail.
    test.each([
      ['a function value', failing],
      ['a promise', async (box: Box) => failing(box)],
    ])('%s: every frame as live', async (_what, takeout) => {
      const play: Action[1] = (g) => g.playAction({});
      await liveEqualsExport(
        [
          [10, play],
          [600, (g) => g.updateAction({ data: { mode: 'b', text: 'New' } })],
          [900, play],
          [1100, (g) => g.stopAction({})],
          [1300, play],
        ],
        2000,
        {
          ...base,
          statuses: [200, 500, 200, 500, 200],
          hooks: (box) => ({ takeout: () => takeout(box) as never }),
        }
      );
    });

    test('two at one time, with one error: each logged', async () => {
      const steps: Step[] = [
        [10, 'playAction'],
        [1000, 'stopAction'],
        [1000, 'playAction', { skipAnimation: true }],
        [1000, 'stopAction'],
        [1500, 'playAction'],
        [2200, 'stopAction'],
      ];
      const options: O = {
        ...base,
        hooks: (box) => ({ takeout: () => failing(box) }),
      };
      const live = await liveOf(options, steps, 2600);
      expect(live.statuses).toEqual([200, 500, 200, 500, 200, 500]);
      const x = await exported(options, steps);
      for (const t of [999, 1000, 1000, 2199, 2200, 1000, 2500])
        expect(await x.seek(t)).toEqual({ statusCode: 200 });
      expect(logged.mock.calls).toHaveLength(3);
      expect(reports()).toEqual([
        [1000, broken],
        [1000, broken],
        [2200, broken],
      ]);
    });

    // The old data's render, unprepared at the cut, refuses or throws: the
    // seeks answer that, and the takeout's error is logged beside it.
    test.each([
      ['refuses', 422, { why: 'test' }],
      ['throws', 500, undefined],
    ])('the old data %s', async (_what, status, result) => {
      const steps: Step[] = [
        [10, 'playAction'],
        [1000, 'stopAction'],
        [1700, 'playAction'],
      ];
      const options: O = {
        ...base,
        hooks: (box) => ({
          takeout: () => failing(box),
          prepare: (data) => data.text,
          render(_data, prepared) {
            if (prepared === undefined)
              throw status === 422
                ? new UnsupportedError('not prepared', 422, result)
                : new Error('not prepared');
          },
        }),
      };
      const live = await liveOf(options, steps, 2300);
      expect(live.statuses[1]).toBe(status);
      const x = await exported(options, steps);
      const seeks = [999, 1000, 2200, 999, 1000];
      for (const t of seeks)
        expect(await x.seek(t)).toEqual(
          t < 1000
            ? { statusCode: 200 }
            : {
                statusCode: status,
                statusMessage: 'not prepared',
                ...(result && { result }),
              }
        );
      expect(reports()).toEqual([[1000, broken]]);
      expect(seekErrors()).toHaveLength(status === 500 ? 3 : 0);
    });
  });

  // ------------------------------------------------- what is no such cut

  const stop: Step[] = [
    [10, 'playAction'],
    [1000, 'stopAction'],
    [1700, 'playAction'],
  ];
  const ok = { statusCode: 200 };
  const answer = (statusMessage: string) => ({
    statusCode: 500,
    statusMessage,
  });

  // Live calls recover() for these, which export can't.
  test.each([
    ['takeout() itself throws', () => fail(), 'no row'],
    [
      'a function value throws a string',
      (box: Box) =>
        to(box, {
          opacity: () => {
            throw 'a string';
          },
          duration: 400,
        }),
      'a string',
    ],
  ])('%s: seeks fail', async (_what, takeout, message) => {
    let recovered = 0;
    const options: O = {
      characteristics,
      hooks: (box) => ({
        takeout: () => takeout(box),
        recover: () => void recovered++,
      }),
    };
    const live = await liveOf(options, stop, 2300);
    expect(live.statuses).toEqual([200, 500, 200]);
    expect(recovered).toBe(1);
    const x = await exported(options, stop);
    for (const t of [999, 1000, 2200, 999, 1000])
      expect(await x.seek(t), `${t}`).toEqual(t < 1000 ? ok : answer(message));
    expect(reports()).toEqual([]);
    expect(seekErrors()).toHaveLength(3);
  });

  test.each([
    ['a function value', failing],
    ['an object that is no animation', () => ({})],
    ["the string 'cut'", () => 'cut'],
    ['a promise', async (box: Box) => failing(box)],
  ])('%s in a take: seeks fail', async (_what, take) => {
    const x = await exported(
      { characteristics, hooks: (box) => ({ take: () => take(box) as never }) },
      stop
    );
    for (const t of [9, 10, 2200, 9])
      expect((await x.seek(t)).statusCode, `${t}`).toBe(t < 10 ? 200 : 500);
    expect(reports()).toEqual([]);
  });

  // The first half of an update in place is no takeout: live fails the update.
  test("a function value in an in-place update's out(): seeks fail", async () => {
    const steps: Step[] = [
      [10, 'playAction'],
      [1000, 'updateAction', { data: { text: 'New' } }],
    ];
    const options: O = {
      characteristics,
      hooks: (box) => ({ update: () => ({ out: () => failing(box) }) }),
    };
    expect((await liveOf(options, steps, 2300)).statuses).toEqual([200, 500]);
    const x = await exported(options, steps);
    for (const t of [999, 1000, 1500, 999])
      expect(await x.seek(t), `${t}`).toEqual(t < 1000 ? ok : answer('no row'));
    expect(reports()).toEqual([]);
  });

  test.each([undefined, null])(
    'takeout() returns %s: a cut that did not fail',
    async (nothing) => {
      const options: O = {
        characteristics,
        hooks: () => ({ takeout: () => nothing as never }),
      };
      const live = await liveOf(options, stop, 2300);
      expect(live.statuses).toEqual([200, 200, 200]);
      const x = await exported(options, stop);
      for (const t of [980, 1020, 2200, 1020]) {
        expect(await x.seek(t)).toEqual(ok);
        expect(x.styles()).toBe(live.want(t));
      }
      expect(logged).not.toHaveBeenCalled();
    }
  );

  // An UnsupportedError refuses the stop, and stays on air (item 361).
  test('a function value that refuses: no cut', async () => {
    const x = await exported(
      {
        characteristics,
        hooks: (box) => ({
          takeout: () =>
            to(box, {
              opacity: () => {
                throw new UnsupportedError('not yet', 409);
              },
            }),
        }),
      },
      stop.slice(0, 2)
    );
    for (const t of [999, 1000, 2200, 999]) {
      expect(await x.seek(t)).toEqual(
        t < 1000 ? ok : { statusCode: 409, statusMessage: 'not yet' }
      );
      expect(x.styles()).toContain('opacity: 1');
    }
    expect(logged).not.toHaveBeenCalled();
  });

  // What fails to draw as the takeout is placed is the loop's own target:
  // the takeout started, and plays (item 367, draw-errors.test.ts).
  test.each([
    ['fails once: the takeout plays', 1],
    ['fails at every draw from there: seeks fail', Infinity],
  ])('a target that fails to draw %s', async (_, times) => {
    const cause = new Error('paint');
    let failures = 0;
    const target = {
      x: 0,
      [drawEachWrite]: true as const,
      [drawTarget]() {
        if (failures-- > 0) throw cause;
      },
    };
    const x = await exported(
      {
        characteristics,
        hooks: (box) => ({
          whileOnAir: () =>
            fromTo(
              target,
              { x: 0 },
              { x: 1, duration: 500, iterations: Infinity }
            ),
          takeout() {
            failures = times;
            return to(box, { opacity: 0, duration: 400, ease: 'linear' });
          },
        }),
      },
      stop
    );
    const answer = await x.seek(1200);
    if (times === 1) {
      expect(answer).toEqual(ok);
      expect(x.styles()).toContain('opacity: 0.5');
      expect(seekErrors()).toEqual([]);
    } else {
      expect(answer.statusCode).toBe(500);
      expect(answer.statusMessage).toContain('paint');
      expect(seekErrors()).toMatchObject([{ code: 'draw', cause }]);
    }
    // Logged once unless the seek answers with it, and not as a cut (NaN: the
    // line isn't a takeout's).
    expect(reports()).toEqual(
      times === 1 ? [[NaN, expect.objectContaining({ cause })]] : []
    );
  });

  // The check for a promise reads the prototype, which can refuse too.
  test('a returned value whose prototype refuses: no cut', async () => {
    const options: O = {
      characteristics,
      hooks: () => ({
        takeout: () =>
          new Proxy(
            {},
            {
              getPrototypeOf() {
                throw new UnsupportedError('not yet', 409);
              },
            }
          ) as never,
      }),
    };
    expect((await liveOf(options, stop, 2300)).statuses[1]).toBe(409);
    const x = await exported(options, stop.slice(0, 2));
    for (const t of [999, 1000, 2200, 999]) {
      expect(await x.seek(t)).toEqual(
        t < 1000 ? ok : { statusCode: 409, statusMessage: 'not yet' }
      );
      expect(x.styles()).toContain('opacity: 1');
    }
    expect(logged).not.toHaveBeenCalled();
  });

  // A function value that reads the plan can make the planner ask hold().
  // What the walk itself throws about that hook is no failed takeout.
  test.each<[string, (box: Box, own: Record<string, unknown>) => void, string]>(
    [
      [
        'adds a reset() hook',
        (_box, own) => void (own.reset = () => {}),
        'added a rest() or reset() hook',
      ],
      [
        'writes the stage',
        (box) => box.setAttribute('data-hold', 'yes'),
        'changed the stage',
      ],
    ]
  )('hold(), asked in the bind, %s: seeks fail', async (_what, act, says) => {
    let binding = false;
    const options: O = {
      characteristics: { ...characteristics, v_tempoCheckpoints: 'check' },
      stepCount: 0,
      data: { hold: 5000 },
      hooks: (box, graphic, own) => ({
        hold(data) {
          if (binding) act(box, own as Record<string, unknown>);
          return data.hold;
        },
        takeout: () =>
          to(box, {
            opacity() {
              binding = true;
              try {
                graphic.planned({ take: 500, takeout: 400 });
              } finally {
                binding = false;
              }
              return 0;
            },
            duration: 400,
          }),
      }),
    };
    // A graphic for each: the hook stays added after the first.
    for (const t of [1000, 2200]) {
      const x = await exported(options, stop);
      expect(await x.seek(t), `${t}`).toEqual(
        answer(expect.stringContaining(says) as never)
      );
      expect(reports()).toEqual([]);
    }
  });

  // Live goes off air here. Export fails, as it does for a wrong time of the
  // walk's own, which it can't tell from this one.
  test("a time error of the author's own program: seeks fail", async () => {
    const options: O = {
      characteristics,
      hooks: (box) => ({
        takeout: () =>
          to(box, {
            opacity() {
              createProgram().write(NaN);
              return 0;
            },
            duration: 400,
          }),
      }),
    };
    const live = await liveOf(options, stop, 2300);
    expect(live.statuses).toEqual([200, 500, 200]);
    const x = await exported(options, stop);
    for (const t of [999, 1000, 2200, 999, 1000])
      expect(await x.seek(t), `${t}`).toEqual(
        t < 1000 ? ok : answer(live.messages[1]!)
      );
    expect(reports()).toEqual([]);
    expect(seekErrors()).toMatchObject([
      { code: 'time' },
      { code: 'time' },
      { code: 'time' },
    ]);
  });

  // The walk plays on past the draw errors of its own program (item 367), so
  // one a function value throws is of another program. It fails the action,
  // and the seeks from there, as it is.
  describe("a draw error of the author's own program", () => {
    const inner = new Error('inner draw error');
    const drawing = (box: Box) =>
      to(box, {
        opacity() {
          createProgram({
            draw() {
              throw inner;
            },
          }).place(to({ x: 0 }, { x: 10, duration: 100 }), { at: 0 });
          return 0;
        },
        duration: 400,
      });

    test('seeks fail', async () => {
      const options: O = {
        characteristics,
        hooks: (box) => ({ takeout: () => drawing(box) }),
      };
      const live = await liveOf(options, stop, 2300);
      expect(live.statuses).toEqual([200, 500, 200]);
      expect(live.messages[1]).toContain('inner draw error');
      const x = await exported(options, stop);
      for (const t of [999, 1000, 2200, 999, 1000])
        expect(await x.seek(t), `${t}`).toEqual(
          t < 1000 ? ok : answer(live.messages[1]!)
        );
      expect(reports()).toEqual([]);
      expect(seekErrors()).toMatchObject([
        { code: 'draw', cause: inner },
        { code: 'draw', cause: inner },
        { code: 'draw', cause: inner },
      ]);
    });

    const others: [string, O, Step][] = [
      [
        'a custom action',
        {
          hooks: (box) => ({
            actions: { flash: () => drawing(box), nothing: () => undefined },
          }),
        },
        [0, 'customAction', { id: 'flash' }],
      ],
      [
        "an in-place update's out",
        { hooks: (box) => ({ update: () => ({ out: () => drawing(box) }) }) },
        [0, 'updateAction', { data: { text: 'New' } }],
      ],
    ];
    describe.each(['supersede', 'wait'] as const)('%s', (whileAnimating) => {
      test.each([...actions, ...others])(
        '%s: seeks fail',
        async (_what, more, [, type, params]) => {
          const x = await exported(
            {
              characteristics,
              whileAnimating,
              hooks: (box) => ({ takeout: () => drawing(box) }),
              ...more,
            },
            [
              [10, 'playAction'],
              [1000, type, params],
            ]
          );
          for (const t of [999, 1000, 1100, 999, 1500])
            expect(await x.seek(t), `${t}`).toEqual(
              t < 1000
                ? ok
                : answer(expect.stringContaining('inner draw error') as never)
            );
          expect(reports()).toEqual([]);
        }
      );
    });
  });

  // The plan has the takeout placed, and only a plan can cut: an error met
  // only as the frame is built may not answer 200 with nothing logged.
  test.each([
    [
      'a function value that throws',
      (box: Box, first: () => boolean) =>
        to(box, { opacity: () => (first() ? 0 : fail()), duration: 400 }),
      'no row',
    ],
    [
      'a promise',
      (box: Box, first: () => boolean) => {
        const out = to(box, { opacity: 0, duration: 400 });
        return first() ? out : Promise.resolve(out);
      },
      expect.stringContaining('returned a Promise'),
    ],
    [
      "the string 'cut'",
      (box: Box, first: () => boolean) =>
        first() ? to(box, { opacity: 0, duration: 400 }) : 'cut',
      expect.stringContaining('expected an animation'),
    ],
  ])('%s only after planning: the seek fails', async (_what, takeout, says) => {
    let calls = 0;
    const x = await exported(
      {
        characteristics,
        hooks: (box) => ({
          takeout: () => takeout(box, () => ++calls === 1) as never,
        }),
      },
      stop
    );
    expect(await x.seek(1100)).toEqual({
      statusCode: 500,
      statusMessage: says,
    });
    expect(calls).toBe(2);
    expect(reports()).toEqual([]);
  });

  // A function value may read the plan as it binds, also while planning.
  test('a function value that reads the plan: no cut', async () => {
    const x = await exported(
      {
        characteristics,
        hooks: (box, graphic) => ({
          takeout: () =>
            to(box, {
              opacity: () =>
                graphic
                  .planned({ take: 500, takeout: 400 })
                  .dataChanges.some((change) => change.next.text === 'Z')
                  ? 0.2
                  : 0,
              duration: 400,
              ease: 'linear',
            }),
        }),
      },
      [...stop.slice(0, 2), [1700, 'updateAction', { data: { text: 'Z' } }]]
    );
    for (const t of [1200, 999, 1200, 1800, 1200]) {
      expect(await x.seek(t)).toEqual(ok);
      if (t === 1200) expect(x.styles()).toContain('opacity: 0.6');
    }
    expect(logged).not.toHaveBeenCalled();
  });
});
