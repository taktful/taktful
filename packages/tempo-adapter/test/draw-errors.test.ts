// taktful#148 item 367. A target that fails to draw (a custom drawer whose
// drawing throws) while export plans or builds doesn't fail the seek: the
// animations play on, as live does. A write in which a draw failed is drawn
// once more, whole and in its order. A target that fails again is left
// failed until an animation or a value put back draws it and it succeeds, or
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

/**
 * Live, then every painted frame sought in export: 200 with live's page and
 * picture, or 500 exactly where live's drawer can't draw its value. `left`:
 * another drawer is left failed in every seek, so each answers 500.
 */
const equalsLive = async (
  hooks: (d: Drawer) => Hooks,
  steps: Step[],
  each: boolean,
  characteristics: Record<string, unknown>,
  left = false
) => {
  const d = drawer(each);
  const live = makeGraphic({ hooks: hooks(d) });
  hosts.push(live.host);
  expect((await live.loaded).statusCode).toBe(200);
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
    f: (typeof frames)[number]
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
    if (got !== (left || f.bad ? '500 draw: radius' : 'drawn')) {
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
    for (const f of list) await check(name, x, own, f);
  }
  for (const f of frames.filter((_, i) => i % 9 === 0)) {
    const own = drawer(each);
    const x = await exported(hooks(own), steps, characteristics);
    await check('fresh', x, own, f);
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
const values: [string, (d: Drawer) => Hooks, Step[]][] = [
  ['a loop', (d) => () => ({ whileOnAir: () => loop(d) }), steps],
  [
    'a loop from a value it cannot draw',
    (d) => () => ({ whileOnAir: () => loop(d, -10, 10) }),
    steps,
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

describe.each(plannings)('%s', (_, characteristics) => {
  describe.each([
    ['drawn when changed', false],
    ['drawn after every write', true],
  ])('%s', (_, each) => {
    test.each(values)('cannot draw some values: %s', async (_, hooks, list) => {
      const frames = await equalsLive(hooks, list, each, characteristics);
      expect(frames.some((f) => f.bad)).toBe(true);
    });

    test.each(once)('fails once: %s', async (_, hooks) => {
      await equalsLive(hooks, steps, each, characteristics);
    });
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
  // Also once it could be drawn: nothing draws it before its next animation.
  test('a target put back that cannot be drawn: no stale picture', async () => {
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
      '1200: 200 3',
      '2300: 500 3',
      '900: 500 3',
    ]);
    bad = () => false;
    expect(await answers(x, on, [900, 1200, 900])).toEqual([
      '900: 500 3',
      '1200: 200 3',
      '900: 200 7',
    ]);
    bad = seven;
    for (const t of [900, 1500, 2300]) {
      const fresh = await make(() => bad);
      expect(await answers(fresh.x, fresh.on, [t])).toEqual([
        `${t}: 200 initial`,
      ]);
      expect(fresh.on.calls).toBe(0);
    }
  });

  // Planning runs past the action and draws it at the step inside it, so the
  // first seek finds another picture than the one before the action.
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
    expect(await answers(x, on, [500])).toEqual(['500: 500 5']);
    expect(await answers(x, on, [1100])).toEqual(['1100: 200 2']);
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

    test('and never can: an error from its first draw on', async () => {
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
        '2300: 200 initial',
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

  // Planning runs on past the action, to a step that draws its held value.
  test('never drawable, first bound by a custom action: also before it', async () => {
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
      '500: 500 initial',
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
      [500, 200],
      [1300, 500],
      // Held off air too, until the next take.
      [2700, 500],
      [500, 200],
    ] as const) {
      expect([t, (await x.seek(t)).statusCode]).toEqual([t, want]);
    }
  });

  // Bound from the takeout at 1000, and drawn once: it shows the time of
  // that draw until the next.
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
      '7 at 800',
      '7 at 850',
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
      wanted: [number, string][]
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
      await check([...wanted].reverse());
      for (const one of wanted) await check([one]);
    };
    const all500 = (times: number[]) =>
      times.map((t): [number, string] => [t, '500']);

    // Planning runs past the end of the schedule, so the first take's drawer
    // is left failed in a first seek to 500 too.
    test('its baseline cannot be drawn: 500 at every seek', async () => {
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
      await orders(make, all500([500, 1200, 1500, 2200, 2700, 3700, 4300]));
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
          !returns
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
          !returns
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
            : all500([100, 800, 1100, 2200, 2600, 3200, 3700])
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

      // At 1050 the new a hasn't started: nothing has painted its canvas. At
      // 1200 it has, and the failed one still counts.
      test('the other is drawn first: 500 from the failure on', async () => {
        const { seek } = await two((a, b) =>
          timeline()
            .add(to(a(), { v: 5, duration: 400, ease: 'linear' }), 150)
            .add(lin(b(), 1, 5), 0)
        );
        for (const want of [
          [1200, 200, 6.75, 3],
          [900, 500, 'half', 7],
          [1050, 500, 'half', 1.5],
          [1050, 500, 'half', 1.5],
          [1200, 500, 6.75, 3],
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
          expect(await seek(1200)).toEqual([1200, i ? 500 : 200, 3, 3]);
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
          expect(await seek(1200)).toEqual([1200, 500, 'half', 3]);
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
        [1050, 500, 1.5, 7],
        [1050, 500, 1.5, 7],
      ]);
    });

    test.each([
      ['in the same order', false],
      ['in another order', true],
    ])('beside one that fails once, %s: 500', async (_, reorder) => {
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
      expect(passing).toBeLessThan(1);
      expect(got).toEqual([
        [1200, 500, 6.75, 3],
        [550, 500, 'half', 1.5],
        [550, 500, 'half', 1.5],
      ]);
    });

    // Two runs of it, both planned before the first seek.
    test('by a custom action, twice: 500 at every seek', async () => {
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
      await orders(make, all500([700, 800, 1700]));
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
        [number, number][],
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
          [200, 500],
          [700, 200],
          [1500, 200],
          [2500, 500],
          [700, 200],
        ],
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
        [
          [200, 200],
          [700, 200],
          [1500, 500],
          [2500, 500],
          [700, 200],
        ],
      ],
    ])(
      'does not end the failure: one hook picks, %s',
      async (_, hooks, steps, wanted) => {
        const a = canvas();
        const make = () =>
          exported(
            () =>
              hooks(
                painter(a, seven),
                painter(canvas(), () => false)
              ),
            steps,
            characteristics
          );
        const x = await make();
        for (const [t, status] of wanted) {
          expect([t, (await x.seek(t)).statusCode]).toEqual([t, status]);
        }
        expect(await answers(await make(), a, [2500])).toEqual(['2500: 500 5']);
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
      const got = await answers(
        x,
        a,
        [500, 1200, 1700, 2200, 2700, 3300, 3600]
      );
      expect(got.map((a) => a.slice(0, 9))).toEqual([
        '500: 200 ',
        '1200: 200',
        '1700: 200',
        '2200: 200',
        '2700: 500',
        '3300: 500',
        '3600: 500',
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
          const want = t === 100 ? 200 : 500;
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
    ])('does not end the failure: %s', async (_, hooks, steps) => {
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
      expect((await seek(1200)).statusCode).toBe(200);
      expect(await answers({ seek }, b, [2500, 2600])).toEqual([
        '2500: 500 7',
        '2600: 500 7',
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
          // A new one doesn't end the failure of the one before it.
          const wanted = own && i > 0 ? 500 : status;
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
  test('a drawer whose output render() took away: an error from there', async () => {
    const make = (returns: boolean) => {
      const on = canvas();
      let gone = false;
      const d = { v: 0 } as Drawer & { [drawTarget]?: () => void };
      d[drawTarget] = () => {
        if (gone && returns) return;
        if (gone) throw new Error('no canvas');
        on.shown = d.v;
      };
      return exported(
        () => ({
          whileOnAir: () => (gone ? undefined : loop(d, 1, 5)),
          render: (data) => void (gone = data.text === 'New'),
        }),
        [[0, 'playAction'], inPlace, [4000, 'stopAction']],
        characteristics
      );
    };
    const x = await make(false);
    const y = await make(true);
    for (const t of [1000, 2500, 4600, 1000]) {
      const want = t === 1000 ? 200 : 500;
      expect([t, (await x.seek(t)).statusCode]).toEqual([t, want]);
      expect([t, (await y.seek(t)).statusCode]).toEqual([t, 200]);
    }
  });

  test('repaired by the author, as its drawFailure says: 200', async () => {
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
    expect(await answers(x, on, [560])).toEqual(['560: 200 repaired 9']);
    // The value itself still can't be drawn.
    expect((await x.seek(160)).statusCode).toBe(500);
  });

  // set() redraws the time last sought, and is refused with its error, as
  // for any redraw that fails: the schedule before it stays.
  test('a new schedule while a target is left failed: refused', async () => {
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
    expect(await answers(x, on, [1200])).toEqual(['1200: 200 3']);
    bad = () => false;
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

    test('names the seek that failed, for a lasting failure', async () => {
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
        '1200: 200 3',
      ]);
      expect(reports()).toEqual([
        expect.stringContaining('failed to draw at 900 ms'),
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

describe('the rest animation at the load', () => {
  const list: Step[] = [
    [700, 'playAction'],
    [1100, 'stopAction'],
  ];
  const resting =
    (rest: () => Animation): Hooks =>
    () => ({ rest });

  test('fails to draw: the load answers 200, as live, and logs', async () => {
    const own = drawer();
    const live = makeGraphic({ hooks: resting(() => lin(own, -5, 5)) });
    hosts.push(live.host);
    expect((await live.loaded).statusCode).toBe(200);

    const d = drawer();
    const x = await exported(
      resting(() => lin(d, -5, 5)),
      list
    );
    expect(x.load.statusCode).toBe(200);
    expect(reports()).toEqual([expect.stringContaining('at the load')]);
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
