import { minutes, seconds, seeded, soakTest } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import { test } from '@playwright/test';
import { inOrder, revealSteps, revealTimes, until } from './final.ts';

// The results board on air the whole run, taken at 0:00:02, through the
// voting reveal again and again: `reveal` raised one step at a time at a
// final's pace (revealTimes in final.ts: about a minute per jury's three
// steps, the televote's two steps per finalist in about 15 s), the first
// step at 0:01. After the winner, held 3 minutes, the board goes back to
// `reveal: 0` in place, and the next reveal starts a minute later: about
// 44 minutes a reveal. The board's data has no window content (the window
// is a hole for the vision mixer's picture), so nothing else changes.
const random = seeded(8);
const actions: TimedAction[] = [[seconds(2), 'playAction']];
for (let start = minutes(1); start < until;) {
  const times = revealTimes(random);
  times.forEach((t, i) =>
    actions.push([start + t, 'updateAction', { data: { reveal: i + 1 } }])
  );
  const won = start + times.at(-1)!;
  actions.push([won + minutes(3), 'updateAction', { data: { reveal: 0 } }]);
  start = won + minutes(4);
}
if (revealSteps !== 163) throw new Error(`${revealSteps} steps, not 163`);

soakTest(test, {
  name: 'song-contest-scoreboard',
  graphic: 'scoreboard',
  actions: inOrder(actions),
  until,
  onAir: true,
});
