import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  answerForm,
  answerKey,
  mount,
  ografLiveEqualsExport,
  type MountedGraphic,
} from '@taktful/vite/testing';
import { chromium, expect, test, type Page } from '@playwright/test';

const outDir = 'e2e/fixture/dist';

/** Chrome for Testing 115 (vMix's Chromium), where it is installed. */
const CHROME_115 =
  process.env.CHROME_115 ??
  join(
    homedir(),
    '.cache/cft/chrome/linux-115.0.5790.170/chrome-linux64/chrome'
  );

// taktful/testing's mount handle, on the ticket (a tempo graphic, linear
// 500 ms take, 400 ms takeout).

test('a manual clock paints on the frame interval mount() is given (issue 1, item 12)', async ({
  page,
}) => {
  const g = await mount(page, 'ticket', {
    outDir,
    clock: 'manual',
    frameMs: 1000 / 60,
  });
  await g.begin('playAction');
  const frames = await g.advance(50);
  expect(frames.map(([time]) => time)).toEqual([16.666667, 33.333333, 50]);
  // A time off the grid paints nothing there.
  expect((await g.advance(60)).map(([time]) => time)).toEqual([]);
  expect((await g.advance(70)).map(([time]) => time)).toEqual([66.666667]);
  // The take, linear over 500 ms, drawn at the frame's own time:
  // 66.666667 / 500 is 0.133333, written with 4 decimals.
  const opacity = await g.eval('.box', (el) => el.style.opacity);
  expect(opacity).toBe('0.1333');
});

test('frameMs is refused without a manual clock (issue 1, item 12)', async ({
  page,
}) => {
  await expect(mount(page, 'ticket', { outDir, frameMs: 10 })).rejects.toThrow(
    "mount: frameMs is for clock: 'manual'"
  );
});

test('host() and eval() pass an argument to their function (issue 1, item 36)', async ({
  page,
}) => {
  const g = await mount(page, 'ticket', { outDir, data: { text: 'Hi' } });
  const x = { text: 'Hi', when: new Date(0) };
  expect(
    await g.eval(
      '.box',
      (el, a) => el.textContent === a.text && a.when.getTime(),
      x
    )
  ).toBe(0);
  expect(
    await g.host((el, tag) => el.tagName.startsWith(tag), 'GRAPHIC-')
  ).toBe(true);
  // The one-argument forms, and a closure that does not reach the page.
  expect(await g.eval('.box', (el) => el.textContent)).toBe('Hi');
  await expect(g.host(() => x.text)).rejects.toThrow(/x is not defined/);
});

test("the handle's index lets a test seek and read in one page.evaluate (issue 1, item 44)", async ({
  page,
}) => {
  const first = await mount(page, 'ticket', { outDir });
  const g = await mount(page, 'ticket', {
    outDir,
    renderType: 'non-realtime',
    append: true,
  });
  expect([first.index, g.index]).toEqual([0, 1]);
  await g.schedule([
    { timestamp: 0, action: { type: 'playAction', params: {} } },
  ]);
  type Graphics = {
    __graphics: (HTMLElement & {
      goToTime(params: object): Promise<unknown>;
    })[];
  };
  const opacities = await page.evaluate(
    async ({ index, times }) => {
      const graphic = (window as unknown as Graphics).__graphics[index]!;
      const box = graphic.shadowRoot!.querySelector<HTMLElement>('.box')!;
      const read: number[] = [];
      for (const timestamp of times) {
        await graphic.goToTime({ timestamp });
        read.push(Number(getComputedStyle(box).opacity));
      }
      return read;
    },
    { index: g.index, times: [0, 125, 250, 500] }
  );
  // The take, linear over 500 ms.
  expect(opacities.map((o) => Number(o.toFixed(2)))).toEqual([0, 0.25, 0.5, 1]);
});

test.describe('the stage watch in non-real-time mounts (issue 1, item 52)', () => {
  const schedule = [
    { timestamp: 0, action: { type: 'playAction', params: {} } },
  ];

  test('a take that writes the stage fails the seek', async ({ page }) => {
    const g = await mount(page, 'scrawl', {
      outDir,
      renderType: 'non-realtime',
    });
    await g.schedule(schedule);
    const result = await g.goToTime(250);
    expect(result).not.toMatchObject({ statusCode: 200 });
    expect(JSON.stringify(result)).toContain(
      'take() of \\"scrawl\\" changed the stage'
    );
  });

  test('a failed seek the test never reads is printed as the page closes, after a screenshot of the frame before (issue 1, item 73)', async ({
    context,
  }) => {
    const page = await context.newPage();
    const g = await mount(page, 'scrawl', {
      outDir,
      renderType: 'non-realtime',
    });
    await g.schedule(schedule);
    await g.goToTime(250);
    await page.screenshot();
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args.join(' '));
    try {
      await page.close();
    } finally {
      console.warn = warn;
    }
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain(
      'taktful/testing: "scrawl": goToTime(250) answered {"statusCode":'
    );
    expect(warned[0]).toContain('take() of \\"scrawl\\" changed the stage');
    expect(warned[0]).toContain('and the test never read the answer');
  });

  test('stageWatch: false turns it off', async ({ page }) => {
    const g = await mount(page, 'scrawl', {
      outDir,
      renderType: 'non-realtime',
      tempo: { stageWatch: false },
    });
    await g.schedule(schedule);
    expect(await g.goToTime(250)).toMatchObject({ statusCode: 200 });
    expect(
      Number(await g.eval('.box', (el) => getComputedStyle(el).opacity))
    ).toBeCloseTo(0.5, 2);
  });

  // Issue 1, item 150: a seek where a loop an update kept animates
  // elements none of which is in the page fails, with the stage watch on
  // or off.
  for (const stageWatch of [true, false]) {
    test(`a kept loop over a span the render replaced fails the seek, stageWatch: ${stageWatch}`, async ({
      page,
    }) => {
      const g = await mount(page, 'pulse', {
        outDir,
        renderType: 'non-realtime',
        tempo: { stageWatch },
      });
      await g.schedule([
        { timestamp: 10, action: { type: 'playAction', params: {} } },
        {
          timestamp: 610,
          action: { type: 'updateAction', params: { data: { text: 'B' } } },
        },
      ]);
      expect(await g.goToTime(300)).toMatchObject({ statusCode: 200 });
      const answer = (await g.goToTime(700)) as {
        statusCode: number;
        statusMessage?: string;
      };
      expect(answer.statusCode).toBe(500);
      expect(answer.statusMessage).toContain(
        'at 700 ms the whileOnAir() loop of "pulse" is animating span, and none of the elements it animates is in the page'
      );
    });
  }

  test('a graphic that keeps the contract draws as before', async ({
    page,
  }) => {
    const g = await mount(page, 'ticket', {
      outDir,
      renderType: 'non-realtime',
    });
    await g.schedule(schedule);
    expect(await g.goToTime(250)).toMatchObject({ statusCode: 200 });
  });

  // A test that writes the stage between seeks, and puts it back, as a
  // motion test sets a value before a screenshot: not checked by default.
  const takeAndOut = [
    ...schedule,
    { timestamp: 600, action: { type: 'stopAction', params: {} } },
  ];
  const write = (g: Awaited<ReturnType<typeof mount>>) =>
    g.eval('.box', (el) => {
      const box = el as HTMLElement;
      box.style.setProperty('outline', '1px solid red');
      box.style.removeProperty('outline');
    });
  const opacity = (g: Awaited<ReturnType<typeof mount>>) =>
    g.eval('.box', (el) => Number(getComputedStyle(el).opacity));

  test('a write by the test between seeks is not checked: the next seek draws (issue 1)', async ({
    page,
  }) => {
    const g = await mount(page, 'ticket', {
      outDir,
      renderType: 'non-realtime',
    });
    await g.schedule(takeAndOut);
    expect(await g.goToTime(250)).toMatchObject({ statusCode: 200 });
    await write(g);
    // Past the takeout's end, the box gone.
    expect(await g.goToTime(1100)).toMatchObject({ statusCode: 200 });
    expect(await opacity(g)).toBe(0);
  });

  test("checkpoints: 'watch' checks the stage between seeks too", async ({
    page,
  }) => {
    const g = await mount(page, 'ticket', {
      outDir,
      renderType: 'non-realtime',
      tempo: { checkpoints: 'watch' },
    });
    await g.schedule(takeAndOut);
    expect(await g.goToTime(250)).toMatchObject({ statusCode: 200 });
    await write(g);
    const result = await g.goToTime(1100);
    expect(result).not.toMatchObject({ statusCode: 200 });
    expect(JSON.stringify(result)).toContain(
      'changed between calls into the graphic'
    );
    // Nothing drawn: the box as at 250 ms.
    expect(await opacity(g)).toBeCloseTo(0.5, 2);
  });

  test('a real-time mount does not watch', async ({ page }) => {
    const g = await mount(page, 'scrawl', { outDir });
    expect(await g.play({ skipAnimation: true })).toMatchObject({
      statusCode: 200,
    });
  });
});

test.describe('the media guard in non-real-time mounts (issue 1, item 11)', () => {
  // The flick fixture: its take plays its video in real time only, or in
  // non-real time too with misbehave.
  const schedule = [
    { timestamp: 0, action: { type: 'playAction', params: {} } },
  ];
  const paused = (g: Awaited<ReturnType<typeof mount>>) =>
    g.eval('video', (el) => (el as HTMLVideoElement).paused);

  test('a take that plays a video fails the seek, naming the video', async ({
    page,
  }) => {
    const g = await mount(page, 'flick', {
      outDir,
      renderType: 'non-realtime',
      data: { misbehave: true },
    });
    await g.schedule(schedule);
    const result = await g.goToTime(250);
    expect(result).toMatchObject({ statusCode: 500 });
    expect((result as { statusMessage: string }).statusMessage).toMatch(
      /^taktful\/testing: "flick": <video> \(clip.*\.webm\) is playing after the seek to 250 ms\. /
    );
    expect(await paused(g)).toBe(false);
  });

  test('a seek called on the element in page.evaluate() is guarded too', async ({
    page,
  }) => {
    const g = await mount(page, 'flick', {
      outDir,
      renderType: 'non-realtime',
      data: { misbehave: true },
    });
    await g.schedule(schedule);
    const result = await page.evaluate(
      (index) =>
        (
          window as unknown as {
            __graphics: { goToTime(p: object): Promise<unknown> }[];
          }
        ).__graphics[index]!.goToTime({ timestamp: 250 }),
      g.index
    );
    expect(result).toMatchObject({ statusCode: 500 });
  });

  test('a manual-clock mount: advance() throws while a video plays, pointing to createMedia()', async ({
    page,
  }) => {
    const g = await mount(page, 'flick', { outDir, clock: 'manual' });
    await g.begin('playAction');
    await expect(g.advance(100)).rejects.toThrow(
      /taktful\/testing: "flick": <video> \(clip.*\.webm\) is playing after advance\(\) to 100 ms\. .*createMedia\(\)/
    );
    const off = await mount(page, 'flick', {
      outDir,
      clock: 'manual',
      mediaGuard: false,
    });
    await off.begin('playAction');
    await off.advance(100);
  });

  test('mediaGuard: false turns it off', async ({ page }) => {
    const g = await mount(page, 'flick', {
      outDir,
      renderType: 'non-realtime',
      data: { misbehave: true },
      mediaGuard: false,
    });
    await g.schedule(schedule);
    expect(await g.goToTime(250)).toMatchObject({ statusCode: 200 });
    expect(await paused(g)).toBe(false);
  });

  test('a video held paused in non-real time passes, and plays in real time', async ({
    page,
  }) => {
    const g = await mount(page, 'flick', {
      outDir,
      renderType: 'non-realtime',
    });
    await g.schedule(schedule);
    expect(await g.goToTime(250)).toMatchObject({ statusCode: 200 });
    expect(await paused(g)).toBe(true);
    const live = await mount(page, 'flick', { outDir });
    expect(await live.play()).toMatchObject({ statusCode: 200 });
    expect(await paused(live)).toBe(false);
  });
});

test.describe('a media target in an export (issue 148, item 370)', () => {
  test('one on the stage at the load: the load is refused', async ({
    page,
  }) => {
    const g = await mount(page, 'flick', {
      outDir,
      renderType: 'non-realtime',
      data: { target: 'prepare' },
    });
    expect(g.loadResult).toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringMatching(
        /^tempo: "flick" has a media target on <video>, and an export plays no video or audio: set supportsNonRealTime: false/
      ),
    });
  });

  test('one the take animates: seeks fail from the take on', async ({
    page,
  }) => {
    const g = await mount(page, 'flick', {
      outDir,
      renderType: 'non-realtime',
      data: { target: 'take' },
    });
    expect(g.loadResult).toMatchObject({ statusCode: 200 });
    await g.schedule([
      { timestamp: 200, action: { type: 'playAction', params: {} } },
    ]);
    const refused = {
      statusCode: 500,
      statusMessage: expect.stringMatching(
        /^tempo: at 200 ms "flick" animates a media target on <video>, and an export plays no video or audio/
      ),
    };
    expect(await g.goToTime(400)).toMatchObject(refused);
    expect(await g.goToTime(100)).toMatchObject({ statusCode: 200 });
    expect(await g.goToTime(200)).toMatchObject(refused);
  });

  /** Whether the video in the graphic's iframe is another window's. */
  const foreign = (g: MountedGraphic) =>
    g.eval('iframe', (el) => {
      const video = (el as HTMLIFrameElement).contentDocument!.querySelector(
        'video'
      )!;
      return video.localName === 'video' && !(video instanceof Element);
    });

  test("one on an iframe's video, which rest() animates: the load is refused", async ({
    page,
  }) => {
    const g = await mount(page, 'flick', {
      outDir,
      renderType: 'non-realtime',
      data: { target: 'frame-rest' },
    });
    expect(g.loadResult).toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringMatching(
        /^tempo: rest\(\) of "flick" animates a media target on <video>, and an export plays no video or audio/
      ),
    });
  });

  test("one on an iframe's video, which the take animates: seeks fail from the take on", async ({
    page,
  }) => {
    const g = await mount(page, 'flick', {
      outDir,
      renderType: 'non-realtime',
      data: { target: 'frame-take' },
    });
    expect(g.loadResult).toMatchObject({ statusCode: 200 });
    expect(await foreign(g)).toBe(true);
    await g.schedule([
      { timestamp: 200, action: { type: 'playAction', params: {} } },
    ]);
    const refused = {
      statusCode: 500,
      statusMessage: expect.stringMatching(
        /^tempo: at 200 ms "flick" animates a media target on <video>, and an export plays no video or audio/
      ),
    };
    expect(await g.goToTime(400)).toMatchObject(refused);
    expect(await g.goToTime(100)).toMatchObject({ statusCode: 200 });
    expect(await g.goToTime(200)).toMatchObject(refused);
  });

  test('on a manual clock the clip is sought to each frame', async ({
    page,
  }) => {
    const g = await mount(page, 'flick', {
      outDir,
      clock: 'manual',
      data: { target: 'take' },
    });
    await g.begin('playAction');
    await g.advance(400);
    await g.frame();
    expect(
      await g.eval('video', (el) => {
        const { currentTime, paused } = el as HTMLVideoElement;
        return { currentTime, paused };
      })
    ).toEqual({ currentTime: expect.closeTo(0.42, 3), paused: true });
  });
});

test.describe('trialStyles() in a hook (issue 1, item 74)', () => {
  // The squeeze measures its text under trial letter spacings: two passes
  // in its take, one in an update's in(), each from the spacing the last
  // one left. A new text updates in place, a new width retakes.
  ografLiveEqualsExport(test, expect, 'squeeze', {
    outDir,
    actions: [
      [1010, 'playAction'],
      [1610, 'updateAction', { data: { text: 'Short' } }],
      [2510, 'updateAction', { data: { text: 'A text that is wider still' } }],
      [3410, 'updateAction', { data: { width: 400 } }],
      [4210, 'stopAction'],
      [4610, 'updateAction', { data: { text: 'Off air, then taken again' } }],
      [4810, 'playAction'],
    ],
    until: 5600,
  });
  // Issue 1, item 56: a field the schema refuses. Live answers the update
  // 200 with the kept field in its status message, and export reports it
  // in setActionsSchedule()'s v_problems, which the comparison takes.
  ografLiveEqualsExport(test, expect, 'squeeze', {
    title: 'an update with a refused field',
    outDir,
    actions: [
      [1010, 'playAction'],
      [1610, 'updateAction', { data: { text: 'Short', width: 'x' } }],
      [2510, 'stopAction'],
    ],
    until: 3200,
  });

  test('a transition on the trial property: the take reads the trial spacing, the same as without one', async ({
    page,
  }) => {
    const spacings: number[] = [];
    for (const eased of [true, false]) {
      const g = await mount(page, 'squeeze', {
        outDir,
        renderType: 'non-realtime',
        data: { eased },
      });
      await g.schedule([
        { timestamp: 0, action: { type: 'playAction', params: {} } },
      ]);
      expect(await g.goToTime(200)).toMatchObject({ statusCode: 200 });
      spacings.push(
        await g.eval('.label', (el) =>
          parseFloat((el as HTMLElement).style.letterSpacing)
        )
      );
    }
    expect(spacings[0]).toBeLessThan(0);
    expect(spacings[0]).toBe(spacings[1]);
  });

  test('without a transition the same mount draws, squeezed', async ({
    page,
  }) => {
    const g = await mount(page, 'squeeze', {
      outDir,
      renderType: 'non-realtime',
    });
    await g.schedule([
      { timestamp: 0, action: { type: 'playAction', params: {} } },
    ]);
    expect(await g.goToTime(200)).toMatchObject({ statusCode: 200 });
    const spacing = await g.eval('.label', (el) =>
      parseFloat((el as HTMLElement).style.letterSpacing)
    );
    expect(spacing).toBeLessThan(0);
    const width = await g.eval(
      '.label',
      (el) => el.getBoundingClientRect().width
    );
    expect(width).toBeLessThanOrEqual(320);
  });

  /**
   * In the page, after a mount of the squeeze: `css` in a style element,
   * `markup` in a div in the body, each flushed, then `trial` run with the
   * helper (it may return a promise). Returns its result, or its error's
   * message as `{ error }`.
   */
  const tryTrial = async (
    page: Page,
    css: string,
    markup: string,
    trial: string
  ): Promise<unknown> => {
    await mount(page, 'squeeze', { outDir });
    return page.evaluate(
      async ({ css, markup, trial }) => {
        const style = document.createElement('style');
        style.textContent = css;
        document.head.append(style);
        const root = document.createElement('div');
        root.innerHTML = markup;
        document.body.append(root);
        for (const el of root.querySelectorAll('*')) {
          el.getBoundingClientRect();
          el.getAnimations();
        }
        const trialStyles = (window as unknown as { __trialStyles: unknown })
          .__trialStyles;
        const frame = () =>
          new Promise((done) => requestAnimationFrame(() => done(undefined)));
        try {
          const AsyncFunction = Object.getPrototypeOf(async () => undefined)
            .constructor as FunctionConstructor;
          // eslint-disable-next-line @typescript-eslint/no-implied-eval
          return (await new AsyncFunction(
            'trialStyles',
            'root',
            'frame',
            trial
          )(trialStyles, root, frame)) as unknown;
        } catch (error) {
          return { error: (error as Error).message };
        }
      },
      { css, markup, trial }
    );
  };

  /** A trial of `styles` on `.w` that reads `.w`'s or `.m`'s width. */
  const widthUnder = (styles: string, measured = '.w') =>
    `const el = root.querySelector('.w');
    const m = root.querySelector('${measured}');
    return trialStyles(el, ${styles}, () => m.getBoundingClientRect().width);`;

  const W = '.w { width: 20px; height: 4px; transition: width 1s linear; }';

  for (const [name, css, markup, trial, expected] of [
    [
      'width under transition: width',
      W,
      '<div class="w"></div>',
      widthUnder("{ width: '40px' }"),
      40,
    ],
    [
      'inline-size under transition: width',
      W,
      '<div class="w"></div>',
      widthUnder("{ inlineSize: '40px' }"),
      40,
    ],
    [
      'a width through var()',
      '.w { --w: 20px; width: var(--w); height: 4px; transition: width 1s linear; }',
      '<div class="w"></div>',
      widthUnder("{ '--w': '40px' }"),
      40,
    ],
    [
      '::before with a transition on its inherited font-size',
      `.w { display: inline-block; font-size: 10px; }
      .w::before { content: ''; display: block; width: 1em; height: 1em; transition: font-size 1s linear; }`,
      '<div class="w"></div>',
      widthUnder("{ 'font-size': '20px' }"),
      20,
    ],
    [
      'all: initial over a child’s font-size transition',
      `.w { font-size: 10px; }
      .w b { display: block; width: 1em; height: 1em; transition: font-size 1s linear; }`,
      '<div class="w"><b class="m"></b></div>',
      widthUnder("{ all: 'initial', display: 'block' }", '.m'),
      16,
    ],
    [
      'a container query',
      `.w { container-type: inline-size; width: 100px; }
      .w b { display: block; width: 10px; height: 4px; transition: width 1s linear; }
      @container (min-width: 200px) { .w b { width: 50px; } }`,
      '<div class="w"><b class="m"></b></div>',
      widthUnder("{ width: '300px' }", '.m'),
      50,
    ],
    [
      'an inherited letter-spacing under a transition on a child',
      `.w { display: inline-block; font: 20px/1 monospace; }
      .w span { transition: letter-spacing 1s linear; }`,
      '<p class="w"><span>abcd</span></p>',
      `const el = root.querySelector('.w');
      const plain = el.getBoundingClientRect().width;
      return trialStyles(el, { letterSpacing: '5px' }, () => el.getBoundingClientRect().width - plain);`,
      20,
    ],
    [
      'null removes a property for the trial',
      '.w { height: 4px; transition: width 1s linear; }',
      '<div class="w" style="width: 20px; color: red"></div>',
      `const el = root.querySelector('.w');
      const read = trialStyles(el, { width: null }, () => [el.getBoundingClientRect().width > 20, el.style.color]);
      return [...read, el.getAttribute('style')];`,
      [true, 'red', 'width: 20px; color: red'],
    ],
    [
      'an unused !important duration in a list (Sol, round 3)',
      '',
      '<div class="w" style="width: 20px; height: 4px; transition-property: width; transition-duration: 0s, 1s !important"></div>',
      widthUnder("{ width: '40px' }"),
      40,
    ],
  ] as const) {
    test(`reads the trial value: ${name}`, async ({ page }) => {
      expect(await tryTrial(page, css, markup, trial)).toEqual(expected);
    });
  }

  // A trial at normal priority ranks below these, and read the value under
  // it with no error (Opus, round 4).
  for (const [name, css, markup, trial, expected] of [
    [
      'a Web Animation filled forwards on the property (a waapi hook)',
      '.w { display: inline-block; font: 20px/1 monospace; }',
      '<p class="w">abcd</p>',
      `const el = root.querySelector('.w');
      const plain = el.getBoundingClientRect().width;
      el.animate([{ letterSpacing: '0px' }], { fill: 'forwards' });
      return trialStyles(el, { letterSpacing: '5px' }, () => el.getBoundingClientRect().width - plain);`,
      20,
    ],
    [
      'a CSS animation filled forwards on the property',
      `@keyframes to100 { to { width: 100px; } }
      .w { width: 20px; height: 4px; animation: to100 0s forwards; }`,
      '<div class="w"></div>',
      widthUnder("{ width: '300px' }"),
      300,
    ],
    [
      'an author !important rule on the property',
      '.w { width: 20px !important; height: 4px; }',
      '<div class="w"></div>',
      widthUnder("{ width: '300px' }"),
      300,
    ],
    [
      'an !important rule from :host on an element inside the host’s shadow root, not the host',
      '',
      '<div class="w"></div>',
      `const el = root.querySelector('.w');
      el.attachShadow({ mode: 'open' }).innerHTML =
        '<style>:host { display: block; height: 4px; } :host .in { width: 100px !important; }</style><i class="in"></i>';
      el.getBoundingClientRect();
      return trialStyles(el, { width: '300px' }, () => el.getBoundingClientRect().width);`,
      300,
    ],
  ] as const) {
    test(`reads the trial value over ${name}`, async ({ page }) => {
      expect(await tryTrial(page, css, markup, trial)).toEqual(expected);
    });
  }

  for (const [name, setup, styles, expected] of [
    [
      ':host',
      `const host = document.createElement('div');
      host.className = 'w';
      root.append(host);
      host.attachShadow({ mode: 'open' }).innerHTML =
        '<style>:host(.w) { display: block; width: 100px !important; height: 4px; }</style>';`,
      "{ width: '300px' }",
      'trialStyles(): an !important rule from a shadow root outranks the trial on div.w (width in ":host(.w)", in the shadow root of div.w), so the read would not see the trial. Drop the !important from it',
    ],
    [
      ':host, through a shorthand the trial sets',
      `const host = document.createElement('div');
      host.className = 'w';
      root.append(host);
      host.attachShadow({ mode: 'open' }).innerHTML =
        '<style>@media screen { :host { font-size: 10px !important; } }</style>';`,
      "{ font: '30px serif' }",
      'trialStyles(): an !important rule from a shadow root outranks the trial on div.w (font-size in ":host"',
    ],
    [
      '::slotted',
      `const h = document.createElement('div');
      h.className = 'h';
      h.innerHTML = '<span class="w">abcd</span>';
      root.append(h);
      h.attachShadow({ mode: 'open' }).innerHTML =
        '<style>::slotted(.w) { display: block; height: 4px; width: 100px !important; }</style><slot></slot>';`,
      "{ width: '300px' }",
      'trialStyles(): an !important rule from a shadow root outranks the trial on span.w (width in "::slotted(.w)", in the shadow root of div.h)',
    ],
    [
      ':host with a logical twin of the written property (round 5)',
      `const host = document.createElement('div');
      host.className = 'w';
      root.append(host);
      host.attachShadow({ mode: 'open' }).innerHTML =
        '<style>:host { display: block; inline-size: 100px !important; height: 4px; }</style>';`,
      "{ width: '300px' }",
      'inline-size in ":host"',
    ],
    [
      ':host with the physical twin of a written logical property (round 5)',
      `const host = document.createElement('div');
      host.className = 'w';
      root.append(host);
      host.attachShadow({ mode: 'open' }).innerHTML =
        '<style>:host { display: block; width: 100px !important; height: 4px; }</style>';`,
      "{ inlineSize: '300px' }",
      'width in ":host"',
    ],
    [
      '::slotted with a logical twin (round 5)',
      `const h = document.createElement('div');
      h.className = 'h';
      h.innerHTML = '<span class="w">abcd</span>';
      root.append(h);
      h.attachShadow({ mode: 'open' }).innerHTML =
        '<style>::slotted(.w) { display: block; height: 4px; inline-size: 100px !important; }</style><slot></slot>';`,
      "{ width: '300px' }",
      'inline-size in "::slotted(.w)"',
    ],
    [
      ':host with all: initial !important (round 5)',
      `const host = document.createElement('div');
      host.className = 'w';
      root.append(host);
      host.attachShadow({ mode: 'open' }).innerHTML =
        '<style>:host { all: initial !important; display: block !important; }</style>';`,
      "{ width: '300px' }",
      'outranks the trial on div.w',
    ],
    [
      'a trial of all under a :host !important width (round 5)',
      `const host = document.createElement('div');
      host.className = 'w';
      root.append(host);
      host.attachShadow({ mode: 'open' }).innerHTML =
        '<style>:host { display: block; width: 100px !important; height: 4px; }</style>';`,
      "{ all: 'initial' }",
      'outranks the trial on div.w',
    ],
  ] as const) {
    test(`an !important rule from ${name} would outrank the trial: throws before anything is written`, async ({
      page,
    }) => {
      expect(
        await tryTrial(
          page,
          '',
          '',
          `${setup}
          const el = root.querySelector('.w');
          el.getBoundingClientRect();
          const observer = new MutationObserver(() => undefined);
          observer.observe(document, { subtree: true, attributes: true });
          let error;
          let ran = false;
          try {
            trialStyles(el, ${styles}, () => (ran = true));
          } catch (e) {
            error = e.message;
          }
          const records = observer.takeRecords().length;
          observer.disconnect();
          return { error, ran, records };`
        )
      ).toEqual({
        error: expect.stringContaining(expected),
        ran: false,
        records: 0,
      });
    });
  }

  test('a value the browser drops throws before anything is written, though the property is inline already (Sol, round 4)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        '.w { height: 4px; }',
        '<div class="w" style="letter-spacing: 2px; width: 20px"></div>',
        `const el = root.querySelector('.w');
        const observer = new MutationObserver(() => undefined);
        observer.observe(document, { subtree: true, attributes: true });
        const message = (f) => { try { f(); } catch (e) { return e.message; } };
        let ran = 0;
        const errors = [
          message(() => trialStyles(el, { letterSpacing: '-1.5' }, () => ran++)),
          message(() => trialStyles(el, { width: '40px !important' }, () => ran++)),
        ];
        const records = observer.takeRecords().length;
        observer.disconnect();
        return { errors, ran, records, style: el.getAttribute('style') };`
      )
    ).toEqual({
      errors: [
        "trialStyles(): div.w doesn't take letter-spacing: -1.5 (the browser dropped it), so the read would not see it. Give a value the property takes, without !important",
        "trialStyles(): div.w doesn't take width: 40px !important (the browser dropped it), so the read would not see it. Give a value the property takes, without !important",
      ],
      ran: 0,
      records: 0,
      style: 'letter-spacing: 2px; width: 20px',
    });
  });

  test('a then getter on what read returns that writes and puts back throws (Sol, round 4)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        W,
        '<div class="w"></div><div class="side"></div>',
        `const el = root.querySelector('.w');
        const side = root.querySelector('.side');
        return trialStyles(el, { width: '40px' }, () => ({
          get then() {
            side.style.width = '1px';
            side.removeAttribute('style');
            return undefined;
          },
        }));`
      )
    ).toEqual({
      error:
        'trialStyles(): read changed the page (style on div.side); trialStyles() writes the trial, and read only reads',
    });
  });

  test('read throwing while the put-back starts a transition: both errors reach the caller (Opus, round 4)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `@layer a {
          .m { width: 20px; height: 4px; transition: width 1s linear !important; }
          .w[style] + .m { width: 40px; transition: none !important; }
        }`,
        '<div class="w"></div><div class="m"></div>',
        `const el = root.querySelector('.w');
        const boom = new Error('boom');
        try {
          trialStyles(el, { color: 'red' }, () => { throw boom; });
        } catch (e) {
          return {
            name: e.name,
            message: e.message,
            first: e.errors?.[0] === boom,
            second: e.errors?.[1]?.message,
          };
        }`
      )
    ).toEqual({
      name: 'AggregateError',
      message: expect.stringMatching(
        /^trialStyles\(\): boom; and putting the styles back started a CSS transition on width of div\.m/
      ),
      first: true,
      second: expect.stringMatching(
        /^trialStyles\(\): putting the styles back started a CSS transition on width of div\.m/
      ),
    });
  });

  test('several elements in one call, one flush: each reads its trial', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `${W} .v { width: 20px; height: 4px; }`,
        '<div class="w"></div><div class="v"></div>',
        `const el = root.querySelector('.w');
        const v = root.querySelector('.v');
        return trialStyles([[el, { width: '40px' }], [v, { width: '60px' }]], () =>
          [el, v].map((e) => e.getBoundingClientRect().width));`
      )
    ).toEqual([40, 60]);
  });

  test('a transition on the property the trial changes is cancelled, and the read sees the trial value', async ({
    page,
  }) => {
    const result = (await tryTrial(
      page,
      `${W} .w.wide { width: 100px; }`,
      '<div class="w"></div>',
      `const el = root.querySelector('.w');
      const events = [];
      el.addEventListener('transitionend', () => events.push('end'));
      el.classList.add('wide');
      el.getBoundingClientRect();
      const before = el.getAnimations().length;
      const read = trialStyles(el, { width: '40px' }, () => el.getBoundingClientRect().width);
      await frame();
      await frame();
      return { before, read, after: el.getBoundingClientRect().width, running: el.getAnimations().length, events };`
    )) as Record<string, unknown>;
    expect(result).toEqual({
      before: 1,
      read: 40,
      after: 100,
      running: 0,
      events: [],
    });
  });

  test('a transition running inside a named element whose end value is the trial value throws (Sol, round 3)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        '.w { width: 20px; height: 4px; transition: width 10s linear; }',
        '<div class="w"></div>',
        `const el = root.querySelector('.w');
        el.style.width = '100px';
        el.getBoundingClientRect();
        await frame();
        await frame();
        return trialStyles(el, { width: '100px' }, () => el.getBoundingClientRect().width);`
      )
    ).toEqual({
      error: expect.stringContaining(
        'trialStyles(): a CSS transition on width of div.w is running inside the elements named, and the trial styles did not cancel it'
      ),
    });
  });

  test('a transition running on a child that the trial reaches without naming its property (em) throws', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `.w { font-size: 10px; }
        .w b { display: block; height: 4px; width: 10em; transition: width 10s linear; }`,
        '<div class="w"><b></b></div>',
        `const el = root.querySelector('.w');
        el.style.fontSize = '20px';
        el.getBoundingClientRect();
        await frame();
        await frame();
        return trialStyles(el, { fontSize: '20px' }, () => el.querySelector('b').getBoundingClientRect().width);`
      )
    ).toEqual({
      error: expect.stringContaining(
        'a CSS transition on width of b is running inside the elements named'
      ),
    });
  });

  test('read only reads: a temporary inline !important transition written and taken off in read throws (Sol, round 3)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        '.w { width: 20px; height: 4px; }',
        '<div class="w"></div>',
        `const el = root.querySelector('.w');
        return trialStyles(el, { width: '40px' }, () => {
          el.style.setProperty('transition', 'width 1s linear', 'important');
          el.getBoundingClientRect();
          el.style.width = '100px';
          const w = el.getBoundingClientRect().width;
          el.style.setProperty('width', '40px', 'important');
          el.style.removeProperty('transition');
          return w;
        });`
      )
    ).toEqual({
      error:
        'trialStyles(): read changed the page (style on div.w); trialStyles() writes the trial, and read only reads',
    });
  });

  test('read only reads: a class written and taken off on another element throws', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `${W} .p.x .w { width: 90px; }`,
        '<div class="p"><div class="w"></div></div>',
        `const el = root.querySelector('.w');
        return trialStyles(el, { width: '40px' }, () => {
          el.parentElement.classList.add('x');
          el.parentElement.classList.remove('x');
          return 1;
        });`
      )
    ).toEqual({
      error: expect.stringContaining(
        'trialStyles(): read changed the page (class on div.p)'
      ),
    });
  });

  test('a transition property among the trial styles throws, and so does a value the browser drops', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        W,
        '<div class="w"></div>',
        `const el = root.querySelector('.w');
        const message = (f) => { try { f(); } catch (e) { return e.message; } };
        return [
          message(() => trialStyles(el, { transition: 'none', width: '40px' }, () => 1)),
          message(() => trialStyles(el, { letterSpacing: '-1.5' }, () => 1)),
          message(() => trialStyles(el, { letterSpacing: '-1px !important' }, () => 1)),
          el.getAttribute('style'),
        ];`
      )
    ).toEqual([
      'trialStyles(): transition for div.w is a transition property, and a trial may not change transitions',
      expect.stringContaining(
        "trialStyles(): div.w doesn't take letter-spacing: -1.5 (the browser dropped it)"
      ),
      expect.stringContaining(
        "trialStyles(): div.w doesn't take letter-spacing: -1px !important"
      ),
      null,
    ]);
  });

  for (const [name, css, markup] of [
    [
      'an inline !important (Sol, round 3)',
      '',
      '<div class="w" style="width: 20px; height: 4px; transition: width 1s linear !important"></div>',
    ],
    [
      'an !important in an @layer',
      '@layer a { .w { width: 20px; height: 4px; transition: width 1s linear !important; } }',
      '<div class="w"></div>',
    ],
    [
      'an !important duration list repeated to the property list (Sol, round 3)',
      '',
      '<div class="w" style="width: 20px; height: 4px; transition-property: height, left, top, width; transition-duration: 0s, 1s !important; transition-delay: 0s, -1s, -1s !important"></div>',
    ],
  ] as const) {
    test(`a transition with ${name} outranks the hold and throws before read, leaving nothing running`, async ({
      page,
    }) => {
      expect(
        await tryTrial(
          page,
          css,
          markup,
          `const el = root.querySelector('.w');
          const saved = el.getAttribute('style');
          let error;
          let ran = false;
          try {
            trialStyles(el, { width: '40px' }, () => (ran = true));
          } catch (e) {
            error = e.message;
          }
          await frame();
          return { error, ran, back: el.getAttribute('style') === saved, running: el.getAnimations().length, width: el.getBoundingClientRect().width };`
        )
      ).toEqual({
        error: expect.stringContaining(
          'trialStyles(): writing the trial styles started a CSS transition on width of div.w, so the read would see it mid-way. An !important transition outranks the hold'
        ),
        ran: false,
        back: true,
        running: 0,
        width: 20,
      });
    });
  }

  test('a transition from :host … !important outranks the hold and throws', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        '',
        '<div class="w"></div>',
        `const el = root.querySelector('.w');
        el.attachShadow({ mode: 'open' }).innerHTML =
          '<style>:host { display: block; width: 20px; height: 4px; transition: width 1s linear !important; }</style>';
        el.getBoundingClientRect();
        return trialStyles(el, { width: '40px' }, () => el.getBoundingClientRect().width);`
      )
    ).toEqual({
      error: expect.stringContaining(
        'started a CSS transition on width of div.w'
      ),
    });
  });

  test('a sibling reached through [style] + with a layered !important transition throws (Sol, round 3)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `@layer a { .m { width: 20px; height: 4px; transition: width 1s linear !important; } }
        .w[style] + .m { width: 40px; }`,
        '<div class="w"></div><div class="m"></div>',
        widthUnder("{ color: 'red' }", '.m')
      )
    ).toEqual({
      error: expect.stringContaining(
        'trialStyles(): writing the trial styles started a CSS transition on width of div.m'
      ),
    });
  });

  test('a transition the put-back starts, from a layered !important the trial took off, throws', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `@layer a {
          .m { width: 20px; height: 4px; transition: width 1s linear !important; }
          .w[style] + .m { width: 40px; transition: none !important; }
        }`,
        '<div class="w"></div><div class="m"></div>',
        widthUnder("{ color: 'red' }", '.m')
      )
    ).toEqual({
      error: expect.stringContaining(
        'trialStyles(): putting the styles back started a CSS transition on width of div.m'
      ),
    });
  });

  test('a running width transition on an element the trial doesn’t touch keeps running, the same object at the same time', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `${W} .u { width: 20px; height: 4px; transition: width 1s linear; } .u.wide { width: 100px; }`,
        '<div class="u"></div><div class="w"></div>',
        `const u = root.querySelector('.u');
        u.classList.add('wide');
        u.getBoundingClientRect();
        await frame();
        await frame();
        const [t] = u.getAnimations();
        const time = t.currentTime;
        const el = root.querySelector('.w');
        const read = trialStyles(el, { width: '40px' }, () => el.getBoundingClientRect().width);
        const [same] = u.getAnimations();
        const kept = same === t && t.currentTime === time && t.playState === 'running';
        await frame();
        return { read, kept, later: t.playState, moved: t.currentTime > time };`
      )
    ).toEqual({ read: 40, kept: true, later: 'running', moved: true });
  });

  test('the put-back starts no transition, a frame later', async ({ page }) => {
    expect(
      await tryTrial(
        page,
        W,
        '<div class="w"></div>',
        `const el = root.querySelector('.w');
        const read = trialStyles(el, { width: '40px' }, () => el.getBoundingClientRect().width);
        await frame();
        return { read, width: el.getBoundingClientRect().width, transitions: el.getAnimations().length };`
      )
    ).toEqual({ read: 40, width: 20, transitions: 0 });
  });

  test('nested trials adopt the sheet once and take it away once', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        W,
        '<div class="w"></div>',
        `const el = root.querySelector('.w');
        let owner = Object.getPrototypeOf(document);
        while (!Object.getOwnPropertyDescriptor(owner, 'adoptedStyleSheets')) owner = Object.getPrototypeOf(owner);
        const real = Object.getOwnPropertyDescriptor(owner, 'adoptedStyleSheets');
        let sets = 0;
        Object.defineProperty(document, 'adoptedStyleSheets', {
          configurable: true,
          get: () => real.get.call(document),
          set: (v) => { sets++; real.set.call(document, v); },
        });
        const seen = [];
        const read = trialStyles(el, { width: '30px' }, () => {
          seen.push(document.adoptedStyleSheets.length);
          const inner = trialStyles(el, { width: '40px' }, () => {
            seen.push(document.adoptedStyleSheets.length);
            return el.getBoundingClientRect().width;
          });
          seen.push(document.adoptedStyleSheets.length);
          return [el.getBoundingClientRect().width, inner];
        });
        delete document.adoptedStyleSheets;
        await frame();
        return { read, seen, sets, left: document.adoptedStyleSheets.length, transitions: el.getAnimations().length };`
      )
    ).toEqual({
      read: [30, 40],
      seen: [1, 1, 1],
      sets: 2,
      left: 0,
      transitions: 0,
    });
  });

  test('a change made before the trial, on a second named element, starts its own transition as at the next frame, and throws as running inside it', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `${W} .b { width: 20px; height: 4px; transition: width 1s linear; } .b.wide { width: 100px; }`,
        '<div class="w"></div><div class="b"></div>',
        `const el = root.querySelector('.w');
        const b = root.querySelector('.b');
        b.classList.add('wide');
        let error;
        try {
          trialStyles([[el, { width: '40px' }], [b, { height: '5px' }]], () => el.getBoundingClientRect().width);
        } catch (e) {
          error = e.message;
        }
        const running = b.getAnimations().map((a) => a.transitionProperty);
        await frame();
        return { error, running, mid: b.getBoundingClientRect().width < 100 };`
      )
    ).toEqual({
      error: expect.stringContaining(
        'a CSS transition on width of div.b.wide is running inside the elements named'
      ),
      running: ['width'],
      mid: true,
    });
  });

  test('showing a hidden element to measure it passes, though a CSS animation starts under it', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `@keyframes pulse { from { opacity: 1; } to { opacity: 0.2; } }
        .box { display: none; width: 120px; }
        .dot { display: block; height: 4px; animation: pulse 1s infinite; }`,
        '<div class="box"><i class="dot"></i></div>',
        `const box = root.querySelector('.box');
        const width = trialStyles(box, { display: 'block' }, () => box.getBoundingClientRect().width);
        return { width, style: box.getAttribute('style'), animations: box.getAnimations({ subtree: true }).length };`
      )
    ).toEqual({ width: 120, style: null, animations: 0 });
  });

  test('a transition on another property than the trial writes passes', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `.t { display: inline-block; font: 20px monospace; transition: opacity 1s linear; }
        .t span { transition: opacity 1s linear, color 1s; }`,
        '<p class="t"><span>Some text</span></p>',
        `const el = root.querySelector('.t');
        const plain = el.getBoundingClientRect().width;
        const squeezed = trialStyles(el, { letterSpacing: '-2px' }, () => el.getBoundingClientRect().width);
        return squeezed < plain && el.getAttribute('style') === null;`
      )
    ).toBe(true);
  });

  test('a slotted label inherits the trial from a named box in a shadow root: the page is held, the read is right, and nothing runs after (Opus, round 3)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        '.lab { transition: letter-spacing 1s linear; }',
        '<div class="h"><span class="lab">abcd</span></div>',
        `const host = root.querySelector('.h');
        const shadow = host.attachShadow({ mode: 'open' });
        shadow.innerHTML = '<style>.box { display: inline-block; font: 20px/1 monospace; }</style><div class="box"><slot></slot></div>';
        const box = shadow.querySelector('.box');
        const plain = box.getBoundingClientRect().width;
        const read = trialStyles(box, { letterSpacing: '5px' }, () => [
          box.getBoundingClientRect().width - plain,
          document.adoptedStyleSheets.length,
        ]);
        await frame();
        const lab = host.querySelector('.lab');
        return { read, running: lab.getAnimations().length + shadow.getAnimations().length, sheets: document.adoptedStyleSheets.length };`
      )
    ).toEqual({ read: [20, 1], running: 0, sheets: 0 });
  });

  test('a graphic in a shadow root with nothing slotted in holds its own root, not the page', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        '',
        '<div class="h"></div>',
        `const host = root.querySelector('.h');
        const shadow = host.attachShadow({ mode: 'open' });
        shadow.innerHTML = '<div class="box">x</div>';
        const box = shadow.querySelector('.box');
        return trialStyles(box, { width: '10px' }, () => [document.adoptedStyleSheets.length, shadow.adoptedStyleSheets.length]);`
      )
    ).toEqual([0, 1]);
  });

  test('a named element in an offscreen content-visibility: auto subtree reads right, and nothing runs after (Opus, round 3)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `.spacer { height: 5000px; }
        .cv { content-visibility: auto; contain-intrinsic-size: auto 50px; }
        .w { display: inline-block; font: 20px monospace; transition: letter-spacing 1s linear; }`,
        '<div class="spacer"></div><div class="cv"><span class="w">abcd</span></div>',
        `const el = root.querySelector('.w');
        const plain = el.getBoundingClientRect().width;
        const read = trialStyles(el, { letterSpacing: '5px' }, () => el.getBoundingClientRect().width - plain);
        await frame();
        return { read, running: el.getAnimations().length, style: el.getAttribute('style') };`
      )
    ).toEqual({ read: 20, running: 0, style: null });
  });
  test('a change pending on a second named element in an offscreen content-visibility: auto subtree starts at the flush, not under the hold (Opus, round 3)', async ({
    page,
  }) => {
    // One layout read on the first element would leave the second's
    // subtree out: its change would be computed under the hold, the read
    // would see 100 at once, and no transition would start.
    expect(
      await tryTrial(
        page,
        `.spacer { height: 5000px; }
        .cv { content-visibility: auto; contain-intrinsic-size: auto 50px; }
        .w, .b { display: block; width: 20px; height: 4px; transition: width 1s linear; }
        .b.wide { width: 100px; }`,
        '<div class="w"></div><div class="spacer"></div><div class="cv"><div class="b"></div></div>',
        `const el = root.querySelector('.w');
        const b = root.querySelector('.b');
        b.classList.add('wide');
        let error;
        try {
          trialStyles([[el, { width: '40px' }], [b, { height: '5px' }]], () => b.getBoundingClientRect().width);
        } catch (e) {
          error = e.message;
        }
        return { error, running: b.getAnimations().map((a) => a.transitionProperty) };`
      )
    ).toEqual({
      error: expect.stringContaining(
        'a CSS transition on width of div.b.wide is running inside the elements named'
      ),
      running: ['width'],
    });
  });

  // Issue 1, item 100: a hold rule on ::first-letter split a first-letter
  // box off every block and moved text by a fraction of a pixel, so a
  // width read under a trial was not the width without one (48.328125 and
  // 48.34375 px for the number here, in both browsers).
  for (const [name, executablePath] of [
    ['Chromium', undefined],
    ['Chrome 115', CHROME_115],
  ] as const) {
    test(`${name}: text measured under a trial is as wide as without one (item 100)`, async ({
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
        if (browser) expect(browser.version()).toMatch(/^115\./);
        const result = (await tryTrial(
          own,
          `.row { display: flex; width: 340px; gap: 20px; font-family: Arial, sans-serif; }
          .n { font-weight: 700; font-size: 28px; letter-spacing: -0.9px; }
          .n span { font-size: 22px; letter-spacing: -0.6px; }
          .w { width: 100%; }
          .w::first-letter { transition: color 1s linear; }
          dl { font: 700 28px Arial, sans-serif; letter-spacing: -0.9px; width: 340px; }`,
          `<div class="row"><div class="n m">10<span>%</span></div><div class="w">x</div></div>
          <dl><dt><span class="m">10 % dt</span></dt><dd><span class="m">10 % dd</span></dd></dl>`,
          `const el = root.querySelector('.w');
          const widths = () => [...root.querySelectorAll('.m')].map((m) => m.getBoundingClientRect().width);
          const plain = widths();
          const under = trialStyles(el, { color: 'red' }, widths);
          return { plain, under, after: widths(), running: root.getAnimations({ subtree: true }).length };`
        )) as { plain: number[]; under: number[] };
        expect(result.plain.every((w) => w > 0)).toBe(true);
        // The ::first-letter transition on .w is not held, and starts
        // nothing: Chromium runs no transition on ::first-letter.
        expect(result).toEqual({
          plain: result.plain,
          under: result.plain,
          after: result.plain,
          running: 0,
        });
      } finally {
        await browser?.close();
      }
    });
  }

  // Issue 1, item 101: newer Chromium's ::details-content and
  // ::scroll-marker were not held. Chromium 158 doesn't report the
  // ::details-content transition in getAnimations(), so the read saw it
  // mid-way (68 px, not 218); the ::scroll-marker one it reports, and the
  // trial threw.
  test('Chromium: a ::details-content transition is held, and the read sees the trial (item 101)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `details { font: 16px/18px Arial, sans-serif; }
        details::details-content { block-size: var(--h, 50px); overflow: hidden; transition: block-size 1s linear; }`,
        '<details open class="w"><summary>s</summary><div style="height: 300px"></div></details>',
        `const el = root.querySelector('.w');
        const height = () => el.getBoundingClientRect().height;
        const plain = height();
        const read = trialStyles(el, { '--h': '200px' }, height);
        await frame();
        return { plain, read, after: height() };`
      )
    ).toEqual({ plain: 68, read: 218, after: 68 });
  });

  test('Chromium: a ::scroll-marker transition is held, and the read sees the trial (item 101)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        `.w { overflow: auto; scroll-marker-group: after; width: 100px; height: 40px; }
        .w > div { height: 40px; }
        .w > div::scroll-marker { content: ''; display: inline-block; width: 4px; height: var(--mh, 4px); transition: height 1s linear; }`,
        '<div class="w"><div></div><div></div></div>',
        `const el = root.querySelector('.w');
        // The marker's own size, which moves no layout here.
        const height = () => getComputedStyle(el.firstElementChild, '::scroll-marker').height;
        const plain = height();
        const read = trialStyles(el, { '--mh': '20px' }, height);
        await frame();
        return { plain, read, after: height(), running: document.getAnimations().length };`
      )
    ).toEqual({ plain: '4px', read: '20px', after: '4px', running: 0 });
  });

  for (const [name, executablePath, pseudos] of [
    ['Chromium', undefined, ['::details-content', '::scroll-marker']],
    ['Chrome 115', CHROME_115, []],
  ] as const) {
    test(`${name}: the hold sheet has a rule for each pseudo-element the browser knows (item 101)`, async ({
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
        if (browser) expect(browser.version()).toMatch(/^115\./);
        const result = await tryTrial(
          own,
          '.w { width: 20px; height: 4px; }',
          '<div class="w"></div>',
          `const el = root.querySelector('.w');
          const read = trialStyles(el, { width: '40px' }, () => el.getBoundingClientRect().width);
          const hold = window[Symbol.for('taktful.trialStyles.hold')];
          const rules = [...hold.sheet.cssRules].map((r) => r.selectorText.slice(r.selectorText.indexOf(')') + 1));
          return { read, rules };`
        );
        expect(result).toEqual({
          read: 40,
          rules: [
            '',
            '::before',
            '::after',
            '::marker',
            '::placeholder',
            '::backdrop',
            '::file-selector-button',
            ...pseudos,
          ],
        });
      } finally {
        await browser?.close();
      }
    });
  }

  // Issue 1, item 116: the put-back wrote the style attribute's text,
  // which has six significant digits of a length written through
  // el.style, so every inline value came back rounded (-1.16667px).
  for (const [name, executablePath] of [
    ['Chromium', undefined],
    ['Chrome 115', CHROME_115],
  ] as const) {
    test(`${name}: the put-back keeps every digit of a value written through el.style, and the text to the letter (item 116)`, async ({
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
        if (browser) expect(browser.version()).toMatch(/^115\./);
        const result = await tryTrial(
          own,
          '.w { font: 28px Arial, sans-serif; }',
          '<div class="w">Hello</div>',
          `const el = root.querySelector('.w');
          const write = () => {
            el.removeAttribute('style');
            el.style.letterSpacing = '-1.1666666666666667px';
            el.style.width = '10.123456789px';
            el.style.setProperty('--gap', '1.23456789px');
          };
          const values = () => [
            el.attributeStyleMap.get('letter-spacing').value,
            el.attributeStyleMap.get('width').value,
            el.style.getPropertyValue('--gap'),
          ];
          const after = (styles) => {
            write();
            const text = el.getAttribute('style');
            trialStyles(el, styles, () => el.getBoundingClientRect().width);
            return { same: el.getAttribute('style') === text, values: values() };
          };
          write();
          return {
            text: el.getAttribute('style'),
            before: values(),
            color: after({ color: 'red' }),
            letterSpacing: after({ letterSpacing: '-2px' }),
            shorthand: after({ font: '700 20px Arial' }),
            custom: after({ '--gap': '3px', width: null }),
          };`
        );
        // As written; Chromium 158 keeps a width at float precision.
        const before = [
          -1.1666666666666667,
          browser ? 10.123456789 : 10.1234567,
          '1.23456789px',
        ];
        const exact = { same: true, values: before };
        expect(result).toEqual({
          text: 'letter-spacing: -1.16667px; width: 10.1235px; --gap: 1.23456789px;',
          before,
          color: exact,
          letterSpacing: exact,
          shorthand: exact,
          // The width taken away and put back goes to the end: the text
          // is written, to the letter.
          custom: {
            same: true,
            values: [-1.16667, 10.1235, '1.23456789px'],
          },
        });
      } finally {
        await browser?.close();
      }
    });
  }

  // A declaration the Typed OM refuses or writes as other text is written
  // alone from its text, so the others keep their digits (Opus, round 2).
  for (const [name, executablePath] of [
    ['Chromium', undefined],
    ['Chrome 115', CHROME_115],
  ] as const) {
    test(`${name}: a declaration the Typed OM can't put back to its text is written alone, and the others keep every digit (item 116)`, async ({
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
        if (browser) expect(browser.version()).toMatch(/^115\./);
        const result = await tryTrial(
          own,
          '.w { font: 28px Arial, sans-serif; }',
          '<div class="w">Hello world</div>',
          `const el = root.querySelector('.w');
          const cases = [
            ['transform', 'translate(10px, 20px) scale(1.5)', { transform: 'none' }],
            ['transform', 'translateX(-50%)', { transform: 'none' }],
            ['width', 'calc(100% - 10.123456789px)', { width: '10px' }],
            ['--gap', '1.23456789px', { '--gap': '3px' }],
          ];
          return cases.map(([property, value, styles]) => {
            el.removeAttribute('style');
            el.style.wordSpacing = '-1.1666666666666667px';
            el.style.setProperty(property, value);
            const text = el.getAttribute('style');
            trialStyles(el, styles, () => el.getBoundingClientRect().width);
            return {
              property,
              same: el.getAttribute('style') === text,
              wordSpacing: el.attributeStyleMap.get('word-spacing').value,
            };
          });`
        );
        expect(result).toEqual(
          ['transform', 'transform', 'width', '--gap'].map((property) => ({
            property,
            same: true,
            wordSpacing: -1.1666666666666667,
          }))
        );
      } finally {
        await browser?.close();
      }
    });
  }

  test('the put-back writes the text, to the letter, where putting the declarations back one by one gives other text (item 116)', async ({
    page,
  }) => {
    expect(
      await tryTrial(
        page,
        '',
        `<div class="a" style="color: red;  letter-spacing:2px"></div>
        <div class="b" style="colr: red; letter-spacing: 1px"></div>
        <div class="c" style="letter-spacing: 3px !important; width: 10.123456789px"></div>`,
        `const texts = [];
        for (const el of root.querySelectorAll('div')) {
          const text = el.getAttribute('style');
          trialStyles(el, { letterSpacing: '-1px' }, () => el.getBoundingClientRect().width);
          texts.push(el.getAttribute('style') === text);
        }
        const c = root.querySelector('.c');
        return { texts, c: [c.style.getPropertyPriority('letter-spacing'), c.attributeStyleMap.get('width').value] };`
      )
    ).toEqual({ texts: [true, true, true], c: ['important', 10.123456789] });
  });
});

test.describe("an action on the manual clock's frame grid in live-equals-export (issue 1, item 95)", () => {
  // The ticket: a linear 500 ms take, a 400 ms takeout. A stop at 1260 ms
  // falls on the 20 ms grid: live drew the frame at 1260 ms before the stop
  // began, showing the take, while export's goToTime(1260) applies the stop
  // and shows the takeout's start. A stop at 1270 ms, off the grid, passed.
  for (const stop of [1260, 1270]) {
    ografLiveEqualsExport(test, expect, 'ticket', {
      title: `stop at ${stop} ms`,
      outDir,
      actions: [
        [1010, 'playAction'],
        [stop, 'stopAction'],
      ],
      until: 1800,
    });
  }
  // A play on the grid too: its frame at 1000 ms is drawn with it.
  ografLiveEqualsExport(test, expect, 'ticket', {
    title: 'play at 1000 ms, stop at 1200 ms',
    outDir,
    actions: [
      [1000, 'playAction'],
      [1200, 'stopAction'],
    ],
    until: 1800,
  });
});

test.describe("live-equals-export waits for an action's prepares (issue 1, item 230)", () => {
  // The lag's update prepares for 1.5 s of real time live, with the clock
  // standing still, while its takeout waits on the clock. Moved on after a
  // fixed 100 ms, the clock passed the takeout's end before the text was
  // prepared, so live took the new text in later than export.
  ografLiveEqualsExport(test, expect, 'lag', {
    title: 'a prepare of 1.5 s',
    outDir,
    actions: [
      [1010, 'playAction'],
      [1610, 'updateAction', { data: { text: 'Late', prepareMs: 1500 } }],
      [3010, 'stopAction'],
    ],
    until: 3600,
    firstSeeks: 4,
  });
  // A prepare that never ends: the test fails once `prepareWait` is over,
  // naming the action. Its own test passes when that one fails so.
  const failing = Object.assign(
    (name: string, body: (args: { page: Page }) => Promise<void>) =>
      test(name, async ({ page }) => {
        await expect(body({ page })).rejects.toThrow(
          'ografLiveEqualsExport: "lag": a prepare() started by the updateAction at 1610 ms was still running after 1000 ms, with the clock standing still.'
        );
      }),
    { setTimeout: (ms: number) => test.setTimeout(ms) }
  ) as unknown as typeof test;
  ografLiveEqualsExport(failing, expect, 'lag', {
    title: 'a prepare that never ends, which fails it',
    outDir,
    actions: [
      [1010, 'playAction'],
      [1610, 'updateAction', { data: { text: 'Late', prepareMs: -1 } }],
      [3010, 'stopAction'],
    ],
    until: 3600,
    prepareWait: 1000,
    firstSeeks: 4,
  });
});

test.describe('a refused action in live-equals-export (issue 1, item 82)', () => {
  // The ticket refuses to take the text Refused: live answers that play
  // 400, and export draws every frame past it as live does and answers the
  // seek with the same refusal, which the comparison takes.
  ografLiveEqualsExport(test, expect, 'ticket', {
    title: 'a refused take',
    outDir,
    actions: [
      [1010, 'updateAction', { data: { text: 'Refused' } }],
      [1210, 'playAction'],
      [1610, 'updateAction', { data: { text: 'Ticket' } }],
      [1810, 'playAction'],
      [2610, 'stopAction'],
    ],
    until: 3400,
    statuses: [200, 400, 200, 200, 200],
  });

  // Round 4: a refusal whose result holds an Error, a class with toJSON()
  // or a Date: live's answer crosses into Node and back before export's is
  // compared with it, in the page's batches and in Node's first seeks.
  // Each answer is taken in its answerForm() in the page as it is got, so
  // the two compare equal.
  for (const text of ['Refused error', 'Refused stamp', 'Refused date']) {
    ografLiveEqualsExport(test, expect, 'ticket', {
      title: `a refused take whose result holds ${text.slice(8)}`,
      outDir,
      actions: [
        [1010, 'updateAction', { data: { text } }],
        [1210, 'playAction'],
        [1610, 'updateAction', { data: { text: 'Ticket' } }],
        [1810, 'playAction'],
        [2610, 'stopAction'],
      ],
      until: 3400,
      statuses: [200, 400, 200, 200, 200],
    });
  }

  test('the handle answers in its JSON form: an Error as its name and message, toJSON() called, a Date as its string', async ({
    page,
  }) => {
    const g = await mount(page, 'ticket', {
      outDir,
      renderType: 'non-realtime',
    });
    const refused = (text: string) => [
      {
        timestamp: 1010,
        action: { type: 'updateAction', params: { data: { text } } },
      },
      { timestamp: 1210, action: { type: 'playAction', params: {} } },
    ];
    const want = {
      'Refused error': { e: { name: 'Error', message: 'same' } },
      'Refused stamp': { v: { stamp: 1 } },
      'Refused date': { at: '2026-01-01T00:00:00.000Z' },
    };
    for (const [text, result] of Object.entries(want)) {
      await g.schedule(refused(text));
      expect(await g.goToTime(1500), text).toEqual({
        statusCode: 400,
        statusMessage: `No take for ${text}`,
        result,
      });
    }
  });

  test("the page takes an answer's form and key: an Error by its message, a toJSON() value by what it gives, a Date, a plain value", async ({
    page,
  }) => {
    await page.goto('/');
    const got = await page.evaluate(
      ([formBody, keyBody]) => {
        const form = new Function('a', `return (${formBody})(a)`) as (
          a: unknown
        ) => unknown;
        const keyOf = new Function('a', `return (${keyBody})(a)`) as (
          a: unknown
        ) => string;
        const key = (result: unknown) =>
          keyOf(form({ statusCode: 400, statusMessage: 'no', result }));
        class Stamp {
          toJSON() {
            return { stamp: 1 };
          }
        }
        class Other {
          toJSON() {
            return { stamp: 2 };
          }
        }
        const same = (a: unknown, b: unknown) => key(a) === key(b);
        return {
          errorSame: same({ e: new Error('same') }, { e: new Error('same') }),
          errorOther: same({ e: new Error('same') }, { e: new Error('other') }),
          errorEmpty: same({ e: new Error('same') }, { e: {} }),
          stampSame: same({ v: new Stamp() }, { v: new Stamp() }),
          stampOther: same({ v: new Stamp() }, { v: new Other() }),
          dateSame: same(new Date('2026-01-01'), new Date('2026-01-01')),
          dateOther: same(new Date('2026-01-01'), new Date('2026-02-01')),
          plainSame: same({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }),
          plainOther: same({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] }),
        };
      },
      [answerForm.toString(), answerKey.toString()] as const
    );
    expect(got).toEqual({
      errorSame: true,
      errorOther: false,
      errorEmpty: false,
      stampSame: true,
      stampOther: false,
      dateSame: true,
      dateOther: false,
      plainSame: true,
      plainOther: false,
    });
  });

  // Round 2: live-equals-export compares a refusal whole in the page, from
  // answerKey()'s source: a result's keys in any order, arrays in order.
  test("the page compares a refusal's result with its keys in any order", async ({
    page,
  }) => {
    await page.goto('/');
    const got = await page.evaluate((body) => {
      const key = new Function('a', `return (${body})(a)`) as (
        a: unknown
      ) => string;
      const refused = (result: unknown) => ({
        statusCode: 400,
        statusMessage: 'not now',
        result,
      });
      const a = refused({ allowed: ['B'], later: true });
      const at = (date: string) => refused({ at: new Date(date) });
      return [
        key(at('2026-01-01')) === key(at('2026-02-01')),
        key(at('2026-01-01')) === key(at('2026-01-01')),
        key(refused({ later: true, allowed: ['B'] })) === key(a),
        key(refused({ allowed: ['B'], later: false })) === key(a),
        key(refused({ allowed: ['C', 'B'], later: true })) ===
          key(refused({ allowed: ['B', 'C'], later: true })),
      ];
    }, answerKey.toString());
    expect(got).toEqual([false, true, true, false, false]);
  });

  test('a seek before the refused take answers 200, one at or after it the refusal, with the frame drawn', async ({
    page,
  }) => {
    const g = await mount(page, 'ticket', {
      outDir,
      renderType: 'non-realtime',
    });
    await g.schedule([
      {
        timestamp: 1010,
        action: { type: 'updateAction', params: { data: { text: 'Refused' } } },
      },
      { timestamp: 1210, action: { type: 'playAction', params: {} } },
      {
        timestamp: 1610,
        action: { type: 'updateAction', params: { data: { text: 'Ticket' } } },
      },
      { timestamp: 1810, action: { type: 'playAction', params: {} } },
    ]);
    const refused = { statusCode: 400, statusMessage: 'No take for Refused' };
    expect(await g.goToTime(1200)).toEqual({ statusCode: 200 });
    expect(await g.goToTime(1210)).toEqual(refused);
    expect(await g.goToTime(1500)).toEqual(refused);
    // Drawn: off air, the box not taken.
    expect(await g.eval('.box', (el) => getComputedStyle(el).opacity)).toBe(
      '0'
    );
    // On air from the take at 1810, still answering the refusal.
    expect(await g.goToTime(2400)).toEqual(refused);
    expect(await g.eval('.box', (el) => getComputedStyle(el).opacity)).toBe(
      '1'
    );
  });
});

test.describe('an empty style attribute in live-equals-export (issue 1, item 54)', () => {
  // The nudge's render sets an inline margin on the box its take fades,
  // and clears it. Export renders the later update's data first, so its box
  // has style="" from the start, where live's has no attribute: nothing on
  // screen.
  ografLiveEqualsExport(test, expect, 'nudge', {
    outDir,
    actions: [
      [1010, 'playAction'],
      [1610, 'updateAction', { data: { x: true } }],
      [2210, 'updateAction', { data: { x: false } }],
      [2810, 'stopAction'],
    ],
    until: 3400,
  });

  test('frame() counts an empty style attribute as none, and still tells one with a property', async ({
    page,
  }) => {
    const g = await mount(page, 'nudge', { outDir });
    const frameWith = async (style: string | null) => {
      await g.eval(
        '#a',
        (el, s) =>
          s === null
            ? el.removeAttribute('style')
            : el.setAttribute('style', s),
        style
      );
      return g.frame();
    };
    const none = await frameWith(null);
    // What an element keeps once its last inline property is cleared.
    await g.eval('#a', (el) => {
      el.style.marginTop = '1px';
      el.style.marginTop = '';
    });
    expect(await g.eval('#a', (el) => el.getAttribute('style'))).toBe('');
    expect(await g.frame()).toBe(none);
    expect(await frameWith(' ; ;')).toBe(none);
    const margin = await frameWith('margin-top: 1px');
    expect(margin).not.toBe(none);
    expect(margin).toContain('{margin-top: 1px}');
  });
});
