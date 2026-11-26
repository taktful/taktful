import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

ografConformance(test, expect, 'twelve-points', {
  updateData: { from: 'cy', to: 'gr' },
});

test('twelve points, and who gets them', async ({ page }) => {
  const g = await mount(page, 'twelve-points');
  await page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });
  await g.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('twelve-points.png');
  // The shine has crossed, and lets go of the pill: hidden again.
  expect(await g.opacity('.shine')).toBe(0);
});

test('one point is a point', async ({ page }) => {
  const g = await mount(page, 'twelve-points', {
    data: { points: 1, from: 'lu', to: 'fr' },
  });
  await g.play({ skipAnimation: true });
  expect(await g.text('.heading')).toBe('1 pointfrom Luxembourg');
  expect(await g.text('.pill .name')).toBe('France');
});
