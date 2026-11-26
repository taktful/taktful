import { soakTest } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import { test } from '@playwright/test';
import { inOrder, shows, until } from './final.ts';

// The voting messages of every show (final.ts): "Start voting now" with the
// first song and again after the last, "Last chance to vote", "Voting has
// closed". Each set off air 1 s before its take, held 10 s, out: 4 a show,
// 12 actions.
const actions: TimedAction[] = shows().flatMap((show) =>
  show.voting.flatMap(({ message, take, out }): TimedAction[] => [
    [take - 1000, 'updateAction', { data: { message } }],
    [take, 'playAction'],
    [out, 'stopAction'],
  ])
);

soakTest(test, {
  name: 'song-contest-voting',
  graphic: 'voting',
  actions: inOrder(actions),
  until,
});
