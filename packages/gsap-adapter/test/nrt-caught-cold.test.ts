import { gsap } from 'gsap';
import { expect, test, vi } from 'vitest';
import { timelineParts } from '../src/gsap.ts';
import { scored, withoutRepair } from './failed-load.ts';

withoutRepair();

/**
 * How often GSAP is put back after a hook that catches its error (item 377).
 * A file of its own: GSAP's reverting flag is undefined until something first
 * sets it, and 0 from then on, so only the first repair on a page shows
 * whether the two are taken as the same.
 */
vi.hoisted(() => vi.stubGlobal('requestAnimationFrame', () => 0));
const flag = () =>
  (gsap.core as unknown as { reverting(): unknown }).reverting();

test('without the repair of revert(), GSAP is put back only after the hook that left it broken', () => {
  const { around, hook } = timelineParts;
  expect(flag()).toBeUndefined();
  around!(() => {
    hook!(() => {
      try {
        gsap
          .timeline({ paused: true })
          .from(scored('setter'), { score: 10, duration: 0.2, lazy: false })
          .progress(0.5);
      } catch {
        expect(flag()).toBeTruthy();
      }
    });
    expect(flag()).toBe(0);
    // What puts the flag back calls it.
    const revert = vi.spyOn(gsap.core.Animation.prototype, 'revert');
    for (let i = 0; i < 10; i++) hook!(() => {});
    expect(revert).not.toHaveBeenCalled();
    revert.mockRestore();
  });
});
