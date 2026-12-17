// An on-air fuzz over refused retakes:
// refused takes, renders, in() and update(), off-air changes, plays and
// stops during a retake's takeout, with a render that writes what the
// animations show. Six seeds from the first, fixed.
import { fromTo, set } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { type ScheduledAction, UnsupportedError } from '@taktful/core';
import { hosts, makeGraphic } from './support/harness.ts';
import { resetCounts } from './support/onair.ts';
import {
  at,
  counts,
  type Data,
  liveFrames,
  liveOf,
  type Mode,
  type O,
  only,
  say,
  type Step,
} from './support/probes.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load.
vi.setConfig({ testTimeout: 30_000 });

const testBoth = test.each([undefined, 'wait'] as const);

const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

type V = {
  loop?: boolean;
  rest?: boolean;
  reset?: boolean;
  prepare?: boolean;
  stepCount?: number;
};

const graphicOf = (v: V): O => ({
  loop: v.loop,
  stepCount: v.stepCount,
  hooks: (box) => {
    const label = () => box.querySelector('span')!;
    const decls = (el: Element) =>
      (el.getAttribute('style') ?? '')
        .split(';')
        .map((d) => d.trim())
        .filter(Boolean)
        .sort()
        .join(';') || '-';
    return {
      ...(v.prepare
        ? {
            prepare(data: Data) {
              if (data.text.includes('P')) throw new UnsupportedError('no P');
              return data.text;
            },
          }
        : {}),
      render(data: Data) {
        if (data.text.includes('R')) throw new UnsupportedError('no R');
        delete box.dataset.z;
        label().textContent = data.text;
        label().dataset.w = `${decls(box)}/${decls(label())}`;
      },
      take: (_step: number, data: Data) => {
        if (data.text.includes('T')) throw new UnsupportedError('no T');
        const w = label().dataset.w ?? '';
        return fromTo(
          box,
          { opacity: 0, x: 0 },
          {
            opacity: 1,
            x: w === '-/-' ? 20 : 20 + (w.length % 7) * 20,
            duration: 500,
            ease: 'linear',
          }
        );
      },
      ...(v.stepCount === 0 ? {} : { hold: (() => undefined) as never }),
      ...(v.rest ? { rest: () => set(box, { opacity: 0.5 }) } : {}),
      ...(v.reset ? { reset: () => void (box.dataset.z = 'r') } : {}),
      update: (prev: Data, next: Data) => {
        if (next.text.includes('U')) throw new UnsupportedError('no U');
        if (prev.mode !== next.mode) return undefined;
        return {
          out: next.text.includes('N')
            ? undefined
            : () =>
                fromTo(
                  label(),
                  { opacity: 1 },
                  { opacity: 0.2, duration: 200, ease: 'linear' }
                ),
          in: () => {
            if (next.text.includes('X')) throw new UnsupportedError('no X');
            const w = label().dataset.w ?? '';
            return fromTo(
              label(),
              { opacity: 0.2, y: 0 },
              {
                opacity: 1,
                y: 5 + (w.length % 5) * 5,
                duration: 300,
                ease: 'linear',
              }
            );
          },
        };
      },
    };
  },
});

/** Times off the 20 ms frame grid, so no live frame falls on an event. */
const scheduleOf = (
  random: () => number,
  texts: string[],
  stepCount: number
) => {
  const pick = <X>(xs: X[]) => xs[Math.floor(random() * xs.length)]!;
  const list: Step[] = [];
  let k = 1;
  const off = () => pick([5, 7, 13]);
  let mode = 'a';
  const hot = false;
  const calm = texts.filter((x) => !/[RTXUP]/.test(x));
  const data = (retake: number, offAir = false) => {
    // R8_HOT: on air mostly retakes, half of them to data the take or the
    // render refuses; off air only data the graphic accepts.
    if (hot) retake = offAir ? 0.2 : 0.75;
    const d: Record<string, unknown> = {
      text:
        hot && offAir
          ? pick(calm)
          : hot && random() < 0.5
            ? pick(texts.filter((x) => /[RT]/.test(x)))
            : pick(texts),
    };
    if (random() < retake) {
      mode = mode === 'a' ? 'b' : 'a';
      d.mode = mode;
    }
    return d;
  };
  const push = (type: string, params?: object) =>
    list.push([k * 20 + off(), type, params]);
  if (random() < 0.4) push('updateAction', { data: data(0.3, true) });
  k += pick([0, 2, 10]);
  push('playAction');
  const n = 10 + Math.floor(random() * 10);
  for (let i = 0; i < n; i++) {
    k += pick([0, 1, 5, 10, 15, 21, 30, 45, 60]);
    const r = random();
    const skip = random() < 0.1 ? { skipAnimation: true } : {};
    if (r < 0.55) push('updateAction', { data: data(0.5), ...skip });
    else if (r < 0.7)
      push(
        'playAction',
        stepCount > 1 ? { delta: pick([1, -1]), ...skip } : skip
      );
    else if (r < 0.8)
      push('customAction', { id: pick(['flash', 'nothing']), payload: null });
    else {
      push('stopAction', skip);
      k += pick([0, 5, 15, 25, 40]);
      if (random() < 0.5) push('updateAction', { data: data(0.3, true) });
      k += pick([0, 5, 30]);
      push('playAction');
    }
  }
  list.sort((a, b) => a[0] - b[0]);
  return { list, end: k * 20 + 1600 };
};

const variants: [string, V, string[]][] = [
  [
    'base',
    {},
    ['Hello', 'A', 'B', 'AT', 'BT', 'AR', 'BR', 'AX', 'N', 'NX', 'AU'],
  ],
  ['loop', { loop: true }, ['Hello', 'A', 'B', 'AT', 'BT', 'AR', 'AX', 'NX']],
  ['rest', { rest: true }, ['Hello', 'A', 'B', 'AT', 'AR', 'AX']],
  ['reset', { reset: true }, ['Hello', 'A', 'B', 'AT', 'AR', 'AX']],
  [
    'auto-out, loop',
    { stepCount: 0, loop: true },
    ['Hello', 'A', 'B', 'AT', 'AR', 'AX'],
  ],
  ['two steps', { stepCount: 2 }, ['Hello', 'A', 'B', 'AT', 'AR', 'AX', 'AU']],
  [
    'prepare (not against live)',
    { prepare: true },
    ['Hello', 'A', 'B', 'AT', 'AR', 'AX', 'AP', 'P'],
  ],
];

async function modeRun(
  options: O,
  schedule: ScheduledAction[],
  mode: Mode,
  seeks: number[],
  fresh = false
) {
  const drops: unknown[] = [];
  let planned: (() => any) | undefined;
  const hooks = options.hooks;
  const make = async () => {
    const nrt = makeGraphic({
      ...options,
      hooks:
        mode === 'load'
          ? (((box: any, g: any, own: any) => ({
              ...(hooks as any)?.(box, g, own),
              checkpoints: false,
            })) as any)
          : hooks,
      renderType: 'non-realtime',
      characteristics: {
        ...(mode === 'whole' ? { v_tempoPlanning: 'whole' } : {}),
        ...(mode === 'check' ? { v_tempoCheckpoints: 'check' } : {}),
        v_tempoProbe: (made: any) => {
          if (made.dropped) drops.push(made.dropped);
          if (made.planned) planned = made.planned;
        },
      },
    });
    await nrt.loaded;
    await nrt.graphic.setActionsSchedule({ schedule });
    return nrt;
  };
  let nrt = await make();
  const out = new Map<number, string>();
  /** Each seek's answer: 200, or past a refused action its refusal (item 82). */
  const answers = new Map<number, string>();
  const errors: string[] = [];
  for (const t of seeks) {
    if (fresh) {
      nrt.host.remove();
      nrt = await make();
    }
    const r: any = await nrt.graphic.goToTime({ timestamp: t });
    answers.set(t, JSON.stringify(r));
    if (r.statusCode !== 200 && !(r.statusCode >= 400 && r.statusCode < 500)) {
      errors.push(
        `${t}: ${r.statusCode} ${String(r.statusMessage).slice(0, 300)}`
      );
      break;
    }
    out.set(t, nrt.styles());
  }
  nrt.host.remove();
  const steps = (
    (planned?.()?.steps ?? []) as { kind: string; at: number; event: string }[]
  ).map((s) => `${s.kind}@${s.at}:${s.event}`);
  return { out, answers, errors, drops: drops.length, steps };
}

const seeds = 6;

const from = 1;

// Fable, round 8, fuzz B.
describe("refused retakes, in() and update(), off-air changes, plays and stops during a retake's takeout", () => {
  for (const [name, v, texts] of variants) {
    if (only && !name.includes(only)) continue;
    testBoth(
      name + ' (%s)',
      async (whileAnimating) => {
        const options = { ...graphicOf(v), whileAnimating };
        const problems: string[] = [];
        let compared = 0;
        let liveFrames = 0;
        let rewinds = 0;
        let misses = 0;
        let cuts = 0;
        let liveCompared = 0;
        let offAirRefusals = 0;
        for (let seed = from; seed < from + seeds; seed++) {
          const random = rng(seed * 7919 + 31 * name.length);
          const { list, end } = scheduleOf(random, texts, v.stepCount ?? 1);
          const schedule = list.map(([t, type, params]) => at(t, type, params));
          const tag = `${name} seed ${seed}`;
          const sched = JSON.stringify(
            list.map(([t, type, p]) => [
              t,
              type.replace('Action', ''),
              (p as any)?.data ?? (p as any)?.id ?? '',
            ])
          );
          const note = (s: string) => {
            if (problems.length < 30) problems.push(`${tag}: ${s}`);
            say(`B ${tag}: ${s}\n   schedule ${sched}`);
          };
          const live = await liveOf(options, list, end);
          for (const host of hosts.splice(0)) host.remove();
          const times = live.frames.map(([t]) => t);
          liveFrames += times.length;
          resetCounts();
          const load = await modeRun(options, schedule, 'load', times);
          if (load.errors.length) {
            note(`checkpoints off fails: ${load.errors[0]}`);
            continue;
          }
          cuts += load.steps.filter((s) =>
            s.includes('"afterReset":true')
          ).length;
          if (!v.prepare) {
            // Out of scope, and on main alike: off air, an update whose render
            // refuses makes live render the old data again (#change), which
            // export skips. Live is compared up to the first one: an update
            // live answered 400 that the plan has no segment for.
            let until = Infinity;
            // The plan's updates, each once: its first segment's start and text.
            const planned: { at: number; text: string; used: boolean }[] = [];
            let last: string | undefined;
            for (const st of load.steps) {
              if (!st.startsWith('segment@')) continue;
              const seg = JSON.parse(st.slice(st.indexOf(':') + 1));
              const key = seg.update ? JSON.stringify(seg.update) : undefined;
              if (key && key !== last)
                planned.push({
                  at: seg.start,
                  text: seg.update.next.text,
                  used: false,
                });
              // A second half ends its update: the next one is another.
              last =
                seg.kind === 'cut' ||
                seg.kind === 'updateIn' ||
                seg.kind === 'take'
                  ? undefined
                  : key;
            }
            list.forEach(([t, type, params], i) => {
              const text = (params as any)?.data?.text as string | undefined;
              if (
                type !== 'updateAction' ||
                live.statuses[i] === 200 ||
                !text?.includes('R')
              )
                return;
              const mine = planned.find(
                (p) =>
                  !p.used && p.text === text && p.at >= t && p.at <= t + 600
              );
              if (mine) mine.used = true;
              else until = Math.min(until, t);
            });
            if (until < Infinity) offAirRefusals++;
            let off = 0;
            let first = '';
            for (const [t, f] of live.frames) {
              if (t >= until) break;
              liveCompared++;
              if (load.out.get(t) !== f && off++ === 0)
                first = `at ${t}:\n   live ${f}\n   load ${load.out.get(t)}`;
            }
            if (off)
              note(
                `${off} live frames before ${until} differ from checkpoints off, first ${first}`
              );
          }
          const check = async (
            label: string,
            mode: Mode,
            seeks: number[],
            fresh = false
          ) => {
            const got = await modeRun(options, schedule, mode, seeks, fresh);
            for (const e of got.errors) note(`${label}: ERROR ${e}`);
            if (got.drops) note(`${label}: ${got.drops} drops`);
            let bad = 0;
            let first = '';
            for (const [t, f] of got.out) {
              compared++;
              if (f !== load.out.get(t) && bad++ === 0)
                first = `at ${t}:\n   want ${load.out.get(t)}\n   got  ${f}`;
              const answer = got.answers.get(t);
              if (answer !== load.answers.get(t) && bad++ === 0)
                first = `at ${t}: answered ${answer}, checkpoints off ${load.answers.get(t)}`;
            }
            if (bad)
              note(
                `${label}: ${bad} frames differ from checkpoints off, first ${first}`
              );
            if ((counts().checkTaint ?? 0) > 0)
              note(`${label}: checkTaint ${counts().checkTaint}`);
            return got;
          };
          const shuffled = times
            .map((t) => [t, random()] as const)
            .sort((a, b) => a[1] - b[1])
            .map(([t]) => t);
          resetCounts();
          const fwd = await check(
            'forward',
            'on',
            times.filter((_, i) => i % 2 === 0)
          );
          await check('shuffled', 'on', shuffled.slice(0, 50));
          await check(
            'reversed',
            'on',
            [...times].reverse().filter((_, i) => i % 5 === 0)
          );
          await check('first seeks', 'on', shuffled.slice(50, 60), true);
          rewinds += counts().rewind ?? 0;
          misses += counts().miss ?? 0;
          await check(
            'the test mode, forward',
            'check',
            times.filter((_, i) => i % 4 === 0)
          );
          await check(
            'the test mode, shuffled',
            'check',
            shuffled.slice(60, 80)
          );
          const whole = await check('whole, shuffled', 'whole', [
            ...shuffled.slice(80, 100),
            end - 20,
          ]);
          const a = fwd.steps;
          const b = whole.steps;
          if (b.length > 0) {
            const i = a.findIndex((e, j) => e !== b[j]);
            if (i >= 0 || a.length !== b.length)
              note(
                `the plan in stretches (${a.length}) differs from the whole plan (${b.length}) at step ${i}:\n   stretches ${a[i]}\n   whole     ${b[i]}`
              );
          }
          for (const t of shuffled.slice(0, 3)) {
            const s = await check(`first seek ${t}`, 'on', [t]);
            const w = await check(`whole, first seek ${t}`, 'whole', [t]);
            if (
              w.steps.length > 0 &&
              (s.steps.length > w.steps.length ||
                s.steps.some((e, i) => e !== w.steps[i]))
            ) {
              const i = s.steps.findIndex((e, j) => e !== w.steps[j]);
              note(
                `after a first seek ${t} the plan in stretches differs from the whole plan at step ${i}:\n   stretches ${s.steps[i]}\n   whole     ${w.steps[i]}`
              );
            }
          }
          for (const host of hosts.splice(0)) host.remove();
        }
        say(
          `B ${name}: seeds ${from}..${from + seeds - 1}, live frames ${liveFrames} (${liveCompared} compared with checkpoints off; ${offAirRefusals} seeds cut short at an off-air render refusal), compared ${compared}, cuts after a retake's reset ${cuts}, rewinds ${rewinds}, misses ${misses}, problems ${problems.length}`
        );
        expect(problems).toEqual([]);
      },
      3_600_000
    );
  }
});
