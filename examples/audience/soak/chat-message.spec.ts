import { minutes, seconds, seeded, soakTest, soakUntil } from 'taktful/soak';
import type { TimedAction } from 'taktful/testing';
import { test } from '@playwright/test';

// Chat messages on air for 3 hours: a new message every 10-30 s, each a
// retake (the graphic has no in-place update) whose render makes new
// elements for the message.
const random = seeded(5);
const until = soakUntil(minutes(180));
const names = ['Sam', 'Alex', 'Kim', 'Robin', 'Jo', 'Ola', 'Kari'];
const actions: TimedAction[] = [[seconds(2), 'playAction']];
let n = 0;
for (
  let at = seconds(15);
  at < until;
  at += Math.round(seconds(10) + random() * seconds(20))
) {
  n++;
  actions.push([
    at,
    'updateAction',
    {
      data: {
        name: names[n % names.length],
        text: `Message number ${n} from the chat, go team!`,
      },
    },
  ]);
}

soakTest(test, {
  name: 'chat-message',
  graphic: 'chat-message',
  actions,
  until,
});
