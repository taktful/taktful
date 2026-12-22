import { expect, test, type Page } from '@playwright/test';

// The table of contents marks the section a link opened, and after that the
// one the reader has scrolled to.

/** Opens a route and waits until its demos are in and it has settled. */
async function open(page: Page, route: string) {
  await page.goto(`/#/${route}`);
  await expect(page.locator('#content h1')).toBeVisible();
  await expect(page.locator('[data-demo]:not([data-state])')).toHaveCount(0);
  await frames(page);
}

/** Lets the scroll events of what was just done arrive, and be answered. */
const frames = (page: Page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
  });

/** The marked links, read once: a mark that comes and goes must not pass. */
const marked = (page: Page) =>
  page
    .locator('#toc a[aria-current]')
    .evaluateAll((links) => links.map((a) => a.getAttribute('href')));

const topOf = (page: Page, id: string) =>
  page.locator(`#${id}`).evaluate((el) => el.getBoundingClientRect().top);

const atEnd = (page: Page) =>
  page.evaluate(
    () => scrollY >= document.documentElement.scrollHeight - innerHeight - 1
  );

// Short sections, so that in a tall window the next one is in view too. The
// last of a page can't reach the top of the window.
for (const [slug, ids] of [
  ['overview', ['readers', 'packages', 'hosts']],
  ['hooks', ['actions']],
  ['introduction', ['importing', 'not-in-tempo']],
  ['manifest', ['durations']],
  ['paths', ['import', 'rotate']],
] as const)
  test(`contents: a link on ${slug} marks its own section in a tall window`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await open(page, slug);
    for (const id of ids) {
      const href = `#/${slug}/${id}`;
      await page.locator(`#toc a[href="${href}"]`).click();
      await expect(page).toHaveURL(`/${href}`);
      await frames(page);
      expect(await marked(page)).toEqual([href]);
    }
  });

test('contents: an address with a section marks it, also after a resize', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await open(page, 'shader/dispose');
  await expect.poll(() => topOf(page, 'dispose')).toBeCloseTo(76, 0);
  await frames(page);
  expect(await marked(page)).toEqual(['#/shader/dispose']);

  await open(page, 'overview/packages');
  for (const size of [
    { width: 1440, height: 1500 },
    { width: 1180, height: 700 },
  ]) {
    await page.setViewportSize(size);
    await frames(page);
    expect(await marked(page)).toEqual(['#/overview/packages']);
  }
});

test('contents: once the reader scrolls, the mark follows a line under the header', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await open(page, 'overview/readers');
  await page.mouse.move(700, 500);
  const scrollBy = async (dy: number) => {
    const before = await page.evaluate(() => scrollY);
    await page.mouse.wheel(0, dy);
    await expect
      .poll(() => page.evaluate(() => scrollY))
      .toBeCloseTo(before + dy, 0);
    await frames(page);
  };

  // The next heading well into the upper third, but not at the line.
  await scrollBy(Math.round((await topOf(page, 'packages')) - 160));
  expect(await atEnd(page)).toBe(false);
  expect(await marked(page)).toEqual(['#/overview/readers']);
  await scrollBy(80);
  expect(await atEnd(page)).toBe(false);
  expect(await marked(page)).toEqual(['#/overview/packages']);

  // A resize that leaves the page at its end marks the last section, with no
  // scroll by the reader after it.
  await page.setViewportSize({ width: 1440, height: 1500 });
  await expect.poll(() => atEnd(page)).toBe(true);
  await expect.poll(() => marked(page)).toEqual(['#/overview/hosts']);
});
