// The on-air review's round 8 probes of tempo (packages/tempo-adapter/ONAIR.md,
// "The moot's probes"), as regression tests: the live player's dropped periods
// must leave Core's index of dormant targets (Astra, Opus, Fable), and a
// place must look up only the targets it binds (Sol).
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, test } from 'vitest';
import * as now from '../src/index.ts';
import { createPlayer, fromTo, to } from '../src/index.ts';
import { FakeClock } from './support/fake-clock.ts';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
const collect = async () => {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
    gc();
  }
};

describe('live resets drop the periods with dormant targets (Astra, round 8 of the on-air review)', () => {
  for (const N of [1, 32, 128])
    test(`N=${N}: a render after each reset reads isConnected on no target of an earlier period`, () => {
      const results = [];
      for (const lib of [now] as const) {
        let t = 0;
        let visits = 0;
        let cumulative = 0;
        const clock = {
          now: () => t,
          frame: () => () => {},
          timeout: () => () => {},
        };
        const p = lib.createPlayer({ clock });
        const host = document.createElement('div');
        document.body.append(host);
        try {
          for (let i = 0; i < N; i++) {
            const el = document.createElement('div');
            host.append(el);
            const get = Object.getOwnPropertyDescriptor(
              Node.prototype,
              'isConnected'
            )!.get!;
            Object.defineProperty(el, 'isConnected', {
              get() {
                visits++;
                return get.call(this);
              },
            });
            p.play(
              lib.fromTo(
                el,
                { opacity: 0 },
                { opacity: 1, duration: 100, ease: 'linear' }
              )
            );
            t += 10;
            el.remove();
            p.write();
            t += 10;
            p.reset();
            visits = 0;
            t += 1;
            p.update(() => {});
            cumulative += visits;
          }
          visits = 0;
          t += 10;
          p.update(() => {});
          results.push({ final: visits, cumulative });
        } finally {
          p.dispose();
          host.remove();
        }
      }
      expect(results[0]).toEqual({ final: 0, cumulative: 0 });
    });
});

describe('a dormant target in every dropped period (Opus, round 8)', () => {
  test('2000 cycles: no element of an earlier period alive, plays cost what they cost early', async () => {
    const N = Number(process.env.LEAK_N ?? 2000);
    const host = document.createElement('div');
    document.body.append(host);
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const refs: WeakRef<object>[] = [];
    const keep = document.createElement('i');
    keep.style.opacity = '1';
    host.append(keep);
    let t = 0;
    const plays = (k: number) => {
      const s = performance.now();
      for (let i = 0; i < k; i++) {
        t += 10;
        clock.advance(t);
        player.play(to(keep, { opacity: 0.4, duration: 5, ease: 'linear' }));
      }
      return performance.now() - s;
    };
    // One cycle in a sync function: a block-scoped local of the async test
    // stays in its suspended frame across the `await`, and would hold the
    // last element (see player.test.ts, Opus's reset-retain probe).
    const cycle = () => {
      const el = document.createElement('b');
      el.style.opacity = '1';
      host.append(el);
      refs.push(new WeakRef(el));
      clock.advance((t += 100));
      player.play(
        to([el, keep], { opacity: 0.5, duration: 1000, ease: 'linear' })
      );
      clock.advance((t += 100));
      clock.tick();
      el.remove();
      clock.advance((t += 100));
      clock.tick(); // a write finds el detached: dormant
      clock.advance((t += 100));
      player.reset(); // drops the earlier period
      clock.tick();
    };
    const early = plays(200);
    for (let k = 0; k < N; k++) cycle();
    const late = plays(200);
    await collect();
    const alive = refs.filter((r) => r.deref() !== undefined).length;
    console.log(
      `opus r8 leak N=${N}: alive ${alive}, periods ${player.core.periods.length}, 200 plays early ${early.toFixed(1)} ms, late ${late.toFixed(1)} ms`
    );
    expect(player.core.periods.length).toBe(1);
    expect(alive).toBe(0);
    player.dispose();
    host.remove();
  }, 120_000);
});

describe('a row the render makes again, then the reset of the stop (Fable, round 8)', () => {
  async function cycles(n: number, detach: boolean) {
    const clock = new FakeClock();
    const player = createPlayer({ clock });
    const placements: WeakRef<object>[] = [];
    const rows: WeakRef<object>[] = [];
    const periods: WeakRef<object>[] = [];
    let t = 0;
    const times: number[] = [];
    // One cycle in a sync function: a block-scoped local of the async
    // function stays in its suspended frame across the `await`, and would
    // hold the last row (see player.test.ts, Opus's reset-retain probe).
    const cycle = () => {
      const t0 = performance.now();
      const row = document.createElement('div');
      document.body.append(row);
      placements.push(
        new WeakRef(
          player.play(
            fromTo(
              row,
              { opacity: 0 },
              { opacity: 1, duration: 1e7, fill: 'none' }
            )
          ).placement
        )
      );
      periods.push(new WeakRef(player.core.period));
      rows.push(new WeakRef(row));
      clock.moveTo((t += 10));
      clock.tick(t);
      if (detach) player.update(() => row.remove());
      clock.moveTo((t += 10));
      clock.tick(t);
      player.reset();
      if (!detach) row.remove();
      times.push(performance.now() - t0);
    };
    for (let i = 0; i < n; i++) cycle();
    const k = Math.max(1, Math.floor(n / 10));
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    await collect();
    const alive = (refs: WeakRef<object>[]) =>
      refs.filter((w) => w.deref() !== undefined).length;
    const out = {
      placements: alive(placements),
      rows: alive(rows),
      periods: alive(periods),
      held: player.core.periods.length,
      first: sum(times.slice(k, 2 * k)),
      last: sum(times.slice(-k)),
    };
    player.dispose();
    return out;
  }
  const sizes = (process.env.R8_FABLE_N ?? '200,2000').split(',').map(Number);
  for (const n of sizes)
    test(`${n} cycles, the bound row out of the page before the reset: nothing of an earlier period alive`, async () => {
      const out = await cycles(n, true);
      console.log(
        `fable r8 n=${n}: alive placements ${out.placements} rows ${out.rows} periods ${out.periods}; ms first 10% ${out.first.toFixed(1)}, last 10% ${out.last.toFixed(1)}`
      );
      expect(out.held).toBe(1);
      expect(out.periods).toBe(0);
      expect(out.rows).toBe(0);
      expect(out.placements).toBe(0);
    }, 120_000);
});

describe('a reset wakes the dormant targets of the periods before it (ONAIR.md, question 30)', () => {
  test('a program that holds 64 periods with a dormant target each: a render reads isConnected on none of them, and a write in an earlier period changes nothing', () => {
    const p = now.createProgram();
    const stage = document.createElement('div');
    document.body.append(stage);
    let visits = 0;
    const get = Object.getOwnPropertyDescriptor(
      Node.prototype,
      'isConnected'
    )!.get!;
    const els: HTMLElement[] = [];
    for (let i = 0; i < 64; i++) {
      const el = document.createElement('i');
      Object.defineProperty(el, 'isConnected', {
        get() {
          visits++;
          return get.call(this);
        },
      });
      stage.append(el);
      els.push(el);
      p.place(fromTo(el, { opacity: 0 }, { opacity: 1, duration: 10 }), {
        at: i * 100,
      });
      p.update(i * 100 + 20, () => el.remove());
      expect(p.core.periods.at(-1)!.dormant.size).toBe(1);
      p.reset({ at: i * 100 + 30 });
      // Awake again in its period, which the program still holds.
      expect(p.core.dormantIndex().size).toBe(0);
    }
    expect(p.core.periods.length).toBe(65);
    const styles = () => els.map((e) => e.getAttribute('style')).join('|');
    const before = styles();
    visits = 0;
    p.update(6500, () => {});
    // Before, the pass after the render read all 64.
    expect(visits).toBe(0);
    // A write in an earlier period looks again, finds its target out of
    // the page, and writes nothing.
    p.write(1405);
    expect(visits).toBe(1);
    expect(p.core.periods[14]!.dormant.has(els[14]!)).toBe(true);
    expect(styles()).toBe(before);
    stage.remove();
  });
});

describe('a place looks up only the targets it binds (Sol, round 8)', () => {
  test('64 held periods with a dormant target each: a place of a new target visits none of them', () => {
    const p = now.createProgram();
    const stage = document.createElement('div');
    document.body.append(stage);
    let visits = 0;
    for (let i = 0; i < 64; i++) {
      const el = document.createElement('i');
      stage.append(el);
      p.place(fromTo(el, { opacity: 0 }, { opacity: 1, duration: 10 }), {
        at: i * 100,
      });
      p.update(i * 100 + 20, () => el.remove());
      const period = p.core.periods.at(-1)!;
      expect(period.dormant.size).toBe(1);
      const real = period.dormant.delete.bind(period.dormant);
      period.dormant.delete = (target: object) => {
        visits++;
        return real(target);
      };
      p.reset({ at: i * 100 + 30 });
    }
    for (let i = 0; i < 2; i++) {
      const el = document.createElement('i');
      stage.append(el);
      visits = 0;
      p.place(fromTo(el, { opacity: 0 }, { opacity: 1, duration: 10 }), {
        at: 6500 + i * 100,
      });
      // Before the index by target it visited all 64.
      expect(visits).toBe(0);
    }
    stage.remove();
  });

  function rng(seed: number) {
    return () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function world(api: any) {
    const stage = document.createElement('div');
    document.body.append(stage);
    const els = [0, 1, 2, 3].map((i) => {
      const e = document.createElement('i');
      e.style.opacity = '0.25';
      e.style.width = `${10 + i}px`;
      return e;
    });
    stage.append(...els);
    const p = api.createProgram();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let marks: any[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let placed: any[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let resets: any[] = [];
    const shown = (b: number, c: number) =>
      els.filter((_, i) => (b * 4 + c) & (1 << i));
    const run = (op: string, a: number, b: number, c: number, t: number) => {
      try {
        if (op === 'place')
          placed.push(
            p.place(
              api.fromTo(
                [els[a], els[(a + 1) % 4]],
                { opacity: 0, width: '10px' },
                {
                  opacity: b / 2,
                  width: `${10 + c * 10}px`,
                  duration: 200,
                  ease: 'linear',
                }
              ),
              { at: t }
            )
          );
        if (op === 'capture')
          placed.push(
            p.place(
              api.to(els[a], {
                opacity: b / 2,
                width: `${20 + c * 10}px`,
                duration: 200,
                ease: 'linear',
              }),
              { at: t }
            )
          );
        if (op === 'bad')
          p.place(api.to(els[a], { opacity: 'bad', duration: 100 }), { at: t });
        if (op === 'render')
          p.update(t, () => stage.replaceChildren(...shown(b, c)));
        if (op === 'forced')
          p.update(t, () => stage.replaceChildren(...shown(b, c)), {
            inPage: new Set(els.filter((_, i) => i === a)),
          });
        if (op === 'invalidate') p.invalidate(els[a]);
        if (op === 'restore') p.restore();
        if (op === 'mark') marks.push(p.mark());
        if (op === 'rewind' && marks.length) {
          const j = (a + b) % marks.length;
          p.rewind(marks[j]);
          marks = marks.slice(0, j + 1);
          placed = placed.filter((x) => p.core.entries.includes(x));
          resets = resets.filter((x) => p.core.entries.includes(x));
        }
        if (op === 'reset') resets.push(p.reset({ at: t }));
        if (op === 'drop' && resets.length) {
          const r = resets[(a + b) % resets.length];
          p.dropBefore(r);
          marks = marks.filter((m) => m.entries === 0);
          placed = placed.filter((x) => p.core.entries.includes(x));
          resets = resets.filter((x) => p.core.entries.includes(x));
        }
        if (op === 'truncate') {
          const r = resets[(a + b) % resets.length];
          p.truncate(r);
          marks = marks.filter((m) => m.entries <= p.core.entries.length + 1);
          placed = placed.filter((x) => p.core.entries.includes(x));
          resets = resets.filter((x) => p.core.entries.includes(x));
        }
        if (['finish', 'cancel', 'release'].includes(op) && placed.length)
          p[op](placed[(a + b) % placed.length], { at: t });
        return 'ok';
      } catch (e) {
        const err = e as Error;
        return `${err.constructor.name}:${err.message}`;
      }
    };
    const snap = () =>
      els
        .map(
          (e) =>
            `${e.isConnected}:${(e.getAttribute('style') ?? '')
              .split(';')
              .map((x) => x.trim())
              .filter(Boolean)
              .sort()
              .join(';')}`
        )
        .join('|');
    const states = () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      p.core.periods.map((per: any) => ({
        at: per.at,
        awake: [...per.awake].map((e) => els.indexOf(e)).sort(),
        dormant: [...per.dormant].map((e) => els.indexOf(e)).sort(),
      }));
    return { run, snap, states, p, stage };
  }

  const ids = new WeakMap<object, number>();
  let nextId = 0;
  const idOf = (t: object) => {
    if (!ids.has(t)) ids.set(t, nextId++);
    return ids.get(t)!;
  };
  /** The index, as pairs of a target's id and its period's position. */
  const index = (p: now.Program) => {
    const periods = p.core.periods;
    const pairs: string[] = [];
    for (const [t, set] of p.core.dormantIndex())
      for (const per of set) pairs.push(`${idOf(t)}@${periods.indexOf(per)}`);
    return pairs.sort();
  };
  /** The same pairs, from every held period's dormant set. */
  const scan = (p: now.Program) => {
    const periods = p.core.periods;
    const pairs: string[] = [];
    periods.forEach((per, i) => {
      for (const t of per.dormant) pairs.push(`${idOf(t)}@${i}`);
    });
    return pairs.sort();
  };

  test('the index of dormant targets is exactly the dormant sets of the periods held, through renders, wakes, controls, truncates, rewinds and drops', () => {
    let comparisons = 0;
    for (let seed = 1; seed <= 32; seed++) {
      const r = rng(seed);
      const a = world(now);
      // The same program built again from its entries, written at the same
      // times: what it writes does not depend on the index's history.
      const b = world(now);
      let t = 0;
      const ops = [
        'place',
        'place',
        'capture',
        'render',
        'forced',
        'reset',
        'invalidate',
        'restore',
        'mark',
        'mark',
        'rewind',
        'truncate',
        'drop',
        'finish',
        'cancel',
        'release',
        'bad',
      ];
      for (let i = 0; i < 160; i++) {
        t += Math.floor(r() * 30);
        const op = ops[Math.floor(r() * ops.length)]!;
        const x = Math.floor(r() * 4);
        const y = Math.floor(r() * 4);
        const z = Math.floor(r() * 4);
        expect(a.run(op, x, y, z, t), `${seed}/${i} ${op}`).toBe(
          b.run(op, x, y, z, t)
        );
        for (const T of [Math.floor(r() * (t + 200)), t]) {
          a.p.write(T);
          b.p.write(T);
          expect(a.snap(), `${seed}/${i} ${op} at ${T}`).toBe(b.snap());
          expect(index(a.p), `${seed}/${i} ${op} index`).toEqual(scan(a.p));
          comparisons++;
        }
      }
      a.stage.remove();
      b.stage.remove();
    }
    expect(comparisons).toBe(10240);
  }, 60_000);
});
