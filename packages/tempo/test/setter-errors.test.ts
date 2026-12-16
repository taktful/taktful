import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  createProgram,
  delay,
  drawEachWrite,
  drawFailure,
  drawTarget,
  fromTo,
  set,
  timeline,
  to,
} from '../src/index.ts';
import { morph } from '../src/path.ts';
import { settleIndexSwitch } from '../src/player.ts';
import { FakeClock } from './support/fake-clock.ts';

// A write still reaches the other properties, settlements, markers and
// draws after a setter throws (items 216 and 217).
const reported: unknown[] = [];
beforeEach(() => {
  reported.length = 0;
  vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const linear = { duration: 1000, ease: 'linear' } as const;
function box(message = 'setter') {
  let value = 0;
  const b = {
    broken: false,
    assignFirst: false,
    calls: [] as number[],
    drawn: [] as number[],
    before: undefined as (() => void) | undefined,
    get x() {
      return value;
    },
    set x(v: number) {
      b.calls.push(v);
      b.before?.();
      if (!b.broken || b.assignFirst) value = v;
      if (b.broken) throw new Error(message);
    },
    [drawTarget]() {
      b.drawn.push(value);
    },
  };
  return b;
}

function element() {
  const el = document.createElement('div');
  el.setAttribute('data-x', '0');
  el.setAttribute('data-y', '0');
  document.body.append(el);
  const setAttribute = el.setAttribute.bind(el);
  const state = {
    el,
    broken: false,
    once: false,
    calls: [] as string[],
    values: () => [el.getAttribute('data-x'), el.getAttribute('data-y')],
    tween: to(el, { 'attr:data-x': 1, 'attr:data-y': 1, ...linear }),
  };
  el.setAttribute = (key, v) => {
    state.calls.push(key + '=' + v);
    if (state.broken && key === 'data-x' && v === '0') {
      if (state.once) state.broken = false;
      throw new Error('detach');
    }
    setAttribute(key, v);
  };
  return state;
}

function faultyEase() {
  const f = {
    broken: false,
    ease: vi.fn((t: number) => {
      if (f.broken) throw new Error('ease');
      return t;
    }),
  };
  return f;
}

function live() {
  const clock = new FakeClock();
  const draws: number[] = [];
  const player = createPlayer({ clock, draw: (t) => draws.push(t) });
  const frame = (time: number) => {
    clock.moveTo(time);
    try {
      clock.frameOnly();
    } finally {
      clock.paint();
    }
  };
  return { clock, player, draws, frame };
}

describe.each([true, false])('player, natural end heap %s', (on) => {
  const saved = settleIndexSwitch.on;
  beforeEach(() => {
    settleIndexSwitch.on = on;
  });
  afterEach(() => {
    settleIndexSwitch.on = saved;
  });

  test('a standing fault leaves the other playback its frames, end and marker', async () => {
    const { player, draws, frame } = live();
    const b = box();
    const other = { y: 0 };
    const markers: number[] = [];
    player.on('marker', (m) => markers.push(m.time));
    player.play(to(b, { x: 1, ...linear }));
    const pb = player.play(
      timeline()
        .to(other, { y: 1, duration: 100, ease: 'linear' })
        .marker('end')
    );
    b.broken = true;
    for (const t of [50, 100, 150]) {
      b.calls.length = draws.length = 0;
      expect(() => frame(t)).toThrow('setter');
      expect(b.calls).toEqual([t / 1000]);
      expect(draws).toEqual([t]);
      expect(other.y).toBe(Math.min(1, t / 100));
      expect(pb.state).toBe(t < 100 ? 'running' : 'ended');
    }
    b.broken = false;
    frame(200);
    expect(player.check()).toEqual([]);
    expect(await pb.finished).toEqual({ outcome: 'ended' });
    expect(markers).toEqual([100]);
    expect(reported).toEqual([]);
    player.dispose();
  });

  test('update renders the other value, checks and rewrites both, then throws the first error', () => {
    const { player, clock, draws } = live();
    const b = box();
    const other = { y: 0 };
    player.play(to(b, { x: 1, ...linear }));
    player.play(to(other, { y: 1, ...linear }));
    b.broken = true;
    b.calls.length = draws.length = 0;
    clock.moveTo(150);
    let read = -1;
    expect(() =>
      player.update(() => {
        read = other.y;
        other.y = 42;
        b.broken = false;
        throw new Error('render');
      })
    ).toThrow('setter');
    expect(read).toBe(0.15);
    expect(b.calls).toEqual([0.15, 0.15]);
    expect([b.x, other.y]).toEqual([0.15, 0.15]);
    expect(draws).toEqual([150, 150]);
    expect(reported.map(String)).toEqual(['Error: render']);
    player.dispose();
  });

  test('a setter that disposes the player stops update before the render', () => {
    const { player, clock, draws } = live();
    const b = box();
    player.play(to(b, { x: 1, ...linear }));
    clock.moveTo(150);
    draws.length = 0;
    b.before = () => player.dispose();
    b.broken = true;
    const render = vi.fn();
    expect(() => player.update(render)).toThrow('setter');
    expect(render).not.toHaveBeenCalled();
    expect(draws).toEqual([]);
    expect(reported).toEqual([]);
  });

  test('update reports errors in order when a setter disposes the player in the second write', () => {
    const { player, clock } = live();
    const a = box('first a');
    const b = box('first b');
    for (const target of [a, b]) player.play(to(target, { x: 1, ...linear }));
    a.broken = b.broken = true;
    clock.moveTo(150);
    expect(() =>
      player.update(() => {
        a.before = () => {
          player.dispose();
          throw new Error('second a');
        };
        b.before = () => {
          throw new Error('second b');
        };
      })
    ).toThrow('first a');
    expect(reported.map(String)).toEqual([
      'Error: first b',
      'Error: second a',
      'Error: second b',
    ]);
  });

  function failTimerCancellation(clock: FakeClock) {
    vi.spyOn(clock, 'timeout').mockReturnValueOnce(() => {
      throw new Error('timer');
    });
  }

  test.each([
    ['setter', false],
    ['timer', true],
    ['setter', true],
  ] as const)(
    'update keeps the first %s error when the draw disposes the player, timer throws %s',
    (first, timerThrows) => {
      const clock = new FakeClock();
      const player = createPlayer({
        clock,
        draw(t) {
          if (t === 150) player.dispose();
        },
      });
      const b = box();
      if (timerThrows) failTimerCancellation(clock);
      player.play(to(b, { x: 1, duration: timerThrows ? 100 : 1000 }));
      b.broken = first === 'setter';
      clock.moveTo(150);
      const render = vi.fn();
      expect(() => player.update(render)).toThrow(first);
      expect(render).not.toHaveBeenCalled();
      expect(() => player.write()).toThrow('the player is disposed');
      expect(reported.map(String)).toEqual(
        first === 'setter' && timerThrows ? ['Error: timer'] : []
      );
    }
  );

  test('update requests idle work after a first-write settlement error', () => {
    const { player, clock } = live();
    const d = 'M0 0 L10 0 Z';
    player.play(
      delay(
        fromTo(
          { d },
          { d },
          { d: { to: 'M0 0 L0 10 Z', morph: morph() }, ...linear }
        ),
        500
      )
    );
    failTimerCancellation(clock);
    player.play(to({ x: 0 }, { x: 1, duration: 100 }));
    // Offer idle time only now, so play has no request outstanding.
    const idle = vi.fn(() => () => {});
    Object.assign(clock, { idle });
    clock.moveTo(150);
    expect(() => player.update()).toThrow('timer');
    expect(idle).toHaveBeenCalledOnce();
    player.dispose();
  });

  test('the setter throws first, then the settlement cancels its timer and throws', () => {
    const { player, clock, frame, draws } = live();
    const b = box();
    player.play(to(b, { x: 1, ...linear }));
    const timeout = clock.timeout.bind(clock);
    clock.timeout = (at, cb) => {
      const cancel = timeout(at, cb);
      return () => {
        cancel();
        throw new Error('timer');
      };
    };
    const pb = player.play(to({ y: 0 }, { y: 1, duration: 100 }));
    b.broken = true;
    draws.length = 0;
    expect(() => frame(150)).toThrow('setter');
    expect(pb.state).toBe('ended');
    expect(draws).toEqual([150]);
    expect(reported.map(String)).toEqual(['Error: timer']);
    player.dispose();
  });

  test('a frame tries a detached property once, puts its sibling back and writes the other target', () => {
    const { player, draws, frame } = live();
    const e = element();
    const other = { y: 0 };
    player.play(e.tween);
    player.play(to(other, { y: 1, ...linear }));
    frame(50);
    e.el.remove();
    e.broken = true;
    e.calls.length = draws.length = 0;
    for (const t of [100, 150]) {
      expect(() => frame(t)).toThrow('detach');
      expect(other.y).toBe(t / 1000);
      expect(e.values()).toEqual(['0.05', '0']);
    }
    expect(e.calls).toEqual(['data-x=0', 'data-y=0', 'data-x=0']);
    expect(draws).toEqual([100, 150]);
    e.broken = false;
    e.calls.length = 0;
    frame(200);
    expect(e.values()).toEqual(['0', '0']);
    frame(250);
    expect(e.calls).toEqual(['data-x=0']);
    expect(reported).toEqual([]);
    player.dispose();
  });

  test.each([false, true])(
    'a failed put-back still draws the painted frame and wakes a detached element, assign first %s',
    (assignFirst) => {
      const { player, clock, draws, frame } = live();
      const b = box('put-back');
      const other = { y: 0 };
      const e = element();
      const pb = player.play(to(b, { x: 1, ...linear }));
      player.play(to(other, { y: 1, ...linear }));
      // No record at the snapshot, so only the window's list of
      // targets found detached can wake this one for the next frame.
      player.play(delay(e.tween, 175));
      clock.moveTo(150);
      clock.frameOnly();
      e.el.remove();
      b.calls.length = b.drawn.length = draws.length = 0;
      b.assignFirst = assignFirst;
      b.before = () => {
        b.broken = b.calls.length === 2;
      };
      expect(() => pb.cancel()).toThrow('put-back');
      const held = b.calls[0]!;
      expect(held).toBeGreaterThan(0.15);
      expect(b.drawn).toEqual([held, assignFirst ? 0.15 : held]);
      expect(other.y).toBe(0.15);
      expect(draws).toHaveLength(2);
      expect(draws[1]).toBe(150);
      expect(draws[0]).toBeGreaterThan(150);
      expect(e.values()).toEqual(['0', '0']);
      document.body.append(e.el);
      clock.paint();
      frame(200);
      expect(e.values()).toEqual(['0.025', '0.025']);
      expect(b.calls).toEqual([held, 0.15, held]);
      expect(b.x).toBe(held);
      player.dispose();
    }
  );

  test('the command throws first and the put-back reports its own error', () => {
    const { player, clock, draws } = live();
    const a = box('command');
    const b = box('put-back');
    player.play(to(a, { x: 1, ...linear }));
    player.play(to(b, { x: 1, ...linear }));
    clock.moveTo(150);
    clock.frameOnly();
    a.broken = true;
    b.calls.length = draws.length = 0;
    b.before = () => {
      b.broken = b.calls.length === 2;
    };
    expect(() => player.reset()).toThrow('command');
    expect(reported.map(String)).toEqual(['Error: put-back']);
    expect(draws.at(-1)).toBe(150);
    clock.paint();
    player.dispose();
  });

  test('an isConnected getter that throws in the put-back leaves the other properties their painted values', () => {
    const { player, clock, draws, frame } = live();
    const e = element();
    const other = { y: 0 };
    const pb = player.play(e.tween);
    player.play(to(other, { y: 1, ...linear }));
    clock.moveTo(150);
    clock.frameOnly();
    let armed = true;
    Object.defineProperty(e.el, 'isConnected', {
      get() {
        if (armed && Number(e.values()[0]) > 0.15) {
          armed = false;
          throw new Error('connected');
        }
        return true;
      },
    });
    draws.length = 0;
    expect(() => pb.finish()).toThrow('connected');
    expect(e.values()[1]).toBe('0.15');
    expect(other.y).toBe(0.15);
    expect(draws.at(-1)).toBe(150);
    clock.paint();
    e.calls.length = 0;
    frame(200);
    expect(e.calls).toHaveLength(2);
    player.dispose();
  });

  test('a play from a target draw runs its own pass even when a setter throws', () => {
    const { player, clock, draws, frame } = live();
    const b = box();
    let armed = false;
    const a = {
      x: 0,
      [drawTarget]() {
        if (!armed) return;
        armed = false;
        clock.moveTo(150);
        b.broken = true;
        player.play(set({ x: 0 }, { x: 1 }));
      },
    };
    player.play(to(a, { x: 1, ...linear }));
    player.play(to(b, { x: 1, ...linear }));
    draws.length = 0;
    armed = true;
    frame(100);
    expect(draws).toEqual([150]);
    expect(player.core.entries).toHaveLength(2);
    player.dispose();
  });

  test('a sampling throw in update leaves the render, settlement, draws and second write to run', () => {
    const { player, clock, draws } = live();
    const other = { y: 0 };
    const pb = player.play(to(other, { y: 1, duration: 100 }));
    const e = element();
    player.play(e.tween);
    vi.spyOn(e.el, 'isConnected', 'get').mockImplementationOnce(() => {
      throw new Error('sampling');
    });
    clock.moveTo(150);
    draws.length = 0;
    const seen: unknown[] = [];
    expect(() =>
      player.update(() => seen.push(e.values(), other.y, pb.state))
    ).toThrow('sampling');
    expect(seen).toEqual([['0', '0'], 1, 'ended']);
    expect(draws).toEqual([150, 150]);
    expect(e.values()).toEqual(['0.15', '0.15']);
    expect(player.check()).toEqual([]);
    player.dispose();
  });

  test('a standing ease fault leaves the other playback its frames, marker and end', async () => {
    const { player, draws, frame } = live();
    const a = { x: 0 };
    const b = { y: 0 };
    const markers: number[] = [];
    player.on('marker', (m) => markers.push(m.time));
    const f = faultyEase();
    const faulty = player.play(to(a, { x: 1, duration: 200, ease: f.ease }));
    const other = player.play(
      timeline().to(b, { y: 1, duration: 100, ease: 'linear' }).marker('end')
    );
    f.ease.mockClear();
    f.broken = true;
    draws.length = 0;
    for (const t of [50, 100, 150]) {
      expect(() => frame(t)).toThrow('ease');
      expect([a.x, b.y]).toEqual([0, Math.min(1, t / 100)]);
      expect(player.check()).toEqual([]);
    }
    expect(draws).toEqual([50, 100, 150]);
    expect(await other.finished).toEqual({ outcome: 'ended' });
    expect(markers).toEqual([100]);
    // The end value needs no ease.
    frame(200);
    expect(faulty.state).toBe('ended');
    expect(a.x).toBe(1);
    expect(f.ease).toHaveBeenCalledTimes(3);
    expect(reported).toEqual([]);
    player.dispose();
  });

  test('update tries a standing sampling fault twice and play waits for a clean write', () => {
    const { player, clock, draws } = live();
    const a = { x: 0 };
    const b = { y: 0 };
    const f = faultyEase();
    player.play(to(a, { x: 1, ...linear, ease: f.ease }));
    player.play(to(b, { y: 1, ...linear }));
    clock.moveTo(100);
    player.write();
    f.broken = true;
    clock.moveTo(200);
    draws.length = 0;
    const seen: number[][] = [];
    expect(() => player.update(() => seen.push([a.x, b.y]))).toThrow('ease');
    expect(seen).toEqual([[0.1, 0.2]]);
    expect(draws).toEqual([200, 200]);
    expect(reported.map(String)).toEqual(['Error: ease']);
    const anim = set({ z: 0 }, { z: 1 });
    expect(() => player.play(anim)).toThrow('ease');
    expect(player.core.entries).toHaveLength(2);
    f.broken = false;
    player.play(anim);
    expect(a.x).toBe(0.2);
    expect(player.core.entries).toHaveLength(3);
    player.dispose();
  });

  test('play places nothing while the setter throws, cancel and reset act before they throw', () => {
    const { player, clock, draws } = live();
    const b = box();
    const pb = player.play(to(b, { x: 1, ...linear }));
    clock.moveTo(150);
    b.broken = true;
    draws.length = 0;
    expect(() => player.play(set({ y: 0 }, { y: 1 }))).toThrow('setter');
    expect(player.core.entries).toHaveLength(1);
    expect(() => pb.cancel()).toThrow('setter');
    expect(pb.state).toBe('cancelled');
    expect(() => player.reset()).toThrow('setter');
    expect(player.core.entries.map((e) => e.kind)).toEqual(['reset']);
    expect(draws).toEqual([150, 150, 150]);
    player.dispose();
  });
});

describe('program', () => {
  test.each([false, true])(
    'draws and checks a single property whose setter throws, assign first %s',
    (assignFirst) => {
      const b = box();
      const checks: string[][] = [];
      const draws: number[] = [];
      const program = createProgram({
        draw(t) {
          draws.push(t);
          checks.push(program.check().map((v) => v.channel));
          if (b.broken) throw new Error('draw');
        },
      });
      program.place(to(b, { x: 1, ...linear }), { at: 0 });
      program.write(50);
      b.drawn.length = draws.length = checks.length = 0;
      b.assignFirst = assignFirst;
      b.broken = true;
      expect(() => program.write(150)).toThrow('setter');
      expect(checks).toEqual([assignFirst ? [] : ['prop:x']]);
      expect(b.drawn).toEqual([assignFirst ? 0.15 : 0.05]);
      expect(draws).toEqual([150]);
      expect(reported).toEqual([expect.objectContaining({ code: 'draw' })]);
      expect(() => program.restore()).toThrow('setter');
      expect(b.drawn).toEqual(assignFirst ? [0.15, 0] : [0.05, 0.05]);
      expect(draws).toEqual([150, 150]);
    }
  );

  test.each(['write', 'restore'])(
    '%s keeps the setter error and reports the drawTarget getter error',
    (kind) => {
      const b = box();
      const other = { y: 0 };
      const draws: number[] = [];
      const program = createProgram({ draw: (t) => draws.push(t) });
      program.place(to(b, { x: 1, ...linear }), { at: 0 });
      program.place(to(other, { y: 1, ...linear }), { at: 0 });
      program.write(50);
      draws.length = 0;
      b.broken = true;
      const getter = new Error('drawTarget getter');
      Object.defineProperty(b, drawTarget, {
        get() {
          throw getter;
        },
      });
      expect(() =>
        kind === 'write' ? program.write(100) : program.restore()
      ).toThrow('setter');
      expect(reported).toEqual([getter]);
      expect(other.y).toBe(kind === 'write' ? 0.1 : 0);
      expect(draws).toEqual([kind === 'write' ? 100 : 50]);
    }
  );

  test('a setter runs a write, then assigns and throws, and the outer draw sees the final value once', () => {
    const b = box();
    const program = createProgram();
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    b.assignFirst = true;
    b.before = () => {
      b.before = undefined;
      program.write(50);
      b.broken = true;
    };
    expect(() => program.write(150)).toThrow('setter');
    expect(b.drawn).toEqual([0.05, 0.15]);
  });

  test('update retries both failures and reports the second before the render error', () => {
    const a = box('first'),
      b = box('second');
    const other = { y: 0 };
    const program = createProgram();
    for (const target of [a, b])
      program.place(to(target, { x: 1, ...linear }), { at: 0 });
    program.place(to(other, { y: 1, ...linear }), { at: 0 });
    a.broken = b.broken = true;
    a.calls.length = b.calls.length = 0;
    let read = -1;
    expect(() =>
      program.update(150, () => {
        read = other.y;
        a.broken = b.broken = false;
        other.y = 42;
        throw new Error('render');
      })
    ).toThrow('first');
    expect(read).toBe(0.15);
    expect([a.x, b.x, other.y]).toEqual([0.15, 0.15, 0.15]);
    for (const target of [a, b]) expect(target.calls).toEqual([0.15, 0.15]);
    expect(reported.map(String)).toEqual(['Error: second', 'Error: render']);
  });

  test('update with inPage tries the failed detach once in the first write and writes again after the render', () => {
    const a = box();
    const other = { y: 0 };
    const program = createProgram();
    program.place(to(a, { x: 1, ...linear }), { at: 0 });
    program.place(to(other, { y: 1, ...linear }), { at: 0 });
    program.write(50);
    a.calls.length = 0;
    a.broken = true;
    let read: number[] = [];
    expect(() =>
      program.update(
        150,
        () => {
          read = [other.y, ...a.calls];
        },
        { inPage: new Set([other]) }
      )
    ).toThrow('setter');
    expect(read).toEqual([0.15, 0]);
    expect(a.calls).toEqual([0, 0.15]);
    expect(reported.map(String)).toEqual(['Error: setter']);
  });

  test.each(['restore', 'empty mark', 'nonempty mark'])(
    '%s puts the others back and draws, then a restore retries just the failure',
    (kind) => {
      const a = box();
      const b = box();
      const draws: number[] = [];
      const program = createProgram({ draw: (t) => draws.push(t) });
      const empty = program.mark();
      program.place(to(a, { x: 1, ...linear }), { at: 0 });
      const mark = program.mark();
      program.place(to(b, { x: 1, ...linear }), { at: 0 });
      program.write(150);
      a.broken = true;
      draws.length = a.calls.length = b.calls.length = 0;
      expect(() =>
        kind === 'restore'
          ? program.restore()
          : program.rewind(kind === 'empty mark' ? empty : mark)
      ).toThrow('setter');
      expect([a.x, b.x]).toEqual([0.15, 0]);
      expect(draws).toEqual([150]);
      expect(program.core.entries).toHaveLength(
        kind === 'nonempty mark' ? 1 : 2
      );
      a.broken = false;
      program.restore();
      expect(a.x).toBe(0);
      expect(a.calls).toEqual([0, 0]);
      expect(b.calls).toEqual([0]);
    }
  );

  test('place retries a failed reset before it reads the new baseline', () => {
    const program = createProgram();
    const b = box();
    program.place(set(b, { x: 9 }), { at: 0 });
    program.write(0);
    b.broken = true;
    expect(() => program.reset({ at: 100 })).toThrow('setter');
    const anim = to(b, { x: 10, duration: 100, ease: 'linear' });
    expect(() => program.place(anim, { at: 100 })).toThrow('setter');
    expect(program.core.entries.map((e) => e.kind)).toEqual(['place', 'reset']);
    expect(b.x).toBe(9);

    // Binding against the 9 still on the page would restore 9 and start
    // the tween there too (item 236).
    b.broken = false;
    program.place(anim, { at: 110 });
    program.write(160);
    expect(b.x).toBe(5);
    program.restore();
    expect(b.x).toBe(0);
  });

  test('a failed place before the append draws but adds no entry', () => {
    const b = box();
    const draws: number[] = [];
    const program = createProgram({ draw: (t) => draws.push(t) });
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    b.broken = true;
    draws.length = 0;
    expect(() => program.place(set({ y: 0 }, { y: 1 }), { at: 150 })).toThrow(
      'setter'
    );
    expect(program.core.entries).toHaveLength(1);
    expect(draws).toEqual([150]);
  });
});

describe('a detach while sampling', () => {
  function setup() {
    const e = element();
    const b = box();
    const draws: number[] = [];
    const program = createProgram({ draw: (t) => draws.push(t) });
    program.place(e.tween, { at: 0 });
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    program.write(50);
    e.el.remove();
    e.broken = true;
    e.calls.length = b.calls.length = draws.length = 0;
    return { e, b, program, draws };
  }

  test.each(['standing', 'once', 'touched only'])(
    'tries a failed key once and restores its sibling (%s)',
    (kind) => {
      const { e, b, program, draws } = setup();
      if (kind === 'touched only') {
        document.body.append(e.el);
        program.place(to(e.el, { 'attr:data-y': 1, ...linear }), { at: 50 });
        e.el.remove();
        draws.length = 0;
      }
      const t = kind === 'touched only' ? 50 : 150;
      e.once = kind === 'once';
      expect(() => program.write(t)).toThrow('detach');
      expect(e.calls).toEqual(['data-x=0', 'data-y=0']);
      expect(e.values()).toEqual(['0.05', '0']);
      expect(b.x).toBe(t / 1000);
      expect(draws).toEqual([t]);
      if (!e.once) {
        e.calls.length = 0;
        expect(() => program.write(t)).toThrow('detach');
        expect(e.calls).toEqual(['data-x=0']);
        e.broken = false;
      }
      e.calls.length = 0;
      program.write(t);
      expect(e.values()).toEqual(['0', '0']);
      program.write(t + 50);
      expect(e.calls).toEqual(['data-x=0']);
      expect(reported).toEqual([]);
    }
  );

  test('check names the failed put-back until the retry succeeds', () => {
    const { e, program } = setup();
    expect(() => program.write(150)).toThrow('detach');
    document.body.append(e.el);
    const messages = () => program.check().map((v) => v.message);
    // The target is dormant, including the property that was put back.
    expect(messages()).toEqual([
      expect.stringContaining('a setter threw while putting back the baseline'),
      expect.stringContaining('a setter threw while putting back the baseline'),
    ]);
    e.broken = false;
    program.write(150);
    expect(messages()).toEqual([
      expect.stringContaining('put back outside update()'),
      expect.stringContaining('put back outside update()'),
    ]);
  });

  test('check names a drawTarget getter that threw after the baseline was put back', () => {
    let broken = false;
    const target = {
      x: 0,
      get [drawTarget]() {
        if (broken) throw new Error('draw key');
        return undefined;
      },
    };
    const program = createProgram();
    program.place(to(target, { x: 1, ...linear }), { at: 0 });
    program.write(50);
    broken = true;
    let message: string | undefined;
    const render = () => {
      message = program.check().find((v) => v.message)?.message;
      broken = false;
    };
    expect(() => program.update(150, render, { inPage: new Set() })).toThrow(
      'draw key'
    );
    expect(message).toContain('drawTarget getter threw');
    expect(target.x).toBe(0.15);
    expect(reported).toEqual([]);
  });

  test.each(['yx', 'xy'])(
    'check names a setter that threw when the drawTarget getter threw too (keys %s)',
    (order) => {
      let x = 0;
      let broken = false;
      const target: Record<string | symbol, unknown> = {};
      for (const k of order)
        if (k === 'y') target.y = 0;
        else
          Object.defineProperty(target, 'x', {
            get: () => x,
            set: (v: number) => {
              if (broken) throw new Error('setter');
              x = v;
            },
            enumerable: true,
          });
      Object.defineProperty(target, drawTarget, {
        get: () => {
          if (broken) throw new Error('draw key');
          return undefined;
        },
      });
      const program = createProgram();
      const values = order === 'yx' ? { y: 1, x: 1 } : { x: 1, y: 1 };
      program.place(to(target, { ...values, ...linear }), { at: 0 });
      program.write(50);
      broken = true;
      let messages: string[] = [];
      const render = () => {
        messages = program.check().flatMap((v) => v.message ?? []);
        broken = false;
      };
      expect(() =>
        program.update(150, render, { inPage: new Set() })
      ).toThrow();
      expect(messages).toHaveLength(2);
      for (const m of messages) expect(m).toContain('a setter threw');
    }
  );

  test.each(['write', 'restore'])(
    'check names what threw on the latest attempt to put the baseline back (%s)',
    (retry) => {
      const target = box();
      let broken = false;
      Object.defineProperty(target, drawTarget, {
        get() {
          if (broken) throw new Error('draw key');
          return undefined;
        },
      });
      const other = box();
      const program = createProgram();
      program.place(to([target, other], { x: 1, ...linear }), { at: 0 });
      program.write(50);
      target.broken = broken = true;
      const messages: (string | undefined)[] = [];
      const check = () => {
        messages.push(program.check().find((v) => v.message)?.message);
      };
      const render = () => {
        check();
        target.broken = false;
        // restore wakes every target after the setters, so check from
        // the next setter while the target is still dormant.
        if (retry === 'restore') other.before = check;
        try {
          if (retry === 'restore') program.restore();
          else program.write(150);
        } finally {
          if (retry === 'write') check();
          other.before = undefined;
          broken = false;
        }
      };
      expect(() =>
        program.update(150, render, { inPage: new Set([other]) })
      ).toThrow('setter');
      expect(reported.map(String)).toEqual([
        'Error: draw key',
        'Error: draw key',
      ]);
      expect(messages).toEqual([
        expect.stringContaining('a setter threw'),
        expect.stringContaining('the drawTarget getter threw'),
      ]);
      expect(program.check()).toEqual([]);
    }
  );

  test('a failed detach keeps the value a write from the setter recorded', () => {
    const e = element();
    const program = createProgram();
    program.place(to(e.el, { 'attr:data-x': 1, ...linear }), { at: 0 });
    program.write(50);
    e.el.remove();
    vi.spyOn(e.el, 'setAttribute').mockImplementationOnce(() => {
      document.body.append(e.el);
      program.invalidate(e.el);
      program.write(80);
      throw new Error('detach');
    });
    expect(() => program.write(150)).toThrow('detach');
    expect(e.values()[0]).toBe('0.08');
    expect(program.check()).toEqual([]);
  });

  test.each(['write', 'restore'])(
    'a retry that fails keeps the value a write from the setter recorded (%s)',
    (retry) => {
      const target = box();
      const program = createProgram();
      program.place(to(target, { x: 1, ...linear }), { at: 0 });
      program.write(50);
      target.broken = true;
      let after: unknown;
      const render = () => {
        // The retry's setter wakes the target and writes it, then throws.
        target.before = () => {
          target.before = undefined;
          target.broken = false;
          program.invalidate(target);
          program.write(150);
          target.broken = true;
        };
        try {
          if (retry === 'restore') program.restore();
          else program.write(150);
        } catch {
          // The setter's error; what it left is checked below.
        }
        target.broken = false;
        after = { x: target.x, check: program.check() };
      };
      // The detach fails first, with the setter broken.
      expect(() => program.update(150, render, { inPage: new Set() })).toThrow(
        'setter'
      );
      expect(after).toEqual({ x: 0.15, check: [] });
    }
  );

  test('a failed detach retries the baseline of the period it sampled', () => {
    const e = element();
    const program = createProgram();
    program.place(e.tween, { at: 0 });
    program.reset({ at: 100 });
    e.el.setAttribute('data-x', '2');
    program.place(e.tween, { at: 100 });
    program.write(150);
    e.el.remove();
    e.broken = true;
    e.calls.length = 0;
    // Seek back to the period whose baseline was 0. The first write
    // makes the element dormant, so the retries have no sample for it.
    expect(() => program.write(50)).toThrow('detach');
    expect(() => program.write(50)).toThrow('detach');
    e.broken = false;
    program.write(50);
    expect(e.calls).toEqual(['data-x=0', 'data-y=0', 'data-x=0', 'data-x=0']);
    expect(e.values()).toEqual(['0', '0']);
  });

  function failedSeek(sibling = false) {
    const e = element();
    const program = createProgram();
    program.place(e.tween, { at: 0 });
    program.reset({ at: 100 });
    e.el.setAttribute('data-x', '2');
    program.place(e.tween, { at: 100 });
    program.reset({ at: 200 });
    if (sibling)
      program.place(to(e.el, { 'attr:data-y': 1, ...linear }), { at: 200 });
    program.write(150);
    e.el.remove();
    e.broken = true;
    expect(() => program.write(50)).toThrow('detach');
    e.broken = false;
    e.calls.length = 0;
    return { e, program };
  }

  test.each([false, true])(
    'a period without the failed key retries its baseline (sibling bound: %s)',
    (sibling) => {
      const { e, program } = failedSeek(sibling);
      program.write(250);
      expect(e.calls).toEqual(['data-x=0']);
      expect(e.values()[0]).toBe('0');
    }
  );

  test('a period that binds the failed key retries the failed baseline', () => {
    const { e, program } = failedSeek();
    program.write(150);
    expect(e.calls).toEqual(['data-x=0']);
    expect(e.values()[0]).toBe('0');
    // As after a detach that worked: the key is forgotten.
    e.calls.length = 0;
    program.write(150);
    expect(e.calls).toEqual([]);
  });

  test('a retry that throws again in a period that binds the key keeps the failed baseline', () => {
    const { e, program } = failedSeek();
    e.broken = true;
    expect(() => program.write(150)).toThrow('detach');
    expect(e.calls).toEqual(['data-x=0']);
    e.broken = false;
    e.calls.length = 0;
    program.write(250);
    expect(e.calls).toEqual(['data-x=0']);
    expect(e.values()[0]).toBe('0');
  });

  test('restore retries the baseline the failed detach chose', () => {
    const { e, program } = failedSeek();
    program.restore();
    expect(e.values()[0]).toBe('0');
    program.restore();
    expect(e.calls).toEqual(['data-x=0']);
  });

  test('a restore that throws again keeps the baseline the failed detach chose', () => {
    const { e, program } = failedSeek();
    e.broken = true;
    expect(() => program.restore()).toThrow('detach');
    e.broken = false;
    program.restore();
    expect(e.calls).toEqual(['data-x=0', 'data-x=0']);
    expect(e.values()[0]).toBe('0');
  });

  test('a new write replaces the baseline left by a failed detach', () => {
    const { e, program } = failedSeek();
    document.body.append(e.el);
    program.invalidate(e.el);
    program.write(150);
    program.write(250);
    expect(e.values()[0]).toBe('2');
  });

  test('the detach throws first and the other setter is reported, both retry once', () => {
    const { e, b, program } = setup();
    b.broken = true;
    for (const t of [150, 200]) {
      e.calls.length = b.calls.length = reported.length = 0;
      expect(() => program.write(t)).toThrow('detach');
      expect(reported.map(String)).toEqual(['Error: setter']);
      expect(e.calls.filter((c) => c === 'data-x=0')).toHaveLength(1);
      expect(b.calls).toEqual([t / 1000]);
    }
  });

  test.each([false, true])(
    'a later sampling error leaves the earlier detach in place and the write goes on, failed detach %s',
    (broken) => {
      const { e, b, program, draws } = setup();
      const gate = element();
      document.body.append(e.el);
      program.place(gate.tween, { at: 50 });
      program.write(50);
      e.el.remove();
      e.broken = broken;
      e.calls.length = draws.length = 0;
      const getter = vi
        .spyOn(gate.el, 'isConnected', 'get')
        .mockImplementationOnce(() => {
          throw new Error('sample');
        });
      expect(() => program.write(150)).toThrow(broken ? 'detach' : 'sample');
      expect(reported.map(String)).toEqual(broken ? ['Error: sample'] : []);
      expect(e.values()).toEqual([broken ? '0.05' : '0', '0']);
      expect(gate.values()).toEqual(['0', '0']);
      expect(b.x).toBe(0.15);
      expect(draws).toEqual([150]);
      draws.length = 0;
      getter.mockRestore();
      e.broken = false;
      e.calls.length = 0;
      program.write(150);
      expect(e.calls).toEqual(broken ? ['data-x=0'] : []);
      expect(gate.values()).toEqual(['0.1', '0.1']);
      expect(b.x).toBe(0.15);
      expect(draws).toEqual([150]);
    }
  );

  test('a second detach in the same write skips the failed key', () => {
    const e = element();
    const gate = element();
    const program = createProgram();
    program.place(e.tween, { at: 0 });
    program.place(gate.tween, { at: 0 });
    program.write(50);
    e.el.remove();
    e.broken = true;
    e.calls.length = 0;
    vi.spyOn(gate.el, 'isConnected', 'get').mockImplementationOnce(() => {
      // Wake the detached element while sampling still visits awake targets.
      program.invalidate(e.el);
      return true;
    });
    expect(() => program.write(100)).toThrow('detach');
    expect(e.calls).toEqual(['data-x=0', 'data-y=0']);
    expect(reported).toEqual([]);
  });

  test('a write from another setter gets its own attempt', () => {
    const { e, b, program, draws } = setup();
    b.before = () => {
      b.before = undefined;
      program.write(160);
    };
    expect(() => program.write(150)).toThrow('detach');
    expect(e.calls).toEqual(['data-x=0', 'data-y=0', 'data-x=0']);
    expect(draws).toEqual([160, 150]);
    expect(reported.map(String)).toEqual(['Error: detach']);
  });

  test('a nested write brings the target back, the outer write skips only the failed key and keeps its mark', () => {
    const { e, program } = setup();
    const gate = element();
    document.body.append(e.el);
    program.place(gate.tween, { at: 50 });
    program.write(50);
    e.el.remove();
    e.calls.length = 0;
    vi.spyOn(gate.el, 'isConnected', 'get').mockImplementationOnce(() => {
      document.body.append(e.el);
      program.invalidate(e.el);
      program.write(80);
      return true;
    });
    expect(() => program.write(100)).toThrow('detach');
    expect(e.calls).toEqual([
      'data-x=0',
      'data-y=0',
      'data-x=0.08',
      'data-y=0.08',
      'data-y=0.1',
    ]);
    expect(e.values()).toEqual(['0.08', '0.1']);
    e.calls.length = 0;
    program.write(100);
    expect(e.calls).toEqual(['data-x=0.1', 'data-y=0.1']);
    expect(reported).toEqual([]);
  });
});

// A sampling error holds every property of its target for this write (item 234).
describe('sampling errors on a program', () => {
  test('the first write keeps the page values and the next write uses the captured start', () => {
    const program = createProgram();
    const a = { x: 5, y: 7 };
    const b = { x: 0 };
    const f = faultyEase();
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    program.place(to(a, { x: 10, y: 9, ...linear, ease: f.ease }), { at: 0 });
    f.broken = true;
    expect(() => program.write(300)).toThrow('ease');
    expect([a.x, a.y, b.x]).toEqual([5, 7, 0.3]);
    expect(program.check()).toEqual([]);
    program.restore();
    expect(a).toEqual({ x: 5, y: 7 });
    f.broken = false;
    program.write(300);
    expect([a.x, a.y, b.x]).toEqual([6.5, 7.6, 0.3]);
    program.restore();
    expect(a).toEqual({ x: 5, y: 7 });
  });

  test('an ease throws after a sibling sampled in a reused map, between two healthy targets', () => {
    const program = createProgram();
    const a = { x: 0, y: 0 };
    const b = { x: 0 };
    const c = { x: 0 };
    const f = faultyEase();
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    program.place(to(a, { x: 1, ...linear }), { at: 0 });
    program.place(to(a, { y: 1, ...linear, ease: f.ease }), { at: 0 });
    program.place(to(c, { x: 1, ...linear }), { at: 0 });
    program.write(100);
    program.write(200);
    f.broken = true;
    for (const t of [300, 400, 400]) {
      f.ease.mockClear();
      expect(() => program.write(t)).toThrow('ease');
      expect(f.ease).toHaveBeenCalledTimes(1);
      expect([b.x, a.x, a.y, c.x]).toEqual([t / 1000, 0.2, 0.2, t / 1000]);
      expect(program.check()).toEqual([]);
    }
    a.x = 42;
    expect(program.check()).toEqual([
      { target: a, channel: 'prop:x', expected: 0.2, actual: 42 },
    ]);
    f.broken = false;
    program.write(400);
    expect([a.x, a.y]).toEqual([0.4, 0.4]);
    expect(program.check()).toEqual([]);
    f.ease.mockClear();
    program.write(400);
    expect(f.ease).not.toHaveBeenCalled();
  });

  test('a held target retries even an unchanged property after a frame at rest', () => {
    const e = element();
    const draws: number[] = [];
    const program = createProgram({ draw: (t) => draws.push(t) });
    program.place(e.tween, { at: 0 });
    program.write(1000);
    program.write(1100);
    draws.length = e.calls.length = 0;
    vi.spyOn(e.el, 'isConnected', 'get').mockImplementationOnce(() => {
      throw new Error('sample');
    });
    expect(() => program.write(1200)).toThrow('sample');
    expect(draws).toEqual([1200]);
    expect(e.calls).toEqual([]);
    program.write(1200);
    expect(e.calls).toEqual(['data-x=1', 'data-y=1']);
  });

  test('a held element keeps a failed detach and its baseline', () => {
    const e = element();
    const b = { x: 0 };
    const program = createProgram();
    program.place(e.tween, { at: 0 });
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    program.write(100);
    e.el.remove();
    e.broken = true;
    expect(() => program.write(200)).toThrow('detach');
    document.body.append(e.el);
    program.invalidate(e.el);
    e.broken = false;
    e.calls.length = 0;
    const getter = vi
      .spyOn(e.el, 'isConnected', 'get')
      .mockImplementation(() => {
        throw new Error('sample');
      });
    expect(() => program.write(300)).toThrow('sample');
    expect(b.x).toBe(0.3);
    expect(e.calls).toEqual([]);
    expect(e.values()).toEqual(['0.1', '0']);
    expect(program.core.writer.detachFailure(e.el)).toBe('setter');
    expect(() => program.check()).toThrow('sample');
    getter.mockRestore();
    expect(program.check()).toEqual([]);
    program.restore();
    expect(e.values()).toEqual(['0', '0']);
    expect(program.core.writer.detachFailure(e.el)).toBeUndefined();
  });

  test('a held target draws only if it draws every write or has a draw failure', () => {
    const plain = box();
    const each = Object.assign(box(), { [drawEachWrite]: true });
    const failing = Object.assign(box(), { [drawFailure]: new Error('stale') });
    const healthy = box();
    const program = createProgram();
    const f = faultyEase();
    for (const b of [plain, each, failing])
      program.place(to(b, { x: 1, ...linear, ease: f.ease }), { at: 0 });
    program.place(to(healthy, { x: 1, ...linear }), { at: 0 });
    program.write(100);
    for (const b of [plain, each, failing, healthy]) b.drawn.length = 0;
    f.broken = true;
    expect(() => program.write(300)).toThrow('ease');
    expect(reported.map(String)).toEqual(['Error: ease', 'Error: ease']);
    expect(plain.drawn).toEqual([]);
    expect(each.drawn).toEqual([0.1]);
    expect(failing.drawn).toEqual([0.1]);
    expect(healthy.drawn).toEqual([0.3]);
  });

  test('a failed second component holds the whole transform and its sibling', () => {
    const program = createProgram();
    const el = document.createElement('div');
    el.style.opacity = '1';
    document.body.append(el);
    const f = faultyEase();
    const b = { x: 0 };
    el.textContent = '0';
    const format = vi.fn(String);
    program.place(
      to(el, { text: { to: 10, format }, x: 100, opacity: 0.5, ...linear }),
      { at: 0 }
    );
    program.place(to(el, { y: 100, ...linear, ease: f.ease }), { at: 0 });
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    program.write(100);
    f.broken = true;
    format.mockClear();
    expect(() => program.write(500)).toThrow('ease');
    expect(format).not.toHaveBeenCalled();
    expect([el.style.translate, el.style.opacity, b.x]).toEqual([
      '10px 10px',
      '0.95',
      0.5,
    ]);
    expect(program.check()).toEqual([]);
    f.broken = false;
    program.write(500);
    expect([el.style.translate, el.style.opacity]).toEqual([
      '50px 50px',
      '0.75',
    ]);
  });

  test('a text format holds the text, opacity and queued transform, between ease and setter errors', () => {
    const program = createProgram();
    const b = box();
    const f = faultyEase();
    const el = document.createElement('span');
    el.textContent = '0';
    el.style.opacity = '0';
    document.body.append(el);
    const format = (n: number) => {
      if (f.broken) throw new Error('format');
      return String(n);
    };
    const other = { x: 0 };
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    program.place(to({ x: 0 }, { x: 1, ...linear, ease: f.ease }), { at: 0 });
    program.place(
      to(el, { x: 100, opacity: 1, text: { to: 10, format }, ...linear }),
      { at: 0 }
    );
    program.place(to(other, { x: 1, ...linear }), { at: 0 });
    program.write(100);
    b.broken = f.broken = true;
    expect(() => program.write(200)).toThrow('ease');
    expect(reported.map(String)).toEqual(['Error: format', 'Error: setter']);
    const values = () => [
      el.style.translate,
      el.style.opacity,
      el.textContent,
      other.x,
    ];
    expect(values()).toEqual(['10px 0px', '0.1', '1', 0.2]);
    expect(program.check().map((v) => v.target)).toEqual([b]);
    b.broken = f.broken = false;
    program.write(200);
    expect(values()).toEqual(['20px 0px', '0.2', '2', 0.2]);
    expect(program.check()).toEqual([]);
  });

  test('a write from another setter gets its own attempt at a failed ease', () => {
    const draws: number[] = [];
    const program = createProgram({ draw: (t) => draws.push(t) });
    const a = { x: 0 };
    const b = box();
    const f = faultyEase();
    program.place(to(a, { x: 1, ...linear, ease: f.ease }), { at: 0 });
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    program.write(100);
    b.before = () => {
      b.before = undefined;
      expect(() => program.write(250)).toThrow('ease');
    };
    f.broken = true;
    f.ease.mockClear();
    draws.length = 0;
    expect(() => program.write(300)).toThrow('ease');
    expect(f.ease).toHaveBeenCalledTimes(2);
    expect(draws).toEqual([250, 300]);
    expect([a.x, b.x]).toEqual([0.1, 0.3]);
    expect(reported).toEqual([]);
    expect(program.check()).toEqual([]);
  });

  test('a getter that writes and then throws leaves its element at the inner time', () => {
    const program = createProgram();
    const e = element();
    const b = { x: 0 };
    program.place(e.tween, { at: 0 });
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    program.write(100);
    vi.spyOn(e.el, 'isConnected', 'get').mockImplementationOnce(() => {
      program.write(250);
      throw new Error('sample');
    });
    expect(() => program.write(300)).toThrow('sample');
    expect([e.values(), b.x]).toEqual([['0.25', '0.25'], 0.3]);
    expect(program.check()).toEqual([]);
    program.write(300);
    expect(e.values()).toEqual(['0.3', '0.3']);
  });

  test.each([false, true])(
    'a write of the touched targets tries a faulty getter once, turns full %s',
    (full) => {
      const program = createProgram();
      const b = box();
      program.place(to(b, { x: 1, ...linear }), { at: 0 });
      program.write(150);
      const a = element();
      const gate = element();
      program.place(
        to([a.el, gate.el], { 'attr:data-x': { from: 5, to: 6 }, ...linear }),
        { at: 150 }
      );
      const getter = vi
        .spyOn(a.el, 'isConnected', 'get')
        .mockImplementation(() => {
          throw new Error('sample');
        });
      if (full)
        vi.spyOn(gate.el, 'isConnected', 'get').mockImplementationOnce(() => {
          program.restore();
          return true;
        });
      b.calls.length = 0;
      expect(() => program.write(150)).toThrow('sample');
      expect(getter).toHaveBeenCalledTimes(1);
      expect(reported).toEqual([]);
      expect(b.calls).toEqual(full ? [0, 0.15] : []);
      expect([a.values()[0], gate.values()[0]]).toEqual(['0', '5']);
      getter.mockRestore();
      program.write(150);
      expect(a.values()[0]).toBe('5');
    }
  );

  test.each([false, true])(
    'update renders the held value and retries after the render, inPage %s',
    (inPage) => {
      const program = createProgram();
      const e = element();
      const b = { x: 0 };
      const f = faultyEase();
      program.place(to(e.el, { 'attr:data-x': 1, ...linear, ease: f.ease }), {
        at: 0,
      });
      program.place(to(b, { x: 1, ...linear }), { at: 0 });
      program.write(100);
      f.broken = true;
      const seen: unknown[] = [];
      expect(() =>
        program.update(
          200,
          () => {
            seen.push(e.values()[0], b.x);
            b.x = 42;
          },
          inPage ? { inPage: new Set([e.el, b]) } : undefined
        )
      ).toThrow('ease');
      expect(seen).toEqual(['0.1', 0.2]);
      expect([e.values()[0], b.x]).toEqual(['0.1', 0.2]);
      expect(reported.map(String)).toEqual(['Error: ease']);
      const anim = set({ z: 0 }, { z: 1 });
      expect(() => program.place(anim, { at: 200 })).toThrow('ease');
      expect(program.core.entries).toHaveLength(2);
      f.broken = false;
      program.place(anim, { at: 200 });
      expect(e.values()[0]).toBe('0.2');
      expect(program.core.entries).toHaveLength(3);
    }
  );

  test('a text format that throws in a write over the newly placed targets only holds only its target', () => {
    const program = createProgram();
    const b = { x: 0 };
    program.place(to(b, { x: 1, ...linear }), { at: 0 });
    program.write(150);
    const els = [0, 1].map(() => {
      const el = document.createElement('span');
      el.textContent = 'start';
      document.body.append(el);
      return el;
    });
    let broken = false;
    const format = (n: number) => {
      if (broken) {
        broken = false;
        throw new Error('format');
      }
      return 'n' + n;
    };
    // Placed at the time written: the next write at 150 writes these
    // targets only, and the first one's format throws.
    program.place(to(els, { text: { from: 0, to: 10, format }, ...linear }), {
      at: 150,
    });
    broken = true;
    expect(() => program.write(150)).toThrow('format');
    expect(els.map((e) => e.textContent)).toEqual(['start', 'n0']);
    program.write(150);
    expect(els.map((e) => e.textContent)).toEqual(['n0', 'n0']);
  });
});
