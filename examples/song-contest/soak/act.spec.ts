import { soakTest } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import { test } from '@playwright/test';
import { credits, inOrder, shows, until } from './final.ts';

// The act's caption in every show (final.ts): the next act's number,
// country, artist and song set off air during its postcard, taken as the
// song starts, out when it ends. 26 acts a show, 78 actions.
const actions: TimedAction[] = shows().flatMap((show) =>
  show.acts.flatMap(({ number, country, set, take, out }): TimedAction[] => [
    [set, 'updateAction', { data: { number, country, ...credits(country) } }],
    [take, 'playAction'],
    [out, 'stopAction'],
  ])
);

soakTest(test, {
  name: 'song-contest-act',
  graphic: 'act',
  actions: inOrder(actions),
  until,
});
