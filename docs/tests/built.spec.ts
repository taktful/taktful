import { expect, test as base } from '@playwright/test';
import { checkLiveGraphic, checkScrubbedGraphic, motion } from './graphic.ts';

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
