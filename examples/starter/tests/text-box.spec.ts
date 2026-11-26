import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

ografConformance(test, expect, 'text-box', {
  updateData: { text: 'Updated' },
});

test('text-box on air', async ({ page }) => {
  const g = await mount(page, 'text-box', { data: { text: 'On air' } });
  await g.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('text-box.png');
});
