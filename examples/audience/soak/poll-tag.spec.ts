import { minutes, seconds, seeded, soakTest, soakUntil } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import { test } from '@playwright/test';

// A poll tag (stepCount 0, the default 8 s hold) for 3 hours: played every
// 30-90 s with a new question, the question corrected 2-4 s into the hold
// (in place, keeping the deadline), out by itself.
const random = seeded(4);
const until = soakUntil(minutes(180));
const actions: TimedAction[] = [];
let n = 0;
for (
  let at = seconds(5);
  at < until - seconds(30);
  at += Math.round(seconds(30) + random() * seconds(60))
) {
  n++;
  actions.push([at, 'updateAction', { data: { question: `Question ${n}?` } }]);
  actions.push([at + 500, 'playAction']);
  actions.push([
    at + 500 + Math.round(seconds(2) + random() * seconds(2)),
    'updateAction',
    { data: { question: `Question ${n}, corrected?` } },
  ]);
}

// Dense frames through the hold and the auto-out after it.
soakTest(test, {
  name: 'poll-tag',
  graphic: 'poll-tag',
  actions,
  until,
  dense: seconds(11),
});
