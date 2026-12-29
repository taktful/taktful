import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Animation } from '../src/anim.ts';
import {
  absent,
  at,
  back,
  createProgram,
  delay,
  from,
  fromTo,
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
  type Placed,
  type Program,
} from '../src/index.ts';
import { captureCut } from '../src/evaluate.ts';
import { morph } from '../src/morph.ts';
import type { Placement } from '../src/model.ts';
import { formatValue } from '../src/values.ts';
import { cpuMs } from './support/cpu-clock.ts';
import {
  genAnim,
  genTween,
  int,
  morphWorld,
  pick,
  sampleTimes,
  world,
  type R,
} from './support/gen.ts';
import { rng } from './support/helpers.ts';

// Issue 1, item 195: a capture lists only the part of its stack it reads.
// A seq or par in a capture's stack leaves out the children above the one
// on the way down to the track, and those below the first `replace` that
// stays, where listing them has no effect; it used to list every child, so
// N `to()` tweens of one property in one placement took N²/2 steps to bind.
// Every capture gives the value, the decisions and the warnings it gave
// before: the tests run each program with the cut on and off (`captureCut`)
// and compare all of it.

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const lin = { ease: 'linear' } as const;

/**
 * Runs `fn` with the cut on or off. On, it starts at two children, so the
 * small trees of the random programs take it too.
 */
function cut<T>(on: boolean, fn: () => T, min = 2): T {
  const saved = { ...captureCut };
  captureCut.on = on;
  captureCut.min = min;
  try {
    return fn();
  } finally {
    Object.assign(captureCut, saved);
  }
}

const show = (v: unknown) =>
  typeof v === 'symbol' || v === 'baseline'
    ? 'baseline'
    : formatValue(v as never);

/** Every placement's stored captures, with what they decide, in part order. */
function captures(program: Program): string[] {
  const out: string[] = [];
  program.core.entries.forEach((e, i) => {
    if (e.kind !== 'place') return;
    const P = e as Placement;
    for (const part of P.captureParts) {
      const c = P.captures.get(part);
      if (!c) continue;
      const { value, keyword, morph, ...rest } = c;
      out.push(
        `${i}/${part.id} ${show(value)}${keyword ? ` (${show(keyword)})` : ''} ${JSON.stringify(rest)}${morph ? ` morph ${morph.ok}` : ''}`
      );
    }
  });
  return out;
}

/** A sample as text, target by target. */
function sampled(program: Program, T: number, ids: Map<object, string>) {
  const out: string[] = [];
  for (const [target, m] of program.sample(T))
    for (const [ch, v] of m)
      out.push(`${ids.get(target) ?? '?'}.${ch}=${show(v)}`);
  return out.join(' ');
}

/**
 * What a run gives: each step's outcome, the captures stored after each
 * one, the warnings in order, and then each sample and write with the
 * captures they stored.
 */
function record(
  steps: readonly ((program: Program) => void)[],
  times: readonly number[],
  ids: Map<object, string>
): string[] {
  const log: string[] = [];
  const program = createProgram({ onWarning: (m) => log.push(`warn ${m}`) });
  for (const step of steps) {
    try {
      step(program);
      log.push('ok');
    } catch (e) {
      log.push(`throw ${(e as Error).message}`);
    }
    log.push(...captures(program));
  }
  for (const T of times) {
    log.push(`@${T} ${sampled(program, T, ids)}`);
    program.write(T);
    log.push(...captures(program));
  }
  return log;
}

/**
 * The run with the cut on, from `min` children, checked against the run
 * with it off.
 */
function same(
  make: () => {
    steps: ((program: Program) => void)[];
    times: number[];
    ids: Map<object, string>;
  },
  min = 2
): string[] {
  const off = cut(false, () => {
    const m = make();
    return record(m.steps, m.times, m.ids);
  });
  const on = cut(
    true,
    () => {
      const m = make();
      return record(m.steps, m.times, m.ids);
    },
    min
  );
  expect(on).toEqual(off);
  return on;
}

const ids = (w: { A: object; B: object }) =>
  new Map<object, string>([
    [w.A, 'A'],
    [w.B, 'B'],
  ]);

/** A user's eases: one that is finite, and one with no number mid-way. */
const USER_EASES = [
  (p: number) => p * p,
  (p: number) => (p > 0.55 && p < 0.65 ? NaN : p),
];

/** A wide seq, par or timeline of tweens and small trees. */
function genWide(
  r: R,
  w: ReturnType<typeof world>,
  depth: number,
  width: readonly [number, number] = [2, 9]
): Animation {
  const n = int(r, width[0], width[1]);
  const kid = (): Animation => {
    if (depth > 0 && r() < 0.25) return genWide(r, w, depth - 1, width);
    if (r() < 0.2) return genAnim(r, w, 2);
    if (r() < 0.15) {
      const target = pick(r, [w.A, w.B]);
      return to(target, {
        x: int(r, -50, 50),
        duration: pick(r, [50, 100]),
        ease: pick(r, USER_EASES),
      });
    }
    return genTween(r, w);
  };
  const finite = (): Animation => {
    for (;;) {
      const a = kid();
      if (a.duration !== Infinity) return a;
    }
  };
  const kids = Array.from({ length: n }, finite);
  switch (pick(r, ['par', 'seq', 'timeline', 'at', 'repeat'] as const)) {
    case 'par':
      return par(...kids);
    case 'seq':
      return seq(...kids);
    case 'timeline': {
      let tl = timeline({ defaults: { duration: 100, ease: 'linear' } });
      for (const k of kids) tl = tl.add(k, pick(r, ['<', '>', '-=50', 0, 40]));
      return tl;
    }
    case 'at':
      return at(pick(r, [-60, 30]), par(...kids));
    case 'repeat':
      return repeat(seq(...kids), { iterations: 2, yoyo: r() < 0.5 });
  }
}

/** A random program over two targets, as `genProgram` makes them, wider. */
function randomRun(
  seed: number,
  kind: 'plain' | 'maps' | 'morphs',
  width?: readonly [number, number]
) {
  return () => {
    const r = rng(seed);
    const w =
      kind === 'morphs'
        ? morphWorld()
        : kind === 'maps'
          ? { ...world(), maps: true }
          : world();
    const steps: ((program: Program) => void)[] = [];
    const placed: Placed[] = [];
    const times: number[] = [];
    let t = 0;
    const n = int(r, 1, 5);
    for (let i = 0; i < n; i++) {
      t += pick(r, [0, 0, 40, 100, 250]);
      const T = t;
      const what =
        i === 0
          ? 'place'
          : pick(r, [
              'place',
              'place',
              'place',
              'finish',
              'cancel',
              'release',
            ] as const);
      if (what === 'place') {
        // An animation refused where it is built is left out.
        let anim: Animation | null = null;
        try {
          anim = r() < 0.7 ? genWide(r, w, 2, width) : genAnim(r, w, 3);
        } catch (e) {
          if ((e as { code?: string }).code !== 'build') throw e;
        }
        if (anim) {
          const a = anim;
          steps.push((p) => void placed.push(p.place(a, { at: T })));
        }
      } else {
        const k = int(r, 0, 9);
        steps.push((p) => {
          if (placed.length) p[what](placed[k % placed.length]!, { at: T });
        });
      }
      times.push(T);
    }
    for (let i = 0; i < 12; i++) times.push(Math.round(r() * 1500));
    return { steps, times, ids: ids(w) };
  };
}

describe('a capture with the cut gives what it gave without it', () => {
  const N = Number(process.env.LETGO_N ?? 300);

  test('random programs', () => {
    for (let seed = 1; seed <= N; seed++) same(randomRun(seed, 'plain'));
  });

  test('random programs, the cut from 8 children as in the library', () => {
    const min = captureCut.min;
    expect(min).toBe(8);
    for (let seed = 1; seed <= N / 3; seed++)
      same(randomRun(seed + 5000, 'plain', [16, 32]), min);
  });

  test('random programs with value maps', () => {
    for (let seed = 1; seed <= N / 3; seed++) same(randomRun(seed, 'maps'));
  });

  test('random programs with morphs', () => {
    for (let seed = 1; seed <= N / 3; seed++) same(randomRun(seed, 'morphs'));
  });
});

/** A box per test, and a run of steps on it. */
function boxes() {
  const w = world();
  return { w, A: w.A as { x: unknown; y: unknown }, B: w.B, ids: ids(w) };
}

const many = <T>(n: number, f: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => f(i));

describe('the rules of what a capture reads, with many tracks below', () => {
  test('to() tweens starting together chain their captures', () => {
    const log = same(() => {
      const { A, ids } = boxes();
      return {
        steps: [
          (p) =>
            void p.place(
              par(
                ...many(8, (i) =>
                  to(A, { x: (i + 1) * 10, duration: 100, ...lin })
                )
              ),
              { at: 0 }
            ),
        ],
        times: [0, 50, 100, 200],
        ids,
      };
    });
    // Each captures the start of the one below, 0, at 0: the top one shows.
    expect(log).toContain('@50 A.x=40');
    expect(log).toContain('@100 A.x=80');
  });

  test('to() tweens spaced apart capture the end before them', () => {
    const log = same(() => {
      const { A, ids } = boxes();
      return {
        steps: [
          (p) =>
            void p.place(
              seq(
                ...many(8, (i) =>
                  to(A, { x: (i + 1) * 10, duration: 100, ...lin })
                )
              ),
              { at: 0 }
            ),
        ],
        times: [0, 50, 150, 750, 900],
        ids,
      };
    });
    expect(log).toContain('@150 A.x=15');
    expect(log).toContain('@750 A.x=75');
  });

  test('relative and additive values', () => {
    const log = same(() => {
      const { A, ids } = boxes();
      const kids = many(9, (i) =>
        i % 3 === 0
          ? to(A, { x: `+=${i + 1}`, duration: 100, ...lin })
          : i % 3 === 1
            ? to(A, { x: i * 5, compose: 'add', duration: 100, ...lin })
            : fromTo(A, { x: `-=${i}` }, { x: `+=${i}`, duration: 100, ...lin })
      );
      return {
        steps: [
          (p) => void p.place(par(...kids), { at: 0 }),
          (p) =>
            void p.place(seq(...kids.map((k) => delay(k, 10))), { at: 40 }),
        ],
        times: [0, 30, 60, 100, 500, 1500],
        ids,
      };
    });
    expect(log.filter((l) => l.startsWith('throw'))).toEqual([]);
  });

  test('absent below: refused at bind with the same message', () => {
    const log = same(() => {
      const e = document.createElement('div');
      document.body.append(e);
      const ids = new Map<object, string>([[e, 'e']]);
      return {
        steps: [
          (p) =>
            void p.place(
              seq(
                ...many(5, (i) =>
                  to(e, { opacity: i / 5, duration: 50, ...lin })
                ),
                set(e, { opacity: absent }),
                ...many(5, (i) =>
                  to(e, { opacity: i / 5, duration: 50, ...lin })
                )
              ),
              { at: 0 }
            ),
          (p) =>
            void p.place(
              seq(
                set(e, { opacity: absent }),
                ...many(5, (i) =>
                  fromTo(e, { opacity: 0 }, { opacity: i / 5, duration: 50 })
                )
              ),
              { at: 0 }
            ),
        ],
        times: [0, 100, 300],
        ids,
      };
    });
    expect(log.some((l) => /no value to capture/.test(l))).toBe(true);
  });

  test('earlier placements below the first track', () => {
    const log = same(() => {
      const { A, ids } = boxes();
      return {
        steps: [
          (p) =>
            void p.place(
              fromTo(A, { x: 5 }, { x: 25, duration: 100, ...lin }),
              { at: 0 }
            ),
          (p) =>
            void p.place(to(A, { x: 'red', duration: 0 } as never), { at: 0 }),
          (p) =>
            void p.place(
              par(
                ...many(6, (i) =>
                  to(A, { x: `+=${i}`, duration: 80, delay: i * 10, ...lin })
                )
              ),
              { at: 20 }
            ),
        ],
        times: [0, 20, 50, 120, 400],
        ids,
      };
    });
    expect(log.filter((l) => l.startsWith('throw')).length).toBe(1);
  });

  test('cancels and finishes, before and after the captures', () => {
    same(() => {
      const { A, ids } = boxes();
      const placed: Placed[] = [];
      const chain = () =>
        seq(
          ...many(10, (i) => to(A, { x: (i + 1) * 10, duration: 50, ...lin }))
        );
      return {
        steps: [
          (p) => void placed.push(p.place(chain(), { at: 0 })),
          (p) => p.finish(placed[0]!, { at: 120 }),
          (p) => void placed.push(p.place(chain(), { at: 130 })),
          (p) => p.cancel(placed[1]!, { at: 260 }),
          (p) => void placed.push(p.place(par(chain(), chain()), { at: 300 })),
          (p) => p.release(placed[2]!, { at: 500 }),
          (p) => void placed.push(p.place(chain(), { at: 520 })),
        ],
        times: [0, 60, 125, 200, 270, 320, 480, 510, 600, 1200],
        ids,
      };
    });
  });

  test('a finish before the captures resolves them in its virtual run', () => {
    same(() => {
      const { A, ids } = boxes();
      const placed: Placed[] = [];
      return {
        steps: [
          (p) =>
            void placed.push(
              p.place(
                par(
                  loop(to(A, { y: 100, duration: 40, ...lin })),
                  seq(
                    ...many(8, (i) =>
                      to(A, { x: i * 10, duration: 50, ...lin })
                    )
                  )
                ),
                { at: 0 }
              )
            ),
          (p) => p.finish(placed[0]!, { at: 90 }),
        ],
        times: [0, 60, 95, 200, 500],
        ids,
      };
    });
  });

  test('wrappers, start cuts, speeds and warps around many tracks', () => {
    same(() => {
      const { A, ids } = boxes();
      const kids = () =>
        many(6, (i) => to(A, { x: i * 7, duration: 40, ...lin }));
      return {
        steps: [
          (p) => void p.place(at(-70, par(...kids())), { at: 0 }),
          (p) =>
            void p.place(
              repeat(seq(...kids()), { iterations: 2.5, yoyo: true }),
              { at: 50 }
            ),
          (p) => void p.place(reverse(seq(...kids())), { at: 100 }),
          (p) =>
            void p.place(speed(par(...kids(), seq(...kids())), 2), { at: 150 }),
          (p) => void p.place(warp(seq(...kids()), 300, 'inQuad'), { at: 200 }),
        ],
        times: [0, 25, 75, 130, 220, 400, 700, 1500],
        ids,
      };
    });
  });

  test('function values, with a stagger over two targets', () => {
    const log = same(() => {
      const { A, B, ids } = boxes();
      return {
        steps: [
          (p) =>
            void p.place(
              par(
                ...many(6, (k) =>
                  to([A, B], {
                    x: (_: unknown, i: number) =>
                      k % 2 ? `+=${(i + 1) * k}` : (i + 1) * (k + 1),
                    duration: 100,
                    stagger: 20,
                    ...lin,
                  })
                )
              ),
              { at: 0 }
            ),
        ],
        times: [0, 10, 50, 120, 300],
        ids,
      };
    });
    expect(log.filter((l) => l.startsWith('throw'))).toEqual([]);
    expect(log).toContain('@300 A.x=5 B.x=20');
  });

  test('var() in the values captured', () => {
    same(() => {
      const host = document.createElement('div');
      host.innerHTML = '<div style="--x: 40px; translate: var(--x)"></div>';
      const e = host.firstElementChild as HTMLElement;
      document.body.append(e);
      vi.spyOn(window, 'getComputedStyle').mockImplementation(
        (t: Element) =>
          ({
            getPropertyValue: (p: string) =>
              t === e && (p === 'translate' || p === '--x') ? '40px' : '',
          }) as CSSStyleDeclaration
      );
      return {
        steps: [
          (p) =>
            void p.place(
              par(
                ...many(5, (i) =>
                  to(e, {
                    x: i % 2 ? 'var(--x)' : `+=${i}`,
                    duration: 100,
                    ...lin,
                  })
                )
              ),
              { at: 0 }
            ),
        ],
        times: [0, 50, 100],
        ids: new Map<object, string>([[e, 'e']]),
      };
    });
  });

  test('a morph left out past ±1e150 lets the composition read below it', () => {
    const log = same(() => {
      const SQ = 'M0 0 L10 0 L10 10 L0 10 Z';
      const BIG = 'M0 0 L20 0 L20 20 L0 20 Z';
      const A = { d: SQ };
      // Past ±1e150 where the bind's capture at 60 reads it, past its probes.
      const far = (p: number) => (p > 0.55 && p < 0.65 ? 1e200 : p);
      return {
        steps: [
          (p) =>
            void p.place(
              par(
                fromTo(A, { d: SQ }, { d: BIG, duration: 100, ...lin }),
                to(A, {
                  d: { to: SQ, morph: morph() },
                  duration: 100,
                  ease: far,
                }),
                to(A, {
                  d: { to: BIG, morph: morph() },
                  duration: 100,
                  delay: 60,
                  ...lin,
                })
              ),
              { at: 0 }
            ),
        ],
        times: [0, 60, 100, 200],
        ids: new Map<object, string>([[A, 'A']]),
      };
    });
    // The top track starts from the fromTo's value at 60, not the baseline.
    expect(log).toContain('@60 A.d=M0 0L16 0L16 16L0 16Z');
  });

  test('warnings come once per part, in the same order', () => {
    const log = same(() => {
      const { A, ids } = boxes();
      // No number where the bind's captures at 60 read it, past its probes.
      const odd = (p: number) => (p > 0.55 && p < 0.65 ? NaN : p);
      return {
        steps: [
          (p) => void p.place(set(A, { x: 'left' } as never), { at: 0 }),
          (p) =>
            void p.place(
              par(
                to(A, { x: 50, duration: 100, ease: odd }),
                ...many(6, (i) =>
                  to(A, { x: i, duration: 100, delay: i * 30, ...lin })
                ),
                to(A, { x: 80, duration: 100, ease: odd }),
                to(A, {
                  x: {
                    from: 0,
                    to: 10,
                    map: (v: number) => (v > 3 && v < 4 ? NaN : v),
                  },
                  duration: 100,
                  delay: 25,
                  ...lin,
                } as never),
                ...many(4, (i) =>
                  to(A, { x: i, duration: 100, delay: 200, ...lin })
                )
              ),
              { at: 0 }
            ),
        ],
        times: [0, 10, 50, 60, 110, 230, 400],
        ids,
      };
    });
    // The bind's captures at 60 list both odd eases and the map, above and
    // below the tracks they capture for: each warns once, there.
    const warns = log.filter((l) => l.startsWith('warn'));
    expect(warns.length).toBe(3);
    expect(log.indexOf(warns[2]!)).toBeLessThan(log.indexOf('@0 A.x=0'));
  });
});

/** A program with n `to()` tweens of x in one placement, and its steps. */
function bindSteps(n: number, layout: 'par' | 'seq'): number {
  const box = { x: 0 };
  const program = createProgram();
  const work = { n: 0 };
  program.core.evaluator.work = work;
  const kids = many(n, (i) => to(box, { x: i + 1, duration: 10, ...lin }));
  program.place(layout === 'par' ? par(...kids) : seq(...kids), { at: 0 });
  return work.n;
}

describe('binding n to() tweens of one property in one placement', () => {
  // The steps of the stacks the bind lists: about n per tween before, so
  // four times the tweens took sixteen times the steps; now about 15 per
  // tween.
  for (const layout of ['par', 'seq'] as const) {
    test(`grows about linearly in steps (${layout})`, () => {
      const a = bindSteps(200, layout);
      const b = bindSteps(800, layout);
      expect(a).toBeGreaterThan(0);
      expect(b / a).toBeLessThan(5);
      // Without the cut: 280,200 and 4,480,800 steps (par).
      const c = cut(false, () => bindSteps(200, layout));
      const d = cut(false, () => bindSteps(800, layout));
      expect(d / c).toBeGreaterThan(14);
    });
  }

  // The steps above count the evaluator's work only; this sees the rest of
  // place() too, once quadratic work there adds about three times the linear
  // cost at 4000 tweens. 4000 tweens are bound as 16 placements of 250 and
  // as one: the same tweens either way, so linear work gives a ratio of 1 and
  // quadratic work 16. Two sizes bound once each gave 8.42 in CI where linear
  // is 4 (item 383); the times weren't logged, and the cause isn't known. On
  // a loaded machine this gave about 2.5 at most, and 9 to 14 without the
  // cut.
  test('grows about linearly in CPU time', () => {
    const bind = (count: number, n: number) => {
      const made = many(count, () => {
        const box = { x: 0 };
        const kids = many(n, (i) =>
          to(box, { x: i + 1, duration: 10, ...lin })
        );
        return { program: createProgram(), anim: par(...kids) };
      });
      const t0 = cpuMs();
      for (const { program, anim } of made) program.place(anim, { at: 0 });
      return cpuMs() - t0;
    };
    bind(1, 100);
    // The least of each over up to three rounds. A ratio over 8 ends them:
    // it is far over the noise, and without the cut a round takes about 10 s.
    let split = Infinity;
    let whole = Infinity;
    let ratio = Infinity;
    for (let round = 0; round < 3; round++) {
      if (round % 2) whole = Math.min(whole, bind(1, 4000));
      split = Math.min(split, bind(16, 250));
      if (round % 2 === 0) whole = Math.min(whole, bind(1, 4000));
      ratio = whole / split;
      if (ratio < 4 || ratio > 8) break;
    }
    expect(
      ratio,
      `4000 tweens: ${whole.toFixed(1)} ms in one placement, ${split.toFixed(1)} ms in 16`
    ).toBeLessThan(4);
  });
});

describe('what listing a child does, kept by the cut', () => {
  test('a morph whose ease can pass ±1e150 is listed: its warning comes at bind, as without the cut', () => {
    const log = same(() => {
      const SQ = 'M0 0 L10 0 L10 10 L0 10 Z';
      const BIG = 'M0 0 L20 0 L20 20 L0 20 Z';
      const A = { d: SQ };
      return {
        steps: [
          (p) =>
            void p.place(
              par(
                ...many(7, () => to(A, { d: SQ, duration: 100, ...lin })),
                // The seq's second tween captures at 100, under the fromTo.
                seq(
                  to(A, { d: BIG, duration: 100, ...lin }),
                  to(A, { d: SQ, duration: 100, ...lin })
                ),
                fromTo(
                  A,
                  { d: SQ },
                  {
                    d: { to: BIG, morph: morph() },
                    duration: 100,
                    delay: 50,
                    ease: back(1e200, 'in'),
                  }
                )
              ),
              { at: 0 }
            ),
        ],
        times: [0, 100, 200],
        ids: new Map<object, string>([[A, 'A']]),
      };
    }, 8);
    // The morph's warning comes at bind, before the placement's outcome.
    const warn = log.findIndex(
      (l) => l.startsWith('warn') && l.includes('1e150')
    );
    expect(warn).toBeGreaterThanOrEqual(0);
    expect(warn).toBeLessThan(log.indexOf('ok'));
  });

  test("the child on the way down to the track is listed in its own place: its warning comes between an earlier child's and a later child's", () => {
    const log = same(() => {
      const { A, ids } = boxes();
      // No number where the bind's capture at 120 reads it, past its probes.
      const odd = (p: number) => (p > 0.55 && p < 0.65 ? NaN : p * p);
      return {
        steps: [
          (p) =>
            void p.place(
              par(
                to(A, { x: 90, duration: 200, ease: odd }),
                ...many(3, (i) => to(A, { x: i, duration: 100, ...lin })),
                par(
                  to(A, {
                    x: {
                      from: 0,
                      to: 6,
                      map: (v: number) => (v > 3 && v < 4 ? NaN : v),
                    },
                    duration: 200,
                    ...lin,
                  } as never),
                  to(A, { x: 70, duration: 50, delay: 120, ...lin })
                ),
                ...many(4, (i) => to(A, { x: i + 10, duration: 100, ...lin })),
                to(A, { x: 90, duration: 200, ease: odd })
              ),
              { at: 0 }
            ),
        ],
        times: [0, 120, 300],
        ids,
      };
    }, 8);
    // An ease's, the map's, an ease's: the child on the way down in its own
    // place, neither first nor last.
    const warns = log.filter((l) => l.startsWith('warn'));
    expect(warns.length).toBe(3);
    expect(warns[1]).not.toBe(warns[0]);
    expect(warns[1]).not.toBe(warns[2]);
  });

  test("a warp with a user's ease is listed: the ease runs as often as without the cut", () => {
    const run = (on: boolean) => {
      let calls = 0;
      const ease = Object.assign(
        (p: number) => {
          calls++;
          return p;
        },
        { warpable: true }
      );
      cut(
        on,
        () => {
          const { A } = boxes();
          const p = createProgram();
          p.place(
            par(
              ...many(8, (i) => to(A, { x: i, duration: 100, ...lin })),
              warp(to(A, { x: 50, duration: 100, ...lin }), 100, ease),
              to(A, { x: 90, duration: 100, delay: 40, ...lin })
            ),
            { at: 0 }
          );
          for (const T of [0, 40, 100, 200]) p.write(T);
        },
        8
      );
      return calls;
    };
    const off = run(false);
    expect(off).toBeGreaterThan(0);
    expect(run(true)).toBe(off);
  });
});

describe('times inside a cut stack, kept exact', () => {
  test("a nested par after other children in a seq keeps a capture's fractional time exact", () => {
    const log = same(() => {
      const { A, ids } = boxes();
      return {
        steps: [
          (p) =>
            void p.place(
              seq(
                to(A, { x: 1, duration: 0.2, ...lin }),
                ...many(6, () => to(A, { x: 2, duration: 0, ...lin })),
                par(
                  fromTo(
                    A,
                    { x: 0 },
                    { x: 100, duration: 0.1, fill: 'none', ...lin }
                  ),
                  to(A, { x: 200, duration: 1, delay: 0.1, ...lin })
                )
              ),
              { at: 0 }
            ),
        ],
        times: [0, 0.2, 0.3, 0.8, 1.3],
        ids,
      };
    }, 8);
    expect(log.some((l) => l.startsWith('throw'))).toBe(false);
  });

  test("a finish freezes a loop inside a seq at its own time, less the seq's offset", () => {
    const log = same(() => {
      const { A, ids } = boxes();
      const placed: Placed[] = [];
      return {
        steps: [
          (p) =>
            void placed.push(
              p.place(
                seq(
                  ...many(7, (i) => to(A, { x: i, duration: 50, ...lin })),
                  par(
                    loop(
                      fromTo(A, { x: 0 }, { x: 100, duration: 120, ...lin })
                    ),
                    to(A, { x: '+=10', duration: 50, delay: 200, ...lin })
                  )
                ),
                { at: 0 }
              )
            ),
          (p) => p.finish(placed[0]!, { at: 400 }),
        ],
        times: [0, 350, 400, 550, 600, 1000],
        ids,
      };
    }, 8);
    expect(log.some((l) => l.startsWith('throw'))).toBe(false);
  });
});
