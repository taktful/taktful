import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'lower-third', {
  updateData: { name: 'Sam Carter' },
  // Declared -1: a new name swaps in place, a new position takes out and in.
  updateDurations: [
    { data: { name: 'Sam Carter' }, duration: 500 },
    { data: { position: 'center' }, duration: 1350 },
  ],
});

/** Stand-in for the video feed. */
const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

/** A clip-path that shows the whole element. */
const fullyShown = /inset\(0%( 0%){0,3}\)/;

test.describe('lower-third', () => {
  test('on air, with the logo from the folder', async ({ page }) => {
    const logo: string[] = [];
    page.on('response', (r) => {
      if (r.url().endsWith('.svg')) {
        logo.push(`${new URL(r.url()).pathname} ${r.status()}`);
      }
    });
    const g = await mount(page, 'lower-third');
    await backdrop(page);
    await g.play({ skipAnimation: true });
    expect(logo).toEqual(['/images/logo.svg 200']);
    await expect(page).toHaveScreenshot('lower-third.png');
  });

  test('a new name swaps in place; a new position retakes', async ({
    page,
  }) => {
    const g = await mount(page, 'lower-third');
    await g.play({ skipAnimation: true });
    const swap = g.update({ name: 'Sam Carter' });
    await page.waitForTimeout(100);
    // The plate stays; only the text fades.
    expect(await g.eval('.plate', (el) => el.style.clipPath)).toMatch(
      fullyShown
    );
    await swap;
    expect(await g.text('.name')).toBe('Sam Carter');

    const retake = g.update({ position: 'center' });
    await expect.poll(() => g.opacity('.logo')).toBeLessThan(1);
    await retake;
    expect(await g.eval('.lower-third', (el) => el.className)).toContain(
      'center'
    );
  });

  test('in non-real time, a new name swaps in place and a new position retakes', async ({
    page,
  }) => {
    const g = await mount(page, 'lower-third', { renderType: 'non-realtime' });
    await g.schedule([
      { timestamp: 0, action: { type: 'playAction', params: {} } },
      {
        timestamp: 2000,
        action: { type: 'updateAction', params: { data: { name: 'Sam' } } },
      },
      {
        timestamp: 4000,
        action: {
          type: 'updateAction',
          params: { data: { position: 'center' } },
        },
      },
    ]);
    // The text swap: the old name fades out (2000-2200), the new one in
    // (2200-2500), and the plate stays.
    await g.goToTime(2100);
    expect(await g.text('.name')).not.toBe('Sam');
    const out = await g.opacity('.name');
    expect(out).toBeGreaterThan(0);
    expect(out).toBeLessThan(1);
    expect(await g.eval('.plate', (el) => el.style.clipPath)).toMatch(
      fullyShown
    );
    await g.goToTime(2350);
    expect(await g.text('.name')).toBe('Sam');
    expect(await g.opacity('.name')).toBeLessThan(1);
    await g.goToTime(3000);
    expect(await g.opacity('.name')).toBe(1);
    // The retake: out to the right, then in centred.
    await g.goToTime(4200);
    expect(await g.eval('.lower-third', (el) => el.className)).not.toContain(
      'center'
    );
    expect(await g.opacity('.logo')).toBeLessThan(1);
    await g.goToTime(6000);
    expect(await g.eval('.lower-third', (el) => el.className)).toContain(
      'center'
    );
    expect(await g.opacity('.name')).toBe(1);
  });

  test('highlight flashes and leaves the accent from the CSS', async ({
    page,
  }) => {
    const g = await mount(page, 'lower-third');
    await g.play({ skipAnimation: true });
    expect(await g.custom('highlight')).toEqual({ statusCode: 200 });
    // It lets go of the colour once past its end: the frame after the one
    // that ended it.
    await expect
      .poll(() => g.eval('.bar', (el) => el.style.backgroundColor))
      .toBe('');
  });

  test('an image that fails is left out without failing the take', async ({
    page,
  }) => {
    const g = await mount(page, 'lower-third', {
      data: { logo: 'images/missing.png' },
    });
    expect(await g.play({ skipAnimation: true })).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
    expect(await g.eval('.logo', (el) => (el as HTMLImageElement).hidden)).toBe(
      true
    );
  });

  test('a stalled font and a stalled logo share one load budget', async ({
    page,
  }) => {
    // Never answered.
    await page.route('**/*.woff2', () => {});
    await page.route('**/logo.svg', () => {});
    // Timed in the page, from the font's load() to the warnings that the
    // budget gave the font and then the logo up: the time the page and the
    // module take to load is not counted.
    await page.addInitScript(() => {
      const times: Record<string, number> = {};
      Object.assign(window, { __loadTimes: times });
      const load = FontFace.prototype.load;
      FontFace.prototype.load = function () {
        times.start ??= performance.now();
        return load.call(this);
      };
      const warn = console.warn.bind(console);
      console.warn = (...args: unknown[]) => {
        const text = String(args[0]);
        if (text.includes('load budget of 2500 ms')) {
          times[text.startsWith('Font') ? 'font' : 'logo'] ??=
            performance.now();
        }
        warn(...args);
      };
    });
    const g = await mount(page, 'lower-third');
    expect(g.loadResult).toEqual({ statusCode: 200 });
    const times = await page.evaluate(
      () =>
        (window as unknown as { __loadTimes: Record<string, number> })
          .__loadTimes
    );
    expect(Object.keys(times).sort()).toEqual(['font', 'logo', 'start']);
    // The font spent the budget, so the logo was given up at once: 2.5 s in
    // all, where their own timeouts would add up to 5.
    expect(times.font! - times.start!).toBeGreaterThan(2000);
    expect(times.logo! - times.start!).toBeLessThan(3000);
    expect(await g.eval('.logo', (el) => (el as HTMLImageElement).hidden)).toBe(
      true
    );
  });

  test('refuses to take without a name', async ({ page }) => {
    const g = await mount(page, 'lower-third', { data: { name: '  ' } });
    expect(await g.play()).toEqual({
      statusCode: 400,
      statusMessage: 'No name to show',
    });
    await g.update({ name: 'Sam Carter' });
    expect(await g.play({ skipAnimation: true })).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
  });

  test('non-real time leaves the refused play out of the schedule', async ({
    page,
  }) => {
    const g = await mount(page, 'lower-third', {
      renderType: 'non-realtime',
      data: { name: '' },
    });
    await g.schedule([
      { timestamp: 0, action: { type: 'playAction', params: {} } },
      {
        timestamp: 2000,
        action: { type: 'updateAction', params: { data: { name: 'Sam' } } },
      },
      { timestamp: 3000, action: { type: 'playAction', params: {} } },
    ]);
    await g.goToTime(1500);
    expect(await g.opacity('.name')).toBe(0);
    await g.goToTime(5000);
    expect(await g.text('.name')).toBe('Sam');
    expect(await g.opacity('.name')).toBe(1);
  });
});
