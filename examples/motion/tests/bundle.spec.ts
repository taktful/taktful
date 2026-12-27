import { chunkName, mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

test('each graphic loads the runtime, tempo and the shared parts it uses', async ({
  page,
}) => {
  const chunks = async (id: string) => {
    const loaded: string[] = [];
    const record = (r: { url(): string }) => {
      const name = chunkName(r.url());
      if (name) loaded.push(name);
    };
    page.on('request', record);
    await mount(page, id);
    page.off('request', record);
    return loaded.sort();
  };
  // All four animate with tempo on core, and share the set's tokens; the
  // opener and the winner also share the star.
  expect(await chunks('opener')).toEqual([
    'runtime',
    'star',
    'tempo',
    'tokens',
  ]);
  expect(await chunks('breaking')).toEqual(['runtime', 'tempo', 'tokens']);
  expect(await chunks('route')).toEqual(['runtime', 'tempo', 'tokens']);
  expect(await chunks('winner')).toEqual([
    'runtime',
    'star',
    'tempo',
    'tokens',
  ]);
});
