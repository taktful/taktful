import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { loadBudget, loadMedia } from '../src/dom.ts';

// Happy DOM's media elements never load. A fake one: a real <video> whose
// state the test sets, whose load() it records, and whose listeners it
// counts, so a test can check that loadMedia() leaves none behind.

interface State {
  readyState: number;
  networkState: number;
  error: { code: number } | null;
  currentSrc: string;
}

function fakeVideo(
  given: Partial<State> & { src?: string; sources?: string[] } = {}
) {
  const { src, sources = [], ...rest } = given;
  const video = document.createElement('video');
  if (src !== undefined) video.setAttribute('src', src);
  for (const url of sources) {
    const source = document.createElement('source');
    source.setAttribute('src', url);
    video.append(source);
  }
  const state: State = {
    readyState: 0,
    networkState: 0,
    error: null,
    currentSrc: '',
    ...rest,
  };
  for (const key of Object.keys(state) as (keyof State)[]) {
    Object.defineProperty(video, key, {
      configurable: true,
      get: () => state[key],
    });
  }
  const load = vi.fn(() => {
    // The load algorithm starts resource selection.
    state.networkState = 3;
  });
  video.load = load;
  const play = vi.fn(() => Promise.resolve());
  video.play = play;
  const listening = new Set<string>();
  let added = 0;
  const key = (
    type: string,
    fn: unknown,
    options?: boolean | AddEventListenerOptions
  ) =>
    `${type}:${typeof options === 'boolean' ? options : !!options?.capture}:${String(fn)}`;
  const { addEventListener, removeEventListener } = video;
  video.addEventListener = function (
    type: string,
    fn: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) {
    added++;
    listening.add(key(type, fn, options));
    addEventListener.call(this, type, fn, options);
  };
  video.removeEventListener = function (
    type: string,
    fn: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions
  ) {
    listening.delete(key(type, fn, options));
    removeEventListener.call(this, type, fn, options);
  };
  const attributes = new MutationObserver(() => {});
  attributes.observe(video, { attributes: true, subtree: true });
  const before = video.outerHTML;
  return {
    video,
    state,
    load,
    play,
    listening,
    /** How many listeners were ever added. */
    added: () => added,
    /** Moves the element to `readyState` and fires its event. */
    reach(readyState: number, event: string) {
      state.readyState = readyState;
      video.dispatchEvent(new Event(event));
    },
    /** The writes it saw: none from loadMedia(). */
    written() {
      return {
        records: attributes.takeRecords().length,
        same: video.outerHTML === before,
        muted: video.muted,
        played: play.mock.calls.length,
      };
    },
  };
}

let warn: { mock: { calls: unknown[][] }; mockRestore(): void };
const warnings = () => warn.mock.calls.map((args) => String(args[0]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  warn.mockRestore();
});

/** Settles the promise chains of a turn. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** Whether `work` has resolved, and to what. */
function watch<T>(work: Promise<T>) {
  const seen: { done: boolean; value?: T } = { done: false };
  void work.then((value) => {
    seen.done = true;
    seen.value = value;
  });
  return seen;
}

/** Each fake checked the same way when its load is over. */
function nothingLeft(fake: ReturnType<typeof fakeVideo>) {
  expect([...fake.listening]).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
  expect(fake.written()).toEqual({
    records: 0,
    same: true,
    muted: false,
    played: 0,
  });
}

describe('loadMedia', () => {
  test('ready already: true at once, at either level', async () => {
    const frame = fakeVideo({ readyState: 2, networkState: 1, src: 'a.webm' });
    expect(await loadMedia(frame.video)).toBe(true);
    const through = fakeVideo({
      readyState: 4,
      networkState: 1,
      src: 'a.webm',
    });
    expect(await loadMedia(through.video, { ready: 'through' })).toBe(true);
    for (const fake of [frame, through]) {
      // Answered before anything is installed.
      expect(fake.added()).toBe(0);
      expect(fake.load).not.toHaveBeenCalled();
      nothingLeft(fake);
    }
  });

  test("'frame' is ready at loadeddata", async () => {
    const fake = fakeVideo({ networkState: 2, src: 'a.webm' });
    const seen = watch(loadMedia(fake.video));
    fake.reach(1, 'loadedmetadata');
    await settle();
    expect(seen.done).toBe(false);
    fake.reach(2, 'loadeddata');
    await settle();
    expect(seen).toEqual({ done: true, value: true });
    nothingLeft(fake);
  });

  test("'through' waits past loadeddata and canplay, for canplaythrough", async () => {
    const fake = fakeVideo({ networkState: 2, src: 'a.webm' });
    const seen = watch(loadMedia(fake.video, { ready: 'through' }));
    fake.reach(2, 'loadeddata');
    fake.reach(3, 'canplay');
    await settle();
    expect(seen.done).toBe(false);
    // At HAVE_CURRENT_DATA, 'through' is not ready yet.
    const frameOnly = fakeVideo({
      readyState: 2,
      networkState: 2,
      src: 'a.webm',
    });
    const second = watch(loadMedia(frameOnly.video, { ready: 'through' }));
    fake.reach(4, 'canplaythrough');
    await settle();
    expect(seen).toEqual({ done: true, value: true });
    expect(second.done).toBe(false);
    frameOnly.reach(4, 'canplaythrough');
    await settle();
    expect(second).toEqual({ done: true, value: true });
    nothingLeft(fake);
    nothingLeft(frameOnly);
  });

  test('an error on the element: false at once, without a warning', async () => {
    const fake = fakeVideo({ networkState: 2, src: 'a.webm' });
    const seen = watch(loadMedia(fake.video));
    fake.state.error = { code: 4 };
    fake.video.dispatchEvent(new Event('error'));
    await settle();
    expect(seen).toEqual({ done: true, value: false });
    expect(warnings()).toEqual([]);
    nothingLeft(fake);
  });

  test('an error on the last <source> fails; one with another to try does not', async () => {
    const fake = fakeVideo({
      networkState: 2,
      sources: ['a.webm', 'b.mp4', 'c.mp4'],
    });
    const seen = watch(loadMedia(fake.video));
    const [a, b, c] = fake.video.querySelectorAll('source');
    a!.dispatchEvent(new Event('error'));
    b!.dispatchEvent(new Event('error'));
    await settle();
    expect(seen.done).toBe(false);
    c!.dispatchEvent(new Event('error'));
    await settle();
    expect(seen).toEqual({ done: true, value: false });
    nothingLeft(fake);
  });

  test('an earlier <source> fails, the next one loads: true', async () => {
    const fake = fakeVideo({ networkState: 2, sources: ['a.webm', 'b.mp4'] });
    const seen = watch(loadMedia(fake.video));
    fake.video.querySelector('source')!.dispatchEvent(new Event('error'));
    fake.reach(2, 'loadeddata');
    await settle();
    expect(seen).toEqual({ done: true, value: true });
    nothingLeft(fake);
  });

  test('failed before the call: by error, and by NETWORK_NO_SOURCE with a currentSrc', async () => {
    const byError = fakeVideo({
      networkState: 1,
      error: { code: 4 },
      src: 'a.webm',
    });
    expect(await loadMedia(byError.video)).toBe(false);
    expect(byError.added()).toBe(0);
    // Every <source> failed: no error, and it still holds two tasks later.
    const bySources = fakeVideo({
      networkState: 3,
      currentSrc: 'https://x/b.mp4',
      sources: ['a.webm', 'b.mp4'],
    });
    const seen = watch(loadMedia(bySources.video));
    await settle();
    expect(seen.done).toBe(false);
    // Two tasks (a timer posted during a fake tick is due 1 ms later).
    vi.advanceTimersToNextTimer();
    vi.advanceTimersToNextTimer();
    await settle();
    expect(seen).toEqual({ done: true, value: false });
    for (const fake of [byError, bySources]) {
      expect(fake.load).not.toHaveBeenCalled();
      nothingLeft(fake);
    }
  });

  test('a source given in the same task after the call: NETWORK_NO_SOURCE through the first task is not a failure yet', async () => {
    // Setting src again, or load(), after the call posts resource selection
    // again, after the call's first check.
    const fake = fakeVideo({ networkState: 3, src: 'a.webm' });
    const seen = watch(loadMedia(fake.video, { timeoutMs: Infinity }));
    await settle();
    vi.advanceTimersToNextTimer();
    await settle();
    expect(seen.done).toBe(false);
    fake.state.networkState = 2;
    vi.advanceTimersToNextTimer();
    await settle();
    expect(seen.done).toBe(false);
    fake.reach(2, 'loadeddata');
    await settle();
    expect(seen).toEqual({ done: true, value: true });
    nothingLeft(fake);
  });

  test('a new src on a used element: NETWORK_NO_SOURCE with the old currentSrc for a moment is not a failure', async () => {
    // Setting src starts the load algorithm: NETWORK_NO_SOURCE at once,
    // with currentSrc still the old source until resource selection goes
    // on, a moment later.
    const fake = fakeVideo({
      networkState: 3,
      currentSrc: 'https://x/a.webm',
      src: 'b.webm',
    });
    const seen = watch(loadMedia(fake.video));
    await settle();
    fake.state.networkState = 2;
    fake.state.currentSrc = 'https://x/b.webm';
    vi.advanceTimersByTime(0);
    await settle();
    expect(seen.done).toBe(false);
    fake.reach(2, 'loadeddata');
    await settle();
    expect(seen).toEqual({ done: true, value: true });
    nothingLeft(fake);
  });

  test('ready again after a seek: true at seeked, without a second loadeddata', async () => {
    // A loaded element in the middle of a seek is at HAVE_METADATA.
    const fake = fakeVideo({ readyState: 1, networkState: 1, src: 'a.webm' });
    const seen = watch(loadMedia(fake.video));
    await settle();
    expect(seen.done).toBe(false);
    fake.reach(2, 'seeked');
    await settle();
    expect(seen).toEqual({ done: true, value: true });
    nothingLeft(fake);
  });

  test('checked again once the listeners are in place, so a change in between is not missed', async () => {
    // A load() that answers at once: ready, then failed, with no event
    // left to come.
    const ready = fakeVideo({ src: 'a.webm' });
    ready.load.mockImplementation(() => {
      ready.state.networkState = 1;
      ready.state.readyState = 2;
    });
    expect(await loadMedia(ready.video, { timeoutMs: 10 })).toBe(true);
    const failed = fakeVideo({ src: 'a.webm' });
    failed.load.mockImplementation(() => {
      failed.state.networkState = 3;
      failed.state.error = { code: 4 };
    });
    const seen = watch(loadMedia(failed.video, { timeoutMs: 10 }));
    await settle();
    expect(seen).toEqual({ done: true, value: false });
    for (const fake of [ready, failed]) {
      expect(fake.load).toHaveBeenCalledTimes(1);
      nothingLeft(fake);
    }
  });

  test('NETWORK_NO_SOURCE that ends within a task is selection not yet run: it waits', async () => {
    const fake = fakeVideo({ networkState: 3, src: 'a.webm' });
    const seen = watch(loadMedia(fake.video));
    await settle();
    expect(seen.done).toBe(false);
    fake.state.networkState = 2;
    fake.state.currentSrc = 'https://x/a.webm';
    vi.advanceTimersByTime(0);
    await settle();
    expect(seen.done).toBe(false);
    fake.reach(2, 'loadeddata');
    await settle();
    expect(seen).toEqual({ done: true, value: true });
    nothingLeft(fake);
  });

  test('every <source> of an unsupported type, before the call: no currentSrc, still false after two tasks', async () => {
    const fake = fakeVideo({
      networkState: 3,
      sources: ['a.xyz', 'b.xyz'],
    });
    const seen = watch(loadMedia(fake.video, { timeoutMs: Infinity }));
    await settle();
    expect(seen.done).toBe(false);
    // Two tasks (a timer posted during a fake tick is due 1 ms later).
    vi.advanceTimersToNextTimer();
    vi.advanceTimersToNextTimer();
    await settle();
    expect(seen).toEqual({ done: true, value: false });
    nothingLeft(fake);
  });

  test('NETWORK_NO_SOURCE with nothing to load waits: a source may be given during the wait', async () => {
    const fake = fakeVideo({ networkState: 3 });
    const seen = watch(loadMedia(fake.video, { timeoutMs: 100 }));
    vi.advanceTimersByTime(50);
    await settle();
    expect(seen.done).toBe(false);
    vi.advanceTimersByTime(50);
    await settle();
    expect(seen).toEqual({ done: true, value: false });
    nothingLeft(fake);
  });

  test('3000 ms by default, or timeoutMs; no warning of its own', async () => {
    const fake = fakeVideo({ networkState: 2, src: 'a.webm' });
    const seen = watch(loadMedia(fake.video));
    await vi.advanceTimersByTimeAsync(2999);
    expect(seen.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen).toEqual({ done: true, value: false });
    const short = fakeVideo({ networkState: 2, src: 'a.webm' });
    const second = watch(loadMedia(short.video, { timeoutMs: 500 }));
    await vi.advanceTimersByTimeAsync(500);
    expect(second).toEqual({ done: true, value: false });
    expect(warnings()).toEqual([]);
    nothingLeft(fake);
    nothingLeft(short);
  });

  test('the budget gives it up, with a warning that names the source', async () => {
    const budget = loadBudget(1200);
    const fake = fakeVideo({
      networkState: 2,
      currentSrc: 'https://x/loop.webm',
      src: 'loop.webm',
    });
    const seen = watch(loadMedia(fake.video, { budget }));
    const audio = document.createElement('audio');
    audio.setAttribute('src', 'https://x/bed.ogg');
    Object.defineProperty(audio, 'networkState', { get: () => 2 });
    audio.load = () => {};
    const sound = watch(loadMedia(audio, { budget }));
    await vi.advanceTimersByTimeAsync(1200);
    expect(seen).toEqual({ done: true, value: false });
    expect(sound).toEqual({ done: true, value: false });
    expect(warnings()).toEqual([
      'Video https://x/loop.webm not loaded within the load budget of 1200 ms',
      'Audio https://x/bed.ogg not loaded within the load budget of 1200 ms',
    ]);
    nothingLeft(fake);
  });

  test('an abort before the call: false, and nothing is started', async () => {
    const fake = fakeVideo({ src: 'a.webm' });
    const controller = new AbortController();
    controller.abort();
    expect(await loadMedia(fake.video, { signal: controller.signal })).toBe(
      false
    );
    expect(fake.load).not.toHaveBeenCalled();
    nothingLeft(fake);
  });

  test('an abort during the wait: false then', async () => {
    const fake = fakeVideo({ networkState: 2, src: 'a.webm' });
    const controller = new AbortController();
    const seen = watch(loadMedia(fake.video, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(250);
    expect(seen.done).toBe(false);
    controller.abort();
    await settle();
    expect(seen).toEqual({ done: true, value: false });
    nothingLeft(fake);
  });

  test('a timeoutMs of Infinity, or past 2^31 - 1, is no time limit', async () => {
    for (const timeoutMs of [Infinity, 2 ** 31]) {
      const fake = fakeVideo({ networkState: 2, src: 'a.webm' });
      const seen = watch(loadMedia(fake.video, { timeoutMs }));
      expect(vi.getTimerCount()).toBe(0);
      await settle();
      expect(seen.done).toBe(false);
      fake.reach(2, 'loadeddata');
      await settle();
      expect(seen).toEqual({ done: true, value: true });
      nothingLeft(fake);
    }
  });

  test('load() only from NETWORK_EMPTY, and only with something to load', async () => {
    // Not started, with a src, a <source>: started.
    for (const given of [{ src: 'a.webm' }, { sources: ['a.webm'] }]) {
      const fake = fakeVideo(given);
      const seen = watch(loadMedia(fake.video));
      expect(fake.load).toHaveBeenCalledTimes(1);
      fake.reach(2, 'loadeddata');
      await settle();
      expect(seen).toEqual({ done: true, value: true });
      nothingLeft(fake);
    }
    // Running (idle, loading, selecting): never, as load() starts over.
    for (const networkState of [1, 2, 3]) {
      const fake = fakeVideo({ networkState, src: 'a.webm' });
      const seen = watch(loadMedia(fake.video, { timeoutMs: 10 }));
      await vi.advanceTimersByTimeAsync(10);
      expect(seen.done).toBe(true);
      expect(fake.load).not.toHaveBeenCalled();
    }
    // Nothing to load: not started; a src set during the wait starts it.
    const empty = fakeVideo();
    const seen = watch(loadMedia(empty.video, { timeoutMs: 10 }));
    await vi.advanceTimersByTimeAsync(10);
    expect(seen).toEqual({ done: true, value: false });
    expect(empty.load).not.toHaveBeenCalled();
    nothingLeft(empty);
  });
});
