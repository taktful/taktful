import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'counted', {
  updateData: { counted: 80.5 },
});

/** Stand-in for the studio feed. */
const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

const barShare = (g: Awaited<ReturnType<typeof mount>>) =>
  g.eval(
    '.bar',
    (el) =>
      Math.round((el.offsetWidth / el.parentElement!.offsetWidth) * 1000) / 10
  );

const play = { timestamp: 0, action: { type: 'playAction', params: {} } };

test.describe('counted', () => {
  // In non-real time, so the live light is at the same point of its pulse
  // in every run.
  test('on air, the light pulsing', async ({ page }) => {
    const g = await mount(page, 'counted', { renderType: 'non-realtime' });
    await backdrop(page);
    await g.schedule([play]);
    await g.goToTime(1500);
    expect(await g.text('.share')).toBe('62.4%');
    expect(await barShare(g)).toBeCloseTo(62.4, 0);
    await expect(page).toHaveScreenshot('counted-on-air.png');
    const at1500 = await g.opacity('.light');
    // A quarter of its 1200 ms pulse later.
    await g.goToTime(1800);
    expect(await g.opacity('.light')).not.toBe(at1500);
  });

  test('a new count fills the bar in place, twice', async ({ page }) => {
    const g = await mount(page, 'counted');
    await g.play({ skipAnimation: true });
    await g.update({ counted: 80.5 });
    expect(await g.text('.share')).toBe('80.5%');
    expect(await barShare(g)).toBeCloseTo(80.5, 0);
    await g.update({ counted: 91 });
    expect(await g.text('.share')).toBe('91.0%');
    expect(await barShare(g)).toBeCloseTo(91, 0);
  });

  test('at 100% the count is final, and the light stops', async ({ page }) => {
    const g = await mount(page, 'counted', { renderType: 'non-realtime' });
    await backdrop(page);
    await g.schedule([
      play,
      {
        timestamp: 2000,
        action: { type: 'updateAction', params: { data: { counted: 100 } } },
      },
    ]);
    await g.goToTime(3000);
    expect(await g.text('.state')).toBe('Final');
    expect(await g.text('.share')).toBe('100.0%');
    expect(await g.eval('.light', (el) => getComputedStyle(el).display)).toBe(
      'none'
    );
    await expect(page).toHaveScreenshot('counted-final.png');
  });
});
