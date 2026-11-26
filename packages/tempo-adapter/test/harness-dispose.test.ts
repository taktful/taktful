// The on-air harness (support/harness.ts) disposes every graphic a test made
// after it, and lets go of a dispose that hangs: one that fails or hangs is
// reported with a warning, not swallowed. Each case makes a graphic whose
// dispose() fails or hangs; the next test reads what the harness's
// afterEach warned, and disposes it for real.
import { expect, test, vi } from 'vitest';
import { hosts, makeGraphic } from './support/harness.ts';

/** What console.warn was called with (mock state does not outlive a test). */
const warned: unknown[][] = [];
vi.spyOn(console, 'warn').mockImplementation((...args) => {
  warned.push(args);
});
let dispose: (() => Promise<unknown>) | undefined;

/** A graphic whose dispose() is `broken` until the next test. */
function breaking(broken: () => Promise<never>) {
  const { graphic, host } = makeGraphic();
  hosts.push(host);
  dispose = graphic.dispose.bind(graphic);
  graphic.dispose = broken;
  warned.length = 0;
}

const disposeForReal = () => dispose!();

test('a dispose that fails', () => {
  breaking(() => Promise.reject(new Error('broken dispose')));
});

test('is reported', async () => {
  expect(warned).toEqual([
    [
      `The harness's dispose() of "tempo-test" failed:`,
      expect.objectContaining({ message: 'broken dispose' }),
    ],
  ]);
  await disposeForReal();
});

test('a dispose that hangs', () => {
  breaking(() => new Promise<never>(() => undefined));
});

test('is reported, and let go', async () => {
  expect(warned).toEqual([
    [
      `The harness's dispose() of "tempo-test" did not settle within a second; let go`,
    ],
  ]);
  await disposeForReal();
});
