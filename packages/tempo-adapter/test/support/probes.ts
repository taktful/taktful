// The helpers the on-air checkpoint tests share, with the harness of
// ./harness.ts: live against export (liveEqualsExport, liveFrames, mismatches),
// a graphic for export (exportOf), seeks compared with builds from the load
// (compare), a graphic whose program's entries are counted (counted), and the
// types and small helpers they use.
import { fromTo, set, timeline, to, type Animation } from '@taktful/tempo';
import { expect } from 'vitest';
import {
  type GraphicController,
  UnsupportedError,
  type ScheduledAction,
} from '@taktful/core';
import { type TempoProbe } from '../../src/tempo.ts';
import { flush, hosts, makeGraphic } from './harness.ts';
import { getCounts, resetCounts } from './onair.ts';
import { seekAnswers } from './answers.ts';

export type Action = [
  at: number,
  /**
   * One action, or several in one tick: then it returns their results in
   * the order it made them (Promise.all), each one a status.
   */
  call: (g: GraphicController<any, any>) => unknown,
  /** Delivered inside the window of the frame before `at`, left open. */
  options?: { inWindow?: boolean },
];

/**
 * Live, then the same actions as a schedule: frames must be equal. Each
 * action must answer 200 unless `statuses` says otherwise, one status for
 * each action made (a refusal live is compared with export too). Non-real
 * time draws the times forward, backward and shuffled, each order on a
 * graphic of its own, and each time as the first seek of a fresh graphic.
 */
export async function liveEqualsExport(
  actions: Action[],
  end: number,
  options: Parameters<typeof makeGraphic>[0] & {
    statuses?: number[];
    /** If known, require the first refusal from this time on. */
    refusedAt?: number;
    /** What export answers past the first refusal, where it isn't live's. */
    refusal?: { statusCode: number; statusMessage: string };
  } = {}
) {
  const { statuses, refusal, refusedAt, ...graphicOptions } = options;
  const live = makeGraphic(graphicOptions);
  hosts.push(live.host);
  await live.loaded;
  const frames: [number, string][] = [];
  const painted = (t: number) => frames.push([t, live.styles()]);
  const schedule: ScheduledAction[] = [];
  const calls: Promise<unknown>[] = [];
  for (const [at, call, { inWindow = false } = {}] of actions) {
    await live.clock.advance(at, painted, {
      holdFrame: true,
      holdWindow: inWindow,
    });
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
    expect(schedule.length).toBeGreaterThan(before);
    // Microtasks only while the window is open, then it ends.
    if (inWindow) {
      for (let i = 0; i < 50; i++) await Promise.resolve();
      live.clock.endWindow();
    }
    await flush();
  }
  await live.clock.advance(end, painted);
  const results = (await Promise.all(calls)).flat();
  // As expected: a refusal in both where none was meant would compare
  // nothing.
  expect(
    results.map((result) => (result as { statusCode: number }).statusCode)
  ).toEqual(statuses ?? schedule.map(() => 200));
  const answers = seekAnswers(results, schedule, refusal, refusedAt);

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
      const answer = await nrt.graphic.goToTime({ timestamp: t });
      expect(answer, `goToTime(${t})`).toEqual(answers(t, answer));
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

export type O = NonNullable<Parameters<typeof makeGraphic>[0]>;
/** The counters, to a log the report reads (vitest keeps passing tests quiet). */
export const log = (...parts: unknown[]) =>
  console.log(parts.map(String).join(' '));
export type Data = { text: string; mode: string };
export const at = (timestamp: number, type: string, params: object = {}) =>
  ({ timestamp, action: { type, params } }) as ScheduledAction;
export const counts = getCounts;

// ------------------------------------------------------------------------
// Fable, round 6: directed probes.

/** A graphic for export whose program's entries are counted. */
export const counted = async (
  options: O,
  schedule: ScheduledAction[],
  characteristics: Record<string, unknown> = {}
) => {
  let held = 0;
  let peak = 0;
  let program: any;
  const nrt = makeGraphic({
    ...options,
    renderType: 'non-realtime',
    characteristics: {
      ...characteristics,
      v_tempoProbe: (made: any) => {
        if (!made.program || program) return;
        program = made.program;
        for (const name of ['place', 'finish', 'cancel', 'release', 'reset']) {
          const real = program[name].bind(program);
          program[name] = (...args: unknown[]) => {
            held++;
            peak = Math.max(peak, held);
            return real(...args);
          };
        }
        const truncate = program.truncate.bind(program);
        program.truncate = (r?: unknown) => {
          if (r === undefined) held = 0;
          return truncate(r);
        };
        if (program.rewind) {
          const rewind = program.rewind.bind(program);
          program.rewind = (mark: { entries: number }) => {
            held = mark.entries;
            return rewind(mark);
          };
        }
      },
    },
  });
  hosts.push(nrt.host);
  expect(await nrt.loaded).toEqual({ statusCode: 200 });
  await nrt.graphic.setActionsSchedule({ schedule });
  return {
    seek: async (t: number) => {
      expectDrawn(await nrt.graphic.goToTime({ timestamp: t }), t);
      return nrt.styles();
    },
    held: () => held,
    peak: () => peak,
    real: () => program?.mark?.().entries,
  };
};

// ------------------------------------------------------------------------
// Live against export, in four modes: checkpoints off ('load'), on, a whole
// plan, and the test mode. Each list of seeks on a fresh graphic; every
// frame equal to live's, every seek answered 200, no drop. `forward` also
// seeks forward by 100 ms in 'load' and 'on', 40 ms past the hundreds, so
// no frame falls on an instant where an event happens (the harness paints
// live's frame there before the timers at that instant run).

export type Step = [number, string, object?];

export async function liveFrames(hooks: O['hooks'], list: Step[], end: number) {
  const live = makeGraphic({ hooks });
  hosts.push(live.host);
  await live.loaded;
  const frames: [number, string][] = [];
  const painted = (t: number) => frames.push([t, live.styles()]);
  const calls: Promise<unknown>[] = [];
  for (const [t, type, params] of list) {
    await live.clock.advance(t, painted, { holdFrame: true });
    calls.push(
      Promise.resolve((live.graphic as any)[type](params ?? {})).catch(
        (e: unknown) => e
      )
    );
    await flush();
  }
  await live.clock.advance(end, painted);
  const results = await Promise.all(calls);
  return {
    statuses: results.map((r: any) => r?.statusCode),
    results,
    want: (t: number) => frames.find(([x]) => x === t)?.[1],
  };
}

export async function mismatches(
  hooks: O['hooks'],
  list: Step[],
  end: number,
  seekSets: number[][],
  forward?: number
) {
  const schedule = list.map(([t, type, params]) => at(t, type, params));
  const { want, results } = await liveFrames(hooks, list, end);
  const answers = seekAnswers(results, schedule);
  const bad: string[] = [];
  const run = async (
    mode: 'load' | 'on' | 'whole' | 'check',
    seeks: number[]
  ) => {
    const drops: unknown[] = [];
    const nrt = makeGraphic({
      hooks:
        mode === 'load'
          ? (((box: any, g: any, own: any) => ({
              ...(hooks as any)(box, g, own),
              checkpoints: false,
            })) as any)
          : hooks,
      renderType: 'non-realtime',
      characteristics: {
        ...(mode === 'whole' ? { v_tempoPlanning: 'whole' } : {}),
        ...(mode === 'check' ? { v_tempoCheckpoints: 'check' } : {}),
        v_tempoProbe: (made: TempoProbe) => {
          if (made.dropped) drops.push(made.dropped);
        },
      },
    });
    hosts.push(nrt.host);
    await nrt.loaded;
    await nrt.graphic.setActionsSchedule({ schedule });
    for (const t of seeks) {
      const r: any = await nrt.graphic.goToTime({ timestamp: t });
      const where = `${mode}, seeks ${seeks.length > 3 ? 'forward' : seeks.join(',')}: ${t}`;
      // Past a refused action, its refusal (item 82), with the frame drawn.
      if (JSON.stringify(r) !== JSON.stringify(answers(t, r))) {
        bad.push(`${where} answered ${r.statusCode}: ${r.statusMessage}`);
      } else if (nrt.styles() !== want(t)) {
        bad.push(`${where} ${nrt.styles()} where live ${want(t)}`);
      }
    }
    if (drops.length) bad.push(`${mode}: ${drops.length} drops`);
    nrt.host.remove();
  };
  for (const mode of ['load', 'on', 'whole', 'check'] as const) {
    for (const seeks of seekSets) await run(mode, seeks);
  }
  if (forward !== undefined) {
    const times: number[] = [];
    for (let t = 140; t <= forward; t += 100) times.push(t);
    for (const mode of ['load', 'on'] as const) await run(mode, times);
  }
  return bad;
}

// ------------------------------------------------------------------------
// Helpers more than one on-air test file uses.

/**
 * A seek that drew: 200, or past a refused action a 4xx with its message
 * (issue 1, item 82; refused-seek.test.ts compares the answer itself).
 */
function expectDrawn(answer: unknown, t: number): void {
  const r = answer as { statusCode?: number; statusMessage?: string };
  if (r?.statusCode === 200) return;
  expect(
    (r?.statusCode ?? 0) >= 400 &&
      (r?.statusCode ?? 0) < 500 &&
      r.statusMessage,
    `goToTime(${t}) ${JSON.stringify(answer)}`
  ).toBeTruthy();
}

/** A graphic for export: `mode` the test mode, or `'load'`, no candidate. */
export async function exportOf(
  options: O,
  schedule: ScheduledAction[],
  mode: 'check' | 'watch' | 'load' | undefined,
  drops: unknown[] = [],
  entered: NonNullable<TempoProbe['entered']>[] = []
) {
  const hooks = options.hooks;
  let planned: TempoProbe['planned'];
  const nrt = makeGraphic({
    ...options,
    // 'load': checkpoints off, so every seek back builds from the load.
    hooks:
      mode === 'load'
        ? (box, g) => ({ ...hooks?.(box, g), checkpoints: false })
        : hooks,
    renderType: 'non-realtime',
    characteristics: {
      ...options.characteristics,
      ...(mode === 'check' || mode === 'watch'
        ? { v_tempoCheckpoints: mode }
        : {}),
      v_tempoProbe: (made: TempoProbe) => {
        if (made.dropped) drops.push(made.dropped);
        if (made.entered) entered.push(made.entered);
        if (made.planned) planned = made.planned;
        (
          options.characteristics?.v_tempoProbe as
            ((m: TempoProbe) => void) | undefined
        )?.(made);
      },
    },
  });
  hosts.push(nrt.host);
  expect(await nrt.loaded).toEqual({ statusCode: 200 });
  await nrt.graphic.setActionsSchedule({ schedule });
  const seek = async (t: number) => {
    expectDrawn(await nrt.graphic.goToTime({ timestamp: t }), t);
    return nrt.styles();
  };
  /** The candidates that count in the plan so far, and how far it covers. */
  const plan = () => {
    const p = planned?.();
    return { candidates: p?.candidates ?? [], covered: p?.covered ?? 0 };
  };
  return Object.assign(seek, { nrt, plan });
}

/**
 * Seeks in order on one graphic (the test mode `'watch'`), each frame
 * against a fresh graphic built from the load; no drop. The counters.
 */
export async function compare(
  options: O,
  schedule: ScheduledAction[],
  seeks: number[],
  mode: 'watch' | 'check' = 'watch'
) {
  resetCounts();
  const drops: unknown[] = [];
  const entered: NonNullable<TempoProbe['entered']>[] = [];
  const g = await exportOf(options, schedule, mode, drops, entered);
  for (const t of seeks) {
    const got = await g(t);
    const ref = await (await exportOf(options, schedule, 'load'))(t);
    expect(got, `at ${t}, seeks ${seeks.join(', ')}`).toBe(ref);
  }
  expect(drops, 'drops').toEqual([]);
  return { counts: { ...counts() }, entered, ...g.plan() };
}

/**
 * Sol and Astra r2: each update's result keeps the rows shown before the
 * render; in() reads whether they are still in the page and animates only the
 * box. `fromData` decides the same from the data instead, as the read sentence
 * asks (docs/pages/tempo-graphics.html, "Checkpoints, and opting out").
 */
export const keptRefs =
  (
    o: {
      refuses?: boolean;
      throws?: boolean;
      fromData?: boolean;
      reads?: (next: Data) => boolean;
    } = {}
  ): O['hooks'] =>
  (box) => {
    const rows = new Map<string, HTMLElement>();
    const keys = (d: Data) => [...new Set(d.text)].sort();
    return {
      render(data: Data) {
        const ks = keys(data);
        for (const [key, el] of rows)
          if (!ks.includes(key)) {
            el.remove();
            rows.delete(key);
          }
        for (const key of ks)
          if (!rows.has(key)) {
            const el = document.createElement('i');
            el.textContent = key;
            rows.set(key, el);
          }
        box.replaceChildren(...ks.map((key) => rows.get(key)!));
      },
      take: () =>
        fromTo(
          box,
          { opacity: 0 },
          { opacity: 1, duration: 200, ease: 'linear' }
        ),
      update: (prev: Data, next: Data) => {
        const old = [...box.children] as HTMLElement[];
        return {
          out: () =>
            fromTo(
              box,
              { opacity: 1 },
              { opacity: 0.7, duration: 100, ease: 'linear', fill: 'none' }
            ),
          in: () => {
            const read = o.reads ? o.reads(next) : true;
            const kept = !read
              ? true
              : o.fromData
                ? keys(prev).every((k) => next.text.includes(k))
                : old.every((el) => el.isConnected);
            if (o.refuses && next.text === 'ABC' && !kept)
              throw new UnsupportedError('old row missing');
            if (o.throws && next.text === 'ABC' && !kept)
              throw new Error('old row missing');
            return fromTo(
              box,
              { opacity: kept ? 0.2 : 0.8 },
              { opacity: 1, duration: 400, ease: 'linear' }
            );
          },
        };
      },
    };
  };

export const refsSchedule = [
  at(10, 'updateAction', { data: { text: 'A' } }),
  at(50, 'playAction'),
  at(1001, 'updateAction', { data: { text: 'AB' } }),
  at(2001, 'updateAction', { data: { text: 'ABC' } }),
  at(3001, 'updateAction', { data: { text: 'A' } }),
  at(4001, 'updateAction', { data: { text: 'AB' } }),
];

export const r3Texts = [
  'ABC',
  'ABCC',
  'AABC',
  'ABBC',
  'ABCCC',
  'AABBC',
  'ABC',
  'ABCC',
  'AABC',
  'ABBC',
];

export const r3Schedule = [
  at(5, 'updateAction', { data: { text: r3Texts[0] } }),
  at(55, 'playAction'),
  ...r3Texts
    .slice(1)
    .map((text, i) => at(1005 + i * 1000, 'updateAction', { data: { text } })),
];

/** Seeks on a fresh graphic: the time, the counters and the entries. */
export async function runSeeks(
  hooks: O['hooks'],
  schedule: ScheduledAction[],
  seeks: number[],
  mode?: 'load' | 'check'
) {
  resetCounts();
  const entered: NonNullable<TempoProbe['entered']>[] = [];
  const drops: unknown[] = [];
  const g = await exportOf({ hooks }, schedule, mode, drops, entered);
  const frames: string[] = [];
  const t0 = performance.now();
  for (const t of seeks) frames.push(await g(t));
  const ms = Math.round(performance.now() - t0);
  expect(drops, 'drops').toEqual([]);
  return { ms, frames, counts: { ...counts() }, entered };
}

/** The frames of the same seeks from the load (checkpoints off). */
export async function fromLoad(
  hooks: O['hooks'],
  schedule: ScheduledAction[],
  seeks: number[]
) {
  const frames: string[] = [];
  for (const t of seeks)
    frames.push(await (await exportOf({ hooks }, schedule, 'load'))(t));
  return frames;
}

/** Keyed rows kept forever in a Map; the render reads what the animations show. */
export const cachedRows =
  (reads: boolean): O['hooks'] =>
  (box) => {
    const rows = new Map<string, HTMLElement>();
    const order = (data: Data) => [...new Set(data.text.split(''))].sort();
    return {
      render(data: Data) {
        const letters = order(data);
        for (const [k, el] of rows) if (!letters.includes(k)) el.remove();
        for (const k of letters) {
          let el = rows.get(k);
          if (!el) {
            el = document.createElement('i');
            el.dataset.k = k;
            rows.set(k, el);
          }
          el.textContent = k;
        }
        box.replaceChildren(...letters.map((k) => rows.get(k)!));
        if (reads)
          box.dataset.seen = letters
            .map((k) => rows.get(k)!.style.opacity || 'none')
            .join(',');
        box.dataset.n = String(data.text.length);
      },
      take: (_step: number, data: Data) =>
        timeline()
          .fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 100, ease: 'linear' }
          )
          .fromTo(
            order(data).map((k) => rows.get(k)!),
            { opacity: 0 },
            { opacity: 0.5, duration: 100, ease: 'linear' },
            0
          ),
      update: () => ({
        out: () =>
          fromTo(
            box,
            { y: 0 },
            { y: -10, duration: 100, ease: 'linear', fill: 'none' }
          ),
        in: () =>
          fromTo(
            box,
            { y: 10 },
            { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
          ),
      }),
    };
  };

export const keyedRowsR3 =
  (o: { bindRows?: boolean } = {}): O['hooks'] =>
  (box) => {
    const rows = new Map<string, HTMLElement>();
    const keys = (d: Data) => [...new Set(d.text)].sort();
    return {
      render(data: Data) {
        const ks = keys(data);
        for (const [key, el] of rows)
          if (!ks.includes(key)) {
            el.remove();
            rows.delete(key);
          }
        for (const key of ks)
          if (!rows.has(key)) {
            const el = document.createElement('i');
            el.dataset.k = key;
            rows.set(key, el);
          }
        for (const key of ks) rows.get(key)!.textContent = key;
        box.replaceChildren(...ks.map((key) => rows.get(key)!));
        box.dataset.n = String(data.text.length);
      },
      take: (_s: number, data: Data) =>
        o.bindRows === false
          ? fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 100, ease: 'linear' }
            )
          : fromTo(
              keys(data).map((k) => rows.get(k)!),
              { opacity: 0 },
              { opacity: 1, duration: 100, ease: 'linear' }
            ),
      update: () => ({
        out: () =>
          fromTo(
            box,
            { y: 0 },
            { y: -10, duration: 100, ease: 'linear', fill: 'none' }
          ),
        in: () =>
          fromTo(
            box,
            { y: 10 },
            { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
          ),
      }),
    };
  };

export const stop = (t: number) => at(t, 'stopAction');

export const play = (t: number) => at(t, 'playAction');

export const upd = (t: number, text: string) =>
  at(t, 'updateAction', { data: { text } });

/**
 * Opus r2: keyed rows; a row the data drops is detached into an LRU of
 * capacity 1. A wanted row comes from the page, then the LRU, else is
 * made. The take fades the rows in; in() animates only the box.
 */
export const lru1: O['hooks'] = (box) => {
  let live = new Map<string, HTMLElement>();
  const cache = new Map<string, HTMLElement>();
  const letters = (d: Data) => [...new Set(d.text.split(''))].sort();
  return {
    render(data: Data) {
      const ls = letters(data);
      const next = new Map<string, HTMLElement>();
      for (const k of ls) {
        let el = live.get(k) ?? cache.get(k);
        cache.delete(k);
        if (!el) {
          el = document.createElement('i');
          el.dataset.k = k;
        }
        el.textContent = k;
        next.set(k, el);
      }
      for (const [k, el] of live) {
        if (next.has(k)) continue;
        el.remove();
        cache.set(k, el);
        while (cache.size > 1) cache.delete(cache.keys().next().value!);
      }
      live = next;
      box.replaceChildren(...ls.map((k) => next.get(k)!));
    },
    take: (_s: number, data: Data) =>
      fromTo(
        letters(data).map((k) => live.get(k)!),
        { opacity: 0 },
        { opacity: 1, duration: 100, ease: 'linear' }
      ),
    update: () => ({
      out: () =>
        fromTo(
          box,
          { y: 0 },
          { y: -10, duration: 100, ease: 'linear', fill: 'none' }
        ),
      in: () =>
        fromTo(
          box,
          { y: 10 },
          { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
        ),
    }),
  };
};

/**
 * Fable r2, P1: a cache that keeps only the last detached row (capacity
 * 1). The take binds every row of 'ABC'.
 */
export const lastDetached =
  (cap: number): O['hooks'] =>
  (box) => {
    const rows = new Map<string, HTMLElement>();
    /** Keys of the detached rows kept, oldest first. */
    const cached: string[] = [];
    const letters = (d: Data) => [...new Set(d.text.split(''))].sort();
    return {
      render(data: Data) {
        const ls = letters(data);
        for (const k of ls) {
          let el = rows.get(k);
          if (!el) {
            el = document.createElement('i');
            el.dataset.k = k;
            rows.set(k, el);
          }
          el.textContent = k;
          const i = cached.indexOf(k);
          if (i >= 0) cached.splice(i, 1);
        }
        for (const [k, el] of [...rows].sort((a, b) =>
          a[0] < b[0] ? -1 : 1
        )) {
          if (!ls.includes(k) && !cached.includes(k)) {
            el.remove();
            cached.push(k);
          }
        }
        while (cached.length > cap) rows.delete(cached.shift()!);
        box.replaceChildren(...ls.map((k) => rows.get(k)!));
        box.dataset.n = String(data.text.length);
      },
      take: (_s: number, data: Data) =>
        fromTo(
          letters(data).map((k) => rows.get(k)!),
          { opacity: 0 },
          { opacity: 0.5, duration: 100, ease: 'linear' }
        ),
      update: () => ({
        out: () =>
          fromTo(
            box,
            { y: 0 },
            { y: -10, duration: 100, ease: 'linear', fill: 'none' }
          ),
        in: () =>
          fromTo(
            box,
            { y: 10 },
            { y: 0, duration: 100, ease: 'linear', fill: 'backwards' }
          ),
      }),
    };
  };

/** A graphic for export: `mode` the test mode, or `'load'`, no candidate. */
export async function exportOfWithOwn(
  options: O,
  schedule: ScheduledAction[],
  mode: 'check' | 'watch' | 'load' | undefined,
  drops: unknown[] = [],
  entered: NonNullable<TempoProbe['entered']>[] = []
) {
  const hooks = options.hooks;
  const nrt = makeGraphic({
    ...options,
    // 'load': checkpoints off, so every seek back builds from the load.
    hooks:
      mode === 'load'
        ? (((box: any, g: any, own: any) => ({
            ...(hooks as any)?.(box, g, own),
            checkpoints: false,
          })) as any)
        : hooks,
    renderType: 'non-realtime',
    characteristics: {
      ...options.characteristics,
      ...(mode === 'check' || mode === 'watch'
        ? { v_tempoCheckpoints: mode }
        : {}),
      v_tempoProbe: (made: TempoProbe) => {
        if (made.dropped) drops.push(made.dropped);
        if (made.entered) entered.push(made.entered);
        (
          options.characteristics?.v_tempoProbe as
            ((m: TempoProbe) => void) | undefined
        )?.(made);
      },
    },
  });
  hosts.push(nrt.host);
  expect(await nrt.loaded).toEqual({ statusCode: 200 });
  await nrt.graphic.setActionsSchedule({ schedule });
  const seek = async (t: number) => {
    expectDrawn(await nrt.graphic.goToTime({ timestamp: t }), t);
    return nrt.styles();
  };
  return Object.assign(seek, { nrt });
}

// ================================================================ Opus r7
export type Entry = [number, string, object?];

export const entriesSchedule = (list: Entry[]) =>
  list.map(([t, type, params]) => at(t, type, params));

export const MODES: [
  string,
  O['characteristics'] | undefined,
  'check' | undefined,
][] = [
  ['stretches', undefined, undefined],
  ['whole', { v_tempoPlanning: 'whole' }, undefined],
  ['check', undefined, 'check'],
];

/** Fable's P2 graphic: render reads the box; in() refuses BAD*; take refuses TBAD*. */
export const p2: NonNullable<O['hooks']> = (box) => ({
  render(data: Data) {
    const label = box.querySelector('span')!;
    label.textContent = data.text;
    label.dataset.w = box.style.opacity === '1' ? 'on' : 'off';
  },
  take: (_s: unknown, data: Data) => {
    if (data.text.startsWith('TBAD')) throw new UnsupportedError('no TBAD');
    return fromTo(
      box,
      { opacity: 0, x: 0 },
      {
        opacity: 1,
        x: box.querySelector('span')!.dataset.w === 'on' ? 100 : 20,
        duration: 500,
        ease: 'linear',
      }
    );
  },
  update: (prev: Data, next: Data) =>
    prev.mode === next.mode
      ? {
          out: () =>
            fromTo(
              box.querySelector('span')!,
              { opacity: 1 },
              { opacity: 0, duration: 200, ease: 'linear' }
            ),
          in: () => {
            const label = box.querySelector('span')!;
            if (label.textContent!.startsWith('BAD'))
              throw new UnsupportedError('no BAD');
            return fromTo(
              label,
              { opacity: 0 },
              { opacity: 1, duration: 300, ease: 'linear' }
            );
          },
        }
      : undefined,
});

// ------------------------------------------------------------------------
export type Mode = 'load' | 'on' | 'whole' | 'check';

export async function liveOf(options: O, list: Step[], end: number) {
  const live = makeGraphic(options);
  hosts.push(live.host);
  await live.loaded;
  const frames: [number, string][] = [];
  const painted = (t: number) => frames.push([t, live.styles()]);
  const calls: Promise<unknown>[] = [];
  for (const [t, type, params] of list) {
    await live.clock.advance(t, painted, { holdFrame: true });
    calls.push(
      Promise.resolve((live.graphic as any)[type](params ?? {})).catch(
        (e: unknown) => e
      )
    );
    await flush();
  }
  if (options.whileAnimating === 'wait') {
    // Waiting actions can run beyond the fuzz schedule's last frame.
    // Follow them until they answer, allowing a replay for each call.
    let done = false;
    void Promise.all(calls).then(() => {
      done = true;
    });
    await live.clock.advance(end, painted);
    for (let i = 0; !done && i < calls.length; i++)
      await live.clock.advance((end += 1000), painted);
    expect(done, JSON.stringify(list)).toBe(true);
  } else await live.clock.advance(end, painted);
  const results = await Promise.all(calls);
  return {
    statuses: results.map((r: any) => r?.statusCode),
    messages: results.map((r: any) => r?.statusMessage),
    results,
    want: (t: number) => frames.find(([x]) => x === t)?.[1],
    frames,
  };
}

// Fable, round 8, fuzz B: refused retakes (take T, render R), refused in()
// (X), update() refusing (U), off-air changes, plays and stops during a
// retake's takeout, with a render that writes what the animations show.
// Live against checkpoints off; stretches, 'whole' and the test mode against
// checkpoints off, in several seek orders; the plan against the whole plan.
export const say = (line: string) => console.log(line);

export const only = undefined as string | undefined;
