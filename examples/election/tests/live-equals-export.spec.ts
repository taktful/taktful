import { ografLiveEqualsExport } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// Played live on a clock the test moves, then drawn in non-real time from
// the same schedule: every frame the same.

const parties = [
  { short: 'SF', name: 'Social Front', color: '#ef3e4a', seats: 48 },
  { short: 'GW', name: 'Green Wave', color: '#1fb57a', seats: 14 },
  { short: 'LF', name: 'Liberal Forum', color: '#f5a524', seats: 11 },
  { short: 'RL', name: 'Rural League', color: '#9b7bf7', seats: 22 },
  { short: 'MU', name: 'Moderate Union', color: '#3a7bf6', seats: 45 },
  { short: 'NB', name: 'Northern Bloc', color: '#17bfd3', seats: 29 },
];
const seats = (...counts: number[]) =>
  parties.map((p, i) => ({ ...p, seats: counts[i]! }));

// Seats declared as the night goes on: a take with half of them, a count
// cutting the take short, a coalition, a count cutting the coalition
// short, a takeout cut short by a play, and a count off air.
ografLiveEqualsExport(test, expect, 'seats', {
  data: { parties: seats(20, 6, 5, 10, 22, 14) },
  actions: [
    [1010, 'playAction'],
    [1810, 'updateAction', { data: { parties: seats(40, 12, 9, 18, 38, 24) } }],
    [
      3510,
      'customAction',
      { id: 'coalition', payload: { parties: 'SF,GW,RL' } },
    ],
    [
      5010,
      'updateAction',
      { data: { parties: seats(48, 14, 11, 22, 45, 29) } },
    ],
    [6510, 'stopAction'],
    [6810, 'playAction'],
    [8810, 'stopAction', { skipAnimation: true }],
    [
      9010,
      'updateAction',
      { data: { parties: seats(50, 14, 11, 22, 43, 29) } },
    ],
  ],
  until: 10_000,
});

// The shares: a take cut short by the step to the change, a new count in
// place, a second cutting the first short, the step back, and a stop.
const shares = (sf: number, mu: number) => ({
  parties: [
    {
      short: 'SF',
      name: 'Social Front',
      color: '#ef3e4a',
      share: sf,
      previous: 24.3,
    },
    {
      short: 'GW',
      name: 'Green Wave',
      color: '#1fb57a',
      share: 8.4,
      previous: 7.1,
    },
    {
      short: 'MU',
      name: 'Moderate Union',
      color: '#3a7bf6',
      share: mu,
      previous: 27.5,
    },
  ],
});
ografLiveEqualsExport(test, expect, 'results', {
  data: shares(27.8, 25.9),
  actions: [
    [1010, 'playAction'],
    [1810, 'playAction'],
    [3510, 'updateAction', { data: shares(29.1, 24.2) }],
    [
      3910,
      'updateAction',
      { data: { ...shares(26.4, 27.9), subtitle: 'Final' } },
    ],
    [5010, 'playAction', { delta: -1 }],
    [5810, 'stopAction'],
  ],
  until: 7000,
});

// The needle: a take, a swing to the other side, another cutting it short
// on the same side, and a stop.
ografLiveEqualsExport(test, expect, 'swingometer', {
  actions: [
    [1010, 'playAction'],
    [3510, 'updateAction', { data: { swing: -4.6 } }],
    [4210, 'updateAction', { data: { swing: -7.3 } }],
    [6510, 'stopAction'],
  ],
  until: 7500,
});

// The tag with its loop: a count, the count final (the loop stops), back
// to a live count (the loop again), and a stop.
ografLiveEqualsExport(test, expect, 'counted', {
  actions: [
    [1010, 'playAction'],
    [2510, 'updateAction', { data: { counted: 88.2 } }],
    [3510, 'updateAction', { data: { counted: 100 } }],
    [4510, 'updateAction', { data: { counted: 99.9, time: '23:58' } }],
    [5510, 'stopAction'],
  ],
  until: 6500,
});
