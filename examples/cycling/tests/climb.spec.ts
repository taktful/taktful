import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

ografConformance(test, expect, 'climb', { updateData: { remaining: 1.5 } });

test('the marker follows the slope and the finish, including a flat route', async ({
  page,
}) => {
  const g = await mount(page, 'climb', {
    data: { remaining: 10, grades: [10, 0, 0, 0, 0, 0, 0, 0, 0, 10] },
  });
  await g.play({ skipAnimation: true });
  const position = () =>
    g.eval('.marker', (el) => [el.style.left, el.style.bottom]);
  expect(await position()).toEqual(['0%', '56px']);
  await g.update({ remaining: 9.5 });
  expect(await position()).toEqual(['5%', '74.5px']);
  await g.update({ remaining: 0 }, { skipAnimation: true });
  expect(await position()).toEqual(['100%', '130px']);
  await g.update({ grades: Array(10).fill(0) }, { skipAnimation: true });
  expect(await position()).toEqual(['100%', '56px']);
  expect(await g.text('.average')).toBe('0.0% average');
});
