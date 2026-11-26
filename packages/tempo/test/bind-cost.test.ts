import { describe, expect, test } from 'vitest';
import { createProgram, to, type Program } from '../src/index.ts';
import { Reference } from './support/reference.ts';
import { formatValue } from '../src/values.ts';

// Binding `n` overlapping delayed captures on one channel (LETGO.md,
// "Follow-ups"). A capture reads only what ranks below its track, and a
// later placement ranks above every earlier one (§5.4.2, §5.4.3), so an
// append moves no stored capture. `place` used to drop every stored capture
// with a moment at or after the new entry, and the bind check then took the
// whole chain again: `n(n+1)/2` captures, about 3 s for 1000 tweens.

const lin = { ease: 'linear' } as const;

/** A program on one box, counting the captures its evaluator computes. */
function counted() {
  const box: { x: unknown } = { x: 0 };
  const program = createProgram();
  const count = { captures: 0 };
  const ev = program.core.evaluator;
  const onStore = ev.onStore!;
  ev.onStore = (P, part, rec) => {
    count.captures++;
    onStore(P, part, rec);
  };
  return { box, program, count };
}

/** A `to()` tween on x that starts long after it is placed. */
const late = (box: object, x: unknown) =>
  to(box, { x, duration: 10, delay: 1e9, ...lin } as never);

/** Every channel at T, on the library and on the reference evaluator. */
function both(program: Program, T: number) {
  const lib: Record<string, string> = {};
  for (const [, m] of program.sample(T))
    for (const [ch, v] of m)
      lib[ch] = v === 'baseline' ? 'baseline' : formatValue(v);
  const ref: Record<string, string> = {};
  for (const [chan, v] of new Reference(program.core).sample(T))
    ref[chan.name] = typeof v === 'symbol' ? 'baseline' : formatValue(v);
  return { lib, ref };
}

describe('binding overlapping delayed captures on one channel', () => {
  test('takes each capture once: n captures for n placements', () => {
    const n = 1000;
    const { box, program, count } = counted();
    for (let i = 0; i < n; i++) program.place(late(box, i + 1), { at: i });
    // The old code took n(n+1)/2 = 500500.
    expect(count.captures).toBe(n);
  });

  test('a refused bind in the chain costs nothing later', () => {
    const n = 500;
    const { box, program, count } = counted();
    for (let i = 0; i < n; i++) {
      program.place(late(box, i + 1), { at: i });
      if (i % 50 === 25)
        expect(() => program.place(late(box, 'red'), { at: i })).toThrow(
          /the captured value "[^"]*" does not match "red"/
        );
    }
    // The refused placement takes its own capture, and nothing else.
    expect(count.captures).toBe(n + 10);
    expect(program.core.entries.length).toBe(n);
  });

  test('frames match the reference evaluator, with controls and a refused bind', () => {
    const n = 40;
    const { box, program } = counted();
    const placed = [];
    for (let i = 0; i < n; i++) {
      placed.push(program.place(late(box, i + 1), { at: i }));
      if (i === 10)
        expect(() => program.place(late(box, 'red'), { at: i })).toThrow();
      if (i === 20) program.finish(placed[15]!, { at: i });
      if (i === 30) program.cancel(placed[25]!, { at: i });
    }
    // Writes in between, as a live build makes, then the frames.
    for (const T of [0, 5, n, 1e9, 1e9 + 1, 1e9 + 12.5, 1e9 + 27, 1e9 + 30])
      program.write(T);
    const times = [0, 1, 15, n, 1e9 - 1];
    for (let t = 1e9; t <= 1e9 + n + 12; t += 0.5) times.push(t);
    for (const T of [...times, ...[...times].reverse()]) {
      const { lib, ref } = both(program, T);
      expect(lib, `T=${T}`).toEqual(ref);
    }
    program.write(1e9 + n + 20);
    expect(box.x).toBe(n);
  });
});
