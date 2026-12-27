import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

const parties = [
  { short: 'SF', name: 'Social Front', color: '#ef3e4a', seats: 48 },
  { short: 'GW', name: 'Green Wave', color: '#1fb57a', seats: 14 },
  { short: 'LF', name: 'Liberal Forum', color: '#f5a524', seats: 11 },
  { short: 'RL', name: 'Rural League', color: '#9b7bf7', seats: 22 },
  { short: 'MU', name: 'Moderate Union', color: '#3a7bf6', seats: 45 },
  { short: 'NB', name: 'Northern Bloc', color: '#17bfd3', seats: 29 },
];
/** Two seats from MU to SF. */
const swapped = parties.map((p) =>
  p.short === 'SF'
    ? { ...p, seats: 50 }
    : p.short === 'MU'
      ? { ...p, seats: 43 }
      : p
);

ografConformance(test, expect, 'seats', {
  updateData: { parties: swapped },
  customPayloads: { coalition: { parties: 'SF,GW,RL' } },
});

/** Stand-in for the studio feed. */
const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

const counts = (g: Awaited<ReturnType<typeof mount>>) =>
  g.eval('.legend', (el) =>
    [...el.querySelectorAll('.count')].map((c) => c.textContent)
  );

const fills = (g: Awaited<ReturnType<typeof mount>>) =>
  g.eval('.chamber', (el) =>
    [...el.querySelectorAll('circle')].map((c) =>
      getComputedStyle(c).fill.replace(/\s/g, '')
    )
  );

test.describe('seats', () => {
  test('on air', async ({ page }) => {
    const g = await mount(page, 'seats');
    await backdrop(page);
    expect(await g.play()).toEqual({ statusCode: 200, currentStep: 0 });
    expect(
      await g.eval('.chamber', (el) => el.querySelectorAll('circle').length)
    ).toBe(169);
    expect(await counts(g)).toEqual(['48', '14', '11', '22', '45', '29']);
    await expect(page).toHaveScreenshot('seats-on-air.png');
  });

  test('seats that change hands are recoloured, and the counts follow', async ({
    page,
  }) => {
    const g = await mount(page, 'seats');
    await g.play({ skipAnimation: true });
    const before = await fills(g);
    expect(await g.update({ parties: swapped })).toMatchObject({
      statusCode: 200,
    });
    expect(await counts(g)).toEqual(['50', '14', '11', '22', '43', '29']);
    const after = await fills(g);
    // Seats 48 and 49, the two after SF's, were GW's; the wedges after
    // them move up by two until MU, which gives two away.
    expect(after.filter((f, i) => f !== before[i]).length).toBeGreaterThan(0);
    expect(after[49]).toBe('rgb(239,62,74)');
    // A second update: what shows is the new data, not the first update's.
    await g.update({ parties });
    expect(await counts(g)).toEqual(['48', '14', '11', '22', '45', '29']);
    expect(await fills(g)).toEqual(before);
  });

  test('seats not declared yet are grey, and the subtitle counts them', async ({
    page,
  }) => {
    const g = await mount(page, 'seats', {
      data: {
        parties: parties.map((p) => ({ ...p, seats: Math.floor(p.seats / 2) })),
      },
    });
    await backdrop(page);
    await g.play({ skipAnimation: true });
    expect(await g.text('.subtitle')).toBe('83 of 169 seats declared');
    expect((await fills(g)).at(-1)).toBe('rgb(52,60,94)');
    await expect(page).toHaveScreenshot('seats-half-declared.png');
  });

  test('more seats than the chamber has is refused, on air as it was', async ({
    page,
  }) => {
    const g = await mount(page, 'seats');
    await g.play({ skipAnimation: true });
    const refused = (await g.update({
      parties: parties.map((p) => ({ ...p, seats: p.seats + 1 })),
    })) as { statusCode: number; statusMessage: string };
    expect(refused.statusCode).toBe(400);
    expect(refused.statusMessage).toMatch(/175 seats, and the chamber 169/);
    expect(await counts(g)).toEqual(['48', '14', '11', '22', '45', '29']);
  });

  test('a coalition counts its seats against the majority', async ({
    page,
  }) => {
    const g = await mount(page, 'seats', { clock: 'manual' });
    await backdrop(page);
    await g.advance(0);
    await g.begin('playAction');
    await g.advance(2000);
    await g.begin('customAction', {
      id: 'coalition',
      payload: { parties: 'mu, nb, rl' },
    });
    await g.advance(4000);
    expect(await g.text('.bloc .big')).toBe('96');
    expect(await g.text('.bloc .verdict')).toBe('Majority');
    await expect(page).toHaveScreenshot('seats-coalition.png');
    // When it ends, the chamber is as the render left it.
    await g.advance(5700);
    expect(await g.text('.bloc .big')).toBe('');
    expect(await g.opacity('.layer:not(.bloc)')).toBe(1);
    expect(await g.settled()).toEqual([
      { statusCode: 200, currentStep: 0 },
      { statusCode: 200, result: { seats: 96, majority: true, short: 0 } },
    ]);
  });

  test('a coalition short of a majority, and one with a party unknown', async ({
    page,
  }) => {
    const g = await mount(page, 'seats');
    await g.play({ skipAnimation: true });
    expect(
      await g.custom(
        'coalition',
        { parties: 'SF,GW,RL' },
        { skipAnimation: true }
      )
    ).toEqual({
      statusCode: 200,
      result: { seats: 84, majority: false, short: 1 },
    });
    const refused = (await g.custom('coalition', { parties: 'SF,XX' })) as {
      statusCode: number;
      statusMessage: string;
    };
    expect(refused.statusCode).toBe(400);
    expect(refused.statusMessage).toMatch(/No party is called XX/);
  });
});
