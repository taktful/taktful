import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

test('the lower third shows the name it is given', async ({ page }) => {
  const g = await mount(page, 'lower-third', { data: { name: 'Sam Jones' } });
  await g.play({ skipAnimation: true });
  expect(await g.text('.name')).toBe('Sam Jones');
  expect(await g.opacity('.name')).toBe(1);
});

test('non-real time: a frame depends only on its time', async ({ page }) => {
  const g = await mount(page, 'lower-third', { renderType: 'non-realtime' });
  await g.schedule([
    { timestamp: 0, action: { type: 'playAction', params: {} } },
    { timestamp: 3000, action: { type: 'stopAction', params: {} } },
  ]);
  await g.goToTime(400);
  const shown = await g.frame();
  await g.goToTime(3200);
  await g.goToTime(400);
  expect(await g.frame()).toBe(shown);
});
