import { describe, expect, test, vi } from 'vitest';
import { timedAnimation } from '../src/animation.ts';

describe('timedAnimation', () => {
  test('progresses with time and finishes early on request', async () => {
    let now = 0;
    const animation = timedAnimation(1000, () => now);
    now = 250;
    expect(animation.progress()).toBe(0.25);
    animation.finish();
    expect(animation.progress()).toBe(1);
    await animation.finished;
  });

  test('resolves after its length', async () => {
    vi.useFakeTimers();
    const animation = timedAnimation(500);
    const done = vi.fn();
    void animation.finished.then(done);
    await vi.advanceTimersByTimeAsync(499);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalled();
    expect(animation.progress()).toBe(1);
    vi.useRealTimers();
  });

  test('longer than a timer can wait, it does not end at once', async () => {
    vi.useFakeTimers();
    const animation = timedAnimation(2 ** 31);
    const done = vi.fn();
    void animation.finished.then(done);
    await vi.advanceTimersByTimeAsync(10);
    expect(done).not.toHaveBeenCalled();
    expect(animation.progress()).toBeLessThan(1);
    animation.finish();
    await animation.finished;
    vi.useRealTimers();
  });

  test('a length that is not a number is finished at once', async () => {
    const animation = timedAnimation(Number.NaN);
    expect(animation.progress()).toBe(1);
    await animation.finished;
  });

  test('a zero length is already finished', async () => {
    const animation = timedAnimation(0);
    expect(animation.progress()).toBe(1);
    await animation.finished;
  });
});
