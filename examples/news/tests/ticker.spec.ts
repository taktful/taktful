import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'ticker', {
  updateData: { items: ['One headline', 'Another headline'] },
});

/** Stand-in for the video feed. */
const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

/** A clip-path that shows the whole element. */
const fullyShown = /inset\(0%( 0%){0,3}\)/;

test.describe('ticker', () => {
  // tempo moves it with `translate`, not `transform`.
  const x = (el: HTMLElement) =>
    parseFloat(getComputedStyle(el).translate) || 0;

  test('keeps crawling after the play resolved, and stops on stop', async ({
    page,
  }) => {
    const g = await mount(page, 'ticker');
    await backdrop(page);
    await g.play();
    const first = await g.eval('.track', x);
    await page.waitForTimeout(500);
    expect(await g.eval('.track', x)).toBeLessThan(first - 30);
    // The crawl moves; its window is masked. Locators reach into open shadow roots.
    await expect(page).toHaveScreenshot('ticker.png', {
      mask: [page.locator('.window')],
    });
    await g.stop();
    expect(await g.eval('.track', x)).toBe(0);
  });

  test('new items replace the old without a retake', async ({ page }) => {
    const g = await mount(page, 'ticker');
    await g.play({ skipAnimation: true });
    await g.update({ items: ['Only this'] });
    expect(await g.text('.track span')).toBe('Only this');
    expect(await g.eval('.ticker', (el) => el.style.clipPath)).toMatch(
      fullyShown
    );
  });
});
