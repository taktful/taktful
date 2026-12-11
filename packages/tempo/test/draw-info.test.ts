import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createPlayer,
  createProgram,
  drawEachWrite,
  drawTarget,
  fromTo,
  quantize,
  set,
  type Clock,
  type DrawInfo,
} from '../src/index.ts';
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
