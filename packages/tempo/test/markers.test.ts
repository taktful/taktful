import { afterEach, describe, expect, onTestFinished, test } from 'vitest';
import {
  at,
  createPlayer,
  createProgram,
  hold,
  loop,
  marker,
  par,
  repeat,
  reverse,
  seq,
  speed,
  timeline,
  to,
  warp,
  type Animation,
  type MarkerReport,
  TempoError,
} from '../src/index.ts';
import { customEase, easeFromCss } from '../src/ease-factories.ts';
import { nextUp } from '../src/clock.ts';
import { walkTuning } from '../src/markers.ts';
import { FakeClock } from './support/fake-clock.ts';

// §5.8 and §6.15.

const brief = (ms: MarkerReport[]) =>
  ms.map(
    (m) =>
      `${m.name}@${Math.round(m.time * 1000) / 1000}${m.count > 1 ? `x${m.count}` : ''}${m.skipped ? ' skipped' : ''}`
  );

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('markers through the combinators', () => {
  test('once per copy in a repeat, mirrored in reverse, earliest in a warp', () => {
    const p = createProgram();
    p.place(
      repeat(seq(hold(10), marker('r'), hold(20)), {
        iterations: 3,
        yoyo: true,
      }),
      { at: 0 }
    );
    // Copies on [0, 30], [30, 60] reversed, [60, 90].
    expect(brief(p.markersBetween(-1, 100))).toEqual(['r@10x3']);
    expect(brief(p.markersBetween(20, 55))).toEqual(['r@50']);
    expect(brief(p.markersBetween(55, 100))).toEqual(['r@70']);
    const q = createProgram();
    q.place(reverse(seq(hold(10), marker('v'), hold(30))), { at: 100 });
    expect(brief(q.markersBetween(0, 200))).toEqual(['v@130']);
    const w = createProgram();
    w.place(warp(seq(hold(50), marker('w'), hold(50)), 100, 'inQuad'), {
      at: 0,
    });
    // inQuad(q) = 0.5 at q = sqrt(0.5).
    expect(w.markersBetween(-1, 200)[0]!.time).toBeCloseTo(
      100 * Math.SQRT1_2,
      6
    );
    const s = createProgram();
    s.place(speed(seq(hold(100), marker('s')), 4), { at: 0 });
    expect(brief(s.markersBetween(-1, 100))).toEqual(['s@25']);
  });

  test('a warp whose ease reaches 1 early reports an end marker where the child ends', () => {
    for (const ease of [
      easeFromCss('linear(0, 1 50%, 1)'),
      customEase('M0,0 L0.5,1 L1,1'),
    ]) {
      const p = createProgram();
      const o = { x: 0 };
      p.place(
        warp(
          seq(to(o, { x: 100, duration: 100, ease: 'linear' }), marker('end')),
          100,
          ease
        ),
        { at: 0 }
      );
      // The child is done at 50, and so is its marker.
      p.write(50);
      expect(o.x).toBe(100);
      expect(brief(p.markersBetween(-1, 50))).toEqual(['end@50']);
      expect(brief(p.markersBetween(50, 100))).toEqual([]);
    }
  });

  test('clipped markers are not reported', () => {
    const p = createProgram();
    p.place(
      at(-50, seq(marker('cut'), hold(40), marker('a'), hold(20), marker('b'))),
      { at: 0 }
    );
    expect(brief(p.markersBetween(-1, 100))).toEqual(['b@10']);
    const q = createProgram();
    q.place(
      repeat(seq(hold(10), marker('m'), hold(10), marker('late')), {
        iterations: 1.5,
      }),
      { at: 0 }
    );
    // The second copy is cut at 10 of its 20 ms: 'late' at 40 is dropped.
    expect(brief(q.markersBetween(-1, 100))).toEqual(['m@10x2', 'late@20']);
    expect(brief(q.markersBetween(25, 100))).toEqual(['m@30']);
  });

  test('a loop after a stall reports once, with a count', () => {
    const p = createProgram();
    p.place(loop(seq(marker('beat'), hold(100))), { at: 0 });
    expect(brief(p.markersBetween(0, 1000))).toEqual(['beat@100x10']);
    expect(brief(p.markersBetween(-1, 0))).toEqual(['beat@0']);
  });

  test('order: time, then precedence; hidden placements still report', () => {
    const box = { x: 0 };
    const p = createProgram();
    p.place(
      par(to(box, { x: 1, duration: 100 }), seq(hold(50), marker('low'))),
      { at: 0 }
    );
    p.place(
      par(to(box, { x: 2, duration: 100 }), seq(hold(50), marker('high'))),
      { at: 0 }
    );
    expect(brief(p.markersBetween(-1, 100))).toEqual(['low@50', 'high@50']);
  });

  test('cancel, release and a reset suppress later markers; finish reports what it jumps over', () => {
    const tl = () =>
      timeline()
        .marker('a', null, 10)
        .marker('b', null, 50)
        .marker('c', null, 90)
        .add(hold(100));
    const p = createProgram();
    const c = p.place(tl(), { at: 0 });
    p.cancel(c, { at: 40 });
    expect(brief(p.markersBetween(-1, 200))).toEqual(['a@10']);
    const q = createProgram();
    q.place(tl(), { at: 0 });
    q.reset({ at: 60 });
    expect(brief(q.markersBetween(-1, 200))).toEqual(['a@10', 'b@50']);
    const r = createProgram();
    const f = r.place(tl(), { at: 0 });
    r.finish(f, { at: 40 });
    expect(brief(r.markersBetween(-1, 200))).toEqual([
      'a@10',
      'b@50 skipped',
      'c@90 skipped',
    ]);
    expect(brief(r.markersBetween(40, 200))).toEqual([]);
    expect(brief(r.markersBetween(39, 40))).toEqual([
      'b@50 skipped',
      'c@90 skipped',
    ]);
  });

  test('a finish freezes loops: their markers are not jumped over', () => {
    const p = createProgram();
    const pl = p.place(
      par(seq(hold(100), marker('end')), loop(seq(hold(10), marker('beat')))),
      { at: 0 }
    );
    p.finish(pl, { at: 25 });
    expect(brief(p.markersBetween(-1, 1000))).toEqual([
      'beat@10x2',
      'end@100 skipped',
    ]);
  });
});

describe('markersBetween agrees with live dispatch', () => {
  test('frames with stalls, command writes and the timer', async () => {
    const box = { x: 0 };
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    player.core.journal = [];
    const seen: MarkerReport[] = [];
    player.on('marker', (m) => seen.push(m));
    const anim = () =>
      par(
        timeline()
          .to(box, { x: 1, duration: 300 })
          .marker('mid', null, 150)
          .marker('end', null, 300),
        loop(seq(hold(40), marker('tick')))
      );
    clock.advance(5);
    clock.tick();
    const a = player.play(anim());
    for (const t of [20, 37, 90, 2500, 2517]) {
      clock.advance(t);
      clock.tick();
      await flush();
    }
    const b = player.play(timeline().marker('x', null, 30).add(hold(100)));
    a.release();
    clock.advance(3000);
    await flush();
    b.finish();
    await flush();
    player.dispose();
    // The same program, exported.
    const p = createProgram();
    const map = new Map<unknown, ReturnType<typeof p.place>>();
    for (const e of player.core.journal) {
      if (e.kind === 'place') map.set(e.ref, p.place(e.anim, { at: e.at }));
      else if (e.kind === 'reset') p.reset({ at: e.at });
      else if (e.kind !== 'update') p[e.kind](map.get(e.ref)!, { at: e.at });
    }
    const total = (ms: MarkerReport[]) => {
      const out: Record<string, number> = {};
      for (const m of ms)
        out[`${m.name}${m.skipped ? ' skipped' : ''}`] =
          (out[`${m.name}${m.skipped ? ' skipped' : ''}`] ?? 0) + m.count;
      return out;
    };
    expect(total(seen)).toEqual(total(p.markersBetween(-1, 4000)));
    expect(total(seen).tick).toBeGreaterThan(50);
  });
});

describe('markersBetween bounds (§5.2, §5.8 "Export.")', () => {
  const placed = (a: Animation) => {
    const p = createProgram();
    p.place(a, { at: 0 });
    return p;
  };
  const endless = () => placed(loop(seq(hold(10), marker('m'))));
  const finite = () =>
    placed(seq(marker('s'), hold(10), marker('m'), hold(10), marker('e')));

  // The error markersBetween(t0, t1) throws, or undefined.
  const refusal = (
    p: ReturnType<typeof createProgram>,
    t0: unknown,
    t1: unknown
  ): unknown => {
    try {
      p.markersBetween(t0 as number, t1 as number);
    } catch (e) {
      return e;
    }
    return undefined;
  };
  const expectTimeError = (e: unknown, what: string) => {
    expect(e, what).toBeInstanceOf(TempoError);
    expect((e as TempoError).code, what).toBe('time');
  };

  test('either bound may be -Infinity or Infinity', () => {
    // An endless loop is reported once, at its first crossing.
    for (const t0 of [0, -Infinity])
      expect(endless().markersBetween(t0, Infinity)).toEqual([
        { name: 'm', time: 10, count: Infinity, skipped: false },
      ]);
    expect(brief(endless().markersBetween(-Infinity, 15))).toEqual(['m@10']);
    // A finite animation: -Infinity counts in the marker at its start.
    expect(brief(finite().markersBetween(0, Infinity))).toEqual([
      'm@10',
      'e@20',
    ]);
    expect(brief(finite().markersBetween(-Infinity, Infinity))).toEqual([
      's@0',
      'm@10',
      'e@20',
    ]);
    expect(brief(finite().markersBetween(-Infinity, 15))).toEqual([
      's@0',
      'm@10',
    ]);
    // Empty where t0 >= t1, equal infinities included.
    for (const p of [endless(), finite()])
      for (const [t0, t1] of [
        [15, 5],
        [10, 10],
        [Infinity, Infinity],
        [-Infinity, -Infinity],
        [Infinity, -Infinity],
      ] as const)
        expect(p.markersBetween(t0, t1), `(${t0}, ${t1}]`).toEqual([]);
  });

  test('NaN in either bound is a time error', () => {
    for (const p of [endless(), finite()])
      for (const [t0, t1] of [
        [NaN, 15],
        [0, NaN],
        [-Infinity, NaN],
        [NaN, Infinity],
        [NaN, NaN],
      ])
        expectTimeError(refusal(p, t0, t1), `(${t0}, ${t1}]`);
  });

  test('a bound that is not a number is a time error, with nothing coerced', () => {
    const kinds: [string, unknown][] = [
      ['a string', '0'],
      ['null', null],
      ['a boolean', false],
      ['undefined', undefined],
      ['a bigint', 0n],
      ['a symbol', Symbol('t')],
      ['a number object', Object(5)],
      [
        'an object whose valueOf throws',
        {
          valueOf() {
            throw new Error('valueOf ran');
          },
        },
      ],
      ['an object with no prototype', Object.create(null)],
      ['a function', () => 5],
    ];
    for (const p of [endless(), finite()])
      for (const [kind, v] of kinds) {
        expectTimeError(refusal(p, v, 15), `t0: ${kind}`);
        expectTimeError(refusal(p, 0, v), `t1: ${kind}`);
      }
  });

  test('the check comes first: on an empty program, and where t0 >= t1', () => {
    for (const p of [createProgram(), endless()])
      for (const [t0, t1] of [
        [Infinity, NaN],
        [NaN, -Infinity],
        [15, '5'],
        ['15', 5],
        [5, null],
        [10n, 0],
        [Object.create(null), -Infinity],
      ] as [unknown, unknown][])
        expectTimeError(refusal(p, t0, t1), `${typeof t0}, ${typeof t1}`);
  });

  test('the message names the bound and shows its value', () => {
    const p = endless();
    expect(() => p.markersBetween(0, NaN)).toThrow(
      'markersBetween: t1 must be a number or ±Infinity, got NaN'
    );
    expect(() => p.markersBetween('0' as unknown as number, 15)).toThrow(
      'markersBetween: t0 must be a number or ±Infinity, got "0"'
    );
    expect(() => p.markersBetween(Object.create(null) as number, 15)).toThrow(
      'markersBetween: t0 must be a number or ±Infinity, got an object'
    );
  });
});

describe('markers at one time are in precedence order (§5.8, §5.4.2)', () => {
  test('a seq child that started earlier ranks below a later at()', () => {
    const p = createProgram();
    p.place(par(at(100, marker('high')), seq(hold(100), marker('low'))), {
      at: 0,
    });
    expect(p.markersBetween(99, 100).map((m) => m.name)).toEqual([
      'low',
      'high',
    ]);
  });

  test('live dispatch uses the same order', async () => {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const names: string[] = [];
    player.on('marker', (m) => names.push(m.name));
    player.play(
      par(
        at(100, marker('high')),
        seq(hold(100), marker('low')),
        marker('zero')
      )
    );
    clock.advance(100);
    clock.tick();
    await flush();
    expect(names).toEqual(['zero', 'low', 'high']);
  });

  test('declaration decides between children with the same start', () => {
    const p = createProgram();
    p.place(par(seq(hold(50), marker('a')), seq(hold(50), marker('b'))), {
      at: 0,
    });
    expect(p.markersBetween(0, 50).map((m) => m.name)).toEqual(['a', 'b']);
  });
});

describe('a marker is decided by its program time (§5.8, rounding)', () => {
  // The placement runs at local time fl(T - S), and a marker's program time
  // is fl(t + S). At an inexact start the two can disagree by a rounding:
  // the write at the marker's time can see it at a local time before it.
  const nextDown = (x: number) => -nextUp(-x);
  const count = (ms: MarkerReport[]) => ms.reduce((n, m) => n + m.count, 0);

  /** A live player with one placement at exactly S, and frames at `times`. */
  async function live(
    S: number,
    anim: Animation,
    times: number[],
    control?: { kind: 'finish' | 'cancel'; at: number }
  ) {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const seen: MarkerReport[] = [];
    let prev = -Infinity;
    player.on('marker', (m) => seen.push(m));
    clock.advance(S);
    const pb = player.play(anim);
    await flush();
    // And a frame long after, to see that nothing more comes.
    const all = new Set(control ? [...times, control.at] : times);
    for (const t of [...[...all].sort((a, b) => a - b), 1e15]) {
      if (t < S) continue;
      const n = seen.length;
      clock.advance(t);
      if (t === control?.at) pb[control.kind]();
      else clock.tick(t);
      await flush();
      // Each write reports the markers in (previous, this]; a finish's
      // skipped ones come after its time.
      for (const m of seen.slice(n)) {
        if (!m.skipped) {
          expect(m.time).toBeGreaterThan(prev);
          expect(m.time).toBeLessThanOrEqual(t);
        }
      }
      prev = t;
    }
    const placements = player.core.entries.filter(
      (e) => e.kind === 'place'
    ).length;
    player.dispose();
    return { seen, placements };
  }

  /** The export, over the same writes and over one interval. */
  function exported(
    S: number,
    anim: Animation,
    times: number[],
    control?: { kind: 'finish' | 'cancel'; at: number }
  ) {
    const p = createProgram();
    const pl = p.place(anim, { at: S });
    if (control) p[control.kind](pl, { at: control.at });
    const cuts = [...new Set([...times, control?.at ?? S])]
      .filter((t) => t > S - 1)
      .sort((a, b) => a - b);
    const parts: MarkerReport[] = [];
    let t0 = S - 1;
    for (const t1 of [...cuts, 1e300]) {
      const ms = p.markersBetween(t0, t1);
      for (const m of ms) {
        if (!m.skipped) {
          expect(m.time).toBeGreaterThan(t0);
          expect(m.time).toBeLessThanOrEqual(t1);
        }
      }
      parts.push(...ms);
      t0 = t1;
    }
    return { parts, whole: p.markersBetween(S - 1, 1e300) };
  }

  /** Times on and around T, a few doubles each side. */
  const around = (T: number, k = 2) => {
    const out = [T];
    for (let i = 0, lo = T, hi = T; i < k; i++)
      out.push((lo = nextDown(lo)), (hi = nextUp(hi)));
    return out;
  };

  test('a marker at the end of a placement at an inexact start', async () => {
    // S + 100 rounds to 300, and 300 - S is 99.99999999999997.
    const S = 200.00000000000003;
    expect(S + 100).toBe(300);
    expect(300 - S).toBeLessThan(100);
    const anim = () => seq(hold(100), marker('end'));
    // The timer's write at the end, and frames after it.
    const a = await live(S, anim(), [250, 300.0000000000001, 400]);
    expect(brief(a.seen)).toEqual(['end@300']);
    expect(a.seen[0]!.time).toBe(300);
    // A frame exactly at the end.
    const b = await live(S, anim(), [300]);
    expect(brief(b.seen)).toEqual(['end@300']);
    const p = createProgram();
    p.place(anim(), { at: S });
    expect(count(p.markersBetween(0, 300))).toBe(1);
    expect(count(p.markersBetween(300, 400))).toBe(0);
  });

  test('a marker just before the end', async () => {
    // t + S rounds to 300, and 300 - S is below t. The end is after 300.
    const S = 200.00000000000006;
    const t = 99.99999999999997;
    expect(t + S).toBe(300);
    expect(300 - S).toBeLessThan(t);
    const anim = () => seq(hold(t), marker('m'), hold(100 - t));
    const a = await live(S, anim(), [300, 300.0000000000001]);
    expect(a.seen.map((m) => m.time)).toEqual([300]);
    const p = createProgram();
    p.place(anim(), { at: S });
    expect(count(p.markersBetween(0, 300))).toBe(1);
    expect(count(p.markersBetween(300, 400))).toBe(0);
  });

  // Starts and times that lost the marker before, one per shape.
  const shapes: [
    string,
    number,
    number,
    number,
    (a: number, b: number) => Animation,
  ][] = [
    [
      'at the end',
      672185.5292029381,
      87.1,
      9.3,
      (a) => seq(hold(a), marker('m')),
    ],
    [
      'before the end',
      36197.339009553194,
      15.1,
      6.7,
      (a, b) => seq(hold(a), marker('m'), hold(b)),
    ],
    [
      'nested offsets',
      399464.57373034954,
      23.8,
      1,
      (a, b) => seq(hold(a), seq(hold(b), marker('m'))),
    ],
    [
      'under at()',
      451904.07964754105,
      77.2,
      2.1,
      (a, b) => at(a, seq(hold(b), marker('m'))),
    ],
    [
      'under speed()',
      253919.29238057137,
      84.4,
      2.9,
      (a, b) => speed(seq(hold(a), marker('m'), hold(b)), 3),
    ],
    [
      'under reverse()',
      277678.57604312897,
      59.4,
      9.1,
      (a, b) => reverse(seq(hold(a), marker('m'), hold(b))),
    ],
    [
      'in a repeat',
      552449.2854408026,
      18.7,
      6.1,
      (a, b) => repeat(seq(hold(a), marker('m'), hold(b)), { iterations: 3 }),
    ],
  ];
  test.each(shapes)('%s', async (_, S, a, b, mk) => {
    const T = createProgram();
    T.place(mk(a, b), { at: S });
    const all = T.markersBetween(S - 1, 1e300);
    const total = count(all);
    const times = around(all[0]!.time, 3);
    const { parts, whole } = exported(S, mk(a, b), times);
    expect(count(parts)).toBe(total);
    expect(count(whole)).toBe(total);
    const { seen } = await live(S, mk(a, b), times);
    expect(count(seen)).toBe(total);
  });

  test('a marker mapped past the end is at the end', async () => {
    // The last copy's marker maps to 3 * (0.1 + 0.3) + 0.1, two doubles
    // after the repeat's duration 4 * 0.1 + 3 * 0.3, where the placement
    // ends.
    const anim = () =>
      repeat(seq(hold(0.1), marker('m')), { iterations: 4, gap: 0.3 });
    const end = 1.2999999999999998;
    expect(anim().duration).toBe(end);
    expect(3 * (0.1 + 0.3) + 0.1).toBe(nextUp(nextUp(end)));
    // The timer's write at the end ends the placement; then a frame there.
    for (const frames of [
      [0.5, 0.9, 2],
      [0.5, 0.9, end, 2],
    ]) {
      const a = await live(0, anim(), frames);
      expect(count(a.seen)).toBe(4);
      expect(a.seen.at(-1)!.time).toBe(end);
    }
    const p = createProgram();
    p.place(anim(), { at: 0 });
    expect(count(p.markersBetween(-1, end))).toBe(4);
    expect(count(p.markersBetween(end, 2))).toBe(0);
  });

  test('a cancel or a finish at the marker time', async () => {
    const S = 200.00000000000003;
    const anim = () => seq(hold(100), marker('m'), hold(50));
    // A cancel at 300 keeps the marker at 300; a finish at 300 reports it,
    // not skipped; a finish just before reports it skipped.
    for (const [kind, x, want] of [
      ['cancel', 300, ['m@300']],
      ['finish', 300, ['m@300']],
      ['finish', nextDown(300), ['m@300 skipped']],
      ['cancel', nextDown(300), []],
    ] as const) {
      const control = { kind, at: x };
      const { seen } = await live(S, anim(), [250, 400], control);
      expect(brief(seen)).toEqual(want);
      const { parts, whole } = exported(S, anim(), [250, 400], control);
      expect(brief(parts)).toEqual(want);
      expect(brief(whole)).toEqual(want);
    }
  });

  test('a placement dropped as spent reports its end marker first (§5.7)', async () => {
    const S = 200.00000000000003;
    const box = { x: 0 };
    const anim = () =>
      par(
        to(box, { x: 1, duration: 100, fill: 'none' }),
        seq(hold(100), marker('end'))
      );
    const a = await live(S, anim(), [250, 300, 300.0000000000001, 400]);
    expect(brief(a.seen)).toEqual(['end@300']);
    expect(a.placements).toBe(0);
  });

  test('fuzz: every marker once, live and in export', async () => {
    // 5.8 s in a full run on a loaded machine (issue 1, item 218).
    let seed = 0x2545f491;
    const rnd = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 2 ** 32;
    };
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    const span = () =>
      pick([0, 0.1, 0.2, 0.3, 1 / 3, 0.7, 7.7, 16.7, 100]) * pick([1, 3, 10]) +
      (rnd() < 0.7 ? 0 : rnd() * 50);
    let names = 0;
    /** An animation, its duration, and its markers' local times by name. */
    type Gen = { anim: Animation; d: number; times: Map<string, number[]> };
    const mapTimes = (g: Gen, f: (t: number) => number[]) =>
      new Map([...g.times].map(([n, ts]) => [n, ts.flatMap(f)]));
    const gen = (depth: number): Gen => {
      const kind =
        depth === 0
          ? 'leaf'
          : pick([
              'leaf',
              'seq',
              'par',
              'at',
              'speed',
              'reverse',
              'repeat',
              'warp',
            ] as const);
      switch (kind) {
        case 'leaf': {
          const x = span();
          const y = pick([0, 0, span()]);
          const name = `m${names++}`;
          const anim =
            x + y > 0
              ? seq(hold(x), marker(name), hold(y))
              : seq(hold(1), marker(name));
          return {
            anim,
            d: anim.duration,
            times: new Map([[name, [x + y > 0 ? x : 1]]]),
          };
        }
        case 'seq':
        case 'par': {
          const a = gen(depth - 1);
          const b = gen(depth - 1);
          const off = kind === 'seq' ? a.d : 0;
          const anim =
            kind === 'seq' ? seq(a.anim, b.anim) : par(a.anim, b.anim);
          return {
            anim,
            d: anim.duration,
            times: new Map([...a.times, ...mapTimes(b, (t) => [t + off])]),
          };
        }
        case 'at': {
          const c = gen(depth - 1);
          const o = span();
          const anim = at(o, c.anim);
          return { anim, d: anim.duration, times: mapTimes(c, (t) => [t + o]) };
        }
        case 'speed': {
          const c = gen(depth - 1);
          const f = pick([0.3, 0.7, 1.7, 3]);
          const anim = speed(c.anim, f);
          return { anim, d: anim.duration, times: mapTimes(c, (t) => [t / f]) };
        }
        case 'reverse': {
          const c = gen(depth - 1);
          const anim = reverse(c.anim);
          return {
            anim,
            d: anim.duration,
            times: mapTimes(c, (t) => [c.d - t]),
          };
        }
        case 'repeat': {
          const c = gen(depth - 1);
          const k = pick([1, 2, 3, 4, 5]);
          const yoyo = rnd() < 0.5;
          const gap = pick([0, 0, span()]);
          const anim = repeat(c.anim, { iterations: k, yoyo, gap });
          const p = c.d + gap;
          return {
            anim,
            d: anim.duration,
            times: mapTimes(c, (t) =>
              Array.from({ length: k }, (_, i) =>
                yoyo && i % 2 ? i * p + c.d - t : i * p + t
              )
            ),
          };
        }
        case 'warp': {
          const c = gen(depth - 1);
          if (!(c.d > 0)) return c;
          const D = span() || 10;
          const anim = warp(c.anim, D, 'linear');
          return {
            anim,
            d: anim.duration,
            times: mapTimes(c, (t) => [(t / c.d) * D]),
          };
        }
      }
    };
    const bases = [0, 1e3, 3.6e6, 1.08e7, 8.64e7, 2 ** 31];
    for (let run = 0; run < 1000; run++) {
      // At 0 a marker past the end by a double stays past it.
      let S = rnd() < 0.2 ? 0 : pick(bases) + rnd() * pick([1, 1000, 1e5]);
      for (let i = Math.floor(rnd() * 4); i > 0; i--) S = nextUp(S);
      const g = gen(Math.floor(rnd() * 4));
      const local = [...g.times.values()].flat();
      const times = [
        ...around(S + g.d),
        ...local.flatMap((t) => (rnd() < 0.7 ? around(S + t, 1) : [])),
        S + rnd() * g.d,
      ].filter((t) => t >= S);
      const roll = rnd();
      const control =
        roll < 0.6
          ? undefined
          : {
              kind: roll < 0.8 ? ('finish' as const) : ('cancel' as const),
              at: pick(times),
            };
      const ctx = JSON.stringify({ run, S, control });
      const { seen } = await live(S, g.anim, times, control);
      const { parts, whole } = exported(S, g.anim, times, control);
      const byName = (ms: MarkerReport[]) => {
        const out: Record<string, number> = {};
        for (const m of ms) out[m.name] = (out[m.name] ?? 0) + m.count;
        return out;
      };
      const want = Object.fromEntries(
        [...g.times].map(([n, ts]) => [n, ts.length])
      );
      expect(byName(parts), ctx).toEqual(byName(whole));
      expect(byName(seen), ctx).toEqual(byName(whole));
      if (control?.kind !== 'cancel') expect(byName(whole), ctx).toEqual(want);
    }
  }, 30_000);
});

// The counted walk: what it reports is what the walk of every copy reports,
// at a cost that does not grow with the copies. `MARKER_N` scales the
// random runs (1 in the unit run).
const N = Number(process.env.MARKER_N ?? 1);

const prev = (x: number) => -nextUp(-x);
const total = (ms: MarkerReport[]) => ms.reduce((n, m) => n + m.count, 0);

type Rnd = () => number;
function rng(seed: number): Rnd {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 2 ** 32;
  };
}
const picker =
  (rnd: Rnd) =>
  <T>(xs: readonly T[]): T =>
    xs[Math.floor(rnd() * xs.length)]!;

/** With the walk that visits every copy, as it was before counting. */
function everyCopy<T>(f: () => T): T {
  walkTuning.everyCopy = true;
  try {
    return f();
  } finally {
    walkTuning.everyCopy = false;
  }
}

/**
 * With repeats of `blockMin` copies or more counted. The report is the
 * same whether the tally keeps the way up to the markers that have tied
 * before (as it does unasked), to every marker or to none.
 */
function counting<T>(blockMin: number, f: () => T): T {
  walkTuning.blockMin = blockMin;
  try {
    const got = f();
    for (const ways of [true, false]) {
      walkTuning.ways = ways;
      expect(f(), `the way up kept: ${ways}`).toEqual(got);
    }
    return got;
  } finally {
    walkTuning.blockMin = 16;
    walkTuning.ways = null;
  }
}

/** A report, and how many nodes the walks for it came to. */
function visiting<T>(f: () => T): { visits: number; got: T } {
  walkTuning.visits = 0;
  const got = f();
  return { visits: walkTuning.visits, got };
}

/** The least index where `test` holds; it is false, then true. */
function least(test: (i: bigint) => boolean): bigint {
  let hi = 1n;
  while (!test(hi)) hi *= 2n;
  let lo = 0n;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    if (test(mid)) hi = mid;
    else lo = mid + 1n;
  }
  return lo;
}

/** How many copies have their time in (a, b], for times that do not decrease. */
const crossed = (time: (i: bigint) => number, a: number, b: number) =>
  Number(least((i) => time(i) > b) - least((i) => time(i) > a));

/**
 * Trees with start cuts, fractional repeats and holds a double or two off
 * round numbers, zero and one denormal among them.
 */
function cutTree(rnd: Rnd, depth: number, name: () => string): Animation {
  const pick = picker(rnd);
  const tweak = (x: number) => {
    const r = rnd();
    if (r < 0.3) return nextUp(x);
    if (r < 0.6) return prev(x);
    return r < 0.7 ? nextUp(nextUp(x)) : x;
  };
  const kind =
    depth === 0
      ? 'leaf'
      : pick([
          'leaf',
          'seq',
          'par',
          'at',
          'reverse',
          'speed',
          'repeat',
          'repeat',
          'repeat',
        ] as const);
  const child = () => cutTree(rnd, depth - 1, name);
  switch (kind) {
    case 'leaf': {
      const parts: Animation[] = [];
      for (let n = 1 + Math.floor(rnd() * 2); n > 0; n--) {
        const h = Math.max(0, tweak(pick([0, 1, 5, 10, 2.5, 1 / 3])));
        parts.push(hold(h), marker(name()));
      }
      if (rnd() < 0.5) parts.push(hold(tweak(pick([1, 5, 10]))));
      return seq(...parts);
    }
    case 'seq':
      return seq(child(), child());
    case 'par':
      return par(child(), child());
    case 'at': {
      const c = child();
      return at(-Math.min(c.duration, tweak(pick([1, 3, 5, 0.5]))), c);
    }
    case 'reverse':
      return reverse(child());
    case 'speed':
      return speed(child(), pick([0.5, 2, 3, 1.7]));
    case 'repeat':
      return repeat(child(), {
        iterations: pick([
          0.5,
          1.5,
          2.5,
          17.5,
          20,
          33.25,
          0.75,
          tweak(1.5),
          tweak(18.5),
        ]),
        yoyo: rnd() < 0.5,
        gap: pick([0, 0, 1, tweak(0.5)]),
      });
  }
}

/** Trees of every combinator, heavy on repeats, with some names shared. */
function anyTree(
  rnd: Rnd,
  depth: number,
  names: { n: number },
  warps = true
): Animation {
  const pick = picker(rnd);
  const nice = () => pick([0, 0, 1, 2, 5, 10, 0.1, 0.5, 1 / 3, 7.7]);
  const kind =
    depth === 0
      ? 'leaf'
      : pick([
          'leaf',
          'seq',
          'par',
          'at',
          'speed',
          'reverse',
          'repeat',
          'repeat',
          'repeat',
          'repeat',
          warps ? 'warp' : 'repeat',
        ] as const);
  const child = () => anyTree(rnd, depth - 1, names, warps);
  switch (kind) {
    case 'leaf': {
      const parts: Animation[] = [];
      for (let n = 1 + Math.floor(rnd() * 3); n > 0; n--) {
        if (rnd() < 0.6) parts.push(hold(nice()));
        const shared = rnd() < 0.2 && names.n > 0;
        const id = shared ? Math.floor(rnd() * names.n) : names.n++;
        parts.push(marker(`m${id}`));
        if (rnd() < 0.4) parts.push(hold(nice()));
      }
      return seq(...parts);
    }
    case 'seq':
      return seq(child(), child());
    case 'par':
      return par(child(), child());
    case 'at':
      return at(pick([0, 1, 5, 0.3, -1, -5, -0.3, -12, 20, -40]), child());
    case 'speed':
      return speed(child(), pick([0.3, 0.5, 2, 3, 1.7]));
    case 'reverse':
      return reverse(child());
    case 'repeat':
      return repeat(child(), {
        iterations: pick([
          1, 2, 3, 7, 20, 40, 100, 2.5, 17.3, 33.9, 0.5, 18, 21.01, 16.999,
        ]),
        yoyo: rnd() < 0.5,
        gap: pick([0, 0, 0, 1, 0.1, 5, 1 / 3]),
      });
    case 'warp':
      return warp(
        child(),
        pick([10, 3, 77, 100, 1000]),
        pick(['linear', 'linear', 'inOutQuad'])
      );
  }
}

describe('repeats are counted, and report what walking every copy does (§5.8)', () => {
  afterEach(() => {
    walkTuning.blockMin = 16;
    walkTuning.everyCopy = false;
  });

  test(
    'fuzz: near cuts, with interval ends on the marker times and a double or two off',
    () => {
      const rnd = rng(0xc0ffee);
      const pick = picker(rnd);
      let trees = 0;
      let crossings = 0;
      for (let run = 0; run < 160 * N; run++) {
        let names = 0;
        const name = () => `m${names++}`;
        let anim: Animation;
        try {
          if (rnd() < 0.6) {
            const c = cutTree(rnd, 3, name);
            // The walk of every copy needs a period it can walk.
            if (!(c.duration > 0.05)) continue;
            anim = loop(c);
          } else anim = cutTree(rnd, 4, name);
        } catch {
          // A zero-length repeat without a gap.
          continue;
        }
        const S = pick([0, 0, 0, 1000.1, 3600000.3, 1e12]);
        const p = createProgram();
        p.place(anim, { at: S });
        const all = everyCopy(() => p.markersBetween(S - 1, S + 400));
        const ends = [S - 1, S + 400];
        for (let i = 0; i < 6; i++) {
          const t = all.length ? pick(all).time : S;
          ends.push(
            pick([t, nextUp(t), prev(t), prev(prev(t)), nextUp(nextUp(t))]),
            S + rnd() * 400
          );
        }
        ends.sort((a, b) => a - b);
        const intervals = ends.map((a, i) => [a, ends[i + 1] ?? a] as const);
        intervals.push([S - 1, S + 400]);
        // The pieces are not asked to add up to the whole here: within a
        // double or two of a cut the walk of every copy's do not always
        // (the test of a marker past a cut by rounding, below).
        for (const [a, b] of intervals) {
          if (!(a < b)) continue;
          const want = everyCopy(() => p.markersBetween(a, b));
          for (const blockMin of [16, 0, 3]) {
            const got = counting(blockMin, () => p.markersBetween(a, b));
            expect(
              got,
              `run ${run} S ${S} (${a}, ${b}] at ${blockMin}`
            ).toEqual(want);
          }
          crossings += total(want);
        }
        trees++;
      }
      expect(trees).toBeGreaterThan(120 * N);
      expect(crossings).toBeGreaterThan(20000 * N);
    },
    30_000 * N
  );

  test(
    'fuzz: every combinator, with a finish or a cancel, in pieces and whole',
    () => {
      const rnd = rng(0x51ed270b);
      const pick = picker(rnd);
      let trees = 0;
      let counted = 0;
      for (let run = 0; run < 160 * N; run++) {
        const names = { n: 0 };
        let anim: Animation;
        try {
          anim = anyTree(rnd, 2 + Math.floor(rnd() * 4), names);
          const roll = rnd();
          if (roll < 0.4) {
            const lp = loop(anyTree(rnd, 1 + Math.floor(rnd() * 3), names), {
              yoyo: rnd() < 0.5,
              gap: pick([0, 0, 1, 0.1, 5]),
            });
            if (roll < 0.1) anim = par(anim, lp);
            else if (roll < 0.2) anim = seq(anim, lp);
            else anim = roll < 0.3 ? at(pick([0, 3, -3, -11]), lp) : lp;
          }
        } catch {
          continue;
        }
        const base = pick([1000, 3.6e6, 8.64e7, 2 ** 31, 1.7e12]);
        const S = rnd() < 0.3 ? 0 : base + (rnd() < 0.5 ? 0 : rnd() * 1000);
        const d = anim.duration;
        // A window the walk of every copy can afford, anywhere in the duration.
        const span = d === Infinity ? 3000 : Math.min(d * 1.2 + 20, 3000);
        let off = 0;
        if (d === Infinity) off = pick([0, 0, 1e4, 12345.6]);
        else if (d > span) off = pick([0, d - span, rnd() * (d - span)]);
        const cuts = [S + off - 1, S + off + span];
        for (let i = 2 + Math.floor(rnd() * 7); i > 0; i--) {
          const x = rnd() < 0.5 ? Math.round(rnd() * span) : rnd() * span;
          cuts.push(S + off + x);
        }
        cuts.sort((a, b) => a - b);
        const p = createProgram();
        const pl = p.place(anim, { at: S });
        const roll = rnd();
        if (roll >= 0.6)
          p[roll < 0.8 ? 'finish' : 'cancel'](pl, { at: pick(cuts.slice(1)) });
        const intervals = cuts.map((a, i) => [a, cuts[i + 1] ?? a] as const);
        intervals.push([cuts[0]!, cuts.at(-1)!]);
        for (const [a, b] of intervals) {
          if (!(a < b)) continue;
          const want = everyCopy(() => p.markersBetween(a, b));
          for (const blockMin of [16, 0]) {
            const got = counting(blockMin, () => p.markersBetween(a, b));
            expect(
              got,
              `run ${run} S ${S} (${a}, ${b}] at ${blockMin}`
            ).toEqual(want);
          }
          if (want.some((m) => m.count > 16)) counted++;
        }
        trees++;
      }
      expect(trees).toBeGreaterThan(100 * N);
      expect(counted).toBeGreaterThan(200 * N);
    },
    30_000 * N
  );

  test(
    'fuzz: copies that overlap at the scale of a rounding',
    () => {
      // A child of no length whose markers are at its start and a double
      // or two past its start cut, in a repeat with a period of 2^-100 to
      // 2^-55: every copy's range reaches markers that it does not keep,
      // and many copies are covered from one side only. Intervals of a few
      // to a few hundred periods, at a few doubles to 2^30 periods in. Each
      // count of a run of copies is checked against walking the run.
      walkTuning.checkCounts = true;
      onTestFinished(() => {
        walkTuning.checkCounts = false;
      });
      const rnd = rng(1);
      const pick = picker(rnd);
      const two = repeat(
        seq(hold(0.07), marker('b1'), hold(2e-16), marker('b2')),
        { iterations: 4, gap: 0.3 }
      );
      const one = repeat(seq(hold(0.1), marker('b')), {
        iterations: 4,
        gap: 0.3,
      });
      let intervals = 0;
      let crossings = 0;
      for (let run = 0; run < 300 * N; run++) {
        const gap = pick([2 ** -100, 2 ** -90, 2 ** -60, 2 ** -55, 2 ** -57]);
        const c = pick([two, one]);
        let body = par(marker('a'), at(-c.duration, c));
        if (rnd() < 0.3) {
          const z = seq(hold(gap * pick([0.5, 1, 3])), marker('z'));
          body = par(z, body);
        }
        const kind = pick(['loop', 'loop', 'rep', 'rev', 'yoyo'] as const);
        let anim: Animation;
        if (kind === 'loop') anim = loop(body, { gap });
        else if (kind === 'yoyo') anim = loop(body, { gap, yoyo: true });
        else {
          anim = repeat(body, {
            iterations: pick([64, 200, 77.5]),
            gap,
            yoyo: rnd() < 0.3,
          });
        }
        if (kind === 'rev') anim = reverse(anim);
        const S = pick([0, 0, 2 ** -46, 3e-14, 1e-9]);
        const p = createProgram();
        p.place(anim, { at: S });
        for (let q = 0; q < 6; q++) {
          const scale = pick([1, 1, 8, 64, 512, 4096, 2 ** 20, 2 ** 30]);
          const at0 = rnd() < 0.3 ? Math.floor(rnd() * 40) : rnd() * 40;
          let lo = S + gap * scale * at0;
          const hi =
            lo +
            gap * (5 + Math.floor(rnd() * 150)) * (rnd() < 0.5 ? 1 : 1 + rnd());
          if (rnd() < 0.2) lo = nextUp(lo);
          if (!(hi > lo)) continue;
          const want = everyCopy(() => p.markersBetween(lo, hi));
          for (const blockMin of [16, 0]) {
            const got = counting(blockMin, () => p.markersBetween(lo, hi));
            expect(
              got,
              `run ${run} ${kind} gap ${gap} S ${S} (${lo}, ${hi}] at ${blockMin}`
            ).toEqual(want);
          }
          intervals++;
          crossings += total(want);
        }
      }
      expect(intervals).toBeGreaterThan(1500 * N);
      expect(crossings).toBeGreaterThan(100_000 * N);
    },
    30_000 * N
  );

  test('a range that empties at a cut below a counted repeat', () => {
    // Each was reported differently when copies were checked a set at a
    // time: the walk of every copy drops a copy whose range empties on the
    // way down, within a double or two of a cut.
    const count = (anim: Animation, a: number, b: number) => {
      const p = createProgram();
      p.place(anim, { at: 0 });
      const want = everyCopy(() => p.markersBetween(a, b));
      for (const blockMin of [16, 0])
        expect(counting(blockMin, () => p.markersBetween(a, b))).toEqual(want);
      return total(want);
    };
    const child = () =>
      par(
        hold(2),
        seq(hold(1 + 2 * Number.EPSILON), at(-1, seq(hold(1), marker('x'))))
      );
    expect(count(repeat(child(), { iterations: 20.5 }), -1, 41)).toBe(20);
    expect(count(reverse(repeat(child(), { iterations: 20.5 })), -1, 41)).toBe(
      20
    );
    // One double below m0's first time.
    const below = 2.2204460492503128e-16;
    const nudged = (iterations: number, gap: number, yoyo = false) =>
      loop(
        repeat(
          repeat(at(-1, seq(hold(nextUp(1)), marker('m0'))), {
            iterations: 0.5,
          }),
          { iterations, gap, yoyo }
        )
      );
    expect(count(nudged(20, 0.5), below, 500)).toBe(1051);
    expect(count(nudged(20, 0.5, true), below, 500)).toBe(1051);
    expect(count(nudged(18.5, 0.5), below, 500)).toBe(1054);
    expect(count(nudged(20, nextUp(0.5)), below, 500)).toBe(1051);
  });

  test('a period of one denormal: the copies past a cut that the walk of every copy leaves out', () => {
    // The ranges rounded outward reach two copies past the inner cut, and
    // the walk of every copy stops one copy past it: 18 of the cut copy's
    // 20, and counting stops there too.
    const anim = () =>
      loop(
        reverse(
          repeat(
            repeat(seq(hold(5e-324), marker('m0')), {
              iterations: 33.25,
              yoyo: true,
            }),
            { iterations: 17.5, gap: 0.5 }
          )
        )
      );
    for (const blockMin of [16, 0]) {
      const p = createProgram();
      p.place(anim(), { at: 0 });
      const got = (a: number, b: number) =>
        counting(blockMin, () => total(p.markersBetween(a, b)));
      expect(got(-1e-323, 0)).toBe(18);
      expect(got(-1, 1000)).toBe(70124);
    }
    const p = createProgram();
    p.place(anim(), { at: 0 });
    expect(everyCopy(() => total(p.markersBetween(-1, 1000)))).toBe(70124);
    // And before a start cut: copies 11 to 13 pass their own ranges, and
    // the walk of every copy starts at copy 14.
    const q = createProgram();
    q.place(
      at(
        -16 * 5e-324,
        repeat(seq(hold(5e-324), marker('m')), { iterations: 40 })
      ),
      { at: 1 }
    );
    const want = everyCopy(() => q.markersBetween(0, 2));
    expect(total(want)).toBe(26);
    for (const blockMin of [16, 0])
      expect(counting(blockMin, () => q.markersBetween(0, 2))).toEqual(want);
  });

  test('a marker past a cut by rounding, and an interval that starts between them', () => {
    // m is two doubles past the cut at 2, kept by the ranges rounded
    // outward at two levels. An interval that starts between the cut and m
    // has an empty range above m, and the walk of every copy stops there:
    // its pieces do not add up here. Counting reports the same. (The
    // fuzz above meets it too, at 20 times its size: a marker one double
    // past the cut of repeat(at(-5, seq(hold(nextUp(5)), marker)),
    // { iterations: 0.75 }).)
    const e = 2 ** -52;
    const child = () =>
      seq(hold(1), seq(hold(1 + 4 * e), marker('m')), hold(2 - 4 * e));
    const p = createProgram();
    p.place(par(repeat(child(), { iterations: 0.5 }), hold(9)), { at: 0 });
    const a = nextUp(2);
    const b = nextUp(a);
    const c = nextUp(b);
    const got = (x: number, y: number) => {
      const want = everyCopy(() => brief(p.markersBetween(x, y)));
      for (const blockMin of [16, 0])
        expect(counting(blockMin, () => brief(p.markersBetween(x, y)))).toEqual(
          want
        );
      return want;
    };
    expect(got(2, c)).toEqual(['m@2']);
    expect(p.markersBetween(2, c)[0]!.time).toBe(b);
    expect(got(2, a)).toEqual([]);
    expect(got(a, b)).toEqual([]);
    expect(got(b, c)).toEqual([]);
    // Under a node the interval covers, which is not gone into: the cut
    // copy is the repeat's only one, and its range starts past its cut.
    const q = createProgram();
    q.place(seq(repeat(child(), { iterations: 0.5 }), hold(1), marker('z')), {
      at: 0,
    });
    const under = everyCopy(() => brief(q.markersBetween(a, 5)));
    expect(under).toEqual(['z@3']);
    for (const blockMin of [16, 0])
      expect(counting(blockMin, () => brief(q.markersBetween(a, 5)))).toEqual(
        under
      );
    expect(brief(q.markersBetween(2, 5))).toEqual(['m@2', 'z@3']);
    // And as the child of a repeat of three, which keeps it by marker:
    // the first copy's range starts past the cut and reaches z, and is
    // not covered.
    const r3 = createProgram();
    r3.place(
      repeat(
        seq(
          repeat(child(), { iterations: 0.5 }),
          hold(1),
          marker('z'),
          hold(8)
        ),
        { iterations: 3 }
      ),
      { at: 0 }
    );
    for (let i = 0; i < 2; i++) {
      const want = everyCopy(() => brief(r3.markersBetween(a, 40)));
      expect(want).toEqual(['z@3x3', 'm@13x2']);
      for (const blockMin of [16, 0])
        expect(
          counting(blockMin, () => brief(r3.markersBetween(a, 40)))
        ).toEqual(want);
    }
    expect(brief(r3.markersBetween(2, 40))).toEqual(['m@2x3', 'z@3x3']);
    // Mirrored: m is at 1 and the cut one double before it. Nothing pads
    // the range on the way to the reverse, whose own rounding keeps m.
    const mirrored = (k: number) => {
      const r = createProgram();
      r.place(
        par(
          repeat(reverse(par(marker('m'), hold(1))), { iterations: k }),
          hold(9)
        ),
        { at: 0 }
      );
      const want = everyCopy(() => brief(r.markersBetween(-1, 5)));
      for (const blockMin of [16, 0])
        expect(
          counting(blockMin, () => brief(r.markersBetween(-1, 5)))
        ).toEqual(want);
      return want;
    };
    expect(mirrored(prev(1))).toEqual(['m@1']);
    expect(mirrored(prev(prev(1)))).toEqual([]);
  });

  test('cuts within two doubles of a marker, nested', () => {
    // Every pair of cuts on a grid around the marker times, for a start
    // cut over a start cut, over a repeat and under one, and a repeat's
    // cut over a start cut.
    const around = (t: number) => {
      const out = [t];
      for (let i = 0, lo = t, hi = t; i < 2; i++)
        out.push((lo = prev(lo)), (hi = nextUp(hi)));
      return out;
    };
    const two = () => seq(hold(4), marker('m'), hold(4), marker('n'));
    const shapes: ((c1: number, c2: number) => Animation)[] = [
      (c1, c2) => at(-c1, at(-c2, two())),
      (c1, c2) => at(-c1, seq(hold(c2), at(-3, two()))),
      (c1, c2) =>
        at(
          -c1,
          repeat(seq(hold(c2), marker('m'), hold(2)), { iterations: 2.5 })
        ),
      (c1, c2) =>
        at(
          -c1,
          repeat(seq(hold(c2), marker('m'), hold(2)), {
            iterations: 3.5,
            yoyo: true,
          })
        ),
      (c1, c2) => repeat(at(-c2, two()), { iterations: c1 / 8 }),
      (c1, c2) =>
        repeat(at(-c2, two()), { iterations: 2 + c1 / 8, yoyo: true }),
      (c1, c2) => reverse(at(-c1, reverse(at(-c2, two())))),
    ];
    let reports = 0;
    for (const shape of shapes) {
      for (const c1 of [1, 2, 4, 5].flatMap(around)) {
        for (const c2 of [1, 3, 4].flatMap(around)) {
          for (const S of [0, 1000.1]) {
            const p = createProgram();
            p.place(par(shape(c1, c2), hold(50)), { at: S });
            const want = everyCopy(() => p.markersBetween(S - 1, S + 100));
            for (const blockMin of [16, 0]) {
              const got = counting(blockMin, () =>
                p.markersBetween(S - 1, S + 100)
              );
              expect(got, `${shape} ${c1} ${c2} ${S}`).toEqual(want);
            }
            reports += want.length;
          }
        }
      }
    }
    expect(reports).toBeGreaterThan(2000);
  }, 30_000);

  test('a counted marker keeps its precedence (§5.4.2)', () => {
    // The rank above the repeat.
    const p = createProgram();
    p.place(
      par(
        repeat(seq(hold(5), hold(5), marker('b')), { iterations: 20 }),
        seq(hold(10), marker('a'))
      ),
      { at: 0 }
    );
    // Under a reverse the first crossing is the last copy's.
    const n = marker('n');
    const m = marker('m');
    const q = createProgram();
    q.place(
      reverse(
        par(
          at(50, seq(hold(240), n)),
          repeat(seq(hold(10), m), { iterations: 30 })
        )
      ),
      { at: 0 }
    );
    for (const blockMin of [16, 0]) {
      expect(counting(blockMin, () => brief(p.markersBetween(0, 500)))).toEqual(
        ['b@10x20', 'a@10']
      );
      expect(counting(blockMin, () => brief(q.markersBetween(5, 500)))).toEqual(
        ['m@10x29', 'n@10']
      );
    }
    expect(everyCopy(() => brief(p.markersBetween(0, 500)))).toEqual([
      'b@10x20',
      'a@10',
    ]);
    expect(everyCopy(() => brief(q.markersBetween(5, 500)))).toEqual([
      'm@10x29',
      'n@10',
    ]);
  });

  test('the first crossing in walk order gives the precedence, across plain and reversed copies', () => {
    // At 2^57 a double is 32 ms: copies 1 to 4 of the yoyo repeat have m
    // at one time, at local times 17, 23, 37 and 43. Copy 1 is first, and
    // at 17 the repeat is still below the two children starting at 20; at
    // 23 it is above them. z, at local time 25, is at the same double.
    // With 200 copies the repeat is too large to be walked in order where
    // the tally keeps the way up: counted, its copies are taken by kind,
    // copy 2 before copy 1.
    const S = 2 ** 57;
    for (const iterations of [6, 200]) {
      const p = createProgram();
      p.place(
        par(
          repeat(seq(hold(3), marker('m'), hold(7)), {
            iterations,
            yoyo: true,
          }),
          at(20, seq(hold(5), marker('z'))),
          at(20, hold(1))
        ),
        { at: S }
      );
      const want = everyCopy(() => p.markersBetween(S, S + 32));
      expect(want.map((r) => [r.name, r.count, r.time])).toEqual([
        ['z', 1, S + 32],
        ['m', 4, S + 32],
      ]);
      for (const blockMin of [16, 0])
        expect(counting(blockMin, () => p.markersBetween(S, S + 32))).toEqual(
          want
        );
    }
  });

  test('under a warp, the first crossing in walk order gives the precedence', () => {
    // The yoyo above, in a warp that changes no time: copies 1 to 4 have m
    // at one double, and of the four it is copy 1's that counts, below
    // the two children that start at 20.
    const S = 2 ** 57;
    const child = () =>
      par(
        repeat(seq(hold(3), marker('m'), hold(7)), {
          iterations: 6,
          yoyo: true,
        }),
        at(20, seq(hold(5), marker('z'))),
        at(20, hold(1))
      );
    const p = createProgram();
    p.place(warp(child(), child().duration, 'linear'), { at: S });
    const want = everyCopy(() => p.markersBetween(S, S + 32));
    expect(want.map((r) => [r.name, r.count, r.time])).toEqual([
      ['z', 1, S + 32],
      ['m', 4, S + 32],
    ]);
    for (const blockMin of [16, 0])
      expect(counting(blockMin, () => p.markersBetween(S, S + 32))).toEqual(
        want
      );
  });

  test('under a warp, the precedence above it is at the warped time', () => {
    // m is at 30 through the warp, where z is. There the warp, which
    // started first, is below the two children that started at 20; at 0,
    // m's time in its own node, it would be above them.
    const p = createProgram();
    p.place(
      par(
        warp(seq(hold(30), marker('m'), hold(10)), 40, 'linear'),
        at(20, seq(hold(10), marker('z'))),
        at(20, hold(1))
      ),
      { at: 0 }
    );
    const want = everyCopy(() => brief(p.markersBetween(0, 40)));
    expect(want).toEqual(['m@30', 'z@30']);
    for (const blockMin of [16, 0])
      expect(counting(blockMin, () => brief(p.markersBetween(0, 40)))).toEqual(
        want
      );
  });

  test('the precedence of a first crossing in a late copy is found without the copies before it', () => {
    // Reversed, the first crossing is in the last copies of 10^9. a and b
    // tie, so their order is asked for.
    const p = createProgram();
    p.place(
      reverse(
        repeat(
          par(seq(hold(10), marker('a')), seq(hold(4), hold(6), marker('b'))),
          { iterations: 1e9, gap: 1 }
        )
      ),
      { at: 0 }
    );
    const { visits, got } = visiting(() => brief(p.markersBetween(5, 1e9)));
    expect(visits).toBeLessThan(40);
    expect(got).toEqual(['a@11x90909090', 'b@11x90909090']);
    const few = everyCopy(() => brief(p.markersBetween(5, 500)));
    expect(few).toEqual(['a@11x45', 'b@11x45']);
    expect(counting(0, () => brief(p.markersBetween(5, 500)))).toEqual(few);
  });

  test('copies whose times fall and round to one double: a second report keeps the precedence', () => {
    // Under a reverse the times fall along the copies, so the last copy of
    // a run has the least ones, and copies before it, with other starts,
    // round to the same: the first of those in walk order ranks the tie,
    // which a sibling's start among the copies' times can decide. The
    // first report searches; the second keeps the way up from the tally.
    const show = (ms: MarkerReport[]) =>
      ms.map((m) => `${m.name}x${m.count}@${m.time}`);
    const over = (name: string) => {
      const a = repeat(seq(hold(0.1), marker(name)), {
        iterations: 4,
        gap: 0.3,
      });
      return at(-a.duration, a);
    };
    const twice = (
      place: () => ReturnType<typeof createProgram>,
      a: number,
      b: number
    ) => {
      const want = everyCopy(() => show(place().markersBetween(a, b)));
      for (const ways of [null, true, false]) {
        walkTuning.ways = ways;
        try {
          const p = place();
          for (let i = 0; i < 3; i++)
            expect(show(p.markersBetween(a, b)), `${ways} ${i}`).toEqual(want);
        } finally {
          walkTuning.ways = null;
        }
      }
      return want;
    };
    // Sol: 1,000 copies 2^-63 apart, and z among their times.
    const p63 = 2 ** -63;
    const sol = twice(
      () => {
        const p = createProgram();
        const a = repeat(par(hold(0), hold(0), marker('a'), over('b')), {
          iterations: 1000,
          gap: p63,
        });
        p.place(
          reverse(
            par(
              a,
              seq(hold(900 * p63), marker('z')),
              at(750 * p63, hold(0)),
              hold(1)
            )
          ),
          { at: 0 }
        );
        return p;
      },
      -nextUp(nextUp(-1)),
      1
    );
    expect(sol.map((s) => s.split('@')[0])).toEqual(['zx1', 'ax1000']);
    // Astra: 40 copies 2^-60 apart, placed at 1/64.
    const g = 2 ** -60;
    const S = 1 / 64;
    const astra = twice(
      () => {
        const p = createProgram();
        const r = repeat(par(marker('m'), over('x')), {
          iterations: 40,
          gap: g,
        });
        p.place(reverse(par(r, at(38 * g, marker('z')))), { at: S });
        return p;
      },
      S - 16 * g,
      S + 80 * g
    );
    expect(astra.map((s) => s.split('@')[0])).toEqual(['zx1', 'mx40']);
    // Opus's grid: a reversed run of 4,000 copies 2^-100 apart placed where
    // a double spans 2^-92, with z at a time among theirs, before or after
    // them, and intervals that start a double before it.
    const gap = 2 ** -100;
    const K = 4000;
    const unit = () => par(marker('a'), over('b'));
    const D = repeat(unit(), { iterations: K, gap }).duration;
    for (const place of [2 ** -40, 3 * 2 ** -41])
      for (const frac of [0.3, 0.71])
        for (const zFirst of [true, false])
          for (const dc of [-1, 0, 2]) {
            const c = D - Math.floor(K * frac) * gap + dc * gap;
            const T0 = place + c;
            const tree = () => {
              const R = reverse(repeat(unit(), { iterations: K, gap }));
              const z = at(c, marker('z'));
              return zFirst ? par(z, R) : par(R, z);
            };
            for (const [a, b] of [
              [prev(T0), T0 + 600 * gap],
              [prev(T0), nextUp(nextUp(T0))],
            ] as const)
              twice(
                () => {
                  const p = createProgram();
                  p.place(tree(), { at: place });
                  return p;
                },
                a,
                b
              );
          }
  });
});

describe('markers at extreme times (§5.8 "Several crossings.")', () => {
  afterEach(() => {
    walkTuning.blockMin = 16;
    walkTuning.everyCopy = false;
  });

  test('a loop at 1e15, 1e20 and 1e30: a seek and a frame, in export and live', async () => {
    const anim = () => loop(seq(hold(10), marker('m')));
    // Copy i's marker, with the index as the double nearest to it.
    const time = (i: bigint) => Number(i) * 10 + 10;
    for (const t of [1e15, 1e20, 1e30]) {
      const t1 = t === 1e15 ? t + 16.7 : nextUp(t);
      const p = createProgram();
      p.place(anim(), { at: 0 });
      const seek = visiting(() => p.markersBetween(0, t));
      // With the entries of the lists it reads.
      expect(seek.visits).toBeLessThan(15);
      // A count past 2^53 is the double nearest to it.
      expect(seek.got[0]!.count).toBe(Number(least((i) => time(i) > t)));
      expect(seek.got[0]!.time).toBe(10);
      const frame = visiting(() => p.markersBetween(t, t1));
      expect(frame.visits).toBeLessThan(20);
      expect(total(frame.got)).toBe(crossed(time, t, t1));
      // Live: a first frame at t, then one at t1.
      const clock = new FakeClock();
      const player = createPlayer({ clock });
      const seen: MarkerReport[] = [];
      player.on('marker', (r) => seen.push(r));
      player.play(anim());
      await flush();
      walkTuning.visits = 0;
      for (const at of [t, t1]) {
        clock.advance(at);
        clock.tick(at);
        await flush();
      }
      expect(walkTuning.visits).toBeLessThan(30);
      player.dispose();
      // From the placement's start, included, to t1.
      expect(total(seen)).toBe(Number(least((i) => time(i) > t1)));
    }
  });

  test('copies an end of the interval falls in are not walked one by one', () => {
    // The copies starting at the double before the interval reach the
    // marker at 0 and not the one at 10: about one copy per ten ulps.
    const p = createProgram();
    p.place(loop(seq(marker('a'), hold(10), marker('b'))), { at: 0 });
    for (const t of [1e21, 1e22, 1e23, 1e24, 1e30, 1e300]) {
      const t1 = nextUp(nextUp(t));
      const { visits, got } = visiting(() => p.markersBetween(t, t1));
      expect(visits, String(t)).toBeLessThan(25);
      // Copy i's marker at y, and the first one past t.
      const want = (name: string, y: number) => {
        const time = (i: bigint) => Number(i) * 10 + y;
        const first = least((i) => time(i) > t);
        return [name, Number(least((i) => time(i) > t1) - first), time(first)];
      };
      expect(got.map((m) => [m.name, m.count, m.time])).toEqual([
        want('a', 0),
        want('b', 10),
      ]);
      expect(got[0]!.count).toBeGreaterThan(1000);
    }
  });

  test('nested repeats cost about their depth', () => {
    // 12 levels of yoyo repeats in a yoyo loop, markers at both ends of
    // the innermost period, two ulps past 1e30. Walking the small repeats
    // copy by copy visits 2^12 or 20^12 leaves per copy of the loop.
    for (const copies of [2, 20]) {
      let a = seq(marker('start'), hold(10), marker('end'));
      for (let i = 0; i < 12; i++)
        a = repeat(a, { iterations: copies, yoyo: true });
      const period = a.duration;
      expect(period).toBe(10 * copies ** 12);
      const p = createProgram();
      p.place(loop(a, { yoyo: true }), { at: 0 });
      const t1 = nextUp(1e30);
      const t2 = nextUp(t1);
      // The first report walks each level once more, for what it keeps.
      const first = visiting(() => p.markersBetween(1e30, t2));
      expect(first.visits).toBeLessThan(copies === 2 ? 220 : 800);
      const { visits, got } = visiting(() => p.markersBetween(1e30, t2));
      expect(visits).toBeLessThan(copies === 2 ? 80 : 800);
      expect(got).toEqual(first.got);
      expect(counting(0, () => p.markersBetween(1e30, t2))).toEqual(got);
      // The two ulps, one at a time.
      const pieces = [p.markersBetween(1e30, t1), p.markersBetween(t1, t2)];
      for (const [n, name] of ['start', 'end'].entries()) {
        expect(got[n]!.name).toBe(name);
        expect(got[n]!.count).toBeGreaterThan(1e12);
        expect(
          pieces.flat().reduce((c, m) => c + (m.name === name ? m.count : 0), 0)
        ).toBe(got[n]!.count);
      }
      if (copies === 2) {
        // The period is far below an ulp: every marker of a copy of the
        // loop is at the copy's start, in doubles.
        const start = (i: bigint) => Number(i) * period;
        const loops = crossed(start, 1e30, t2);
        const at = start(least((i) => start(i) > 1e30));
        expect(got.map((m) => [m.name, m.count, m.time])).toEqual([
          ['start', loops * 2 ** 12, at],
          ['end', loops * 2 ** 12, at],
        ]);
      }
      // And a frame at an ordinary time, as the walk of every copy reports.
      const near = visiting(() => p.markersBetween(1e6, 1e6 + 16.7));
      expect(near.visits).toBeLessThan(150);
      expect(near.got).toEqual(
        everyCopy(() => p.markersBetween(1e6, 1e6 + 16.7))
      );
    }
  });

  test('20 copies a level, 11 levels deep: the exact count', () => {
    // The innermost marker's times in the loop's child are whole numbers
    // below 2^53: 10(n + 1) for n below 20^11, or with yoyo 10 + 20n
    // twice each. A copy of the loop adds its start, in doubles.
    const depth = 11;
    const d0 = 10 * 20 ** depth;
    for (const yoyo of [false, true]) {
      let a = seq(hold(10), marker('m'));
      for (let i = 0; i < depth; i++) a = repeat(a, { iterations: 20, yoyo });
      const p = createProgram();
      p.place(loop(a), { at: 0 });
      const value = (n: bigint) =>
        yoyo ? 10 + 20 * Number(n) : 10 * (Number(n) + 1);
      const values = yoyo ? 20n ** BigInt(depth) / 2n : 20n ** BigInt(depth);
      /** How many values n have `start + value(n)` at or below t. */
      const upTo = (start: number, t: number) => {
        let lo = 0n;
        let hi = values;
        while (lo < hi) {
          const mid = (lo + hi) / 2n;
          if (start + value(mid) > t) hi = mid;
          else lo = mid + 1n;
        }
        return lo;
      };
      for (const [lo, hi] of [
        [1e30, nextUp(nextUp(1e30))],
        [3e18, 3e18 + 5000],
        [1e13, 1e13 + 1e9],
        [0, 1e13],
      ] as const) {
        let want = 0n;
        let first = Infinity;
        // The copies of the loop that can reach the interval, by start.
        const start = (j: bigint) => Number(j) * d0;
        let j = least((n) => start(n) + d0 > lo);
        const end = least((n) => start(n) > hi);
        while (j < end) {
          const s = start(j);
          const next = least((n) => start(n) > s);
          const from = upTo(s, lo);
          const to = upTo(s, hi);
          if (to > from) {
            want += (to - from) * (yoyo ? 2n : 1n) * (next - j);
            first = Math.min(first, s + value(from));
          }
          j = next;
        }
        const { visits, got } = visiting(() => p.markersBetween(lo, hi));
        expect(visits).toBeLessThan(600);
        expect(got.map((m) => [m.name, m.count, m.time])).toEqual([
          ['m', Number(want), first],
        ]);
        expect(counting(0, () => p.markersBetween(lo, hi))).toEqual(got);
      }
    }
  });

  test('a start cut over a long repeat: the copies it removes are not visited', () => {
    // 100 ms of 1 ms copies are left of 10^8 (or 10^9), reversed, in a loop.
    for (const n of [1e8, 1e9]) {
      const p = createProgram();
      p.place(
        loop(
          reverse(
            at(-(n - 100), repeat(seq(marker('m'), hold(1)), { iterations: n }))
          )
        ),
        { at: 0 }
      );
      const { visits, got } = visiting(() => p.markersBetween(5e7, 5e7 + 2000));
      expect(visits).toBeLessThan(30);
      expect(brief(got)).toEqual(['m@50000001x2000']);
      expect(got).toEqual(everyCopy(() => p.markersBetween(5e7, 5e7 + 2000)));
    }
    // Under a cut above as well: 10^7 of the cut child, cut at half. The
    // copy starting at the cut keeps its first marker, at 0.
    const cutChild = (n: number) =>
      at(-(n - 100), repeat(seq(marker('m'), hold(1)), { iterations: n }));
    const p = createProgram();
    p.place(
      repeat(repeat(cutChild(1e8), { iterations: 1e7 }), { iterations: 1.5 }),
      { at: 0 }
    );
    const { visits, got } = visiting(() => p.markersBetween(-1, 2e9));
    expect(visits).toBeLessThan(50);
    expect(brief(got)).toEqual(['m@0x1500000001']);
    // The same shape at a size the walk of every copy can do.
    const q = createProgram();
    q.place(
      repeat(repeat(cutChild(1e4), { iterations: 30 }), { iterations: 1.5 }),
      { at: 0 }
    );
    const small = everyCopy(() => brief(q.markersBetween(-1, 1e4)));
    expect(small).toEqual(['m@0x4501']);
    expect(counting(0, () => brief(q.markersBetween(-1, 1e4)))).toEqual(small);
  });

  test('a cut at 5e30 in 10^28 copies: the copies at the double past it', () => {
    // The outer repeat's last copy starts at 4e30 and is cut at 1e30 of its
    // own time, inside 10^28 copies of 200 ms, about 7·10^11 to a double.
    // Past 2^53 copies every copy is taken, decided by its own range: the
    // ones starting at the double after the cut keep their first marker,
    // at 0, which the range rounded outward still holds.
    const D = 1e28 * 200;
    const cut = (2.5 - 3 + 1) * D;
    const p = createProgram();
    p.place(
      seq(
        repeat(
          repeat(repeat(seq(marker('a'), hold(10)), { iterations: 20 }), {
            iterations: 1e28,
          }),
          { iterations: 2.5 }
        ),
        hold(1e30)
      ),
      { at: 0 }
    );
    /** How many copies of the middle repeat start at or before `x`. */
    const upTo = (x: number) => least((i) => Number(i) * 200 > x);
    const whole = upTo(cut);
    const after = upTo(nextUp(cut)) - whole;
    expect(Number(after)).toBeGreaterThan(1e11);
    const want = (a: number, b: number) => {
      const in20 = (t: number) => {
        const n = least((i) => 2 * D + Number(i) * 200 > t);
        return n < whole ? n : whole;
      };
      const t = 2 * D + nextUp(cut);
      return (
        20 * Number(in20(b) - in20(a)) + (t > a && t <= b ? Number(after) : 0)
      );
    };
    let a = 2 * D + cut;
    for (let i = 0; i < 4; i++) a = prev(a);
    const cuts = [a];
    for (let i = 0; i < 8; i++) cuts.push(nextUp(cuts.at(-1)!));
    const { visits, got } = visiting(() => p.markersBetween(a, cuts.at(-1)!));
    expect(visits).toBeLessThan(60);
    expect(total(got)).toBe(want(a, cuts.at(-1)!));
    for (let i = 1; i < cuts.length; i++)
      expect(total(p.markersBetween(cuts[i - 1]!, cuts[i]!)), String(i)).toBe(
        want(cuts[i - 1]!, cuts[i]!)
      );
  });

  test(
    'pieces of an interval add up to it, at 1e17 to 1e30',
    () => {
      const trees: (() => Animation)[] = [
        () => loop(seq(hold(10), marker('m'))),
        () =>
          loop(seq(hold(3), marker('a'), hold(7), marker('b')), { yoyo: true }),
        () =>
          loop(seq(hold(3), marker('a'), hold(4.5), marker('b')), {
            gap: 1 / 3,
          }),
        () =>
          loop(
            repeat(seq(hold(3), marker('a'), hold(7), marker('b')), {
              iterations: 7.5,
              yoyo: true,
            })
          ),
        () =>
          loop(
            repeat(
              repeat(seq(hold(2), marker('a'), hold(1)), {
                iterations: 4.25,
                yoyo: true,
              }),
              { iterations: 3, gap: 0.5 }
            )
          ),
        () => loop(reverse(seq(hold(2), marker('a'), hold(6), marker('b')))),
        () => loop(speed(seq(hold(2), marker('a'), hold(8)), 1.7)),
        // A cut last copy over a huge yoyo repeat, a reverse, a start cut.
        () =>
          repeat(
            repeat(seq(hold(10), marker('a'), hold(1)), {
              iterations: 1e29,
              yoyo: true,
            }),
            { iterations: 2.5 }
          ),
        () =>
          reverse(
            repeat(seq(hold(2), marker('a'), hold(8)), { iterations: 2e29 })
          ),
        () =>
          seq(
            hold(5),
            at(
              -3,
              repeat(seq(hold(1), marker('a'), hold(9)), { iterations: 2e29 })
            )
          ),
      ];
      const rnd = rng(7);
      let crossings = 0n;
      for (const tree of trees) {
        const p = createProgram();
        p.place(tree(), { at: 0 });
        for (const scale of [1e17, 1e18, 1e20, 1e24, 1e30]) {
          for (let trial = 0; trial < 3 * N; trial++) {
            const a = scale * (1 + rnd());
            const cuts = [a];
            for (let w = 1 + Math.floor(rnd() * 12); w > 0;) {
              let x = cuts.at(-1)!;
              for (let k = 1 + Math.floor(rnd() * 3); k > 0 && w > 0; k--, w--)
                x = nextUp(x);
              cuts.push(x);
            }
            const sum = new Map<string, { count: bigint; time: number }>();
            for (let i = 1; i < cuts.length; i++) {
              for (const m of p.markersBetween(cuts[i - 1]!, cuts[i]!)) {
                const s = sum.get(m.name);
                if (!s)
                  sum.set(m.name, { count: BigInt(m.count), time: m.time });
                else s.count += BigInt(m.count);
              }
            }
            const whole = p.markersBetween(a, cuts.at(-1)!);
            expect(
              whole.map((m) => [m.name, BigInt(m.count), m.time]),
              `${tree} from ${a}`
            ).toEqual([...sum].map(([name, s]) => [name, s.count, s.time]));
            for (const m of whole) crossings += BigInt(m.count);
          }
        }
      }
      expect(crossings > 10n ** 15n).toBe(true);
    },
    30_000 * N
  );

  /**
   * One copy of `child` in a repeat, starting at `start`, as an animation
   * of duration `d` that passes the same ranges down and maps the same
   * times up: `at()` for a copy that is not reversed, and for a reversed
   * one a `reverse()` of the child padded to `start + child.duration`.
   * Null where no hold pads to that.
   */
  function oneCopy(
    child: () => Animation,
    start: number,
    reversed: boolean,
    d: number
  ): Animation | null {
    const rest = d === Infinity ? loop(hold(1)) : hold(d);
    if (!reversed) return par(at(start, child()), rest);
    const c = child();
    const k = start + c.duration;
    let h = k - c.duration;
    for (let i = 0; i < 4 && c.duration + h !== k; i++)
      h = c.duration + h < k ? nextUp(h) : prev(h);
    if (c.duration + h !== k) return null;
    return par(reverse(seq(c, hold(h))), rest);
  }

  test(
    'fuzz: past 2^53 copies, the sum of walking every copy near the interval',
    () => {
      // A repeat of 10^15 to 10^25 copies, or a loop, asked about a few
      // doubles at 1e17 to 1e30. What it reports must be the sum, over the
      // copies near the interval, of what the walk of every copy reports
      // for that one copy in the repeat's place.
      const rnd = rng(0xabcdef);
      const pick = picker(rnd);
      let trees = 0;
      let crossings = 0n;
      for (let run = 0; run < 40 * N; run++) {
        const seed = Math.floor(rnd() * 2 ** 31);
        // No warp: its copies are walked one by one at any time.
        const child = () => {
          const r = rng(seed);
          return anyTree(r, 1 + Math.floor(r() * 2), { n: 0 }, false);
        };
        const gap = pick([0, 0, 1, 0.1, 5, 1 / 3]);
        const yoyo = rnd() < 0.5;
        const k = pick([Infinity, Infinity, 2 ** 53 + 2, 1e18, 1e25, 3e16]);
        let d: number;
        let p: number;
        let huge: () => Animation;
        try {
          d = child().duration;
          p = d + gap;
          if (!(p > 0.05)) continue;
          huge = () =>
            k === Infinity
              ? loop(child(), { yoyo, gap })
              : repeat(child(), { iterations: k, yoyo, gap });
          huge();
        } catch {
          continue;
        }
        // What sits above it, and where its time 0 is in the program's.
        const o = pick([0, 3, -3, 0.3, 1e6]);
        const f = pick([1, 1, 0.5, 3]);
        const lead = pick([0, 0, 7.7]);
        const above = (x: Animation) => seq(hold(lead), speed(at(o, x), f));
        const D = huge().duration;
        // Inside the repeat, away from its cut copy.
        const scale = pick([1e17, 1e18, 1e20, 1e25, 1e30]) * (0.3 + rnd());
        const T0 =
          D === Infinity ? scale : Math.min(scale, (D / f) * 0.4 * rnd());
        const cuts = [T0];
        for (let i = 3 + Math.floor(rnd() * 4); i > 0; i--) {
          let t = cuts.at(-1)!;
          for (let n = 1 + Math.floor(rnd() * 3); n > 0; n--) t = nextUp(t);
          cuts.push(t);
        }
        const program = createProgram();
        program.place(above(huge()), { at: 0 });
        const a = cuts[0]!;
        const b = cuts.at(-1)!;
        // The copies whose start is near the interval, in the repeat's time.
        const local = (t: number) => (t - lead) * f - o;
        const ulp = nextUp(local(b)) - local(b);
        const from = local(a) - d - 64 * ulp - 4 * p;
        const to = local(b) + 64 * ulp + 4 * p;
        const start = (i: bigint) => Number(i) * p;
        let i = least((n) => start(n) >= from);
        const end = least((n) => start(n) > to);
        const copies: [number, boolean, bigint][] = [];
        let groups = 0;
        while (i < end && groups++ < 400) {
          const s = start(i);
          const next = least((n) => start(n) > s);
          const stop = next < end ? next : end;
          const odd = yoyo ? (stop - i + (i & 1n)) / 2n : 0n;
          if (stop - i > odd) copies.push([s, false, stop - i - odd]);
          if (odd > 0n) copies.push([s, true, odd]);
          i = stop;
        }
        if (i < end) continue;
        const each = copies.map(([s, reversed, size]) => {
          const one = oneCopy(child, s, reversed, D);
          if (!one) return null;
          const q = createProgram();
          q.place(above(one), { at: 0 });
          return { q, size };
        });
        if (each.includes(null)) continue;
        trees++;
        const intervals = cuts.map((x, n) => [x, cuts[n + 1] ?? x] as const);
        intervals.push([a, b]);
        for (const [x, y] of intervals) {
          if (!(x < y)) continue;
          const want = new Map<string, { count: bigint; time: number }>();
          for (const e of each) {
            for (const m of everyCopy(() => e!.q.markersBetween(x, y))) {
              const w = want.get(m.name);
              const count = BigInt(m.count) * e!.size;
              if (!w) want.set(m.name, { count, time: m.time });
              else {
                w.count += count;
                w.time = Math.min(w.time, m.time);
              }
            }
          }
          for (const blockMin of [16, 0]) {
            const got = new Map<string, { count: bigint; time: number }>();
            for (const m of counting(blockMin, () =>
              program.markersBetween(x, y)
            )) {
              const g = got.get(m.name);
              if (!g) got.set(m.name, { count: BigInt(m.count), time: m.time });
              else {
                g.count += BigInt(m.count);
                g.time = Math.min(g.time, m.time);
              }
            }
            const shown = (m: Map<string, { count: bigint; time: number }>) =>
              [...m]
                .sort(([n1], [n2]) => (n1 < n2 ? -1 : 1))
                // A count past 2^53 is reported as the double nearest to it.
                .map(([name, v]) => [name, Number(v.count), v.time]);
            expect(
              shown(got),
              `run ${run} (${x}, ${y}] at ${blockMin}`
            ).toEqual(shown(want));
          }
          for (const w of want.values()) crossings += w.count;
        }
      }
      expect(trees).toBeGreaterThan(15 * N);
      expect(crossings > 10n ** 6n).toBe(true);
    },
    30_000 * N
  );

  test(
    'past 2^53 copies over a child that is not summed: every copy that starts where a copy of the window starts, in every report',
    () => {
      // 2.6 s alone, 5.2 s in a full run on a loaded machine (issue 1, item
      // 218): the default 5 s is not enough.
      // Astra: a warp whose bound before its child is walked overflows
      // (D + D - D) leaves the loop's child not summed, so the copies of the
      // window are walked; their ends are doubles 4 apart at 2^54, and the
      // copies 2^54 + 3, + 4 and + 5 all start at 2^54 + 4. The first report
      // took the indexes of the window alone (2), and once the warp was
      // walked the child was summed and the second took every copy (3).
      const counts = (ms: MarkerReport[]) =>
        ms.map((m) => [m.name, m.count, m.time]);
      const D = 2 ** 1023;
      const body = (a: number) =>
        seq(hold(D * a), marker('m'), hold(D * (1 - a)));
      // A marker a start cut drops, mapped to -Infinity: not summed for good.
      const dropped = () =>
        speed(at(-3, seq(hold(1), marker('x'), hold(2))), 1e-308);
      const t = 2 ** 54;
      const p = createProgram();
      p.place(loop(speed(warp(body(1), D, 'linear'), D)), { at: 0 });
      for (let i = 0; i < 3; i++)
        expect(counts(p.markersBetween(t, nextUp(t)))).toEqual([
          ['m', 3, t + 4],
        ]);
      const q = createProgram();
      q.place(loop(speed(par(body(1), dropped()), D)), { at: 0 });
      for (let i = 0; i < 3; i++)
        expect(counts(q.markersBetween(t, nextUp(t)))).toEqual([
          ['m', 3, t + 4],
        ]);
      // Whether the window or every copy is taken is decided by the tree: a
      // marker 7e13 past its copy (a rounding past a start cut, taken far by
      // a speed of 2^-100) is outside the window, and the warp over it, not
      // summed for the dropped marker until walked, is walked in the first
      // report; every copy would find it in the second.
      const over = (name: string) => {
        const c = repeat(seq(hold(0.1), marker(name)), {
          iterations: 4,
          gap: 0.3,
        });
        return at(-c.duration, c);
      };
      const r = createProgram();
      const inner = par(
        seq(hold(1), marker('m')),
        speed(over('f'), 2 ** -100),
        dropped()
      );
      r.place(loop(warp(inner, 1, 'linear')), { at: 0 });
      for (let i = 0; i < 3; i++)
        expect(counts(r.markersBetween(t, nextUp(t)))).toEqual([
          ['m', 3, t + 4],
        ]);
      // Against copy i's time as §5.8 rounds it, fl(fl(i) * p + a), with the
      // warp, with the dropped marker, with both and with neither, the first
      // report of a new program and the ones after it, three ways each.
      const rnd = rng(0x5eed53);
      const pick = picker(rnd);
      let crossed = 0;
      for (let run = 0; run < 25 * N; run++) {
        const a = pick([1, 0.5, 0.25, 0.75, 1 / 3, 0]);
        const gap = pick([0, 0.5, 1 / 3, 2]);
        const kind = pick(['warp', 'dropped', 'both', 'plain']);
        const child = () =>
          kind === 'warp'
            ? warp(body(a), D, 'linear')
            : kind === 'dropped'
              ? par(body(a), dropped())
              : kind === 'both'
                ? par(warp(body(a), D, 'linear'), dropped())
                : body(a);
        const per = speed(child(), D).duration + gap;
        const u = (D * a) / D;
        let lo =
          pick([2 ** 54, 2 ** 55, 3 * 2 ** 54, 2 ** 60, 2 ** 70]) *
          pick([1, 1 + rnd()]);
        // An interval that starts a few doubles lower takes copies that
        // share the window's first start.
        for (let k = pick([0, 0, 1, 2, 3]); k > 0; k--) lo = -nextUp(-lo);
        let hi = lo;
        for (let k = pick([1, 2, 3]); k > 0; k--) hi = nextUp(hi);
        const ulp = nextUp(lo) - lo;
        const mid = BigInt(Math.floor(lo / per));
        const width = BigInt(Math.ceil((12 * ulp) / per) + 8);
        let count = 0;
        let first = Infinity;
        for (let i = mid - width; i <= mid + width; i++) {
          const time = Number(i) * per + u;
          if (i >= 0n && time > lo && time <= hi) {
            count++;
            first = Math.min(first, time);
          }
        }
        const want = count > 0 ? [['m', count, first]] : [];
        crossed += count;
        const z = createProgram();
        z.place(loop(speed(child(), D), { gap }), { at: 0 });
        const label = `${kind} a=${a} gap=${gap} (${lo}, ${hi}]`;
        expect(counts(z.markersBetween(lo, hi)), label).toEqual(want);
        for (const blockMin of [16, 0])
          expect(
            counts(counting(blockMin, () => z.markersBetween(lo, hi))),
            label
          ).toEqual(want);
      }
      expect(crossed).toBeGreaterThan(100 * N);
    },
    30_000 * N
  );

  test('past 2^53 over a child that is not summed: the window is found by the copies’ starts, never by a quotient', () => {
    // Astra, Sol: a marker beside one a start cut drops and a speed maps
    // to -Infinity, so the child is never summed, in a loop of copies a
    // period of a few doubles apart.
    const counts = (ms: MarkerReport[]) =>
      ms.map((m) => [m.name, m.count, m.time]);
    const A = 2 ** 56;
    const child = () =>
      par(marker('m'), speed(at(-A, seq(marker('x'), hold(A))), 2 ** -1022));
    // Each report three times on one program, the first on a new one, and
    // with the way up kept everywhere and nowhere.
    const check = (
      tree: () => Animation,
      a: number,
      b: number,
      want: (string | number)[][]
    ) => {
      const label = `(${a}, ${b}]`;
      const p = createProgram();
      p.place(tree(), { at: 0 });
      for (let i = 0; i < 3; i++)
        expect(counts(p.markersBetween(a, b)), label).toEqual(want);
      expect(counts(counting(0, () => p.markersBetween(a, b))), label).toEqual(
        want
      );
    };
    // The copies 47058020596197836 to 47058020596197844 start at exactly 1,
    // but 1 / gap rounds to an index whose start is the double below: the
    // window by the quotient left them out (0, 7, 16 where 9, 7, 16 are
    // right). The marker's time is its copy's start, so the copies with a
    // start in (a, b] are the answer, and the starts are counted here by
    // search over the index.
    for (const gap of [49 * 2 ** -61, 3 * 2 ** -60, 7 * 2 ** -62, 2 ** -60]) {
      const tree = () => loop(child(), { gap });
      const start = (i: bigint) => Number(i) * gap;
      for (const e of [1, 2, 0.5, 4, 1.5, 3]) {
        for (const [a, b] of [
          [prev(e), e],
          [e, nextUp(e)],
          [prev(e), nextUp(e)],
          [prev(prev(e)), e],
          [e, nextUp(nextUp(e))],
        ] as const) {
          const n = crossed(start, a, b);
          const first = start(least((i) => start(i) > a));
          check(tree, a, b, n > 0 ? [['m', n, first]] : []);
        }
      }
    }
    // Where the quotient overflows and the time does not: the index is
    // past 2^1024, rounded to 53 bits (§5.8), so 2^970 + 2^971 + 1 indexes
    // round to 2^1024, whose copy starts at 4. The window's upper end was
    // unbounded and its search ran past every copy; its lower end
    // overflowed and found nothing.
    const huge = () => loop(child(), { gap: 2 ** -1022 });
    check(huge, prev(4), 4, [['m', 3 * 2 ** 970, 4]]);
    check(huge, 4, nextUp(4), [['m', 2 ** 972, nextUp(4)]]);
    // Sol: one denormal a copy, at 2^-49 and 2^-50.
    const gone = () =>
      loop(
        par(
          marker('m'),
          speed(at(-3, seq(hold(1), marker('gone'), hold(2))), 1e-308)
        ),
        { gap: Number.MIN_VALUE }
      );
    const t = 2 ** -49;
    check(gone, t, nextUp(t), [['m', 2 ** 973, nextUp(t)]]);
    check(gone, prev(t / 2), t / 2, [['m', 3 * 2 ** 970, t / 2]]);
    // Sol, Astra: copies 2^970 apart under a speed of 2^1023. The range is
    // rounded outward to the greatest double in the loop's time, so the
    // copy after the window's last starts at Infinity, and widening the
    // window to the copies that share its start searched without end. The
    // one crossing is copy 2^54 - 6's, the one index with that start.
    const edge = () => speed(loop(child(), { gap: 2 ** 970 }), 2 ** 1023);
    check(edge, 1.9999999999999991, 1.9999999999999993, [
      ['m', 1, ((2 ** 54 - 6) * 2 ** 970) / 2 ** 1023],
    ]);
    // Astra: in a repeat, not a loop, the copies after it all start at
    // Infinity, and they are taken. The last two copies of `inner` start
    // there; their range reaches a marker of `tail` about 2^1023 before
    // its start (one a rounding past a start cut, under speeds that
    // overflow it), whose time goes up to Infinity and then to the end of
    // the placement, which the fractional repeat outside makes finite.
    // Round 7 left them out of the window: [] where out x 2 is right (as
    // round 6 has it, and the last 128 copies walked one by one). In a
    // yoyo the reversed copies there are taken too: 9 and 7.
    const a = repeat(seq(hold(0.1), marker('out')), {
      iterations: 4,
      gap: 0.3,
    });
    const u = 2 ** 967;
    const capped = (yoyo: boolean) => () => {
      const tail = reverse(
        speed(speed(at(-a.duration, a), 2 ** -64), nextUp(2 ** -1011))
      );
      const inner = repeat(par(hold(2 * u), tail), {
        iterations: Number.MAX_VALUE / (7 * u),
        gap: 5 * u,
        yoyo,
      });
      return speed(repeat(inner, { iterations: 1 - 2 ** -53 }), 2 ** 1023);
    };
    const end = 1.9999999999999996;
    for (const [yoyo, from, want] of [
      [false, 1.9999999999999993, 2],
      [false, 1.999999999999999, 2],
      [true, 1.9999999999999993, 7],
      [true, 1.999999999999999, 9],
    ] as const)
      check(capped(yoyo), from, end, [['out', want, end]]);
    check(capped(false), 1.999999999999999, 1.9999999999999993, []);
  });
});

describe('periods and copy counts at the ends of the doubles (§5.8 "Several crossings.")', () => {
  afterEach(() => {
    walkTuning.blockMin = 16;
    walkTuning.everyCopy = false;
  });

  /** One report, by the walk of every copy and counted at 16 and at 0. */
  const threeWays = (
    p: ReturnType<typeof createProgram>,
    a: number,
    b: number
  ) => {
    const want = everyCopy(() => p.markersBetween(a, b));
    for (const blockMin of [16, 0])
      expect(
        counting(blockMin, () => p.markersBetween(a, b)),
        `(${a}, ${b}] at ${blockMin}`
      ).toEqual(want);
    return want;
  };

  test('a duration and a gap that are finite, and a period that is not', () => {
    // Copy 0 starts at 0 * Infinity, which is NaN, and so does its range:
    // nothing is in it.
    const d = 2 ** 1023;
    const p = createProgram();
    p.place(repeat(seq(marker('a'), hold(d)), { iterations: 0.5, gap: d }), {
      at: 0,
    });
    for (const hi of [1, d / 2, d, Infinity])
      expect(threeWays(p, -1, hi), String(hi)).toEqual([]);
    // Under a repeat, beside a marker that is found: 2 copies are walked
    // one by one and 20 are counted.
    const M = Number.MAX_VALUE;
    const beside = (iterations: number) => {
      const q = createProgram();
      const none = repeat(seq(marker('phantom'), hold(M)), {
        iterations: 0.5,
        gap: M,
      });
      q.place(repeat(par(marker('m'), speed(none, M)), { iterations }), {
        at: 0,
      });
      return q;
    };
    expect(brief(threeWays(beside(2), -1, 1))).toEqual(['m@0x2']);
    const q = beside(20);
    expect(brief(threeWays(q, -1, 10))).toEqual(['m@0x20']);
    expect(brief(threeWays(q, -1, 9))).toEqual(['m@0x19']);
    expect(brief(threeWays(q, 0, 9))).toEqual(['m@0.5x18']);
    expect(brief(threeWays(q, -1, Infinity))).toEqual(['m@0x20']);
    // With more copies than one the duration is infinite as well. Copy 1
    // starts at Infinity: its range holds no time a marker has.
    for (const yoyo of [false, true]) {
      const r = createProgram();
      r.place(
        par(
          seq(hold(3), marker('x')),
          repeat(seq(marker('a'), hold(M), marker('b')), {
            iterations: 3,
            gap: M,
            yoyo,
          })
        ),
        { at: 0 }
      );
      for (const [lo, hi] of [
        [-1, 1],
        [-1, 5],
        [2, M],
        [M / 2, M],
        [-1, Infinity],
      ] as const)
        expect(brief(threeWays(r, lo, hi)), `${lo} ${hi}`).toEqual(
          lo < 3 && hi >= 3 ? ['x@3'] : []
        );
    }
  });

  test('a period of a few denormals: the copies at one double, past 2^1024 of them', () => {
    // The copies that start near 1 have an index near 2^1074, which no
    // double holds. Copy i starts at the index rounded to 53 bits, times
    // the period, rounded once: what `Number(i) * period` is below 2^1024.
    const round53 = (x: bigint): bigint => {
      const bits = x.toString(2).length;
      if (bits <= 53) return x;
      const s = BigInt(bits - 53);
      let q = x >> s;
      const rest = x - (q << s);
      const half = 1n << (s - 1n);
      if (rest > half || (rest === half && (q & 1n) === 1n)) q++;
      return q << s;
    };
    /** n denormals, for n of 53 bits or fewer and zeros after them. */
    const denormals = (n: bigint): number => {
      let e = -1074;
      while (n > 0n && (n & 1n) === 0n) {
        n >>= 1n;
        e++;
      }
      return Number(n) * 2 ** Math.min(e, 0) * 2 ** Math.max(e, 0);
    };
    for (const k of [1n, 3n]) {
      const period = Number(k) * Number.MIN_VALUE;
      const p = createProgram();
      p.place(loop(seq(hold(period), marker('m'))), { at: 0 });
      // The marker is one period into its copy.
      const time = (i: bigint) => denormals(round53(round53(i) * k)) + period;
      // At 2^-50 the indexes have a bit under the 53 kept that the
      // rounding has to see: without it the count there is another.
      for (const a of [1, nextUp(1), prev(1), 0.75, 2 ** -900, 2 ** -50]) {
        const b = nextUp(a === prev(1) ? 1 : a);
        const first = least((i) => time(i) > a);
        const want = least((i) => time(i) > b) - first;
        for (const blockMin of [16, 0]) {
          const got = counting(blockMin, () => p.markersBetween(a, b));
          expect(
            got.map((m) => [m.name, m.count, m.time]),
            `${k} denormals, (${a}, ${b}] at ${blockMin}`
          ).toEqual(want > 0n ? [['m', Number(want), time(first)]] : []);
        }
        if (a === 1 && k === 1n) {
          // The indexes that round to (2^52 + 1) * 2^1022: the two that
          // are halfway round to the even neighbours.
          expect(want).toBe(2n ** 1022n - 1n);
          expect(Number(want)).toBe(2 ** 1022);
        }
      }
      // More crossings than a double holds.
      expect(p.markersBetween(1e300, nextUp(1e300))).toEqual([
        {
          name: 'm',
          data: undefined,
          time: nextUp(1e300),
          count: Infinity,
          skipped: false,
        },
      ]);
    }
  }, 30_000);

  test('the last copy of 10^18 is copy 10^18 - 1', () => {
    // As a double the last index is 10^18: one copy too many, were it
    // taken so. Each copy's three markers are 10 in, the period is 11 and
    // a third, and the repeat runs at three times the speed: its end is
    // just short of 3777777777777777778, where a double is 512.
    const copies = 10n ** 18n;
    const p = createProgram();
    p.place(
      speed(
        repeat(
          seq(hold(10), marker('m0'), marker('m1'), marker('m2'), hold(1)),
          { iterations: Number(copies), gap: 1 / 3 }
        ),
        3
      ),
      { at: 0 }
    );
    // Copy i's markers, with the index as the double nearest to it.
    const time = (i: bigint) => (Number(i) * (11 + 1 / 3) + 10) / 3;
    const upTo = (t: number) => {
      const n = least((i) => time(i) > t);
      return n < copies ? n : copies;
    };
    const cuts = [
      3777777777777776000, 3777777777777776600, 3777777777777777000,
      3777777777777778000, 3777777777777778700,
    ];
    const counts = cuts
      .slice(1)
      .map((b, i) => Number(upTo(b) - upTo(cuts[i]!)));
    expect(counts).toEqual([127, 256, 64, 0]);
    for (const blockMin of [16, 0])
      expect(
        counting(blockMin, () =>
          cuts
            .slice(1)
            .map((b, i) => p.markersBetween(cuts[i]!, b).map((m) => m.count))
        )
      ).toEqual(counts.map((n) => (n ? [n, n, n] : [])));
  });

  test('a window with no copy in it: none is taken past 2^53 either', () => {
    // 2^54 copies of a child cut to nothing but its last marker, 2^-110
    // apart. Over (prev(e), e] the window starts past the last copy.
    const e = Number.EPSILON;
    const child = () =>
      at(-1, repeat(seq(hold(0.1), marker('m')), { iterations: 4, gap: 0.2 }));
    const one = createProgram();
    one.place(par(child(), hold(1)), { at: 0 });
    expect(
      threeWays(one, prev(e), e).map((m) => [m.name, m.count, m.time])
    ).toEqual([['m', 1, e]]);
    const many = createProgram();
    many.place(
      par(repeat(child(), { iterations: 2 ** 54, gap: 2 ** -110 }), hold(1)),
      { at: 0 }
    );
    for (const blockMin of [16, 0]) {
      const count = (a: number, b: number) =>
        counting(blockMin, () =>
          many.markersBetween(a, b).map((m) => [m.name, m.count, m.time])
        );
      expect(count(prev(e), e)).toEqual([]);
      // From 0 the window starts at copy 0 and ends past 2^53: every copy
      // is taken, each decided by its own range.
      expect(count(0, e)).toEqual([['m', 33, e]]);
    }
  });

  test('a cut one denormal past a marker leaves it out', () => {
    // A yoyo's reversed copy, cut at half: of the child's time it keeps
    // what is from one denormal on. m is at 0 and n at two denormals, and
    // nothing pads the range on the way down to m.
    const den = Number.MIN_VALUE;
    const p = createProgram();
    p.place(
      repeat(par(marker('m'), seq(hold(2 * den), marker('n'))), {
        iterations: 1.5,
        yoyo: true,
      }),
      { at: 1 }
    );
    expect(threeWays(p, 0, 3).map((m) => [m.name, m.count, m.time])).toEqual([
      ['m', 1, 1],
      ['n', 2, 1],
    ]);
    // With whole copies before it the child is kept by marker, and the
    // cut copy must not be taken for one of them: its range starts a
    // denormal past m, the child's first marker, and is not covered from
    // below.
    const q = createProgram();
    q.place(
      repeat(par(marker('m'), seq(hold(2 * den), marker('n'))), {
        iterations: 3.5,
        yoyo: true,
      }),
      { at: 1 }
    );
    const want = [
      ['m', 3, 1],
      ['n', 4, 1],
    ];
    // Twice: the second time with the lists of the first there.
    for (let i = 0; i < 2; i++) {
      expect(threeWays(q, 0, 3).map((m) => [m.name, m.count, m.time])).toEqual(
        want
      );
    }
  });

  test('a reversed copy is reached down to its own bound', () => {
    // The copy that is reversed holds m at a quarter of a double from 0.
    const e = Number.EPSILON;
    const child = at(
      e,
      at(
        -e / 4,
        at(-1, repeat(seq(hold(0.1), marker('m')), { iterations: 4, gap: 0.2 }))
      )
    );
    const p = createProgram();
    p.place(repeat(child, { iterations: 2, yoyo: true }), { at: 0 });
    expect(
      threeWays(p, 0, e / 4).map((m) => [m.name, m.count, m.time])
    ).toEqual([['m', 1, e / 4]]);
  });

  test('a yoyo of a yoyo over a hold of 2^1023: a time that is Infinity - Infinity', () => {
    // The inner yoyo's reversed copy starts at 2^1023 and ends, in
    // doubles, at Infinity: its marker is at Infinity. The outer one's
    // reversed copy has that marker at Infinity - Infinity. A bound that
    // is NaN says nothing, and a node that may hold such a time is walked.
    const yoyos = (hold0: number, iterations: number) => {
      const y = (a: Animation) => repeat(a, { iterations, yoyo: true });
      return y(y(seq(hold(hold0), marker('m'))));
    };
    const placed = (child: Animation, copies: number) => {
      const p = createProgram();
      p.place(repeat(child, { iterations: copies, gap: 1 }), { at: 0 });
      return p;
    };
    const D = 2 ** 1023;
    const warped = placed(warp(yoyos(D, 1.25), 1, 'linear'), 20);
    expect(brief(threeWays(warped, -1, 30))).toEqual(['m@0.64x30']);
    expect(brief(threeWays(warped, -1, 39))).toEqual(['m@0.64x78']);
    const sped = placed(speed(yoyos(D, 1.25), D), 20);
    expect(brief(threeWays(sped, -1, 30))).toEqual(['m@1x12']);
    expect(brief(threeWays(sped, -1, 50.25))).toEqual(['m@1x58']);
    // The same with every duration well below the greatest double.
    const warped2 = placed(warp(yoyos(1e308, 1.05), 1, 'linear'), 25);
    expect(brief(threeWays(warped2, -1, 49))).toEqual(['m@0.907x98']);
    const sped2 = placed(speed(yoyos(1e308, 1.05), 1e308), 25);
    expect(brief(threeWays(sped2, -1, 51.5625))).toEqual(['m@1x73']);
    // In a loop, its copies walked one by one at any time: past 2^53 of
    // them too, where the walk of every copy does not end, the copies the
    // range reaches and one more each side.
    const looped = createProgram();
    looped.place(loop(speed(yoyos(D, 1.25), D), { gap: 1 }), { at: 0 });
    expect(brief(threeWays(looped, 1000.5, 1100.25))).toEqual([
      'm@1002.938x38',
    ]);
    expect(total(threeWays(looped, 1e9, 1e9 + 50))).toBe(19);
    const late = visiting(() => looped.markersBetween(1e17, 1e17 + 4096));
    expect(total(late.got)).toBeGreaterThan(1000);
    expect(total(late.got)).toBeLessThan(2000);
    expect(late.visits).toBeLessThan(20_000);
  });

  test(
    'fuzz: yoyos over a hold that overflows, under a warp and a speed',
    () => {
      const rnd = rng(0x0f10a7);
      const pick = picker(rnd);
      let trees = 0;
      let crossings = 0;
      for (let run = 0; run < 150 * N; run++) {
        const D = pick([2 ** 1023, 1e308, 2 ** 1022, 3e307]);
        let anim: Animation;
        try {
          let c: Animation =
            rnd() < 0.7
              ? seq(hold(D), marker('m'))
              : seq(marker('a'), hold(D), marker('m'));
          for (let n = 1 + Math.floor(rnd() * 3); n > 0; n--) {
            c = repeat(c, {
              iterations: pick([1.25, 1.05, 1.5, 2, 0.75, 1.75, 2.25]),
              yoyo: rnd() < 0.8,
              gap: pick([0, 0, 0, D / 8]),
            });
          }
          const child =
            rnd() < 0.5
              ? warp(c, pick([1, 3]), pick(['linear', 'inOutQuad']))
              : speed(c, D * pick([1, 0.5, 2]));
          const roll = rnd();
          if (roll < 0.6) {
            anim = repeat(child, {
              iterations: pick([20, 3, 17.5]),
              gap: pick([1, 0]),
              yoyo: rnd() < 0.3,
            });
          } else anim = roll < 0.8 ? loop(child, { gap: 1 }) : child;
        } catch {
          // A duration that is not finite, under a repeat or a warp.
          continue;
        }
        const p = createProgram();
        p.place(anim, { at: 0 });
        const span = Math.min(anim.duration, 80);
        const ends = [-1, span + 1];
        for (let i = 0; i < 4; i++) {
          ends.push(
            rnd() < 0.5 ? Math.round(rnd() * span * 4) / 4 : rnd() * span
          );
        }
        ends.sort((a, b) => a - b);
        const intervals = ends.map((a, i) => [a, ends[i + 1] ?? a] as const);
        intervals.push([-1, span + 1]);
        for (const [a, b] of intervals)
          if (a < b) crossings += total(threeWays(p, a, b));
        trees++;
      }
      expect(trees).toBeGreaterThan(60 * N);
      expect(crossings).toBeGreaterThan(1000 * N);
    },
    30_000 * N
  );

  test('a marker more than a period past its copy: the window of copies decides', () => {
    // The child's last marker is a double past its duration, and the warp
    // has it that far past its own, which is 16 periods of the loop. The
    // walk of every copy takes the copies the range reaches and one more
    // each side, so that marker is reported while the interval still
    // reaches its copy: the pieces do not add up, and the counted walk
    // reports each as that walk does.
    const d = 2 ** -55;
    const p = createProgram();
    p.place(
      loop(
        warp(
          repeat(seq(hold(0.1), marker('m')), { iterations: 4, gap: 0.3 }),
          d,
          'linear'
        )
      ),
      { at: 0 }
    );
    const count = (a: number, b: number) => total(threeWays(p, a * d, b * d));
    expect([count(0, 16), count(16, 32), count(0, 32)]).toEqual([49, 51, 113]);
  });

  test("a warp's time past its duration", () => {
    // The child's last marker is a double past its duration, and the warp
    // has it as far past its own: the warp reaches that far.
    const p = createProgram();
    p.place(
      par(
        hold(2),
        warp(
          repeat(seq(hold(0.1), marker('m')), { iterations: 4, gap: 0.3 }),
          1,
          'linear'
        )
      ),
      { at: 0 }
    );
    expect(
      threeWays(p, nextUp(1), 2).map((m) => [m.name, m.count, m.time])
    ).toEqual([['m', 1, 1.0000000000000004]]);
    // And a marker at Infinity in the child, which is at the placement's
    // end.
    const d = 2 ** 1023;
    const q = createProgram();
    q.place(
      seq(
        warp(
          repeat(seq(hold(d), marker('m')), { iterations: 1.5, yoyo: true }),
          1,
          'linear'
        ),
        hold(1)
      ),
      { at: 0 }
    );
    expect(brief(threeWays(q, 1.5, 2))).toEqual(['m@2']);
    expect(brief(threeWays(q, -1, 2))).toEqual(['m@0.667x2']);
  });
});

describe('what a report costs, in nodes the walk comes to (§5.8 "Several crossings.")', () => {
  afterEach(() => {
    walkTuning.blockMin = 16;
    walkTuning.everyCopy = false;
  });

  const leaf = () => seq(marker('s'), hold(10), marker('e'));
  const nest = (n: number, f: (a: Animation, i: number) => Animation) => {
    let a = leaf();
    for (let i = 0; i < n; i++) a = f(a, i);
    return a;
  };
  /** Cuts at every level, which once doubled the walk at each. */
  const shapes: [string, (n: number) => Animation][] = [
    [
      'a fractional last copy',
      (n) => loop(nest(n, (a) => repeat(a, { iterations: 19.9 }))),
    ],
    [
      'a yoyo of 1.9 copies',
      (n) =>
        loop(
          nest(n, (a) => repeat(a, { iterations: 1.9, yoyo: true })),
          { yoyo: true }
        ),
    ],
    [
      'start cuts',
      (n) =>
        loop(
          nest(n, (a, i) =>
            at(-3, repeat(a, { iterations: 30.5, yoyo: i % 2 === 1, gap: 1 }))
          )
        ),
    ],
    [
      'a start cut, a reverse and a start cut',
      (n) =>
        loop(
          nest(n, (a, i) =>
            at(
              -3,
              reverse(at(-2, repeat(a, { iterations: 2.5, yoyo: i % 2 === 0 })))
            )
          )
        ),
    ],
  ];

  test.each(shapes)('cuts at every level, %s: about the depth', (_, shape) => {
    for (const depth of [10, 20]) {
      const p = createProgram();
      p.place(shape(depth), { at: 0 });
      const visits = (a: number, b: number) =>
        visiting(() => p.markersBetween(a, b)).visits;
      // The first report, which builds what it needs and no more.
      expect(visits(0, 1), `first, ${depth}`).toBeLessThan(10 * depth);
      for (let i = 1; i <= 20; i++) {
        const t = 1e6 * i * 1.37 + 0.123 * i;
        expect(visits(t, t + 16.7), `frame ${i}, ${depth}`).toBeLessThan(
          15 * depth
        );
        expect(visits(0, t), `seek ${i}, ${depth}`).toBeLessThan(150 * depth);
      }
      // The first one builds the lists of the copies at 3e30, and reads
      // them, an entry a visit.
      for (const t of [3e30, 7e30])
        expect(visits(t, nextUp(nextUp(t))), `${t}, ${depth}`).toBeLessThan(
          300 * depth
        );
    }
    // And what is reported, at a depth the walk of every copy can do.
    const q = createProgram();
    q.place(shape(3), { at: 0 });
    let crossings = 0;
    for (const [a, b] of [
      [0, 1],
      [0, 700],
      [123.4, 140.1],
      [1e4, 1e4 + 900],
      [77.7, 5000],
    ] as const) {
      const want = everyCopy(() => q.markersBetween(a, b));
      crossings += total(want);
      for (const blockMin of [16, 0])
        expect(
          counting(blockMin, () => q.markersBetween(a, b)),
          `(${a}, ${b}] at ${blockMin}`
        ).toEqual(want);
    }
    expect(crossings).toBeGreaterThan(100);
  });

  test('a cut copy is counted where the range reaches its cut', () => {
    // One copy, cut to its first marker: 2^-40 of an iteration. The range
    // need not reach the end the copy would have had.
    const D = 2 ** 40;
    const p = createProgram();
    p.place(
      loop(
        repeat(seq(marker('a'), hold(D), marker('b')), { iterations: 1 / D })
      ),
      { at: 0 }
    );
    const { visits, got } = visiting(() => p.markersBetween(0, 100000));
    expect(brief(got)).toEqual(['a@1x100000']);
    expect(visits).toBeLessThan(40);
    expect(everyCopy(() => brief(p.markersBetween(0, 300)))).toEqual([
      'a@1x300',
    ]);
  });

  test("a start cut's removed copies are out of reach, past 2^53 copies too", () => {
    // 10^17 copies of a child cut down to its last millisecond, in a
    // repeat whose last copy is cut at half. That copy's part ends at the
    // cut: of the million copies after it the start cut leaves nothing.
    const p = createProgram();
    p.place(
      repeat(
        repeat(at(-1e6, seq(marker('a'), hold(1e6), marker('m'), hold(1))), {
          iterations: 1e17,
        }),
        { iterations: 1.5 }
      ),
      { at: 0 }
    );
    const { visits, got } = visiting(() => p.markersBetween(-1, 2e17));
    expect(got.map((m) => [m.name, m.count, m.time])).toEqual([
      ['m', 1.5e17, 0],
    ]);
    expect(visits).toBeLessThan(40);
  });

  test('a warp the range does not reach is not walked', () => {
    let calls = 0;
    const ease = Object.assign(
      (x: number) => {
        calls++;
        return x;
      },
      { warpable: true }
    );
    const copies = 2000;
    const w = () =>
      warp(
        repeat(seq(hold(1), marker('m')), { iterations: copies }),
        100,
        ease
      );
    // Behind a hold, in a repeat.
    const p = createProgram();
    p.place(seq(marker('now'), hold(1000), repeat(w(), { iterations: 2 })), {
      at: 0,
    });
    // Beside an early marker.
    const q = createProgram();
    q.place(
      par(
        seq(hold(1), marker('early')),
        seq(hold(1e6), repeat(w(), { iterations: 2 }))
      ),
      { at: 0 }
    );
    calls = 0;
    expect(brief(p.markersBetween(-1, 1))).toEqual(['now@0']);
    expect(brief(q.markersBetween(0, 2))).toEqual(['early@1']);
    expect(calls).toBe(0);
    // Past a cut, in a loop whose copies are counted: the loop's child is
    // asked for its least and greatest times, and what its cut leaves out
    // is not walked for them.
    const cutOff = createProgram();
    cutOff.place(
      loop(
        repeat(seq(marker('now'), hold(1000), repeat(w(), { iterations: 2 })), {
          iterations: 0.01,
        })
      ),
      { at: 0 }
    );
    const looped = visiting(() => cutOff.markersBetween(0, 300));
    expect(brief(looped.got)).toEqual(['now@12x25']);
    expect(looped.visits).toBeLessThan(30);
    expect(calls).toBe(0);
    // Reached, its child is walked once for the report, with 64 calls for
    // each marker's time. The walk of every copy walks it at each visit,
    // and maps the first m's time once more, for its precedence.
    const whole = p.markersBetween(-1, 2000);
    expect(brief(whole)).toEqual(['now@0', `m@1000.05x${2 * copies}`]);
    expect(calls).toBe(64 * copies);
    calls = 0;
    expect(everyCopy(() => p.markersBetween(-1, 2000))).toEqual(whole);
    expect(calls).toBe(2 * 64 * copies + 64);
    // What a warp holds is kept: a range that covers it walks nothing.
    calls = 0;
    expect(p.markersBetween(-1, 2000)).toEqual(whole);
    expect(calls).toBe(0);
    // So does one past where its markers are, though its bounds are loose
    // there: the child's last copy is cut, and they take it whole.
    const cut = createProgram();
    const cutWarp = warp(
      repeat(seq(hold(1), marker('m')), { iterations: 100.5 }),
      100,
      ease
    );
    cut.place(seq(cutWarp, hold(1000), marker('late')), { at: 0 });
    expect(brief(cut.markersBetween(-1, 50))).toEqual([
      `m@${Math.round((100 / 100.5) * 1000) / 1000}x50`,
    ]);
    calls = 0;
    expect(cut.markersBetween(100.2, 100.4)).toEqual([]);
    expect(calls).toBe(0);
    // One that ends inside it walks the child again, once.
    calls = 0;
    expect(brief(p.markersBetween(-1, 1050))).toEqual([
      'now@0',
      'm@1000.05x1000',
    ]);
    expect(calls).toBe(64 * copies);
  });

  test('markers tied in time are ranked by one search', () => {
    // 2,000 in a par: each is come to once for the tallies, and once more
    // by the one search. After that the tally keeps the way up, and
    // nothing is searched for.
    const n = 2000;
    const names = Array.from({ length: n }, (_, i) => `m${i}`);
    const p = createProgram();
    p.place(par(...names.map((name) => marker(name))), { at: 0 });
    const flat = visiting(() => p.markersBetween(-1, 1));
    expect(flat.got.map((m) => m.name)).toEqual(names);
    expect(flat.visits).toBeLessThan(2 * n + 10);
    const again = visiting(() => p.markersBetween(-1, 1));
    expect(again.got).toEqual(flat.got);
    expect(again.visits).toBeLessThan(n + 10);
    // 100 in a loop, a frame at 1e12.
    const q = createProgram();
    q.place(
      loop(seq(par(...names.slice(0, 100).map((x) => marker(x))), hold(10))),
      { at: 0 }
    );
    const frame = visiting(() => q.markersBetween(1e12, 1e12 + 16.7));
    expect(frame.got).toEqual(
      everyCopy(() => q.markersBetween(1e12, 1e12 + 16.7))
    );
    expect(frame.got.map((m) => m.name)).toEqual(names.slice(0, 100));
    // The first frame comes to the loop's child three times: for its
    // least and greatest times, for the tallies and in the search, and
    // reads its list.
    expect(frame.visits).toBeLessThan(500);
    expect(
      visiting(() => q.markersBetween(1e12 + 100, 1e12 + 116.7)).visits
    ).toBeLessThan(120);
    // Under a warp the child's walk serves the tallies and the search
    // alike, with one ease call per marker for the two (5 nodes a copy).
    // The four first cross in copy 250: their way up comes from a second
    // walk that far, which then ends.
    let calls = 0;
    const ease = Object.assign(
      (x: number) => {
        calls++;
        return x;
      },
      { warpable: true }
    );
    const copies = 500;
    const four = ['a', 'b', 'c', 'd'];
    const r = createProgram();
    r.place(
      warp(
        repeat(seq(hold(1), ...four.map((x) => marker(x)), hold(1)), {
          iterations: copies,
        }),
        1000,
        ease
      ),
      { at: 0 }
    );
    calls = 0;
    const warped = visiting(() => r.markersBetween(500, 516.7));
    expect(brief(warped.got)).toEqual(four.map((x) => `${x}@501x8`));
    // With the warp's list read, and its places by marker, and its
    // occurrences read once for its sums (4 a copy).
    expect(warped.visits).toBeLessThan(5 * copies + 16 * copies + 6 * 251 + 20);
    expect(warped.visits).toBeGreaterThan(5 * copies);
    expect(calls).toBe(64 * 4 * copies);
    expect(everyCopy(() => r.markersBetween(500, 516.7))).toEqual(warped.got);
  });

  test("lists by marker are kept at a repeat's child and at a warp, once a range covers them", () => {
    // A chain of 400 `seq`, each with one more marker: each node is come
    // to once, and nothing is kept.
    let chain: Animation = marker('m0');
    for (let i = 1; i < 400; i++) chain = seq(chain, hold(1), marker(`m${i}`));
    const p = createProgram();
    p.place(chain, { at: 0 });
    walkTuning.sums = 0;
    const all = visiting(() => p.markersBetween(-1, 1e6));
    expect(all.got).toHaveLength(400);
    expect(all.visits).toBeLessThan(2 * 400 + 10);
    expect(walkTuning.sums).toBe(0);
    // 2,000 markers under 100 `speed`, which a report does not reach.
    let late: Animation = par(
      ...Array.from({ length: 2000 }, (_, i) => marker(`m${i}`))
    );
    for (let i = 0; i < 100; i++) late = speed(late, i % 2 === 0 ? 2 : 0.5);
    const q = createProgram();
    q.place(par(seq(hold(1), marker('early')), seq(hold(1000), late)), {
      at: 0,
    });
    const early = visiting(() => q.markersBetween(0, 2));
    expect(brief(early.got)).toEqual(['early@1']);
    expect(early.visits).toBeLessThan(10);
    expect(walkTuning.sums).toBe(0);
    // 12 nested repeats of 20: a frame inside covers none of them, and a
    // seek keeps each one's two markers once.
    let nested: Animation = seq(marker('s'), hold(10), marker('e'));
    for (let i = 0; i < 12; i++) nested = repeat(nested, { iterations: 20 });
    const r = createProgram();
    r.place(loop(nested), { at: 0 });
    r.markersBetween(100, 116.7);
    expect(walkTuning.sums).toBe(0);
    r.markersBetween(0, 1e17);
    const kept = walkTuning.sums;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThanOrEqual(2 * 2 * 12);
    r.markersBetween(0, 3e17);
    r.markersBetween(1e30, nextUp(nextUp(1e30)));
    expect(walkTuning.sums).toBe(kept);
  });

  /** Seeks over the whole of a chain: reports, visits and sums kept. */
  const chainSeeks = (anim: Animation) => {
    const p = createProgram();
    p.place(anim, { at: 0 });
    const seek = () => visiting(() => p.markersBetween(-1, anim.duration + 1));
    walkTuning.sums = 0;
    const first = seek();
    const again = seek();
    expect(again.got).toEqual(first.got);
    expect(first.got).toEqual(
      everyCopy(() => p.markersBetween(-1, anim.duration + 1))
    );
    // With the way kept everywhere and nowhere: the same reports.
    expect(counting(16, () => p.markersBetween(-1, anim.duration + 1))).toEqual(
      first.got
    );
    return { first, again, sums: walkTuning.sums };
  };

  test('a chain of start cuts keeps no list, and a seek over it comes to each node once', () => {
    const n = 300;
    // A start cut at each level, with a marker beside the next level; the
    // innermost marker ties with the last level's. And the same with a
    // marker the cut removes at each level, and under a `reverse`.
    const levels: [string, (a: Animation, i: number) => Animation, number][] = [
      ['cuts', (a, i) => at(-0.5, seq(hold(1), marker(`m${i}`), a)), 3],
      [
        'cuts that remove a marker',
        (a, i) => at(-0.5, seq(marker(`pre${i}`), hold(1), marker(`m${i}`), a)),
        4,
      ],
      [
        'reversed',
        (a, i) => reverse(at(-0.5, seq(hold(1), marker(`m${i}`), a))),
        4,
      ],
      // Beside the next level, in a `par`.
      ['a par', (a, i) => at(-1, par(a, seq(hold(2 * n), marker(`m${i}`)))), 4],
      // A repeat of three quarters of a copy comes to its child once: the
      // cut is past everything the child holds.
      [
        'repeats of one cut copy',
        (a, i) =>
          repeat(seq(hold(1), marker(`m${i}`), a, hold((1 + a.duration) / 3)), {
            iterations: 0.75,
          }),
        4,
      ],
    ];
    for (const [name, level, nodes] of levels) {
      for (const tie of [true, false]) {
        let a: Animation = tie
          ? seq(marker('leaf'), hold(1))
          : seq(hold(0.25), marker('leaf'), hold(1));
        for (let i = 0; i < n; i++) a = level(a, i);
        const { first, again, sums } = chainSeeks(a);
        const ctx = `${name}, tie ${tie}`;
        // Under the `par` the first cut removes the innermost marker.
        expect(first.got, ctx).toHaveLength(name === 'a par' ? n : n + 1);
        expect(sums, ctx).toBe(0);
        // Each node once: an `at`, a `seq` and a marker a level, or four.
        // The first seek goes over them once more to find the precedence
        // of the two markers that tie; after that the tally keeps the way
        // up. A repeat's child is come to once more before that, for its
        // least and greatest times.
        expect(again.visits, ctx).toBeLessThan(nodes * n + 20);
        expect(first.visits, ctx).toBeLessThan(
          (name.startsWith('repeats') ? 3 : 2) * (nodes * n + 20)
        );
      }
    }
  });

  test('a chain of repeats of one copy and a sliver keeps no list', () => {
    // Each level is a repeat of 1 + 2^-52 copies of a start cut. The
    // second copy holds nothing, so the child comes with something to
    // find once, and is walked.
    const n = 240;
    let a: Animation = seq(hold(1), marker('first'));
    for (let i = 0; i < n; i++) {
      a = repeat(at(-1, seq(hold(2), a, hold(1), marker(`m${i}`))), {
        iterations: 1 + Number.EPSILON,
      });
    }
    const { first, again, sums } = chainSeeks(a);
    expect(first.got).toHaveLength(n + 1);
    expect(sums).toBe(0);
    expect(again.visits).toBeLessThan(6 * n + 20);
    expect(first.visits).toBeLessThan(12 * n + 20);
  });

  test('nested repeats of a copy and a half keep two lists a level', () => {
    // Each level keeps what its child holds whole and what its cut copy
    // holds, by marker: the markers below it, twice. A list for a cut
    // passed down from a level above is kept when it is asked for again:
    // a seek asks for one a level.
    const nest = (n: number) => {
      let a: Animation = seq(marker('leaf'), hold(1));
      for (let i = 0; i < n; i++)
        a = repeat(seq(marker(`m${i}`), hold(1), a), { iterations: 1.5 });
      return a;
    };
    const n = 40;
    const a = nest(n);
    const p = createProgram();
    p.place(a, { at: 0 });
    walkTuning.sums = 0;
    const whole = visiting(() => p.markersBetween(-1, a.duration + 1));
    expect(whole.got).toHaveLength(n + 1);
    expect(whole.got.at(-1)!.count).toBeGreaterThan(1e6);
    expect(walkTuning.sums).toBeLessThanOrEqual(n * (n + 3));
    p.markersBetween(-1, a.duration + 1);
    const kept = walkTuning.sums;
    expect(kept).toBeLessThanOrEqual(n * (n + 5));
    const again = visiting(() => p.markersBetween(-1, a.duration + 1));
    expect(again.got).toEqual(whole.got);
    // The list of the whole, two entries a level.
    expect(again.visits).toBeLessThan(2 * (n + 1) + 10);
    expect(walkTuning.sums).toBe(kept);
    // What is reported, at a depth the walk of every copy can do.
    const small = nest(12);
    const q = createProgram();
    q.place(small, { at: 0 });
    for (const [lo, hi] of [
      [-1, small.duration + 1],
      [3.5, 200],
      [100, 101],
    ] as const) {
      const want = everyCopy(() => q.markersBetween(lo, hi));
      for (const blockMin of [16, 0])
        expect(counting(blockMin, () => q.markersBetween(lo, hi))).toEqual(
          want
        );
    }
  });

  test('copies that each hold the same part of their child are tallied as a run', () => {
    const counts = (ms: MarkerReport[]) =>
      ms.map((m) => [m.name, m.count, m.time]);
    // Of the warp's child its start cut leaves m alone, at 0. The warp's
    // bounds, from the tree, go back to the marker cut off: its child is
    // walked once, and its bounds are then its one occurrence's time.
    const span = createProgram();
    span.place(
      loop(
        warp(
          at(-1e6, seq(marker('early'), hold(1e6), marker('m'), hold(1))),
          1,
          'linear'
        )
      ),
      { at: 0 }
    );
    for (const n of [1000, 10000, 50000]) {
      const { visits, got } = visiting(() => span.markersBetween(0, n));
      expect(counts(got)).toEqual([['m', n, 1]]);
      expect(visits, String(n)).toBeLessThan(20);
    }
    expect(counts(everyCopy(() => span.markersBetween(0, 300)))).toEqual([
      ['m', 300, 1],
    ]);
    // Cut at both ends, with a period of a millionth of what the bounds
    // from the tree span: no copy in an interval this short is covered
    // from either side by those.
    // The warp is under a `seq`: the bounds of the nodes above a warp
    // are built again from its own once those are known.
    const D = 1e-6;
    const both = createProgram();
    both.place(
      loop(
        seq(
          warp(
            repeat(
              at(
                -1e6,
                seq(
                  marker('early'),
                  hold(1e6),
                  marker('m'),
                  hold(1),
                  marker('late'),
                  hold(2)
                )
              ),
              { iterations: 0.25 }
            ),
            D,
            'linear'
          ),
          hold(D)
        )
      ),
      { at: 0 }
    );
    for (const n of [1000, 10000, 100000]) {
      const { visits, got } = visiting(() => both.markersBetween(0, n * D));
      expect(counts(got)).toEqual([['m', n / 2, 2 * D]]);
      // Once the warp's own bounds are known, those above it are built
      // again from them: 4 nodes a report after the first (19 without).
      expect(visits, String(n)).toBeLessThan(n === 1000 ? 30 : 10);
    }
    expect(counts(everyCopy(() => both.markersBetween(0, 300 * D)))).toEqual([
      ['m', 150, 2 * D],
    ]);
    // A period of 2^-100, and a child whose second marker, b, is two
    // doubles past its start cut. Each copy's range reaches b by its
    // rounding, and b's time is past the interval: every copy holds a and
    // b and keeps a. The copies at the two ends of the run are walked.
    const child = repeat(seq(hold(0.1), marker('b')), {
      iterations: 4,
      gap: 0.3,
    });
    const flat = (gap: number) => {
      const p = createProgram();
      p.place(loop(par(marker('a'), at(-child.duration, child)), { gap }), {
        at: 0,
      });
      return p;
    };
    const gap = 2 ** -100;
    const p = flat(gap);
    for (const n of [1000, 10000, 50000]) {
      const { visits, got } = visiting(() => p.markersBetween(0, n * gap));
      expect(counts(got)).toEqual([['a', n, gap]]);
      expect(visits, String(n)).toBeLessThan(100);
    }
    expect(counts(everyCopy(() => p.markersBetween(0, 300 * gap)))).toEqual([
      ['a', 300, gap],
    ]);
    // Placed at 2^-36, where a double is 2^12 periods: an interval of four
    // doubles holds 2^14 copies, and the range's rounding reaches as many
    // again before it, covered from both sides, whose a is before the
    // interval. They are a run too.
    const S = 2 ** -36;
    const late = createProgram();
    late.place(loop(par(marker('a'), at(-child.duration, child)), { gap }), {
      at: S,
    });
    const ups = (t: number, n: number) => {
      for (let i = 0; i < n; i++) t = nextUp(t);
      return t;
    };
    for (const [lo, hi] of [
      [ups(S, 3), ups(S, 7)],
      [S, ups(S, 3)],
    ] as const) {
      const { visits, got } = visiting(() => late.markersBetween(lo, hi));
      expect(visits).toBeLessThan(2000);
      expect(got).toEqual(everyCopy(() => late.markersBetween(lo, hi)));
      if (lo > S) expect(counts(got)).toEqual([['a', 2 ** 14, ups(S, 4)]]);
    }
    // Over 2^55 copies, b is kept too, in the copies up to two doubles
    // before the end. Where b's time rounds past the end and the range's
    // rounding still reaches b (a few thousand copies), a copy is covered
    // from both sides with one time kept: a run as well.
    const long = visiting(() => late.markersBetween(ups(S, 3), S + 2 ** -45));
    expect(long.got.map((m) => m.name)).toEqual(['a', 'b']);
    expect(long.got[0]!.count - long.got[1]!.count).toBeGreaterThan(2 ** 48);
    expect(long.visits).toBeLessThan(1000);
    // With a period of 2^-55 an interval of 40 copies reaches the b of
    // the early ones: the run is in two parts, as the walk of every copy
    // has it.
    const wide = flat(2 ** -55);
    const want = everyCopy(() => wide.markersBetween(0, 40 * 2 ** -55));
    expect(want.map((m) => m.name)).toEqual(['a', 'b']);
    expect(want[1]!.count).toBeGreaterThan(10);
    expect(want[1]!.count).toBeLessThan(40);
    for (const blockMin of [16, 0])
      expect(
        counting(blockMin, () => wide.markersBetween(0, 40 * 2 ** -55))
      ).toEqual(want);
    // Two markers past the cut, one double and two: among the copies
    // covered from below only, the first eight keep a and b1 and the rest
    // keep a. The counts tell the two runs apart.
    const two = repeat(
      seq(hold(0.07), marker('b1'), hold(2e-16), marker('b2')),
      { iterations: 4, gap: 0.3 }
    );
    const three = createProgram();
    three.place(
      loop(par(marker('a'), at(-two.duration, two)), { gap: 2 ** -55 }),
      { at: 0 }
    );
    for (const [lo, hi] of [
      [0, 40],
      [3.5, 61],
      [0, 200],
    ] as const) {
      const all = everyCopy(() =>
        three.markersBetween(lo * 2 ** -55, hi * 2 ** -55)
      );
      expect(all.map((m) => m.name).sort()).toEqual(['a', 'b1', 'b2']);
      expect(new Set(all.map((m) => m.count)).size).toBe(3);
      for (const blockMin of [16, 0])
        expect(
          counting(blockMin, () =>
            three.markersBetween(lo * 2 ** -55, hi * 2 ** -55)
          ),
          `(${lo}, ${hi}] at ${blockMin}`
        ).toEqual(all);
    }
    // Under a reverse the times fall along the copies: a run's first time
    // is its last copy's.
    const back = createProgram();
    back.place(
      reverse(
        repeat(par(marker('a'), at(-child.duration, child)), {
          iterations: 64,
          gap: 2 ** -55,
        })
      ),
      { at: 0 }
    );
    const fall = everyCopy(() => back.markersBetween(2 ** -52, 50 * 2 ** -55));
    expect(fall.map((m) => m.name).sort()).toEqual(['a', 'b']);
    for (const m of fall) expect(m.count).toBeGreaterThan(10);
    for (const blockMin of [16, 0])
      expect(
        counting(blockMin, () => back.markersBetween(2 ** -52, 50 * 2 ** -55))
      ).toEqual(fall);
  });

  test('markers tied at many times under a warp: one more walk of its child', () => {
    // 2,000 copies of one marker, then 60 pairs that tie, each at a time
    // of its own. The warp's child is walked once for its occurrences
    // (2 nodes a copy, 4 a pair) and once for the ways up to all the
    // pairs, where each tied time once walked it from its start. Each
    // search looks at the warp's list for its two markers (2 a pair).
    const copies = 2000;
    const pairs = 60;
    const pair = (i: number) =>
      seq(hold(1), par(marker(`a${i}`), marker(`b${i}`)));
    const p = createProgram();
    p.place(
      warp(
        seq(
          repeat(seq(hold(1), marker('warm')), { iterations: copies }),
          seq(...Array.from({ length: pairs }, (_, i) => pair(i)))
        ),
        copies + pairs,
        'linear'
      ),
      { at: 0 }
    );
    const one = 2 * copies + 4 * pairs + 10;
    for (let i = 0; i < 2; i++) {
      const { visits, got } = visiting(() =>
        p.markersBetween(0, copies + pairs)
      );
      expect(got).toHaveLength(2 * pairs + 1);
      // With the warp's list read, an entry a visit, and its occurrences
      // read once more for its sums in the first report.
      expect(visits).toBeLessThan(2 * one + 2 * copies + 25 * pairs);
      if (i === 0)
        expect(got).toEqual(
          everyCopy(() => p.markersBetween(0, copies + pairs))
        );
    }
    // 512 pairs in a balanced tree of `seq`.
    const n = 512;
    let level = Array.from({ length: n }, (_, i) => pair(i));
    while (level.length > 1) {
      const next: Animation[] = [];
      for (let i = 0; i < level.length; i += 2)
        next.push(seq(level[i]!, level[i + 1]!));
      level = next;
    }
    const q = createProgram();
    q.place(warp(level[0]!, n, 'linear'), { at: 0 });
    for (let i = 0; i < 2; i++) {
      const { visits, got } = visiting(() => q.markersBetween(0, n));
      expect(got).toHaveLength(2 * n);
      // With two markers looked at in the warp's list for each pair, and
      // the list read, an entry a visit; in the first report its
      // occurrences read for its sums, and in each the precedences read
      // (2 a pair).
      expect(visits).toBeLessThan(24 * n);
      if (i === 0) expect(got).toEqual(everyCopy(() => q.markersBetween(0, n)));
    }
  });

  describe('runs of copies that each hold something else at their ends', () => {
    const counts = (ms: MarkerReport[]) =>
      ms.map((m) => [m.name, m.count, m.time]);
    // A marker two doubles past a start cut: `over`'s child holds it at a
    // time a rounding past its duration, 0, which a speed takes far off.
    const over = (name: string) => {
      const a = repeat(seq(hold(0.1), marker(name)), {
        iterations: 4,
        gap: 0.3,
      });
      return at(-a.duration, a);
    };
    const far = (name: string) => speed(over(name), 2 ** -100);

    test('a tie in a run whose times fall is searched for by runs too', () => {
      // Sol: a yoyo of N copies 2^-53 / N apart under a reverse, and z tied
      // with them: the search found the copies at the tied time one start
      // at a time, N / 2 of them.
      const visits = (n: number) => {
        const p = 2 ** -53 / n;
        const c = repeat(seq(hold(0.1), marker('b')), {
          iterations: 4,
          gap: 0.3,
        });
        const a = repeat(par(marker('a'), at(-c.duration, c)), {
          iterations: n,
          gap: p,
          yoyo: true,
        });
        const q = createProgram();
        q.place(reverse(par(a, at(0.75 * n * p, marker('z')), hold(1))), {
          at: 0,
        });
        const first = counts(q.markersBetween(0, 1));
        if (n < 2000)
          expect(first).toEqual(
            counts(everyCopy(() => q.markersBetween(0, 1)))
          );
        const warm = visiting(() => q.markersBetween(0, 1));
        expect(counts(warm.got)).toEqual(first);
        return warm.visits;
      };
      const few = visits(1024);
      const many = visits(32768);
      expect(few).toBeLessThan(600);
      expect(many, 'a step of the search for each doubling').toBeLessThan(
        few + 300
      );
      // Opus: a reversed repeat of 10^6 with copies 2^-100 apart, each
      // with a and a2 at 0 and b a rounding past it, which leaves every copy
      // covered from one side; a and a2 tie, in every report.
      const flat = createProgram();
      const unit = par(marker('a'), marker('a2'), over('b'));
      const tree = reverse(repeat(unit, { iterations: 1e6, gap: 2 ** -100 }));
      flat.place(tree, { at: 0 });
      const base = tree.duration / 2;
      const seek = (n: number) => {
        flat.markersBetween(base, base + n * 2 ** -100);
        return visiting(() => flat.markersBetween(base, base + n * 2 ** -100));
      };
      const one = seek(1000);
      expect(counts(one.got).map((c) => c[1])).toEqual([1000, 1000]);
      const fifty = seek(50000);
      expect(counts(fifty.got).map((c) => c[1])).toEqual([50000, 50000]);
      expect(one.visits).toBeLessThan(1500);
      expect(fifty.visits).toBeLessThan(one.visits + 600);
    });

    test('copies covered from neither side are counted', () => {
      // Astra: the two outlying markers, far before and far after, put the
      // child's bounds on both sides of every copy's range; each copy
      // holds m alone.
      const p = createProgram();
      p.place(
        loop(par(marker('m'), far('plus'), reverse(far('minus'))), { gap: 1 }),
        {
          at: 0,
        }
      );
      const seen: number[] = [];
      for (const n of [1000, 50000]) {
        p.markersBetween(0, n);
        const { visits, got } = visiting(() => p.markersBetween(0, n));
        expect(counts(got)).toEqual([['m', n, 1]]);
        seen.push(visits);
      }
      expect(seen[0]).toBeLessThan(2000);
      expect(seen[1], 'a step of the search for each doubling').toBeLessThan(
        seen[0]! + 1000
      );
      const q = createProgram();
      q.place(
        loop(par(marker('m'), far('plus'), reverse(far('minus'))), { gap: 1 }),
        {
          at: 0,
        }
      );
      expect(counting(0, () => q.markersBetween(-1, 300))).toEqual(
        everyCopy(() => q.markersBetween(-1, 300))
      );
    });

    test('a few short runs do not make the rest walked', () => {
      // Astra: markers at -k / 2 for k = 1 to 5 come in over the first
      // copies, three runs shorter than four copies, and one far off.
      const tail = (k: number) => reverse(speed(over(String(k)), 2 ** -51 / k));
      const tree = () =>
        loop(par(marker('m'), ...[1, 2, 3, 4, 5, 2 ** 40].map(tail)), {
          gap: 1,
        });
      const p = createProgram();
      p.place(tree(), { at: 0 });
      p.markersBetween(-1, 20000);
      const { visits, got } = visiting(() => p.markersBetween(-1, 20000));
      expect(counts(got)).toEqual([
        ['m', 20001, 0],
        ['5', 19997, 0],
        ['4', 19998, 0],
        ['3', 19999, 0],
        ['2', 20000, 0],
        ['1', 20001, 0],
      ]);
      // Each short run costs a few tests and the walks they pay for.
      expect(visits).toBeLessThan(6000);
      const q = createProgram();
      q.place(tree(), { at: 0 });
      expect(counting(0, () => q.markersBetween(-1, 300))).toEqual(
        everyCopy(() => q.markersBetween(-1, 300))
      );
    });

    test('copies that each hold something else are walked, then counted again', () => {
      // 40 markers at -k / 2 come in over the first 20 copies, a run of
      // a copy or two each, and then every copy holds the same: walked a
      // few copies at a time after each short run, more after each in a
      // row, those copies cost a walk each, and the long run after them is
      // still found. Counting each short run cost 3.5 times as much.
      const tail = (k: number) => reverse(speed(over(String(k)), 2 ** -51 / k));
      const tree = () =>
        loop(
          par(
            marker('m'),
            ...Array.from({ length: 40 }, (_, i) => tail(i + 1))
          ),
          { gap: 1 }
        );
      const p = createProgram();
      p.place(tree(), { at: 0 });
      p.markersBetween(-1, 5000);
      const { visits, got } = visiting(() => p.markersBetween(-1, 5000));
      expect(got).toHaveLength(41);
      expect(visits).toBeLessThan(60000);
      const q = createProgram();
      q.place(tree(), { at: 0 });
      expect(counting(0, () => q.markersBetween(-1, 60))).toEqual(
        everyCopy(() => q.markersBetween(-1, 60))
      );
    });

    test('runs of a few copies cost no more than walking them, and a few tests a change', () => {
      // Opus: what a copy holds changes every R copies, so no run is long
      // and each is a few tests to find: walked instead, with the tests a
      // share of the walking (they were 3 walks a copy, 1.8 to 2.7 times
      // main).
      const tail = (k: number) => reverse(speed(over(String(k)), 2 ** -51 / k));
      for (const r of [2, 4, 8]) {
        for (const tie of [false, true]) {
          const tree = () => {
            const kids = [marker('m')];
            for (let k = 1; k <= 20; k++)
              kids.push(
                reverse(
                  speed(over('t' + k), 2 ** -52 / (r * k + (tie ? 0 : k / 22)))
                )
              );
            return loop(par(...kids), { gap: 1 });
          };
          const n = 20 * r + 2;
          const seen = [16, Infinity].map((blockMin) => {
            walkTuning.blockMin = blockMin;
            try {
              const p = createProgram();
              p.place(tree(), { at: 0 });
              const first = visiting(() => p.markersBetween(-1, n));
              const warm = visiting(() => p.markersBetween(-1, n));
              expect(warm.got).toEqual(first.got);
              return { first, warm };
            } finally {
              walkTuning.blockMin = 16;
            }
          });
          const [counted, walked] = seen as [
            (typeof seen)[0],
            (typeof seen)[0],
          ];
          expect(counted.first.got).toEqual(walked.first.got);
          const label = `R=${r} tied ${tie}`;
          expect(counted.first.visits, label).toBeLessThan(
            1.3 * walked.first.visits
          );
          expect(counted.warm.visits, label).toBeLessThan(
            1.3 * walked.warm.visits
          );
        }
      }
      // Sol, Astra: tails that come in after long runs, so that each run
      // found when counting resumes is short; the copies walked after
      // each doubled, and walked over the long runs (7.9 million visits,
      // 3.4 million).
      const sol: Animation[] = [];
      let j = 1;
      for (let i = 0; i <= 15; i++) {
        sol.push(tail(j + 2));
        j += 1 + 2 ** i;
      }
      const astra = Array.from({ length: 15 }, (_, i) => tail(2 ** i + i + 1));
      for (const [tails, end, most] of [
        [[...sol, tail(2 ** 40)], 131104, 150000],
        [[...astra, tail(2 ** 48)], 30000, 120000],
      ] as const) {
        const p = createProgram();
        p.place(loop(par(marker('m'), ...tails), { gap: 1 }), { at: 0 });
        const first = p.markersBetween(-1, end);
        const { visits, got } = visiting(() => p.markersBetween(-1, end));
        expect(got).toEqual(first);
        expect(got[0]!.count).toBe(end + 1);
        expect(visits).toBeLessThan(most);
      }
    });

    test("a search's runs count its own markers only", () => {
      // Astra: M tied pairs in a balanced par beside an outlying marker,
      // in 32 reversed copies: each tied time's search compared copies by
      // walks that counted the whole child (2.5 million visits a warm
      // report at 128 pairs, against 160,000 at 32). Its counts take the
      // markers it is after, down their ways alone; and where a run's last
      // copy has its markers first, its way is kept, and the tie needs no
      // search in a later report.
      const seen = [32, 128].map((m) => {
        let level: Animation[] = [];
        for (let i = 0; i < m; i++)
          level.push(at((i + 1) / m, par(marker('a' + i), marker('b' + i))));
        while (level.length > 1) {
          const next: Animation[] = [];
          for (let i = 0; i < level.length; i += 2)
            next.push(par(level[i]!, level[i + 1]!));
          level = next;
        }
        const tree = () =>
          reverse(
            repeat(par(level[0]!, far('plus')), { iterations: 32, gap: 1 })
          );
        const d = tree().duration;
        const p = createProgram();
        p.place(tree(), { at: 0 });
        const first = visiting(() => p.markersBetween(d / 4, (3 * d) / 4));
        const warm = visiting(() => p.markersBetween(d / 4, (3 * d) / 4));
        expect(first.got).toHaveLength(2 * m);
        expect(warm.got).toEqual(first.got);
        if (m === 32) {
          const q = createProgram();
          q.place(tree(), { at: 0 });
          walkTuning.checkCounts = true;
          try {
            expect(
              counting(16, () => q.markersBetween(d / 4, (3 * d) / 4))
            ).toEqual(everyCopy(() => q.markersBetween(d / 4, (3 * d) / 4)));
          } finally {
            walkTuning.checkCounts = false;
          }
        }
        return { first: first.visits, warm: warm.visits };
      });
      const [few, many] = seen as [(typeof seen)[0], (typeof seen)[0]];
      expect(many.first, 'a search for each tied time').toBeLessThan(
        5 * few.first
      );
      expect(many.first).toBeLessThan(60000);
      expect(many.warm).toBeLessThan(10000);
    });

    test("a search's counts read no list of every marker", () => {
      // Astra: the pairs in a repeat of two copies, in 64 reversed yoyo
      // copies. The counts for each tied time's search read the lists of
      // the two-copy repeat's child, which hold every pair: 393,216 entries
      // a warm report at 128 pairs and four times that at each doubling
      // (1.1 s at 512, against main's 0.17). They go down the ways to the
      // markers sought, as the search does; each entry of a list read is a
      // visit.
      const seen = [32, 128].map((m) => {
        let level: Animation[] = [];
        for (let i = 0; i < m; i++)
          level.push(at((i + 1) / m, par(marker('a' + i), marker('b' + i))));
        while (level.length > 1) {
          const next: Animation[] = [];
          for (let i = 0; i < level.length; i += 2)
            next.push(par(level[i]!, level[i + 1]!));
          level = next;
        }
        const tree = () =>
          reverse(
            repeat(par(repeat(level[0]!, { iterations: 2 }), far('plus')), {
              iterations: 64,
              gap: 1,
              yoyo: true,
            })
          );
        const d = tree().duration;
        const p = createProgram();
        p.place(tree(), { at: 0 });
        const first = p.markersBetween(d / 4, (3 * d) / 4);
        const warm = visiting(() => p.markersBetween(d / 4, (3 * d) / 4));
        expect(first).toHaveLength(2 * m);
        expect(warm.got).toEqual(first);
        if (m === 32) {
          const q = createProgram();
          q.place(tree(), { at: 0 });
          walkTuning.checkCounts = true;
          try {
            expect(
              counting(16, () => q.markersBetween(d / 4, (3 * d) / 4))
            ).toEqual(everyCopy(() => q.markersBetween(d / 4, (3 * d) / 4)));
          } finally {
            walkTuning.checkCounts = false;
          }
        }
        return warm.visits;
      });
      const [few, many] = seen as [number, number];
      // About the pairs, as the report's own tallies are.
      expect(many, 'in proportion to the pairs').toBeLessThan(6 * few);
      expect(many).toBeLessThan(40000);
    });

    test("a search's counts read every list they cover, the markers sought by its index", () => {
      // Astra: the pairs replaced by `levels` nested two-copy repeats
      // around a tied pair, in the same 64 reversed yoyo copies. A count
      // that read no list went down every copy of the nest: 1,573,130
      // visits a warm report at 16 levels (2^16 copies). Round 7 read a
      // list only where every marker below was sought, and one more marker
      // in the nest brought the copies back: Astra's `c` at 0.5, 1,573,172
      // visits; Sol's `other`, which a start cut removes, so that the lists
      // hold the pair alone, 1,573,148; Opus's two tied pairs at 0 and 0.5,
      // 3,932,554. Round 8 read a list where the markers sought below the
      // node were a quarter of its markers or more, and a few more brought
      // them back (Sol, Astra, Opus, at 16 levels unless said): 7 markers a
      // start cut removes, 1,573,148 visits; 7 at distinct times, 1,573,316;
      // 5 tied pairs at 12 levels, 688,792; one marker beside each level,
      // 31,445. Every list covered is read, and of it the entries of the
      // markers sought alone, by the list's index where they are fewer.
      const others = (k: number) =>
        Array.from({ length: k }, (_, i) =>
          at(0.1 + (0.8 * i) / k, marker('o' + i))
        );
      const pairsAt = [0.5, 0.25, 0.75, 0.125];
      const leaves: Record<string, () => Animation> = {
        pair: () => par(marker('a'), marker('b'), hold(1)),
        c: () => par(marker('a'), marker('b'), at(0.5, marker('c')), hold(1)),
        other: () =>
          par(
            marker('a'),
            marker('b'),
            at(-1, par(marker('other'), hold(1))),
            hold(1)
          ),
        pairs: () =>
          par(
            marker('a'),
            marker('b'),
            at(0.5, par(marker('c'), marker('d'))),
            hold(1)
          ),
        cut7: () =>
          par(
            marker('a'),
            marker('b'),
            at(
              -1,
              par(
                ...Array.from({ length: 7 }, (_, i) => marker('c' + i)),
                hold(1)
              )
            ),
            hold(1)
          ),
        seven: () => par(marker('a'), marker('b'), ...others(7), hold(1)),
        thirty: () => par(marker('a'), marker('b'), ...others(30), hold(1)),
        pairs5: () =>
          par(
            marker('a'),
            marker('b'),
            ...pairsAt.map((t, i) =>
              at(t, par(marker('p' + i + 'a'), marker('p' + i + 'b')))
            ),
            hold(1)
          ),
        perLevel: () => par(marker('a'), marker('b'), hold(1)),
      };
      const tree = (leaf: () => Animation, levels: number) => {
        let x = leaf();
        for (let i = 0; i < levels; i++) {
          x = repeat(x, { iterations: 2 });
          if (leaf === leaves['perLevel'])
            x = par(x, at(0.3 + 0.01 * i + 2 ** -20, marker('l' + i)));
        }
        return reverse(
          repeat(par(x, far('plus')), { iterations: 64, gap: 1, yoyo: true })
        );
      };
      const warmVisits = (name: string, levels: number) => {
        const t = tree(leaves[name]!, levels);
        const d = t.duration;
        const p = createProgram();
        p.place(t, { at: 0 });
        const first = p.markersBetween(d / 4, (3 * d) / 4);
        const n = 32 * 2 ** levels;
        // The middle half: 32 of the 64 copies, each with the nest's.
        const names = { pair: 'ab', c: 'abc', other: 'ab', pairs: 'abcd' }[
          name
        ];
        if (names)
          expect(first.map((m) => [m.name, m.count])).toEqual(
            names.split('').map((m) => [m, n])
          );
        else {
          const kept = { cut7: 2, seven: 9, thirty: 32, pairs5: 10 }[name];
          if (kept) expect(first).toHaveLength(kept);
          expect(first.slice(0, 2).map((m) => [m.name, m.count])).toEqual([
            ['a', n],
            ['b', n],
          ]);
        }
        expect(first[0]!.time).toBe(first[1]!.time);
        const warm = visiting(() => p.markersBetween(d / 4, (3 * d) / 4));
        expect(warm.got).toEqual(first);
        if (levels === 4) {
          const q = createProgram();
          q.place(tree(leaves[name]!, levels), { at: 0 });
          walkTuning.checkCounts = true;
          try {
            expect(
              counting(16, () => q.markersBetween(d / 4, (3 * d) / 4))
            ).toEqual(everyCopy(() => q.markersBetween(d / 4, (3 * d) / 4)));
          } finally {
            walkTuning.checkCounts = false;
          }
        }
        return warm.visits;
      };
      const [four, eight, sixteen] = [4, 8, 16].map((levels) =>
        warmVisits('pair', levels)
      ) as [number, number, number];
      // A few nodes a level, not the copies of the nest.
      expect(sixteen, 'with the depth, not the copies').toBeLessThan(
        eight + 8 * 50
      );
      expect(eight).toBeLessThan(four + 4 * 50);
      expect(sixteen).toBeLessThan(1000);
      for (const name of ['c', 'other', 'pairs']) {
        const few = warmVisits(name, 4);
        const many = warmVisits(name, 16);
        expect(many, `${name}: with the depth, not the copies`).toBeLessThan(
          few + 12 * 50
        );
        expect(many, name).toBeLessThan(1000);
      }
      for (const [name, levels, most] of [
        ['cut7', 16, 1000],
        ['seven', 16, 1000],
        ['thirty', 16, 1500],
        ['pairs5', 12, 1200],
        ['perLevel', 16, 1000],
      ] as const) {
        const few = warmVisits(name, 4);
        const many = warmVisits(name, levels);
        expect(many, `${name}: with the depth, not the copies`).toBeLessThan(
          few + (levels - 4) * 60
        );
        expect(many, name).toBeLessThan(most);
      }
      // What of a list is kept is decided by the entries of the markers
      // sought: Sol's yoyo of copies 2^-53 / N apart with `z` tied among
      // them, where each copy's `b` lies far before it (a rounding past a
      // start cut). Its times widened the list's extremes, so the count
      // read the list and then walked the copy anyway: 246 visits a warm
      // report where round 7 took 204.
      const n = 1024;
      const gap = 2 ** -53 / n;
      const c = repeat(seq(hold(0.1), marker('b')), {
        iterations: 4,
        gap: 0.3,
      });
      const a = repeat(par(marker('a'), at(-c.duration, c)), {
        iterations: n,
        gap,
        yoyo: true,
      });
      const sol = createProgram();
      sol.place(reverse(par(a, at(0.75 * n * gap, marker('z')), hold(1))), {
        at: 0,
      });
      const before = sol.markersBetween(0, 1);
      const again = visiting(() => sol.markersBetween(0, 1));
      expect(again.got).toEqual(before);
      expect(again.visits, "the sought entries' extremes").toBeLessThan(225);
    });

    test('each warp looks at the markers sought below it', () => {
      // Astra: a balanced par of M linear warps, each with M markers of its
      // own at 1/M to 1, in a two-copy repeat in 32 reversed yoyo copies:
      // each tied time seeks M markers, one in each warp. Each warp looked
      // at all M in each count: visits grew with M^3 (28.4 million a warm
      // report at M = 128).
      const seen = [8, 16, 32].map((m) => {
        const warps = Array.from({ length: m }, (_, j) =>
          warp(
            par(
              ...Array.from({ length: m }, (_, k) =>
                at((k + 1) / m, marker(`w${j}_${k}`))
              )
            ),
            1,
            'linear'
          )
        );
        let level: Animation[] = warps;
        while (level.length > 1) {
          const next: Animation[] = [];
          for (let i = 0; i < level.length; i += 2)
            next.push(par(level[i]!, level[i + 1]!));
          level = next;
        }
        const tree = () =>
          reverse(
            repeat(par(repeat(level[0]!, { iterations: 2 }), far('plus')), {
              iterations: 32,
              gap: 1,
              yoyo: true,
            })
          );
        const d = tree().duration;
        const p = createProgram();
        p.place(tree(), { at: 0 });
        const first = p.markersBetween(d / 4, (3 * d) / 4);
        expect(first).toHaveLength(m * m);
        const warm = visiting(() => p.markersBetween(d / 4, (3 * d) / 4));
        expect(warm.got).toEqual(first);
        if (m === 8)
          expect(
            counting(16, () => p.markersBetween(d / 4, (3 * d) / 4))
          ).toEqual(everyCopy(() => p.markersBetween(d / 4, (3 * d) / 4)));
        return warm.visits;
      });
      const [, sixteen, thirtyTwo] = seen as [number, number, number];
      // M^2 markers reported: about four times the visits a doubling.
      expect(thirtyTwo, 'with the markers, not M^3').toBeLessThan(5 * sixteen);
    });

    test('the markers sought below a node: looked up, walked for again, and never counted otherwise', () => {
      // A count for a search finds the markers sought below a node by a
      // walk of their ways, where that costs fewer looks than the list's
      // entries or the markers sought. In the reversed yoyo copies:
      const yoyo = (x: Animation) =>
        reverse(
          repeat(par(x, far('plus')), { iterations: 32, gap: 1, yoyo: true })
        );
      const report = (tree: Animation, check = false) => {
        const d = tree.duration;
        const p = createProgram();
        p.place(tree, { at: 0 });
        const ask = () => p.markersBetween(d / 4, (3 * d) / 4);
        if (check) {
          // Every count of a search made again with no lookup, every
          // list read whole: a walk that missed a marker would count
          // fewer.
          const q = createProgram();
          q.place(tree, { at: 0 });
          const asked = () => q.markersBetween(d / 4, (3 * d) / 4);
          walkTuning.checkCounts = true;
          try {
            expect(counting(16, asked)).toEqual(everyCopy(asked));
          } finally {
            walkTuning.checkCounts = false;
          }
        }
        // The entries kept in lists and their indexes, made from here.
        walkTuning.sums = 0;
        const first = visiting(ask);
        const warm = visiting(ask);
        expect(warm.got).toEqual(first.got);
        return {
          got: first.got,
          first: first.visits,
          visits: warm.visits,
          sums: walkTuning.sums,
        };
      };
      // Astra: m groups of at(-0.9, repeat(child, 2)), each child four
      // markers at each of m shared times and nine after 0.9 that are its
      // group's own. The middle half asks for the nine-entry list of the
      // cut first, and the walk for the 4m markers sought came to its
      // bound there; it was not made again for the whole list, and each
      // group looked up all 4m at each tied time, four of them its own:
      // 52,786 visits a warm report at m = 16, 133,442 at 24 (740,210 at
      // 48, 267 ms; with it walked again 330,098).
      const groups = (m: number, k = 4) =>
        par(
          ...Array.from({ length: m }, (_, g) =>
            at(
              -0.9,
              repeat(
                par(
                  hold(1),
                  ...Array.from({ length: m * k }, (_, i) =>
                    at(
                      0.2 + (0.5 * (Math.floor(i / k) + 0.5)) / m,
                      marker(`g${g}t${Math.floor(i / k)}q${i % k}`)
                    )
                  ),
                  ...Array.from({ length: 9 }, (_, i) =>
                    at(
                      0.9 + (0.09 * (g * 9 + i + 1)) / (m * 9 + 1),
                      marker(`s${g}_${i}`)
                    )
                  )
                ),
                { iterations: 2 }
              )
            )
          )
        );
      const small = report(yoyo(groups(3)), true);
      expect(small.got).toHaveLength(3 * (3 * 4 + 9));
      expect(report(yoyo(groups(24))).visits, 'walked again').toBeLessThan(
        100000
      );
      // Astra: 32 markers a group at each time, 6 groups. The walk's
      // nodes are visits when they are queued, and counted before a
      // node's children are made, so it stops where a seq or par would
      // take it past its bound: 30,986 visits a warm report where they
      // were made and queued first.
      expect(report(yoyo(groups(6, 32))).visits, 'children').toBeLessThan(
        30500
      );
      // Astra: 8 parallel repeats of 2.25 copies, each child one marker at
      // 0.1 and 16 at each of five shared times (81 entries). The markers
      // found below a child (16) are kept for the search, and the quarter
      // copy's list holds one entry: it is read, with no index made for
      // it (8 more entries kept, and 16 looks for one).
      const quarters = par(
        ...Array.from({ length: 8 }, (_, g) =>
          repeat(
            par(
              hold(1),
              at(0.1, marker(`c${g}`)),
              ...Array.from({ length: 80 }, (_, i) =>
                at(0.4 + Math.floor(i / 16) / 10, marker(`g${g}t${i}`))
              )
            ),
            { iterations: 2.25 }
          )
        )
      );
      const q = report(yoyo(quarters), true);
      expect(q.sums, 'no index for one entry').toBeLessThanOrEqual(1305);
      expect(q.visits).toBeLessThan(29300);
      // w linear warps of 8 markers at 8 shared times, in copies covered
      // from neither side: each tied time seeks w markers, one a warp, and
      // its counts look at each warp in many copies, min(8, w) looks each.
      // The walk for the one below it is made the second time (a first
      // report, 11,277 visits at w = 8 where it never was), and ends where
      // it comes to its looks, 4 at w = 4 (6,387 where it stopped there).
      const lin = (x: Animation) => warp(x, 1, 'linear');
      const neither = (
        w: number,
        {
          copies = 5000,
          box = lin,
          leaf = (x: Animation) => x,
        }: {
          copies?: number;
          box?: (x: Animation) => Animation;
          leaf?: (x: Animation) => Animation;
        } = {}
      ) =>
        repeat(
          par(
            ...Array.from({ length: w }, (_, j) =>
              box(
                par(
                  hold(1),
                  ...Array.from({ length: 8 }, (_, k) =>
                    at((k + 1) / 9, leaf(marker(`w${j}_${k}`)))
                  )
                )
              )
            ),
            far('plus'),
            reverse(far('minus'))
          ),
          { iterations: copies, gap: 0.5 }
        );
      const four = report(neither(4), true);
      expect(four.got).toHaveLength(4 * 8);
      expect(four.first, 'at its looks').toBeLessThan(6250);
      expect(report(neither(8)).first, 'the second look').toBeLessThan(10900);
      // Opus: the walk goes on below a warp under the node, a warp in a
      // warp or one around each marker. One that stopped at it found no
      // marker sought below it.
      for (const shape of [
        { box: (x: Animation) => lin(lin(x)) },
        { leaf: (x: Animation) => lin(par(hold(0.01), x)) },
      ])
        expect(
          report(neither(8, { copies: 500, ...shape }), true).got
        ).toHaveLength(64);
      // Opus: each marker under 100 nested at(0, …). The walk's bound
      // counts the nodes it has queued, not a node's children alone: a
      // first report takes 24,589 visits at w = 8, 29,837 where it did not.
      const deep = (x: Animation) => {
        for (let i = 0; i < 100; i++) x = at(0, x);
        return x;
      };
      expect(report(neither(8, { leaf: deep })).first, 'deep').toBeLessThan(
        26500
      );
    });

    test("a count that keeps a whole warp takes its markers' totals", () => {
      // Sol: copies of a tied pair under a linear warp of 1, that warp in a
      // two-copy repeat beside the outlier, in 512 reversed yoyo copies at
      // 2^59. A count that kept the whole warp read each sought marker's
      // places in its occurrences, one a copy: its totals are in its list.
      const S = 2 ** 59;
      const seen = [256, 1024].map((copies) => {
        const inner = warp(
          repeat(par(marker('a'), marker('b'), hold(1)), {
            iterations: copies,
          }),
          1,
          'linear'
        );
        const tree = reverse(
          repeat(par(repeat(inner, { iterations: 2 }), far('plus')), {
            iterations: 512,
            gap: 1,
            yoyo: true,
          })
        );
        const d = tree.duration;
        const p = createProgram();
        p.place(tree, { at: S });
        const first = p.markersBetween(S + d / 4, S + (3 * d) / 4);
        expect(first.map((m) => m.count)).toEqual([
          256 * 2 * copies,
          256 * 2 * copies,
        ]);
        const warm = visiting(() =>
          p.markersBetween(S + d / 4, S + (3 * d) / 4)
        );
        expect(warm.got).toEqual(first);
        return warm.visits;
      });
      // A report walks the warp's child, copy by copy, as on main, and
      // reads its occurrences' list a few times: about 15 visits a copy.
      // The counts' scans added two a copy each, 270 a copy in all.
      const [few, many] = seen as [number, number];
      expect(many - few, 'a few visits a copy, for the report').toBeLessThan(
        20 * (1024 - 256)
      );
      expect(many).toBeLessThan(20 * 1024);
    });

    test('a count adds a run of copies that share a start once for each of them', () => {
      // Astra, Sol: past 2^53 copies of a yoyo the copies the start cut
      // leaves share starts, eight or so to a double, and each group is
      // walked once with a multiplier; inside it a count adds the runs of
      // the inner repeat's copies, which each stand for the group's
      // copies. Without the multiplier: 72 for 4,608 (the walk of each of
      // the last 2,000 copies alone in its place gives 4,608 and 504).
      const inner = repeat(par(marker('m'), speed(over('a'), 2 ** -65)), {
        iterations: 18,
        gap: 1,
      });
      const middle = repeat(inner, { iterations: 2 ** 56, yoyo: true, gap: 1 });
      const tree = () => loop(at(-middle.duration, middle), { gap: 1 });
      const counts = (ms: MarkerReport[]) =>
        ms.map((m) => [m.name, m.count, m.time]);
      for (const [a, b, want] of [
        [-1, 63, [['m', 4608, 0]]],
        [0.5, 7.25, [['m', 504, 1]]],
      ] as const) {
        const p = createProgram();
        p.place(tree(), { at: 0 });
        expect(counts(p.markersBetween(a, b))).toEqual(want);
        expect(counts(counting(0, () => p.markersBetween(a, b)))).toEqual(want);
      }
      // Where it reports the same without it, each count checked by
      // walking its runs: 3,672 at 4 either way, but the counts differ.
      walkTuning.checkCounts = true;
      try {
        const p = createProgram();
        p.place(tree(), { at: 0 });
        expect(counts(p.markersBetween(3, 54))).toEqual([['m', 3672, 4]]);
      } finally {
        walkTuning.checkCounts = false;
      }
    });

    test('nested repeats whose copies are compared at every level, against the walk of every copy', () => {
      // Astra, Opus: outlying markers at every level keep every copy from
      // being held whole, so each level's tests walk the level below, and
      // its counts add runs with no walk, each checked against walking
      // them; with a tie, and yoyos.
      walkTuning.checkCounts = true;
      onTestFinished(() => {
        walkTuning.checkCounts = false;
      });
      const shapes: (() => Animation)[] = [];
      for (const yoyo of [false, true]) {
        shapes.push(() => {
          let x: Animation = par(far('plus'), reverse(far('minus')));
          for (let i = 0; i < 3; i++)
            x = repeat(x, { iterations: 20, gap: 1, yoyo: yoyo && i === 1 });
          return x;
        });
        shapes.push(() => {
          let x: Animation = par(
            seq(marker('a'), hold(1), marker('b')),
            far('f'),
            reverse(far('g'))
          );
          for (let i = 0; i < 3; i++)
            x = repeat(x, {
              iterations: i === 1 ? 7.5 : 12,
              gap: 0.5,
              yoyo: yoyo && i !== 1,
            });
          return par(x, seq(hold(x.duration * 0.37), marker('z')));
        });
      }
      // Whole copies inside a count, and past 2^53 inner copies that share
      // a start, counted together: checked against walking them, and the
      // same each way.
      for (const k of [20, 1e20]) {
        const p = createProgram();
        p.place(
          loop(
            par(
              repeat(seq(hold(1), marker('m')), { iterations: k }),
              far('f'),
              reverse(far('g'))
            ),
            { gap: 0.5 }
          ),
          { at: 0 }
        );
        const per = k + 0.5;
        for (const [a, b] of [
          [-1, 40.25 * per],
          [3.3 * per, 17.6 * per],
        ] as const) {
          const got = counting(16, () => p.markersBetween(a, b));
          expect(got[0]!.count).toBeGreaterThan(10 * k);
          expect(counting(0, () => p.markersBetween(a, b))).toEqual(got);
          if (k === 20)
            expect(got).toEqual(everyCopy(() => p.markersBetween(a, b)));
        }
      }
      // And a count of runs inside copies that share a start, which count
      // as many times as they are.
      const inner = repeat(par(marker('m'), far('f2'), reverse(far('g2'))), {
        iterations: 20,
        gap: 1,
      });
      const middle = repeat(inner, { iterations: 1e20 });
      const deep = createProgram();
      deep.place(loop(par(middle, far('f'), reverse(far('g'))), { gap: 0.5 }), {
        at: 0,
      });
      const per = middle.duration + 0.5;
      const got = counting(16, () => deep.markersBetween(-1, 12.4 * per));
      expect(got[0]!.count).toBeGreaterThan(1e20);
      expect(counting(0, () => deep.markersBetween(-1, 12.4 * per))).toEqual(
        got
      );
      for (const shape of shapes) {
        const d = shape().duration;
        for (const [a, b] of [
          [-1, 0.37 * d],
          [0.21 * d, 0.63 * d],
          [0.5 * d, 0.5 * d + 3.25],
          [0, 0.875 * d],
        ] as const) {
          const p = createProgram();
          p.place(shape(), { at: 0 });
          const want = everyCopy(() => p.markersBetween(a, b));
          expect(counting(16, () => p.markersBetween(a, b))).toEqual(want);
          expect(counting(0, () => p.markersBetween(a, b))).toEqual(want);
        }
      }
      // About 4.5 s alone at a load of 2: the default 5 s is not enough on
      // a shared machine.
    }, 30_000);

    test("a yoyo's reversed copies covered from neither side", () => {
      // Markers 2^60 times a rounding before and after: in a yoyo loop the
      // reversed copies are compared by their ranges the other way round.
      const tree = () =>
        loop(
          par(
            marker('a'),
            over('b'),
            speed(over('plus'), 2 ** -60),
            reverse(speed(over('minus'), 2 ** -60))
          ),
          { gap: 1, yoyo: true }
        );
      for (const [a, b] of [
        [10.5, 200.25],
        [174.50967724435034, 394.61096771992743],
      ] as const) {
        const p = createProgram();
        p.place(tree(), { at: 3e-14 });
        const want = everyCopy(() => p.markersBetween(a, b));
        expect(counts(want)[0]![1]).toBeGreaterThan(100);
        expect(counting(16, () => p.markersBetween(a, b))).toEqual(want);
        expect(counting(0, () => p.markersBetween(a, b))).toEqual(want);
      }
    });

    test('lists for a cut passed down through copies are let go two reports on', () => {
      // Astra: the start cut is passed down to every copy of the loop, so
      // each seek's last copy asks its child for a list by a new end.
      const p = createProgram();
      p.place(at(-1, loop(par(marker('m'), reverse(far('b'))), { gap: 1 })), {
        at: 0,
      });
      walkTuning.sums = 0;
      let most = 0;
      let seeks = 0;
      for (let n = 16; n < 2016; n++) {
        const { visits, got } = visiting(() => p.markersBetween(-1, n));
        expect(got[0]!.count).toBe(n + 1);
        most = Math.max(most, visits);
        seeks += visits;
      }
      expect(walkTuning.sums).toBeLessThan(100);
      // The walks that compare two copies' ranges read the lists the
      // counts keep, by the ends those share (94 a seek without, with the
      // entries of the lists read).
      expect(seeks / 2000).toBeLessThan(87);
      expect(most).toBeLessThan(200);
      // Lists that seeks come back to every few reports are kept: a start
      // cut, a reverse and a start cut at each of ten levels, sought at
      // random. Keeping only what the last two reports used walked twice
      // as many nodes.
      let a: Animation = seq(marker('s'), hold(10), marker('e'));
      for (let i = 0; i < 10; i++)
        a = at(
          -3,
          reverse(at(-2, repeat(a, { iterations: 2.5, yoyo: i % 2 === 0 })))
        );
      const q = createProgram();
      q.place(loop(a), { at: 0 });
      const rnd = rng(12345);
      let sum = 0;
      for (let i = 0; i < 600; i++) {
        const { visits } = visiting(() => q.markersBetween(0, rnd() * 1e9));
        if (i >= 300) sum += visits;
      }
      expect(sum / 300).toBeLessThan(90);
    });
  });

  test("a warp's tie search looks at the markers beneath it", () => {
    // Astra: a balanced par of warps of one marker each, all tied at 1.
    // A search for all of them comes to every warp, which looked at every
    // marker sought.
    const n = 512;
    let level: Animation[] = Array.from({ length: n }, (_, i) =>
      warp(seq(hold(1), marker(String(i))), 1, 'linear')
    );
    while (level.length > 1) {
      const next: Animation[] = [];
      for (let i = 0; i < level.length; i += 2)
        next.push(par(level[i]!, level[i + 1]!));
      level = next;
    }
    const p = createProgram();
    p.place(level[0]!, { at: 0 });
    const { visits, got } = visiting(() => p.markersBetween(0, 1));
    expect(got.map((m) => m.name)).toEqual(
      Array.from({ length: n }, (_, i) => String(i))
    );
    // A warp: its child's walk, its occurrence read for its sums, in its
    // list and at its place, its marker looked at, and its precedence
    // read.
    expect(visits).toBeLessThan(16 * n);
    expect(got).toEqual(everyCopy(() => p.markersBetween(0, 1)));
  });

  test('the walk for the ways under a warp ends inside a warp below it', () => {
    // a and b tie at 0; b is the first occurrence of a warp inside the
    // warp, ahead of 5,000 copies. The walk for their ways ends at b, and
    // so does the walk of the inner warp's child it is in.
    const copies = 5000;
    const inner = warp(
      seq(
        marker('b'),
        repeat(seq(hold(1), marker('c')), { iterations: copies })
      ),
      copies,
      'linear'
    );
    const p = createProgram();
    p.place(warp(par(marker('a'), inner), copies, 'linear'), { at: 0 });
    const { visits, got } = visiting(() => p.markersBetween(-1, 0));
    expect(brief(got)).toEqual(['a@0', 'b@0']);
    // The occurrences' walk, 2 nodes a copy, the two warps' lists read
    // for their sums and their places by marker, and a few for the ways.
    expect(visits).toBeLessThan(5 * copies + 100);
    expect(got).toEqual(everyCopy(() => p.markersBetween(-1, 0)));
  });

  test('with the way up kept, a small node is walked only where it has a first time', () => {
    // 19.9 copies a level, ten levels, in a loop. The two markers tie from
    // one copy to the next, so the tally keeps the way up, and walks a
    // small node (the innermost repeat) where it could read its list. A
    // seek reaches twenty of those at the level above: only the first
    // holds a first time, and the others are read.
    let a: Animation = seq(marker('s'), hold(10), marker('e'));
    for (let i = 0; i < 10; i++) a = repeat(a, { iterations: 19.9 });
    const p = createProgram();
    p.place(loop(a), { at: 0 });
    let worst = 0;
    for (let i = 1; i <= 20; i++) {
      const t = 1e6 * i * 1.37 + 0.123 * i;
      const { visits, got } = visiting(() => p.markersBetween(0, t));
      expect(got.map((m) => m.name)).toEqual(['s', 'e']);
      if (i > 3) worst = Math.max(worst, visits);
    }
    expect(worst).toBeLessThan(400);
  });

  test('a tree deeper than the call stack takes a call a level', () => {
    // 480 levels of a repeat, a start cut and a seq, which the walk of
    // every copy takes a call a node for. And chains of one combinator.
    let a: Animation = seq(hold(1), marker('first'));
    for (let i = 0; i < 480; i++) {
      a = repeat(at(-1, seq(hold(2), a, hold(1), marker(`m${i}`))), {
        iterations: 1 + Number.EPSILON,
      });
    }
    const p = createProgram();
    p.place(a, { at: 0 });
    const got = p.markersBetween(-1, 962);
    expect(got).toHaveLength(481);
    expect(everyCopy(() => p.markersBetween(-1, 962))).toEqual(got);
    // 1,000 repeats of two copies, each counted: 2^1000 crossings.
    let nest: Animation = seq(hold(1), marker('m'));
    for (let i = 0; i < 1000; i++) nest = repeat(nest, { iterations: 2 });
    const r = createProgram();
    r.place(nest, { at: 0 });
    walkTuning.blockMin = 0;
    expect(
      r.markersBetween(-1, nest.duration + 1).map((m) => [m.name, m.count])
    ).toEqual([['m', 2 ** 1000]]);
    walkTuning.blockMin = 16;
    const chains: [string, (a: Animation, i: number) => Animation][] = [
      ['at', (c) => at(1, c)],
      ['speed', (c, i) => speed(c, i % 2 === 0 ? 2 : 0.5)],
      ['reverse', (c) => reverse(c)],
      ['seq', (c, i) => seq(hold(1), c, marker(`m${i}`))],
      ['warp', (c) => warp(c, c.duration, 'linear')],
    ];
    for (const [name, wrap] of chains) {
      let c: Animation = seq(hold(1), marker('first'), hold(1));
      for (let i = 0; i < 1000; i++) c = wrap(c, i);
      const q = createProgram();
      q.place(c, { at: 0 });
      const all = q.markersBetween(-1, c.duration + 1);
      expect(all.length, name).toBe(name === 'seq' ? 1001 : 1);
      expect(
        everyCopy(() => q.markersBetween(-1, c.duration + 1)),
        name
      ).toEqual(all);
    }
  });
});
