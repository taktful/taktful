import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// The whole set on one screen: the logo top right, the lower third
// and the ticker below.
test('lower third, ticker and logo on air together', async ({ page }) => {
  const logo = await mount(page, 'logo');
  await page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });
  const lowerThird = await mount(page, 'lower-third', { append: true });
  const ticker = await mount(page, 'ticker', {
    append: true,
    data: { speed: 20 },
  });
  for (const g of [logo, lowerThird, ticker]) {
    await g.play({ skipAnimation: true });
  }
  // The crawl moves, so its window is masked.
  await expect(page).toHaveScreenshot('all-on-air.png', {
    mask: [page.locator('.window')],
  });
});
