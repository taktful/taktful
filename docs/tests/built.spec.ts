import { expect, test as base } from '@playwright/test';
import {
  checkLiveGraphic,
  checkScrubbedGraphic,
  motion,
  settled,
} from './graphic.ts';

// The built site, served by `vite preview`: what the dev server can't show,
// such as assets and lazy chunks the build emits, and production builds of
// dependencies. Any console error or warning fails a test here.

const test = base.extend<{ console: string[] }>({
  console: [
    async ({ page }, use) => {
      const messages: string[] = [];
      page.on('pageerror', (e) => messages.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error' || m.type() === 'warning')
          messages.push(`${m.type()}: ${m.text()}`);
      });
      await use(messages);
      expect(messages).toEqual([]);
    },
    { auto: true },
  ],
});

test('overview: the starter graphic loads, autoplays and answers', async ({
  page,
}) => {
  await page.goto('/#/overview');
  const demo = page.locator('[data-demo="starter-text-box"]');
  await checkLiveGraphic(demo, page, 'starter-text-box');
});

test("first graphic: the starter's files from the bundle, and its frames", async ({
  page,
}) => {
  await page.goto('/#/first-graphic');
  // data-file blocks read the example's source, built into the site.
  await expect(
    page.locator('[data-file="examples/starter/src/text-box/graphic.ts"] pre')
  ).toContainText('export default tempoElement(descriptor, {');
  // Scrubbing loads the lazy export chunks the build emitted.
  const demo = page.locator('[data-demo="starter-text-box-nrt"]');
  await demo.scrollIntoViewIfNeeded();
  await checkScrubbedGraphic(demo, page, 'starter-text-box-nrt', {
    after: motion('.box', 'opacity', [350, 550], [0, 1]),
  });
});

test('hooks: the scoreboard loads its font from the built assets', async ({
  page,
}) => {
  await page.goto('/#/hooks/steps');
  const demo = page.locator('[data-demo="scoreboard-steps"]');
  await expect(demo).toHaveAttribute('data-state', 'live');
  await settled(demo);
  await expect(demo.locator('.log li')).toHaveText(['load: 200']);
  // loadFont() registers Inter under the family the example names, from
  // the ?url asset the build emitted.
  expect(
    await page.evaluate(() =>
      [...document.fonts].some(
        (f) => f.family.includes('taktful Inter') && f.status === 'loaded'
      )
    )
  ).toBe(true);
});

test("own element: its three graphics answer, on Lit's production build", async ({
  page,
}) => {
  await page.goto('/#/own-element');
  for (const name of [
    'own-element-class',
    'own-element-lit',
    'own-element-by-hand',
  ]) {
    const demo = page.locator(`[data-demo="${name}"]`);
    await demo.scrollIntoViewIfNeeded();
    await checkLiveGraphic(demo, page, name);
  }
  // The console fixture fails the test on "Lit is in dev mode", a warning.
});

test('gallery: reduced motion starts on a still and the scenes can be scrubbed in either direction', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#/gallery');
  for (const name of ['airshow', 'express', 'garden']) {
    const demo = page.locator(`[data-demo="gallery-${name}"]`);
    await demo.scrollIntoViewIfNeeded();
    const range = demo.getByRole('slider');
    const end = await range.getAttribute('max');
    await expect(range).toHaveValue(end!);
    await expect(demo).toHaveAttribute('data-state', 'idle');

    const scene = demo.getByRole('img');
    const mid = String(Number(end) / 2);
    await range.fill(mid);
    const frame = await scene.innerHTML();
    await range.fill('0');
    expect(await scene.innerHTML()).not.toBe(frame);
    await range.fill(mid);
    expect(await scene.innerHTML()).toBe(frame);
    await demo.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(demo).toHaveAttribute('data-state', 'playing');
  }
});
