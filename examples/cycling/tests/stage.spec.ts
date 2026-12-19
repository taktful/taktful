import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

ografConformance(test, expect, 'stage', {
  updateData: { stage: 9, finish: 'Alpe d’Huez' },
});

test('stage opener', async ({ page }) => {
  const g = await mount(page, 'stage');
  await g.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('stage.png');
  await g.update({ finish: 'Passo dello Stelvio', stage: 12, elevation: 2758 });
  expect(await g.text('.finish')).toBe('Passo dello Stelvio');
  expect(await g.text('.stage')).toBe('Stage 12');
  expect(await g.text('[data-ref=elevation]')).toBe('2,758');
});

test('a long summit fits in the sky and the next one regains its size', async ({
  page,
}) => {
  const g = await mount(page, 'stage');
  await g.play({ skipAnimation: true });
  const size = () => g.eval('.finish', (el) => el.style.fontSize);
  const initial = await size();
  await g.update({ finish: 'W'.repeat(28) }, { skipAnimation: true });
  expect(
    await g.eval('.finish', (el) => el.scrollWidth - el.clientWidth)
  ).toBeLessThanOrEqual(1);
  await g.update({ finish: 'Col du Galibier' }, { skipAnimation: true });
  expect(await size()).toBe(initial);
});
