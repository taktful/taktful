// The planning walk and planning in stretches (ONAIR.md §7,
// packages/core/PLANNING.md): off-air changes the walk performs, refused
// second halves, the walk's cursors, what its program keeps across resets,
// update() results between an update's two halves, and data a refused
// update() left unprepared.
import { defineGraphic, gdd } from '@taktful/schema';
import { fromTo, set, to } from '@taktful/tempo';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type Graphic,
  type ScheduledAction,
  UnsupportedError,
} from '@taktful/core';
import type { PlannedSoFar, TempoHooks, TempoProbe } from '../src/tempo.ts';
import { descriptorOf, flush, hosts, makeGraphic } from './support/harness.ts';
import {
  buildSteps,
  checkingRenders,
  createTempoGraphic,
  getCounts,
  resetCounts,
} from './support/onair.ts';
import {
  type Action,
  at,
  compare,
  counted,
  counts,
  type Data,
  entriesSchedule,
  type Entry,
  exportOf,
  fromLoad,
  keyedRowsR3,
  liveEqualsExport,
  log,
  MODES,
  type O,
  p2,
  r3Texts,
  runSeeks,
} from './support/probes.ts';

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once: seconds, more under load.
vi.setConfig({ testTimeout: 60_000 });

/** Periods: a take, five updates in place, a stop, X then Y set during or
 * after the takeout's 400 ms out animation, the next take with Y. */
function opusPeriods(K: number, gap: number) {
  const s: ScheduledAction[] = [
    at(5, 'updateAction', { data: { text: 'ABC' } }),
  ];
  let t = 55;
  for (let k = 0; k < K; k++) {
    s.push(at(t, 'playAction'));
    for (let i = 0; i < 5; i++)
      s.push(
        at(t + 1000 + i * 1000, 'updateAction', {
          data: { text: r3Texts[((k + i) % 9) + 1] },
        })
      );
    const out = t + 6000;
    s.push(at(out, 'stopAction'));
    s.push(at(out + gap, 'updateAction', { data: { text: `X${k}` } }));
    s.push(
      at(out + gap + 50, 'updateAction', {
        data: { text: 'ABC' + 'C'.repeat(k + 1) },
      })
    );
    t = out + 1000;
  }
  return { s, end: t + 500 };
}

type PlanD = ReturnType<typeof descriptorOf>;

type PlanData = { text: string; mode: string; hold: number };

type PlanHooks = Partial<TempoHooks<PlanD>> & Record<string, unknown>;

interface PlanOptions {
  /** Called with each probe message, before the harness keeps it. */
  probe?: (m: TempoProbe) => void;
  stepCount?: number;
  loop?: boolean;
  /**
   * Hooks over the defaults: `own` is the hooks object itself, for a
   * render that sets or takes away a key.
   */
  hooks?: (
    box: HTMLDivElement,
    label: () => HTMLElement,
    g: Graphic<PlanD>,
    own: PlanHooks
  ) => PlanHooks;
  planning?: 'whole';
  checkpoints?: 'check' | 'watch';
}

const play = (t: number, params: object = {}) => at(t, 'playAction', params);

const stop = (t: number, params: object = {}) => at(t, 'stopAction', params);

const update = (t: number, data: object, params: object = {}) =>
  at(t, 'updateAction', { data, ...params });

/**
 * A box and a label: the take fades the box in over 500 ms, the takeout
 * out over 400, a new text swaps the label in place (out 200, in 300), a
 * new mode retakes, `flash` scales the box over 100 ms.
 */
async function planningExport(
  schedule: ScheduledAction[],
  options: PlanOptions = {}
) {
  const host = document.createElement('div');
  document.body.append(host);
  hosts.push(host);
  const drops: NonNullable<TempoProbe['dropped']>[] = [];
  let candidates: number | undefined;
  let planned: (() => PlannedSoFar) | undefined;
  let program: TempoProbe['program'];
  let box!: HTMLDivElement;
  const graphic = createTempoGraphic(
    host,
    descriptorOf(options.stepCount ?? 1),
    {
      url: 'https://renderer.example/stretches.mjs',
      setup(g) {
        box = document.createElement('div');
        box.append(document.createElement('span'));
        g.stage.append(box);
        const label = () => box.firstElementChild as HTMLElement;
        const own: PlanHooks = {};
        Object.assign(own, {
          render(data: PlanData) {
            label().textContent = data.text;
          },
          take: () =>
            fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 500, ease: 'linear' }
            ),
          takeout: () => to(box, { opacity: 0, duration: 400, ease: 'linear' }),
          update: (prev: PlanData, next: PlanData) =>
            prev.mode === next.mode
              ? {
                  out: () =>
                    fromTo(
                      label(),
                      { opacity: 1 },
                      { opacity: 0, duration: 200, ease: 'linear' }
                    ),
                  in: () =>
                    fromTo(
                      label(),
                      { opacity: 0 },
                      { opacity: 1, duration: 300, ease: 'linear' }
                    ),
                }
              : undefined,
          hold: (data: PlanData) => data.hold,
          whileOnAir: options.loop
            ? () =>
                to(box, {
                  x: 100,
                  duration: 1000,
                  ease: 'linear',
                  iterations: Infinity,
                })
            : undefined,
          actions: {
            flash: () => to(box, { scale: 2, duration: 100, ease: 'linear' }),
            nothing: () => undefined,
          },
        });
        Object.assign(own, options.hooks?.(box, label, g, own));
        return own as never;
      },
    }
  );
  const loaded = await graphic.load({
    renderType: 'non-realtime',
    renderCharacteristics: {
      ...(options.planning && { v_tempoPlanning: options.planning }),
      ...(options.checkpoints && { v_tempoCheckpoints: options.checkpoints }),
      v_tempoProbe: (m: TempoProbe) => {
        options.probe?.(m);
        if (m.dropped) drops.push(m.dropped);
        if (m.candidates !== undefined) candidates = m.candidates;
        if (m.planned) planned = m.planned;
        if (m.program) program = m.program;
      },
    },
  } as never);
  expect(loaded).toEqual({ statusCode: 200 });
  const styles = () =>
    [...graphic.stage.querySelectorAll('*')]
      .map((el) => {
        const attributes = [...el.attributes]
          .filter((a) => a.name !== 'style')
          .map((a) => `${a.name}=${a.value}`)
          .sort()
          .join(' ');
        const style = el.hasAttribute('style')
          ? (el.getAttribute('style') ?? '')
              .split(';')
              .map((d) => d.trim())
              .filter(Boolean)
              .sort()
              .join('; ')
          : '-';
        const text = el.children.length ? '' : el.textContent;
        return `${el.tagName.toLowerCase()}[${attributes}]{${style}}${text}`;
      })
      .join('|');
  const setError = await graphic.setActionsSchedule({ schedule }).then(
    () => undefined,
    (error: unknown) => error
  );
  const seek = async (t: number) => {
    const r = (await graphic.goToTime({ timestamp: t })) as {
      statusCode: number;
      statusMessage?: string;
    };
    return { status: r.statusCode, message: r.statusMessage, frame: styles() };
  };
  return {
    graphic,
    drops,
    seek,
    setError,
    styles,
    get box() {
      return box;
    },
    get candidates() {
      return candidates;
    },
    get planned() {
      return planned?.();
    },
    get program() {
      return program;
    },
  };
}

/** The final steps before `bound`, `seq` left out, in build order. */
const prefix = (p: PlannedSoFar, bound: number) =>
  p.steps
    .filter((s) => s.at < bound)
    .map((s) => `${s.kind}@${s.at} ${s.event}`);

/**
 * After each seek: the frame equals the reference's, the final steps the
 * plan covers equal the reference plan's, and so do the candidates there;
 * no drop. In normal mode and in the test mode.
 */
async function samePrefix(
  schedule: ScheduledAction[],
  options: PlanOptions,
  seeks: number[],
  modes: readonly (undefined | 'check')[] = [undefined, 'check']
) {
  const ref = await planningExport(schedule, { ...options, planning: 'whole' });
  const plans: PlannedSoFar[] = [];
  for (const mode of modes) {
    const x = await planningExport(schedule, { ...options, checkpoints: mode });
    for (const t of seeks) {
      const got = await x.seek(t);
      const want = await ref.seek(t);
      expect(got, `${mode ?? 'normal'}: the frame at ${t}`).toEqual(want);
      const p = x.planned!;
      const q = ref.planned!;
      expect(q.done).toBe(true);
      expect(
        prefix(p, p.covered),
        `${mode ?? 'normal'}: the plan at ${t}`
      ).toEqual(prefix(q, p.covered));
      expect(
        p.candidates.filter((c) => c < p.covered),
        `${mode ?? 'normal'}: the candidates at ${t}`
      ).toEqual(q.candidates.filter((c) => c < p.covered));
      if (mode === undefined) plans.push(p);
    }
    expect(x.drops, `${mode ?? 'normal'}: drops`).toEqual([]);
  }
  expect(ref.drops).toEqual([]);
  return plans;
}

// ---------------------------------------------------------------------
// On-air checkpoints, round 4 of the moot (packages/tempo-adapter/ONAIR.md):
// Sol's probes, then Astra's. Every plan's final steps and candidates equal the
// whole schedule's, frame for frame, in normal mode and in the test mode.
// ---------------------------------------------------------------------

const scheduleR4 = [
  update(5, { text: 'Unseen' }),
  update(10, { text: 'A' }),
  play(20),
  update(1100, { text: 'B' }),
  update(2200, { text: 'C' }),
  stop(3300),
  update(4000, { text: 'Off' }),
  update(4010, { text: 'D' }),
  play(4020),
  update(5100, { text: 'E' }),
  update(6200, { text: 'F' }),
  stop(7300),
  update(8000, { text: 'G' }),
  play(8020),
  update(9100, { text: 'H' }),
  update(10200, { text: 'I' }),
];

// B: a key a render sets for one value off air between periods, taken away
// by the next; marks kept across the reset before it (no key there).
const sched = (keyAtSecondStop: boolean) => [
  update(5, { text: 'A' }),
  play(50),
  update(1000, { text: 'B' }),
  update(2000, { text: 'C' }),
  update(3000, { text: 'D' }),
  stop(3500),
  update(4300, { text: 'K' }),
  update(4400, { text: 'E' }),
  play(4600),
  update(5600, { text: 'F' }),
  update(6600, { text: keyAtSecondStop ? 'K' : 'G' }),
  stop(7500),
  update(8000, { text: 'H' }),
  play(8200),
  update(9200, { text: 'I' }),
];

const oldValueResult: O['hooks'] = (box) => ({
  render(data: Data) {
    box.firstElementChild!.textContent = data.text;
  },
  take: () => undefined,
  takeout: () => undefined,
  update: () => {
    const old = Number(box.firstElementChild!.textContent);
    return {
      in: () =>
        fromTo(box, { x: 0 }, { x: old, duration: 100, ease: 'linear' }),
    };
  },
});

const resultSchedule = [
  at(5, 'updateAction', { data: { text: '1' } }),
  at(105, 'playAction'),
  at(1005, 'updateAction', { data: { text: '2' } }),
  at(2005, 'stopAction'),
  at(3005, 'playAction'),
  at(4005, 'updateAction', { data: { text: '3' } }),
];

/**
 * Live, then the same actions as a schedule: frames must be equal. Each
 * action must answer 200 unless `statuses` says otherwise (a refusal live
 * is compared with export too). Non-real time draws the times forward,
 * backward and shuffled, each order on a graphic of its own, and each time
 * as the first seek of a fresh graphic.
 */
async function liveEqualsExportAnyStatus(
  actions: Action[],
  end: number,
  options: Parameters<typeof makeGraphic>[0] & { statuses?: number[] } = {}
) {
  const { statuses, ...graphicOptions } = options;
  const live = makeGraphic(graphicOptions);
  hosts.push(live.host);
  await live.loaded;
  const frames: [number, string][] = [];
  const painted = (t: number) => frames.push([t, live.styles()]);
  const schedule: ScheduledAction[] = [];
  const calls: Promise<unknown>[] = [];
  for (const [at, call, { inWindow = false } = {}] of actions) {
    await live.clock.advance(at, painted, { holdWindow: inWindow });
    const before = schedule.length;
    const recorder = new Proxy(live.graphic, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        return (params: object = {}) => {
          if (typeof key === 'string' && key.endsWith('Action')) {
            schedule.push({
              timestamp: at,
              action: { type: key, params },
            } as ScheduledAction);
          }
          return value.call(target, params);
        };
      },
    });
    calls.push(Promise.resolve(call(recorder)));
    expect(schedule.length).toBe(before + 1);
    // Microtasks only while the window is open, then it ends.
    if (inWindow) {
      for (let i = 0; i < 50; i++) await Promise.resolve();
      live.clock.endWindow();
    }
    await flush();
  }
  await live.clock.advance(end, painted);
  const results = await Promise.all(calls);
  // As expected: a refusal in both where none was meant would compare
  // nothing.
  if (statuses)
    expect(
      results.map((result) => (result as { statusCode: number }).statusCode)
    ).toEqual(statuses);

  // Every export graphic hands its drops here; none is expected.
  const drops: unknown[] = [];
  /** The candidates after the load in the plan, as the probe has them. */
  let candidates = 0;
  const exported = async (checkpoints?: 'check') => {
    const nrt = makeGraphic({
      ...graphicOptions,
      renderType: 'non-realtime',
      characteristics: {
        ...graphicOptions.characteristics,
        ...(checkpoints && { v_tempoCheckpoints: checkpoints }),
        v_tempoProbe: (made: TempoProbe) => {
          if (made.dropped) drops.push(made.dropped);
          if (made.candidates !== undefined) candidates = made.candidates;
        },
      },
    });
    hosts.push(nrt.host);
    await nrt.loaded;
    await nrt.graphic.setActionsSchedule({ schedule });
    return async (t: number) => {
      expect(
        await nrt.graphic.goToTime({ timestamp: t }),
        `goToTime(${t})`
      ).toEqual({ statusCode: 200 });
      return nrt.styles();
    };
  };
  const orders: [string, [number, string][]][] = [
    ['forward', frames],
    ['backward', [...frames].reverse()],
    [
      'shuffled',
      frames
        .map((f, i) => [f, (i * 7919) % 31] as const)
        .sort((a, b) => a[1] - b[1])
        .map(([f]) => f),
    ],
  ];
  for (const [order, list] of orders) {
    const frameAt = await exported();
    for (const [t, expected] of list) {
      expect(await frameAt(t), `${t} ${order}`).toBe(expected);
    }
  }
  // The test mode: built from the load, the candidates checked as the
  // build passes them, the stage watched.
  const checked = await exported('check');
  for (const [t, expected] of orders[2]![1]) {
    expect(await checked(t), `${t} shuffled, checking`).toBe(expected);
  }
  for (const [t, expected] of frames) {
    const frameAt = await exported();
    expect(await frameAt(t), `${t}, the first seek`).toBe(expected);
    hosts.pop()!.remove();
  }
  expect(drops, 'drops').toEqual([]);
  return { live, frames, results, candidates };
}

async function probeAll(
  name: string,
  hooks: O['hooks'],
  list: Entry[],
  seekSets: number[][],
  end: number,
  { live = true, loop = false }: { live?: boolean; loop?: boolean } = {}
) {
  const schedule = entriesSchedule(list);
  let bad = 0;
  for (const [mode, ch, tm] of MODES) {
    for (const seeks of seekSets) {
      resetCounts();
      const drops: unknown[] = [];
      const entered: NonNullable<TempoProbe['entered']>[] = [];
      let said = 'ok';
      const got: string[] = [];
      try {
        const g = await exportOf(
          { hooks, loop, characteristics: ch },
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
      const ref: string[] = [];
      for (const t of seeks.slice(0, got.length))
        ref.push(await (await exportOf({ hooks, loop }, schedule, 'load'))(t));
      const diffs = got
        .map((f, i) =>
          f === ref[i] ? '' : `@${seeks[i]} got ${f} want ${ref[i]}`
        )
        .filter(Boolean);
      const line = `${name} [${mode}] seeks ${seeks.join(',')}: ${said}; ${diffs.length ? 'DIFFERS ' + diffs.join(' ; ') : 'equal'} | taint ${c.checkTaint ?? 0} entered ${entered.map((e) => e.how.charAt(0) + e.at).join(' ')} rewinds ${entered.filter((e) => e.how === 'rewind').length} drops ${drops.length} ${drops.map((d) => String((d as any)?.message ?? d).slice(0, 200)).join('|')}`;
      log(line);
      if (
        diffs.length ||
        said !== 'ok' ||
        drops.length ||
        (c.checkTaint ?? 0) > 0
      )
        bad++;
    }
  }
  if (live) {
    const actions: Action[] = list.map(
      ([t, type, params]) => [t, (g: any) => g[type](params ?? {})] as Action
    );
    let failed = 'passes';
    try {
      const r = await liveEqualsExportAnyStatus(actions, end, { hooks, loop });
      log(
        `${name} live statuses ${r.results.map((x: any) => x.statusCode).join(',')}`
      );
    } catch (e) {
      failed = 'FAILS: ' + String((e as Error).message).slice(0, 600);
      bad++;
    }
    log(`${name} live = export: ${failed}`);
  }
  return bad;
}

/** `hooks` with each render counted by `checking` first. */
const countingRenders =
  (hooks: O['hooks'], checking: ReturnType<typeof checkingRenders>) =>
  (...a: Parameters<NonNullable<O['hooks']>>) => {
    const h = hooks!(...a) as { render?: (d: Data) => void };
    return {
      ...h,
      render(d: Data) {
        checking.render();
        h.render?.(d);
      },
    } as never;
  };

// ------------------------------------------------------------ Opus r6 A
// A refused update's second half pops the data change the walk already
// counted (passData's changesDone), so the walk skips the next off-air
// change. With Fable's P2 graphic: off air to Y and back to D after the cut.

const sensitiveHooks =
  (
    kind: 'in' | 'retake' | 'render' | 'prepare',
    zeroOut: boolean
  ): O['hooks'] =>
  (box) => {
    const label = () => box.querySelector('span')!;
    return {
      prepare(data: Data) {
        if (kind === 'prepare' && data.text.startsWith('BAD'))
          throw new UnsupportedError('prepare BAD');
      },
      render(data: Data) {
        if (kind === 'render' && data.text.startsWith('BAD'))
          throw new UnsupportedError('render BAD');
        label().textContent = data.text;
        label().dataset.sample = `${box.style.opacity || '-'}:${box.style.translate || '-'}:${box.style.scale || '-'}`;
      },
      take(_step: number, data: Data) {
        if (kind === 'retake' && data.text.startsWith('BAD'))
          throw new UnsupportedError('take BAD');
        const n = [...label().dataset.sample!].reduce(
          (v, c) => (v * 31 + c.charCodeAt(0)) % 97,
          0
        );
        return fromTo(
          box,
          { opacity: 0, x: 0 },
          { opacity: 1, x: 20 + n, duration: 100, ease: 'linear' }
        );
      },
      takeout: () =>
        fromTo(
          box,
          { opacity: 1 },
          { opacity: 0, duration: 60, ease: 'linear' }
        ),
      update(prev: Data, next: Data) {
        if (prev.mode !== next.mode) return undefined;
        const before = label().dataset.sample!;
        return {
          out: zeroOut
            ? undefined
            : () =>
                fromTo(
                  label(),
                  { opacity: 1 },
                  { opacity: 0, duration: 25, ease: 'linear' }
                ),
          in: () => {
            if (kind === 'in' && next.text.startsWith('BAD'))
              throw new UnsupportedError('in BAD');
            return fromTo(
              label(),
              { opacity: 0, y: 0 },
              { opacity: 1, y: before.length, duration: 40, ease: 'linear' }
            );
          },
        };
      },
      actions: {
        flash: () =>
          fromTo(box, { scale: 1 }, { scale: 2, duration: 30, ease: 'linear' }),
        nothing: () => undefined,
      },
    };
  };

const repeatedSchedule = (kind: string, zeroOut: boolean) => {
  const schedule: ScheduledAction[] = [at(1, 'playAction')];
  for (let i = 0; i < 5; i++) {
    const t = 401 + i * 900;
    const mode = kind === 'retake' ? { mode: i % 2 === 0 ? 'b' : 'a' } : {};
    schedule.push(
      at(t - 150, 'updateAction', { data: { text: `D${i}` } }),
      at(t, 'updateAction', { data: { text: `BAD${i}`, ...mode } }),
      at(t + 120, 'customAction', { id: 'flash', payload: null }),
      at(t + 160, 'updateAction', { data: { text: `Y${i}` } }),
      at(t + 160, 'updateAction', { data: { text: `D${i}` } }),
      at(t + 210, 'playAction'),
      at(t + 500, 'updateAction', { data: { text: `E${i}` } })
    );
  }
  schedule.push(at(5101, 'stopAction'));
  return schedule;
};

// ================================================================ round 4
// The moot's round 4 probes (packages/tempo-adapter/ONAIR.md, "Round 4"), each
// frame against a build from the load with checkpoints off. Opus's and Fable's
// cost probes, the ancestor probes of all four, and round 4's finding 7.

// ---------------------------------------------------- Opus r4, finding 2
// Opus, round 4, F1 (finding 2).
describe('an off-air correction before a long on-air period', () => {
  const N = 400;
  const onAir = Array.from({ length: N }, (_, i) =>
    at(1005 + i * 1000, 'updateAction', {
      data: { text: r3Texts[(i % 9) + 1] },
    })
  );
  const base = [
    at(5, 'updateAction', { data: { text: 'ABC' } }),
    at(55, 'playAction'),
    ...onAir,
  ];
  const withFix = [at(3, 'updateAction', { data: { text: 'XY' } }), ...base];
  const end = 1005 + (N - 1) * 1000 + 500;
  for (const [name, schedule] of [
    ['no correction', base],
    ['XY set off air, replaced by ABC before the take', withFix],
  ] as const) {
    test(`${name}: the end as a first seek and 60 s back are rewinds; the frames the load's`, async () => {
      const seeks = [end, end - 60_000];
      const r = await runSeeks(
        keyedRowsR3(),
        schedule as ScheduledAction[],
        seeks
      );
      log(
        'opus-r4 cost',
        name,
        JSON.stringify(r.counts),
        r.entered.map((e) => e.how).join(','),
        r.ms
      );
      expect(r.frames).toEqual(
        await fromLoad(keyedRowsR3(), schedule as ScheduledAction[], seeks)
      );
      expect(r.counts.miss ?? 0).toBe(0);
      expect(r.counts.checkTaint ?? 0).toBe(0);
      expect(r.entered.map((e) => e.how)).toEqual(['rewind', 'rewind']);
      expect(buildSteps(r.counts)).toBeLessThanOrEqual(4);
    });
    test(`${name}: three render-farm chunks, each first seek a rewind`, async () => {
      let steps = 0;
      const firsts: string[] = [];
      for (const f of [0.25, 0.5, 0.75]) {
        const c = Math.round(end * f);
        const r = await runSeeks(
          keyedRowsR3(),
          schedule as ScheduledAction[],
          Array.from({ length: 10 }, (_, i) => c + i * 400)
        );
        steps += r.counts.step ?? 0;
        firsts.push(r.entered[0]!.how);
      }
      log('opus-r4 chunks', name, steps, firsts.join(','));
      expect(firsts).toEqual(['rewind', 'rewind', 'rewind']);
      expect(steps).toBeLessThanOrEqual(30);
    });
  }
  test('with the correction: seeks end, back, chunk-like, as the load; the test mode names nothing', async () => {
    const short = [
      at(3, 'updateAction', { data: { text: 'XY' } }),
      at(5, 'updateAction', { data: { text: 'ABC' } }),
      at(55, 'playAction'),
      ...onAir.slice(0, 40),
    ];
    const c = await compare(
      { hooks: keyedRowsR3() },
      short,
      [40_500, 30_250, 35_100, 10_020, 40_900]
    );
    log(
      'opus-r4 forget compare',
      JSON.stringify(c.counts),
      c.entered.map((e) => e.how).join(',')
    );
    expect(c.counts.miss ?? 0).toBe(0);
    expect(c.entered.every((e) => e.how === 'rewind')).toBe(true);
    const t = await compare(
      { hooks: keyedRowsR3() },
      short,
      [20_500, 40_500],
      'check'
    );
    log('opus-r4 forget check', JSON.stringify(t.counts));
  });
});

// Opus, round 4 (finding 2, text item 6).
describe('off-air data replaced during a takeout animation', () => {
  for (const gap of [100, 600]) {
    test(`gap ${gap}: a first seek in the last period, then back, and forward export, as the load`, async () => {
      const { s, end } = opusPeriods(8, gap);
      const c = await compare({ hooks: keyedRowsR3() }, s, [
        end - 2000,
        end - 3500,
        7000,
        end - 100,
      ]);
      log(
        'opus-r4 takeout compare',
        gap,
        JSON.stringify(c.counts),
        c.entered.map((e) => `${e.how}@${e.at}`).join(',')
      );
      // The data change during the takeout is a candidate of the first
      // kind: the start-over after the miss enters the last period's.
      // The last period's X and Y come after its stop and no take follows,
      // so the walk never renders X: a checking render, and the first
      // rewind's miss is free (finding 2's safety net).
      expect((c.counts.miss ?? 0) - (c.counts.missFree ?? 0)).toBe(0);
      expect(c.entered[0]!.how).toBe('rewind');
      // Period 6's Y, set 50 ms after X (with gap 100, X cuts the takeout
      // short, its rest state first): a start-over enters it.
      expect(
        c.entered.some(
          (e) => e.how === 'start-over' && e.at === 48_055 + gap + 50
        )
      ).toBe(true);
      const fwd = Array.from(
        { length: Math.floor(end / 500) },
        (_, i) => 500 + i * 500
      );
      const on = await runSeeks(keyedRowsR3(), s, fwd);
      const off = await runSeeks(keyedRowsR3(), s, fwd, 'load');
      log(
        'opus-r4 takeout forward',
        gap,
        `steps on ${on.counts.step} off ${off.counts.step}`,
        JSON.stringify(on.counts)
      );
      expect(on.frames).toEqual(off.frames);
      expect((on.counts.miss ?? 0) - (on.counts.missFree ?? 0)).toBe(0);
      expect(buildSteps(on.counts)).toBeLessThanOrEqual(
        2 * buildSteps(off.counts)
      );
    });
  }
});

// ------------------------------------------------- Fable r4, findings 1, 2
// Fable, round 4, P1 (finding 2).
describe('a first seek after one off-air value replaced before the take', () => {
  const N = 300;
  const texts = ['ABC', 'ABCC', 'AABC', 'ABBC', 'ABCCC', 'AABBC'];
  const onAir = [
    at(5, 'updateAction', { data: { text: 'ABC' } }),
    at(55, 'playAction'),
    ...Array.from({ length: N }, (_, i) =>
      at(1005 + i * 1000, 'updateAction', {
        data: { text: texts[(i + 1) % texts.length] },
      })
    ),
  ];
  const end = 1005 + N * 1000 + 500;
  for (const [name, schedule] of [
    ['once', onAir],
    [
      'a value with other rows, replaced',
      [at(3, 'updateAction', { data: { text: 'XY' } }), ...onAir],
    ],
    [
      'a value with the same rows, replaced',
      [at(3, 'updateAction', { data: { text: 'CBA' } }), ...onAir],
    ],
  ] as [string, ScheduledAction[]][]) {
    test(`${name}: each chunk's first seek is a rewind, and so is the seek back`, async () => {
      for (const first of [end, Math.round(end / 4), Math.round(end / 2)]) {
        const back = first - 60_000 > 2000 ? first - 60_000 : first - 2000;
        const r = await runSeeks(keyedRowsR3(), schedule, [first, back]);
        log(
          `r4 P1 ${name} first ${first}`,
          JSON.stringify(r.counts),
          JSON.stringify(r.entered)
        );
        expect(r.frames).toEqual(
          await fromLoad(keyedRowsR3(), schedule, [first, back])
        );
        expect(r.entered.map((e) => e.how)).toEqual(['rewind', 'rewind']);
        expect(buildSteps(r.counts)).toBeLessThanOrEqual(4);
      }
    });
  }
});

// Fable, round 4, P2 (finding 2, with finding 1).
describe('the stretch ends on an off-air data change', () => {
  const N = 40;
  const texts = ['ABC', 'ABCC', 'AABC', 'ABBC', 'ABCCC', 'AABBC'];
  const stop = 1005 + N * 1000;
  for (const next of ['XYZ', 'CBA']) {
    const schedule = [
      at(5, 'updateAction', { data: { text: 'ABC' } }),
      at(55, 'playAction'),
      ...Array.from({ length: N }, (_, i) =>
        at(1005 + i * 1000, 'updateAction', {
          data: { text: texts[(i + 1) % texts.length] },
        })
      ),
      at(stop + 1000, 'stopAction'),
      at(stop + 2000, 'updateAction', { data: { text: next } }),
      at(stop + 3000, 'playAction'),
    ];
    test(`the data after the takeout ${next}: forward every 500 ms, and a first seek in the tail then back, as the load`, async () => {
      const seeks = Array.from(
        { length: (stop + 3900) / 500 },
        (_, i) => 500 + i * 500
      );
      const on = await runSeeks(keyedRowsR3(), schedule, seeks);
      const off = await runSeeks(keyedRowsR3(), schedule, seeks, 'load');
      log(
        `r4 P2 forward next=${next}`,
        `steps on ${on.counts.step} off ${off.counts.step}`,
        JSON.stringify(on.counts)
      );
      expect(on.frames).toEqual(off.frames);
      // A miss here is the free one after the checking render of `next`.
      expect((on.counts.miss ?? 0) - (on.counts.missFree ?? 0)).toBe(0);
      expect(buildSteps(on.counts)).toBeLessThanOrEqual(
        2 * buildSteps(off.counts)
      );
      const r = await compare({ hooks: keyedRowsR3() }, schedule, [
        stop + 500,
        stop - 2500,
      ]);
      log(
        `r4 P2 first seek in the tail next=${next}`,
        JSON.stringify(r.counts),
        JSON.stringify(r.entered)
      );
      expect(r.entered[0]!.how).toBe('rewind');
    });
  }
});

// ------------------------------------------------------------------------
// Planning in stretches (tempo's SPEC §7, packages/core/PLANNING.md): the
// walk plans only as far as the seeks need. The reference is the same
// graphic with `v_tempoPlanning: 'whole'`, which plans the whole schedule at
// the first seek, as before.

for (const trigger of ['Unseen', 'Off', 'C', 'E']) {
  for (const effect of [
    'refusal',
    'prepare-refusal',
    'rest',
    'reset',
    'optout',
    'render-read',
    'bind-read',
  ]) {
    // Sol, round 4.
    test(`${effect} of ${trigger}: the plan, its candidates and the frame as the whole plan's, no drop`, async () => {
      const options: PlanOptions = {
        loop: true,
        hooks: (box, label, g, own) => ({
          prepare: (d: PlanData) => {
            if (effect === 'prepare-refusal' && d.text === trigger)
              throw new UnsupportedError('prepare refusal');
            return d.text;
          },
          render(d: PlanData) {
            if (effect === 'refusal' && d.text === trigger)
              throw new UnsupportedError('data refusal');
            label().textContent = d.text;
            delete box.dataset.key;
            delete box.dataset.plan;
            delete own.rest;
            delete own.reset;
            delete own.checkpoints;
            if (d.text !== trigger) return;
            if (effect === 'rest') own.rest = () => set(box, { scale: 0.5 });
            if (effect === 'reset')
              own.reset = () => {
                box.dataset.key = 'reset';
              };
            if (effect === 'optout') own.checkpoints = false;
            if (effect === 'render-read')
              box.dataset.plan = String(g.planned({}).dataChanges.length);
          },
          update: (prev: PlanData, next: PlanData) => ({
            out: () =>
              fromTo(
                label(),
                { opacity: 1 },
                { opacity: 0, duration: 200, ease: 'linear' }
              ),
            in: () =>
              fromTo(
                label(),
                { opacity: 0 },
                {
                  opacity:
                    next.text === trigger && effect === 'bind-read'
                      ? () =>
                          g
                            .planned({})
                            .dataChanges.some((c) => c.next.text === 'I')
                            ? 1
                            : 0.5
                      : 1,
                  duration: 300,
                  ease: 'linear',
                }
              ),
          }),
        }),
      };
      await samePrefix(
        scheduleR4,
        options,
        [
          0, 8, 200, 1250, 2250, 3900, 4005, 4500, 6500, 11000, 200, 4005, 1250,
          8500,
        ]
      );
    });
  }
}

// Round 4.
test('a redraw with other off-air checks skipped: no stale marks or checked knowledge', async () => {
  const x = await planningExport(scheduleR4);
  await x.seek(11000);
  const revised = scheduleR4.filter(
    (a) => a.timestamp !== 5 && a.timestamp !== 4000
  );
  await x.graphic.setActionsSchedule({ schedule: revised });
  const ref = await planningExport(revised, { planning: 'whole' });
  for (const t of [6500, 4005, 2250, 11000, 0]) {
    expect(await x.seek(t)).toEqual(await ref.seek(t));
    expect(prefix(x.planned!, x.planned!.covered)).toEqual(
      prefix(ref.planned!, x.planned!.covered)
    );
  }
  expect(x.drops).toEqual([]);
});

for (const location of ['stage', 'host', 'outer', 'sibling']) {
  // Round 4.
  test(`a ${location} target: the target itself compared, with rewind and dead accounting`, async () => {
    const targets = new WeakMap<object, HTMLElement>();
    const options: PlanOptions = {
      hooks: (box, label, g) => {
        const stage = g.stage;
        const host = (stage.getRootNode() as ShadowRoot).host as HTMLElement;
        const outer = document.createElement('section');
        host.before(outer);
        outer.append(host);
        hosts.push(outer);
        const sibling = document.createElement('aside');
        outer.append(sibling);
        const target =
          location === 'stage'
            ? stage
            : location === 'host'
              ? host
              : location === 'outer'
                ? outer
                : sibling;
        targets.set(g.stage, target);
        return {
          render(d: PlanData) {
            label().textContent = d.text;
          },
          take: () =>
            fromTo(
              target,
              { '--glow': 0 },
              { '--glow': 1, duration: 700, ease: 'linear' }
            ),
          whileOnAir: () =>
            fromTo(
              target,
              { '--sweep': 0 },
              {
                '--sweep': 100,
                duration: 400,
                iterations: Infinity,
                ease: 'linear',
              }
            ),
          update: () => ({
            out: () =>
              fromTo(
                target,
                { '--glow': 1 },
                { '--glow': 0.3, duration: 200, ease: 'linear' }
              ),
            in: () =>
              fromTo(
                target,
                { '--glow': 0.3 },
                { '--glow': 1, duration: 300, ease: 'linear' }
              ),
          }),
        };
      },
    };
    let rewinds = 0;
    resetCounts();
    const x = await planningExport(scheduleR4, options);
    const ref = await planningExport(scheduleR4, {
      ...options,
      planning: 'whole',
    });
    for (const t of [6500, 1450, 2250, 8500, 11000, 4250, 700, 200]) {
      expect(await x.seek(t)).toEqual(await ref.seek(t));
      expect(
        targets.get(x.graphic.stage)!.getAttribute('style'),
        `${location} at ${t}`
      ).toEqual(targets.get(ref.graphic.stage)!.getAttribute('style'));
    }
    rewinds = getCounts().rewind;
    if (location === 'sibling') expect(rewinds).toBe(0);
    else expect(rewinds).toBeGreaterThan(0);
    expect(x.drops).toEqual([]);
    expect(ref.drops).toEqual([]);
  });
}

// Astra, round 4.
describe('mixed off-air checks, refusals, keys and reads', () => {
  for (const variant of [
    'plain',
    'refusal',
    'prepare',
    'rest',
    'reset',
    'read',
  ] as const) {
    test(
      variant,
      async () => {
        const options: PlanOptions = {
          loop: true,
          hooks: (box, label, g, own) => ({
            prepare(data: PlanData) {
              if (variant === 'prepare' && data.text === 'Z')
                throw new UnsupportedError('Z prepare');
              return data.text.length;
            },
            render(data: PlanData) {
              if (variant === 'refusal' && data.text === 'Z')
                throw new UnsupportedError('Z render');
              if (variant === 'rest' || variant === 'reset') {
                if (data.text === 'K') own[variant] = undefined;
                else delete own[variant];
              }
              label().textContent = data.text;
              box.dataset.mode = data.mode;
              if (variant === 'read')
                box.dataset.total = String(
                  data.text === 'K' ? g.planned({}).segments.length : 0
                );
            },
          }),
        };
        for (let seed = 1; seed <= 12; seed++) {
          let r = seed;
          const rnd = () => {
            r = (Math.imul(r, 1664525) + 1013904223) | 0;
            return (r >>> 0) / 4294967296;
          };
          const schedule: ScheduledAction[] = [];
          for (let c = 0; c < 4; c++) {
            const t = c * 6000;
            schedule.push(
              update(t + 10, { text: c === 2 ? 'Z' : 'hidden' + c }),
              update(t + 20, { text: 'base' + c }),
              play(t + 50)
            );
            for (let j = 0; j < 5; j++) {
              const text = ['A', 'B', 'C', 'Z', 'K'][Math.floor(rnd() * 5)]!;
              schedule.push(
                update(t + 900 + j * 700, {
                  text,
                  mode: rnd() < 0.15 ? 'b' : 'a',
                })
              );
            }
            schedule.push(stop(t + 4800));
          }
          const seeks = [
            0, 1200, 3200, 5500, 7200, 13200, 19200, 24900, 1100, 15000, 7500,
            24900,
          ];
          await samePrefix(schedule, options, seeks);
          for (const h of hosts.splice(0)) h.remove();
        }
      },
      120000
    );
  }
});

// Astra, round 4.
test('a checking-only value can still be taken in the next stretch', async () => {
  const renders: string[] = [];
  const x = await planningExport([update(100, { text: 'B' }), play(300)], {
    hooks: (_box, label) => ({
      render(d: PlanData) {
        renders.push(d.text);
        label().textContent = d.text;
      },
    }),
  });
  renders.length = 0;
  expect((await x.seek(0)).status).toBe(200);
  expect(renders).toContain('B');
  expect(x.planned!.done).toBe(false);
  expect(x.planned!.steps.some((s) => s.kind === 'segment')).toBe(false);
  expect((await x.seek(900)).status).toBe(200);
  expect(x.box.textContent).toBe('B');
});

// ------------------------------------------------------------------------
// Astra's round 5 planning probes (ONAIR.md, "The moot's probes", round
// 5), as regression tests.

for (const key of ['reset', 'rest', 'off'] as const)
  for (const sameTime of [false, true]) {
    // Astra, round 5.
    test(`a late ${key} hook, corrected off-air data, at the same time: ${sameTime}`, async () => {
      const options: PlanOptions = {
        loop: true,
        hooks: (box, label, g, own) => ({
          render(d: PlanData) {
            label().textContent = d.text;
            delete box.dataset.rest;
            // Off while K shows, the key left out otherwise (the flag is
            // false or left out, never true).
            if (key === 'off') {
              if (d.text === 'K') own.checkpoints = false;
              else delete own.checkpoints;
            } else if (d.text === 'K')
              own[key] =
                key === 'reset'
                  ? () => {
                      box.dataset.rest =
                        String(g.onAir) + ':' + String(g.currentStep);
                    }
                  : () =>
                      fromTo(
                        box,
                        { scale: 0.5 },
                        { scale: 1, duration: 20, ease: 'linear' }
                      );
            else delete own[key];
          },
        }),
      };
      const schedule = [
        update(1, { text: 'A' }),
        play(50),
        update(900, { text: 'B' }),
        update(1800, { text: 'C' }),
        stop(2700),
        update(3200, { text: 'K' }),
        update(sameTime ? 3200 : 3220, { text: 'D' }),
        play(3300),
        update(4200, { text: 'E' }),
        stop(5100),
        update(5600, { text: 'K' }),
        play(5700),
        stop(6500),
        update(7000, { text: 'F' }),
        play(7200),
        update(8000, { text: 'G' }),
      ];
      await samePrefix(
        schedule,
        options,
        [
          0, 1000, 2400, 2800, 3150, 3200, 3210, 3400, 4600, 5500, 6300, 6950,
          8600, 1400, 3100, 6000, 4000, 8600,
        ]
      );
    });
  }

// ------------------------------------------------------------------------
// Fable's round 5 probes (ONAIR.md, "The moot's probes", round 5), as
// regression tests: the walk empties its program between an update's two
// halves (P1); off air to a checked value and back to the data shown (P2);
// what the program holds after a first seek, retakes and a whole plan (P3);
// a whole plan's first seek and the test mode over periods with new keys
// (P4); the plan in stretches against the whole plan, and forward export
// over retakes (P5). The sizes measured for the report are set by P3_N,
// P4_N, P4_PU and P5_N.

// ---------------------------------------------------------------- Fable r5 P1
// The walk empties its program "right before a render with nothing placed
// since the reset" (beforeWalkRender). An update's second half after a take
// and a first half that placed nothing is such a render, but it is not a
// candidate of the first kind (§7: its builder shares one update() result
// with the first half). The emptying drops the result the first half asked
// for, so the walk asks update() again, after the render.
// Fable, round 5, P1.
describe("the walk empties its program between an update's two halves", () => {
  // No take animation, no out(): the update's in() is the only animation.
  // update() reads the label it is about to replace (as a FLIP reads boxes).
  const hooks: O['hooks'] = (box) => {
    let asked = 0;
    (globalThis as any).__asked = () => asked;
    return {
      take: () => undefined,
      takeout: () =>
        fromTo(
          box,
          { opacity: 1 },
          { opacity: 0, duration: 400, ease: 'linear' }
        ),
      update: (prev: Data, next: Data) => {
        asked++;
        const before = box.querySelector('span')!.textContent;
        return {
          in: () =>
            fromTo(
              box,
              { x: 0 },
              {
                // 100 when update() saw the old label, as it does live.
                x: before === next.text ? 7 : 100,
                duration: 300,
                ease: 'linear',
              }
            ),
        };
      },
    };
  };
  const actions: Action[] = [
    [55, (g) => g.playAction({})],
    [1005, (g) => g.updateAction({ data: { text: 'B' } })],
    [3005, (g) => g.stopAction({})],
    [5005, (g) => g.playAction({})],
    [6005, (g) => g.updateAction({ data: { text: 'C' } })],
  ];
  const schedule = [
    at(55, 'playAction'),
    at(1005, 'updateAction', { data: { text: 'B' } }),
    at(3005, 'stopAction'),
    at(5005, 'playAction'),
    at(6005, 'updateAction', { data: { text: 'C' } }),
  ];
  test('first seeks against the load', async () => {
    for (const seeks of [
      [6205],
      [7000],
      [7000, 6205],
      [2000, 7000],
      [5500, 7000],
    ]) {
      resetCounts();
      const drops: unknown[] = [];
      const entered: NonNullable<TempoProbe['entered']>[] = [];
      const g = await exportOf({ hooks }, schedule, undefined, drops, entered);
      const got: string[] = [];
      for (const t of seeks) got.push(await g(t));
      const c = { ...counts() };
      const ref: string[] = [];
      for (const t of seeks)
        ref.push(await (await exportOf({ hooks }, schedule, 'load'))(t));
      log(
        `r5 P1 seeks ${seeks.join(',')}: ${got.map((f, i) => (f === ref[i] ? 'equal' : `DIFFERS got ${f} want ${ref[i]}`)).join(' ; ')} | ${JSON.stringify(c)} ${JSON.stringify(entered)} drops ${drops.length}`
      );
      expect(got).toEqual(ref);
      expect(drops).toEqual([]);
    }
  });
  test('the test mode, forward', async () => {
    const drops: unknown[] = [];
    const g = await exportOf({ hooks }, schedule, 'check', drops);
    let said = 'names nothing';
    try {
      for (let t = 500; t <= 7000; t += 500) await g(t);
    } catch (e) {
      said = 'threw: ' + String((e as Error).message).slice(0, 300);
    }
    log(`r5 P1 test mode forward: ${said}, drops ${drops.length}`);
    expect(said).toBe('names nothing');
    expect(drops).toEqual([]);
  });
  test('live equals export', async () => {
    let failed = 'passes';
    try {
      await liveEqualsExport(actions, 7000, { hooks });
    } catch (e) {
      failed = 'FAILS: ' + String((e as Error).message).slice(0, 400);
    }
    log(`r5 P1 live = export: ${failed}`);
    expect(failed).toBe('passes');
  });
});

// ---------------------------------------------------------------- Fable r5 P2
// "The walk's marks are a build's": off air the data goes to a value the
// walk has already checked and back to the data shown, then the take. A
// build renders both off air (two candidates of the first kind). The walk
// renders neither: the first is checked, the second is the data it shows.
// So the walk takes with the page its last on-air render left, and its
// marks in the new period are over a program no build makes.
// Fable, round 5, P2.
describe('off air to a checked value and back to the data shown', () => {
  // The render shows whether the box is faded in (program state, read as
  // the first part allows); the take reads that off the page.
  const hooks: O['hooks'] = (box) => ({
    render(data: Data) {
      const label = box.querySelector('span')!;
      label.textContent = data.text;
      label.dataset.w = box.style.opacity === '1' ? 'on' : 'off';
    },
    take: () =>
      fromTo(
        box,
        { opacity: 0, x: 0 },
        {
          opacity: 1,
          x: box.querySelector('span')!.dataset.w === 'on' ? 100 : 20,
          duration: 500,
          ease: 'linear',
        }
      ),
  });
  const mk = (back: string, between: string) => {
    const list: [number, string, object?][] = [
      [55, 'playAction'],
      [1005, 'updateAction', { data: { text: 'D' } }],
      [3005, 'stopAction'],
      [4005, 'updateAction', { data: { text: between } }],
      [4505, 'updateAction', { data: { text: back } }],
      [5005, 'playAction'],
      [6005, 'updateAction', { data: { text: 'E' } }],
    ];
    return {
      schedule: list.map(([t, type, params]) => at(t, type, params)),
      actions: list.map(
        ([t, type, params]) => [t, (g: any) => g[type](params ?? {})] as Action
      ),
    };
  };
  for (const [name, back, between] of [
    ['to the load data and back', 'D', 'Hello'],
    ['to a new value and back', 'D', 'New'],
    ['to the load data, then another value', 'F', 'Hello'],
  ] as const) {
    test(`${name}: first seeks against the load`, async () => {
      const { schedule } = mk(back, between);
      for (const seeks of [
        [6505],
        [5300],
        [5300, 6505],
        [6505, 5300],
        [2000, 6505],
        [4200, 6505],
        [4700, 6505],
      ]) {
        resetCounts();
        const drops: unknown[] = [];
        const entered: NonNullable<TempoProbe['entered']>[] = [];
        const g = await exportOf(
          { hooks },
          schedule,
          undefined,
          drops,
          entered
        );
        const got: string[] = [];
        for (const t of seeks) got.push(await g(t));
        const c = { ...counts() };
        const ref: string[] = [];
        for (const t of seeks)
          ref.push(await (await exportOf({ hooks }, schedule, 'load'))(t));
        log(
          `r5 P2 ${name}, seeks ${seeks.join(',')}: ${got.map((f, i) => (f === ref[i] ? 'equal' : `DIFFERS got ${f} want ${ref[i]}`)).join(' ; ')} | ${JSON.stringify(c)} ${JSON.stringify(entered)} drops ${drops.length}`
        );
        expect(got).toEqual(ref);
        expect(drops).toEqual([]);
      }
    });
    test(`${name}: the test mode, forward`, async () => {
      const { schedule } = mk(back, between);
      const drops: unknown[] = [];
      const g = await exportOf({ hooks }, schedule, 'check', drops);
      let said = 'names nothing';
      try {
        for (let t = 500; t <= 7000; t += 500) await g(t);
      } catch (e) {
        said = 'threw: ' + String((e as Error).message).slice(0, 300);
      }
      log(`r5 P2 ${name}, test mode forward: ${said}, drops ${drops.length}`);
      expect(said).toBe('names nothing');
      expect(drops).toEqual([]);
    });
    test(`${name}: live equals export`, async () => {
      const { actions } = mk(back, between);
      let failed = 'passes';
      try {
        await liveEqualsExport(actions, 7000, { hooks });
      } catch (e) {
        failed = 'FAILS: ' + String((e as Error).message).slice(0, 500);
      }
      log(`r5 P2 ${name}, live = export: ${failed}`);
      expect(failed).toBe('passes');
    });
  }
});

// ---------------------------------------------------------------- Fable r5 P5
// (1) P1's graphic with an in() whose length depends on what update() read:
//     the plan in stretches against the whole plan's.
// (2) Forward export over retakes with new data and an update in place
//     before each: steps and time, on and off.
// Fable, round 5, P5.
describe('retakes: the plan in stretches against the whole plan, and forward export', () => {
  const hooks: O['hooks'] = (box) => ({
    take: () => undefined,
    takeout: () =>
      fromTo(
        box,
        { opacity: 1 },
        { opacity: 0, duration: 400, ease: 'linear' }
      ),
    update: (_prev: Data, next: Data) => {
      const before = box.querySelector('span')!.textContent;
      return {
        in: () =>
          fromTo(
            box,
            { x: 0 },
            {
              x: 100,
              duration: before === next.text ? 100 : 600,
              ease: 'linear',
            }
          ),
      };
    },
  });
  const schedule = [
    at(55, 'playAction'),
    at(1005, 'updateAction', { data: { text: 'B' } }),
    at(3005, 'stopAction'),
    at(5005, 'playAction'),
    at(6005, 'updateAction', { data: { text: 'C' } }),
    // Asked for while C's in() runs live (600 ms): it waits for its end.
    at(6205, 'updateAction', { data: { text: 'D' } }),
  ];
  test('(1) the plan in stretches against the whole plan', async () => {
    const planOf = async (whole: boolean, seeks: number[]) => {
      let planned:
        | (() => {
            steps: { kind: string; at: number }[];
            candidates: number[];
          })
        | undefined;
      const nrt = makeGraphic({
        hooks,
        renderType: 'non-realtime',
        characteristics: {
          ...(whole ? { v_tempoPlanning: 'whole' } : {}),
          v_tempoProbe: (made: any) => {
            if (made.planned) planned = made.planned;
          },
        },
      });
      hosts.push(nrt.host);
      await nrt.loaded;
      await nrt.graphic.setActionsSchedule({ schedule });
      const frames: string[] = [];
      for (const t of seeks) {
        await nrt.graphic.goToTime({ timestamp: t });
        frames.push(nrt.styles());
      }
      const p = planned!();
      return {
        steps: p.steps.map((s) => `${s.kind}@${s.at}`).join(' '),
        frames,
      };
    };
    for (const seeks of [[8000], [100, 8000], [5500, 8000]]) {
      const a = await planOf(false, seeks);
      const b = await planOf(true, seeks);
      log(
        `r5 P5.1 seeks ${seeks.join(',')}: steps ${a.steps === b.steps ? 'equal' : 'DIFFER'}; frames ${JSON.stringify(a.frames) === JSON.stringify(b.frames) ? 'equal' : 'DIFFER'}\n   stretches: ${a.steps}\n   whole:     ${b.steps}`
      );
      expect(a.steps).toBe(b.steps);
      expect(a.frames).toEqual(b.frames);
    }
    const c = await planOf(true, [100, 8000]);
    const d = await planOf(true, [8000]);
    log(
      `r5 P5.1 whole, first seek at 100 against whole, first seek at 8000: steps ${c.steps === d.steps ? 'equal' : 'DIFFER'}\n   at 100:  ${c.steps}\n   at 8000: ${d.steps}`
    );
    // The whole plan does not depend on the time sought (round 5 left out
    // finish@6205 for a first seek at 8000).
    expect(c.steps).toBe(d.steps);
  });
  for (const N of '100'.split(',').map(Number)) {
    test(`(2) forward export over ${N} retakes with an update in place before each`, async () => {
      const s: ScheduledAction[] = [at(55, 'playAction')];
      let t = 1005;
      for (let i = 0; i < N; i++) {
        s.push(at(t, 'updateAction', { data: { text: `t${i}` } }));
        t += 1000;
        s.push(
          at(t, 'updateAction', { data: { mode: `m${i}`, text: `r${i}` } })
        );
        t += 2000;
      }
      const run = async (mode: 'load' | undefined) => {
        resetCounts();
        const drops: unknown[] = [];
        const g = await exportOf({}, s, mode, drops);
        const frames: string[] = [];
        const t0 = performance.now();
        for (let x = 500; x <= t; x += 500) frames.push(await g(x));
        return {
          frames,
          ms: performance.now() - t0,
          c: { ...counts() },
          drops,
        };
      };
      const off = await run('load');
      const on = await run(undefined);
      log(
        `r5 P5.2 N=${N}: frames ${JSON.stringify(on.frames) === JSON.stringify(off.frames) ? 'equal' : 'DIFFER'}; on ${on.ms.toFixed(0)} ms ${JSON.stringify(on.c)}; off ${off.ms.toFixed(0)} ms ${JSON.stringify(off.c)}; drops ${on.drops.length}`
      );
      expect(on.frames).toEqual(off.frames);
      expect(buildSteps(on.c)).toBeLessThanOrEqual(buildSteps(off.c));
      expect(on.drops).toEqual([]);
    }, 600_000);
  }
});

// ------------------------------------------------------------------------
// Opus's round 5 probes (ONAIR.md, "The moot's probes", round 5), as
// regression tests.

for (const variant of ['rest', 'reset'] as const) {
  for (const second of [false, true]) {
    // Opus, round 5, B.
    test(`a ${variant} key for K off air, K at the second stop: ${second}`, async () => {
      const hooks: PlanOptions['hooks'] = (box, label, g, own) => ({
        render(data: PlanData) {
          if (data.text === 'K') {
            if (variant === 'rest') own.rest = () => set(box, { scale: 0.5 });
            else
              own.reset = () => {
                box.dataset.r = 'reset';
              };
          } else delete own[variant];
          label().textContent = data.text;
          box.dataset.r = 'render';
        },
      });
      const off: PlanOptions['hooks'] = (box, label, g, own) => ({
        ...hooks(box, label, g, own),
        checkpoints: false,
      });
      const schedule = sched(second);
      const seeks = [
        9300, 2500, 6000, 1500, 7000, 4350, 4500, 8100, 3950, 7700, 9900, 5000,
      ];
      for (const mode of [undefined, 'check'] as const) {
        resetCounts();
        const x = await planningExport(schedule, {
          hooks,
          loop: true,
          checkpoints: mode,
        });
        const ref = await planningExport(schedule, { hooks: off, loop: true });
        for (const t of seeks) {
          const a = await x.seek(t);
          const b = await ref.seek(t);
          expect(a, `${mode} at ${t}`).toEqual(b);
        }
        expect(x.drops).toEqual([]);
        console.log(variant, second, mode, JSON.stringify(counts()));
      }
      // forward
      resetCounts();
      const x = await planningExport(schedule, { hooks, loop: true });
      const ref = await planningExport(schedule, { hooks: off, loop: true });
      for (let t = 0; t < 10000; t += 100) {
        expect(await x.seek(t), `fwd ${t}`).toEqual(await ref.seek(t));
      }
      expect(x.drops).toEqual([]);
      console.log(variant, second, 'forward', JSON.stringify(counts()));
      await samePrefix(schedule, { hooks, loop: true }, seeks);
    });
  }
}

// ------------------------------------------------------------------------
// Sol's round 5 probes (ONAIR.md, "The moot's probes", round 5), as
// regression tests: an update() result lost between an update's two halves
// (the frame, live = export, and the plan against 'whole').

// Sol, round 5: an update() result was lost between the two halves.
test("an update() result across an empty take: the frame the load's", async () => {
  resetCounts();
  const drops: unknown[] = [];
  const entered: NonNullable<TempoProbe['entered']>[] = [];
  const g = await exportOf(
    { hooks: oldValueResult },
    resultSchedule,
    undefined,
    drops,
    entered
  );
  const got = await g(4500);
  const counters = { ...counts() };
  const ref = await (
    await exportOf({ hooks: oldValueResult }, resultSchedule, 'load')
  )(4500);
  log(
    'sol r5 result loss',
    JSON.stringify({ got, ref, counts: counters, entered, drops })
  );
  expect(got).toBe(ref);
  expect(drops).toEqual([]);
});

// Sol, round 5.
test('an update() result across an empty take: live equals export', async () => {
  const actions: Action[] = resultSchedule.map((a) => [
    a.timestamp,
    (g) => (g[a.action.type] as any)(a.action.params),
  ]);
  await liveEqualsExport(actions, 4500, { hooks: oldValueResult });
});

// Sol, round 5.
test('an update() that reads the page, then a stop: the plan in stretches as the whole plan, no drop', async () => {
  const schedule = [...resultSchedule, at(4255, 'stopAction')];
  const results: any[] = [];
  for (const whole of [false, true]) {
    let planned: NonNullable<TempoProbe['planned']> | undefined;
    const options: O = {
      hooks: (box) => ({
        ...oldValueResult!(box, undefined as never),
        update: () => {
          const old = Number(box.firstElementChild!.textContent);
          return {
            in: () =>
              fromTo(
                box,
                { x: 0 },
                { x: old, duration: old * 100, ease: 'linear' }
              ),
          };
        },
      }),
      characteristics: {
        ...(whole ? { v_tempoPlanning: 'whole' } : {}),
        v_tempoProbe: (m: TempoProbe) => {
          if (m.planned) planned = m.planned;
        },
      },
    };
    const drops: unknown[] = [];
    const g = await exportOf(options, schedule, undefined, drops);
    if (!whole) await g(1500);
    await g(4500);
    expect(drops).toEqual([]);
    results.push(planned!().steps);
  }
  log('sol r5 whole plan mismatch', JSON.stringify(results));
  expect(results[0]).toEqual(results[1]);
});

// ------------------------------------------------------------------------
// Astra's round 6 probes (ONAIR.md, "The moot's probes", round 6), as
// regression tests: a refused second half, then an off-air change (the
// walk skipped it: finding 1). Live against export, and the frame at 2500
// in five modes, Astra's rollback.test.ts.

// Astra, round 6 (finding 1).
test('a refused in(), then an off-air round trip: every data change is performed', async () => {
  await liveEqualsExport(
    [
      [1, (g) => g.playAction({})],
      [701, (g) => g.updateAction({ data: { text: 'B' } })],
      [1101, (g) => g.updateAction({ data: { text: 'C' } })],
      [1201, (g) => g.updateAction({ data: { text: 'Hello' } })],
      [1301, (g) => g.playAction({})],
      [1901, (g) => g.updateAction({ data: { text: 'D' } })],
    ],
    2500,
    {
      statuses: [200, 400, 200, 200, 200, 200],
      hooks: (box, g) => ({
        render(d) {
          box.firstElementChild!.textContent = d.text;
          box.dataset.sample = String(Number(box.style.opacity || '0'));
        },
        take: () =>
          fromTo(
            box,
            { opacity: 0, x: 0 },
            {
              opacity: 1,
              x: Number(box.dataset.sample) * 100 + 20,
              duration: 100,
              ease: 'linear',
            }
          ),
        update: (_prev, next) => ({
          out: () =>
            fromTo(
              box,
              { opacity: 1 },
              { opacity: 1, duration: 100, ease: 'linear' }
            ),
          in: () => {
            if (next.text === 'B') throw new UnsupportedError('B in refused');
            return fromTo(
              box,
              { y: 0 },
              { y: 10, duration: 100, ease: 'linear' }
            );
          },
        }),
      }),
    }
  );
}, 60000);

// Astra, round 6: rollback.test.ts.
describe('a refused second half, then an off-air change: the frame at 2500 in five modes', () => {
  const rollbackHosts: HTMLElement[] = [];
  afterEach(() => rollbackHosts.splice(0).forEach((h) => h.remove()));
  const descriptor = defineGraphic({
    id: 'r6-rollback',
    name: 'r6 rollback',
    stepCount: 1,
    supportsNonRealTime: true,
    schema: gdd.object({ text: gdd.singleLine({ default: 'Hello' }) }),
  });
  const action = (timestamp: number, type: string, params: object = {}) =>
    ({ timestamp, action: { type, params } }) as ScheduledAction;
  const schedule = [
    action(1, 'playAction'),
    action(701, 'updateAction', { data: { text: 'B' } }),
    action(1101, 'updateAction', { data: { text: 'C' } }),
    action(1201, 'updateAction', { data: { text: 'Hello' } }),
    action(1301, 'playAction'),
    action(1901, 'updateAction', { data: { text: 'D' } }),
  ];
  for (const mode of ['normal', 'whole', 'check', 'off', 'forward'] as const) {
    test(`rollback ${mode}`, async () => {
      const C = getCounts();
      for (const k of Object.keys(C)) delete C[k];
      const host = document.createElement('div');
      document.body.append(host);
      rollbackHosts.push(host);
      let box!: HTMLDivElement;
      const drops: unknown[] = [];
      const g = createTempoGraphic(host, descriptor, {
        url: 'https://example.test/rollback.mjs',
        setup(g) {
          box = document.createElement('div');
          const label = document.createElement('span');
          box.append(label);
          g.stage.append(box);
          return {
            ...(mode === 'off' ? { checkpoints: false as const } : {}),
            render(d: { text: string }) {
              label.textContent = d.text;
              box.dataset.sample = String(Number(box.style.opacity || '0'));
            },
            take: () =>
              fromTo(
                box,
                { opacity: 0, x: 0 },
                {
                  opacity: 1,
                  x: Number(box.dataset.sample) * 100 + 20,
                  duration: 100,
                  ease: 'linear',
                }
              ),
            update: (_prev: unknown, next: { text: string }) => ({
              out: () =>
                fromTo(
                  box,
                  { opacity: 1 },
                  { opacity: 1, duration: 100, ease: 'linear' }
                ),
              in: () => {
                if (next.text === 'B')
                  throw new UnsupportedError('B in refused');
                return fromTo(
                  box,
                  { y: 0 },
                  { y: 10, duration: 100, ease: 'linear' }
                );
              },
            }),
          } as never;
        },
      });
      expect(
        await g.load({
          renderType: 'non-realtime',
          renderCharacteristics: {
            ...(mode === 'whole' ? { v_tempoPlanning: 'whole' } : {}),
            ...(mode === 'check' ? { v_tempoCheckpoints: 'check' } : {}),
            v_tempoProbe: (p: TempoProbe) => {
              if (p.dropped) drops.push(p.dropped);
            },
          },
        } as never)
      ).toEqual({ statusCode: 200 });
      await g.setActionsSchedule({ schedule });
      if (mode === 'forward') {
        for (const t of [0, 1000, 1150, 1250, 1400, 2000]) {
          await g.goToTime({ timestamp: t });
        }
      }
      expect(await g.goToTime({ timestamp: 2500 })).toEqual({
        statusCode: 200,
      });
      expect(drops).toEqual([]);
      // Live, main and checkpoints off draw 20px; round 6 drew 120px.
      expect(box.style.translate).toBe('20px 10px');
      expect(C.checkTaint ?? 0, 'checkTaint').toBe(0);
    });
  }
});

// ------------------------------------------------------------------------
// Fable's round 6 probes (ONAIR.md, "The moot's probes", round 6), as
// regression tests on Fable's harness: past a key's cut-off whose key is gone
// at the reset, the walk's program (D2, finding 6); a refused in() under a
// loop, then taken again (D3); an off-air change after an off-air custom
// action that fills forwards (D5, finding 8).

// D2. A key that depends on the data (checkpoints: false while K shows),
// gone again before the stop. The cut-off stays, so no candidate counts
// after it and a first seek before it plans to the end; the reset finds no
// key, so the walk keeps its marks and its program across every reset, and
// it empties only at or before the time sought.
// Fable, round 6, D2 (finding 6).
describe('the walk past a cut-off whose key is gone at the reset', () => {
  const hooks = ((box: HTMLDivElement, _g: unknown, own: any) => ({
    render(data: Data) {
      box.querySelector('span')!.textContent = data.text;
      if (!own) return;
      if (data.text === 'K') own.checkpoints = false;
      else delete own.checkpoints;
    },
  })) as unknown as O['hooks'];
  for (const N of '50,200,800'.split(',').map(Number)) {
    test(`${N} periods after the cut-off`, async () => {
      const s: ScheduledAction[] = [
        at(55, 'playAction'),
        at(1005, 'updateAction', { data: { text: 'A' } }),
        at(2005, 'updateAction', { data: { text: 'K' } }),
        at(3005, 'updateAction', { data: { text: 'B' } }),
        at(4005, 'stopAction'),
      ];
      let t = 5005;
      for (let i = 0; i < N; i++) {
        s.push(at(t, 'updateAction', { data: { text: `a${i}` } }));
        s.push(at(t + 50, 'playAction'));
        s.push(at(t + 1000, 'updateAction', { data: { text: `b${i}` } }));
        s.push(at(t + 2000, 'stopAction'));
        t += 3000;
      }
      for (const [name, chars, seekAt] of [
        ['stretches, first seek 1500', {}, 1500],
        ['whole, first seek 1500', { v_tempoPlanning: 'whole' }, 1500],
        ['stretches, first seek at the end', {}, t],
      ] as const) {
        resetCounts();
        const g = await counted({ hooks }, s, chars);
        const t0 = performance.now();
        const frame = await g.seek(seekAt);
        const ms = performance.now() - t0;
        const refG = await exportOf({ hooks }, s, 'load');
        const ref = await refG(seekAt);
        log(
          `r6 D2 N=${N} ${name}: peak ${g.peak()} entries, held ${g.held()}, ${ms.toFixed(0)} ms, frame ${frame === ref ? 'equal' : 'DIFFERS'} | ${JSON.stringify(counts())}`
        );
        expect(frame, name).toBe(ref);
        expect(counts().checkTaint ?? 0, 'checkTaint').toBe(0);
        // Round 6 held every period after the cut-off at a first seek before
        // it (4009 entries for 800 periods, where 'whole' holds 9); the walk
        // now empties before every candidate of the first kind past the
        // cut-off. The first seek at the end builds from the load and holds
        // every period, as main does.
        if (seekAt === 1500) expect(g.peak(), name).toBeLessThanOrEqual(20);
        for (const host of hosts.splice(0)) host.remove();
      }
    }, 600_000);
  }
});

// D3. An update whose in() refuses, under a whileOnAir loop, with a render
// that reads the loop's value. The walk performs the refused second half
// (the render, the loop placed again, in()), the plan leaves it out, and a
// build performs only the cut. Then the graphic is taken again with the
// data it shows: no render, and the take reads what the cut's render left.
// Fable, round 6, D3.
describe('a refused in() under a loop, then taken again', () => {
  const hooks: O['hooks'] = (box) => {
    const label = () => box.querySelector('span')!;
    return {
      render(data: Data) {
        label().textContent = data.text;
        label().dataset.w = box.style.translate || '-';
      },
      take: () =>
        fromTo(
          box,
          { opacity: 0 },
          {
            opacity: label().dataset.w === '-' ? 1 : 0.5,
            duration: 500,
            ease: 'linear',
          }
        ),
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              out: () =>
                fromTo(
                  label(),
                  { opacity: 1 },
                  { opacity: 0, duration: 200, ease: 'linear' }
                ),
              in: () => {
                if (next.text.includes('X')) throw new UnsupportedError('no X');
                return fromTo(
                  label(),
                  { opacity: 0 },
                  { opacity: 1, duration: 300, ease: 'linear' }
                );
              },
            }
          : undefined,
    };
  };
  const list: [number, string, object?][] = [
    [55, 'playAction'],
    [1005, 'updateAction', { data: { text: 'A' } }],
    [2305, 'updateAction', { data: { text: 'AX' } }],
    [3505, 'playAction'],
    [4505, 'updateAction', { data: { text: 'B' } }],
  ];
  const schedule = list.map(([t, type, params]) => at(t, type, params));
  test('first seeks against the load', async () => {
    for (const seeks of [
      [5200],
      [4200],
      [4200, 5200],
      [5200, 4200],
      [2600, 5200],
    ]) {
      resetCounts();
      const drops: unknown[] = [];
      const entered: NonNullable<TempoProbe['entered']>[] = [];
      const g = await exportOf(
        { hooks, loop: true },
        schedule,
        undefined,
        drops,
        entered
      );
      const got: string[] = [];
      for (const t of seeks) got.push(await g(t));
      const c = { ...counts() };
      const ref: string[] = [];
      for (const t of seeks)
        ref.push(
          await (
            await exportOf({ hooks, loop: true }, schedule, 'load')
          )(t)
        );
      log(
        `r6 D3 seeks ${seeks.join(',')}: ${got.map((f, i) => (f === ref[i] ? 'equal' : `DIFFERS got ${f} want ${ref[i]}`)).join(' ; ')} | ${JSON.stringify(c)} ${JSON.stringify(entered)} drops ${drops.length}`
      );
      expect(got).toEqual(ref);
      expect(drops).toEqual([]);
      expect(c.checkTaint ?? 0, 'checkTaint').toBe(0);
    }
  });
  test('the test mode, forward', async () => {
    const drops: unknown[] = [];
    const g = await exportOf({ hooks, loop: true }, schedule, 'check', drops);
    let said = 'names nothing';
    try {
      for (let t = 500; t <= 5500; t += 250) await g(t);
    } catch (e) {
      said = 'threw: ' + String((e as Error).message).slice(0, 400);
    }
    log(`r6 D3 test mode forward: ${said}, drops ${drops.length}`);
    expect(said).toBe('names nothing');
    expect(drops).toEqual([]);
  });
  test('live against export', async () => {
    const live = makeGraphic({ hooks, loop: true });
    hosts.push(live.host);
    await live.loaded;
    const frames: [number, string][] = [];
    const painted = (t: number) => frames.push([t, live.styles()]);
    const calls: Promise<unknown>[] = [];
    for (const [t, type, params] of list) {
      await live.clock.advance(t, painted);
      calls.push(
        Promise.resolve((live.graphic as any)[type](params ?? {})).catch(
          (e: unknown) => e
        )
      );
      await flush();
    }
    await live.clock.advance(5600, painted);
    const results = await Promise.all(calls);
    const lines: string[] = [
      `statuses ${results.map((r: any) => r?.statusCode).join(',')}`,
    ];
    for (const mode of ['load', undefined] as const) {
      for (const t of [2000, 2600, 3400, 4200, 5200]) {
        const want = frames.find(([x]) => x === t)?.[1];
        const g = await exportOf({ hooks, loop: true }, schedule, mode);
        const got = await g(t);
        lines.push(
          `${mode ?? 'on'} first seek ${t}: ${got === want ? 'equal to live' : `DIFFERS from live\n     live ${want}\n     got  ${got}`}`
        );
      }
    }
    log(`r6 D3 live:\n   ${lines.join('\n   ')}`);
    expect(lines.filter((l) => l.includes('DIFFERS'))).toEqual([]);
  });
});

// D5. Off air, a custom action places an animation that fills forwards, then
// the data changes: the walk's render of the change (and a build's) reads a
// sample that is not empty.
// Fable, round 6, D5 (finding 8).
describe('an off-air data change after an off-air custom action', () => {
  const hooks: O['hooks'] = (box) => ({
    render(data: Data) {
      const label = box.querySelector('span')!;
      label.textContent = data.text;
      label.dataset.w = box.style.scale || '-';
    },
  });
  const schedule = [
    at(55, 'playAction'),
    at(1005, 'updateAction', { data: { text: 'A' } }),
    at(2005, 'stopAction'),
    at(3005, 'customAction', { id: 'flash', payload: null }),
    at(3505, 'updateAction', { data: { text: 'B' } }),
    at(4005, 'playAction'),
    at(5005, 'updateAction', { data: { text: 'C' } }),
  ];
  test('the frame off air, and the plan', async () => {
    for (const seeks of [[3600], [5400], [5400, 3600], [3600, 5400]]) {
      resetCounts();
      let planned: (() => any) | undefined;
      const entered: NonNullable<TempoProbe['entered']>[] = [];
      const g = await exportOf(
        {
          hooks,
          characteristics: {
            v_tempoProbe: (made: any) => {
              if (made.planned) planned = made.planned;
            },
          },
        },
        schedule,
        undefined,
        [],
        entered
      );
      const got: string[] = [];
      for (const t of seeks) got.push(await g(t));
      const c = { ...counts() };
      const ref: string[] = [];
      for (const t of seeks)
        ref.push(await (await exportOf({ hooks }, schedule, 'load'))(t));
      const p = planned?.();
      expect(got).toEqual(ref);
      expect(c.checkTaint ?? 0, 'checkTaint').toBe(0);
      log(
        `r6 D5 seeks ${seeks.join(',')}: ${got.map((f, i) => (f === ref[i] ? `equal (${f})` : `DIFFERS got ${f} want ${ref[i]}`)).join(' ; ')} | candidates ${JSON.stringify(p?.candidates)} | ${JSON.stringify(c)} ${JSON.stringify(entered)}`
      );
    }
  });
});

// ------------------------------------------------------------------------
// Opus's round 6 probes (ONAIR.md, "The moot's probes", round 6), as
// regression tests on Fable's round 5 harness: a refused second half, then
// an off-air change, which the walk skipped (A: in() refuses; A2: a retake's
// take refuses; finding 1). Every frame against a build from the load, no
// checking render while marks are held.

// ------------------------------------------------------------ Opus r6 A
// A refused update's second half pops the data change the walk already
// counted (passData's changesDone), so the walk skips the next off-air
// change. With Fable's P2 graphic: off air to Y and back to D after the cut.
// Opus, round 6, A (finding 1).
describe('an off-air change after a refused second half', () => {
  const hooks: O['hooks'] = (box) => ({
    render(data: Data) {
      const label = box.querySelector('span')!;
      label.textContent = data.text;
      label.dataset.w = box.style.opacity === '1' ? 'on' : 'off';
      (globalThis as any).__renders?.push(data.text + ':' + label.dataset.w);
    },
    take: () =>
      fromTo(
        box,
        { opacity: 0, x: 0 },
        {
          opacity: 1,
          x: box.querySelector('span')!.dataset.w === 'on' ? 100 : 20,
          duration: 500,
          ease: 'linear',
        }
      ),
    update: () => ({
      out: () =>
        fromTo(
          box.querySelector('span')!,
          { opacity: 1 },
          { opacity: 0, duration: 200, ease: 'linear' }
        ),
      in: (_?: unknown) => {
        const label = box.querySelector('span')!;
        if (label.textContent === 'BAD') throw new UnsupportedError('no BAD');
        return fromTo(
          label,
          { opacity: 0 },
          { opacity: 1, duration: 300, ease: 'linear' }
        );
      },
    }),
  });
  const list: [number, string, object?][] = [
    [55, 'playAction'],
    [1005, 'updateAction', { data: { text: 'D' } }],
    [2005, 'updateAction', { data: { text: 'BAD' } }],
    [4005, 'updateAction', { data: { text: 'Y' } }],
    [4505, 'updateAction', { data: { text: 'D' } }],
    [5005, 'playAction'],
    [6005, 'updateAction', { data: { text: 'E' } }],
  ];
  const schedule = list.map(([t, type, params]) => at(t, type, params));
  test('first seeks against the load', async () => {
    const out: string[] = [];
    let bad = 0;
    for (const seeks of [[6505], [5600], [7000], [2000, 6505], [6505, 5600]]) {
      resetCounts();
      (globalThis as any).__renders = [];
      const drops: unknown[] = [];
      const entered: NonNullable<TempoProbe['entered']>[] = [];
      const g = await exportOf({ hooks }, schedule, undefined, drops, entered);
      const got: string[] = [];
      for (const t of seeks) got.push(await g(t));
      const renders = (globalThis as any).__renders.join(' ');
      const c = { ...counts() };
      (globalThis as any).__renders = undefined;
      const ref: string[] = [];
      for (const t of seeks)
        ref.push(await (await exportOf({ hooks }, schedule, 'load'))(t));
      const line = `r6 A seeks ${seeks.join(',')}: ${got.map((f, i) => (f === ref[i] ? 'equal' : `DIFFERS got ${f} want ${ref[i]}`)).join(' ; ')} | renders ${renders} | ${JSON.stringify(c)} ${JSON.stringify(entered)} drops ${drops.length}`;
      out.push(line);
      log(line);
      if (got.join() !== ref.join()) bad++;
      expect(c.checkTaint ?? 0, 'checkTaint').toBe(0);
      expect(drops).toEqual([]);
    }
    expect(bad).toBe(0);
  });
  test('the test mode', async () => {
    for (const seeks of [
      [
        500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000,
        6500, 7000,
      ],
      [6505],
      [7000, 2000, 6505],
    ]) {
      const drops: unknown[] = [];
      const g = await exportOf({ hooks }, schedule, 'check', drops);
      let said = 'names nothing';
      const frames: string[] = [];
      try {
        for (const t of seeks) frames.push(await g(t));
      } catch (e) {
        said = 'threw: ' + String((e as Error).message).slice(0, 400);
      }
      const ref: string[] = [];
      for (const t of seeks.slice(0, frames.length))
        ref.push(await (await exportOf({ hooks }, schedule, 'load'))(t));
      const diff = frames.filter((f, i) => f !== ref[i]).length;
      console.log(
        `r6 A test mode ${seeks.join(',')}: ${said}; frames differing ${diff}; drops ${drops.length}`
      );
      log(
        `r6 A test mode ${seeks.join(',')}: ${said}; frames differing ${diff}; drops ${drops.length}`
      );
      expect(said).toBe('names nothing');
      expect(diff).toBe(0);
      expect(drops).toEqual([]);
    }
  });
  test('live equals export', async () => {
    const actions: Action[] = list.map(
      ([t, type, params]) => [t, (g: any) => g[type](params ?? {})] as Action
    );
    let failed = 'passes';
    try {
      await liveEqualsExport(actions, 7000, {
        hooks,
        statuses: [200, 200, 400, 200, 200, 200, 200],
      });
    } catch (e) {
      failed = 'FAILS: ' + String((e as Error).message).slice(0, 600);
    }
    console.log(`r6 A live = export: ${failed}`);
    log(`r6 A live = export: ${failed}`);
    expect(failed).toBe('passes');
  });
});

// ------------------------------------------------------------------------
// Sol's round 6 probes (ONAIR.md, "The moot's probes", round 6), as
// regression tests: §7's examples of a render that refuses C over B and of
// a take that needs a flag Seed's render sets now draw what live draws (the
// walk performs every off-air change; finding 2). Sol's planning harness.
// Astra's round 5 planning probes (ONAIR.md, "The moot's probes", round
// 5), as regression tests.

// Published §7 still describes pre-r6 results for these contract breaks.
// Sol, round 6 (finding 2).
test("§7's example of a render that refuses C over B: no drop", async () => {
  const s = [
    update(110, { text: 'B' }),
    update(210, { text: 'Hello' }),
    update(310, { text: 'C' }),
  ];
  const x = await planningExport(s, {
    hooks: (box, label) => ({
      render(d: PlanData) {
        if (d.text === 'C' && label().textContent === 'B')
          throw new UnsupportedError('No C over B');
        label().textContent = d.text;
      },
    }),
  });
  const r = await x.seek(400);
  expect(r.status).toBe(200);
  expect(r.frame).toContain('C');
  expect(x.drops).toEqual([]);
});

// Sol, round 6 (finding 2).
test("§7's example of a take that needs a flag Seed's render sets: Seed is performed and export takes", async () => {
  const s = [
    update(110, { text: 'Seed' }),
    update(210, { text: 'B' }),
    play(410),
  ];
  for (const checkpoints of [true, false]) {
    const x = await planningExport(s, {
      hooks: (box, label) => {
        let seed = false;
        return {
          ...(!checkpoints ? { checkpoints: false } : {}),
          render(d: PlanData) {
            label().textContent = d.text;
            if (d.text === 'Hello') seed = false;
            if (d.text === 'Seed') seed = true;
          },
          take() {
            if (!seed) throw new UnsupportedError('No seed');
            return fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 50, ease: 'linear' }
            );
          },
        };
      },
    });
    const r = await x.seek(600);
    expect(r.status).toBe(200);
    expect(r.frame).toContain('opacity: 1');
    expect(x.drops).toEqual([]);
  }
});

// §7's third example (the design's round 7): a render that refuses the third
// value since the load data's render, counting in a closure. The walk renders
// B, Hello, C and D at their times, as live, and accepts D; a first seek
// starts over at D with the count the walk left, refuses, and builds from the
// load (one drop). Until round 6 the check refused D and export showed C.
// Sol, round 7.
test('the third value since the load render, counted in a closure: D, as live', async () => {
  const s = [
    update(110, { text: 'B' }),
    update(210, { text: 'Hello' }),
    update(310, { text: 'C' }),
    update(410, { text: 'D' }),
  ];
  const hooks: PlanOptions['hooks'] = (_box, label) => {
    let n = 0;
    return {
      render(d: PlanData) {
        if (d.text === 'Hello') n = 0;
        else n++;
        if (n >= 3) throw new UnsupportedError('third');
        label().textContent = d.text;
      },
    };
  };
  const first = await planningExport(s, { hooks });
  const r = await first.seek(500);
  expect(r.status).toBe(200);
  expect(r.frame).toMatch(/\}D$/);
  expect(first.drops).toHaveLength(1);
  const forward = await planningExport(s, { hooks });
  let frame = '';
  for (let t = 0; t <= 500; t += 20) {
    const x = await forward.seek(t);
    expect(x.status, `${t}`).toBe(200);
    frame = x.frame;
  }
  expect(frame).toMatch(/\}D$/);
});

// ------------------------------------------------------------------------
// Astra's round 7 probes (ONAIR.md, "The moot's probes", round 7), as
// regression tests on Astra's round 6 harness: data a refused update()
// left never prepared, merged into the next update while marks are held,
// whose checking render in rounds() no build after it uses (finding 3);
// repeated refused halves with corrections and retakes, live against
// export; the same unprepared merge, live against export.

test('unprepared merged value after marks, before the round restarts', async () => {
  resetCounts();
  const host = document.createElement('div');
  document.body.append(host);
  hosts.push(host);
  const descriptor = defineGraphic({
    id: 'unprepared-mark',
    name: 'unprepared-mark',
    stepCount: 1,
    supportsNonRealTime: true,
    schema: gdd.object({
      text: gdd.singleLine({ default: 'Hello' }),
      mode: gdd.singleLine({ default: 'a' }),
    }),
  });
  const drops: any[] = [];
  const checking = checkingRenders();
  const g = createTempoGraphic(host, descriptor, {
    url: 'https://example.test/probe.js',
    setup(g) {
      const box = document.createElement('div');
      g.stage.append(box);
      return {
        render(d) {
          checking.render();
          box.textContent = d.text + '/' + d.mode;
        },
        take: () =>
          fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 50, ease: 'linear' }
          ),
        update: (_prev, next) => ({
          out: () =>
            fromTo(
              box,
              { opacity: 1 },
              { opacity: 1, duration: 50, ease: 'linear' }
            ),
          in: () => {
            if (next.text === 'BAD') throw new UnsupportedError('BAD');
            return fromTo(
              box,
              { x: 0 },
              { x: 20, duration: 50, ease: 'linear' }
            );
          },
        }),
      };
    },
  });
  expect(
    await g.load({
      renderType: 'non-realtime',
      renderCharacteristics: {
        v_tempoCheckpoints: 'check',
        v_tempoProbe: (p: any) => {
          checking.probe(p);
          if (p.dropped) drops.push(p.dropped);
        },
      },
    } as any)
  ).toEqual({ statusCode: 200 });
  await g.setActionsSchedule({
    schedule: [
      at(1, 'playAction'),
      at(201, 'updateAction', { data: { text: 'A' } }),
      at(401, 'updateAction', { data: { text: 'BAD' } }),
      at(601, 'updateAction', { data: { mode: 'b' } }),
      at(801, 'playAction'),
      at(1001, 'updateAction', { data: { text: 'Z' } }),
    ] as any,
  });
  expect(await g.goToTime({ timestamp: 1300 })).toEqual({ statusCode: 200 });
  // A checking render ran while marks were held (Astra's evidence: two
  // marks, one usable), in rounds() for data never prepared; the round
  // from the load after it forgets them, and the test mode's guard at a
  // rewind stays silent (finding 3).
  expect(checking.counts.whileMarked).toBeGreaterThan(0);
  expect(drops).toEqual([]);
  expect(getCounts().checkTaint ?? 0).toBe(0);
});

for (const animated of [false, true])
  test(`repeated refused halves, corrections and retakes, out animated=${animated}`, async () => {
    const actions: any[] = [];
    const statuses: number[] = [];
    const push = (
      t: number,
      method: string,
      params: object = {},
      status = 200
    ) => {
      actions.push([t, (g: any) => g[method](params)]);
      statuses.push(status);
    };
    push(1, 'playAction');
    for (let i = 0; i < 3; i++) {
      const t = 201 + i * 1000;
      push(t, 'updateAction', { data: { text: 'OK' + i } });
      push(t + 200, 'updateAction', { data: { text: 'BAD' + i } }, 400);
      push(t + 400, 'updateAction', { data: { text: 'C' + i } });
      push(t + 450, 'updateAction', {
        data: { text: i ? 'OK' + (i - 1) : 'Hello' },
      });
      push(t + 500, 'playAction');
    }
    push(3201, 'updateAction', { data: { text: 'LAST' } });
    await liveEqualsExport(actions, 3500, {
      statuses,
      hooks: (box) => ({
        render(d) {
          box.firstElementChild!.textContent = d.text;
          box.dataset.sample = String(Number(box.style.opacity || '0'));
        },
        take: () =>
          fromTo(
            box,
            { opacity: 0, x: 0 },
            {
              opacity: 1,
              x: Number(box.dataset.sample) * 100 + 20,
              duration: 50,
              ease: 'linear',
            }
          ),
        update: (_prev, next) => ({
          out: animated
            ? () =>
                fromTo(
                  box,
                  { opacity: 1 },
                  { opacity: 1, duration: 50, ease: 'linear' }
                )
            : undefined,
          in: () => {
            if (next.text.startsWith('BAD')) throw new UnsupportedError('BAD');
            return fromTo(
              box,
              { y: 0 },
              { y: 10, duration: 50, ease: 'linear' }
            );
          },
        }),
      }),
    });
  }, 120000);

test('unprepared merged data after an in refusal stays equal to live', async () => {
  await liveEqualsExport(
    [
      [1, (g) => g.playAction({})],
      [201, (g) => g.updateAction({ data: { text: 'A' } })],
      [401, (g) => g.updateAction({ data: { text: 'BAD' } })],
      [601, (g) => g.updateAction({ data: { mode: 'b' } })],
      [801, (g) => g.playAction({})],
      [1001, (g) => g.updateAction({ data: { text: 'Z' } })],
    ],
    1300,
    {
      statuses: [200, 200, 400, 200, 200, 200],
      hooks: (box) => ({
        render(d) {
          box.firstElementChild!.textContent = d.text + '/' + d.mode;
        },
        take: () =>
          fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 50, ease: 'linear' }
          ),
        update: (_prev, next) => ({
          out: () =>
            fromTo(
              box,
              { opacity: 1 },
              { opacity: 1, duration: 50, ease: 'linear' }
            ),
          in: () => {
            if (next.text === 'BAD') throw new UnsupportedError('BAD');
            return fromTo(
              box,
              { x: 0 },
              { x: 20, duration: 50, ease: 'linear' }
            );
          },
        }),
      }),
    }
  );
}, 120000);

// ------------------------------------------------------------------------
// Fable's round 7 probes (ONAIR.md, "The moot's probes", round 7), as
// regression tests on Fable's harness: what keeps the walk's program across
// resets, a mark without places among it (P1, finding 2); a retake whose
// take or render refuses, with a render that reads what the animations show
// (P3, finding 1); a retake to data the plan already knows the render or
// prepare refuses (P3b); every cut with such a render (P5). Live's next
// play after a cut prepares and renders again, and so does export (the
// planner's `again: 'prepared'`).

// ------------------------------------------------------------------------
// Fable, round 7, P1: what keeps the walk's program across resets.
//
// (a) "stale": the only update in place is refused by in() (its mark has no
//     places and is never usable), then N periods taken again with the data
//     shown, no update.
// (b) "usable": one update in place that succeeds (a usable mark), a stop,
//     then the same N periods.
// (c) "none": no update at all (no mark), the same N periods: the control.
// A first seek before all of it; peak entries and wall time, in stretches
// and 'whole'. A mark without places goes right after its step (finding
// 2), so "stale" holds what "none" holds.
// Fable, round 7, P1 (finding 2).
describe("what keeps the walk's program across resets", () => {
  const hooks: O['hooks'] = (box) => {
    const label = () => box.querySelector('span')!;
    return {
      update: (prev: Data, next: Data) =>
        prev.mode === next.mode
          ? {
              out: () =>
                fromTo(
                  label(),
                  { opacity: 1 },
                  { opacity: 0, duration: 200, ease: 'linear' }
                ),
              in: () => {
                if (next.text.includes('X')) throw new UnsupportedError('no X');
                return fromTo(
                  label(),
                  { opacity: 0 },
                  { opacity: 1, duration: 300, ease: 'linear' }
                );
              },
            }
          : undefined,
    };
  };
  const Ns = '200'.split(',').map(Number);
  const kinds = 'stale,usable,none'.split(',');
  for (const N of Ns) {
    for (const kind of kinds) {
      test(`${kind}, ${N} periods`, async () => {
        const s: ScheduledAction[] = [at(55, 'playAction')];
        if (kind === 'stale')
          s.push(at(1005, 'updateAction', { data: { text: 'AX' } }));
        if (kind === 'usable') {
          s.push(at(1005, 'updateAction', { data: { text: 'A' } }));
          s.push(at(2005, 'stopAction'));
        }
        if (kind === 'none') s.push(at(2005, 'stopAction'));
        let t = 3005;
        for (let i = 0; i < N; i++) {
          s.push(at(t, 'playAction'));
          s.push(at(t + 1000, 'stopAction'));
          t += 2000;
        }
        for (const [name, chars, seekAt] of [
          ['stretches, first seek 1600', {}, 1600],
          ['whole, first seek 1600', { v_tempoPlanning: 'whole' }, 1600],
          ['stretches, first seek mid', {}, 3005 + N * 1000 + 500],
        ] as const) {
          resetCounts();
          const g = await counted({ hooks }, s, chars);
          const t0 = performance.now();
          const frame = await g.seek(seekAt);
          const ms = performance.now() - t0;
          const c = { ...counts() };
          const refG = await exportOf({ hooks }, s, 'load');
          const ref = await refG(seekAt);
          log(
            `r8 P1 ${kind} N=${N} ${name}: peak ${g.peak()} entries, held ${g.held()}, ${ms.toFixed(0)} ms, frame ${frame === ref ? 'equal' : 'DIFFERS'} | emptied ${c.walkEmptied ?? 0} steps ${c.step ?? 0} rewind ${c.rewind ?? 0}`
          );
          expect(frame, name).toBe(ref);
          // Finding 2: the refused step's mark goes, and keeps nothing.
          // (the walk does not keep its program across the resets after it).
          if (kind === 'stale' && seekAt === 1600)
            expect(g.peak(), name).toBeLessThan(10);
          for (const host of hosts.splice(0)) host.remove();
        }
      }, 600_000);
    }
  }
});

// ------------------------------------------------------------------------
// Opus's round 7 probes (ONAIR.md, "The moot's probes", round 7), as
// regression tests on Fable's round 5 harness: the walk's seq cursor over
// refused second halves and retakes, with off-air changes at the cut's time
// (V1 to V3, finding 5); a fuzz of refusals, retakes and off-air changes;
// data never prepared met by a round from the load while marks are held,
// whose checking render no build after it uses (finding 3). Every frame
// against a build from the load, no drop, no checking render after a
// stretch while marks are held.

// Opus, round 7, V1 to V3 (finding 5).
describe("the walk's seq cursor over refused second halves and retakes", () => {
  test('V1 two refused second halves, changes at the cut time', async () => {
    const list: Entry[] = [
      [55, 'playAction'],
      [1005, 'updateAction', { data: { text: 'D' } }],
      [2005, 'updateAction', { data: { text: 'BAD' } }],
      [2005, 'updateAction', { data: { text: 'Y' } }],
      [2010, 'updateAction', { data: { text: 'D' } }],
      [2601, 'playAction'],
      [3505, 'updateAction', { data: { text: 'BAD2' } }],
      [3505, 'updateAction', { data: { text: 'Z' } }],
      [3510, 'updateAction', { data: { text: 'D' } }],
      [3510, 'playAction'],
      [4505, 'updateAction', { data: { text: 'E' } }],
      [5005, 'updateAction', { data: { text: 'F' } }],
    ];
    const bad = await probeAll(
      'V1',
      p2,
      list,
      [[6000], [3000, 6000], [6000, 4800, 3200, 5300], [2300, 4700]],
      6000
    );
    expect(bad).toBe(0);
  });
  test('V2 retake take refuses, off-air change at the same time, then refused in()', async () => {
    const list: Entry[] = [
      [55, 'playAction'],
      [1005, 'updateAction', { data: { text: 'D' } }],
      [2005, 'updateAction', { data: { text: 'TBAD', mode: 'b' } }],
      [2005, 'updateAction', { data: { text: 'Y', mode: 'a' } }],
      [2006, 'updateAction', { data: { text: 'D', mode: 'a' } }],
      [2006, 'playAction'],
      [3005, 'updateAction', { data: { text: 'BAD' } }],
      [3006, 'updateAction', { data: { text: 'Q' } }],
      [3007, 'playAction'],
      [4005, 'updateAction', { data: { text: 'E' } }],
    ];
    const bad = await probeAll(
      'V2',
      p2,
      list,
      [[5000], [2500, 5000], [5000, 4200, 2100], [4400]],
      5000
    );
    expect(bad).toBe(0);
  });
  test('V3 refusals under a loop, back to back on air', async () => {
    const list: Entry[] = [
      [55, 'playAction'],
      [705, 'updateAction', { data: { text: 'BAD' } }],
      [706, 'playAction'],
      [1405, 'updateAction', { data: { text: 'BAD3' } }],
      [1406, 'updateAction', { data: { text: 'W' } }],
      [1407, 'playAction'],
      [2205, 'updateAction', { data: { text: 'K' } }],
      [2805, 'updateAction', { data: { text: 'BAD' } }],
      [2805, 'updateAction', { data: { text: 'K' } }],
      [2901, 'playAction'],
      [3605, 'updateAction', { data: { text: 'L' } }],
    ];
    const bad = await probeAll(
      'V3',
      p2,
      list,
      [[4400], [3000, 4400], [4400, 2500, 3900], [1300, 4000]],
      4400,
      { loop: true }
    );
    expect(bad).toBe(0);
  });
});

// Opus, round 7 (finding 3).
describe('data never prepared after marks', () => {
  test('a later stretch with new data', { timeout: 300_000 }, async () => {
    const list: Entry[] = [[55, 'playAction']];
    for (let i = 1; i <= 20; i++)
      list.push([55 + i * 1000, 'updateAction', { data: { text: 'T' + i } }]);
    // Checking renders while marks were held, counted from outside.
    let whileMarked = 0;
    for (const [mode, ch, tm] of MODES) {
      for (const seeks of [
        [2700, 15700, 9700, 20500],
        [5700, 18700],
        [20500, 3700],
      ]) {
        resetCounts();
        const drops: unknown[] = [];
        const entered: NonNullable<TempoProbe['entered']>[] = [];
        let said = 'ok';
        const got: string[] = [];
        const checking = checkingRenders();
        try {
          const g = await exportOf(
            {
              hooks: countingRenders(p2, checking),
              characteristics: { ...ch, v_tempoProbe: checking.probe },
            },
            entriesSchedule(list),
            tm,
            drops,
            entered
          );
          for (const t of seeks) got.push(await g(t));
        } catch (e) {
          said = 'THREW ' + String((e as Error).message).slice(0, 300);
        }
        whileMarked += checking.counts.whileMarked;
        const c = { ...counts() };
        const ref: string[] = [];
        for (const t of seeks.slice(0, got.length))
          ref.push(
            await (
              await exportOf({ hooks: p2 }, entriesSchedule(list), 'load')
            )(t)
          );
        log(
          `UNPREP [${mode}] ${seeks.join(',')}: ${said} ${got.every((f, i) => f === ref[i]) ? 'equal' : 'DIFFERS'} checking renders while marked ${checking.counts.whileMarked} taint ${c.checkTaint ?? 0} entered ${entered.map((e) => e.how.charAt(0) + e.at).join(' ')} drops ${drops.length}`
        );
        expect(said, `${mode} ${seeks}`).toBe('ok');
        expect(got, `${mode} ${seeks}`).toEqual(ref);
        expect(drops, `${mode} ${seeks}`).toEqual([]);
        expect(c.checkTaint ?? 0, `${mode} ${seeks}`).toBe(0);
      }
    }
    // Data a later stretch shows first is prepared (the walk ends there and
    // plans again from the load), then rendered by the walk itself, which
    // is its check: no checking render runs, while marks are held or not.
    // The merged case below makes one.
    expect(whileMarked).toBe(0);
  });
});

// Opus, round 7 (finding 3).
describe('data never prepared, merged after marks', () => {
  test(
    'update() refuses mode z, so the next text merges unprepared',
    { timeout: 300_000 },
    async () => {
      const hooks: O['hooks'] = (box, g) => {
        const base = p2(box, g) as any;
        return {
          ...base,
          update: (prev: Data, next: Data) => {
            if (next.mode === 'z') throw new UnsupportedError('no z');
            return base.update(prev, next);
          },
        };
      };
      const list: Entry[] = [[55, 'playAction']];
      for (let i = 1; i <= 10; i++)
        list.push([55 + i * 1000, 'updateAction', { data: { text: 'T' + i } }]);
      list.push([10555, 'updateAction', { data: { mode: 'z' } }]);
      for (let i = 1; i <= 8; i++)
        list.push([
          10055 + i * 1000,
          'updateAction',
          { data: { text: 'N' + i } },
        ]);
      let whileMarked = 0;
      for (const [mode, ch, tm] of MODES) {
        for (const seeks of [
          [15700],
          [5700, 15700, 9700, 18500],
          [3700, 18700, 12000],
          [18500, 3700],
        ]) {
          resetCounts();
          const drops: unknown[] = [];
          const entered: NonNullable<TempoProbe['entered']>[] = [];
          let said = 'ok';
          const got: string[] = [];
          const checking = checkingRenders();
          try {
            const g = await exportOf(
              {
                hooks: countingRenders(hooks, checking),
                characteristics: { ...ch, v_tempoProbe: checking.probe },
              },
              entriesSchedule(list),
              tm,
              drops,
              entered
            );
            for (const t of seeks) got.push(await g(t));
          } catch (e) {
            said = 'THREW ' + String((e as Error).message).slice(0, 300);
          }
          whileMarked += checking.counts.whileMarked;
          const c = { ...counts() };
          const ref: string[] = [];
          for (const t of seeks.slice(0, got.length))
            ref.push(
              await (
                await exportOf({ hooks }, entriesSchedule(list), 'load')
              )(t)
            );
          log(
            `UNPREP2 [${mode}] ${seeks.join(',')}: ${said} ${got.every((f, i) => f === ref[i]) ? 'equal' : 'DIFFERS'} checking renders while marked ${checking.counts.whileMarked} taint ${c.checkTaint ?? 0} entered ${entered.map((e) => e.how.charAt(0) + e.at).join(' ')} drops ${drops.length}`
          );
          expect(said, `${mode} ${seeks}`).toBe('ok');
          expect(got, `${mode} ${seeks}`).toEqual(ref);
          expect(drops, `${mode} ${seeks}`).toEqual([]);
          expect(c.checkTaint ?? 0, `${mode} ${seeks}`).toBe(0);
        }
      }
      // The checking render in rounds() while marks are held (Opus's and
      // Astra's S1) ran, and is followed by a round from the load, which
      // forgets them: in the test mode a rewind to one would throw.
      expect(whileMarked).toBeGreaterThan(0);
    }
  );
});

// ------------------------------------------------------------------------
// Sol's round 7 probes (ONAIR.md, "The moot's probes", round 7), as
// regression tests on Fable's round 5 harness: the walk's change cursor
// over repeated refused second halves (in(), a retake's take, render,
// prepare) with off-air changes and custom actions at the cut, every frame
// on three seek paths against a whole plan from the load, the plan's prefix
// against the whole plan's, and the test mode; live against export over the
// same refusals with a loop; the test mode names a closure counter that
// animates the stage itself (finding 7) as it names one on a child.

for (const kind of ['in', 'retake', 'render', 'prepare'] as const) {
  for (const zeroOut of [false, true]) {
    // Sol, round 7.
    test(`the walk's change cursor: repeated ${kind} refusals, zeroOut ${zeroOut}, arbitrary seeks and prefixes`, async () => {
      resetCounts();
      const schedule = repeatedSchedule(kind, zeroOut);
      const options: O = { loop: true, hooks: sensitiveHooks(kind, zeroOut) };
      const timeSet = new Set([0, 1, 50, 500, 5200]);
      for (const e of schedule)
        for (const d of [-1, 0, 1, 24, 26, 59, 61, 150])
          timeSet.add(Math.max(0, e.timestamp + d));
      const times = [...timeSet].sort((a, b) => a - b);
      const drops: unknown[] = [];
      let referencePlan: (() => PlannedSoFar) | undefined;
      const ref = await exportOf(
        {
          ...options,
          characteristics: {
            v_tempoPlanning: 'whole',
            v_tempoProbe: (m: TempoProbe) => {
              if (m.planned) referencePlan = m.planned;
            },
          },
        },
        schedule,
        'load',
        drops
      );
      const expected = new Map<number, string>();
      for (const t of times) expected.set(t, await ref(t));
      const paths = [
        times,
        [...times].reverse(),
        times
          .map((t, i) => ({ t, k: (i * 7919) % 31 }))
          .sort((a, b) => a.k - b.k)
          .map((x) => x.t),
      ];
      for (let p = 0; p < paths.length; p++) {
        let partialPlan: (() => PlannedSoFar) | undefined;
        const g = await exportOf(
          {
            ...options,
            characteristics: {
              v_tempoProbe: (m: TempoProbe) => {
                if (m.planned) partialPlan = m.planned;
              },
            },
          },
          schedule,
          undefined,
          drops
        );
        for (const t of paths[p]!) {
          expect(await g(t), `path ${p}, ${t}`).toBe(expected.get(t));
          const plan = partialPlan!();
          const prefix = (p: PlannedSoFar) =>
            p.steps
              .filter((s) => s.at < plan.covered)
              .map((s) => `${s.kind}@${s.at}:${s.event}`);
          expect(prefix(plan), `plan path ${p}, ${t}`).toEqual(
            prefix(referencePlan!())
          );
        }
      }
      const checked = await exportOf(options, schedule, 'check', drops);
      for (const t of paths[2]!)
        expect(await checked(t), `checked ${t}`).toBe(expected.get(t));
      for (const t of [501, 1101, 2151, 3401, 4901])
        expect(
          await (
            await exportOf(options, schedule, undefined, drops)
          )(t)
        ).toBe(await ref(t));
      expect(drops).toEqual([]);
      expect(counts().checkTaint ?? 0).toBe(0);
      log(
        `SOL R7 repeated ${kind}, zeroOut=${zeroOut}: ${JSON.stringify(counts())}`
      );
    }, 120000);
  }
}

// Sol, round 7.
test('live equals export: repeated second-half refusals with resumed planning and a loop', async () => {
  const list: [number, string, object?][] = [
    [1, 'playAction'],
    [251, 'updateAction', { data: { text: 'D' } }],
    [501, 'updateAction', { data: { text: 'BAD' } }],
    [701, 'updateAction', { data: { text: 'Y' } }],
    [801, 'updateAction', { data: { text: 'D' } }],
    [901, 'playAction'],
    [1151, 'updateAction', { data: { text: 'E' } }],
    [1401, 'updateAction', { data: { text: 'BAD2' } }],
    [1601, 'updateAction', { data: { text: 'Z' } }],
    [1701, 'updateAction', { data: { text: 'E' } }],
    [1801, 'playAction'],
    [2051, 'updateAction', { data: { text: 'F' } }],
  ];
  await liveEqualsExport(
    list.map(
      ([t, type, params]) => [t, (g: any) => g[type](params ?? {})] as Action
    ),
    2300,
    {
      loop: true,
      hooks: sensitiveHooks('in', false),
      statuses: [200, 200, 400, 200, 200, 200, 200, 400, 200, 200, 200, 200],
    }
  );
}, 120000);
