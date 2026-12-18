// Where live renders the data again (or the old data again) at a refusal or
// a cut, and export must too (issue #1, A to D): an update off air whose
// render refuses, also one that comes during a takeout (live renders the old
// data again off air, #renderOffAir); the next play after a cut or such a
// refusal, which prepares and renders the data shown again (#reprepare);
// and the cut's own render of the old data, in the off-air state, even when
// that data is the data shown (#offAir). Tempo; replay's (GSAP) are in
// packages/gsap-adapter/test/export-rerender.test.ts.
import { set, to } from '@taktful/tempo';
import { afterEach, describe, test, vi } from 'vitest';
import { UnsupportedError } from '@taktful/core';
import { type Data, liveEqualsExport } from './support/probes.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load.
vi.setConfig({ testTimeout: 120_000 });

afterEach(() => document.body.replaceChildren());

describe('tempo: an update off air whose render refuses', () => {
  // A (on-air checkpoint moot round 6, Astra): an update the render refuses
  // during a takeout, which it cuts short: live renders the old data again
  // off air, export kept the attributes rendered on air.
  test('during a takeout (A)', async () => {
    const times: [number, string, object][] = [
      [0, 'playAction', {}],
      [650, 'updateAction', { data: { text: 'B' } }],
      [1050, 'stopAction', {}],
      [1250, 'updateAction', { data: { text: 'BAD' } }],
      [1510, 'updateAction', { data: { text: 'D' } }],
      [1600, 'playAction', {}],
      [2200, 'updateAction', { data: { text: 'E' } }],
      [2700, 'stopAction', {}],
      [3110, 'updateAction', { data: { text: 'BAD' } }],
      [3120, 'updateAction', { data: { text: 'F' } }],
      [3200, 'playAction', {}],
      [3750, 'updateAction', { data: { text: 'G' } }],
    ];
    await liveEqualsExport(
      times.map(([t, k, args]) => [
        t + 1,
        (g) =>
          (g as unknown as Record<string, (p: object) => unknown>)[k]!(args),
      ]),
      4300,
      {
        statuses: times.map(([, k, args]) =>
          k === 'updateAction' && (args as { data: Data }).data.text === 'BAD'
            ? 400
            : 200
        ),
        hooks: (box, g) => ({
          render(d: Data) {
            box.firstElementChild!.textContent = d.text;
            box.dataset.air = String(g.onAir);
            box.dataset.sample = String(box.style.opacity || 'baseline');
            if (d.text === 'BAD') throw new UnsupportedError('BAD render');
          },
        }),
      }
    );
  });
  // C (on-air checkpoint moot round 8: Astra, Sol, Fable): off air, the
  // old data rendered again reads what the rest animation shows, and the
  // take reads that.
  test('the rest state read (C)', async () => {
    await liveEqualsExport(
      [
        [21, (g) => g.updateAction({ data: { text: 'R' } })],
        [61, (g) => g.playAction({})],
      ],
      700,
      {
        statuses: [400, 200],
        hooks: (box) => {
          const label = () => box.querySelector('span')!;
          return {
            rest: () => set(box, { opacity: 0.2 }),
            render(data: Data) {
              if (data.text === 'R') throw new UnsupportedError('R');
              label().textContent = data.text;
              label().dataset.seen = box.style.opacity || '-';
            },
            take: () =>
              to(box, {
                opacity: 1,
                x: label().dataset.seen === '-' ? 20 : 120,
                duration: 500,
                ease: 'linear',
              }),
          };
        },
      }
    );
  });
  // The old data rendered again refused too (a render that refuses data
  // it accepted before: here B, off air): live leaves the data as it is,
  // and so does export; both answer the second render's refusal.
  for (const lateTimers of [false, true]) {
    for (const whole of [false, true]) {
      test.each(['supersede', 'wait'] as const)(
        `the old data rendered again refuses (%s, late timers ${lateTimers}, whole ${whole})`,
        async (whileAnimating) => {
          await liveEqualsExport(
            [
              [1, (g) => g.playAction({})],
              [651, (g) => g.updateAction({ data: { text: 'B' } })],
              [1051, (g) => g.stopAction({})],
              [1701, (g) => g.updateAction({ data: { text: 'R' } })],
              [1901, (g) => g.updateAction({ data: { text: 'C' } })],
            ],
            2200,
            {
              statuses: [200, 200, 200, 400, 200],
              // Item 159. Even here the recovery refusal answers the update.
              lateTimers,
              characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
              ...(whileAnimating === 'wait' && { whileAnimating }),
              refusedAt: 1701,
              hooks: (box, g) => ({
                render(d: Data) {
                  if (d.text === 'R') throw new UnsupportedError('R');
                  if (d.text === 'B' && !g.onAir) {
                    throw new UnsupportedError('B only on air');
                  }
                  box.firstElementChild!.textContent = d.text;
                  box.dataset.air = String(g.onAir);
                },
              }),
            }
          );
        }
      );
    }
  }
  // C, without a rest key (so with candidates): what an off-air custom
  // action left filling is read by the render of the old data.
  test('a custom action that fills, read (C)', async () => {
    await liveEqualsExport(
      [
        [21, (g) => g.customAction({ id: 'flash', payload: null })],
        [301, (g) => g.updateAction({ data: { text: 'R' } })],
        [501, (g) => g.updateAction({ data: { text: 'B' } })],
        [701, (g) => g.updateAction({ data: { text: 'BR' } })],
        [901, (g) => g.playAction({})],
      ],
      1600,
      {
        statuses: [200, 400, 200, 400, 200],
        hooks: (box) => {
          const label = () => box.querySelector('span')!;
          return {
            render(data: Data) {
              if (data.text.includes('R')) throw new UnsupportedError('R');
              label().textContent = data.text;
              label().dataset.seen = box.style.scale || '-';
            },
          };
        },
      }
    );
  });
});

describe('tempo: the walk brings the page to a play before stepCount()', () => {
  // As the replay's case above: stepCount() reads what render() made, 1
  // step for the load's text, 2 for the update's off air before the play.
  test('a play with goto after an update off air', async () => {
    await liveEqualsExport(
      [
        [501, (g) => g.updateAction({ data: { text: 'Two' } })],
        [1001, (g) => g.playAction({ goto: 1 })],
      ],
      1700,
      {
        stepCount: -1,
        hooks: (box) => ({
          stepCount: () =>
            box.querySelector('span')!.textContent === 'Hello' ? 1 : 2,
        }),
      }
    );
  });
});
