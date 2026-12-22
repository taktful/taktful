import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';
import { backdrop, played } from './frames.ts';

ografConformance(test, expect, 'breaking', {
  updateData: { headline: 'BRIDGE OPENS AGAIN', detail: 'Traffic is back.' },
});

test.describe('breaking', () => {
  test('on air, and back to rest', async ({ page }) => {
    const g = await mount(page, 'breaking');
    await backdrop(page);
    await g.play({ skipAnimation: true });
    expect(await g.text('.headline')).toBe('STORM CLOSES THE BRIDGE');
    await g.stop();
    expect(await g.opacity('.breaking')).toBe(0);
  });

  test('frames: the slam, the scramble, on air', async ({ page }) => {
    const g = await played(page, 'breaking');
    // The tag overshooting on its spring, the headline still scrambled.
    await g.goToTime(450);
    await expect(page).toHaveScreenshot('breaking-at-450ms.png');
    // The detail half typed.
    await g.goToTime(1000);
    await expect(page).toHaveScreenshot('breaking-at-1000ms.png');
    await g.goToTime(2500);
    await expect(page).toHaveScreenshot('breaking-on-air.png');
  });

  test('the headline ends on the new text after an update', async ({
    page,
  }) => {
    const g = await mount(page, 'breaking');
    await g.play({ skipAnimation: true });
    expect(
      await g.update({ headline: 'FERRIES CANCELLED', detail: 'Until 18:00.' })
    ).toMatchObject({ statusCode: 200 });
    expect(await g.text('.headline')).toBe('FERRIES CANCELLED');
    expect(await g.text('.detail')).toBe('Until 18:00.');
  });
});
