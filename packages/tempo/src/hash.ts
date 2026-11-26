import { buildError } from './errors.ts';

/**
 * The seeded hash every seeded helper uses (§5.3.5), in [0, 1): Mulberry32
 * read at a position instead of in sequence. The state is
 * `seed + (i + 1)·0x6d2b79f5 + j·0x9e3779b1` as a uint32, with `seed` taken
 * as a uint32 and `i` and `j` as int32 first (`| 0`: a fraction truncates
 * toward zero, an integer is taken modulo 2³²); then Mulberry32's output
 * step. `hash(seed, k)` is the `k`th number (from 0) stagger's
 * `from: 'random'` draws for `seed`. A non-finite argument throws.
 */
export function hash(seed: number, i = 0, j = 0): number {
  if (!Number.isFinite(seed) || !Number.isFinite(i) || !Number.isFinite(j)) {
    // A string that reads as a number is named as a string, a bigint with
    // its n, and what JSON cannot show (a cyclic object) by its type alone.
    const shown = (v: unknown) => {
      if (typeof v === 'number') return String(v);
      if (typeof v === 'bigint') return `bigint ${v}n`;
      try {
        return `${typeof v} ${JSON.stringify(v) ?? String(v)}`;
      } catch {
        return typeof v;
      }
    };
    throw buildError(
      `hash: seed, i and j must be finite numbers, got ${shown(seed)}, ${shown(i)} and ${shown(j)}`
    );
  }
  let t =
    ((seed >>> 0) +
      Math.imul((i | 0) + 1, 0x6d2b79f5) +
      Math.imul(j | 0, 0x9e3779b1)) >>>
    0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
