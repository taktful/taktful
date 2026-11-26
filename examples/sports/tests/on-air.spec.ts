import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// The match on one screen: the scoreboard top left, the countdown top
// right.
test('scoreboard and countdown on air together', async ({ page }) => {
  // Before the match: no score yet, the clock counting down to kick-off.
  const scoreboard = await mount(page, 'scoreboard');
  await page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });
  // In non-real time, so the clock shows the same time in every run: 50 s
  // to kick-off, 10 s after a minute's count started.
  const countdown = await mount(page, 'countdown', {
    append: true,
    renderType: 'non-realtime',
  });
  await countdown.schedule([
    { timestamp: 0, action: { type: 'playAction', params: {} } },
  ]);
  await countdown.goToTime(10_000);
  await scoreboard.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('all-on-air.png');
});
