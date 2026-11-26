import { soakTest } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import { test } from '@playwright/test';
import { inOrder, shows, until } from './final.ts';

// The running order in every show (final.ts): at the start, after the 13th
// act and as a recap after the last, taken in and out with the same data:
// 3 a show, 6 actions.
const actions: TimedAction[] = shows().flatMap((show) =>
  show.runningOrder.flatMap(([take, out]): TimedAction[] => [
    [take, 'playAction'],
    [out, 'stopAction'],
  ])
);

soakTest(test, {
  name: 'song-contest-running-order',
  graphic: 'running-order',
  actions: inOrder(actions),
  until,
});
