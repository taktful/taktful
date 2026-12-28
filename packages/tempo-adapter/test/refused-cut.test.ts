// taktful#148 item 347. An update refused on air cuts the graphic: its second
// half has rendered the new data, then the old data is rendered again without
// its preparation. That render can refuse too. Live then goes on over the page
// as it is, and tempo's export draws the same frames and gives the same answer.
import { fromTo, set, to } from '@taktful/tempo';
import { UnsupportedError } from '@taktful/core';
import { describe, expect, test, vi } from 'vitest';
import {
  type Action,
  at,
  type Data,
  exportOf,
  liveEqualsExport,
  type O,
} from './support/probes.ts';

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
const twice: Rule = ({ made, faded }) =>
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

    // Live recovers twice when the old data refuses: the second time over the
    // rest state, where a render that refused over the out()'s end succeeds.
    describe.each([false, true])('prepare(): %s', (prepare) => {
      const made = prepare ? 'Hello:Hello' : 'Hello:undefined';
      test('the old data refused over the out(), then accepted', async () => {
        const { frames } = await both(
          [play(10), update(1000, { text: 'X' }), play(1400), stop(2000)],
          2500,
          {
            hooks: hooks({
              rule: overOut,
              prepare,
              // What the last reset found: the second one runs too.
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
        expect(cut).toContain('Hello:undefined');
        expect(cut).toContain('data-reset=Hello:undefined');
        expect(cut).not.toContain('opacity');
        expect(frame(frames, 1600)).toContain(made);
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

    test('both refused, the update answers the last refusal', async () => {
      const { results } = await both(
        [play(10), update(1000, { text: 'X' }), play(1500)],
        2200,
        {
          hooks: hooks({ rule: twice }),
          statuses: [200, 422, 200],
          refusedAt: 1200,
        }
      );
      expect(results[1]).toMatchObject({
        statusMessage: 'over the rest state',
      });
    });

    // No prepare(), so the play renders nothing again: the old data counts as
    // shown, though it refused twice, and the take runs over X.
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

    // Live renders the old data once for these: a second render, over the
    // rest state, would succeed. No `refusedAt`, as export's seeks answer 200
    // (#148, item 354).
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
        });
        // The take's page, rendered on air, not the recovery's.
        expect(frame(frames, 1000)).toContain(
          prepare ? 'Hello:Hello' : 'Hello:undefined'
        );
        expect(frame(frames, 1000)).not.toContain('opacity');
      });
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

  // What is no refusal fails the seek from where the second recovery threw
  // it: no reset follows its render, and no third recovery its reset.
  test.each<[string, 'render' | 'reset', unknown]>([
    ['render() throws an error', 'render', new Error('broken')],
    ['render() throws undefined', 'render', undefined],
    ['reset() throws an error', 'reset', new Error('broken')],
  ])('in the second recovery, %s', async (_case, where, thrown) => {
    const calls: string[] = [];
    const { nrt } = await exportOf(
      {
        characteristics,
        hooks: hooks({
          rule({ made, faded }) {
            if (made !== undefined) return undefined;
            calls.push(faded ? 'first' : 'second');
            if (faded) return 'over the out()';
            if (where === 'render') throw thrown;
            return undefined;
          },
          more: () => ({
            reset() {
              const last = calls.at(-1);
              calls.push('reset');
              if (where === 'reset' && last === 'second') throw thrown;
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
    expect(calls.slice(calls.indexOf('first'))).toEqual(
      ['first', 'reset', 'second'].concat(where === 'reset' ? 'reset' : [])
    );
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
