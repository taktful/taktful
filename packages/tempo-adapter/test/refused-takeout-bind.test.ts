// taktful#148 item 361. A function value in a takeout() animation that throws
// an UnsupportedError while tempo binds it refuses the action, live and in
// export, as a takeout() hook that throws it does: the graphic stays on air
// and nothing is logged. A takeout whose animation can't start for another
// reason is a cut instead (unbound-takeout-log.test.ts).
import { UnsupportedError } from '@taktful/core';
import { fromTo, to } from '@taktful/tempo';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { hosts, makeGraphic } from './support/harness.ts';
import { at, liveEqualsExport, type Action, type O } from './support/probes.ts';

vi.setConfig({ testTimeout: 120_000 });

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const refuse = (): never => {
  throw new UnsupportedError('not yet', 409, { wait: true });
};

/** The takeout refuses until the text shown is Out. */
const hooks =
  (by: 'bind' | 'hook'): NonNullable<O['hooks']> =>
  (box) => ({
    takeout(data) {
      const refused = data.text !== 'Out';
      if (refused && by === 'hook') refuse();
      return to(box, {
        opacity: () => (refused ? refuse() : 0),
        duration: 400,
        ease: 'linear',
      });
    },
  });

const play: Action = [10, (g) => g.playAction({})];
/** An update in place, accepted, and a stop that is accepted after it. */
const after: Action[] = [
  [1300, (g) => g.updateAction({ data: { text: 'Out' } })],
  [2000, (g) => g.stopAction({})],
];

/** Each action that takes out. */
const actions: [string, O, Action[1]][] = [
  ['a stop', {}, (g) => g.stopAction({})],
  ['a skipped stop', {}, (g) => g.stopAction({ skipAnimation: true })],
  ['a retake', {}, (g) => g.updateAction({ data: { mode: 'b', text: 'New' } })],
  [
    'a stepCount 0 replay',
    { stepCount: 0, data: { hold: 5000 } },
    (g) => g.playAction({}),
  ],
];

describe.each([
  ['default', {}],
  ['whole', { v_tempoPlanning: 'whole' }],
])('%s planning', (_planning, characteristics) => {
  describe.each(['supersede', 'wait'] as const)('%s', (whileAnimating) => {
    // The loop shows that the graphic plays on.
    const base: O = { characteristics, whileAnimating, loop: true };

    // `hook` is the control: the same refusal by the takeout() hook.
    describe.each(['bind', 'hook'] as const)('by the %s', (by) => {
      test.each(
        actions.flatMap(([name, more, call]) => [
          [`${name} after the take`, more, call, 1000, 1000] as const,
          [
            `${name} during the take`,
            more,
            call,
            300,
            // A waiting action runs once the take has ended; a skip doesn't
            // wait.
            whileAnimating === 'wait' && name !== 'a skipped stop' ? 510 : 300,
          ] as const,
        ])
      )('%s', async (_name, more, call, called, refusedAt) => {
        const { frames, results } = await liveEqualsExport(
          [play, [called, call], ...after],
          2500,
          {
            ...base,
            ...more,
            hooks: hooks(by),
            statuses: [200, 409, 200, 200],
            refusedAt,
          }
        );
        expect(results[1]).toEqual({
          statusCode: 409,
          statusMessage: 'not yet',
          result: { wait: true },
        });
        const shown = new Map(frames);
        expect(shown.get(1280)).toContain('opacity: 1');
        expect(shown.get(1280)).toContain('Hello');
        expect(shown.get(2500)).not.toContain('opacity: 1');
        expect(logged).not.toHaveBeenCalled();
      });

      // No action asked for it, so none answers it and seeks answer 200. It
      // isn't tried again, though the text allows it from 1500 on.
      test('an automatic takeout', async () => {
        const { frames } = await liveEqualsExport([play, ...after], 2500, {
          ...base,
          stepCount: 0,
          data: { hold: 500 },
          hooks: hooks(by),
        });
        const shown = new Map(frames);
        expect(shown.get(1980)).toContain('opacity: 1');
        expect(shown.get(1980)).toContain('Out');
        expect(shown.get(2500)).not.toContain('opacity: 1');
        expect(logged).not.toHaveBeenCalled();
      });
    });

    // The first half of an update is bound with graphic.data the new data, as
    // its hook is called: a function value may refuse by it.
    test.each(['retake', 'in-place'] as const)(
      '%s: refused by the graphic.data its first half is bound with',
      async (mode) => {
        const seen = new Set<string>();
        const { frames } = await liveEqualsExport(
          [
            play,
            [1000, (g) => g.updateAction({ data: { text: 'No' } })],
            [1200, (g) => g.updateAction({ data: { text: 'Yes' } })],
            [2200, (g) => g.stopAction({})],
          ],
          2700,
          {
            ...base,
            statuses: [200, 409, 200, 200],
            refusedAt: 1000,
            hooks(box, graphic) {
              const out = (el: Element) => () => {
                const { text } = graphic.data;
                seen.add(text);
                if (text === 'No') refuse();
                return text === 'Yes' ? 0.5 : 0;
              };
              const label = box.firstElementChild!;
              return {
                takeout: () => to(box, { opacity: out(box), duration: 300 }),
                update: () =>
                  mode === 'retake'
                    ? undefined
                    : {
                        out: () =>
                          fromTo(
                            label,
                            { opacity: 1 },
                            { opacity: out(label), duration: 200 }
                          ),
                        in: () =>
                          fromTo(
                            label,
                            { opacity: 0 },
                            { opacity: 1, duration: 200 }
                          ),
                      },
              };
            },
          }
        );
        expect(new Map(frames).get(1180)).toContain('Hello');
        expect([...seen]).toEqual(['No', 'Yes']);
        expect(logged).not.toHaveBeenCalled();
      }
    );
  });

  // The whole answer, with the result, however the seek gets there.
  test.each([
    ['from before', [999, 1000, 1000, 2500, 999, 1200]],
    ['straight past', [2500, 1000, 999, 2500]],
  ])('the answer, %s', async (_order, seeks) => {
    const nrt = makeGraphic({
      renderType: 'non-realtime',
      characteristics,
      hooks: hooks('bind'),
    });
    hosts.push(nrt.host);
    await nrt.loaded;
    const schedule = [at(10, 'playAction'), at(1000, 'stopAction')];
    for (let set = 0; set < 2; set++) {
      await nrt.graphic.setActionsSchedule({ schedule });
      for (const t of seeks) {
        expect(await nrt.graphic.goToTime({ timestamp: t })).toEqual(
          t < 1000
            ? { statusCode: 200 }
            : {
                statusCode: 409,
                statusMessage: 'not yet',
                result: { wait: true },
              }
        );
        expect(nrt.styles()).toContain('opacity: 1');
      }
    }
    expect(logged).not.toHaveBeenCalled();
  });
});
