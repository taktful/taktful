import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'chat-message', {
  updateData: { text: 'Another message' },
});

/** Stand-in for the video feed, so the white text shows. */
const grey = (page: Page) =>
  page.addStyleTag({ content: 'html, body { background: #666 !important; }' });

test('the font is Open Sans, loaded from the output folder', async ({
  page,
}) => {
  const fontRequests: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('.woff2'))
      fontRequests.push(new URL(r.url()).pathname);
  });
  await mount(page, 'chat-message');
  expect(fontRequests).toEqual([
    expect.stringMatching(/^\/assets\/open-sans-latin-wdth-normal-.*\.woff2$/),
  ]);
  expect(
    await page.evaluate(() => document.fonts.check('16px "taktful Open Sans"'))
  ).toBe(true);
});

test('chat message on air, and a new message replaces it', async ({ page }) => {
  const g = await mount(page, 'chat-message', {
    data: { name: 'Alexandra Johnson', color: '#00e676' },
  });
  await grey(page);
  await g.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('chat-message.png');

  expect(
    await g.update({ name: 'Sam', text: 'Go team!' }, { skipAnimation: true })
  ).toEqual({
    statusCode: 200,
  });
  expect(await g.text('.message')).toBe('Sam: Go team!');
});

test('a long name is cut at 12 characters', async ({ page }) => {
  const g = await mount(page, 'chat-message', {
    data: { name: 'Bartholomew Fitzgerald' },
  });
  expect(await g.text('.username')).toBe('Bartholomew…');
});

test('a failing font falls back and does not block load()', async ({
  page,
}) => {
  await page.route('**/*.woff2', (route) => route.abort());
  const start = Date.now();
  const g = await mount(page, 'chat-message');
  expect(g.loadResult).toEqual({ statusCode: 200 });
  expect(Date.now() - start).toBeLessThan(3000);
  expect(await g.play({ skipAnimation: true })).toEqual({
    statusCode: 200,
    currentStep: 0,
  });
});

/** When the stalled font's load() started and when it was given up, in the page. */
type FontTimes = { start?: number; gaveUp?: number };

test('a stalled font gives up after its timeout', async ({ page }) => {
  // Never answered.
  await page.route('**/*.woff2', () => {});
  // Timed in the page, from the font's load() to the warning that it was
  // given up: the time the page and the graphic's module take to load, which
  // grows with the machine's load, is not counted.
  await page.addInitScript(() => {
    const times: FontTimes = {};
    Object.assign(window, { __fontTimes: times });
    const load = FontFace.prototype.load;
    FontFace.prototype.load = function () {
      times.start ??= performance.now();
      return load.call(this);
    };
    const warn = console.warn.bind(console);
    console.warn = (...args: unknown[]) => {
      if (String(args[0]).includes('not loaded within')) {
        times.gaveUp ??= performance.now();
      }
      warn(...args);
    };
  });
  const g = await mount(page, 'chat-message');
  expect(g.loadResult).toEqual({ statusCode: 200 });
  const { start, gaveUp } = await page.evaluate(
    () => (window as unknown as { __fontTimes: FontTimes }).__fontTimes
  );
  expect(start).toBeDefined();
  expect(gaveUp).toBeDefined();
  const ms = gaveUp! - start!;
  expect(ms).toBeGreaterThan(1500);
  expect(ms).toBeLessThan(3000);
});
