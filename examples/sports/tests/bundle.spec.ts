import { chunkName, mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

test('each animation library is loaded only by the graphics that use it', async ({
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
  // All three animate with tempo on core: the runtime (core's controller)
  // and tempo (the player, the adapter). All three share the set's tokens.
  expect(await chunks('scoreboard')).toEqual(['runtime', 'tempo', 'tokens']);
  expect(await chunks('goal')).toEqual(['runtime', 'tempo', 'tokens']);
  expect(await chunks('countdown')).toEqual(['runtime', 'tempo', 'tokens']);
});
