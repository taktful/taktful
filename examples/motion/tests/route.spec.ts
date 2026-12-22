import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';
import { backdrop, played } from './frames.ts';

ografConformance(test, expect, 'route', {
  updateData: { route: 'mountain', title: 'Stage 8' },
});

test.describe('route', () => {
  test('on air: the arrow at the finish, the full distance', async ({
    page,
  }) => {
    const g = await mount(page, 'route', { data: { route: 'city' } });
    await backdrop(page);
    await g.play({ skipAnimation: true });
    expect(await g.text('.distance span')).toBe('18.2');
    // The arrow sits on the finish pin.
    const [arrow, finish] = await Promise.all(
      ['.arrow', '.finish'].map((sel) =>
        g.eval(sel, (el) => {
          const r = el.getBoundingClientRect();
          return [r.x + r.width / 2, r.y + r.height / 2];
        })
      )
    );
    expect(arrow![0]).toBeCloseTo(finish![0]!, 0);
    expect(arrow![1]).toBeCloseTo(finish![1]!, 0);
  });

  test('frames: halfway, on air', async ({ page }) => {
    const g = await played(page, 'route', { route: 'city' });
    // The arrow halfway, at the tip of the line, the count halfway.
    await g.goToTime(1400);
    await expect(page).toHaveScreenshot('route-at-1400ms.png');
    await g.goToTime(4000);
    await expect(page).toHaveScreenshot('route-on-air.png');
  });

  test('a new route is ridden again in place', async ({ page }) => {
    const g = await mount(page, 'route');
    await g.play({ skipAnimation: true });
    expect(await g.update({ route: 'mountain' })).toMatchObject({
      statusCode: 200,
    });
    expect(await g.text('.distance span')).toBe('132.4');
    expect(await g.text('.name')).toBe('Over the mountain');
  });
});
