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
  // A failed seek leaves a frame that can't be relied on: check each one.
  const ok = { statusCode: 200 };
  expect(await g.goToTime(400)).toMatchObject(ok);
  const shown = await g.frame();
  expect(await g.goToTime(3200)).toMatchObject(ok);
  expect(await g.goToTime(400)).toMatchObject(ok);
  expect(await g.frame()).toBe(shown);
});
