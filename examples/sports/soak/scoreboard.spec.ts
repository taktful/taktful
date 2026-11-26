import { minutes, seconds, seeded, soakTest, soakUntil } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import { test } from '@playwright/test';

// A match on air for 3 hours: the score bug taken at the start and left on.
// A goal every 30-120 s, alternating teams at random, with a celebration
// 1 s after a third of them; the period as a match has it (half time at
// 45 min, second half at 60, extra time at 105, penalties at 140); the
// period row stepped away and back every 10 minutes.
const random = seeded(1);
const until = soakUntil(minutes(180));
const actions: TimedAction[] = [
  [seconds(2), 'playAction'],
  [seconds(4), 'playAction'],
];
const periods: [number, string][] = [
  [minutes(45), 'ht'],
  [minutes(60), '2h'],
  [minutes(105), 'et'],
  [minutes(140), 'pen'],
];
for (const [at, period] of periods) {
  actions.push([at, 'updateAction', { data: { period } }]);
}
for (let at = minutes(10); at < until; at += minutes(10)) {
  actions.push([at + seconds(20), 'playAction', { delta: -1 }]);
  actions.push([at + seconds(35), 'playAction', { delta: 1 }]);
}
const score = { home: 0, away: 0 };
for (let at = seconds(30); at < until;) {
  const team = random() < 0.5 ? 'home' : 'away';
  score[team] = (score[team] + 1) % 100;
  actions.push([
    at,
    'updateAction',
    {
      data:
        team === 'home' ? { homeScore: score.home } : { awayScore: score.away },
    },
  ]);
  if (random() < 1 / 3) {
    actions.push([
      at + 1000,
      'customAction',
      { id: 'celebrate', payload: { team } },
    ]);
  }
  at += Math.round(seconds(30) + random() * seconds(90));
}
// At least 1 s between actions: one that comes sooner (a goal on a step)
// moves later.
actions.sort((a, b) => a[0] - b[0]);
for (let i = 1; i < actions.length; i++) {
  if (actions[i]![0] < actions[i - 1]![0] + 1000) {
    actions[i]![0] = actions[i - 1]![0] + 1000;
  }
}

soakTest(test, {
  name: 'scoreboard',
  graphic: 'scoreboard',
  actions,
  until,
  onAir: true,
});
