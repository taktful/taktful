import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'poll-tag', {
  updateData: { question: 'Another question?' },
});

/** Stand-in for the video feed, so the white text shows. */
const grey = (page: Page) =>
  page.addStyleTag({ content: 'html, body { background: #666 !important; }' });

test('the poll tag keeps its deadline through updates and custom actions', async ({
  page,
}) => {
  // On a clock the test moves, so the deadline is exact.
  const g = await mount(page, 'poll-tag', {
    data: { hold: 2000 },
    clock: 'manual',
  });
  await g.begin('playAction');
  // The take runs 0 → 650; the deadline is 2000 ms after its end, at 2650.
  await g.advance(700);
  await g.begin('updateAction', { data: { question: 'Who wins tonight?' } }); // unchanged
  await g.begin('updateAction', { data: { hold: 'long' } }); // invalid
  await g.begin('customAction', { id: 'no-such-action', payload: null });
  // A real change retakes the tag but keeps the deadline.
  await g.begin('updateAction', {
    data: { question: 'Who scores next?' },
    skipAnimation: true,
  });
  await g.advance(2640);
  expect(await g.opacity('.box')).toBe(1);
  // The takeout from 2650, over 550 ms; the box fades from 100 ms into it.
  await g.advance(2740);
  expect(await g.opacity('.box')).toBe(1);
  await g.advance(2760);
  expect(await g.opacity('.box')).toBeLessThan(1);
  await g.advance(3300);
  expect(await g.opacity('.box')).toBe(0);
  const [play, unchanged, invalid, custom, retake] = (await g.settled()) as {
    statusCode: number;
  }[];
  expect([play, unchanged, invalid, retake]).toMatchObject([
    { statusCode: 200 },
    { statusCode: 200 },
    { statusCode: 200 },
    { statusCode: 200 },
  ]);
  expect(custom!.statusCode).toBeGreaterThanOrEqual(400);
});

test('the poll tag takes itself out after its hold', async ({ page }) => {
  const g = await mount(page, 'poll-tag', { data: { hold: 1000 } });
  await grey(page);
  await g.play();
  expect(await g.opacity('.box')).toBe(1);
  await expect(page).toHaveScreenshot('poll-tag.png');
  await expect.poll(() => g.opacity('.box'), { timeout: 3000 }).toBe(0);
});
