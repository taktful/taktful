import { seeded } from 'taktful/soak';
import { ografLiveEqualsExport, type TimedAction } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// Played live on a clock the test moves, then drawn in non-real time from
// the same schedule: every frame the same.

// A take cut short by a new message (a retake), a takeout cut short by a
// play, a new text size, a skipped stop and a new message off air.
ografLiveEqualsExport(test, expect, 'chat-message', {
  actions: [
    [1010, 'playAction'],
    [1410, 'updateAction', { data: { name: 'Sam', text: 'Go team!' } }],
    [3510, 'stopAction'],
    [3710, 'playAction'],
    [4810, 'updateAction', { data: { fontSize: 40 } }],
    [6610, 'stopAction', { skipAnimation: true }],
    [6810, 'updateAction', { data: { text: 'Off air' } }],
  ],
  until: 7500,
});

const tally = (anna: number, ben: number, chloe: number) => ({
  data: {
    alternatives: [
      { text: 'Anna', percentage: anna },
      { text: 'Ben', percentage: ben },
      { text: 'Chloe', percentage: chloe },
    ],
  },
});

// The bars: a new tally moving them in place, cut short by another; a new
// question (a retake, with two rows instead of three); a takeout cut short
// by a play.
ografLiveEqualsExport(test, expect, 'poll-result', {
  actions: [
    [1010, 'playAction'],
    [2810, 'updateAction', tally(20, 70, 10)],
    [3110, 'updateAction', tally(40, 40, 20)],
    [
      4510,
      'updateAction',
      {
        data: {
          question: 'Who scores next?',
          alternatives: [
            { text: 'Yes', percentage: 64 },
            { text: 'No', percentage: 36 },
          ],
        },
      },
    ],
    [7010, 'stopAction'],
    [7210, 'playAction'],
  ],
  until: 9000,
});

// Out by itself after its hold: a take cut short by an update (a retake),
// so the deadline counts from the cut and the auto-out waits for the
// retake; two updates past the deadline, the second cutting the first
// short, out at the end of the second; played again on air (out and in
// again, with a new hold); a take cut short by a stop.
ografLiveEqualsExport(test, expect, 'poll-tag', {
  data: { hold: 1000 },
  actions: [
    [1010, 'playAction'],
    [1210, 'updateAction', { data: { question: 'Who scores next?' } }],
    [3510, 'playAction'],
    [5210, 'updateAction', { data: { question: 'Who wins the cup?' } }],
    [5410, 'updateAction', { data: { question: 'Who wins the league?' } }],
    [7510, 'playAction'],
    [8310, 'playAction'],
    [9010, 'stopAction'],
  ],
  until: 10_000,
});

// The soak schedules (soak/*.spec.ts), their gaps scaled down to fit a few
// cycles: each export frame equals live and a build from the load, with
// seeks back across rest states and retakes, into the gaps, in random order,
// and first seeks, and no seek drops (docs/pages/tempo-graphics.html, "The
// render contract").
{
  const random = seeded(5);
  const names = ['Sam', 'Alex', 'Kim', 'Robin', 'Jo', 'Ola', 'Kari'];
  const actions: TimedAction[] = [[2010, 'playAction']];
  let n = 0;
  for (
    let at = 4010;
    at < 20_000;
    at += 20 * Math.round(100 + random() * 100)
  ) {
    n++;
    actions.push([
      at,
      'updateAction',
      {
        data: {
          name: names[n % names.length],
          text: `Message number ${n} from the chat, go team!`,
        },
      },
    ]);
  }
  ografLiveEqualsExport(test, expect, 'chat-message', {
    title: 'the soak schedule, scaled down',
    actions,
    until: actions.at(-1)![0] + 2500,
    fromLoad: true,
    minCandidates: n,
    timeout: 300_000,
  });
}
{
  const random = seeded(4);
  const actions: TimedAction[] = [];
  let n = 0;
  for (
    let at = 1010;
    at < 20_000;
    at += 20 * Math.round(200 + random() * 150)
  ) {
    n++;
    actions.push([
      at,
      'updateAction',
      { data: { question: `Question ${n}?` } },
    ]);
    actions.push([at + 500, 'playAction']);
    actions.push([
      at + 500 + 20 * Math.round(30 + random() * 30),
      'updateAction',
      { data: { question: `Question ${n}, corrected?` } },
    ]);
  }
  ografLiveEqualsExport(test, expect, 'poll-tag', {
    title: 'the soak schedule, scaled down',
    data: { hold: 1500 },
    actions,
    until: actions.at(-1)![0] + 2500,
    fromLoad: true,
    minCandidates: n - 1,
    timeout: 300_000,
  });
}
