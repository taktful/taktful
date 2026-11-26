import { ografLiveEqualsExport } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// Played live on a clock the test moves, then drawn in non-real time from
// the same schedule: every frame the same. With a take cut short by an
// update (a retake), a takeout cut short by a play, a recolour, a skipped
// stop and new text off air.
ografLiveEqualsExport(test, expect, 'text-box', {
  actions: [
    [1010, 'playAction'],
    [1310, 'updateAction', { data: { text: 'Second' } }],
    [2610, 'stopAction'],
    [2810, 'playAction'],
    [3810, 'updateAction', { data: { color: '#ff3355' } }],
    [5010, 'stopAction', { skipAnimation: true }],
    [5310, 'updateAction', { data: { text: 'Off air' } }],
  ],
  until: 6000,
});
