// Issue 1, item 82: a scheduled action the graphic refuses changes nothing
// in export, as live, and a seek at or after it answers the refusal as live
// answers the action (its status and message), with the frame drawn. A seek
// before it answers 200, as live does then (item 151's rule for a step that
// fails).
import { UnsupportedError } from '@taktful/core';
import { describe, expect, test, vi } from 'vitest';
import { at, exportOf, liveOf, type O, type Step } from './support/probes.ts';

vi.setConfig({ testTimeout: 300_000 });

const cases: {
  what: string;
  hooks: O['hooks'];
  actions: Step[];
  /** When the refused action starts, and what live answers it. */
  refusedAt: number;
  statusCode: number;
  message: string;
  seeks: number[];
}[] = [
  {
    what: 'a take that refuses (the issue’s case)',
    hooks: () => ({
      take: () => {
        throw new UnsupportedError('not now');
      },
    }),
    actions: [[1000, 'playAction']],
    refusedAt: 1000,
    statusCode: 400,
    message: 'not now',
    seeks: [500, 980, 1000, 2600],
  },
  {
    what: 'an update update() refuses during the take',
    hooks: () => ({
      update: (_prev, next) => {
        if (next.text === 'B') throw new UnsupportedError('no B', 422);
        return {};
      },
    }),
    actions: [
      [10, 'playAction'],
      [300, 'updateAction', { data: { text: 'B' } }],
    ],
    refusedAt: 300,
    statusCode: 422,
    message: 'no B',
    seeks: [200, 280, 300, 400, 1200],
  },
  {
    what: 'an update update() refuses on air',
    hooks: () => ({
      update: (_prev, next) => {
        if (next.text === 'B') throw new UnsupportedError('no B');
        return {};
      },
    }),
    actions: [
      [10, 'playAction'],
      [700, 'updateAction', { data: { text: 'B' } }],
    ],
    refusedAt: 700,
    statusCode: 400,
    message: 'no B',
    seeks: [300, 680, 700, 1200],
  },
  {
    what: 'a custom action that refuses',
    hooks: () => ({
      actions: {
        flash: () => {
          throw new UnsupportedError('no flash', 501);
        },
        nothing: () => undefined,
      },
    }),
    actions: [
      [10, 'playAction'],
      [800, 'customAction', { id: 'flash', payload: null }],
    ],
    refusedAt: 800,
    statusCode: 501,
    message: 'no flash',
    seeks: [300, 780, 800, 1500],
  },
  {
    what: 'a stop whose takeout refuses',
    hooks: () => ({
      takeout: () => {
        throw new UnsupportedError('staying');
      },
    }),
    actions: [
      [10, 'playAction'],
      [800, 'stopAction'],
    ],
    refusedAt: 800,
    statusCode: 400,
    message: 'staying',
    seeks: [300, 780, 800, 1500],
  },
];

const MODES = ['check', 'watch', 'load'] as const;

describe('a seek past a refused scheduled action (item 82)', () => {
  test.each(cases)(
    '$what',
    async ({ hooks, actions, refusedAt, statusCode, message, seeks }) => {
      const end = Math.max(...seeks) + 100;
      const live = await liveOf({ hooks }, actions, end);
      expect(live.statuses.at(-1)).toBe(statusCode);
      expect(live.messages.at(-1)).toBe(message);
      expect(live.statuses.slice(0, -1).every((s) => s === 200)).toBe(true);
      const schedule = actions.map(([t, type, params]) => at(t, type, params));
      for (const mode of MODES) {
        const check = async (
          g: Awaited<ReturnType<typeof exportOf>>,
          t: number
        ) => {
          const answer = await g.nrt.graphic.goToTime({ timestamp: t });
          const where = `${mode}: goToTime(${t})`;
          expect(answer, where).toEqual(
            t < refusedAt
              ? { statusCode: 200 }
              : { statusCode, statusMessage: message }
          );
          // Drawn either way: the frame live shows then.
          const want = live.want(t);
          expect(want, `live's frame at ${t}`).toBeDefined();
          expect(g.nrt.styles(), where).toBe(want);
        };
        const drops: unknown[] = [];
        // A fresh graphic's first seek, each time.
        for (const t of seeks) {
          await check(await exportOf({ hooks }, schedule, mode, drops), t);
        }
        // Back and forth on one graphic.
        const g = await exportOf({ hooks }, schedule, mode, drops);
        for (const t of [...seeks].reverse()) await check(g, t);
        for (const t of seeks) await check(g, t);
        expect(drops, `${mode}: drops`).toEqual([]);
      }
    }
  );

  test('setActionsSchedule() still sets a schedule with a refused action, and redraws', async () => {
    const hooks = cases[0]!.hooks;
    const g = await exportOf({ hooks }, [], 'check');
    expect(await g.nrt.graphic.goToTime({ timestamp: 2600 })).toEqual({
      statusCode: 200,
    });
    // The redraw at 2600 is past the refused play: the schedule is set.
    expect(
      await g.nrt.graphic.setActionsSchedule({
        schedule: [at(1000, 'playAction')],
      })
    ).toBeUndefined();
    expect(await g.nrt.graphic.goToTime({ timestamp: 2600 })).toEqual({
      statusCode: 400,
      statusMessage: 'not now',
    });
  });
});
