import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'logo', {
  updateData: { opacity: 0.5 },
  // Declared -1: the opacity changes in place, a new corner takes out and in.
  updateDurations: [
    { data: { opacity: 0.5 }, duration: 300 },
    { data: { corner: 'bottom-left' }, duration: 1000 },
  ],
});

const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

test.describe('logo', () => {
  test('on air in the corner, with the image from the folder', async ({
    page,
  }) => {
    const images: string[] = [];
    page.on('response', (r) => {
      if (r.url().endsWith('.svg')) {
        images.push(`${new URL(r.url()).pathname} ${r.status()}`);
      }
    });
    const g = await mount(page, 'logo');
    await backdrop(page);
    await g.play({ skipAnimation: true });
    expect(images[0]).toBe('/images/logo.svg 200');
    expect(await g.opacity('.logo')).toBeCloseTo(0.9);
    await expect(page).toHaveScreenshot('logo.png');
  });

  test('opacity changes in place, a corner change moves it', async ({
    page,
  }) => {
    const g = await mount(page, 'logo');
    await g.play({ skipAnimation: true });
    await g.update({ opacity: 0.4 });
    expect(await g.opacity('.logo')).toBeCloseTo(0.4);
    await g.update({ corner: 'bottom-left' }, { skipAnimation: true });
    expect(await g.eval('.logo', (el) => el.className)).toBe(
      'logo bottom-left'
    );
    expect(await g.opacity('.logo')).toBeCloseTo(0.4);
  });

  test('pulse returns to the on-air state', async ({ page }) => {
    const g = await mount(page, 'logo');
    await g.play({ skipAnimation: true });
    expect(await g.custom('pulse')).toEqual({ statusCode: 200 });
    // Back to scale 1: the identity, whether written as none or a matrix.
    expect(
      await g.eval(
        '.logo',
        (el) => new DOMMatrix(getComputedStyle(el).transform).isIdentity
      )
    ).toBe(true);
    expect(await g.opacity('.logo')).toBeCloseTo(0.9);
  });

  test('the take chains its fade and its turn, in non-real time too', async ({
    page,
  }) => {
    const g = await mount(page, 'logo', { renderType: 'non-realtime' });
    await g.schedule([
      { timestamp: 0, action: { type: 'playAction', params: {} } },
    ]);
    const look = async (ms: number) => {
      expect(await g.goToTime(ms)).toMatchObject({ statusCode: 200 });
      return g.eval('.logo', (el) => {
        const { opacity, transform } = getComputedStyle(el);
        // The scale, whatever the rotation: the length of the first column.
        const { a, b } = new DOMMatrix(transform);
        return { opacity: Number(opacity), scale: Math.hypot(a, b) };
      });
    };
    // The fade has begun; the turn waits for it, in the rest state.
    const fading = await look(150);
    expect(fading.opacity).toBeGreaterThan(0.2);
    expect(fading.opacity).toBeLessThan(0.9);
    expect(fading.scale).toBeCloseTo(0.6);
    // The fade is done and the turn is under way, 100 ms before its end.
    const turning = await look(400);
    expect(turning.opacity).toBeCloseTo(0.9);
    expect(turning.scale).toBeGreaterThan(0.6);
    expect(turning.scale).toBeLessThan(1);
    // On air at 600 ms, the duration the manifest declares.
    expect(await look(600)).toEqual({ opacity: 0.9, scale: 1 });
  });

  test('stop leaves no animations behind', async ({ page }) => {
    const g = await mount(page, 'logo');
    await g.play({ skipAnimation: true });
    await g.stop();
    expect(await g.eval('.logo', (el) => el.getAnimations().length)).toBe(0);
    expect(await g.opacity('.logo')).toBe(0);
  });
});
