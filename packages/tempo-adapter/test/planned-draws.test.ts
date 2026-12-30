// taktful#148 items 385 and 389. Export plans ahead of the frame it is asked
// for, and puts targets back to build again. Neither draws: a target that
// draws itself is drawn before a hook, render() or a bind runs, and for the
// frame. What a canvas shows is compared with live.
import { UnsupportedError } from '@taktful/core';
import {
  drawEachWrite,
  drawFailure,
  drawTarget,
  fromTo,
  timeline,
  to,
  type Animation,
  type DrawInfo,
} from '@taktful/tempo';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flush, hosts, makeGraphic } from './support/harness.ts';
import { at, type O, type Step } from './support/probes.ts';

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('reportError', () => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Hooks = NonNullable<O['hooks']>;
type Characteristics = Record<string, unknown>;
type Seek = [t: number, status: number, shown: string];

const plannings: [
  name: 'default' | 'whole' | 'check',
  characteristics: Characteristics,
][] = [
  ['default', {}],
  ['whole', { v_tempoPlanning: 'whole' }],
  ['check', { v_tempoCheckpoints: 'check' }],
];

interface Drawer {
  v: number;
}
interface Traits {
  /** The value it holds outside its animations. Default: 7. */
  own?: number;
  /** Asks to be drawn after every write. */
  each?: boolean;
  fails?: (v: number) => boolean;
}

/** A canvas that setup painted, cleared by each drawer on it. */
const canvas = () => {
  const c = {
    shown: 'setup',
    draws: 0,
    drawer(name = '', { own = 7, each, fails }: Traits = {}): Drawer {
      const d = {
        v: own,
        [drawTarget](_: DrawInfo) {
          c.draws++;
          if (fails?.(d.v)) {
            c.shown = 'half';
            throw new RangeError('radius');
          }
          c.shown = `${name}${d.v}`;
        },
        ...(each && { [drawEachWrite]: true as const }),
      };
      return d;
    },
  };
  return c;
};

type Canvas = ReturnType<typeof canvas>;

const lin = (d: Drawer, from: number, v: number, more = {}): Animation =>
  fromTo(d, { v: from }, { v, duration: 400, ease: 'linear', ...more });
const update = (t: number, text: string): Step => [
  t,
  'updateAction',
  { data: { text } },
];
const custom = (t: number, id: string): Step => [t, 'customAction', { id }];
const nothing = () => undefined;

/** A graphic made anew for each run: its hooks, and what it shows. */
type Make = () => { hooks: Hooks; picture: () => string; options?: O };

/** What live shows at the times, each a multiple of 20 ms. */
const liveAt = async (make: Make, steps: Step[], times: number[]) => {
  const { hooks, picture, options } = make();
  const g = makeGraphic({ ...options, hooks });
  hosts.push(g.host);
  await g.loaded;
  const shown = new Map<number, string>();
  const shot = (t: number) => shown.set(t, picture());
  for (const [t, type, params] of steps) {
    await g.clock.advance(t, shot, { holdFrame: true });
    void (g.graphic as any)[type](params ?? {});
    await flush();
  }
  await g.clock.advance(Math.max(...times), shot);
  g.host.remove();
  return times.map((t) => shown.get(t));
};

const exported = async (
  make: Make,
  steps: Step[],
  characteristics: Characteristics
) => {
  const { hooks, picture, options } = make();
  const g = makeGraphic({
    ...options,
    renderType: 'non-realtime',
    characteristics,
    hooks,
  });
  hosts.push(g.host);
  await g.loaded;
  await g.graphic.setActionsSchedule({
    schedule: steps.map(([t, type, params]) => at(t, type, params)),
  });
  return async (timestamp: number): Promise<Seek> => [
    timestamp,
    (await g.graphic.goToTime({ timestamp }))!.statusCode as number,
    picture(),
  ];
};

/** The answers of the seeks, in this order on one graphic. */
const seeks = async (
  make: Make,
  steps: Step[],
  characteristics: Characteristics,
  times: number[]
) => {
  const seek = await exported(make, steps, characteristics);
  const out: Seek[] = [];
  for (const t of times) out.push(await seek(t));
  return out;
};

/** Shows `value@time of the draw`, then setter calls/draws. */
const counted =
  (more: (d: Drawer, plain: Drawer) => ReturnType<Hooks>): Make =>
  () => {
    let shown = 'setup';
    let draws = 0;
    const calls = [0, 0];
    const setter = (n: number, v: number) => ({
      get v() {
        return v;
      },
      set v(next: number) {
        v = next;
        calls[n]!++;
      },
    });
    const plain = setter(1, 0);
    const d = Object.defineProperty(setter(0, 7), drawTarget, {
      value({ time }: DrawInfo) {
        draws++;
        shown = `${d.v}@${time}`;
      },
    });
    return {
      hooks: () => more(d, plain),
      picture: () => `${shown} ${calls[0]}/${draws}, plain ${calls[1]}`,
    };
  };
const flashes: Step[] = [
  [0, 'playAction'],
  custom(1100, 'flash'),
  custom(1300, 'nothing'),
  [3000, 'stopAction'],
];

describe.each(plannings)('%s planning', (planning, characteristics) => {
  const whole = planning === 'whole';

  describe('a target first bound by a custom action at 1100', () => {
    const flash =
      (traits: Traits): Make =>
      () => {
        const c = canvas();
        const d = c.drawer('', traits);
        return {
          hooks: () => ({ actions: { flash: () => lin(d, 1, 5), nothing } }),
          picture: () => `${c.shown}, ${c.draws} draws`,
        };
      };

    test("isn't drawn for a frame before it: setup's picture stays", async () => {
      expect(await liveAt(flash({}), flashes, [500])).toEqual([
        'setup, 0 draws',
      ]);
      const got = await seeks(flash({}), flashes, characteristics, [500]);
      // Whole planning runs the hooks after the frame, which may read the
      // page: it has drawn for them.
      expect(got).toEqual([
        [500, 200, whole ? '7, 2 draws' : 'setup, 0 draws'],
      ]);
    });

    test('is drawn at its own value once a later frame drew it', async () => {
      const got = await seeks(flash({}), flashes, characteristics, [2000, 500]);
      expect(got.map(([, status]) => status)).toEqual([200, 200]);
      expect(got[1]![2]).toMatch(/^7,/);
    });

    test('that can never be drawn: the frames before it answer 200', async () => {
      const make = flash({ fails: () => true });
      for (const [t, status] of [
        [500, 200],
        [1050, 200],
        [1200, 500],
      ] as const) {
        const [got] = await seeks(make, flashes, characteristics, [t]);
        if (whole) expect(got![1]).toBe(500);
        else {
          expect(got![1]).toBe(status);
          if (status === 200) expect(got![2]).toBe('setup, 0 draws');
        }
      }
    });

    test('that cannot be drawn at its own value: the frames before it answer 200', async () => {
      const make = flash({ fails: (v) => v === 7 });
      const steps = [flashes[0]!, custom(300, 'flash'), ...flashes.slice(2)];
      for (const t of [0, 100]) {
        const [got] = await seeks(make, steps, characteristics, [t]);
        if (whole) expect(got![1]).toBe(500);
        else expect(got).toEqual([t, 200, 'setup, 0 draws']);
      }
      const [got] = await seeks(make, steps, characteristics, [500]);
      if (!whole) expect(got).toEqual([500, 200, expect.stringMatching(/^3,/)]);
    });
  });

  // A bitmap closed by render() as it makes the next one (item 367's n1, and
  // the placement that a takeout holds).
  describe('a drawer that render() closes as it makes the next', () => {
    const closing =
      (
        closed: 'throws' | 'returns',
        hook: 'take' | 'whileOnAir',
        more: () => Partial<Hooks> = () => ({})
      ): Make =>
      () => {
        let shown = 'setup';
        let made = 0;
        let text: string | undefined;
        let current: (Drawer & { closed: boolean }) | undefined;
        const next = () => {
          const name = `#${++made}`;
          const d = {
            v: 7,
            closed: false,
            [drawTarget]() {
              if (!d.closed) shown = `${name}:${d.v}`;
              else if (closed === 'throws') throw new Error(`${name} closed`);
            },
          };
          return d;
        };
        return {
          hooks: () => ({
            render: (data) => {
              if (current && text === data.text) return;
              text = data.text;
              if (current) current.closed = true;
              current = next();
            },
            [hook]: () =>
              lin(
                current!,
                1,
                5,
                hook === 'whileOnAir' ? { iterations: Infinity } : {}
              ),
            ...more(),
          }),
          // Without the count of those made: a build makes them again.
          picture: () => shown.replace(/^#\d+:/, ''),
        };
      };
    const updates: Step[] = [
      [0, 'playAction'],
      update(1000, 'a'),
      update(2000, 'b'),
      [3000, 'stopAction'],
    ];
    const held: Step[] = [
      [0, 'playAction'],
      update(1000, 'a'),
      update(2500, 'b'),
      [4000, 'stopAction'],
      [5000, 'playAction'],
    ];

    test('returns once closed: every frame is as live', async () => {
      const make = closing('returns', 'whileOnAir');
      const times = [300, 900, 1200, 2700];
      const live = await liveAt(make, updates, times);
      for (const [i, t] of times.entries()) {
        const got = await seeks(make, updates, characteristics, [t]);
        expect(got).toEqual([[t, 200, live[i]]]);
      }
      const got = await seeks(make, updates, characteristics, [300, 1200, 300]);
      expect(got.map(([, , shown]) => shown)).toEqual([
        live[0],
        live[2],
        live[0],
      ]);
    });

    test('throws once closed: the frames before the update answer 200', async () => {
      const make = closing('throws', 'whileOnAir');
      const [live] = await liveAt(make, updates, [300]);
      const [got] = await seeks(make, updates, characteristics, [300]);
      // Whole planning has closed it, and builds from the load.
      if (whole) expect(got![1]).toBe(500);
      else expect(got).toEqual([300, 200, live]);
    });

    test.each(['cut', 'takeout', 'stop without an animation'])(
      'held through a %s: a seek back replays the take before render closes it',
      async (end) => {
        const make = closing('returns', 'take', () =>
          end === 'cut'
            ? {}
            : {
                takeout: () =>
                  end === 'takeout' ? lin({ v: 0 }, 1, 0) : undefined,
              }
        );
        const times = [5100, 4100, 4100];
        const live = await liveAt(make, held, times);
        expect(live).toEqual(['2', '5', '5']);
        const got = await seeks(make, held, characteristics, times);
        expect(got).toEqual(times.map((t, i) => [t, 200, live[i]]));
      }
    );

    // The build goes on from the planning inside a takeout that plays too.
    // From the load it would first put the closed drawer back, and draw it.
    test('throws once closed: a first seek into the takeout', async () => {
      const make = closing('throws', 'take', () => {
        const out = { v: 0 };
        return {
          takeout: () => fromTo(out, { v: 0 }, { v: 1, duration: 400 }),
        };
      });
      const [live] = await liveAt(make, held, [4100]);
      const [got] = await seeks(make, held, characteristics, [4100]);
      // The other modes build from the load.
      if (planning === 'default') expect(got).toEqual([4100, 200, live]);
      else expect(got![1]).toBe(500);
    });

    // Known limit: tempo can't tell a closed drawer from one that fails.
    test('held by a takeout: 500 when it throws once closed', async () => {
      const make = closing('throws', 'take');
      const got = await seeks(make, held, characteristics, [5100, 4100, 4100]);
      expect(got.map(([, status]) => status)).toEqual([500, 500, 500]);
    });
  });

  test('two canvases: neither is painted for a frame before its update', async () => {
    const make: Make = () => {
      const a = canvas();
      const b = canvas();
      const da = a.drawer('', { fails: (v) => v === 7 });
      const db = b.drawer();
      return {
        hooks: () => ({
          update: (_, next) => ({
            in: () => lin(next.text === 'a' ? da : db, 1, 5),
          }),
        }),
        picture: () => `${a.shown} | ${b.shown}`,
      };
    };
    const steps: Step[] = [
      [0, 'playAction'],
      update(500, 'b'),
      update(1000, 'a'),
      update(1500, 'b'),
      update(2000, 'b'),
      [3000, 'stopAction'],
    ];
    const times = [300, 700, 1200, 2500];
    const live = await liveAt(make, steps, times);
    expect(live).toEqual(['setup | setup', 'setup | 3', '3 | 5', '5 | 5']);
    for (const [i, t] of times.entries()) {
      const [got] = await seeks(make, steps, characteristics, [t]);
      // The build draws `a` at its own value there: whole planning has drawn
      // it for a hook, and the test mode builds from the load again.
      const refused = whole || (planning === 'check' && t === 2500);
      if (refused) expect(got![1]).toBe(500);
      else expect(got).toEqual([t, 200, live[i]]);
    }

    // With the stop before the last seek, the reset puts a back. The
    // same target must still leave the first frame alone.
    const stopped: Step[] = [
      [0, 'playAction'],
      update(500, 'a'),
      update(1000, 'b'),
      [2000, 'stopAction'],
    ];
    if (!whole)
      expect(await seeks(make, stopped, characteristics, [300])).toEqual([
        [300, 200, 'setup | setup'],
      ]);
    const [last] = await seeks(make, stopped, characteristics, [2500]);
    expect(last![1]).toBe(500);
  });

  describe('a hook that measures the canvas', () => {
    // The loop draws the canvas's width; the action at 1000 reads it.
    const measuring =
      (role: 'healthy' | 'faulty' | 'twin', read = true): Make =>
      () => {
        const element = document.createElement('canvas');
        element.width = 10;
        const seen: number[] = [];
        const d = {
          v: 10,
          [drawTarget]() {
            const failed = role !== 'healthy' && d.v === 60;
            if (!failed || role === 'twin') element.width = d.v;
            if (failed) throw new RangeError('width');
          },
        };
        const box = { v: 0 };
        return {
          hooks: () => ({
            whileOnAir: () =>
              lin(d, 10, 110, { duration: 2000, iterations: Infinity }),
            actions: {
              flash: () => {
                const width = read ? element.width : 60;
                seen.push(width);
                return lin(box, 0, width, { duration: 100 });
              },
              nothing,
            },
          }),
          picture: () => `${element.width}, box ${box.v}, read ${seen.at(-1)}`,
        };
      };
    const steps: Step[] = [
      [0, 'playAction'],
      custom(1000, 'flash'),
      [3000, 'stopAction'],
    ];

    test('update chooses between an in-place update and a retake from the drawn width', async () => {
      const make: Make = () => {
        const canvas = document.createElement('canvas');
        canvas.width = 10;
        const d = {
          v: 10,
          [drawTarget]() {
            canvas.width = d.v;
          },
        };
        const box = { v: 0 };
        const move = (v: number) => lin(box, 0, v, { duration: 100 });
        return {
          hooks: () => ({
            take: (_, data) => move(data.text === 'second' ? 10 : 0),
            takeout: nothing,
            whileOnAir: () =>
              lin(d, 10, 110, { duration: 2000, iterations: Infinity }),
            update: () =>
              canvas.width >= 60
                ? { in: () => move(60), whileOnAir: 'keep' as const }
                : undefined,
          }),
          picture: () => `${canvas.width}, box ${box.v}`,
        };
      };
      const actions: Step[] = [[0, 'playAction'], update(1000, 'second')];
      expect(await liveAt(make, actions, [1200])).toEqual(['70, box 60']);
      expect(await seeks(make, actions, characteristics, [1200])).toEqual([
        [1200, 200, '70, box 60'],
      ]);
    });

    test.each([false, true])(
      'the next take measures the time of the reset (each write %s)',
      async (each) => {
        const make: Make = () => {
          const canvas = document.createElement('canvas');
          const d = {
            v: 7,
            ...(each && { [drawEachWrite]: true as const }),
            [drawTarget]({ time }: DrawInfo) {
              canvas.width = time;
            },
          };
          const box = { v: 0 };
          return {
            hooks: () => ({
              take: (_, data) =>
                data.text === 'second'
                  ? lin(box, 0, canvas.width, { duration: 100 })
                  : lin(d, 1, 5),
              takeout: nothing,
            }),
            picture: () => `${canvas.width}, box ${box.v}`,
          };
        };
        const actions: Step[] = [
          [0, 'playAction'],
          [2000, 'stopAction'],
        ];
        for (const times of [[2200], [2000, 2200]]) {
          const got = await seeks(make, actions, characteristics, times);
          expect(got.at(-1)).toEqual([2200, 200, '2000, box 0']);
        }
        actions.push(update(2400, 'second'), [2600, 'playAction']);
        expect(await liveAt(make, actions, [2800])).toEqual(['2000, box 2000']);
        expect(await seeks(make, actions, characteristics, [2800])).toEqual([
          [2800, 200, '2000, box 2000'],
        ]);
      }
    );

    test('a custom action measures the time painted at the stop', async () => {
      const make: Make = () => {
        const canvas = document.createElement('canvas');
        const d = {
          v: 7,
          [drawTarget]({ time }: DrawInfo) {
            canvas.width = time;
          },
        };
        const box = { v: 0 };
        return {
          hooks: () => ({
            take: () => lin(d, 1, 5),
            actions: {
              flash: () => lin(box, 0, canvas.width, { duration: 100 }),
              nothing,
            },
          }),
          picture: () => String(box.v),
        };
      };
      const actions: Step[] = [
        [0, 'playAction'],
        [2000, 'stopAction'],
        custom(2500, 'flash'),
      ];
      expect(await liveAt(make, actions, [2700])).toEqual(['2000']);
      expect(await seeks(make, actions, characteristics, [2700])).toEqual([
        [2700, 200, '2000'],
      ]);
    });

    test('a hook ahead of the frame sees an equal first value before queuing another action', async () => {
      const make: Make = () => {
        const c = canvas();
        const d = c.drawer('d', { own: 5 });
        const x = { v: 0 },
          y = { v: 0 };
        return {
          options: { whileAnimating: 'wait' },
          hooks: () => ({
            take: () => lin(d, 5, 5, { duration: 100 }),
            actions: {
              flash: () =>
                lin(x, 0, 60, { duration: c.shown === 'd5' ? 600 : 100 }),
              nothing: () => lin(y, 0, 100, { duration: 100 }),
            },
          }),
          picture: () => `${c.shown} x${x.v} y${y.v}`,
        };
      };
      const actions: Step[] = [
        [1000, 'playAction'],
        custom(1200, 'flash'),
        custom(1260, 'nothing'),
        [3000, 'stopAction'],
      ];
      expect(await liveAt(make, actions, [1400])).toEqual(['d5 x20 y0']);
      const got = await seeks(make, actions, characteristics, [500, 1400]);
      expect(got.at(-1)).toEqual([1400, 200, 'd5 x20 y0']);
    });

    test('a loop back at the same value keeps the change since the previous frame', async () => {
      const make: Make = () => {
        let shown = '';
        const d = {
          v: 7,
          [drawTarget]({ time }: DrawInfo) {
            shown = `${d.v}@${time}`;
          },
        };
        return {
          hooks: () => ({
            whileOnAir: () =>
              lin(d, 1, 5, { duration: 200, iterations: Infinity }),
            update: () => ({ in: nothing }),
            actions: { flash: nothing, nothing },
          }),
          picture: () => shown,
        };
      };
      const actions: Step[] = [
        [0, 'playAction'],
        update(500, 'first'),
        custom(700, 'flash'),
      ];
      const times = [560, 700, 700];
      const live = await liveAt(make, actions, times);
      expect(live).toEqual(['2.2@560', '1@700', '1@700']);
      expect(await seeks(make, actions, characteristics, times)).toEqual(
        times.map((t, i) => [t, 200, live[i]])
      );
    });

    test('reads what live shows at its event', async () => {
      const make = measuring('healthy');
      expect(await liveAt(make, steps, [1200])).toEqual([
        '70, box 60, read 60',
      ]);
      for (const list of [[1200], [500, 1200], [1700, 1200], [900, 1100]]) {
        const got = await seeks(make, steps, characteristics, list);
        for (const [t, status, shown] of got) {
          expect(status).toBe(200);
          if (t === 1200) expect(shown).toBe('70, box 60, read 60');
        }
      }
    });

    test('a frame before the hook fails only when planning reaches the failed draw', async () => {
      const got = await seeks(
        measuring('faulty'),
        steps,
        characteristics,
        [500]
      );
      // Whole planning stops before the hook. Otherwise it isn't due yet.
      expect(got).toEqual([
        whole
          ? [500, 500, '10, box 0, read undefined']
          : [500, 200, '35, box 0, read undefined'],
      ]);
    });

    test('and one after it 500, whether the draw painted or not', async () => {
      for (const role of ['faulty', 'twin'] as const) {
        const got = await seeks(
          measuring(role),
          steps,
          characteristics,
          [1200]
        );
        expect(got[0]![1]).toBe(500);
      }
    });

    // The action at 1120 waits for the one at 1000, whose duration is the
    // width it read: a hook must read the page of its event in planning too.
    test('gives an animation whose length moves a waiting action', async () => {
      const make: Make = () => {
        const element = document.createElement('canvas');
        const d = {
          v: 10,
          [drawTarget]() {
            element.width = d.v;
          },
        };
        const box = { x: 0, y: 0 };
        const move = (key: 'x' | 'y', to: number, duration: number) =>
          fromTo(
            box,
            { [key]: 0 },
            { [key]: to, duration, ease: 'linear' }
          ) as Animation;
        return {
          options: { whileAnimating: 'wait' },
          hooks: () => ({
            whileOnAir: () =>
              lin(d, 10, 110, { duration: 2000, iterations: Infinity }),
            actions: {
              flash: () => move('x', 60, element.width * 10),
              nothing: () => move('y', 100, 100),
            },
          }),
          picture: () => `${box.x},${box.y}`,
        };
      };
      const waiting: Step[] = [
        [0, 'playAction'],
        custom(1000, 'flash'),
        custom(1120, 'nothing'),
        [3000, 'stopAction'],
      ];
      expect(await liveAt(make, waiting, [1200, 1700])).toEqual([
        '20,0',
        '60,100',
      ]);
      for (const list of [[1200], [500, 1200], [1700, 1200]]) {
        const got = await seeks(make, waiting, characteristics, list);
        expect(got.at(-1)).toEqual([1200, 200, '20,0']);
      }
    });
  });

  // Item 389: which drawer of a canvas shows doesn't depend on when each one
  // last changed.
  describe('targets drawn after every write, on one canvas', () => {
    const over =
      (own: number, from: number, names: string[]): Make =>
      () => {
        const c = canvas();
        const under = c.drawer('under ', { own: 0 });
        const overlays = names.map((n) =>
          c.drawer(`${n} `, { own, each: true })
        );
        return {
          hooks: () => ({
            take: () =>
              fromTo(
                overlays,
                { v: from },
                { v: 5, duration: 400, ease: 'linear' }
              ),
            whileOnAir: () => lin(under, 10, 20, { iterations: Infinity }),
            actions: { flash: nothing, nothing },
          }),
          picture: () => c.shown,
        };
      };
    const steps: Step[] = [
      [0, 'playAction'],
      custom(1000, 'nothing'),
      [3000, 'stopAction'],
    ];
    test.each([
      ['one', over(7, 1, ['over']), ['over 2', 'over 4', 'over 5', 'over 5']],
      [
        'one that starts below zero',
        over(-1, -1, ['over']),
        ['over 0.5', 'over 3.5', 'over 5', 'over 5'],
      ],
      [
        'two, the last bound on top',
        over(7, 1, ['first', 'last']),
        ['last 2', 'last 4', 'last 5', 'last 5'],
      ],
    ])('%s: over the others, as live', async (_, make, shown) => {
      const times = [100, 300, 900, 1200];
      expect(await liveAt(make, steps, times)).toEqual(shown);
      for (const list of [
        ...times.map((t) => [t]),
        times,
        [1200, 300, 900, 100],
      ]) {
        const got = await seeks(make, steps, characteristics, list);
        for (const [t, status, picture] of got) {
          expect(status).toBe(200);
          expect(picture).toBe(shown[times.indexOf(t)]);
        }
      }
    });

    // A reset draws the one it closes too, and what a later period drew
    // since doesn't tell in which order.
    describe('after a reset has closed one', () => {
      const first = [custom(300, 'nothing'), custom(700, 'flash')];
      const swapped = [custom(300, 'flash'), custom(700, 'nothing')];
      const twoPeriods = (one: Step[], ...two: Step[]): Step[] => [
        [0, 'playAction'],
        ...one,
        [2000, 'stopAction'],
        [2600, 'playAction'],
        ...two,
      ];
      const make =
        (own: number): Make =>
        () => {
          const c = canvas();
          const plain = c.drawer('plain ', { own: 21 });
          const each = c.drawer('each ', { own, each: true });
          return {
            hooks: () => ({
              actions: {
                flash: () => lin(each, 1, 5),
                nothing: () => lin(plain, 1, 5),
              },
            }),
            picture: () => c.shown,
          };
        };
      test.each<[string, Step[], number[]]>([
        [
          'both used again',
          twoPeriods(first, custom(2700, 'flash'), custom(2900, 'nothing')),
          [3400, 2500, 2500, 1500],
        ],
        [
          'the other used again',
          twoPeriods(first, custom(2900, 'nothing')),
          [3400, 2500, 2500, 1500],
        ],
        [
          'the other used again, and last before the reset',
          twoPeriods(swapped, custom(2900, 'nothing')),
          [3400, 2500, 2500, 1500],
        ],
        [
          'in a third period',
          [
            ...twoPeriods(
              first,
              custom(2700, 'flash'),
              custom(2900, 'nothing')
            ),
            [4000, 'stopAction'],
            [5000, 'playAction'],
            custom(5200, 'nothing'),
          ],
          [5800, 4700, 2500],
        ],
      ])('seeks back are as live: %s', async (_, steps, times) => {
        const live = await liveAt(make(7), steps, times);
        const got = await seeks(make(7), steps, characteristics, times);
        expect(got).toEqual(times.map((t, i) => [t, 200, live[i]]));
      });

      test('a takeout shown before a cut is put back on a rebuild', async () => {
        const make: Make = () => {
          const c = canvas();
          const under = c.drawer('under ', { own: 24 });
          return {
            hooks: () => ({
              actions: { flash: () => lin(under, 1, 5), nothing },
              takeout: () =>
                timeline()
                  .add(
                    to(c.drawer('out ', { own: 21, each: true }), {
                      v: 5,
                      duration: 200,
                    }),
                    0
                  )
                  .add(lin({ v: 0 }, 1, 5), 300),
            }),
            picture: () => c.shown,
          };
        };
        const steps = twoPeriods([custom(700, 'flash')]);
        const times = [2400, 2860];
        const live = await liveAt(make, steps, times);
        expect(live).toEqual(['out 5', 'out 21']);
        const got = await seeks(make, steps, characteristics, times);
        expect(got).toEqual(times.map((t, i) => [t, 200, live[i]]));
      });

      test('of two closed by one reset, the one bound last shows', async () => {
        const two: Make = () => {
          const c = canvas();
          const early = c.drawer('early ', { own: 20, each: true });
          return {
            hooks: () => ({
              take: () => lin(early, 1, 5),
              whileOnAir: () =>
                to(c.drawer('late ', { own: 23, each: true }), {
                  v: 5,
                  duration: 200,
                  iterations: Infinity,
                }),
            }),
            picture: () => c.shown,
          };
        };
        const steps: Step[] = [
          [0, 'playAction'],
          [2000, 'stopAction'],
          [2600, 'playAction'],
        ];
        expect(await liveAt(two, steps, [2200])).toEqual(['late 23']);
        for (const times of [[2800, 2200], [2200], [1500, 2200]]) {
          const got = await seeks(two, steps, characteristics, times);
          expect(got.at(-1)).toEqual([2200, 200, 'late 23']);
        }
      });
    });
  });

  // The walk the frame was built on ran the action: a seek back to before it
  // still knows the target, and draws it again.
  test('a picture lost between seeks is drawn again before the action that binds it', async () => {
    const c = canvas();
    let failure: Error | undefined;
    const make: Make = () => {
      const d = c.drawer();
      const draw = (d as any)[drawTarget];
      Object.defineProperties(d, {
        [drawTarget]: {
          value: () => {
            failure = undefined;
            draw();
          },
        },
        [drawFailure]: { get: () => failure },
      });
      return {
        hooks: () => ({ actions: { flash: () => lin(d, 1, 5), nothing } }),
        picture: () => c.shown,
      };
    };
    const seek = await exported(
      make,
      [[0, 'playAction'], custom(1000, 'flash')],
      characteristics
    );
    expect(await seek(1200)).toEqual([1200, 200, '3']);
    expect(await seek(900)).toEqual([900, 200, '7']);
    failure = new Error('context lost');
    c.shown = 'lost';
    expect(await seek(900)).toEqual([900, 200, '7']);
  });

  // Item 386, unchanged: after a seek back, a delayed to() of a target that
  // render() or a hook made anew shows its own value over the earlier one's.
  test('a delayed to() of a new target after a seek back shows its own value', async () => {
    const make: Make = () => {
      const c = canvas();
      const next = () =>
        to(c.drawer(), { v: 5, duration: 200, delay: 150, ease: 'linear' });
      return {
        hooks: () => ({ update: () => ({ in: next }) }),
        picture: () => c.shown,
      };
    };
    const steps: Step[] = [
      [0, 'playAction'],
      update(500, 'a'),
      update(1000, 'b'),
    ];
    expect(await liveAt(make, steps, [1060])).toEqual(['5']);
    expect(await seeks(make, steps, characteristics, [1060])).toEqual([
      [1060, 200, '5'],
    ]);
    expect(await seeks(make, steps, characteristics, [1700, 1060])).toEqual([
      [1700, 200, '5'],
      [1060, 200, '7'],
    ]);
  });

  // Item 402. A build doesn't draw the takeout's frames, so nothing shows that
  // the reset after it changed the target back: the takeout's end is written
  // first, and the target is drawn at rest, as live has it.
  describe('a stop whose takeout animates a target', () => {
    const base: Step[] = [
      [0, 'playAction'],
      [1000, 'stopAction'],
    ];
    const orders = [
      [1600],
      [1400],
      [1600, 1700],
      [500, 1600],
      [1200, 1600],
      [1600, 1200, 1600],
    ];
    const over = (d: Drawer) =>
      to(d, { v: 5, duration: 200, iterations: Infinity });
    const graphics: [string, (c: Canvas) => Hooks, Step[]?][] = [
      [
        'one target',
        (c) => {
          const d = c.drawer();
          return () => ({ takeout: () => lin(d, 1, 5) });
        },
      ],
      [
        'drawn after every write',
        (c) => {
          const d = c.drawer('', { each: true });
          return () => ({ takeout: () => lin(d, 1, 5) });
        },
      ],
      [
        'that ends at its own value',
        (c) => {
          const d = c.drawer();
          return () => ({ takeout: () => lin(d, 1, 7) });
        },
      ],
      [
        'skipped',
        (c) => {
          const d = c.drawer();
          return () => ({ takeout: () => lin(d, 1, 5) });
        },
        [
          [0, 'playAction'],
          [1000, 'stopAction', { skipAnimation: true }],
        ],
      ],
      [
        'over a loop on the same canvas',
        (c) => {
          const [a, b] = [c.drawer('a'), c.drawer('b')];
          return () => ({
            whileOnAir: () => over(a),
            takeout: () => lin(b, 1, 5),
          });
        },
      ],
      [
        'over a loop drawn after every write',
        (c) => {
          const [a, b] = [c.drawer('a', { each: true }), c.drawer('b')];
          return () => ({
            whileOnAir: () => over(a),
            takeout: () => lin(b, 1, 5),
          });
        },
      ],
      [
        'two targets on one canvas',
        (c) => {
          const [a, b] = [c.drawer('a'), c.drawer('b')];
          return () => ({
            takeout: () =>
              timeline()
                .add(lin(a, 1, 5), 100)
                .add(lin(b, 1, 5), 0),
          });
        },
      ],
    ];
    test.each(graphics)(
      '%s: the frames after it show what live shows',
      async (name, hooks, steps = base) => {
        const make: Make = () => {
          const c = canvas();
          return { hooks: hooks(c), picture: () => c.shown };
        };
        for (const times of orders) {
          // Not after a seek back into the takeout: which of two targets on
          // one canvas draws last there differs from live, as it did.
          if (name.includes('loop drawn after') && times.length > 2) continue;
          const live = await liveAt(make, steps, times);
          expect(await seeks(make, steps, characteristics, times)).toEqual(
            times.map((t, k) => [t, 200, live[k]])
          );
        }
      }
    );

    const both = counted((d, plain) => ({
      takeout: () =>
        timeline()
          .add(lin(d, 1, 5), 0)
          .add(lin(plain, 1, 4), 0),
    }));

    test('one more write of the takeout, and one draw, at the time it ended', async () => {
      expect(await liveAt(both, base, [1800])).toEqual([
        '7@1400 22/22, plain 22',
      ]);
      // Whole planning draws it for the hooks it runs first, as it binds.
      expect(await seeks(both, base, characteristics, [1800])).toEqual([
        [1800, 200, whole ? '7@1400 4/2, plain 4' : '7@1400 2/1, plain 2'],
      ]);
      expect(await seeks(both, base, characteristics, [800, 1800])).toEqual([
        [800, 200, 'setup 0/0, plain 0'],
        [1800, 200, '7@1400 2/1, plain 2'],
      ]);
    });

    // The build has performed the reset already, and only draws there again.
    test('forward again after a seek back into it: drawn at its end', async () => {
      const got = await seeks(both, base, characteristics, [1800, 1300, 1800]);
      expect(got.map(([, , shown]) => shown.split(' ')[0])).toEqual([
        '7@1400',
        '4@1300',
        '7@1400',
      ]);
    });

    test("a takeout without one isn't written again", async () => {
      const make = counted((d, plain) => ({
        take: () => lin(d, 1, 5),
        takeout: () => lin(plain, 1, 4),
      }));
      const got = await seeks(make, base, characteristics, [900, 1800]);
      expect(got.map(([, , shown]) => shown.split('plain ')[1])).toEqual([
        '0',
        '0',
      ]);
    });

    // Planned ahead of the first frame: a build that starts at the later
    // render has no takeout to put back.
    test('a data change off air after it, in the plan of an earlier frame', async () => {
      const make: Make = () => {
        const c = canvas();
        const d = c.drawer();
        return {
          hooks: () => ({ takeout: () => lin(d, 1, 5) }),
          picture: () => c.shown,
        };
      };
      const steps: Step[] = [
        ...base,
        update(1700, 'New'),
        [2000, 'playAction'],
      ];
      for (const times of [
        [900, 3000],
        [900, 1600, 3000],
        [900, 1800],
      ]) {
        const live = await liveAt(make, steps, times);
        expect(live).toEqual(['setup', ...times.slice(1).map(() => '7')]);
        expect(await seeks(make, steps, characteristics, times)).toEqual(
          times.map((t, k) => [t, 200, live[k]])
        );
      }
      // Played with data while on air: the update later has the same data.
      const again: Step[] = [
        [0, 'playAction'],
        [1000, 'playAction', { data: { text: 'New' } }],
        [2000, 'stopAction'],
        update(2600, 'Newer'),
      ];
      const live = await liveAt(make, again, [500, 2800]);
      expect(await seeks(make, again, characteristics, [500, 2800])).toEqual([
        [500, 200, live[0]],
        [2800, 200, live[1]],
      ]);
    });

    test('once a frame has shown it at rest, a long seek starts late again', async () => {
      const renders = async (times: number[]) => {
        let count = 0;
        const make: Make = () => {
          const c = canvas();
          const d = c.drawer();
          return {
            hooks: () => ({
              render: () => void count++,
              takeout: () => lin(d, 1, 5),
            }),
            picture: () => c.shown,
          };
        };
        const steps = [
          ...base,
          ...[1, 2, 3, 4, 5].map((n) => update(1700 + 100 * n, `${n}`)),
        ];
        const seek = await exported(make, steps, characteristics);
        // Planned to the end first.
        for (const t of [900, ...times]) await seek(t);
        count = 0;
        expect(await seek(3000)).toEqual([3000, 200, '7']);
        return count;
      };
      // Whole planning has walked past the takeout at the first seek, and
      // performs it again unless a frame has shown its end. By default only
      // the last seek plans that far. The test mode always starts from the
      // load, and plans too.
      // The frame at 1400, its last, is one that has.
      expect([
        await renders([]),
        await renders([1400]),
        await renders([1600]),
      ]).toEqual(
        { default: [5, 5, 5], whole: [5, 1, 1], check: [11, 11, 11] }[planning]
      );
    });

    // It has its own value then, though live still shows setup's picture: a
    // picture once drawn can't be taken back. The docs say so.
    test('a seek back to before it, once a frame has shown it at rest: at rest', async () => {
      const make: Make = () => {
        const c = canvas();
        const d = c.drawer();
        return {
          hooks: () => ({ takeout: () => lin(d, 1, 5) }),
          picture: () => c.shown,
        };
      };
      const times = [1600, 500];
      expect(await liveAt(make, base, times)).toEqual(['7', 'setup']);
      expect(await seeks(make, base, characteristics, times)).toEqual([
        [1600, 200, '7'],
        [500, 200, '7'],
      ]);
    });

    // Whole planning runs the last take() for this frame too. The takeout's
    // end isn't written for it, as the frame comes before that: the target
    // would be drawn, and show its own value from then on.
    test("a frame before it, planned past the next take after an update in place: setup's picture", async () => {
      const make: Make = () => {
        const c = canvas();
        const d = c.drawer();
        return {
          hooks: () => ({
            update: () => ({}),
            takeout: () => lin(d, 1, 5),
          }),
          picture: () => c.shown,
        };
      };
      const steps: Step[] = [
        [0, 'playAction'],
        update(500, 'new'),
        [2000, 'stopAction'],
        [2600, 'playAction'],
      ];
      expect(await liveAt(make, steps, [300])).toEqual(['setup']);
      expect(await seeks(make, steps, characteristics, [300])).toEqual([
        [300, 200, 'setup'],
      ]);
    });

    const twice: Step[] = [
      [0, 'playAction'],
      [1000, 'stopAction'],
      [2000, 'playAction'],
      [3000, 'stopAction'],
      update(3700, 'New'),
    ];
    const only = counted((d) => ({ takeout: () => lin(d, 1, 5) }));

    // A frame after the first shows the target at rest, which leaves the
    // second still to perform.
    test('two stops: each is performed, whatever frame came before', async () => {
      const first = (shown?: string) => shown!.split(' ')[0];
      for (const times of [
        [300, 1800, 4000],
        [1800, 4000],
        [300, 4000],
        [300, 1800, 2500, 4000],
        [4000],
      ]) {
        const live = await liveAt(only, twice, times);
        expect(first(live.at(-1))).toBe('7@3400');
        const got = await seeks(only, twice, characteristics, times);
        expect(
          got.map(([t, status, shown]) => [t, status, first(shown)])
        ).toEqual(times.map((t, k) => [t, 200, first(live[k])]));
      }
    });

    test('two stops, the second of which cannot draw its end: 500', async () => {
      const make: Make = () => {
        let shown = 'setup';
        const d = {
          v: 7,
          [drawTarget]({ time }: DrawInfo) {
            if (time === 3400) throw new RangeError('radius');
            shown = `${d.v}`;
          },
        };
        return {
          hooks: () => ({ takeout: () => lin(d, 1, 5) }),
          picture: () => shown,
        };
      };
      for (const times of [[4000], [1800, 4000], [300, 1800, 4000]]) {
        const got = await seeks(make, twice, characteristics, times);
        expect(got.at(-1)![1]).toBe(500);
      }
    });
  });

  // An update that plays the takeout and a new take resets between them. Its
  // takeout's end is written before that reset, as a stop's is.
  describe('a retake whose takeout animates a target', () => {
    const base: Step[] = [
      [0, 'playAction'],
      update(1000, 'b'),
      [3000, 'stopAction'],
    ];
    const orders = [
      [1800],
      [1400],
      [800, 1800],
      [1200, 1800],
      [1800, 2700],
      [1800, 1200, 1800],
      [1800, 3200, 3600],
      [3600],
    ];
    const refuse = (text: unknown) => {
      if (text === 'b') throw new UnsupportedError('b');
    };
    const drawn: [string, Traits][] = [
      ['ordinary', {}],
      ['drawn after every write', { each: true }],
    ];
    const graphics: [string, (c: Canvas, d: Drawer) => Hooks, Step[]?][] = [
      [
        'alone',
        (_, d) => () => ({ update: nothing, takeout: () => lin(d, 1, 5) }),
      ],
      [
        'and a take on another target',
        (_, d) => {
          const box = { v: 0 };
          return () => ({
            update: nothing,
            take: () => lin(box, 0, 100),
            takeout: () => lin(d, 1, 5),
          });
        },
      ],
      // Off air after them: the reset is the cut's to perform in a build.
      [
        'whose take() refuses',
        (_, d) => () => ({
          update: nothing,
          take: (_step, { text }) => void refuse(text),
          takeout: () => lin(d, 1, 5),
        }),
        base.slice(0, 2),
      ],
      [
        'whose render() refuses',
        (_, d) => () => ({
          update: nothing,
          render: ({ text }) => refuse(text),
          takeout: () => lin(d, 1, 5),
        }),
        base.slice(0, 2),
      ],
    ];
    test.each(
      drawn.flatMap(([kind, traits]) =>
        graphics.map(
          ([name, hooks, steps]) => [name, kind, traits, hooks, steps] as const
        )
      )
    )(
      '%s, %s: the frames after it show what live shows',
      async (name, _kind, traits, hooks, steps = base) => {
        const refuses = name.includes('refuses');
        const make: Make = () => {
          const c = canvas();
          return {
            hooks: hooks(c, c.drawer('', traits)),
            picture: () => c.shown,
          };
        };
        for (const times of orders) {
          const live = await liveAt(make, steps, times);
          expect(live.at(-1)).toBe('7');
          const answer = (t: number) => (refuses && t >= 1400 ? 400 : 200);
          expect(await seeks(make, steps, characteristics, times)).toEqual(
            times.map((t, k) => [t, answer(t), live[k]])
          );
        }
      }
    );

    test('one more write of the takeout, and one draw, at the time it ended', async () => {
      const make = counted((d, plain) => ({
        update: nothing,
        takeout: () =>
          timeline()
            .add(lin(d, 1, 5), 0)
            .add(lin(plain, 1, 4), 0),
      }));
      expect(await liveAt(make, base, [1800])).toEqual([
        '7@1400 22/22, plain 22',
      ]);
      // The test mode draws it for a hook it runs first.
      expect(await seeks(make, base, characteristics, [1800])).toEqual([
        [
          1800,
          200,
          planning === 'check' ? '7@1400 4/2, plain 4' : '7@1400 2/1, plain 2',
        ],
      ]);
      // The frame at 800 writes nothing of the takeout planned after it.
      expect(await seeks(make, base, characteristics, [800, 1800])).toEqual([
        [800, 200, 'setup 0/0, plain 0'],
        [1800, 200, '7@1400 2/1, plain 2'],
      ]);
    });

    // The reset draws what the take left. No later build has to start at that
    // take for it, so a long seek starts late.
    test('a retake without a takeout, after a take that animated the target', async () => {
      const steps: Step[] = [
        [0, 'playAction'],
        update(1000, 'b'),
        ...[1, 2, 3, 4].map((n) => update(1500 + 100 * n, `${n}`)),
      ];
      let renders = 0;
      const make: Make = () => {
        const c = canvas();
        const d = c.drawer();
        return {
          hooks: () => ({
            render: () => void renders++,
            update: nothing,
            takeout: nothing,
            take: (_step, { text }) =>
              text === 'b' || Number(text) ? undefined : lin(d, 1, 5),
          }),
          picture: () => c.shown,
        };
      };
      const times = [900, 3000];
      const live = await liveAt(make, steps, times);
      expect(live).toEqual(['5', '7']);
      const seek = await exported(make, steps, characteristics);
      expect(await seek(900)).toEqual([900, 200, '5']);
      renders = 0;
      expect(await seek(3000)).toEqual([3000, 200, '7']);
      expect(renders).toBe({ default: 5, whole: 1, check: 11 }[planning]);
    });

    test('two retakes: each is performed, whatever frame came before', async () => {
      const steps: Step[] = [
        [0, 'playAction'],
        update(1000, 'b'),
        update(3000, 'c'),
      ];
      const make = counted((d) => ({
        update: nothing,
        takeout: () => lin(d, 1, 5),
      }));
      const first = (shown?: string) => shown!.split(' ')[0];
      for (const times of [
        [300, 1800, 4000],
        [1800, 4000],
        [300, 4000],
        [4000],
      ]) {
        const live = await liveAt(make, steps, times);
        expect(first(live.at(-1))).toBe('7@3400');
        const got = await seeks(make, steps, characteristics, times);
        expect(got.map(([, status]) => status)).toEqual(times.map(() => 200));
        expect(got.map(([, , shown]) => first(shown))).toEqual(live.map(first));
      }
    });

    // Planning goes on past the frame, as an update in place before the
    // retake makes it do by default too. The end of a takeout after the frame
    // isn't written there: the target would have changed, and be drawn at
    // rest before the takeout has begun.
    describe('the frames before it, after an update in place', () => {
      const inPlace: Step[] = [
        [0, 'playAction'],
        update(500, 'a'),
        update(1000, 'b'),
      ];
      const flashing: Step[] = [
        ...inPlace.slice(0, 2),
        custom(700, 'flash'),
        inPlace[2]!,
      ];
      const wait: O = { whileAnimating: 'wait' };
      const late = (d: Drawer) =>
        timeline().add(to(d, { v: 5, duration: 400, ease: 'linear' }), 300);
      const make =
        (
          takeout: (d: Drawer) => Animation,
          {
            traits,
            options,
            take,
          }: {
            traits?: Traits;
            options?: O;
            take?: boolean;
          } = {}
        ): Make =>
        () => {
          const c = canvas();
          const d = c.drawer('', traits);
          const box = { v: 0 };
          return {
            hooks: () => ({
              update: (_, { text }) => (text === 'b' ? undefined : {}),
              ...(take && { take: () => lin(box as Drawer, 0, 1) }),
              takeout: () => takeout(d),
              actions: {
                flash: () => lin(box as Drawer, 0, 1, { duration: 600 }),
                nothing,
              },
            }),
            picture: () => c.shown,
            options,
          };
        };
      const full = (d: Drawer) => lin(d, 1, 5);
      const traits: Traits = { fails: (v) => v === 7 };
      const cases: [string, Make, Step[], number[][]][] = [
        [
          'a takeout that animates it late',
          make(late),
          inPlace,
          [[900], [1000], [1100], [440, 1100], [1100, 1200]],
        ],
        ['and a take', make(late, { take: true }), inPlace, [[900], [1100]]],
        [
          'a retake that waits',
          make(late, { options: wait }),
          inPlace,
          [[900], [1040], [1100], [440, 1100], [700, 1100]],
        ],
        [
          'a retake behind an action',
          make(full, { options: wait }),
          flashing,
          [[1100], [440, 1100], [1200]],
        ],
        [
          'a target that cannot be drawn at rest',
          make(late, { traits }),
          inPlace,
          [[900], [1100], [440, 1100], [1100, 1100]],
        ],
        [
          'one that cannot, behind an action',
          make(full, { traits, options: wait }),
          flashing,
          [[1100], [440, 1100], [1100, 1100]],
        ],
      ];
      test.each(cases)(
        "%s: setup's picture, as live",
        async (_name, make, steps, orders) => {
          for (const times of orders) {
            const live = await liveAt(make, steps, times);
            expect(live).toEqual(times.map(() => 'setup'));
            expect(await seeks(make, steps, characteristics, times)).toEqual(
              times.map((t) => [t, 200, 'setup'])
            );
          }
        }
      );

      test.each([0, 160])(
        'a forward export, the target animated %i ms into the takeout',
        async (delay) => {
          const forward = make((d) =>
            timeline().add(
              to(d, { v: 5, duration: 200, ease: 'linear' }),
              delay
            )
          );
          const steps: Step[] = [...inPlace, [3000, 'stopAction']];
          const times = Array.from({ length: 90 }, (_, k) => 40 * (k + 1));
          const live = await liveAt(forward, steps, times);
          expect(new Set(live.slice(0, 24))).toEqual(new Set(['setup']));
          expect(live.at(-1)).toBe('7');
          expect(await seeks(forward, steps, characteristics, times)).toEqual(
            times.map((t, k) => [t, 200, live[k]])
          );
        }
      );
    });

    // The build that performs the takeout starts at a reset before it. Once a
    // frame has shown the takeout's end, the next goes on from that build:
    // started over at the retake's reset, it would run take() once more, and
    // draw the loop's target again, which still holds its first value.
    test('a forward export past it: take() runs, and a target that holds still is drawn, no extra time', async () => {
      const takes: number[] = [];
      const draws: string[] = [];
      let frame = 0;
      const make: Make = () => {
        const shown = { loop: 'setup', out: 'setup' };
        const drawer = (name: 'loop' | 'out', v: number): Drawer => {
          const d = {
            v,
            [drawTarget]({ time }: DrawInfo) {
              shown[name] = `${d.v}@${time}`;
              if (name === 'loop') draws.push(`${frame}: ${shown.loop}`);
            },
          };
          return d;
        };
        const loop = drawer('loop', 1);
        const out = drawer('out', 7);
        return {
          hooks: () => ({
            update: nothing,
            take: () => void takes.push(frame),
            takeout: () => lin(out, 1, 5),
            whileOnAir: () =>
              timeline().add(lin(loop, 1, 5, { iterations: Infinity }), 160),
          }),
          picture: () => `${shown.loop}, ${shown.out}`,
        };
      };
      const steps = base.slice(0, 2);
      const times = Array.from({ length: 60 }, (_, k) => 40 * (k + 1));
      const live = await liveAt(make, steps, times);
      takes.length = draws.length = 0;
      const seek = await exported(make, steps, characteristics);
      for (const [k, t] of times.entries()) {
        frame = t;
        const got = await seek(t);
        // Until the loop starts, its target has the time of the first frame.
        if (t > 160) expect(got).toEqual([t, 200, live[k]]);
      }
      expect(takes).toEqual(
        {
          default: [40, 1000, 1000, 1400],
          whole: [40, 40, 40, 1400],
          check: [40, 40, 1000, 1000, 1400],
        }[planning]
      );
      // The loop is let go of at 1400, and starts again from 1560.
      expect(draws.filter((d) => /^1(4|5[0-5])/.test(d))).toEqual([
        '1400: 1@1400',
        '1400: 1@1400',
      ]);
    });

    // A hook that reads the plan has export plan to the end, by default too.
    describe('two retakes, the plan read by take()', () => {
      const steps: Step[] = [
        [0, 'playAction'],
        update(1000, 'b'),
        update(3000, 'c'),
      ];
      const make =
        ({ fails, each }: { fails?: boolean; each?: boolean }): Make =>
        () => {
          let shown = 'setup';
          const d = {
            v: 7,
            [drawTarget]({ time }: DrawInfo) {
              if (fails && time === 3400) throw new RangeError('radius');
              shown = `${d.v}@${time}`;
            },
            ...(each && { [drawEachWrite]: true as const }),
          };
          return {
            hooks: (_, g) => ({
              update: nothing,
              take: () => void g.planned({}),
              takeout: () => lin(d, 1, 5),
            }),
            picture: () => shown,
          };
        };

      test('the first shows its own end', async () => {
        const times = [1800, 4000];
        expect(await liveAt(make({}), steps, times)).toEqual([
          '7@1400',
          '7@3400',
        ]);
        for (const fails of [false, true]) {
          const got = await seeks(
            make({ fails }),
            steps,
            characteristics,
            times
          );
          expect(got[0]).toEqual([1800, 200, '7@1400']);
          if (fails) expect(got[1]![1]).toBe(500);
          else expect(got[1]).toEqual([4000, 200, '7@3400']);
        }
      });

      // Pins what export does today; live shows 7@1400 at 1800. Reading the
      // plan runs the whole schedule's hooks at the first frame. The first
      // reset has drawn the target by then, so the second draws it too, before
      // it is due: one of the early draws in docs/pages/non-real-time.html.
      // Planned at a frame before the first takeout, the target isn't drawn.
      test('a target drawn after every write that fails at the second: a first seek between them answers 500', async () => {
        const failing = make({ fails: true, each: true });
        const statuses = async (times: number[]) =>
          (await seeks(failing, steps, characteristics, times)).map(
            ([, status]) => status
          );
        expect(await statuses([1800, 1800])).toEqual([500, 500]);
        expect(await statuses([300, 1800, 4000])).toEqual([200, 200, 500]);
      });
    });
  });
});

// Planning stops at the time sought, and the build goes on from it. Built
// from the load for each stretch, this export would render 1953 times.
test('a forward export renders and runs each hook once', async () => {
  let renders = 0;
  let hooks = 0;
  const made: Make = () => {
    const c = canvas();
    return {
      hooks: () => ({
        render: () => void renders++,
        take: () => {
          hooks++;
          return lin(c.drawer(), 1, 5);
        },
        update: () => ({
          in: () => {
            hooks++;
            return lin(c.drawer(), 1, 5);
          },
        }),
      }),
      picture: () => c.shown,
    };
  };
  const steps: Step[] = [
    [0, 'playAction'],
    ...Array.from({ length: 60 }, (_, i) => update(500 * (i + 1), `t${i}`)),
  ];
  const times = Array.from({ length: 763 }, (_, i) => 40 * i);
  const got = await seeks(made, steps, {}, times);
  expect(got.every(([, status]) => status === 200)).toBe(true);
  expect({ renders, hooks }).toEqual({ renders: 62, hooks: 61 });
});

// Random graphics: a canvas with a target drawn in a loop under two drawn
// after every write, hooks that read it, and seeks in any order.
test('random graphics show what live shows', async () => {
  let seed = 1;
  const random = () => {
    seed = (Math.imul(seed ^ (seed >>> 15), 1 | seed) + 0x6d2b79f5) | 0;
    return ((seed ^ (seed >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(random() * n);
  const seen = new Set<string>();
  for (let i = 0; i < 60; i++) {
    const own = [int(9), int(9), int(9)];
    const events = Array.from({ length: 2 + int(5) }, (_, k) => ({
      t: 300 + k * 260 + int(12) * 20,
      drawer: int(3),
      from: int(9),
      to: int(9),
      duration: 20 * (1 + int(20)),
      reads: random() < 0.4,
    }));
    const make: Make = () => {
      const c = canvas();
      const drawers = own.map((v, k) =>
        c.drawer(`${k}: `, { own: v, each: k > 0 })
      );
      const box = { x: 0 };
      const start = (id: string) => () => {
        const e = events[Number(id)]!;
        if (e.reads) {
          const [drawer, v] = c.shown.split(': ');
          const x = v ? 100 * (Number(drawer) + 1) + Number(v) : 1;
          return fromTo(box, { x: 0 }, { x, duration: 100 });
        }
        return lin(drawers[e.drawer]!, e.from, e.to, { duration: e.duration });
      };
      return {
        hooks: () => ({
          whileOnAir: () => lin(drawers[0]!, 1, 9, { iterations: Infinity }),
          update: (_: any, next: any) => ({ in: start(next.text) }),
        }),
        picture: () => `${c.shown}, box ${box.x}`,
      };
    };
    const steps: Step[] = [
      [0, 'playAction'],
      ...events.map((e, k) => update(e.t, String(k))),
    ];
    const times = Array.from({ length: 5 }, () => 20 * (1 + int(110)));
    const live = await liveAt(make, steps, times);
    live.forEach((s) => seen.add(s!));
    for (const [name, characteristics] of plannings) {
      const got = [
        ...(await seeks(make, steps, characteristics, times)),
        ...(await seeks(make, steps, characteristics, [times[0]!])),
      ];
      got.forEach(([t, status, shown], k) =>
        expect({ i, name, k, t, status, shown }).toEqual({
          i,
          name,
          k,
          t,
          status: 200,
          shown: live[k % 5],
        })
      );
    }
  }
  expect(seen.size).toBeGreaterThan(100);
});

// A loop paints the width. The update reads it to choose a retake or a
// change in place, then the first action reads it to time the second.
test('random updates and waiting actions measure the drawn page', async () => {
  let seed = 42;
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * n);
  };
  for (let i = 0; i < 30; i++) {
    const base = 10 + pick(30);
    const threshold = base + 20 + pick(40);
    const at = 20 * (30 + pick(20));
    const each = pick(2) === 1;
    const make: Make = () => {
      const canvas = document.createElement('canvas');
      canvas.width = base;
      const d = {
        v: base,
        ...(each && { [drawEachWrite]: true as const }),
        [drawTarget]() {
          canvas.width = Math.round(d.v);
        },
      };
      const box = { v: 0 },
        flash = { v: 0 },
        waiting = { v: 0 };
      return {
        options: { whileAnimating: 'wait' },
        hooks: () => ({
          take: (_, data) =>
            lin(box, 0, data.text === 'second' ? 10 : 0, { duration: 100 }),
          takeout: nothing,
          whileOnAir: () =>
            lin(d, base, base + 100, { duration: 2000, iterations: Infinity }),
          update: () =>
            canvas.width >= threshold
              ? {
                  in: () => lin(box, 0, 60, { duration: 100 }),
                  whileOnAir: 'keep' as const,
                }
              : undefined,
          actions: {
            flash: () =>
              lin(flash, 0, canvas.width, { duration: canvas.width * 20 }),
            nothing: () => lin(waiting, 0, 100, { duration: 200 }),
          },
        }),
        picture: () => [canvas.width, box.v, flash.v, waiting.v].join(','),
      };
    };
    const steps: Step[] = [
      [0, 'playAction'],
      update(at, 'second'),
      custom(1200, 'flash'),
      custom(1260, 'nothing'),
    ];
    const times = [400, 1100, 1400, 20 * (80 + pick(60)), 3200, 1400];
    const live = await liveAt(make, steps, times);
    for (const [name, characteristics] of plannings) {
      const got = await seeks(make, steps, characteristics, times);
      expect(got, `${name}, graphic ${i}`).toEqual(
        times.map((t, k) => [t, 200, live[k]])
      );
    }
  }
});
