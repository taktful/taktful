import { describe, expect, test } from 'vitest';
import {
  acceptsValue,
  createPlayer,
  createProgram,
  drawTarget,
  marker,
  par,
  set,
  TempoError,
  to,
  type Animation,
  type Mark,
  type Placed,
  type Playback,
  type Player,
  type Program,
  type ResetHandle,
} from '../src/index.ts';
import type { Channel } from '../src/channels.ts';
import type { Placement } from '../src/model.ts';
import { FakeClock } from './support/fake-clock.ts';

// Issue 1, item 215: a write run from user code inside a write (a setter,
// a getter, isConnected) moves neither the version nor the generation when
// it succeeds, and the outer write's record used to make the next write at
// the outer time skip. A write skips, or writes over the touched targets
// only, only over the record a clean write left; a touched-only write that
// sees a command run while it samples writes in full instead.

function counted(onSet?: () => void) {
  let sets = 0;
  const t = {
    v: 0,
    get x() {
      return this.v;
    },
    set x(v: number) {
      sets++;
      onSet?.();
      this.v = v;
    },
  };
  return { t, sets: () => sets };
}

describe('a write run from a setter: the next write at the outer time (item 215)', () => {
  test('a nested write that succeeds: the target it left at its own time is written at the next write', () => {
    // B is written before A; A's setter writes the program at 100.
    const b = { q: 0 };
    const draws: number[][] = [];
    const program = createProgram({ draw: (time) => draws.push([time, b.q]) });
    let nest = false;
    const { t: a } = counted(() => {
      if (nest) {
        nest = false;
        program.write(100);
      }
    });
    program.place(to(b, { q: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.place(to(a, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.write(50);
    nest = true;
    program.write(150);
    // B is still at the nested write's time: it was written before A.
    expect([a.v, b.q]).toEqual([0.15, 0.1]);
    expect(draws.at(-1)).toEqual([150, 0.1]);
    expect(program.check()).toEqual([]);
    program.write(150);
    expect([a.v, b.q]).toEqual([0.15, 0.15]);
    expect(program.check()).toEqual([]);
  });

  test('a place() from a setter, of an entry already running at the write time: the next write writes it', () => {
    const program = createProgram();
    const c = { y: 0 };
    let place = false;
    const { t: a } = counted(() => {
      if (place) {
        place = false;
        program.place(to(c, { y: 1, duration: 100, ease: 'linear' }), {
          at: 100,
        });
      }
    });
    program.place(to(a, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.write(50);
    place = true;
    program.write(150);
    expect(c.y).toBe(0);
    program.write(150);
    expect(c.y).toBe(0.5);
    expect(program.check()).toEqual([]);
  });

  test('after the write that follows, writes at the same time skip again', () => {
    const program = createProgram();
    const b = counted();
    let nest = false;
    const a = counted(() => {
      if (nest) {
        nest = false;
        program.write(100);
      }
    });
    program.place(to(b.t, { x: 1, duration: 1000, ease: 'linear' }), {
      at: 0,
    });
    program.place(to(a.t, { x: 1, duration: 1000, ease: 'linear' }), {
      at: 0,
    });
    program.write(50);
    nest = true;
    program.write(150);
    program.write(150);
    const n = a.sets() + b.sets();
    program.write(150);
    expect(a.sets() + b.sets()).toBe(n);
    expect(program.core.visited).toBe(0);
  });
});

describe('ordinary writes are not rewritten (item 215)', () => {
  test('a second write at the same time writes nothing and visits nothing', () => {
    const program = createProgram();
    const { t, sets } = counted();
    program.place(to(t, { x: 1, duration: 1000, ease: 'linear' }), { at: 0 });
    program.write(100);
    const n = sets();
    program.write(100);
    expect(sets()).toBe(n);
    expect(program.core.visited).toBe(0);
  });

  test('a place at the written time is written over the touched targets only', () => {
    const program = createProgram();
    const a = counted();
    const b = counted();
    program.place(to(a.t, { x: 1, duration: 1000, ease: 'linear' }), {
      at: 0,
    });
    program.write(100);
    program.place(to(b.t, { x: 1, duration: 1000, ease: 'linear' }), {
      at: 100,
    });
    program.write(100);
    expect(program.core.visited).toBe(1);
    expect(a.sets()).toBe(1);
  });

  test('frames at rest after a tween ends call no writer (the steady skip, item 183)', () => {
    const program = createProgram();
    const { t, sets } = counted();
    program.place(to(t, { x: 1, duration: 100, ease: 'linear' }), { at: 0 });
    program.write(200);
    const n = sets();
    for (let T = 210; T < 300; T += 10) program.write(T);
    expect(sets()).toBe(n);
  });
});

// The nested write runs from an element's isConnected getter while the
// outer write samples the touched targets only: the element's entry was
// placed at the written time.
type Mode = 'throws before it assigns' | 'assigns and throws' | 'succeeds';

function sampling(mode: Mode) {
  const draws: { time: number; value: number }[] = [];
  let value = 0;
  let armed = false;
  let arm = false;
  let sets = 0;
  const program = createProgram({
    draw(time) {
      draws.push({ time, value });
    },
  });
  const b = {
    get x() {
      return value;
    },
    set x(v: number) {
      sets++;
      if (armed) {
        armed = false;
        if (mode === 'assigns and throws') value = v;
        if (mode !== 'succeeds') throw new Error('nested');
      }
      value = v;
    },
  };
  const el = document.createElement('div');
  el.setAttribute('data-x', '0');
  document.body.append(el);
  Object.defineProperty(el, 'isConnected', {
    get() {
      if (arm) {
        arm = false;
        armed = true;
        try {
          program.write(100);
        } catch {
          // swallowed
        }
      }
      return document.body.contains(el);
    },
  });
  return {
    program,
    b,
    el,
    draws,
    value: () => value,
    sets: () => sets,
    arm: () => {
      arm = true;
    },
  };
}

describe('a write run from user code while a write samples the touched targets only (item 215)', () => {
  for (const mode of [
    'throws before it assigns',
    'assigns and throws',
    'succeeds',
  ] as Mode[]) {
    test(`the nested setter ${mode}: every target is at the outer time once the outer write returns, and drawn so`, () => {
      const s = sampling(mode);
      try {
        s.program.place(to(s.b, { x: 1, duration: 1000, ease: 'linear' }), {
          at: 0,
        });
        s.program.write(150);
        expect(s.value()).toBe(0.15);
        s.program.place(
          to(s.el, { 'attr:data-x': 1, duration: 1000, ease: 'linear' }),
          { at: 150 }
        );
        s.draws.length = 0;
        s.arm();
        s.program.write(150);
        expect(s.value()).toBe(0.15);
        expect(s.draws.at(-1)).toEqual({ time: 150, value: 0.15 });
        expect(s.program.check()).toEqual([]);
        // The write after it is a full one (the last was not clean), then
        // writes at the same time skip.
        s.program.write(150);
        expect(s.value()).toBe(0.15);
        const n = s.sets();
        s.program.write(150);
        expect(s.sets()).toBe(n);
        expect(s.program.core.visited).toBe(0);
      } finally {
        s.el.remove();
      }
    });
  }
});

// A setter can assign before it runs the command (item 228).
describe('a setter that assigns first', () => {
  const linear = { duration: 1000, ease: 'linear' } as const;

  function target() {
    let value = 0;
    const b = {
      after: undefined as (() => void) | undefined,
      sets: 0,
      get x() {
        return value;
      },
      set x(v: number) {
        b.sets++;
        value = v;
        b.after?.();
      },
    };
    return b;
  }

  test.each(['write', 'place', 'restore'])(
    'the next write at the same time corrects the property after a nested %s',
    (command) => {
      const program = createProgram();
      const a = { x: 0 };
      const b = target();
      const c = { x: 0 };
      program.place(to(a, { x: 1, ...linear }), { at: 0 });
      program.place(to(b, { x: 1, ...linear }), { at: 0 });
      program.write(100);
      b.after = () => {
        b.after = undefined;
        if (command === 'write') program.write(350);
        else if (command === 'place')
          program.place(to(c, { x: 1, ...linear }), { at: 250 });
        else program.restore();
      };
      program.write(300);
      const inner = command === 'write' ? 0.35 : command === 'place' ? 0.25 : 0;
      expect([a.x, b.x]).toEqual([inner, inner]);
      program.write(300);
      expect([a.x, b.x]).toEqual([0.3, 0.3]);
      if (command === 'place') expect(c.x).toBe(0.05);
      expect(program.check()).toEqual([]);
      const sets = b.sets;
      program.write(300);
      expect(b.sets).toBe(sets);
      expect(program.core.visited).toBe(0);
    }
  );

  test('a setter that always writes at the same time keeps the skip', () => {
    const program = createProgram();
    const b = target();
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    b.after = () => program.write(300);
    program.write(300);
    const sets = b.sets;
    program.write(300);
    program.write(300);
    expect(b.sets).toBe(sets);
    expect(program.core.visited).toBe(0);
    expect(program.check()).toEqual([]);
  });

  test('a setter that always writes at another time keeps changing the value', () => {
    const program = createProgram();
    const b = target();
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    b.after = () => {
      if (b.x === 0.3) program.write(350);
    };
    for (let i = 0; i < 2; i++) {
      const sets = b.sets;
      program.write(300);
      expect(b.sets - sets).toBe(2);
      expect(program.check()).toEqual([
        { target: b, channel: 'prop:x', expected: 0.3, actual: 0.35 },
      ]);
    }
  });

  test.each(['not yet placed', 'released'])(
    'a put-back keeps the record of a write from its setter (%s)',
    (kind) => {
      const program = createProgram();
      const b = target();
      program.place(to(b, { x: 1, ...linear, fill: 'none' }), { at: 500 });
      program.write(700);
      b.after = () => {
        b.after = undefined;
        program.write(600);
      };
      const time = kind === 'released' ? 1600 : 100;
      program.write(time);
      expect(b.x).toBe(0.1);
      program.write(time);
      expect(b.x).toBe(0);
      expect(program.check()).toEqual([]);
    }
  );
});

describe('a put-back whose setter writes before it assigns (item 228)', () => {
  test.each([100, 1600])(
    'the next write at the inner time puts it right (outer write at %s)',
    (outer) => {
      const program = createProgram();
      let value = 0;
      let armed = false;
      const b = {
        get x() {
          return value;
        },
        set x(n: number) {
          if (armed) {
            armed = false;
            program.write(600);
          }
          value = n;
        },
      };
      program.place(
        to(b, { x: 1, duration: 1000, ease: 'linear', fill: 'none' }),
        { at: 500 }
      );
      program.write(700);
      expect(b.x).toBe(0.2);
      armed = true;
      // The put-back to the baseline runs a write at 600, then assigns 0.
      program.write(outer);
      expect(b.x).toBe(0);
      program.write(600);
      expect(b.x).toBe(0.1);
      expect(program.check()).toEqual([]);
    }
  );
});

// Issue 1, item 318: place() writes the program's state at its time before
// it binds. When a draw or a setter in that write resets the program, the
// placement is appended after the reset, so it belongs to the period the
// reset starts. The order of the entries decides this, not their times, as
// it does for two placements. The reset has put the page back to its
// baselines, and the placement binds against that page. In the period
// before, it would come after the reset that ends the period, and with a
// reset at its own time it would never show.
describe('a reset run from the write place() makes before it binds (item 318)', () => {
  const at = 50;
  const shown = {
    // The reset's time, then what the box shows at each time.
    50: { 40: -5, 50: 0, 75: 25, 100: 50, 150: 100 },
    100: { 40: -5, 50: -5, 75: -5, 100: 50, 150: 100 },
    200: { 40: -5, 50: -5, 150: -5, 200: 100, 250: 100 },
  };

  test.each([
    ['draw', 50],
    ['draw', 100],
    ['draw', 200],
    ['setter', 50],
    ['setter', 100],
    ['setter', 200],
  ] as const)(
    'from a %s, at %i: the placement is in the new period, and shows from the reset on',
    (from, resetAt) => {
      let armed = false;
      const reset = () => {
        if (!armed) return;
        armed = false;
        program.reset({ at: resetAt });
      };
      const program = createProgram({
        draw: () => {
          if (from === 'draw') reset();
        },
      });
      const box = { x: 0 };
      const { t: other } = counted(() => {
        if (from === 'setter') reset();
      });
      program.place(set(box, { x: -5 }), { at: 0 });
      program.place(to(other, { x: 1, duration: 1000, ease: 'linear' }), {
        at: 0,
      });
      armed = true;
      const outer = program.place(
        to(box, { x: 100, duration: 100, ease: 'linear' }),
        { at }
      );
      expect(armed).toBe(false);
      expect(program.core.entries.map((e) => [e.kind, e.at])).toEqual([
        ['place', 0],
        ['place', 0],
        ['reset', resetAt],
        ['place', at],
      ]);
      const [before, after] = program.core.periods;
      expect(before!.placements.map((P) => P.at)).toEqual([0, 0]);
      expect(after!.at).toBe(resetAt);
      expect(after!.placements.map((P) => P.at)).toEqual([at]);
      // It keeps its own start: at the reset it has already run from 50.
      for (const [T, x] of Object.entries(shown[resetAt])) {
        program.write(Number(T));
        expect(box.x, `at ${T}`).toBe(x);
      }
      expect(program.check()).toEqual([]);
      // The handle controls it.
      program.release(outer, { at: 250 });
      program.write(250);
      expect(box.x).toBe(0);
    }
  );
});

// Issue 1, item 319: the program's last time is the latest of its entries',
// also when user code run from inside place() appended an entry later than
// the placement. It used to be the placement's, so an entry between the two
// was accepted: a reset there hid the later reset's period for good, and a
// control could come before its placement's start.
describe('the last time after place() when user code in it appended a later entry (item 319)', () => {
  const early = (what: string, at: number) =>
    expect.objectContaining({
      code: 'time',
      message: `${what}: at ${at} is before the last entry's at 200; entries are appended in time order`,
    });
  const entries = (program: Program) =>
    program.core.entries.map((e) => [e.kind, e.at]);
  const linear = { duration: 100, ease: 'linear' } as const;

  test.each(['draw', 'setter'] as const)(
    'a reset at 200 from a %s in the first write: a place at 60 and a reset at 80 are refused',
    (from) => {
      let armed = false;
      const reset = () => {
        if (!armed) return;
        armed = false;
        program.reset({ at: 200 });
      };
      const program = createProgram({
        draw: () => {
          if (from === 'draw') reset();
        },
      });
      const box = { x: 0 };
      const { t: other } = counted(() => {
        if (from === 'setter') reset();
      });
      program.place(set(box, { x: -5 }), { at: 0 });
      program.place(to(other, { x: 1, duration: 1000, ease: 'linear' }), {
        at: 0,
      });
      armed = true;
      program.place(to(box, { x: 100, ...linear }), { at: 50 });
      expect(armed).toBe(false);
      const after = [
        ['place', 0],
        ['place', 0],
        ['reset', 200],
        ['place', 50],
      ];
      expect(entries(program)).toEqual(after);

      const late = { y: 0 };
      expect(() => program.place(set(late, { y: 1 }), { at: 60 })).toThrow(
        early('place', 60)
      );
      expect(() => program.reset({ at: 80 })).toThrow(early('reset', 80));
      expect(entries(program)).toEqual(after);
      expect(program.core.periods.map((p) => p.at)).toEqual([-Infinity, 200]);

      // The latest time itself is accepted, and the reset's period shows.
      program.place(set(late, { y: 1 }), { at: 200 });
      program.write(150);
      expect([box.x, late.y]).toEqual([-5, 0]);
      program.write(200);
      expect([box.x, late.y]).toEqual([100, 1]);
      expect(program.check()).toEqual([]);
    }
  );

  test.each(['finish', 'cancel', 'release'] as const)(
    'a place at 200 from the first write: a %s of it at 60 is refused',
    (control) => {
      let inner: Placed | undefined;
      let armed = false;
      const late = { y: 0 };
      const program = createProgram({
        draw: () => {
          if (!armed) return;
          armed = false;
          inner = program.place(to(late, { y: 1, ...linear }), { at: 200 });
        },
      });
      armed = true;
      program.place(to({ x: 0 }, { x: 100, ...linear }), { at: 50 });
      const after = [
        ['place', 200],
        ['place', 50],
      ];
      expect(entries(program)).toEqual(after);
      expect(() => program[control](inner!, { at: 60 })).toThrow(
        early(control, 60)
      );
      expect(entries(program)).toEqual(after);
      program.write(250);
      expect(late.y).toBe(0.5);
      program[control](inner!, { at: 200 });
      expect(entries(program)).toEqual([...after, [control, 200]]);
    }
  );

  // The player holds the time of a command run from inside play() at the
  // play's, so its last time cannot pass the play's this way.
  test('a player refuses the later reset itself', () => {
    const clock = new FakeClock();
    let nested: (() => void) | undefined;
    const player = createPlayer({
      clock,
      draw: () => {
        const run = nested;
        nested = undefined;
        run?.();
      },
    });
    const box = { x: 0 };
    player.play(set(box, { x: -5 }), { at: 0 });
    clock.moveTo(50);
    let error: unknown;
    nested = () => {
      try {
        player.reset({ at: 200 });
      } catch (e) {
        error = e;
      }
      player.reset();
    };
    player.play(to(box, { x: 100, ...linear }), { at: 50 });
    expect(error).toMatchObject({
      code: 'time',
      message:
        'reset: at 200 is not allowed; it must be at or after 50 and at most the command time 50',
    });
    expect(player.core.entries.map((e) => [e.kind, e.at])).toEqual([
      ['reset', 50],
      ['place', 50],
    ]);
    expect(player.core.lastAt).toBe(50);
  });
});

// Issue 1, item 320: place() and play() write the program's state first,
// then bind the animation. The bind reads the page and calls user code
// (function values, getters, eases, value maps, value checks) while the
// placement is half made. A command run from there used to take effect in
// the middle of it: a reset left the placement in a period that had ended,
// and a failed bind took the wrong entry off. The program refuses them all
// until the placement is appended.
describe('a command run while place() or play() binds is refused (item 320)', () => {
  const linear = { duration: 100, ease: 'linear' } as const;

  const message = (command: string, binding = 'place') =>
    `${command}: not allowed while ${binding}() is binding an animation; a function value, a getter, an ease, a value map or a value check that the bind calls cannot run a command`;

  function caught(fn: () => unknown): unknown {
    try {
      fn();
    } catch (e) {
      return e;
    }
    return undefined;
  }

  function expectRefused(e: unknown, command: string, binding = 'place'): void {
    expect(e).toBeInstanceOf(TempoError);
    expect((e as TempoError).message).toBe(message(command, binding));
    expect((e as TempoError).code).toBe('state');
  }

  /** The refusal as the error itself or the cause of the bind's. */
  function expectEscaped(e: unknown, command: string, binding = 'place'): void {
    expect(e).toBeInstanceOf(TempoError);
    const wrapped = (e as TempoError).code === 'bind';
    expectRefused(wrapped ? (e as Error).cause : e, command, binding);
  }

  const throwing = {
    get at(): number {
      throw new Error('the options were read');
    },
  };

  const entries = (program: Program) =>
    program.core.entries.map((e) => [e.kind, e.at]);

  /**
   * The program's schedule: its entries, and what the indexes of the current
   * period hold, by the names given to the targets. Everything in it is a
   * copy.
   */
  function schedule(program: Program, names: Map<object, string>) {
    const { core } = program;
    const q = core.period;
    const name = (t: object) => names.get(t) ?? 'unknown';
    const chan = (c: Channel) => `${name(c.target)}.${c.name}`;
    const place = (P: Placement) => core.entries.indexOf(P);
    return {
      entries: entries(program),
      lastAt: core.lastAt,
      periods: core.periods.map((p) => p.at),
      placements: q.placements.map(place),
      byChan: [...q.byChan].map(([c, l]) => [chan(c), l.map(place)]),
      byTarget: [...q.byTarget].map(([t, l]) => [name(t), l.map(chan)]),
      firstAt: [...q.firstAt].map(([c, at]) => [chan(c), at]),
      unordered: [...q.unordered].map(chan),
      awake: [...q.awake].map(name),
      dormant: [...q.dormant].map(name),
      drawers: [...q.drawers].map(name),
      withMarkers: q.withMarkers.map(place),
      // The channels and declarations whose baselines were read.
      baselines: [...names].map(([t, n]) => [
        n,
        [...(q.targets.get(t)?.chans.keys() ?? [])],
        [...(q.targets.get(t)?.decls.keys() ?? [])],
      ]),
    };
  }

  describe('a reset from user code that reads the values', () => {
    const cases = [
      ['function value', 50],
      ['function value', 200],
      ['getter', 50],
      ['getter', 200],
    ] as const;

    /** `run` is called from the bind of `anim`, by a function value or a getter. */
    function setup(from: 'function value' | 'getter', run: () => void) {
      let armed = true;
      let calls = 0;
      const program = createProgram();
      const box = {
        v: 0,
        get x() {
          if (from === 'getter' && armed) {
            armed = false;
            run();
          }
          return this.v;
        },
        set x(v: number) {
          this.v = v;
        },
      };
      const old = { y: 0 };
      program.place(to(old, { y: 1, ...linear }), { at: 0 });
      const anim = to(box, {
        x: () => {
          calls++;
          if (from === 'function value' && armed) {
            armed = false;
            run();
          }
          return 100;
        },
        ...linear,
      });
      const names = new Map<object, string>([
        [old, 'old'],
        [box, 'box'],
      ]);
      return { program, box, anim, names, calls: () => calls };
    }

    test.each(cases)(
      'from a %s, at %i, not caught: place() throws, nothing is appended, and the next place() works',
      (from, resetAt) => {
        const s = setup(from, () => s.program.reset({ at: resetAt }));
        const { program, box, anim, names } = s;
        const before = schedule(program, names);
        const e = caught(() => program.place(anim, { at: 50 }));
        expectEscaped(e, 'reset');
        // The first write is done, and only that.
        expect(schedule(program, names)).toEqual(before);
        expect(box.v).toBe(0);

        program.place(anim, { at: 50 });
        expect(entries(program)).toEqual([
          ['place', 0],
          ['place', 50],
        ]);
        program.write(100);
        expect(box.v).toBe(50);
        expect(program.check()).toEqual([]);
      }
    );

    test.each(cases)(
      'from a %s, at %i, caught: the bind goes on, once',
      (from, resetAt) => {
        let e: unknown;
        const s = setup(from, () => {
          e = caught(() => s.program.reset({ at: resetAt }));
        });
        const { program, box, anim } = s;
        program.place(anim, { at: 50 });
        expectRefused(e, 'reset');
        expect(s.calls()).toBe(1);
        expect(entries(program)).toEqual([
          ['place', 0],
          ['place', 50],
        ]);
        expect(program.core.periods).toHaveLength(1);
        expect(program.core.lastAt).toBe(50);
        program.write(100);
        expect(box.v).toBe(50);
        program.write(200);
        expect(box.v).toBe(100);
        expect(program.check()).toEqual([]);
      }
    );
  });

  describe("every command of the program, before it reads its arguments, and none of another program's", () => {
    interface Handles {
      placed: Placed;
      reset: ResetHandle;
      mark: Mark;
    }
    // With valid arguments, then with ones the command would refuse or
    // options that throw when read: the refusal comes first.
    const commands: [
      command: string,
      valid: (p: Program, h: Handles) => unknown,
      invalid: (p: Program, h: Handles) => unknown,
    ][] = [
      [
        'place',
        (p) => p.place(set({ z: 0 }, { z: 1 }), { at: 50 }),
        (p) => p.place(null as never, throwing),
      ],
      [
        'finish',
        (p, h) => p.finish(h.placed, { at: 50 }),
        (p) => p.finish(null as never, throwing),
      ],
      [
        'cancel',
        (p, h) => p.cancel(h.placed, { at: 50 }),
        (p) => p.cancel(null as never, throwing),
      ],
      [
        'release',
        (p, h) => p.release(h.placed, { at: 50 }),
        (p) => p.release(null as never, throwing),
      ],
      ['reset', (p) => p.reset({ at: 50 }), (p) => p.reset(throwing)],
      ['update', (p) => p.update(50), (p) => p.update(NaN)],
      [
        'truncate',
        (p, h) => p.truncate(h.reset),
        (p) => p.truncate({} as never),
      ],
      [
        'dropBefore',
        (p, h) => p.dropBefore(h.reset),
        (p) => p.dropBefore(undefined as never),
      ],
      ['mark', (p) => p.mark(), (p) => p.mark()],
      ['rewind', (p, h) => p.rewind(h.mark), (p) => p.rewind({} as never)],
      ['write', (p) => p.write(50), (p) => p.write(NaN)],
      ['restore', (p) => p.restore(), (p) => p.restore()],
      [
        'invalidate',
        (p) => p.invalidate({}),
        (p) => p.invalidate(null as never),
      ],
    ];

    /** A program with an earlier period, a running tween and a mark. */
    function world() {
      const old = { y: 0 };
      const program = createProgram();
      program.place(set(old, { y: 3 }), { at: 0 });
      const reset = program.reset({ at: 10 });
      const mark = program.mark();
      const placed = program.place(to(old, { y: 1, ...linear }), { at: 20 });
      return { program, old, handles: { placed, reset, mark } };
    }

    test.each(commands)('%s', (command, valid, invalid) => {
      const { program, old, handles } = world();
      const errors: unknown[] = [];
      const box = { x: 0 };
      program.place(
        set(box, {
          x: () => {
            errors.push(caught(() => valid(program, handles)));
            errors.push(caught(() => invalid(program, handles)));
            return 7;
          },
        }),
        { at: 50 }
      );
      expect(errors).toHaveLength(2);
      for (const e of errors) expectRefused(e, command);
      expect(entries(program)).toEqual([
        ['place', 0],
        ['reset', 10],
        ['place', 20],
        ['place', 50],
      ]);
      program.write(70);
      expect([box.x, old.y]).toEqual([7, 0.5]);
      expect(program.check()).toEqual([]);
      // The handles are as good as before.
      expect(caught(() => program.rewind(handles.mark))).toBeUndefined();
    });

    test.each(commands)('%s of another program', (_command, valid) => {
      const { program: other, handles } = world();
      const program = createProgram();
      const box = { x: 0 };
      let e: unknown = 'not called';
      program.place(
        set(box, {
          x: () => {
            e = caught(() => valid(other, handles));
            return 7;
          },
        }),
        { at: 50 }
      );
      expect(e).toBeUndefined();
      program.write(50);
      expect(box.x).toBe(7);
    });

    test('the reads are allowed', () => {
      const { program, old } = world();
      const box = { x: 0 };
      let seen: unknown;
      program.place(
        set(box, {
          x: () => {
            seen = program.sample(70).get(old)?.get('y');
            program.markersBetween(0, 100);
            program.check();
            program.targets();
            return 7;
          },
        }),
        { at: 50 }
      );
      expect(seen).toMatchObject({ n: 0.5 });
    });

    test('one program places on another, whose bind calls back to the first', () => {
      const outer = createProgram();
      const inner = createProgram();
      const a = { x: 0 };
      const b = { x: 0 };
      let e: unknown;
      outer.place(
        set(a, {
          x: () => {
            inner.place(
              set(b, {
                x: () => {
                  e = caught(() => outer.write(0));
                  return 2;
                },
              }),
              { at: 0 }
            );
            // The inner bind's end does not end the outer's.
            expectRefused(
              caught(() => outer.reset({ at: 0 })),
              'reset'
            );
            return 1;
          },
        }),
        { at: 0 }
      );
      expectRefused(e, 'write');
      outer.write(0);
      inner.write(0);
      expect([a.x, b.x]).toEqual([1, 2]);
    });
  });

  // The check of the captured values is the last part of the bind: the
  // placement is among the entries while it runs.
  describe('from the capture check', () => {
    test('a value check that resets, on a relative end: a bind error with the refusal as its cause', () => {
      let armed = true;
      const box = {
        x: 5,
        [acceptsValue](_prop: string, v: number | string | boolean) {
          if (armed && v === 6) program.reset({ at: 200 });
        },
      };
      const names = new Map([[box, 'box']]);
      const program = createProgram();
      const before = schedule(program, names);
      const anim = to(box, { x: '+=1', ...linear });
      const e = caught(() => program.place(anim, { at: 50 })) as TempoError;
      expect(e.code).toBe('bind');
      expectRefused(e.cause, 'reset');
      expect(schedule(program, names)).toEqual(before);
      armed = false;
      program.place(anim, { at: 50 });
      program.write(150);
      expect(box.x).toBe(6);
    });

    /**
     * A running tween whose ease calls `run` when the capture check of a
     * second placement samples it: armed once that place()'s first write is
     * done, when only the check is left to call the ease.
     */
    function withEase(run: (program: Program) => void) {
      let armed = false;
      let inPlace = false;
      let calls = 0;
      const program = createProgram({
        draw: () => {
          armed = inPlace;
        },
      });
      const box = { x: 0 };
      const ease = (p: number) => {
        if (armed) {
          armed = inPlace = false;
          calls++;
          run(program);
        }
        return p;
      };
      program.place(to(box, { x: 10, duration: 1000, ease }), { at: 0 });
      const names = new Map([[box, 'box']]);
      const place = () => {
        inPlace = true;
        return program.place(to(box, { x: 100, ...linear }), { at: 50 });
      };
      return { program, box, names, place, calls: () => calls };
    }

    const commands: [string, (p: Program) => unknown][] = [
      ['reset', (p) => p.reset({ at: 200 })],
      ['place', (p) => p.place(set({ y: 0 }, { y: 1 }), { at: 200 })],
      ['mark', (p) => p.mark()],
      ['truncate', (p) => p.truncate()],
    ];

    test.each(commands)(
      "a %s from an earlier placement's ease, not caught",
      (command, run) => {
        const { program, box, names, place, calls } = withEase(run);
        const before = schedule(program, names);
        expectEscaped(caught(place), command);
        expect(calls()).toBe(1);
        expect(schedule(program, names)).toEqual(before);
        // The time between is still accepted.
        program.place(set(box, { x: 7 }), { at: 60 });
        program.write(60);
        expect(box.x).toBe(7);
      }
    );

    test.each(commands)(
      "a %s from an earlier placement's ease, caught",
      (command, run) => {
        let e: unknown;
        const { program, box, place, calls } = withEase((p) => {
          e = caught(() => run(p));
        });
        place();
        expect(calls()).toBe(1);
        expectRefused(e, command);
        expect(entries(program)).toEqual([
          ['place', 0],
          ['place', 50],
        ]);
        expect(program.core.lastAt).toBe(50);
        program.write(100);
        expect(box.x).toBeCloseTo((0.5 + 100) / 2, 10);
      }
    );
  });

  // A first write whose user code places later than the placement it belongs
  // to leaves the program with a placement that starts before an earlier
  // entry on the same channel. When its bind fails, the channel's first time
  // and order mark are again what the first write left.
  describe('a failed bind of a placement that starts before an earlier entry', () => {
    /**
     * Places at `times` in turn, each from the first write of the one
     * before it, so the last is the first entry. The first place() is the
     * one under test: `anim` at `times[0]`.
     */
    function nested(times: readonly number[]) {
      const box = {
        x: 0,
        w: 0,
        [acceptsValue](prop: string, v: number | string | boolean) {
          if (refuse && prop === 'x' && v === 1) program.reset({ at: 900 });
        },
      };
      const second = { z: 0, [drawTarget]() {} };
      const names = new Map<object, string>([
        [box, 'box'],
        [second, 'second'],
      ]);
      let refuse = true;
      let depth = 0;
      let prepared: ReturnType<typeof schedule> | undefined;
      const program: Program = createProgram({
        draw: () => {
          if (depth === 0) return;
          const at = times[depth];
          if (at === undefined) return;
          depth++;
          program.place(set(box, { x: 5 }), { at });
          prepared = schedule(program, names);
        },
      });
      return {
        program,
        box,
        second,
        names,
        fail: (anim: Animation) => {
          depth = 1;
          const e = caught(() => program.place(anim, { at: times[0]! }));
          depth = 0;
          return e as TempoError;
        },
        accept: () => {
          refuse = false;
        },
        prepared: () => prepared!,
      };
    }

    test.each([
      ['ordered', [50, 200], [200], [], 200],
      ['already unordered', [50, 200, 300], [300, 200], ['box.x'], 300],
    ] as const)(
      'a channel %s: the schedule is what the first write left',
      (_name, times, left, unordered, retryAt) => {
        const w = nested(times);
        const { program, box, names } = w;
        const e = w.fail(to(box, { x: '+=1', ...linear }));
        expect(e.code).toBe('bind');
        expectRefused(e.cause, 'reset');

        const after = schedule(program, names);
        expect(after).toEqual(w.prepared());
        expect(after).toMatchObject({
          entries: left.map((at) => ['place', at]),
          lastAt: retryAt,
          firstAt: [['box.x', 200]],
          unordered,
        });
        // Nothing has started at 100. It used to show from 50.
        expect(program.sample(100).has(box)).toBe(false);

        w.accept();
        program.place(to(box, { x: '+=1', ...linear }), { at: retryAt });
        program.write(retryAt + 100);
        expect(box.x).toBe(6);
        expect(program.check()).toEqual([]);
      }
    );

    test('a property and a target it binds first are gone, and the channels before them keep their order', () => {
      const w = nested([50, 200]);
      const { program, box, second, names } = w;
      const anim = par(
        to(box, { w: 1, x: '+=1', ...linear }),
        to(second, { z: 1, ...linear }),
        marker('m')
      );
      const e = w.fail(anim);
      expect(e.code).toBe('bind');
      expectRefused(e.cause, 'reset');
      const after = schedule(program, names);
      expect(after).toEqual(w.prepared());
      expect(after).toMatchObject({
        byTarget: [['box', ['box.x']]],
        awake: ['box'],
        drawers: [],
        withMarkers: [],
        baselines: [
          ['box', ['x'], ['prop:x']],
          ['second', [], []],
        ],
      });
      // No baseline was kept: the retry reads the ones there now.
      box.w = 3;
      second.z = 4;
      w.accept();
      program.place(anim, { at: 200 });
      expect(schedule(program, names)).toMatchObject({
        byTarget: [
          ['box', ['box.x', 'box.w']],
          ['second', ['second.z']],
        ],
        drawers: ['second'],
      });
      program.write(300);
      expect([box.x, box.w, second.z]).toEqual([6, 1, 1]);
      program.restore();
      expect([box.x, box.w, second.z]).toEqual([0, 3, 4]);
    });
  });

  // Whether an object draws itself is asked with its getter, which can throw
  // or run a command.
  describe('from a drawTarget getter', () => {
    test.each([
      [
        'throws',
        () => {
          throw new Error('no draw');
        },
        (e: unknown) => expect((e as Error).message).toBe('no draw'),
      ],
      [
        'resets the program',
        (p: Program) => p.reset({ at: 50 }),
        (e: unknown) => expectEscaped(e, 'reset'),
      ],
    ] as const)(
      'one that %s: nothing of the placement is kept',
      (_name, run, check) => {
        let armed = true;
        const old = { y: 0 };
        const first = { z: 0 };
        const box = {
          x: 0,
          get [drawTarget]() {
            if (armed) run(program);
            return undefined;
          },
        };
        const names = new Map<object, string>([
          [old, 'old'],
          [first, 'first'],
          [box, 'box'],
        ]);
        const program: Program = createProgram();
        program.place(to(old, { y: 1, ...linear }), { at: 0 });
        const before = schedule(program, names);
        const anim = par(
          to(first, { z: 1, ...linear }),
          to(box, { x: 1, ...linear })
        );
        check(caught(() => program.place(anim, { at: 50 })));
        expect(schedule(program, names)).toEqual(before);
        armed = false;
        program.place(anim, { at: 50 });
        program.write(150);
        expect([old.y, first.z, box.x]).toEqual([1, 1, 1]);
      }
    );

    test('it is asked once for a target with two properties, also when the target does not draw itself', () => {
      let reads = 0;
      const box = {
        x: 0,
        y: 0,
        get [drawTarget]() {
          // Asked once per property, the second time would come after the
          // first property is in the indexes.
          if (++reads > 1) throw new Error('asked again');
          return undefined;
        },
      };
      // No write after it: the writer asks each target it changes.
      const program = createProgram();
      program.place(set(box, { x: 1, y: 2 }), { at: 100 });
      expect(reads).toBe(1);
      expect(entries(program)).toEqual([['place', 100]]);
    });

    test('it is not asked for a target the period has already', () => {
      let reads = 0;
      const box = {
        x: 0,
        w: 0,
        get [drawTarget]() {
          reads++;
          return undefined;
        },
      };
      const program = createProgram();
      program.place(set(box, { x: 1 }), { at: 100 });
      program.place(
        set(box, {
          x: 3,
          w: () => {
            // The first write, which asks, is done.
            reads = 0;
            return 4;
          },
        }),
        { at: 100 }
      );
      expect(reads).toBe(0);
      program.write(100);
      expect([box.x, box.w]).toEqual([3, 4]);
    });
  });

  describe('from a value map', () => {
    test("an earlier placement's map, between its ends, not caught: the map's throw is the existing warning, and place() returns", () => {
      const warnings: string[] = [];
      let armed = false;
      let e: unknown;
      const box = { x: 0, y: 0 };
      const program = createProgram({ onWarning: (m) => warnings.push(m) });
      const map = (v: number) => {
        if (armed && v > 0 && v < 10) {
          armed = false;
          e = caught(() => program.reset({ at: 200 }));
          throw e;
        }
        return v;
      };
      program.place(to(box, { x: { from: 0, to: 10, map }, ...linear }), {
        at: 0,
      });
      program.place(
        to(box, {
          x: 20,
          // The first write is done, so the check is what samples next.
          y: () => {
            armed = true;
            return 1;
          },
          ...linear,
        }),
        { at: 50 }
      );
      expectRefused(e, 'reset');
      expect(entries(program)).toEqual([
        ['place', 0],
        ['place', 50],
      ]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/the value map threw/);
    });

    test("the new placement's own map, at an end: a bind error with the refusal as its cause", () => {
      let armed = true;
      const box = { x: 0 };
      const names = new Map([[box, 'box']]);
      const program = createProgram();
      const before = schedule(program, names);
      const map = (v: number) => {
        if (armed) program.reset({ at: 200 });
        return v;
      };
      const anim = to(box, { x: { from: 0, to: 10, map }, ...linear });
      const e = caught(() => program.place(anim, { at: 50 })) as TempoError;
      expect(e.code).toBe('bind');
      expectRefused(e.cause, 'reset');
      expect(schedule(program, names)).toEqual(before);
      armed = false;
      program.place(anim, { at: 50 });
      program.write(100);
      expect(box.x).toBe(5);
    });

    test("the new placement's own map on a CSS property, between its ends: the bind's samples there are skipped, with no warning", () => {
      const warnings: string[] = [];
      const errors: unknown[] = [];
      let armed = true;
      const box = document.createElement('div');
      document.body.append(box);
      const program = createProgram({ onWarning: (m) => warnings.push(m) });
      const map = (v: number) => {
        if (armed && v > 0 && v < 1) {
          const e = caught(() => program.reset({ at: 200 }));
          errors.push(e);
          throw e;
        }
        return v;
      };
      program.place(to(box, { opacity: { from: 0, to: 1, map }, ...linear }), {
        at: 50,
      });
      armed = false;
      // The bind samples two values between the ends.
      expect(errors).toHaveLength(2);
      for (const e of errors) expectRefused(e, 'reset');
      expect(entries(program)).toEqual([['place', 50]]);
      program.write(100);
      expect(box.style.opacity).toBe('0.5');
      expect(warnings).toEqual([]);
      box.remove();
    });

    test('a map that runs a command in a later write still runs it', () => {
      let armed = false;
      const box = { x: 0 };
      const program = createProgram();
      const map = (v: number) => {
        if (armed) {
          armed = false;
          program.reset({ at: 500 });
        }
        return v;
      };
      program.place(to(box, { x: { from: 0, to: 10, map }, ...linear }), {
        at: 0,
      });
      armed = true;
      program.write(50);
      expect(entries(program)).toEqual([
        ['place', 0],
        ['reset', 500],
      ]);
    });
  });

  test("a warning found by the bind is delivered after it, so its handler's command runs", () => {
    let armed = false;
    let handled = 0;
    const box = { x: 0, y: 0 };
    const program: Program = createProgram({
      onWarning: () => {
        handled++;
        program.reset({ at: 200 });
      },
    });
    const map = (v: number) => {
      if (armed && v > 0 && v < 10) {
        armed = false;
        return NaN;
      }
      return v;
    };
    program.place(to(box, { x: { from: 0, to: 10, map }, ...linear }), {
      at: 0,
    });
    program.place(
      to(box, {
        x: 20,
        y: () => {
          armed = true;
          return 1;
        },
        ...linear,
      }),
      { at: 50 }
    );
    expect(handled).toBe(1);
    expect(entries(program)).toEqual([
      ['place', 0],
      ['place', 50],
      ['reset', 200],
    ]);
    expect(program.core.period.at).toBe(200);
  });

  describe('a player', () => {
    interface World {
      player: Player;
      running: Playback;
      settled: Playback;
      ran: string[];
    }
    // As for the program: valid arguments first, then ones the command would
    // refuse or options that throw when read.
    const commands: [string, string, (w: World) => unknown][] = [
      ['play', 'play', (w) => w.player.play(set({ z: 0 }, { z: 1 }))],
      [
        'play, invalid',
        'play',
        (w) => w.player.play(null as never, throwing as { at: number }),
      ],
      ['reset', 'reset', (w) => w.player.reset()],
      ['reset, invalid', 'reset', (w) => w.player.reset(throwing)],
      ...(['finish', 'cancel', 'release'] as const).flatMap(
        (c): [string, string, (w: World) => unknown][] => [
          [`${c} of a running playback`, c, (w) => w.running[c]()],
          [`${c} of a settled playback`, c, (w) => w.settled[c]()],
          [`${c}, invalid`, c, (w) => w.running[c](throwing)],
        ]
      ),
      ['update', 'update', (w) => w.player.update()],
      [
        'update, invalid',
        'update',
        (w) =>
          (w.player.update as (...a: unknown[]) => unknown).call(
            w.player,
            () => w.ran.push('update'),
            1
          ),
      ],
      ['write', 'write', (w) => w.player.write()],
      ['invalidate', 'invalidate', (w) => w.player.invalidate({})],
      ['dispose', 'dispose', (w) => w.player.dispose()],
      ['outside', 'outside', (w) => w.player.outside(() => w.ran.push('out'))],
      [
        'after a running playback',
        'after',
        (w) => w.player.after(w.running, () => w.ran.push('after')),
      ],
      [
        'after a settled playback',
        'after',
        (w) => w.player.after(w.settled, () => w.ran.push('after')),
      ],
      [
        'after a future time',
        'after',
        (w) => w.player.after(900, () => w.ran.push('after')),
      ],
      [
        'after a late time',
        'after',
        (w) => w.player.after(0, () => w.ran.push('after')),
      ],
      [
        'after, invalid',
        'after',
        (w) => w.player.after(NaN, () => w.ran.push('after')),
      ],
    ];

    describe.each(['outside a frame', 'inside a frame window'])(
      '%s',
      (where) => {
        function world() {
          const clock = new FakeClock();
          const player = createPlayer({ clock });
          const old = { a: 0 };
          const settled = player.play(to({ b: 0 }, { b: 1, duration: 10 }));
          const running = player.play(
            to(old, { a: 1, duration: 1000, ease: 'linear' })
          );
          clock.advance(100);
          player.write();
          expect([settled.state, running.state]).toEqual(['ended', 'running']);
          if (where === 'inside a frame window') clock.frameOnly();
          const settlements: string[] = [];
          void running.finished.then(() => settlements.push('running'));
          const w: World = { player, running, settled, ran: [] };
          return { ...w, w, clock, old, settlements };
        }

        async function goesOn(s: ReturnType<typeof world>) {
          const { clock, player, running, old, settlements, ran } = s;
          const box = { x: 0 };
          player.play(set(box, { x: 9 }));
          if (where === 'inside a frame window') clock.paint();
          clock.advance(500);
          clock.tick();
          for (let i = 0; i < 10; i++) await Promise.resolve();
          expect(running.state).toBe('running');
          expect([old.a, box.x]).toEqual([0.5, 9]);
          expect(settlements).toEqual([]);
          clock.advance(1100);
          clock.tick();
          for (let i = 0; i < 10; i++) await Promise.resolve();
          expect(settlements).toEqual(['running']);
          expect(old.a).toBe(1);
          // Nor did the refused after() or outside() queue anything.
          expect(ran).toEqual([]);
        }

        test.each(commands)('%s, not caught', async (_name, command, run) => {
          const s = world();
          const { player, clock } = s;
          const kept = [...player.core.entries];
          const timers = clock.pendingTimers;
          const box = { x: 0 };
          const e = caught(() =>
            player.play(
              to(box, {
                x: () => {
                  run(s.w);
                  return 1;
                },
                duration: 50,
              })
            )
          );
          expectEscaped(e, command, 'play');
          expect(clock.pendingTimers).toBe(timers);
          expect(player.core.entries).toHaveLength(kept.length);
          expect(player.core.entries.every((x, i) => x === kept[i])).toBe(true);
          await goesOn(s);
          expect(box.x).toBe(0);
        });

        test.each(commands)('%s, caught', async (_name, command, run) => {
          const s = world();
          const { player } = s;
          const n = player.core.entries.length;
          const box = { x: 0 };
          let calls = 0;
          let e: unknown;
          const pb = player.play(
            set(box, {
              x: () => {
                calls++;
                e = caught(() => run(s.w));
                return 1;
              },
            })
          );
          expectRefused(e, command, 'play');
          expect(calls).toBe(1);
          expect(player.core.entries).toHaveLength(n + 1);
          await goesOn(s);
          expect(box.x).toBe(1);
          expect(pb.state).toBe('ended');
        });
      }
    );

    test('a disposed player answers each command as before', async () => {
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      player.dispose();
      const ran: string[] = [];
      expect(() => player.dispose()).not.toThrow();
      expect(() => player.invalidate({})).not.toThrow();
      const out = player.outside(() => ran.push('outside'));
      const after = player.after(0, () => ran.push('after'));
      // outside() still runs its function; after() drops its own.
      expect([await out, await after]).toEqual([1, undefined]);
      expect(ran).toEqual(['outside']);
      expect(() => player.play(set({ x: 0 }, { x: 1 }))).toThrow(
        'play: the player is disposed'
      );
    });
  });
});
