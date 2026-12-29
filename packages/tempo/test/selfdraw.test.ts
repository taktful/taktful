import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  acceptsValue,
  createPlayer,
  createProgram,
  discreteProps,
  drawEachWrite,
  drawFailure,
  drawTarget,
  fromTo,
  set,
  TempoError,
  timeline,
  to,
  type TweenVars,
} from '../src/index.ts';
import { settleIndexSwitch } from '../src/player.ts';
import { FakeClock } from './support/fake-clock.ts';

// §6.21: targets that draw themselves, draw errors, discrete properties and
// value checks (§5.3.1, §5.7). The shader's own tests are in shader.test.ts.

const lin = { ease: 'linear' } as const;

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

interface Drawer {
  name: string;
  x: number;
  y: number;
  log: string[];
  /** Throws this from the draw, while set. */
  fail: Error | null;
  /** What `drawFailure` gives. */
  failure: Error | undefined;
  [drawTarget](): void;
  readonly [drawFailure]: Error | undefined;
}

/**
 * A self-drawing object whose draws go to a shared log. With `records`, its
 * draw keeps `failure` as §5.3.1 says a target's `drawFailure` does: the
 * error of a draw that failed, until a draw succeeds.
 */
function drawer(
  name: string,
  log: string[],
  opts: { records?: boolean } = {}
): Drawer {
  const d: Drawer = {
    name,
    x: 0,
    y: 0,
    log,
    fail: null,
    failure: undefined,
    [drawTarget]() {
      log.push(`${name} ${d.x} ${d.y}`);
      if (opts.records) d.failure = d.fail ?? undefined;
      if (d.fail) throw d.fail;
    },
    get [drawFailure]() {
      return d.failure;
    },
  };
  // Only x and y are channels; the others are not numbers or strings a
  // track would bind.
  return d;
}

let reported: unknown[];
beforeEach(() => {
  reported = [];
  vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('expected a throw');
}

describe('drawing (§5.7)', () => {
  test('once per write that changes it, in the order first changed, before draw(time); not after a write that changes none', () => {
    const log: string[] = [];
    const a = drawer('a', log);
    const b = drawer('b', log);
    const program = createProgram({ draw: (t) => log.push(`host ${t}`) });
    program.place(to(b, { x: 10, duration: 100, ...lin }), { at: 0 });
    program.place(to(a, { x: 10, y: 20, duration: 100, ...lin }), { at: 0 });
    log.length = 0;
    program.write(50);
    // b's channel was bound first, so b changes first.
    expect(log).toEqual(['b 5 0', 'a 5 10', 'host 50']);
    log.length = 0;
    program.write(50);
    expect(log).toEqual(['host 50']);
  });

  test('a draw sees the mapped tick and the elapsed time even between ticks', () => {
    const log: string[] = [];
    const clock = drawer('clock', log);
    const p = createProgram();
    p.place(
      to(clock, {
        x: {
          from: 0,
          to: 4000,
          map: (ms: number) => Math.floor(ms / 1000) * 1000,
        },
        y: { from: 0, to: 4000 },
        duration: 4000,
        ...lin,
      }),
      { at: 100 }
    );
    p.write(1125);
    p.write(1350);
    p.write(2225);
    expect(log).toEqual([
      'clock 1000 1025',
      'clock 1000 1250',
      'clock 2000 2125',
    ]);
  });

  test('a frame at rest calls the host draw once with the frame time (item 180)', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        const clock = new FakeClock();
        const draws: number[] = [];
        const player = createPlayer({ clock, draw: (t) => draws.push(t) });
        const pb = player.play(to({ x: 0 }, { x: 1, duration: 100 }));
        clock.advance(150);
        expect(pb.state).toBe('ended');
        draws.length = 0;
        clock.tick();
        expect(draws).toEqual([150]);
        player.dispose();
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });

  test("after a placement's preliminary write, a reset, restore(), rewind() and a rewrite after invalidate(); its draw sees every channel of the write", () => {
    const log: string[] = [];
    const a = drawer('a', log);
    const program = createProgram();
    program.place(to(a, { x: 10, y: 10, duration: 100, ...lin }), { at: 0 });
    program.write(50);
    log.length = 0;
    // The preliminary write at 60 changes a.
    program.place(to(a, { x: 100, duration: 100, ...lin }), { at: 60 });
    expect(log).toEqual(['a 6 6']);
    log.length = 0;
    const mark = program.mark();
    program.place(to(a, { y: 50, duration: 10, ...lin }), { at: 200 });
    program.write(300);
    log.length = 0;
    program.rewind(mark);
    expect(log).toEqual(['a 0 0']);
    program.write(80);
    log.length = 0;
    program.invalidate(a);
    program.write(80);
    expect(log).toEqual([`a ${a.x} ${a.y}`]);
    log.length = 0;
    program.restore();
    expect(log).toEqual(['a 0 0']);
    program.write(80);
    log.length = 0;
    program.reset({ at: 500 });
    expect(log).toEqual(['a 0 0']);
  });

  test("both writes of update draw it, and a render reads the canvas drawn by update()'s first write", () => {
    const log: string[] = [];
    const a = drawer('a', log);
    const program = createProgram();
    program.place(to(a, { x: 10, duration: 100, ...lin }), { at: 0 });
    let seen = '';
    program.update(50, () => {
      seen = log[log.length - 1]!;
      a.y = 3; // a render's own write on a channel nobody owns
    });
    expect(seen).toBe('a 5 0');
    // The second write puts nothing back on a, so does not draw it.
    expect(log).toEqual(['a 5 0']);
    log.length = 0;
    program.update(60, () => {
      a.x = 99; // an owned channel: the second write puts it back
    });
    expect(log).toEqual(['a 6 3', 'a 6 3']);
  });

  test('a frame put back from its snapshot draws it (a command inside the window)', () => {
    const log: string[] = [];
    const a = drawer('a', log);
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    player.play(to(a, { x: 100, duration: 100, ...lin }));
    clock.advance(50);
    clock.frameOnly();
    log.length = 0;
    // Inside the window: the command writes at a later time, then the
    // painted frame is put back.
    player.play(to(a, { y: 10, duration: 100, ...lin }));
    expect(log[log.length - 1]).toBe('a 50 0');
    clock.paint();
  });

  test('a target whose drawFailure gives an error is drawn by a write that changes none of its properties, after the changed ones, in the order first bound, and no longer once a draw succeeds', () => {
    const log: string[] = [];
    const a = drawer('a', log);
    const b = drawer('b', log);
    const c = drawer('c', log);
    const program = createProgram();
    program.place(to(b, { x: 10, duration: 100, ...lin }), { at: 0 });
    program.place(to(a, { x: 10, duration: 100, ...lin }), { at: 0 });
    program.place(to(c, { x: 10, duration: 100, ...lin }), { at: 0 });
    program.write(100);
    a.failure = new Error('lost');
    b.failure = new Error('lost');
    log.length = 0;
    // c changes; a and b do not, and draw after it, b first (bound first).
    c.x = 0;
    program.invalidate(c);
    program.write(100);
    expect(log).toEqual(['c 10 0', 'b 10 0', 'a 10 0']);
    a.failure = undefined;
    b.failure = undefined;
    log.length = 0;
    program.write(100);
    expect(log).toEqual([]);
  });

  test('a target with a failure whose only placement was released, or dropped as spent, is still drawn, live and on a manual program; one no program binds is not', async () => {
    const log: string[] = [];
    const released = drawer('released', log);
    const spent = drawer('spent', log);
    const unbound = drawer('unbound', log);
    const other = drawer('other', log);
    unbound.failure = new Error('lost');

    const program = createProgram();
    const p = program.place(to(released, { x: 1, duration: 10 }), { at: 0 });
    program.place(to(other, { x: 100, duration: 1000, ...lin }), { at: 0 });
    program.release(p, { at: 20 });
    program.write(30);
    released.failure = new Error('lost');
    log.length = 0;
    program.write(500);
    expect(log).toEqual(['other 50 0', 'released 0 0']);

    const clock = new FakeClock();
    const player = createPlayer({ clock });
    player.play(to(spent, { x: 1, duration: 10, fill: 'none' }));
    player.play(to(other, { x: 200, duration: 1000, ...lin }));
    for (let t = 0; t <= 100; t += 20) {
      clock.advance(t);
      clock.tick();
    }
    // The spent placement is dropped by now.
    expect(player.spentRecords).not.toContain(spent);
    spent.failure = new Error('lost');
    log.length = 0;
    clock.advance(120);
    clock.tick();
    expect(log).toContain('spent 0 0');
    expect(log.some((l) => l.startsWith('unbound'))).toBe(false);
    await flush();
  });

  test('a target that throws leaves the others and draw(time) drawing', () => {
    const log: string[] = [];
    const a = drawer('a', log);
    const b = drawer('b', log);
    const program = createProgram({ draw: (t) => log.push(`host ${t}`) });
    program.place(to(a, { x: 10, duration: 100, ...lin }), { at: 0 });
    program.place(to(b, { x: 10, duration: 100, ...lin }), { at: 0 });
    a.fail = new Error('upload');
    log.length = 0;
    const e = thrown(() => program.write(50)) as TempoError;
    expect(log).toEqual(['a 5 0', 'b 5 0', 'host 50']);
    expect(e).toBeInstanceOf(TempoError);
    expect(e.code).toBe('draw');
    expect(e.cause).toBe(a.fail);
    expect(e.message).toContain('upload');
  });
});

describe('draw errors (§5.7)', () => {
  test('a program wraps a draw error with no string form and goes on drawing', () => {
    const cause = Object.create(null);
    const host = vi.fn();
    const program = createProgram({ draw: host });
    const target = drawer('a', []);
    program.place(set(target, { x: 1 }), { at: 0 });
    host.mockClear();
    target[drawTarget] = () => {
      throw cause;
    };
    const error = thrown(() => program.write(1)) as TempoError;
    expect(error.code).toBe('draw');
    expect(error.cause).toBe(cause);
    expect(error.message).toBe(
      'draw: a thrown object whose message cannot be read'
    );
    expect(host).toHaveBeenCalledWith(1);
  });

  test('the player reports the message it read to compare errors', async () => {
    const cause = new Error();
    let reads = 0;
    Object.defineProperty(cause, 'message', {
      get: () => String(++reads),
    });
    const player = createPlayer({
      clock: new FakeClock(),
      draw() {
        throw cause;
      },
    });
    player.write();
    await flush();
    expect((reported[0] as TempoError).message).toBe('draw: 1');
    player.dispose();
  });

  test.each(['string', 'name', 'prototype', 'has'] as const)(
    'an unreadable %s on a draw failure leaves later draws and the error report intact',
    async (key) => {
      const player = createPlayer({ clock: new FakeClock() });
      const log: string[] = [];
      let drawing = false;
      const first = new Proxy(drawer('a', log), {
        getPrototypeOf(t) {
          if (drawing && key === 'prototype') throw new Error('prototype');
          return Reflect.getPrototypeOf(t);
        },
        has(t, k) {
          if (key === 'has' && k === drawFailure) throw new Error('has');
          return Reflect.has(t, k);
        },
      });
      const second = drawer('b', log);
      player.play(to([first, second], { x: 1, duration: 100, ...lin }));
      drawing = true;
      const cause =
        key === 'string'
          ? Object.create(null)
          : key === 'prototype'
            ? first
            : new Error('failed');
      if (key === 'name')
        Object.defineProperty(cause, 'name', {
          get() {
            throw new Error('name');
          },
        });
      first[drawTarget] = () => {
        throw cause;
      };
      log.length = 0;
      for (let i = 0; i < 2; i++) {
        player.invalidate(first);
        player.invalidate(second);
        player.write();
      }
      await flush();
      expect(log).toHaveLength(2);
      expect(reported).toHaveLength(1);
      const error = reported[0] as TempoError;
      expect(error.code).toBe('draw');
      expect(error.cause).toBe(cause);
      expect(error.message).toBe(
        key === 'string' || key === 'prototype'
          ? 'draw: a thrown object whose message cannot be read'
          : 'draw: failed'
      );
      player.dispose();
    }
  );

  test('a target that drops its drawFailure key keeps the error it reported', async () => {
    const player = createPlayer({ clock: new FakeClock() });
    const log: string[] = [];
    const target = drawer('a', log);
    const failure = new Error('stands');
    Object.defineProperty(target, drawFailure, {
      get: () => failure,
      configurable: true,
    });
    player.play(to(target, { x: 1, duration: 100, ...lin }));
    const cause = new Error('failed');
    target[drawTarget] = () => {
      throw cause;
    };
    player.invalidate(target);
    player.write();
    // No key: nothing shows a draw outside the player, so the same
    // error is not reported again.
    delete (target as { [drawFailure]?: unknown })[drawFailure];
    player.invalidate(target);
    player.write();
    await flush();
    expect(reported).toHaveLength(1);
    expect((reported[0] as TempoError).cause).toBe(cause);
    player.dispose();
  });

  test("place() appends, then throws 'draw' with the placement as placed, which release() accepts", () => {
    const log: string[] = [];
    const a = drawer('a', log);
    const program = createProgram();
    program.place(to(a, { x: 10, duration: 100, ...lin }), { at: 0 });
    a.fail = new Error('gpu');
    const e = thrown(() =>
      program.place(to(a, { y: 10, duration: 100, ...lin }), { at: 50 })
    ) as TempoError;
    expect(e.code).toBe('draw');
    expect(e.cause).toBe(a.fail);
    expect(e.placed).toBeDefined();
    a.fail = null;
    program.write(100);
    expect(a.y).toBe(5);
    program.release(e.placed!, { at: 120 });
    program.write(130);
    expect(a.y).toBe(0);
  });

  test('a bind error and a preliminary draw error in one place() throw the bind error, append nothing and report the draw error', () => {
    const log: string[] = [];
    const a = drawer('a', log);
    const program = createProgram();
    program.place(to(a, { x: 10, duration: 100, ...lin }), { at: 0 });
    a.fail = new Error('gpu');
    const e = thrown(() =>
      program.place(to(a, { nothing: 1, duration: 100 }), { at: 50 })
    ) as TempoError;
    expect(e.code).toBe('bind');
    expect(reported).toHaveLength(1);
    expect((reported[0] as TempoError).code).toBe('draw');
    expect((reported[0] as TempoError).cause).toBe(a.fail);
    a.fail = null;
    expect(program.targets()).toEqual([a]);
  });

  test("update runs its render, check and second write after a draw error in its first write; with a render that throws too, the render's error is thrown and the draw error reported", () => {
    const log: string[] = [];
    const a = drawer('a', log);
    const program = createProgram();
    program.place(to(a, { x: 10, duration: 100, ...lin }), { at: 0 });
    a.fail = new Error('gpu');
    let rendered = false;
    const e = thrown(() =>
      program.update(50, () => {
        rendered = true;
        a.x = 77;
      })
    ) as TempoError;
    expect(rendered).toBe(true);
    // The second write put x back.
    expect(a.x).toBe(5);
    expect(e.code).toBe('draw');
    expect(reported).toHaveLength(1); // the second write's draw error
    reported.length = 0;
    const renderError = new Error('render');
    const e2 = thrown(() =>
      program.update(60, () => {
        throw renderError;
      })
    );
    expect(e2).toBe(renderError);
    expect(reported.length).toBeGreaterThan(0);
    expect((reported[0] as TempoError).code).toBe('draw');
  });

  test('rewind() to the mark of 0 entries truncates after a draw error in its put-back; reset appends and carries the reset', () => {
    const log: string[] = [];
    const a = drawer('a', log);
    const program = createProgram();
    const mark = program.mark();
    program.place(to(a, { x: 10, duration: 100, ...lin }), { at: 0 });
    program.write(50);
    a.fail = new Error('gpu');
    const e = thrown(() => program.rewind(mark)) as TempoError;
    expect(e.code).toBe('draw');
    expect(program.targets()).toEqual([]);
    a.fail = null;
    program.place(to(a, { x: 10, duration: 100, ...lin }), { at: 0 });
    program.write(50);
    a.fail = new Error('gpu');
    const r = thrown(() => program.reset({ at: 60 })) as TempoError;
    expect(r.code).toBe('draw');
    expect(r.reset).toBeDefined();
    a.fail = null;
    program.place(to(a, { y: 4, duration: 10 }), { at: 70 });
    program.truncate(r.reset!);
    program.write(80);
    expect([a.x, a.y]).toEqual([0, 0]);
  });

  test("the host's draw(time) error is a 'draw' error with the original as cause, never the raw error", () => {
    const boom = new Error('canvas');
    const program = createProgram({
      draw: () => {
        throw boom;
      },
    });
    const box = { x: 0 };
    const e = thrown(() =>
      program.place(to(box, { x: 1, duration: 10 }), { at: 0 })
    ) as TempoError;
    expect(e.code).toBe('draw');
    expect(e.cause).toBe(boom);
    expect(e.message).toContain('canvas');
  });

  describe('onDrawError (internal)', () => {
    const gpu = new Error('gpu');
    /** A program whose handler keeps each error's cause and answers `takes`. */
    const playingOn = (takes: () => boolean = () => true) => {
      const errors: unknown[] = [];
      const program = createProgram({
        onDrawError(e) {
          expect(e.code).toBe('draw');
          errors.push(e.cause);
          return takes();
        },
      });
      const left = () => program.leftFailed()?.cause;
      return { program, errors, left };
    };
    const x10 = (a: Drawer) => to(a, { x: 10, duration: 100, ...lin });
    /** Fails the next `n` draws of `a`, after `skip` that don't. */
    const failNext = (a: Drawer, n = 1, skip = 0) => {
      const draw = a[drawTarget];
      let nth = 0;
      a[drawTarget] = () => {
        a.fail = nth >= skip && nth < skip + n ? gpu : null;
        nth++;
        draw();
      };
    };

    test('true: every command finishes and returns, and nothing is reported', () => {
      const a = drawer('a', []);
      const { program, errors, left } = playingOn();
      const empty = program.mark();
      const p = program.place(x10(a), { at: 0 });
      program.write(20);
      a.fail = gpu;
      program.write(50);
      expect(errors.splice(0)).toEqual([gpu]);
      // The write before it binds changes a's value.
      expect(program.targetsOf(program.place(x10(a), { at: 60 }))).toEqual([a]);
      expect(errors.splice(0)).toEqual([gpu]);
      let rendered = 0;
      program.update(70, () => void rendered++);
      expect(rendered).toBe(1);
      expect(errors.splice(0)).toEqual([gpu]);
      expect(program.reset({ at: 80 })).toMatchObject({ kind: 'reset' });
      expect(errors.splice(0)).toEqual([gpu]);
      program.write(50);
      program.restore();
      expect(errors.splice(0)).toEqual([gpu, gpu]);
      program.write(50);
      program.rewind(empty);
      expect(errors.splice(0)).toEqual([gpu, gpu]);
      expect(program.targets()).toEqual([]);
      expect(p).toBeDefined();
      expect(reported).toEqual([]);
      // Nothing binds it any more, and nothing drew it since.
      expect(left()).toBe(gpu);
    });

    test('says whether a restore() put the value back', () => {
      const a = drawer('a', []);
      const seen: boolean[] = [];
      const program = createProgram({
        onDrawError: (_, target, putBack) => {
          expect(target).toBe(a);
          seen.push(putBack);
          return true;
        },
      });
      program.place(x10(a), { at: 0 });
      a.fail = gpu;
      program.write(50);
      program.restore();
      expect(seen).toEqual([false, true]);
    });

    describe('a pass in which a draw threw', () => {
      const three = () => {
        const log: string[] = [];
        const all = ['a', 'b', 'c'].map((n) => drawer(n, log));
        return { log, all: all as [Drawer, Drawer, Drawer] };
      };

      test('is drawn once more, in its order, and every target of it', () => {
        const { log, all } = three();
        const [a, b, c] = all;
        const { program, errors, left } = playingOn();
        for (const t of [c, a, b]) program.place(x10(t), { at: 0 });
        failNext(a);
        log.length = 0;
        program.write(50);
        expect(log.splice(0)).toEqual([
          ...['c 5 0', 'a 5 0', 'b 5 0'],
          ...['c 5 0', 'a 5 0', 'b 5 0'],
        ]);
        // Reported, also when the second draw succeeds.
        expect(errors).toEqual([gpu]);
        expect(left()).toBeUndefined();
        program.write(50);
        expect(log).toEqual([]);
        program.write(60);
        expect(log).toEqual(['c 6 0', 'a 6 0', 'b 6 0']);
      });

      test('those drawn at every write too, at the same time', () => {
        const times: string[] = [];
        const { program, left } = playingOn();
        const make = (name: string, fails: number) => ({
          x: 0,
          [drawEachWrite]: true,
          [drawTarget]({ time }: { time: number }) {
            times.push(`${name} ${time}`);
            if (time === 80 && fails-- > 0) throw gpu;
          },
        });
        const a = make('a', 0);
        const b = make('b', 1);
        for (const t of [a, b]) {
          program.place(fromTo(t, { x: 0 }, { x: 1, duration: 10 }), { at: 0 });
        }
        program.write(70);
        times.length = 0;
        program.write(80);
        expect(times).toEqual(['a 80', 'b 80', 'a 80', 'b 80']);
        expect(left()).toBeUndefined();
      });

      test('one that throws in both is reported once, and left failed', () => {
        const { log, all } = three();
        const [a, b] = all;
        const { program, errors, left } = playingOn();
        program.place(x10(a), { at: 0 });
        program.place(x10(b), { at: 0 });
        a.fail = gpu;
        log.length = 0;
        program.write(50);
        expect(log).toEqual(['a 5 0', 'b 5 0', 'a 5 0', 'b 5 0']);
        expect(errors).toEqual([gpu]);
        expect(left()).toBe(gpu);
      });

      test('one that throws only the second time is reported, and left failed', () => {
        const { all } = three();
        const [a, b] = all;
        const { program, errors, left } = playingOn();
        program.place(x10(a), { at: 0 });
        program.place(x10(b), { at: 0 });
        failNext(a);
        const second = new Error('second');
        const draw = b[drawTarget];
        let nth = 0;
        b[drawTarget] = () => {
          b.fail = ++nth === 2 ? second : null;
          draw();
        };
        program.write(50);
        expect(errors).toEqual([gpu, second]);
        expect(left()).toBe(second);
        program.write(60);
        expect(left()).toBeUndefined();
      });

      test("the host's draw(time) runs once, after it", () => {
        const { log, all } = three();
        const [a] = all;
        const program = createProgram({
          draw: (time) => log.push(`host ${time}`),
          onDrawError: () => true,
        });
        program.place(x10(a), { at: 0 });
        failNext(a);
        log.length = 0;
        program.write(50);
        expect(log).toEqual(['a 5 0', 'a 5 0', 'host 50']);
      });

      test('the picture is the one it leaves when none throws', () => {
        // Two that share an output, of which each draw covers the other.
        for (const failing of ['under', 'over']) {
          let picture = '';
          const make = (name: string, fails: number) => ({
            x: 0,
            [drawTarget]() {
              picture = fails-- > 0 ? 'half' : `${name} ${this.x}`;
              if (picture === 'half') throw gpu;
            },
          });
          const { program, left } = playingOn();
          for (const name of ['under', 'over']) {
            const t = make(name, name === failing ? 1 : 0);
            program.place(to(t, { x: 10, duration: 100, ...lin }), { at: 0 });
          }
          program.write(50);
          expect(picture).toBe('over 5');
          expect(left()).toBeUndefined();
        }
      });
    });

    describe('a target left failed', () => {
      test('is not drawn for that, but in its turn, which ends it', () => {
        const log: string[] = [];
        const a = drawer('a', log);
        const { program, errors, left } = playingOn();
        program.place(x10(a), { at: 0 });
        a.fail = gpu;
        program.write(50);
        a.fail = null;
        log.length = errors.length = 0;
        program.write(50);
        program.check();
        expect(log).toEqual([]);
        expect(left()).toBe(gpu);
        program.write(60);
        expect(log).toEqual(['a 6 0']);
        expect(errors).toEqual([]);
        expect(left()).toBeUndefined();
      });

      test('a draw of another does not end it, whatever they share', () => {
        const a = drawer('a', []);
        const b = drawer('b', []);
        const { program, left } = playingOn();
        const empty = program.mark();
        program.place(x10(a), { at: 0 });
        program.write(50);
        a.fail = gpu;
        program.rewind(empty);
        a.fail = null;
        // As a hook that makes a new drawer each time it runs.
        program.place(x10(b), { at: 0 });
        program.write(50);
        program.write(60);
        expect(left()).toBe(gpu);
        // Bound again, and drawn.
        program.place(x10(a), { at: 60 });
        program.write(70);
        expect(left()).toBeUndefined();
      });

      test('also one drawn at every write, by the next write that shows it', () => {
        const a = Object.assign(drawer('a', []), { [drawEachWrite]: true });
        const { program, left } = playingOn();
        const empty = program.mark();
        program.place(x10(a), { at: 0 });
        program.write(100);
        a.fail = gpu;
        program.write(100);
        a.fail = null;
        expect(left()).toBe(gpu);
        program.write(100);
        expect(left()).toBeUndefined();
        a.fail = gpu;
        program.rewind(empty);
        a.fail = null;
        program.write(100);
        expect(left()).toBe(gpu);
      });

      test('the first of several is given, until it is drawn', () => {
        const a = drawer('a', []);
        const b = drawer('b', []);
        const { program, left } = playingOn();
        program.place(x10(a), { at: 0 });
        program.place(x10(b), { at: 0 });
        a.fail = gpu;
        b.fail = new Error('b');
        program.write(50);
        expect(left()).toBe(gpu);
        a.fail = null;
        program.write(60);
        expect(left()).toBe(b.fail);
        b.fail = null;
        program.write(70);
        expect(left()).toBeUndefined();
      });
    });

    describe('a drawFailure', () => {
      // `under` failed, and `over` was drawn after it. A graphic whose draws
      // succeed draws `under` again only as it changes, with `over` after it.
      test('its draw at a write that changes nothing does not end the failure', () => {
        const log: string[] = [];
        const under = drawer('under', log, { records: true });
        const over = drawer('over', log);
        const { program, left } = playingOn();
        program.place(x10(under), { at: 0 });
        program.place(x10(over), { at: 0 });
        under.fail = gpu;
        program.write(50);
        under.fail = null;
        log.length = 0;
        program.write(50);
        expect(log).toEqual(['under 5 0']);
        expect(under.failure).toBeUndefined();
        expect(left()).toBe(gpu);
        program.write(60);
        expect(log.slice(1)).toEqual(['under 6 0', 'over 6 0']);
        expect(left()).toBeUndefined();
      });

      test('nor such a draw that fails and is drawn once more', () => {
        const under = drawer('under', [], { records: true });
        const { program, left } = playingOn();
        program.place(x10(under), { at: 0 });
        under.fail = gpu;
        program.write(50);
        failNext(under);
        program.write(50);
        expect(under.failure).toBeUndefined();
        expect(left()).toBe(gpu);
      });

      test('with drawEachWrite, every draw is in its turn', () => {
        const a = Object.assign(drawer('a', []), { failure: gpu });
        Object.assign(a, { [drawEachWrite]: true });
        const { program, left } = playingOn();
        program.place(x10(a), { at: 0 });
        a.fail = gpu;
        program.write(50);
        a.fail = null;
        program.write(50);
        expect(left()).toBeUndefined();
      });

      const failing = (gives: () => unknown) => {
        const log: string[] = [];
        const a = drawer('a', log);
        Object.defineProperty(a, drawFailure, { get: () => gives() });
        const { program, left } = playingOn();
        program.place(x10(a), { at: 0 });
        a.fail = gpu;
        program.write(50);
        a.fail = null;
        log.length = 0;
        return { a, program, log, left };
      };

      test('that ends with no draw: repaired by its author', () => {
        let failure: unknown = gpu;
        const { a, program, log, left } = failing(() => failure);
        expect(left()).toBe(gpu);
        failure = null;
        program.write(50);
        expect(log).toEqual([]);
        expect(left()).toBeUndefined();
        // For good, until a draw fails again.
        failure = gpu;
        expect(left()).toBeUndefined();
        a.fail = gpu;
        program.write(60);
        expect(left()).toBe(gpu);
      });

      test('that ends after such a draw failed too: repaired as well', () => {
        let failure: unknown = gpu;
        const { a, program, log, left } = failing(() => failure);
        a.fail = gpu;
        program.write(50);
        expect(log).toEqual(['a 5 0', 'a 5 0']);
        expect(left()).toBe(gpu);
        failure = null;
        expect(left()).toBeUndefined();
      });

      // Its canvas is repaired, not what was drawn after it: the draw that
      // succeeded may have painted over that.
      test('that ends after such a draw succeeded and the next failed: not repaired', () => {
        let failure: unknown = gpu;
        const { a, program, log, left } = failing(() => failure);
        program.write(50);
        a.fail = gpu;
        program.write(50);
        expect(log).toEqual(['a 5 0', 'a 5 0', 'a 5 0']);
        failure = null;
        expect(left()).toBe(gpu);
      });

      test('that never gave an error, or throws, says nothing', () => {
        expect(failing(() => null).left()).toBe(gpu);
        let read = () => gpu as unknown;
        const throwing = () => {
          throw new Error('broken');
        };
        const broken = failing(() => read());
        read = throwing;
        expect(broken.left()).toBe(gpu);
        const before = failing(() => read());
        read = () => null;
        expect(before.left()).toBe(gpu);
      });
    });

    describe('a write run from a draw', () => {
      const writes = (a: Drawer, write: () => void, skip = 0) => {
        const draw = a[drawTarget];
        a[drawTarget] = () => {
          draw();
          if (skip-- > 0) return;
          a[drawTarget] = draw;
          write();
        };
      };
      const setUp = () => {
        const log: string[] = [];
        const [a, b, c] = ['a', 'b', 'c'].map((n) => drawer(n, log)) as [
          Drawer,
          Drawer,
          Drawer,
        ];
        const program = createProgram({
          draw: (time) => log.push(`host ${time}`),
          onDrawError: () => true,
        });
        for (const t of [a, b, c]) program.place(x10(t), { at: 0 });
        log.length = 0;
        const left = () => program.leftFailed()?.cause;
        return { log, a, b, c, program, left };
      };

      test('in the pass: it is not drawn once more', () => {
        const { log, a, b, program, left } = setUp();
        failNext(a);
        writes(b, () => program.write(50));
        program.write(50);
        // c is still the pass's own.
        expect(log).toEqual(['a 5 0', 'b 5 0', 'host 50', 'c 5 0']);
        expect(left()).toBe(gpu);
        program.write(60);
        expect(left()).toBeUndefined();
      });

      test('as it is drawn once more: the rest is not, and what failed stays failed', () => {
        const { log, a, b, program, left } = setUp();
        failNext(a);
        writes(b, () => program.write(80), 1);
        program.write(50);
        expect(log).toEqual([
          ...['a 5 0', 'b 5 0', 'c 5 0', 'a 5 0', 'b 5 0'],
          ...['a 8 0', 'b 8 0', 'c 8 0', 'host 80'],
        ]);
        expect(left()).toBe(gpu);
        program.write(60);
        expect(left()).toBeUndefined();
      });
    });

    test("false: thrown out of the command, with the command's result", () => {
      const a = drawer('a', []);
      const { program, errors, left } = playingOn(() => false);
      program.place(x10(a), { at: 0 });
      program.write(50);
      a.fail = gpu;
      const e = thrown(() => program.reset({ at: 60 })) as TempoError;
      expect(e.cause).toBe(gpu);
      expect(e.reset).toBeDefined();
      expect(errors).toEqual([gpu]);
      expect(reported).toEqual([]);
      // It is the error leftFailed() gives.
      expect(left()).toBe(gpu);
      expect(program.leftFailed()).toBe(e);
      program.write(70);
    });

    // A canvas's drawers can share its drawFailure: one that never failed is
    // drawn too, after the ones that changed, and paints over them.
    test('a target drawn only for its drawFailure is left failed with the one that threw, until a write draws it in its turn', () => {
      const log: string[] = [];
      const a = drawer('a', log);
      const b = drawer('b', log);
      Object.defineProperty(b, drawFailure, { get: () => a.failure });
      const { program, left } = playingOn();
      program.place(x10(b), { at: 0 });
      program.place(to(a, { x: 10, duration: 1000, ...lin }), { at: 0 });
      program.write(100);
      // Its next draw fails, and the one after that succeeds.
      const draw = a[drawTarget];
      a[drawTarget] = () => {
        a[drawTarget] = draw;
        draw();
        a.failure = gpu;
        throw gpu;
      };
      log.length = 0;
      program.write(200);
      expect(log.splice(0)).toEqual(['a 2 0', 'b 10 0', 'a 2 0', 'b 10 0']);
      a.failure = undefined;
      expect(left()).toBe(gpu);
      program.write(300);
      expect(left()).toBe(gpu);
      program.write(50);
      expect(left()).toBeUndefined();
    });

    test("the host's draw(time) too, which is no target", () => {
      const errors: unknown[] = [];
      const program = createProgram({
        draw: () => {
          throw gpu;
        },
        onDrawError: (e, target) => (errors.push(e.cause, target), true),
      });
      program.write(0);
      expect(errors).toEqual([gpu, undefined]);
      expect(program.leftFailed()).toBeUndefined();
    });

    test('without it, a pass is drawn once, and nothing is kept', () => {
      const log: string[] = [];
      const a = drawer('a', log);
      const program = createProgram();
      program.place(x10(a), { at: 0 });
      a.fail = gpu;
      thrown(() => program.write(50));
      program.write(50);
      expect(log).toEqual(['a 5 0']);
      expect(program.leftFailed()).toBeUndefined();
    });
  });

  test("live, the error goes to 'error' once while the same target keeps throwing the same error, no player command throws 'draw', and the entries equal a manual program's", async () => {
    const log: string[] = [];
    const a = drawer('a', log, { records: true });
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const errors: TempoError[] = [];
    player.on('error', (e) => errors.push(e as TempoError));
    a.fail = new Error('gpu');
    const anim = to(a, { x: 100, duration: 100, ...lin });
    expect(() => player.play(anim)).not.toThrow();
    for (let t = 10; t <= 60; t += 10) {
      clock.advance(t);
      clock.tick();
    }
    expect(() => player.update(() => {})).not.toThrow();
    expect(() => player.write()).not.toThrow();
    expect(() => player.reset()).not.toThrow();
    await flush();
    expect(errors).toHaveLength(1);
    expect(errors[0]!.code).toBe('draw');
    expect(errors[0]!.cause).toBe(a.fail);
    // A different error is reported; a success in between lets the same
    // one be reported again.
    a.fail = new Error('other');
    player.play(set(a, { y: 5 }));
    await flush();
    expect(errors).toHaveLength(2);
    a.fail = null;
    player.play(set(a, { y: 6 }));
    a.fail = new Error('other');
    player.play(set(a, { y: 7 }));
    await flush();
    expect(errors).toHaveLength(3);
    const liveKinds = player.core.entries.map((e) => e.kind);
    // A draw the player did not make that succeeded (drawFailure gives
    // undefined since) lets the same error be reported again.
    a.fail = null;
    a[drawTarget]();
    a.fail = new Error('other');
    player.play(set(a, { y: 8 }));
    await flush();
    expect(errors).toHaveLength(4);
    player.dispose();

    // The same commands on a manual program, which throws instead, and
    // appends the same entries.
    const b = drawer('b', []);
    const program = createProgram();
    const anim2 = (vars: TweenVars) => set(b, vars);
    program.place(to(b, { x: 100, duration: 100, ...lin }), { at: 0 });
    program.write(60);
    b.fail = new Error('gpu');
    const r = thrown(() => program.reset({ at: 70 })) as TempoError;
    expect(r.code).toBe('draw');
    program.dropBefore(r.reset!);
    // A player's play() writes after it places; a manual program's place()
    // writes before, so each is followed by a write here.
    const play = (vars: TweenVars) => {
      try {
        program.place(anim2(vars), { at: 80 });
      } catch {
        // a draw error, the placement appended
      }
      try {
        program.write(80);
      } catch {
        // as above
      }
    };
    b.fail = new Error('other');
    play({ y: 5 });
    b.fail = null;
    play({ y: 6 });
    b.fail = new Error('other');
    play({ y: 7 });
    expect(b.y).toBe(7);
    expect(program.core.entries.map((e) => e.kind)).toEqual(liveKinds);
  });
});

describe('reports again after a draw the player did not make (§5.7)', () => {
  test('a success, then another failure, both outside the player: the same error again is reported (Opus and Fable, round 2)', async () => {
    const log: string[] = [];
    const a = drawer('a', log, { records: true });
    const player = createPlayer({ clock: new FakeClock() });
    const errors: TempoError[] = [];
    player.on('error', (e) => errors.push(e as TempoError));
    const A = new Error('gpu');
    a.fail = A;
    player.play(set(a, { y: 1 }));
    await flush();
    expect(errors).toHaveLength(1);
    // Outside the player: a success, then a failure with another error.
    a.fail = null;
    a[drawTarget]();
    a.fail = new Error('other');
    expect(() => a[drawTarget]()).toThrow('other');
    // The player's next draw fails with A again: reported.
    a.fail = A;
    player.play(set(a, { y: 2 }));
    await flush();
    expect(errors).toHaveLength(2);
    expect(errors[1]!.cause).toBe(A);
    // With nothing outside the player in between, A again is not.
    player.play(set(a, { y: 3 }));
    await flush();
    expect(errors).toHaveLength(2);
    player.dispose();
  });
});

describe('discrete properties (§5.3.1)', () => {
  function sourceTarget(src: string) {
    return {
      src,
      n: 0,
      [discreteProps]: new Set(['src']),
    };
  }

  test('switch at 0.5 and at switch, between endpoints that would otherwise interpolate', () => {
    const svgA = '<svg width="10"><rect width="1"/></svg>';
    const svgB = '<svg width="10"><rect width="9"/></svg>';
    for (const [from, to2] of [
      [svgA, svgB],
      ['Top 10', 'Top 20'],
    ] as const) {
      const t = sourceTarget(from);
      const program = createProgram();
      program.place(
        fromTo(t, { src: from }, { src: to2, duration: 100, ...lin }),
        { at: 0 }
      );
      program.write(49);
      expect(t.src).toBe(from);
      program.write(50);
      expect(t.src).toBe(to2);
      const u = sourceTarget(from);
      const p2 = createProgram();
      p2.place(
        to(u, {
          src: { from, to: to2, switch: 0.2 },
          duration: 100,
          ...lin,
        }),
        { at: 0 }
      );
      p2.write(19);
      expect(u.src).toBe(from);
      p2.write(20);
      expect(u.src).toBe(to2);
    }
  });

  test("a source with leading and trailing white space, and '+=10' set outside a tween, are written back character for character through capture and restore, and a capture of '+=10' starts from that string", () => {
    const spaced = '\n  <svg/>  \n';
    const t = sourceTarget(spaced);
    const program = createProgram();
    program.place(set(t, { src: 'B' }), { at: 10 });
    program.write(20);
    expect(t.src).toBe('B');
    program.restore();
    expect(t.src).toBe(spaced);
    // A captured start is the string as written.
    const p2 = createProgram();
    p2.place(to(t, { src: 'C', duration: 100, ...lin }), { at: 0 });
    p2.write(10);
    expect(t.src).toBe(spaced);
    p2.write(60);
    expect(t.src).toBe('C');
    p2.restore();
    expect(t.src).toBe(spaced);

    const r = sourceTarget('x');
    r.src = '+=10'; // as a shader's set() would
    const p3 = createProgram();
    p3.place(to(r, { src: 'D', duration: 100, ...lin }), { at: 0 });
    p3.write(10);
    expect(r.src).toBe('+=10');
    p3.write(70);
    expect(r.src).toBe('D');
    p3.restore();
    expect(r.src).toBe('+=10');
  });

  test('a number on a discrete property stays a number, never interpolated', () => {
    const t = { n: 1, [discreteProps]: new Set(['n']) };
    const program = createProgram();
    program.place(fromTo(t, { n: 1 }, { n: 3, duration: 100, ...lin }), {
      at: 0,
    });
    program.write(25);
    expect(t.n).toBe(1);
    program.write(75);
    expect(t.n).toBe(3);
  });

  test("a boolean on a discrete property is written as the boolean, never as a string, through a set and a tween's switch, and the check sees it (Sol's and Astra's cases)", () => {
    const seen: unknown[] = [];
    const t: Record<string | symbol, unknown> = {
      x: 'initial',
      y: 0,
      [discreteProps]: new Set(['x', 'y']),
      [acceptsValue](_p: string, v: unknown) {
        seen.push(v);
      },
    };
    const program = createProgram();
    program.place(set(t, { x: true }), { at: 0 });
    program.place(to(t, { y: false, duration: 100 }), { at: 0 });
    program.write(0);
    expect(t.x).toBe(true);
    expect(t.y).toBe(0);
    program.write(100);
    expect(t.y).toBe(false);
    expect(seen).toEqual(['initial', true, 0, false]);
    // A capture of the boolean starts from it.
    program.place(to(t, { x: 'b', duration: 100, ...lin }), { at: 200 });
    program.write(240);
    expect(t.x).toBe(true);
    program.write(300);
    expect(t.x).toBe('b');
    program.restore();
    expect([t.x, t.y]).toEqual(['initial', 0]);
  });

  test('an add track or a relative value in a tween on one is a bind error', () => {
    const t = sourceTarget('a');
    const program = createProgram();
    for (const anim of [
      to(t, { src: '+=1', duration: 10 }),
      to(t, { src: 'b', duration: 10, compose: 'add' }),
      fromTo(t, { src: 'a' }, { src: '-=1', duration: 10 }),
    ]) {
      const e = thrown(() => program.place(anim, { at: 0 })) as TempoError;
      expect(e.code).toBe('bind');
    }
    expect(program.targets()).toEqual([]);
  });

  test('a string property not named there keeps its parsing', () => {
    const t = { src: '0px', [discreteProps]: new Set(['other']) };
    const program = createProgram();
    program.place(to(t, { src: '10px', duration: 100, ...lin }), { at: 0 });
    program.write(50);
    expect(t.src).toBe('5px');
  });
});

describe('value checks (§5.3.1)', () => {
  test('called for every authored value, each keyframe included, and every baseline read; a throw is a bind error with the thrown error as cause', () => {
    const seen: [string, unknown][] = [];
    const t = {
      x: 1,
      y: 'a',
      [acceptsValue](prop: string, value: number | string | boolean) {
        seen.push([prop, value]);
      },
    };
    const program = createProgram();
    program.place(to(t, { x: [2, 3, 4], duration: 100, ...lin }), { at: 0 });
    // The baseline, then each keyframe's value with its start.
    expect(seen[0]).toEqual(['x', 1]);
    expect(seen.map(([, v]) => v)).toEqual(
      expect.arrayContaining([1, 2, 3, 4])
    );
    seen.length = 0;
    // y is not discrete: the writer writes the boolean as a string, and
    // the check sees both.
    program.place(set(t, { y: true as never }), { at: 200 });
    expect(seen).toContainEqual(['y', true]);
    expect(seen).toContainEqual(['y', 'true']);
    seen.length = 0;
    program.place(fromTo(t, { x: () => 5 }, { x: '+=2', duration: 10 }), {
      at: 300,
    });
    // Function values and relative values resolved.
    expect(seen).toEqual([
      ['x', 5],
      ['x', 7],
    ]);
  });

  test("the check sees each value in the type the writer writes it: over a string baseline a number is written, and checked, as a string (Sol's case)", () => {
    const seen: unknown[] = [];
    const only = (v: unknown) => {
      if (v !== 'auto' && typeof v !== 'number') {
        throw new Error('only auto or a number');
      }
    };
    const t = {
      x: 'auto',
      [acceptsValue](_: string, v: unknown) {
        seen.push(v);
        only(v);
      },
      [drawTarget]() {
        only(t.x);
      },
    };
    const program = createProgram();
    const e = thrown(() =>
      program.place(fromTo(t, { x: 0 }, { x: 100, duration: 100, ...lin }), {
        at: 0,
      })
    ) as TempoError;
    expect(e.code).toBe('bind');
    expect(seen).toEqual(['auto', 0, '0']);
    // Over a number baseline the number is written, and checked, as one.
    const n = { x: 0, [acceptsValue]: (_: string, v: unknown) => only(v) };
    program.place(fromTo(n, { x: 0 }, { x: 100, duration: 100, ...lin }), {
      at: 0,
    });
    program.write(50);
    expect(n.x).toBe(50);
  });

  test("a relative value over a captured start is checked resolved over the capture at place(), as fromTo's would be (Sol's case)", () => {
    const refusal = new Error('no 7');
    const seen: unknown[] = [];
    const t = {
      x: 1,
      [acceptsValue](_: string, value: unknown) {
        seen.push(value);
        if (value === 7) throw refusal;
      },
    };
    const program = createProgram();
    const e = thrown(() =>
      program.place(to(t, { x: '+=6', duration: 100, ...lin }), { at: 0 })
    ) as TempoError;
    expect(e.code).toBe('bind');
    expect(e.cause).toBe(refusal);
    expect(program.targets()).toEqual([]);
    // Over a capture a write put there, and as a relative start.
    program.place(to(t, { x: 3, duration: 100, ...lin }), { at: 0 });
    seen.length = 0;
    expect(
      (
        thrown(() =>
          program.place(to(t, { x: '+=4', duration: 100, ...lin }), {
            at: 100,
          })
        ) as TempoError
      ).cause
    ).toBe(refusal);
    expect(seen).toContain(7);
    expect(
      (
        thrown(() =>
          program.place(
            fromTo(t, { x: '+=4' }, { x: 9, duration: 100, ...lin }),
            { at: 100 }
          )
        ) as TempoError
      ).cause
    ).toBe(refusal);
    program.place(to(t, { x: '+=5', duration: 100, ...lin }), { at: 100 });
    program.write(200);
    expect(t.x).toBe(8);
  });

  test('a relative value is checked only in the form the writer writes: over a string baseline, as a string (Fable, round 2)', () => {
    const seen: unknown[] = [];
    const t = {
      x: '10',
      [acceptsValue](_: string, value: unknown) {
        seen.push(value);
        if (typeof value !== 'string') throw new Error('strings only');
      },
    };
    const program = createProgram();
    program.place(to(t, { x: '15', duration: 100, ...lin }), { at: 0 });
    program.place(to(t, { x: '+=5', duration: 100, ...lin }), { at: 100 });
    program.place(fromTo(t, { x: '10' }, { x: '+=5', duration: 100, ...lin }), {
      at: 200,
    });
    expect(seen.every((v) => typeof v === 'string')).toBe(true);
    program.write(300);
    expect(t.x).toBe('15');
  });

  test('a refused keyframe in the middle refuses the animation, and nothing is appended', () => {
    const refusal = new Error('no 7');
    const t = {
      x: 1,
      [acceptsValue](_: string, value: unknown) {
        if (value === 7) throw refusal;
      },
    };
    const program = createProgram();
    const e = thrown(() =>
      program.place(to(t, { x: [2, 7, 4], duration: 100 }), { at: 0 })
    ) as TempoError;
    expect(e.code).toBe('bind');
    expect(e.cause).toBe(refusal);
    expect(program.targets()).toEqual([]);
    const e2 = thrown(() =>
      program.place(fromTo(t, { x: 5 }, { x: '+=2', duration: 10 }), {
        at: 0,
      })
    ) as TempoError;
    expect(e2.cause).toBe(refusal);
  });

  test('a refused baseline is a bind error', () => {
    const refusal = new Error('bad base');
    const t = {
      x: 7,
      [acceptsValue](_: string, value: unknown) {
        if (value === 7) throw refusal;
      },
    };
    const e = thrown(() =>
      createProgram().place(to(t, { x: 1, duration: 10 }), { at: 0 })
    ) as TempoError;
    expect(e.code).toBe('bind');
    expect(e.cause).toBe(refusal);
  });
});
