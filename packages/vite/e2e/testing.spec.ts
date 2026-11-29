import { mount } from '@taktful/vite/testing';
import { expect, test } from '@playwright/test';

const outDir = 'e2e/fixture/dist';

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
  // The take, linear over 500 ms, drawn at the frame's own time.
  const opacity = await g.eval('.box', (el) => el.style.opacity);
  expect(Number(opacity)).toBeCloseTo(66.666667 / 500, 5);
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
