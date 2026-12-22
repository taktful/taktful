import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// Election night on one screen: the shares along the bottom, the count in
// the top-right corner.
test('results and counted on air together', async ({ page }) => {
  const results = await mount(page, 'results');
  await page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });
  // In non-real time, so the live light is at the same point every run.
  const counted = await mount(page, 'counted', {
    append: true,
    renderType: 'non-realtime',
  });
  await counted.schedule([
    { timestamp: 0, action: { type: 'playAction', params: {} } },
  ]);
  await counted.goToTime(1500);
  await results.play({ goto: 1, skipAnimation: true });
  await expect(page).toHaveScreenshot('all-on-air.png');
});
