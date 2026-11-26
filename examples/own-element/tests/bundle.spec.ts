import { chunkName, mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

test('Lit is loaded only by the graphic made with it', async ({ page }) => {
  const chunks = async (
    id: string,
    renderType: 'realtime' | 'non-realtime' = 'realtime'
  ) => {
    const loaded: string[] = [];
    const record = (r: { url(): string }) => {
      const name = chunkName(r.url());
      if (name) loaded.push(name);
    };
    page.on('request', record);
    await mount(page, id, { renderType });
    page.off('request', record);
    return loaded;
  };
  // Lit is a chunk of its own, and so is tempo, so the two tempo ways do
  // not load the Lit one's Lit, nor the Lit one tempo. All three are on
  // core (the runtime).
  const lit = await chunks('text-box-lit');
  expect(lit).toContain('lit');
  expect(lit).not.toContain('tempo');
  for (const id of ['text-box-class', 'text-box-by-hand']) {
    const loaded = await chunks(id);
    expect(loaded, id).toContain('tempo');
    expect(loaded, id).not.toContain('lit');
  }
  // Real time loads what the starter loads (and the set's stylesheets);
  // non-real time adds runtime-export (core's schedule and planner, which
  // the controller imports, and the planner text-box-by-hand imports in
  // its load()) and Rolldown's namespace helper, and for the class
  // tempo-export (the tempo adapter's export walk).
  for (const id of ['text-box-class', 'text-box-by-hand']) {
    expect((await chunks(id)).sort(), id).toEqual([
      'off-air',
      'runtime',
      'tempo',
      'text-box',
    ]);
  }
  expect((await chunks('text-box-class', 'non-realtime')).sort()).toEqual([
    'off-air',
    'rolldown-runtime',
    'runtime',
    'runtime-export',
    'tempo',
    'tempo-export',
    'text-box',
  ]);
  expect((await chunks('text-box-by-hand', 'non-realtime')).sort()).toEqual([
    'off-air',
    'rolldown-runtime',
    'runtime',
    'runtime-export',
    'tempo',
    'text-box',
  ]);
});
