import { ografLiveEqualsExport, type TimedAction } from 'taktful/testing';
import { expect, test } from '@playwright/test';
import { madeUpSheet } from '../src/shared/contest.ts';

// Played live on a clock the test moves, then drawn in non-real time from
// the same schedule: every frame the same.

const juryEnd = madeUpSheet().juries.length * 3;
const reveal = (n: number) => ({ data: { reveal: n } });

// The juries: the first jury's 1 to 10 cut short by its 12, added up (the
// rows move), the second jury straight to added up, a jump of ten juries,
// a takeout cut short by a play, and a step off air.
ografLiveEqualsExport(test, expect, 'scoreboard', {
  title: 'the juries',
  actions: [
    [1010, 'playAction'],
    [2610, 'updateAction', reveal(1)],
    [3210, 'updateAction', reveal(2)],
    [4510, 'updateAction', reveal(3)],
    [6010, 'updateAction', reveal(6)],
    [7510, 'updateAction', reveal(36)],
    [9010, 'stopAction'],
    [9210, 'playAction'],
    [11_010, 'stopAction'],
    [11_610, 'updateAction', reveal(37)],
  ],
  until: 12_500,
});

// The televote: from the board after the juries, a row lit and its points,
// added up and moved, the next lit while the move runs, a step back, and
// the last steps to the winner, whose pulse ends at about 10 800 ms.
const televote: TimedAction[] = [
  [1010, 'playAction'],
  [2610, 'updateAction', reveal(juryEnd + 1)],
  [3610, 'updateAction', reveal(juryEnd + 2)],
  [4010, 'updateAction', reveal(juryEnd + 3)],
  [5210, 'updateAction', reveal(juryEnd + 2)],
  [6210, 'updateAction', reveal(juryEnd + 49)],
  [7410, 'updateAction', reveal(juryEnd + 51)],
  [8410, 'updateAction', reveal(juryEnd + 52)],
];
ografLiveEqualsExport(test, expect, 'scoreboard', {
  title: 'the televote',
  data: { reveal: juryEnd },
  actions: televote,
  until: 11_500,
});

/**
 * `test`, with each test it makes expected to fail, and only with an error
 * matching `reason`: one that passes, or fails for another reason, goes red.
 */
const failingWith = (reason: RegExp): typeof test =>
  new Proxy(test, {
    apply(target, self, args: Parameters<typeof test>) {
      const [title, body] = args as unknown as [
        string,
        (fixtures: object, info: unknown) => Promise<void>,
      ];
      return target.fail(title, async ({ page }, info) => {
        try {
          await body({ page }, info);
        } catch (error) {
          if (reason.test(String((error as Error)?.message ?? error))) {
            throw error;
          }
        }
      });
    },
  });

// Stopped before the winner's pulse ends, the winner step never answers
// live. The helper says so at once, rather than waiting for the test's
// timeout.
ografLiveEqualsExport(
  failingWith(
    /"scoreboard": updateAction at 8410 ms was still running live at until \(10500 ms\)/
  ),
  expect,
  'scoreboard',
  {
    title: 'stopped before the last action ends',
    data: { reveal: juryEnd },
    actions: televote,
    until: 10_500,
    timeout: 60_000,
  }
);

// The running order: a new show in place, cut short by a shorter order,
// and a takeout.
ografLiveEqualsExport(test, expect, 'running-order', {
  actions: [
    [1010, 'playAction'],
    [2810, 'updateAction', { data: { show: 'Semi-final 1' } }],
    [
      3310,
      'updateAction',
      { data: { entries: [{ country: 'cz' }, { country: 'mt' }] } },
    ],
    [5010, 'stopAction'],
  ],
  until: 6000,
});

// The next act cutting the take short, only the song changing, a takeout
// cut short by a play.
ografLiveEqualsExport(test, expect, 'act', {
  actions: [
    [1010, 'playAction'],
    [
      1410,
      'updateAction',
      { data: { number: 2, country: 'es', artist: 'Luz' } },
    ],
    [2810, 'updateAction', { data: { song: 'Tierra' } }],
    [4010, 'stopAction'],
    [4210, 'playAction'],
    [5510, 'stopAction', { skipAnimation: true }],
  ],
  until: 6000,
});

// The shine crossing and letting go, cut short by the next country, and a
// new jury off air.
ografLiveEqualsExport(test, expect, 'twelve-points', {
  actions: [
    [1010, 'playAction'],
    [1810, 'updateAction', { data: { to: 'fi' } }],
    [3010, 'stopAction'],
    [3510, 'updateAction', { data: { from: 'cy', to: 'gr' } }],
    [3710, 'playAction'],
  ],
  until: 5500,
});

// The letters, from the middle out; a new message cutting the take short,
// another with no detail, a takeout.
ografLiveEqualsExport(test, expect, 'voting', {
  actions: [
    [1010, 'playAction'],
    [1510, 'updateAction', { data: { message: 'closing' } }],
    [3010, 'updateAction', { data: { message: 'closed', detail: '' } }],
    [4510, 'stopAction'],
  ],
  until: 5500,
});
