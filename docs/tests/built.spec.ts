import { expect, test as base } from '@playwright/test';
import { checkLiveGraphic } from './graphic.ts';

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
