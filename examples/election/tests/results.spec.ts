import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'results', {
  updateData: { subtitle: 'Projection at 23:55' },
});

/** Stand-in for the studio feed. */
const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

const shares = (g: Awaited<ReturnType<typeof mount>>) =>
  g.eval('.columns', (el) =>
    [...el.querySelectorAll('.share')].map((s) => s.textContent)
  );

const heights = (g: Awaited<ReturnType<typeof mount>>) =>
  g.eval('.columns', (el) =>
    [...el.querySelectorAll<HTMLElement>('.bar')].map((b) => b.offsetHeight)
  );

test.describe('results', () => {
  test('steps: the shares, then the change, and back', async ({ page }) => {
    const g = await mount(page, 'results');
    await backdrop(page);
    expect(await g.play()).toEqual({ statusCode: 200, currentStep: 0 });
    expect(await shares(g)).toEqual([
      '27.8%',
      '8.4%',
      '6.6%',
      '12.9%',
      '25.9%',
      '16.1%',
    ]);
    // 27.8% of 400 px under an axis of 40%.
    expect((await heights(g))[0]).toBe(278);
    expect(await g.opacity('.change')).toBe(0);
    expect(await g.play()).toEqual({ statusCode: 200, currentStep: 1 });
    expect(await g.opacity('.change')).toBe(1);
    expect(
      await g.eval('.columns', (el) =>
        [...el.querySelectorAll('.change')].map((c) => c.textContent)
      )
    ).toEqual(['+3.5', '+1.3', '−2.6', '−1.9', '−1.6', '+2.7']);
    await expect(page).toHaveScreenshot('results-step-1.png');
    expect(await g.play({ delta: -1 })).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
    expect(await g.opacity('.change')).toBe(0);
  });

  test('a new count grows the bars in place, twice', async ({ page }) => {
    const g = await mount(page, 'results');
    await g.play({ skipAnimation: true });
    const data = (share: number) => ({
      parties: [
        {
          short: 'SF',
          name: 'Social Front',
          color: '#ef3e4a',
          share,
          previous: 24.3,
        },
        {
          short: 'GW',
          name: 'Green Wave',
          color: '#1fb57a',
          share: 8.4,
          previous: 7.1,
        },
      ],
    });
    // Other parties: taken out and in again.
    expect(await g.update(data(30))).toMatchObject({ statusCode: 200 });
    expect(await shares(g)).toEqual(['30.0%', '8.4%']);
    // The same parties: in place. What shows is each update's data.
    expect(await g.update(data(20))).toMatchObject({ statusCode: 200 });
    expect(await shares(g)).toEqual(['20.0%', '8.4%']);
    expect((await heights(g))[0]).toBe(200);
    expect(await g.update(data(35.5))).toMatchObject({ statusCode: 200 });
    expect(await shares(g)).toEqual(['35.5%', '8.4%']);
    expect((await heights(g))[0]).toBe(355);
  });

  test('a share above the axis is refused', async ({ page }) => {
    const g = await mount(page, 'results');
    await g.play({ skipAnimation: true });
    const refused = (await g.update({
      parties: [
        {
          short: 'SF',
          name: 'Social Front',
          color: '#ef3e4a',
          share: 41,
          previous: 24.3,
        },
      ],
    })) as { statusCode: number; statusMessage: string };
    expect(refused.statusCode).toBe(400);
    expect(refused.statusMessage).toMatch(/SF has more than the axis, 40%/);
  });
});
