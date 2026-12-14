import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test as base, type Page } from '@playwright/test';
import { mount, type MountedGraphic } from '@taktful/vite/testing';

const chrome115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

const oldChrome = base.extend({
  page: async ({ baseURL }, use) => {
    base.skip(!existsSync(chrome115), `No Chrome 115 at ${chrome115}`);
    const browser = await chromium.launch({
      executablePath: chrome115,
      args: ['--headless=new', '--no-sandbox'],
    });
    try {
      expect(browser.version()).toMatch(/^115\./);
      await use(await browser.newPage({ baseURL }));
    } finally {
      await browser.close();
    }
  },
});

// A PNG's width and height follow its signature and IHDR header.
const size = (png: Buffer) => [png.readUInt32BE(16), png.readUInt32BE(20)];

const customScreen = {
  viewport: { width: 640, height: 360 },
  screen: { width: 1000, height: 900 },
};

const routeOtherSite = (page: Page) =>
  page.route('http://other.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<p>Other site</p>' })
  );

// A later resize can hide what the first script on a new page saw.
const recordDimensions = (page: Page) =>
  page.addInitScript(() => {
    Object.assign(window, {
      initialDimensions: [innerWidth, innerHeight, screen.width, screen.height],
    });
  });

const initialDimensions = (page: Page) =>
  page.evaluate(
    () =>
      (window as Window & { initialDimensions?: number[] }).initialDimensions
  );

const unmutedPlay = (g: MountedGraphic) =>
  g.eval('video', async (el) => {
    const video = el as HTMLVideoElement;
    video.muted = false;
    try {
      await video.play();
      return 'playing';
    } catch (error) {
      return (error as DOMException).name;
    }
  });

for (const [browser, test] of [
  ['Chromium', base],
  ['Chrome 115', oldChrome],
] as const) {
  test.describe(browser, () => {
    test('a viewport screenshot preserves the autoplay refusal', async ({
      page,
    }) => {
      await mount(page, 'flick');
      const g = await mount(page, 'flick', { userGesture: false });
      const activated = () =>
        g.host(() => navigator.userActivation.hasBeenActive);
      expect(await activated()).toBe(false);
      const png = await g.screenshot();
      expect(png.toString('ascii', 1, 4)).toBe('PNG');
      expect(await activated()).toBe(false);
      const outcome = await unmutedPlay(g);
      expect(outcome).toBe('NotAllowedError');
      await page.screenshot();
      expect(await activated()).toBe(true);
    });

    test('a viewport screenshot without a gesture keeps the page scale', async ({
      page,
      baseURL,
    }) => {
      const scaled = await page
        .context()
        .browser()!
        .newPage({
          baseURL,
          viewport: { width: 640, height: 360 },
          deviceScaleFactor: 2,
        });
      try {
        const g = await mount(scaled, 'flick', { userGesture: false });
        for (let i = 0; i < 3; i++) {
          expect(size(await g.screenshot())).toEqual([1280, 720]);
        }
        expect(await g.host(() => devicePixelRatio)).toBe(2);
        expect(await g.host(() => navigator.userActivation.hasBeenActive)).toBe(
          false
        );
        expect(size(await scaled.screenshot())).toEqual([1280, 720]);
      } finally {
        await scaled.close();
      }
    });

    test('a screenshot leaves later viewport changes to Playwright', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 640, height: 360 });
      const g = await mount(page, 'board', { userGesture: false });
      await g.screenshot();

      await recordDimensions(page);
      const dimensions = () =>
        page.evaluate(() => [
          innerWidth,
          innerHeight,
          screen.width,
          screen.height,
        ]);
      await page.setViewportSize({ width: 700, height: 500 });
      await mount(page, 'board', { userGesture: false });
      expect(await initialDimensions(page)).toEqual([700, 500, 700, 500]);
      expect(await dimensions()).toEqual([700, 500, 700, 500]);

      await page.setViewportSize({ width: 900, height: 600 });
      await mount(page, 'board');
      expect(await initialDimensions(page)).toEqual([900, 600, 900, 600]);
      expect(await dimensions()).toEqual([900, 600, 900, 600]);

      await page.setViewportSize({ width: 500, height: 700 });
      await page.reload();
      expect(await initialDimensions(page)).toEqual([500, 700, 500, 700]);
      expect(await dimensions()).toEqual([500, 700, 500, 700]);

      // Chrome 115 switches renderer on a cross-site navigation.
      await routeOtherSite(page);
      await page.setViewportSize({ width: 700, height: 500 });
      await page.goto('http://other.test/');
      expect(await initialDimensions(page)).toEqual([700, 500, 700, 500]);
      expect(await dimensions()).toEqual([700, 500, 700, 500]);
    });

    test('a screenshot keeps a custom screen through reload and mount', async ({
      page,
      baseURL,
    }) => {
      const custom = await page
        .context()
        .browser()!
        .newPage({ baseURL, ...customScreen });
      try {
        // Playwright can return a fresh size on each read.
        const viewportSize = custom.viewportSize.bind(custom);
        custom.viewportSize = () => ({ ...viewportSize()! });
        const screenSize = () =>
          custom.evaluate(() => [screen.width, screen.height]);
        const g = await mount(custom, 'board', { userGesture: false });
        await g.screenshot();
        await custom.reload();
        expect(await screenSize()).toEqual([1000, 900]);
        await mount(custom, 'board', { userGesture: false });
        expect(await screenSize()).toEqual([1000, 900]);
      } finally {
        await custom.close();
      }
    });

    test('setting the same viewport resets a custom screen before navigation', async ({
      page,
      baseURL,
    }) => {
      const context = await page
        .context()
        .browser()!
        .newContext({ baseURL, ...customScreen });
      try {
        for (const navigation of ['reload', 'cross-site']) {
          const afterReset = async (capture: 'graphic' | 'page') => {
            const p = await context.newPage();
            const g = await mount(p, 'board', { userGesture: false });
            if (capture === 'graphic') await g.screenshot();
            else await p.screenshot();
            await recordDimensions(p);
            await routeOtherSite(p);
            await p.setViewportSize(customScreen.viewport);
            if (navigation === 'reload') await p.reload();
            else await p.goto('http://other.test/');
            return [
              await initialDimensions(p),
              await p.evaluate(() => [screen.width, screen.height]),
            ];
          };
          expect(await afterReset('graphic'), navigation).toEqual(
            await afterReset('page')
          );
        }
      } finally {
        await context.close();
      }
    });

    test('setViewportSize waits for the screenshot session to update its screen', async ({
      page,
    }) => {
      const context = page.context();
      const cdp = await context.newCDPSession(page);
      context.newCDPSession = async () => cdp;
      const g = await mount(page, 'board', { userGesture: false });
      await g.screenshot();

      // Record the override only when the browser has acknowledged it.
      let applied: unknown;
      const send = cdp.send.bind(cdp);
      cdp.send = async (method, params, options) => {
        const result = await send(method, params, options);
        if (method === 'Emulation.setDeviceMetricsOverride') applied = params;
        return result;
      };
      await page.setViewportSize({ width: 800, height: 450 });
      expect(applied).toMatchObject({ screenWidth: 800, screenHeight: 450 });
    });

    test('a screenshot keeps the mobile layout and screen', async ({
      page,
      baseURL,
    }) => {
      const mobile = await page
        .context()
        .browser()!
        .newPage({
          baseURL,
          isMobile: true,
          viewport: { width: 390, height: 720 },
          screen: { width: 390, height: 850 },
          deviceScaleFactor: 2,
        });
      try {
        const g = await mount(mobile, 'board', { userGesture: false });
        const dimensions = () =>
          g.host(() => [
            innerWidth,
            innerHeight,
            screen.width,
            screen.height,
            screen.orientation.type,
            visualViewport!.scale,
          ]);
        const layout = () => [innerWidth, visualViewport!.scale];
        const initialLayout = await g.host(layout);
        const before = await dimensions();
        await g.screenshot();
        expect(await dimensions()).toEqual(before);

        // Even setting the same viewport resets a custom screen.
        await mobile.setViewportSize({ width: 390, height: 720 });
        await mobile.reload();
        expect(
          await mobile.evaluate(() => [screen.width, screen.height])
        ).toEqual([390, 720]);
        expect(await mobile.evaluate(layout)).toEqual(initialLayout);
      } finally {
        await mobile.close();
      }
    });

    for (const scale of [1.5, 2]) {
      test(`a screenshot keeps pinch zoom at ${scale} without a gesture`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 640, height: 360 });
        const g = await mount(page, 'board', { userGesture: false });
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setPageScaleFactor', {
          pageScaleFactor: scale,
        });
        const png = await g.screenshot();
        const after = await g.host(() => ({
          scale: visualViewport!.scale,
          activated: navigator.userActivation.hasBeenActive,
        }));
        expect(size(png)).toEqual(size(await page.screenshot()));
        expect(after).toEqual({ scale, activated: false });
      });
    }

    test('a screenshot keeps pinch zoom in a native window', async ({
      page,
      baseURL,
    }) => {
      const context = await page.context().browser()!.newContext({
        baseURL,
        viewport: null,
        deviceScaleFactor: undefined,
        isMobile: undefined,
      });
      try {
        const native = await context.newPage();
        const g = await mount(native, 'board', { userGesture: false });
        const cdp = await context.newCDPSession(native);
        await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
        const png = await g.screenshot();
        expect(await g.host(() => visualViewport!.scale)).toBe(2);
        expect(await g.host(() => navigator.userActivation.hasBeenActive)).toBe(
          false
        );
        expect(size(png)).toEqual(size(await native.screenshot()));
      } finally {
        await context.close();
      }
    });

    test('a screenshot times out without a gesture when a font never loads', async ({
      page,
    }) => {
      const g = await mount(page, 'board', { userGesture: false });
      await page.route('**/pending.woff2', () => {});
      await g.host(() => {
        const font = new FontFace('Pending', 'url(/pending.woff2)');
        document.fonts.add(font);
        void font.load().catch(() => {});
      });
      expect(await g.host(() => document.fonts.status)).toBe('loading');
      page.setDefaultTimeout(300);
      const start = Date.now();
      await expect(g.screenshot()).rejects.toThrow(/fonts .*loaded/);
      expect(Date.now() - start).toBeGreaterThanOrEqual(250);
      expect(Date.now() - start).toBeLessThan(1500);
      expect(await g.host(() => navigator.userActivation.hasBeenActive)).toBe(
        false
      );
    });

    test('without a gesture, omitted arguments use the callback defaults', async ({
      page,
    }) => {
      const g = await mount(page, 'flick', { userGesture: false });
      const read = (_el: HTMLElement, value = 'omitted') => value;
      expect([await g.host(read), await g.eval('video', read)]).toEqual([
        'omitted',
        'omitted',
      ]);
    });

    test('unmuted autoplay needs a gesture under the default policy', async ({
      page,
    }) => {
      for (const options of [{ userGesture: false }, {}]) {
        const g = await mount(page, 'flick', options);
        const activated = () =>
          g.host(() => navigator.userActivation.hasBeenActive);
        const gesture = options.userGesture !== false;
        expect(await activated()).toBe(gesture);
        // The take plays the muted clip. Stop it, then try it unmuted.
        await g.play();
        await g.stop();
        const outcome = await unmutedPlay(g);
        expect(outcome).toBe(gesture ? 'playing' : 'NotAllowedError');
        expect(await activated()).toBe(gesture);
      }
    });

    test('an unmuted clip reports one refusal per start', async ({ page }) => {
      const warnings: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'warning' && message.text().includes('play()')) {
          warnings.push(message.text());
        }
      });
      const g = await mount(page, 'spool', { userGesture: false });
      await g.eval('video', (el) => {
        (el as HTMLVideoElement).muted = false;
      });
      for (const count of [1, 2]) {
        expect(await g.play()).toMatchObject({ statusCode: 200 });
        await expect.poll(() => warnings.length).toBe(count);
        expect(warnings.at(-1)).toMatch(
          /play\(\) was refused: NotAllowedError/
        );
        await g.stop();
        expect(warnings).toHaveLength(count);
      }
    });

    test('a refused play keeps seeking the picture along the timeline', async ({
      page,
    }) => {
      const g = await mount(page, 'spool', { userGesture: false });
      await g.eval('video', (el) => {
        (el as HTMLVideoElement).muted = false;
      });
      await g.play();
      // A loop takes one second. Look for delivered frames across a lap,
      // without relying on how long a particular seek takes.
      const frames = await g.eval('video', async (el) => {
        const video = el as HTMLVideoElement;
        const seen: number[] = [];
        video.addEventListener('seeked', () => seen.push(video.currentTime));
        await new Promise((resolve) => setTimeout(resolve, 1600));
        return { seen, paused: video.paused };
      });
      expect(frames.paused).toBe(true);
      for (const start of [0, 0.25, 0.5, 0.75]) {
        expect(
          frames.seen.some((t) => t >= start && t < start + 0.25),
          JSON.stringify(frames.seen)
        ).toBe(true);
      }
    });
  });
}
