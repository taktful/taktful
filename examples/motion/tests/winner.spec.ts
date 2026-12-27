import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';
import { backdrop, played } from './frames.ts';

ografConformance(test, expect, 'winner', {
  updateData: { name: 'Ola Nordmann', detail: '9,102 votes · 30 %' },
});

test.describe('winner', () => {
  test('on air, and back to rest', async ({ page }) => {
    const g = await mount(page, 'winner');
    await backdrop(page);
    await g.play({ skipAnimation: true });
    // The confetti has fallen and faded.
    expect(await g.opacity('.burst i')).toBe(0);
    await g.stop();
    expect(await g.opacity('.winner')).toBe(0);
  });

  test('frames: the burst, the bounce, on air', async ({ page }) => {
    const g = await played(page, 'winner');
    // The confetti thrown up, the first letters landing.
    await g.goToTime(700);
    await expect(page).toHaveScreenshot('winner-at-700ms.png');
    // The confetti falling, the last letters squashed on a bounce.
    await g.goToTime(1300);
    await expect(page).toHaveScreenshot('winner-at-1300ms.png');
    await g.goToTime(4000);
    await expect(page).toHaveScreenshot('winner-on-air.png');
  });
});
