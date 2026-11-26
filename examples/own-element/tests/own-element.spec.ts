import { ografConformance } from 'taktful/conformance';
import { mount, readManifest } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// One text box, three ways to make its element. Each passes the same
// conformance suite and draws the same pixels: one baseline,
// text-box.png, a copy of starter/tests/text-box.spec.ts-snapshots.
// tests/same-baseline.ts, run by `pnpm check`, fails when the two differ.
const ways = ['text-box-class', 'text-box-lit', 'text-box-by-hand'];

for (const id of ways) {
  ografConformance(test, expect, id, {
    updateData: { text: 'Updated' },
    // text-box-lit declares -1: a new colour in place, a new text out and in.
    updateDurations:
      id === 'text-box-lit'
        ? [
            { data: { color: '#ff0000' }, duration: 0 },
            { data: { text: 'New' }, duration: 900 },
          ]
        : [],
  });

  test(`${id} draws the starter's text box`, async ({ page }) => {
    const g = await mount(page, id, { data: { text: 'On air' } });
    await g.play({ skipAnimation: true });
    await expect(page).toHaveScreenshot('text-box.png');
  });
}

test.describe('text-box-class', () => {
  test('has a method of its own besides the OGraf ones', async ({ page }) => {
    const g = await mount(page, 'text-box-class');
    const onAir = () => g.host((el) => (el as { onAir?: boolean }).onAir);
    expect(await onAir()).toBe(false);
    await g.play({ skipAnimation: true });
    expect(await onAir()).toBe(true);
    await g.stop({ skipAnimation: true });
    expect(await onAir()).toBe(false);
  });
});

test.describe('text-box-lit', () => {
  test('is real time only, without the non-real-time methods', async ({
    page,
  }) => {
    const g = await mount(page, 'text-box-lit');
    expect(
      await g.host((el) => {
        const methods = el as unknown as Record<string, unknown>;
        return [typeof methods.goToTime, typeof methods.setActionsSchedule];
      })
    ).toEqual(['undefined', 'undefined']);
  });

  test('a new colour changes in place, without a retake', async ({ page }) => {
    const g = await mount(page, 'text-box-lit');
    await g.play({ skipAnimation: true });
    const { ms } = await g.timed('updateAction', {
      data: { color: '#ff0000' },
    });
    expect(ms).toBeLessThan(100);
    expect(
      await g.eval('.box', (el) => getComputedStyle(el).borderLeftColor)
    ).toBe('rgb(255, 0, 0)');
    expect(await g.opacity('.box')).toBe(1);
  });

  test('Lit draws the box, and an update draws it again', async ({ page }) => {
    const g = await mount(page, 'text-box-lit', { data: { text: 'First' } });
    await g.play({ skipAnimation: true });
    expect(await g.text('.box span')).toBe('First');
    await g.update({ text: 'Second' }, { skipAnimation: true });
    expect(await g.text('.box span')).toBe('Second');
    expect(await g.opacity('.box')).toBe(1);
  });
});

test.describe('text-box-by-hand', () => {
  test('non-real-time frames come from the plan, on a manual program', async ({
    page,
  }) => {
    const g = await mount(page, 'text-box-by-hand', {
      renderType: 'non-realtime',
    });
    await g.schedule([
      { timestamp: 0, action: { type: 'playAction', params: {} } },
      { timestamp: 1000, action: { type: 'stopAction', params: {} } },
    ]);
    const look = () =>
      g.eval('.box', (el) => [
        getComputedStyle(el).opacity,
        el.style.translate,
      ]);
    await g.goToTime(250);
    const [opacity] = await look();
    expect(Number(opacity)).toBeGreaterThan(0.5);
    expect(Number(opacity)).toBeLessThan(1);
    await g.goToTime(700);
    expect(await look()).toEqual(['1', '0px']);
    await g.goToTime(2000);
    expect((await look())[0]).toBe('0');
  });

  test('load() refuses missing params and an unknown render type', async ({
    page,
  }) => {
    await page.goto('/');
    const statuses = await page.evaluate(async (main) => {
      const module = (await import(`/${main}?componentId=load-check`)) as {
        default: CustomElementConstructor;
      };
      customElements.define('text-box-load-check', module.default);
      type Loads = { load(params: unknown): Promise<{ statusCode: number }> };
      const make = () =>
        document.body.appendChild(
          document.createElement('text-box-load-check')
        ) as unknown as Loads;
      return [
        (await make().load(undefined)).statusCode,
        (await make().load({ renderType: 'foo', renderCharacteristics: {} }))
          .statusCode,
      ];
    }, readManifest('text-box-by-hand').main);
    expect(statuses).toEqual([400, 400]);
  });

  // A non-real-time load waits for the planner it imports; a second load()
  // meanwhile is refused, whichever comes first, and the first load's
  // render type is the one the element keeps.
  test('a second load() while the first runs is refused, in either order', async ({
    page,
  }) => {
    await page.goto('/');
    const results = await page.evaluate(async (main) => {
      const module = (await import(`/${main}?componentId=load-twice`)) as {
        default: CustomElementConstructor;
      };
      customElements.define('text-box-load-twice', module.default);
      type Element = {
        load(params: unknown): Promise<{ statusCode: number }>;
        goToTime(params: unknown): Promise<{
          statusCode: number;
          statusMessage?: string;
        }>;
      };
      const both = async (first: string, second: string) => {
        const element = document.body.appendChild(
          document.createElement('text-box-load-twice')
        ) as unknown as Element;
        const load = (renderType: string) =>
          element.load({ renderType, renderCharacteristics: {} });
        const statuses = (await Promise.all([load(first), load(second)])).map(
          (r) => r.statusCode
        );
        return { statuses, seek: await element.goToTime({ timestamp: 0 }) };
      };
      return [
        await both('non-realtime', 'realtime'),
        await both('realtime', 'non-realtime'),
      ];
    }, readManifest('text-box-by-hand').main);
    expect(results).toEqual([
      { statuses: [200, 409], seek: { statusCode: 200 } },
      {
        statuses: [200, 409],
        seek: { statusCode: 409, statusMessage: 'Rendering real-time' },
      },
    ]);
  });

  test('a schedule is read in time order, without entries it cannot use', async ({
    page,
  }) => {
    const g = await mount(page, 'text-box-by-hand', {
      renderType: 'non-realtime',
    });
    expect(
      await g.schedule([
        { timestamp: 1000, action: { type: 'stopAction', params: {} } },
        { timestamp: Number.NaN, action: { type: 'stopAction', params: {} } },
        { timestamp: 500 },
        { timestamp: 0, action: { type: 'playAction' } },
      ] as never)
    ).toBeUndefined();
    const opacity = async (ms: number) => {
      expect(await g.goToTime(ms)).toMatchObject({ statusCode: 200 });
      return g.eval('.box', (el) => getComputedStyle(el).opacity);
    };
    expect(await opacity(700)).toBe('1');
    expect(await opacity(2000)).toBe('0');
  });

  test('an update that changes nothing does not animate', async ({ page }) => {
    const g = await mount(page, 'text-box-by-hand', {
      data: { text: 'Same' },
    });
    await g.play({ skipAnimation: true });
    const { ms } = await g.timed('updateAction', { data: { text: 'Same' } });
    expect(ms).toBeLessThan(100);
  });
});
