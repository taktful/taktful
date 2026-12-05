// Program.spentAt and Playback.spentAt (internal, for taktful's adapter):
// when a placement can show nothing more (§5.7, memory), Infinity while it
// can. The player drops spent placements by the same rule.
import { describe, expect, test } from 'vitest';
import { createPlayer, createProgram, fromTo, to } from '../src/index.ts';
import { FakeClock } from './support/fake-clock.ts';

const lin = { ease: 'linear' } as const;

describe('spentAt', () => {
  test('Program: its end with no fill or a backwards one; Infinity for a forward fill, a loop, a frozen value', () => {
    const program = createProgram();
    const t = { a: 0, b: 0, c: 0, d: 0, e: 0 };
    const none = program.place(
      to(t, { a: 1, duration: 100, fill: 'none', ...lin }),
      { at: 0 }
    );
    const backwards = program.place(
      fromTo(t, { b: 0 }, { b: 1, duration: 100, fill: 'backwards', ...lin }),
      { at: 50 }
    );
    const forwards = program.place(
      to(t, { c: 1, duration: 100, fill: 'forwards', ...lin }),
      { at: 50 }
    );
    const looping = program.place(
      to(t, { d: 1, duration: 100, iterations: Infinity, ...lin }),
      { at: 50 }
    );
    const frozen = program.place(to(t, { e: 1, duration: 100, ...lin }), {
      at: 50,
    });
    program.cancel(frozen, { at: 80 });
    expect(program.spentAt(none)).toBe(100);
    // Its end, give or take the ulps the quiet bounds add at an offset.
    expect(program.spentAt(backwards)).toBeCloseTo(150, 9);
    expect(program.spentAt(forwards)).toBe(Infinity);
    expect(program.spentAt(looping)).toBe(Infinity);
    expect(program.spentAt(frozen)).toBe(Infinity);
    // Released, it shows nothing from the release on.
    program.release(forwards, { at: 300 });
    expect(program.spentAt(forwards)).toBe(300);
  });

  test("Playback: the same, read from the player's placement", () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const t = { a: 0, c: 0 };
    const none = player.play(
      to(t, { a: 1, duration: 100, fill: 'none', ...lin })
    );
    const forwards = player.play(
      to(t, { c: 1, duration: 100, fill: 'forwards', ...lin })
    );
    expect(none.spentAt).toBe(none.at + 100);
    expect(forwards.spentAt).toBe(Infinity);
    player.dispose();
  });
});
