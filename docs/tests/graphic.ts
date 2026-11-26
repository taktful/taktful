// Checks a graphic-mode demo (src/graphic-demo.ts), for pages.spec.ts and
// built.spec.ts.

import { expect, type Locator, type Page } from '@playwright/test';

/** Is this demo an OGraf graphic on a screen? */
export async function isGraphicDemo(demo: Locator): Promise<boolean> {
  return (await demo.locator('.stage.graphic').count()) > 0;
}

/**
 * Concrete checks for one demo on one page, keyed `<slug>/<name>`. A
 * `sequence` replaces the generic presses of every control; `after` runs
 * after them.
 */
export interface GraphicChecks {
  sequence?: (demo: Locator, page: Page) => Promise<void>;
  after?: (demo: Locator, page: Page) => Promise<void>;
}

/** Waits until every call the demo made has answered. */
export const settled = (demo: Locator) =>
  expect(demo).toHaveAttribute('data-pending', '0');

/** Presses a control and waits for its answer. */
export async function press(demo: Locator, label: string) {
  await demo
    .locator('.bar')
    .getByRole('button', { name: label, exact: true })
    .click();
  await settled(demo);
}

/** Every answer is 200, or what the demo's data-expects gives for its label. */
async function answersAsExpected(demo: Locator, name: string) {
  const expects = JSON.parse(
    (await demo.getAttribute('data-expects')) ?? '{}'
  ) as Record<string, number>;
  const lines = await demo.locator('.log li').evaluateAll((lis) =>
    lis.map((li) => ({
      action: (li as HTMLElement).dataset.action ?? '',
      status: (li as HTMLElement).dataset.status,
      text: li.textContent ?? '',
    }))
  );
  for (const line of lines)
    expect(
      line.status,
      `demo ${name}: ${line.text} (expected ${expects[line.action] ?? 200})`
    ).toBe(String(expects[line.action] ?? 200));
  await expect(demo.locator('.log li.err'), `demo ${name}`).toHaveCount(0);
  return lines;
}

/** A real-time graphic demo: its load, autoplay, controls and Rebuild. */
export async function checkLiveGraphic(
  demo: Locator,
  page: Page,
  name: string,
  checks: GraphicChecks = {}
) {
  await expect(demo, `demo ${name}`).toHaveAttribute('data-state', 'live');
  const autoplay = (await demo.getAttribute('data-autoplay')) !== null;
  if (autoplay) {
    await expect(demo.locator('.log li[data-autoplay]')).toHaveCount(1);
    await settled(demo);
  }
  let presses = 0;
  if (checks.sequence) await checks.sequence(demo, page);
  else {
    const buttons = demo.locator('.bar button:not(.ghost)');
    presses = await buttons.count();
    for (let j = 0; j < presses; j++) await buttons.nth(j).click();
    await settled(demo);
    // One line per press, plus the load's and the autoplay's.
    await expect(demo.locator('.log li[data-status]')).toHaveCount(
      presses + 1 + (autoplay ? 1 : 0)
    );
  }
  await answersAsExpected(demo, name);
  await checks.after?.(demo, page);
  await expect(demo.locator('.demo-error'), `demo ${name}`).toHaveCount(0);

  // Rebuild mounts it again: a log with only the new load's line. A second
  // autoplay would add one.
  await demo.getByRole('button', { name: 'Rebuild' }).click();
  await expect(demo.locator('.log li[data-action="load"]')).toHaveCount(1);
  await settled(demo);
  await page.waitForTimeout(300);
  await settled(demo);
  const lines = await answersAsExpected(demo, name);
  expect(
    lines.map((l) => l.text),
    `demo ${name} after Rebuild`
  ).toEqual(['load: 200']);
}
