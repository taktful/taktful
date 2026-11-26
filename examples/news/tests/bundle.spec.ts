import { chunkName, mount } from 'taktful/testing';
import { expect, test } from '@playwright/test';

test('tempo is loaded only by the graphics that use it', async ({ page }) => {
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
  // The logo animates with the Web Animations API; the lower thirds and the
  // ticker share tempo. All of them share the runtime (core's controller).
  const logo = await chunks('logo');
  expect(logo).toContain('runtime');
  expect(logo).not.toContain('tempo');
  for (const id of ['lower-third', 'ticker', 'lower-third-glsl']) {
    const loaded = await chunks(id);
    expect(loaded, id).toContain('runtime');
    expect(loaded, id).toContain('tempo');
    // Nor, in real time, the tempo adapter's export chunk or core's
    // schedule and planner.
    expect(loaded, id).not.toContain('tempo-export');
    expect(loaded, id).not.toContain('runtime-export');
  }
});
