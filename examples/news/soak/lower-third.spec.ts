import { minutes, seconds, seeded, soakTest, soakUntil } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import { test } from '@playwright/test';

// A news programme of 3 hours: a lower third taken in every 1-2 minutes,
// held 8-20 s, taken out, with a new name and title set off air before
// each take.
const random = seeded(3);
const until = soakUntil(minutes(180));
const actions: TimedAction[] = [];
let n = 0;
for (
  let at = seconds(5);
  at < until - seconds(30);
  at += Math.round(minutes(1) + random() * minutes(1))
) {
  n++;
  actions.push([
    at,
    'updateAction',
    { data: { name: `Guest Number ${n}`, title: `Expert on topic ${n}` } },
  ]);
  actions.push([at + 500, 'playAction']);
  actions.push([
    at + 500 + Math.round(seconds(8) + random() * seconds(12)),
    'stopAction',
  ]);
}

soakTest(test, { name: 'lower-third', graphic: 'lower-third', actions, until });
