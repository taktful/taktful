import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'swingometer', {
  updateData: { swing: -4.6 },
});

/** Stand-in for the studio feed. */
const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

const angle = (g: Awaited<ReturnType<typeof mount>>) =>
  g.eval('.needle', (el) => getComputedStyle(el).rotate);

test.describe('swingometer', () => {
  test('on air', async ({ page }) => {
    const g = await mount(page, 'swingometer');
    await backdrop(page);
    expect(await g.play()).toEqual({ statusCode: 200, currentStep: 0 });
    // 3.2 points of 10, a quarter turn at the end.
    expect(await angle(g)).toBe('28.8deg');
    expect(await g.text('.size')).toBe('3.2%');
    expect(await g.text('.towards')).toBe('Swing to Moderate Union');
    await expect(page).toHaveScreenshot('swingometer-on-air.png');
  });

  test('the needle swings across, and the size counts through 0', async ({
    page,
  }) => {
    const g = await mount(page, 'swingometer', { clock: 'manual' });
    await g.advance(0);
    await g.begin('playAction');
    await g.advance(3000);
    await g.begin('updateAction', { data: { swing: -4.6 } });
    // The old side's name fades out for 200 ms, then the size counts down
    // to 0 in 350 ms, and up on the new side.
    const size = async (ms: number) => {
      await g.advance(ms);
      return Number.parseFloat((await g.text('.size')) ?? '');
    };
    expect(await size(3375)).toBeLessThan(3.2);
    expect(await size(3540)).toBeLessThan(0.5);
    expect(await size(3700)).toBeGreaterThan(2);
    await g.advance(5000);
    expect(await g.text('.size')).toBe('4.6%');
    expect(await g.text('.towards')).toBe('Swing to Social Front');
    expect(await angle(g)).toBe('-41.4deg');
    // Another, on the same side: what shows is this update's.
    await g.begin('updateAction', { data: { swing: -1 } });
    await g.advance(7000);
    expect(await g.text('.size')).toBe('1.0%');
    expect(await angle(g)).toBe('-9deg');
  });

  test('a swing past the end of the dial stops there', async ({ page }) => {
    const g = await mount(page, 'swingometer', { data: { swing: 14.2 } });
    await g.play({ skipAnimation: true });
    expect(await angle(g)).toBe('90deg');
    expect(await g.text('.size')).toBe('14.2%');
  });

  test('no swing', async ({ page }) => {
    const g = await mount(page, 'swingometer', { data: { swing: 0.04 } });
    await g.play({ skipAnimation: true });
    expect(await g.text('.size')).toBe('0.0%');
    expect(await g.text('.towards')).toBe('No swing');
  });
});
