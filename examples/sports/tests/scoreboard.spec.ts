import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'scoreboard', {
  updateData: { homeScore: 1 },
});

/** Stand-in for the video feed. */
const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

/** A clip-path that shows the whole element. */
const fullyShown = /inset\(0%( 0%){0,3}\)/;

test.describe('scoreboard', () => {
  test('steps: score, then the period, and back', async ({ page }) => {
    const g = await mount(page, 'scoreboard', {
      data: { homeScore: 2, awayScore: 1, period: '2h' },
    });
    await backdrop(page);
    expect(await g.play({ goto: 1, skipAnimation: true })).toEqual({
      statusCode: 200,
      currentStep: 1,
    });
    expect(await g.eval('.period', (el) => el.style.clipPath)).toMatch(
      fullyShown
    );
    await expect(page).toHaveScreenshot('scoreboard-step-1.png');
    expect(await g.play({ delta: -1 })).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
    expect(await g.eval('.period', (el) => el.style.clipPath)).toBe(
      'inset(0% 0% 100%)'
    );
    // Past the last step is the end.
    expect(await g.play({ delta: 2 })).toEqual({ statusCode: 200 });
  });

  test('a new score rolls in place', async ({ page }) => {
    const g = await mount(page, 'scoreboard');
    await g.play({ skipAnimation: true });
    await g.update({ awayScore: 3 });
    expect(await g.text('[data-ref="awayScore"]')).toBe('3');
    expect(await g.opacity('.scoreboard')).toBe(1);
  });

  test('celebrate checks its payload and returns a result', async ({
    page,
  }) => {
    const g = await mount(page, 'scoreboard');
    await g.play({ skipAnimation: true });
    expect(
      await g.custom('celebrate', { team: 'away' }, { skipAnimation: true })
    ).toEqual({ statusCode: 200, result: { team: 'away', celebrations: 1 } });
    expect(
      await g.custom('celebrate', { team: 'away' }, { skipAnimation: true })
    ).toEqual({ statusCode: 200, result: { team: 'away', celebrations: 2 } });
    // The default team, from the schema.
    expect(await g.custom('celebrate', {}, { skipAnimation: true })).toEqual({
      statusCode: 200,
      result: { team: 'home', celebrations: 1 },
    });
    const refused = (await g.custom('celebrate', { team: 'referee' })) as {
      statusCode: number;
      statusMessage: string;
    };
    expect(refused.statusCode).toBe(400);
    expect(refused.statusMessage).toMatch(/payload\.team/);
    // Refused, so still on air.
    expect(await g.opacity('.scoreboard')).toBe(1);
  });
});
