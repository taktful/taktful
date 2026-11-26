import { mount } from '@taktful/vite/testing';
import { expect, test, type Page } from '@playwright/test';

const outDir = 'e2e/fixture/dist';

// The tempo adapter's split (packages/tempo-adapter/TEMPO.md, "What loads
// when"), in a browser on the built folder: a real-time load of the ticket
// (core + tempo-adapter) fetches the runtime and tempo chunks only; a
// non-real-time load fetches tempo-export (the walk) and runtime-export
// (core's schedule and planner) too, with Rolldown's namespace helper,
// and its walk draws frames.

/**
 * The chunks the page fetches from now on, by name (`tempo` for
 * `tempo.<hash>.mjs`).
 */
const chunksFetched = (page: Page) => {
  const names: string[] = [];
  page.on('requestfinished', (request) => {
    const file = /\/chunks\/([^/?]+)\.[^./?]+\.mjs(\?|$)/.exec(request.url());
    if (file) names.push(file[1]!);
  });
  return names;
};

test('a real-time load fetches no tempo-export', async ({ page }) => {
  const fetched = chunksFetched(page);
  const g = await mount(page, 'ticket', { outDir });
  expect(g.loadResult).toMatchObject({ statusCode: 200 });
  expect(await g.play()).toMatchObject({ statusCode: 200 });
  await expect
    .poll(() => g.eval('.box', (el) => getComputedStyle(el).opacity))
    .toBe('1');
  expect(await g.stop()).toMatchObject({ statusCode: 200 });
  expect([...fetched].sort()).toEqual(['runtime', 'tempo']);
});

test('a non-real-time load fetches tempo-export and runtime-export, and goToTime draws a frame', async ({
  page,
}) => {
  const fetched = chunksFetched(page);
  const g = await mount(page, 'ticket', { outDir, renderType: 'non-realtime' });
  expect(g.loadResult).toMatchObject({ statusCode: 200 });
  expect([...fetched].sort()).toEqual([
    'rolldown-runtime',
    'runtime',
    'runtime-export',
    'tempo',
    'tempo-export',
  ]);
  await g.schedule([
    { timestamp: 1000, action: { type: 'playAction', params: {} } },
    { timestamp: 3000, action: { type: 'stopAction', params: {} } },
  ]);
  const at = async (timestamp: number) => {
    await g.goToTime(timestamp);
    return g.eval('.box', (el) =>
      Number(Number(getComputedStyle(el).opacity).toFixed(2))
    );
  };
  // Linear: the take half way at 1250, the takeout half way at 3200.
  expect(await at(500)).toBe(0);
  expect(await at(1250)).toBe(0.5);
  expect(await at(2000)).toBe(1);
  expect(await at(3200)).toBe(0.5);
  expect(await at(1250)).toBe(0.5);
  expect(await at(4000)).toBe(0);
  // Nothing more fetched for the seeks.
  expect([...fetched].sort()).toEqual([
    'rolldown-runtime',
    'runtime',
    'runtime-export',
    'tempo',
    'tempo-export',
  ]);
});
