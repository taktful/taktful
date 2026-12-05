import { describe, expect, test, vi } from 'vitest';
import {
  at,
  createProgram,
  delay,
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
  warp,
  type Animation,
  type Program,
} from '../src/index.ts';
import { Reference } from './support/reference.ts';
import { close, value } from './support/helpers.ts';
import { formatValue, numberOf, type Value } from '../src/values.ts';
import { BASELINE } from '../src/model.ts';
import { exportFrames, live } from './support/live.ts';

// Captures at fractional positions, the virtual run and the finish virtual
// run (§5.4.3), with hand-computed values, checked on the library and on the
// reference evaluator.

const lin = { ease: 'linear' } as const;

/** x at T on the library and on the reference; they must agree. */
function both(p: Program, T: number, target: object, ch = 'x'): number {
  const lib = value(p, T, target, ch);
  const ref = new Reference(p.core).sample(T);
  const chan = [...ref.keys()].find(
    (c) => c.target === target && c.name === ch
  )!;
  const rv = ref.get(chan)!;
  expect(typeof lib).toBe('number');
  expect(typeof rv).not.toBe('symbol');
  close(numberOf(rv as never), lib as number, 9);
  return lib as number;
}

/** Places `build(o)` at `atT` over `o.x = x`. */
function place(build: (o: { x: number }) => Animation, atT = 0, x = 0) {
  const o = { x };
  const p = createProgram();
  const pl = p.place(build(o), { at: atT });
  return { o, p, pl };
}

describe('captures at fractional positions (round 1, finding 1)', () => {
  test('chained object keyframes at fractional positions', () => {
    const { o, p } = place((o) =>
      to(o, {
        keyframes: [{ x: 10 }, { x: 20 }, { x: 30 }],
        duration: 500,
        delay: 100,
        ...lin,
      })
    );
    // Segments of 500/3 from 100: 0→10, 10→20, 20→30.
    close(both(p, 350, o), 15);
    close(both(p, 100 + 500 / 6, o), 5);
    close(both(p, 100 + (500 * 5) / 6, o), 25);
    close(both(p, 600, o), 30);
  });

  test('warp: the second tween starts from the first one’s end', () => {
    const { o, p } = place((o) =>
      warp(
        seq(
          to(o, { x: 100, duration: 250, ...lin }),
          to(o, { x: 200, duration: 60, ...lin })
        ),
        100,
        'linear'
      )
    );
    // Outer 81 is inner 251.1: 1.1 ms into the second tween.
    close(both(p, 81, o), 100 + (100 * 1.1) / 60, 6);
  });

  test('speed under a fractional at', () => {
    const { o, p } = place((o) =>
      at(
        17.3,
        speed(
          seq(
            to(o, { x: 100, duration: 250, ...lin }),
            to(o, { x: 200, duration: 100, ...lin })
          ),
          0.5
        )
      )
    );
    // (520 - 17.3) · 0.5 = 251.35: 1.35 ms into the second tween.
    close(both(p, 520, o), 101.35, 6);
  });

  test('nested fractional at: 0.1 + 0.7 - 0.7 is below 0.1', () => {
    const { o, p } = place((o) =>
      at(
        0.7,
        seq(
          to(o, { x: 100, duration: 0.1, ...lin }),
          to(o, { x: 200, duration: 1, ...lin })
        )
      )
    );
    close(both(p, 1.3, o), 150, 6);
  });

  test('a fractional timeline position chains', () => {
    const { o, p } = place((o) =>
      timeline()
        .to(o, { x: 100, duration: 0.1, ...lin }, 0.7)
        .to(o, { x: 200, duration: 1, ...lin })
    );
    close(both(p, 1.3, o), 150, 6);
  });

  test('a fractional placement time chains', () => {
    const { o, p } = place(
      (o) =>
        seq(
          to(o, { x: 100, duration: 0.1, ...lin }),
          to(o, { x: 200, duration: 1, ...lin })
        ),
      0.7
    );
    close(both(p, 1.3, o), 150, 6);
  });

  test('a repeated sequence at fractional positions chains in its virtual run', () => {
    const { o, p } = place((o) =>
      at(
        0.7,
        repeat(
          seq(
            to(o, { x: 100, duration: 0.1, ...lin }),
            to(o, { x: 200, duration: 1, ...lin })
          ),
          { iterations: 2 }
        )
      )
    );
    close(both(p, 1.3, o), 150, 6);
    close(both(p, 2.4, o), 150, 6);
  });
});

describe('the virtual run reads authored contributions (round 1, finding 2)', () => {
  const build = (o: { x: number }) =>
    par(
      to(o, { x: 100, duration: 100, ...lin }),
      at(200, fromTo(o, { x: 50 }, { x: 60, duration: 100, ...lin }))
    );

  test('placed directly, the to captures the backward-filled 50', () => {
    const { o, p } = place(build);
    close(both(p, 50, o), 75);
  });

  test('the first copy of repeat(a) equals a, and every copy reuses it', () => {
    const { o, p } = place((o) => repeat(build(o), { iterations: 2 }));
    close(both(p, 50, o), 75);
    close(both(p, 350, o), 75);
    close(both(p, 250, o), 55);
  });
});

describe('the finish virtual run freezes loops (round 1, finding 3)', () => {
  test('a loop started at the finish is frozen there for a later capture', () => {
    const { o, p, pl } = place((o) =>
      par(
        loop(fromTo(o, { x: 0 }, { x: 100, duration: 100, ...lin })),
        at(500, to(o, { x: '+=10', duration: 100, ...lin }))
      )
    );
    p.finish(pl, { at: 250 });
    close(both(p, 249, o), 49);
    close(both(p, 250, o), 60);
    close(both(p, 1000, o), 60);
  });

  test('a loop not started at the finish stays out of the virtual run', () => {
    const { o, p, pl } = place(
      (o) =>
        par(
          at(400, loop(fromTo(o, { x: 0 }, { x: 100, duration: 100, ...lin }))),
          at(500, to(o, { x: '+=10', duration: 100, ...lin }))
        ),
      0,
      7
    );
    p.finish(pl, { at: 250 });
    close(both(p, 250, o), 17);
  });
});

describe('warnings (round 1, finding 18)', () => {
  test('a capture that stops matching warns when it resolves, not only mid-track', () => {
    const o = { x: 'auto' as string | number };
    const p = createProgram();
    const warnings: string[] = [];
    p.core.onWarning = (m) => warnings.push(m);
    const first = p.place(
      fromTo(o, { x: 0 }, { x: 50, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(seq(hold(2000), to(o, { x: 100, duration: 100, ...lin })), {
      at: 0,
    });
    expect(warnings).toEqual([]);
    // Released, the first lets go, so the capture at 2000 reads 'auto'.
    p.release(first, { at: 1500 });
    expect(p.sample(2000).get(o)!.get('x')).toMatchObject({ v: 'auto' });
    // Sampling records it; the next write delivers it (R6).
    expect(warnings).toEqual([]);
    p.write(2000);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/no longer matches/);
  });
});

describe('an ease that returns a value that is not a finite number while sampling (§5.3.5)', () => {
  // Finite where the build probes it (0, 0.25, 0.5, 0.75, 1), NaN around 0.6.
  const holey = (q: number) => (q > 0.55 && q < 0.65 ? NaN : q);

  test('the track is left out there, never written as NaN, with one warning', () => {
    const o = { x: 7 };
    const warnings: string[] = [];
    const p = createProgram({ onWarning: (m) => warnings.push(m) });
    p.place(fromTo(o, { x: 0 }, { x: 100, duration: 1000, ease: holey }), {
      at: 0,
    });
    expect(value(p, 600, o, 'x')).toBe('baseline');
    // The reference shows the baseline too.
    expect([...new Reference(p.core).sample(600).values()]).toEqual([BASELINE]);
    p.write(600);
    expect(o.x).toBe(7);
    p.write(610);
    expect(o.x).toBe(7);
    p.write(500);
    expect(o.x).toBe(50);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(
      /^object x: the ease returned a value that is not a finite number, so the track is left out where it does/
    );
  });

  test('what ranks below shows instead, a replace or an add', () => {
    const { o, p } = place(
      (o) => fromTo(o, { x: 0 }, { x: 50, duration: 1000, ...lin }),
      0,
      400
    );
    p.place(fromTo(o, { x: 0 }, { x: 100, duration: 1000, ease: holey }), {
      at: 0,
    });
    close(both(p, 600, o), 30);
    close(both(p, 500, o), 50);
    p.place(to(o, { x: 10, duration: 1000, compose: 'add', ease: holey }), {
      at: 0,
    });
    close(both(p, 600, o), 30);
    close(both(p, 500, o), 55);
  });
});

describe('createProgram warnings', () => {
  const broken = (p: ReturnType<typeof createProgram>) => {
    const o = { x: 'auto' as string | number };
    const first = p.place(
      fromTo(o, { x: 0 }, { x: 50, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(seq(hold(2000), to(o, { x: 100, duration: 100, ...lin })), {
      at: 0,
    });
    p.release(first, { at: 1500 });
    p.write(2000);
  };

  test('go to onWarning', () => {
    const warnings: string[] = [];
    broken(createProgram({ onWarning: (m) => warnings.push(m) }));
    expect(warnings).toHaveLength(1);
  });

  test('go to console.warn without it', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      broken(createProgram());
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('a relative value whose captured base breaks (§5.3.3)', () => {
  test('the track shows the captured value throughout, its fill included, with a warning', () => {
    const o = { x: '10px' as string | number };
    const p = createProgram();
    const warnings: string[] = [];
    p.core.onWarning = (m) => warnings.push(m);
    const lower = p.place(
      fromTo(o, { x: 0 }, { x: 50, duration: 1000, ...lin }),
      { at: 0 }
    );
    p.place(
      at(200, fromTo(o, { x: '+=10' }, { x: 100, duration: 100, ...lin })),
      { at: 0 }
    );
    p.release(lower, { at: 100 });
    for (const T of [200, 225, 250, 300, 400, 5000]) {
      p.write(T);
      expect([T, o.x]).toEqual([T, '10px']);
    }
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/captured value/);
  });
});

describe('child starts for precedence (§5.4.2, round 1, finding 15)', () => {
  test('at with a negative offset starts at max(0, offset + start)', () => {
    const { o, p } = place((o) =>
      par(
        to(o, { x: 100, duration: 1000, ...lin }),
        at(-50, fromTo(o, { x: 0 }, { x: 10, duration: 100, ...lin }))
      )
    );
    // Both start at 0, so declaration order puts the cut tween on top.
    close(both(p, 20, o), 7);
  });

  test('a function delay starts at the smallest per-target shift', () => {
    const { o, p } = place((o) =>
      par(
        to(o, { x: 100, duration: 1000, delay: () => 300, ...lin }),
        at(200, fromTo(o, { x: 50 }, { x: 60, duration: 1000, ...lin }))
      )
    );
    // The to starts at 300, above the fromTo at 200; it captures 51 at 300.
    close(both(p, 400, o), 51 + 49 * 0.1);
  });

  test('warp starts at the earliest outer time that reaches its child’s start', () => {
    const { o, p } = place((o) =>
      par(
        warp(
          at(500, fromTo(o, { x: 0 }, { x: 100, duration: 500, ...lin })),
          2000,
          'linear'
        ),
        at(200, fromTo(o, { x: 50 }, { x: 60, duration: 1000, ...lin }))
      )
    );
    // The warp starts at 1000, above the fromTo; at 1200 its inner time is 600.
    close(both(p, 1200, o), 20);
  });
});

test('§5.4.2: from its start on, a sibling ranks above a whole nested timeline', () => {
  const { o, p } = place((o) =>
    timeline()
      .add(
        timeline()
          .fromTo(o, { x: 0 }, { x: 100, duration: 1000, ...lin }, 0)
          .fromTo(o, { x: 500 }, { x: 600, duration: 100, ...lin }, 500)
      )
      .fromTo(o, { x: 1000 }, { x: 1100, duration: 1000, ...lin }, 300)
  );
  // Before 300 the nested timeline is on top, its own first track above the
  // waiting one; from 300 the sibling is on top, also over the track at 500.
  close(both(p, 200, o), 20);
  close(both(p, 400, o), 1010);
  close(both(p, 550, o), 1025);
  close(both(p, 2000, o), 1100);
});

test('a capture cycle falls back to the baseline and reports a warning (finding 18)', () => {
  const o = { x: 3 };
  const p = createProgram();
  const warnings: string[] = [];
  p.core.onWarning = (m) => warnings.push(m);
  const pl = p.place(seq(hold(100), to(o, { x: 100, duration: 100 })), {
    at: 0,
  });
  const P = pl as unknown as Parameters<typeof p.core.evaluator.capture>[0];
  const part = P.captureParts[0]!;
  P.captures.clear();
  // Force a cycle: the read below the track needs the track's own capture.
  const ev = p.core.evaluator;
  const real = ev.compositeKind.bind(ev);
  ev.compositeKind = (chan, T, before) => {
    ev.capture(P, part);
    return real(chan, T, before);
  };
  try {
    expect(ev.capture(P, part)).toMatchObject({ n: 3 });
  } finally {
    ev.compositeKind = real;
  }
  // Evaluation records it; the next write delivers it (R6).
  expect(warnings).toEqual([]);
  p.write(0);
  expect(warnings).toEqual([
    'object x: a capture needs its own value; the baseline is used',
  ]);
});

describe('an add track over a lower track it cannot add to (§5.4.2)', () => {
  const run = (lower: (o: { x: unknown }) => Animation, delta: unknown) => {
    const o: { x: unknown } = { x: 0 };
    const warnings: string[] = [];
    const p = createProgram({ onWarning: (m) => warnings.push(m) });
    // The lower track starts at 100 and fills backwards over the add.
    p.place(delay(lower(o), 100), { at: 0 });
    p.place(
      to(o, { x: delta as number, compose: 'add', duration: 100, ...lin }),
      { at: 0 }
    );
    // The reference evaluator agrees at every time written.
    const write = p.write.bind(p);
    p.write = (T: number) => {
      const shown = (m: Map<{ name: string }, unknown>) =>
        [...m].map(([c, v]) => [
          c.name,
          typeof v === 'object' ? formatValue(v as Value) : v,
        ]);
      expect(shown(new Reference(p.core).sample(T))).toEqual(
        shown(p.core.sampleChannels(T))
      );
      return write(T);
    };
    return { o, p, warnings };
  };

  test('is left out with one warning', () => {
    const { o, p, warnings } = run((o) => set(o, { x: 'red' }), 10);
    p.write(150);
    expect(o.x).toBe('red');
    p.write(180);
    expect(o.x).toBe('red');
    expect(warnings).toEqual([
      'object x: the add value cannot be added to the value below it, so it is left out',
    ]);
  });

  test('a unitless zero of a length track takes only a length delta', () => {
    const lower = (o: { x: unknown }) =>
      fromTo(o, { x: 0 }, { x: '10px', duration: 100, ...lin });
    const num = run(lower, 5);
    const xs = [50, 150, 200].map((T) => (num.p.write(T), num.o.x));
    expect(xs).toEqual([0, '5px', '10px']);
    expect(num.warnings.length).toBe(1);
    const len = run(lower, '10px');
    const ls = [50, 150, 200].map((T) => (len.p.write(T), len.o.x));
    expect(ls).toEqual(['5px', '15px', '20px']);
    expect(len.warnings).toEqual([]);
  });

  test('a unitless zero of a number track takes only a number delta', () => {
    const lower = (o: { x: unknown }) =>
      fromTo(o, { x: 0 }, { x: 10, duration: 100, ...lin });
    const len = run(lower, '10px');
    const ls = [50, 150, 200].map((T) => (len.p.write(T), len.o.x));
    expect(ls).toEqual([0, 5, 10]);
    expect(len.warnings.length).toBe(1);
    const num = run(lower, 10);
    const ns = [50, 150, 200].map((T) => (num.p.write(T), num.o.x));
    expect(ns).toEqual([5, 15, 20]);
    expect(num.warnings).toEqual([]);
  });

  test('sample() reports nothing; the next write reports it once', () => {
    const { o, p, warnings } = run((o) => set(o, { x: '10deg' }), '5px');
    const a = p.sample(150).get(o)?.get('x');
    const b = p.sample(150).get(o)?.get('x');
    expect(a).toEqual(b);
    expect(warnings).toEqual([]);
    p.write(150);
    p.write(160);
    expect(warnings).toEqual([
      'object x: the add value cannot be added to the value below it, so it is left out',
    ]);
  });
});

describe('warnings are delivered from writes, never from sample() (R6, round 8)', () => {
  const ADD =
    'object x: the add value cannot be added to the value below it, so it is left out';

  test('a throwing onWarning does not run during sample(); the next write delivers it once', () => {
    const o: { x: unknown } = { x: 0 };
    const calls: string[] = [];
    const p = createProgram({
      onWarning: (m) => {
        calls.push(m);
        throw new Error('warning handler ran');
      },
    });
    p.place(fromTo(o, { x: 0 }, { x: '10px', duration: 100, ...lin }), {
      at: 0,
    });
    p.place(set(o, { x: 5, compose: 'add' }), { at: 0 });
    const first = formatValue(p.sample(50).get(o)!.get('x') as Value);
    const second = formatValue(p.sample(50).get(o)!.get('x') as Value);
    expect([first, second, calls]).toEqual(['5px', '5px', []]);
    const reported: unknown[] = [];
    vi.stubGlobal('reportError', (e: unknown) => reported.push(e));
    try {
      p.write(50);
      expect(o.x).toBe('5px');
      p.write(60);
      expect([o.x, calls]).toEqual(['6px', [ADD]]);
      expect(reported.map((e) => (e as Error).message)).toEqual([
        'warning handler ran',
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('a throwing onWarning never breaks a write, a restore or a place: the error is reported as a player reports a listener error (round 9)', () => {
    const o: { x: unknown } = { x: 0 };
    const events: string[] = [];
    const reported: unknown[] = [];
    vi.stubGlobal('reportError', (e: unknown) => {
      reported.push(e);
      events.push(`reported ${(e as Error).message}`);
    });
    try {
      const p = createProgram({
        draw: (t) => events.push(`draw ${t} ${String(o.x)}`),
        onWarning: (m) => {
          events.push(`warning ${m}`);
          throw new Error(`handler: ${m.slice(0, 8)}`);
        },
      });
      p.place(fromTo(o, { x: 0 }, { x: '10px', duration: 100, ...lin }), {
        at: 0,
      });
      p.place(set(o, { x: 5, compose: 'add' }), { at: 0 });
      events.length = 0;
      p.write(50);
      // The write is drawn and recorded before the warning goes out.
      expect(events).toEqual([
        'draw 50 5px',
        `warning ${ADD}`,
        'reported handler: object x',
      ]);
      events.length = 0;
      p.restore();
      // restore() draws the time last written: 50, not the one before.
      expect([o.x, events]).toEqual([0, ['draw 50 0']]);

      // A place whose bind finds a warning returns its handle.
      const q: { x: unknown } = { x: 0 };
      p.place(fromTo(q, { x: 0 }, { x: '10px', duration: 100, ...lin }), {
        at: 100,
      });
      events.length = 0;
      const placed = p.place(
        par(
          set(q, { x: 5, compose: 'add' }),
          to(q, { x: '20px', duration: 100, ...lin })
        ),
        { at: 100 }
      );
      expect(events).toEqual([
        'draw 100 10px',
        'warning object x: the add value cannot be added to the value below it, so it is left out',
        'reported handler: object x',
      ]);
      p.finish(placed, { at: 150 });
      p.write(150);
      expect(q.x).toBe('20px');
      expect(reported.length).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('a refused placement keeps the warnings of earlier placements its check found (round 9)', () => {
    const run = (refuse: boolean) => {
      const o: { x: unknown } = { x: 'auto' };
      const q: { y: unknown } = { y: 0 };
      const warnings: string[] = [];
      const p = createProgram({ onWarning: (m) => warnings.push(m) });
      const first = p.place(
        fromTo(o, { x: 0 }, { x: 50, duration: 1000, ...lin }),
        { at: 0 }
      );
      p.place(seq(hold(2000), to(o, { x: 100, duration: 800, ...lin })), {
        at: 0,
      });
      // Above it at 2500, so the write at 2500 needs no capture at 2000.
      p.place(
        seq(
          hold(2400),
          fromTo(o, { x: 7 }, { x: 8, duration: 150, ...lin, fill: 'none' })
        ),
        { at: 0 }
      );
      // Released before 2000: the capture there falls through to 'auto'.
      p.release(first, { at: 1500 });
      let error = '';
      try {
        p.place(
          par(
            seq(hold(100), to(o, { x: 200, duration: 100, ...lin })),
            refuse ? to(q, { y: 'red', duration: 100 }) : hold(1)
          ),
          { at: 2500 }
        );
      } catch (e) {
        error = (e as Error).message;
      }
      const atPlace = [...warnings];
      p.write(3000);
      return { error, atPlace, after: warnings };
    };
    const DISCRETE =
      'object x: the captured value no longer matches the authored end, so the track is discrete';
    expect(run(false)).toEqual({
      error: '',
      atPlace: [DISCRETE],
      after: [DISCRETE],
    });
    expect(run(true)).toEqual({
      error:
        'object y: the captured value "0" does not match "red"; set switch to make it discrete',
      atPlace: [],
      after: [DISCRETE],
    });
  });

  test('an add left out of a capture at bind is reported once the placement is appended', () => {
    const o: { x: unknown } = { x: 0 };
    const warnings: string[] = [];
    const p = createProgram({ onWarning: (m) => warnings.push(m) });
    p.place(fromTo(o, { x: 0 }, { x: '10px', duration: 100, ...lin }), {
      at: 0,
    });
    p.place(
      par(
        set(o, { x: 5, compose: 'add' }),
        to(o, { x: '20px', duration: 100, ...lin })
      ),
      { at: 0 }
    );
    expect(warnings).toEqual([ADD]);
    p.write(50);
    expect([o.x, warnings]).toEqual(['10px', [ADD]]);
  });

  test('a placement the bind check refuses reports nothing', () => {
    const o: { x: unknown } = { x: 0 };
    const warnings: string[] = [];
    const p = createProgram({ onWarning: (m) => warnings.push(m) });
    p.place(fromTo(o, { x: 0 }, { x: '10px', duration: 100, ...lin }), {
      at: 0,
    });
    expect(() =>
      p.place(
        par(
          set(o, { x: 5, compose: 'add' }),
          to(o, { x: 'red', duration: 100, ...lin })
        ),
        { at: 0 }
      )
    ).toThrow('object x: the captured value "0" does not match "red"');
    p.write(50);
    expect([o.x, warnings]).toEqual(['5px', []]);
  });
});

describe('a capture keeps the kind of the composite below it (§5.4.2, §5.4.3)', () => {
  /** A lower placement on `o.x`, then `high` above it, both at 0. */
  const run = (
    lower: (o: { x: unknown }) => Animation,
    high: (o: { x: unknown }) => Animation,
    ts: number[]
  ) => {
    const o: { x: unknown } = { x: 0 };
    const p = createProgram({ onWarning: () => {} });
    p.place(lower(o), { at: 0 });
    p.place(high(o), { at: 0 });
    const ref = new Reference(p.core);
    return ts.map((T) => {
      p.write(T);
      const r = [...ref.sample(T).values()].map((v) =>
        typeof v === 'object' ? formatValue(v as Value) : v
      );
      expect(r).toEqual([
        formatValue(p.core.sampleChannels(T).values().next().value as Value),
      ]);
      return o.x;
    });
  };
  const toLength = (o: { x: unknown }) =>
    fromTo(o, { x: 0 }, { x: '10px', duration: 100, ...lin });
  const toNumber = (o: { x: unknown }) =>
    fromTo(o, { x: 0 }, { x: 10, duration: 100, ...lin });
  const above = (delta: unknown, dest: unknown) => (o: { x: unknown }) =>
    par(
      set(o, { x: delta as number, compose: 'add' }),
      to(o, { x: dest as number, duration: 100, ...lin })
    );

  test('a number add over a zero of a length track is left out of a direct capture', () => {
    expect(run(toLength, above(5, 20), [0, 50, 100])).toEqual([0, 10, 20]);
    expect(run(toLength, above(5, '20px'), [50, 100])).toEqual([
      '10px',
      '20px',
    ]);
  });

  test('a length add over a zero of a number track is left out of a direct capture', () => {
    expect(run(toNumber, above('5px', 20), [0, 50, 100])).toEqual([0, 10, 20]);
  });

  test('inside repeat and reverse, the frozen base keeps its kind', () => {
    const rep = (o: { x: unknown }) =>
      repeat(above(5, 20)(o), { iterations: 2 });
    expect(run(toLength, rep, [0, 50, 100, 150])).toEqual([0, 10, 0, 10]);
    const rev = (o: { x: unknown }) => reverse(above(5, 20)(o));
    expect(run(toLength, rev, [0, 50, 100])).toEqual([20, 10, 0]);
    const revLen = (o: { x: unknown }) => reverse(above('5px', 20)(o));
    expect(run(toNumber, revLen, [0, 50, 100])).toEqual([20, 10, 0]);
  });

  test('a capture equals the composite below it in one placement', () => {
    const one = (o: { x: unknown }) => par(toLength(o), above(5, 20)(o));
    expect(run(() => hold(0), one, [0, 50, 100])).toEqual([0, 10, 20]);
  });
});

// A capture that finds no value below it after bind (issue 1, item 130):
// refused at bind, it shows the end a missing capture shows, and warns.
describe('a capture with no value below it after bind', () => {
  const NONE =
    'there is no value to capture (no track below has a value, and the page had none at bind), so ';

  // A held set gives the attribute a value; a delayed to() is placed over
  // it, then the set is released before the to()'s capture moment.
  function released(anim: (a: HTMLElement) => Animation) {
    const a = document.createElement('div');
    document.body.append(a);
    const warnings: string[] = [];
    const p = createProgram({ onWarning: (m) => warnings.push(m) });
    const h = p.place(set(a, { 'attr:data-n': 5 }), { at: 0 });
    p.place(anim(a), { at: 100 });
    p.release(h, { at: 200 });
    const shown = [300, 600, 650, 700].map((T) => {
      p.write(T);
      return a.getAttribute('data-n');
    });
    a.remove();
    return { shown, warnings };
  }

  test('a to() shows its end and warns', () => {
    expect(
      released((a) =>
        timeline().to(a, { 'attr:data-n': 10, duration: 100, ...lin }, 500)
      )
    ).toEqual({
      shown: [null, '10', '10', '10'],
      warnings: [
        `<div> attr:data-n: ${NONE}the track shows its end; give a from value`,
      ],
    });
  });

  test('a from() shows its start and asks for a to value', () => {
    expect(
      released((a) =>
        timeline().from(a, { 'attr:data-n': 2, duration: 100, ...lin }, 500)
      )
    ).toEqual({
      shown: ['2', '2', '2', '2'],
      warnings: [
        `<div> attr:data-n: ${NONE}the track shows its start; give a to value`,
      ],
    });
  });

  test('a relative to() counts from 0, and says so', () => {
    expect(
      released((a) =>
        timeline().to(a, { 'attr:data-n': '+=4', duration: 100, ...lin }, 500)
      )
    ).toEqual({
      shown: [null, '0', '2', '4'],
      warnings: [
        `<div> attr:data-n: ${NONE}the track takes 0 as the captured value, which its relative value counts from; give a from value`,
      ],
    });
  });

  test('at bind it is still refused, and warns nothing', () => {
    const a = document.createElement('div');
    document.body.append(a);
    const warnings: string[] = [];
    const p = createProgram({ onWarning: (m) => warnings.push(m) });
    expect(() =>
      p.place(to(a, { 'attr:data-n': 10, duration: 100 }), { at: 0 })
    ).toThrow(
      '<div> attr:data-n: there is no value to capture; give a from value or set the property on the element'
    );
    p.write(50);
    expect(warnings).toEqual([]);
    a.remove();
  });

  test('live equals export (§6.4)', () => {
    const a = document.createElement('div');
    document.body.append(a);
    const load = () => a.removeAttribute('data-n');
    const run = live(() => [a]);
    const { clock, player } = run;
    const warnings: string[] = [];
    player.on('warning', (m) => warnings.push(m));
    clock.advance(16);
    clock.tick();
    const held = player.play(set(a, { 'attr:data-n': 5 }));
    clock.advance(40);
    clock.tick();
    player.play(
      timeline().to(a, { 'attr:data-n': 10, duration: 200, ...lin }, 300)
    );
    for (let t = 57; t < 200; t += 13 + (t % 5)) {
      clock.advance(t);
      clock.tick();
    }
    held.release();
    for (let t = 200; t < 700; t += 17 + (t % 7)) {
      clock.advance(t);
      clock.tick();
    }
    expect(warnings).toEqual([
      `<div> attr:data-n: ${NONE}the track shows its end; give a from value`,
    ]);
    const exported = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const order of ['forward', 'shuffled', 'backward'] as const) {
        const { expected, actual } = exportFrames(run, load, () => [a], order);
        expect(actual).toEqual(expected);
      }
      // Export warns too, with the text live gave.
      expect(
        exported.mock.calls.some((args) =>
          args.some((x) => String(x).includes(warnings[0]!))
        )
      ).toBe(true);
    } finally {
      exported.mockRestore();
      a.remove();
    }
  });
});
