import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mount, ografLiveEqualsExport } from '@taktful/vite/testing';
import { chromium, expect, test, type Page } from '@playwright/test';

const outDir = 'e2e/fixture/dist';

/** Chrome for Testing 115 (vMix's Chromium), where it is installed. */
const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

// Issue 1, item 156: a non-real-time seek answers once every <img> in the
// stage has decoded. The easel (a tempo graphic) preloads its image and
// code in prepare() and makes a new <img> for each at every render; each
// is 16x12 px in a 320 px wide frame, so drawn it is 240 px high, and 0 px
// before it has loaded. Each answer's images are read in the page callback
// that awaits it: a later Playwright call would give them time to load.

/** A 16x12 red PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAMCAIAAADkharWAAAAFUlEQVR4nGP4z8BAEiJN9aiGEaQBAHHwv0EgkUlmAAAAAElFTkSuQmCC',
  'base64'
);
const image = '/__easel/red.png';
const other = '/__easel/other.png';
const code = '/__easel/code.png';

/**
 * Serve the image `delay` ms late, never from a cache, so each new `<img>`
 * loads it again: as `'broken'`, a 404; as `'hung'`, never.
 */
const serve = (page: Page, how: number | 'broken' | 'hung') =>
  page.route('**/__easel/**', async (route) => {
    if (how === 'hung') return;
    if (how === 'broken') return route.fulfill({ status: 404 });
    await new Promise((resolve) => setTimeout(resolve, how));
    await route.fulfill({
      body: PNG,
      contentType: 'image/png',
      headers: { 'cache-control': 'no-store' },
    });
  });

/**
 * A play at 1000 ms, the image taken out by an update at 2000 ms, which
 * plays the takeout and the take again (900 ms): at 3500 ms the frame is
 * on air without the image.
 */
const schedule = [
  { timestamp: 1000, action: { type: 'playAction', params: {} } },
  {
    timestamp: 2000,
    action: { type: 'updateAction', params: { data: { image: null } } },
  },
];

/**
 * As `schedule`, then another image and a code by an update at 3000 ms:
 * on air with both from 3900 ms.
 */
const swap = [
  ...schedule,
  {
    timestamp: 3000,
    action: {
      type: 'updateAction',
      params: { data: { image: other, code } },
    },
  },
];

interface Answer {
  status: unknown;
  ms: number;
  imgs: { src: string; complete: boolean; width: number; height: number }[];
  opacity: string | undefined;
}

/**
 * Seek the graphic to `timestamp` and read its image in the same task as
 * the answer, before anything more can load.
 */
const seek = (page: Page, index: number, timestamp: number): Promise<Answer> =>
  page.evaluate(
    async ({ index, timestamp }) => {
      const graphic = (
        window as unknown as {
          __graphics: (HTMLElement & {
            goToTime(p: { timestamp: number }): Promise<unknown>;
          })[];
        }
      ).__graphics[index]!;
      const start = performance.now();
      const result = await graphic.goToTime({ timestamp });
      const ms = performance.now() - start;
      const root = graphic.shadowRoot ?? graphic;
      const imgs = [...root.querySelectorAll('img')];
      const frame = root.querySelector<HTMLElement>('.frame');
      return {
        status: (result as { statusCode?: unknown } | undefined)?.statusCode,
        ms,
        imgs: imgs.map((img) => ({
          src: new URL(img.src).pathname,
          complete: img.complete,
          width: img.naturalWidth,
          height: img.getBoundingClientRect().height,
        })),
        opacity: frame ? getComputedStyle(frame).opacity : undefined,
      };
    },
    { index, timestamp }
  );

/** `src` drawn: loaded, and as high as its natural size gives. */
const drawn = (src: string) => ({
  src,
  complete: true,
  width: 16,
  height: 240,
});

for (const [name, executablePath] of [
  ['Chromium', undefined],
  ['Chrome 115', CHROME_115],
] as const) {
  test(`${name}: a seek back before the update that took the image out answers with the image drawn, fresh and back and forth`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    test.setTimeout(120_000);
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      if (browser) expect(browser.version()).toMatch(/^115\./);
      await serve(own, 300);
      for (let round = 0; round < 4; round++) {
        const g = await mount(own, 'easel', {
          outDir,
          renderType: 'non-realtime',
          data: { image },
        });
        expect(g.loadResult).toMatchObject({ statusCode: 200 });
        expect(await g.schedule(schedule)).toBeUndefined();
        // Fresh: the first seek after the schedule.
        expect(await seek(own, g.index, 1500), `round ${round}, fresh`).toEqual(
          expect.objectContaining({
            status: 200,
            imgs: [drawn(image)],
            opacity: '1',
          })
        );
        // Back and forth across the update.
        for (let turn = 0; turn < 4; turn++) {
          expect(await seek(own, g.index, 3500)).toEqual(
            expect.objectContaining({ status: 200, imgs: [], opacity: '1' })
          );
          expect(
            await seek(own, g.index, 1500),
            `round ${round}, back ${turn}`
          ).toEqual(
            expect.objectContaining({
              status: 200,
              imgs: [drawn(image)],
              opacity: '1',
            })
          );
        }
      }
    } finally {
      await browser?.close();
    }
  });

  test(`${name}: a first seek past an update that brings another image and a code answers with both drawn, and so does a seek back then forward over it`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    test.setTimeout(120_000);
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      if (browser) expect(browser.version()).toMatch(/^115\./);
      await serve(own, 300);
      const both = expect.objectContaining({
        status: 200,
        imgs: [drawn(other), drawn(code)],
        opacity: '1',
      });
      for (let round = 0; round < 4; round++) {
        const g = await mount(own, 'easel', {
          outDir,
          renderType: 'non-realtime',
          data: { image },
        });
        expect(g.loadResult).toMatchObject({ statusCode: 200 });
        expect(await g.schedule(swap)).toBeUndefined();
        // One seek straight past the update, the first after the schedule.
        expect(await seek(own, g.index, 4500), `round ${round}, first`).toEqual(
          both
        );
        // Back before the updates, then forward over them.
        for (let turn = 0; turn < 4; turn++) {
          expect(
            await seek(own, g.index, 1500),
            `round ${round}, back ${turn}`
          ).toEqual(
            expect.objectContaining({
              status: 200,
              imgs: [drawn(image)],
              opacity: '1',
            })
          );
          expect(
            await seek(own, g.index, 4500),
            `round ${round}, forward ${turn}`
          ).toEqual(both);
        }
      }
    } finally {
      await browser?.close();
    }
  });
}

test('a broken image does not hold the seek: it answers at once, the image drawn broken', async ({
  page,
}) => {
  await serve(page, 'broken');
  const g = await mount(page, 'easel', {
    outDir,
    renderType: 'non-realtime',
    data: { image },
  });
  expect(g.loadResult).toMatchObject({ statusCode: 200 });
  await g.schedule(schedule);
  for (const at of [1500, 3500, 1500]) {
    const answer = await seek(page, g.index, at);
    expect(answer.status).toBe(200);
    expect(answer.ms).toBeLessThan(1000);
    if (at === 1500) {
      expect(answer.imgs).toEqual([
        expect.objectContaining({ src: image, complete: true, width: 0 }),
      ]);
    }
  }
});

test('an image that never arrives holds one seek 3 s: it answers without it, warns once, and later seeks do not wait for it while it has not arrived', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text());
  });
  await serve(page, 'hung');
  const g = await mount(page, 'easel', {
    outDir,
    renderType: 'non-realtime',
    data: { image },
  });
  expect(g.loadResult).toMatchObject({ statusCode: 200 });
  await g.schedule(schedule);
  const first = await seek(page, g.index, 1500);
  expect(first.status).toBe(200);
  expect(first.ms).toBeGreaterThan(2900);
  expect(first.ms).toBeLessThan(4000);
  expect(first.imgs).toEqual([
    expect.objectContaining({ src: image, complete: false, height: 0 }),
  ]);
  // Later seeks, the image made again each time back before the update.
  for (const at of [3500, 1500, 3500, 1500, 1500]) {
    const answer = await seek(page, g.index, at);
    expect(answer.status).toBe(200);
    expect(answer.ms).toBeLessThan(1000);
  }
  const held = warnings.filter((w) => w.includes('was not decoded'));
  expect(held).toEqual([
    `"easel": the image ${new URL(image, page.url()).href} was not decoded 3 s after the seek to 1500 ms; the seek answered without it, and later seeks don't wait for it until it has loaded or failed`,
  ]);
});

test('a stage with no image answers its seeks as before', async ({ page }) => {
  let requested = 0;
  await page.route('**/__easel/**', (route) => {
    requested++;
    return route.fulfill({ status: 404 });
  });
  const g = await mount(page, 'easel', {
    outDir,
    renderType: 'non-realtime',
  });
  expect(g.loadResult).toMatchObject({ statusCode: 200 });
  await g.schedule(schedule);
  // Linear: the take half way at 1250 ms.
  for (const [at, opacity] of [
    [500, '0'],
    [1250, '0.5'],
    [3500, '1'],
    [1250, '0.5'],
  ] as const) {
    const answer = await seek(page, g.index, at);
    expect(answer).toEqual(
      expect.objectContaining({ status: 200, imgs: [], opacity })
    );
    expect(answer.ms).toBeLessThan(1000);
  }
  expect(requested).toBe(0);
});

// The wait follows the stage: an <img> put in the stage by hand, beside
// the easel's frame, with an image 500 ms late (first), 900 ms late
// (second), or never (hung).
type StageCase =
  | 'change'
  | 'picture'
  | 'remove'
  | 'dispose'
  | 'lazy on screen'
  | 'lazy off screen'
  | 'lazy hidden';

/**
 * Put the case's image in the stage and seek; read the image in the same
 * page callback as the answer.
 */
const stageCase = (page: Page, index: number, kind: StageCase) =>
  page.evaluate(
    async ({ index, kind }) => {
      const graphic = (
        window as unknown as {
          __graphics: (HTMLElement & {
            goToTime(p: { timestamp: number }): Promise<unknown>;
            dispose(p: object): Promise<unknown>;
          })[];
        }
      ).__graphics[index]!;
      const stage = graphic.shadowRoot!.querySelector('.ograf-stage')!;
      const img = document.createElement('img');
      img.style.cssText = 'display: block; width: 320px';
      if (kind === 'picture') {
        const picture = document.createElement('picture');
        const source = document.createElement('source');
        source.srcset = '/__stage/first.png';
        picture.append(source, img);
        stage.append(picture);
      } else {
        if (kind.startsWith('lazy')) img.loading = 'lazy';
        if (kind === 'lazy off screen') {
          img.style.cssText = 'position: absolute; top: 5000px; width: 320px';
        }
        if (kind === 'lazy hidden') img.style.display = 'none';
        img.src =
          kind === 'change' || kind === 'lazy on screen'
            ? '/__stage/first.png'
            : '/__stage/hung.png';
        stage.append(img);
      }
      const start = performance.now();
      const seek = graphic.goToTime({ timestamp: 1500 });
      let disposed: Promise<number> | undefined;
      setTimeout(() => {
        if (kind === 'change') img.src = '/__stage/second.png';
        if (kind === 'remove') img.remove();
        if (kind === 'dispose') {
          disposed = graphic.dispose({}).then(() => performance.now() - start);
        }
      }, 40);
      const answer = (await seek) as { statusCode?: number } | undefined;
      const ms = performance.now() - start;
      const read = {
        complete: img.complete,
        width: img.naturalWidth,
        src: new URL(img.currentSrc || img.src, location.href).pathname,
      };
      return {
        status: answer?.statusCode,
        ms,
        ...read,
        disposedMs: disposed ? await disposed : undefined,
      };
    },
    { index, kind }
  );

for (const [name, executablePath] of [
  ['Chromium', undefined],
  ['Chrome 115', CHROME_115],
] as const) {
  test(`${name}: the wait follows the stage: a new source, a <picture>, a removed image, dispose(), lazy images`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    test.setTimeout(120_000);
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      if (browser) expect(browser.version()).toMatch(/^115\./);
      const warnings: string[] = [];
      own.on('console', (message) => {
        if (message.type() === 'warning') warnings.push(message.text());
      });
      await own.route('**/__stage/**', async (route) => {
        const url = route.request().url();
        if (url.includes('hung')) return;
        await new Promise((resolve) =>
          setTimeout(resolve, url.includes('second') ? 900 : 500)
        );
        await route.fulfill({
          body: PNG,
          contentType: 'image/png',
          headers: { 'cache-control': 'no-store' },
        });
      });
      const run = async (kind: StageCase) => {
        const g = await mount(own, 'easel', {
          outDir,
          renderType: 'non-realtime',
        });
        expect(g.loadResult).toMatchObject({ statusCode: 200 });
        await g.schedule([schedule[0]]);
        return stageCase(own, g.index, kind);
      };
      const loaded = { complete: true, width: 16 };
      // The old decode rejects when the source changes; the seek waits on
      // for the new one.
      expect(await run('change'), 'change').toMatchObject({
        status: 200,
        ...loaded,
        src: '/__stage/second.png',
      });
      expect(await run('picture'), 'picture').toMatchObject({
        status: 200,
        ...loaded,
        src: '/__stage/first.png',
      });
      expect(await run('lazy on screen'), 'lazy on screen').toMatchObject({
        status: 200,
        ...loaded,
      });
      // Not waited for: removed, a lazy image the browser doesn't load.
      for (const kind of [
        'remove',
        'lazy off screen',
        'lazy hidden',
      ] as const) {
        const answer = await run(kind);
        expect(answer.status, kind).toBe(200);
        expect(answer.ms, kind).toBeLessThan(1000);
      }
      // dispose() ends the wait, and nothing is warned.
      const disposed = await run('dispose');
      expect(disposed.ms).toBeLessThan(1000);
      expect(disposed.disposedMs).toBeLessThan(1000);
      expect(warnings.filter((w) => w.includes('was not decoded'))).toEqual([]);
    } finally {
      await browser?.close();
    }
  });
}

for (const [name, executablePath] of [
  ['Chromium', undefined],
  ['Chrome 115', CHROME_115],
] as const) {
  test(`${name}: a source given up on at the first seek is waited for again once it has arrived, so a later seek draws it`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    test.setTimeout(120_000);
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      if (browser) expect(browser.version()).toMatch(/^115\./);
      // Every request held until the release, then answered at once.
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      await own.route('**/__late/**', async (route) => {
        await released;
        await route.fulfill({
          body: PNG,
          contentType: 'image/png',
          headers: { 'cache-control': 'no-store' },
        });
      });
      const late = '/__late/red.png';
      const g = await mount(own, 'easel', {
        outDir,
        renderType: 'non-realtime',
        data: { image: late },
      });
      expect(g.loadResult).toMatchObject({ statusCode: 200 });
      await g.schedule(schedule);
      const first = await seek(own, g.index, 1500);
      expect(first.ms).toBeGreaterThan(2900);
      expect(first.imgs).toEqual([
        expect.objectContaining({ src: late, complete: false, height: 0 }),
      ]);
      release();
      await own.waitForTimeout(1000);
      for (let turn = 0; turn < 3; turn++) {
        expect(await seek(own, g.index, 3500)).toEqual(
          expect.objectContaining({ status: 200, imgs: [] })
        );
        expect(await seek(own, g.index, 1500), `back ${turn}`).toEqual(
          expect.objectContaining({ status: 200, imgs: [drawn(late)] })
        );
      }
    } finally {
      await browser?.close();
    }
  });
}

/**
 * Put `html` in the stage, then seek to 1500 ms `times` times, 200 ms
 * apart; each seek's time to answer, in ms.
 */
const seeksWith = (page: Page, index: number, html: string, times: number) =>
  page.evaluate(
    async ({ index, html, times }) => {
      const graphic = (
        window as unknown as {
          __graphics: (HTMLElement & {
            goToTime(p: { timestamp: number }): Promise<unknown>;
          })[];
        }
      ).__graphics[index]!;
      const stage = graphic.shadowRoot!.querySelector('.ograf-stage')!;
      stage.insertAdjacentHTML('beforeend', html);
      const ms: number[] = [];
      for (let i = 0; i < times; i++) {
        // Time for a load the last seek started to settle.
        if (i > 0) await new Promise((resolve) => setTimeout(resolve, 200));
        const start = performance.now();
        await graphic.goToTime({ timestamp: 1500 });
        ms.push(performance.now() - start);
      }
      return ms;
    },
    { index, html, times }
  );

for (const [name, executablePath] of [
  ['Chromium', undefined],
  ['Chrome 115', CHROME_115],
] as const) {
  test(`${name}: an image given up on holds one seek: a srcset with sizes whose candidate never arrives, a lazy image clipped away`, async ({
    page,
    baseURL,
  }) => {
    test.skip(
      executablePath !== undefined && !existsSync(executablePath),
      `${name} not installed`
    );
    test.setTimeout(120_000);
    const browser = executablePath
      ? await chromium.launch({ executablePath })
      : undefined;
    try {
      const own = browser ? await browser.newPage({ baseURL }) : page;
      if (browser) expect(browser.version()).toMatch(/^115\./);
      await own.route('**/__held/**', async (route) => {
        const url = route.request().url();
        if (url.includes('hung')) return;
        if (url.includes('slow')) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        await route.fulfill({
          body: PNG,
          contentType: 'image/png',
          headers: { 'cache-control': 'no-store' },
        });
      });
      const mounted = async () => {
        const g = await mount(own, 'easel', {
          outDir,
          renderType: 'non-realtime',
        });
        expect(g.loadResult).toMatchObject({ statusCode: 200 });
        await g.schedule([schedule[0]]);
        return g;
      };
      // At 50 px, the browser picks the 100w candidate, which never
      // arrives; the 4000w one would at once.
      const sizes = await seeksWith(
        own,
        (await mounted()).index,
        '<img sizes="50px" srcset="/__held/hung-small.png 100w, /__held/fast-big.png 4000w" style="display: block; width: 50px">',
        6
      );
      expect(sizes[0], 'sizes, first').toBeGreaterThan(2900);
      for (const ms of sizes.slice(1)) {
        expect(ms, `sizes: ${sizes.join(', ')}`).toBeLessThan(1000);
      }
      // On screen, but below the end of a box that clips it: Chrome 115
      // doesn't load it, and the wait gives up on it once.
      const clipped = await seeksWith(
        own,
        (await mounted()).index,
        '<div style="overflow: hidden; width: 320px; height: 10px"><img loading="lazy" src="/__held/slow.png" style="display: block; width: 320px; margin-top: 200px"></div>',
        4
      );
      expect(clipped[0], 'clipped, first').toBeLessThan(3500);
      for (const ms of clipped.slice(1)) {
        expect(ms, `clipped: ${clipped.join(', ')}`).toBeLessThan(1000);
      }
    } finally {
      await browser?.close();
    }
  });
}

// With no preload the browser has to wait for the response for the shown
// element in both browsers. Read its pixels on the first frame of the take.
for (const [name, executablePath] of [
  ['Chromium', undefined],
  ['Chrome 115', CHROME_115],
] as const) {
  for (const action of ['load', 'off-air update']) {
    test(`${name}: a take after the ${action} shows the image on its first frame`, async ({
      page,
      baseURL,
    }) => {
      test.skip(
        executablePath !== undefined && !existsSync(executablePath),
        `${name} not installed`
      );
      const browser = executablePath
        ? await chromium.launch({ executablePath })
        : undefined;
      try {
        const own = browser ? await browser.newPage({ baseURL }) : page;
        await serve(own, 600);
        const g = await mount(own, 'easel', {
          outDir,
          clock: 'manual',
          data: { preload: false, ...(action === 'load' && { image }) },
        });
        expect(g.loadResult).toMatchObject({ statusCode: 200 });
        if (action !== 'load')
          expect(await g.update({ image })).toMatchObject({ statusCode: 200 });
        await g.begin('playAction');
        await g.advance(20);
        expect(await g.opacity('.frame')).toBeGreaterThan(0);
        expect(
          await g.eval('img', (el) => {
            const ctx = document.createElement('canvas').getContext('2d')!;
            ctx.drawImage(el as HTMLImageElement, 0, 0);
            return [...ctx.getImageData(0, 0, 1, 1).data];
          })
        ).toEqual([255, 0, 0, 255]);
      } finally {
        await browser?.close();
      }
    });
  }
}

test.describe('the manual clock waits for the stage after a tempo prepare', () => {
  test.beforeEach(async ({ page }) => {
    let first = true;
    await page.route('**/__easel/**', async (route) => {
      if (first) {
        first = false;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      await route.fulfill({ body: PNG, contentType: 'image/png' });
    });
  });
  // With a short prepareWait the manual clock must still be at the update
  // when it expires. Without the probe the play supersedes the wait.
  const shortWait = Object.assign(
    (name: string, body: (args: { page: Page }) => Promise<void>) =>
      test(name, async ({ page }) => {
        await expect(body({ page })).rejects.toThrow(
          'a prepare() started by the updateAction at 10 ms was still running after 250 ms'
        );
      }),
    { setTimeout: (ms: number) => test.setTimeout(ms), info: () => test.info() }
  ) as unknown as typeof test;
  ografLiveEqualsExport(shortWait, expect, 'easel', {
    outDir,
    data: { preload: false },
    actions: [
      [10, 'updateAction', { data: { image } }],
      [50, 'playAction'],
    ],
    until: 620,
    prepareWait: 250,
    firstSeeks: 2,
  });
});
