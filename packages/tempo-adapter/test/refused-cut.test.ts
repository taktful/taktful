// taktful#148 item 347. An update refused on air cuts the graphic: its second
// half has rendered the new data, then the old data is rendered again without
// its preparation. That render can refuse too. Live then goes on over the page
// as it is, and tempo's export draws the same frames and gives the same answer.
import { fromTo, set, to } from '@taktful/tempo';
import { UnsupportedError } from '@taktful/core';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import {
  type Action,
  at,
  type Data,
  exportOf,
  liveEqualsExport,
  liveOf,
  type O,
  type Step,
} from './support/probes.ts';
import { hosts, makeGraphic } from './support/harness.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load.
vi.setConfig({ testTimeout: 60_000 });

/** What a render finds, for a rule that refuses it (its message). */
type Found = {
  text: string;
  /** What prepare() made; undefined in the recovery's render. */
  made: unknown;
  onAir: boolean;
  /** The label's inline opacity, which its out() leaves at 0. */
  faded: boolean;
  /** The box's: a take's end leaves it at 1, a rest() here sets it to 0. */
  moved: boolean;
  rested: boolean;
  /** A take has started and nothing has cleared it: any opacity. */
  taken: boolean;
};
type Rule = (found: Found) => string | undefined;

/** An animation of an element out of the document, which doesn't bind. */
const nowhere = () =>
  to(document.createElement('i'), { opacity: 0, duration: 300 });

/** Keeps the rule for refusals: by the data and what prepare() made. */
const unprepared: Rule = ({ made }) =>
  made === undefined ? 'not prepared' : undefined;
/** Breaks it: the old data's render refuses over the out()'s end. */
const overOut: Rule = ({ text, onAir, faded }) =>
  !onAir && text === 'Hello' && faded ? 'over the out()' : undefined;
/** Keeps it, but its message is by the page. */
const byPage: Rule = ({ made, faded }) =>
  made === undefined
    ? faded
      ? 'over the out()'
      : 'over the rest state'
    : undefined;

type Fixture = {
  rule: Rule;
  /** False: no prepare() hook. */
  prepare?: boolean;
  /** False: the update has no out(). */
  out?: boolean;
  /** What refuses X: its second half's hook by default. */
  refuse?: 'hook' | 'bind' | 'prepare' | 'out';
  /** More hooks. */
  more?: O['hooks'];
};

/**
 * in() refuses the text X, and take() the text X in mode b. render() writes
 * the data and what it was made from, and on air where it finds the box, only
 * once it has not refused.
 */
const hooks =
  ({
    rule,
    prepare = true,
    out = true,
    refuse = 'hook',
    more,
  }: Fixture): O['hooks'] =>
  (box, g) => {
    const label = () => box.querySelector('span')!;
    return {
      hold: (data: Data & { hold: number }) => data.hold,
      ...(prepare && {
        prepare(data: Data) {
          if (data.text === 'X' && refuse === 'prepare')
            throw new UnsupportedError('no prepare X', 409);
          return data.text;
        },
      }),
      render(data: Data, made: unknown) {
        const refused = rule({
          text: data.text,
          made,
          onAir: g.onAir,
          faded: label().style.opacity === '0',
          moved: box.style.opacity === '1',
          rested: box.style.opacity === '0',
          taken: box.style.opacity !== '',
        });
        if (refused) throw new UnsupportedError(refused, 422);
        label().textContent = `${data.text}:${String(made)}`;
        label().dataset.at = g.onAir
          ? `${g.currentStep} ${box.style.translate}`
          : 'off';
      },
      take(_step: number, data: Data) {
        if (data.text === 'X' && data.mode === 'b') {
          if (refuse === 'bind') return nowhere();
          throw new UnsupportedError('no take X', 409);
        }
        return fromTo(
          box,
          { opacity: 0 },
          { opacity: 1, duration: 500, ease: 'linear' }
        );
      },
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              out: out
                ? () => {
                    if (next.text === 'X' && refuse === 'out')
                      throw new UnsupportedError('no out X', 409);
                    return fromTo(
                      label(),
                      { opacity: 1 },
                      { opacity: 0, duration: 200, ease: 'linear' }
                    );
                  }
                : undefined,
              in() {
                if (next.text === 'X') {
                  if (refuse === 'bind') return nowhere();
                  throw new UnsupportedError('no in X', 409);
                }
                return fromTo(
                  label(),
                  { opacity: 0 },
                  { opacity: 1, duration: 300, ease: 'linear' }
                );
              },
            }
          : undefined,
      ...more?.(box, g),
    } as never;
  };

const play = (t: number): Action => [t, (g) => g.playAction({})];
const stop = (t: number): Action => [t, (g) => g.stopAction({})];
const flash = (t: number): Action => [
  t,
  (g) => g.customAction({ id: 'flash', payload: null }),
];
const update = (t: number, data: Partial<Data>, skip = false): Action => [
  t,
  (g) =>
    g.updateAction({
      data: data as never,
      ...(skip && { skipAnimation: true }),
    }),
];

/**
 * Live, then export's seeks to `times`, forward, backward and each on a fresh
 * graphic: the frames where live drew one, then the answers, which are 200
 * before `refusedAt` and `answer` from it on. Compared apart, so that neither
 * hides the other. A seek that fails draws nothing to compare: frames are
 * compared before `framesBefore` only.
 */
async function framesThenAnswers(
  options: O,
  steps: Step[],
  end: number,
  times: number[],
  want: {
    statuses: number[];
    refusedAt?: number;
    answer?: { statusCode: number; statusMessage: string };
    framesBefore?: number;
  }
) {
  const live = await liveOf(options, steps, end);
  const schedule = steps.map(([t, type, params]) => at(t, type, params));
  const drawn: [string, string][] = [];
  const answered: [string, unknown][] = [];
  const seek = async (order: string, list: number[]) => {
    const { nrt } = await exportOf(options, schedule, undefined);
    for (const t of list) {
      const answer = await nrt.graphic.goToTime({ timestamp: t });
      answered.push([`${order} ${t}`, answer]);
      drawn.push([`${order} ${t}`, nrt.styles()]);
    }
  };
  const sorted = [...times].sort((a, b) => a - b);
  await seek('forward', sorted);
  await seek('backward', [...sorted].reverse());
  for (const t of sorted) await seek('fresh', [t]);

  const timeOf = (name: string) => Number(name.split(' ')[1]);
  const compared = drawn.filter(
    ([name]) =>
      timeOf(name) < (want.framesBefore ?? Infinity) && live.want(timeOf(name))
  );
  expect(compared.length).toBeGreaterThan(0);
  expect(compared).toEqual(
    compared.map(([name]) => [name, live.want(timeOf(name))])
  );
  expect(live.statuses).toEqual(want.statuses);
  expect(answered).toEqual(
    answered.map(([name]) => [
      name,
      timeOf(name) < (want.refusedAt ?? Infinity)
        ? { statusCode: 200 }
        : want.answer,
    ])
  );
  return live;
}

/** The first frame drawn at or after `t`. */
const frame = (frames: [number, string][], t: number) =>
  frames.find(([time]) => time >= t)![1];

const plannings = [
  ['default', {}],
  ['whole', { v_tempoPlanning: 'whole' }],
] as const;

describe.each(plannings)('%s planning', (_name, characteristics) => {
  describe.each(['supersede', 'wait'] as const)('%s', (whileAnimating) => {
    const both = (
      actions: Action[],
      end: number,
      options: Parameters<typeof liveEqualsExport>[2]
    ) =>
      liveEqualsExport(actions, end, {
        characteristics,
        whileAnimating,
        ...options,
      });

    // The graphic keeps the refusal rule. After the refused render the page
    // shows X, which only the refused second half rendered.
    test.each<
      [string, Action[], number, number[], number, Partial<Fixture & O>?]
    >([
      ['in place', [update(1000, { text: 'X' }), play(1500)], 2200, [], 1200],
      [
        'in place, a loop running',
        [update(1000, { text: 'X' }), play(1500)],
        2200,
        [],
        1200,
        { loop: true },
      ],
      [
        'in place, no out()',
        [update(1000, { text: 'X' }), play(1500)],
        2200,
        [],
        1000,
        { out: false },
      ],
      [
        'in place, skipped',
        [update(1000, { text: 'X' }, true), play(1500)],
        2200,
        [],
        1000,
      ],
      [
        'in place, in() not bound',
        [update(1000, { text: 'X' }), play(1500)],
        2200,
        [],
        1200,
        { refuse: 'bind' },
      ],
      [
        'in place, then a custom action',
        [update(1000, { text: 'X' }), flash(1500), play(1700)],
        2300,
        [200],
        1200,
      ],
      [
        'in place, then B and the old data again',
        [
          update(1000, { text: 'X' }),
          update(1400, { text: 'B' }),
          update(1500, { text: 'Hello' }),
          play(1700),
        ],
        2300,
        [200, 200],
        1200,
      ],
      [
        'a retake',
        [update(1000, { text: 'X', mode: 'b' }), play(1700)],
        2300,
        [],
        1400,
      ],
      [
        'a retake, its take() not bound',
        [update(1000, { text: 'X', mode: 'b' }), play(1700)],
        2300,
        [],
        1400,
        { refuse: 'bind' },
      ],
      [
        'stepCount 0',
        [update(700, { text: 'X' }), play(1500)],
        2200,
        [],
        900,
        { stepCount: 0 },
      ],
    ])(
      'the old data refused without preparation: %s',
      async (_case, rest, end, statuses, refusedAt, more = {}) => {
        const { out, refuse, ...options } = more;
        const { frames } = await both([play(10), ...rest], end, {
          ...options,
          hooks: hooks({ rule: unprepared, out, refuse }),
          statuses: [200, 422, ...statuses, 200],
          refusedAt,
        });
        expect(frame(frames, refusedAt)).toContain('X:X');
        expect(frame(frames, end - 100)).toContain('Hello:Hello');
      }
    );

    // The new data renders where live renders it: in place before the loop
    // stops, in a retake over the new data's rest state.
    test('X rendered in place finds the loop where it was', async () => {
      const { frames } = await both(
        [play(10), update(1000, { text: 'X' }), play(1500)],
        2200,
        {
          loop: true,
          hooks: hooks({ rule: unprepared }),
          statuses: [200, 422, 200],
          refusedAt: 1200,
        }
      );
      expect(frame(frames, 1200)).toMatch(/data-at=\d (?!0px)\d/);
    });
    test("X rendered in a retake finds X's rest state", async () => {
      const { frames } = await both(
        [play(10), update(1000, { text: 'X', mode: 'b' }), play(1700)],
        2300,
        {
          hooks: hooks({
            rule: unprepared,
            more: (box, g) => ({
              rest: () => set(box, { x: g.data.text === 'X' ? 8 : 0 }),
            }),
          }),
          statuses: [200, 422, 200],
          refusedAt: 1400,
        }
      );
      expect(frame(frames, 1400)).toMatch(/data-at=\d 8px 0px/);
      expect(frame(frames, 1400)).toContain('translate: 0px 0px');
    });

    // The recovery renders the old data once: refused over the out()'s end, it
    // isn't tried again over the rest state, where it would succeed.
    describe.each([false, true])('prepare(): %s', (prepare) => {
      test('the old data refused over the out(), the new data stays', async () => {
        const { frames } = await both(
          [play(10), update(1000, { text: 'X' }), play(1400), stop(2000)],
          2500,
          {
            hooks: hooks({
              rule: overOut,
              prepare,
              // What the last reset found: the cut's, at 1200.
              more: (box) => ({
                reset: () =>
                  void (box.dataset.reset =
                    box.querySelector('span')!.textContent!),
              }),
            }),
            statuses: [200, 422, 200, 200],
            refusedAt: 1200,
          }
        );
        const cut = frame(frames, 1200);
        const refused = prepare ? 'X:X' : 'X:undefined';
        expect(cut).toContain('}' + refused);
        expect(cut).toContain('data-reset=' + refused);
        expect(cut).not.toContain('opacity');
        // Without prepare() the old data counts as shown: not rendered again.
        expect(frame(frames, 1600)).toContain(
          '}' + (prepare ? 'Hello:Hello' : refused)
        );
      });
      test('a play cuts the out() short', () =>
        both(
          [play(10), update(1000, { text: 'X' }), play(1100), stop(2000)],
          2600,
          {
            hooks: hooks({ rule: overOut, prepare }),
            statuses: [200, 422, 200, 200],
          }
        ));
    });

    test('both refused, the update answers the refusal of the old data', async () => {
      const { results } = await both(
        [play(10), update(1000, { text: 'X' }), play(1500)],
        2200,
        {
          hooks: hooks({ rule: byPage }),
          statuses: [200, 422, 200],
          refusedAt: 1200,
        }
      );
      expect(results[1]).toMatchObject({
        statusMessage: 'over the out()',
      });
    });

    // No prepare(), so the play renders nothing again: the old data counts as
    // shown, though it refused, and the take runs over X.
    test('both refused without prepare(), the next play still takes', async () => {
      const { frames } = await both(
        [play(10), update(1000, { text: 'X' }), play(1300)],
        1900,
        {
          hooks: hooks({
            prepare: false,
            rule: ({ text, onAir, faded, rested }) =>
              !onAir && text === 'Hello' && (faded || rested)
                ? 'over the out() or the rest state'
                : undefined,
            more: (box) => ({ rest: () => set(box, { opacity: 0 }) }),
          }),
          statuses: [200, 422, 200],
          refusedAt: 1200,
        }
      );
      expect(frame(frames, 1500)).toContain('X:undefined');
      expect(frame(frames, 1500)).toContain('opacity: 0.4');
    });

    // Nothing rendered X: neither may the cut.
    test.each(['prepare', 'out'] as const)(
      '%s refuses X, which the cut does not show',
      async (refuse) => {
        const { frames } = await both(
          [play(10), update(1000, { text: 'X' }), play(1700)],
          2300,
          {
            hooks: hooks({ rule: unprepared, refuse }),
            statuses: [200, refuse === 'out' ? 409 : 422, 200],
          }
        );
        for (const [, drawn] of frames) expect(drawn).not.toContain('X:X');
      }
    );

    // As for an update: a second render, over the rest state, would succeed.
    describe.each([
      ['a retake', update(1000, { mode: 'b' })],
      ['a stop', stop(1000)],
    ])('%s whose takeout is not bound', (_action, action) => {
      test.each([true, false])('prepare(): %s', async (prepare) => {
        const { frames } = await both([play(10), action, play(1700)], 2300, {
          hooks: hooks({
            prepare,
            rule: ({ made, moved }) =>
              made === undefined && moved ? 'over the take' : undefined,
            more: () => ({ takeout: nowhere }),
          }),
          statuses: [200, 422, 200],
          refusedAt: 1000,
        });
        // The take's page, rendered on air, not the recovery's.
        expect(frame(frames, 1000)).toContain(
          prepare ? 'Hello:Hello' : 'Hello:undefined'
        );
        expect(frame(frames, 1000)).not.toContain('opacity');
      });
    });

    // Item 354: the takeout doesn't bind, so the graphic cuts to the old data,
    // whose render refuses. The action that asked for the takeout answers that
    // refusal from the cut, which in wait mode comes after the call when a
    // take is running.
    describe.each<[string, number, Step, O]>([
      ['a stop', 1, [0, 'stopAction'], {}],
      ['a replay', 0, [0, 'playAction'], { data: { hold: 5000 } }],
      ['a retake', 1, [0, 'updateAction', { data: { mode: 'b' } }], {}],
    ])('%s, its takeout not bound', (_action, stepCount, step, more) => {
      const [, type, params] = step;
      const failing = (rule: Rule, prepare = true): O => ({
        characteristics,
        whileAnimating,
        stepCount,
        ...more,
        hooks: hooks({ rule, prepare, more: () => ({ takeout: nowhere }) }),
      });
      const steps = (called: number): Step[] => [
        [10, 'playAction'],
        [called, type, params],
        [1700, 'playAction'],
      ];
      /** Around the cut, on live's frames and off them, and much later. */
      const around = (called: number, cut: number) => [
        ...new Set([called, cut - 1, cut, cut + 1]),
        ...[cut - 30, cut - 10, cut + 10, cut + 30].map(
          (t) => Math.round(t / 20) * 20
        ),
        1600,
        2000,
      ];
      const during = whileAnimating === 'wait' ? 510 : 300;

      describe.each([
        ['after the take', 1000, 1000],
        ['during the take', 300, during],
      ])('%s', (_when, called, cut) => {
        test.each<[string, Rule, boolean, string]>([
          ['the data and its preparation', unprepared, true, 'not prepared'],
          [
            'the page',
            ({ onAir, taken }) =>
              !onAir && taken ? 'over the take' : undefined,
            false,
            'over the take',
          ],
        ])('refused by %s', async (_by, rule, prepare, statusMessage) => {
          const { results } = await framesThenAnswers(
            failing(rule, prepare),
            steps(called),
            2300,
            around(called, cut),
            {
              statuses: [200, 422, 200],
              refusedAt: cut,
              answer: { statusCode: 422, statusMessage },
            }
          );
          expect(results[1]).toMatchObject({ statusMessage });
        });

        // The bind error is the author's bug: live answers it, export draws
        // the cut, answers 200 and logs it (unbound-takeout-log.test.ts).
        test('the old data accepted: export answers 200', () =>
          framesThenAnswers(
            failing(() => undefined),
            steps(called),
            2300,
            around(called, cut),
            { statuses: [200, 500, 200] }
          ));
      });

      // No refusal, so the seek fails, as before.
      test('the old data throws an error', () =>
        framesThenAnswers(
          failing(({ made }) => {
            if (made === undefined) throw new Error('broken');
            return undefined;
          }),
          steps(1000),
          2300,
          [980, 999, 1000, 1001, 1020, 2000],
          {
            statuses: [200, 500, 200],
            refusedAt: 1000,
            answer: { statusCode: 500, statusMessage: 'broken' },
            framesBefore: 1000,
          }
        ));

      // An update refused by its out() leaves the graphic on air.
      test('an earlier refusal keeps answering', () =>
        framesThenAnswers(
          {
            ...failing(unprepared),
            hooks: hooks({
              rule: unprepared,
              refuse: 'out',
              more: () => ({ takeout: nowhere }),
            }),
          },
          [
            [10, 'playAction'],
            [1000, 'updateAction', { data: { text: 'X' } }],
            [1500, type, params],
            [1700, 'playAction'],
          ],
          2300,
          [980, 999, 1000, 1200, 1499, 1500, 1520, 2000],
          {
            statuses: [200, 409, 422, 200],
            refusedAt: 1000,
            answer: { statusCode: 409, statusMessage: 'no out X' },
          }
        ));

      // Planning starts over without X, and finds the cut's refusal again:
      // that neither ends planning nor starts it over for ever.
      test('a later update refused off air', () => {
        let renders = 0;
        return framesThenAnswers(
          {
            ...failing(unprepared),
            hooks: hooks({
              rule({ text, made }) {
                if (++renders > 3000) throw new Error('rendered for ever');
                if (text === 'X') return 'no X';
                return made === undefined ? 'not prepared' : undefined;
              },
              more: () => {
                renders = 0;
                return { takeout: nowhere };
              },
            }),
          },
          [
            [10, 'playAction'],
            [1000, type, params],
            [1300, 'updateAction', { data: { text: 'X' } }],
            [1700, 'playAction'],
          ],
          2300,
          [...around(1000, 1000), 1299, 1300, 1320],
          {
            statuses: [200, 422, 422, 200],
            refusedAt: 1000,
            answer: { statusCode: 422, statusMessage: 'not prepared' },
          }
        );
      });

      // The page stays as it is and the take plays over it.
      test('the prepared retry refused too', () => {
        let renders = 0;
        return framesThenAnswers(
          {
            ...failing(unprepared),
            hooks: hooks({
              rule({ made, onAir, rested }) {
                if (++renders > 3000) throw new Error('rendered for ever');
                if (made === undefined) return 'not prepared';
                return !onAir && rested ? 'over the rest state' : undefined;
              },
              more: (box) => {
                renders = 0;
                return {
                  takeout: nowhere,
                  rest: () => set(box, { opacity: 0 }),
                };
              },
            }),
          },
          steps(1000),
          2300,
          around(1000, 1000),
          {
            statuses: [200, 422, 200],
            refusedAt: 1000,
            answer: { statusCode: 422, statusMessage: 'not prepared' },
          }
        );
      });
    });

    // No action asked for this takeout, so none answers its refusal.
    test('an automatic takeout not bound, the old data refused', async () => {
      const live = await framesThenAnswers(
        {
          characteristics,
          whileAnimating,
          stepCount: 0,
          data: { hold: 500 },
          hooks: hooks({
            rule: unprepared,
            more: () => ({ takeout: nowhere }),
          }),
        },
        [
          [10, 'playAction'],
          [1700, 'playAction'],
        ],
        // Past the second one, which the second play waits for.
        2900,
        [980, 1000, 1009, 1010, 1020, 1040, 1600, 1720, 2000],
        { statuses: [200, 200] }
      );
      expect(live.want(1000)).toContain('opacity: 1');
      expect(live.want(1020)).not.toContain('opacity');
    });

    // The data rendered again for the play, with its preparation, refuses by
    // what is on the page: live keeps the page and plays the take.
    test.each([1, 0])(
      'the prepared retry refused, stepCount %i',
      async (stepCount) => {
        let renders = 0;
        const { frames } = await liveEqualsExport(
          [play(10), update(1000, { text: 'X' }), play(1500), stop(2400)],
          3100,
          {
            whileAnimating,
            stepCount,
            data: { hold: 5000 },
            hooks: hooks({
              rule: ({ text, made, onAir, rested }) => {
                // Planning that starts over for ever never yields, so no
                // timeout ends it: an error that is no refusal does.
                if (++renders > 3000) throw new Error('rendered for ever');
                return !onAir && text === 'Hello' && made && rested
                  ? 'over the rest state'
                  : undefined;
              },
              more: (box) => {
                renders = 0;
                return { rest: () => set(box, { opacity: 0 }) };
              },
            }),
            characteristics,
            statuses: [200, 409, 200, 200],
            refusedAt: 1200,
          }
        );
        expect(frame(frames, 1800)).toContain('opacity: 0.');
      }
    );
  });

  // What is no refusal fails the seek from where the recovery threw it: no
  // reset follows its render, and nothing is tried again.
  test.each<[string, 'render' | 'reset', unknown]>([
    ['render() throws an error', 'render', new Error('broken')],
    ['render() throws undefined', 'render', undefined],
    ['reset() throws an error', 'reset', new Error('broken')],
  ])('in the recovery, %s', async (_case, where, thrown) => {
    const calls: string[] = [];
    const { nrt } = await exportOf(
      {
        characteristics,
        hooks: hooks({
          rule({ made }) {
            if (made !== undefined) return undefined;
            calls.push('render');
            if (where === 'render') throw thrown;
            return undefined;
          },
          more: () => ({
            reset() {
              const last = calls.at(-1);
              calls.push('reset');
              if (where === 'reset' && last === 'render') throw thrown;
            },
          }),
        }),
      },
      [
        at(10, 'playAction'),
        at(1000, 'updateAction', { data: { text: 'X' } }),
        at(1500, 'playAction'),
      ],
      undefined
    );
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await nrt.graphic.goToTime({ timestamp: 1300 })).toEqual({
        statusCode: 500,
        statusMessage: thrown === undefined ? 'undefined' : 'broken',
      });
    } finally {
      logged.mockRestore();
    }
    expect(calls.slice(calls.indexOf('render'))).toEqual(
      where === 'reset' ? ['render', 'reset'] : ['render']
    );
  });

  // Item 353: live's timers run after the frame they are due in. An action
  // waiting behind the refused update still starts at the cut, not a frame
  // later, when the old data refuses there too.
  test.each<[string, Fixture, Action[], number, number[], number, O?]>([
    [
      'by its preparation',
      { rule: unprepared },
      [play(10), update(1000, { text: 'X' }), play(1100), stop(2000)],
      2600,
      [200, 422, 200, 200],
      1200,
    ],
    [
      'by the page',
      { rule: overOut },
      [play(10), update(1000, { text: 'X' }), play(1100), stop(2000)],
      2600,
      [200, 422, 200, 200],
      1200,
    ],
    [
      'by the page, no prepare()',
      { rule: overOut, prepare: false },
      [play(10), update(1000, { text: 'X' }), play(1100), stop(2000)],
      2600,
      [200, 422, 200, 200],
      1200,
    ],
    // The generated program 2007 of item 347's design moot, which differed at
    // the second refused retake, called at 3120.
    [
      'by its preparation, after other updates',
      { rule: unprepared },
      [
        play(10),
        update(900, { text: 'X', mode: 'b' }),
        play(1500),
        stop(1830),
        play(2430),
        update(2430, { text: 'B' }),
        update(2520, { text: 'A', mode: 'b' }),
        update(3120, { text: 'X', mode: 'b' }),
        play(3720),
      ],
      4800,
      [200, 422, 200, 200, 200, 200, 200, 422, 200],
      1300,
      { stepCount: 2 },
    ],
  ])(
    'late timers, the old data refused %s, an action waiting',
    async (_case, fixture, actions, end, statuses, refusedAt, more) => {
      await liveEqualsExport(actions, end, {
        whileAnimating: 'wait',
        lateTimers: true,
        characteristics,
        hooks: hooks(fixture),
        statuses,
        refusedAt,
        ...more,
      });
    }
  );

  // Item 355: nor is it a frame later when the takeout can't start and the
  // old data renders. The first take ends at 510; the frame is at 520. Live
  // answers the takeout's error, export 200.
  describe.each([
    ['timers on time', false],
    ['late timers', true],
  ])('wait, %s', (_timers, lateTimers) => {
    test.each<[string, Action, O]>([
      ['a stop', stop(100), {}],
      ['a retake', update(100, { mode: 'b' }), {}],
      ['a stepCount 0 replay', play(100), { stepCount: 0 }],
    ])(
      '%s whose takeout is not bound, a play waiting',
      async (_case, action, more) => {
        const { frames, results } = await liveEqualsExport(
          [play(10), action, play(200)],
          1200,
          {
            whileAnimating: 'wait',
            lateTimers,
            characteristics,
            data: { hold: 5000 },
            hooks: hooks({
              rule: () => undefined,
              more: () => ({ takeout: nowhere }),
            }),
            statuses: [200, 500, 200],
            ...more,
          }
        );
        expect(results[1]).toMatchObject({
          statusCode: 500,
          statusMessage: expect.stringContaining('no value to capture'),
        });
        expect(frame(frames, 500)).toContain('opacity: 0.98');
        expect(frame(frames, 520)).toContain('opacity: 0.02');
        expect(frame(frames, 1020)).toContain('opacity: 1');
      }
    );

    // The hold ends at 810, during the update, which ends at 1200. The
    // second take runs from there to 1700.
    test('the takeout after the hold is not bound, a play waiting', async () => {
      const { frames } = await liveEqualsExport(
        [play(10), update(700, { text: 'B' }), play(900)],
        1900,
        {
          whileAnimating: 'wait',
          lateTimers,
          characteristics,
          stepCount: 0,
          data: { hold: 300 },
          hooks: hooks({
            rule: () => undefined,
            more: () => ({ takeout: nowhere }),
          }),
        }
      );
      expect(frame(frames, 1180)).toContain('div[]{opacity: 1}');
      expect(frame(frames, 1220)).toContain('{opacity: 0.04}');
    });
  });

  // A waiting update a skip starts early renders without preparation; the
  // data rendered again for the play has it, and refuses.
  test('an update drained by a skip, its prepared retry refused', async () => {
    const { frames } = await liveEqualsExport(
      [
        play(10),
        update(310, { text: 'B' }),
        [350, (g) => g.stopAction({ skipAnimation: true })],
        play(510),
      ],
      1100,
      {
        whileAnimating: 'wait',
        characteristics,
        hooks: hooks({
          rule: ({ made }) => (made === 'B' ? 'prepared B' : undefined),
        }),
      }
    );
    expect(frame(frames, 520)).toContain('B:undefined');
  });
});

// Item 355. A build tempo holds until the frame window ends runs once the
// queue has started its turn, so the next action starts inside the handover:
// it must come after the retake has put its data back.
test('a retake held by the frame window, its takeout not bound', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  onTestFinished(() => report.mockRestore());
  let refuse!: (error: unknown) => void;
  const slow = new Promise<string>((_, reject) => {
    refuse = reject;
  });
  const live = makeGraphic({
    whileAnimating: 'wait',
    hooks: () => ({
      prepare: (data) => (data.text === 'slow' ? slow : data.text),
      update: (prev, next) => (prev.mode === next.mode ? {} : undefined),
      takeout: nowhere,
    }),
  });
  const { host, graphic: g, clock } = live;
  hosts.push(host);
  await live.loaded;
  const taken = g.playAction({});
  await clock.advance(560);
  await taken;
  const refused = g.updateAction({ data: { text: 'slow' } });
  const retake = g.updateAction({ data: { mode: 'b' } });
  await clock.advance(600, undefined, { holdWindow: true });
  // Between the updates, so they don't merge.
  const nothing = g.customAction({ id: 'nothing', payload: null });
  const update = g.updateAction({ data: { text: 'B' } });
  refuse(new UnsupportedError('no slow', 409));
  await refused;
  // The retake's turn has started, and its build waits.
  expect(g.data).toMatchObject({ text: 'Hello', mode: 'b' });
  clock.endWindow();
  await clock.advance(680);
  const answers = await Promise.all([refused, retake, nothing, update]);
  expect(answers.map((answer) => answer.statusCode)).toEqual([
    409, 500, 200, 200,
  ]);
  expect(live.label.textContent).toBe('B');
  expect(g.data).toMatchObject({ text: 'B', mode: 'a' });
  expect(report).toHaveBeenCalledOnce();
});
