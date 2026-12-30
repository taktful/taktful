// taktful#148 item 367. A target that fails to draw (a custom drawer whose
// drawing throws) while export plans or builds stops the seek before the
// next reader if the failure stands. A write in which a draw failed is drawn
// once more, whole and in its order. A target that fails again is left
// failed until a retry or another write draws it successfully, or
// its drawFailure reports it repaired. A seek answers 500 while any target
// is left failed, so no seek answers 200 over a stale or half-painted
// picture. draw-errors-twin.test.ts tests that on graphics whose targets
// share canvases. Export logs the error once per schedule, when a seek
// reaches it.
import {
  createProgram,
  drawEachWrite,
  drawFailure,
  drawTarget,
  fromTo,
  TempoError,
  timeline,
  to,
  type Animation,
  type DrawInfo,
} from '@taktful/tempo';
import { UnsupportedError } from '@taktful/core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { TempoProbe } from '../src/tempo.ts';
import { flush, hosts, makeGraphic } from './support/harness.ts';
import { at, type O, type Step } from './support/probes.ts';

vi.setConfig({ testTimeout: 60_000 });

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('reportError', () => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
/** The lines export logs for a draw error it played on past. */
const reports = () =>
  logged.mock.calls
    .map((c: unknown[]) => String(c[0]))
    .filter((m: string) => m.includes('failed to draw'));

type Hooks = NonNullable<O['hooks']>;
interface Drawer {
  v: number;
  /** The value last drawn. */
  shown: number | undefined;
  /** The next draw fails. */
  armed: boolean;
  /** Whether a value can't be drawn. */
  bad: (v: number) => boolean;
}
/** A custom drawer; by default it throws below 0, as `ctx.arc()` does. */
const drawer = (each = false, v = 5): Drawer => {
  const d: Drawer = {
    v,
    shown: undefined,
    armed: false,
    bad: (x) => x < 0,
    [drawTarget]() {
      if (d.armed || d.bad(d.v)) {
        d.armed = false;
        throw new RangeError('radius');
      }
      d.shown = d.v;
    },
    ...(each && { [drawEachWrite]: true }),
  } as Drawer;
  return d;
};
const lin = (d: Drawer, from: number, to: number, duration = 400, more = {}) =>
  fromTo(d, { v: from }, { v: to, duration, ease: 'linear', ...more });
const fade = (box: Element, from: number, to: number) =>
  fromTo(
    box,
    { opacity: from },
    { opacity: to, duration: 400, ease: 'linear' }
  );
/** Fails in half of each iteration when it goes below 0. */
const loop = (d: Drawer, from = 10, to = -10) =>
  lin(d, from, to, 400, { iterations: Infinity });

/** What drawers paint on. `calls` counts their draws. */
interface Canvas {
  shown: unknown;
  calls: number;
}
const canvas = (): Canvas => ({ shown: 'initial', calls: 0 });
/** A drawer of its own on `on`: many may paint the same one. */
const painter = (
  on: Canvas,
  bad: (v: number) => boolean,
  { v = 7, each = false, partial = false } = {}
) => {
  const d = {
    v,
    [drawTarget]() {
      on.calls++;
      if (bad(d.v)) {
        // As a draw that clears its canvas before it throws.
        if (partial) on.shown = 'half';
        throw new RangeError('radius');
      }
      on.shown = d.v;
    },
    ...(each && { [drawEachWrite]: true as const }),
  };
  return d as unknown as Drawer;
};
const seven = (v: number) => v === 7;
/** The answers and pictures of the seeks. */
const answers = async (
  x: { seek: (t: number) => Promise<{ statusCode: number }> },
  on: Canvas,
  times: number[]
) => {
  const got: string[] = [];
  for (const t of times) {
    got.push(`${t}: ${(await x.seek(t)).statusCode} ${String(on.shown)}`);
  }
  return got;
};
/** The takeout alone uses a drawer. */
const onlyTakeout: Step[] = [
  [0, 'playAction'],
  [1000, 'stopAction'],
  [2000, 'playAction'],
];

const plannings: [string, Record<string, unknown>][] = [
  ['default planning', {}],
  ['whole planning', { v_tempoPlanning: 'whole' }],
  ['the test mode', { v_tempoCheckpoints: 'check' }],
];

const exported = async (
  hooks: Hooks,
  steps: Step[],
  characteristics: Record<string, unknown> = {},
  whileAnimating?: 'wait'
) => {
  const g = makeGraphic({
    hooks,
    ...(whileAnimating && { whileAnimating }),
    renderType: 'non-realtime',
    characteristics,
  });
  hosts.push(g.host);
  const load = await g.loaded;
  const schedule = () =>
    g.graphic.setActionsSchedule({
      schedule: steps.map(([t, type, params]) => at(t, type, params)),
    });
  if (load.statusCode === 200) await schedule();
  const seek = async (timestamp: number) =>
    (await g.graphic.goToTime({ timestamp })) as {
      statusCode: number;
      statusMessage?: string;
    };
  return { ...g, load, schedule, seek };
};

/** Has `ran` called as each function of `hooks` export runs too starts. */
const watch = (hooks: Record<string, unknown>, ran: () => void): void => {
  for (const [name, value] of Object.entries(hooks)) {
    if (name === 'actions') watch(value as Record<string, unknown>, ran);
    if (typeof value !== 'function' || name === 'marker') continue;
    hooks[name] = (...args: unknown[]) => {
      ran();
      const made: unknown = value(...args);
      if (name === 'update' && made)
        watch(made as Record<string, unknown>, ran);
      return made;
    };
  }
};

/**
 * Live, then every painted frame sought in export: 200 with live's page and
 * picture, or 500 exactly where live's drawer can't draw its value, or where planning
 * reaches an event whose code would run while it couldn't. `closed`: whether a
 * seek, `from` the last one, draws a drawer that is closed, left failed from
 * the first on.
 */
const equalsLive = async (
  hooks: (d: Drawer) => Hooks,
  steps: Step[],
  each: boolean,
  characteristics: Record<string, unknown>,
  closed: (t: number, from: number) => boolean = () => false,
  // Some walks have to run a later event before they can draw the frame.
  ahead: (t: number, first: boolean) => boolean = () => false
) => {
  const d = drawer(each);
  let blockedAt = Infinity;
  let own: unknown;
  const live = makeGraphic({
    hooks: (box, graphic, made) => {
      own = made;
      return hooks(d)(box, graphic, made);
    },
  });
  hosts.push(live.host);
  expect((await live.loaded).statusCode).toBe(200);
  watch(own as Record<string, unknown>, () => {
    if (d.bad(d.v)) blockedAt = Math.min(blockedAt, live.clock.now);
  });
  const frames: { t: number; page: string; v: number; bad: boolean }[] = [];
  const painted = (t: number) =>
    frames.push({ t, page: live.styles(), v: d.v, bad: d.bad(d.v) });
  const calls: Promise<{ statusCode: number } | undefined>[] = [];
  for (const [t, type, params] of steps) {
    await live.clock.advance(t, painted, { holdFrame: true });
    calls.push((live.graphic as any)[type](params ?? {}));
    await flush();
  }
  await live.clock.advance(3400, painted);
  await live.clock.advance(5000);
  for (const r of await Promise.all(calls)) {
    expect(r?.statusCode ?? 200).toBe(200);
  }

  const wrong: string[] = [];
  const check = async (
    name: string,
    x: { styles: () => string; seek: (t: number) => Promise<any> },
    own: Drawer,
    f: (typeof frames)[number],
    left: boolean,
    first: boolean
  ) => {
    const r = await x.seek(f.t);
    const got =
      r.statusCode === 200
        ? x.styles() !== f.page
          ? 'another page'
          : own.v !== f.v
            ? 'another value'
            : own.shown !== own.v && own.shown !== undefined
              ? 'a stale picture'
              : 'drawn'
        : `${r.statusCode} ${r.statusMessage}`;
    const blocked =
      blockedAt < Infinity &&
      (characteristics.v_tempoPlanning === 'whole' ||
        f.t >= blockedAt ||
        ahead(f.t, first));
    if (got !== (left || f.bad || blocked ? '500 draw: radius' : 'drawn')) {
      wrong.push(`${name} ${f.t}: ${got}`);
    }
  };
  const orders: [string, typeof frames][] = [
    ['forward', frames],
    ['backward', [...frames].reverse()],
    [
      'shuffled',
      frames
        .map((f, i) => [f, (i * 7919) % 61] as const)
        .sort((a, b) => a[1] - b[1])
        .map(([f]) => f),
    ],
  ];
  for (const [name, list] of orders) {
    const own = drawer(each);
    const x = await exported(hooks(own), steps, characteristics);
    let left = false;
    let from = 0;
    for (const f of list) {
      left ||= closed(f.t, from);
      await check(name, x, own, f, left, from === 0);
      from = f.t;
    }
  }
  for (const f of frames.filter((_, i) => i % 9 === 0)) {
    const own = drawer(each);
    const x = await exported(hooks(own), steps, characteristics);
    await check('fresh', x, own, f, closed(f.t, 0), true);
    x.host.remove();
  }
  expect(wrong).toEqual([]);
  return frames;
};

const inPlace: Step = [1500, 'updateAction', { data: { text: 'New' } }];
const steps: Step[] = [
  [10, 'playAction'],
  [1100, 'customAction', { id: 'flash' }],
  inPlace,
  [2500, 'stopAction'],
  [3000, 'playAction'],
];
const nothing = () => undefined;

/** A drawer that can't draw some of its values. */
const values: [
  string,
  (d: Drawer) => Hooks,
  Step[],
  ((t: number, first: boolean) => boolean)?,
][] = [
  ['a loop', (d) => () => ({ whileOnAir: () => loop(d) }), steps],
  [
    'a loop from a value it cannot draw',
    (d) => () => ({ whileOnAir: () => loop(d, -10, 10) }),
    steps,
    // The retake starts the next loop as part of measuring the update.
    (t) => t >= inPlace[0],
  ],
  [
    'a kept loop',
    (d) => () => ({
      whileOnAir: () => loop(d),
      update: () => ({ whileOnAir: 'keep' as const }),
    }),
    steps,
  ],
  [
    'a loop across a retake',
    (d) => () => ({ whileOnAir: () => loop(d) }),
    [
      [10, 'playAction'],
      [1100, 'updateAction', { data: { mode: 'b' } }],
      [2500, 'stopAction'],
    ],
  ],
  [
    'a take',
    (d) => (box) => ({
      take: () =>
        timeline()
          .add(fade(box, 0, 1), 0)
          .add(lin(d, -5, 5), 0),
    }),
    steps,
  ],
  [
    'a takeout',
    (d) => (box) => ({
      takeout: () =>
        timeline()
          .add(fade(box, 1, 0), 0)
          .add(lin(d, 5, -5), 0),
    }),
    steps,
  ],
  [
    'a custom action that holds a value it cannot draw',
    (d) => () => ({
      actions: { flash: () => lin(d, 5, -5, 100), nothing },
    }),
    steps,
  ],
  [
    'an in-place out()',
    (d) => () => ({
      update: () => ({
        out: () => lin(d, 5, -5, 200),
        in: () => lin(d, -5, 5, 200),
      }),
    }),
    steps,
    // The walk measures both halves together. With no drawer before
    // out(), even the first seek to an earlier frame reaches the update.
    (t, first) => first || t >= inPlace[0],
  ],
];

/** The next draw after the hook runs fails, each time it runs. */
const once: [string, (d: Drawer) => Hooks][] = [
  [
    'a take',
    (d) => (box) => ({
      take() {
        d.armed = true;
        return timeline()
          .add(fade(box, 0, 1), 0)
          .add(lin(d, 1, 5), 0);
      },
    }),
  ],
  [
    'a loop',
    (d) => () => ({
      whileOnAir() {
        d.armed = true;
        return loop(d, 1, 5);
      },
    }),
  ],
  [
    'a custom action',
    (d) => () => ({
      actions: {
        flash() {
          d.armed = true;
          return lin(d, 1, 5, 100);
        },
        nothing,
      },
    }),
  ],
  [
    'an in-place out()',
    (d) => () => ({
      update: () => ({
        out() {
          d.armed = true;
          return lin(d, 1, 5, 200, { fill: 'none' });
        },
      }),
    }),
  ],
  [
    'a takeout',
    (d) => (box) => ({
      takeout() {
        d.armed = true;
        return timeline()
          .add(fade(box, 1, 0), 0)
          .add(lin(d, 1, 5), 0);
      },
    }),
  ],
  [
    "a takeout, on the loop's target",
    (d) => (box) => ({
      whileOnAir: () => loop(d, 1, 5),
      takeout() {
        d.armed = true;
        return fade(box, 1, 0);
      },
    }),
  ],
  [
    'a render',
    (d) => () => ({
      whileOnAir: () => loop(d, 1, 5),
      render() {
        d.armed = true;
      },
    }),
  ],
];

describe.each(plannings)('%s', (planning, characteristics) => {
  const whole = planning === 'whole planning';
  const checked = planning === 'the test mode';
  describe.each([
    ['drawn when changed', false],
    ['drawn after every write', true],
  ])('%s', (_, each) => {
    test.each(values)(
      'cannot draw some values: %s',
      async (_, hooks, list, ahead) => {
        const frames = await equalsLive(
          hooks,
          list,
          each,
          characteristics,
          undefined,
          ahead
        );
        expect(frames.some((f) => f.bad)).toBe(true);
      }
    );

    test.each(once)('fails once: %s', async (_, hooks) => {
      await equalsLive(hooks, steps, each, characteristics);
    });
  });

  describe('a future action reads one canvas and can animate another', () => {
    test.each([
      ['first frame with a plan read', true, [300]],
      ['seek back', false, [1600, 300]],
      ['retry the first frame', true, [300, 300]],
    ] as const)('%s', async (_, planned, times) => {
      for (const role of ['healthy', 'faulty', 'twin']) {
        const a = document.createElement('canvas');
        const b = document.createElement('canvas');
        a.width = 10;
        b.width = 42;
        const reads: number[] = [];
        let failures = 0;
        const d = {
          v: 10,
          [drawTarget]() {
            const fail =
              role !== 'healthy' &&
              d.v === 60 &&
              (times.length === 1 || failures++ < 2);
            if (!fail || role === 'twin') a.width = d.v;
            if (fail) throw new Error('width');
          },
        };
        const other = {
          v: 7,
          [drawTarget]() {
            b.width = other.v;
          },
        };
        const x = await exported(
          (box, graphic) => {
            box.append(a, b);
            return {
              take: () => {
                if (planned) graphic.planned({});
              },
              whileOnAir: () =>
                fromTo(
                  d,
                  { v: 10 },
                  {
                    v: 110,
                    duration: 2000,
                    iterations: Infinity,
                    ease: 'linear',
                  }
                ),
              actions: {
                flash() {
                  reads.push(a.width);
                  if (a.width !== 60) return to(other, { v: 5, duration: 200 });
                  return undefined;
                },
                nothing,
              },
            };
          },
          [
            [0, 'playAction'],
            [1000, 'customAction', { id: 'flash' }],
            [1500, 'customAction', { id: 'nothing' }],
          ],
          characteristics
        );
        for (const [i, t] of times.entries()) {
          const result = await x.seek(t);
          if (i === 0 && role !== 'healthy') {
            expect(result).toMatchObject({
              statusCode: 500,
              statusMessage: 'draw: width',
            });
            expect(reads).toEqual([]);
            expect(b.width).toBe(42);
          } else {
            expect(result.statusCode).toBe(200);
            expect([a.width, b.width]).toEqual([t === 300 ? 25 : 90, 42]);
            if (planned || whole || t === 1600) expect(reads).toContain(60);
            expect(reads.every((width) => width === 60)).toBe(true);
          }
        }
      }
    });
  });

  test('a pre-bind draw fails before a function value can read the page', async () => {
    let armed = false;
    let width = 10;
    const reads: number[] = [];
    const d = {
      v: 10,
      [drawEachWrite]: true as const,
      [drawTarget]() {
        if (armed) throw new Error('pre-bind');
        width = d.v;
      },
    };
    const other = { v: 7 };
    const x = await exported(
      () => ({
        whileOnAir: () =>
          fromTo(
            d,
            { v: 10 },
            { v: 110, duration: 2000, iterations: Infinity, ease: 'linear' }
          ),
        actions: {
          nothing,
          flash() {
            armed = true;
            return to(other, {
              v: () => {
                reads.push(width);
                return width;
              },
              duration: 200,
            });
          },
        },
      }),
      [
        [0, 'playAction'],
        [1000, 'customAction', { id: 'flash' }],
      ],
      characteristics
    );
    expect(await x.seek(1300)).toMatchObject({
      statusCode: 500,
      statusMessage: 'draw: pre-bind',
    });
    expect(width).toBe(60);
    expect(reads).toEqual([]);
  });

  test('an author can repair the canvas between seeks before the next reader', async () => {
    let failure: Error | undefined;
    let picture = 7;
    let broken = true;
    const reads: number[] = [];
    const d = {
      v: 7,
      get [drawFailure]() {
        return failure;
      },
      [drawTarget]() {
        if (broken && d.v === 7) {
          picture = -1;
          failure = new Error('lost');
          throw failure;
        }
        picture = d.v;
        failure = undefined;
      },
    };
    const x = await exported(
      () => ({
        takeout: () =>
          fromTo(d, { v: 1 }, { v: 5, duration: 400, ease: 'linear' }),
        take: () => {
          reads.push(picture);
        },
      }),
      onlyTakeout,
      characteristics
    );
    expect((await x.seek(1200)).statusCode).toBe(200);
    expect(picture).toBe(3);
    expect(await x.seek(900)).toMatchObject({
      statusCode: 500,
      statusMessage: 'draw: lost',
    });
    expect(picture).toBe(-1);
    reads.length = 0;
    expect((await x.seek(1200)).statusCode).toBe(500);
    expect(reads).toEqual([]);
    broken = false;
    picture = d.v;
    failure = undefined;
    expect((await x.seek(1200)).statusCode).toBe(200);
    expect(reads[0]).toBe(7);
    expect(picture).toBe(3);
  });

  // The item's own case.
  test('a takeout whose placing fails to draw plays on, and logs once', async () => {
    const d = drawer(true);
    const x = await exported(
      (box) => ({
        whileOnAir: () => loop(d, 1, 5),
        takeout() {
          d.armed = true;
          return fade(box, 1, 0);
        },
      }),
      [
        [0, 'playAction'],
        [1000, 'stopAction'],
        [2000, 'playAction'],
      ],
      characteristics
    );
    const counts: string[] = [];
    const seeks = async () => {
      for (const t of [500, 999, 1000, 1200, 2300, 500, 1200]) {
        const r = await x.seek(t);
        counts.push(`${t}:${r.statusCode}/${reports().length}`);
        if (t === 1200) expect(x.styles()).toContain('opacity: 0.5');
      }
    };
    await seeks();
    expect(counts.splice(0)).toEqual([
      '500:200/0',
      '999:200/0',
      '1000:200/1',
      '1200:200/1',
      '2300:200/1',
      '500:200/1',
      '1200:200/1',
    ]);
    expect(reports()[0]).toContain('failed to draw at 1000 ms');
    expect(logged.mock.calls[0]![1]).toMatchObject({
      code: 'draw',
      cause: { message: 'radius' },
    });
    // Again for a new schedule, which first draws the last time sought.
    await x.seek(500);
    await x.schedule();
    await seeks();
    expect(counts.map((c) => c.split('/')[1]).join('')).toBe('1122222');
  });

  test('several targets that fail in one final draw', async () => {
    const a = drawer();
    const b = drawer();
    const x = await exported(
      () => ({
        take() {
          a.armed = b.armed = true;
          return timeline()
            .add(lin(a, 1, 5), 0)
            .add(lin(b, 1, 5), 0);
        },
      }),
      [[0, 'playAction']],
      characteristics
    );
    expect((await x.seek(200)).statusCode).toBe(200);
    expect([a.shown, b.shown]).toEqual([3, 3]);
    // Drawn as the write is drawn once more: logged all the same, once for
    // the message.
    expect(reports()).toHaveLength(1);
    expect(reports()[0]).toContain('failed to draw at 200 ms');
  });

  // Bound only by the takeout: after a seek back, by nothing. Its baseline
  // is what it shows there. The answer depends on what this graphic has drawn.
  // Once the fault clears, retrying the put-back draws the baseline even
  // with no binding. The next hook can safely read it.
  test('a target put back that cannot be drawn: no stale picture, and 500 on a first seek past the takeout, whose reset draws it', async () => {
    const make = async (bad: () => (v: number) => boolean) => {
      const on = canvas();
      const d = painter(on, (v) => bad()(v));
      const x = await exported(
        () => ({ takeout: () => lin(d, 1, 5) }),
        onlyTakeout,
        characteristics
      );
      return { x, on };
    };
    let bad: (v: number) => boolean = seven;
    const { x, on } = await make(() => bad);
    expect(await answers(x, on, [1200, 900, 900, 1200, 2300, 900])).toEqual([
      '1200: 200 3',
      '900: 500 3',
      '900: 500 3',
      '1200: 500 3',
      '2300: 500 3',
      '900: 500 3',
    ]);
    bad = () => false;
    expect(await answers(x, on, [900, 1200, 900])).toEqual([
      '900: 200 7',
      '1200: 200 3',
      '900: 200 7',
    ]);
    bad = seven;
    // Before the takeout nothing draws it. After it the reset does, on the
    // first seek too (item 402).
    const early = await make(() => bad);
    expect(await answers(early.x, early.on, [900])).toEqual([
      '900: 200 initial',
    ]);
    expect(early.on.calls).toBe(0);
    for (const t of [1500, 2300]) {
      const fresh = await make(() => bad);
      expect(await answers(fresh.x, fresh.on, [t])).toEqual([
        `${t}: 500 initial`,
      ]);
    }
  });

  test('a shared output recovers before the second drawer starts', async () => {
    let lost = false;
    const output = canvas();
    const make = (name: string) => ({
      v: 10,
      get [drawFailure]() {
        return lost ? new Error('output lost') : undefined;
      },
      [drawTarget]() {
        if (lost) throw new Error('output lost');
        output.shown = name + this.v;
      },
    });
    const a = make('a');
    const b = make('b');
    const x = await exported(
      () => ({
        take: () =>
          timeline()
            .add(
              fromTo(a, { v: 10 }, { v: 110, duration: 500, ease: 'linear' }),
              0
            )
            .add(to(b, { v: 120, duration: 500, ease: 'linear' }), 600),
      }),
      [[0, 'playAction']],
      characteristics
    );
    lost = true;
    expect(await x.seek(300)).toMatchObject({
      statusCode: 500,
      statusMessage: 'draw: output lost',
    });
    lost = false;
    // Only its drawFailure had b drawn. Retry it before a, so a still
    // shows at 300. Seeking back from 1000 puts b back at its own value.
    expect(await answers(x, output, [300, 1000, 1000, 300])).toEqual([
      '300: 200 a70',
      '1000: 200 b98',
      '1000: 200 b98',
      '300: 200 b10',
    ]);
    await x.schedule();
    expect(await answers(x, output, [1000])).toEqual(['1000: 200 b98']);
  });

  test('the put-back pass retries both layers in order, even when unbound', async () => {
    const on = canvas();
    let broken = true;
    // The each-write target paints last while bound but first when put back.
    const back = painter(on, (v) => broken && seven(v), {
      partial: true,
      each: true,
    });
    const front = painter(on, () => false, { v: 8 });
    const reads: unknown[] = [];
    const x = await exported(
      () => ({
        take: () => {
          reads.push(on.shown);
          return undefined;
        },
        takeout: () =>
          timeline()
            .add(lin(front, 10, 20), 0)
            .add(lin(back, 1, 5), 0),
      }),
      onlyTakeout,
      characteristics
    );
    expect(await answers(x, on, [1200, 900])).toEqual([
      '1200: 200 3',
      '900: 500 8',
    ]);
    reads.length = 0;
    broken = false;
    // Retrying only the failed background would leave 7 over the 8.
    expect(await answers(x, on, [900, 1200])).toEqual([
      '900: 200 8',
      '1200: 200 3',
    ]);
    expect(reads[0]).toBe(8);
  });

  // Planning ahead of the frame draws nothing. Whole planning draws it for the
  // second action's hook, so the first seek finds another picture than the
  // one before the action, and the first hook may read it.
  test('a target drawn while planning, that cannot be put back', async () => {
    const on = canvas();
    const d = painter(on, seven);
    const x = await exported(
      () => ({ actions: { flash: () => lin(d, 1, 5), nothing } }),
      [
        [0, 'playAction'],
        [1000, 'customAction', { id: 'flash' }],
        [1200, 'customAction', { id: 'nothing' }],
      ],
      characteristics
    );
    expect(await answers(x, on, [500, 1100])).toEqual(
      whole
        ? ['500: 500 5', '1100: 500 5']
        : ['500: 200 initial', '1100: 200 2']
    );
  });

  test.each([
    ['forward', [1200, 1500, 2300]],
    ['backward', [1200, 900, 900]],
  ])('a put-back that fails once, %s: drawn once more', async (_, times) => {
    const on = canvas();
    let failures = 1;
    const d = painter(on, (v) => v === 7 && failures-- > 0);
    const x = await exported(
      () => ({ takeout: () => lin(d, 1, 5) }),
      onlyTakeout,
      characteristics
    );
    expect(await answers(x, on, times)).toEqual([
      '1200: 200 3',
      `${times[1]}: 200 7`,
      `${times[2]}: 200 7`,
    ]);
    expect(failures).toBeLessThan(1);
    expect(reports()).toHaveLength(1);
  });

  describe.each([
    ['drawn when changed', false],
    ['drawn after every write', true],
  ])('no draw of it ever succeeded: %s', (_, each) => {
    const make = async (bad: (v: number) => boolean, partial: boolean) => {
      const on = canvas();
      const d = painter(on, bad, { each, partial });
      const x = await exported(
        () => ({ takeout: () => lin(d, 1, 5) }),
        onlyTakeout,
        characteristics
      );
      return { x, on };
    };

    test('and never can: an error from its first draw on, also when a first seek past the takeout draws only the reset', async () => {
      const { x, on } = await make(() => true, false);
      expect(await answers(x, on, [500, 999])).toEqual([
        '500: 200 initial',
        '999: 200 initial',
      ]);
      expect(on.calls).toBe(0);
      // The same at every seek, also before the takeout: whether it painted
      // before it threw can't be told.
      for (const t of [1200, 2300, 900, 900, 1500, 500]) {
        expect([t, (await x.seek(t)).statusCode]).toEqual([t, 500]);
      }
      const fresh = await make(() => true, false);
      expect(await answers(fresh.x, fresh.on, [2300])).toEqual([
        '2300: 500 initial',
      ]);
    });

    test('and it half-paints: never 200 over that', async () => {
      const { x, on } = await make(() => true, true);
      expect(await answers(x, on, [1200, 900, 900, 2300])).toEqual([
        '1200: 500 half',
        '900: 500 half',
        '900: 500 half',
        '2300: 500 half',
      ]);
    });

    test('and its put-back fails once: drawn once more', async () => {
      let first = true;
      const { x, on } = await make((v) => {
        if (v !== 7) return true;
        const fails = first;
        first = false;
        return fails;
      }, true);
      expect(await answers(x, on, [1200, 900, 900])).toEqual([
        '1200: 500 half',
        '900: 200 7',
        '900: 200 7',
      ]);
    });
  });

  // Whole planning draws its held value for the takeout's hook.
  test('never drawable, first bound by a custom action: from there on', async () => {
    const on = canvas();
    const d = painter(on, () => true);
    const x = await exported(
      () => ({ actions: { flash: () => lin(d, 1, 5), nothing } }),
      [
        [0, 'playAction'],
        [1100, 'customAction', { id: 'flash' }],
        [2500, 'stopAction'],
      ],
      characteristics
    );
    expect(await answers(x, on, [500, 1300, 2700])).toEqual([
      `500: ${whole ? 500 : 200} initial`,
      '1300: 500 initial',
      '2700: 500 initial',
    ]);
  });

  test('one that returns where it has nothing to draw: an error from the action on', async () => {
    const on = canvas();
    const d = painter(on, (v) => v !== 7);
    const x = await exported(
      () => ({ actions: { flash: () => lin(d, 1, 5), nothing } }),
      [
        [0, 'playAction'],
        [1100, 'customAction', { id: 'flash' }],
        [2500, 'stopAction'],
      ],
      characteristics
    );
    for (const [t, want] of [
      [500, whole ? 500 : 200],
      [1300, 500],
      // Held off air too, until the next take.
      [2700, 500],
      [500, whole ? 500 : 200],
    ] as const) {
      expect([t, (await x.seek(t)).statusCode]).toEqual([t, want]);
    }
  });

  // Bound from the takeout at 1000, and drawn once: it shows the time of
  // that draw until the next. A seek that changes nothing it shows is none.
  test('one that paints the time, back before its first binding', async () => {
    let shown = 'setup';
    const d = {
      v: 7,
      [drawEachWrite]: true as const,
      [drawTarget]: ({ time }: DrawInfo) => void (shown = `${d.v} at ${time}`),
    };
    const x = await exported(
      () => ({ takeout: () => lin(d as unknown as Drawer, 1, 5) }),
      onlyTakeout,
      characteristics
    );
    const got: string[] = [];
    for (const t of [800, 1200, 900, 800, 850]) {
      await x.seek(t);
      got.push(shown);
    }
    expect(got).toEqual([
      'setup',
      '3 at 1200',
      '7 at 900',
      '7 at 900',
      '7 at 900',
    ]);
  });

  // The takeout alone binds it: it is drawn again before that too.
  test.each([
    ['the canvas it draws on', true, false],
    ['the canvas it draws on, drawn after every write', true, true],
    ['itself only', false, false],
  ])(
    'a picture lost between seeks, as the drawFailure says of %s',
    async (_, onCanvas, each) => {
      let failure: Error | undefined;
      const on = canvas();
      let d: Drawer | undefined;
      const x = await exported(
        (box) => {
          if (!d) {
            d = painter(on, () => false, { each });
            const paint = d[drawTarget as never] as () => void;
            Object.assign(d, {
              [drawTarget]() {
                failure = undefined;
                paint();
              },
            });
            const lost = { get: () => failure };
            Object.defineProperty(d, drawFailure, lost);
            if (onCanvas) {
              const own = box.ownerDocument.createElement('canvas');
              box.append(own);
              Object.defineProperty(own, drawFailure, lost);
            }
          }
          return { takeout: () => lin(d!, 1, 5) };
        },
        onlyTakeout,
        characteristics
      );
      const lose = () => {
        failure = new Error('context lost');
        on.shown = 'lost';
      };
      expect(await answers(x, on, [1200, 900])).toEqual([
        '1200: 200 3',
        '900: 200 7',
      ]);
      lose();
      expect(await answers(x, on, [900])).toEqual(['900: 200 7']);
      lose();
      expect(await answers(x, on, [500, 1200])).toEqual([
        '500: 200 7',
        '1200: 200 3',
      ]);
    }
  );

  // Nothing tells whether a new drawer paints what the failed one left, so
  // the failed one keeps every later seek at 500. A drawer that returns where
  // it can't paint doesn't fail: the 'returns' tests are the way out.
  describe('a target its hook makes anew', () => {
    /**
     * Closes the drawer as render() makes the next one, on new text. A closed
     * one throws, or it `returns`.
     */
    const bitmaps = (shown: Drawer, returns: boolean) => {
      // What all its drawers paint on.
      const on = {
        calls: 0,
        set shown(v: number) {
          shown.v = shown.shown = v;
        },
      };
      let text: unknown;
      let closed = { it: false };
      const its = {
        d: undefined as unknown as Drawer,
        render(data: { text?: unknown }) {
          if (text === data.text) return;
          text = data.text;
          closed.it = true;
          const mine = (closed = { it: false });
          const d = painter(on, () => mine.it, { v: 0 });
          const paint = d[drawTarget as never] as () => void;
          its.d = Object.assign(d, {
            [drawTarget]: () => void ((mine.it && returns) || paint()),
          });
        },
      };
      return its;
    };
    /** The answers, forward and backward, and each on a fresh graphic. */
    const orders = async (
      make: () => Promise<{
        x: { seek: (t: number) => Promise<{ statusCode: number }> };
        on: Canvas;
      }>,
      wanted: [number, string][],
      /** Backward. Default: the same answers. */
      back = [...wanted].reverse()
    ) => {
      const check = async (list: [number, string][]) => {
        const { x, on } = await make();
        const got = await answers(
          x,
          on,
          list.map(([t]) => t)
        );
        // A seek that fails leaves whatever was drawn last.
        expect(got.map((a) => a.replace(/ 500 .*/, ' 500'))).toEqual(
          list.map(([t, a]) => `${t}: ${a}`)
        );
      };
      await check(wanted);
      await check(back);
      for (const one of wanted) await check([one]);
    };
    const all500 = (times: number[]) =>
      times.map((t): [number, string] => [t, '500']);

    // The first take's drawer fails as the takeout's rest puts it back. Whole
    // planning runs past the end of the schedule before the first seek.
    test('its baseline cannot be drawn: 500 once it is put back', async () => {
      const make = async () => {
        const on = canvas();
        const x = await exported(
          (box) => ({
            take: () =>
              lin(
                painter(on, (v) => v < 0, { v: -1 }),
                1,
                5
              ),
            takeout: () => fade(box, 1, 0),
          }),
          [...onlyTakeout, [3000, 'stopAction'], [4000, 'playAction']],
          characteristics
        );
        return { x, on };
      };
      await orders(
        make,
        [
          [500, whole ? '500' : '200 5'],
          // The test mode builds from the load.
          [1200, whole || checked ? '500' : '200 5'],
          ...all500([1500, 2200, 2700, 3700, 4300]),
        ],
        all500([4300, 3700, 2700, 2200, 1500, 1200, 500])
      );
    });

    describe.each([
      ['throws', false],
      ['returns', true],
    ])('a bitmap render() closes as it makes the next %s', (_, returns) => {
      test('the loop animates it', async () => {
        await equalsLive(
          (shown) => (box) => {
            const its = bitmaps(shown, returns);
            return {
              render: its.render,
              whileOnAir: () => loop(its.d, 1, 5),
              takeout: () => fade(box, 1, 0),
            };
          },
          [
            [10, 'playAction'],
            [2500, 'updateAction', { data: { text: 'New' } }],
            [4500, 'stopAction'],
          ],
          false,
          characteristics,
          // Whole planning has closed it before the first seek.
          (t) => !returns && (whole || t >= 2500)
        );
      });

      // Two hooks animate it: the build's loop makes the next one long before
      // the update runs again, and the plan's placements of it are gone.
      test('the loop and an in-place update animate it', async () => {
        await equalsLive(
          (shown) => (box) => {
            const its = bitmaps(shown, returns);
            return {
              render: its.render,
              whileOnAir: () => loop(its.d, 1, 5),
              update: () => ({
                out: () => lin(its.d, 5, 1, 200),
                in: () => lin(its.d, 1, 5, 200),
              }),
              takeout: () => fade(box, 1, 0),
            };
          },
          [
            [10, 'playAction'],
            [1000, 'updateAction', { data: { text: 'Mid' } }],
            [2500, 'updateAction', { data: { text: 'New' } }],
            [4500, 'stopAction'],
          ],
          false,
          characteristics,
          // Whole planning has closed it before the first seek. By default the
          // planning runs the update to its end: its first half animates the
          // one it closes, drawn after that. So does a seek back over it.
          (t, from) =>
            !returns &&
            (whole ||
              (checked
                ? t >= 1000
                : [1000, 2500].some(
                    (at) => t < at + 200 && (t >= at || from >= at)
                  )))
        );
      });

      // The action's animation still holds the first one after the update.
      test('the loop and a custom action animate it', async () => {
        const make = async () => {
          const on = canvas();
          const x = await exported(
            (box) => {
              const shown = {
                set shown(v: number) {
                  on.shown = v;
                },
              };
              const its = bitmaps(shown as Drawer, returns);
              return {
                render: its.render,
                whileOnAir: () => loop(its.d, 1, 5),
                actions: {
                  flash: () => lin(its.d, 8, 9, 400, { fill: 'none' }),
                  nothing,
                },
                takeout: () => fade(box, 1, 0),
              };
            },
            [
              [0, 'playAction'],
              [1000, 'customAction', { id: 'flash' }],
              [2500, 'updateAction', { data: { text: 'New' } }],
              [6000, 'stopAction'],
            ],
            characteristics
          );
          return { x, on };
        };
        await orders(
          make,
          returns
            ? [
                [100, '200 2'],
                [800, '200 1'],
                [1100, '200 8.25'],
                [2200, '200 3'],
                [2600, '200 3'],
                [3200, '200 2'],
                [3700, '200 3'],
              ]
            : [
                ...(whole
                  ? all500([100, 800, 1100, 2200])
                  : ([
                      [100, '200 2'],
                      [800, '200 1'],
                      [1100, '200 8.25'],
                      [2200, '200 3'],
                    ] as [number, string][])),
                ...all500([2600, 3200, 3700]),
              ],
          returns ? undefined : all500([3700, 3200, 2600, 2200, 1100, 800, 100])
        );
      });
    });

    describe('one of the two its takeout makes', () => {
      const two = async (
        hooks: (a: () => Drawer, b: () => Drawer) => Animation,
        bad: (v: number) => boolean = seven
      ) => {
        const a = canvas();
        const b = canvas();
        const x = await exported(
          () => ({
            takeout: () =>
              hooks(
                () => painter(a, bad, { partial: true }),
                () => painter(b, () => false)
              ),
          }),
          onlyTakeout,
          characteristics
        );
        const seek = async (t: number) => [
          t,
          (await x.seek(t)).statusCode,
          a.shown,
          b.shown,
        ];
        return { a, b, seek };
      };

      // Once a fails on the way back, the next takeout never starts.
      // Neither canvas gets another draw.
      test('the other is drawn first: 500 from the failure on', async () => {
        const { seek } = await two((a, b) =>
          timeline()
            .add(to(a(), { v: 5, duration: 400, ease: 'linear' }), 150)
            .add(lin(b(), 1, 5), 0)
        );
        for (const want of [
          [1200, 200, 6.75, 3],
          [900, 500, 'half', 7],
          [1050, 500, 'half', 7],
          [1050, 500, 'half', 7],
          [1200, 500, 'half', 7],
        ]) {
          expect(await seek(want[0] as number)).toEqual(want);
        }
      });

      test.each([
        ['before', 'stays the same'],
        ['after', 'stays the same'],
        ['before', 'is made anew'],
        ['after', 'is made anew'],
      ])('the other, %s it, %s: the same', async (place, other) => {
        let one: Drawer | undefined;
        const { a, seek } = await two((makeA, makeB) => {
          const mine = lin(makeA(), 1, 5);
          const its = lin(
            other === 'is made anew' ? makeB() : (one ??= makeB()),
            1,
            5
          );
          return place === 'before'
            ? timeline().add(its, 0).add(mine, 0)
            : timeline().add(mine, 0).add(its, 0);
        });
        const calls: number[] = [];
        for (let i = 0; i < 5; i++) {
          a.calls = 0;
          expect(await seek(1200)).toEqual(
            i ? [1200, 500, 'half', 7] : [1200, 200, 3, 3]
          );
          expect(await seek(900)).toEqual([900, 500, 'half', 7]);
          calls.push(a.calls);
        }
        expect(new Set(calls.slice(1)).size).toBe(1);
      });

      test('and it can never be drawn: 500, and no more draws each time', async () => {
        const { a, seek } = await two(
          (a, b) =>
            timeline()
              .add(lin(a(), 1, 5), 0)
              .add(lin(b(), 1, 5), 0),
          () => true
        );
        const calls: number[] = [];
        for (let i = 0; i < 5; i++) {
          a.calls = 0;
          expect(await seek(1200)).toEqual([1200, 500, 'half', i ? 7 : 3]);
          expect(await seek(900)).toEqual([900, 500, 'half', 7]);
          calls.push(a.calls);
        }
        expect(new Set(calls.slice(1)).size).toBe(1);
      });
    });

    // From 1050 on the failed one could be drawn, over what the new one shows.
    test('one that could be drawn later does not cover the new one', async () => {
      const a = canvas();
      const b = canvas();
      const mine = () => {
        const d = {
          v: 7,
          [drawTarget]({ time }: DrawInfo) {
            if (d.v === 7 && time < 1050) {
              a.shown = 'half';
              throw new RangeError('radius');
            }
            a.shown = d.v;
          },
        };
        return d as unknown as Drawer;
      };
      const x = await exported(
        () => ({
          takeout: () =>
            timeline()
              .add(lin(mine(), 1, 5), 0)
              .add(
                to(
                  painter(b, () => false),
                  { v: 5, duration: 400, ease: 'linear' }
                ),
                150
              ),
        }),
        onlyTakeout,
        characteristics
      );
      const got: unknown[] = [];
      for (const t of [1200, 900, 1050, 1050]) {
        got.push([t, (await x.seek(t)).statusCode, a.shown, b.shown]);
      }
      expect(got).toEqual([
        [1200, 200, 3, 6.75],
        [900, 500, 'half', 7],
        [1050, 500, 'half', 7],
        [1050, 500, 'half', 7],
      ]);
    });

    test.each([
      ['in the same order', false],
      ['in another order', true],
    ])(
      'beside one that fails once, %s: 500 once put back',
      async (_, reorder) => {
        const a = canvas();
        const b = canvas();
        let passing = 1;
        const x = await exported(
          () => ({
            update: (_, next) => ({
              in() {
                const mine = to(painter(a, seven, { partial: true }), {
                  v: 5,
                  duration: 400,
                  ease: 'linear',
                });
                const other = lin(
                  painter(b, (v) => v === 1.5 && passing-- > 0),
                  1,
                  5
                );
                return reorder && next.text === 'first'
                  ? timeline().add(other, 0).add(mine, 150)
                  : timeline().add(mine, 150).add(other, 0);
              },
            }),
          }),
          [
            [0, 'playAction'],
            [500, 'updateAction', { data: { text: 'first' } }],
            [1000, 'updateAction', { data: { text: 'second' } }],
            [2000, 'stopAction'],
          ],
          characteristics
        );
        const got: unknown[] = [];
        for (const t of [1200, 550, 550]) {
          got.push([t, (await x.seek(t)).statusCode, a.shown, b.shown]);
        }
        // The failed put-back stops the seek before the draw of 1.5.
        expect(passing).toBe(1);
        expect(got).toEqual([
          // Drawn once put back: for the second update by the others.
          whole || checked ? [1200, 500, 'half', 7] : [1200, 200, 6.75, 3],
          [550, 500, 'half', 7],
          [550, 500, 'half', 7],
        ]);
      }
    );

    // Two runs of it. The second draws the first one's drawer put back.
    test('by a custom action, twice: 500 once it is put back', async () => {
      const make = async () => {
        const on = canvas();
        const x = await exported(
          () => ({
            actions: { flash: () => lin(painter(on, seven), 1, 5), nothing },
          }),
          [
            [0, 'playAction'],
            [500, 'customAction', { id: 'flash' }],
            [1500, 'customAction', { id: 'flash' }],
            [2500, 'stopAction'],
          ],
          characteristics
        );
        return { x, on };
      };
      const before: [number, string][] = [
        [700, '200 3'],
        [800, '200 4'],
      ];
      await orders(
        make,
        whole
          ? all500([700, 800, 1700])
          : [...before, [1700, checked ? '500' : '200 3']],
        [
          whole || checked ? [1700, '500'] : [1700, '200 3'],
          ...all500([800, 700]),
        ]
      );
    });
  });

  // a can't draw its own value. b, on a canvas of its own, says nothing of
  // a's: that keeps an animated value where a holds its own.
  describe('another target with a canvas of its own', () => {
    test.each<
      [
        string,
        (a: Drawer, b: Drawer) => ReturnType<Hooks>,
        Step[],
        /** Outside whole planning, whose walk leaves a failed. */
        (number | [unknown, unknown])[],
        /** What b shows on a fresh seek to 2500. */
        'initial' | number,
      ]
    >([
      [
        'an update',
        (a, b) => ({
          update: (_, next) => ({
            in: () => lin(next.text === 'A' ? a : b, 1, 5),
          }),
        }),
        [
          [0, 'playAction'],
          [500, 'updateAction', { data: { text: 'A' } }],
          [1000, 'updateAction', { data: { text: 'B' } }],
          [2000, 'stopAction'],
        ],
        [
          ['initial', 'initial'],
          [3, 'initial'],
          checked ? 500 : [5, 5],
          500,
          500,
        ],
        7,
      ],
      [
        'the take',
        (a, b) => {
          let taken = 0;
          return { take: () => lin(taken++ % 2 ? b : a, 1, 5) };
        },
        [
          [0, 'playAction'],
          [1000, 'stopAction'],
          [1200, 'playAction'],
          [2000, 'stopAction'],
        ],
        checked
          ? [['initial', 3], ['initial', 5], [4, 7], 500, 500]
          : [[3, 'initial'], [5, 'initial'], 500, 500, 500],
        // The failed reset prevents the second take from binding b.
        'initial',
      ],
    ])(
      'does not end the failure: one hook picks, %s',
      async (_, hooks, steps, wanted, freshB) => {
        const make = async () => {
          const a = canvas();
          const b = canvas();
          const x = await exported(
            () =>
              hooks(
                painter(a, seven),
                painter(b, () => false)
              ),
            steps,
            characteristics
          );
          return async (t: number) => {
            const { statusCode } = await x.seek(t);
            return { statusCode, a: a.shown, b: b.shown };
          };
        };
        const seek = await make();
        for (const [i, t] of [200, 700, 1500, 2500, 700].entries()) {
          const answer = await seek(t);
          const expected = whole ? 500 : wanted[i]!;
          if (typeof expected === 'number')
            expect(answer.statusCode).toBe(expected);
          else
            expect(answer).toEqual({
              statusCode: 200,
              a: expected[0],
              b: expected[1],
            });
        }
        const fresh = await make();
        expect(await fresh(2500)).toEqual({
          statusCode: 500,
          a: 5,
          b: freshB,
        });
      }
    );

    test('does not end the failure: one of two hooks picks', async () => {
      const a = canvas();
      const b = canvas();
      const x = await exported(
        () => {
          const one = painter(a, seven);
          const other = painter(b, () => false);
          let text: unknown;
          return {
            render: (data) => void (text = data.text),
            whileOnAir: () => loop(text === 'New' ? other : one, 1, 5),
            actions: {
              flash: () => lin(one, 2, 3, 400, { fill: 'none' }),
              nothing,
            },
          };
        },
        [
          [0, 'playAction'],
          [1000, 'customAction', { id: 'flash' }],
          [2000, 'stopAction'],
          [3000, 'updateAction', { data: { text: 'New' } }],
          [3200, 'playAction'],
        ],
        characteristics
      );
      const got = [];
      for (const t of [500, 1200, 1700, 2200, 2700, 3300, 3600]) {
        const { statusCode } = await x.seek(t);
        got.push(statusCode === 200 ? [a.shown, b.shown] : statusCode);
      }
      const later = (value: number) =>
        whole || checked ? 500 : [value, 'initial'];
      expect(got).toEqual([
        whole ? 500 : [2, 'initial'],
        later(2.5),
        later(2),
        later(3),
        500,
        500,
        500,
      ]);
    });

    test('a step picks one, each on a canvas of its own', async () => {
      const make = async () => {
        const on = canvas();
        const other = canvas();
        const a = painter(on, (v) => v < 0, { v: 5 });
        const b = painter(other, () => false, { v: 5 });
        const g = makeGraphic({
          stepCount: 2,
          hooks: () => ({
            take: () => lin(a, 5, -5),
            step: () => lin(b, 1, 4),
          }),
          renderType: 'non-realtime',
          characteristics,
        });
        hosts.push(g.host);
        await g.loaded;
        await g.graphic.setActionsSchedule({
          schedule: [
            at(0, 'playAction'),
            at(1000, 'playAction'),
            at(2500, 'stopAction'),
          ],
        });
        const seek = async (timestamp: number) =>
          (await g.graphic.goToTime({ timestamp })) as { statusCode: number };
        return { x: { seek }, on };
      };
      for (const order of [
        [100, 500, 1200, 1700],
        [1700, 1200, 500, 100],
      ]) {
        const { x } = await make();
        for (const t of order) {
          const want = t === 100 && !whole ? 200 : 500;
          expect([t, (await x.seek(t)).statusCode]).toEqual([t, want]);
        }
      }
    });

    // Off air both have their values back, and only b's can be drawn.
    test.each<[string, (a: Drawer, b: Drawer) => ReturnType<Hooks>, Step[]]>([
      [
        'the take and a step',
        (a, b) => ({ take: () => lin(a, 1, 5), step: () => lin(b, 1, 5) }),
        [
          [0, 'playAction'],
          [1000, 'playAction'],
        ],
      ],
      [
        'two steps',
        (a, b) => ({
          step: (to: number) => lin(to === 1 ? a : b, 1, 5),
        }),
        [
          [0, 'playAction'],
          [500, 'playAction'],
          [1000, 'playAction'],
        ],
      ],
      [
        'two custom actions',
        (a, b) => ({
          actions: { flash: () => lin(a, 1, 5), nothing: () => lin(b, 1, 5) },
        }),
        [
          [0, 'playAction'],
          [500, 'customAction', { id: 'flash' }],
          [1000, 'customAction', { id: 'nothing' }],
        ],
      ],
      [
        "the loop and an update's onAir()",
        (a, b) => ({
          whileOnAir: () => loop(a, 1, 5),
          update: () => ({ whileOnAir: 'keep', onAir: () => lin(b, 1, 5) }),
        }),
        [[0, 'playAction'], inPlace],
      ],
    ])('does not end the failure: %s', async (name, hooks, steps) => {
      const a = canvas();
      const b = canvas();
      const g = makeGraphic({
        stepCount: 3,
        hooks: () =>
          hooks(
            painter(a, seven),
            painter(b, () => false)
          ),
        renderType: 'non-realtime',
        characteristics,
      });
      hosts.push(g.host);
      await g.loaded;
      await g.graphic.setActionsSchedule({
        schedule: [...steps, [2000, 'stopAction'] as Step].map(
          ([t, type, params]) => at(t, type, params)
        ),
      });
      const seek = async (timestamp: number) =>
        (await g.graphic.goToTime({ timestamp })) as { statusCode: number };
      // It is put back for the second hook where the walk goes on past 1200
      // (whole planning), or the build starts from the load (the test mode).
      const refused = whole || (checked && !name.startsWith('the loop'));
      expect((await seek(1200)).statusCode).toBe(refused ? 500 : 200);
      const shown = checked && refused ? 'initial' : '7';
      expect(await answers({ seek }, b, [2500, 2600])).toEqual([
        `2500: 500 ${shown}`,
        `2600: 500 ${shown}`,
      ]);
    });

    test.each([
      ['with a baseline it cannot draw', seven, 200],
      ['that can never be drawn', () => true, 500],
    ])('does not add draws with each seek: %s', async (_, bad, status) => {
      const counts = async (own: boolean) => {
        const on = canvas();
        const one = painter(on, bad);
        const x = await exported(
          () => ({
            takeout: () => lin(own ? painter(on, bad) : one, 1, 5),
          }),
          onlyTakeout,
          characteristics
        );
        const calls: number[] = [];
        for (let i = 0; i < 6; i++) {
          // Left failed by the seek to 900 when the takeout's hook runs.
          const wanted = i > 0 ? 500 : status;
          expect((await x.seek(1200)).statusCode).toBe(wanted);
          expect((await x.seek(900)).statusCode).toBe(500);
          calls.push(on.calls);
          on.calls = 0;
        }
        return calls;
      };
      const calls = await counts(true);
      expect(new Set(calls.slice(1)).size).toBe(1);
      expect(calls).toEqual(await counts(false));
    });
  });

  // The canvas is still in the graphic's stage, as live's: the frames from
  // there on can't be made. A drawer with nothing to draw on returns.
  test('a drawer whose output render() took away can draw again once restored', async () => {
    const make = async (returns: boolean) => {
      const on = canvas();
      let gone = false;
      const d = { v: 0 } as Drawer & { [drawTarget]?: () => void };
      d[drawTarget] = () => {
        if (gone && returns) return;
        if (gone) throw new Error('no canvas');
        on.shown = d.v;
      };
      const graphic = exported(
        () => ({
          whileOnAir: () => (gone ? undefined : loop(d, 1, 5)),
          render: (data) => void (gone = data.text === 'New'),
        }),
        [[0, 'playAction'], inPlace, [4000, 'stopAction']],
        characteristics
      );
      return {
        ...(await graphic),
        on,
        restore: () => {
          gone = false;
        },
      };
    };
    const x = await make(false);
    const y = await make(true);
    // After the failure, render() cannot run to restore the output.
    for (const [t, want] of [
      [1000, whole ? 500 : 200],
      [2500, 500],
      [4600, 500],
      [1000, 500],
    ] as const) {
      expect([t, (await x.seek(t)).statusCode]).toEqual([t, want]);
      expect([t, (await y.seek(t)).statusCode]).toEqual([t, 200]);
    }
    // Once the canvas is available again the retry can draw. Whole
    // planning reaches the update that removes it again even at 1000.
    x.restore();
    expect(await answers(x, x.on, [1000])).toEqual([
      whole ? '1000: 500 2' : '1000: 200 3',
    ]);
  });

  test('the put-back pass retries at the new seek time before reset', async () => {
    const reads: string[] = [];
    let shown = 'setup';
    const d = {
      v: 10,
      [drawTarget]({ time }: DrawInfo) {
        if (time >= 900) {
          shown = 'damaged';
          throw new Error('too late');
        }
        shown = d.v + '@' + time;
      },
    };
    const x = await exported(
      () => ({
        reset: () => {
          reads.push(shown);
        },
        take: () =>
          fromTo(d, { v: 10 }, { v: 110, duration: 4000, ease: 'linear' }),
        takeout: () => undefined,
      }),
      [
        [0, 'playAction'],
        [1000, 'stopAction'],
      ],
      characteristics
    );
    for (const t of [1300, 1300]) {
      expect(await x.seek(t)).toMatchObject({
        statusCode: 500,
        statusMessage: 'draw: too late',
      });
    }
    expect(reads).not.toContain('damaged');
    reads.length = 0;
    // Whole planning reaches the failing stop again after the reset.
    expect((await x.seek(500)).statusCode).toBe(whole ? 500 : 200);
    expect(reads[0]).toBe('10@500');
    if (!whole) expect(shown).toBe('22.5@500');
  });

  test('a fault that ends between seeks: retry before reset or render reads', async () => {
    let broken = false;
    let dirty = false;
    const reads: string[] = [];
    const on = canvas();
    const d = painter(on, () => (dirty = broken), { v: 10, partial: true });
    const read = () => {
      reads.push(dirty ? 'damaged' : String(on.shown));
    };
    const x = await exported(
      () => ({
        reset: read,
        render: read,
        whileOnAir: () => lin(d, 10, 110, 2000, { iterations: Infinity }),
      }),
      [
        [0, 'playAction'],
        [500, 'customAction', { id: 'nothing' }],
      ],
      characteristics
    );
    expect(await answers(x, on, [1600])).toEqual(['1600: 200 90']);
    broken = true;
    for (const t of [1000, 1000, 1000]) {
      expect(await x.seek(t)).toMatchObject({
        statusCode: 500,
        statusMessage: 'draw: radius',
      });
    }
    expect(reads).not.toContain('damaged');
    reads.length = 0;
    broken = false;
    expect(await answers(x, on, [1000, 1600, 300])).toEqual([
      '1000: 200 60',
      '1600: 200 90',
      '300: 200 25',
    ]);
    expect(reads[0]).toBe('10');
    expect(reads).not.toContain('damaged');
  });

  test('a repair in render() cannot run with a target left failed', async () => {
    const on = canvas();
    let failure: Error | undefined;
    const d = {
      v: -1,
      get [drawFailure]() {
        return failure;
      },
      [drawTarget]() {
        failure = d.v === 9 ? new Error('old data') : undefined;
        if (failure) throw failure;
        on.shown = d.v;
      },
    };
    const x = await exported(
      (box) => ({
        whileOnAir: () => loop(d as unknown as Drawer, 1, 21),
        render(data) {
          if (data.text !== 'New') return;
          // Its own paint of the value the draw refused.
          failure = undefined;
          on.shown = `repaired ${d.v}`;
        },
        update: () => ({
          whileOnAir: 'keep' as const,
          in: () => to(box, { opacity: 1, duration: 100 }),
        }),
      }),
      [
        [0, 'playAction'],
        [560, 'updateAction', { data: { text: 'New' } }],
      ],
      characteristics
    );
    expect(await answers(x, on, [560])).toEqual(['560: 500 initial']);
    expect(failure?.message).toBe('old data');
    // The value itself still can't be drawn.
    expect((await x.seek(160)).statusCode).toBe(500);
  });

  // set() redraws the time last sought, and is refused with its error, as
  // for any redraw that fails: the schedule before it stays.
  test('a new schedule while a target is left failed retries the put-back', async () => {
    const on = canvas();
    let bad: (v: number) => boolean = seven;
    const d = painter(on, (v) => bad(v));
    const x = await exported(
      () => ({ takeout: () => lin(d, 1, 5) }),
      onlyTakeout,
      characteristics
    );
    expect(await answers(x, on, [1200, 900])).toEqual([
      '1200: 200 3',
      '900: 500 3',
    ]);
    const next = () =>
      x.graphic.setActionsSchedule({ schedule: [at(0, 'playAction')] });
    await expect(next()).rejects.toThrow('radius');
    // The takeout cannot bind it again while its previous draw stands.
    expect(await answers(x, on, [1200])).toEqual(['1200: 500 3']);
    bad = () => false;
    // The new schedule has no takeout. Only the retry can paint the 7.
    await next();
    expect(await answers(x, on, [1200])).toEqual(['1200: 200 7']);
  });

  describe('the log', () => {
    test('names the seek that started over, for a target left failed', async () => {
      const on = canvas();
      let armed = 0;
      const d = painter(on, () => armed-- > 0, { v: 7 });
      const x = await exported(
        () => ({ takeout: () => lin(d, 1, 5) }),
        onlyTakeout,
        characteristics
      );
      expect(await answers(x, on, [1200])).toEqual(['1200: 200 3']);
      // The seek a new schedule redraws starts a new plan over: it puts the
      // baseline back first.
      armed = 1;
      await x.schedule();
      expect(await answers(x, on, [1200])).toEqual(['1200: 200 3']);
      expect(reports()).toEqual([
        expect.stringContaining('as the seek to 1200 ms started over'),
      ]);
    });

    // A skip may cancel the update whose data prepare() refuses, so set()
    // walks the schedule to see. That walk is no seek.
    test('names no seek for the check of a schedule', async () => {
      const on = canvas();
      let armed = 0;
      const d = painter(on, () => armed-- > 0);
      const x = await exported(
        (box) => ({
          prepare({ text }) {
            if (text === 'refused') throw new UnsupportedError(text);
          },
          take: () => fade(box, 0, 1),
          actions: { flash: nothing, nothing },
          takeout: () => lin(d, 1, 5),
        }),
        [
          [0, 'playAction'],
          [100, 'updateAction', { data: { text: 'refused' } }],
          [200, 'customAction', { id: 'nothing', skipAnimation: true }],
          [1000, 'stopAction'],
        ],
        characteristics,
        'wait'
      );
      expect(await answers(x, on, [1200])).toEqual(['1200: 200 3']);
      armed = 1;
      await x.schedule();
      expect(armed).toBeLessThan(1);
      expect(await answers(x, on, [1200])).toEqual(['1200: 200 3']);
      expect(reports()).toEqual([]);
    });

    test('says nothing more where each seek answers with it', async () => {
      const on = canvas();
      const d = painter(on, seven);
      const x = await exported(
        () => ({ takeout: () => lin(d, 1, 5) }),
        onlyTakeout,
        characteristics
      );
      expect(await answers(x, on, [1200, 900, 900, 1200])).toEqual([
        '1200: 200 3',
        '900: 500 3',
        '900: 500 3',
        '1200: 500 3',
      ]);
      expect(reports()).toEqual([]);
    });

    // Two that can't be put back: the seek answers with the first one's.
    test('names the seek a target was put back for', async () => {
      const failing = (message: string) => {
        const d = {
          v: 7,
          [drawTarget]() {
            if (d.v === 7) throw new RangeError(message);
          },
        };
        return d as unknown as Drawer;
      };
      const one = failing('radius');
      const other = failing('angle');
      const x = await exported(
        () => ({
          takeout: () =>
            timeline()
              .add(lin(one, 1, 5), 0)
              .add(lin(other, 1, 5), 0),
        }),
        onlyTakeout,
        characteristics
      );
      expect((await x.seek(1200)).statusCode).toBe(200);
      expect(await x.seek(900)).toMatchObject({
        statusCode: 500,
        statusMessage: expect.stringContaining('radius'),
      });
      expect(reports()).toEqual([
        expect.stringContaining(
          'failed to draw as the seek to 900 ms started over'
        ),
      ]);
    });

    test('says when it first failed', async () => {
      const d = drawer();
      const arming = (from: number, to: number) => () => {
        d.armed = true;
        return lin(d, from, to);
      };
      const x = await exported(
        () => ({ take: arming(1, 5), takeout: arming(5, 1) }),
        onlyTakeout,
        characteristics
      );
      expect((await x.seek(2300)).statusCode).toBe(200);
      expect(reports()).toEqual([
        // Planning draws the take at the stop, and the frame fails too.
        expect.stringContaining('failed to draw at 1000 ms'),
      ]);
    });

    test('has an error only a build met', async () => {
      const d = drawer();
      let build = false;
      const x = await exported(
        () => ({
          take() {
            d.armed = build;
            return lin(d, 1, 5);
          },
        }),
        onlyTakeout,
        characteristics
      );
      expect((await x.seek(2300)).statusCode).toBe(200);
      expect(reports()).toEqual([]);
      build = true;
      for (const t of [200, 2300]) {
        expect((await x.seek(t)).statusCode).toBe(200);
      }
      expect(reports()).toHaveLength(1);
      expect(reports()[0]).toMatch(/failed to draw at \d+ ms/);
    });

    test('not the error the seek answers with, but another that recovered', async () => {
      const a = drawer();
      const b = drawer();
      a[drawTarget as never] = (() => {
        if (!a.armed) return void (a.shown = a.v);
        a.armed = false;
        throw new Error('passing');
      }) as never;
      b.bad = (v) => v === 3;
      const x = await exported(
        () => ({
          take() {
            a.armed = true;
            return timeline()
              .add(lin(a, 1, 5), 0)
              .add(lin(b, 1, 5), 0);
          },
        }),
        [[0, 'playAction']],
        characteristics
      );
      expect(await x.seek(200)).toMatchObject({
        statusCode: 500,
        statusMessage: 'draw: radius',
      });
      expect(reports()).toHaveLength(1);
      expect(logged.mock.calls[0]).toEqual([
        expect.stringContaining('failed to draw at 200 ms'),
        expect.objectContaining({ message: 'draw: passing' }),
      ]);
    });
  });

  // The author's own errors, also with tempo's code: the action fails.
  test('a draw error thrown by a hook still fails its action', async () => {
    const mine = () => {
      throw new TempoError('draw', 'mine');
    };
    const other = () => {
      const target = drawer();
      const program = createProgram();
      program.place(lin(target, -1, -2), { at: 0 });
      program.write(0);
    };
    const list: Step[] = [[0, 'playAction'], inPlace, [2500, 'stopAction']];
    const cases: [Hooks, number, string][] = [
      [
        () => ({ render: (data) => void (data.text === 'New' && mine()) }),
        1700,
        'mine',
      ],
      [
        (box) => ({
          takeout() {
            other();
            return fade(box, 1, 0);
          },
        }),
        2500,
        'radius',
      ],
      [
        (box) => ({
          takeout: () =>
            fromTo(
              box,
              {
                opacity() {
                  other();
                  return 1;
                },
              },
              { opacity: 0, duration: 400 }
            ),
        }),
        2500,
        'radius',
      ],
    ];
    for (const [hooks, from, message] of cases) {
      const x = await exported(hooks, list, characteristics);
      for (const t of [from - 1, from, from + 700, from - 1]) {
        const r = await x.seek(t);
        expect([t, r.statusCode]).toEqual([t, t < from ? 200 : 500]);
        if (t >= from) expect(r.statusMessage).toContain(message);
      }
    }
    expect(reports()).toEqual([]);
  });
});

// Refusing BAD leaves the next merged value unprepared. It gets a
// checking render outside the walk, with no event time. Inject a draw
// failure between its preparation and that render through the test probe.
test('a checking render cannot read a failed draw', async () => {
  let program: TempoProbe['program'];
  const reads: string[] = [];
  const x = await exported(
    (box) => ({
      prepare(data) {
        if (data.text !== 'A' || data.mode !== 'b') return;
        const d = drawer();
        program!.place(lin(d, -1, -2), { at: 2000 });
        program!.write(2000);
        program!.drawPending();
      },
      render(data) {
        reads.push(data.text + '/' + data.mode);
      },
      update: (_, next) => ({
        in: () => {
          if (next.text === 'BAD') throw new UnsupportedError('BAD');
          return fade(box, 0, 1);
        },
      }),
    }),
    [
      [0, 'playAction'],
      [600, 'updateAction', { data: { text: 'A' } }],
      [1100, 'updateAction', { data: { text: 'BAD' } }],
      [1600, 'updateAction', { data: { mode: 'b' } }],
    ],
    {
      v_tempoProbe: (p: TempoProbe) => {
        if (p.program) program = p.program;
      },
    }
  );
  expect(await x.seek(2200)).toMatchObject({
    statusCode: 500,
    statusMessage: 'draw: radius',
  });
  expect(reads).not.toContain('A/b');
});

describe('the rest animation at the load', () => {
  const list: Step[] = [
    [700, 'playAction'],
    [1100, 'stopAction'],
  ];
  const resting =
    (rest: () => Animation): Hooks =>
    () => ({ rest });

  test.each(['build', 'prepare'] as const)(
    'a failed rest draw blocks %s until replay succeeds',
    async (hook) => {
      for (const role of ['healthy', 'replay', 'faulty', 'twin']) {
        const canvas = document.createElement('canvas');
        canvas.width = 10;
        let measured: number | undefined;
        let failures = role === 'healthy' ? 0 : role === 'replay' ? 1 : 2;
        const d = {
          v: 10,
          [drawTarget]() {
            const fail = d.v === 60 && failures-- > 0;
            if (!fail || role === 'twin') canvas.width = d.v;
            if (fail) throw new Error('rest width');
          },
        };
        const read = () => {
          measured = canvas.width;
        };
        const x = await exported(
          (box) => {
            box.append(canvas);
            return {
              checkpoints: false,
              rest: () => fromTo(d, { v: 60 }, { v: 70, duration: 400 }),
              [hook]: read,
              take: () =>
                fromTo(box, { x: 0 }, { x: measured!, duration: 100 }),
            };
          },
          [[700, 'playAction']]
        );
        if (role === 'faulty' || role === 'twin') {
          expect(x.load).toMatchObject({
            statusCode: 500,
            statusMessage: 'draw: rest width',
          });
          expect(measured).toBeUndefined();
          await x.graphic.dispose();
          expect([d.v, canvas.width]).toEqual([10, 10]);
          continue;
        }
        expect(x.load.statusCode).toBe(200);
        expect(measured).toBe(60);
        for (const t of [1000, 1100]) {
          expect((await x.seek(t)).statusCode).toBe(200);
          expect(x.box.style.translate).toBe('60px 0px');
        }
      }
    }
  );

  describe.each(['build', 'prepare'] as const)(
    '%s after a failed rest draw',
    (key) => {
      test.each(['missing', 'undefined', 'getter', 'inherited'])(
        '%s',
        async (kind) => {
          const d = drawer(false, 10);
          d.bad = (v) => v === 60;
          const get = vi.fn(() => undefined);
          const x = await exported((_box, _graphic, own) => {
            if (kind === 'getter') Object.defineProperty(own, key, { get });
            if (kind === 'inherited')
              Object.setPrototypeOf(
                own!,
                Object.defineProperty({}, key, { get })
              );
            if (kind === 'undefined')
              Object.defineProperty(own, key, { value: undefined });
            return { rest: () => lin(d, 60, 70) };
          }, []);
          expect(x.load).toMatchObject({
            statusCode: 500,
            statusMessage: 'draw: radius',
          });
          expect(get).not.toHaveBeenCalled();
          await x.graphic.dispose();
          expect([d.v, d.shown]).toEqual([10, 10]);
        }
      );

      test('dispose logs a failed draw of the values put back and finishes', async () => {
        const d = {
          v: 10,
          [drawTarget]() {
            throw new Error('width ' + d.v);
          },
        };
        const reader = vi.fn();
        const x = await exported(
          () => ({
            rest: () => fromTo(d, { v: 60 }, { v: 70, duration: 400 }),
            [key]: reader,
          }),
          []
        );
        expect(x.load).toMatchObject({
          statusCode: 500,
          statusMessage: 'draw: width 60',
        });
        expect(reader).not.toHaveBeenCalled();
        logged.mockClear();
        expect(await x.graphic.dispose()).toMatchObject({ statusCode: 200 });
        expect(d.v).toBe(10);
        expect(logged).toHaveBeenCalledWith(
          expect.stringContaining('failed to draw'),
          expect.objectContaining({ message: 'draw: width 10' })
        );
      });
    }
  );

  test('a throwing setter on disposal still tears down the export walk', async () => {
    const makeWalk = vi.spyOn(await import('../src/export.ts'), 'nonRealTime');
    let width = 10;
    const d = {
      get v() {
        return width;
      },
      set v(value: number) {
        if (value === 10) throw new Error('cannot restore width');
        width = value;
      },
      [drawTarget]() {
        throw new Error('rest width');
      },
    };
    const x = await exported(
      () => ({
        rest: () => fromTo(d, { v: 60 }, { v: 70, duration: 400 }),
        build: () => {},
      }),
      []
    );
    expect(x.load).toMatchObject({
      statusCode: 500,
      statusMessage: 'draw: rest width',
    });
    const teardown = vi.spyOn(makeWalk.mock.results[0]!.value, 'teardown');
    expect(await x.graphic.dispose()).toMatchObject({
      statusCode: 500,
      statusMessage: expect.stringContaining('cannot restore width'),
    });
    expect(teardown).toHaveBeenCalledOnce();
  });

  describe.each([
    'build getter',
    'proxy build',
    'proxy prepare',
    'fallback build',
    'late prepare',
    'proxy returning undefined',
  ])('%s at load', (kind) => {
    test.each(plannings)(
      '%s: only a successful rest drawing can be measured',
      async (_, characteristics) => {
        for (const role of ['live', 'healthy', 'faulty', 'twin']) {
          const canvas = document.createElement('canvas');
          canvas.width = 10;
          const fail = role === 'faulty' || role === 'twin';
          const d = {
            v: 10,
            [drawTarget]() {
              const broken = fail && d.v === 60;
              if (!broken || role === 'twin') canvas.width = d.v;
              if (broken) throw new Error('rest width');
            },
          };
          let size = 10;
          const measure = vi.fn(() => {
            size = canvas.width;
          });
          const get = vi.fn(() => (canvas.width > 10 ? measure : undefined));
          const live = role === 'live';
          const g = makeGraphic({
            renderType: live ? 'realtime' : 'non-realtime',
            characteristics,
            hooks: (box, _graphic, own) => {
              box.append(canvas);
              if (kind === 'build getter') {
                Object.defineProperty(own, 'build', {
                  get,
                  configurable: true,
                });
              } else if (kind === 'late prepare') {
                // The controller awaits even a missing build().
                queueMicrotask(() => {
                  own!.prepare = () => {
                    measure();
                    return size;
                  };
                });
              } else {
                const defaults = { build: measure };
                const hook = kind === 'proxy prepare' ? 'prepare' : 'build';
                Object.setPrototypeOf(
                  own!,
                  new Proxy(
                    {},
                    {
                      get(target, key, receiver) {
                        if (kind === 'fallback build')
                          return Reflect.get(defaults, key);
                        if (key !== hook)
                          return Reflect.get(target, key, receiver);
                        if (kind === 'proxy returning undefined') {
                          measure();
                          return undefined;
                        }
                        return measure;
                      },
                    }
                  )
                );
              }
              return {
                checkpoints: false,
                render: (_data, prepared) => {
                  if (kind === 'late prepare') size = Number(prepared);
                },
                rest: () => fromTo(d, { v: 60 }, { v: 70, duration: 400 }),
                take: () => fromTo(box, { x: 0 }, { x: size, duration: 100 }),
              };
            },
          });
          hosts.push(g.host);
          const load = await g.loaded;
          if (fail) {
            expect(load).toMatchObject({
              statusCode: 500,
              statusMessage: 'draw: rest width',
            });
            expect(get).not.toHaveBeenCalled();
            expect(measure).not.toHaveBeenCalled();
            await g.graphic.dispose();
            expect([d.v, canvas.width]).toEqual([10, 10]);
            continue;
          }
          expect(load.statusCode).toBe(200);
          expect(measure).toHaveBeenCalled();
          if (live) {
            await g.clock.advance(700, undefined, { holdFrame: true });
            void g.graphic.playAction({});
            await flush();
          } else
            await g.graphic.setActionsSchedule({
              schedule: [at(700, 'playAction')],
            });
          for (const timestamp of [1000, 1100]) {
            if (live) await g.clock.advance(timestamp);
            else
              expect(await g.graphic.goToTime({ timestamp })).toMatchObject({
                statusCode: 200,
              });
            expect(g.box.style.translate).toBe('60px 0px');
          }
        }
      }
    );
  });

  test('without a reader, live loads but export still refuses a failed rest drawing', async () => {
    const own = drawer();
    const live = makeGraphic({ hooks: resting(() => lin(own, -5, 5)) });
    hosts.push(live.host);
    expect((await live.loaded).statusCode).toBe(200);

    const d = drawer();
    const x = await exported(
      resting(() => lin(d, -5, 5)),
      list
    );
    expect(x.load).toMatchObject({
      statusCode: 500,
      statusMessage: 'draw: radius',
    });
    expect(reports()).toEqual([expect.stringContaining('at the load')]);
    expect(await x.graphic.dispose()).toMatchObject({ statusCode: 200 });
    expect([d.v, d.shown]).toEqual([5, 5]);
  });

  test('a successful replay at load still allows rest to play after the takeout', async () => {
    const d = drawer();
    d.bad = () => false;
    d.armed = true;
    const x = await exported(
      resting(() => lin(d, -5, 5)),
      list
    );
    expect(x.load.statusCode).toBe(200);
    expect(reports()).toEqual([expect.stringContaining('at the load')]);
    d.bad = (v) => v < 0;
    // It plays again from 1500, after the takeout.
    for (const [t, status] of [
      [1000, 200],
      [1500, 500],
      [1700, 200],
      [1000, 200],
    ] as const) {
      expect([t, (await x.seek(t)).statusCode]).toEqual([t, status]);
      if (status === 200) expect(d.shown).toBe(d.v);
    }
  });

  test('cannot be put back: the load fails', async () => {
    const d = drawer(false, -1);
    const x = await exported(
      resting(() => lin(d, 1, 5)),
      list
    );
    expect(x.load).toMatchObject({ statusCode: 500 });
  });
});

test('a target that cannot be drawn at teardown: disposed, as live', async () => {
  const hooks =
    (d: Drawer): Hooks =>
    () => ({ take: () => lin(d, 1, 5) });
  const own = drawer(false, -1);
  const live = makeGraphic({ hooks: hooks(own) });
  hosts.push(live.host);
  await live.loaded;
  void live.graphic.playAction({});
  await live.clock.advance(200);
  expect(own.shown).toBeGreaterThan(1);
  const lived = (await live.graphic.dispose()) as { statusCode?: number };

  const d = drawer(false, -1);
  const x = await exported(hooks(d), [[0, 'playAction']]);
  await x.seek(200);
  expect(d.shown).toBe(3);
  const answer = (await x.graphic.dispose()) as { statusCode?: number };
  expect(answer?.statusCode).toBe(lived?.statusCode);
  expect(reports()).toEqual([expect.stringContaining('at teardown')]);
});
