// `deferDraws` (§5.7, items 385 and 389 of taktful#148): a program whose
// writes draw nothing until `drawPending()`; and the order of the targets
// drawn after every write, in every program and player.
import { describe, expect, test } from 'vitest';
import {
  createPlayer,
  createProgram,
  drawEachWrite,
  drawTarget,
  fromTo,
  type DrawInfo,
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
