import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'goal', {
  updateData: { scorer: 'B. Striker', minute: 88 },
});

/** Stand-in for the video feed. */
const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

test.describe('goal', () => {
  test('on air, and back to rest', async ({ page }) => {
    const g = await mount(page, 'goal', {
      data: { scorer: 'E. Haaland', minute: 67 },
    });
    await backdrop(page);
    expect(await g.opacity('.goal')).toBe(0);
    expect(await g.play()).toEqual({ statusCode: 200, currentStep: 0 });
    await expect(page).toHaveScreenshot('goal-on-air.png');
    await g.stop();
    expect(await g.opacity('.goal')).toBe(0);
    // Back to the stylesheet: nothing the takeout wrote is left.
    expect(await g.eval('.goal', (el) => el.style.cssText)).toBe('');
  });

  test('a new headline comes up letter by letter, in place', async ({
    page,
  }) => {
    const g = await mount(page, 'goal');
    await g.play({ skipAnimation: true });
    expect(await g.update({ headline: 'MÅL!' })).toMatchObject({
      statusCode: 200,
    });
    expect(await g.eval('.headline', (el) => el.children.length)).toBe(4);
    expect(await g.text('.headline')).toBe('MÅL!');
    expect(await g.opacity('.headline span:last-child')).toBe(1);
  });

  test('letters wait their turn hidden, in the take and in an update', async ({
    page,
  }) => {
    /**
     * The last letter's opacity at the first frame where `ready()` holds:
     * frame by frame, so a slow frame cannot make the check pass.
     */
    const lastWhen = (
      g: Awaited<ReturnType<typeof mount>>,
      action: string,
      data: object,
      ready: string
    ) =>
      g.host(
        new Function(
          'el',
          `const root = el.shadowRoot;
           const letters = () => root.querySelectorAll('.headline span');
           const headline = root.querySelector('.headline');
           const ready = ${ready};
           void el.${action}(${JSON.stringify(data)});
           return new Promise((resolve) => {
             const look = () => {
               if (!ready()) return requestAnimationFrame(look);
               const all = letters();
               resolve(Number(getComputedStyle(all[all.length - 1]).opacity));
             };
             requestAnimationFrame(look);
           });`
        ) as (el: unknown) => Promise<number>
      );
    // The take: once the graphic shows and its first letter is on its way,
    // the last (180 ms behind) is still hidden.
    const taking = await mount(page, 'goal');
    expect(
      await lastWhen(
        taking,
        'playAction',
        {},
        "() => root.querySelector('.goal').style.opacity === '1' && Number(letters()[0].style.opacity) > 0"
      )
    ).toBeLessThan(0.2);
    // An update: once its second half has started (the new headline shown
    // again), the new last letter is still hidden.
    const updating = await mount(page, 'goal');
    await updating.play({ skipAnimation: true });
    expect(
      await lastWhen(
        updating,
        'updateAction',
        { data: { headline: 'MÅL!' } },
        "() => headline.textContent === 'MÅL!' && headline.style.opacity === '1'"
      )
    ).toBeLessThan(0.2);
  });
});
