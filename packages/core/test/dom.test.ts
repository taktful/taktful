import { describe, expect, test, vi } from 'vitest';
import { detachedCopy, imagesDecoded, preloadImage } from '../src/dom.ts';

describe('preloadImage', () => {
  test('aborted already: false, and the decode it started is handled', async () => {
    // By hand, not vi.spyOn(): a spy itself attaches then() to a promise
    // its function returns.
    const decoding = new Promise<void>(() => {});
    let handled = false;
    const then = decoding.then.bind(decoding);
    decoding.then = ((...args: Parameters<typeof then>) => {
      handled = true;
      return then(...args);
    }) as typeof decoding.then;
    const { decode } = HTMLImageElement.prototype;
    HTMLImageElement.prototype.decode = () => decoding;
    try {
      const controller = new AbortController();
      controller.abort();
      expect(
        await preloadImage('https://x/a.png', { signal: controller.signal })
      ).toBe(false);
    } finally {
      HTMLImageElement.prototype.decode = decode;
    }
    // A rejection handler on it: a decode that fails later is not unhandled.
    expect(handled).toBe(true);
  });
});

// Issue 1, item 156: what a non-real-time seek waits for before it answers.
describe('imagesDecoded', () => {
  /**
   * An `<img>` with `src` (or none, for one in a `<picture>`), loaded or
   * not, whose decode() is `decode`. As in a browser, it is `complete` once
   * loaded or broken: `load()` and `break()` set that, then settle the
   * decode called last as the image does.
   */
  const image = (
    src: string | undefined,
    loaded: boolean,
    decode?: () => Promise<void>
  ) => {
    const img = document.createElement('img');
    if (src !== undefined) img.setAttribute('src', src);
    let state = loaded ? 'loaded' : 'loading';
    const decodes: { resolve: () => void; reject: (e: Error) => void }[] = [];
    Object.defineProperties(img, {
      complete: { get: () => state !== 'loading' },
      naturalWidth: { get: () => (state === 'loaded' ? 16 : 0) },
      decode: {
        value:
          decode ??
          (() =>
            new Promise<void>((resolve, reject) =>
              decodes.push({ resolve, reject })
            )),
      },
    });
    return Object.assign(img, {
      decodes,
      load() {
        state = 'loaded';
        decodes.at(-1)?.resolve();
      },
      break() {
        state = 'broken';
        decodes.at(-1)?.reject(new Error('broken'));
      },
      /** Loading again, as after a new source. */
      restart() {
        state = 'loading';
      },
    });
  };
  /** Lets decodes, the observer and the checks they start run. */
  const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

  test('nothing to wait for: no image, one without a source, one loaded, one skipped, an aborted signal', () => {
    const root = document.createElement('div');
    expect(imagesDecoded(root)).toBeUndefined();
    root.append(document.createElement('img'), image('https://x/a.png', true));
    expect(imagesDecoded(root)).toBeUndefined();
    root.append(image('https://x/b.png', false));
    expect(
      imagesDecoded(root, { skip: new Set(['https://x/b.png']) })
    ).toBeUndefined();
    expect(
      imagesDecoded(root, { signal: AbortSignal.abort() })
    ).toBeUndefined();
  });

  test('waits for a decode, in the root and in a shadow root inside it, and for a failure', async () => {
    const root = document.createElement('div');
    const a = image('https://x/a.png', false);
    const b = image('https://x/b.png', false);
    root.append(a);
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' }).append(b);
    root.append(host);
    let done: unknown[] | undefined;
    void imagesDecoded(root)!.then((left) => (done = left));
    await turn();
    a.load();
    await turn();
    expect(done).toBeUndefined();
    b.break();
    await turn();
    expect(done).toEqual([]);
  });

  test('an <img> in a <picture> whose <source> has the srcset is waited for', async () => {
    const root = document.createElement('div');
    const picture = document.createElement('picture');
    const source = document.createElement('source');
    source.setAttribute('srcset', 'https://x/a.png');
    const img = image(undefined, false);
    picture.append(source, img);
    root.append(picture);
    let done: unknown[] | undefined;
    void imagesDecoded(root)!.then((left) => (done = left));
    await turn();
    expect(done).toBeUndefined();
    img.load();
    await turn();
    expect(done).toEqual([]);
  });

  test('a source changed while it waits: the old decode rejecting does not end it, the new decode does', async () => {
    const root = document.createElement('div');
    const img = image('https://x/a.png', false);
    root.append(img);
    let done: unknown[] | undefined;
    void imagesDecoded(root)!.then((left) => (done = left));
    await turn();
    img.setAttribute('src', 'https://x/b.png');
    img.decodes[0]!.reject(new Error('source changed'));
    await turn();
    expect(done).toBeUndefined();
    expect(img.decodes).toHaveLength(2);
    img.load();
    await turn();
    expect(done).toEqual([]);
  });

  test('a decode that rejects before the image has loaded does not end the wait; its load does', async () => {
    const root = document.createElement('div');
    const img = image('https://x/a.png', false);
    root.append(img);
    let done: unknown[] | undefined;
    void imagesDecoded(root)!.then((left) => (done = left));
    await turn();
    img.decodes[0]!.reject(new Error('not loading yet'));
    await turn();
    expect(done).toBeUndefined();
    expect(img.decodes).toHaveLength(1);
    // Loaded, with its natural size: ready.
    img.load();
    img.dispatchEvent(new Event('load'));
    await turn();
    expect(done).toEqual([]);
  });

  test('an image removed while it waits is no longer waited for', async () => {
    const root = document.createElement('div');
    const img = image('https://x/a.png', false);
    root.append(img);
    let done: unknown[] | undefined;
    void imagesDecoded(root)!.then((left) => (done = left));
    await turn();
    expect(done).toBeUndefined();
    img.remove();
    await turn();
    expect(done).toEqual([]);
  });

  test('the signal ends it at once, with nothing left', async () => {
    const root = document.createElement('div');
    root.append(image('https://x/a.png', false));
    const controller = new AbortController();
    let done: unknown[] | undefined;
    void imagesDecoded(root, { signal: controller.signal })!.then(
      (left) => (done = left)
    );
    await turn();
    controller.abort();
    await turn();
    expect(done).toEqual([]);
  });

  test('a source that failed is settled only for that source: a new source on the same element is waited for', async () => {
    const root = document.createElement('div');
    const img = image('https://x/a.png', false);
    root.append(img, image('https://x/hung.png', false));
    let done: unknown[] | undefined;
    void imagesDecoded(root)!.then((left) => (done = left));
    await turn();
    img.break();
    await turn();
    img.restart();
    img.setAttribute('src', 'https://x/b.png');
    await turn();
    expect(img.decodes).toHaveLength(2);
    expect(done).toBeUndefined();
  });

  test('the observer is disconnected when the wait ends', async () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    try {
      const root = document.createElement('div');
      const img = image('https://x/a.png', false);
      root.append(img);
      const waiting = imagesDecoded(root)!;
      await turn();
      img.load();
      expect(await waiting).toEqual([]);
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      disconnect.mockRestore();
    }
  });

  test('the load and error listeners of a decode rejected before load are removed when the wait ends, and none are added after', async () => {
    const root = document.createElement('div');
    const early = image('https://x/a.png', false);
    const late = image('https://x/b.png', false);
    root.append(early, late);
    const added = (img: HTMLImageElement) => vi.spyOn(img, 'addEventListener');
    const removed = (img: HTMLImageElement) =>
      vi.spyOn(img, 'removeEventListener');
    const [earlyAdded, earlyRemoved, lateAdded] = [
      added(early),
      removed(early),
      added(late),
    ];
    const controller = new AbortController();
    const waiting = imagesDecoded(root, { signal: controller.signal })!;
    await turn();
    early.decodes[0]!.reject(new Error('not loading yet'));
    await turn();
    expect(earlyAdded.mock.calls.map(([type]) => type)).toEqual([
      'load',
      'error',
    ]);
    controller.abort();
    expect(await waiting).toEqual([]);
    expect(earlyRemoved.mock.calls.map(([type]) => type)).toEqual([
      'load',
      'error',
    ]);
    // A decode that rejects after the wait has ended adds nothing.
    late.decodes[0]!.reject(new Error('not loading yet'));
    await turn();
    expect(lateAdded).not.toHaveBeenCalled();
  });

  test('gives up after the timeout, with the sources still not decoded', async () => {
    vi.useFakeTimers();
    try {
      const root = document.createElement('div');
      const a = image('https://x/a.png', false);
      root.append(a, image('https://x/b.png', false));
      a.load();
      const waiting = imagesDecoded(root, { timeoutMs: 3000 })!;
      await vi.advanceTimersByTimeAsync(3000);
      expect(await waiting).toEqual([
        { source: 'https://x/b.png', image: expect.any(HTMLImageElement) },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('detachedCopy', () => {
  test('an <img> out of a <picture>: a copy with its attributes, out of the page', () => {
    const img = document.createElement('img');
    img.setAttribute('srcset', 'https://x/s.png 100w, https://x/b.png 4000w');
    img.setAttribute('sizes', '50px');
    img.setAttribute('loading', 'lazy');
    document.body.append(img);
    const copy = detachedCopy(img);
    expect(copy).not.toBe(img);
    expect(copy.isConnected).toBe(false);
    expect(copy.outerHTML).toBe(img.outerHTML);
  });

  test('an <img> in a <picture>: the same <img> in a copy of the <picture>', () => {
    const picture = document.createElement('picture');
    picture.innerHTML =
      '<source media="(max-width: 10px)" srcset="https://x/n.png"><source type="image/webp" srcset="https://x/w.webp"><img src="https://x/f.png">';
    document.body.append(picture);
    const img = picture.querySelector('img')!;
    const copy = detachedCopy(img);
    expect(copy.isConnected).toBe(false);
    expect(copy.parentElement).not.toBe(picture);
    expect(copy.parentElement?.outerHTML).toBe(picture.outerHTML);
    expect(copy.getAttribute('src')).toBe('https://x/f.png');
  });

  test("leaves out event handler attributes, so the page's handlers don't run for the copy", () => {
    const img = document.createElement('img');
    img.setAttribute('src', 'https://x/a.png');
    img.setAttribute('crossorigin', 'anonymous');
    img.setAttribute('onload', 'window.loads++');
    img.setAttribute('onerror', 'this.parentNode.remove()');
    document.body.append(img);
    const copy = detachedCopy(img);
    expect(copy.getAttributeNames().sort()).toEqual(['crossorigin', 'src']);
    expect(img.getAttribute('onload')).toBe('window.loads++');

    const picture = document.createElement('picture');
    picture.setAttribute('onclick', 'x()');
    picture.innerHTML =
      '<source srcset="https://x/w.webp" type="image/webp" onerror="x()"><img src="https://x/f.png" onload="x()">';
    document.body.append(picture);
    const inner = detachedCopy(picture.querySelector('img')!);
    expect(inner.parentElement?.outerHTML).toBe(
      '<picture><source srcset="https://x/w.webp" type="image/webp"><img src="https://x/f.png"></picture>'
    );
  });
});
