// sameShown() (internal, for Program.showsAfter() and taktful's kept-loop
// check): two values of one channel compared as values, not as spelled.
import { describe, expect, test } from 'vitest';
import { createProgram, fromTo } from '../src/index.ts';
import {
  ABSENT_VALUE,
  parseValue,
  sameShown,
  type Value,
} from '../src/values.ts';

const read = (s: string) => parseValue(s, 'generic');

/** A plain object's `c` sampled half way through `from` to `to`. */
const mixed = (from: string, end: string, space?: 'srgb'): Value => {
  const program = createProgram();
  const o = { c: from };
  program.place(
    fromTo(o, { c: from }, {
      c: space ? { to: end, space } : end,
      duration: 100,
      ease: 'linear',
    } as never),
    { at: 0 }
  );
  const v = program.sample(50).get(o)?.get('c');
  if (!v || v === 'baseline') throw new Error('no sample');
  return v;
};

describe('sameShown', () => {
  test('a constant red, mixed in OKLab or sRGB, is red, #f00 and rgb(255, 0, 0); not blue', () => {
    for (const space of [undefined, 'srgb'] as const) {
      const red = mixed('red', 'red', space);
      for (const s of ['red', '#f00', 'rgb(255, 0, 0)', 'rgb(255 0 0)']) {
        expect(sameShown(red, read(s)), `${space} over ${s}`).toBe(true);
      }
      expect(sameShown(red, read('blue'))).toBe(false);
    }
  });

  test('absent and null are the same, and differ from the empty string and any value', () => {
    expect(sameShown(ABSENT_VALUE, null)).toBe(true);
    expect(sameShown(null, null)).toBe(true);
    const empty: Value = { type: 'discrete', v: '', text: '' };
    expect(sameShown(ABSENT_VALUE, empty)).toBe(false);
    expect(sameShown(null, empty)).toBe(false);
    expect(sameShown(null, read('0px'))).toBe(false);
  });

  test('lengths and numbers as values: 0, 0px and a zero term; precision as written', () => {
    expect(sameShown(read('0px'), { type: 'length', terms: {} })).toBe(true);
    expect(
      sameShown(read('10px'), { type: 'length', terms: { px: 10, em: 0 } })
    ).toBe(true);
    expect(sameShown(read('10px'), read('11px'))).toBe(false);
    expect(
      sameShown({ type: 'number', n: 1 }, { type: 'number', n: 1.00000001 })
    ).toBe(true);
    expect(sameShown({ type: 'number', n: 1 }, read('0.5'))).toBe(false);
  });

  test("values of different kinds can't be compared", () => {
    const written: Value = {
      type: 'discrete',
      v: '6e193002',
      text: '6e193002',
    };
    expect(sameShown(written, { type: 'number', n: 1 })).toBe(undefined);
    expect(sameShown(read('auto'), read('10px'))).toBe(undefined);
  });
});
