// `retryDraws()` with writes not drawn yet (§5.7, item 410 of taktful#148):
// what the retry adds is drawn first, in the order of the last turns, and
// then what the writes changed, in the order last changed. A target in both
// is drawn once, for the write.
import { describe, expect, test } from 'vitest';
import {
  createProgram,
  drawFailure,
  drawTarget,
  fromTo,
  type DrawInfo,
} from '../src/index.ts';

const LOAD = Number.MIN_SAFE_INTEGER;

/**
 * A program and drawers that share one canvas. With `healthy`, no draw fails
 * and nothing is retried: the same writes, to compare the canvas with.
 */
const graphic = (healthy = false) => {
  const log: string[] = [];
  const bad = new Set<string>();
  const once = new Set<string>();
  const dirty = new Set<string>();
  let canvas = '';
  const p = createProgram({ deferDraws: LOAD, onDrawError: () => true });
  const targets = new Map<string, { v: number }>();
  /** Made at its first use. It reports a `drawFailure` while `dirty`. */
  const target = (name: string) => {
    let t = targets.get(name);
    if (!t) {
      t = {
        v: 0,
        get [drawFailure]() {
          return dirty.has(name) ? new Error('repaint') : undefined;
        },
        [drawTarget](this: { v: number }, { time }: DrawInfo) {
          dirty.delete(name);
          if (once.delete(name) || bad.has(name)) {
            canvas = `half of ${name}`;
            throw new Error(name);
          }
          canvas = `${name}=${this.v}@${time}`;
          log.push(canvas);
        },
      } as { v: number };
      targets.set(name, t);
    }
    return t;
  };
  return {
    p,
    /** `name` goes from `v0` to `v1` between `t0` and `t1`. */
    move: (name: string, [t0, t1]: number[], [v0, v1]: number[]) =>
      p.place(
        fromTo(
          target(name),
          { v: v0! },
          { v: v1!, duration: t1! - t0!, ease: 'linear' }
        ),
        { at: t0! }
      ),
    fail: (name: string) => void (healthy || bad.add(name)),
    failOnce: (name: string) => void (healthy || once.add(name)),
    repaint: (name: string) => void (healthy || dirty.add(name)),
    repair: () => bad.clear(),
    /** Writes and draws each time. */
    at: (...times: number[]) => {
      for (const T of times) {
        p.write(T);
        p.drawPending();
      }
    },
    /** Draws what is pending; what was drawn. */
    draw: () => {
      log.length = 0;
      p.drawPending();
      return log.splice(0);
    },
    canvas: () => canvas,
    left: () => p.leftFailed()?.message,
  };
};
type Graphic = ReturnType<typeof graphic>;

/** a ends at 100 and fails there; b moves on, and fails at 150. */
const bothFailed = (g: Graphic) => {
  g.move('a', [0, 100], [10, 20]);
  g.move('b', [100, 200], [10, 20]);
  g.at(50);
  g.fail('a');
  g.at(100);
  g.fail('b');
  g.at(150);
};

/** Where the retry is queued among the writes not drawn yet. */
const queued: [string, (p: Graphic['p'], writes: number[]) => void][] = [
  [
    'before the writes',
    (p, writes) => {
      p.retryDraws();
      for (const T of writes) p.write(T);
    },
  ],
  [
    'after the writes',
    (p, writes) => {
      for (const T of writes) p.write(T);
      p.retryDraws();
    },
  ],
  [
    'twice before the writes',
    (p, writes) => {
      p.retryDraws();
      p.retryDraws();
      for (const T of writes) p.write(T);
    },
  ],
  [
    'twice after the writes',
    (p, writes) => {
      for (const T of writes) p.write(T);
      p.retryDraws();
      p.retryDraws();
    },
  ],
  [
    'before and after every write',
    (p, writes) => {
      p.retryDraws();
      for (const T of writes) {
        p.write(T);
        p.retryDraws();
      }
    },
  ],
  [
    'after the first write',
    (p, [first, ...rest]) => {
      p.write(first!);
      p.retryDraws();
      for (const T of rest) p.write(T);
    },
  ],
];

interface Case {
  /** Up to the last draw before the repair. */
  before: (g: Graphic) => void;
  /** Then written, and not drawn. */
  writes: number[];
  drawn: string[];
}
const cases: Record<string, Case> = {
  'the failed target, then the one that moved on': {
    before: bothFailed,
    writes: [180],
    drawn: ['a=20@100', 'b=18@180'],
  },
  'three with turns to repeat, and another changed since': {
    before(g) {
      g.move('d', [0, 40], [1, 2]);
      g.move('a', [0, 100], [10, 20]);
      g.move('b', [100, 200], [10, 20]);
      g.move('c', [100, 250], [30, 40]);
      g.move('d', [300, 400], [50, 60]);
      g.at(50);
      g.fail('a');
      g.at(100, 200, 250);
    },
    writes: [320],
    drawn: ['a=20@100', 'b=20@200', 'c=40@250', 'd=52@320'],
  },
  'one that painted over the failed one is changed again': {
    before(g) {
      g.move('a', [0, 100], [10, 20]);
      g.move('b', [100, 300], [10, 30]);
      g.move('c', [100, 200], [30, 40]);
      g.at(50);
      g.fail('a');
      g.at(100, 200);
    },
    writes: [220],
    drawn: ['a=20@100', 'c=40@200', 'b=22@220'],
  },
  'the failed one is changed again': {
    before(g) {
      g.move('a', [0, 100], [10, 20]);
      g.move('b', [100, 200], [10, 20]);
      g.move('a', [300, 400], [50, 60]);
      g.at(50);
      g.fail('a');
      g.at(100, 200);
    },
    writes: [320],
    drawn: ['b=20@200', 'a=52@320'],
  },
  'several writes: each target at its last change': {
    before(g) {
      g.move('a', [0, 100], [10, 20]);
      g.move('b', [100, 200], [10, 20]);
      g.move('y', [300, 400], [0, 100]);
      g.move('x', [300, 340], [0, 40]);
      g.at(50);
      g.fail('a');
      g.at(100, 200);
    },
    // y was changed first and last, x in between.
    writes: [320, 340, 360],
    drawn: ['a=20@100', 'b=20@200', 'x=40@340', 'y=60@360'],
  },
  'a write back: one that was right keeps the time it was told': {
    before(g) {
      g.move('a', [0, 50], [0, 50]);
      g.move('b', [0, 500], [0, 500]);
      g.move('c', [100, 140], [0, 100]);
      g.at(25);
      g.fail('a');
      g.at(50, 200, 150);
    },
    writes: [145],
    drawn: ['a=50@50', 'c=100@200', 'b=145@145'],
  },
  'one that never had a turn is drawn first, for the last write': {
    before(g) {
      g.move('a', [0, 100], [10, 20]);
      g.move('b', [100, 200], [10, 20]);
      g.move('c', [500, 600], [30, 40]);
      g.at(50);
      g.fail('a');
      g.repaint('c');
      g.at(100);
    },
    writes: [150],
    drawn: ['c=0@150', 'a=20@100', 'b=15@150'],
  },
};

describe('a retry is drawn before the changes not drawn yet (item 410)', () => {
  describe.each(Object.entries(cases))('%s', (_, c) => {
    const control = graphic(true);
    c.before(control);
    for (const T of c.writes) control.p.write(T);
    control.draw();

    test.each(queued)('queued %s', (_, queue) => {
      const g = graphic();
      c.before(g);
      expect(g.left()).toBe('draw: a');
      g.repair();
      queue(g.p, c.writes);
      expect(g.draw()).toEqual(c.drawn);
      expect(g.canvas()).toBe(control.canvas());
      expect(g.left()).toBeUndefined();
      expect(g.p.retryDraws()).toBe(false);
      expect(g.draw()).toEqual([]);
    });
  });

  test.each(queued)(
    'queued %s: a change ahead of the frame that a write takes back stays undrawn',
    (_, queue) => {
      const g = graphic();
      g.move('a', [0, 100], [10, 20]);
      g.move('b', [100, 200], [10, 20]);
      g.move('c', [300, 400], [30, 40]);
      g.at(50);
      g.fail('a');
      g.at(100);
      g.repair();
      g.p.seekTo(150);
      queue(g.p, [350, 150]);
      expect(g.draw()).toEqual(['a=20@100', 'b=15@150']);
      expect(g.left()).toBeUndefined();
    }
  );

  describe.each(queued)('queued %s', (_, queue) => {
    test('one that still fails stays failed, and the next retry keeps the order', () => {
      const g = graphic();
      bothFailed(g);
      g.repair();
      g.fail('a');
      queue(g.p, [180]);
      // The pass is drawn once more, as a throws.
      expect(g.draw()).toEqual(['b=18@180', 'b=18@180']);
      expect(g.left()).toBe('draw: a');
      g.repair();
      queue(g.p, [190]);
      expect(g.draw()).toEqual(['a=20@100', 'b=19@190']);
      expect(g.canvas()).toBe('b=19@190');
      expect(g.left()).toBeUndefined();
    });

    test.each([
      ['a', ['b=18@180', 'a=20@100', 'b=18@180']],
      ['b', ['a=20@100', 'a=20@100', 'b=18@180']],
    ])(
      '%s paints a part and throws once: the pass is drawn again in the same order',
      (name, drawn) => {
        const g = graphic();
        bothFailed(g);
        g.repair();
        g.failOnce(name);
        queue(g.p, [180]);
        expect(g.draw()).toEqual(drawn);
        expect(g.canvas()).toBe('b=18@180');
        expect(g.left()).toBeUndefined();
        expect(g.p.retryDraws()).toBe(false);
      }
    );
  });
});
