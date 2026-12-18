import { UnsupportedError } from '@taktful/core';
import { fromTo, to } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import type { TempoProbe } from '../src/tempo.ts';
import { hosts, makeGraphic } from './support/harness.ts';
import { at, liveEqualsExport, type Action, type O } from './support/probes.ts';

// Item 285. Make the preparation visible even off air. Only the recovery
// render of the old data loses it, not the next play.
const hooks =
  (
    by: 'prepare' | 'render' | 'unprepared render' | 'take' | 'in' | 'bind',
    refuseRecovery = false
  ): NonNullable<O['hooks']> =>
  (box) => ({
    ...(by === 'take' && {
      take(_step, data) {
        if (data.text === 'X') throw new UnsupportedError('no X take');
        return fromTo(
          box,
          { opacity: 0 },
          { opacity: 1, duration: 500, ease: 'linear' }
        );
      },
    }),
    ...(by === 'in' && {
      update: () => ({
        out: () =>
          fromTo(
            box.firstElementChild!,
            { opacity: 1 },
            { opacity: 0, duration: 200, ease: 'linear' }
          ),
        in() {
          throw new UnsupportedError('no in');
        },
      }),
    }),
    ...(by === 'bind' && {
      // A takeout targeting a detached element fails when bound.
      takeout: () =>
        to(document.createElement('i'), { opacity: 0, duration: 400 }),
    }),
    prepare(data) {
      if (data.text === 'P' || (by === 'prepare' && data.text === 'X'))
        throw new UnsupportedError('no ' + data.text);
      return data.text;
    },
    render(data, made) {
      if (refuseRecovery && made === undefined)
        throw new UnsupportedError('need preparation');
      if (data.text === 'X' && (by === 'render' || made === undefined))
        throw new UnsupportedError('no X');
      box.firstElementChild!.textContent = data.text + ':' + String(made);
    },
  });

const play: Action = [10, (g) => g.playAction({})];
const update = (at: number, retake: boolean): Action => [
  at,
  (g) => g.updateAction({ data: { text: 'X', ...(retake && { mode: 'b' }) } }),
];

for (const lateTimers of [false, true]) {
  describe.each([false, true])(
    'a refusal partway (late timers ' + lateTimers + ', whole %s)',
    (whole) => {
      const options = {
        lateTimers,
        characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
      };
      for (const retake of [false, true]) {
        const first = retake ? 'takeout' : 'out';
        for (const whileAnimating of ['supersede', 'wait'] as const) {
          test.each(['prepare', retake ? 'take' : 'in'] as const)(
            whileAnimating + ': %s refuses after ' + first,
            async (by) => {
              const refusedAt = retake ? 1400 : 1200;
              const { frames } = await liveEqualsExport(
                [
                  play,
                  update(1000, retake),
                  [
                    refusedAt + 50,
                    (g) => g.playAction({ skipAnimation: true }),
                  ],
                ],
                refusedAt + 100,
                {
                  ...options,
                  ...(whileAnimating === 'wait' && { whileAnimating }),
                  hooks: hooks(by),
                  statuses: [200, 400, 200],
                  refusedAt,
                }
              );
              const at = new Map(frames);
              expect(at.get(refusedAt - 20)).toContain('Hello:Hello');
              expect(at.get(refusedAt)).toContain('Hello:undefined');
              expect(at.get(refusedAt + 60)).toContain('Hello:Hello');
            },
            30_000
          );
        }
      }

      test.each(['supersede', 'wait'] as const)(
        '%s: a stop whose takeout fails to bind',
        async (whileAnimating) => {
          const logged = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {});
          try {
            const { frames } = await liveEqualsExport(
              [play, [1000, (g) => g.stopAction({})], [1500, play[1]]],
              2200,
              {
                ...options,
                ...(whileAnimating === 'wait' && { whileAnimating }),
                hooks: hooks('bind'),
                statuses: [200, 500, 200],
              }
            );
            const at = new Map(frames);
            // A plain cut, with no update: still the old data unprepared.
            expect(at.get(1400)).toContain('Hello:undefined');
            expect(at.get(2100)).toContain('Hello:Hello');
          } finally {
            logged.mockRestore();
          }
        },
        30_000
      );

      test.each(['supersede', 'wait'] as const)(
        '%s: a retake whose takeout fails to bind',
        async (whileAnimating) => {
          const logged = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {});
          try {
            const { frames } = await liveEqualsExport(
              [
                play,
                update(1000, true),
                [1050, (g) => g.playAction({ skipAnimation: true })],
              ],
              1100,
              {
                ...options,
                ...(whileAnimating === 'wait' && { whileAnimating }),
                hooks: hooks('bind'),
                statuses: [200, 500, 200],
              }
            );
            expect(logged).toHaveBeenCalledWith(
              expect.objectContaining({ code: 'bind' })
            );
            const at = new Map(frames);
            expect(at.get(1000)).toContain('Hello:undefined');
            expect(at.get(1060)).toContain('Hello:Hello');
          } finally {
            logged.mockRestore();
          }
        },
        30_000
      );

      // Refusing every unprepared render refuses the recovery too.
      // The cut must still reset, even for a seek that plans past it.
      test.each(['prepare', 'render'] as const)(
        'the old data also refuses after %s refused',
        async (by) => {
          await liveEqualsExport(
            [
              [10, (g) => g.playAction({ skipAnimation: true })],
              update(150, false),
            ],
            400,
            {
              ...options,
              statuses: [200, 400],
              refusedAt: 350,
              hooks: hooks(by, true),
            }
          );
        },
        30_000
      );

      // Item 286. During a takeout the update cuts it short by default,
      // or waits until its end. Either way the update runs off air.
      for (const whileAnimating of ['supersede', 'wait'] as const) {
        const wait = whileAnimating === 'wait';
        test.each(['data', 'data and preparation'] as const)(
          whileAnimating + ': off air, render refuses by %s',
          async (by) => {
            const both = by === 'data and preparation';
            const { results } = await liveEqualsExport(
              [
                [10, (g) => g.playAction({ skipAnimation: true })],
                [60, (g) => g.stopAction({})],
                update(120, false),
                [500, (g) => g.updateAction({ data: { text: 'Y' } })],
              ],
              540,
              {
                ...options,
                ...(wait && { whileAnimating }),
                hooks: (box) => ({
                  prepare: (data) => data.text,
                  render(data, made) {
                    if (data.text === 'X')
                      throw new UnsupportedError('no X', 409);
                    if (both && data.text === 'Hello' && made === undefined)
                      throw new UnsupportedError('need preparation', 422);
                    box.firstElementChild!.textContent = data.text;
                  },
                }),
                statuses: [200, 200, both ? 422 : 409, 200],
                refusedAt: wait ? 460 : 120,
              }
            );
            expect(results[2]).toMatchObject({
              statusMessage: both ? 'need preparation' : 'no X',
            });
          },
          30_000
        );

        // Item 287. Write before refusing so the next play cannot
        // pass by leaving the load's prepared text on the page.
        for (const onAir of [false, true]) {
          test.each(['data', 'data and preparation'] as const)(
            whileAnimating +
              ': play after a refusal by %s ' +
              (onAir ? 'on air' : 'off air'),
            async (by) => {
              const actions: Action[] = [];
              if (onAir)
                actions.push([
                  10,
                  (g) => g.playAction({ skipAnimation: true }),
                ]);
              const refusedAt = onAir ? 260 : 60;
              actions.push(update(60, false), [
                refusedAt + 40,
                (g) => g.playAction({ skipAnimation: true }),
              ]);
              const { frames } = await liveEqualsExport(
                actions,
                refusedAt + 80,
                {
                  ...options,
                  ...(wait && { whileAnimating }),
                  hooks: (box) => ({
                    prepare: (data) => data.text,
                    render(data, made) {
                      box.firstElementChild!.textContent =
                        data.text + ':' + String(made);
                      if (data.text === 'X') throw new UnsupportedError('no X');
                      if (by === 'data and preparation' && made === undefined)
                        throw new UnsupportedError('need preparation');
                    },
                  }),
                  statuses: onAir ? [200, 400, 200] : [400, 200],
                  refusedAt,
                }
              );
              const shown = new Map(frames);
              expect(shown.get(refusedAt)).toContain('Hello:undefined');
              expect(shown.get(refusedAt + 40)).toContain('Hello:Hello');
            },
            30_000
          );
        }

        test(whileAnimating + ': both renders refuse on air', async () => {
          await liveEqualsExport(
            [
              [10, (g) => g.playAction({ skipAnimation: true })],
              update(60, false),
            ],
            300,
            {
              ...options,
              ...(wait && { whileAnimating }),
              hooks: hooks('render', true),
              statuses: [200, 400],
              refusedAt: 260,
            }
          );
        });
      }

      const stop: Action = [350, (g) => g.stopAction({ skipAnimation: true })];
      const drained: [string, Action[], number[]][] = [
        ['after out', [play, update(310, false), stop], [200, 400, 200]],
        ['after takeout', [play, update(310, true), stop], [200, 400, 200]],
        [
          'merged',
          [
            play,
            update(310, false),
            [330, (g) => g.updateAction({ data: { hold: 7 } })],
            stop,
          ],
          [200, 400, 400, 200],
        ],
        [
          'off air',
          [play, [210, (g) => g.stopAction({})], update(310, false), stop],
          [200, 200, 400, 200],
        ],
      ];
      test.each(drained)(
        'a drained render refuses %s',
        async (_, actions, statuses) => {
          const { live } = await liveEqualsExport(actions, 400, {
            ...options,
            whileAnimating: 'wait',
            hooks: hooks('unprepared render'),
            statuses,
            refusedAt: 350,
          });
          expect(live.label.textContent).toBe('Hello:undefined');
        },
        30_000
      );

      test('off air, only a refused render shows the old data again', async () => {
        const { frames } = await liveEqualsExport(
          [
            [10, (g) => g.updateAction({ data: { text: 'P' } })],
            update(50, false),
            [90, (g) => g.playAction({ skipAnimation: true })],
          ],
          120,
          {
            ...options,
            hooks: hooks('render'),
            statuses: [400, 400, 200],
            refusedAt: 10,
          }
        );
        const at = new Map(frames);
        expect(at.get(20)).toContain('Hello:Hello');
        expect(at.get(60)).toContain('Hello:undefined');
        expect(at.get(100)).toContain('Hello:Hello');
      });
    }
  );
}

// The walk and the seek's build render off-air changes separately.
test('the planning walk also recovers off air without preparation', async () => {
  let walking = false;
  const shown: unknown[] = [];
  const g = makeGraphic({
    renderType: 'non-realtime',
    characteristics: {
      v_tempoProbe(probe: TempoProbe) {
        if (probe.walking) walking = true;
        if (probe.planned) walking = false;
      },
    },
    hooks: () => ({
      prepare: (data) => data.text,
      render(data, made) {
        if (data.text === 'X') throw new UnsupportedError('no X');
        if (walking) shown.push(made);
      },
    }),
  });
  hosts.push(g.host);
  await g.loaded;
  await g.graphic.setActionsSchedule({
    schedule: [at(10, 'updateAction', { data: { text: 'X' } })],
  });
  expect(await g.graphic.goToTime({ timestamp: 20 })).toMatchObject({
    statusCode: 400,
  });
  expect(shown).toContain(undefined);
});
