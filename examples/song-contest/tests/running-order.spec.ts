import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

ografConformance(test, expect, 'running-order', {
  updateData: { show: 'Semi-final 1' },
});

test('the running order, column by column', async ({ page }) => {
  const g = await mount(page, 'running-order');
  await g.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('running-order.png');
  expect(await g.text('.entry:nth-child(10) .number')).toBe('10');
  expect(await g.text('.entry:nth-child(10) .name')).toBe('Netherlands');
});

test('a new order comes in again, in place', async ({ page }) => {
  const g = await mount(page, 'running-order');
  await g.play({ skipAnimation: true });
  const update = g.update({
    show: 'Semi-final 1',
    entries: [{ country: 'cz' }, { country: 'mt' }, { country: 'rs' }],
  });
  await expect.poll(() => g.opacity('.heading')).toBeLessThan(1);
  expect(await update).toEqual({ statusCode: 200 });
  expect(await g.opacity('.heading')).toBe(1);
  expect(await g.eval('.list', (el) => el.children.length)).toBe(3);
  expect(await g.text('.entry:nth-child(2) .name')).toBe('Malta');
  expect(await g.opacity('.entry:nth-child(3)')).toBe(1);
});
