import { gsap } from 'gsap';
import { describe, expect, test } from 'vitest';
import { timelineHandle } from '../src/gsap.ts';

/**
 * What GSAP's `then()` does, in the installed version, for a timeline the
 * adapter waits on with its own `then()` (timelineHandle()). GSAP keeps one
 * pending resolver per animation (`_prom`), and each new `then()` chains the
 * one before it (`prevProm`), so every waiter settles, oldest first.
 */

type Timeline = gsap.core.Timeline;

const frames = (n: number) =>
  new Promise((resolve) => setTimeout(resolve, n * 20));

/** Whether `promise` has settled, after the microtasks queued so far. */
const settled = (promise: Promise<unknown>) =>
  Promise.race([
    promise.then(
      () => true,
      () => true
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
  ]);

const timeline = (duration = 0.1): Timeline =>
  gsap.timeline().to({ v: 0 }, { v: 1, duration, ease: 'none' });

describe("GSAP's then()", () => {
  test('several waiters on one timeline all settle, oldest first', async () => {
    const tl = timeline();
    const order: number[] = [];
    const waiters = [0, 1, 2, 3].map((i) =>
      tl.then(() => {
        order.push(i);
      })
    );
    const awaited = (async () => {
      await tl;
      order.push(4);
    })();
    await Promise.all([...waiters, awaited]);
    expect(order).toEqual([0, 1, 2, 3, 4]);
  });

  test("a builder's then() alongside the adapter's: both settle", async () => {
    // The builder's comes first, as one made in a hook would.
    const tl = timeline();
    const builder = tl.then(() => 'builder');
    const handle = timelineHandle(tl);
    await expect(builder).resolves.toBe('builder');
    await expect(handle.finished).resolves.toBeUndefined();
  });

  test("a builder's then() after the handover: both settle", async () => {
    const tl = timeline();
    const handle = timelineHandle(tl);
    const builder = tl.then(() => 'builder');
    await expect(handle.finished).resolves.toBeUndefined();
    await expect(builder).resolves.toBe('builder');
  });

  test('both settle when the adapter finishes the timeline early', async () => {
    const tl = timeline(10);
    const builder = tl.then(() => 'builder');
    const handle = timelineHandle(tl);
    handle.finish();
    expect(await settled(builder)).toBe(true);
    expect(await settled(handle.finished)).toBe(true);
  });

  test('then() after the timeline finished resolves at once', async () => {
    const tl = timeline(0.05);
    await tl.then();
    expect(await settled(tl.then())).toBe(true);
    const handle = timelineHandle(tl);
    expect(await settled(handle.finished)).toBe(true);
  });

  test('a restarted timeline settles new waiters at its new end', async () => {
    const tl = timeline(0.05);
    await tl.then();
    // Slowed down to 10 s and ended by hand, so a stall after the restart
    // can't end it before the first check.
    tl.duration(10).restart();
    const again = tl.then(() => 'again');
    expect(await settled(again)).toBe(false);
    tl.totalProgress(1);
    expect(await settled(again)).toBe(true);
    await expect(again).resolves.toBe('again');
  });

  test('then() pending at a kill() never settles', async () => {
    // 10 s, so a stall can't end it before the kill(). Back to 100 ms just
    // before that, so it would end in the wait below if it still ran.
    const tl = timeline(10);
    const builder = tl.then();
    const handle = timelineHandle(tl);
    await frames(1);
    tl.duration(0.1);
    tl.kill();
    await frames(10);
    expect(await settled(builder)).toBe(false);
    expect(await settled(handle.finished)).toBe(false);
    // Nor does one made after the kill.
    expect(await settled(tl.then())).toBe(false);
  });

  test('then() on a timeline killed after its end resolves at once', async () => {
    const tl = timeline(0.05);
    await tl.then();
    tl.kill();
    expect(await settled(tl.then())).toBe(true);
  });

  test('then() pending at a revert() never settles', async () => {
    // 10 s, so a stall can't end it before the revert(). Back to 100 ms just
    // before that, so it would end in the wait below if it still ran.
    const tl = timeline(10);
    const builder = tl.then();
    const handle = timelineHandle(tl);
    await frames(1);
    tl.duration(0.1);
    tl.revert();
    await frames(10);
    expect(await settled(builder)).toBe(false);
    expect(await settled(handle.finished)).toBe(false);
  });

  test('then() on a timeline reverted after its end never settles', async () => {
    // revert() puts the playhead back before the start.
    const tl = timeline(0.05);
    await tl.then();
    tl.revert();
    await frames(5);
    expect(await settled(tl.then())).toBe(false);
  });

  test("a builder's then() callback that throws stops the adapter's", async () => {
    // As a throwing onComplete does: the error leaves through the render,
    // here finish(), and the waiters after it stay pending. GSAP also
    // leaves the timeline's then() unset; the adapter puts it back.
    const throwing = () => {
      const tl = timeline(10);
      tl.then(() => {
        throw new Error('builder');
      });
      return tl;
    };
    const alone = throwing();
    expect(() => alone.totalProgress(1)).toThrow('builder');
    expect(alone.then).toBeNull();
    const tl = throwing();
    const handle = timelineHandle(tl);
    expect(() => handle.finish()).toThrow('builder');
    expect(await settled(handle.finished)).toBe(false);
    expect(tl.then).toBeTypeOf('function');
  });
});
