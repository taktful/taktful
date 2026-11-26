import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

ografConformance(test, expect, 'act', {
  updateData: { number: 2, country: 'es', artist: 'Luz', song: 'Mar' },
});

test('the act, its number and its country', async ({ page }) => {
  const g = await mount(page, 'act');
  await page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });
  await g.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('act.png');
});

test('the next act swaps only what changed', async ({ page }) => {
  const g = await mount(page, 'act', {
    data: { number: 2, country: 'es', artist: 'Luz', song: 'Mar' },
  });
  await g.play({ skipAnimation: true });
  // The same country, another song: the number and the country stay.
  const update = g.update({ number: 3, song: 'Tierra' });
  await expect.poll(() => g.opacity('.song')).toBeLessThan(1);
  expect(await g.opacity('.country')).toBe(1);
  expect(await g.opacity('.artist')).toBe(1);
  expect(await update).toEqual({ statusCode: 200 });
  expect(await g.text('.number')).toBe('03');
  expect(await g.text('.song')).toBe('Tierra');
  expect(await g.opacity('.number')).toBe(1);
});

test('a stalled font and a stalled flag share one load budget', async ({
  page,
}) => {
  // Never answered. Spain's flag is large enough that the build emits it
  // rather than inlining it.
  await page.route('**/*.woff2', () => {});
  await page.route('**/es-*.svg', () => {});
  // Timed in the page, from the font's load() to the warnings that the
  // budget gave the font and then the flag up: the time the page and the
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
        times[text.startsWith('Font') ? 'font' : 'flag'] ??= performance.now();
      }
      warn(...args);
    };
  });
  const g = await mount(page, 'act', {
    data: { number: 2, country: 'es', artist: 'Luz', song: 'Mar' },
  });
  expect(g.loadResult).toEqual({ statusCode: 200 });
  const times = await page.evaluate(
    () =>
      (window as unknown as { __loadTimes: Record<string, number> }).__loadTimes
  );
  expect(Object.keys(times).sort()).toEqual(['flag', 'font', 'start']);
  // The font spent the budget, so the flag was given up at once: 2.5 s in
  // all, where their own timeouts would add up to 5.
  expect(times.font! - times.start!).toBeGreaterThan(2000);
  expect(times.flag! - times.start!).toBeLessThan(3000);
  expect(await g.text('.artist')).toBe('Luz');
});
