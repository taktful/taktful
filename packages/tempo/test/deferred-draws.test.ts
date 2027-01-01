// `deferDraws` (§5.7, items 385 and 389 of taktful#148): a program whose
// writes draw nothing until `drawPending()`; and the order of the targets
// drawn after every write, in every program and player.
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, test } from 'vitest';
import {
  createPlayer,
  createProgram,
  drawEachWrite,
  drawFailure,
  drawTarget,
  fromTo,
  set,
  type DrawInfo,
  type Program,
} from '../src/index.ts';
import { FakeClock } from './support/fake-clock.ts';

const LOAD = Number.MIN_SAFE_INTEGER;

/** Targets that log what they draw, and when. */
const drawers = () => {
  const log: string[] = [];
  const make = (name: string, v = 0, each = false) => ({
    v,
    [drawTarget](this: { v: number }, { time }: DrawInfo) {
      log.push(`${name}=${this.v}@${time}`);
    },
    ...(each && { [drawEachWrite]: true as const }),
  });
  return { make, taken: () => log.splice(0) };
};
const lin = (t: { v: number }, from: number, to: number) =>
  fromTo(t, { v: from }, { v: to, duration: 100, ease: 'linear' });
const deferred = () => createProgram({ deferDraws: LOAD });

describe('deferDraws', () => {
  test('writes draw nothing; drawPending draws what they changed once, at each target’s last change, in that order', () => {
    const { make, taken } = drawers();
    const [a, b] = [make('a'), make('b')];
    const p = deferred();
    p.place(lin(a, 10, 20), { at: 0 });
    p.place(lin(b, 10, 20), { at: 50 });
    taken();
    p.write(50);
    p.write(100);
    p.write(120);
    expect(taken()).toEqual([]);
    p.drawPending();
    expect(taken()).toEqual(['a=20@100', 'b=17@120']);
    p.drawPending();
    expect(taken()).toEqual([]);
  });

  test('a write that changes nothing draws only the targets drawn after every write', () => {
    const { make, taken } = drawers();
    const [a, each] = [make('a'), make('each', 0, true)];
    const p = deferred();
    p.place(lin(a, 10, 20), { at: 0 });
    p.place(lin(each, 10, 20), { at: 0 });
    p.write(100);
    p.drawPending();
    taken();
    p.write(200);
    p.drawPending();
    expect(taken()).toEqual(['each=20@200']);
  });

  test('a target only writes ahead of the time sought changed is drawn when it shows another value, not when they cancel', () => {
    const { make, taken } = drawers();
    const a = make('a', 7);
    const p = deferred();
    p.place(lin(a, 10, 20), { at: 100 });
    p.seekTo(50);
    p.write(150);
    p.restore();
    p.write(50);
    p.drawPending();
    expect(taken()).toEqual([]);
    p.write(150);
    p.drawPending();
    expect(taken()).toEqual(['a=15@150']);
    // Drawn now, so its canvas shows it: put back, it is drawn again.
    p.write(50);
    p.drawPending();
    expect(taken()).toEqual(['a=7@50']);
  });

  test('writing back before the first placement cancels a quiet change', () => {
    const { make, taken } = drawers();
    const a = make('a', 7);
    const p = deferred();
    p.place(lin(a, 10, 20), { at: 100 });
    p.seekTo(50);
    p.write(150);
    p.write(50);
    p.drawPending();
    expect([a.v, taken()]).toEqual([7, []]);
  });

  test('a target a write at or before the time sought changed is drawn, its value the same or not', () => {
    const { make, taken } = drawers();
    const a = make('a', 7);
    const p = deferred();
    p.place(lin(a, 7, 7), { at: 0 });
    p.seekTo(50);
    p.write(0);
    p.drawPending();
    expect(taken()).toEqual(['a=7@0']);
  });

  test('a restore forgets the equal first value a hook ahead of the frame would see', () => {
    const { make, taken } = drawers();
    const a = make('a', 7);
    const p = deferred();
    p.seekTo(50);
    p.place(lin(a, 7, 7), { at: 100 });
    p.write(100);
    p.restore();
    p.write(150);
    p.restore();
    p.drawPending();
    expect(taken()).toEqual([]);
    p.write(100);
    p.write(150);
    p.drawPending();
    expect(taken()).toEqual(['a=7@100']);
  });

  test('a put-back of a target never drawn draws nothing; of one drawn, draws it', () => {
    const { make, taken } = drawers();
    const a = make('a', 7);
    const p = deferred();
    p.place(lin(a, 10, 20), { at: 0 });
    p.seekTo(-1);
    p.write(50);
    p.restore();
    p.drawPending();
    expect([a.v, taken()]).toEqual([7, []]);
    p.seekTo(50);
    p.write(50);
    p.drawPending();
    p.restore();
    p.drawPending();
    expect(taken()).toEqual(['a=15@50', 'a=7@50']);
  });

  test('a draw of a write before the timeline is told the time sought', () => {
    const { make, taken } = drawers();
    const a = make('a', 7);
    const p = deferred();
    p.place(lin(a, 10, 20), { at: LOAD });
    p.seekTo(40);
    p.write(LOAD);
    p.drawPending();
    expect(taken()).toEqual(['a=10@40']);
  });

  test('place draws what its write changed before it binds', () => {
    const { make, taken } = drawers();
    const a = make('a');
    const b = make('b');
    let bound: string[] = [];
    const p = deferred();
    p.place(lin(a, 10, 20), { at: 0 });
    p.place(
      fromTo(
        b,
        {
          v: () => {
            bound = taken();
            return 1;
          },
        },
        { v: 2, duration: 100 }
      ),
      { at: 50 }
    );
    expect(bound).toEqual(['a=15@50']);
  });

  test('a write from a setter keeps the value the target showed before both', () => {
    const { make, taken } = drawers();
    const a = make('a', 7);
    let nested = false;
    let v = 7;
    Object.defineProperty(a, 'v', {
      configurable: true,
      enumerable: true,
      get: () => v,
      set(next: number) {
        v = next;
        if (!nested) return;
        nested = false;
        p.write(180);
      },
    });
    const p = deferred();
    p.place(lin(a, 10, 20), { at: 100 });
    p.seekTo(50);
    nested = true;
    p.write(150);
    p.restore();
    p.write(50);
    p.drawPending();
    expect([v, taken()]).toEqual([7, []]);
  });

  // Item 447. A host that writes a reset again does in one write what it did
  // in two, a loop let go of and then the reset.
  describe('a reset written again draws first what it did not change', () => {
    /** Two animations to 100, `r` let go of there, and the reset there. */
    const ended = () => {
      const { make, taken } = drawers();
      const [e, f, r] = [make('e', 8), make('f', 3), make('r', 1)];
      const p = deferred();
      p.place(lin(f, 4, 5), { at: 0 });
      const loop = p.place(lin(r, 4, 6), { at: 0 });
      p.place(lin(e, 1, 5), { at: 0 });
      p.write(50);
      p.drawPending();
      taken();
      const before = p.lastWrite;
      p.release(loop, { at: 100 });
      p.write(100);
      const reset = p.reset({ at: 100 });
      const first = p.settledSince(before);
      const drawn = () => {
        p.drawPending();
        return taken();
      };
      const again = (at = 100) => {
        drawn();
        p.write(50);
        p.write(at);
      };
      return { p, reset, first, before, again, drawn, make, e, f, r };
    };
    const bound = ['f=3@100', 'r=1@100', 'e=8@100'];
    const live = ['r=1@100', 'f=3@100', 'e=8@100'];

    test('the targets writes changed before the reset and it did not', () => {
      const { p, first, before, drawn, r } = ended();
      expect([...first]).toEqual([r]);
      expect([...p.settledSince(p.lastWrite)]).toEqual([]);
      expect(drawn()).toEqual(live);
      // Once drawn there is none.
      expect([...p.settledSince(before)]).toEqual([]);
    });

    test('in one write they come in the order bound, or first', () => {
      const { p, reset, first, again, drawn } = ended();
      again();
      expect(drawn()).toEqual(bound);
      again();
      p.drawFirstAtReset(reset, first);
      expect(drawn()).toEqual(live);
    });

    test('a target an earlier write changed keeps its place and its time', () => {
      const { p, reset, first, drawn, make } = ended();
      p.place(set(make('g'), { v: 2 }), { at: 200 });
      drawn();
      p.write(200);
      p.write(50);
      p.write(100);
      p.drawFirstAtReset(reset, first);
      expect(drawn()).toEqual(['g=0@50', ...live]);
    });

    test('not at another time', () => {
      const { p, reset, first, again, drawn } = ended();
      again(120);
      p.drawFirstAtReset(reset, first);
      expect(drawn()).toEqual(['f=3@120', 'r=1@120', 'e=8@120']);
    });

    test('not a target placed again at the time of the reset', () => {
      for (const [at, shown] of [
        [100, ['e=8@100', 'r=1@100', 'f=4@100']],
        // One placed later is not in the write.
        [200, ['f=3@100', 'e=8@100', 'r=1@100']],
      ] as const) {
        const { p, reset, again, drawn, e, f } = ended();
        p.place(lin(f, 4, 6), { at });
        again();
        p.drawFirstAtReset(reset, new Set([e, f]));
        expect(drawn()).toEqual(shown);
      }
    });

    test.each<[string, (p: Program, at: number) => void]>([
      ['a second reset', (p, at) => p.reset({ at })],
      [
        'a control',
        (p, at) => p.cancel(p.place(lin({ v: 0 }, 0, 1), { at }), { at }),
      ],
    ])('not with %s after it at the same time', (_, enter) => {
      for (const [at, shown] of [
        [100, bound],
        [200, live],
      ] as const) {
        const { p, reset, first, again, drawn } = ended();
        enter(p, at);
        again();
        p.drawFirstAtReset(reset, first);
        expect(drawn()).toEqual(shown);
      }
    });

    test('not once the reset was dropped', () => {
      const { p, reset, first, drawn, f, r } = ended();
      p.truncate();
      p.place(lin(f, 1, 5), { at: 0 });
      p.place(lin(r, 1, 5), { at: 0 });
      drawn();
      p.write(50);
      p.write(100);
      p.drawFirstAtReset(reset, first);
      expect(drawn()).toEqual(['f=5@100', 'r=5@100']);
    });

    test('a program that draws each write has none', () => {
      const p = createProgram();
      expect([p.lastWrite, p.settledSince(-1).size]).toEqual([0, 0]);
    });
  });

  test('hasDrawers: once a target that draws itself was bound', () => {
    const { make } = drawers();
    const p = deferred();
    p.place(lin({ v: 0 }, 0, 1), { at: 0 });
    expect(p.hasDrawers).toBe(false);
    p.place(lin(make('a'), 0, 1), { at: 0 });
    expect(p.hasDrawers).toBe(true);
    p.truncate();
    expect(p.hasDrawers).toBe(true);
  });

  test('every draw runs when one throws, and drawPending throws the first', () => {
    const { make, taken } = drawers();
    const bad = {
      v: 0,
      [drawTarget]() {
        throw new RangeError('radius');
      },
    };
    const a = make('a');
    const p = deferred();
    p.place(lin(bad, 10, 20), { at: 0 });
    expect(() => p.place(lin(a, 10, 20), { at: 0 })).toThrow('radius');
    p.write(50);
    taken();
    expect(() => p.drawPending()).toThrow('radius');
    expect(taken()).toEqual(['a=15@50']);
  });

  test('retry draws a failed drawer without a turn before the one that should show', () => {
    const p = createProgram({ deferDraws: LOAD, onDrawError: () => true });
    let lost = false;
    let shown = 0;
    const make = () => ({
      v: 0,
      get [drawFailure]() {
        return lost ? new Error('lost') : undefined;
      },
      [drawTarget]() {
        if (lost) throw new Error('lost');
        shown = this.v;
      },
    });
    p.place(lin(make(), 10, 20), { at: 0 });
    p.place(lin(make(), 30, 40), { at: 100 });
    p.write(100);
    p.drawPending();
    expect(shown).toBe(30);
    // At 150 only the second target changes. The first draws after it
    // solely because both report the same lost output.
    lost = true;
    p.write(150);
    p.drawPending();
    lost = false;
    expect(p.retryDraws()).toBe(true);
    p.drawPending();
    expect(p.leftFailed()).toBeUndefined();
    expect(shown).toBe(35);
  });

  test('a drawer that first reports drawFailure during a retry gets a retry too', () => {
    const p = createProgram({ deferDraws: LOAD, onDrawError: () => true });
    const log: number[] = [];
    let broken = false;
    let dirty = false;
    const a = {
      v: 0,
      [drawTarget]() {
        if (broken) throw new Error('radius');
        log.push(this.v);
      },
    };
    const b = {
      v: 0,
      get [drawFailure]() {
        return dirty ? new Error('repaint') : undefined;
      },
      [drawTarget]() {
        dirty = false;
        log.push(this.v);
      },
    };
    p.place(lin(b, 30, 40), { at: 0 });
    p.place(lin(a, 10, 20), { at: 100 });
    p.write(100);
    p.drawPending();
    log.length = 0;
    broken = true;
    p.write(150);
    p.drawPending();
    expect(p.leftFailed()?.message).toBe('draw: radius');

    // Both draws succeed, but b painted over a outside its turn.
    broken = false;
    dirty = true;
    expect(p.retryDraws()).toBe(true);
    p.drawPending();
    expect(log.splice(0)).toEqual([15, 40]);
    expect(p.leftFailed()?.message).toBe('draw: radius');
    expect(p.retryDraws()).toBe(true);
    p.drawPending();
    expect(log).toEqual([40, 15]);
    expect(p.leftFailed()).toBeUndefined();
  });

  describe('a target left failed that a later pass doesn’t draw is still retried (item 404)', () => {
    /** Drawers that throw while `bad` holds their name, and log the rest. */
    const failing = () => {
      const { make, taken } = drawers();
      const bad = new Set<string>();
      const drawer = (name: string) => {
        const t = make(name);
        const draw = t[drawTarget];
        t[drawTarget] = function (info) {
          if (bad.has(name)) throw new Error(name);
          draw.call(this, info);
        };
        return t;
      };
      /** One that is drawn once more, for its `drawFailure`, when `dirty`. */
      const dirty = new Set<string>();
      const repainted = (name: string) => {
        const t = drawer(name);
        const draw = t[drawTarget];
        t[drawTarget] = function (info) {
          dirty.delete(name);
          draw.call(this, info);
        };
        return Object.defineProperty(t, drawFailure, {
          get: () => (dirty.has(name) ? new Error('repaint') : undefined),
        });
      };
      const p = createProgram({ deferDraws: LOAD, onDrawError: () => true });
      return {
        p,
        bad,
        dirty,
        taken,
        drawer,
        repainted,
        /** Writes and draws `T`; what was drawn. */
        at: (T: number) => {
          p.write(T);
          p.drawPending();
          return taken();
        },
        /** Retries; what was drawn, or false when there was no retry. */
        retry: () => {
          if (!p.retryDraws()) return false;
          p.drawPending();
          return taken();
        },
        left: () => p.leftFailed()?.message,
      };
    };

    /** a ends at 100 and fails there; b moves on, and fails at 150. */
    const bothFailed = () => {
      const f = failing();
      const [a, b] = [f.drawer('a'), f.drawer('b')];
      f.p.place(lin(a, 10, 20), { at: 0 });
      f.p.place(lin(b, 10, 20), { at: 100 });
      f.at(50);
      f.bad.add('a');
      f.at(100);
      f.bad.add('b');
      expect(f.at(150)).toEqual([]);
      expect(f.left()).toBe('draw: a');
      return f;
    };

    test('both repaired: each is drawn once, at the time it was drawn for', () => {
      const { bad, retry, left } = bothFailed();
      bad.clear();
      expect(retry()).toEqual(['a=20@100', 'b=15@150']);
      expect(left()).toBeUndefined();
      expect(retry()).toBe(false);
    });

    test('the later one repaired first: the other stays queued', () => {
      const { bad, retry, left } = bothFailed();
      bad.delete('b');
      // The pass is drawn once more, as a throws.
      expect(retry()).toEqual(['b=15@150', 'b=15@150']);
      expect(left()).toBe('draw: a');
      bad.clear();
      expect(retry()).toEqual(['a=20@100', 'b=15@150']);
      expect(left()).toBeUndefined();
      expect(retry()).toBe(false);
    });

    test('a pass in which one is newly left failed though nothing threw keeps it', () => {
      const f = failing();
      const [a, b, c] = [f.drawer('a'), f.drawer('b'), f.repainted('c')];
      f.p.place(lin(c, 30, 40), { at: -50 });
      f.p.place(lin(a, 10, 20), { at: 0 });
      f.p.place(lin(b, 10, 20), { at: 100 });
      f.at(50);
      f.bad.add('a');
      f.at(100);
      f.bad.clear();
      f.dirty.add('c');
      expect(f.at(150)).toEqual(['b=15@150', 'c=40@150']);
      expect(f.left()).toBe('draw: a');
      expect(f.at(180)).toEqual(['b=18@180']);
      // c's last turn came first, so the others paint over it.
      expect(f.retry()).toEqual(['c=40@100', 'a=20@100', 'b=18@180']);
      expect(f.left()).toBeUndefined();
      expect(f.retry()).toBe(false);
    });

    // c shares a's canvas and paints over it; b has its own.
    test.each([
      ['in the pass a failed in', 0, 'c=40@100'],
      ['in a later pass, in which nothing threw', 110, 'c=40@210'],
      ['in the pass b failed in', 220, 'c=33@250'],
    ])('one that painted over it %s does so again', (_, start, c) => {
      const f = failing();
      f.p.place(lin(f.drawer('a'), 10, 20), { at: 0 });
      f.p.place(lin(f.drawer('c'), 30, 40), { at: start });
      f.p.place(lin(f.drawer('b'), 10, 20), { at: 230 });
      f.at(50);
      f.bad.add('a');
      f.at(100);
      f.at(210);
      f.bad.add('b');
      f.at(250);
      f.bad.clear();
      expect(f.retry()).toEqual(['a=20@100', c, 'b=12@250']);
      expect(f.left()).toBeUndefined();
      expect(f.retry()).toBe(false);
    });

    test('one drawn again without a turn keeps its place and its write', () => {
      const f = failing();
      const [a, b, c] = [f.drawer('a'), f.drawer('b'), f.repainted('c')];
      f.p.place(lin(a, 10, 20), { at: 0 });
      f.p.place(lin(c, 30, 40), { at: 0 });
      f.p.place(lin(b, 10, 20), { at: 100 });
      f.at(50);
      f.bad.add('a');
      f.at(100);
      f.dirty.add('c');
      f.at(150);
      f.bad.clear();
      expect(f.retry()).toEqual(['a=20@100', 'c=40@100', 'b=15@150']);
    });

    test('one that later has a turn moves to it', () => {
      const f = failing();
      const c = f.drawer('c');
      f.p.place(
        fromTo(c, { v: 30 }, { v: 50, duration: 200, ease: 'linear' }),
        { at: 0 }
      );
      f.p.place(lin(f.drawer('a'), 10, 20), { at: 0 });
      f.at(50);
      f.bad.add('a');
      // Drawn in the order bound, c and then a; at 150 c paints over a.
      f.at(100);
      f.at(150);
      f.bad.clear();
      expect(f.retry()).toEqual(['a=20@100', 'c=45@150']);
    });

    test('ones drawn again without a turn in different passes keep the order of their last turns', () => {
      const f = failing();
      f.p.place(lin(f.repainted('d'), 30, 40), { at: 0 });
      f.p.place(lin(f.repainted('c'), 30, 40), { at: 50 });
      f.p.place(lin(f.drawer('a'), 10, 20), { at: 200 });
      f.at(100);
      f.at(150);
      f.at(200);
      f.bad.add('a');
      f.at(250);
      f.dirty.add('d');
      f.at(260);
      f.dirty.add('c');
      f.at(270);
      f.bad.clear();
      // On a canvas they share, c was over d before a failed.
      expect(f.retry()).toEqual(['d=40@200', 'c=40@150', 'a=17@270']);
      expect(f.left()).toBeUndefined();
    });

    test('one drawn again without a turn is followed by all drawn since its last turn', () => {
      const f = failing();
      f.p.place(lin(f.repainted('d'), 30, 40), { at: 0 });
      f.p.place(lin(f.drawer('c'), 30, 40), { at: 50 });
      f.p.place(lin(f.drawer('a'), 10, 20), { at: 200 });
      f.at(100);
      f.at(150);
      f.at(200);
      f.bad.add('a');
      f.at(250);
      // d paints over c, which was drawn before the failure and not since.
      f.dirty.add('d');
      f.at(260);
      f.bad.clear();
      expect(f.retry()).toEqual(['d=40@200', 'c=40@150', 'a=16@260']);
    });

    test('one drawn again that never had a turn goes first', () => {
      const f = failing();
      f.p.place(lin(f.drawer('a'), 10, 20), { at: 0 });
      f.p.place(lin(f.repainted('c'), 30, 40), { at: 500 });
      f.at(50);
      f.bad.add('a');
      f.dirty.add('c');
      // The pass is drawn once more, as a throws.
      expect(f.at(100)).toEqual(['c=0@100', 'c=0@100']);
      f.bad.clear();
      expect(f.retry()).toEqual(['c=0@100', 'a=20@100']);
      expect(f.left()).toBeUndefined();
    });

    test('one drawn again that never had a turn is followed by all that had one, also as the only one left failed', () => {
      const f = failing();
      f.p.place(lin(f.drawer('a'), 0, 100), { at: 0 });
      f.p.place(lin(f.repainted('c'), 0, 100), { at: 500 });
      f.at(25);
      f.bad.add('a');
      f.at(50);
      f.bad.clear();
      f.dirty.add('c');
      // a succeeds in its turn; then c paints over it on a canvas they share.
      expect(f.at(75)).toEqual(['a=75@75', 'c=0@75']);
      expect(f.left()).toBe('draw: a');
      expect(f.retry()).toEqual(['c=0@75', 'a=75@75']);
      expect(f.left()).toBeUndefined();
      expect(f.retry()).toBe(false);
    });

    /** Seeks to 25, 50, 200 and back to 150, which doesn't change c. */
    const back = (bad: string, from: number) => {
      const f = failing();
      const to = (name: string, v: number, duration: number, at: number) =>
        f.p.place(
          fromTo(f.drawer(name), { v: 0 }, { v, duration, ease: 'linear' }),
          { at }
        );
      to('a', 50, 50, 0);
      to('b', 500, 500, 0);
      to('c', 100, 40, 100);
      for (const T of [25, 50, 200, 150]) {
        if (T === from) f.bad.add(bad);
        f.at(T);
      }
      f.bad.clear();
      return f;
    };

    test('after a seek back, one drawn successfully is told the time it was drawn at', () => {
      const f = back('a', 50);
      // c's picture can show the time, and was right.
      expect(f.retry()).toEqual(['a=50@50', 'c=100@200', 'b=150@150']);
      expect(f.left()).toBeUndefined();
    });

    test('after a seek back, one that failed is told the time sought', () => {
      // It may have failed because of the time.
      const f = back('c', 200);
      expect(f.retry()).toEqual(['c=100@150', 'b=150@150']);
      expect(f.left()).toBeUndefined();
    });

    test('one whose first draw threw and whose second succeeded is told that time', () => {
      const f = failing();
      const c = f.drawer('c');
      f.p.place(lin(f.drawer('a'), 10, 20), { at: 0 });
      f.p.place(lin(c, 30, 40), { at: 100 });
      f.p.place(lin(f.drawer('b'), 10, 110), { at: 100 });
      f.at(50);
      f.bad.add('a');
      f.at(100);
      f.at(150);
      const draw = c[drawTarget];
      c[drawTarget] = () => {
        c[drawTarget] = draw;
        throw new Error('once');
      };
      f.at(300);
      f.at(250);
      f.bad.clear();
      expect(f.retry()).toEqual(['a=20@100', 'c=40@300', 'b=110@300']);
    });

    test('one dropped, put back and then closed by its author is not drawn again', () => {
      const f = failing();
      const [a, x] = [f.repainted('a'), f.drawer('x')];
      f.p.place(lin(a, 0, 2), { at: 0 });
      f.p.place(lin(x, 0, 2), { at: 0 });
      f.at(50);
      f.p.restore();
      f.p.truncate();
      f.p.drawPending();
      expect(f.taken()).toEqual(['a=0@50', 'x=0@50']);
      f.bad.add('x');
      // Bound again, and not started when it fails.
      f.p.place(lin(a, 0, 2), { at: 100 });
      expect(f.at(20)).toEqual([]);
      f.bad.add('a');
      f.dirty.add('a');
      f.at(30);
      expect(f.left()).toBe('draw: a');
      f.bad.delete('a');
      expect(f.retry()).toEqual(['a=0@30']);
      expect(f.left()).toBeUndefined();
      expect(f.retry()).toBe(false);
    });

    test('one dropped while another is left failed is drawn again over it', () => {
      const f = failing();
      f.p.place(lin(f.drawer('a'), 10, 20), { at: 0 });
      const mark = f.p.mark();
      f.p.place(lin(f.drawer('x'), 30, 40), { at: 0 });
      f.at(50);
      f.bad.add('a');
      f.p.rewind(mark);
      f.p.drawPending();
      f.taken();
      f.bad.clear();
      expect(f.retry()).toEqual(['a=0@50', 'x=0@50']);
      expect(f.left()).toBeUndefined();
    });

    test('a drop keeps the turns of those still bound', () => {
      const f = failing();
      f.p.place(lin(f.repainted('c'), 30, 40), { at: 0 });
      f.p.place(lin(f.drawer('a'), 10, 20), { at: 0 });
      f.p.place(lin(f.drawer('b'), 10, 110), { at: 0 });
      f.at(100);
      const mark = f.p.mark();
      f.p.place(lin(f.drawer('x'), 30, 40), { at: 100 });
      f.p.rewind(mark);
      expect(f.at(100)).toEqual(['c=40@100', 'a=20@100', 'b=110@100']);
      f.p.place(lin(f.drawer('d'), 10, 20), { at: 100 });
      f.at(110);
      f.bad.add('d');
      f.dirty.add('c');
      f.at(150);
      f.bad.clear();
      expect(f.retry()).toEqual([
        'c=40@100',
        'a=20@100',
        'b=110@100',
        'd=15@150',
      ]);
      expect(f.left()).toBeUndefined();
    });

    test('one repaired, by a draw in its turn or by its drawFailure, is not kept', () => {
      const f = failing();
      const [a, b] = [f.drawer('a'), f.drawer('b')];
      const lost = f.drawer('lost');
      let error: Error | undefined;
      Object.defineProperty(lost, drawFailure, { get: () => error });
      f.p.place(lin(a, 10, 20), { at: 0 });
      f.p.place(lin(lost, 10, 20), { at: 0 });
      f.p.place(lin(b, 10, 20), { at: 150 });
      f.at(50);
      f.bad.add('a').add('lost');
      error = new Error('lost');
      f.at(90);
      // a succeeds in its turn; what was lost is repaired by its author.
      f.bad.delete('a');
      f.at(100);
      expect(f.left()).toBe('draw: lost');
      f.bad.clear();
      error = undefined;
      f.bad.add('b');
      f.at(200);
      expect(f.left()).toBe('draw: b');
      f.bad.clear();
      expect(f.retry()).toEqual(['b=15@200']);
      expect(f.left()).toBeUndefined();
    });
  });

  test('targets placed and dropped again are not kept for a retry', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const { make } = drawers();
    const p = createProgram({ deferDraws: LOAD, onDrawError: () => true });
    p.place(lin(make('a'), 10, 20), { at: 0 });
    const mark = p.mark();
    const place = () => {
      const t = make('new');
      p.place(lin(t, 10, 20), { at: 50 });
      p.write(100);
      p.drawPending();
      return new WeakRef(t);
    };
    const refs = Array.from({ length: 5 }, () => {
      const ref = place();
      p.rewind(mark);
      p.write(20);
      p.drawPending();
      return ref;
    });
    await new Promise((resolve) => setTimeout(resolve));
    gc();
    expect(refs.map((r) => r.deref())).toEqual(refs.map(() => undefined));
    expect(p.targets()).toHaveLength(1);
  });

  test('a failed pass replays each target at its own time, including a reset', () => {
    const { make, taken } = drawers();
    const a = make('a');
    const b = make('b', 0, true);
    const p = createProgram({ deferDraws: LOAD, onDrawError: () => true });
    const draw = a[drawTarget];
    let armed = false;
    a[drawTarget] = function (info) {
      draw.call(this, info);
      if (armed) {
        armed = false;
        throw Error('once');
      }
    };
    p.place(lin(a, 1, 5), { at: 0 });
    p.place(lin(b, 1, 5), { at: 0 });
    p.write(50);
    p.drawPending();
    taken();
    p.write(100);
    p.write(130);
    armed = true;
    p.drawPending();
    expect(taken()).toEqual(['a=5@100', 'b=5@130', 'a=5@100', 'b=5@130']);
    p.reset({ at: 200 });
    p.write(240);
    armed = true;
    p.drawPending();
    expect(taken()).toEqual(['a=0@200', 'b=0@200', 'a=0@200', 'b=0@200']);
  });

  test('onDrawError says the write that last changed the target, and whether it put it back', () => {
    const { make } = drawers();
    const bad = {
      v: 7,
      [drawTarget]() {
        throw new RangeError('radius');
      },
    };
    const seen: [boolean, number][] = [];
    const p = createProgram({
      deferDraws: LOAD,
      onDrawError: (_, target, putBack, at) => {
        if (target === bad) seen.push([putBack, at]);
        return true;
      },
    });
    p.place(lin(bad, 10, 20), { at: 100 });
    p.place(lin(make('a'), 10, 20), { at: 300 });
    p.write(50);
    p.drawPending();
    seen.length = 0;
    const drawn = () => {
      p.drawPending();
      // The second draw of a pass that failed adds nothing.
      return seen.splice(0);
    };
    // Changed at 200, not since.
    p.write(200);
    p.write(400);
    expect(drawn()).toEqual([[false, 200]]);
    // Back to a value of its animation, and to before it.
    p.write(150);
    expect(drawn()).toEqual([[false, 150]]);
    p.write(50);
    expect(drawn()).toEqual([[true, 50]]);
    p.write(200);
    expect(drawn()).toEqual([[false, 200]]);
    p.restore();
    expect(drawn()).toEqual([[true, 200]]);
  });
});

describe('targets drawn after every write come last, in the order bound (item 389)', () => {
  const both = () => {
    const { make, taken } = drawers();
    const [first, plain, last] = [
      make('first', 0, true),
      make('plain'),
      make('last', 0, true),
    ];
    return { first, plain, last, taken };
  };

  test('a program', () => {
    const { first, plain, last, taken } = both();
    const p = createProgram();
    p.place(lin(last, 1, 2), { at: 0 });
    p.place(lin(first, 1, 2), { at: 0 });
    p.place(lin(plain, 1, 2), { at: 50 });
    taken();
    p.write(60);
    expect(taken()).toEqual(['plain=1.1@60', 'last=1.6@60', 'first=1.6@60']);
    p.write(120);
    expect(taken()).toEqual(['plain=1.7@120', 'last=2@120', 'first=2@120']);
    p.write(200);
    expect(taken()).toEqual(['plain=2@200', 'last=2@200', 'first=2@200']);
  });

  test('a player', () => {
    const { first, plain, last, taken } = both();
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    void player.play(lin(first, 1, 2));
    void player.play(lin(plain, 1, 2));
    void player.play(lin(last, 1, 2));
    taken();
    clock.advance(50);
    clock.tick();
    expect(taken().slice(-3)).toEqual([
      'plain=1.5@50',
      'first=1.5@50',
      'last=1.5@50',
    ]);
    player.dispose();
  });

  test('a program back before one is bound: drawn first when the write changed it, not at all when it didn’t', () => {
    const { first, plain, taken } = both();
    const p = createProgram();
    p.place(lin(plain, 1, 2), { at: 0 });
    p.place(lin(first, 1, 2), { at: 100 });
    p.write(150);
    taken();
    p.write(50);
    expect(taken()).toEqual(['first=0@50', 'plain=1.5@50']);
    p.write(60);
    expect(taken()).toEqual(['plain=1.6@60']);
  });
});
