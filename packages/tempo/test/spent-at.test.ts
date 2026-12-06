// Program.spentAt and Playback.spentAt (internal, for taktful's adapter):
// when a placement can show nothing more (§5.7, memory), Infinity while it
// can. The player drops spent placements by the same rule.
import { describe, expect, test } from 'vitest';
import {
  at,
  createPlayer,
  createProgram,
  fromTo,
  loop,
  reverse,
  to,
  warp,
} from '../src/index.ts';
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

  test('Program.showsAfter: true when it changes a value just after the time; false while quiet then (ended, before its start, in a gap, cancelled or released), or writing what is there anyway', () => {
    const program = createProgram();
    const t = {
      a: 0,
      b: 0,
      c: 0,
      d: 0,
      e: 0,
      f: 0,
      g: 0,
      h: 0,
      i: 0,
      j: 0,
      k: 0,
      l: 0,
      m: 1,
      n: 0,
    };
    type K = keyof typeof t;
    const once600 = (k: K) =>
      fromTo(t, { [k]: 0 }, { [k]: 1, duration: 600, fill: 'none', ...lin });
    // Placed at 10, ending at 610: spentAt() is 610.0000000000002.
    const once = program.place(once600('a'), { at: 10 });
    const thrice = program.place(
      fromTo(
        t,
        { b: 0 },
        { b: 1, duration: 200, iterations: 3, fill: 'none', ...lin }
      ),
      { at: 10 }
    );
    const later = program.place(
      fromTo(t, { c: 0 }, { c: 1, duration: 601, fill: 'none', ...lin }),
      { at: 10 }
    );
    const forwards = program.place(
      to(t, { d: 1, duration: 100, fill: 'forwards', ...lin }),
      { at: 10 }
    );
    const looping = program.place(
      to(t, { e: 1, duration: 100, iterations: Infinity, ...lin }),
      { at: 10 }
    );
    const delayed = program.place(
      to(t, { f: 1, delay: 700, duration: 100, fill: 'none', ...lin }),
      { at: 10 }
    );
    // Round 3 (Sol, Opus): lasting 10 ms, its bound is 610.0000000000006.
    const cut = program.place(reverse(at(-590, once600('g'))), { at: 10 });
    let nested = once600('h');
    for (let n = 0; n < 20; n++) nested = reverse(nested);
    const reversed = program.place(nested, { at: 10 });
    // Round 4 (Sol): an endless loop whose tween is cut away, never drawing;
    // an endless loop in its gap; one cancelled while quiet; a 1 -> 1 tween
    // over a base of 1, beside a 0 -> 1 one over a base of 0.
    const empty = program.place(loop(at(-700, once600('i')), { gap: 100 }), {
      at: 10,
    });
    const gapped = program.place(
      loop(fromTo(t, { j: 0 }, { j: 1, duration: 100, fill: 'none', ...lin }), {
        gap: 1000,
      }),
      { at: 10 }
    );
    const cancelled = program.place(
      to(t, { k: 1, delay: 500, duration: 100, ...lin }),
      { at: 10 }
    );
    const rising = program.place(
      fromTo(t, { l: 0 }, { l: 1, duration: 600, fill: 'none', ...lin }),
      { at: 10 }
    );
    const level = program.place(
      fromTo(t, { m: 1 }, { m: 1, duration: 600, fill: 'none', ...lin }),
      { at: 10 }
    );
    const warped = program.place(warp(once600('n'), 600, 'inOutCubic'), {
      at: 10,
    });
    program.cancel(cancelled, { at: 100 });
    for (const p of [once, thrice, reversed]) {
      expect(program.showsAfter(p, 609)).toBe(true);
      expect(program.showsAfter(p, 610)).toBe(false);
      expect(program.showsAfter(p, 1000)).toBe(false);
    }
    expect(program.showsAfter(cut, 15)).toBe(true);
    expect(program.showsAfter(cut, 110)).toBe(false);
    expect(program.showsAfter(later, 610)).toBe(true);
    expect(program.showsAfter(later, 611)).toBe(false);
    expect(program.showsAfter(forwards, 10_000)).toBe(true);
    expect(program.showsAfter(looping, 10_000.5)).toBe(true);
    // Quiet just after the time, though it shows again later.
    expect(program.showsAfter(delayed, 610)).toBe(false);
    expect(program.showsAfter(delayed, 750)).toBe(true);
    expect(program.showsAfter(empty, 110)).toBe(false);
    expect(program.showsAfter(empty, 10_000)).toBe(false);
    expect(program.showsAfter(gapped, 50)).toBe(true);
    expect(program.showsAfter(gapped, 500)).toBe(false);
    expect(program.showsAfter(cancelled, 110)).toBe(false);
    expect(program.showsAfter(rising, 110)).toBe(true);
    expect(program.showsAfter(level, 110)).toBe(false);
    // tempo draws this warp one double past its end, at its end value: it
    // changes the value there, so it counts as showing (round 4, Opus).
    expect(program.showsAfter(warped, 610)).toBe(true);
    // Released, it shows nothing from the release on.
    program.release(forwards, { at: 1300 });
    expect(program.showsAfter(forwards, 1299)).toBe(true);
    expect(program.showsAfter(forwards, 1300)).toBe(false);
  });
});
