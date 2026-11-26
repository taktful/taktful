import { expect, test } from '@playwright/test';

// §6.18: the page-writing vitest files, run unchanged in Chromium, where
// CSS.supports, computed style and value serialisation are the browser's.

for (const file of ['dom', 'host']) {
  test(`test/${file}.test.ts in Chromium`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`/runner.html?file=${file}`);
    await page.waitForFunction(
      () => (window as unknown as { results?: unknown }).results !== undefined,
      undefined,
      { timeout: 60_000 }
    );
    const results = await page.evaluate(
      () =>
        (
          window as unknown as {
            results: { name: string; error: string | null }[];
          }
        ).results
    );
    expect(errors).toEqual([]);
    expect(results.length).toBeGreaterThan(10);
    const failed = results.filter((r) => r.error !== null);
    expect(
      failed,
      failed.map((f) => `${f.name}: ${f.error}`).join('\n\n')
    ).toEqual([]);
  });
}
