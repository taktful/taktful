import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CDPSession, Page, TestType } from '@playwright/test';
import { readManifest, type TimedAction } from './testing.ts';

/**
 * A soak harness: a built graphic on air for hours of simulated time, on a
 * clock the harness moves, with what it costs recorded as time goes on, and
 * the cost of exporting the same schedule. Opt-in (`pnpm soak`), never part
 * of `test:e2e`. See docs/pages/soak.html for how to run it and what it
 * measures.
 *
 * The clock is the manual clock of renderer.ts with two changes, so three
 * hours run in a minute or two:
 *
 * - frames every 20 ms (50 fps) for `dense` ms after each action and in
 *   each measuring window, and one frame a second otherwise. A frame adds
 *   nothing to tempo's program, so the frames left out change nothing kept;
 *   timers (an auto-out) still run at their own times;
 * - the page's own work runs between steps through a MessageChannel, not
 *   `setTimeout(0)`, which Chromium clamps to 4 ms.
 *
 * Heap is measured with CDP after a forced garbage collection; tempo's
 * entries through `renderCharacteristics.v_tempoProbe`, a test-only key of
 * the adapter (`probeOf` in packages/tempo-adapter/src/common.ts), since the
 * player is private to it; frame times with `performance.now()` around the
 * player's frame callback, in a page made cross-origin isolated so the timer
 * has 5 µs resolution, not 100 µs.
 */

export interface SoakScenario {
  /** Names the results file: `soak-results/<name>.json`. */
  name: string;
  /** The graphic's id. */
  graphic: string;
  data?: unknown;
  /** The actions, by simulated time in ms from the load. */
  actions: TimedAction[];
  /** The end, in simulated ms: `soakUntil()` of the scenario's length. */
  until: number;
  /** Simulated ms between checkpoints. Default 15 minutes. */
  every?: number;
  /** Ms of 20 ms frames after each action. Default 3000. */
  dense?: number;
  /** Ms between frames otherwise. Default 1000. */
  sparse?: number;
  /** The measuring window at each checkpoint, in ms of 20 ms frames. Default 1000. */
  window?: number;
  /** Real ms to wait after each action, for `prepare` work. Default 5. */
  settle?: number;
  /**
   * The output folder of `vite build`, relative to the working directory.
   * Default: `mount()`'s.
   */
  outDir?: string;
  /**
   * A graphic that stays on air and updates in place: its export must
   * enter by a rewind at least once, and never miss (on-air checkpoints,
   * docs/pages/tempo-graphics.html, "Checkpoints, and opting out").
   */
  onAir?: boolean;
}

export interface TempoStats {
  entries: number;
  placements: number;
  controls: number;
  resets: number;
  /** Stored captures over all placements kept. */
  captures: number;
  periods: number;
  /** In the current period: channels with placements, bound channels, targets. */
  channels: number;
  bound: number;
  targets: number;
  /** Targets of the period that are no longer in the page. */
  detached: number;
  dormant: number;
  /**
   * The longest list of placements on one channel: what a frame walks for
   * that channel when no placement on it replaces (a `fill: 'none'` let go).
   */
  longest: number;
}

export interface FrameStats {
  frames: number;
  median: number;
  p99: number;
  max: number;
}

export interface Checkpoint {
  /** Simulated ms. */
  at: number;
  /** Real ms since the start of the run. */
  real: number;
  heapUsed: number;
  heapTotal: number;
  /** CDP Memory.getDOMCounters after GC: nodes alive, attached or not. */
  domNodes: number;
  listeners: number;
  /** Elements in the graphic's shadow root. */
  liveNodes: number;
  tempo: TempoStats | null;
  /** The frames of the window at this checkpoint. */
  window: FrameStats;
  /** Every 20 ms frame since the checkpoint before (after actions). */
  busy: FrameStats;
  /**
   * The most placements kept right after an action since the checkpoint
   * before: what a graphic that goes off air (and resets) keeps on air.
   */
  peak: number;
  /** Action results so far, by status code. */
  statuses: Record<string, number>;
}

export interface ExportCost {
  /** setActionsSchedule() on a fresh graphic. */
  schedule: number;
  /**
   * goToTime(0) right after: planning to the first candidate after 0 (the
   * whole schedule for a graphic with none after it), then building to 0.
   */
  firstFrame: number;
  /** Then goToTime(end) on that graphic: planning on to the end, and the build. */
  buildToEnd: number;
  /** goToTime(end) as the first seek of a fresh graphic: planning and build. */
  endFresh: number;
  /** Then the next frame, 20 ms on. */
  next: number;
  /** Then a frame 10 minutes back: a seek back across renders. */
  back: number;
  /** Then the frame after that one, forward again. */
  afterBack: number;
  /** The time sought as `end`. */
  end: number;
  /** The manual program after the fresh graphic's build. */
  tempo: TempoStats | null;
  heapUsed: number;
  domNodes: number;
  statuses: number[];
  /** Candidates (export checkpoints) after the load in the schedule's plan. */
  candidates: number | null;
  /**
   * `goToTime(at)` as the first seek after the schedule is set, each on a
   * fresh graphic, at 5 min, 1 h, 6 h, 12 h and the middle of the run when
   * they are before `end` (planning in stretches plans only to the first
   * candidate after it; core's plan.ts). The end's is `endFresh`.
   */
  firstSeeks: {
    at: number;
    ms: number;
    candidates: number | null;
    /** The same first seek with `v_tempoPlanning: 'whole'`, as before. */
    whole: number;
    /** Its frame equals the whole plan's. */
    same: boolean;
  }[];
  /**
   * For runs of 4 hours or more: a render farm's export in 1-hour chunks,
   * each on a fresh graphic: its first seek at the chunk's start, then
   * seeks every `step` ms through the hour (planning on as it goes).
   */
  chunks: {
    chunk: number;
    step: number;
    firstSeeks: number[];
    forward: number[];
  } | null;
  /**
   * Drops on every export graphic: none for a graphic that keeps the
   * render contract (docs/pages/tempo-graphics.html). The soak test
   * fails on any.
   */
  drops: { at: number; error: string }[];
  /**
   * How the export graphics' builds entered, summed: from the load, by a
   * start-over, by a rewind to an on-air checkpoint, and rewinds that
   * missed.
   */
  entered: Entered;
}

/** Builds entered, by how (`TempoProbe.entered`). */
export interface Entered {
  load: number;
  startOver: number;
  rewind: number;
  missed: number;
}

export interface SoakResult {
  scenario: string;
  graphic: string;
  until: number;
  /** Whether `SOAK_MINUTES` set the length. */
  overridden: boolean;
  actions: number;
  crossOriginIsolated: boolean;
  checkpoints: Checkpoint[];
  exportCost: ExportCost;
  errors: string[];
}

interface SoakWindow {
  __soak: {
    mount(options: {
      main: string;
      data?: unknown;
      renderType: 'realtime' | 'non-realtime';
      clock: boolean;
      actions?: TimedAction[];
      dense?: number;
      sparse?: number;
      settle?: number;
      /** `v_tempoPlanning`: `'whole'` plans the whole schedule at the first seek. */
      planning?: 'whole';
    }): Promise<unknown>;
    /** The graphic's shadow root as HTML: a frame to compare. */
    frame(): string;
    runTo(t: number): Promise<void>;
    measure(
      ms: number
    ): Promise<{ window: FrameStats; busy: FrameStats; peak: number }>;
    stats(): { tempo: TempoStats | null; liveNodes: number };
    statuses(): Record<string, number>;
    /**
     * What the adapter handed `v_tempoProbe`: for diagnosis inside a
     * `page.evaluate()` (it does not serialize).
     */
    probe(): unknown;
    /**
     * The drops the export graphic mounted last handed its probe, its
     * candidates, and how its builds entered.
     */
    checkpoints(): {
      candidates: number | null;
      drops: { at: number; error: string }[];
      entered: Entered;
    };
    timed(
      method: string,
      params: unknown
    ): Promise<{ ms: number; status: number }>;
    /** `goToTime()` every `step` ms from `from` to before `to`; the statuses other than 200. */
    forward(
      from: number,
      to: number,
      step: number
    ): Promise<{ ms: number; failed: number[] }>;
  };
}

/**
 * Installs `window.__soak` in the page. Runs in the page, as its source:
 * everything it uses is inside it.
 */
function install(): void {
  const stats = (list: number[]): FrameStats => {
    const sorted = [...list].sort((a, b) => a - b);
    const at = (q: number) =>
      sorted.length
        ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!
        : 0;
    return {
      frames: sorted.length,
      median: at(0.5),
      p99: at(0.99),
      max: sorted.length ? sorted[sorted.length - 1]! : 0,
    };
  };

  // The page's own tasks, without setTimeout's 4 ms clamp.
  const channel = new MessageChannel();
  const queued: (() => void)[] = [];
  channel.port1.onmessage = () => queued.shift()?.();
  const settle = () =>
    new Promise<void>((resolve) => {
      queued.push(resolve);
      channel.port2.postMessage(0);
    });
  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  /** renderer.ts's manualClock, with a frame interval per advance and timed frames. */
  const fastClock = () => {
    let now = 0;
    const frames = new Set<(now: number) => void>();
    let timers: { at: number; cb: () => void }[] = [];
    let afterFrame: (() => void)[] = [];
    let timing: number[] | null = null;
    return {
      clock: {
        // Faster than real time: a media target seeks each frame.
        realTime: false,
        now: () => now,
        frame(cb: (now: number) => void) {
          frames.add(cb);
          return () => frames.delete(cb);
        },
        timeout(at: number, cb: () => void) {
          const timer = { at, cb };
          timers.push(timer);
          return () => {
            timers = timers.filter((t) => t !== timer);
          };
        },
        afterFrame(cb: () => void) {
          afterFrame.push(cb);
        },
      },
      get now() {
        return now;
      },
      async advance(to: number, every: number, record: number[] | null) {
        timing = record;
        await settle();
        for (;;) {
          const frame = Math.floor(now / every) * every + every;
          const timer = Math.max(now, Math.min(...timers.map((t) => t.at)));
          const next = Math.min(frame, timer);
          if (next > to) break;
          now = next;
          const due = timers
            .filter((t) => t.at <= now)
            .sort((a, b) => a.at - b.at);
          timers = timers.filter((t) => t.at > now);
          for (const t of due) {
            t.cb();
            await settle();
          }
          if (now === frame) {
            const start = performance.now();
            for (const cb of [...frames]) cb(now);
            const ms = performance.now() - start;
            timing?.push(ms);
            const ends = afterFrame;
            afterFrame = [];
            for (const cb of ends) cb();
          }
          await settle();
        }
        now = Math.max(now, to);
        await settle();
        timing = null;
      },
    };
  };

  type Graphic = HTMLElement &
    Record<string, (params: unknown) => Promise<unknown>>;
  type Core = {
    entries: { kind: string; captures?: Map<unknown, unknown> }[];
    periods: {
      byChan: Map<unknown, unknown[]>;
      firstAt: Map<unknown, unknown>;
      byTarget: Map<object, unknown>;
      dormant: Set<object>;
    }[];
  };
  let graphic: Graphic | undefined;
  let probe: {
    player?: { core: Core };
    program?: { core: Core };
    candidates?: number;
  } = {};
  let drops: { at: number; error: string }[] = [];
  let entered: Entered = { load: 0, startOver: 0, rewind: 0, missed: 0 };
  let clock: ReturnType<typeof fastClock> | undefined;
  let actions: TimedAction[] = [];
  let next = 0;
  let denseUntil = -Infinity;
  let dense = 3000;
  let sparse = 1000;
  let settleMs = 5;
  let busy: number[] = [];
  let peak = 0;
  const placements = () =>
    probe.player?.core.entries.filter((e) => e.kind === 'place').length ?? 0;
  const statuses: Record<string, number> = {};
  const count = (key: string) => (statuses[key] = (statuses[key] ?? 0) + 1);

  const moveTo = async (t: number, record: number[] | null) => {
    if (!clock) throw new Error('Mounted without a clock');
    if (clock.now < denseUntil && clock.now < t) {
      await clock.advance(Math.min(t, denseUntil), 20, record ?? busy);
    }
    if (clock.now < t) await clock.advance(t, sparse, record);
  };

  const runTo = async (t: number, record: number[] | null = null) => {
    while (next < actions.length && actions[next]![0] <= t) {
      const [at, method, params = {}] = actions[next++]!;
      await moveTo(at, record);
      graphic![method]!.call(graphic, params).then(
        (result) =>
          count(
            String((result as { statusCode?: number } | undefined)?.statusCode)
          ),
        () => count('threw')
      );
      await settle();
      await sleep(settleMs);
      peak = Math.max(peak, placements());
      denseUntil = Math.max(denseUntil, at + dense);
    }
    await moveTo(t, record);
  };

  (window as unknown as SoakWindow).__soak = {
    async mount(options) {
      // Not import(): emitting the published package, tsc wraps an import()
      // of a computed specifier in a helper of this module's, which the
      // page, where this function runs, does not have.
      const load = new Function('url', 'return import(url)') as (
        url: string
      ) => Promise<unknown>;
      const rendererUrl = '/__taktful/renderer.mjs';
      const { mountGraphic } = (await load(
        rendererUrl
      )) as typeof import('./renderer.ts');
      const componentId = Math.random().toString(36).slice(2);
      const module = (await load(
        `/${options.main}?componentId=${componentId}`
      )) as {
        default: CustomElementConstructor;
      };
      probe = {};
      drops = [];
      entered = { load: 0, startOver: 0, rewind: 0, missed: 0 };
      const made = probe;
      const dropped = drops;
      const builds = entered;
      const Base = module.default as unknown as new () => HTMLElement & {
        load(params: { renderCharacteristics?: object }): Promise<unknown>;
      };
      // load() with the probe among the renderer's characteristics.
      class Probed extends Base {
        override load(params: { renderCharacteristics?: object }) {
          return super.load({
            ...params,
            renderCharacteristics: {
              ...params.renderCharacteristics,
              ...(options.planning && { v_tempoPlanning: options.planning }),
              v_tempoProbe: (m: {
                dropped?: { at: number; error: unknown };
                planned?: unknown;
                entered?: { how: 'load' | 'start-over' | 'rewind' | 'missed' };
                testMode?: unknown;
                checkTaint?: number;
              }) => {
                // The plan's view is for the adapter's tests.
                if (m.planned || m.testMode) return;
                if (m.entered) {
                  const how = m.entered.how;
                  builds[how === 'start-over' ? 'startOver' : how]++;
                  return;
                }
                if (m.checkTaint !== undefined) {
                  dropped.push({
                    at: NaN,
                    error: `a checking render ran while marks were held (${m.checkTaint})`,
                  });
                  return;
                }
                if (!m.dropped) return void Object.assign(made, m);
                const { at, error } = m.dropped;
                dropped.push({
                  at,
                  error: error instanceof Error ? error.message : String(error),
                });
              },
            },
          });
        }
      }
      clock = options.clock ? fastClock() : undefined;
      actions = options.actions ?? [];
      next = 0;
      denseUntil = -Infinity;
      dense = options.dense ?? dense;
      sparse = options.sparse ?? sparse;
      settleMs = options.settle ?? settleMs;
      const mounted = await mountGraphic(
        Probed as unknown as CustomElementConstructor,
        {
          container: document.getElementById('renderer')!,
          data: options.data,
          renderType: options.renderType,
          clock: clock?.clock,
        }
      );
      graphic = mounted.element as unknown as Graphic;
      return mounted.loadResult;
    },
    runTo: (t) => runTo(t),
    frame: () => graphic?.shadowRoot?.innerHTML ?? '',
    async measure(ms) {
      const record: number[] = [];
      denseUntil = Math.max(denseUntil, clock!.now + ms);
      await runTo(clock!.now + ms, record);
      const result = {
        window: stats(record),
        busy: stats(busy),
        peak: Math.max(peak, placements()),
      };
      busy = [];
      peak = 0;
      return result;
    },
    stats() {
      const core = (probe.player ?? probe.program)?.core;
      let tempo: TempoStats | null = null;
      if (core) {
        let placements = 0;
        let controls = 0;
        let resets = 0;
        let captures = 0;
        for (const e of core.entries) {
          if (e.kind === 'place') {
            placements++;
            captures += e.captures?.size ?? 0;
          } else if (e.kind === 'reset') resets++;
          else controls++;
        }
        const period = core.periods[core.periods.length - 1]!;
        tempo = {
          entries: core.entries.length,
          placements,
          controls,
          resets,
          captures,
          periods: core.periods.length,
          channels: period.byChan.size,
          bound: period.firstAt.size,
          targets: period.byTarget.size,
          detached: [...period.byTarget.keys()].filter(
            (t) => t instanceof Node && !t.isConnected
          ).length,
          dormant: period.dormant.size,
          longest: Math.max(
            0,
            ...[...period.byChan.values()].map((l) => l.length)
          ),
        };
      }
      return {
        tempo,
        liveNodes: graphic?.shadowRoot?.querySelectorAll('*').length ?? 0,
      };
    },
    statuses: () => ({ ...statuses }),
    probe: () => probe,
    checkpoints: () => ({
      candidates: probe.candidates ?? null,
      drops: [...drops],
      entered: { ...entered },
    }),
    async timed(method, params) {
      const start = performance.now();
      const result = (await graphic![method]!.call(graphic, params)) as
        { statusCode?: number } | undefined;
      return { ms: performance.now() - start, status: result?.statusCode ?? 0 };
    },
    async forward(from, to, step) {
      const start = performance.now();
      const statuses: number[] = [];
      for (let t = from; t < to; t += step) {
        const result = (await graphic!.goToTime!.call(graphic, {
          timestamp: t,
        })) as { statusCode?: number } | undefined;
        if (result?.statusCode !== 200) statuses.push(result?.statusCode ?? 0);
      }
      return { ms: performance.now() - start, failed: statuses };
    },
  };
}

/** The page cross-origin isolated, for performance.now() at 5 µs. */
async function isolate(page: Page): Promise<void> {
  await page.route('**/*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
      },
    });
  });
}

/** Heap used after a forced garbage collection, and the DOM counters. */
async function memory(cdp: CDPSession) {
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  const dom = await cdp.send('Memory.getDOMCounters');
  return {
    heapUsed: heap.usedSize,
    heapTotal: heap.totalSize,
    domNodes: dom.nodes,
    listeners: dom.jsEventListeners,
  };
}

type Soak = SoakWindow['__soak'];
const call = <K extends keyof Soak>(
  page: Page,
  key: K,
  ...args: Parameters<Soak[K]>
) =>
  page.evaluate(
    ([k, a]) => {
      const soak = (window as unknown as SoakWindow).__soak;
      return (soak[k] as (...x: unknown[]) => unknown)(...a);
    },
    [key, args] as const
  ) as Promise<Awaited<ReturnType<Soak[K]>>>;

async function fresh(page: Page) {
  await page.goto('/');
  await page.evaluate(install);
}

/**
 * A scenario's length in simulated ms: `ms`, or `SOAK_MINUTES` from the
 * environment when set, to shorten a run or to soak longer. Scenarios make
 * their actions up to it.
 */
export function soakUntil(ms: number): number {
  const minutes = Number(process.env.SOAK_MINUTES);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : ms;
}

/** The graphic on air through the scenario, with a checkpoint every `every` ms. */
export async function soakLive(
  page: Page,
  scenario: SoakScenario,
  onCheckpoint?: (checkpoint: Checkpoint) => void
): Promise<Checkpoint[]> {
  const { main } = readManifest(scenario.graphic, scenario.outDir);
  const { until } = scenario;
  const every = scenario.every ?? 15 * 60_000;
  const windowMs = scenario.window ?? 1000;
  const cdp = await page.context().newCDPSession(page);
  await fresh(page);
  await call(page, 'mount', {
    main,
    data: scenario.data,
    renderType: 'realtime',
    clock: true,
    actions: scenario.actions.filter(([at]) => at <= until + windowMs),
    dense: scenario.dense,
    sparse: scenario.sparse,
    settle: scenario.settle,
  });
  const start = Date.now();
  const checkpoints: Checkpoint[] = [];
  for (let at = 0; at <= until; at += every) {
    await call(page, 'runTo', at);
    const frames = await call(page, 'measure', windowMs);
    const mem = await memory(cdp);
    const { tempo, liveNodes } = await call(page, 'stats');
    const checkpoint: Checkpoint = {
      at,
      real: Date.now() - start,
      ...mem,
      liveNodes,
      tempo,
      window: frames.window,
      busy: frames.busy,
      peak: frames.peak,
      statuses: await call(page, 'statuses'),
    };
    checkpoints.push(checkpoint);
    onCheckpoint?.(checkpoint);
  }
  await cdp.detach();
  return checkpoints;
}

/** The scenario's actions as a schedule, exported: see ExportCost. */
export async function soakExport(
  page: Page,
  scenario: SoakScenario
): Promise<ExportCost> {
  const { main } = readManifest(scenario.graphic, scenario.outDir);
  const { until } = scenario;
  const schedule = scenario.actions
    .filter(([at]) => at <= until)
    .map(([timestamp, type, params = {}]) => ({
      timestamp,
      action: { type, params },
    }));
  // Near the end, on the frame grid.
  const end = Math.floor((until - 1000) / 20) * 20;
  const statuses: number[] = [];
  const timed = async (method: string, params: unknown) => {
    const { ms, status } = await call(page, 'timed', method, params);
    statuses.push(status);
    return ms;
  };
  const mountNrt = async (planning?: 'whole') => {
    await fresh(page);
    await call(page, 'mount', {
      main,
      data: scenario.data,
      renderType: 'non-realtime',
      clock: false,
      planning,
    });
  };

  await mountNrt();
  const scheduleMs = await timed('setActionsSchedule', { schedule });
  statuses.pop(); // resolves to undefined, not a status
  const firstFrame = await timed('goToTime', { timestamp: 0 });
  const buildToEnd = await timed('goToTime', { timestamp: end });
  const forward = await call(page, 'checkpoints');

  await mountNrt();
  await timed('setActionsSchedule', { schedule });
  statuses.pop();
  const endFresh = await timed('goToTime', { timestamp: end });
  const nextMs = await timed('goToTime', { timestamp: end + 20 });
  // The program built to the end, before the seek back rebuilds it.
  const cdp = await page.context().newCDPSession(page);
  const { heapUsed, domNodes } = await memory(cdp);
  await cdp.detach();
  const { tempo } = await call(page, 'stats');
  const back = Math.max(0, end - 10 * 60_000);
  const backMs = await timed('goToTime', { timestamp: back });
  const afterBack = await timed('goToTime', { timestamp: back + 20 });
  const first = await call(page, 'checkpoints');
  const drops = [...forward.drops, ...first.drops];
  const entered: Entered = { load: 0, startOver: 0, rewind: 0, missed: 0 };
  const tally = (e: Entered) => {
    for (const k of Object.keys(entered) as (keyof Entered)[])
      entered[k] += e[k];
  };
  tally(forward.entered);
  tally(first.entered);

  // First seeks at times through the run, each on a fresh graphic.
  const firstSeeks: ExportCost['firstSeeks'] = [];
  const hour = 60 * 60_000;
  const times = [
    ...new Set([
      5 * 60_000,
      hour,
      6 * hour,
      12 * hour,
      Math.floor(until / 2 / 20) * 20,
    ]),
  ]
    .filter((t) => t < end)
    .sort((a, b) => a - b);
  for (const at of times) {
    await mountNrt();
    await timed('setActionsSchedule', { schedule });
    statuses.pop();
    const seekMs = await timed('goToTime', { timestamp: at });
    const made = await call(page, 'checkpoints');
    drops.push(...made.drops);
    tally(made.entered);
    const frame = await call(page, 'frame');
    // The reference: the whole schedule planned at the first seek.
    await mountNrt('whole');
    await timed('setActionsSchedule', { schedule });
    statuses.pop();
    const wholeMs = await timed('goToTime', { timestamp: at });
    drops.push(...(await call(page, 'checkpoints')).drops);
    firstSeeks.push({
      at,
      ms: seekMs,
      candidates: made.candidates,
      whole: wholeMs,
      same: frame === (await call(page, 'frame')),
    });
  }

  // A render farm's 1-hour chunks, for runs of 4 hours or more.
  let chunks: ExportCost['chunks'] = null;
  if (until >= 4 * hour) {
    const step = 5000;
    chunks = { chunk: hour, step, firstSeeks: [], forward: [] };
    for (let start = 0; start < until; start += hour) {
      await mountNrt();
      await timed('setActionsSchedule', { schedule });
      statuses.pop();
      chunks.firstSeeks.push(await timed('goToTime', { timestamp: start }));
      const run = await call(
        page,
        'forward',
        start + step,
        Math.min(start + hour, until),
        step
      );
      statuses.push(...run.failed);
      chunks.forward.push(run.ms);
      const made = await call(page, 'checkpoints');
      drops.push(...made.drops);
      tally(made.entered);
    }
  }
  return {
    schedule: scheduleMs,
    firstFrame,
    buildToEnd,
    endFresh,
    next: nextMs,
    back: backMs,
    afterBack,
    end,
    tempo,
    heapUsed,
    domNodes,
    statuses,
    candidates: first.candidates,
    firstSeeks,
    chunks,
    drops,
    entered,
  };
}

const mb = (bytes: number) => (bytes / 2 ** 20).toFixed(2);
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
const ms = (n: number) => (n < 10 ? n.toFixed(3) : n.toFixed(0));
const clockTime = (t: number) => {
  const m = Math.round(t / 60_000);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
};

/** The results as Markdown tables. */
export function soakTables(result: SoakResult): string {
  const rows = result.checkpoints.map((c) =>
    [
      clockTime(c.at),
      mb(c.heapUsed),
      c.tempo ? `${c.tempo.placements} (${c.peak})` : '-',
      c.tempo?.controls ?? '-',
      c.tempo?.captures ?? '-',
      c.tempo?.longest ?? '-',
      c.tempo ? `${c.tempo.targets}/${c.tempo.detached}` : '-',
      c.domNodes,
      c.liveNodes,
      `${ms(c.window.median)} / ${ms(c.window.max)}`,
      `${ms(c.busy.median)} / ${ms(c.busy.p99)} / ${ms(c.busy.max)}`,
    ].join(' | ')
  );
  const e = result.exportCost;
  return [
    `### ${result.scenario} (${result.graphic})`,
    '',
    `${result.actions} actions over ${clockTime(result.until)}${result.overridden ? ' (length set by SOAK_MINUTES)' : ''}; ` +
      `results ${JSON.stringify(result.checkpoints.at(-1)?.statuses ?? {})}; ` +
      `${result.errors.length} page errors; cross-origin isolated: ${result.crossOriginIsolated}.`,
    '',
    '| sim time | heap MB | placements (peak) | controls | captures | longest channel | targets/detached | DOM nodes | live nodes | window frame ms median / max | busy frame ms median / p99 / max |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r} |`),
    '',
    `Export (end ${clockTime(e.end)}): setActionsSchedule ${ms(e.schedule)} ms; ` +
      `goToTime(0) first ${ms(e.firstFrame)} ms; then to the end ${ms(e.buildToEnd)} ms; ` +
      `end as a fresh graphic's first seek ${ms(e.endFresh)} ms; next frame ${ms(e.next)} ms; ` +
      `10 min back ${ms(e.back)} ms; the frame after that ${ms(e.afterBack)} ms; ` +
      `program ${e.tempo?.placements ?? '-'} placements, ${e.tempo?.entries ?? '-'} entries, ${e.tempo?.periods ?? '-'} periods; heap ${mb(e.heapUsed)} MB, DOM nodes ${e.domNodes}; ` +
      `statuses ${JSON.stringify(e.statuses)}; ${e.candidates ?? '-'} candidates after the load, ${e.drops.length} drops; ` +
      `builds entered ${e.entered.load} from the load, ${e.entered.startOver} by a start-over, ${e.entered.rewind} by a rewind, ${e.entered.missed} missed.`,
    '',
    `First seeks of a fresh graphic (the whole schedule planned, as before, in brackets): ${[
      ...e.firstSeeks.map(
        (f) =>
          `${clockTime(f.at)} ${ms(f.ms)} ms (${ms(f.whole)} ms)${f.same ? '' : ', frame differs'}`
      ),
      `${clockTime(e.end)} ${ms(e.endFresh)} ms`,
    ].join('; ')}.`,
    '',
    ...(e.chunks
      ? [
          `Export in ${e.chunks.firstSeeks.length} chunks of ${clockTime(e.chunks.chunk)}, each a fresh graphic: first seeks ${ms(sum(e.chunks.firstSeeks))} ms in all ` +
            `(${e.chunks.firstSeeks.map((x) => ms(x)).join(', ')}); then a seek every ${e.chunks.step / 1000} s through each chunk ${ms(sum(e.chunks.forward))} ms in all.`,
          '',
        ]
      : []),
  ].join('\n');
}

/**
 * A Playwright test that soaks `scenario` live, exports its schedule, and
 * writes `soak-results/<name>.json` and `.md`.
 */
export function soakTest(
  test: TestType<any, any>,
  scenario: SoakScenario
): void {
  test(`soak: ${scenario.name}`, async ({ page }: { page: Page }) => {
    test.setTimeout(30 * 60_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await isolate(page);
    const { until } = scenario;
    const checkpoints = await soakLive(page, scenario, (c) =>
      console.log(
        `${scenario.name} ${clockTime(c.at)}: heap ${mb(c.heapUsed)} MB, ` +
          `placements ${c.tempo?.placements}, DOM ${c.domNodes}, ` +
          `frame ${ms(c.window.median)}/${ms(c.window.max)} ms, real ${(c.real / 1000).toFixed(0)} s`
      )
    );
    const crossOriginIsolated = await page.evaluate(
      () => window.crossOriginIsolated
    );
    const exportCost = await soakExport(page, scenario);
    const result: SoakResult = {
      scenario: scenario.name,
      graphic: scenario.graphic,
      until,
      overridden: Boolean(Number(process.env.SOAK_MINUTES)),
      actions: scenario.actions.filter(([at]) => at <= until).length,
      crossOriginIsolated,
      checkpoints,
      exportCost,
      errors,
    };
    const dir = resolve('soak-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      resolve(dir, `${scenario.name}.json`),
      `${JSON.stringify(result, null, 2)}\n`
    );
    const tables = soakTables(result);
    writeFileSync(resolve(dir, `${scenario.name}.md`), tables);
    console.log(tables);
    // A drop: export built from the load after a start-over threw, so the
    // timings are not checkpointed ones, and the graphic breaks the render
    // contract (docs/pages/tempo-graphics.html).
    const differs = exportCost.firstSeeks.filter((f) => !f.same);
    if (differs.length > 0) {
      throw new Error(
        `${scenario.name}: a first seek's frame differs from the whole plan's at ${differs.map((f) => f.at).join(', ')} ms`
      );
    }
    if (exportCost.drops.length > 0) {
      throw new Error(
        `${scenario.name}: export dropped its checkpoints: ${JSON.stringify(exportCost.drops)}`
      );
    }
    // On air: the seeks back and the first seeks rewind, and none misses.
    if (scenario.onAir && exportCost.entered.rewind === 0) {
      throw new Error(`${scenario.name}: export never entered by a rewind`);
    }
    if (scenario.onAir && exportCost.entered.missed > 0) {
      throw new Error(
        `${scenario.name}: ${exportCost.entered.missed} rewinds missed`
      );
    }
  });
}

/** A seeded random number generator (mulberry32), so a scenario is the same every run. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Simulated time. */
export const minutes = (n: number) => n * 60_000;
export const seconds = (n: number) => n * 1000;
