// On-air fuzzes over off-air changes and resets: off-air updates and custom
// actions, during a takeout too, refusals, retakes, plays on air, auto-outs and
// keys; keyed rows across resets. Every frame against checkpoints off or a
// build from the load. ONAIR_SEEDS sets how many seeds each graphic runs (6),
// ONAIR_FROM the first (1).
import { fromTo, set, timeline, to } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { type ScheduledAction, UnsupportedError } from '@taktful/core';
import { hosts } from './support/harness.ts';
import { buildSteps, resetCounts } from './support/onair.ts';
import {
  at,
  cachedRows,
  counts,
  type Data,
  exportOf,
  exportOfWithOwn,
  keyedRowsR3,
  lastDetached,
  log,
  lru1,
  type O,
  play,
  stop,
  upd,
} from './support/probes.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load.
vi.setConfig({ testTimeout: 30_000 });

const testBoth = test.each([undefined, 'wait'] as const);

declare const process: { env: Record<string, string | undefined> };

/** keyedRowsR3 whose in() also binds the rows of the new data. */
const keyedRowsIn: O['hooks'] = (box) => {
  const base = keyedRowsR3()!(box, undefined as never) as Record<string, any>;
  return {
    ...base,
    update: () => ({
      out: () =>
        fromTo(
          box,
          { y: 0 },
          { y: -10, duration: 100, ease: 'linear', fill: 'none' }
        ),
      in: () =>
        fromTo(
          [...box.children] as HTMLElement[],
          { opacity: 0.2 },
          { opacity: 1, duration: 150, ease: 'linear' }
        ),
    }),
  };
};

const fuzzSchedule = (seed: number, alphabet: string) => {
  let r = seed;
  const rnd = () => {
    r = (Math.imul(r, 1664525) + 1013904223) | 0;
    return (r >>> 0) / 4294967296;
  };
  const word = () => {
    const n = 1 + Math.floor(rnd() * 4);
    let s = '';
    for (let i = 0; i < n; i++)
      s += alphabet[Math.floor(rnd() * alphabet.length)];
    return s;
  };
  const s: ScheduledAction[] = [];
  let t = 5;
  let shown = word();
  s.push(upd(t, shown));
  const periods = 3 + Math.floor(rnd() * 2);
  for (let p = 0; p < periods; p++) {
    if (p > 0) {
      const offs = Math.floor(rnd() * 3);
      for (let i = 0; i < offs; i++) {
        t += 100;
        s.push(upd(t, word()));
      }
      // back to the data shown, or new
      t += 100;
      if (rnd() < 0.5) s.push(upd(t, shown));
      else s.push(upd(t, (shown = word())));
      if (offs === 0 && rnd() < 0.5) s.pop();
    }
    t += 100;
    s.push(play(t));
    t += 400;
    const n = 2 + Math.floor(rnd() * 4);
    for (let i = 0; i < n; i++) {
      t += 400 + Math.floor(rnd() * 3) * 100;
      s.push(upd(t, (shown = word())));
    }
    t += 500;
    s.push(stop(t));
    t += 500;
  }
  return { schedule: s, end: t + 500, rnd };
};

const seeds = Number(process.env.ONAIR_SEEDS ?? 6);

const from = Number(process.env.ONAIR_FROM ?? 1);

// ------------------------------------------------------------------------
// Opus's round 5 probes, as regression tests.

// Opus, round 5, F.
describe('keyed rows across resets', () => {
  const graphics: [string, O['hooks']][] = [
    ['keyedRows', keyedRowsR3()],
    ['keyedRowsIn', keyedRowsIn],
    ['lru1', lru1],
    ['last1', lastDetached(1)],
    ['last2', lastDetached(2)],
    ['cachedRows', cachedRows(true)],
  ];
  for (const [name, hooks] of graphics) {
    testBoth(
      name + ' (%s)',
      async (whileAnimating) => {
        const total: Record<string, number> = {};
        const bad: string[] = [];
        let frames = 0;
        for (let seed = 1; seed <= 12; seed++) {
          const { schedule, end, rnd } = fuzzSchedule(
            seed * 7 + name.length,
            'ABCD'
          );
          const grid = Array.from(
            { length: Math.floor(end / 70) },
            (_, i) => 10 + i * 70
          );
          const shuffled = [...grid].sort(() => rnd() - 0.5).slice(0, 25);
          for (const [order, seeks, mode] of [
            ['fwd', grid.filter((_, i) => i % 3 === 0), undefined],
            ['shuffled', shuffled, undefined],
            ['check', shuffled.slice(0, 12), 'check'],
          ] as const) {
            resetCounts();
            const drops: unknown[] = [];
            const g = await exportOf(
              { hooks, whileAnimating },
              schedule,
              mode as never,
              drops
            );
            const ref = await exportOf(
              { hooks, whileAnimating },
              schedule,
              'load'
            );
            for (const t of seeks) {
              let got: string;
              try {
                got = await g(t);
              } catch (e) {
                bad.push(
                  `seed ${seed} ${order} ${t}: threw ${String(e).slice(0, 300)}`
                );
                break;
              }
              const want = await ref(t);
              frames++;
              if (got !== want)
                bad.push(`seed ${seed} ${order} ${t}: ${got} where ${want}`);
            }
            if (drops.length)
              bad.push(
                `seed ${seed} ${order}: drops ${JSON.stringify(drops).slice(0, 300)}`
              );
            for (const [k, v] of Object.entries(counts()))
              total[k] = (total[k] ?? 0) + v;
            for (const h of hosts.splice(0)) h.remove();
          }
        }
        log(
          `F ${name} frames=${frames} bad=${bad.length}`,
          JSON.stringify(total),
          bad.slice(0, 3).join(' || ')
        );
        expect(bad).toEqual([]);
      },
      600_000
    );
  }
});

// ------------------------------------------------------------------------
// Fable's round 6 fuzz, as a regression test: 15 graphics over round 6's ground
// (off-air updates and custom actions, during a takeout too; refusals; retakes;
// plays on air; auto-outs; keys while K shows), every frame against checkpoints
// off in the test mode, shuffled, reversed, forward, forward with seeks back
// and as first seeks, the plan in stretches against the whole plan, and no
// checking render while marks are held. ONAIR_SEEDS sets how many seeds each
// runs (6), ONAIR_FROM the first (1).

// ------------------------------------------------------------------------
// Fable, round 6: a fuzz over round 6's ground. Off air: updates and custom
// actions, during the takeout's animation too; refusals (a take with no
// text, an in() that refuses, a render that refuses); retakes; plays on
// air. The graphic's hooks read the page a render left, and its render
// reads program state, so a walk whose renders or program are not a
// build's shows in a frame.
// Fable, round 6.
describe('off-air updates and custom actions, refusals, retakes, plays on air, auto-outs and keys', () => {
  const rng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const h = (s: string) => {
    let x = 7;
    for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) % 9973;
    return x;
  };
  /**
   * The render writes what it reads of the program's state on the box; the
   * take, the update and the custom action read what the last render left.
   */
  const sensitive =
    (o: {
      translate?: boolean;
      refuseIn?: boolean;
      refuseRender?: boolean;
    }): O['hooks'] =>
    (box) => {
      const label = () => box.querySelector('span')!;
      return {
        render(data: Data) {
          if (o.refuseRender && data.text.includes('R'))
            throw new UnsupportedError('no R');
          label().textContent = data.text;
          label().dataset.w = `${box.style.opacity || '-'}/${box.style.scale || '-'}${o.translate ? '/' + (box.style.translate || '-') : ''}`;
        },
        take: (_step: number, data: Data) => {
          if (!data.text) throw new UnsupportedError('No text to show');
          const w = label().dataset.w ?? '';
          return fromTo(
            box,
            { opacity: 0, x: 0 },
            {
              opacity: 1,
              x: 10 + (h(w + data.text) % 9) * 10,
              duration: 500,
              ease: 'linear',
            }
          );
        },
        takeout: () =>
          fromTo(
            box,
            { opacity: 1 },
            { opacity: 0, duration: 400, ease: 'linear' }
          ),
        update: (prev: Data, next: Data) => {
          if (prev.mode !== next.mode) return undefined;
          const before = `${label().textContent}|${label().dataset.w}`;
          return {
            out:
              h(next.text) % 3 === 0
                ? undefined
                : () =>
                    fromTo(
                      label(),
                      { opacity: 1 },
                      { opacity: 0.2, duration: 200, ease: 'linear' }
                    ),
            in: () => {
              if (o.refuseIn && next.text.includes('X'))
                throw new UnsupportedError('no X');
              return fromTo(
                label(),
                { opacity: 0.2, y: 0 },
                {
                  opacity: 1,
                  y: 5 + (h(before) % 11) * 5,
                  duration: 300,
                  ease: 'linear',
                }
              );
            },
          };
        },
        actions: {
          flash: () =>
            to(box, {
              scale: 1.5 + (h(label().dataset.w ?? '') % 4) / 4,
              duration: 100,
              ease: 'linear',
            }),
          nothing: () => undefined,
        },
      };
    };
  /** Keyed rows, one per letter of the text, kept while the letter stays. */
  const rowsGraphic =
    (keep: 'drop' | 'forever' | number): O['hooks'] =>
    (box) => {
      const rows = new Map<string, HTMLElement>();
      const cached: string[] = [];
      const order = (data: Data) => [...new Set(data.text.split(''))].sort();
      const pos = (data: Data, letter: string) =>
        data.text.split('').filter((c) => c < letter).length;
      return {
        render(data: Data) {
          const letters = order(data);
          for (const [k, el] of [...rows].sort((a, b) =>
            a[0] < b[0] ? -1 : 1
          )) {
            if (!letters.includes(k)) {
              el.remove();
              if (keep === 'drop') rows.delete(k);
              else if (typeof keep === 'number' && !cached.includes(k))
                cached.push(k);
            }
          }
          for (const k of letters) {
            const i = cached.indexOf(k);
            if (i >= 0) cached.splice(i, 1);
          }
          if (typeof keep === 'number')
            while (cached.length > keep) rows.delete(cached.shift()!);
          for (const k of letters) {
            let el = rows.get(k);
            if (!el) {
              el = document.createElement('i');
              el.dataset.k = k;
              rows.set(k, el);
            }
            el.textContent = `${k}${pos(data, k)}`;
          }
          box.replaceChildren(...letters.map((k) => rows.get(k)!));
        },
        take: (_step: number, data: Data) =>
          timeline()
            .fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 300, ease: 'linear' }
            )
            .fromTo(
              order(data).map((k) => rows.get(k)!),
              { opacity: 0, x: -40 },
              { opacity: 1, x: 0, duration: 200, stagger: 40, ease: 'linear' },
              100
            ),
        update: (prev: Data, next: Data) =>
          prev.mode === next.mode
            ? {
                out: () =>
                  fromTo(
                    order(prev)
                      .map((k) => rows.get(k)!)
                      .filter(Boolean),
                    { y: 0 },
                    { y: -10, duration: 150, ease: 'linear', fill: 'none' }
                  ),
                in: () => {
                  const tl = timeline({ defaults: { fill: 'backwards' } });
                  for (const k of order(next)) {
                    const el = rows.get(k)!;
                    const from = order(prev).indexOf(k);
                    tl.fromTo(
                      el,
                      {
                        x:
                          from < 0 ? -40 : 10 * (from - order(next).indexOf(k)),
                      },
                      { x: 0, duration: 250, ease: 'linear' },
                      0
                    );
                  }
                  return tl;
                },
              }
            : undefined,
      };
    };

  const keyed = (key: 'rest' | 'reset'): O['hooks'] =>
    ((box: HTMLDivElement, g: unknown, own: any) => {
      const base = (sensitive({}) as any)(box, g);
      return {
        ...base,
        render(data: Data) {
          base.render(data);
          if (!own) return;
          if (data.text.includes('K')) {
            if (key === 'rest') own.rest = () => set(box, { scale: 0.5 });
            else
              own.reset = () => {
                box.dataset.r = 'reset';
              };
          } else {
            delete own.rest;
            delete own.reset;
          }
          if (key === 'reset' && !data.text.includes('K')) delete box.dataset.r;
        },
      };
    }) as unknown as O['hooks'];
  const plain = ['A', 'B', 'AB', 'ABC', 'C', 'Hello', 'BD', 'ACD'];
  const variants: [string, O & { texts: string[] }][] = [
    ['sensitive', { hooks: sensitive({}), texts: [...plain, ''] }],
    [
      'sensitive, loop, render reads translate',
      { loop: true, hooks: sensitive({ translate: true }), texts: plain },
    ],
    [
      'sensitive, in() refuses X',
      {
        hooks: sensitive({ refuseIn: true }),
        texts: [...plain, 'AX', 'X', ''],
      },
    ],
    [
      'sensitive, render refuses R',
      {
        hooks: sensitive({ refuseRender: true }),
        texts: [...plain, 'AR', 'R'],
      },
    ],
    [
      'sensitive, two steps, loop',
      { loop: true, stepCount: 2, hooks: sensitive({}), texts: [...plain, ''] },
    ],
    ['rows, cache of 1', { hooks: rowsGraphic(1), texts: plain }],
    ['rows, kept forever', { hooks: rowsGraphic('forever'), texts: plain }],
    ['rows, dropped', { hooks: rowsGraphic('drop'), texts: plain }],
    ['default graphic, loop', { loop: true, texts: [...plain, ''] }],
    [
      'auto-out: sensitive, no steps',
      { stepCount: 0, hooks: sensitive({}), texts: [...plain, ''] },
    ],
    [
      'auto-out: sensitive, no steps, loop, in() refuses X',
      {
        stepCount: 0,
        loop: true,
        hooks: sensitive({ refuseIn: true, translate: true }),
        texts: [...plain, 'AX'],
      },
    ],
    [
      'auto-out: rows, cache of 1, no steps',
      { stepCount: 0, hooks: rowsGraphic(1), texts: plain },
    ],
    [
      'auto-out: default graphic, no steps, loop',
      { stepCount: 0, loop: true, texts: plain },
    ],
    [
      'key rest while K',
      { hooks: keyed('rest'), texts: [...plain, 'K', 'AK'] },
    ],
    [
      'key reset while K',
      { hooks: keyed('reset'), texts: [...plain, 'K', 'AK'] },
    ],
  ];

  const scheduleOf = (
    random: () => number,
    stepCount: number,
    texts: string[]
  ) => {
    const pick = <X>(xs: X[]) => xs[Math.floor(random() * xs.length)]!;
    const schedule: ScheduledAction[] = [];
    let t = 5;
    const update = () => {
      const data: Record<string, unknown> = { text: pick(texts) };
      if (random() < 0.07) data.mode = pick(['a', 'b']);
      return data;
    };
    const offAir = (n: number) => {
      for (let i = 0; i < n; i++) {
        const r = random();
        if (r < 0.7) schedule.push(at(t, 'updateAction', { data: update() }));
        else
          schedule.push(
            at(t, 'customAction', {
              id: pick(['flash', 'nothing']),
              payload: null,
            })
          );
        t += pick([0, 3, 60, 150, 250, 500]);
      }
    };
    offAir(Math.floor(random() * 3));
    schedule.push(at(t, 'playAction', {}));
    const n = 14 + Math.floor(random() * 16);
    for (let i = 0; i < n; i++) {
      t += pick([0, 3, 50, 150, 220, 400, 700, 1200]);
      const skip = random() < 0.1 ? { skipAnimation: true } : {};
      const r = random();
      if (r < 0.5) {
        schedule.push(at(t, 'updateAction', { data: update(), ...skip }));
      } else if (r < 0.6) {
        schedule.push(
          at(
            t,
            'playAction',
            stepCount > 1 ? { delta: pick([1, -1]), ...skip } : skip
          )
        );
      } else if (r < 0.72) {
        schedule.push(
          at(t, 'customAction', {
            id: pick(['flash', 'nothing']),
            payload: null,
            ...skip,
          })
        );
      } else {
        schedule.push(at(t, 'stopAction', skip));
        // During the takeout's animation too.
        t += pick([0, 100, 300, 450, 600]);
        offAir(Math.floor(random() * 4));
        t += pick([0, 100, 600]);
        schedule.push(at(t, 'playAction', {}));
      }
    }
    if (random() < 0.5) {
      t += pick([300, 900]);
      schedule.push(at(t, 'stopAction', {}));
    }
    return { schedule, end: t + 1500 };
  };

  for (const [name, options] of variants) {
    testBoth(`${name} (%s)`, check, 1_200_000);
    async function check(whileAnimating?: 'wait') {
      const { texts, ...graphicOptions } = options;
      const problems: string[] = [];
      const note = (s: string) => {
        if (problems.length < 40) problems.push(s);
        log(`R6FUZZ ${name}: ${s}`);
      };
      let compared = 0;
      let worst = 0;
      let drops: unknown[] = [];
      const frameFn = async (
        schedule: ScheduledAction[],
        mode: 'check' | 'watch' | 'load' | 'whole'
      ) => {
        let planned: (() => any) | undefined;
        const g = await exportOfWithOwn(
          {
            ...graphicOptions,
            whileAnimating,
            characteristics: {
              ...(mode === 'whole' ? { v_tempoPlanning: 'whole' } : {}),
              v_tempoProbe: (made: any) => {
                if (made.planned) planned = made.planned;
              },
            },
          },
          schedule,
          mode === 'whole' ? undefined : mode === 'watch' ? undefined : mode,
          drops
        );
        return Object.assign(g, { planned: () => planned?.() });
      };
      for (let seed = from; seed < from + seeds; seed++) {
        const random = rng(seed * 7919 + 13 * name.length);
        const { schedule, end } = scheduleOf(
          random,
          graphicOptions.stepCount ?? 1,
          texts
        );
        const times = new Set<number>();
        for (const e of schedule)
          for (const d of [-1, 0, 1, 120, 251, 399, 401])
            times.add(e.timestamp + d);
        for (let i = 0; i < 8; i++) times.add(Math.floor(random() * end));
        times.add(end);
        const sorted = [...times].filter((t) => t >= 0).sort((a, b) => a - b);
        const where = `seed ${seed}`;
        // The reference: checkpoints off.
        resetCounts();
        const load = await frameFn(schedule, 'load');
        const expected = new Map<number, string>();
        let failed: string | undefined;
        try {
          for (const t of sorted) expected.set(t, await load(t));
        } catch (e) {
          failed = String((e as Error).message).slice(0, 200);
        }
        const loadSteps = buildSteps(counts());
        if (failed) {
          note(`${where}: the reference fails: ${failed}`);
          for (const host of hosts.splice(0)) host.remove();
          continue;
        }
        const run = async (
          label: string,
          mode: 'check' | 'watch' | 'whole',
          list: number[],
          fresh = false
        ) => {
          let g = await frameFn(schedule, mode);
          let bad = 0;
          for (const t of list) {
            if (fresh) g = await frameFn(schedule, mode);
            let got: string;
            try {
              got = await g(t);
            } catch (e) {
              note(
                `${where}, ${label} at ${t}: threw ${String((e as Error).message).slice(0, 300)}`
              );
              return g;
            }
            compared++;
            if (got !== expected.get(t) && bad++ < 2)
              note(
                `${where}, ${label} at ${t}: DIFFERS\n   want ${expected.get(t)}\n   got  ${got}`
              );
          }
          if (bad) note(`${where}, ${label}: ${bad} frames differ`);
          // No checking render while marks are held (round 7, finding 3).
          if ((counts().checkTaint ?? 0) > 0)
            note(`${where}, ${label}: checkTaint ${counts().checkTaint}`);
          return g;
        };
        const shuffled = sorted
          .map((t) => [t, random()] as const)
          .sort((a, b) => a[1] - b[1])
          .map(([t]) => t);
        await run('the test mode', 'check', sorted);
        await run('shuffled', 'watch', shuffled);
        await run('reversed', 'watch', [...sorted].reverse());
        resetCounts();
        const forward = await run('forward', 'watch', sorted);
        const steps = buildSteps(counts());
        if (loadSteps > 0) {
          worst = Math.max(worst, steps / loadSteps);
          if (steps > 3 * loadSteps)
            note(
              `${where}: forward export ${steps} steps, checkpoints off ${loadSteps}`
            );
        }
        const withBack: number[] = [];
        for (const t of sorted) {
          withBack.push(t);
          if (random() < 0.15)
            withBack.push(sorted[Math.floor(random() * sorted.length)]!);
        }
        await run('forward with seeks back', 'watch', withBack);
        await run('first seeks', 'watch', shuffled.slice(0, 10), true);
        // The plan: stretches against whole, as steps.
        const stepsOf = (g: { planned: () => any }) =>
          (g.planned()?.steps ?? []).map(
            (s: { kind: string; at: number; event: string }) =>
              `${s.kind}@${s.at}:${s.event}`
          ) as string[];
        const whole = await run('whole, forward', 'whole', sorted);
        const a = stepsOf(forward);
        const b = stepsOf(whole);
        if (b.length > 0) {
          const n = Math.min(a.length, b.length);
          let i = 0;
          while (i < n && a[i] === b[i]) i++;
          if (i < a.length)
            note(
              `${where}: the plan in stretches differs from the whole plan at step ${i}:\n   stretches ${a[i]}\n   whole     ${b[i]}`
            );
        }
        for (const t of shuffled.slice(0, 3)) {
          const s = await run(`stretches, first seek ${t}`, 'watch', [t, end]);
          const w = await run(`whole, first seek ${t}`, 'whole', [t, end]);
          const x = stepsOf(s);
          const y = stepsOf(w);
          if (
            y.length > 0 &&
            (x.length > y.length || x.some((e, i) => e !== y[i]))
          ) {
            const i = x.findIndex((e, j) => e !== y[j]);
            note(
              `${where}: after seeks ${t}, ${end} the plan in stretches differs from the whole plan at step ${i}:\n   stretches ${x[i]}\n   whole     ${y[i]}`
            );
          }
        }
        if (drops.length > 0) {
          note(
            `${where}: ${drops.length} drops: ${String(((drops[0] as any).error as Error)?.message ?? (drops[0] as any).error).slice(0, 300)}`
          );
          drops.length = 0;
        }
        for (const host of hosts.splice(0)) host.remove();
      }
      log(
        `R6FUZZ ${name}: compared ${compared}, worst forward steps ${worst.toFixed(2)}x checkpoints off, problems ${problems.length}`
      );
      expect(problems).toEqual([]);
    }
  }
});
