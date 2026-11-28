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
