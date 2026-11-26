import { ografConformance } from 'taktful/conformance';
import { mount, readManifest } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

// Declared -1: an update tweens what the new data changes at the step on
// screen, so its length depends on the step. The suite updates at step 0,
// where neither a new answer nor new shares show, so nothing moves; steps
// 1 and 2 are timed below.
ografConformance(test, expect, 'quiz', {
  updateDurations: [
    {
      data: {
        correct: 1,
        alternatives: [
          { text: 'Jupiter', percentage: 10 },
          { text: 'Saturn', percentage: 70 },
          { text: 'Uranus', percentage: 15 },
          { text: 'Neptune', percentage: 5 },
        ],
      },
      duration: 0,
    },
  ],
});

const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #666 !important; }',
  });

test.describe('quiz', () => {
  test('three steps with goto and delta', async ({ page }) => {
    const g = await mount(page, 'quiz');
    const step = () => g.eval('.quiz', (el) => el.dataset.step);
    await backdrop(page);
    expect(await g.play()).toEqual({ statusCode: 200, currentStep: 0 });
    expect(await step()).toBe('0');
    expect(await g.play()).toEqual({ statusCode: 200, currentStep: 1 });
    expect(await g.opacity('.alternative:not(.correct)')).toBeCloseTo(0.45);
    expect(await g.play({ goto: 2 })).toEqual({
      statusCode: 200,
      currentStep: 2,
    });
    await expect(page).toHaveScreenshot('quiz-step-2.png');
    expect(await g.play({ delta: -2, skipAnimation: true })).toEqual({
      statusCode: 200,
      currentStep: 0,
    });
    expect(await g.play({ goto: 3 })).toEqual({ statusCode: 200 });
    expect(await step()).toBeUndefined();
  });

  test('new shares move the bars in step 2', async ({ page }) => {
    const g = await mount(page, 'quiz');
    await g.play({ goto: 2, skipAnimation: true });
    const width = () =>
      g.eval('.fill', (el) => new DOMMatrix(getComputedStyle(el).transform).a);
    expect(await width()).toBeCloseTo(0.46);
    await g.update({
      alternatives: [
        { text: 'Jupiter', percentage: 10 },
        { text: 'Saturn', percentage: 70 },
        { text: 'Uranus', percentage: 15 },
        { text: 'Neptune', percentage: 5 },
      ],
    });
    expect(await width()).toBeCloseTo(0.1);
  });

  // Every way into a step takes the length the manifest declares for it: a
  // first play (with goto) and a move from each of the other steps, back
  // ones included. The conformance suite times only a first play into step
  // 0 and a move from step n - 1 into step n, within ±250 ms. Here the
  // length is read exactly, on a clock the test moves: 1 ms before the
  // declared length the call is still pending, and at it the call has
  // settled.
  const declared = (step: number) => {
    const play = readManifest('quiz').actionDurations?.find(
      (d) => d.type === 'playAction'
    );
    const steps = play && 'steps' in play ? (play.steps ?? []) : [];
    return steps.find((s) => s.step === step)?.duration;
  };
  // With every share at 0 no bar grows into step 2, and step 2 still takes
  // its declared length.
  const noVotes = {
    alternatives: [
      { text: 'Jupiter', percentage: 0 },
      { text: 'Saturn', percentage: 0 },
      { text: 'Uranus', percentage: 0 },
      { text: 'Neptune', percentage: 0 },
    ],
  };
  const ways = [0, 1, 2].flatMap((to) =>
    (['a first play', 0, 1, 2] as const)
      .filter((from) => from !== to)
      .map((from) => ({ to, from, data: undefined as unknown }))
  );
  for (const from of ['a first play', 0, 1] as const) {
    ways.push({ to: 2, from, data: noVotes });
  }
  for (const { to, from, data } of ways) {
    const fromWhat = from === 'a first play' ? from : `step ${from}`;
    const withWhat = data ? ' with every share at 0' : '';
    test(`step ${to} from ${fromWhat}${withWhat} takes the declared length`, async ({
      page,
    }) => {
      const g = await mount(page, 'quiz', { clock: 'manual', data });
      // When the play starts, and its index among the calls begun.
      let start = 0;
      let call = 0;
      if (from !== 'a first play') {
        await g.begin('playAction', { goto: from, skipAnimation: true });
        start = 100;
        call = 1;
        await g.advance(start);
      }
      await g.begin('playAction', { goto: to });
      if (data) {
        // The page shows the data's shares, not the defaults (Fable).
        expect(
          await g.eval('.quiz', (el) =>
            [...el.querySelectorAll('.share')].map((s) => s.textContent)
          )
        ).toEqual(['0 %', '0 %', '0 %', '0 %']);
      }
      const ms = declared(to)!;
      await g.advance(start + ms - 1);
      expect(await g.pending(200)).toEqual([call]);
      await g.advance(start + ms);
      expect((await g.settled())[call]).toEqual({
        statusCode: 200,
        currentStep: to,
      });
    });
  }

  // The update's -1, at the steps where it shows (step 0 is in the
  // conformance suite).
  for (const [step, data, expected] of [
    // The highlight moves to the new answer (0.5 s).
    [1, { correct: 1 }, 500],
    // The bars move to the new shares (0.8 s).
    [
      2,
      {
        alternatives: [
          { text: 'Jupiter', percentage: 10 },
          { text: 'Saturn', percentage: 70 },
          { text: 'Uranus', percentage: 15 },
          { text: 'Neptune', percentage: 5 },
        ],
      },
      800,
    ],
  ] as const) {
    test(`an update at step ${step} takes ${expected} ms`, async ({ page }) => {
      const g = await mount(page, 'quiz');
      await g.play({ goto: step, skipAnimation: true });
      const { ms, result } = await g.timed('updateAction', { data });
      expect(result).toEqual({ statusCode: 200 });
      expect(Math.abs(ms - expected), `${ms} ms`).toBeLessThan(250);
    });
  }
});
