import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';
import { played } from './frames.ts';

ografConformance(test, expect, 'opener', {
  updateData: { title: 'Late Night', subtitle: 'BACK AFTER THE BREAK' },
});

test.describe('opener', () => {
  test('on air, and back to rest', async ({ page }) => {
    const g = await mount(page, 'opener');
    expect(await g.opacity('.opener')).toBe(0);
    expect(await g.play({ skipAnimation: true })).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
    // The morph ends on the star; the reset puts the circle back.
    expect(await g.eval('.core', (el) => el.getAttribute('d'))).toMatch(
      /^M100\.00 42\.00 L/
    );
    await g.stop({ skipAnimation: true });
    expect(await g.opacity('.opener')).toBe(0);
    expect(await g.eval('.core', (el) => el.getAttribute('d'))).toMatch(
      /^M100 60 A40/
    );
  });

  test('frames: the ripple, the morph, on air', async ({ page }) => {
    const g = await played(page, 'opener');
    // Tiles rippling out, the ring half drawn, letters on their way up.
    await g.goToTime(600);
    await expect(page).toHaveScreenshot('opener-at-600ms.png');
    // The core halfway from circle to star.
    await g.goToTime(1250);
    await expect(page).toHaveScreenshot('opener-at-1250ms.png');
    await g.goToTime(3000);
    await expect(page).toHaveScreenshot('opener-on-air.png');
  });

  test('a new title rises in place, split into masked letters', async ({
    page,
  }) => {
    const g = await mount(page, 'opener');
    await g.play({ skipAnimation: true });
    expect(await g.update({ title: 'Nightly' })).toMatchObject({
      statusCode: 200,
    });
    expect(
      await g.eval('.title', (el) => el.querySelectorAll('.char').length)
    ).toBe(7);
    expect(await g.text('.title')).toBe('Nightly');
    expect(await g.text('.subtitle')).toBe('LIVE FROM OSLO');
  });
});
