import { ografLiveEqualsExport } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// Played live on a clock the test moves, then drawn in non-real time from
// the same schedule: every frame the same. Each schedule cuts animations
// short, as an operator does, and lets the loops run through updates.

// The ripple and the morph cut short by a new title, the emblem turning
// on through it, a takeout cut short by a play, and a new title off air.
ografLiveEqualsExport(test, expect, 'opener', {
  actions: [
    [1010, 'playAction'],
    [1810, 'updateAction', { data: { title: 'Nightly' } }],
    [3810, 'updateAction', { data: { subtitle: 'BACK AFTER THE BREAK' } }],
    [5510, 'stopAction'],
    [5910, 'playAction'],
    [8010, 'stopAction'],
    [9210, 'updateAction', { data: { title: 'Late Edition' } }],
  ],
  until: 10_000,
});

// The tag's spring and shake cut short by a new headline, a recolour on
// air, a skipped stop and new text off air.
ografLiveEqualsExport(test, expect, 'breaking', {
  actions: [
    [1010, 'playAction'],
    [1510, 'updateAction', { data: { headline: 'BRIDGE REOPENS' } }],
    [3510, 'updateAction', { data: { accent: '#2563eb', detail: '' } }],
    [5010, 'stopAction', { skipAnimation: true }],
    [5310, 'updateAction', { data: { label: 'LIVE' } }],
    [5810, 'playAction'],
  ],
  until: 8000,
});

// The arrow halfway when the route changes, then another route once it
// has arrived, a takeout cut short by a play.
ografLiveEqualsExport(test, expect, 'route', {
  actions: [
    [1010, 'playAction'],
    [2210, 'updateAction', { data: { route: 'mountain' } }],
    [6010, 'updateAction', { data: { route: 'city', title: 'Stage 9' } }],
    [9010, 'stopAction'],
    [9210, 'playAction'],
  ],
  until: 13_000,
});

// The confetti in the air when a new name drops in and throws it again,
// a takeout cut short by a play, and a skipped play.
ografLiveEqualsExport(test, expect, 'winner', {
  actions: [
    [1010, 'playAction'],
    [1810, 'updateAction', { data: { name: 'Ola Nordmann' } }],
    [5510, 'stopAction'],
    [5810, 'playAction'],
    [9010, 'stopAction', { skipAnimation: true }],
    [9510, 'playAction', { skipAnimation: true }],
  ],
  until: 11_000,
});
