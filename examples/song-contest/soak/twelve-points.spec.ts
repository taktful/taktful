import { seconds, seeded, soakTest } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import { test } from '@playwright/test';
import { inOrder, shows, until } from './final.ts';

// The twelve points of each jury in every show (final.ts): set off air 2 s
// after the jury's 1 to 10 points, played as its spokesperson gives the 12,
// held 6-9 s, out before the points are added up. 37 juries a show, 111
// actions.
const random = seeded(9);
const actions: TimedAction[] = shows().flatMap((show) =>
  show.juries.flatMap(({ from, to, points, twelve }): TimedAction[] => [
    [points + seconds(2), 'updateAction', { data: { points: 12, from, to } }],
    [twelve, 'playAction'],
    [twelve + Math.round(seconds(6) + random() * seconds(3)), 'stopAction'],
  ])
);

soakTest(test, {
  name: 'song-contest-twelve-points',
  graphic: 'twelve-points',
  actions: inOrder(actions),
  until,
});
