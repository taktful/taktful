import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

ografConformance(test, expect, 'voting', {
  updateData: { message: 'closing' },
});

test('start voting now, one letter at a time', async ({ page }) => {
  const g = await mount(page, 'voting');
  await page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });
  await g.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('voting.png');
  // Split in render: a span per letter, none for the spaces. Each word's
  // letters are in a wrapper that keeps the word on one line.
  expect(
    await g.eval('.message', (el) => el.querySelectorAll('.char').length)
  ).toBe(14);
});

test('a new message comes up in place', async ({ page }) => {
  const g = await mount(page, 'voting');
  await g.play({ skipAnimation: true });
  expect(await g.update({ message: 'closed', detail: '' })).toEqual({
    statusCode: 200,
  });
  expect(await g.text('.message')).toBe('Voting has closed');
  // The last letter: the last one in the last word's wrapper.
  expect(await g.opacity('.message > :last-child > .char:last-child')).toBe(1);
  // No detail, no line for it.
  expect(await g.eval('.detail', (el) => getComputedStyle(el).display)).toBe(
    'none'
  );
});
