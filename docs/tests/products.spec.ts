import { expect, test, type Page } from '@playwright/test';
import { PAGES, type PartName } from '../src/nav.ts';

const product = (page: Page, name: PartName) =>
  page
    .getByRole('navigation', { name: 'Products' })
    .getByRole('link', { name });

test('slugs are unique across products', () => {
  expect(new Set(PAGES.map((p) => p.slug)).size).toBe(PAGES.length);
});

test('the product links open the first pages and their section links still work', async ({
  page,
}) => {
  await page.goto('/#/packages');
  for (const [part, slug, id] of [
    ['taktful', 'overview', 'readers'],
    ['tempo', 'introduction', 'first-animation'],
  ] as const) {
    const link = product(page, part);
    await expect(link).toHaveAttribute('href', `#/${slug}`);
    await link.click();
    const hash = `#/${slug}/${id}`;
    await page.locator(`#toc a[href="${hash}"]`).click();
    await expect(page).toHaveURL('/' + hash);
    await expect(page.locator(`#${id} > h2`)).toBeInViewport();
    await expect(link).toHaveAttribute('aria-current', 'true');
  }
});

test('content links and browser history switch product with the page', async ({
  page,
}) => {
  await page.goto('/#/tempo-graphics');
  const filter = page.getByRole('searchbox');
  await filter.fill('timeline');
  const link = page.locator('#content a[href="#/introduction"]').first();
  await expect(link).toHaveClass(/other-part/);
  await link.click();
  await expect(filter).toHaveValue('');
  const check = async (part: PartName, slug: string) => {
    await expect(page.locator('html')).toHaveAttribute('data-part', part);
    await expect(product(page, part)).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('#nav .current')).toHaveAttribute(
      'href',
      `#/${slug}`
    );
  };
  await check('tempo', 'introduction');
  await expect(
    page.locator('#content a[href="#/tempo-graphics"]').first()
  ).toHaveClass(/other-part/);
  await page.goBack();
  await check('taktful', 'tempo-graphics');
  await page.goForward();
  await check('tempo', 'introduction');
});

test('the filter counts pages once, follows matches and clears on a product link', async ({
  page,
}) => {
  await page.goto('/#/overview');
  const filter = page.getByRole('searchbox');
  await expect(filter).toHaveAccessibleName('Filter taktful pages');
  await expect(filter).toHaveAttribute('placeholder', 'Filter taktful pages');
  await filter.fill('timeline');
  const hits = page.locator('#nav a[data-slug]');
  await expect(hits).toHaveText(['tempo graphics', 'GSAP graphics']);
  const other = page.getByRole('link', { name: '3 matching pages in tempo' });
  await expect(other).toHaveAttribute('href', '#/tweens');
  await other.click();
  await expect(page).toHaveURL('/#/tweens');
  await expect(filter).toHaveAccessibleName('Filter tempo pages');
  await expect(filter).toHaveAttribute('placeholder', 'Filter tempo pages');
  await expect(filter).toHaveValue('timeline');
  await expect(hits).toHaveText(['Tweens and targets', 'Stagger', 'Timeline']);
  await expect(
    page.locator('#nav a[href="#/tweens/free-or-timeline"]')
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: '2 matching pages in taktful' })
  ).toHaveAttribute('href', '#/tempo-graphics');
  await product(page, 'taktful').click();
  await expect(filter).toHaveValue('');
  await expect(page.locator('#nav .current')).toHaveText('Overview');
  await filter.fill('stagger');
  await expect(page.locator('#nav')).toHaveText('1 matching page in tempo');
  await expect(page.locator('#nav a')).toHaveAttribute('href', '#/stagger');
});

test('the narrow header fits and the drawer hands focus back to the page or Menu', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/#/overview');
  const menu = page.getByRole('button', { name: 'Menu' });
  const drawer = page.locator('#side');
  for (const part of ['tempo', 'taktful'] as const) {
    await expect(drawer).toBeHidden();
    await expect(page.locator('#tagline')).toBeHidden();
    for (const item of [menu, product(page, 'taktful'), product(page, 'tempo')])
      await expect(item).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBe(320);
    await menu.click();
    await expect(drawer).toBeVisible();
    await product(page, part).click();
    await expect(page.locator('html')).toHaveAttribute('data-part', part);
    await expect(drawer).toBeHidden();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#content h1')).toBeFocused();
  }
  // A product link to the product shown closes the drawer too.
  await page.goto('/#/stagger');
  await menu.click();
  await expect(drawer).toBeVisible();
  await product(page, 'tempo').click();
  await expect(page).toHaveURL('/#/introduction');
  await expect(drawer).toBeHidden();
  await menu.click();
  await page.getByRole('searchbox').focus();
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(menu).toBeFocused();
});

test('demo and code colours stay the same in both products', async ({
  page,
}) => {
  await page.goto('/#/tween-options');
  const demos = page.locator(
    '[data-demo="tween-options-duration"], [data-demo="tween-options-gap"]'
  );
  await expect(demos.locator('.stage .box').first()).toBeVisible();
  await expect(demos.locator('.stage .dot')).toBeVisible();
  const colours = () =>
    demos.evaluateAll((hosts) =>
      [
        '.stage',
        '.stage .box',
        '.stage .dot',
        '.bar .btn.play',
        'pre.code',
      ].map((selector) => {
        const element = hosts.flatMap((host) => [
          ...host.querySelectorAll(selector),
        ])[0]!;
        const style = getComputedStyle(element);
        return {
          selector,
          color: style.color,
          backgroundColor: style.backgroundColor,
          // The focus ring and link colour a control or code would take.
          focus: style.getPropertyValue('--focus').trim(),
          link: style.getPropertyValue('--link').trim(),
        };
      })
    );
  const tempo = await colours();
  // taktful's demos are OGraf screens. Compare the same two mounted demos
  // under both sets of page styles, including their controls and code.
  const markup = await demos.evaluateAll((hosts) =>
    hosts.map((h) => h.outerHTML).join('')
  );
  await product(page, 'taktful').click();
  await expect(page.locator('html')).toHaveAttribute('data-part', 'taktful');
  await page
    .locator('#content')
    .evaluate(
      (main, html) => main.insertAdjacentHTML('beforeend', html),
      markup
    );
  expect(await colours()).toEqual(tempo);
});
