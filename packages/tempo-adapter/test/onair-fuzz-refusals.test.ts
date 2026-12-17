// On-air fuzzes over refusals: refusals of every kind by the data alone
// (render, prepare, in(), take, out(), update()), each followed by off-air
// changes that repeat values, retakes whose take refuses, keys; seeded
// schedules of refusals, retakes and off-air changes against a build from the
// load. ONAIR_SEEDS sets how many seeds each graphic of the first runs (6),
// ONAIR_FROM the first (1).
import { fromTo, set, timeline, to } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { type ScheduledAction, UnsupportedError } from '@taktful/core';
import type { TempoProbe } from '../src/tempo.ts';
import { hosts } from './support/harness.ts';
import { buildSteps, resetCounts } from './support/onair.ts';
import {
  at,
  counts,
  type Data,
  entriesSchedule,
  type Entry,
  exportOf,
  exportOfWithOwn,
  log,
  MODES,
  type O,
  p2,
} from './support/probes.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load.
vi.setConfig({ testTimeout: 30_000 });

const testBoth = test.each([undefined, 'wait'] as const);

declare const process: { env: Record<string, string | undefined> };

const seeds = Number(process.env.ONAIR_SEEDS ?? 6);

const from = Number(process.env.ONAIR_FROM ?? 1);

// ================================================================ Opus r7 fuzz
const rng = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

function makeSchedule(seed: number): Entry[] {
  const r = rng(seed);
  const list: Entry[] = [];
  let t = 55;
  let mode = 'a';
  const texts = ['A', 'B', 'C', 'D', 'BAD', 'BAD2', 'TBAD', 'E'];
  for (let i = 0; i < 18; i++) {
    const x = r();
    if (x < 0.15) list.push([t, 'playAction']);
    else if (x < 0.22) list.push([t, 'stopAction']);
    else if (x < 0.3) {
      mode = mode === 'a' ? 'b' : 'a';
      list.push([
        t,
        'updateAction',
        { data: { text: texts[Math.floor(r() * texts.length)], mode } },
      ]);
    } else
      list.push([
        t,
        'updateAction',
        { data: { text: texts[Math.floor(r() * texts.length)] } },
      ]);
    // sometimes simultaneous
    const gap =
      r() < 0.25 ? (r() < 0.5 ? 0 : 1) : 105 + Math.floor(r() * 9) * 100;
    t += gap;
    if (t % 20 === 0) t += 1;
  }
  return list;
}

// ------------------------------------------------------------------------
// Fable's round 7 fuzz, as a regression test: 16 graphics over round 7's
// ground, refusals of every kind by the data alone (render, prepare, in(),
// take, out(), update()), each followed by off-air changes that repeat values,
// retakes whose take refuses (finding 1), keys while K shows. Every frame
// against checkpoints off, in the test mode, shuffled, reversed, forward,
// forward with seeks back and as first seeks; the plan in stretches against the
// whole plan. ONAIR_SEEDS sets how many seeds each runs (6), ONAIR_FROM the
// first (1).

// ------------------------------------------------------------------------
// Fable, round 7: a fuzz over round 7's ground. Refusals of every kind, by
// the data alone (render R, prepare P, in() X, take T, out() O, update() U),
// each followed by off-air changes that repeat values (the data shown, a
// value checked before), retakes whose take refuses, keys while K shows.
// Every frame against checkpoints off, in the test mode, shuffled, reversed,
// forward, forward with seeks back, as first seeks; the plan in stretches
// against the whole plan.
// Fable, round 7.
describe('refusals of every kind by the data alone, off-air changes that repeat values, retakes whose take refuses', () => {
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
  const refusing = (o: {
    translate?: boolean;
    key?: 'optout' | 'rest' | 'reset';
  }): O['hooks'] =>
    ((box: HTMLDivElement, _g: unknown, own: any) => {
      const label = () => box.querySelector('span')!;
      return {
        prepare(data: Data) {
          if (data.text.includes('P')) throw new UnsupportedError('no P');
          return data.text;
        },
        render(data: Data) {
          if (data.text.includes('R')) throw new UnsupportedError('no R');
          label().textContent = data.text;
          label().dataset.w = `${box.style.opacity || '-'}/${box.style.scale || '-'}${o.translate ? '/' + (box.style.translate || '-') : ''}`;
          if (o.key && own) {
            if (data.text.includes('K')) {
              if (o.key === 'optout') own.checkpoints = false;
              if (o.key === 'rest') own.rest = () => set(box, { scale: 0.5 });
              if (o.key === 'reset')
                own.reset = () => {
                  box.dataset.r = 'reset';
                };
            } else {
              delete own.checkpoints;
              delete own.rest;
              delete own.reset;
            }
            if (o.key === 'reset' && !data.text.includes('K'))
              delete box.dataset.r;
          }
        },
        take: (_step: number, data: Data) => {
          if (!data.text || data.text.includes('T'))
            throw new UnsupportedError('No text to show');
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
          if (next.text.includes('U')) throw new UnsupportedError('no U');
          if (prev.mode !== next.mode) return undefined;
          const before = `${label().textContent}|${label().dataset.w}`;
          return {
            out:
              h(next.text) % 3 === 0
                ? undefined
                : () => {
                    if (next.text.includes('O'))
                      throw new UnsupportedError('no O');
                    return fromTo(
                      label(),
                      { opacity: 1 },
                      { opacity: 0.2, duration: 200, ease: 'linear' }
                    );
                  },
            in: () => {
              if (next.text.includes('X')) throw new UnsupportedError('no X');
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
    }) as unknown as O['hooks'];
  /** Keyed rows; in() refuses a single letter, the take refuses "C". */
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
          if (data.text === 'BD') throw new UnsupportedError('no BD');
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
        take: (_step: number, data: Data) => {
          if (data.text === 'C') throw new UnsupportedError('no C');
          return timeline()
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
            );
        },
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
                  if (next.text.length === 1)
                    throw new UnsupportedError('one letter');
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

  const hot = [
    'Hello',
    'A',
    'B',
    'AX',
    'BX',
    'AR',
    'R',
    'AT',
    'AP',
    'AO',
    'AU',
  ];
  const mild = [
    'Hello',
    'A',
    'B',
    'AB',
    'ABC',
    'C',
    'BD',
    'ACD',
    'AX',
    'AR',
    'AT',
    'AP',
  ];
  const rowTexts = ['A', 'B', 'AB', 'ABC', 'C', 'BD', 'ACD', 'Hello', 'AC'];
  const variants: [string, O & { texts: string[]; modes?: number }][] = [
    ['refusing', { hooks: refusing({}), texts: [...hot, ''] }],
    [
      'refusing, loop, translate',
      { loop: true, hooks: refusing({ translate: true }), texts: hot },
    ],
    ['refusing, retakes', { hooks: refusing({}), texts: hot, modes: 0.4 }],
    [
      'refusing, retakes, loop, two steps',
      {
        loop: true,
        stepCount: 2,
        hooks: refusing({ translate: true }),
        texts: hot,
        modes: 0.3,
      },
    ],
    [
      'refusing, optout while K',
      { hooks: refusing({ key: 'optout' }), texts: [...hot, 'K', 'AK', 'KX'] },
    ],
    [
      'refusing, rest while K',
      { hooks: refusing({ key: 'rest' }), texts: [...hot, 'K', 'KX', 'KR'] },
    ],
    [
      'refusing, reset while K',
      { hooks: refusing({ key: 'reset' }), texts: [...hot, 'K', 'KX'] },
    ],
    [
      'auto-out: refusing, no steps, loop',
      {
        stepCount: 0,
        loop: true,
        hooks: refusing({ translate: true }),
        texts: hot,
        modes: 0.2,
      },
    ],
    ['mild refusing', { hooks: refusing({}), texts: mild }],
    [
      'mild refusing, loop, translate, retakes',
      {
        loop: true,
        hooks: refusing({ translate: true }),
        texts: mild,
        modes: 0.2,
      },
    ],
    [
      'mild refusing, optout while K',
      { hooks: refusing({ key: 'optout' }), texts: [...mild, 'K', 'KX'] },
    ],
    [
      'auto-out: mild refusing, no steps',
      { stepCount: 0, hooks: refusing({}), texts: mild },
    ],
    ['rows refusing, cache of 1', { hooks: rowsGraphic(1), texts: rowTexts }],
    [
      'rows refusing, forever, retakes',
      { hooks: rowsGraphic('forever'), texts: rowTexts, modes: 0.3 },
    ],
    ['rows refusing, dropped', { hooks: rowsGraphic('drop'), texts: rowTexts }],
    [
      'auto-out: rows refusing, cache of 1',
      { stepCount: 0, hooks: rowsGraphic(1), texts: rowTexts, modes: 0.2 },
    ],
  ];

  const scheduleOf = (
    random: () => number,
    stepCount: number,
    texts: string[],
    modes: number
  ) => {
    const pick = <X>(xs: X[]) => xs[Math.floor(random() * xs.length)]!;
    const schedule: ScheduledAction[] = [];
    let t = 5;
    const update = () => {
      const data: Record<string, unknown> = { text: pick(texts) };
      if (random() < modes) data.mode = pick(['a', 'b']);
      return data;
    };
    const gap = () => pick([0, 3, 60, 150, 250, 500]);
    // Off-air style: updates (values repeat) and custom actions.
    const burst = (n: number) => {
      for (let i = 0; i < n; i++) {
        const r = random();
        if (r < 0.8) schedule.push(at(t, 'updateAction', { data: update() }));
        else
          schedule.push(
            at(t, 'customAction', {
              id: pick(['flash', 'nothing']),
              payload: null,
            })
          );
        t += gap();
      }
    };
    burst(Math.floor(random() * 3));
    schedule.push(at(t, 'playAction', {}));
    const n = 12 + Math.floor(random() * 14);
    for (let i = 0; i < n; i++) {
      t += pick([0, 3, 50, 150, 220, 400, 700, 1200]);
      const skip = random() < 0.1 ? { skipAnimation: true } : {};
      const r = random();
      if (r < 0.5) {
        schedule.push(at(t, 'updateAction', { data: update(), ...skip }));
        // What follows a refusal off air: changes, then a play.
        if (random() < 0.5) {
          t += pick([0, 3, 150, 250, 600, 900]);
          burst(1 + Math.floor(random() * 3));
          if (random() < 0.7) {
            t += pick([0, 100, 600]);
            schedule.push(at(t, 'playAction', {}));
          }
        }
      } else if (r < 0.6) {
        schedule.push(
          at(
            t,
            'playAction',
            stepCount > 1 ? { delta: pick([1, -1]), ...skip } : skip
          )
        );
      } else if (r < 0.7) {
        schedule.push(
          at(t, 'customAction', {
            id: pick(['flash', 'nothing']),
            payload: null,
            ...skip,
          })
        );
      } else {
        schedule.push(at(t, 'stopAction', skip));
        t += pick([0, 100, 300, 450, 600]);
        burst(Math.floor(random() * 4));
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
    testBoth(`${name} (%s)`, check, 3_600_000);
    async function check(whileAnimating?: 'wait') {
      const { texts, modes, ...graphicOptions } = options;
      const problems: string[] = [];
      const note = (s: string) => {
        if (problems.length < 40) problems.push(s);
        log(`R7FUZZ ${name}: ${s}`);
      };
      let compared = 0;
      let worst = 0;
      let rewinds = 0;
      let misses = 0;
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
          texts,
          modes ?? 0.07
        );
        const times = new Set<number>();
        for (const e of schedule)
          for (const d of [-1, 0, 1, 120, 251, 399, 401])
            times.add(e.timestamp + d);
        for (let i = 0; i < 8; i++) times.add(Math.floor(random() * end));
        times.add(end);
        const sorted = [...times].filter((t) => t >= 0).sort((a, b) => a - b);
        const where = `seed ${seed}`;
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
                `${where}, ${label} at ${t}: threw ${String((e as Error).message).slice(0, 400)}\n   schedule ${JSON.stringify(schedule.map((e) => [e.timestamp, e.action.type.replace('Action', ''), (e.action.params as any).data ?? (e.action.params as any).id ?? '']))}`
              );
              return g;
            }
            compared++;
            if (got !== expected.get(t) && bad++ < 2)
              note(
                `${where}, ${label} at ${t}: DIFFERS\n   want ${expected.get(t)}\n   got  ${got}\n   schedule ${JSON.stringify(schedule.map((e) => [e.timestamp, e.action.type.replace('Action', ''), (e.action.params as any).data ?? (e.action.params as any).id ?? '']))}`
              );
          }
          if (bad) note(`${where}, ${label}: ${bad} frames differ`);
          if ((counts().checkTaint ?? 0) > 0)
            note(`${where}, ${label}: checkTaint ${counts().checkTaint}`);
          return g;
        };
        const shuffled = sorted
          .map((t) => [t, random()] as const)
          .sort((a, b) => a[1] - b[1])
          .map(([t]) => t);
        resetCounts();
        await run('the test mode', 'check', sorted);
        await run('shuffled', 'watch', shuffled);
        await run('reversed', 'watch', [...sorted].reverse());
        rewinds += counts().rewind ?? 0;
        misses += counts().miss ?? 0;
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
        await run('first seeks', 'watch', shuffled.slice(0, 14), true);
        await run(
          'first seeks, the test mode',
          'check',
          shuffled.slice(14, 20),
          true
        );
        rewinds += counts().rewind ?? 0;
        misses += counts().miss ?? 0;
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
        for (const t of shuffled.slice(0, 4)) {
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
            `${where}: ${drops.length} drops: ${String(((drops[0] as any).error as Error)?.message ?? (drops[0] as any).error).slice(0, 300)}\n   schedule ${JSON.stringify(schedule.map((e) => [e.timestamp, e.action.type.replace('Action', ''), (e.action.params as any).data ?? (e.action.params as any).id ?? '']))}`
          );
          drops.length = 0;
        }
        for (const host of hosts.splice(0)) host.remove();
      }
      log(
        `R7FUZZ ${name}: compared ${compared}, rewinds ${rewinds}, misses ${misses}, worst forward steps ${worst.toFixed(2)}x checkpoints off, problems ${problems.length}`
      );
      expect(problems).toEqual([]);
    }
  }
});

// ------------------------------------------------------------------------
// Opus's round 7 probes, as regression tests on Fable's round 5 harness: the
// walk's seq cursor over refused second halves and retakes, with off-air
// changes at the cut's time (V1 to V3, finding 5); a fuzz of refusals, retakes
// and off-air changes; data never prepared met by a round from the load while
// marks are held, whose checking render no build after it uses (finding 3).
// Every frame against a build from the load, no drop, no checking render after
// a stretch while marks are held.

// Opus, round 7.
describe('seeded schedules against a build from the load', () => {
  testBoth('refusals, retakes and off-air changes (%s)', check, 600_000);
  async function check(whileAnimating?: 'wait') {
    let bad = 0;
    let frames = 0;
    let rewinds = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const list = makeSchedule(seed);
      const schedule = entriesSchedule(list);
      const end = list.at(-1)![0] + 1500;
      const r = rng(seed * 31);
      const pts = Array.from({ length: 6 }, () => Math.floor(r() * end));
      // first seeks right after each update time
      const near = list
        .filter((e) => e[1] === 'updateAction')
        .map((e) => e[0] + 250);
      const seekSets = [
        pts,
        [end, ...pts],
        near.slice(0, 5),
        [...near].reverse().slice(0, 5),
      ];
      const refs = new Map<number, string>();
      const ref = async (t: number) => {
        if (!refs.has(t))
          refs.set(
            t,
            await (
              await exportOf(
                { whileAnimating, hooks: p2, loop: seed % 2 === 0 },
                schedule,
                'load'
              )
            )(t)
          );
        return refs.get(t)!;
      };
      for (const [mode, ch, tm] of MODES) {
        for (const seeks of seekSets) {
          resetCounts();
          const drops: unknown[] = [];
          const entered: NonNullable<TempoProbe['entered']>[] = [];
          let said = 'ok';
          const got: string[] = [];
          try {
            const g = await exportOf(
              {
                whileAnimating,
                hooks: p2,
                loop: seed % 2 === 0,
                characteristics: ch,
              },
              schedule,
              tm,
              drops,
              entered
            );
            for (const t of seeks) got.push(await g(t));
          } catch (e) {
            said = 'THREW ' + String((e as Error).message).slice(0, 300);
          }
          const c = { ...counts() };
          rewinds += entered.filter((e) => e.how === 'rewind').length;
          const diffs: string[] = [];
          for (let i = 0; i < got.length; i++) {
            frames++;
            const want = await ref(seeks[i]!);
            if (got[i] !== want)
              diffs.push(`@${seeks[i]} got ${got[i]} want ${want}`);
          }
          if (
            diffs.length ||
            said !== 'ok' ||
            drops.length ||
            (c.checkTaint ?? 0) > 0
          ) {
            bad++;
            log(
              `FUZZ seed ${seed} [${mode}] seeks ${seeks.join(',')}: ${said}; ${diffs.join(' ; ')} taint ${c.checkTaint ?? 0} drops ${drops.length} entered ${entered.map((e) => e.how.charAt(0) + e.at).join(' ')} | ${JSON.stringify(list)}`
            );
          }
        }
      }
    }
    log(`FUZZ done: frames ${frames} rewinds ${rewinds} bad ${bad}`);
    expect(bad).toBe(0);
  }
});
