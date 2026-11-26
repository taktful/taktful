import { describe, expect, it } from 'vitest';
import { describeTimings, measure, type Timing } from '../src/timing.ts';

const takes = (...timings: Timing[]) => {
  let i = 0;
  return () => Promise.resolve(timings[i++]!);
};
const near500 = (ms: number) => Math.abs(ms - 500) < 250;

describe('measure', () => {
  it('passes on the first attempt within the limits, and stops', async () => {
    const result = await measure(
      takes({ ms: 520, frameGap: 17 }, { ms: 9999, frameGap: 17 }),
      near500
    );
    expect(result).toEqual({
      passed: true,
      timings: [{ ms: 520, frameGap: 17 }],
    });
  });

  it('fails at once on a miss while frames kept coming', async () => {
    const result = await measure(
      takes({ ms: 100, frameGap: 17 }, { ms: 500, frameGap: 17 }),
      near500
    );
    expect(result.passed).toBe(false);
    expect(result.timings).toHaveLength(1);
  });

  it('measures again after a miss during a stall', async () => {
    const result = await measure(
      takes({ ms: 900, frameGap: 400 }, { ms: 510, frameGap: 17 }),
      near500
    );
    expect(result.passed).toBe(true);
    expect(result.timings).toHaveLength(2);
  });

  it('fails after three misses during stalls, with every attempt', async () => {
    const stalled = { ms: 900, frameGap: 400 };
    const result = await measure(
      takes(stalled, stalled, stalled, { ms: 500, frameGap: 17 }),
      near500
    );
    expect(result).toEqual({
      passed: false,
      timings: [stalled, stalled, stalled],
    });
    expect(describeTimings(result.timings)).toBe(
      '900 ms (longest frame gap 400 ms), 900 ms (longest frame gap 400 ms), 900 ms (longest frame gap 400 ms)'
    );
  });
});
