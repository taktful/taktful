import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

// Its play depends on the number of alternatives, and so does an update
// that takes the tag out and in again.
ografConformance(test, expect, 'poll-result', {
  updateDurations: [
    // A new tally for the same poll moves the bars in place.
    {
      data: {
        alternatives: [
          { text: 'Anna', percentage: 20 },
          { text: 'Ben', percentage: 70 },
          { text: 'Chloe', percentage: 10 },
        ],
      },
      duration: 800,
    },
    // Another poll takes out (550) and in: the bars grow from 300 ms, for
    // 800, staggered 50 ms each, so 1050 + 50 per alternative.
    {
      data: {
        question: 'Who scores next?',
        alternatives: [{ text: 'Nobody', percentage: 100 }],
      },
      duration: 1650,
    },
    {
      data: {
        alternatives: ['A', 'B', 'C', 'D', 'E', 'F'].map((text) => ({
          text,
          percentage: 10,
        })),
      },
      duration: 1900,
    },
  ],
});

/** Stand-in for the video feed, so the white text shows. */
const grey = (page: Page) =>
  page.addStyleTag({ content: 'html, body { background: #666 !important; }' });

test('a new tally moves the result bars in place', async ({ page }) => {
  const g = await mount(page, 'poll-result');
  await grey(page);
  await g.play({ skipAnimation: true });
  await expect(page).toHaveScreenshot('poll-result.png');

  // tempo grows it with `scale`, not `transform`.
  const share = () =>
    g.eval('.result:nth-child(2) .result-fill', (el) =>
      parseFloat(getComputedStyle(el).scale)
    );
  expect(await share()).toBeCloseTo(0.31, 2);
  const update = g.update({
    alternatives: [
      { text: 'Anna', percentage: 20 },
      { text: 'Ben', percentage: 70 },
      { text: 'Chloe', percentage: 10 },
    ],
  });
  // In place: the box stays on screen, and the bar moves from where it was.
  await page.waitForTimeout(100);
  expect(await g.opacity('.box')).toBe(1);
  const midway = await share();
  expect(midway).toBeGreaterThan(0.31);
  expect(midway).toBeLessThan(0.7);
  expect(await update).toEqual({ statusCode: 200 });
  expect(await share()).toBeCloseTo(0.7, 2);
  expect(await g.text('.result.leading .result-text')).toBe('Ben');
  expect(await g.text('.result.leading .result-percentage')).toBe('70 %');
});

test('another question swaps the result tag', async ({ page }) => {
  const g = await mount(page, 'poll-result');
  await g.play({ skipAnimation: true });
  const update = g.update({
    question: 'Who scores next?',
    alternatives: [
      { text: 'Yes', percentage: 0 },
      { text: 'No', percentage: 0 },
    ],
  });
  await expect.poll(() => g.opacity('.box')).toBeLessThan(1);
  expect(await update).toEqual({ statusCode: 200 });
  expect(await g.opacity('.box')).toBe(1);
  expect(await g.text('.question')).toBe('Who scores next?');
  // Nobody voted, so nobody leads.
  expect(
    await g.eval('.results', (el) => el.querySelectorAll('.leading').length)
  ).toBe(0);
});
