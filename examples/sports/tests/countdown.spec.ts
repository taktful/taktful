import { ografConformance } from 'taktful/conformance';
import { mount } from 'taktful/testing';
import { expect, test, type Page } from '@playwright/test';

ografConformance(test, expect, 'countdown', {
  updateData: { label: 'Remaining' },
});

const backdrop = (page: Page) =>
  page.addStyleTag({
    content: 'html, body { background: #4a5568 !important; }',
  });

test.describe('countdown', () => {
  const play = (timestamp: number) => ({
    timestamp,
    action: { type: 'playAction', params: { skipAnimation: true } },
  });

  test('counts down in real time', async ({ page }) => {
    const g = await mount(page, 'countdown', { data: { duration: 5000 } });
    await backdrop(page);
    await g.play();
    const first = await g.frame();
    await page.waitForTimeout(1100);
    expect(await g.frame()).not.toBe(first);
    await g.stop();
  });

  test('non-real-time frames show the time left at that time', async ({
    page,
  }) => {
    const g = await mount(page, 'countdown', {
      renderType: 'non-realtime',
      data: { duration: 10_000 },
    });
    await backdrop(page);
    await g.schedule([
      { timestamp: 1000, action: { type: 'playAction', params: {} } },
      {
        timestamp: 4000,
        action: { type: 'updateAction', params: { data: { label: 'Hurry' } } },
      },
    ]);
    // 10 s from the play at 1 s: 6 s left at 5 s.
    await g.goToTime(5000);
    await expect(page).toHaveScreenshot('countdown-at-5s.png');
    const at5 = await g.frame();
    await g.goToTime(9000);
    await g.goToTime(5000);
    expect(await g.frame()).toBe(at5);
  });

  test('a new duration in the schedule restarts the count', async ({
    page,
  }) => {
    const g = await mount(page, 'countdown', {
      renderType: 'non-realtime',
      data: { duration: 10_000 },
    });
    await g.schedule([
      play(0),
      {
        timestamp: 3000,
        action: { type: 'updateAction', params: { data: { duration: 5000 } } },
      },
    ]);
    // 5 s from the change at 3 s: at 4 s, the same as a 5 s clock played at 3 s.
    await g.goToTime(4000);
    const restarted = await g.frame();
    const fresh = await mount(page, 'countdown', {
      renderType: 'non-realtime',
      data: { duration: 5000 },
    });
    await fresh.schedule([play(3000)]);
    await fresh.goToTime(4000);
    expect(await fresh.frame()).toBe(restarted);
  });

  // Two label updates continue the count by adding floats: live, the time
  // left at 5 s can be 6000.000000000001, which would show 0:07 and the ring
  // in its colour. Export counts 6000: 0:06, the ring red. The clock rounds
  // the time left to the microsecond, so the two frames are the same.
  test('a count continued over label updates shows what export shows', async ({
    page,
  }) => {
    const data = { duration: 10_000, warning: 6000 };
    const live = await mount(page, 'countdown', { clock: 'manual', data });
    await live.advance(1000);
    await live.begin('playAction');
    await live.advance(4000);
    await live.begin('updateAction', { data: { label: 'Hurry' } });
    await live.advance(4700);
    await live.begin('updateAction', { data: { label: 'Soon' } });
    await live.advance(5000);
    const frame = await live.frame();
    const exported = await mount(page, 'countdown', {
      renderType: 'non-realtime',
      data,
    });
    await exported.schedule([
      { timestamp: 1000, action: { type: 'playAction', params: {} } },
      update(4000, { label: 'Hurry' }),
      update(4700, { label: 'Soon' }),
    ]);
    await exported.goToTime(5000);
    expect(await exported.frame()).toBe(frame);
  });
});

const update = (timestamp: number, data: unknown) => ({
  timestamp,
  action: { type: 'updateAction', params: { data } },
});

/**
 * What the clock drew last, read from the canvas calls: the texts (the time
 * left and the label) and the share of the ring still shown.
 */
interface Drawn {
  texts: string[];
  share: number;
}

const recordDraws = (page: Page) =>
  page.addInitScript(() => {
    const drawn = { texts: [] as string[], share: 0 };
    (window as unknown as { __drawn: Drawn }).__drawn = drawn;
    const proto = CanvasRenderingContext2D.prototype;
    const { clearRect, fillText, arc } = proto;
    proto.clearRect = function (...args) {
      drawn.texts = [];
      drawn.share = 0;
      return clearRect.apply(this, args);
    };
    proto.fillText = function (...args) {
      drawn.texts.push(args[0]);
      return fillText.apply(this, args);
    };
    proto.arc = function (...args) {
      // The ring left: from the top (the track is drawn from 0).
      const [, , radius, start, end] = args;
      if (radius === 136 && start !== 0) {
        drawn.share = (end - start) / (2 * Math.PI);
      }
      return arc.apply(this, args);
    };
  });

const drawn = (page: Page) =>
  page.evaluate(() => (window as unknown as { __drawn: Drawn }).__drawn);

// The count on tempo, live on a clock the test moves and in non-real time
// for the same schedule: what each draws, read from the canvas calls.
test.describe('countdown counts', () => {
  const data = { duration: 10_000 };
  const playAt = (timestamp: number) => ({
    timestamp,
    action: { type: 'playAction', params: {} },
  });
  const stopAt = (timestamp: number) => ({
    timestamp,
    action: { type: 'stopAction', params: {} },
  });
  const exported = async (page: Page, schedule: unknown[], extra = {}) => {
    const g = await mount(page, 'countdown', {
      renderType: 'non-realtime',
      data: { ...data, ...extra },
    });
    await g.schedule(schedule as never);
    return async (ms: number) => {
      await g.goToTime(ms);
      return drawn(page);
    };
  };

  test('a label update goes on with the count', async ({ page }) => {
    await recordDraws(page);
    const g = await mount(page, 'countdown', { clock: 'manual', data });
    await g.advance(1000);
    await g.begin('playAction');
    await g.advance(4000);
    await g.begin('updateAction', { data: { label: 'Hurry' } });
    await g.advance(5000);
    // 6 s of 10 left at 5 s.
    const live = await drawn(page);
    expect(live.texts).toEqual(['0:06', 'HURRY']);
    expect(live.share).toBeCloseTo(0.6, 6);
    const at = await exported(page, [
      playAt(1000),
      update(4000, { label: 'Hurry' }),
    ]);
    expect(await at(5000)).toEqual(live);
  });

  test('a new duration starts the count again', async ({ page }) => {
    await recordDraws(page);
    const g = await mount(page, 'countdown', { clock: 'manual', data });
    await g.advance(1000);
    await g.begin('playAction');
    await g.advance(3000);
    await g.begin('updateAction', { data: { duration: 5000 } });
    await g.advance(4000);
    // 4 s of 5 left, 1 s after the change.
    const live = await drawn(page);
    expect(live.texts).toEqual(['0:04', 'KICK-OFF IN']);
    expect(live.share).toBeCloseTo(0.8, 6);
    const at = await exported(page, [
      playAt(1000),
      update(3000, { duration: 5000 }),
    ]);
    expect(await at(4000)).toEqual(live);
  });

  test('the time stands still while the clock fades out', async ({ page }) => {
    await recordDraws(page);
    const g = await mount(page, 'countdown', { clock: 'manual', data });
    await g.advance(1000);
    await g.begin('playAction');
    await g.advance(5900);
    // 5.1 s left when the takeout starts; it runs to 6200.
    await g.begin('stopAction');
    const times = [6000, 6100, 6180];
    const live: Drawn[] = [];
    for (const ms of times) {
      await g.advance(ms);
      live.push(await drawn(page));
    }
    await g.advance(6300);
    expect((await drawn(page)).texts).toEqual([]);
    expect(await g.settled()).toEqual([
      { statusCode: 200, currentStep: 0 },
      { statusCode: 200 },
    ]);
    const at = await exported(page, [playAt(1000), stopAt(5900)]);
    for (const [i, ms] of times.entries()) {
      expect(live[i]!.texts, `${ms}`).toEqual(['0:06', 'KICK-OFF IN']);
      expect(live[i]!.share, `${ms}`).toBeCloseTo(0.51, 6);
      expect(await at(ms), `${ms}`).toEqual(live[i]);
    }
  });

  test('a stop during the take takes the clock out', async ({ page }) => {
    await recordDraws(page);
    const g = await mount(page, 'countdown', { clock: 'manual', data });
    await g.advance(1000);
    await g.begin('playAction');
    await g.advance(1200);
    await g.begin('stopAction');
    await g.advance(1600);
    expect((await drawn(page)).texts).toEqual([]);
    expect(await g.settled()).toEqual([
      { statusCode: 200, currentStep: 0 },
      { statusCode: 200 },
    ]);
    const at = await exported(page, [playAt(1000), stopAt(1200)]);
    expect((await at(1300)).texts).toEqual(['0:10', 'KICK-OFF IN']);
    expect((await at(1600)).texts).toEqual([]);
  });

  test('a label update after 0:00 shows, and a seek back shows the old one', async ({
    page,
  }) => {
    await recordDraws(page);
    const short = { duration: 1000 };
    const g = await mount(page, 'countdown', { clock: 'manual', data: short });
    await g.advance(100);
    await g.begin('playAction');
    await g.advance(1500);
    expect((await drawn(page)).texts).toEqual(['0:00', 'KICK-OFF IN']);
    await g.begin('updateAction', { data: { label: 'Now' } });
    await g.advance(1600);
    const live = await drawn(page);
    expect(live.texts).toEqual(['0:00', 'NOW']);
    const at = await exported(
      page,
      [playAt(100), update(1500, { label: 'Now' })],
      short
    );
    expect(await at(1600)).toEqual(live);
    expect((await at(1400)).texts).toEqual(['0:00', 'KICK-OFF IN']);
    expect((await at(1600)).texts).toEqual(['0:00', 'NOW']);
  });
});
