import { defineGraphic, gdd } from '@taktful/schema';
import { fromTo, set, timeline, to } from '@taktful/tempo';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type Graphic,
  UnsupportedError,
  type ScheduledAction,
} from '@taktful/core';
import {
  createTempoGraphic,
  type PlannedSoFar,
  type TempoHooks,
  type TempoProbe,
} from '../src/tempo.ts';

/**
 * Planning in stretches (core's plan.ts): the walk plans only as far as
 * the seeks need. The reference is the same graphic with
 * `v_tempoPlanning: 'whole'`, which plans the whole schedule at the first
 * seek, as before.
 */

vi.setConfig({ testTimeout: 60_000 });

const descriptorOf = (stepCount: number) =>
  defineGraphic({
    id: 'tempo-test',
    name: 'tempo test',
    stepCount,
    supportsNonRealTime: true,
    schema: gdd.object({
      text: gdd.singleLine({ default: 'Hello' }),
      mode: gdd.singleLine({ default: 'a' }),
      hold: gdd.durationMs({ default: 1000 }),
    }),
    customActions: [
      { id: 'flash', name: 'Flash', schema: null },
      { id: 'nothing', name: 'Nothing', schema: null },
    ],
  });
type D = ReturnType<typeof descriptorOf>;
type Data = { text: string; mode: string; hold: number };
type Hooks = Partial<TempoHooks<D>> & Record<string, unknown>;

interface Options {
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
    g: Graphic<D>,
    own: Hooks
  ) => Hooks;
  planning?: 'whole';
  checkpoints?: 'check' | 'watch';
}

const hosts: HTMLElement[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
});

const at = (
  timestamp: number,
  type: ScheduledAction['action']['type'],
  params: object = {}
) => ({ timestamp, action: { type, params } }) as ScheduledAction;
const play = (t: number, params: object = {}) => at(t, 'playAction', params);
const stop = (t: number, params: object = {}) => at(t, 'stopAction', params);
const update = (t: number, data: object, params: object = {}) =>
  at(t, 'updateAction', { data, ...params });
const custom = (t: number, id = 'flash') =>
  at(t, 'customAction', { id, payload: null });

/**
 * A box and a label: the take fades the box in over 500 ms, the takeout
 * out over 400, a new text swaps the label in place (out 200, in 300), a
 * new mode retakes, `flash` scales the box over 100 ms.
 */
async function exportOf(schedule: ScheduledAction[], options: Options = {}) {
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
        const own: Hooks = {};
        Object.assign(own, {
          render(data: Data) {
            label().textContent = data.text;
          },
          take: () =>
            fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 500, ease: 'linear' }
            ),
          takeout: () => to(box, { opacity: 0, duration: 400, ease: 'linear' }),
          update: (prev: Data, next: Data) =>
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
          hold: (data: Data) => data.hold,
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
  options: Options,
  seeks: number[],
  modes: readonly (undefined | 'check')[] = [undefined, 'check']
) {
  const ref = await exportOf(schedule, { ...options, planning: 'whole' });
  const plans: PlannedSoFar[] = [];
  for (const mode of modes) {
    const x = await exportOf(schedule, { ...options, checkpoints: mode });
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

/** Off air at `t`, played 100 later, stopped 400 after that. */
const cycle = (t: number, text: string): ScheduledAction[] => [
  update(t, { text }),
  play(t + 100),
  stop(t + 500),
];

describe('planning in stretches: the prefix equals the whole plan (fuzzed)', () => {
  const rng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const scheduleOf = (random: () => number) => {
    const pick = <X>(xs: X[]) => xs[Math.floor(random() * xs.length)]!;
    const schedule: ScheduledAction[] = [];
    let t = Math.floor(random() * 300);
    const n = 14 + Math.floor(random() * 16);
    for (let i = 0; i < n; i++) {
      t += pick([0, 0, 3, 50, 150, 400, 700, 1200, 2500]);
      const skip = random() < 0.15 ? { skipAnimation: true } : {};
      const r = random();
      if (r < 0.45) {
        const data: Record<string, unknown> = {};
        if (random() < 0.8) data.text = pick(['A', 'B', 'C', 'D', 'E']);
        if (random() < 0.3) data.mode = pick(['a', 'b']);
        if (random() < 0.15) data.hold = pick([300, 900, 2000]);
        schedule.push(update(t, data, skip));
      } else if (r < 0.68) schedule.push(play(t, skip));
      else if (r < 0.9) schedule.push(stop(t, skip));
      else schedule.push(custom(t, pick(['flash', 'nothing'])));
    }
    return { schedule, end: t + 2500 };
  };
  const variants: [string, Options][] = [
    ['plain, with a loop', { loop: true }],
    ['stepCount 0, with a loop', { loop: true, stepCount: 0 }],
    ['two steps', { stepCount: 2 }],
    [
      'a take that places nothing, an update with only in()',
      {
        hooks: (_box, label) => ({
          take: () => undefined,
          update: (prev: Data, next: Data) =>
            prev.mode === next.mode
              ? {
                  in: () =>
                    fromTo(
                      label(),
                      { opacity: 0 },
                      { opacity: 1, duration: 300, ease: 'linear' }
                    ),
                }
              : undefined,
        }),
      },
    ],
    [
      'a render that refuses E by its data alone',
      {
        hooks: (_box, label) => ({
          render(data: Data) {
            if (data.text === 'E') throw new UnsupportedError('No E');
            label().textContent = data.text;
          },
        }),
      },
    ],
  ];
  for (const [name, options] of variants) {
    test(`${name}: frames, final steps and candidates as 'whole', in random seek orders, no drop`, async () => {
      let stretched = 0;
      for (let seed = 1; seed <= 5; seed++) {
        const random = rng(seed * 104729 + name.length);
        const { schedule, end } = scheduleOf(random);
        const times: number[] = [];
        for (let i = 0; i < 10; i++) times.push(Math.floor(random() * end));
        times.push(end + 5000);
        const shuffled = times
          .map((t) => [t, random()] as const)
          .sort((a, b) => a[1] - b[1])
          .map(([t]) => t);
        const plans = await samePrefix(schedule, options, shuffled);
        if (plans.some((p) => !p.done)) stretched++;
        // First seeks at random times, each on a fresh graphic.
        for (const t of shuffled.slice(0, 3)) {
          await samePrefix(schedule, options, [t], [undefined]);
        }
        for (const host of hosts.splice(0)) host.remove();
      }
      // Most schedules reach a candidate before their end.
      expect(stretched).toBeGreaterThan(0);
    }, 240_000);
  }
});

describe('planning in stretches: forward export (fuzzed)', () => {
  // As an export plays: a seek every 40 ms, now and then a seek back.
  const rng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const scheduleOf = (random: () => number) => {
    const pick = <X>(xs: X[]) => xs[Math.floor(random() * xs.length)]!;
    const schedule: ScheduledAction[] = [];
    let t = Math.floor(random() * 300);
    const n = 12 + Math.floor(random() * 10);
    for (let i = 0; i < n; i++) {
      t += pick([0, 0, 3, 50, 150, 400, 700, 1200]);
      const skip = random() < 0.15 ? { skipAnimation: true } : {};
      const r = random();
      if (r < 0.5) {
        const data: Record<string, unknown> = {};
        if (random() < 0.8) {
          data.text = pick(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
        }
        if (random() < 0.3) data.mode = pick(['a', 'b']);
        if (random() < 0.15) data.hold = pick([300, 900, 2000]);
        schedule.push(update(t, data, skip));
      } else if (r < 0.7) schedule.push(play(t, skip));
      else if (r < 0.9) schedule.push(stop(t, skip));
      else schedule.push(custom(t, pick(['flash', 'nothing'])));
    }
    return { schedule, end: t + 2000 };
  };
  const variants: [string, Options][] = [
    [
      'a render that refuses E',
      {
        hooks: (_box, label) => ({
          render(data: Data) {
            if (data.text === 'E') throw new UnsupportedError('No E');
            label().textContent = data.text;
          },
        }),
      },
    ],
    [
      "G's render sets rest(), every other takes it away",
      {
        hooks: (box, label, _g, own) => ({
          render(data: Data) {
            label().textContent = data.text;
            if (data.text === 'G') own.rest = () => set(box, { scale: 0.5 });
            else delete own.rest;
          },
        }),
      },
    ],
    [
      "F's render sets reset(), every other takes it away",
      {
        hooks: (box, label, _g, own) => ({
          render(data: Data) {
            label().textContent = data.text;
            delete box.dataset.rest;
            if (data.text === 'F') {
              own.reset = () => {
                box.dataset.rest = 'yes';
              };
            } else delete own.reset;
          },
        }),
      },
    ],
    [
      'checkpoints: false on mode b',
      {
        hooks: (_box, label, _g, own) => ({
          render(data: Data) {
            label().textContent = data.text;
            if (data.mode === 'b') own.checkpoints = false;
            else delete own.checkpoints;
          },
        }),
      },
    ],
    [
      "G's render reads planned()",
      {
        hooks: (box, label, g) => ({
          render(data: Data) {
            label().textContent = data.text;
            box.dataset.n =
              data.text === 'G'
                ? String(g.planned({}).dataChanges.length)
                : '-';
          },
        }),
      },
    ],
    [
      'the take of mode b reads planned()',
      {
        hooks: (box, _label, g) => ({
          take: (_step: number, data: Data) =>
            fromTo(
              box,
              { opacity: 0 },
              {
                opacity:
                  data.mode === 'b'
                    ? g.planned({}).dataChanges.length % 2
                      ? 0.7
                      : 0.3
                    : 1,
                duration: 500,
                ease: 'linear',
              }
            ),
        }),
      },
    ],
    [
      'a prepare() that refuses F',
      {
        hooks: () => ({
          prepare: async (data: Data) => {
            if (data.text === 'F') throw new UnsupportedError('No F');
            return data.text;
          },
        }),
      },
    ],
  ];
  for (const [name, options] of variants) {
    for (const mode of [undefined, 'check'] as const) {
      test(`${name}, ${mode ?? 'normal'}: frames, final steps and candidates as 'whole', no drop`, async () => {
        let plannedOn = 0;
        for (let seed = 1; seed <= 4; seed++) {
          const random = rng(seed * 7919 + name.length * 31);
          const { schedule, end } = scheduleOf(random);
          const ref = await exportOf(schedule, {
            ...options,
            planning: 'whole',
          });
          const x = await exportOf(schedule, { ...options, checkpoints: mode });
          const what = `seed ${seed}, ${JSON.stringify(schedule)}`;
          for (let t = 0; t <= end; t += 40) {
            expect(await x.seek(t), `${what} at ${t}`).toEqual(
              await ref.seek(t)
            );
            const p = x.planned!;
            const q = ref.planned!;
            if (p.from !== 'load') plannedOn++;
            expect(prefix(p, p.covered), `${what}: the plan at ${t}`).toEqual(
              prefix(q, p.covered)
            );
            expect(
              p.candidates.filter((c) => c < p.covered),
              `${what}: the candidates at ${t}`
            ).toEqual(q.candidates.filter((c) => c < p.covered));
            if (random() < 0.05) {
              const back = Math.floor(random() * t);
              expect(await x.seek(back), `${what} back at ${back}`).toEqual(
                await ref.seek(back)
              );
            }
          }
          expect(x.drops, `${what}: drops`).toEqual([]);
          expect(ref.drops).toEqual([]);
          for (const host of hosts.splice(0)) host.remove();
        }
        // Some stretch planned on from a build, not from the load.
        expect(plannedOn).toBeGreaterThan(0);
      });
    }
  }
});

describe('planning in stretches: where the walk stops', () => {
  test('a first seek plans to the first candidate after it, not the whole schedule', async () => {
    const schedule = [
      ...cycle(100, 'A'),
      ...cycle(1000, 'B'),
      ...cycle(2000, 'C'),
      ...cycle(3000, 'D'),
    ];
    const x = await exportOf(schedule);
    expect((await x.seek(1500)).status).toBe(200);
    const p = x.planned!;
    expect(p.done).toBe(false);
    expect(p.from).toBe('load');
    // A's data change at 100, B's at 1000, C's at 2000: the stop.
    expect(p.candidates).toEqual([100, 1000, 2000]);
    expect(p.steps.at(-1)!.at).toBe(2000);
    expect(p.covered).toBe(2100);
  });

  test("equal timestamps across a stop: an entry at the candidate's time, later than T", async () => {
    const schedule = [
      play(0),
      stop(100),
      update(600, { text: 'B' }),
      play(600),
      custom(600),
      stop(1500),
      update(2000, { text: 'C' }),
      play(2000),
    ];
    const plans = await samePrefix(
      schedule,
      {},
      [550, 700, 300, 610, 2100, 1900]
    );
    expect(plans[0]!.covered).toBe(600);
  });

  test("a takeout still open at a stretch's end, and one the next entry cuts", async () => {
    await samePrefix(
      [
        play(0),
        stop(1000),
        update(1500, { text: 'B' }),
        play(1600),
        stop(2500),
        update(3000, { text: 'C' }),
      ],
      {},
      [1200, 1300, 1450, 1550, 1700, 2700, 3100]
    );
    await samePrefix(
      [
        play(0),
        stop(1000),
        update(1200, { text: 'B' }),
        play(1300),
        stop(2000),
        update(2500, { text: 'C' }),
      ],
      {},
      [1100, 1250, 1350, 1100, 2600]
    );
  });

  test("an auto-out deadline waiting behind an animation, and one at the next entry's time", async () => {
    // stepCount 0: the take ends at 500, the deadline 600, a flash runs to
    // 650, so the auto-out waits for it.
    await samePrefix(
      [
        play(0),
        update(10, { hold: 100 }),
        custom(550),
        update(2000, { text: 'B' }),
        play(2100),
        update(4000, { text: 'C' }),
        play(4100),
      ],
      { stepCount: 0 },
      [520, 640, 700, 1500, 2050, 2200, 4200, 3000]
    );
    // The deadline (500 + 500) at the next entry's time.
    await samePrefix(
      [
        play(0, {}),
        update(1, { hold: 500 }),
        update(1000, { text: 'B' }),
        play(1500),
        update(3000, { text: 'C' }),
        play(3100),
      ],
      { stepCount: 0 },
      [900, 1000, 1001, 1600, 3200, 950]
    );
  });

  test('a pending takeout that a later entry cuts', async () => {
    // A retake at 500 (a new mode) is the candidate the first stretch stops
    // at; the stop's takeout is cut by C.
    await samePrefix(
      [
        play(0),
        update(500, { mode: 'b' }),
        stop(2000),
        update(2200, { text: 'C' }),
        play(2300),
        stop(3000),
        update(3500, { text: 'D' }),
      ],
      {},
      [600, 2100, 2250, 2600, 600, 3600]
    );
  });

  test("a stop's candidate removed by a refusal round", async () => {
    const options: Options = {
      hooks: (_box, label) => ({
        render(data: Data) {
          if (data.text === 'X') throw new UnsupportedError('No X');
          label().textContent = data.text;
        },
      }),
    };
    const schedule = [
      update(100, { text: 'B' }),
      update(200, { text: 'X' }),
      play(300),
      stop(600),
      update(1200, { text: 'E' }),
      play(1300),
    ];
    const plans = await samePrefix(schedule, options, [150, 250, 1400, 150]);
    // X was the stop's candidate; refused, the round planned on to E.
    expect(plans[0]!.candidates).toEqual([100, 1200]);
    expect(plans[0]!.rounds).toBe(2);
  });

  test('with reset(), only the first seek plans the later takeout on the page', async () => {
    const calls: string[] = [];
    const x = await exportOf([play(0), stop(1500)], {
      hooks: (box) => ({
        takeout() {
          calls.push('takeout');
          return to(box, { opacity: 0, duration: 400 });
        },
        reset() {
          calls.push('reset');
        },
      }),
    });
    calls.length = 0;
    expect((await x.seek(250)).frame).toContain('opacity: 0.5');
    // Planning, then the build: each starts from the load, with a reset()
    // before its render and one after, as load() (item 350).
    expect(calls).toEqual([
      'reset',
      'reset',
      'takeout',
      'reset',
      'reset',
      'reset',
    ]);
    calls.length = 0;
    expect((await x.seek(500)).frame).toContain('opacity: 1');
    expect(calls).toEqual([]);
    expect((await x.seek(1900)).status).toBe(200);
    expect(calls).toEqual(['takeout', 'reset']);
  });

  test('a graphic with no candidate after T plans the whole schedule at its first seek', async () => {
    // A scoreboard: on air with updates in place, never reset.
    const schedule = [
      play(0),
      update(1000, { text: 'B' }),
      update(2000, { text: 'C' }),
      update(3000, { text: 'D' }),
    ];
    // Prototype: each update in place is an on-air candidate.
    const x = await exportOf(schedule);
    expect((await x.seek(50)).status).toBe(200);
    expect(x.planned!.done).toBe(false);
    expect(x.planned!.candidates).toEqual([1200]);
    // rest() from setup(): only the load.
    const y = await exportOf(
      [...cycle(100, 'A'), ...cycle(1000, 'B'), ...cycle(2000, 'C')],
      {
        hooks: (box) => ({ rest: () => set(box, { scale: 0.5 }) }),
      }
    );
    expect((await y.seek(50)).status).toBe(200);
    expect(y.planned!.done).toBe(true);
    expect(y.planned!.candidates).toEqual([]);
  });
});

describe('planning in stretches: where the walk plans on', () => {
  const schedule = [
    ...cycle(100, 'A'),
    ...cycle(1000, 'B'),
    ...cycle(2000, 'C'),
    ...cycle(3000, 'D'),
    ...cycle(4000, 'E'),
  ];

  test('a first seek and then forward export past three stops: each stretch plans on from a build that started at a candidate', async () => {
    const ref = await exportOf(schedule, { planning: 'whole' });
    const x = await exportOf(schedule);
    const from: string[] = [];
    let last: PlannedSoFar | undefined;
    for (let t = 50; t <= 5000; t += 50) {
      expect((await x.seek(t)).frame, `${t}`).toBe((await ref.seek(t)).frame);
      const p = x.planned!;
      if (
        p !== last &&
        (from.length === 0 || p.steps.length !== last?.steps.length)
      ) {
        from.push(p.from);
      }
      last = p;
    }
    expect(from[0]).toBe('load');
    expect(from.filter((f) => f === 'candidate').length).toBeGreaterThanOrEqual(
      3
    );
    expect(x.drops).toEqual([]);
    expect(x.planned!.done).toBe(true);
  });

  test('a seek back and then past the stop plans on after a start-over', async () => {
    const plans = await samePrefix(schedule, {}, [1500, 200, 2600, 900, 4100]);
    expect(plans[2]!.from).toBe('candidate');
    expect(plans[4]!.from).toBe('candidate');
  });

  test('in the test mode the walk plans on from a build from the load', async () => {
    const x = await exportOf(schedule, { checkpoints: 'check' });
    await x.seek(1500);
    await x.seek(2600);
    expect(x.planned!.from).toBe('build');
    expect(x.drops).toEqual([]);
  });

  test("a step at exactly the last planned step's time that a seek stopped before", async () => {
    // B cuts the takeout at 1200: a finish, the rest state and B's data
    // change at 1200, the stop. A seek to 1100 stops before them.
    const plans = await samePrefix(
      [
        play(0),
        stop(1000),
        update(1200, { text: 'B' }),
        play(1300),
        stop(2000),
        update(2500, { text: 'C' }),
        play(2600),
      ],
      {},
      [1100, 2700, 1250]
    );
    expect(plans[0]!.steps.at(-1)!.at).toBe(1200);
    expect(plans[1]!.from).toBe('candidate');
  });

  test('a seek past the end plans to the end', async () => {
    const plans = await samePrefix(schedule, {}, [100_000, 50, 2500]);
    expect(plans[0]!.done).toBe(true);
  });

  test('a schedule replaced during a forward export', async () => {
    const next = [...cycle(100, 'P'), ...cycle(1500, 'Q'), ...cycle(2500, 'R')];
    const ref = await exportOf(schedule, { planning: 'whole' });
    const x = await exportOf(schedule);
    for (let t = 0; t <= 2000; t += 100) {
      expect((await x.seek(t)).frame).toBe((await ref.seek(t)).frame);
    }
    await ref.graphic.setActionsSchedule({ schedule: next });
    await x.graphic.setActionsSchedule({ schedule: next });
    expect(x.planned!.from).toBe('load');
    for (let t = 2000; t <= 4000; t += 100) {
      expect((await x.seek(t)).frame, `${t}`).toBe((await ref.seek(t)).frame);
    }
    expect(x.drops).toEqual([]);
  });

  test('a plan per setActionsSchedule(), the same entries and a failed set included, and none per seek under one schedule', async () => {
    // Planned whole, a plan is one walk: the walks count the plans.
    let walks = 0;
    const x = await exportOf(schedule, {
      planning: 'whole',
      probe: (m) => {
        if (m.walking) walks++;
      },
      hooks: () => ({
        prepare: async (data: Data) => {
          if (data.text === 'Fail') throw new Error('prepare failed');
          return undefined;
        },
      }),
    });
    const seeks = [50, 2600, 900, 4100, 100_000, 0];
    const counted = async () => {
      const before = walks;
      for (const t of seeks) await x.seek(t);
      return walks - before;
    };
    await x.seek(0);
    expect(walks).toBe(1);
    expect(await counted()).toBe(0);
    await x.graphic.setActionsSchedule({ schedule });
    await x.seek(0);
    expect(walks).toBe(2);
    expect(await counted()).toBe(0);
    await x.graphic.setActionsSchedule({ schedule: cycle(100, 'P') });
    await x.seek(0);
    expect(walks).toBe(3);
    expect(await counted()).toBe(0);
    // A failed set keeps the schedule before, which is planned again, as
    // measuredPlan() measures again (the schedule's version counts it).
    await expect(
      x.graphic.setActionsSchedule({
        schedule: [update(100, { text: 'Fail' })],
      })
    ).rejects.toThrow('prepare failed');
    await x.seek(0);
    expect(walks).toBe(4);
    expect(await counted()).toBe(0);
    expect(x.drops).toEqual([]);
  });

  test("the walk's pending takeout at a data-change stop: its rest state performed once, by the build", async () => {
    // B cuts the takeout at 1200: the walk still holds it, its rest state
    // a final step. The next stretch must not perform it again: in the test
    // mode the build passes it once; after a start-over at B, never.
    const schedule = [
      play(0),
      stop(1000),
      update(1200, { text: 'B' }),
      play(1300),
      stop(2000),
      update(2500, { text: 'C' }),
      play(2600),
    ];
    for (const [checkpoints, times] of [
      [undefined, 0],
      ['check', 1],
    ] as const) {
      const x = await exportOf(schedule, { checkpoints });
      await x.seek(1100);
      const resets: number[] = [];
      const program = x.program!;
      const reset = program.reset.bind(program);
      program.reset = ((options: { at: number }) => {
        resets.push(options.at);
        return reset(options);
      }) as typeof program.reset;
      // Planning on: step 1's build to 1200, then the walk from 1300 on.
      expect((await x.seek(1500)).status).toBe(200);
      expect(x.planned!.from).toBe(checkpoints ? 'build' : 'candidate');
      expect(
        resets.filter((t) => t === 1200),
        `${checkpoints ?? 'normal'}: ${resets}`
      ).toHaveLength(times + (checkpoints ? 1 : 0));
      const ref = await exportOf(schedule, { planning: 'whole' });
      for (const t of [1500, 1250, 2700]) {
        expect((await x.seek(t)).frame).toBe((await ref.seek(t)).frame);
      }
      expect(x.drops).toEqual([]);
    }
  });
});

describe('planning in stretches: refusals', () => {
  /** A render that refuses `refused` by its data alone. */
  const refusing = (...refused: string[]): Options => ({
    hooks: (_box, label) => ({
      render(data: Data) {
        if (refused.includes(data.text)) {
          throw new UnsupportedError(`No ${data.text}`);
        }
        label().textContent = data.text;
      },
    }),
  });

  test('data first shown after the first stop, refused in #prepareFor in a later stretch: no drop, the frames drawn before unchanged', async () => {
    // X off air with no segment after it: only #prepareFor renders it.
    const schedule = [
      ...cycle(100, 'B'),
      ...cycle(1000, 'C'),
      update(2000, { text: 'X' }),
      update(3000, { text: 'D' }),
      play(3100),
    ];
    const x = await exportOf(schedule, refusing('X'));
    const before = [(await x.seek(150)).frame, (await x.seek(800)).frame];
    // Past a refused update, which the seek answers (item 82).
    expect((await x.seek(3200)).status).toBe(400);
    expect(x.planned!.from).toBe('candidate');
    expect(x.planned!.fallback).toBe(true);
    expect([(await x.seek(150)).frame, (await x.seek(800)).frame]).toEqual(
      before
    );
    expect(x.drops).toEqual([]);
    expect(x.planned!.candidates.length).toBeGreaterThan(0);
    await samePrefix(schedule, refusing('X'), [150, 800, 3200, 2500, 150]);
  });

  test('a render that refuses B by its data alone, found in reach by a walk that planned on from a candidate: no drop, candidates on', async () => {
    // stepCount 0: hold() is asked at the take, after reach renders B.
    const schedule = [
      play(0),
      update(1500, { text: 'A' }),
      play(1600),
      update(3000, { text: 'B' }),
      play(3100),
      update(5000, { text: 'C' }),
      play(5100),
    ];
    const x = await exportOf(schedule, { ...refusing('B'), stepCount: 0 });
    await x.seek(1000);
    // Past a refused update, which the seek answers (item 82).
    expect((await x.seek(3200)).status).toBe(400);
    expect(x.planned!.from).toBe('candidate');
    expect(x.planned!.fallback).toBe(true);
    expect(x.drops).toEqual([]);
    expect(x.planned!.candidates).toContain(1500);
    await samePrefix(
      schedule,
      { ...refusing('B'), stepCount: 0 },
      [1000, 3200, 1550, 5200]
    );
  });

  /** Seed sets a flag; the load data's render clears it. */
  const seeded = (what: 'refuse' | 'throw' | 'undefined'): Options => ({
    hooks: (_box, label) => {
      let seen = false;
      return {
        render(data: Data) {
          if (data.text === 'Hello') seen = false;
          if (data.text === 'Seed') seen = true;
          if (data.text === 'B' && !seen) {
            if (what === 'refuse') throw new UnsupportedError('B without Seed');
            if (what === 'undefined') throw undefined;
            throw new Error('B without Seed');
          }
          label().textContent = data.text;
        },
      };
    },
  });
  const seedSchedule = [
    play(100),
    update(150, { text: 'Seed' }),
    stop(200),
    update(300, { text: 'C' }),
    update(400, { text: 'B' }),
    play(500),
  ];

  test('the Seed and B case: the walk that plans on from C refuses B, planning from the load accepts it; one drop, B back in the plan', async () => {
    const x = await exportOf(seedSchedule, seeded('refuse'));
    // Prototype: Seed's update in place is an on-air candidate
    // at 200, so a seek to 250 plans to C; the next stretch plans on from a
    // build that starts over at C, which renders C over the flag's state.
    expect((await x.seek(250)).status).toBe(200);
    // The load's render clears the flag the rewind's Seed render set.
    expect((await x.seek(50)).status).toBe(200);
    expect((await x.seek(600)).status).toBe(200);
    expect(x.planned!.fallback).toBe(true);
    expect(x.drops.map((d) => d.at)).toEqual([600]);
    expect(String(x.drops[0]!.error)).toContain(
      'planning "tempo-test" from the load did not repeat'
    );
    expect(x.styles()).toContain('}B');
    // Later seeks use the fallback's plan, built from the load.
    expect((await x.seek(450)).frame).toContain('}B');
    expect(x.drops).toHaveLength(1);
    const ref = await exportOf(seedSchedule, {
      ...seeded('refuse'),
      planning: 'whole',
    });
    for (const t of [600, 450, 50, 700]) {
      expect((await x.seek(t)).frame, `${t}`).toBe((await ref.seek(t)).frame);
    }
  });

  test('a render that throws in a walk that planned on from a candidate, which the first round does not repeat: one drop', async () => {
    const x = await exportOf(seedSchedule, seeded('throw'));
    await x.seek(250);
    await x.seek(50);
    expect((await x.seek(600)).status).toBe(200);
    expect(x.drops.map((d) => [d.at, String(d.error), d.loadThrew])).toEqual([
      [600, 'Error: B without Seed', false],
    ]);
    expect(x.styles()).toContain('}B');
  });

  test('the same render throwing undefined: one drop, reported with undefined, the seek succeeds', async () => {
    const x = await exportOf(seedSchedule, seeded('undefined'));
    await x.seek(250);
    await x.seek(50);
    expect((await x.seek(600)).status).toBe(200);
    expect(x.drops).toEqual([{ at: 600, error: undefined, loadThrew: false }]);
    expect(x.styles()).toContain('}B');
  });

  test('a take that refuses some data, met by a walk that planned on from a candidate: part of the plan, no fallback, no drop', async () => {
    const options: Options = {
      hooks: (box) => ({
        take: (_step: number, data: Data) => {
          if (data.text === 'Z') throw new UnsupportedError('No take of Z');
          return fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 500, ease: 'linear' }
          );
        },
      }),
    };
    const schedule = [
      ...cycle(100, 'B'),
      ...cycle(1000, 'C'),
      ...cycle(2000, 'Z'),
      ...cycle(3000, 'D'),
    ];
    const x = await exportOf(schedule, options);
    await x.seek(150);
    // Past a refused update, which the seek answers (item 82).
    expect((await x.seek(2200)).status).toBe(400);
    expect(x.planned!.from).toBe('candidate');
    expect(x.planned!.fallback).toBe(false);
    await samePrefix(schedule, options, [150, 2200, 2050, 3200]);
  });

  test('a take that refuses unless a flag a skipped render set (documents §7): no fallback, no drop, the plan without the take', async () => {
    const options: Options = {
      hooks: (box) => {
        let seen = false;
        return {
          render(data: Data) {
            (box.firstElementChild as HTMLElement).textContent = data.text;
            if (data.text === 'Hello') seen = false;
            if (data.text === 'Seed') seen = true;
          },
          take: () => {
            if (!seen) throw new UnsupportedError('skipped Seed');
            return fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 500, ease: 'linear' }
            );
          },
        };
      },
    };
    const schedule = [
      update(50, { text: 'Seed' }),
      play(100),
      stop(300),
      update(1000, { text: 'C' }),
      play(1100),
      stop(1400),
      update(2000, { text: 'D' }),
      play(2100),
    ];
    const x = await exportOf(schedule, options);
    await x.seek(1050); // plans to D, from the load: the takes are placed
    await x.seek(20); // the load: the flag cleared
    // Past a refused update, which the seek answers (item 82).
    expect((await x.seek(2200)).status).toBe(400);
    expect(x.planned!.from).toBe('candidate');
    expect(x.planned!.fallback).toBe(false);
    expect(x.drops).toEqual([]);
    const ref = await exportOf(schedule, { ...options, planning: 'whole' });
    // The stretch's plan leaves the take at 2100 out; the whole plan has it.
    expect((await x.seek(2300)).frame).not.toBe((await ref.seek(2300)).frame);
  });

  test('a refusal in the fallback that changes later merged data into data set() never prepared: it settles in several rounds', async () => {
    // Sol's round-1 probe: X refused at a take in a later stretch; the
    // updates after it merge onto the data before it.
    const prepared: string[] = [];
    const options: Options = {
      hooks: (_box, label) => ({
        prepare: async (data: Data) => {
          prepared.push(`${data.text}/${data.mode}/${data.hold}`);
          return undefined;
        },
        render(data: Data) {
          if (data.text === 'X') throw new UnsupportedError('No X');
          label().textContent = `${data.text}/${data.mode}`;
        },
      }),
    };
    const schedule = [
      ...cycle(100, 'B'),
      ...cycle(1000, 'C'),
      update(2000, { text: 'X' }),
      update(2050, { mode: 'b' }),
      play(2100),
      stop(2500),
      update(3000, { hold: 300 }),
      play(3100),
    ];
    const x = await exportOf(schedule, options);
    await x.seek(150);
    // Past a refused update, which the seek answers (item 82).
    expect((await x.seek(3300)).status).toBe(400);
    expect(x.planned!.fallback).toBe(true);
    expect(x.planned!.rounds).toBeGreaterThanOrEqual(3);
    expect(x.drops).toEqual([]);
    // C/b and C/b/300, which set() never prepared, were prepared once.
    expect(prepared.filter((p) => p === 'C/b/1000')).toHaveLength(1);
    expect(prepared.filter((p) => p === 'C/b/300')).toHaveLength(1);
    const ref = await exportOf(schedule, { ...options, planning: 'whole' });
    for (const t of [3300, 2200, 150]) {
      expect((await x.seek(t)).frame, `${t}`).toBe((await ref.seek(t)).frame);
    }
  });

  test('data not prepared, met in a round from the load: the round plans on to the end unmeasured and finds all of it', async () => {
    const prepared: string[] = [];
    const options: Options = {
      hooks: (_box, label) => ({
        prepare: async (data: Data) => {
          prepared.push(`${data.text}/${data.mode}/${data.hold}`);
          return undefined;
        },
        render(data: Data) {
          if (data.text === 'X') throw new UnsupportedError('No X');
          label().textContent = data.text;
        },
      }),
    };
    const schedule = [
      update(100, { text: 'X' }),
      update(200, { mode: 'b' }),
      play(300),
      stop(600),
      update(1200, { hold: 300 }),
      play(1300),
    ];
    const x = await exportOf(schedule, options);
    // To the end: X refused at the take (a round), then both merged values
    // found in one unmeasured round, then the round that settles.
    // Past a refused update, which the seek answers (item 82).
    expect((await x.seek(5000)).status).toBe(400);
    expect(x.planned!.rounds, prepared.join(' ')).toBe(3);
    expect(prepared.filter((p) => p === 'Hello/b/1000')).toHaveLength(1);
    expect(prepared.filter((p) => p === 'Hello/b/300')).toHaveLength(1);
  });

  test('data not prepared met by a walk that planned on from a candidate: the walk ends, the data prepared, the next round from the load, no drop', async () => {
    const prepared: string[] = [];
    const options: Options = {
      hooks: (_box, label) => ({
        prepare: async (data: Data) => {
          prepared.push(`${data.text}/${data.mode}`);
          return undefined;
        },
        render(data: Data) {
          if (data.text === 'X') throw new UnsupportedError('No X');
          label().textContent = data.text;
        },
      }),
    };
    // X refused in the first stretch; in a later one the update after the
    // second X merges onto C: C/b, which set() never prepared.
    const schedule = [
      update(50, { text: 'X' }),
      ...cycle(100, 'B'),
      ...cycle(1000, 'C'),
      update(2000, { text: 'X' }),
      update(2050, { mode: 'b' }),
      play(2100),
    ];
    const x = await exportOf(schedule, options);
    await x.seek(150);
    expect(prepared).not.toContain('C/b');
    // Past a refused update, which the seek answers (item 82).
    expect((await x.seek(2200)).status).toBe(400);
    expect(prepared.filter((p) => p === 'C/b')).toHaveLength(1);
    const p = x.planned!;
    expect(p.from).toBe('candidate');
    expect(p.fallback).toBe(false);
    expect(p.rounds).toBeGreaterThanOrEqual(2);
    expect(x.drops).toEqual([]);
    await samePrefix(schedule, options, [150, 2200, 1100]);
  });
});

describe('planning in stretches: throws', () => {
  /** A render that throws (not a refusal) for `text`. */
  const throwing = (text: string): Options => ({
    hooks: (_box, label) => ({
      render(data: Data) {
        if (data.text === text) throw new Error(`render of ${text}`);
        label().textContent = data.text;
      },
    }),
  });

  test('a throw in a walk that planned on from a build from the load (the test mode): the seek throws, and the next seek plans from the load', async () => {
    const schedule = [
      ...cycle(100, 'B'),
      ...cycle(1000, 'C'),
      ...cycle(2000, 'Boom'),
    ];
    const x = await exportOf(schedule, {
      ...throwing('Boom'),
      checkpoints: 'check',
    });
    expect((await x.seek(150)).status).toBe(200);
    const failed = await x.seek(2200);
    expect(failed.status).toBe(500);
    expect(failed.message).toContain('render of Boom');
    expect((await x.seek(150)).status).toBe(200);
    expect(x.planned!.from).toBe('load');
    expect(x.drops).toEqual([]);
  });

  /** A take that throws (not a refusal) for `text`. */
  const takeThrowing = (text: string): Options => ({
    hooks: (box) => ({
      take: (_step: number, data: Data) => {
        if (data.text === text) throw new Error(`take of ${text}`);
        return fromTo(
          box,
          { opacity: 0 },
          { opacity: 1, duration: 500, ease: 'linear' }
        );
      },
    }),
  });

  test('a schedule that throws at a late time: setActionsSchedule() accepts it, and a seek past that time fails', async () => {
    const x = await exportOf([], takeThrowing('Late'));
    await x.seek(150);
    await x.graphic.setActionsSchedule({
      schedule: [
        ...cycle(100, 'B'),
        ...cycle(1000, 'C'),
        ...cycle(20_000, 'Late'),
      ],
    });
    expect((await x.seek(1200)).status).toBe(200);
    expect((await x.seek(20_200)).status).toBe(500);
    expect(x.drops).toEqual([]);
  });

  test('a deterministic throw at E: seeks before E succeed, a seek past E throws', async () => {
    // (A render that throws for data a stop's candidate shows fails that
    // stretch already: #prepareFor checks it.)
    const schedule = [
      ...cycle(100, 'X'),
      update(150, { text: 'Y' }),
      play(200),
      stop(600),
      ...cycle(10_000, 'Boom'),
    ];
    const x = await exportOf(schedule, takeThrowing('Boom'));
    expect((await x.seek(120)).status).toBe(200);
    expect((await x.seek(900)).status).toBe(200);
    expect((await x.seek(10_200)).status).toBe(500);
    // The reference plans the whole schedule, up to the throw (item 151):
    // seeks before E succeed there too.
    const ref = await exportOf(schedule, {
      ...takeThrowing('Boom'),
      planning: 'whole',
    });
    expect((await ref.seek(120)).status).toBe(200);
    expect((await ref.seek(10_200)).status).toBe(500);
  });

  test("the stage watch's error in a walk that planned on from a candidate: the seek throws, and the next seek plans from the load", async () => {
    const options: Options = {
      checkpoints: 'watch',
      hooks: (box) => ({
        take: (_step: number, data: Data) => {
          if (data.text === 'W') box.dataset.taken = 'W';
          return fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 500, ease: 'linear' }
          );
        },
      }),
    };
    const x = await exportOf(
      [...cycle(100, 'B'), ...cycle(1000, 'C'), ...cycle(2000, 'W')],
      options
    );
    expect((await x.seek(150)).status).toBe(200);
    const failed = await x.seek(2200);
    expect(failed.status).toBe(500);
    expect(failed.message).toContain(
      'take() of "tempo-test" changed the stage'
    );
    expect((await x.seek(150)).status).toBe(200);
    expect(x.planned!.from).toBe('load');
    // Nothing the resumed walk checked was kept: it is met again.
    expect((await x.seek(2200)).status).toBe(500);
    expect(x.drops).toEqual([]);
  });

  test('prepare() throwing for data a walk that planned on from a candidate met unprepared: the plan is dropped, a later seek into that stretch plans from the load and fails again, a seek before it succeeds', async () => {
    const options: Options = {
      hooks: (_box, label) => ({
        prepare: async (data: Data) => {
          if (data.text === 'C' && data.mode === 'b') {
            throw new Error('prepare C/b');
          }
          return 'prepared';
        },
        render(data: Data, prepared: unknown) {
          if (data.text === 'X') throw new UnsupportedError('No X');
          label().textContent = `${data.text}/${data.mode}:${String(prepared)}`;
        },
      }),
    };
    // C/b is merged data no entry gives: the walk meets it unprepared.
    const schedule = [
      update(50, { text: 'X' }),
      ...cycle(100, 'B'),
      ...cycle(1000, 'C'),
      update(2000, { text: 'X' }),
      update(2050, { mode: 'b' }),
      play(2100),
    ];
    const ref = await exportOf(schedule, { ...options, planning: 'whole' });
    expect((await ref.seek(2075)).status).toBe(500);
    const x = await exportOf(schedule, options);
    // Past a refused update, which the seek answers (item 82).
    expect((await x.seek(150)).status).toBe(400);
    const failed = await x.seek(2200);
    expect(failed.status).toBe(500);
    expect(failed.message).toContain('prepare C/b');
    // Not the failed stretch's steps: from the load, to C/b again.
    const again = await x.seek(2075);
    expect(again.status).toBe(500);
    expect(again.message).toContain('prepare C/b');
    // Past a refused update, which the seek answers (item 82).
    expect((await x.seek(150)).status).toBe(400);
    expect(x.planned!.from).toBe('load');
    expect((await x.seek(2075)).status).toBe(500);
    expect(x.drops).toEqual([]);
  });

  test('a take that throws undefined at the same event in both walks: no drop, the seek throws', async () => {
    const x = await exportOf(
      [...cycle(100, 'B'), ...cycle(1000, 'C'), ...cycle(2000, 'Boom')],
      {
        hooks: (box) => ({
          take: (_step: number, data: Data) => {
            if (data.text === 'Boom') throw undefined;
            return fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 500, ease: 'linear' }
            );
          },
        }),
      }
    );
    expect((await x.seek(150)).status).toBe(200);
    expect((await x.seek(2200)).status).toBe(500);
    expect(x.drops).toEqual([]);
    expect((await x.seek(150)).status).toBe(200);
  });

  test('a throw in #prepareFor at another data value in the first round than in the walk that planned on from a candidate: a drop, and the seek throws', async () => {
    // O and P are shown only between data changes: only #prepareFor renders
    // them. P's render throws, and from then on so does O's: the first
    // round, which checks O again, throws at O.
    let broken = false;
    const options: Options = {
      hooks: (_box, label) => ({
        render(data: Data) {
          if (data.text === 'P') {
            broken = true;
            throw new Error('render of P');
          }
          if (data.text === 'O' && broken) throw new Error('render of O');
          label().textContent = data.text;
        },
      }),
    };
    const x = await exportOf(
      [
        ...cycle(100, 'B'),
        ...cycle(1000, 'C'),
        update(2000, { text: 'O' }),
        update(2050, { text: 'P' }),
        update(2100, { text: 'Q' }),
        play(2200),
        stop(2600),
      ],
      options
    );
    expect((await x.seek(150)).status).toBe(200);
    const failed = await x.seek(2300);
    expect(failed.status).toBe(500);
    expect(failed.message).toContain('render of O');
    expect(x.drops.map((d) => [d.at, String(d.error), d.loadThrew])).toEqual([
      [2300, 'Error: render of P', true],
    ]);
  });
});

describe('planning in stretches: a read of the plan', () => {
  const H20 = 20 * 3600_000;

  test('a read in the await between planning and the build: the same seek plans on to the end, up to the throw, and seeks answer as the reference does', async () => {
    const options: Options = {
      hooks: (box) => ({
        take: (_step: number, data: Data) => {
          if (data.text === 'Boom') throw new Error('take of Boom');
          return fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 500, ease: 'linear' }
          );
        },
      }),
    };
    const schedule = [
      ...cycle(100, 'B'),
      ...cycle(1000, 'C'),
      ...cycle(2000, 'Boom'),
    ];
    let once = true;
    const x = await exportOf(schedule, {
      ...options,
      probe: (m) => {
        if (m.planned && once) {
          once = false;
          // Code that runs after planning, before the seek goes on.
          queueMicrotask(() => x.graphic.planned({}));
        }
      },
    });
    // Planned whole, the walk stops at the take that throws (item 151).
    expect((await x.seek(150)).status).toBe(200);
    expect(x.planned!.whole).toBe(true);
    const got = await x.seek(2100);
    expect(got.status).toBe(500);
    expect(got.message).toContain('take of Boom');
    const ref = await exportOf(schedule, { ...options, planning: 'whole' });
    expect((await ref.seek(150)).status).toBe(200);
    expect((await ref.seek(2100)).status).toBe(500);
    expect(x.drops).toEqual([]);
  });

  test('a read of a later part (Z): the first stretch plans on to the end, so the frame does not depend on the seek order', async () => {
    // The render draws the next data change after its own, from planned().
    const options: Options = {
      hooks: (box, label, g) => ({
        render(data: Data) {
          if (data.text === 'Z') throw new UnsupportedError('No Z');
          label().textContent = data.text;
          const changes = g.planned({}).dataChanges;
          const i = changes.findIndex((c) => c.next.text === data.text);
          box.dataset.next = (i >= 0 && changes[i + 1]?.next.text) || '-';
        },
      }),
    };
    const schedule = [
      update(100, { text: 'B' }),
      update(H20, { text: 'Z' }),
      play(H20 + 10),
    ];
    const first = await exportOf(schedule, options);
    const a = await first.seek(3600_000);
    expect(a.frame).toContain('data-next=-');
    expect(first.planned!.whole).toBe(true);
    expect(first.planned!.done).toBe(true);
    const order = await exportOf(schedule, options);
    await order.seek(21 * 3600_000);
    expect((await order.seek(3600_000)).frame).toBe(a.frame);
    const ref = await exportOf(schedule, { ...options, planning: 'whole' });
    expect((await ref.seek(3600_000)).frame).toBe(a.frame);
    expect([...first.drops, ...order.drops]).toEqual([]);
  });

  test('a read of an earlier part (V): whole at the first seek, frames as the reference in every order', async () => {
    // V refused by its data alone; update() refuses on air; hold 1000. With
    // zero lengths the graphic is off air at 1500, where the measured plan
    // (a 600 ms take) is still on air.
    const options: Options = {
      stepCount: 0,
      hooks: (box, label, g) => ({
        render(data: Data) {
          if (data.text === 'V') throw new UnsupportedError('No V');
          label().textContent = data.text;
          box.dataset.at1600 = g.planned({}).dataAt(1600).text;
        },
        take: () =>
          fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 600, ease: 'linear' }
          ),
        update: () => {
          if (g.onAir) throw new UnsupportedError('Not on air');
          return undefined;
        },
      }),
    };
    const schedule = [
      play(0),
      update(1500, { text: 'V' }),
      update(3000, { text: 'W' }),
      update(H20, { text: 'V' }),
    ];
    const first = await exportOf(schedule, options);
    expect((await first.seek(3000)).frame).toContain('data-at1600=Hello');
    const order = await exportOf(schedule, options);
    await order.seek(21 * 3600_000);
    expect((await order.seek(3000)).frame).toContain('data-at1600=Hello');
    await samePrefix(schedule, options, [3000, 21 * 3600_000, 1000, 3000]);
  });

  test('a read in the render of a value replaced before the next segment: the walk renders it at its own time and sees the read, so the stretch plans to the end in its first round', async () => {
    // R is replaced before the next segment. Until round 5 the walk skipped
    // its render and #prepareFor made it first, so a new round planned from
    // the load to the end; the walk now performs every off-air change at
    // its own time (on-air review, round 6).
    const options: Options = {
      hooks: (box, label, g) => ({
        render(data: Data) {
          label().textContent = data.text;
          if (data.text === 'R')
            box.dataset.changes = String(g.planned({}).dataChanges.length);
        },
      }),
    };
    const schedule = [
      ...cycle(100, 'B'),
      update(1000, { text: 'R' }),
      update(1050, { text: 'C' }),
      play(1100),
      stop(1500),
      ...cycle(2000, 'D'),
    ];
    const plans = await samePrefix(schedule, options, [1020, 1200, 2200, 150]);
    expect(plans[0]!.whole).toBe(true);
    expect(plans[0]!.done).toBe(true);
    expect(plans[0]!.rounds).toBe(1);
  });

  describe('a render that reads the plan only after a render of Seed off air (documents §7)', () => {
    // Seed sets a flag, the load data and D clear it, C reads the plan with
    // it set. A custom action keeps Seed and C off the candidates, so a
    // build from C at 50 performs Seed and then C. Until round 5 the walk
    // skipped Seed, so the read was first seen in a build: a drop, and the
    // test mode named it. The walk now performs Seed and C at their own
    // times, as the build does (on-air review, round 6), and sees the read.
    const options = (): Options => ({
      hooks: (box, label, g) => {
        let seen = false;
        return {
          render(data: Data) {
            label().textContent = data.text;
            if (data.text === 'C' && seen)
              box.dataset.read = String(g.planned({}).segments.length);
            seen = data.text === 'Seed' || (seen && data.text === 'C');
            if (data.text === 'Hello' || data.text === 'D') seen = false;
          },
        };
      },
    });
    const schedule = [
      update(50, { text: 'C' }),
      play(60),
      stop(300),
      custom(900),
      update(1000, { text: 'Seed' }),
      update(1050, { text: 'C' }),
      play(1100),
      stop(1400),
      update(2000, { text: 'D' }),
      play(2100),
    ];

    test('outside the test mode: no drop, the read seen in planning, the plan whole', async () => {
      const x = await exportOf(schedule, options());
      const r = await x.seek(1060);
      expect(r.status).toBe(200);
      expect(r.frame).toContain('data-read=');
      expect(x.drops).toEqual([]);
      expect(x.planned!.whole).toBe(true);
      expect(x.planned!.done).toBe(true);
    });

    test('the test mode: no late read to name', async () => {
      const x = await exportOf(schedule, {
        ...options(),
        checkpoints: 'check',
      });
      const r = await x.seek(1060);
      expect(r.status).toBe(200);
      expect(x.drops).toEqual([]);
    });
  });

  test('a read in a hook (a take that reads planned()): whole at the first seek, the same frame in every order, no drop', async () => {
    const options: Options = {
      hooks: (box, label, g) => ({
        render(data: Data) {
          if (data.text === 'Z') throw new UnsupportedError('No Z');
          label().textContent = data.text;
        },
        take: () => {
          const z = g.planned({}).dataChanges.some((c) => c.next.text === 'Z');
          return fromTo(
            box,
            { opacity: 0 },
            { opacity: z ? 0.8 : 0.2, duration: 100, ease: 'linear' }
          );
        },
      }),
    };
    const schedule = [
      ...cycle(100, 'B'),
      ...cycle(1000, 'C'),
      update(5000, { text: 'Z' }),
    ];
    const plans = await samePrefix(schedule, options, [250, 5500, 250, 1200]);
    expect(plans[0]!.whole).toBe(true);
    expect(plans[0]!.done).toBe(true);
  });

  test('a read in a bind (a function value in a take and in a custom action): whole at the first seek, the same frame in every order, no drop', async () => {
    const options: Options = {
      hooks: (box, label, g) => {
        const hasZ = () =>
          g
            .planned({ take: 100, takeout: 10 })
            .dataChanges.some((c) => c.next.text === 'Z');
        return {
          render(data: Data) {
            if (data.text === 'Z') throw new UnsupportedError('No Z');
            label().textContent = data.text;
          },
          take: () =>
            fromTo(
              box,
              { opacity: 0 },
              {
                opacity: () => (hasZ() ? 0.8 : 0.2),
                duration: 100,
                ease: 'linear',
              }
            ),
          actions: {
            flash: () =>
              to(box, {
                width: () => (hasZ() ? '20px' : '10px'),
                duration: 100,
                ease: 'linear',
              }),
            nothing: () => undefined,
          },
        };
      },
    };
    const schedule = [
      ...cycle(100, 'B'),
      custom(300),
      ...cycle(1000, 'C'),
      ...cycle(2000, 'D'),
      update(5000, { text: 'Z' }),
    ];
    const plans = await samePrefix(
      schedule,
      options,
      [250, 350, 5500, 250, 1200]
    );
    expect(plans[0]!.whole).toBe(true);
    expect(plans[0]!.done).toBe(true);
  });

  test('a failed setActionsSchedule() puts the read note back with the knowledge: a seek into a data change only #prepareFor renders, no drop', async () => {
    // X is replaced at 150 before the play: only #prepareFor renders it.
    let failing = false;
    const options = (): Options => ({
      hooks: (box, label, g) => ({
        render(data: Data) {
          label().textContent = data.text;
          if (data.text === 'X')
            box.dataset.read = String(g.planned({}).segments.length);
        },
        prepare: async (data: Data) => {
          if (failing && data.text === 'Fail')
            throw new Error('prepare failed');
          return undefined;
        },
      }),
    });
    for (const checkpoints of [undefined, 'check'] as const) {
      failing = false;
      const schedule = [
        update(100, { text: 'X' }),
        update(150, { text: 'Y' }),
        play(200),
      ];
      const x = await exportOf(schedule, { ...options(), checkpoints });
      expect((await x.seek(120)).status).toBe(200);
      failing = true;
      await expect(
        x.graphic.setActionsSchedule({
          schedule: [update(100, { text: 'Fail' })],
        })
      ).rejects.toThrow('prepare failed');
      expect((await x.seek(120)).status).toBe(200);
      expect((await x.seek(300)).status).toBe(200);
      expect((await x.seek(120)).status).toBe(200);
      expect(x.drops, `${checkpoints ?? 'normal'}`).toEqual([]);
    }
  });

  test('a removable key after a failed setActionsSchedule(): no candidate at or after 100, no drop, in normal and in the test mode', async () => {
    // Sol's round-5 probe: X's render sets rest(), every other render takes
    // it away; the failed set's take throws.
    for (const checkpoints of [undefined, 'check'] as const) {
      const x = await exportOf(
        [update(100, { text: 'X' }), update(150, { text: 'Y' }), play(200)],
        {
          checkpoints,
          hooks: (box, label, _g, own) => ({
            render(data: Data) {
              label().textContent = data.text;
              if (data.text === 'X') own.rest = () => set(box, { scale: 0.5 });
              else delete own.rest;
            },
            take: (_step: number, data: Data) => {
              if (data.text === 'Throw') throw new Error('take throws');
              return fromTo(
                box,
                { opacity: 0 },
                { opacity: 1, duration: 500, ease: 'linear' }
              );
            },
          }),
        }
      );
      expect((await x.seek(120)).status).toBe(200);
      await expect(
        x.graphic.setActionsSchedule({
          schedule: [update(10, { text: 'Throw' }), play(20)],
        })
      ).rejects.toThrow('take throws');
      for (const t of [120, 300, 160, 120]) {
        expect(
          (await x.seek(t)).status,
          `${checkpoints ?? 'normal'} ${t}`
        ).toBe(200);
      }
      expect(x.planned!.candidates.every((c) => c < 100)).toBe(true);
      expect(x.drops, `${checkpoints ?? 'normal'}`).toEqual([]);
    }
  });

  /**
   * A take with no other event in its span, eased by `ease`. The eases here
   * end at 1, as a track's must, and read the plan before it.
   */
  const easedTake = (read: (g: Graphic<D>) => number): Options => ({
    hooks: (box, label, g) => ({
      render(data: Data) {
        if (data.text === 'Z') throw new UnsupportedError('No Z');
        label().textContent = data.text;
      },
      take: () =>
        fromTo(
          box,
          { opacity: 0 },
          {
            opacity: 1,
            duration: 1000,
            ease: (t: number) => (t < 1 ? t * read(g) : 1),
          }
        ),
    }),
  });
  const zRead = (g: Graphic<D>) =>
    g.planned({}).dataChanges.some((c) => c.next.text === 'Z') ? 1 : 0.5;
  const easeSchedule = [
    ...cycle(100, 'B'),
    update(1500, { text: 'C' }),
    play(1600),
    stop(3000),
    update(5000, { text: 'Z' }),
    play(5100),
  ];

  test('a custom ease that reads the plan, on a take no other event spans (the final draw): equal to the reference, no drop, the test mode does not throw', async () => {
    for (const checkpoints of [undefined, 'check'] as const) {
      const ref = await exportOf(easeSchedule, {
        ...easedTake(zRead),
        planning: 'whole',
      });
      const x = await exportOf(easeSchedule, {
        ...easedTake(zRead),
        checkpoints,
      });
      for (const t of [1800, 5200, 1800, 250]) {
        const got = await x.seek(t);
        const want = await ref.seek(t);
        // The answer as the reference's: past the refused play, its
        // refusal (item 82).
        expect([got.status, got.message], `${t}`).toEqual([
          want.status,
          want.message,
        ]);
        expect(got.frame, `${checkpoints ?? 'normal'} ${t}`).toBe(want.frame);
      }
      expect(x.drops).toEqual([]);
      expect(x.planned!.whole).toBe(true);
    }
  });

  test('a formatter that reads the plan at a write: equal to the reference, no drop, the test mode does not throw', async () => {
    const options: Options = {
      hooks: (box, label, g) => {
        // A counter of its own: renders write the label.
        const counter = document.createElement('b');
        counter.textContent = '0';
        box.append(counter);
        return {
          render(data: Data) {
            if (data.text === 'Z') throw new UnsupportedError('No Z');
            label().textContent = data.text;
          },
          take: () =>
            timeline()
              .fromTo(
                box,
                { opacity: 0 },
                { opacity: 1, duration: 1000, ease: 'linear' }
              )
              .to(
                counter,
                {
                  text: {
                    from: 0,
                    to: 100,
                    format: (n: number) => String(Math.round(n * zRead(g))),
                  },
                  duration: 1000,
                  ease: 'linear',
                },
                0
              ),
        };
      },
    };
    for (const checkpoints of [undefined, 'check'] as const) {
      const ref = await exportOf(easeSchedule, {
        ...options,
        planning: 'whole',
      });
      const x = await exportOf(easeSchedule, { ...options, checkpoints });
      for (const t of [1800, 5200, 1800]) {
        const got = await x.seek(t);
        const want = await ref.seek(t);
        // The answer as the reference's: past the refused play, its
        // refusal (item 82).
        expect([got.status, got.message], `${t}`).toEqual([
          want.status,
          want.message,
        ]);
        expect(got.frame, `${checkpoints ?? 'normal'} ${t}`).toBe(want.frame);
      }
      expect(x.drops).toEqual([]);
    }
  });

  test('an ease sampled only in the writes around a render the walk skips: no drop, the test mode does not throw', async () => {
    // Opus's round-6 probe: rest() with a custom ease; the walk skips
    // Seed's render, the build performs it, and update() writes around it.
    const options: Options = {
      hooks: (box, label, g) => ({
        render(data: Data) {
          label().textContent = data.text;
        },
        rest: () =>
          to(box, {
            x: 100,
            duration: 5000,
            ease: (t: number) => (t < 1 ? t * zRead(g) : 1),
          }),
      }),
    };
    const schedule = [
      play(100),
      stop(500),
      update(1200, { text: 'Seed' }),
      update(3500, { text: 'B' }),
      play(4000),
    ];
    for (const checkpoints of [undefined, 'check'] as const) {
      const ref = await exportOf(schedule, { ...options, planning: 'whole' });
      const x = await exportOf(schedule, { ...options, checkpoints });
      for (const t of [3600, 1300, 4100]) {
        const got = await x.seek(t);
        expect(got.status).toBe(200);
        expect(got.frame, `${t}`).toBe((await ref.seek(t)).frame);
      }
      expect(x.drops).toEqual([]);
    }
  });

  test("an ease that reads the plan in a capture (B captures from an eased A) and in place()'s pre-write: seen in planning, whole at the first seek", async () => {
    // The loop runs under the custom action, which no action cuts short.
    const options: Options = {
      hooks: (box, label, g) => ({
        render(data: Data) {
          if (data.text === 'Z') throw new UnsupportedError('No Z');
          label().textContent = data.text;
        },
        whileOnAir: () =>
          to(box, {
            x: 100,
            duration: 1000,
            iterations: Infinity,
            ease: (t: number) => (t < 1 ? t * zRead(g) : 1),
          }),
        actions: {
          // Placed while the loop runs: it captures x, and place() writes
          // the sample of the entries before it.
          flash: () => to(box, { x: 300, duration: 200, ease: 'linear' }),
          nothing: () => undefined,
        },
      }),
    };
    const schedule = [
      ...cycle(100, 'B'),
      custom(400),
      ...cycle(2000, 'C'),
      update(5000, { text: 'Z' }),
    ];
    const plans = await samePrefix(
      schedule,
      options,
      [150, 450, 2200, 5500, 450]
    );
    expect(plans[0]!.whole).toBe(true);
  });

  test('a deterministic throw at E with a read: a seek before E answers 200, a repeated one too, and a seek past E throws, with no drop (item 151)', async () => {
    for (const checkpoints of [undefined, 'check'] as const) {
      const options: Options = {
        checkpoints,
        hooks: (box, label, g) => ({
          render(data: Data) {
            if (data.text === 'Boom') throw new Error('render of Boom');
            label().textContent = data.text;
            if (data.text === 'X')
              box.dataset.read = String(g.planned({}).segments.length);
          },
        }),
      };
      const x = await exportOf(
        [
          update(100, { text: 'X' }),
          update(150, { text: 'Y' }),
          play(200),
          stop(600),
          ...cycle(10_000, 'Boom'),
        ],
        options
      );
      for (let i = 0; i < 2; i++) {
        const r = await x.seek(120);
        expect(r.status, `${checkpoints ?? 'normal'} ${i}`).toBe(200);
      }
      const r = await x.seek(10_200);
      expect(r.status, `${checkpoints ?? 'normal'} past E`).toBe(500);
      expect(r.message).toContain('render of Boom');
      expect((await x.seek(120)).status).toBe(200);
      expect(x.drops).toEqual([]);
    }
  });
});

describe("planning in stretches: the journal's copy of an entry", () => {
  // X is replaced before the next segment: only #prepareFor renders it in
  // planning. Z is refused by its data alone, in the same check: the
  // fallback rolls the journal back, and its first round checks X again
  // only if the journal kept a copy of X's entry, not the entry #prepareFor
  // then marked checked in place.
  const schedule = [
    update(100, { text: 'B' }),
    play(200),
    stop(600),
    update(2000, { text: 'C' }),
    update(2100, { text: 'X' }),
    update(2150, { text: 'Z' }),
    update(2200, { text: 'Y' }),
    play(2300),
    stop(2700),
    update(4000, { text: 'W' }),
    play(4100),
    stop(4500),
  ];
  const seeks = [150, 2050, 2250, 2120, 2400, 2120];

  test("X's render sets rest(): the key seen in the walk's #prepareFor survives the fallback", async () => {
    const options: Options = {
      hooks: (box, label, _g, own) => ({
        render(data: Data) {
          if (data.text === 'Z') throw new UnsupportedError('No Z');
          label().textContent = data.text;
          if (data.text === 'X') own.rest = () => set(box, { scale: 0.5 });
          else delete own.rest;
        },
      }),
    };
    const x = await exportOf(schedule, options);
    const ref = await exportOf(schedule, { ...options, planning: 'whole' });
    for (const t of seeks) {
      expect(await x.seek(t), `${t}`).toEqual(await ref.seek(t));
    }
    expect(x.drops).toEqual([]);
  });

  test("X's render reads planned(): the read note seen in the walk's #prepareFor survives the fallback", async () => {
    const options: Options = {
      hooks: (box, label, g) => ({
        render(data: Data) {
          if (data.text === 'Z') throw new UnsupportedError('No Z');
          label().textContent = data.text;
          box.dataset.n =
            data.text === 'X' ? String(g.planned({}).dataChanges.length) : '-';
        },
      }),
    };
    const x = await exportOf(schedule, options);
    const ref = await exportOf(schedule, { ...options, planning: 'whole' });
    let past = false;
    for (const t of seeks) {
      expect(await x.seek(t), `${t}`).toEqual(await ref.seek(t));
      // Whole from the stretch that reaches X on.
      past ||= t >= 2250;
      expect(x.planned!.whole, `${t}`).toBe(past);
    }
    expect(x.drops).toEqual([]);
  });
});

describe('planning in stretches: a rest() or reset() key seen late', () => {
  /** K's render sets rest(), every other render takes it away. */
  const keyed = (
    keyText: string,
    extra: Options['hooks'] = () => ({})
  ): Options => ({
    hooks: (box, label, g, own) => ({
      render(data: Data) {
        label().textContent = data.text;
        if (data.text === keyText) own.rest = () => set(box, { scale: 0.5 });
        else delete own.rest;
      },
      ...extra(box, label, g, own),
    }),
  });
  const withoutCheckpoints = (options: Options): Options => ({
    ...options,
    hooks: (box, label, g, own) => ({
      ...options.hooks?.(box, label, g, own),
      checkpoints: false,
    }),
  });

  test('a key a render sets for data first shown in a later stretch: the candidates before it used, none after, frames as checkpoints: false', async () => {
    const schedule = [
      ...cycle(100, 'B'),
      ...cycle(1000, 'C'),
      ...cycle(2000, 'K'),
      ...cycle(3000, 'D'),
    ];
    const x = await exportOf(schedule, keyed('K'));
    const off = await exportOf(schedule, withoutCheckpoints(keyed('K')));
    for (const t of [150, 3200, 1200, 2700, 3200]) {
      expect((await x.seek(t)).frame, `${t}`).toBe((await off.seek(t)).frame);
    }
    expect(x.planned!.candidates).toEqual([100, 1000]);
    expect(x.drops).toEqual([]);
    // The seek to 3200 built from C at 1000, before the cut-off.
    expect(
      Math.min(...x.program!.core.entries.map((e) => e.at))
    ).toBeGreaterThanOrEqual(1000);
    await samePrefix(schedule, keyed('K'), [150, 3200, 1200, 2700]);
  });

  test('the same key set by data replaced before the next segment: the walk renders it at its own time and sees the key, no candidate from it on', async () => {
    // K is replaced at 1050 before the next segment. Until round 5 only
    // #prepareFor rendered it, and a new round planned from the load to the
    // end; the walk now performs it at its own time (on-air review, round 6),
    // sees the key there, and plans to the end with no candidate after it.
    const schedule = [
      ...cycle(100, 'B'),
      update(1000, { text: 'K' }),
      update(1050, { text: 'C' }),
      play(1100),
      stop(1500),
      ...cycle(2000, 'D'),
    ];
    const plans = await samePrefix(
      schedule,
      keyed('K'),
      [1020, 1200, 2200, 150]
    );
    expect(plans[0]!.done).toBe(true);
    expect(plans[0]!.rounds).toBe(1);
    expect(plans[0]!.candidates).toEqual([100]);
  });

  test("Astra's B/A case: the take is 10 ms over the load's data, as in the reference", async () => {
    // B's render sets rest(); the first stretch ends at the load's data at
    // 200, already checked, which #prepareFor's renders leave off the page.
    const options = keyed('B', (box, label) => ({
      take: () =>
        fromTo(
          box,
          { opacity: 0 },
          {
            opacity: 1,
            duration: label().textContent === 'Hello' ? 10 : 20,
            ease: 'linear',
          }
        ),
    }));
    const schedule = [
      update(100, { text: 'B' }),
      update(200, { text: 'Hello' }),
      play(300),
    ];
    await samePrefix(schedule, options, [150, 305, 150]);
    const x = await exportOf(schedule, options);
    await x.seek(150);
    expect((await x.seek(305)).frame).toContain('opacity: 0.5');
  });

  test("Sol's X/C retake case: the custom action is 10 ms long, as in the reference", async () => {
    const options = keyed('X', (box, label) => ({
      actions: {
        flash: () =>
          to(box, {
            scale: 2,
            duration: label().textContent === 'Hello' ? 10 : 20,
            ease: 'linear',
          }),
        nothing: () => undefined,
      },
    }));
    const schedule = [
      play(0),
      stop(100),
      update(200, { text: 'X' }),
      update(300, { text: 'C' }),
      play(400),
      update(600, { text: 'Hello', mode: 'b' }),
      custom(1700),
    ];
    await samePrefix(schedule, options, [550, 1705, 550]);
  });

  test('a take that sets rest() (documents §7): the frame depends on the seek order; the test mode names the take', async () => {
    const options: Options = {
      hooks: (box, label, _g, own) => ({
        render(data: Data) {
          label().textContent = data.text;
        },
        take: () => {
          own.rest = () => set(label(), { opacity: 0.25 });
          return fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 100, ease: 'linear' }
          );
        },
      }),
    };
    const schedule = [
      update(50, { text: 'B' }),
      play(100),
      stop(1000),
      update(1500, { text: 'C' }),
    ];
    const first = await exportOf(schedule, options);
    expect((await first.seek(10)).frame).toBe('div[]{-}|span[]{-}Hello');
    const order = await exportOf(schedule, options);
    await order.seek(1200);
    expect((await order.seek(10)).frame).toBe(
      'div[]{-}|span[]{opacity: 0.25}Hello'
    );
    const check = await exportOf(schedule, {
      ...options,
      checkpoints: 'check',
    });
    const r = await check.seek(1200);
    expect(r.status).toBe(500);
    expect(r.message).toContain(
      'take() of "tempo-test" added a rest() or reset() hook'
    );
  });
});

describe('planning in stretches: read windows and throws (review round 2)', () => {
  test("a render that throws by its data, found in a resumed stretch's #prepareFor: the first round throws at the same value, no drop", async () => {
    const options: Options = {
      hooks: (_box, label) => ({
        render(d: Data) {
          if (d.text === 'Boom') throw new Error('render of Boom');
          label().textContent = d.text;
        },
      }),
    };
    const schedule = [
      ...cycle(100, 'B'),
      ...cycle(1000, 'C'),
      update(2000, { text: 'Boom' }),
      update(2050, { text: 'Q' }),
      play(2100),
      stop(2500),
    ];
    const x = await exportOf(schedule, options);
    expect((await x.seek(150)).status).toBe(200);
    const r = await x.seek(2200);
    expect(r.status).toBe(500);
    expect(r.message).toContain('render of Boom');
    expect(x.drops).toEqual([]);
  });

  test('a reset() hook that reads the plan only after a skipped render (a contract break): one drop in a build from a candidate', async () => {
    let seen = false;
    const x = await exportOf(
      [...cycle(100, 'Seed'), ...cycle(1000, 'C'), ...cycle(2000, 'R')],
      {
        hooks: (_box, label, g, own) => ({
          render(data: Data) {
            if (data.text === 'Hello') seen = false;
            if (data.text === 'Seed') seen = true;
            label().textContent = data.text;
            if (data.text === 'R') {
              own.reset = () => {
                if (!seen) g.planned({});
              };
            } else delete own.reset;
          },
        }),
      }
    );
    for (const t of [4000, 50, 4000])
      expect((await x.seek(t)).status).toBe(200);
    expect(x.drops).toHaveLength(1);
  });

  test('a reset() hook that first reads the plan in a build: the test mode names the event', async () => {
    let read = false;
    const x = await exportOf([...cycle(100, 'B'), ...cycle(1000, 'C')], {
      checkpoints: 'check',
      hooks: (_box, _label, g) => ({
        reset() {
          if (read) g.planned({});
        },
      }),
      probe: (m) => {
        if (m.planned) read = true;
      },
    });
    const r = await x.seek(150);
    expect(r.status).toBe(500);
    expect(r.message).toContain('read graphic.planned()');
  });

  for (const checkpoints of [undefined, 'check'] as const) {
    test(`a read after the adapter's seek returned is outside the seek: not noted (${checkpoints ?? 'normal'})`, async () => {
      const options: Options = {
        checkpoints,
        hooks: (box) => ({
          take: (_step: number, data: Data) => {
            if (data.text === 'Boom') throw new Error('take Boom');
            return fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 500, ease: 'linear' }
            );
          },
        }),
      };
      const schedule = [
        ...cycle(100, 'B'),
        ...cycle(1000, 'C'),
        ...cycle(2000, 'Boom'),
      ];
      let armed = true;
      // eslint-disable-next-line prefer-const
      let x: Awaited<ReturnType<typeof exportOf>>;
      x = await exportOf(schedule, {
        ...options,
        probe: (m) => {
          if (m.planned && armed) {
            armed = false;
            // Two hops: past the adapter's seek, before the controller's
            // await resumes.
            queueMicrotask(() => queueMicrotask(() => x.graphic.planned({})));
          }
        },
      });
      expect((await x.seek(150)).status).toBe(200);
      expect(x.planned!.whole).toBe(false);
      expect((await x.seek(150)).status).toBe(200);
      expect(x.drops).toEqual([]);
    });
  }
});
