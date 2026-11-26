import { minutes, seconds, seeded, soakTest, soakUntil } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import { test } from '@playwright/test';

// The ticker on air for 3 hours, crawling all the time, with new headlines
// (five to eight of them) every 2-5 minutes, rendered in place; the label
// changed with every fifth update.
const random = seeded(2);
const until = soakUntil(minutes(180));
const actions: TimedAction[] = [[seconds(2), 'playAction']];
let n = 0;
for (
  let at = minutes(2);
  at < until;
  at += Math.round(minutes(2) + random() * minutes(3))
) {
  n++;
  const items = Array.from(
    { length: 5 + Math.floor(random() * 4) },
    (_, i) => `Headline ${n}.${i + 1}: something happened somewhere today`
  );
  actions.push([
    at,
    'updateAction',
    {
      data:
        n % 5 === 0
          ? { items, label: n % 10 ? 'Breaking' : 'Latest' }
          : { items },
    },
  ]);
}

soakTest(test, {
  name: 'ticker',
  graphic: 'ticker',
  actions,
  until,
  onAir: true,
});
