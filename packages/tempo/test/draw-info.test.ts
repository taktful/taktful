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

/** What every draw of a player on a real clock carries, beside its time. */
const live = { realTime: true, now: expect.any(Function) };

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
    expect(infos.at(-1)).toEqual({ time: 40, ...live });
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
      const info = r.seen.at(-1)?.[1];
      expect(info).toEqual({ time: 20, ...(realTime ? live : { realTime }) });
      expect('now' in info!).toBe(realTime);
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

  test("now reads the player's clock, with its receiver and on its own base: one function for every draw, an unbound one's too", () => {
    // `now()` needs `this`, and the clock is not on performance.now()'s base.
    const clock = new FakeClock();
    clock.t = 5e6;
    const p = createPlayer({ clock });
    const r = recorder(true);
    const late: number[] = [];
    const slow = {
      x: 0,
      [drawTarget]() {
        clock.moveTo(clock.t + 7);
      },
    };
    const draw = r[drawTarget];
    r[drawTarget] = (info?: DrawInfo) => {
      late.push(info!.now!() - info!.time);
      draw(info);
    };
    // Drawn before `r`: its work counts as lateness.
    p.play(fromTo(slow, { x: 0 }, { x: 100, duration: 100, ...lin }));
    p.play(fromTo(r, { x: 0 }, { x: 100, duration: 100, ...lin }));
    r.seen.length = late.length = 0;
    clock.advance(5e6 + 40);
    clock.tick();
    expect(late.at(-1)).toBe(7);
    p.reset();
    const infos = r.seen.map(([, info]) => info!);
    expect(infos.at(-1)!.unbound).toBe(true);
    expect(new Set(infos.map((info) => info.now)).size).toBe(1);
    expect(infos[0]!.now!()).toBe(clock.t);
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
    expect(a.seen).toEqual([[0, { time: after(40), ...live, unbound: true }]]);
    p.play(set(b, { x: 5 }));
    expect(b.seen.at(-1)).toEqual([5, { time: after(40), ...live }]);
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
    expect(each.seen.at(-1)).toEqual([0, { time: 40, ...live }]);
    each.seen.length = 0;
    p.reset();
    expect(each.seen).toEqual([
      [0, { time: after(40), ...live, unbound: true }],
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
    // draws it bound. The reset's pass stops there: a write ran from its
    // draw and drew its period's drawers (item 222). Nothing draws it
    // unbound again.
    expect(each.seen).toEqual([
      [0, { time: after(40), ...live, unbound: true }],
      [0, { time: after(40), ...live }],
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
      [0, { time: after(40), ...live, unbound: true }],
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
      [0, { time: after(40), ...live, unbound: true }],
      [0, { time: after(40), ...live }],
      [0, { time: after(40), ...live, unbound: true }],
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
      [0, { time: after(40), ...live, unbound: true }],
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
      [0, { time: expect.any(Number), ...live, unbound: true }],
      [40, { time: 40, ...live, unbound: true }],
    ]);
    clock.paint();
    clock.advance(60);
    clock.tick();
    expect(a.seen.at(-1)).toEqual([0, { time: 60, ...live, unbound: true }]);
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
          [0, { time: nextUp(20), ...live }],
          [0, { time: 20, ...live }],
        ]);
        p.dispose();
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });
});

describe('a write run from a draw ends the pass it ran from (item 222)', () => {
  test('a player reset from the draw of a drawEachWrite target: the old period’s next one is drawn once, by the reset’s write, not again at the earlier write’s time', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        const clock = new FakeClock();
        const p = createPlayer({ clock });
        let resetFromDraw = false;
        const first: Recorder & { [drawEachWrite]: true } = {
          x: 0,
          seen: [],
          [drawEachWrite]: true,
          [drawTarget](info?: DrawInfo) {
            first.seen.push([first.x, info]);
            if (!resetFromDraw) return;
            resetFromDraw = false;
            p.reset();
          },
        };
        const second = recorder(true);
        p.play(set(first, { x: 1 }));
        p.play(set(second, { x: 2 }));
        clock.advance(20);
        clock.tick();
        second.seen.length = 0;
        resetFromDraw = true;
        clock.advance(20);
        clock.tick();
        expect(resetFromDraw).toBe(false);
        // Once, by the reset's write, unbound; not again by the frame's
        // pass, after it.
        expect(second.seen).toEqual([
          [0, { time: expect.any(Number), ...live, unbound: true }],
        ]);
        p.dispose();
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });

  test('a program reset from the draw of a drawEachWrite target: the old period’s next one is drawn once, by the reset’s write', () => {
    const prog = createProgram();
    let resetFromDraw = false;
    const first: Recorder & { [drawEachWrite]: true } = {
      x: 0,
      seen: [],
      [drawEachWrite]: true,
      [drawTarget](info?: DrawInfo) {
        first.seen.push([first.x, info]);
        if (!resetFromDraw) return;
        resetFromDraw = false;
        prog.reset({ at: 50 });
      },
    };
    const second = recorder(true);
    prog.place(set(first, { x: 1 }), { at: 0 });
    prog.place(set(second, { x: 2 }), { at: 0 });
    prog.write(20);
    second.seen.length = 0;
    resetFromDraw = true;
    prog.write(40);
    // The reset's write puts its baseline back and draws it at 50.
    expect(second.seen).toEqual([[0, { time: 50, realTime: false }]]);
  });

  test('a write at a later time from a draw: the drawEachWrite targets after it are drawn at its time, not again at the earlier one', () => {
    const prog = createProgram();
    let writeFromDraw = false;
    const first: Recorder & { [drawEachWrite]: true } = {
      x: 0,
      seen: [],
      [drawEachWrite]: true,
      [drawTarget](info?: DrawInfo) {
        first.seen.push([first.x, info]);
        if (!writeFromDraw) return;
        writeFromDraw = false;
        prog.write(80);
      },
    };
    const second = recorder(true);
    prog.place(set(first, { x: 1 }), { at: 0 });
    prog.place(set(second, { x: 2 }), { at: 0 });
    prog.write(20);
    second.seen.length = 0;
    writeFromDraw = true;
    prog.write(40);
    expect(second.seen).toEqual([[2, { time: 80, realTime: false }]]);
  });

  test('a write from a changed draw: the changed targets after it that it did not draw are still drawn', () => {
    const prog = createProgram();
    let writeFromDraw = false;
    const a = {
      x: 0,
      [drawTarget]() {
        if (!writeFromDraw) return;
        writeFromDraw = false;
        prog.write(40);
      },
    };
    const b = recorder(false);
    prog.place(fromTo(a, { x: 0 }, { x: 100, duration: 100, ...lin }), {
      at: 0,
    });
    // b holds from 10: the write at 40 from a's draw doesn't change it.
    prog.place(fromTo(b, { x: 0 }, { x: 1, duration: 10, ...lin }), {
      at: 0,
    });
    prog.write(0);
    b.seen.length = 0;
    writeFromDraw = true;
    prog.write(20);
    expect(b.seen).toEqual([[1, { time: 20, realTime: false }]]);
  });

  test('a program reset from a draw: an old period’s drawEachWrite target that write did not write, after the resetting one, is not drawn', () => {
    const prog = createProgram();
    let resetFromDraw = false;
    const first: Recorder & { [drawEachWrite]: true } = {
      x: 0,
      seen: [],
      [drawEachWrite]: true,
      [drawTarget](info?: DrawInfo) {
        first.seen.push([first.x, info]);
        if (!resetFromDraw) return;
        resetFromDraw = false;
        prog.reset({ at: 50 });
      },
    };
    // Bound in the first period from 45: no write before the reset
    // writes it, and the reset's period doesn't bind it, so the reset's
    // write draws it neither as changed nor as its period's.
    let reads = 0;
    const late: Recorder & { readonly [drawEachWrite]: true } = {
      x: 0,
      seen: [],
      get [drawEachWrite]() {
        reads++;
        return true as const;
      },
      [drawTarget](info?: DrawInfo) {
        late.seen.push([late.x, info]);
      },
    };
    prog.place(set(first, { x: 1 }), { at: 0 });
    prog.place(set(late, { x: 2 }), { at: 45 });
    prog.write(20);
    late.seen.length = 0;
    reads = 0;
    resetFromDraw = true;
    prog.write(40);
    expect(resetFromDraw).toBe(false);
    // The pass stops at the reset: its keys aren't read either.
    expect(late.seen).toEqual([]);
    expect(reads).toBe(0);
  });

  for (const key of [drawEachWrite, drawFailure]) {
    test(`a write from a target’s ${String(key)} getter, read for the pass’s drawers: the target is drawn by that write only`, () => {
      const prog = createProgram();
      const seen: number[] = [];
      let writeFromGetter = false;
      const t = {
        x: 0,
        get [key]() {
          if (writeFromGetter) {
            writeFromGetter = false;
            prog.write(80);
          }
          return key === drawEachWrite ? true : new Error('no frame');
        },
        [drawTarget](info?: DrawInfo) {
          seen.push(info!.time);
        },
      };
      prog.place(set(t, { x: 1 }), { at: 0 });
      prog.write(20);
      seen.length = 0;
      writeFromGetter = true;
      prog.write(40);
      expect(writeFromGetter).toBe(false);
      expect(seen).toEqual([80]);
    });
  }

  test('a program reset from the drawEachWrite getter of an old period’s target that write did not write: it is not drawn', () => {
    const prog = createProgram();
    let resetFromGetter = false;
    const seen: number[] = [];
    const t = {
      x: 0,
      get [drawEachWrite]() {
        if (resetFromGetter) {
          resetFromGetter = false;
          prog.reset({ at: 50 });
        }
        return true as const;
      },
      [drawTarget](info?: DrawInfo) {
        seen.push(info!.time);
      },
    };
    // Bound from 45: the reset's write neither changes it nor binds it.
    prog.place(set(t, { x: 1 }), { at: 45 });
    prog.write(20);
    seen.length = 0;
    resetFromGetter = true;
    prog.write(40);
    expect(resetFromGetter).toBe(false);
    expect(seen).toEqual([]);
  });

  test('a player reset from the drawFailure getter read before a changed target’s draw: the target is drawn by the reset’s write only', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        const clock = new FakeClock();
        const p = createPlayer({ clock });
        p.on('error', () => {});
        let failing = true;
        let resetFromGetter = false;
        const seen: [number, DrawInfo][] = [];
        const failure = new Error('no frame');
        const t = {
          x: 0,
          // Read before a draw once the player reported its error.
          get [drawFailure]() {
            if (resetFromGetter) {
              resetFromGetter = false;
              p.reset();
            }
            return failing ? failure : undefined;
          },
          [drawTarget](info?: DrawInfo) {
            if (failing) throw failure;
            seen.push([t.x, info!]);
          },
        };
        p.play(fromTo(t, { x: 0 }, { x: 100, duration: 100, ...lin }));
        clock.advance(20);
        clock.tick();
        clock.advance(40);
        clock.tick();
        failing = false;
        resetFromGetter = true;
        // The frame's write changes it: its draw reads the getter first.
        clock.advance(60);
        clock.tick();
        expect(resetFromGetter).toBe(false);
        // Changed by the frame's write, then put back by the reset's: drawn
        // once, by the reset's write, at its baseline.
        expect(seen).toEqual([
          [0, { time: expect.any(Number), ...live, unbound: true }],
        ]);
        p.dispose();
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });

  test('a player reset from the drawFailure getter read before an unchanged drawEachWrite target’s draw: the target is drawn by the reset’s write only', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        const clock = new FakeClock();
        const p = createPlayer({ clock });
        p.on('error', () => {});
        let failing = true;
        let resetFromGetter = false;
        const seen: DrawInfo[] = [];
        const failure = new Error('no frame');
        const t = {
          x: 0,
          [drawEachWrite]: true as const,
          // Read before a draw once the player reported its error.
          get [drawFailure]() {
            if (resetFromGetter) {
              resetFromGetter = false;
              p.reset();
            }
            return failing ? failure : undefined;
          },
          [drawTarget](info?: DrawInfo) {
            if (failing) throw failure;
            seen.push(info!);
          },
        };
        p.play(set(t, { x: 1 }));
        clock.advance(20);
        clock.tick();
        failing = false;
        resetFromGetter = true;
        clock.advance(20);
        clock.tick();
        expect(resetFromGetter).toBe(false);
        // Once, by the reset's write, unbound; not again by the frame's
        // pass, after it.
        expect(seen).toEqual([
          { time: expect.any(Number), ...live, unbound: true },
        ]);
        p.dispose();
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });

  test('a player reset from the drawEachWrite getter of a target a reset closed: the inner reset’s write draws it in its turn, before the next one', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        const clock = new FakeClock();
        const p = createPlayer({ clock });
        let resetFromGetter = false;
        const seen: [string, DrawInfo][] = [];
        const t = {
          x: 0,
          get [drawEachWrite]() {
            if (resetFromGetter) {
              resetFromGetter = false;
              p.reset();
            }
            return true as const;
          },
          [drawTarget](info?: DrawInfo) {
            seen.push(['t', info!]);
          },
        };
        const u = {
          x: 0,
          [drawEachWrite]: true as const,
          [drawTarget](info?: DrawInfo) {
            seen.push(['u', info!]);
          },
        };
        // Bound but not yet written: the reset's write doesn't change
        // them, and reads their keys for the closed period's extra draw.
        p.play(delay(set(t, { x: 1 }), 100));
        p.play(delay(set(u, { x: 1 }), 100));
        clock.advance(20);
        clock.tick();
        seen.length = 0;
        // A second reset runs from t's key, read by the first reset's
        // write's pass.
        resetFromGetter = true;
        p.reset();
        expect(resetFromGetter).toBe(false);
        const unbound = { time: nextUp(20), ...live, unbound: true };
        expect(seen).toEqual([
          ['t', unbound],
          ['u', unbound],
        ]);
        p.dispose();
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });

  test('a program write from a draw at a time in an earlier period, with no reset: the pass it ran from stops by its count alone, so the later period’s next drawer is not drawn at the outer time', () => {
    const prog = createProgram();
    let writeFromDraw = false;
    const seen: [string, number][] = [];
    const first = {
      x: 0,
      [drawEachWrite]: true as const,
      [drawTarget](info?: DrawInfo) {
        seen.push(['first', info!.time]);
        if (!writeFromDraw) return;
        writeFromDraw = false;
        prog.write(40);
      },
    };
    const second = {
      x: 0,
      [drawEachWrite]: true as const,
      [drawTarget](info?: DrawInfo) {
        seen.push(['second', info!.time]);
      },
    };
    prog.reset({ at: 100 });
    prog.place(set(first, { x: 1 }), { at: 100 });
    // Bound in the period in force at 150, and never written by a write at 150.
    prog.place(set(second, { x: 2 }), { at: 200 });
    prog.write(150);
    seen.length = 0;
    writeFromDraw = true;
    prog.write(150);
    // The inner write at 40 is in the period before the reset, which binds
    // neither; the outer pass stops after first's draw.
    expect(seen).toEqual([
      ['first', 150],
      ['first', 40],
    ]);
  });
});

describe("a write run from a draw: the host's draw(time) is not called again at the earlier write's time (item 227)", () => {
  test('a player: a write from a drawEachWrite target’s draw calls the host draw at its own time, once', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        const clock = new FakeClock();
        const hosted: number[] = [];
        let writeFromDraw = false;
        const p = createPlayer({ clock, draw: (t) => void hosted.push(t) });
        const first: Recorder & { [drawEachWrite]: true } = {
          x: 0,
          seen: [],
          [drawEachWrite]: true,
          [drawTarget](info?: DrawInfo) {
            first.seen.push([first.x, info]);
            if (!writeFromDraw) return;
            writeFromDraw = false;
            clock.moveTo(50);
            p.write();
          },
        };
        p.play(fromTo(first, { x: 0 }, { x: 100, duration: 100, ...lin }));
        clock.advance(20);
        clock.tick();
        hosted.length = 0;
        writeFromDraw = true;
        clock.tick();
        expect(writeFromDraw).toBe(false);
        // The inner write's, at 50; not the frame's at 20 after it.
        expect(hosted).toEqual([50]);
        p.dispose();
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });

  test('a player: a reset from a changed target’s draw calls the host draw at the reset’s time, once', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        const clock = new FakeClock();
        const hosted: number[] = [];
        let resetFromDraw = false;
        const p = createPlayer({ clock, draw: (t) => void hosted.push(t) });
        const a = {
          x: 0,
          [drawTarget]() {
            if (!resetFromDraw) return;
            resetFromDraw = false;
            clock.moveTo(50);
            p.reset();
          },
        };
        p.play(fromTo(a, { x: 0 }, { x: 100, duration: 100, ...lin }));
        clock.advance(20);
        clock.tick();
        hosted.length = 0;
        resetFromDraw = true;
        clock.advance(40);
        clock.tick();
        expect(resetFromDraw).toBe(false);
        expect(hosted).toEqual([50]);
        p.dispose();
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });

  /**
   * Two drawers, let go so that a reset's write changes neither and draws
   * them as closed drawers; `hook` runs once, from the first's draw or the
   * second's `drawEachWrite` read, during that reset's pass.
   */
  function closedDrawersReset(from: 'draw' | 'read') {
    const clock = new FakeClock();
    const hosted: number[] = [];
    const p = createPlayer({ clock, draw: (t) => void hosted.push(t) });
    let armed = false;
    const hook = () => {
      if (!armed) return;
      armed = false;
      p.write();
    };
    const first: Recorder & { [drawEachWrite]: true } = {
      x: 0,
      seen: [],
      [drawEachWrite]: true,
      [drawTarget](info?: DrawInfo) {
        first.seen.push([first.x, info]);
        if (from === 'draw') hook();
      },
    };
    const second: Recorder & { readonly [drawEachWrite]: true } = {
      x: 0,
      seen: [],
      get [drawEachWrite]() {
        if (from === 'read') hook();
        return true as const;
      },
      [drawTarget](info?: DrawInfo) {
        second.seen.push([second.x, info]);
      },
    };
    const a = p.play(set(first, { x: 1 }));
    const b = p.play(set(second, { x: 2 }));
    clock.advance(20);
    clock.tick();
    a.release();
    b.release();
    clock.advance(40);
    clock.tick();
    first.seen.length = 0;
    second.seen.length = 0;
    hosted.length = 0;
    armed = true;
    p.reset();
    expect(armed).toBe(false);
    // Each closed drawer once, unbound; the host once, at the reset's time.
    expect(first.seen.map(([, info]) => info?.unbound)).toEqual([true]);
    expect(second.seen.map(([, info]) => info?.unbound)).toEqual([true]);
    expect(hosted).toHaveLength(1);
    p.dispose();
  }

  test('a player: a write from a closed drawer’s draw in a reset’s pass calls the host draw once', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        closedDrawersReset('draw');
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });

  test('a player: a write from a closed drawer’s drawEachWrite read in a reset’s pass calls the host draw once', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        closedDrawersReset('read');
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });

  test('a program: a write at a later time from a draw calls the host draw at its time, not again at the earlier one', () => {
    const hosted: number[] = [];
    const prog = createProgram({ draw: (t) => void hosted.push(t) });
    let writeFromDraw = false;
    const first: Recorder & { [drawEachWrite]: true } = {
      x: 0,
      seen: [],
      [drawEachWrite]: true,
      [drawTarget](info?: DrawInfo) {
        first.seen.push([first.x, info]);
        if (!writeFromDraw) return;
        writeFromDraw = false;
        prog.write(80);
      },
    };
    prog.place(set(first, { x: 1 }), { at: 0 });
    prog.write(20);
    hosted.length = 0;
    writeFromDraw = true;
    prog.write(40);
    expect(hosted).toEqual([80]);
  });

  test('a program: a write with nothing to draw from it still calls the host draw', () => {
    const hosted: number[] = [];
    const prog = createProgram({ draw: (t) => void hosted.push(t) });
    const a = recorder(false);
    prog.place(fromTo(a, { x: 0 }, { x: 100, duration: 100, ...lin }), {
      at: 0,
    });
    hosted.length = 0;
    prog.write(20);
    prog.write(40);
    expect(hosted).toEqual([20, 40]);
  });
});

test('a program still calls the host draw when a changed target truncates the program (item 235)', () => {
  const hosted: number[] = [];
  const program = createProgram({ draw: (t) => hosted.push(t) });
  const target = {
    x: 0,
    [drawTarget]() {
      program.truncate();
    },
  };
  program.reset({ at: 10 });
  program.place(set(target, { x: 1 }), { at: 20 });
  hosted.length = 0;
  program.write(40);
  expect(program.core.entries).toHaveLength(0);
  expect(hosted).toEqual([40]);
});

describe('the draw pass’s guards (item 229)', () => {
  test('the drawers’ period check stops the next drawer after truncate drops the last reset', () => {
    const hosted: number[] = [];
    const program = createProgram({ draw: (t) => hosted.push(t) });
    const first = {
      x: 0,
      [drawEachWrite]: true as const,
      [drawTarget](info?: DrawInfo) {
        if (info?.time === 40) program.truncate();
      },
    };
    const second = recorder(true);
    program.reset({ at: 10 });
    program.place(set(first, { x: 1 }), { at: 20 });
    program.place(set(second, { x: 2 }), { at: 20 });
    // At 40 neither target changes. Both draw only through drawEachWrite.
    program.write(30);
    second.seen.length = 0;
    hosted.length = 0;
    program.write(40);
    expect(program.core.entries).toHaveLength(0);
    expect(second.seen).toEqual([]);
    expect(hosted).toEqual([40]);
  });

  test('after a drawer drops the last reset, the next drawer’s key is not read', () => {
    const program = createProgram();
    const first = recorder(true);
    const second = recorder(true);
    program.reset({ at: 10 });
    program.place(set(first, { x: 1 }), { at: 20 });
    program.place(set(second, { x: 2 }), { at: 20 });
    program.write(30);
    first[drawTarget] = () => program.truncate();
    const read = vi.fn(() => true);
    Object.defineProperty(second, drawEachWrite, { get: read });
    program.write(40);
    expect(program.core.entries).toHaveLength(0);
    expect(read).not.toHaveBeenCalled();
  });

  test('a drawer whose drawEachWrite getter drops the last reset is not drawn', () => {
    const program = createProgram();
    const target = recorder(true);
    program.reset({ at: 10 });
    program.place(set(target, { x: 1 }), { at: 20 });
    program.write(30);
    target.seen.length = 0;
    Object.defineProperty(target, drawEachWrite, {
      get() {
        program.truncate();
        return true;
      },
    });
    program.write(40);
    expect(program.core.entries).toHaveLength(0);
    expect(target.seen).toEqual([]);
  });

  function bomb() {
    let v = 0;
    const b = {
      explode: false,
      get v() {
        return v;
      },
      set v(x: number) {
        if (b.explode) throw new Error('setter');
        v = x;
      },
    };
    return b;
  }

  test('the reset’s write runs its own pass even when a setter throws', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        const clock = new FakeClock();
        const hosted: number[] = [];
        const p = createPlayer({ clock, draw: (t) => void hosted.push(t) });
        const b = bomb();
        let resetFromDraw = false;
        const first: Recorder & { [drawEachWrite]: true } = {
          x: 0,
          seen: [],
          [drawEachWrite]: true,
          [drawTarget](info?: DrawInfo) {
            first.seen.push([first.x, info]);
            if (!resetFromDraw) return;
            resetFromDraw = false;
            b.explode = true;
            clock.moveTo(50);
            p.reset();
          },
        };
        const second = recorder(true);
        p.play(set(b, { v: 1 }));
        p.play(set(first, { x: 1 }));
        p.play(set(second, { x: 2 }));
        clock.advance(20);
        clock.tick();
        expect(b.v).toBe(1);
        second.seen.length = 0;
        hosted.length = 0;
        resetFromDraw = true;
        clock.advance(40);
        clock.tick(40);
        expect(resetFromDraw).toBe(false);
        expect(second.seen).toEqual([
          [0, { time: 50, ...live, unbound: true }],
        ]);
        expect(hosted).toEqual([50]);
        b.explode = false;
        clock.advance(60);
        clock.tick();
        expect(second.seen).toHaveLength(1);
        expect(hosted).toEqual([50, 60]);
        p.dispose();
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });

  test.each([true, false])(
    'a closed drawer’s nested write draws the rest once even after an unreadable error (heap %s)',
    (on) => {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      const p = createPlayer({ clock: new FakeClock() });
      try {
        const first = recorder(true);
        const second = recorder(true);
        const last = recorder(true);
        // Bound but not yet written, so the reset draws all three as closed.
        p.play(delay(set([first, second, last], { x: 1 }), 100));
        last.seen.length = 0;
        const read = vi.fn(() => true);
        Object.defineProperty(last, drawEachWrite, { get: read });
        first[drawTarget] = () => {
          try {
            p.write();
          } finally {
            // Only count reads by the outer pass.
            read.mockClear();
          }
        };
        const fail = vi.fn(() => {
          throw Object.create(null);
        });
        second[drawTarget] = fail;
        p.reset();
        expect(fail).toHaveBeenCalledOnce();
        expect(last.seen).toHaveLength(1);
        expect(read).not.toHaveBeenCalled();
      } finally {
        p.dispose();
        settleIndexSwitch.on = saved;
      }
    }
  );

  test('a closed draw disposes the player: only dispose reads and draws the next drawer', () => {
    for (const on of [true, false]) {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      try {
        const clock = new FakeClock();
        const p = createPlayer({ clock });
        let disposeFromDraw = false;
        const first: Recorder & { [drawEachWrite]: true } = {
          x: 0,
          seen: [],
          [drawEachWrite]: true,
          [drawTarget](info?: DrawInfo) {
            first.seen.push([first.x, info]);
            if (!disposeFromDraw) return;
            disposeFromDraw = false;
            p.dispose();
          },
        };
        let reads = 0;
        const second: Recorder & { readonly [drawEachWrite]: true } = {
          x: 0,
          seen: [],
          get [drawEachWrite]() {
            reads++;
            return true as const;
          },
          [drawTarget](info?: DrawInfo) {
            second.seen.push([second.x, info]);
          },
        };
        // Let go: their baselines are back and they stay bound, so the
        // reset's write changes neither, and draws them as closed drawers.
        const a = p.play(set(first, { x: 1 }));
        const b = p.play(set(second, { x: 2 }));
        clock.advance(20);
        clock.tick();
        a.release();
        b.release();
        clock.advance(40);
        clock.tick();
        first.seen.length = 0;
        second.seen.length = 0;
        reads = 0;
        disposeFromDraw = true;
        p.reset();
        expect(disposeFromDraw).toBe(false);
        expect(first.seen.map(([, info]) => info?.unbound)).toEqual([true]);
        expect(second.seen).toEqual([
          [0, { time: after(40), ...live, unbound: true }],
        ]);
        expect(reads).toBe(1);
      } finally {
        settleIndexSwitch.on = saved;
      }
    }
  });
});

describe.each([true, false])(
  'dispose draws once more (item 220, heap %s)',
  (on) => {
    beforeEach(() => {
      const saved = settleIndexSwitch.on;
      settleIndexSwitch.on = on;
      return () => {
        settleIndexSwitch.on = saved;
      };
    });

    test('the last time written, once per current or waiting drawer, without a write or a host draw', () => {
      const clock = Object.assign(new FakeClock(), { realTime: false });
      const draw = vi.fn();
      const p = createPlayer({ clock, draw });
      const current = recorder(true);
      const closed = recorder(true);
      const both = recorder(true);
      const changedOnly = recorder(false);
      p.play(set([current, both, changedOnly], { x: 5 }));
      clock.advance(20);
      clock.tick();
      clock.advance(30);
      // Put a target in both sets to check that it gets just one draw.
      p.core.closedDrawers = new Set([closed, both]);
      for (const r of [current, both, changedOnly]) r.seen.length = 0;
      draw.mockClear();
      p.dispose();
      p.dispose();
      const info = { time: 20, realTime: false, unbound: true };
      expect(current.seen).toEqual([[5, info]]);
      expect(both.seen).toEqual([[5, info]]);
      expect(closed.seen).toEqual([[0, info]]);
      expect(changedOnly.seen).toEqual([]);
      expect(p.core.closedDrawers).toBeNull();
      expect(draw).not.toHaveBeenCalled();
    });

    test('before the first write there is no final draw', () => {
      const p = createPlayer({ clock: new FakeClock() });
      // A public play writes before binding, so plant a drawer directly.
      const r = recorder(true);
      p.core.period.drawers.add(r);
      p.dispose();
      expect(r.seen).toEqual([]);
    });

    test.each(['draw', 'timer cancellation'])(
      'disposal in a nested write’s %s waits for the outer setter',
      (source) => {
        const clock = new HookedClock();
        const p = createPlayer({ clock });
        const r = recorder(true);
        let x = 0;
        let nested = false;
        const trigger = {
          get x() {
            return x;
          },
          set x(value: number) {
            if (value === 40 && !nested) {
              nested = true;
              clock.moveTo(60);
              p.write();
            }
            x = value;
          },
        };
        p.play(fromTo(trigger, { x: 0 }, { x: 100, duration: 100, ...lin }));
        p.play(fromTo(r, { x: 0 }, { x: 60, duration: 60, ...lin }));
        const final: number[] = [];
        r[drawTarget] = (info) => {
          if (info?.unbound) final.push(trigger.x);
          else if (source === 'draw') p.dispose();
        };
        if (source === 'timer cancellation') clock.hook = () => p.dispose();
        clock.moveTo(40);
        p.write();
        expect(final).toEqual([40]);
      }
    );

    test.each(['draw', 'key'])(
      'a reset interrupted by disposal from a %s still draws the waiting target once',
      (source) => {
        const p = createPlayer({ clock: new FakeClock() });
        const first = recorder(true);
        const last = recorder(true);
        if (source === 'draw') {
          // Both targets change when the reset restores their baselines.
          p.play(set([first, last], { x: 1 }));
          first[drawTarget] = () => p.dispose();
        } else {
          // No change, so the reset reads the key in its closed drawer loop.
          p.play(delay(set(last, { x: 1 }), 100));
          Object.defineProperty(last, drawEachWrite, {
            get() {
              p.dispose();
              return true;
            },
          });
        }
        last.seen.length = 0;
        p.reset();
        expect(last.seen).toEqual([[0, { time: 0, ...live, unbound: true }]]);
      }
    );

    test('disposal in a frame put-back draws the restored value', () => {
      const clock = new FakeClock();
      const p = createPlayer({ clock });
      const r = recorder(true);
      let x = 0;
      Object.defineProperty(r, 'x', {
        get: () => x,
        set(value: number) {
          if (value === 0) p.dispose();
          x = value;
        },
      });
      clock.advance(40);
      clock.frameOnly();
      p.play(set(r, { x: 1 }));
      clock.paint();
      expect(r.seen.filter(([, info]) => info?.unbound)).toEqual([
        [0, { time: nextUp(40), ...live, unbound: true }],
      ]);
    });

    test('a throwing drawEachWrite getter skips the final draw silently', async () => {
      const p = createPlayer({ clock: new FakeClock() });
      const errors = vi.fn();
      p.on('error', errors);
      const r = recorder(true);
      p.play(set(r, { x: 1 }));
      r.seen.length = 0;
      Object.defineProperty(r, drawEachWrite, {
        get() {
          throw new Error('unreadable key');
        },
      });
      p.dispose();
      await Promise.resolve();
      expect(r.seen).toEqual([]);
      expect(errors).not.toHaveBeenCalled();
    });

    test('a final draw error survives disposal inside a frame window', async () => {
      const clock = new FakeClock();
      const p = createPlayer({ clock });
      const errors = vi.fn();
      p.on('error', errors);
      const a = recorder(true);
      p.play(fromTo(a, { x: 0 }, { x: 100, duration: 100, ...lin }));
      clock.advance(40);
      clock.frameOnly();
      const cause = new Error('final draw');
      a[drawTarget] = () => {
        throw cause;
      };
      p.dispose();
      clock.paint();
      await Promise.resolve();
      expect(errors).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: 'draw', cause })
      );
    });

    test('an error in the final draw is reported, later draws run and only the first disposal error escapes', async () => {
      const clock = new HookedClock();
      const p = createPlayer({ clock });
      const errors = vi.fn();
      p.on('error', errors);
      const first = recorder(true);
      const last = recorder(true);
      p.play(delay(set([first, last], { x: 1 }), 100));
      last.seen.length = 0;
      const cancellation = new Error('timer cancellation');
      clock.hook = () => {
        throw cancellation;
      };
      // The player is already disposed when the draw calls write().
      first[drawTarget] = () => p.write();
      expect(() => p.dispose()).toThrow(cancellation);
      await Promise.resolve();
      expect(errors).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          code: 'draw',
          cause: expect.objectContaining({
            message: 'write: the player is disposed',
          }),
        })
      );
      expect(last.seen).toEqual([[0, { time: 0, ...live, unbound: true }]]);
    });

    test('after a write whose setter threw, a later dispose still draws once', () => {
      const clock = new FakeClock();
      const p = createPlayer({ clock });
      let armed = false;
      let x = 0;
      const trigger = {
        get x() {
          return x;
        },
        set x(v: number) {
          x = v;
          if (armed) {
            armed = false;
            throw new Error('setter');
          }
        },
      };
      const r = recorder(true);
      p.play(fromTo(trigger, { x: 0 }, { x: 100, duration: 100, ...lin }));
      p.play(fromTo(r, { x: 0 }, { x: 100, duration: 100, ...lin }));
      armed = true;
      clock.advance(20);
      // The write that throws must not leave the player marked as writing.
      expect(() => p.write()).toThrow('setter');
      r.seen.length = 0;
      p.dispose();
      expect(r.seen.filter(([, i]) => i?.unbound === true)).toHaveLength(1);
    });

    test('a setter disposes and a later setter throws: one final draw, after the write', () => {
      const clock = new FakeClock();
      const p = createPlayer({ clock });
      let armed = false;
      const make = (fn: () => void) => {
        let x = 0;
        return {
          get x() {
            return x;
          },
          set x(v: number) {
            x = v;
            if (armed) fn();
          },
        };
      };
      const first = make(() => p.dispose());
      const second = make(() => {
        throw new Error('later setter');
      });
      const r = recorder(true);
      p.play(fromTo(first, { x: 0 }, { x: 100, duration: 100, ...lin }));
      p.play(fromTo(second, { x: 0 }, { x: 100, duration: 100, ...lin }));
      p.play(fromTo(r, { x: 0 }, { x: 100, duration: 100, ...lin }));
      clock.advance(20);
      p.write();
      r.seen.length = 0;
      armed = true;
      clock.advance(40);
      expect(() => p.write()).toThrow('later setter');
      expect(r.seen).toEqual([[40, { time: 40, ...live, unbound: true }]]);
    });
  }
);
