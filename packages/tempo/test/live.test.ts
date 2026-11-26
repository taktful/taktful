import { describe, test } from 'vitest';
import { rng } from './support/helpers.ts';
import { exportFrames } from './support/live.ts';
import { randomRun } from './support/live-run.ts';

// §6.3 and §6.4: a live player driven by a fake clock, with random commands
// between irregular frames, writes at every frame what export draws.

describe('live equals export, fuzzed (§6.3, §6.4)', () => {
  test('random commands between irregular frames, stalls and early stamps', () => {
    const r = rng(99);
    for (let n = 0; n < 300; n++) {
      const seed = Math.floor(r() * 1e9);
      const { run, load, targets } = randomRun(seed);
      for (const order of ['forward', 'shuffled'] as const) {
        const { expected, actual } = exportFrames(run, load, targets, order);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          throw new Error(`seed ${seed} ${order}`);
        }
      }
    }
  }, 60_000);
});
