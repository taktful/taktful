import { ografLiveEqualsExport } from 'taktful/testing';
import { expect, test } from '@playwright/test';

ografLiveEqualsExport(test, expect, 'stage', {
  actions: [
    [510, 'playAction'],
    [1910, 'updateAction', { data: { stage: 9, finish: 'Alpe d’Huez' } }],
    [2710, 'stopAction'],
  ],
  until: 3400,
});

ografLiveEqualsExport(test, expect, 'breakaway', {
  actions: [
    [510, 'playAction'],
    [1210, 'playAction'],
    [1910, 'updateAction', { data: { lead: 58 } }],
    [2410, 'playAction', { delta: -1 }],
    [2910, 'stopAction'],
    [3410, 'playAction', { goto: 1 }],
  ],
  until: 4600,
});

ografLiveEqualsExport(test, expect, 'climb', {
  actions: [
    [510, 'playAction'],
    [1610, 'updateAction', { data: { remaining: 2 } }],
    [1910, 'updateAction', { data: { remaining: 1.5 } }],
    [
      2710,
      'updateAction',
      { data: { remaining: 0, grades: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] } },
    ],
    [3510, 'stopAction'],
  ],
  until: 4100,
});
