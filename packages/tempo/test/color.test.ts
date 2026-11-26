import { describe, expect, test } from 'vitest';
import { parseColor } from '../src/color.ts';
import { tokenize } from '../src/values.ts';

// CSS takes exactly three components before an optional `/ alpha` in the
// space-separated syntax: Chromium 115 and 158 refuse `rgb(1 2 3 4)` and
// `rgb(1 2 / 3)` for every colour function (tokenizer perf review, Fable).
const FUNCTIONS = [
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
];

describe('a colour function takes three components, then an alpha after /', () => {
  test.each(FUNCTIONS)('%s', (fn) => {
    expect(parseColor(`${fn}(10 20 30)`)).not.toBeNull();
    expect(parseColor(`${fn}(10 20 30 / 0.5)`)?.alpha).toBe(0.5);
    expect(parseColor(`${fn}(10 20 30 0.5)`)).toBeNull();
    expect(parseColor(`${fn}(10 20 30 none)`)).toBeNull();
    expect(parseColor(`${fn}(10 20 / 0.5)`)).toBeNull();
    expect(parseColor(`${fn}(10 20 30 0.5 / 0.5)`)).toBeNull();
  });

  test('color() takes a space and three components', () => {
    expect(parseColor('color(srgb 0.1 0.2 0.3 / 0.5)')?.alpha).toBe(0.5);
    expect(parseColor('color(srgb 0.1 0.2 0.3 0.5)')).toBeNull();
    expect(parseColor('color(srgb 0.1 0.2 / 0.5)')).toBeNull();
  });

  test('the comma syntax still takes a fourth argument as alpha', () => {
    expect(parseColor('rgb(1, 2, 3, 0.5)')?.alpha).toBe(0.5);
    expect(parseColor('hsla(1, 2%, 3%, 0.5)')?.alpha).toBe(0.5);
  });

  test('in a structured value, rgb(1 2 3 4) is no colour', () => {
    expect(tokenize('0 0 2px rgb(1 2 3 4)').some((t) => t.k === 'color')).toBe(
      false
    );
    expect(
      tokenize('0 0 2px rgb(1 2 3 / 4)').some((t) => t.k === 'color')
    ).toBe(true);
  });
});
