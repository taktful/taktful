import { ografLiveEqualsExport } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// Played live on a clock the test moves, then drawn in non-real time from
// the same schedule: every frame the same. For the two ways animated with
// tempo: the class around the controller, and the protocol by hand, whose
// non-real time places the animations on a program itself. With a custom
// action neither declares during the take (refused before it is queued, so
// it cuts nothing short), a take cut short by an update (a retake), a
// takeout cut short by a play, a recolour cutting a retake short, a skipped
// stop and new text off air.
for (const id of ['text-box-class', 'text-box-by-hand']) {
  ografLiveEqualsExport(test, expect, id, {
    actions: [
      [1010, 'playAction'],
      [1110, 'customAction', { id: 'flash', payload: null }],
      [1310, 'updateAction', { data: { text: 'Second' } }],
      [2610, 'stopAction'],
      [2810, 'playAction'],
      [3810, 'updateAction', { data: { color: '#ff3355' } }],
      [4010, 'updateAction', { data: { text: 'Third' } }],
      [5010, 'stopAction', { skipAnimation: true }],
      [5310, 'updateAction', { data: { text: 'Off air' } }],
    ],
    until: 6000,
    statuses: [200, 400, 200, 200, 200, 200, 200, 200, 200],
  });
}
