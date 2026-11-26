import { ografLiveEqualsExport } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// Played live on a clock the test moves, then drawn in non-real time from
// the same schedule: every frame the same.

// Steps: a take cut short by the step to the period, a new score rolling
// in place, a celebration cut short by another score, the step back, a
// takeout cut short by a play straight to step 1, a skipped stop and a new
// period off air.
ografLiveEqualsExport(test, expect, 'scoreboard', {
  actions: [
    [1010, 'playAction'],
    [1410, 'playAction'],
    [2510, 'updateAction', { data: { homeScore: 1 } }],
    [3510, 'customAction', { id: 'celebrate', payload: { team: 'home' } }],
    [3910, 'updateAction', { data: { awayScore: 1, period: 'ht' } }],
    [4810, 'playAction', { delta: -1 }],
    [5510, 'stopAction'],
    [5710, 'playAction', { goto: 1 }],
    [7010, 'stopAction', { skipAnimation: true }],
    [7210, 'updateAction', { data: { period: '2h' } }],
  ],
  until: 8000,
});

// The headline letter by letter, a new headline cutting the take short
// (in place), another scorer, a takeout cut short by a play, and a new
// headline off air.
ografLiveEqualsExport(test, expect, 'goal', {
  actions: [
    [1010, 'playAction'],
    [1310, 'updateAction', { data: { headline: 'MÅL!' } }],
    [2510, 'updateAction', { data: { scorer: 'B. Striker', minute: 88 } }],
    [3510, 'stopAction'],
    [3710, 'playAction'],
    [5010, 'stopAction'],
    [5510, 'updateAction', { data: { headline: 'GOAL!!' } }],
  ],
  until: 6500,
});

// The countdown on tempo: a label update going on with the count, a second
// 0.7 s later, a new duration starting it again, a label update after the
// new count reached 0:00, and a stop.
ografLiveEqualsExport(test, expect, 'countdown', {
  data: { duration: 10_000 },
  actions: [
    [1010, 'playAction'],
    [2010, 'updateAction', { data: { label: 'Hurry' } }],
    [2710, 'updateAction', { data: { label: 'Soon' } }],
    [3510, 'updateAction', { data: { duration: 2000 } }],
    [6010, 'updateAction', { data: { label: 'Now' } }],
    [7010, 'stopAction'],
  ],
  until: 8000,
});
