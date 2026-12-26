import { describe, expect, test } from 'vitest';
import {
  at,
  delay,
  createProgram,
  from,
  fromTo,
  hold,
  loop,
  par,
  repeat,
  reverse,
  seq,
  set,
  speed,
  timeline,
  to,
  formatValue,
  type Animation,
} from '../src/index.ts';
import { morph } from '../src/path.ts';
import { close, flat, orders, value } from './support/helpers.ts';
import { Reference } from './support/reference.ts';
import type { Sample } from '../src/program.ts';
import type { Channel } from '../src/channels.ts';
import { BASELINE, type Sampled } from '../src/model.ts';

function sampleOf(m: Map<Channel, Sampled>): Sample {
  const out: Sample = new Map();
  for (const [c, v] of m) {
    let t = out.get(c.target);
    if (!t) out.set(c.target, (t = new Map()));
    t.set(c.name, v === BASELINE ? 'baseline' : v);
  }
  return out;
}

// §6.5: fixed programs with expected values. Targets are plain objects, so
// these run without a page; the values are what `sample()` gives.

const lin = { ease: 'linear' } as const;

describe('golden frames (§6.5)', () => {
  test('a takeout captures the take mid-way, for every seek order', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin }), {
      at: 0,
    });
    p.place(to(box, { x: 0, duration: 200, ...lin }), { at: 400 });
    for (const order of orders([400, 500, 0, 300, 650, 450])) {
      const fresh = createProgram();
      fresh.place(fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin }), {
        at: 0,
      });
      fresh.place(to(box, { x: 0, duration: 200, ...lin }), { at: 400 });
      for (const T of order) {
        const expected = { 0: 0, 300: 30, 400: 40, 450: 30, 500: 20, 650: 0 }[
          T
        ];
        close(value(fresh, T, box, 'x'), expected!);
      }
    }
    close(value(p, 400, box, 'x'), 40);
    close(value(p, 500, box, 'x'), 20);
  });

  test('after finish(take, 400) the takeout starts from 100', () => {
    const box = { x: 0 };
    const p = createProgram();
    const take = p.place(
      fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.finish(take, { at: 400 });
    p.place(to(box, { x: 0, duration: 200, ...lin }), { at: 400 });
    close(value(p, 500, box, 'x'), 50);
    close(value(p, 399, box, 'x'), 39.9);
    close(value(p, 400, box, 'x'), 100);
  });

  test('after cancel(take, 400) with no takeout, x stays 40', () => {
    const box = { x: 0 };
    const p = createProgram();
    const take = p.place(
      fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.cancel(take, { at: 400 });
    for (const T of [400, 401, 1000, 5000]) close(value(p, T, box, 'x'), 40);
  });

  test('a finished placement resolves a later capture at the finish', () => {
    const box = { x: 0 };
    const p = createProgram();
    const first = p.place(to(box, { x: 100, duration: 1000, ...lin }), {
      at: 0,
    });
    const second = p.place(seq(hold(800), to(box, { x: '+=50', ...lin })), {
      at: 0,
    });
    p.finish(second, { at: 400 });
    for (const T of [400, 500, 900, 2000]) close(value(p, T, box, 'x'), 90);
    p.cancel(first, { at: 600 });
    for (const T of [400, 600, 900, 2000]) close(value(p, T, box, 'x'), 90);
  });

  test("compose: 'add' runs from 100 to 120 over a channel at 100", () => {
    const box = { x: 100 };
    const p = createProgram();
    p.place(to(box, { x: 20, compose: 'add', duration: 100, ...lin }), {
      at: 0,
    });
    close(value(p, 0, box, 'x'), 100);
    close(value(p, 50, box, 'x'), 110);
    close(value(p, 100, box, 'x'), 120);
  });

  test('reverse of a par shows 200 at 25', () => {
    const box = { x: 0 };
    const inner = par(
      fromTo(box, { x: 0 }, { x: 100, duration: 200, ...lin }),
      at(100, fromTo(box, { x: 100 }, { x: 200, duration: 50, ...lin }))
    );
    const p = createProgram();
    p.place(reverse(inner), { at: 0 });
    close(value(p, 25, box, 'x'), 200);
  });

  test("a fill: 'none' tween over a loop shows its end at 100 and reveals the loop after", () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(loop(fromTo(box, { x: 0 }, { x: 10, duration: 100, ...lin })), {
      at: 0,
    });
    p.place(to(box, { x: 50, duration: 100, fill: 'none', ...lin }), { at: 0 });
    close(value(p, 50, box, 'x'), 25);
    close(value(p, 100, box, 'x'), 50);
    close(value(p, 101, box, 'x'), 0.1);
    close(value(p, 150, box, 'x'), 5);
  });

  test('a repeated sequence chains in its virtual run', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(
      repeat(
        seq(
          to(box, { x: 100, duration: 100, ...lin }),
          to(box, { x: 200, duration: 100, ...lin })
        ),
        {
          iterations: 2,
        }
      ),
      { at: 0 }
    );
    close(value(p, 150, box, 'x'), 150);
    close(value(p, 350, box, 'x'), 150);
    close(value(p, 250, box, 'x'), 50);
    close(value(p, 400, box, 'x'), 200);
  });

  test('a start cut does not restart the curve', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(
      at(-50, fromTo(box, { x: 0 }, { x: 100, duration: 100, ease: 'inQuad' })),
      { at: 0 }
    );
    close(value(p, 25, box, 'x'), 56.25);
  });

  test('finish on loop, par(loop) and speed(loop) equals the matching cancel', () => {
    const make = () => {
      const box = { x: 0 };
      const a = fromTo(box, { x: 0 }, { x: 100, duration: 300, ...lin });
      return { box, a };
    };
    for (const c of [0, 120, 450, 1000]) {
      const cases: [
        (a: ReturnType<typeof make>['a']) => ReturnType<typeof loop>,
        (a: ReturnType<typeof make>['a']) => ReturnType<typeof loop>,
      ][] = [
        [(a) => loop(a), (a) => loop(a)],
        [(a) => par(loop(a)), (a) => loop(a)],
        [(a) => speed(loop(a), 2), (a) => loop(speed(a, 2))],
      ];
      for (const [fin, can] of cases) {
        const m1 = make();
        const p1 = createProgram();
        p1.finish(p1.place(fin(m1.a), { at: 0 }), { at: c });
        const m2 = make();
        const p2 = createProgram();
        p2.cancel(p2.place(can(m2.a), { at: 0 }), { at: c });
        for (const T of [c, c + 1, c + 777]) {
          expect(value(p1, T, m1.box, 'x')).toBeCloseTo(
            value(p2, T, m2.box, 'x') as number,
            9
          );
        }
      }
    }
  });

  test('a released placement does not change a capture taken before the release', () => {
    const box = { x: 0 };
    const p = createProgram();
    const first = p.place(
      fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(to(box, { x: 200, duration: 1000, ...lin }), { at: 100 });
    p.release(first, { at: 200 });
    close(value(p, 200, box, 'x'), 29);
  });

  test('a finish appended at the capture moment changes the capture', () => {
    const box = { x: 0 };
    const p = createProgram();
    const first = p.place(
      fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(to(box, { x: 200, duration: 1000, ...lin }), { at: 100 });
    p.write(100);
    close(value(p, 200, box, 'x'), 29);
    p.finish(first, { at: 100 });
    close(value(p, 200, box, 'x'), 110);
  });

  test('a capture after the finish resolves in the virtual run from the finish', () => {
    const box = { x: 0 };
    const p = createProgram();
    const pl = p.place(
      par(
        to(box, { x: 100, duration: 1000, ...lin }),
        at(400, to(box, { x: '+=50', duration: 1000, ...lin }))
      ),
      { at: 0 }
    );
    p.finish(pl, { at: 400 });
    for (const T of [400, 401, 2000]) close(value(p, T, box, 'x'), 90);
  });

  test('a tween placed with the release of a loop at the same time starts from the baseline', () => {
    const dot = { scale: 1 };
    const p = createProgram();
    const pulse = p.place(
      loop(to(dot, { scale: 1.2, duration: 600, ...lin }), { yoyo: true }),
      { at: 0 }
    );
    const c = 390;
    close(value(p, c, dot, 'scale'), 1.13);
    p.place(to(dot, { scale: 2, duration: 500, ...lin }), { at: c });
    p.release(pulse, { at: c });
    close(value(p, c, dot, 'scale'), 1);
    close(value(p, c + 250, dot, 'scale'), 1.5);
  });

  test('a pulse released and placed again pulses between 1 and 1.2', () => {
    const dot = { scale: 1 };
    const pulse = () =>
      loop(to(dot, { scale: 1.2, duration: 600, ...lin }), { yoyo: true });
    const p = createProgram();
    const first = p.place(pulse(), { at: 0 });
    p.release(first, { at: 900 });
    p.place(pulse(), { at: 900 });
    close(value(p, 900, dot, 'scale'), 1);
    close(value(p, 1500, dot, 'scale'), 1.2);
    close(value(p, 2100, dot, 'scale'), 1);
    close(value(p, 1200, dot, 'scale'), 1.1);
  });

  test('chained to tweens in a timeline', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(
      timeline({ defaults: { duration: 100, ease: 'linear' } })
        .to(box, { x: 100 })
        .to(box, { x: 200 }),
      { at: 0 }
    );
    close(value(p, 50, box, 'x'), 50);
    close(value(p, 150, box, 'x'), 150);
  });

  test('a delayed tween captures at its own start', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin }), {
      at: 0,
    });
    p.place(to(box, { x: 0, duration: 100, delay: 500, ...lin }), { at: 0 });
    close(value(p, 400, box, 'x'), 40);
    close(value(p, 500, box, 'x'), 50);
    close(value(p, 550, box, 'x'), 25);
  });

  test('a staggered fromTo shows its from before it starts', () => {
    const a = { x: 5 };
    const b = { x: 5 };
    const p = createProgram();
    p.place(
      fromTo([a, b], { x: 0 }, { x: 100, duration: 100, stagger: 100, ...lin }),
      { at: 0 }
    );
    close(value(p, 50, b, 'x'), 0);
    close(value(p, 50, a, 'x'), 50);
    close(value(p, 150, b, 'x'), 50);
  });

  test('fractional and yoyo repeats with gaps', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(
      repeat(fromTo(box, { x: 0 }, { x: 100, duration: 100, ...lin }), {
        iterations: 2.5,
        yoyo: true,
        gap: 50,
      }),
      { at: 0 }
    );
    // Copy 0 on [0, 100], gap, copy 1 reversed on [150, 250], gap, copy 2 on [300, 350].
    close(value(p, 50, box, 'x'), 50);
    close(value(p, 120, box, 'x'), 100);
    close(value(p, 175, box, 'x'), 75);
    close(value(p, 280, box, 'x'), 0);
    close(value(p, 325, box, 'x'), 25);
    close(value(p, 350, box, 'x'), 50);
    close(value(p, 400, box, 'x'), 50);
    expect(
      createProgram().place(
        repeat(fromTo(box, { x: 0 }, { x: 1, duration: 100 }), {
          iterations: 2.5,
          gap: 50,
        }),
        { at: 0 }
      ).duration
    ).toBe(350);
  });

  test('a yoyo with a whole, even count ends on the start values', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(
      repeat(fromTo(box, { x: 0 }, { x: 100, duration: 100, ...lin }), {
        iterations: 2,
        yoyo: true,
      }),
      { at: 0 }
    );
    close(value(p, 200, box, 'x'), 0);
    close(value(p, 1000, box, 'x'), 0);
  });

  describe("a gap after a reversed yoyo copy holds the copy's end, the start values, where the fill holds after an end (issue 1, item 104)", () => {
    // Copy 0 on [500, 1500], gap, copy 1 reversed on [2500, 3500], gap,
    // copy 2 from 4500.
    const looped = (child: Animation) =>
      delay(loop(child, { yoyo: true, gap: 1000 }), 500);
    const tween = (o: object, fill: string) =>
      to(o, {
        x: { from: 0.3, to: 1, fill },
        duration: 1000,
        ease: 'linear',
      } as never);
    const rows: [
      string,
      (o: object) => Animation,
      [number, number | 'baseline'][],
    ][] = [
      [
        "the issue's case: a set at 0 and a forward fill",
        (o) =>
          looped(
            timeline()
              .set(o, { x: 0 }, 0)
              .to(
                o,
                {
                  x: { from: 0, to: 1, fill: 'forwards' },
                  duration: 1000,
                  ease: 'linear',
                } as never,
                0
              )
          ),
        [
          [250, 'baseline'],
          [1000, 0.5],
          [2000, 1],
          [3400, 0.1],
          [3600, 0],
          [4000, 0],
          [4400, 0],
          [5000, 0.5],
        ],
      ],
      [
        'a forward fill',
        (o) => looped(tween(o, 'forwards')),
        [
          [250, 'baseline'],
          [2000, 1],
          [3000, 0.65],
          [4000, 0.3],
          [5000, 0.65],
        ],
      ],
      [
        'fills both ways: the start before the delay too, as the fill says',
        (o) => looped(tween(o, 'both')),
        [
          [250, 0.3],
          [2000, 1],
          [4000, 0.3],
        ],
      ],
      [
        'a backward fill, which holds nothing after an end, either way',
        (o) => looped(tween(o, 'backwards')),
        [
          [250, 0.3],
          [2000, 'baseline'],
          [3000, 0.65],
          [4000, 'baseline'],
        ],
      ],
      [
        'a whole, even yoyo repeat with a forward fill ends on the start values',
        (o) =>
          repeat(tween(o, 'forwards'), { iterations: 2, yoyo: true, gap: 100 }),
        [
          [1050, 1],
          [2200, 0.3],
          [5000, 0.3],
        ],
      ],
    ];
    for (const [name, make, expected] of rows) {
      test(name, () => {
        const o = { x: 7 };
        const q = createProgram();
        q.place(make(o), { at: 0 });
        const ref = new Reference(q.core);
        for (const [T, want] of expected) {
          if (want === 'baseline') {
            expect(value(q, T, o, 'x'), `at ${T}`).toBe('baseline');
          } else close(value(q, T, o, 'x'), want);
          expect(flat(q.sample(T))).toEqual(flat(sampleOf(ref.sample(T))));
        }
      });
    }
  });

  test('an add track inside a repeat: copies never add up', () => {
    const box = { x: 10 };
    const p = createProgram();
    p.place(
      repeat(to(box, { x: 5, compose: 'add', duration: 100, ...lin }), {
        iterations: 3,
      }),
      { at: 0 }
    );
    close(value(p, 50, box, 'x'), 12.5);
    close(value(p, 150, box, 'x'), 12.5);
    close(value(p, 250, box, 'x'), 12.5);
    close(value(p, 300, box, 'x'), 15);
  });

  describe("array keyframes on compose: 'add' add one segment's delta at a time (§4.5)", () => {
    // Segments 0-100, 100-200, 200-300: 5 → 10 → -20 → 15 over 400.
    const chain = (o: object, more: Record<string, unknown> = {}) =>
      to(o, {
        x: [5, 10, -20, 15],
        compose: 'add',
        duration: 300,
        ...lin,
        ...more,
      });
    const rows: [
      string,
      (o: object) => Animation,
      [number, number | 'baseline'][],
    ][] = [
      [
        'after a hold',
        (o) => seq(hold(100), chain(o)),
        [
          [0, 405],
          [100, 405],
          [150, 407.5],
          [200, 410],
          [250, 395],
          [300, 380],
          [350, 397.5],
          [400, 415],
          [1000, 415],
        ],
      ],
      [
        "fill: 'none'",
        (o) => seq(hold(100), chain(o, { fill: 'none' })),
        [
          [50, 'baseline'],
          [100, 405],
          [200, 410],
          [300, 380],
          [400, 415],
          [401, 'baseline'],
        ],
      ],
      [
        'reversed',
        (o) => reverse(chain(o)),
        [
          [0, 415],
          [100, 380],
          [150, 395],
          [200, 410],
          [300, 405],
          [1000, 405],
        ],
      ],
      [
        'cut by iterations: 1.5, frozen in the middle segment',
        (o) => repeat(chain(o), { iterations: 1.5 }),
        [
          [300, 405],
          [400, 410],
          [450, 395],
          [1000, 395],
        ],
      ],
      [
        'duration 0',
        (o) => seq(hold(100), chain(o, { duration: 0 })),
        [
          [50, 405],
          [100, 415],
          [1000, 415],
        ],
      ],
    ];
    for (const [name, make, frames] of rows) {
      test(name, () => {
        const box = { x: 400 };
        const p = createProgram();
        p.place(make(box), { at: 0 });
        const ref = new Reference(p.core);
        for (const [T, want] of frames) {
          if (want === 'baseline') expect(value(p, T, box, 'x')).toBe(want);
          else close(value(p, T, box, 'x'), want);
          expect(flat(p.sample(T))).toEqual(flat(sampleOf(ref.sample(T))));
        }
      });
    }
  });

  test('loop boundaries hours in are exact', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(loop(fromTo(box, { x: 0 }, { x: 600, duration: 600, ...lin })), {
      at: 0,
    });
    const hours = 3 * 3600 * 1000;
    close(value(p, hours, box, 'x'), 0);
    close(value(p, hours - 1, box, 'x'), 599);
    close(value(p, hours + 1, box, 'x'), 1);
    close(value(p, hours + 0.5, box, 'x'), 0.5);
  });

  test('a reset followed by a retake', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(fromTo(box, { x: 0 }, { x: 100, duration: 100, ...lin }), {
      at: 0,
    });
    p.reset({ at: 400 });
    p.place(to(box, { x: 50, duration: 100, ...lin }), { at: 400 });
    close(value(p, 300, box, 'x'), 100);
    close(value(p, 400, box, 'x'), 0);
    close(value(p, 450, box, 'x'), 25);
    expect(box.x).toBe(0);
  });

  test('set shows its value from its start on, and captures nothing', () => {
    const box = { x: 3 };
    const p = createProgram();
    p.place(seq(hold(100), set(box, { x: 7 })), { at: 0 });
    expect(value(p, 50, box, 'x')).toBe('baseline');
    close(value(p, 100, box, 'x'), 7);
  });

  test('seek order never changes a sample', () => {
    const box = { x: 0 };
    const build = () => {
      const p = createProgram();
      const a = p.place(
        fromTo(box, { x: 0 }, { x: 100, duration: 1000, ...lin }),
        { at: 0 }
      );
      p.place(
        loop(to(box, { x: '+=10', duration: 100, ...lin }), { yoyo: true }),
        { at: 300 }
      );
      p.cancel(a, { at: 500 });
      return p;
    };
    const times = [0, 100, 299, 300, 301, 450, 500, 777, 5000];
    const ref = build();
    const want = times.map((T) => flat(ref.sample(T)));
    for (const order of orders(times, 7)) {
      const p = build();
      for (const T of order)
        expect(flat(p.sample(T))).toEqual(want[times.indexOf(T)]);
    }
  });

  test('finish before a loop has started leaves it out, measured from its own start', () => {
    for (const make of [
      (b: object) =>
        loop(
          delay(fromTo(b, { x: 0 }, { x: 100, duration: 100, ...lin }), 100)
        ),
      (b: object) =>
        loop(
          fromTo(b, { x: 0 }, { x: 100, duration: 100, delay: 100, ...lin })
        ),
    ]) {
      const b = { x: 7 };
      const p = createProgram();
      const pl = p.place(make(b), { at: 0 });
      p.finish(pl, { at: 50 });
      expect(value(p, 50, b, 'x')).toBe('baseline');
      expect(value(p, 500, b, 'x')).toBe('baseline');
      // A cancel at the same time keeps the backward fill.
      const q = createProgram();
      q.cancel(q.place(make(b), { at: 0 }), { at: 50 });
      close(value(q, 500, b, 'x'), 0);
    }
  });

  test('finish before a start cut takes the finite parts past their ends', () => {
    const b = { x: 7 };
    const p = createProgram();
    const pl = p.place(
      seq(
        hold(1000),
        at(
          -50,
          par(
            fromTo(
              b,
              { x: 0 },
              { x: 100, duration: 200, fill: 'forwards', ...lin }
            ),
            loop(fromTo(b, { x: 0 }, { x: 10, duration: 100, ...lin }))
          )
        )
      ),
      { at: 0 }
    );
    p.finish(pl, { at: 500 });
    close(value(p, 500, b, 'x'), 100);
    close(value(p, 5000, b, 'x'), 100);
  });

  test('a zero-length from() in a virtual run shows its authored start before it', () => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(
      repeat(
        par(
          at(100, from(o, { x: 5, duration: 0 })),
          at(50, to(o, { x: 10, duration: 10, ...lin }))
        ),
        { iterations: 2 }
      ),
      { at: 0 }
    );
    const ref = new Reference(p.core);
    for (const [T, x] of [
      [10, 5],
      [50, 5],
      [55, 7.5],
    ] as const) {
      close(value(p, T, o, 'x'), x);
      expect(flat(p.sample(T))).toEqual(flat(sampleOf(ref.sample(T))));
    }
  });

  describe('a clip inside a reverse or a reversed yoyo copy filters on its own direction (round 3, finding 7)', () => {
    const fw = (o: object) =>
      fromTo(o, { x: 0 }, { x: 100, duration: 100, ...lin, fill: 'forwards' });
    const rows: [
      string,
      (o: object) => Animation,
      number,
      number | 'baseline',
    ][] = [];
    rows.push(
      [
        'reverse(at(-50, fw)) at 60',
        (o) => reverse(at(-50, fw(o))),
        60,
        'baseline',
      ],
      [
        'seq(hold(100), reverse(repeat(fw, 1.5))) at 90',
        (o) => seq(hold(100), reverse(repeat(fw(o), { iterations: 1.5 }))),
        90,
        50,
      ],
      [
        // In the gap after the reversed copy: it holds what the copy ended
        // on, the clip's start at x = 50, as fw fills forwards (issue 1,
        // item 104).
        'repeat(at(-50, fw), 3, yoyo, gap 20) at 130',
        (o) => repeat(at(-50, fw(o)), { iterations: 3, yoyo: true, gap: 20 }),
        130,
        50,
      ],
      [
        'seq(hold(100), reverse(seq(hold(50), at(-50, seq(set, hold(100)))))) at 170',
        (o) =>
          seq(
            hold(100),
            reverse(seq(hold(50), at(-50, seq(set(o, { x: 5 }), hold(100)))))
          ),
        170,
        'baseline',
      ]
    );
    for (const [name, make, T, want] of rows) {
      test(name, () => {
        const o = { x: 7 };
        const q = createProgram();
        q.place(make(o), { at: 0 });
        if (want === 'baseline') expect(value(q, T, o, 'x')).toBe('baseline');
        else close(value(q, T, o, 'x'), want);
        const ref = new Reference(q.core);
        expect(flat(q.sample(T))).toEqual(flat(sampleOf(ref.sample(T))));
      });
    }
  });
});

describe('value maps (§4.3, §6.5)', () => {
  // A mapped take (x = parameter², parameter 0 → 10), a takeout that
  // captures it, a failing map over another track, a reversed and a
  // fractional repeat of the same tween; every seek order.
  const sq = (v: number) => v * v;
  const holey = (v: number) => (v > 5.5 && v < 6.5 ? NaN : v * 2);
  const build = () => {
    const a = { x: 0 };
    const b = { x: 0 };
    const c = { x: 0 };
    const p = createProgram();
    p.place(
      to(a, { x: { from: 0, to: 10, map: sq }, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(to(b, { x: { from: 0, to: 50 }, duration: 1000, ...lin }), {
      at: 0,
    });
    p.place(
      to(b, { x: { from: 0, to: 10, map: holey }, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(to(a, { x: 0, duration: 200, ...lin }), { at: 500 });
    p.place(
      par(
        reverse(
          to(c, { x: { from: 0, to: 10, map: sq }, duration: 1000, ...lin })
        ),
        repeat(
          to(
            { x: 0 },
            { x: { from: 0, to: 10, map: sq }, duration: 1000, ...lin }
          ),
          { iterations: 1.5 }
        )
      ),
      { at: 2000 }
    );
    return { p, a, b, c };
  };
  const want: [number, 'a' | 'b' | 'c', number | 'baseline'][] = [
    [250, 'a', 6.25],
    [500, 'a', 25],
    [600, 'a', 12.5],
    [700, 'a', 0],
    [500, 'b', 10],
    [600, 'b', 30],
    [1000, 'b', 20],
    [2000, 'c', 100],
    [2250, 'c', 56.25],
    [3000, 'c', 0],
  ];

  test('golden values, on the library and the reference, for every seek order', () => {
    const times = [...new Set(want.map(([T]) => T))];
    for (const order of orders(times, 3)) {
      const { p, a, b, c } = build();
      const objs = { a, b, c };
      for (const T of order) {
        for (const [wt, o, v] of want) {
          if (wt !== T) continue;
          if (v === 'baseline') expect(value(p, T, objs[o], 'x')).toBe(v);
          else close(value(p, T, objs[o], 'x'), v);
        }
        const ref = new Reference(p.core);
        expect(flat(p.sample(T))).toEqual(flat(sampleOf(ref.sample(T))));
      }
    }
  });

  test('a fractional repeat of a mapped tween ends at 25 and holds it', () => {
    const o = { x: 0 };
    const p = createProgram();
    p.place(
      repeat(
        to(o, { x: { from: 0, to: 10, map: sq }, duration: 1000, ...lin }),
        { iterations: 1.5 }
      ),
      { at: 0 }
    );
    close(value(p, 1500, o, 'x'), 25);
    close(value(p, 4000, o, 'x'), 25);
  });
});

describe('morph (§5.12, §6.5)', () => {
  // A ring morphing to a square, a takeout that captures it half way and
  // morphs on to a triangle, an overshooting morph that leaves its
  // partner-less subpath out, a reversed one and a fractional repeat; every
  // seek order. The expected strings are the design prototype's
  // with tempo's outBack.
  const RING =
    'M0 0 L200 0 L200 200 L0 200 Z M50 50 L50 150 L150 150 L150 50 Z';
  const SQUARE = 'M300 0 L400 0 L400 100 L300 100 Z';
  const TRI = 'M50 0 L100 100 L0 100 Z';
  const TWO = 'M0 0 L10 0 L10 10 Z M50 50 L60 50 L60 60 Z';
  const ONE = 'M0 0 L20 0 L20 20 Z';
  const CIRC = 'M60 100 A40 40 0 1 1 140 100 A40 40 0 1 1 60 100 Z';
  const build = () => {
    const a = { d: RING };
    const b = { d: TWO };
    const c = { d: CIRC };
    const dd = { d: CIRC };
    const p = createProgram();
    p.place(
      fromTo(
        a,
        { d: RING },
        { d: { to: SQUARE, morph: morph() }, duration: 1000, ...lin }
      ),
      { at: 0 }
    );
    p.place(
      fromTo(
        b,
        { d: TWO },
        { d: { to: ONE, morph: morph() }, duration: 1000, ease: 'outBack' }
      ),
      { at: 0 }
    );
    p.place(to(a, { d: { to: TRI, morph: morph() }, duration: 200, ...lin }), {
      at: 500,
    });
    p.place(
      par(
        reverse(
          fromTo(
            c,
            { d: CIRC },
            {
              d: { to: TRI, morph: morph({ fillRule: 'none' }) },
              duration: 1000,
              ...lin,
            }
          )
        ),
        repeat(
          fromTo(
            dd,
            { d: CIRC },
            {
              d: { to: TRI, morph: morph({ fillRule: 'none' }) },
              duration: 1000,
              ...lin,
            }
          ),
          { iterations: 1.5 }
        )
      ),
      { at: 2000 }
    );
    return { p, a, b, c, d: dd };
  };
  const want: [number, 'a' | 'b' | 'c' | 'd', string][] = [
    [
      250,
      'a',
      'M75 0C133.3333 0 191.6667 0 250 0C250 58.3333 250 116.6667 250 175C191.6667 175 133.3333 175 75 175C75 116.6667 75 58.3333 75 0ZM125 50C125 75 125 100 125 125C150 125 175 125 200 125C200 100 200 75 200 50C175 50 150 50 125 50Z',
    ],
    [
      500,
      'a',
      'M150 0C200 0 250 0 300 0C300 50 300 100 300 150C250 150 200 150 150 150C150 100 150 50 150 0ZM200 50C200 66.6667 200 83.3333 200 100C216.6667 100 233.3333 100 250 100C250 83.3333 250 66.6667 250 50C233.3333 50 216.6667 50 200 50Z',
    ],
    [
      600,
      'a',
      'M91.6667 16.6667C106.9444 11.1111 122.2222 5.5556 137.5 0C152.7778 5.5556 168.0556 11.1111 183.3333 16.6667C188.8889 52.7778 194.4444 88.8889 200 125C158.3333 125 116.6667 125 75 125C80.5556 88.8889 86.1111 52.7778 91.6667 16.6667ZM125 50C125 58.3333 125 66.6667 125 75C133.3333 75 141.6667 75 150 75C150 66.6667 150 58.3333 150 50C141.6667 50 133.3333 50 125 50Z',
    ],
    [
      650,
      'a',
      'M62.5 25C72.9167 16.6667 83.3333 8.3333 93.75 0C104.1667 8.3333 114.5833 16.6667 125 25C133.3333 54.1667 141.6667 83.3333 150 112.5C112.5 112.5 75 112.5 37.5 112.5C45.8333 83.3333 54.1667 54.1667 62.5 25ZM87.5 50C87.5 54.1667 87.5 58.3333 87.5 62.5C91.6667 62.5 95.8333 62.5 100 62.5C100 58.3333 100 54.1667 100 50C95.8333 50 91.6667 50 87.5 50Z',
    ],
    [
      800,
      'b',
      'M0 0C6.8215 0 13.643 0 20.4645 0C20.4645 6.8215 20.4645 13.643 20.4645 20.4645C13.643 13.643 6.8215 6.8215 0 0Z',
    ],
    [
      200,
      'b',
      'M0 0C5.686 0 11.372 0 17.058 0C17.058 5.686 17.058 11.372 17.058 17.058C11.372 11.372 5.686 5.686 0 0ZM53.529 53.529C54.5097 53.529 55.4903 53.529 56.471 53.529C56.471 54.5097 56.471 55.4903 56.471 56.471C55.4903 55.4903 54.5097 54.5097 53.529 53.529Z',
    ],
    [
      2250,
      'c',
      'M25.3647 79.2705C34.4098 55.6575 47.9321 33.0902 62.5 15C77.0679 33.0902 90.5902 55.6575 99.6353 79.2705C103.0902 88.2755 105.9007 97.13 108.2543 105.6467C93.9525 108.2755 78.4277 110 62.5 110C46.5723 110 31.0475 108.2755 16.7457 105.6467C19.0993 97.13 21.9098 88.2755 25.3647 79.2705Z',
    ],
    [
      2500,
      'd',
      'M36.9098 86.1803C42.9399 63.0745 57.9242 42.0601 75 30C92.0758 42.0601 107.0601 63.0745 113.0902 86.1803C115.3934 94.9773 116.408 103.4732 116.5086 111.2934C104.5717 116.5509 90.1887 120 75 120C59.8113 120 45.4283 116.5509 33.4914 111.2934C33.592 103.4732 34.6066 94.9773 36.9098 86.1803Z',
    ],
    [0, 'a', RING],
    [700, 'a', TRI],
    [1000, 'b', ONE],
    [3000, 'c', CIRC],
  ];

  test('golden frames, on the library and the reference, for every seek order', () => {
    const times = [...new Set(want.map(([T]) => T))];
    for (const order of orders(times, 5)) {
      const { p, ...objs } = build();
      for (const T of order) {
        const s = p.sample(T);
        for (const [wt, o, v] of want) {
          if (wt !== T) continue;
          const got = s.get(objs[o])!.get('d')!;
          expect(got === 'baseline' ? got : formatValue(got)).toBe(v);
        }
        const ref = new Reference(p.core);
        expect(flat(s)).toEqual(flat(sampleOf(ref.sample(T))));
      }
    }
  });
});
