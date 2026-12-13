import { describe, expect, test } from 'vitest';
import { createProgram, to } from '../src/index.ts';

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
    const program = createProgram();
    const b = { q: 0 };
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
