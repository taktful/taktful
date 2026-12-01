import { seeded } from 'taktful/soak';
import { ografLiveEqualsExport, type TimedAction } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// Played live on a clock the test moves, then drawn in non-real time from
// the same schedule: every frame the same.

// A take cut short by a new name (swapped in place), a retake for a new
// position, the highlight cutting the retake's take short, a takeout cut
// short by a play, a skipped stop and a new name off air.
ografLiveEqualsExport(test, expect, 'lower-third', {
  actions: [
    [1010, 'playAction'],
    [1410, 'updateAction', { data: { name: 'Sam Carter' } }],
    [2510, 'updateAction', { data: { position: 'center' } }],
    [3110, 'customAction', { id: 'highlight', payload: null }],
    [4510, 'stopAction'],
    [4710, 'playAction'],
    [6010, 'stopAction', { skipAnimation: true }],
    [6210, 'updateAction', { data: { name: 'Off air' } }],
  ],
  until: 7000,
});

// The logo, then none, then another: the data changes off air are export
// checkpoints, and a seek back into the period with no logo starts over
// there, over a page that has the other logo. The render removes `src`
// when there is no logo, so the frame is live's
// (docs/pages/tempo-graphics.html, "The render contract").
ografLiveEqualsExport(test, expect, 'lower-third', {
  title: 'a logo, none, another logo',
  actions: [
    [1010, 'playAction'],
    [2010, 'stopAction'],
    [2810, 'updateAction', { data: { logo: '' } }],
    [3010, 'playAction'],
    [4010, 'stopAction'],
    [4810, 'updateAction', { data: { logo: '/images/logo.svg' } }],
    [5010, 'playAction'],
  ],
  until: 6000,
});

// The crawl: placed at the take, placed again over new items when they
// render in place, let go of at the end of the takeout; a takeout cut
// short by a play.
ografLiveEqualsExport(test, expect, 'ticker', {
  actions: [
    [1010, 'playAction'],
    [2510, 'updateAction', { data: { items: ['One headline', 'Two'] } }],
    [4010, 'stopAction'],
    [4210, 'playAction'],
    [5010, 'updateAction', { data: { label: 'Now', speed: 300 } }],
  ],
  until: 6500,
});

// The soak schedule (soak/lower-third.spec.ts), its gaps scaled down to fit
// a few cycles: each export frame equals live and a build from the load,
// with seeks back across rest states, into the gaps after them, in random
// order, and first seeks, and no seek drops.
{
  const random = seeded(3);
  const actions: TimedAction[] = [];
  let n = 0;
  for (
    let at = 1010;
    at < 22_000;
    at += 20 * Math.round(300 + random() * 200)
  ) {
    n++;
    actions.push([
      at,
      'updateAction',
      { data: { name: `Guest Number ${n}`, title: `Expert on topic ${n}` } },
    ]);
    actions.push([at + 500, 'playAction']);
    actions.push([
      at + 500 + 20 * Math.round(100 + random() * 100),
      'stopAction',
    ]);
  }
  ografLiveEqualsExport(test, expect, 'lower-third', {
    title: 'the soak schedule, scaled down',
    actions,
    until: actions.at(-1)![0] + 2500,
    fromLoad: true,
    minCandidates: n,
    timeout: 300_000,
  });
}
