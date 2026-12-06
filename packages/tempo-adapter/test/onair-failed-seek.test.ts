// Item 151: an update whose loop or onAir() fails its action live (500)
// fails only the seeks at or after the step that fails. A seek before it
// answers as live does then (200, the frame live draws), whether it is a
// fresh graphic's first seek or a seek back after a failing one, in the
// test mode, with the stage watch and from the load (checkpoints off).
import { fromTo, to } from '@taktful/tempo';
import { UnsupportedError } from '@taktful/core';
import { describe, expect, test, vi } from 'vitest';
import {
  at,
  type Data,
  exportOf,
  liveOf,
  type O,
  type Step,
} from './support/probes.ts';

vi.setConfig({ testTimeout: 300_000 });

/** The label swapped out and in, 200 ms and 300 ms. */
const swap = (label: HTMLElement) => ({
  out: () =>
    fromTo(
      label,
      { opacity: 1 },
      { opacity: 0, duration: 200, ease: 'linear' }
    ),
  in: () =>
    fromTo(
      label,
      { opacity: 0 },
      { opacity: 1, duration: 300, ease: 'linear' }
    ),
});

/** A take of 1000 ms, cut short by the update at 610. */
const take = (box: HTMLElement) =>
  fromTo(
    box,
    { opacity: 0, x: 0 },
    { opacity: 1, x: 100, duration: 1000, ease: 'linear' }
  );

const cases: {
  what: string;
  message: string | RegExp;
  /** The time of the step that fails. */
  failsAt: number;
  hooks: O['hooks'];
}[] = [
  {
    what: 'a whileOnAir() that refuses at an update',
    message: 'whileOnAir() refused: not now',
    failsAt: 610,
    hooks: (box) => ({
      take: () => take(box),
      whileOnAir: (data: Data) => {
        if (data.text === 'B') throw new UnsupportedError('not now');
        return undefined;
      },
      update: () => ({}),
    }),
  },
  {
    what: 'an onAir() that refuses',
    message: 'update().onAir() refused: not now',
    failsAt: 610,
    hooks: (box) => ({
      take: () => take(box),
      update: () => ({
        whileOnAir: 'keep' as const,
        onAir: () => {
          throw new UnsupportedError('not now');
        },
      }),
    }),
  },
  {
    what: 'an onAir() whose bind tempo refuses',
    message: 'update().onAir() refused: <div> x: "wide" is not a length',
    failsAt: 610,
    hooks: (box) => ({
      take: () => take(box),
      update: () => ({
        whileOnAir: 'keep' as const,
        onAir: () => to(box, { x: 'wide', duration: 100 } as never),
      }),
    }),
  },
  {
    // The failing step is the update's second half, after its out(): a
    // seek during the out() draws it.
    what: 'an onAir() that refuses after an out() of 200 ms',
    message: 'update().onAir() refused: not now',
    failsAt: 810,
    hooks: (box) => ({
      take: () => take(box),
      update: () => ({
        ...swap(box.firstElementChild as HTMLElement),
        whileOnAir: 'keep' as const,
        onAir: () => {
          throw new UnsupportedError('not now');
        },
      }),
    }),
  },
  {
    what: 'a whileOnAir() that throws at an update',
    message: 'no loop',
    failsAt: 610,
    hooks: (box) => ({
      take: () => take(box),
      whileOnAir: (data: Data) => {
        if (data.text === 'B') throw new Error('no loop');
        return undefined;
      },
      update: () => ({}),
    }),
  },
];

const actions: Step[] = [
  [10, 'playAction'],
  [610, 'updateAction', { data: { text: 'B' } }],
];
const schedule = actions.map(([t, type, params]) => at(t, type, params));
const MODES = ['check', 'watch', 'load'] as const;

describe('a seek before a step that fails (item 151)', () => {
  test.each(cases)('$what', async ({ hooks, message, failsAt }) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const live = await liveOf({ hooks }, actions, 1200);
    expect(live.statuses).toEqual([200, 500]);
    const before = [300, failsAt - 10];
    const after = [failsAt, 1000];
    for (const mode of MODES) {
      const seekOn = async (g: Awaited<ReturnType<typeof exportOf>>) => {
        return async (t: number) => {
          const answer = await g.nrt.graphic.goToTime({ timestamp: t });
          const where = `${mode}: goToTime(${t})`;
          if (t < failsAt) {
            expect(answer, where).toEqual({ statusCode: 200 });
            const want = live.want(t);
            expect(want, `live's frame at ${t}`).toBeDefined();
            expect(g.nrt.styles(), where).toBe(want);
          } else {
            expect(answer, where).toMatchObject({ statusCode: 500 });
            expect(
              (answer as { statusMessage?: string }).statusMessage,
              where
            ).toMatch(message);
          }
        };
      };
      const drops: unknown[] = [];
      // A fresh graphic's first seek, on each side.
      for (const t of [...before, ...after]) {
        await (
          await seekOn(await exportOf({ hooks }, schedule, mode, drops))
        )(t);
      }
      // Seeks back and forth across the failure on one graphic.
      for (const order of [
        [300, 1000, 300, failsAt - 10, failsAt, 300],
        [1000, failsAt - 10, 300, 1000, 300],
      ]) {
        const seek = await seekOn(
          await exportOf({ hooks }, schedule, mode, drops)
        );
        for (const t of order) await seek(t);
      }
      expect(drops, `${mode}: drops`).toEqual([]);
    }
    errors.mockRestore();
  });

  test('a failing update after a candidate: a stretch planned on from the candidate meets it, and seeks on both sides answer as live', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const hooks = cases[0]!.hooks;
    const list: Step[] = [
      [10, 'playAction'],
      [1110, 'stopAction'],
      // Off air: a candidate the first stretch ends at.
      [1610, 'updateAction', { data: { text: 'C' } }],
      [2010, 'playAction'],
      [2610, 'updateAction', { data: { text: 'B' } }],
    ];
    const live = await liveOf({ hooks }, list, 3200);
    expect(live.statuses).toEqual([200, 200, 200, 200, 500]);
    const sched = list.map(([t, type, params]) => at(t, type, params));
    for (const mode of MODES) {
      const drops: unknown[] = [];
      const g = await exportOf({ hooks }, sched, mode, drops);
      for (const t of [300, 2300, 3000, 2300, 300, 2600, 2620, 1800]) {
        const answer = await g.nrt.graphic.goToTime({ timestamp: t });
        if (t < 2610) {
          expect(answer, `${mode}: ${t}`).toEqual({ statusCode: 200 });
          expect(g.nrt.styles(), `${mode}: ${t}`).toBe(live.want(t));
        } else {
          expect(answer, `${mode}: ${t}`).toEqual({
            statusCode: 500,
            statusMessage: 'whileOnAir() refused: not now',
          });
        }
      }
      expect(drops, `${mode}: drops`).toEqual([]);
    }
    errors.mockRestore();
  });

  test('a play whose loop refuses at the take: a seek before the play draws the load', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const hooks: O['hooks'] = () => ({
      whileOnAir: () => {
        throw new UnsupportedError('not now');
      },
    });
    const later = [at(410, 'playAction')];
    for (const mode of MODES) {
      const g = await exportOf({ hooks }, later, mode);
      const loaded = g.nrt.styles();
      for (const t of [200, 1000, 200]) {
        const answer = await g.nrt.graphic.goToTime({ timestamp: t });
        if (t < 410) {
          expect(answer, `${mode}: ${t}`).toEqual({ statusCode: 200 });
          expect(g.nrt.styles(), `${mode}: ${t}`).toBe(loaded);
        } else {
          expect(answer, `${mode}: ${t}`).toEqual({
            statusCode: 500,
            statusMessage: 'whileOnAir() refused: not now',
          });
        }
      }
    }
    errors.mockRestore();
  });
});
