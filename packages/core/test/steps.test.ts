import { describe, expect, test } from 'vitest';
import { resolveTargetStep } from '../src/steps.ts';

describe('resolveTargetStep', () => {
  // The table under playAction() in the OGraf spec, row by row.
  test.each([
    [undefined, 1, undefined, undefined, 0],
    [undefined, 1, 0, undefined, 0],
    [undefined, 1, undefined, 1, 0],
    [undefined, 2, 1, 2, 1],
    [0, 2, 1, undefined, 1],
    [0, 3, undefined, 2, 2],
    [2, 3, 1, undefined, 1],
    [2, 3, undefined, -2, 0],
    [0, 1, undefined, 1, undefined],
  ] as const)(
    'current %s, stepCount %s, goto %s, delta %s -> %s',
    (current, stepCount, goto, delta, expected) => {
      expect(resolveTargetStep(current, stepCount, { goto, delta })).toBe(
        expected
      );
    }
  );

  test('no params means delta 1', () => {
    expect(resolveTargetStep(undefined, 1)).toBe(0);
    expect(resolveTargetStep(0, 1, {})).toBe(undefined);
  });

  test('stepCount 0 always ends', () => {
    expect(resolveTargetStep(undefined, 0)).toBe(undefined);
  });

  test('stepCount -1 never ends', () => {
    expect(resolveTargetStep(41, -1)).toBe(42);
    expect(resolveTargetStep(undefined, -1, { goto: 1000 })).toBe(1000);
  });

  test('negative targets clamp to 0', () => {
    expect(resolveTargetStep(0, 3, { delta: -5 })).toBe(0);
    // From the start state too: delta 0 or below takes the graphic to step
    // 0, on air, as delta 1 does.
    expect(resolveTargetStep(undefined, 3, { delta: 0 })).toBe(0);
    expect(resolveTargetStep(undefined, 3, { delta: -1 })).toBe(0);
  });

  test('a negative goto falls back to delta', () => {
    expect(resolveTargetStep(0, 3, { goto: -1 })).toBe(1);
  });

  test('a goto or delta that is not an integer number counts as left out', () => {
    const odd = (params: object) =>
      resolveTargetStep(1, 5, params as { goto?: number; delta?: number });
    expect(odd({ goto: '3' })).toBe(2);
    expect(odd({ goto: 1.5 })).toBe(2);
    expect(odd({ delta: '-1' })).toBe(2);
    expect(odd({ delta: 0.5 })).toBe(2);
  });
});
