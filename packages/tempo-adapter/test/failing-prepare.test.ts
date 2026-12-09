// Issue 1, item 176: data no entry gives, which only the planning walk
// reaches (an update merged with the data shown after a refused one), whose
// prepare() or render() throws an error that is not an UnsupportedError.
// The failure is tied to the update that shows the data, as live fails that
// update: a prepare() at the update's time (on air live prepares alongside
// the first half and fails at once; off air at the data change), a render()
// where it renders. A seek before it draws live's frame and answers as live
// does then; a seek at or after it answers 500 with the error's message, and
// the next seek prepares again. In every walk mode, planned whole and in
// stretches.
import { fromTo } from '@taktful/tempo';
import { UnsupportedError } from '@taktful/core';
import { describe, expect, test, vi } from 'vitest';
import {
  at,
  exportOf,
  liveFrames,
  type O,
  type Step,
} from './support/probes.ts';

vi.setConfig({ testTimeout: 300_000 });

type D = { text: string; hold: number };

/**
 * update() refuses the text BAD and swaps the label in place (out 200 ms,
 * in 300 ms); render() refuses BAD (off air). `fails` says whether
 * prepare() or render() throws for a hold of 2000 (never with BAD, which
 * the schedule prepares as if the refused update were accepted).
 */
const failing =
  (fails: 'prepare' | 'render', prepares: string[] = []): O['hooks'] =>
  (_box, g) => ({
    prepare(data: D) {
      prepares.push(`${data.text}/${data.hold}`);
      if (fails === 'prepare' && data.hold === 2000 && data.text !== 'BAD') {
        throw new Error('No hold of 2000');
      }
      return data.text;
    },
    render(data: D) {
      if (fails === 'render' && data.hold === 2000 && data.text !== 'BAD') {
        throw new Error('No render with a hold of 2000');
      }
      if (data.text === 'BAD') throw new UnsupportedError('No BAD render');
      g.stage.querySelector('span')!.textContent = data.text;
    },
    update: (_prev: D, next: D) => {
      if (next.text === 'BAD') throw new UnsupportedError('No BAD');
      const label = g.stage.querySelector('span')!;
      return {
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
      };
    },
  });

/** The same, but update() gives no animation: an update on air retakes. */
const retaking =
  (fails: 'prepare' | 'render', prepares: string[] = []): O['hooks'] =>
  (box, g) => ({
    ...failing(fails, prepares)!(box, g),
    update: (_prev: D, next: D) => {
      if (next.text === 'BAD') throw new UnsupportedError('No BAD');
      return undefined;
    },
  });

const MODES = [undefined, 'watch', 'check', 'load'] as const;
const PLANNING = ['stretches', 'whole'] as const;

const cases: {
  what: string;
  fails: 'prepare' | 'render';
  /** An update on air retakes (`retaking`), not swaps in place. */
  retake?: boolean;
  list: Step[];
  /** What live answers each action. */
  statuses: number[];
  /** The refused update before, and its message (item 82). */
  refusedAt: number;
  refusal: string;
  /** Where the failure is tied. */
  failsAt: number;
  message: string;
  /** The value that fails, as `${text}/${hold}`. */
  value: string;
  before: number[];
  after: number[];
  end: number;
}[] = [
  {
    // The take 10-510; BAD refused by update() at 610; the update at 1210
    // shows Hello with a hold of 2000, which no entry gives (the schedule
    // prepared BAD with 2000).
    what: 'prepare(), on air: fails at the update, where its first half starts',
    fails: 'prepare',
    list: [
      [10, 'playAction'],
      [610, 'updateAction', { data: { text: 'BAD' } }],
      [1210, 'updateAction', { data: { hold: 2000 } }],
    ],
    statuses: [200, 400, 500],
    refusedAt: 610,
    refusal: 'No BAD',
    failsAt: 1210,
    message: 'No hold of 2000',
    value: 'Hello/2000',
    before: [300, 700, 1200],
    after: [1210, 1500, 2000],
    end: 2500,
  },
  {
    // The takeout 1010-1410; BAD's render refused off air at 1510; the
    // update at 1610 is a data change off air; the play at 2010 shows it.
    what: 'prepare(), off air: fails at the data change',
    fails: 'prepare',
    list: [
      [10, 'playAction'],
      [1010, 'stopAction'],
      [1510, 'updateAction', { data: { text: 'BAD' } }],
      [1610, 'updateAction', { data: { hold: 2000 } }],
      [2010, 'playAction'],
    ],
    statuses: [200, 200, 400, 500, 200],
    refusedAt: 1510,
    refusal: 'No BAD render',
    failsAt: 1610,
    message: 'No hold of 2000',
    value: 'Hello/2000',
    before: [300, 1200, 1600],
    after: [1610, 1700, 2500],
    end: 3000,
  },
  {
    // prepare() accepts it; render() throws where the update renders it,
    // once its out() has run (1210-1410).
    what: 'render(), on air: fails once the out() has run',
    fails: 'render',
    list: [
      [10, 'playAction'],
      [610, 'updateAction', { data: { text: 'BAD' } }],
      [1210, 'updateAction', { data: { hold: 2000 } }],
    ],
    statuses: [200, 400, 500],
    refusedAt: 610,
    refusal: 'No BAD',
    failsAt: 1410,
    message: 'No render with a hold of 2000',
    value: 'Hello/2000',
    before: [300, 1300, 1400],
    after: [1410, 1500, 2000],
    end: 2500,
  },
  {
    // As the off-air prepare() case; prepare() accepts it, and render()
    // throws at the data change, where it renders.
    what: 'render(), off air: fails at the data change',
    fails: 'render',
    list: [
      [10, 'playAction'],
      [1010, 'stopAction'],
      [1510, 'updateAction', { data: { text: 'BAD' } }],
      [1610, 'updateAction', { data: { hold: 2000 } }],
      [2010, 'playAction'],
    ],
    statuses: [200, 200, 400, 500, 200],
    refusedAt: 1510,
    refusal: 'No BAD render',
    failsAt: 1610,
    message: 'No render with a hold of 2000',
    value: 'Hello/2000',
    before: [300, 1200, 1600],
    after: [1610, 1700, 2500],
    end: 3000,
  },
  {
    // The update at 1210 retakes: the takeout 1210-1610, then the take of
    // the data. prepare() fails at the update, where the takeout starts.
    what: 'prepare(), a retake: fails at the update, where its takeout starts',
    fails: 'prepare',
    retake: true,
    list: [
      [10, 'playAction'],
      [610, 'updateAction', { data: { text: 'BAD' } }],
      [1210, 'updateAction', { data: { hold: 2000 } }],
    ],
    statuses: [200, 400, 500],
    refusedAt: 610,
    refusal: 'No BAD',
    failsAt: 1210,
    message: 'No hold of 2000',
    value: 'Hello/2000',
    before: [300, 700, 1200],
    after: [1210, 1500, 2000],
    end: 2500,
  },
  {
    // render() throws where the retake renders the data, once its takeout
    // has run.
    what: 'render(), a retake: fails once the takeout has run',
    fails: 'render',
    retake: true,
    list: [
      [10, 'playAction'],
      [610, 'updateAction', { data: { text: 'BAD' } }],
      [1210, 'updateAction', { data: { hold: 2000 } }],
    ],
    statuses: [200, 400, 500],
    refusedAt: 610,
    refusal: 'No BAD',
    failsAt: 1610,
    message: 'No render with a hold of 2000',
    value: 'Hello/2000',
    before: [300, 1300, 1600],
    after: [1610, 1800, 2200],
    end: 2500,
  },
];

type G = Awaited<ReturnType<typeof exportOf>>;

/** A graphic for export in `mode`, planned whole or in stretches. */
const graphicOf = async (
  hooks: O['hooks'],
  list: Step[],
  mode: (typeof MODES)[number],
  planning: (typeof PLANNING)[number],
  drops: unknown[]
) =>
  exportOf(
    {
      hooks,
      characteristics: planning === 'whole' ? { v_tempoPlanning: 'whole' } : {},
    },
    list.map(([t, type, params]) => at(t, type, params)),
    mode,
    drops
  );

describe('merged data only the walk reaches, whose prepare() or render() throws (item 176)', () => {
  test.each(cases)(
    '$what',
    async ({
      fails,
      retake,
      list,
      statuses,
      refusedAt,
      refusal,
      failsAt,
      message,
      value,
      before,
      after,
      end,
    }) => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const make = retake ? retaking : failing;
      const live = await liveFrames(make(fails), list, end);
      expect(live.statuses).toEqual(statuses);
      for (const mode of MODES) {
        for (const planning of PLANNING) {
          const prepares: string[] = [];
          const hooks = make(fails, prepares);
          const drops: unknown[] = [];
          const seekOn = (g: G) => async (t: number) => {
            const answer = await g.nrt.graphic.goToTime({ timestamp: t });
            const where = `${mode ?? 'on'}, ${planning}: goToTime(${t})`;
            if (t < failsAt) {
              expect(answer, where).toEqual(
                t < refusedAt
                  ? { statusCode: 200 }
                  : { statusCode: 400, statusMessage: refusal }
              );
              const want = live.want(t);
              expect(want, `live's frame at ${t}`).toBeDefined();
              expect(g.nrt.styles(), where).toBe(want);
            } else {
              expect(answer, where).toMatchObject({ statusCode: 500 });
              expect(
                (answer as { statusMessage?: string }).statusMessage,
                where
              ).toBe(message);
            }
          };
          // A fresh graphic's first seek, on each side.
          for (const t of [...before, ...after]) {
            await seekOn(await graphicOf(hooks, list, mode, planning, drops))(
              t
            );
          }
          // Back and forth across the failure on one graphic.
          for (const order of [
            [before[0]!, after[1]!, before[0]!, before.at(-1)!, after[0]!],
            [after.at(-1)!, before.at(-1)!, after[0]!, before[1]!],
          ]) {
            const seek = seekOn(
              await graphicOf(hooks, list, mode, planning, drops)
            );
            for (const t of order) await seek(t);
          }
          expect(drops, `${mode ?? 'on'}, ${planning}: drops`).toEqual([]);
          if (fails === 'prepare') {
            // The seek after one that failed prepares it again.
            const seek = seekOn(
              await graphicOf(hooks, list, mode, planning, drops)
            );
            await seek(after[0]!);
            const count = prepares.filter((p) => p === value).length;
            await seek(before[0]!);
            expect(
              prepares.filter((p) => p === value).length,
              `${mode ?? 'on'}, ${planning}: prepared again`
            ).toBe(count + 1);
          }
        }
      }
      errors.mockRestore();
    }
  );

  test('in stretches: a stretch planned on from a candidate meets it first, and prepares it', async () => {
    // B's update at 610 and C's at 1010 are on-air candidates (their in()
    // starts at 810 and 1210): the first stretch, for 900, ends at C's, and
    // its build starts at B's. BAD is refused at 1610; the update at 2210
    // shows C with a hold of 2000. The seek for 1900 plans on from the
    // candidate, meets that data, prepares it (and it fails), rolls back
    // what it found except that, and plans again from the load, which
    // stops at 2210, after 1900. The seek for 2800 then reaches the kept
    // plan's failure; the seeks after it plan from the load.
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const list: Step[] = [
      [10, 'playAction'],
      [610, 'updateAction', { data: { text: 'B' } }],
      [1010, 'updateAction', { data: { text: 'C' } }],
      [1610, 'updateAction', { data: { text: 'BAD' } }],
      [2210, 'updateAction', { data: { hold: 2000 } }],
    ];
    const live = await liveFrames(failing('prepare'), list, 3000);
    expect(live.statuses).toEqual([200, 200, 200, 400, 500]);
    for (const mode of MODES) {
      const prepares: string[] = [];
      const drops: unknown[] = [];
      const g = await graphicOf(
        failing('prepare', prepares),
        list,
        mode,
        'stretches',
        drops
      );
      for (const [t, answer] of [
        [900, { statusCode: 200 }],
        [1900, { statusCode: 400, statusMessage: 'No BAD' }],
        [2800, { statusCode: 500, statusMessage: 'No hold of 2000' }],
        [1900, { statusCode: 400, statusMessage: 'No BAD' }],
        [2200, { statusCode: 400, statusMessage: 'No BAD' }],
        [2210, { statusCode: 500, statusMessage: 'No hold of 2000' }],
        [900, { statusCode: 200 }],
      ] as const) {
        const where = `${mode ?? 'on'}: goToTime(${t})`;
        expect(await g.nrt.graphic.goToTime({ timestamp: t }), where).toEqual(
          answer
        );
        if (answer.statusCode !== 500) {
          expect(g.nrt.styles(), where).toBe(live.want(t));
        }
      }
      expect(drops, `${mode ?? 'on'}: drops`).toEqual([]);
      expect(prepares.filter((p) => p === 'C/2000').length).toBeGreaterThan(0);
    }
    errors.mockRestore();
  });

  test('in stretches: data found failing by a round from the load, met first by a stretch planned on from a candidate', async () => {
    // BAD refused at 610; the updates at 1010 and 1610 show Hello with a
    // hold of 1500 and 1600, which only the walk reaches, and are on-air
    // candidates (their in() starts at 1210 and 1810); the update at 2210
    // a hold of 2000, which fails. The first round from the load, for
    // 1300, meets all three before they are prepared and notes the last
    // failing; the next one ends at the candidate at 1810, and the build
    // starts at the one at 1210. The custom action at 2010 makes the seek
    // for 2100 plan on from that candidate, and meet the failing data past
    // it: the fallback rolls back what it found and plans from the load,
    // which stops at 2210, after 2100. The seek for 2800 then reaches the
    // kept plan's failure.
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const list: Step[] = [
      [10, 'playAction'],
      [610, 'updateAction', { data: { text: 'BAD' } }],
      [1010, 'updateAction', { data: { hold: 1500 } }],
      [1610, 'updateAction', { data: { hold: 1600 } }],
      [2010, 'customAction', { id: 'flash' }],
      [2210, 'updateAction', { data: { hold: 2000 } }],
    ];
    const live = await liveFrames(failing('prepare'), list, 3000);
    expect(live.statuses).toEqual([200, 400, 200, 200, 200, 500]);
    for (const mode of MODES) {
      const drops: unknown[] = [];
      const g = await graphicOf(
        failing('prepare'),
        list,
        mode,
        'stretches',
        drops
      );
      for (const [t, answer] of [
        [1300, { statusCode: 400, statusMessage: 'No BAD' }],
        [2100, { statusCode: 400, statusMessage: 'No BAD' }],
        [2800, { statusCode: 500, statusMessage: 'No hold of 2000' }],
        [1900, { statusCode: 400, statusMessage: 'No BAD' }],
        [2200, { statusCode: 400, statusMessage: 'No BAD' }],
        [2210, { statusCode: 500, statusMessage: 'No hold of 2000' }],
        [300, { statusCode: 200 }],
      ] as const) {
        const where = `${mode ?? 'on'}: goToTime(${t})`;
        expect(await g.nrt.graphic.goToTime({ timestamp: t }), where).toEqual(
          answer
        );
        if (answer.statusCode !== 500) {
          expect(g.nrt.styles(), where).toBe(live.want(t));
        }
      }
      expect(drops, `${mode ?? 'on'}: drops`).toEqual([]);
    }
    errors.mockRestore();
  });
});
