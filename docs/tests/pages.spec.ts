import { expect, test, type Locator, type Page } from '@playwright/test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { hookCalls } from '../checks/hook-calls.ts';
import {
  inGraphic,
  LANDING,
  NEEDS,
  needsOf,
  PAGES,
  TEST_ENTRIES,
} from '../src/nav.ts';
import {
  checkLiveGraphic,
  checkScrubbedGraphic,
  graphicOf,
  isGraphicDemo,
  motion,
  press,
  seek,
  settled,
  starterLive,
  styleIn,
  type GraphicChecks,
} from './graphic.ts';
import {
  codeBlocks,
  DISPLAY_ONLY,
  entries,
  importedNames,
  packageOf,
  packageRows,
  hosts,
  pageSource,
  reachedSpecifiers,
  repoFile,
  repoRoot,
  shownImports,
  unescapeHtml,
  workspacePackages,
} from './lib.ts';

// Every page in the nav exists, every demo on it mounts without an error,
// every demo is on some page, and a scrubbed demo changes the stage when it
// is moved to its end. ONLY=slug,slug limits the run to some pages.

const only = process.env.ONLY?.split(',').filter(Boolean);
const pages = only ? PAGES.filter((p) => only.includes(p.slug)) : PAGES;
// Demos whose outcome the page teaches, checked beyond "it runs". A live
// demo listed here is driven by its function instead of a press of each
// button; a scrubbed one is checked at its end.
const LIVE: Record<string, (demo: Locator, page: Page) => Promise<void>> = {
  // As the play() demo: read in the task of the press, the take's plate is
  // at its start and inside the stage, so every frame after a press shows
  // it. Finish ends the take where it ends, still on the stage, which is
  // where the plate rests before any press.
  'intro-player': async (demo) => {
    const read = (press: boolean) =>
      demo.evaluate((host, press) => {
        if (press)
          [...host.querySelectorAll<HTMLButtonElement>('.bar button')]
            .find((b) => b.textContent === 'Take')!
            .click();
        const stage = host.querySelector('.stage')!.getBoundingClientRect();
        const plate = host.querySelector<HTMLElement>('.plate')!;
        const box = plate.getBoundingClientRect();
        return {
          opacity: plate.style.opacity,
          left: box.left - stage.left,
          right: stage.right - box.right,
        };
      }, press);
    const rest = await read(false);
    const start = await read(true);
    expect(start.opacity).toBe('0');
    expect(start.left).toBeGreaterThanOrEqual(0);
    expect(start.right).toBeGreaterThanOrEqual(0);
    await demo.getByRole('button', { name: 'Finish' }).click();
    await expect(demo.locator('.log li')).toHaveText(['take: finished']);
    const end = await read(false);
    expect(end.opacity).toBe('1');
    expect(end.left).toBeGreaterThan(start.left);
    expect(end.right).toBeGreaterThanOrEqual(0);
    expect(end.left).toBeCloseTo(rest.left, 1);
  },
  // The readout listens to 'frame' only while its playback runs: it counts
  // up during the 1500 ms playback, still late in it, and once that has
  // settled it stays as it is (a listener left on would write it every
  // frame at rest).
  'player-events': async (demo) => {
    const readout = demo.locator('.readout');
    const count = async () =>
      Number((await readout.textContent())?.match(/^frame (\d+) /)?.[1] ?? 0);
    const x = () =>
      demo.locator('.box').evaluate((el) => {
        const style = getComputedStyle(el);
        return style.translate && style.translate !== 'none'
          ? parseFloat(style.translate)
          : new DOMMatrix(style.transform).m41;
      });
    const often = { intervals: [16] };
    await demo.getByRole('button', { name: 'Play a flawed ease' }).click();
    await expect.poll(count).toBeGreaterThan(1);
    // A draw that throws while it plays reaches the log through the demo's
    // 'error' listener.
    await demo.getByRole('button', { name: 'Break draw' }).click();
    await expect(
      demo
        .locator('.log li', { hasText: 'error: draw: the canvas is gone' })
        .first()
    ).toBeVisible();
    await demo.getByRole('button', { name: 'Mend draw' }).click();
    // Past the ease's gap (0.5 to 0.6): x 250 of 400 is 62.5 % in, with
    // more than 500 ms to go, and the readout still counts.
    await expect.poll(x, often).toBeGreaterThanOrEqual(250);
    const late = await count();
    await expect.poll(count, often).toBeGreaterThan(late);
    // Unchanged over ten frames: the playback has settled.
    const still = () =>
      readout.evaluate(
        (el) =>
          new Promise<boolean>((resolve) => {
            const before = el.textContent;
            let frames = 0;
            const tick = () => {
              if (++frames <= 10) return void requestAnimationFrame(tick);
              resolve(el.textContent === before);
            };
            requestAnimationFrame(tick);
          })
      );
    await expect.poll(still, { timeout: 10_000 }).toBe(true);
    expect(await count()).toBeGreaterThan(10);
    const settled = await readout.textContent();
    await demo.page().waitForTimeout(500);
    await expect(readout).toHaveText(settled!);
  },
  // play() writes the first frame before it returns, and the plate's whole
  // path is on the stage: read in the task of the press, the plate is at
  // its start, inside the stage, so every frame after a press shows it. A
  // start beyond the stage's edge draws nothing until the plate gets to
  // the edge, and the press looks answered late.
  'player-play': async (demo) => {
    const read = (press: boolean) =>
      demo.evaluate((host, press) => {
        if (press)
          host.querySelector<HTMLButtonElement>('.bar button')!.click();
        const stage = host.querySelector('.stage')!.getBoundingClientRect();
        const plate = host.querySelector<HTMLElement>('.plate')!;
        const box = plate.getBoundingClientRect();
        return {
          opacity: plate.style.opacity,
          left: box.left - stage.left,
          right: stage.right - box.right,
        };
      }, press);
    const start = await read(true);
    expect(start.opacity).toBe('0');
    expect(start.left).toBeGreaterThanOrEqual(0);
    expect(start.right).toBeGreaterThanOrEqual(0);
    await expect(demo.locator('.plate')).toHaveCSS('opacity', '1');
    const end = await read(false);
    expect(end.left).toBeGreaterThan(start.left);
    expect(end.right).toBeGreaterThanOrEqual(0);
    await expect(demo.locator('.log li')).toHaveText([
      /^at [\d.]+, duration 800, end [\d.]+$/,
    ]);
  },
  'program-live-export': async (demo, page) => {
    await demo.getByRole('button', { name: 'Take', exact: true }).click();
    await page.waitForTimeout(400);
    await demo.getByRole('button', { name: 'Take out' }).click();
    await page.waitForTimeout(400);
    await demo.getByRole('button', { name: 'Export and compare' }).click();
    await expect(demo.locator('.log li').last()).toHaveText(
      /^[1-9]\d* live frames, 0 differ in export$/
    );
    // The take ends 1500 ms after its press. After it the demo records no
    // frame: the count read at rest is the same ten frames later.
    await page.waitForTimeout(1000);
    const count = async () => {
      const lines = demo.locator('.log li');
      const before = await lines.count();
      await demo.getByRole('button', { name: 'Export and compare' }).click();
      await expect(lines).toHaveCount(before + 1);
      const line = await lines.last().textContent();
      return Number(/^(\d+) live frames, 0 differ in export$/.exec(line!)![1]);
    };
    const atRest = await count();
    await page.evaluate(async () => {
      for (let i = 0; i < 10; i++)
        await new Promise((r) => requestAnimationFrame(r));
    });
    expect(await count()).toBe(atRest);
  },
  'shader-load': async (demo) => {
    const press = async (name: string) => {
      await demo.getByRole('button', { name }).click();
      await expect(demo).toHaveAttribute('data-pending', '0');
    };
    await press('set() before load()');
    await press('load(), then set()');
    await press('load() an animated SVG');
    await expect(demo.locator('.log li.err')).toHaveCount(0);
    const lines = await demo.locator('.log li').allTextContents();
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^TempoError \w+: /);
    expect(lines[1]).toMatch(/^drawn; draws: \d+$/);
    expect(lines[2]).toMatch(/^load\(\) rejects: /);
    // A load still pending when the demo is rebuilt writes nothing into the
    // new instance's log.
    // Both presses in one task, so the load is still pending at the rebuild.
    await demo.evaluate((host) => {
      const buttons = [
        ...host.querySelectorAll<HTMLButtonElement>('.bar button'),
      ];
      buttons.find((b) => b.textContent === 'load(), then set()')!.click();
      buttons.find((b) => b.textContent === 'Rebuild')!.click();
    });
    await demo.page().waitForTimeout(500);
    await expect(demo).toHaveAttribute('data-pending', '0');
    await expect(demo.locator('.log li')).toHaveCount(0);
  },
  'shader-wgsl': async (demo) => {
    // Live only where there is no WebGPU (the chromium project has no
    // flags): the demo says so in place of the canvas, naming the reason,
    // and has no controls. Where load() succeeds the demo is scrubbed, and
    // checked as every scrubbed demo is. Any other rejection of load() is
    // shown as it is, and fails here. In the webgpu project no adapter fails
    // the test, unless TAKTFUL_WEBGPU_SKIP=1, as in tempo's e2e, which
    // skips it once the message is seen.
    const webgpu = test.info().project.name === 'webgpu';
    const skip = process.env.TAKTFUL_WEBGPU_SKIP === '1';
    if (webgpu && !skip) {
      const note = await demo.locator('.stage .note').textContent();
      throw new Error(
        `the WGSL demo did not run with the WebGPU flags: ${note}; set TAKTFUL_WEBGPU_SKIP=1 to skip it on a machine that cannot have WebGPU`
      );
    }
    await expect(demo.locator('.stage .note')).toHaveText(
      /^This demo needs WebGPU: (the browser gives no WebGPU adapter|this browser has no navigator\.gpu|the page is not a secure context)\.$/
    );
    await expect(demo.locator('canvas')).toHaveCount(0);
    await expect(demo.locator('.bar button:not(.ghost)')).toHaveCount(0);
    test.skip(
      webgpu,
      'no WebGPU adapter; skipped as TAKTFUL_WEBGPU_SKIP=1 asks'
    );
  },
  'shader-errors': async (demo) => {
    const buttons = demo.locator('.bar button:not(.ghost)');
    const k = await buttons.count();
    for (let j = 0; j < k; j++) await buttons.nth(j).click();
    const lines = await demo.locator('.log li').allTextContents();
    expect(lines).toHaveLength(k);
    // Each attempt fails with its code; none logs "no error".
    for (const line of lines) expect(line).toMatch(/^(build|bind): /);
  },
};
// Graphic-mode demos' concrete checks, by `<slug>/<name>`: the same demo can
// be on more than one page.
const GRAPHIC_AT: Record<string, GraphicChecks> = {
  'first-graphic/starter-text-box': starterLive,
  // Two steps: the period row is clipped away at rest and at step 0, and
  // fully shown once the second play has answered. Then the custom action's
  // result, an update and a stop. Rebuild follows, as for every live demo.
  'hooks/scoreboard-steps': {
    async sequence(demo) {
      const period = () => styleIn(demo, '.period', 'clip-path');
      const last = demo.locator('.log li').last();
      expect(await period()).toBe('inset(0% 0% 100%)');
      await press(demo, 'Play');
      await expect(last).toHaveText('playAction: 200, currentStep 0');
      expect(await period()).toBe('inset(0% 0% 100%)');
      await press(demo, 'Play');
      await expect(last).toHaveText('playAction: 200, currentStep 1');
      expect(await period()).toBe('inset(0%)');
      await press(demo, 'celebrate home');
      await expect(last).toHaveText(
        'customAction celebrate: 200, result {"team":"home","celebrations":1}'
      );
      await press(demo, 'Update');
      await expect(last).toHaveText('updateAction: 200');
      await press(demo, 'Stop');
      await expect(last).toHaveText('stopAction: 200');
      await expect(demo.locator('.log li')).toHaveCount(6);
    },
  },
  // The take runs from 200 to 700 ms: opacity 0 to 1.
  'first-graphic/starter-text-box-nrt': {
    after: motion('.box', 'opacity', [350, 550], [0, 1]),
  },
  // The GSAP take runs from 200 to 700 ms: its frames come from replaying
  // GSAP timelines, where a stuck timeline would still let the text change.
  'gsap/gsap-nrt': {
    after: motion('.box', 'opacity', [350, 550], [0, 1]),
  },
  // The same take, in a schedule with a refused action.
  'non-real-time/text-box-refused-nrt': {
    async after(demo, page) {
      await expect(
        demo.locator('.log li[data-action="setActionsSchedule"]')
      ).toHaveAttribute(
        'data-problems',
        JSON.stringify(['At 1000 ms: No custom action "highlight"; left out'])
      );
      await motion('.box', 'opacity', [350, 550], [0, 1])!(demo, page);
    },
  },
};
// Checked on the first frame of a scrubbed demo.
const AT_START: Record<string, (stage: Locator) => Promise<void>> = {};
// A masked word is hidden when it lies wholly below its mask's clip edge,
// which is the mask's bottom plus its overflow-clip-margin.
const masksHidden = async (stage: Locator) => {
  const showing = await stage.locator('.mask').evaluateAll((masks) =>
    masks
      .map((m) => {
        const margin = parseFloat(getComputedStyle(m).overflowClipMargin) || 0;
        const edge = m.getBoundingClientRect().bottom + margin;
        const word = m.firstElementChild!.getBoundingClientRect();
        return word.top < edge - 0.5 ? m.textContent : null;
      })
      .filter(Boolean)
  );
  expect(showing).toEqual([]);
};
AT_START['text-mask'] = masksHidden;
AT_START['text-lines'] = masksHidden;

/**
 * How many of a grid of points on the stage's canvas are lit at time t:
 * scrubs to t and reads the canvas back in the same task, before a WebGPU
 * canvas is presented and reads back transparent.
 */
const litAt = (stage: Locator, t: number) =>
  stage.evaluate((stage, t) => {
    const range =
      stage.parentElement!.querySelector<HTMLInputElement>('input.scrub')!;
    range.value = String(t);
    range.dispatchEvent(new Event('input'));
    const gpu = stage.querySelector('canvas')!;
    const c = document.createElement('canvas');
    c.width = gpu.width;
    c.height = gpu.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(gpu, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let lit = 0;
    for (const y of [0.25, 0.5, 0.75])
      for (const x of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const i =
          (Math.floor(c.height * y) * c.width + Math.floor(c.width * x)) * 4;
        if (data[i + 3]! > 200) lit++;
      }
    return lit;
  }, t);

const AT_END: Record<string, (stage: Locator) => Promise<void>> = {
  // The WGSL shader draws: no plate at the start, the whole plate at the end.
  'shader-wgsl': async (stage) => {
    await expect(stage.locator('canvas')).toHaveCount(1);
    const end = Number(
      await stage.locator('xpath=..').locator('input.scrub').getAttribute('max')
    );
    expect(await litAt(stage, 0)).toBe(0);
    expect(await litAt(stage, end)).toBe(15);
  },
  // Every elastic ends at x 300, so the boxes end in one column: the labels
  // of different lengths are aligned.
  'easing-elastic': async (stage) => {
    const lefts = await stage
      .locator('.box')
      .evaluateAll((boxes) =>
        boxes.map((b) => Math.round(b.getBoundingClientRect().left))
      );
    expect(new Set(lefts).size).toBe(1);
  },
  'tweens-to': async (stage) => {
    const box = stage.locator('.box');
    // The end is on the stage, at any width.
    const [b, st] = await Promise.all([box.boundingBox(), stage.boundingBox()]);
    expect(b!.x + b!.width).toBeLessThanOrEqual(st!.x + st!.width);
    expect(await box.evaluate((e) => e.style.translate)).toBe('400px');
    expect(await box.evaluate((e) => e.style.rotate)).toBe('90deg');
  },
};

/**
 * The line under the heading, as rendered, against the page's `imports` in
 * nav.ts: the imports, then what a project needs (taktful part) or the names
 * in a graphic (tempo part). No line for `null` or `[]`.
 */
async function checkImportsLine(page: Page, slug: string) {
  const { imports, part } = PAGES.find((p) => p.slug === slug)!;
  const line = page.locator('#content h1 + p.imports');
  if (!imports?.length) {
    await expect(page.locator('#content p.imports')).toHaveCount(0);
    return;
  }
  const head = `Imports ${imports.join(', ')}.`;
  if (part === 'taktful') {
    const text = (await line.textContent()) ?? '';
    const want = `${head} Needs ${needsOf(imports).join(', ')}.`;
    expect(text.startsWith(want), `${slug}: "${text}" starts "${want}"`).toBe(
      true
    );
    return;
  }
  const mapped = [...new Set(imports.flatMap((s) => inGraphic(s) ?? []))];
  await expect(line, slug).toHaveText(
    mapped.length ? `${head} In a graphic: ${mapped.join(', ')}.` : head
  );
}

test("the tempo part's In a graphic line maps tempo's names and @taktful/html to taktful's", () => {
  expect(inGraphic('@taktful/tempo')).toBe('taktful');
  expect(inGraphic('@taktful/html')).toBe('taktful');
  expect(inGraphic('@taktful/tempo/split')).toBe('taktful/split');
  expect(inGraphic('@taktful/tempo/media')).toBe('taktful');
  expect(inGraphic('vite')).toBeUndefined();
});

const demosDir = new URL('../demos/', import.meta.url);
const pagesDir = new URL('../pages/', import.meta.url);

for (const { slug, part, title } of pages) {
  test(slug, async ({ page }) => {
    // Only the page with the WGSL demo may log Chromium's message for a
    // requestAdapter() that gives null.
    const wgsl = readFileSync(
      new URL(`${slug}.html`, pagesDir),
      'utf8'
    ).includes('data-demo="shader-wgsl"');
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      // Headless Chromium's software GL logs a stall for a composited WebGL
      // canvas; that is the browser, not a demo.
      if (m.text().includes('GPU stall due to ReadPixels')) return;
      // Chromium's own message when requestAdapter() gives null, as it does
      // here with no WebGPU flags: the WGSL demo then shows its fallback.
      if (wgsl && m.text() === 'No available adapters.') return;
      // Lit's development build, which the dev server resolves, says so;
      // the built site takes its production build (built.spec.ts).
      if (slug === 'own-element' && m.text().startsWith('Lit is in dev mode'))
        return;
      if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text());
    });
    await page.goto(`/#/${slug}`);
    await expect(page.locator('#content h1')).toBeVisible();
    await expect(page.locator('#content')).not.toContainText(
      'This page is not written yet'
    );
    await checkImportsLine(page, slug);
    await expect(page).toHaveTitle(`${title} · ${part}`);
    await expect(page.locator('html')).toHaveAttribute('data-part', part);
    const products = page.getByRole('navigation', { name: 'Products' });
    await expect(products.locator('a[aria-current]')).toHaveText(part);
    await expect(products.locator('a[aria-current]')).toHaveAttribute(
      'aria-current',
      'true'
    );
    const slugs = PAGES.filter((p) => p.part === part).map((p) => p.slug);
    const hrefs = (selector: string) =>
      page
        .locator(selector)
        .evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    expect(await hrefs('#nav a')).toEqual(slugs.map((s) => `#/${s}`));
    const i = slugs.indexOf(slug);
    expect(await hrefs('.pager a')).toEqual(
      [slugs[i - 1], slugs[i + 1]].filter(Boolean).map((s) => `#/${s}`)
    );

    const demos = page.locator('[data-demo]');
    const n = await demos.count();
    for (let i = 0; i < n; i++) {
      const demo = demos.nth(i);
      const name = await demo.getAttribute('data-demo');
      await demo.scrollIntoViewIfNeeded();
      await expect(demo, `demo ${name}`).toHaveAttribute(
        'data-state',
        /playing|paused|live|idle/
      );
      await expect(demo.locator('.demo-error'), `demo ${name}`).toHaveCount(0);
      const scrub = demo.locator('input.scrub');
      if (await isGraphicDemo(demo)) {
        const checks = GRAPHIC_AT[`${slug}/${name}`];
        if (await scrub.count()) {
          // A scrubbed graphic's motion is checked by its own entry.
          expect(checks, `GRAPHIC_AT has no ${slug}/${name}`).toBeDefined();
          await checkScrubbedGraphic(demo, page, name!, checks);
        } else await checkLiveGraphic(demo, page, name!, checks);
      } else if (await scrub.count()) {
        const stage = demo.locator('.stage');
        await expect(scrub).toHaveAttribute('aria-label', /^Animation time/);
        const max = Number(await scrub.getAttribute('max'));
        // Any input stops playback; a fill of the value already there
        // fires none, so move off 0 first.
        await scrub.fill(String(max / 2));
        await scrub.fill('0');
        const before = await stage.innerHTML();
        await AT_START[name!]?.(stage);
        // A loop's gap can match its start, so any of several times will do.
        const frames: string[] = [];
        for (const f of [0.25, 0.5, 0.6, 1]) {
          await scrub.fill(String(max * f));
          frames.push(await stage.innerHTML());
        }
        expect(
          frames.some((f) => f !== before),
          `demo ${name} changes the stage`
        ).toBe(true);
        await AT_END[name!]?.(stage);
      } else if (LIVE[name!]) {
        await LIVE[name!]!(demo, page);
      } else {
        // A live demo: press every control once.
        const buttons = demo.locator('.bar button:not(.ghost)');
        const k = await buttons.count();
        for (let j = 0; j < k; j++) await buttons.nth(j).click();
        await expect(demo, `demo ${name}`).toHaveAttribute('data-pending', '0');
        await expect(demo.locator('.log li.err'), `demo ${name}`).toHaveCount(
          0
        );
      }
      await expect(demo.locator('.demo-error'), `demo ${name}`).toHaveCount(0);
    }
    // Files shown whole, and images, found and mounted.
    await expect(
      page.locator(
        ':is([data-file], [data-region]):not(:has(pre, .demo-error))'
      )
    ).toHaveCount(0);
    await expect(
      page.locator(':is([data-file], [data-region]) .demo-error')
    ).toHaveCount(0);
    for (const img of await page.locator('img[data-image]').all())
      await expect
        .poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth))
        .toBeGreaterThan(0);
    // The webgpu project is for the WGSL demo: it ran here, and was scrubbed.
    if (test.info().project.name === 'webgpu') {
      await expect(
        page.locator('[data-demo="shader-wgsl"] input.scrub')
      ).toHaveCount(1);
    }
    expect(errors).toEqual([]);
  });
}

test('a graphic demo logs unreadable rejections, statuses, steps and results', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/first-graphic');
  const demo = page.locator('[data-demo="starter-text-box"]');
  await expect(demo).toHaveAttribute('data-state', 'live');
  await graphicOf(demo).evaluate((graphic) => {
    const unreadable = Object.defineProperty(new Error(), 'message', {
      get() {
        throw new Error('reading the message');
      },
    });
    const reasons = [Object.create(null), unreadable, new Error('stopped')];
    Object.assign(graphic, {
      playAction: () => Promise.reject(reasons.shift()),
    });
  });
  for (let i = 0; i < 3; i++) await press(demo, 'Play');
  await expect(demo.locator('.log li.err[data-action="Play"]')).toHaveText([
    'playAction: a thrown object whose message cannot be read',
    'playAction: a thrown object whose message cannot be read',
    'playAction: stopped',
  ]);

  await graphicOf(demo).evaluate((graphic) => {
    const answer = {
      statusCode: 409,
      statusMessage: 'later',
      result: { retry: true },
    };
    const answers = [
      {
        ...answer,
        get currentStep() {
          throw new Error('reading the step');
        },
      },
      new Proxy(answer, {
        has() {
          throw new Error('checking for the step');
        },
      }),
    ];
    Object.assign(graphic, { playAction: async () => answers.shift() });
  });
  for (let i = 0; i < 2; i++) await press(demo, 'Play');
  await expect(
    demo.locator(
      '.log li.err[data-action="Play"][data-status="409"][data-message="later"]'
    )
  ).toHaveText([
    'playAction: 409, currentStep cannot be read, result {"retry":true} (later)',
    'playAction: 409, currentStep cannot be read, result {"retry":true} (later)',
  ]);

  await graphicOf(demo).evaluate((graphic) => {
    const answer = { currentStep: 1, result: { retry: true } };
    const answers = [
      {
        ...answer,
        get statusCode() {
          throw new Error('reading the status');
        },
        statusMessage: 'later',
      },
      {
        ...answer,
        statusCode: 409,
        get statusMessage() {
          throw new Error('reading the message');
        },
      },
      {
        ...answer,
        statusCode: Object.create(null),
        statusMessage: Object.create(null),
      },
    ];
    Object.assign(graphic, { playAction: async () => answers.shift() });
  });
  const row = demo.locator('.log li[data-action="Play"]').last();
  await press(demo, 'Play');
  await expect(row).toHaveText(
    'playAction: statusCode cannot be read, currentStep 1, result {"retry":true} (later)'
  );
  await expect(row).not.toHaveAttribute('data-status');
  await expect(row).toHaveAttribute('data-message', 'later');
  await press(demo, 'Play');
  await expect(row).toHaveText(
    'playAction: 409, currentStep 1, result {"retry":true}, statusMessage cannot be read'
  );
  await expect(row).toHaveAttribute('data-status', '409');
  await expect(row).not.toHaveAttribute('data-message');
  await press(demo, 'Play');
  await expect(row).toHaveText(
    'playAction: statusCode cannot be shown, currentStep 1, result {"retry":true}, statusMessage cannot be shown'
  );

  await graphicOf(demo).evaluate((graphic) => {
    const cyclic = {};
    Object.assign(cyclic, { self: cyclic });
    const results = [1n, cyclic, { score: 2 }];
    Object.assign(graphic, {
      playAction: async () => ({
        statusCode: 200,
        currentStep: 1,
        result: results.shift(),
      }),
    });
  });
  for (let i = 0; i < 3; i++) await press(demo, 'Play');
  await expect(
    demo.locator('.log li[data-action="Play"][data-status="200"]')
  ).toHaveText([
    'playAction: 200, currentStep 1, result cannot be shown as JSON',
    'playAction: 200, currentStep 1, result cannot be shown as JSON',
    'playAction: 200, currentStep 1, result {"score":2}',
  ]);
  expect(errors).toEqual([]);
});

// Replace just the starter demo module. The harness still mounts the
// graphic, calls load() and, for non-real time, sets its schedule.
async function starterWith(page: Page, body: string) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/demos/starter-text-box.ts', (route) =>
    route.fulfill({ contentType: 'text/javascript', body })
  );
  await page.goto('/#/first-graphic');
  const demo = page.locator('[data-demo="starter-text-box"]');
  await settled(demo);
  expect(errors).toEqual([]);
  return { demo, errors };
}

test('a graphic demo reports an unreadable load status as a failed load', async ({
  page,
}) => {
  const { demo, errors } = await starterWith(
    page,
    `
    export default class extends HTMLElement {
      async load() {
        return {
          get statusCode() { throw new Error('reading the status'); },
          statusMessage: 'later',
        };
      }
    }`
  );
  await expect(demo).toHaveAttribute('data-state', 'error');
  const row = demo.locator('.log li.err[data-action="load"]');
  await expect(row).toHaveText('load: statusCode cannot be read (later)');
  await expect(row).not.toHaveAttribute('data-status');
  await expect(row).toHaveAttribute('data-message', 'later');
  await expect(demo.locator('.demo-error')).toHaveText(
    'load: statusCode cannot be read later'
  );
  await expect(demo.locator('.bar button')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a graphic demo keeps its controls after an unreadable load message', async ({
  page,
}) => {
  const { demo, errors } = await starterWith(
    page,
    `
    export default class extends HTMLElement {
      async load() {
        return {
          statusCode: 200,
          get statusMessage() { throw new Error('reading the message'); },
        };
      }
    }`
  );
  await expect(demo).toHaveAttribute('data-state', 'live');
  const row = demo.locator('.log li[data-action="load"]');
  await expect(row).toHaveText('load: 200, statusMessage cannot be read');
  await expect(row).toContainClass('err');
  await expect(row).toHaveAttribute('data-status', '200');
  await expect(row).not.toHaveAttribute('data-message');
  await expect(demo.getByRole('button', { name: 'Play' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a graphic demo marks a 200 action with an unreadable message as an error', async ({
  page,
}) => {
  const { demo, errors } = await starterWith(
    page,
    `
    export default class extends HTMLElement {
      async load() {}
      async playAction() {
        return {
          statusCode: 200,
          get statusMessage() { throw new Error('reading the message'); },
        };
      }
    }`
  );
  await press(demo, 'Play');
  const row = demo.locator('.log li.err[data-action="Play"]');
  await expect(row).toHaveText('playAction: 200, statusMessage cannot be read');
  await expect(row).toHaveAttribute('data-status', '200');
  await expect(row).not.toHaveAttribute('data-message');
  expect(errors).toEqual([]);
});

const failedCalls = [
  ['throws synchronously', "throw new Error('too soon');", 'too soon'],
  ['returns no promise', 'return undefined;', 'did not return a promise'],
  ['returns a plain object', 'return {};', 'did not return a promise'],
] as const;

for (const [cause, method, message] of [
  ...failedCalls.map(([cause, body, message]) => [
    cause,
    `playAction() { ${body} }`,
    message,
  ]),
  ['is missing', '', 'playAction is not a function'],
]) {
  test(`a graphic demo logs an action that ${cause} and accepts another press`, async ({
    page,
  }) => {
    const { demo, errors } = await starterWith(
      page,
      `
      export default class extends HTMLElement {
        async load() {}
        ${method}
        async stopAction() { return { statusCode: 200 }; }
      }`
    );
    await press(demo, 'Play');
    const row = demo.locator('.log li.err[data-action="Play"]');
    await expect(row).toHaveText(`playAction: ${message}`);
    await expect(row).not.toHaveAttribute('data-status');
    await press(demo, 'Stop');
    await expect(demo.locator('.log li[data-action="Stop"]')).toHaveText(
      'stopAction: 200'
    );
    expect(errors).toEqual([]);
  });
}

for (const [cause, methods, message] of [
  ...failedCalls.map(([cause, body, message]) => [
    cause,
    `setActionsSchedule() { ${body} } async goToTime() {}`,
    message,
  ]),
  [
    'rejects',
    `async setActionsSchedule() { throw new Error('too late'); }
     async goToTime() {}`,
    'too late',
  ],
  [
    'has a throwing schedule getter',
    `get setActionsSchedule() { throw new Error('schedule getter'); }
     async goToTime() {}`,
    'schedule getter',
  ],
  [
    'has a throwing seek getter',
    `async setActionsSchedule() {}
     get goToTime() { throw new Error('seek getter'); }`,
    'seek getter',
  ],
  [
    'has a non-callable goToTime',
    'async setActionsSchedule() {} goToTime = 5;',
    'goToTime is not a function',
  ],
  [
    'has a non-callable setActionsSchedule',
    'setActionsSchedule = 5; async goToTime() {}',
    'setActionsSchedule is not a function',
  ],
]) {
  test(`a graphic demo logs a setActionsSchedule call that ${cause} and stops loading`, async ({
    page,
  }) => {
    const { demo, errors } = await starterWith(
      page,
      `
      export const schedule = [];
      export default class extends HTMLElement {
        async load() {}
        ${methods}
      }`
    );
    await expect(demo).toHaveAttribute('data-state', 'error');
    const row = demo.locator('.log li.err[data-action="setActionsSchedule"]');
    const text = `setActionsSchedule: ${message}`;
    await expect(row).toHaveText(text);
    await expect(row).not.toHaveAttribute('data-status');
    await expect(demo.locator('.demo-error')).toHaveText(text);
    await expect(demo.locator('input.scrub')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

for (const [cause, answer, note = 'cannot be shown as JSON'] of [
  [
    'an unreadable problems field',
    `return { get v_problems() { throw new Error('reading problems'); } };`,
    'v_problems cannot be read',
  ],
  [
    'cyclic problems',
    'const problems = {}; problems.self = problems; return { v_problems: problems };',
  ],
  [
    'unreadable keys',
    `return new Proxy({ v_problems: [] }, { ownKeys() { throw new Error('listing keys'); } });`,
  ],
  ['a BigInt', 'return { extra: 1n };'],
]) {
  test(`a graphic demo keeps its scrubber after ${cause} in the schedule response`, async ({
    page,
  }) => {
    const { demo, errors } = await starterWith(
      page,
      `
      export const schedule = [];
      export default class extends HTMLElement {
        async load() {}
        async setActionsSchedule() { ${answer} }
        async goToTime({ timestamp }) { this.textContent = String(timestamp); }
      }`
    );
    await expect(demo).toHaveAttribute('data-state', 'idle');
    const row = demo.locator('.log li.err[data-action="setActionsSchedule"]');
    await expect(row).toHaveText(`setActionsSchedule: ${note}`);
    await seek(demo, 500);
    await expect(graphicOf(demo)).toHaveText('500');
    expect(errors).toEqual([]);
  });
}

test('a graphic demo logs a goToTime that returns no promise and keeps scrubbing', async ({
  page,
}) => {
  const { demo, errors } = await starterWith(
    page,
    `
    export const schedule = [];
    export default class extends HTMLElement {
      async load() {}
      async setActionsSchedule() {}
      goToTime({ timestamp }) {
        if (timestamp === 0) return undefined;
        this.textContent = String(timestamp);
        return Promise.resolve();
      }
    }`
  );
  const row = demo.locator('.log li.err[data-action="goToTime"]');
  await expect(row).toHaveText('goToTime(0): did not return a promise');
  await expect(row).not.toHaveAttribute('data-status');
  await seek(demo, 500);
  await expect(graphicOf(demo)).toHaveText('500');
  await expect(row).toHaveCount(1);
  expect(errors).toEqual([]);
});

for (const [cause, answer, text, status, message] of [
  [
    'an unreadable status code',
    `get statusCode() { throw new Error('reading the status'); }, statusMessage: 'later'`,
    'statusCode cannot be read (later)',
    undefined,
    'later',
  ],
  [
    'an unreadable message on a 409',
    `statusCode: 409, get statusMessage() { throw new Error('reading the message'); }`,
    '409, statusMessage cannot be read',
    '409',
  ],
  [
    'an empty message on a 200',
    "statusCode: 200, statusMessage: ''",
    '200 ()',
    '200',
    '',
  ],
  [
    'an unreadable message on a 200',
    `statusCode: 200, get statusMessage() { throw new Error('reading the message'); }`,
    '200, statusMessage cannot be read',
    '200',
  ],
  [
    'fields that cannot be shown as text',
    'statusCode: Object.create(null), statusMessage: Object.create(null)',
    'statusCode cannot be shown, statusMessage cannot be shown',
  ],
] as const) {
  test(`a graphic demo logs a goToTime answer with ${cause} and keeps scrubbing`, async ({
    page,
  }) => {
    const { demo, errors } = await starterWith(
      page,
      `
      export const schedule = [];
      export default class extends HTMLElement {
        async load() {}
        async setActionsSchedule() {}
        async goToTime({ timestamp }) {
          if (timestamp === 0) return { ${answer} };
          this.textContent = String(timestamp);
          return { statusCode: 200 };
        }
      }`
    );
    const row = demo.locator('.log li[data-action="goToTime"]');
    await expect(row).toHaveText(`goToTime(0): ${text}`);
    await expect(row).toContainClass('err');
    if (status === undefined)
      await expect(row).not.toHaveAttribute('data-status');
    else await expect(row).toHaveAttribute('data-status', status);
    if (message === undefined)
      await expect(row).not.toHaveAttribute('data-message');
    else await expect(row).toHaveAttribute('data-message', message);
    await seek(demo, 500);
    await expect(graphicOf(demo)).toHaveText('500');
    await expect(row).toHaveCount(1);
    expect(errors).toEqual([]);
  });
}

test("the WGSL examples are tests/examples' type-checked files, as written", () => {
  const unescape = (html: string) =>
    html
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&');
  for (const [file, pageFile] of [
    ['wgsl-shader.ts', 'shader.html'],
    ['draw-verdict.ts', 'utilities.html'],
  ] as const) {
    const code = readFileSync(
      new URL(`examples/${file}`, import.meta.url),
      'utf8'
    )
      .split('// ---\n')[1]!
      .trim();
    const html = readFileSync(new URL(pageFile, pagesDir), 'utf8');
    const blocks = [
      ...html.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g),
    ].map((m) => unescape(m[1]!).trim());
    expect(blocks, file).toContain(code);
  }
});

test('goToTime warns about later hooks and painting during a seek without checkpoints', () => {
  const row = pageSource('hooks').match(
    /<tr data-call="goToTime">([\s\S]*?)<\/tr>/
  )![1]!;
  const text = unescapeHtml(row.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ');
  expect(text).toContain('reset() of a later takeout');
  expect(text).toContain('page can paint before goToTime() answers');
});

test('non-real time explains how the default handles updates at the same time', () => {
  const text = unescapeHtml(
    pageSource('non-real-time').replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ');
  expect(text).toContain("doesn't say which share a task");
  expect(text).toContain(
    'When two consecutive updates have the same timestamp, export by default'
  );
  expect(text).toContain('prepares the data of both');
  expect(text).toContain('tempo then plays them as separate calls too');
  expect(text).toContain(
    'GSAP and Web Animations do so off air; on air they merge them into one'
  );
  expect(text).toContain(
    'If the graphic refuses the merged data, none of it is used'
  );
  expect(text).toContain(
    'Updates off air are never merged: two at the same timestamp, or two that wait for the same takeout or custom action to end, each take effect on their own'
  );
  expect(text).toContain('give both patches in one update');
  expect(text).toContain(
    'Export takes each prepare() as finished before the next call'
  );
});

test('non-real time says what a graphic with its own seek() gets for consecutive updates (issue 148, item 351)', () => {
  const text = unescapeHtml(
    pageSource('non-real-time').replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ');
  expect(text).toContain(
    'On air, consecutive updates that wait for the same animation to end, or have the same timestamp, are one update in the plan of such a graphic'
  );
  expect(text).toContain('Off air, each is an update of its own');
});

test('non-real time says what stays on the page when undoing an animation throws (issue 148, item 352)', () => {
  const text = unescapeHtml(
    pageSource('non-real-time').replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ');
  expect(text).toContain('Export still tries to undo the other actions');
  expect(text).toContain(
    'a later seek can start from them and still answer 200'
  );
  expect(text).toContain(
    "When replay starts over, it applies the load data's rest state again, which puts back the values rest() sets if they can be written."
  );
});

test("non-real time says when GSAP's rest state is written in export, and what stands still between seeks (issue 148, item 358)", () => {
  const text = unescapeHtml(
    pageSource('non-real-time').replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ');
  expect(text).toContain(
    'With GSAP, the values of rest() are written at once, in export as live, whatever timing vars they have.'
  );
  expect(text).toContain(
    'keyframes in rest() are left out: put the rest value there directly. A timed effect belongs in an action.'
  );
  expect(text).toContain(
    'export keeps the timelines that hooks return paused, and none of its own rest writes run'
  );
  // Not every animation: item 360.
  expect(text).toContain('Anything else a hook starts still runs on the clock');
  const adapter = unescapeHtml(
    pageSource('gsap').replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ');
  expect(adapter).toContain(
    'keyframes are left out: put the rest value there directly, and a timed effect in an action'
  );
});

test("the GSAP and Changes pages say when export wakes GSAP's ticker, when it stays awake, and which tweens draw at once (issue 148, items 369 and 373)", () => {
  const [gsap, changes] = ['gsap', 'changes'].map((page) =>
    unescapeHtml(pageSource(page).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ')
  );
  expect(gsap).toContain(
    "So does setActionsSchedule() when it runs the graphic's prepare() or draws the frame again."
  );
  expect(gsap).toContain(
    'setActionsSchedule() rejects with the error instead, and keeps the schedule it had. A load that fails this way before setup() ran can be tried again on the same element.'
  );
  expect(gsap).toContain(
    "If the ticker is put to sleep during the call, a hook that makes or moves an animation wakes it again. When a listener throws in that frame, don't catch the error in the graphic: if a setter then throws, a first draw that GSAP had put off can still run at the page's next gsap.updateRoot(), or resume() of GSAP's root. It can write its values, or throw."
  );
  expect(gsap).toContain(
    "The same goes for a page with updateRoot on the ticker that has another ticker listener, or an unfinished animation that isn't paused. Without those, GSAP puts the ticker to sleep again itself, also on a page that calls updateRoot() itself in each frame."
  );
  expect(gsap).toContain(
    "GSAP can put off the first draw of a from() or fromTo() tween. Once export has run in one of GSAP's frames, those the page makes later in that frame draw their start at once instead, also when the ticker was awake. Tweens queued before stay queued."
  );
  expect(changes).toContain(
    "With the GSAP adapter, each load, seek and dispose() in export wakes GSAP's ticker if it sleeps, also for a graphic that makes no GSAP animation there. It answers 500 if a ticker listener or an animation of the page's throws in the frame that runs then. Before, that happened only when export made or moved an animation."
  );
});

test('the GSAP, adapter and Changes pages say what a hook that throws in export leaves in GSAP (issue 148, item 368)', () => {
  const [gsap, adapters, changes] = ['gsap', 'adapters', 'changes'].map(
    (page) =>
      unescapeHtml(pageSource(page).replace(/<[^>]+>/g, '')).replace(
        /\s+/g,
        ' '
      )
  );
  for (const said of [
    "When a hook throws in export, three things it did up to its first await are not left in GSAP: GSAP's reverting state, a current gsap.context(), and a tween whose first draw GSAP had put off. The first two are cleared again when the hook's promise settles.",
    "Animations the hook put on GSAP's root are the graphic's: a tween it started before it threw plays on.",
    "In export, after an await, don't catch an error that left a context current and then wait for something else. Until the hook is done, or export clears the context in another of the ways above, the page's own gsap.set() can write nothing.",
    'A hook of another graphic that is waiting at an await when this happens goes on in that context, and its frames can then be wrong with no error. An export call that starts after it is not affected.',
    "After an await, a hook can also go on in a frame where GSAP hasn't drawn its root: the root is paused, or the page has taken gsap.updateRoot off the ticker. If the hook then throws, a first draw that GSAP had put off can still run after the call. It can write its values, or throw.",
    'In export, a context that a listener of an abort signal leaves current after a load or a setActionsSchedule() that failed stays until export clears it in one of the ways above.',
  ]) {
    expect(gsap).toContain(said);
  }
  for (const said of [
    "guardHook(run, failed), optional: called in non-real time around these hooks when core calls them outside the animator's seek()",
    'Not around hold(), stepCount() and update() when planned() asks for them',
    'return what it returns, or Promise.resolve() of it for a promise',
    'teardown() has to run, and failed is given for it alone: give it the error, and call run all the same.',
  ]) {
    expect(adapters).toContain(said);
  }
  expect(changes).toContain(
    "With the GSAP adapter, what a hook does up to its first await no longer breaks the page's GSAP when it throws in export"
  );
  expect(changes).toContain(
    'A setup() that returns a promise fails the load with 500, live and in export'
  );
});

test('the GSAP page says what a paused root holds back, and what writes at once (issue 148, item 379)', () => {
  const text = unescapeHtml(pageSource('gsap').replace(/<[^>]+>/g, '')).replace(
    /\s+/g,
    ' '
  );
  expect(text).toContain(
    "A gsap.set() in the graphic's own reset() writes nothing until the root runs again, live and in export. What waited is written then, over what a seek or a skipped play has drawn since, and can leave a graphic on air and blank. For a value that must be there at once, use rest(), add immediateRender: true or write the style directly."
  );
});

test("the GSAP and Changes pages say that rest() is written at once live too while GSAP's root is stopped (issue 148, item 382)", () => {
  const [gsap, changes] = ['gsap', 'changes'].map((page) =>
    unescapeHtml(pageSource(page).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ')
  );
  expect(gsap).toContain(
    "The values of rest() are written at once, live and in export, also with a delay, a stagger, paused: true or another timing var, and while the page has GSAP's root paused, or its timeScale() at 0."
  );
  expect(changes).toContain(
    "With the GSAP adapter, the values of rest() are written at once live too while the page has GSAP's root paused, or its timeScale() at 0. Before, they waited for the root"
  );
  expect(changes).toContain(
    "A gsap.set() in the graphic's own reset() still waits"
  );
});

test('the GSAP and Changes pages say that timing vars in rest() put nothing off live (issue 148, item 390)', () => {
  const [gsap, changes] = ['gsap', 'changes'].map((page) =>
    unescapeHtml(pageSource(page).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ')
  );
  expect(gsap).toContain(
    "A parent timeline in the vars is not used, and keyframes are left out: put the rest value there directly, and a timed effect in an action. Don't count on callbacks in the vars either. onStart doesn't run, and with a stagger, a repeatDelay or a delay that a function gives, onComplete may not run either"
  );
  expect(changes).toContain(
    "With the GSAP adapter, a delay, a stagger, paused: true, immediateRender: false or a parent timeline in the vars of rest() no longer puts the values off live: they are written at once, as in export, and a repeat doesn't write them again. Before, a value with a delay or a stagger could be written over a play that had ended by then, such as one with skipAnimation: it had answered 200, and the graphic was on air and blank."
  );
  expect(changes).toContain(
    'keyframes could do the same and are now left out, as in export: a rest state that has only keyframes writes nothing, so put the rest value there directly. With a stagger, a repeatDelay or a delay that a function gives, onStart and onComplete in the vars may no longer run'
  );
});

test('the GSAP, adapter and Changes pages say what is put back before the next hook in export (issue 148, item 377)', () => {
  const [gsap, adapters, changes] = ['gsap', 'adapters', 'changes'].map(
    (page) =>
      unescapeHtml(pageSource(page).replace(/<[^>]+>/g, '')).replace(
        /\s+/g,
        ' '
      )
  );
  expect(gsap).toContain(
    "In export, when a hook, or a setter in its animation, catches an error that GSAP threw, the next hook the replay calls starts with two things put back: GSAP's reverting state and the current gsap.context(). This goes for render(), reset(), rest() and each value it returns, and each hook that returns an animation, update() included. So what a later hook writes doesn't depend on the order of the seeks. hold() and stepCount() start the same way while a seek measures the plan."
  );
  expect(gsap).toContain(
    'This holds for hooks the replay calls one after the other.'
  );
  expect(adapters).toContain(
    'hook(run), optional: inside around(), around each call of take(), takeout(), step(), a custom action, update() and its halves, and of hold() and stepCount() while a pass measures the plan.'
  );
  expect(adapters).toContain(
    "render(render, data) and userHook(run), optional: called around the graphic's own render() and reset()"
  );
  expect(changes).toContain(
    "With the GSAP adapter, what a hook writes in export no longer depends on the order of the seeks when an earlier hook, or a setter in its animation, caught an error that GSAP threw: the next hook starts with GSAP's reverting state and current context put back."
  );
  expect(changes).toContain(
    'ReplayParts has an optional hook(), called around each hook of a replay but render() and reset(), and around hold() and stepCount() while a pass measures the plan'
  );
});

test("the GSAP and Changes pages say that GSAP's reverting state is put back when a setter throws, and what stays (issue 148, item 381)", () => {
  const [gsap, changes] = ['gsap', 'changes'].map((page) =>
    unescapeHtml(pageSource(page).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ')
  );
  for (const said of [
    "It wraps revert() on them too, once for all copies of the adapter, live and in export. When a setter or a callback throws in it, GSAP's reverting state and current gsap.context() are put back as they were, and the error comes out unchanged.",
    "Were the reverting state left, no gsap.set() on the page would write CSS, and some callbacks wouldn't run.",
    "GSAP's reverting state doesn't stop what comes after the catch, live or in export: code later in the same hook, or the rest of a timeline whose own setter caught such an error. Other effects of the error stay, such as an animation it cut short, and what waits for a paused root still waits.",
    'A gsap.context() can also still be current: one whose function threw, or one whose animation had a callback that threw.',
    'It stays current for the whole page until export clears it: at a load, seek or dispose() of a GSAP graphic, at a setActionsSchedule() that runs prepare() or draws the frame again, or when an asynchronous hook settles. While it is current, selectors in any graphic can find nothing, and animations made later, also those of other graphics, are reverted with that context.',
    'Export puts the context back between hooks, so its frames can differ from what is on air.',
  ]) {
    expect(gsap).toContain(said);
  }
  for (const said of [
    "With the GSAP adapter, a setter or a callback that throws live in a revert(), or a setter that throws while a from() or fromTo() tween is first drawn, no longer leaves GSAP in its reverting state. For this the adapter now wraps revert() on the page's GSAP.",
    'A failed revert() no longer leaves the reverting state blocking writes after the catch in the same hook; a context the error left still can.',
  ]) {
    expect(changes).toContain(said);
  }
});

test('the GSAP and Changes pages say what an animation that throws in a frame does, live, and what stays (issue 148, items 384 and 388)', () => {
  const [gsap, changes] = ['gsap', 'changes'].map((page) =>
    unescapeHtml(pageSource(page).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ')
  );
  for (const said of [
    "What such a timeline throws in a frame of GSAP's goes to the page, as an error event, or to the console where there is no reportError(). The animations after it are drawn, those of other graphics included.",
    "The timeline plays on, and when it ends its action answers 200: the answer doesn't say that a callback or a setter threw. To know that, listen for the event.",
    'An error in a seek goes to the code that seeks: with skipAnimation the action answers 500.',
    "Live, an animation that no hook returned, of a graphic or of the page, still throws out of GSAP's frame. While it throws, the animations GSAP draws after it stand still, those of other graphics included, and their actions wait.",
    'So does the action of a timeline that throws at its end inside one that no hook returned. Return the outermost timeline from the hook.',
    "Two things send it to the page, unless they suppress events: a direct call of timeline.render(), and moving GSAP's root itself (gsap.globalTimeline.time(), gsap.updateRoot()).",
    "What throws in the last frame is drawn there once or twice more, so an error that comes back is reported again, and then onComplete doesn't run.",
    'In one timeline, a tween that throws in every frame holds up what GSAP draws after it, until the timeline ends.',
    "GSAP puts off the first draw of a tween, unless the tween has lazy: false or no duration. It draws what it put off at the end of the frame, or earlier in it, before a timeline's onUpdate or before an onComplete, onReverseComplete or .call(). One that throws at the end of the frame is an uncaught error, once for each tween, and again after each repeat with repeatRefresh.",
    "A first draw that throws before a callback of a returned timeline goes to the page like that timeline's own errors, also when the tween is in another animation. That callback can then be left out, and what the timeline had left to draw in its last frame too. So a graphic can miss a callback or a write because of another graphic's error, and still answer 200.",
    'The others put off with it are drawn in a later frame, if their timeline still plays. A timeline as short as one frame can end without being drawn, and its action answers 200.',
    'An error in a timeline that a hook returned live goes to the page, and the call goes on. One in a first draw that GSAP had put off fails the call when GSAP draws it at the end of the frame. When GSAP draws it before a callback of a returned timeline, the error goes to the page and the call goes on, whichever animation the tween is in.',
  ]) {
    expect(gsap).toContain(said);
  }
  expect(changes).toContain(
    'With the GSAP adapter, live, an error that a returned timeline throws in a frame no longer stops the other animations on the page, and no longer leaves its own action unanswered.'
  );
  expect(changes).toContain(
    'An animation that no hook returned still does this, and an error in a first draw that GSAP puts off can still leave the frame, or cost another graphic a callback'
  );
});

test('the GSAP and Changes pages say when a context that an error left current is put back, live, and when not (issue 148, item 387)', () => {
  const [gsap, changes] = ['gsap', 'changes'].map((page) =>
    unescapeHtml(pageSource(page).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ')
  );
  for (const said of [
    'Live, the adapter puts the current context back as it was after each hook, up to its first await, and after an error that a returned timeline throws. A context the page has current stays.',
    "The adapter doesn't do this after setup(), build() and the prepare() of a load, after the teardown() of a graphic whose load failed or was cut short, after an await, in a timeline's then(), or in the graphic's own timers and event handlers. A context left there isn't ended by dispose() either.",
  ]) {
    expect(gsap).toContain(said);
  }
  expect(changes).toContain(
    'With the GSAP adapter, live, a gsap.context() that an error left current in a hook, or in a frame of a returned timeline, is put back to the one before it.'
  );
  expect(changes).toContain(
    'One left in setup(), build() or the prepare() of a load, in the teardown() of a graphic whose load failed or was cut short, or after an await, still stays.'
  );
});

test('the GSAP and Changes pages say that a timeline with a repeat ends after a stall too, live (issue 148, item 391)', () => {
  const [gsap, changes] = ['gsap', 'changes'].map((page) =>
    unescapeHtml(pageSource(page).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ')
  );
  for (const said of [
    'Live, a timeline that a hook returned, or one in it, ends also when one frame takes it from before its last repeat to its end.',
    "The adapter draws it there once more, so its onUpdate runs once more, onComplete runs, and the action answers. With yoyo, a tween at the timeline's start can get one more onUpdate too. With repeatRefresh, the whole last round can be drawn again: its callbacks run again, and its values are read again. With skipAnimation it is the same.",
    'Callbacks inside the repeats that the frame passed over can still be left out, and so can the onReverseComplete of a timeline that runs backwards inside a returned one.',
    'When the graphic itself seeks a timeline to its end, such as with totalProgress(1), GSAP may still leave it there, and its action waits.',
  ]) {
    expect(gsap).toContain(said);
  }
  expect(changes).toContain(
    "Before, a stall as long as its last round could leave gsap.timeline({ repeat: 1 }) at its end without ending it: its action wasn't answered, its onComplete didn't run, and after a takeout() the graphic wasn't reset."
  );
});

test("the GSAP page says that export wakes GSAP's ticker, and what follows (issue 148, item 358)", () => {
  const text = unescapeHtml(pageSource('gsap').replace(/<[^>]+>/g, '')).replace(
    /\s+/g,
    ' '
  );
  expect(text).toContain(
    "In export, each load, seek and dispose() wakes GSAP's ticker if it sleeps, also for a graphic that doesn't use GSAP there."
  );
  expect(text).toContain('If one of them throws, the call answers 500.');
  expect(text).toContain(
    'On a page that has taken gsap.updateRoot off the ticker, the ticker may then stay awake: call gsap.ticker.sleep() after the call if it should sleep.'
  );
});

test('export draws a target that draws itself for the frame and before code that can read it; those drawn after every write come last (issue 148, items 385 and 389)', () => {
  const textOf = (slug: string) =>
    unescapeHtml(pageSource(slug).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ');
  const nrt = textOf('non-real-time');
  expect(nrt).toContain(
    'is drawn for the frame, and before a hook, a render() or the start of an animation runs. The first time that code runs, it can read or measure a canvas as live shows it at that time. Export can run the code again after a seek back, after a seek that answered 500, or even at the first frame if planning ran ahead. It can then read what a later write painted, or what export drew when it put values back.'
  );
  expect(nrt).toContain(
    "a target whose first animation starts after the frame keeps the picture the graphic's setup gave it"
  );
  expect(nrt).toContain(
    'Export can still draw such a target before it is due in three cases'
  );
  expect(nrt).toContain(
    'When export combines writes, an ordinary target gets the time of the write that last changed it.'
  );
  expect(nrt).toContain(
    'a target that paints its last change can show an earlier time than live'
  );
  expect(nrt).toContain(
    'even a drawEachWrite target keeps that last paint on an unchanged seek'
  );
  expect(textOf('utilities')).toContain(
    "before the object's first placement draws it if the write puts its values back. An unchanged write there skips it."
  );
  expect(nrt).toContain(
    "A drawEachWrite target gets the time of every frame while bound. Its last draw at a reset gets the reset's time."
  );
  expect(textOf('hooks')).toContain(
    'planning stops at the frame instead, except in a graphic that reads its plan'
  );
  expect(textOf('tempo-graphics')).toContain(
    'So does animating an object with drawEachWrite: which object shows on a canvas it shares can depend on every action before.'
  );
  expect(textOf('utilities')).toContain(
    'first the other objects it changed, in the order it changed them, then these in the order they were first bound, changed or not'
  );
  const changes = textOf('changes');
  expect(changes).toContain(
    'A canvas that such an object shares with one bound after it can look different live.'
  );
  expect(changes).toContain(
    'the start of an animation can still cause a draw ahead of the frame'
  );
});

test('non-real time says what a target that throws as it draws does to a seek (issue 148, item 367)', () => {
  const text = unescapeHtml(
    pageSource('non-real-time').replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ');
  expect(text).toContain("doesn't fail the action either, as in real time");
  expect(text).toContain(
    'Export repeats the draw pass in the same order, giving each target the same time it got on the first pass.'
  );
  expect(text).toContain(
    'A target that throws again is left failed. A later write can draw it successfully when its values change, or at every write while bound with drawEachWrite.'
  );
  expect(text).toContain(
    'While any target is left failed, each seek answers 500 with its draw error.'
  );
  expect(text).toContain(
    'On the next seek, export draws the failed targets again, and every target drawn since, in the order they were last drawn. Retrying only the failed target could paint over what was drawn after it.'
  );
  expect(text).toContain(
    'export takes the target as repaired if no draw just for that error has succeeded since'
  );
  expect(text).toContain(
    'If a target is still left failed, export stops before that code runs and the seek answers 500 with the draw error. This includes a draw just before an animation takes its starting values.'
  );
  expect(text).toContain(
    'Even a hook planned after the frame can change which objects export draws and puts back, so the same rule applies there.'
  );
  expect(text).toContain(
    'Export retries a failed draw of those values when it starts over, even if the target is no longer bound.'
  );
  expect(text).toContain(
    'A new setActionsSchedule can also reject with the draw error, leaving the previous schedule in place.'
  );
  expect(text).toContain(
    'The next seek plans again from the load. If the retry succeeds, the code can run again.'
  );
  expect(text).toContain(
    "the load answers 500 if the drawing still fails on replay. Even looking up build() or prepare() can read the picture. Export can't tell whether that happened, so it refuses the load even when neither hook is present."
  );
  expect(text).toContain(
    'If the load has already failed, dispose() still puts the values back and logs any draw error without failing.'
  );
  expect(text).toContain('once in a schedule for each message');
  expect(text).toContain('It omits the error the seek returns.');
  expect(text).toContain('the log names the seek that started over');
  expect(text).toContain(
    "even if it never threw. A retry then also draws again what was drawn after that drawer's own last turn, so those objects can paint over it. A successful retry or a successful draw in its own turn clears the failure."
  );
  expect(text).toContain(
    'A draw error that a hook or render() itself throws fails the action'
  );
  expect(text).toContain(
    'So a target must be able to draw the values it has outside its animations too'
  );
  expect(text).toContain(
    'should return from its draw instead of throwing. Then nothing has failed, and the seeks answer 200.'
  );
  const utilities = unescapeHtml(
    pageSource('utilities').replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ');
  expect(utilities).toContain(
    'With nothing to draw, it returns instead of throwing.'
  );
  expect(utilities).toContain(
    'Drawing twice with the same properties and time leaves the same picture as drawing once.'
  );
  expect(utilities).toContain(
    "each draw that succeeds leaves the object's whole output"
  );
  expect(utilities).toContain(
    'the seeks answer 500, also when the other has the same canvas'
  );
  expect(utilities).toContain(
    "such a draw doesn't end the 500s after a failed draw"
  );
  expect(utilities).toContain(
    'give undefined only when the canvas shows the current properties'
  );
  expect(utilities).toContain(
    'gives undefined only once it has itself been drawn or repainted since the failure'
  );
  const changes = unescapeHtml(
    pageSource('changes').replace(/<[^>]+>/g, '')
  ).replace(/\s+/g, ' ');
  expect(changes).toContain(
    'Export stops before a hook, a render() or the start of an animation can read a failed draw, even when planning ahead of the frame. A seek back can also answer 500, and setActionsSchedule() can reject with the draw error.'
  );
});

test('non-real time says which answers of a hook run again fail a seek, and a takeout’s target is at rest after a stop (issue 148, items 386, 401 and 402)', () => {
  const textOf = (slug: string) =>
    unescapeHtml(pageSource(slug).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ');
  const nonRealTime = textOf('non-real-time');
  for (const part of [
    "a target whose first animation starts after the frame keeps the picture the graphic's setup gave it. That holds until export has drawn the target for a later frame: after a seek back, the target shows its own values where live still shows setup's picture.",
    "With the tempo adapter, export compares three things with what the hook returned when export planned: whether update() returned an object, that object's whileOnAir, and whether each hook returned an animation. If one differs, the seek answers 500 with a message that names the hook, its time and both answers. Later seeks answer 500 as long as the hook returns something else than planned. Export can't tell whether the difference would show, so such a seek answers 500 even when its frame would have matched live.",
    'Nothing else is compared: when only the length, the targets or the values of an animation differ, the seek answers 200 and the frame can differ from live.',
  ])
    expect(nonRealTime).toContain(part);
  expect(textOf('utilities')).toContain(
    'When a hook makes a new object for the same output each time it runs, export can show another picture than live after a seek back.'
  );
  const changes = textOf('changes');
  for (const part of [
    "a first seek past a stop shows a target that draws itself and that takeout() animates at its reset values, as live does. An update can also play the takeout and then a new take. Export now draws the target at its reset values before the new take runs. Before, the canvas kept the picture setup gave it when the takeout was the first animation of that target and the new take didn't animate it. For such a target, a first seek to before the takeout still shows setup's picture, as live does. After a later frame has shown the target at its reset values, a seek back to before the takeout shows them too, where live shows setup's picture. If the target can't be drawn at the reset, the seek now answers 500, where it answered 200.",
    'a seek answers 500 when a hook that export runs again returns something else than when export planned: an animation or none, an object from update() or none, or another whileOnAir in it. That can happen when a hook chooses from what a canvas shows, or from something the graphic keeps between runs (How each engine draws a frame). Before, the seek answered 200, often with a frame live never shows. Now it answers 500 even when the frame would have matched live.',
  ])
    expect(changes).toContain(part);
});

test('the Video section says what to do when loadMedia() resolves false, and its example makes its target only once the clip has loaded (issue 1, item 226)', () => {
  const text = unescapeHtml(pageSource('loading').replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
  expect(text).toContain(
    'When it resolves false, make no createMedia() target on the element, and stop its load'
  );
  const code = repoFile('docs/snippets/loading/video.ts');
  const loaded = code.indexOf('if (await loadMedia(video');
  expect(loaded).toBeGreaterThan(-1);
  expect(code.indexOf('createMedia(video')).toBeGreaterThan(loaded);
  expect(code).toContain("video.removeAttribute('src');");
});

test('Video in an export: the wipe example is for real time only, and the still example makes no video for an export', () => {
  const text = unescapeHtml(pageSource('loading').replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
  expect(pageSource('loading')).toContain('<section id="video-export">');
  expect(text).toContain('An export plays no video or audio.');
  expect(text).toContain(
    'Otherwise seeks answer 500 from the first step that animates a media target'
  );
  expect(repoFile('docs/snippets/loading/video.ts')).toContain(
    'supportsNonRealTime: false'
  );
  const still = repoFile('docs/snippets/loading/still.ts');
  expect(still).toContain(
    "graphic.renderType === 'non-realtime' ? undefined : clip()"
  );
  const loaded = still.indexOf('if (await loadMedia(video');
  expect(loaded).toBeGreaterThan(-1);
  expect(still.indexOf('createMedia(video')).toBeGreaterThan(loaded);
});

test('every demo is used by a page', () => {
  test.skip(!!only, 'only some pages');
  const html = readdirSync(pagesDir)
    .map((f) => readFileSync(new URL(f, pagesDir), 'utf8'))
    .join('\n');
  const unused = readdirSync(demosDir)
    .map((f) => f.replace(/\.ts$/, ''))
    .filter((d) => !html.includes(`"${d}"`));
  expect(unused).toEqual([]);
});

test('narrow: no page is wider than a phone, and demos are not clipped', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  for (const { slug, title, part } of pages) {
    await page.goto(`/#/${slug}`);
    // This page, with every demo mounted, before measuring.
    await expect(page).toHaveTitle(`${title} · ${part}`);
    await expect(page.locator('[data-demo]:not([data-state])')).toHaveCount(0);
    const width = await page.evaluate(
      () => document.documentElement.scrollWidth
    );
    expect(width, slug).toBeLessThanOrEqual(390);
  }
  await page.goto('/#/tweens/to');
  await expect(page).toHaveTitle('Tweens and targets · tempo');
  const demo = page.locator('[data-demo="tweens-to"]');
  const scrub = demo.locator('input.scrub');
  await scrub.fill(String(Number(await scrub.getAttribute('max'))));
  const box = demo.locator('.box');
  // At its end, and the end is on the stage.
  expect(await box.evaluate((e) => e.style.translate)).toBe('400px');
  const [b, stage] = await Promise.all([
    box.boundingBox(),
    demo.locator('.stage').boundingBox(),
  ]);
  expect(b!.x + b!.width).toBeLessThanOrEqual(stage!.x + stage!.width);
});

test('the showcase draws: the plate, letters burning as flames, then drops', async ({
  page,
}) => {
  await page.goto('/#/introduction');
  const demo = page.locator('[data-demo="intro-showcase"]');
  await expect(demo).toHaveAttribute('data-state', /playing|paused|idle/);
  const end = Number(await demo.locator('input.scrub').getAttribute('max'));
  // Its code is folded away until asked for.
  const fold = demo.locator('details.fold');
  await expect(fold).not.toHaveAttribute('open');
  await expect(demo.locator('pre.code')).toBeHidden();
  await fold.locator('summary').click();
  await expect(demo.locator('pre.code')).toBeVisible();
  // Writes a time and reads both canvases back in the same task, before the
  // drawing buffers are presented and cleared: for each, how lit a grid of
  // points is (rows top to bottom, 8 columns).
  const alphaAt = (t: number) =>
    demo.evaluate((host, t) => {
      const range = host.querySelector<HTMLInputElement>('input.scrub')!;
      range.value = String(t);
      range.dispatchEvent(new Event('input'));
      return [...host.querySelectorAll('canvas')].map((gl) => {
        const c = document.createElement('canvas');
        c.width = gl.width;
        c.height = gl.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(gl, 0, 0);
        const { data } = ctx.getImageData(0, 0, c.width, c.height);
        // The brightest of a pixel's four channels: the fire is light added
        // with little alpha, the plate and the drops are opaque.
        return [0.08, 0.3, 0.5, 0.7, 0.92].map((y) =>
          [0.05, 0.15, 0.25, 0.35, 0.5, 0.65, 0.8, 0.95].map((x) => {
            const i =
              (Math.floor(c.height * y) * c.width + Math.floor(c.width * x)) *
              4;
            return Math.max(data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!);
          })
        );
      });
    }, t);
  const all = (rows: number[][]) => rows.flat();

  // Before: nothing on either canvas.
  const [plate0, fx0] = await alphaAt(0);
  expect(all(plate0!).every((a) => a === 0)).toBe(true);
  expect(all(fx0!).every((a) => a === 0)).toBe(true);

  // Fire: the plate is whole and the glass clear; the letters are the
  // flames, each leaning and stretching on its own.
  const [plateF, glass] = await alphaAt(2600);
  expect(all(plateF!).every((a) => a > 250)).toBe(true);
  expect(all(glass!).every((a) => a === 0)).toBe(true);
  const leans = await demo.evaluate((host) =>
    [
      ...host.querySelectorAll<HTMLElement>('.headline span:not(:has(span))'),
    ].map((e) => `${e.style.transform} ${e.style.scale}`)
  );
  expect(new Set(leans).size).toBe(leans.length);
  expect(
    leans.every(
      (l) => /skewX\(-?[1-9]/.test(l) || /skewX\(-?0\.\d*[1-9]/.test(l)
    )
  ).toBe(true);

  // Water: drops over the plate, here and there.
  const [, water] = await alphaAt(5000);
  const wet = all(water!).filter((a) => a > 0).length;
  expect(wet).toBeGreaterThan(3);
  expect(wet).toBeLessThan(40);

  // After: nothing again.
  const [plateE, fxE] = await alphaAt(end);
  expect(all(plateE!).every((a) => a === 0)).toBe(true);
  expect(all(fxE!).every((a) => a === 0)).toBe(true);

  // And no element shows on the first or the last frame: each is hidden by
  // its opacity or its scale.
  const shown = (t: number) =>
    demo.evaluate((host, t) => {
      const range = host.querySelector<HTMLInputElement>('input.scrub')!;
      range.value = String(t);
      range.dispatchEvent(new Event('input'));
      const parts = host.querySelectorAll<HTMLElement>(
        // The letters are the innermost spans split() makes.
        '.headline span:not(:has(span)), .word, .rule, .big, .box'
      );
      return [...parts]
        .filter((e) => {
          const style = getComputedStyle(e);
          const flat = style.scale.split(' ').includes('0'); // scaleX: 0 too
          return style.opacity !== '0' && !flat;
        })
        .map((e) => e.className || e.textContent);
    }, t);
  expect(await shown(0)).toEqual([]);
  expect(await shown(end)).toEqual([]);
});

test('an unknown route and an empty one show the overview', async ({
  page,
}) => {
  const landing = PAGES.find((p) => p.slug === LANDING)!;
  for (const hash of ['#/constructor', '']) {
    await page.goto(`/${hash}`);
    await expect(page).toHaveTitle(`${landing.title} · taktful`);
    await expect(page.locator('#content h1')).toHaveText(landing.title);
  }
});

test('every internal link names a page, and a section on it', async ({
  page,
}) => {
  test.skip(!!only, 'only some pages');
  const links = new Map<string, string[]>();
  const ids = new Map<string, Set<string>>();
  for (const { slug } of PAGES) {
    await page.goto(`/#/${slug}`);
    await expect(page.locator('#content h1')).toBeVisible();
    await expect(page.locator('[data-demo]:not([data-state])')).toHaveCount(0);
    const found = await page.evaluate(() => ({
      hrefs: [...document.querySelectorAll('a[href^="#"]')].map((a) =>
        a.getAttribute('href')!
      ),
      // Sections are the page's: the shell's own ids (nav, content) aren't.
      ids: [...document.querySelectorAll('#content [id]')].map((e) => e.id),
    }));
    links.set(slug, found.hrefs);
    ids.set(slug, new Set(found.ids));
  }
  const bad: string[] = [];
  for (const [from, hrefs] of links) {
    for (const href of hrefs) {
      const m = href.match(/^#\/([\w-]+)(?:\/([\w-]+))?$/);
      if (!m) bad.push(`${from}: ${href} is not #/slug or #/slug/id`);
      else if (!ids.has(m[1]!)) bad.push(`${from}: ${href}, no such page`);
      else if (m[2] && !ids.get(m[1]!)!.has(m[2]))
        bad.push(`${from}: ${href}, no such section`);
    }
  }
  expect(bad).toEqual([]);
});

test('taktful pages have no inline TypeScript', () => {
  // Their TypeScript is a file that pnpm check or an example's build
  // type-checks, shown with data-file or data-region. A block written in the
  // page carries a data-lang other than ts.
  const bad: string[] = [];
  for (const { slug, part } of PAGES) {
    if (part !== 'taktful') continue;
    for (const block of codeBlocks(pageSource(slug))) {
      if (!block.lang || block.lang === 'ts')
        bad.push(`${slug}: ${block.text.slice(0, 60)}`);
    }
  }
  expect(bad).toEqual([]);
});

test('the harness takes exactly the example files the pages show', () => {
  const named = new Set<string>();
  for (const { slug } of PAGES) {
    const html = pageSource(slug);
    for (const attr of ['file', 'region', 'image'] as const)
      for (const { value } of hosts(html, attr)) {
        const path = value.split('#')[0]!;
        if (path.startsWith('examples/')) named.add(path);
      }
  }
  const taken = new Set(
    [
      ...repoFile('docs/src/harness.ts').matchAll(
        /'\.\.\/\.\.\/(examples\/[^']+)'/g
      ),
    ].map((m) => m[1]!)
  );
  expect([...taken].sort()).toEqual([...named].sort());
});

test("GRAPHIC_AT's keys name demos on their pages", () => {
  const bad: string[] = [];
  for (const key of Object.keys(GRAPHIC_AT)) {
    const [slug, name] = key.split('/') as [string, string];
    if (!PAGES.some((p) => p.slug === slug)) bad.push(`${key}: no such page`);
    else if (!hosts(pageSource(slug), 'demo').some((h) => h.value === name))
      bad.push(`${key}: no data-demo="${name}" on ${slug}`);
  }
  expect(bad).toEqual([]);
});

// A demo that writes the page at every frame while nothing plays (a
// 'frame' listener or a draw target that sets a text, say) costs a layout
// and a paint of the page per frame for as long as the page is open, and
// every other demo on the page then drops frames on a slow machine. So at
// rest a page's demos write nothing: no element, text or attribute in the
// content changes over ten frames. The poll waits out the playbacks demos
// start as they are built. It sees a scrubbed demo only as the page loads:
// one starts playing when it is scrolled into view. markers-count plays a
// loop without end, to count its ticks across a stall; its writes are left
// out.
const PLAYS_ON = new Set(['markers-count']);
for (const { slug } of pages) {
  test(`${slug}: nothing is written to the page while nothing plays`, async ({
    page,
  }) => {
    await page.goto(`/#/${slug}`);
    await expect(page.locator('#content h1')).toBeVisible();
    await expect(page.locator('[data-demo]:not([data-state])')).toHaveCount(0);
    // The demos that wrote, and how often.
    const writes = () =>
      page.evaluate(
        (playsOn) =>
          new Promise<Record<string, number>>((resolve) => {
            const by: Record<string, number> = {};
            const add = (list: MutationRecord[]) => {
              for (const m of list) {
                const node =
                  m.target instanceof Element
                    ? m.target
                    : m.target.parentElement;
                const demo =
                  node?.closest('[data-demo]')?.getAttribute('data-demo') ??
                  '(no demo)';
                if (!playsOn.includes(demo)) by[demo] = (by[demo] ?? 0) + 1;
              }
            };
            const seen = new MutationObserver(add);
            seen.observe(document.querySelector('#content')!, {
              subtree: true,
              childList: true,
              characterData: true,
              attributes: true,
            });
            let frames = 0;
            const tick = () => {
              if (++frames <= 10) return void requestAnimationFrame(tick);
              add(seen.takeRecords());
              seen.disconnect();
              resolve(by);
            };
            requestAnimationFrame(tick);
          }),
        [...PLAYS_ON]
      );
    await expect.poll(writes, { timeout: 20_000 }).toEqual({});
  });
}

test('leaving a page disconnects its demos’ resize observers', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const Native = window.ResizeObserver;
    const w = window as unknown as { liveObservers: number };
    w.liveObservers = 0;
    window.ResizeObserver = class extends Native {
      #live = false;
      override observe(target: Element, options?: ResizeObserverOptions) {
        if (!this.#live) w.liveObservers++;
        this.#live = true;
        super.observe(target, options);
      }
      override disconnect() {
        if (this.#live) w.liveObservers--;
        this.#live = false;
        super.disconnect();
      }
    };
  });
  const live = () =>
    page.evaluate(
      () => (window as unknown as { liveObservers: number }).liveObservers
    );
  for (const slug of [
    'tweens',
    'stagger',
    'tweens',
    'first-graphic',
    'tweens',
    'tempo-graphics',
    'tweens',
    'own-element',
    'tweens',
    'easing',
    'tweens',
  ]) {
    await page.goto(`/#/${slug}`);
    await expect(page.locator('[data-demo]:not([data-state])')).toHaveCount(0);
  }
  // Only the demos on the page now are observed.
  await page.waitForTimeout(200);
  expect(await live()).toBe(await page.locator('[data-demo]').count());
});

test("each page's imports line equals what its shown code imports", () => {
  const bad: string[] = [];
  for (const { slug, imports, part, group } of PAGES) {
    if (imports === null) {
      if (!DISPLAY_ONLY.includes(slug))
        bad.push(`${slug}: imports: null, but it is not a display-only page`);
      continue;
    }
    // Test files count on the pages about testing.
    const tests = slug === 'first-graphic' || group === 'Testing';
    const shown = shownImports(slug, tests && part === 'taktful');
    if (JSON.stringify([...imports].sort()) !== JSON.stringify(shown.imports))
      bad.push(
        `${slug}: imports ${JSON.stringify(imports)}, its code imports ${JSON.stringify(shown.imports)}`
      );
    for (const file of shown.unshown)
      bad.push(
        `${slug}: a data-code="none" demo re-exports ${file}, not shown`
      );
    for (const what of shown.missing) bad.push(`${slug}: ${what}`);
  }
  expect(bad).toEqual([]);
});

test('NEEDS: a row for every import, each agreeing with the package', () => {
  const bad: string[] = [];
  for (const { slug, imports } of PAGES)
    for (const s of imports ?? [])
      if (!NEEDS[s]) bad.push(`${slug} imports ${s}, which has no NEEDS row`);
  const packages = new Map(workspacePackages().map((p) => [p.name, p]));
  const specifiers = new Set(entries().map((e) => e.specifier));
  for (const [specifier, needs] of Object.entries(NEEDS)) {
    const pkg = packages.get(packageOf(specifier));
    if (!pkg) {
      if (JSON.stringify(needs) !== JSON.stringify([specifier]))
        bad.push(`${specifier}: not a workspace package, needs itself only`);
      continue;
    }
    if (!specifiers.has(specifier)) bad.push(`${specifier}: no such entry`);
    const expected = new Set([
      pkg.name,
      ...pkg.peers,
      ...(TEST_ENTRIES.includes(specifier) ? pkg.optionalPeers : []),
    ]);
    if (
      JSON.stringify([...expected].sort()) !== JSON.stringify([...needs].sort())
    )
      bad.push(
        `${specifier}: needs ${JSON.stringify(needs)}, the package gives ${JSON.stringify([...expected])}`
      );
  }
  // The test entries are @taktful/vite's entries that reach Playwright, and
  // the front package's entries that re-export one of them.
  for (const { specifier, file } of entries()) {
    let test: boolean;
    if (packageOf(specifier) === '@taktful/vite')
      test = reachedSpecifiers(file).has('@playwright/test');
    else if (packageOf(specifier) === 'taktful')
      test = [...reachedSpecifiers(file)].some(
        (s) => s !== specifier && TEST_ENTRIES.includes(s)
      );
    else continue;
    if (test !== TEST_ENTRIES.includes(specifier))
      bad.push(
        `${specifier}: ${test ? 'reaches' : 'does not reach'} @playwright/test`
      );
  }
  expect(bad).toEqual([]);
});

test('the Packages page lists every entry, its names and re-exports', () => {
  const html = pageSource('packages');
  const rows = [
    ...packageRows(html, 'front').map((r) => ({ ...r, section: 'front' })),
    ...packageRows(html, 'scoped').map((r) => ({ ...r, section: 'scoped' })),
    ...packageRows(html, 'internal').map((r) => ({
      ...r,
      section: 'internal',
    })),
  ];
  const bad: string[] = [];
  const all = entries();
  const known = new Set(all.map((e) => e.specifier));
  for (const r of rows)
    if (!known.has(r.entry)) bad.push(`${r.section}: ${r.entry} is no entry`);
  for (const { specifier, file, pkg } of all) {
    // Every package exports ./package.json, for tools; #internal says so.
    if (specifier.endsWith('/package.json')) continue;
    const mine = rows.filter((r) => r.entry === specifier);
    const front = pkg.name === 'taktful';
    if (!mine.length) bad.push(`${specifier} is not on the page`);
    for (const r of mine)
      if (front !== (r.section === 'front'))
        bad.push(`${specifier} is under #${r.section}`);
    if (front) {
      const re = [...reachedSpecifiers(file)].sort();
      const listed = mine.flatMap((r) => r.re).sort();
      if (JSON.stringify(re) !== JSON.stringify(listed))
        bad.push(`${specifier} re-exports ${re}, the page says ${listed}`);
    }
  }
  expect(html).toMatch(/<code>\.\/package\.json<\/code>/);
  // The names come from docs/checks/package-names, which pnpm check
  // type-checks: a removed name fails there, a listed name not in it here.
  const checked = new Map<string, Set<string>>();
  for (const pkg of workspacePackages()) {
    const src = repoFile(`docs/checks/package-names/${pkg.dir}.ts`);
    for (const [specifier, names] of importedNames(src)) {
      if (packageOf(specifier) !== pkg.name)
        bad.push(`package-names/${pkg.dir}.ts imports ${specifier}`);
      checked.set(specifier, names);
    }
  }
  const listed = new Map<string, Set<string>>();
  for (const r of rows)
    listed.set(r.entry, new Set([...(listed.get(r.entry) ?? []), ...r.names]));
  for (const specifier of new Set([...checked.keys(), ...listed.keys()])) {
    const a = [...(checked.get(specifier) ?? [])].sort();
    const b = [...(listed.get(specifier) ?? [])].sort();
    if (JSON.stringify(a) !== JSON.stringify(b))
      bad.push(`${specifier}: package-names has ${a}, the page lists ${b}`);
  }
  // Published, the same entries point at dist.
  for (const pkg of workspacePackages())
    if (
      JSON.stringify(Object.keys(pkg.publishExports ?? {})) !==
      JSON.stringify(Object.keys(pkg.exports))
    )
      bad.push(`${pkg.name}: publishConfig.exports has other keys`);
  expect(bad).toEqual([]);
});

test('every file a page names exists', () => {
  const bad: string[] = [];
  const exists = (path: string) => existsSync(new URL(path, repoRoot));
  for (const { slug } of PAGES) {
    const html = pageSource(slug);
    for (const { value } of hosts(html, 'demo'))
      if (!exists(`docs/demos/${value}.ts`)) bad.push(`${slug}: demo ${value}`);
    for (const { value } of hosts(html, 'source'))
      if (!exists(`docs/demos/${value}.ts`))
        bad.push(`${slug}: source ${value}`);
    for (const { value } of hosts(html, 'file'))
      if (!exists(value)) bad.push(`${slug}: file ${value}`);
    for (const { value } of hosts(html, 'image'))
      if (!exists(value)) bad.push(`${slug}: image ${value}`);
    // A region's markers are there once each, in order.
    for (const { value } of hosts(html, 'region')) {
      const [path, name] = value.split('#') as [string, string];
      if (!exists(path)) {
        bad.push(`${slug}: region ${value}, no file`);
        continue;
      }
      const lines = repoFile(path)
        .split('\n')
        .map((l) => l.trim());
      const at = (m: string) =>
        lines.flatMap((l, i) => (l === `// docs:${m} ${name}` ? [i] : []));
      const [start, end] = [at('start'), at('end')];
      if (start.length !== 1 || end.length !== 1 || start[0]! > end[0]!)
        bad.push(
          `${slug}: region ${value}, markers at ${start} and ${end}, not once each in order`
        );
    }
  }
  expect(bad).toEqual([]);
});

test('every snippet is shown by a page', () => {
  test.skip(!!only, 'only some pages');
  const dir = new URL('../snippets/', import.meta.url);
  const snippets = existsSync(dir)
    ? (readdirSync(dir, { recursive: true }) as string[])
        .filter((f) => statSync(new URL(f, dir)).isFile())
        .map((f) => `docs/snippets/${f}`)
    : [];
  const shown = new Set(
    PAGES.flatMap(({ slug }) => {
      const html = pageSource(slug);
      return [
        ...hosts(html, 'file').map((h) => h.value),
        ...hosts(html, 'region').map((h) => h.value.split('#')[0]!),
      ];
    })
  );
  expect(snippets.filter((f) => !shown.has(f))).toEqual([]);
});

test('the Examples page: its sets, every graphic, and links that exist', async () => {
  const html = pageSource('examples');
  const section = (id: string) =>
    html.match(new RegExp(`<section id="${id}">([\\s\\S]*?)</section>`))![1]!;
  const rows = (body: string) =>
    [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
      .map((m) =>
        [...m[1]!.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((c) =>
          c[1]!.replace(/<[^>]*>/g, '').trim()
        )
      )
      .filter((cells) => cells.length);
  const examples = new URL('examples/', repoRoot);
  const sets = readdirSync(examples).filter((d) =>
    existsSync(new URL(`${d}/package.json`, examples))
  );
  expect(
    rows(section('sets'))
      .map((r) => r[0])
      .sort()
  ).toEqual(sets.sort());

  const manifests: Record<string, { steps: number; nrt: boolean }> = {};
  for (const set of sets) {
    const src = new URL(`${set}/src/`, examples);
    if (!existsSync(src)) continue;
    for (const id of readdirSync(src)) {
      const file = new URL(`${id}/manifest.ts`, src);
      if (!existsSync(file)) continue;
      const d = (await import(file.href)).default;
      manifests[`${set}/${id}`] = {
        steps: d.stepCount,
        nrt: d.supportsNonRealTime === true,
      };
    }
  }
  const table = Object.fromEntries(
    rows(section('features')).map((r) => [
      r[0]!,
      { steps: Number(r[2]), nrt: r[3] === 'yes' },
    ])
  );
  expect(Object.keys(table).sort()).toEqual(Object.keys(manifests).sort());
  expect(table).toEqual(manifests);
});

test('every GitHub link into the repository names a path that exists', () => {
  const bad: string[] = [];
  for (const { slug } of PAGES) {
    const html = pageSource(slug);
    for (const m of html.matchAll(
      /https:\/\/github\.com\/taktful\/taktful\/(tree|blob)\/main\/([^"#?]+)/g
    )) {
      const url = new URL(m[2]!, repoRoot);
      const ok =
        existsSync(url) &&
        (m[1] === 'tree'
          ? statSync(url).isDirectory()
          : statSync(url).isFile());
      if (!ok) bad.push(`${slug}: ${m[0]}`);
    }
  }
  expect(bad).toEqual([]);
});

test('Setup and hooks: every hook is in the rows of the calls that run it, and only there', () => {
  const html = pageSource('hooks');
  const body = html.match(/<section id="calls">([\s\S]*?)<\/section>/)![1]!;
  const rows = new Map(
    [...body.matchAll(/<tr data-call="([^"]+)">([\s\S]*?)<\/tr>/g)].map((m) => [
      m[1]!,
      new Set(
        [
          ...(
            m[2]!.match(/<td class="hooks">([\s\S]*?)<\/td>/)?.[1] ?? ''
          ).matchAll(/<code>([^<]+)<\/code>/g),
        ].map((c) => c[1]!)
      ),
    ])
  );
  const bad: string[] = [];
  for (const [hook, calls] of Object.entries(hookCalls))
    for (const call of calls)
      if (!rows.get(call)?.has(hook))
        bad.push(`${hook} is not in the ${call} row`);
  const calls = new Map<string, readonly string[]>(Object.entries(hookCalls));
  for (const [call, listed] of rows)
    for (const hook of listed) {
      if (!calls.has(hook)) bad.push(`${call} lists ${hook}, which is no hook`);
      else if (!calls.get(hook)!.includes(call))
        bad.push(
          `${call} lists ${hook}, which hook-calls.ts doesn't run there`
        );
    }
  expect(bad).toEqual([]);
});
