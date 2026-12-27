import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

ografConformance(test, expect, 'breakaway', { updateData: { lead: 51 } });

test('expand the group, drop a rider and return to the gap', async ({
  page,
}) => {
  const g = await mount(page, 'breakaway');
  await g.play({ skipAnimation: true });
  expect(await g.text('.lead')).toBe('1:38');
  const clip = () => g.eval('.riders', (el) => getComputedStyle(el).clipPath);
  expect(await clip()).toContain('100%');
  await g.play({ delta: 1 });
  expect(await clip()).not.toContain('100%');
  await g.update({
    lead: 5,
    riders: [{ bib: 17, name: 'M. Costa', team: 'RAY', jersey: '#ffce47' }],
  });
  expect(await g.text('.lead')).toBe('0:05');
  expect(await g.text('.name')).toBe('M. Costa');
  expect(await g.eval('.riders', (el) => el.childElementCount)).toBe(1);
  await g.play({ delta: -1 });
  expect(await clip()).toContain('100%');
});

test('the longest lead fits before the cut corner', async ({ page }) => {
  const g = await mount(page, 'breakaway', { data: { lead: 5999 } });
  await g.play({ skipAnimation: true });
  expect(await g.text('.lead')).toBe('99:59');
  expect(await g.eval('.header', (el) => el.scrollWidth - el.clientWidth)).toBe(
    0
  );
});
