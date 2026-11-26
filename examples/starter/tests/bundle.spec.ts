import { chunkName, mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

// The tempo adapter's split (packages/tempo-adapter/TEMPO.md, "What loads
// when"): real time loads runtime (core's controller) and tempo (the
// player, the adapter); a non-real-time load also imports tempo-export
// (tempo's export walk), runtime-export (core's schedule and planner) and
// rolldown-runtime (Rolldown's namespace helper, which both use).
test('non-real time alone loads the export chunk', async ({ page }) => {
  const chunks = async (renderType: 'realtime' | 'non-realtime') => {
    const loaded: string[] = [];
    const record = (r: { url(): string }) => {
      const name = chunkName(r.url());
      if (name) loaded.push(name);
    };
    page.on('request', record);
    await mount(page, 'text-box', { renderType });
    page.off('request', record);
    return loaded.sort();
  };
  expect(await chunks('realtime')).toEqual(['runtime', 'tempo']);
  expect(await chunks('non-realtime')).toEqual([
    'rolldown-runtime',
    'runtime',
    'runtime-export',
    'tempo',
    'tempo-export',
  ]);
});
