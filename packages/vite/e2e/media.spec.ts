import { mount } from '@taktful/vite/testing';
import { expect, test, type Page } from '@playwright/test';

const outDir = 'e2e/fixture/dist';

// loadMedia() on a real <video>, in the flick fixture (a 1 s, 64x36 VP9
// clip): its prepare() makes the video, loads it with the load budget,
// and its render() shows what loadMedia() resolved to in `.ready`. The
// file `missing.webm` answers 404.

type FlickWindow = Window & {
  __flick: { loadMedia: typeof import('@taktful/core').loadMedia };
};

/** The page's warnings, and `missing.webm` answering 404. */
async function prepared(page: Page) {
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text());
  });
  await page.route('**/missing.webm', (route) =>
    route.fulfill({ status: 404, body: '' })
  );
  return warnings;
}

const readyState = (g: Awaited<ReturnType<typeof mount>>) =>
  g.eval('video', (el) => (el as HTMLVideoElement).readyState);

test.describe('loadMedia() (issue 1, item 11)', () => {
  test('a video with a good source is ready, at its current frame', async ({
    page,
  }) => {
    const warnings = await prepared(page);
    const g = await mount(page, 'flick', { outDir });
    expect(g.loadResult).toMatchObject({ statusCode: 200 });
    expect(await g.text('.ready')).toBe('true');
    expect(await readyState(g)).toBeGreaterThanOrEqual(2);
    // Nothing written on the element: no attribute but those of the page.
    expect(
      await g.eval('video', (el) => el.getAttributeNames().sort())
    ).toEqual(['loop', 'src']);
    // 'through', on the same element, once it has enough to play through.
    expect(
      await g.eval('video', (el) =>
        (window as unknown as FlickWindow).__flick.loadMedia(
          el as HTMLVideoElement,
          { ready: 'through' }
        )
      )
    ).toBe(true);
    expect(await readyState(g)).toBe(4);
    expect(warnings).toEqual([]);
  });

  test('a first <source> that 404s, and a second that is good: ready', async ({
    page,
  }) => {
    const warnings = await prepared(page);
    const g = await mount(page, 'flick', {
      outDir,
      data: { sources: 'missing clip' },
    });
    expect(await g.text('.ready')).toBe('true');
    expect(
      await g.eval('video', (el) => (el as HTMLVideoElement).currentSrc)
    ).toMatch(/clip.*\.webm$/);
    expect(await readyState(g)).toBeGreaterThanOrEqual(2);
    expect(warnings).toEqual([]);
  });

  test('a new src on the same element, after a load, a play and a failed src: ready each time', async ({
    page,
  }) => {
    const warnings = await prepared(page);
    const g = await mount(page, 'flick', { outDir });
    expect(await g.text('.ready')).toBe('true');
    // Setting src leaves NETWORK_NO_SOURCE with the old currentSrc for a
    // moment, which must not read as a failure.
    const results = await g.eval('video', async (el) => {
      const video = el as HTMLVideoElement;
      const { loadMedia } = (window as unknown as FlickWindow).__flick;
      const good = video.currentSrc;
      const out: boolean[] = [];
      video.src = `${good}?b`;
      out.push(await loadMedia(video, { timeoutMs: 2000 }));
      video.muted = true;
      await video.play();
      video.pause();
      video.src = `${good}?c`;
      out.push(await loadMedia(video, { timeoutMs: 2000 }));
      video.src = new URL('missing.webm', good).href;
      out.push(await loadMedia(video, { timeoutMs: 2000 }));
      video.src = `${good}?d`;
      out.push(await loadMedia(video, { timeoutMs: 2000 }));
      return out;
    });
    expect(results).toEqual([true, true, false, true]);
    expect(warnings).toEqual([]);
  });

  test('a source given in the same task after the call, on a fresh element: ready', async ({
    page,
  }) => {
    await prepared(page);
    const g = await mount(page, 'flick', { outDir });
    const results = await g.eval('video', async (el) => {
      const { loadMedia } = (window as unknown as FlickWindow).__flick;
      const good = (el as HTMLVideoElement).currentSrc;
      const out: boolean[] = [];
      for (let i = 0; i < 10; i++) {
        const video = document.createElement('video');
        video.src = `${good}?first${i}`;
        const ready = loadMedia(video, { timeoutMs: 2000 });
        if (i % 2 === 0) video.src = `${good}?second${i}`;
        else video.load();
        out.push(await ready);
      }
      return out;
    });
    expect(results).toEqual(Array(10).fill(true));
  });

  test('every <source> of an unsupported type: not ready, at once, and at once again with no currentSrc', async ({
    page,
  }) => {
    await prepared(page);
    const g = await mount(page, 'flick', { outDir });
    const result = await g.eval('video', async (el) => {
      const { loadMedia } = (window as unknown as FlickWindow).__flick;
      const video = document.createElement('video');
      for (const name of ['a', 'b']) {
        const source = document.createElement('source');
        source.src = new URL(
          `${name}.webm`,
          (el as HTMLVideoElement).currentSrc
        ).href;
        source.type = 'video/x-unsupported';
        video.append(source);
      }
      el.after(video);
      const first = await loadMedia(video, { timeoutMs: 2000 });
      const state = {
        error: video.error,
        networkState: video.networkState,
        currentSrc: video.currentSrc,
      };
      const begun = performance.now();
      const again = await loadMedia(video, { timeoutMs: 2000 });
      const ms = performance.now() - begun;
      video.remove();
      return { first, again, ms, state };
    });
    expect(result.first).toBe(false);
    expect(result.again).toBe(false);
    expect(result.ms).toBeLessThan(100);
    // How Chromium leaves it: no error, NETWORK_NO_SOURCE, no currentSrc.
    expect(result.state).toEqual({
      error: null,
      networkState: 3,
      currentSrc: '',
    });
  });

  for (const [what, sources] of [
    ['a src', 'missing'],
    ['every <source>', 'missing missing'],
  ] as const) {
    test(`${what} that 404s: not ready, at once, and at once again on the failed element`, async ({
      page,
    }) => {
      const warnings = await prepared(page);
      const start = Date.now();
      const g = await mount(page, 'flick', { outDir, data: { sources } });
      expect(await g.text('.ready')).toBe('false');
      // Failed, not given up: no budget warning, well within its 2500 ms.
      expect(warnings).toEqual([]);
      expect(Date.now() - start).toBeLessThan(2000);
      // Failed before the call, as Chromium leaves the element: false
      // without a wait.
      const again = await g.eval('video', async (el) => {
        const video = el as HTMLVideoElement;
        // Settled first: Chromium tries the sources of a failed video again
        // when render() puts it in the page (it failed detached, in
        // prepare()), so wait for NETWORK_NO_SOURCE to hold for 300 ms.
        for (let quiet = 0; quiet < 300;) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          quiet = video.networkState === 3 ? quiet + 20 : 0;
        }
        const state = {
          error: video.error?.code ?? null,
          networkState: video.networkState,
          currentSrc: video.currentSrc !== '',
        };
        // Not tried again: load() would run the failed sources once more.
        let loads = 0;
        const load = video.load.bind(video);
        video.load = () => {
          loads++;
          load();
        };
        const begun = performance.now();
        const ready = await (
          window as unknown as FlickWindow
        ).__flick.loadMedia(video, { timeoutMs: 1000 });
        return { ready, ms: performance.now() - begun, state, loads };
      });
      expect(again.ready).toBe(false);
      expect(again.ms).toBeLessThan(100);
      expect(again.loads).toBe(0);
      // How Chromium leaves it: a failed src sets an error; a failed last
      // <source> sets none, but leaves NETWORK_NO_SOURCE with a currentSrc.
      expect(again.state).toEqual({
        error: sources === 'missing' ? 4 : null,
        networkState: 3,
        currentSrc: true,
      });
    });
  }
});
