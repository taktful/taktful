import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  createProgram,
  delay,
  drawEachWrite,
  drawFailure,
  drawTarget,
  fromTo,
  nextUp,
  quantize,
  set,
  type Clock,
  type DrawInfo,
} from '../src/index.ts';
import { settleIndexSwitch } from '../src/player.ts';
import { FakeClock } from './support/fake-clock.ts';

// What a draw is told (`DrawInfo`), the targets drawn after every write
// (`drawEachWrite`), and `Clock.realTime` (§5.7).

const lin = { ease: 'linear' } as const;

interface Recorder {
  x: number;
  seen: [x: number, info: DrawInfo | undefined][];
  [drawTarget](info?: DrawInfo): void;
}

function recorder(eachWrite: boolean): Recorder {
  const r: Recorder & { [drawEachWrite]?: true } = {
    x: 0,
    seen: [],
    [drawTarget](info?: DrawInfo) {
      r.seen.push([r.x, info]);
    },
  };
  if (eachWrite) r[drawEachWrite] = true;
  return r;
}

beforeEach(() => {
  vi.stubGlobal('reportError', () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('DrawInfo', () => {
  test("a player's draws carry the write's time and realTime: true on a clock without the field", () => {
    const clock = new FakeClock();
    const p = createPlayer({ clock });
    const r = recorder(false);
    p.play(fromTo(r, { x: 0 }, { x: 100, duration: 100, ...lin }));
    clock.advance(20);
    clock.tick();
    clock.advance(40);
    clock.tick();
    const infos = r.seen.map(([, info]) => info);
    expect(infos.length).toBeGreaterThan(1);
    for (const info of infos) expect(info?.realTime).toBe(true);
    expect(infos.at(-1)).toEqual({ time: 40, realTime: true });
    p.dispose();
  });

  test('a clock that says realTime: false gives realTime: false; one that says true gives true', () => {
    for (const realTime of [false, true]) {
      const clock = Object.assign(new FakeClock(), { realTime });
      const p = createPlayer({ clock });
      const r = recorder(false);
      p.play(fromTo(r, { x: 0 }, { x: 100, duration: 100, ...lin }));
      clock.advance(20);
      clock.tick();
      expect(r.seen.at(-1)?.[1]).toEqual({ time: 20, realTime });
      p.dispose();
    }
  });

  test('realTime is read once, when the player is made', () => {
    const clock = Object.assign(new FakeClock(), { realTime: false });
    const p = createPlayer({ clock });
    clock.realTime = true;
    const r = recorder(false);
    p.play(fromTo(r, { x: 0 }, { x: 100, duration: 100, ...lin }));
    clock.advance(20);
    clock.tick();
    expect(r.seen.at(-1)?.[1]?.realTime).toBe(false);
    p.dispose();
  });

  test("a program's draws carry its time and realTime: false", () => {
    const prog = createProgram();
    const r = recorder(false);
    prog.place(fromTo(r, { x: 0 }, { x: 100, duration: 100, ...lin }), {
      at: 0,
    });
    prog.update(50);
    expect(r.seen.at(-1)).toEqual([50, { time: 50, realTime: false }]);
  });
});

describe('drawEachWrite', () => {
  test('a target with the key is drawn after every write, its value unchanged or not; one without only when changed', () => {
    const clock = new FakeClock();
    const p = createPlayer({ clock });
    const each = recorder(true);
    const changed = recorder(false);
    p.play(fromTo(each, { x: 0 }, { x: 10, duration: 40, ...lin }));
    p.play(fromTo(changed, { x: 0 }, { x: 10, duration: 40, ...lin }));
    for (let t = 20; t <= 120; t += 20) {
      clock.advance(t);
      clock.tick();
    }
    const eachTimes = each.seen.map(([, i]) => i?.time);
    const changedTimes = changed.seen.map(([, i]) => i?.time);
    // The value holds at 10 from 40 on: drawn at every frame all the same.
    for (const t of [60, 80, 100, 120]) expect(eachTimes).toContain(t);
    expect(changedTimes.filter((t) => t !== undefined && t > 40)).toEqual([]);
    expect(each.seen.filter(([, i]) => i!.time >= 60).map(([x]) => x)).toEqual([
      10, 10, 10, 10,
    ]);
    p.dispose();
  });

  // A program's update writes twice (the write, then the one after
  // render() that puts back what it changed): each write draws.
  test('only while bound in the current period: after a reset it is not drawn until bound again', () => {
    const prog = createProgram();
    const each = recorder(true);
    prog.place(set(each, { x: 5 }), { at: 0 });
    prog.update(10);
    prog.update(20);
    expect(each.seen.map(([, i]) => i?.time)).toEqual([10, 10, 20, 20]);
    // The reset's own write puts the baseline back, a change; nothing at 40.
    prog.reset({ at: 30 });
    prog.update(40);
    expect(each.seen.map(([, i]) => i?.time)).toEqual([10, 10, 20, 20, 30]);
    prog.place(set(each, { x: 7 }), { at: 50 });
    prog.update(60);
    expect(each.seen.at(-1)).toEqual([7, { time: 60, realTime: false }]);
  });

  test('a target with the key that changed is drawn once per write, not twice', () => {
    const prog = createProgram();
    const each = recorder(true);
    prog.place(fromTo(each, { x: 0 }, { x: 100, duration: 100, ...lin }), {
      at: 0,
    });
    prog.update(50);
    // The update's two writes: one draw each.
    expect(each.seen).toEqual([
      [50, { time: 50, realTime: false }],
      [50, { time: 50, realTime: false }],
    ]);
  });

  test('a key that is not exactly true opts nothing in', () => {
    const prog = createProgram();
    const r = Object.assign(recorder(false), { [drawEachWrite]: 1 });
    prog.place(set(r, { x: 5 }), { at: 0 });
    prog.update(10);
    prog.update(20);
    expect(r.seen.map(([, i]) => i?.time)).toEqual([10]);
  });

  test('a getter under the key that throws is drawn, as a failing drawFailure is', () => {
    const prog = createProgram();
    const r = recorder(false);
    Object.defineProperty(r, drawEachWrite, {
      get() {
        throw new Error('no');
      },
    });
    prog.place(set(r, { x: 5 }), { at: 0 });
    prog.update(10);
    prog.update(20);
    expect(r.seen.map(([, i]) => i?.time)).toEqual([10, 10, 20, 20]);
  });
});

/**
 * A clock whose timer cancellations run `hook` once, from inside the
 * command that settles a playback (a reset's 'cancelled', before its write).
 */
class HookedClock extends FakeClock {
  hook: (() => void) | undefined;
  override timeout(at: number, cb: () => void): () => void {
    const cancel = super.timeout(at, cb);
    return () => {
      cancel();
      const h = this.hook;
      this.hook = undefined;
      h?.();
    };
  }
}

const unboundOf = (r: Recorder) => r.seen.map(([, i]) => i?.unbound === true);
/** A frame's time after which a command writes (the next float up). */
const after = (t: number) => expect.closeTo(t, 9);

describe('DrawInfo.unbound and the reset’s extra draw (item 213)', () => {
  test("a player's draw of a changed target with no binding in its current period carries unbound; a bound one doesn't", () => {
    const clock = new FakeClock();
    const p = createPlayer({ clock });
    const a = recorder(false);
    const b = recorder(false);
    p.play(fromTo(a, { x: 0 }, { x: 100, duration: 100, ...lin }));
    clock.advance(40);
    clock.tick();
    expect(unboundOf(a).every((u) => !u)).toBe(true);
    a.seen.length = 0;
    p.reset();
    // The reset's write puts a's baseline back: a change, unbound.
    expect(a.seen).toEqual([
      [0, { time: after(40), realTime: true, unbound: true }],
    ]);
    p.play(set(b, { x: 5 }));
    expect(b.seen.at(-1)).toEqual([5, { time: after(40), realTime: true }]);
    p.dispose();
  });

  test('every player sets it, whatever its clock; a manual clock too', () => {
    const clock = Object.assign(new FakeClock(), { realTime: false as const });
    const p = createPlayer({ clock });
    const a = recorder(false);
    p.play(fromTo(a, { x: 0 }, { x: 100, duration: 100, ...lin }));
    clock.advance(40);
    clock.tick();
    p.reset();
    expect(a.seen.at(-1)).toEqual([
      0,
      { time: after(40), realTime: false, unbound: true },
    ]);
    p.dispose();
  });

  test('an unchanged drawEachWrite target of the closed period is drawn once, unbound, in the reset’s write, and not again', () => {
    const clock = new FakeClock();
    const p = createPlayer({ clock });
    const each = recorder(true);
    const pb = p.play(set(each, { x: 5 }));
    clock.advance(20);
    clock.tick();
    // Let go: the baseline is back, and the target stays bound in the
    // period, so the reset's write has nothing to put back.
    pb.release();
    clock.advance(40);
    clock.tick();
    expect(each.seen.at(-1)).toEqual([0, { time: 40, realTime: true }]);
    each.seen.length = 0;
    p.reset();
    expect(each.seen).toEqual([
      [0, { time: after(40), realTime: true, unbound: true }],
    ]);
    for (let t = 60; t <= 120; t += 20) {
      clock.advance(t);
      clock.tick();
    }
    expect(each.seen.length).toBe(1);
    p.dispose();
  });

  test('a target without drawEachWrite gets no extra draw', () => {
    const clock = new FakeClock();
    const p = createPlayer({ clock });
    const r = recorder(false);
    const pb = p.play(set(r, { x: 5 }));
    clock.advance(20);
    clock.tick();
    pb.release();
    clock.advance(40);
    clock.tick();
    r.seen.length = 0;
    p.reset();
    clock.advance(60);
    clock.tick();
    expect(r.seen).toEqual([]);
    p.dispose();
  });

  test('a target bound again from a draw in the reset’s write gets its extra draw from the bind’s first write, before the bind, then is drawn bound', () => {
    const clock = new FakeClock();
    const p = createPlayer({ clock });
    const each = recorder(true);
    // A target the reset's write changes, whose draw binds `each` again.
    let bindFromDraw = false;
    const x = {
      x: 0,
      [drawTarget]() {
        if (!bindFromDraw) return;
        bindFromDraw = false;
        p.play(set(each, { x: 0 }));
      },
    };
    const pb = p.play(set(each, { x: 5 }));
    p.play(fromTo(x, { x: 0 }, { x: 100, duration: 1000, ...lin }));
    clock.advance(20);
    clock.tick();
    pb.release();
    clock.advance(40);
    clock.tick();
    each.seen.length = 0;
    bindFromDraw = true;
    p.reset();
    expect(bindFromDraw).toBe(false);
    // The nested play writes before it places: that pass is the first after
    // the reset, so it gives the extra draw, unbound. Then the play's write
    // and the rest of the reset's draw it bound, and nothing draws it
    // unbound again.
    expect(each.seen).toEqual([
      [0, { time: after(40), realTime: true, unbound: true }],
      [0, { time: after(40), realTime: true }],
      [0, { time: after(40), realTime: true }],
    ]);
    p.dispose();
  });

  test('a player reset from a changed draw: an unchanged drawEachWrite target is drawn once, in the reset’s write, not again by the pass that drew the change', () => {
    const clock = new FakeClock();
    const p = createPlayer({ clock });
    const each = recorder(true);
    let resetFromDraw = false;
    const a = {
      x: 0,
      [drawTarget]() {
        if (!resetFromDraw) return;
        resetFromDraw = false;
        p.reset();
      },
    };
    p.play(set(each, { x: 0 }));
    p.play(fromTo(a, { x: 0 }, { x: 100, duration: 1000, ...lin }));
    clock.advance(20);
    clock.tick();
    each.seen.length = 0;
    resetFromDraw = true;
    clock.advance(40);
    clock.tick();
    expect(each.seen).toEqual([
      [0, { time: after(40), realTime: true, unbound: true }],
    ]);
    p.dispose();
  });

  test('a program reset from a changed draw: an unchanged drawEachWrite target is drawn once, by the reset’s write', () => {
    const prog = createProgram();
    const each = recorder(true);
    let resetFromDraw = false;
    const a = {
      x: 0,
      [drawTarget]() {
        if (!resetFromDraw) return;
        resetFromDraw = false;
        prog.reset({ at: 40 });
      },
    };
    prog.place(set(each, { x: 0 }), { at: 0 });
    prog.place(fromTo(a, { x: 0 }, { x: 100, duration: 1000, ...lin }), {
      at: 0,
    });
    prog.write(20);
    each.seen.length = 0;
    resetFromDraw = true;
    prog.write(40);
    expect(each.seen).toEqual([[0, { time: 40, realTime: false }]]);
  });

  test('two resets, the second from a draw in the first’s write that binds the target again: one unbound draw for each reset, in order, and none after', () => {
    const clock = new FakeClock();
    const p = createPlayer({ clock });
    const each = recorder(true);
    let fromDraw = false;
    const x = {
      x: 0,
      [drawTarget]() {
        if (!fromDraw) return;
        fromDraw = false;
        p.play(set(each, { x: 0 }));
        p.reset();
      },
    };
    const pb = p.play(set(each, { x: 5 }));
    p.play(fromTo(x, { x: 0 }, { x: 100, duration: 1000, ...lin }));
    clock.advance(20);
    clock.tick();
    pb.release();
    clock.advance(40);
    clock.tick();
    each.seen.length = 0;
    fromDraw = true;
    p.reset();
    expect(fromDraw).toBe(false);
    // The first reset's extra draw, in the nested play's first write; the
    // play's own draw, bound; the second reset's extra draw, in its write.
    // The first reset's pass then has nothing left to draw.
    expect(each.seen).toEqual([
      [0, { time: after(40), realTime: true, unbound: true }],
      [0, { time: after(40), realTime: true }],
      [0, { time: after(40), realTime: true, unbound: true }],
    ]);
    clock.advance(60);
    clock.tick();
    expect(each.seen).toHaveLength(3);
    p.dispose();
  });

  test('a reset from the draw of a target its write changed: a changed target that asks to be drawn after every write is drawn once', () => {
    const clock = new FakeClock();
    const p = createPlayer({ clock });
    const each = recorder(true);
    let fromDraw = false;
    const a = {
      x: 0,
      [drawTarget]() {
        if (!fromDraw) return;
        fromDraw = false;
        p.reset();
      },
    };
    p.play(fromTo(a, { x: 0 }, { x: 100, duration: 1000, ...lin }));
    p.play(fromTo(each, { x: 0 }, { x: 100, duration: 1000, ...lin }));
    clock.advance(20);
    clock.tick();
    each.seen.length = 0;
    fromDraw = true;
    p.reset();
    expect(fromDraw).toBe(false);
    // The reset's put-back changes both; each is drawn once, unbound, as a
    // change, and the second reset's write doesn't draw it again.
    expect(each.seen).toHaveLength(1);
    expect(each.seen[0]![1]).toMatchObject({ unbound: true });
    clock.advance(20);
    clock.tick();
    expect(each.seen).toHaveLength(1);
    p.dispose();
  });

  test('a reset from a timer cancellation inside a reset: the inner write drains both sets, each target drawn once', () => {
    const clock = new HookedClock();
    const p = createPlayer({ clock });
    const each = recorder(true);
    const other = recorder(false);
    const pb = p.play(set(each, { x: 5 }));
    p.play(fromTo(other, { x: 0 }, { x: 100, duration: 1000, ...lin }));
    clock.advance(20);
    clock.tick();
    pb.release();
    clock.advance(40);
    clock.tick();
    each.seen.length = 0;
    clock.hook = () => p.reset();
    p.reset();
    expect(each.seen).toEqual([
      [0, { time: after(40), realTime: true, unbound: true }],
    ]);
    clock.advance(60);
    clock.tick();
    expect(each.seen.length).toBe(1);
    p.dispose();
  });

  test('in a frame window the put-back of the painted frame, drawn at the painted time, is unbound too', () => {
    const clock = new FakeClock();
    const p = createPlayer({ clock });
    const a = recorder(false);
    p.play(fromTo(a, { x: 0 }, { x: 100, duration: 100, ...lin }));
    clock.advance(40);
    // The frame callbacks ran, the paint not yet: the frame window.
    clock.frameOnly();
    a.seen.length = 0;
    p.reset();
    expect(a.seen).toEqual([
      [0, { time: expect.any(Number), realTime: true, unbound: true }],
      [40, { time: 40, realTime: true, unbound: true }],
    ]);
    clock.paint();
    clock.advance(60);
    clock.tick();
    expect(a.seen.at(-1)).toEqual([
      0,
      { time: 60, realTime: true, unbound: true },
    ]);
    p.dispose();
  });

  test('a program writing across a reset sends no flag, and fills no extra draw', () => {
    const prog = createProgram();
    const each = recorder(true);
    const r = recorder(false);
    prog.place(set(each, { x: 0 }), { at: 0 });
    prog.place(fromTo(r, { x: 0 }, { x: 100, duration: 100, ...lin }), {
      at: 0,
    });
    prog.update(50);
    prog.reset({ at: 60 });
    // An earlier period's time: bound there, the last period is the reset's.
    prog.update(50);
    prog.update(70);
    prog.update(40);
    for (const rec of [each, r])
      for (const [, i] of rec.seen) expect(i).not.toHaveProperty('unbound');
  });
});

describe('Clock.realTime', () => {
  const base = (): Clock => ({
    now: () => 0,
    frame: () => () => {},
    timeout: () => () => {},
  });

  test('quantize() copies it, and leaves it out when the clock has none', () => {
    expect(
      quantize({ ...base(), realTime: false }, { rate: [25, 1] }).realTime
    ).toBe(false);
    expect(
      quantize({ ...base(), realTime: true }, { rate: [25, 1] }).realTime
    ).toBe(true);
    expect('realTime' in quantize(base(), { rate: [25, 1] })).toBe(false);
  });

  test('a quantized manual clock gives a player realTime: false', () => {
    const clock = Object.assign(new FakeClock(), { realTime: false as const });
    const q = quantize(clock, { rate: [25, 1] });
    const p = createPlayer({ clock: q });
    const r = recorder(false);
    p.play(fromTo(r, { x: 0 }, { x: 100, duration: 200, ...lin }));
    clock.advance(40);
    clock.tick();
    expect(r.seen.at(-1)?.[1]).toEqual({ time: 40, realTime: false });
    p.dispose();
  });
});

describe("a program's draws are its written period's (item 221)", () => {
  test('a write at a time in an earlier period draws that period’s drawEachWrite targets, unchanged', () => {
    const prog = createProgram();
    const each = recorder(true);
    prog.place(set(each, { x: 5 }), { at: 0 });
    prog.write(10);
    prog.reset({ at: 100 });
    prog.write(50);
    each.seen.length = 0;
    // Unchanged: drawn only as a drawEachWrite target of 50's period.
    prog.write(60);
    expect(each.seen).toEqual([[5, { time: 60, realTime: false }]]);
    // In the reset's period it is not bound: not drawn.
    prog.write(150);
    prog.write(160);
    expect(each.seen).toEqual([
      [5, { time: 60, realTime: false }],
      [0, { time: 150, realTime: false }],
    ]);
  });

  test('a write at a time in an earlier period draws that period’s failing targets, unchanged', () => {
    const prog = createProgram();
    const seen: number[] = [];
    const failing = {
      x: 0,
      [drawFailure]: new Error('no frame'),
      [drawTarget](info?: DrawInfo) {
        seen.push(info!.time);
      },
    };
    prog.place(set(failing, { x: 5 }), { at: 0 });
    prog.write(10);
    prog.reset({ at: 100 });
    prog.write(50);
    seen.length = 0;
    prog.write(60);
    expect(seen).toEqual([60]);
  });

  test('a reset from a setter during a write: the old period’s drawEachWrite target is drawn by the reset’s write, not again at the outer write’s time', () => {
    const prog = createProgram();
    const each = recorder(true);
    let resetFromSetter = false;
    let ax = 0;
    const a = {
      get x() {
        return ax;
      },
      set x(v: number) {
        ax = v;
        if (!resetFromSetter) return;
        resetFromSetter = false;
        prog.reset({ at: 120 });
      },
    };
    prog.place(set(each, { x: 5 }), { at: 0 });
    prog.place(fromTo(a, { x: 0 }, { x: 100, duration: 200, ...lin }), {
      at: 0,
    });
    prog.write(10);
    each.seen.length = 0;
    resetFromSetter = true;
    prog.write(150);
    expect(resetFromSetter).toBe(false);
    // The reset's write puts its baseline back and draws it at 120. At
    // 150, the period in force is the reset's, where it is not bound.
    expect(each.seen).toEqual([[0, { time: 120, realTime: false }]]);
  });

  test('a write before the first period a program kept, and a restore there: nothing is bound, nothing drawn', () => {
    const prog = createProgram();
    const each = recorder(true);
    prog.place(set(each, { x: 5 }), { at: 0 });
    prog.write(10);
    const r = prog.reset({ at: 100 });
    prog.write(150);
    prog.dropBefore(r);
    each.seen.length = 0;
    prog.write(50);
    prog.restore();
    expect(each.seen).toEqual([]);
  });

  test('a player’s frame window, after a reset from the window: its redraw of the painted frame draws the reset period’s drawEachWrite targets', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        const clock = new FakeClock();
        const p = createPlayer({ clock });
        const first = recorder(true);
        const second = recorder(true);
        p.play(set(first, { x: 1 }));
        clock.advance(20);
        clock.frameOnly();
        // In the frame window: the reset's period starts after the frame,
        // and the earlier one is dropped.
        p.reset();
        // Bound in the reset's period from 100 on: no write in the window
        // changes it, so only the drawEachWrite draws reach it, the play's
        // write's and the window's redraw at the frame's time.
        p.play(delay(set(second, { x: 1 }), 100));
        expect(second.seen).toEqual([
          [0, { time: nextUp(20), realTime: true }],
          [0, { time: 20, realTime: true }],
        ]);
        p.dispose();
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });
});
