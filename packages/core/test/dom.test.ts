import { describe, expect, test } from 'vitest';
import { preloadImage } from '../src/dom.ts';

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
