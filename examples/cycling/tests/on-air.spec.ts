import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

test('the breakaway on the final climb', async ({ page }) => {
  const group = await mount(page, 'breakaway');
  const climb = await mount(page, 'climb', { append: true });
  await page.addStyleTag({
    content: 'html, body { background: #587480 !important; }',
  });
  await group.play({ goto: 1, skipAnimation: true });
  await climb.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('final-climb.png');
});
