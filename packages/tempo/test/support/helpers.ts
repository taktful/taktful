import { expect } from 'vitest';
import type { Program, Sample } from '../../src/program.ts';
import { formatValue, numberOf } from '../../src/values.ts';

/** The number a channel shows at T, or the string 'baseline'. */
export function value(
  program: Program,
  T: number,
  target: object,
  channel: string
): number | 'baseline' | undefined {
  const v = program.sample(T).get(target)?.get(channel);
  if (v === undefined || v === 'baseline') return v;
  return numberOf(v);
}

/** A sample as plain strings, for equality across evaluators and seek orders. */
export function flat(sample: Sample): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  const ids = new Map<object, number>();
  for (const [target, m] of sample) {
    if (!ids.has(target)) ids.set(target, i++);
    for (const [ch, v] of m) {
      out[`${ids.get(target)}:${ch}`] =
        v === 'baseline' ? 'baseline' : formatValue(v);
    }
  }
  return out;
}

export function close(actual: unknown, expected: number, digits = 9): void {
  expect(typeof actual).toBe('number');
  expect(actual as number).toBeCloseTo(expected, digits);
}

/** Every permutation-ish order: forward, backward, shuffled with a seed. */
export function orders<T>(items: readonly T[], seed = 1): T[][] {
  const shuffled = [...items];
  let a = seed;
  for (let i = shuffled.length - 1; i > 0; i--) {
    a = (a * 1103515245 + 12345) % 2147483648;
    const j = a % (i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return [[...items], [...items].reverse(), shuffled, [...items, ...items]];
}

/** A small seeded random generator for fuzz tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Counts the entries `indexOf` and `lastIndexOf` visit in `arrays` until
 * `restore()`: the position found from the side searched, or the whole
 * length on a miss.
 */
export function countSearches(arrays: Set<unknown[]>) {
  const original = {
    indexOf: Array.prototype.indexOf,
    lastIndexOf: Array.prototype.lastIndexOf,
  };
  let visited = 0;
  for (const method of ['indexOf', 'lastIndexOf'] as const) {
    Array.prototype[method] = function (
      this: unknown[],
      item: unknown,
      ...rest: [number?]
    ) {
      const i = original[method].call(this, item, ...rest);
      if (arrays.has(this)) {
        visited +=
          i < 0 ? this.length : method === 'indexOf' ? i + 1 : this.length - i;
      }
      return i;
    };
  }
  return {
    get visited() {
      return visited;
    },
    restore() {
      Object.assign(Array.prototype, original);
    },
  };
}
