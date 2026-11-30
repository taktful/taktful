import { expect, test, type Page } from '@playwright/test';

// The dev harness at the root of `vite dev` on the fixture project (the
// `harness` project in playwright.config.ts).
const open = async (page: Page, query = '') => {
  await page.goto(`/${query}`);
  await expect(page.locator('.panel h1')).toBeVisible();
};
/** The newest call in the log, as its method and its result. */
const lastCall = (page: Page) => page.locator('.log li').first();
const expectCall = async (page: Page, method: string, ...parts: string[]) => {
  const call = lastCall(page);
  await expect(call.locator('code')).toContainText(`${method}(`);
  for (const part of parts) await expect(call).toContainText(part);
  // Not a failure (a status of 300 or more), a throw or a missing method;
  // setActionsSchedule() resolves to nothing, as the spec has it.
  await expect(call).not.toHaveClass(/failed/);
  await expect(call.locator('.result')).not.toContainText(
    /^(threw|not implemented)/
  );
};
const button = (page: Page, name: string) =>
  page.locator('.panel').getByRole('button', { name, exact: true });
const skipAnimation = (page: Page) =>
  page.locator('.panel').getByLabel('skipAnimation').check();

test('lists the graphics, and keeps the one picked in the URL', async ({
  page,
}) => {
  await open(page);
  const picker = page.locator('.panel').getByLabel('Graphic');
  // By id, not by folder: the banner's is src/promo/banner.
  await expect(picker.locator('option')).toHaveText([
    'banner',
    'blend',
    'board',
    'fills',
    'flick',
    'liar',
    'nudge',
    'pane',
    'reel',
    'scrawl',
    'slate',
    'squeeze',
    'ticket',
  ]);
  await picker.selectOption('board');
  await expect(page.locator('.panel h1')).toHaveText('Board');
  await expect(page).toHaveURL(/graphic=board/);
  await page.reload();
  await expect(page.locator('.panel h1')).toHaveText('Board');
});

test('mounts a graphic from a nested folder', async ({ page }) => {
  // The banner is in src/promo/banner.
  const loaded = page.waitForResponse(/\/src\/promo\/banner\/graphic\.ts/);
  await open(page, '?graphic=banner');
  expect((await loaded).ok()).toBe(true);
  await expect(page.locator('.panel h1')).toHaveText('Banner');
  await button(page, 'Play').click();
  await expectCall(page, 'playAction');
});

test('the buttons that call the graphic are disabled until it is mounted', async ({
  page,
}) => {
  // The graphic's module held back: the panel is up, nothing is mounted.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/src\/board\/graphic\.ts(\?|$)/, async (route) => {
    await held;
    await route.continue();
  });
  await open(page, '?graphic=board');
  const actions = ['Play', 'Stop', 'Update', 'Flash'];
  for (const name of actions) await expect(button(page, name)).toBeDisabled();
  // Mounts the graphic, so it needs none.
  await expect(button(page, 'Reload')).toBeEnabled();

  release();
  await expectCall(page, 'load');
  for (const name of actions) await expect(button(page, name)).toBeEnabled();
});

test('play, update and stop reach the graphic and are logged', async ({
  page,
}) => {
  await open(page, '?graphic=board');
  await expectCall(page, 'load');
  await skipAnimation(page);
  await button(page, 'Play').click();
  await expectCall(page, 'playAction', '"currentStep":0');
  await expect(page.locator('.canvas [data-ref="score"]')).toHaveText('0');

  await page.locator('.field[data-key="score"] input').fill('3');
  await button(page, 'Update').click();
  await expectCall(page, 'updateAction', '"score":3');
  await expect(page.locator('.canvas [data-ref="score"]')).toHaveText('3');

  await button(page, 'Stop').click();
  await expectCall(page, 'stopAction');
});

test('a custom action sends what its payload form says', async ({ page }) => {
  await open(page, '?graphic=board');
  // Loaded first: a click before the graphic is mounted does nothing.
  await expectCall(page, 'load');
  await skipAnimation(page);
  await button(page, 'Play').click();
  await expectCall(page, 'playAction');
  await page.locator('#action-flash-team').selectOption('away');
  await button(page, 'Flash').click();
  await expectCall(page, 'customAction', '"id":"flash"', '"team":"away"');
});

test('a reload puts an on-air graphic back on air, without animating', async ({
  page,
}) => {
  await open(page, '?graphic=board');
  await expectCall(page, 'load');
  await skipAnimation(page);
  await button(page, 'Play').click();
  await expectCall(page, 'playAction');
  await page.reload();
  await expectCall(page, 'playAction', '"goto":0', '"skipAnimation":true');
  await expect(page.locator('.canvas .board')).toBeVisible();
});

test('non-real time: the schedule is set, and the slider seeks it', async ({
  page,
}) => {
  await open(page, '?graphic=board&render=non-realtime');
  await expectCall(page, 'setActionsSchedule', '"timestamp":500');
  const frame = () =>
    page.locator('.canvas .board').evaluate((el) => el.style.opacity);
  const seek = (ms: number) =>
    page.locator('.panel input[type="range"]').evaluate((el, value) => {
      (el as HTMLInputElement).value = String(value);
      el.dispatchEvent(new Event('input'));
    }, ms);
  // Before the play at 500 ms, then on air, then after the stop at 5000.
  await seek(0);
  await expect(page.locator('.panel output')).toHaveText('0 ms');
  const before = await frame();
  await seek(2000);
  await expect(page.locator('.panel output')).toHaveText('2000 ms');
  await expect.poll(frame).toBe('1');
  await seek(8000);
  await expect.poll(frame).toBe(before);
});

test('shows what the build would refuse, from the dev server', async ({
  page,
}) => {
  await page.route('**/__taktful/problems', (route) =>
    route.fulfill({
      json: { board: ['the defaults do not match the schema: score'] },
    })
  );
  await open(page, '?graphic=board');
  const problems = page.locator('.panel .problems');
  await expect(problems).toBeVisible();
  await expect(problems).toContainText('Would not build');
  await expect(problems).toContainText(
    'the defaults do not match the schema: score'
  );
  // Another graphic, without problems: hidden.
  await page.locator('.panel').getByLabel('Graphic').selectOption('banner');
  await expect(problems).toBeHidden();
});
