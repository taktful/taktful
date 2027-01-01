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
  set,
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

    // Planning can hand its page over with the end of a takeout just
    // performed. Performed again, it would draw the target that was at rest
    // before the end at a later time.
    test.each<[string, Step[], number[], string]>([
      [
        'two stops',
        [
          [0, 'playAction'],
          [800, 'stopAction'],
          [1300, 'playAction'],
          [1400, 'stopAction'],
        ],
        [840, 1480],
        'a6.6@1480 b8@1200',
      ],
      [
        'a retake and a stop',
        [[0, 'playAction'], update(300, 'c'), [800, 'stopAction']],
        [600, 800],
        'a7@800 b8@700',
      ],
    ])(
      '%s: an end planning has performed is not performed again',
      async (_, steps, times, last) => {
        const make: Make = () => {
          const shown = { a: 'setup', b: 'setup' };
          const drawer = (name: 'a' | 'b', v: number): Drawer => {
            const d = {
              v,
              [drawTarget]({ time }: DrawInfo) {
                shown[name] = `${name}${d.v}@${time}`;
              },
            };
            return d;
          };
          const [a, b] = [drawer('a', 7), drawer('b', 8)];
          const linear = { ease: 'linear' as const };
          return {
            hooks: () => ({
              update: nothing,
              takeout: () =>
                timeline()
                  .add(to(a, { v: 5, duration: 400, ...linear }), 0)
                  .add(to(b, { v: 2, duration: 200, ...linear }), 100),
            }),
            picture: () => `${shown.a} ${shown.b}`,
          };
        };
        expect((await liveAt(make, steps, times)).at(-1)).toBe(last);
        const got = await seeks(make, steps, characteristics, times);
        expect(got.at(-1)).toEqual([times.at(-1), 200, last]);
      }
    );

    // Item 416. The frame between the takeouts draws the target for the
    // first; after it, the second's end is still to perform.
    describe('forward again after a seek back to between two stops', () => {
      const first = (shown?: string) => shown!.split(' ')[0];
      const skipped: Step[] = [
        ...twice.slice(0, 3),
        [3000, 'stopAction', { skipAnimation: true }],
      ];

      test.each<[string, Step[], number[], string[]]>([
        [
          'to after the second',
          twice,
          [4000, 1800, 4000],
          ['7@3400', '7@1400', '7@3400'],
        ],
        [
          'to its end',
          twice,
          [4000, 1800, 3400],
          ['7@3400', '7@1400', '7@3400'],
        ],
        [
          'twice',
          twice,
          [4000, 1800, 4000, 1800, 4000],
          ['7@3400', '7@1400', '7@3400', '7@1400', '7@3400'],
        ],
        // The data change at 3700 is where a build could start. Without it,
        // the build that went past both takeouts goes back and forth.
        [
          'by way of the first takeout, with no data change after the second',
          twice.slice(0, -1),
          [4000, 1300, 1800, 4000],
          ['7@3400', '4@1300', '7@1400', '7@3400'],
        ],
        [
          'by way of the first takeout, when the second is skipped',
          skipped,
          [4000, 1300, 4000],
          ['7@3000', '4@1300', '7@3000'],
        ],
        [
          'by way of the frames between them, when the second is skipped',
          skipped,
          [4000, 1300, 1800, 4000],
          ['7@3000', '4@1300', '7@1400', '7@3000'],
        ],
      ])(
        '%s: drawn at the end of the last takeout',
        async (_, steps, times, shown) => {
          expect((await liveAt(only, steps, times)).map(first)).toEqual(shown);
          const got = await seeks(only, steps, characteristics, times);
          expect(got.map(([t, status, s]) => [t, status, first(s)])).toEqual(
            times.map((t, k) => [t, 200, shown[k]])
          );
        }
      );

      // Only a build gets to the end of the schedule's last takeout.
      test('by way of the second takeout, the last step: drawn at its end', async () => {
        const steps = twice.slice(0, -1);
        const times = [4000, 3200, 1800, 4000];
        const live = await liveAt(only, steps, times);
        expect(first(live.at(-1))).toBe('7@3400');
        const got = await seeks(only, steps, characteristics, times);
        expect(got.at(-1)!.slice(0, 2)).toEqual([4000, 200]);
        expect(first(got.at(-1)![2])).toBe('7@3400');
      });

      test('a target only the first takeout animates keeps its time', async () => {
        const make: Make = () => {
          const shown = { a: 'setup', b: 'setup' };
          const drawer = (name: 'a' | 'b'): Drawer => {
            const d = {
              v: 7,
              [drawTarget]({ time }: DrawInfo) {
                shown[name] = `${name}${d.v}@${time}`;
              },
            };
            return d;
          };
          const [a, b] = [drawer('a'), drawer('b')];
          return {
            hooks: () => ({
              takeout: ({ text }) =>
                text === 'b'
                  ? lin(a, 1, 5)
                  : timeline()
                      .add(lin(a, 1, 5), 0)
                      .add(lin(b, 1, 5), 0),
            }),
            picture: () => `${shown.a} ${shown.b}`,
          };
        };
        const steps: Step[] = [
          ...twice.slice(0, 2),
          update(1900, 'b'),
          ...twice.slice(2),
        ];
        // From before both, the first is performed for b too, by a new build
        // or by one that went past them, which goes on.
        for (const [times, before] of [
          [[4000, 1800, 4000, 1800, 3400], 'a7@1400 b7@1400'],
          [[300, 4000], 'setup setup'],
          [[4000, 1300, 4000], 'a4@1300 b4@1300'],
        ] as const) {
          for (const list of [steps, steps.slice(0, -1)]) {
            const live = await liveAt(make, list, [...times]);
            expect(live).toContain(before);
            expect(live.at(-1)).toBe('a7@3400 b7@1400');
            const got = await seeks(make, list, characteristics, [...times]);
            expect(got.at(-1)).toEqual([times.at(-1), 200, live.at(-1)]);
            if (list === steps)
              expect(got).toEqual(times.map((t, k) => [t, 200, live[k]]));
          }
        }
      });

      // Without a later step to start at, whole planning and the test mode go
      // on from the build that went past both. By default it starts over.
      test('the other targets keep their times, and no hook runs again', async () => {
        let takes = 0;
        const make: Make = () => {
          const shown: Record<string, string> = {};
          const drawer = (name: string, v: number): Drawer => {
            const d = {
              v,
              [drawTarget]({ time }: DrawInfo) {
                shown[name] = `${name}${d.v}@${time}`;
              },
            };
            return d;
          };
          const [a, b, c] = [drawer('a', 7), drawer('b', 5), drawer('c', 1)];
          const linear = { ease: 'linear' as const };
          return {
            hooks: () => ({
              take: () => void takes++,
              whileOnAir: () =>
                timeline().add(
                  fromTo(
                    c,
                    { v: 1 },
                    { v: 5, duration: 400, iterations: Infinity, ...linear }
                  ),
                  300
                ),
              // b is at its reset value before the takeout ends.
              takeout: () =>
                timeline()
                  .add(lin(a, 1, 5), 0)
                  .add(
                    fromTo(b, { v: 1 }, { v: 5, duration: 200, ...linear }),
                    0
                  ),
            }),
            picture: () => Object.values(shown).sort().join(' '),
          };
        };
        const steps = twice.slice(0, -1);
        for (const times of [
          [4000, 1300, 1800, 4000],
          [4000, 3100, 4000],
        ]) {
          const live = await liveAt(make, steps, times);
          expect(live.at(-1)).toBe('a7@3400 b5@3400 c1@3400');
          const seek = await exported(make, steps, characteristics);
          for (const t of times.slice(0, -1)) await seek(t);
          takes = 0;
          expect(await seek(4000)).toEqual([4000, 200, live.at(-1)]);
          if (planning !== 'default') expect(takes).toBe(0);
        }
      });

      test('a target that can no longer be drawn at the second end: 500', async () => {
        let armed = false;
        const make: Make = () => {
          let shown = 'setup';
          const d = {
            v: 7,
            [drawTarget]({ time }: DrawInfo) {
              if (armed && time === 3400) throw new RangeError('radius');
              shown = `${d.v}@${time}`;
            },
          };
          return {
            hooks: () => ({ takeout: () => lin(d, 1, 5) }),
            picture: () => shown,
          };
        };
        const seek = await exported(make, twice, characteristics);
        expect(await seek(4000)).toEqual([4000, 200, '7@3400']);
        expect(await seek(1800)).toEqual([1800, 200, '7@1400']);
        armed = true;
        expect((await seek(4000))[1]).toBe(500);
      });

      // Nothing of the takeout shows before its end, so a build that went past
      // it has no change to write again.
      const atEnd: [string, number][] = [
        ['at its last instant', 400],
        ['less than 0.001 ms before its end', 399.9995],
      ];
      const takeouts =
        (
          animation: (d: Drawer) => Animation,
          offset: number,
          failsAt?: () => number | undefined
        ): Make =>
        () => {
          let shown = 'setup';
          const d = {
            v: 7,
            [drawTarget]({ time }: DrawInfo) {
              if (time === failsAt?.()) throw new RangeError('radius');
              shown = `${d.v}@${time}`;
            },
          };
          return {
            hooks: () => ({
              takeout: () =>
                timeline()
                  .add(to({ x: 0 }, { x: 1, duration: 400 }), 0)
                  .add(animation(d), offset),
            }),
            picture: () => shown,
          };
        };
      const setOnly = (offset: number, failsAt?: () => number | undefined) =>
        takeouts((d) => set(d, { v: 5 }), offset, failsAt);

      // The frames before the first end aren't compared: live has not drawn
      // the target there.
      test.each(atEnd)(
        'a target the takeouts set %s: drawn at the end',
        async (_, offset) => {
          for (const steps of [twice, twice.slice(0, -1)]) {
            const times = [4000, 1300, 1800, 4000, 1300, 3400];
            const make = setOnly(offset);
            const live = await liveAt(make, steps, times);
            expect(live).toEqual([
              '7@3400',
              'setup',
              '7@1400',
              '7@3400',
              'setup',
              '7@3400',
            ]);
            const got = await seeks(make, steps, characteristics, times);
            expect(got.filter(([t]) => t !== 1300)).toEqual(
              times.map((t, k) => [t, 200, live[k]]).filter(([t]) => t !== 1300)
            );
          }
        }
      );

      test.each(atEnd)(
        'a target the takeouts set %s, and can no longer be drawn then: 500',
        async (_, offset) => {
          let failsAt: number | undefined;
          const seek = await exported(
            setOnly(offset, () => failsAt),
            twice.slice(0, -1),
            characteristics
          );
          for (const t of [4000, 1300, 1800])
            expect((await seek(t))[1]).toBe(200);
          failsAt = 3400;
          expect((await seek(4000))[1]).toBe(500);
        }
      );

      // No frame has a time just before a takeout's end.
      const eased = (d: Drawer) =>
        fromTo(
          d,
          { v: 1 },
          {
            v: 5,
            duration: 400,
            ease: (x) => {
              if (x > 0.99999 && x < 1) throw new Error('synthetic');
              return x;
            },
          }
        );
      const setBy = (d: Drawer) => {
        let { v } = d;
        Object.defineProperty(d, 'v', {
          configurable: true,
          enumerable: true,
          get: () => v,
          set: (next: number) => {
            if (next > 4.9999 && next < 5) throw new Error('synthetic');
            v = next;
          },
        });
        return lin(d, 1, 5);
      };
      test.each([
        ['an ease', eased],
        ['a setter', setBy],
      ])(
        '%s that throws just before the takeouts end: still drawn at the end',
        async (_, animation) => {
          const make = takeouts(animation, 0);
          const steps = twice.slice(0, -1);
          for (const times of [
            [4000],
            [4000, 1300, 4000],
            [4000, 1300, 1800, 4000],
          ]) {
            const live = await liveAt(make, steps, times);
            expect(live.at(-1)).toBe('7@3400');
            expect(await seeks(make, steps, characteristics, times)).toEqual(
              times.map((t, k) => [t, 200, live[k]])
            );
          }
        }
      );

      test.each<[string, (own: Drawer) => Animation]>([
        [
          'let go before their end',
          (own) => lin(own, 6, 5, { fill: 'none', duration: 200 }),
        ],
        ['make anew each time', () => lin(canvas().drawer(), 1, 5)],
      ])(
        'a target the takeouts %s: no hook runs again',
        async (_, animation) => {
          let takes = 0;
          const make: Make = () => {
            const own = canvas().drawer();
            return {
              hooks: () => ({
                take: () => void takes++,
                takeout: () =>
                  timeline()
                    .add(to({ x: 0 }, { x: 1, duration: 400 }), 0)
                    .add(animation(own), 0),
              }),
              picture: () => '',
            };
          };
          const seek = await exported(
            make,
            twice.slice(0, -1),
            characteristics
          );
          for (const t of [4000, 1100, 1800]) await seek(t);
          takes = 0;
          expect((await seek(4000))[1]).toBe(200);
          if (planning !== 'default') expect(takes).toBe(0);
        }
      );

      // Which time it shows isn't right yet: live draws it in the first frame
      // after it is let go, at 3220 here, and export skips that.
      test('a target the takeouts let go before their end: not drawn for a time just before the end', async () => {
        const times = [4000, 1300, 1800, 4000, 1300, 3400];
        const got = await seeks(
          takeouts((d) => lin(d, 6, 5, { fill: 'none', duration: 200 }), 0),
          twice.slice(0, -1),
          characteristics,
          times
        );
        const drawn = got.map(([, , shown]) => shown.split('@')[1] ?? 0);
        expect(drawn.filter((t) => !Number.isInteger(+t))).toEqual([]);
      });

      test('once a frame has shown it again, the next starts late again', async () => {
        let renders = 0;
        const make: Make = () => {
          const c = canvas();
          const d = c.drawer();
          return {
            hooks: () => ({
              render: () => void renders++,
              takeout: () => lin(d, 1, 5),
            }),
            picture: () => c.shown,
          };
        };
        const steps = [
          ...twice,
          ...[1, 2, 3].map((n) => update(4000 + 100 * n, `${n}`)),
        ];
        const seek = await exported(make, steps, characteristics);
        for (const t of [4500, 1800, 4000]) await seek(t);
        renders = 0;
        expect(await seek(4500)).toEqual([4500, 200, '7']);
        // The test mode's build goes on through the three updates.
        expect(renders).toBe(planning === 'check' ? 3 : 1);
      });
    });

    // Item 419. The second takeout drew the target after the first's end, so
    // the first is performed again for a frame between them.
    describe('back to between two stops', () => {
      const first = (shown?: string) => shown!.split(' ')[0];
      const last = twice.slice(0, -1);
      const skipped: Step[] = [
        ...twice.slice(0, 3),
        [3000, 'stopAction', { skipAnimation: true }],
      ];
      const thrice: Step[] = [
        ...last,
        [4000, 'playAction'],
        [5000, 'stopAction'],
      ];
      /**
       * Named targets, each shown as `name value@time of the draw`: on a
       * canvas each (`picture`), and on one they share (`painted`).
       */
      const named = (own: Record<string, number>) => {
        let last = 'setup';
        const shown: Record<string, string> = {};
        const drawers = Object.entries(own).map(([name, v]): Drawer => {
          shown[name] = `${name} setup`;
          const d = {
            v,
            [drawTarget]({ time }: DrawInfo) {
              last = shown[name] = `${name}${d.v}@${time}`;
            },
          };
          return d;
        });
        return {
          drawers,
          picture: () => Object.values(shown).join(' '),
          painted: () => last,
        };
      };

      test.each<[string, Step[], number[], string[]]>([
        ['from after the second', last, [4000, 1800], ['7@3400', '7@1400']],
        [
          'by way of the second',
          last,
          [4000, 3200, 1800],
          ['7@3400', '3@3200', '7@1400'],
        ],
        ['from in the second', last, [3200, 1800], ['3@3200', '7@1400']],
        ['from its start', last, [3000, 1800], ['1@3000', '7@1400']],
        [
          'from its end to the end of the first',
          last,
          [3400, 1400],
          ['7@3400', '7@1400'],
        ],
        [
          'from after the second to its end, and to the end of the first',
          last,
          [4000, 3400, 1400],
          ['7@3400', '7@3400', '7@1400'],
        ],
        [
          'by way of the first',
          last,
          [4000, 1200, 1800],
          ['7@3400', '3@1200', '7@1400'],
        ],
        [
          'again and again',
          last,
          [4000, 1800, 4000, 1800, 3200, 1800, 1600, 3400, 1400, 4000, 1900],
          [
            '7@3400',
            '7@1400',
            '7@3400',
            '7@1400',
            '3@3200',
            '7@1400',
            '7@1400',
            '7@3400',
            '7@1400',
            '7@3400',
            '7@1400',
          ],
        ],
        [
          'when the second is skipped',
          skipped,
          [4000, 1800],
          ['7@3000', '7@1400'],
        ],
        [
          'with a data change after the second',
          twice,
          [4000, 1800, 3200, 1800],
          ['7@3400', '7@1400', '3@3200', '7@1400'],
        ],
        // 3900 is built from the data change before it, so the program holds
        // neither takeout. 1800 could be too, from the one at 1600.
        [
          'from a frame that started after both',
          [
            ...twice.slice(0, 2),
            update(1600, '0'),
            ...twice.slice(2),
            update(4100, '1'),
          ],
          [4500, 3900, 1800],
          ['7@3400', '7@3400', '7@1400'],
        ],
        [
          'with three stops',
          thrice,
          [6000, 3800, 1800, 5200, 3800, 3200, 1800],
          [
            '7@5400',
            '7@3400',
            '7@1400',
            '3@5200',
            '7@3400',
            '3@3200',
            '7@1400',
          ],
        ],
      ])(
        '%s: drawn at the end of the takeout before the frame',
        async (_, steps, times, shown) => {
          expect((await liveAt(only, steps, times)).map(first)).toEqual(shown);
          const got = await seeks(only, steps, characteristics, times);
          expect(got.map(([t, status, s]) => [t, status, first(s)])).toEqual(
            times.map((t, k) => [t, 200, shown[k]])
          );
        }
      );

      test('two targets, one of which the second takeout animates: each its own time', async () => {
        for (const text of ['a', 'b']) {
          const make: Make = () => {
            const {
              drawers: [a, b],
              picture,
            } = named({ a: 7, b: 8 });
            return {
              hooks: () => ({
                takeout: (data) => {
                  const animations = timeline();
                  if (data.text !== 'b') animations.add(lin(a!, 1, 5), 0);
                  if (data.text !== 'a') animations.add(lin(b!, 1, 5), 0);
                  return animations;
                },
              }),
              picture,
            };
          };
          const steps = [
            ...last.slice(0, 2),
            update(1900, text),
            ...last.slice(2),
          ];
          for (const times of [
            [4000, 1800, 4000, 1800],
            [4000, 3200, 1800],
          ]) {
            const live = await liveAt(make, steps, times);
            expect(live.at(-1)).toBe('a7@1400 b8@1400');
            expect(live[0]).toBe(
              text === 'a' ? 'a7@3400 b8@1400' : 'a7@1400 b8@3400'
            );
            expect(await seeks(make, steps, characteristics, times)).toEqual(
              times.map((t, k) => [t, 200, live[k]])
            );
          }
        }
      });

      // The first take leaves b at 6 until the first takeout's end, which is
      // performed for a. Performed alone, it would draw b then.
      test('another target a takeout between them animates: its own time', async () => {
        const make: Make = () => {
          const {
            drawers: [a, b],
            picture,
          } = named({ a: 7, b: 8 });
          return {
            hooks: () => ({
              update: () => ({}),
              take: (_, { text }) => lin(text === 'b' ? { v: 0 } : b!, 0, 6),
              takeout: ({ text }) => lin(text === 'b' ? b! : a!, 1, 5),
            }),
            picture,
          };
        };
        // The frame is after both updates: before one, the build starts over.
        const steps: Step[] = [
          ...last.slice(0, 3),
          update(2500, 'b'),
          ...thrice.slice(3, 5),
          update(4500, 'a'),
          ...thrice.slice(5),
        ];
        for (const times of [
          [6000, 4700],
          [6000, 4700, 5200, 4700],
        ]) {
          const live = await liveAt(make, steps, times);
          expect(live.at(-1)).toBe('a7@1400 b8@3400');
          const got = await seeks(make, steps, characteristics, times);
          expect(got).toEqual(times.map((t, k) => [t, 200, live[k]]));
        }
      });

      // Live has not drawn b yet at 2700. Export has no picture of setup's to
      // go back to, but draws it for a time a frame can have.
      test('a target only the second takeout animates: not drawn for a time just before the first end', async () => {
        const make: Make = () => {
          const {
            drawers: [a, b],
            picture,
          } = named({ a: 7, b: 8 });
          return {
            hooks: () => ({
              update: () => ({}),
              takeout: ({ text }) =>
                text === 'b'
                  ? timeline()
                      .add(lin(a!, 1, 5), 0)
                      .add(lin(b!, 1, 5), 0)
                  : lin(a!, 1, 5),
            }),
            picture,
          };
        };
        const steps = [
          ...last.slice(0, 3),
          update(2500, 'b'),
          ...last.slice(3),
        ];
        const got = await seeks(make, steps, characteristics, [3200, 2700]);
        expect(got.map(([, status]) => status)).toEqual([200, 200]);
        const [a, b] = got[1]![2].split(/ (?=b)/);
        expect(a).toBe('a7@1400');
        expect(b).toMatch(/^b8@\d+$/);
      });

      test('a target that can no longer be drawn at the first end: 500', async () => {
        for (const before of [[4000], [3200], [4000, 3200]]) {
          let armed = false;
          const make: Make = () => {
            let shown = 'setup';
            const d = {
              v: 7,
              [drawTarget]({ time }: DrawInfo) {
                if (armed && time === 1400) throw new RangeError('radius');
                shown = `${d.v}@${time}`;
              },
            };
            return {
              hooks: () => ({ takeout: () => lin(d, 1, 5) }),
              picture: () => shown,
            };
          };
          const seek = await exported(make, last, characteristics);
          for (const t of before) expect((await seek(t))[1]).toBe(200);
          armed = true;
          expect((await seek(1800))[1]).toBe(500);
          expect((await seek(1800))[1]).toBe(500);
          armed = false;
          expect(await seek(1800)).toEqual([1800, 200, '7@1400']);
          expect(await seek(4000)).toEqual([4000, 200, '7@3400']);
        }
      });

      // The build that went past the second takeout holds it in whole
      // planning and the test mode. That alone doesn't owe the first again.
      test("the frames after it don't perform the first again", async () => {
        for (const before of [
          [4000, 1800],
          [3200, 1800],
        ]) {
          const seek = await exported(only, last, characteristics);
          let shown = '';
          for (const t of before) [, , shown] = await seek(t);
          expect(first(shown)).toBe('7@1400');
          for (const t of [1820, 1900, 1700, 1600])
            expect(await seek(t)).toEqual([t, 200, shown]);
        }
      });

      // By default the build starts over, and draws the first on its way.
      test.skipIf(planning === 'default')(
        'only the latest before the frame is performed again',
        async () => {
          // Just before an end the target is almost at 5.
          let ends = 0;
          const make: Make = () => {
            let v = 7;
            const d = {
              get v() {
                return v;
              },
              set v(next: number) {
                v = next;
                if (next > 4.99 && next < 5) ends++;
              },
              [drawTarget]: nothing,
            };
            return {
              hooks: () => ({ takeout: () => lin(d, 1, 5) }),
              picture: () => '',
            };
          };
          const seek = await exported(make, thrice, characteristics);
          await seek(6000);
          ends = 0;
          expect((await seek(3800))[1]).toBe(200);
          expect(ends).toBe(1);
        }
      );

      test('no hook runs again while the program holds the first', async () => {
        const ran: string[] = [];
        const make: Make = () => {
          const { drawers, picture } = named({ a: 7 });
          return {
            hooks: () => ({
              take: () => void ran.push('take'),
              takeout: () => {
                ran.push('takeout');
                return lin(drawers[0]!, 1, 5);
              },
            }),
            picture,
          };
        };
        const seek = await exported(make, last, characteristics);
        await seek(4000);
        ran.length = 0;
        expect(await seek(1800)).toEqual([1800, 200, 'a7@1400']);
        // By default planning has let go of it, and the build starts over.
        expect(ran).toEqual(planning === 'default' ? ['take', 'takeout'] : []);
      });

      // The program can hold a takeout whose drawer a later render closed.
      // The write just before its end would draw that one again.
      describe('a drawer that a later render closes is not drawn again', () => {
        /** Drawer a, and b, which a render of other data closes. */
        const closing =
          (own: Partial<Hooks>, state: { closed: number }): Make =>
          () => {
            let shown = '';
            const {
              drawers: [a],
              picture,
            } = named({ a: 7 });
            const makeB = (text: string) => {
              shown = `b-${text} setup`;
              const b = {
                v: 8,
                open: true,
                [drawTarget]({ time }: DrawInfo) {
                  if (!b.open) {
                    state.closed++;
                    throw new Error('closed');
                  }
                  shown = `b-${text} ${b.v}@${time}`;
                },
              };
              return b;
            };
            let text: string | undefined;
            let b: ReturnType<typeof makeB> | undefined;
            return {
              hooks: () => ({
                ...own,
                update: nothing,
                render: (data) => {
                  if (data.text === text) return;
                  if (b) b.open = false;
                  b = makeB((text = data.text));
                },
                takeout: (data) =>
                  data.text === 'b'
                    ? lin(a!, 1, 5)
                    : timeline()
                        .add(lin(a!, 1, 5), 0)
                        .add(lin(b!, 1, 5), 0),
              }),
              picture: () => `${picture()} ${shown}`,
            };
          };
        const between = [
          ...last.slice(0, 2),
          update(1900, 'b'),
          ...last.slice(2),
        ];
        // An update that plays the takeout renders at its end.
        const atEnd: Step[] = [
          [0, 'playAction'],
          update(800, 'b'),
          [1300, 'stopAction'],
          [1900, 'playAction'],
        ];
        test.each<[string, Partial<Hooks>]>([
          ['', {}],
          [', without checkpoints', { checkpoints: false }],
        ])('at 1900 or at its end%s', async (_, own) => {
          for (const [steps, times] of [
            [between, [4000, 3200, 2800, 2820, 4000]],
            [between, [4000, 2800, 2820, 4000]],
            [atEnd, [1760, 1280, 1760]],
            [atEnd, [1760, 1320, 1280]],
          ] as const) {
            const state = { closed: 0 };
            const make = closing(own, state);
            const live = await liveAt(make, steps, [...times]);
            expect(state.closed).toBe(0);
            const got = await seeks(make, steps, characteristics, [...times]);
            expect(got).toEqual(times.map((t, k) => [t, 200, live[k]]));
            expect(state.closed).toBe(0);
          }
        });
      });

      // The first end performed again and the later takeout written over it
      // would draw e too, which is at the same value: last, over d, and told
      // the frame's time.
      test('a target the later takeout has not come to is not drawn for the frame', async () => {
        const make =
          (shared: boolean): Make =>
          () => {
            const {
              drawers: [d, e],
              picture,
              painted,
            } = named({ d: 7, e: 8 });
            return {
              hooks: () => ({
                update: nothing,
                takeout: () =>
                  timeline()
                    .add(to(d!, { v: 5, duration: 400, ease: 'linear' }), 0)
                    .add(to(e!, { v: 2, duration: 200, ease: 'linear' }), 100),
              }),
              picture: shared ? painted : picture,
            };
          };
        const stops: Step[] = [
          [0, 'playAction'],
          [800, 'stopAction'],
          [1200, 'playAction'],
          [1300, 'stopAction'],
          [1900, 'playAction'],
        ];
        const retake: Step[] = [
          [0, 'playAction'],
          update(800, 'b'),
          ...stops.slice(3),
        ];
        for (const [steps, times, painted, own] of [
          [stops, [1760, 1320], 'd6.9@1320', 'd6.9@1320 e8@1200'],
          [stops, [1760, 1280, 1300], 'd7@1300', 'd7@1300 e8@1200'],
          [stops, [1760, 1280, 1320], 'd6.9@1320', 'd6.9@1320 e8@1200'],
          [stops, [1760, 1320, 1280, 1320], 'd6.9@1320', 'd6.9@1320 e8@1200'],
          [stops, [1760, 700, 1320], 'd6.9@1320', 'd6.9@1320 e8@1200'],
          [retake, [1760, 1280, 1320], 'd6.9@1320', 'd6.9@1320 e8@1200'],
          [last, [4000, 3080], 'd6.6@3080', 'd6.6@3080 e8@1400'],
          [last, [3080, 1800, 3080], 'd6.6@3080', 'd6.6@3080 e8@1400'],
        ] as const)
          for (const [shared, shown] of [
            [true, painted],
            [false, own],
          ] as const) {
            const live = await liveAt(make(shared), steps, [...times]);
            expect(live.at(-1)).toBe(shown);
            const got = await seeks(make(shared), steps, characteristics, [
              ...times,
            ]);
            expect(got.at(-1)).toEqual([times.at(-1), 200, shown]);
          }
      });

      // That start-over is for the frames before the later takeout comes to
      // its target, once. The others go on in the program.
      test.skipIf(planning === 'default')(
        'back and forth past a delayed target: hooks run again only for a frame in the delay',
        async () => {
          let takeouts = 0;
          const make: Make = () => {
            const {
              drawers: [d, e],
              picture,
            } = named({ d: 7, e: 8 });
            return {
              hooks: () => ({
                takeout: () => {
                  takeouts++;
                  return timeline()
                    .add(lin(d!, 7, 5), 0)
                    .add(to(e!, { v: 2, duration: 200 }), 100);
                },
              }),
              picture,
            };
          };
          const seek = await exported(make, last, characteristics);
          await seek(4000);
          takeouts = 0;
          for (const t of [1800, 4000, 1800, 3200, 1800, 3400, 1800])
            expect((await seek(t))[1]).toBe(200);
          expect(takeouts).toBe(0);
          expect((await seek(3080))[1]).toBe(200);
          expect(takeouts).toBeGreaterThan(0);
          takeouts = 0;
          for (const t of [3060, 3040, 3080, 3200])
            expect((await seek(t))[1]).toBe(200);
          expect(takeouts).toBe(0);
        }
      );

      // A takeout placed after the first end was performed again is bound
      // after it, as in live, and its frames go on in the program. A build
      // that starts over there would draw f, the take's own target, for the
      // frame it reaches.
      // The counts are those before item 419. The test mode builds again at
      // every candidate.
      test.each<
        [string, Step[], number[], string[], Record<string, object | undefined>]
      >([
        [
          'the second',
          last,
          [1800, 800, 2400, 3000, 3020],
          ['d1@3000 e8@1400 f6@2400', 'd1.2@3020 e8@1400 f6@2400'],
          {
            default: { take: 2, takeout: 2 },
            whole: { take: 4, takeout: 4 },
          },
        ],
        [
          'the third',
          thrice,
          [4000, 1800, 4400, 5060, 5080],
          ['d1.6@5060 e8@3400 f6@4400', 'd1.8@5080 e8@3400 f6@4400'],
          {
            default: { take: 6, takeout: 5 },
            whole: { take: 6, takeout: 6 },
          },
        ],
      ])(
        "in a delay of a takeout placed since, %s: no hook runs again, and the take's target keeps its time",
        async (_, steps, times, shown, counts) => {
          const ran = { take: 0, takeout: 0 };
          const make: Make = () => {
            const {
              drawers: [d, e, f],
              picture,
            } = named({ d: 7, e: 8, f: 3 });
            return {
              hooks: () => ({
                take: () => {
                  ran.take++;
                  return lin(f!, 0, 6);
                },
                takeout: () => {
                  ran.takeout++;
                  return timeline()
                    .add(lin(d!, 1, 5), 0)
                    .add(to(e!, { v: 2, duration: 200, ease: 'linear' }), 100);
                },
              }),
              picture,
            };
          };
          const live = await liveAt(make, steps, times);
          expect(live.slice(-2)).toEqual(shown);
          Object.assign(ran, { take: 0, takeout: 0 });
          const got = await seeks(make, steps, characteristics, times);
          expect(got.slice(-2)).toEqual(
            times.slice(-2).map((t, k) => [t, 200, shown[k]])
          );
          expect(ran).toEqual(counts[planning] ?? ran);
        }
      );

      // A documented limitation, not the picture wanted (non-real-time.html,
      // on a target that draws itself): once export has drawn the target for
      // a later frame, it can't give setup's picture back.
      test("before any takeout: the target keeps a later draw, where live shows setup's picture", async () => {
        for (const [times, shown] of [
          [[1400, 800], '7@1400'],
          [[4000, 800], '7@3400'],
          [[4000, 1800, 800], '7@1400'],
        ] as const) {
          const live = await liveAt(only, last, [...times]);
          expect(first(live.at(-1))).toBe('setup');
          const got = await seeks(only, last, characteristics, [...times]);
          expect(got.at(-1)!.slice(0, 2)).toEqual([800, 200]);
          expect(first(got.at(-1)![2])).toBe(shown);
        }
      });

      // The counts are those before item 419.
      test('an export forward performs no takeout again', async () => {
        const ran = { render: 0, take: 0, takeout: 0 };
        const make: Make = () => {
          const { hooks, picture } = only();
          return {
            hooks: (...given) => {
              const own = hooks(...given);
              return {
                ...own,
                render: () => void ran.render++,
                take: () => void ran.take++,
                takeout: (...args) => {
                  ran.takeout++;
                  return own.takeout!(...args);
                },
              };
            },
            picture,
          };
        };
        const times = Array.from({ length: 300 }, (_, k) => 20 * (k + 1));
        const live = await liveAt(make, thrice, times);
        Object.assign(ran, { render: 0, take: 0, takeout: 0 });
        const got = await seeks(make, thrice, characteristics, times);
        expect(got.map(([t, status, s]) => [t, status, first(s)])).toEqual(
          times.map((t, k) => [t, 200, first(live[k])])
        );
        expect([ran, got.at(-1)![2]]).toEqual(
          {
            default: [
              { render: 3, take: 4, takeout: 4 },
              '7@5400 66/63, plain 0',
            ],
            whole: [
              { render: 3, take: 6, takeout: 6 },
              '7@5400 66/63, plain 0',
            ],
            check: [
              { render: 7, take: 14, takeout: 12 },
              '7@5400 78/69, plain 0',
            ],
          }[planning]
        );
      });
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

    // Item 416, as for two stops. Each retake is where a build could start.
    test('two retakes: forward again after a seek back to between them', async () => {
      const steps: Step[] = [
        [0, 'playAction'],
        update(1000, 'b'),
        update(3000, 'c'),
      ];
      const make = counted((d) => ({
        update: nothing,
        takeout: () => lin(d, 1, 5),
      }));
      const shown = ['7@3400', '4@1300', '7@1400', '7@3400'];
      for (const last of [3400, 4000]) {
        const times = [4000, 1300, 1800, last];
        const live = await liveAt(make, steps, times);
        expect(live.map((s) => s!.split(' ')[0])).toEqual(shown);
        const got = await seeks(make, steps, characteristics, times);
        expect(
          got.map(([t, status, s]) => [t, status, s.split(' ')[0]])
        ).toEqual(times.map((t, k) => [t, 200, shown[k]]));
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

// Item 424. Live writes before a bind and after it. Export left the write
// after it to the next step or the frame, which told a target that time.
describe.each(plannings)(
  "%s planning: what a step's bind sets is drawn at the step's time",
  (planning, characteristics) => {
    interface Own {
      v: number;
      each?: boolean;
      /** The setter throws at this value. */
      bad?: number;
      /** The draw throws at this value. */
      badDraw?: number;
    }
    type Named = Record<'d' | 'f' | 'l', Drawer>;
    interface Page {
      /** The last thing drawn, as on a shared canvas. */
      last: string;
      /** What each target's own canvas shows. */
      own: Record<string, string>;
    }
    const page = (owns: Partial<Record<keyof Named, Partial<Own>>> = {}) => {
      const shown: Page = { last: 'setup', own: {} };
      const named = {} as Named;
      const defaults = { d: 7, f: 3, l: 1 };
      for (const name of ['d', 'f', 'l'] as const) {
        const own: Own = { v: defaults[name], ...owns[name] };
        shown.own[name] = 'setup';
        const target = {
          get v() {
            return own.v;
          },
          set v(next: number) {
            if (next === own.bad) throw new RangeError('setter');
            own.v = next;
          },
          [drawTarget]({ time }: DrawInfo) {
            if (own.v === own.badDraw) throw new RangeError('draw');
            shown.own[name] = `${+own.v.toFixed(4)}@${time}`;
            shown.last = name;
          },
          ...(own.each && { [drawEachWrite]: true as const }),
        };
        named[name] = target;
      }
      return {
        ...named,
        picture: () =>
          `${Object.entries(shown.own)
            .map(([name, what]) => `${name}${what}`)
            .join(' ')}, last ${shown.last}`,
      };
    };
    type Owns = Parameters<typeof page>[0];
    const graphic =
      (hooks: (p: Named) => ReturnType<Hooks>, owns?: Owns): Make =>
      () => {
        const p = page(owns);
        return { hooks: () => hooks(p), picture: p.picture };
      };
    const plain = () => to({ x: 0 }, { x: 1, duration: 400 });
    const restF = (p: Named) => () => to(p.f, { v: 4, duration: 0 });
    const endless = (d: Drawer) => lin(d, 2, 5, { iterations: Infinity });

    const twoStops: Step[] = [
      [0, 'playAction'],
      [1000, 'stopAction'],
      [2000, 'playAction'],
      [3000, 'stopAction'],
    ];
    const withUpdate = [...twoStops, update(3700, 'New')];
    const skip = ([t, type, params]: Step): Step => [
      t,
      type,
      { ...params, skipAnimation: true },
    ];
    const skipped = withUpdate.map(skip);
    const updates: Step[] = [
      [0, 'playAction'],
      update(1000, 'a'),
      update(2000, 'b'),
      [3000, 'stopAction'],
    ];
    const actions: Step[] = [
      [0, 'playAction'],
      custom(1000, 'flash'),
      [2000, 'stopAction'],
      [2600, 'playAction'],
      custom(3000, 'flash'),
    ];
    const actionTwice: Step[] = [
      [0, 'playAction'],
      custom(1000, 'flash'),
      custom(2000, 'flash'),
    ];
    const stops = [withUpdate, skipped];
    const forward = [[4000], [2500], [1500], [1800, 3200, 4000]];
    /**
     * Each order's frames as live, on a graphic of its own. Of an order that
     * goes back, the frames at its first time: the other tells a target that
     * going back put back the frame's time.
     */
    const asLive = async (make: Make, steps: Step[], orders: number[][]) => {
      for (const times of orders) {
        const live = await liveAt(make, steps, times);
        const back = times.some((t, k) => t < (times[k - 1] ?? 0));
        const checked = ([t]: Seek) => !back || t === times[0];
        expect(
          (await seeks(make, steps, characteristics, times)).filter(checked),
          `${times}`
        ).toEqual(
          times.map((t, k): Seek => [t, 200, live[k]!]).filter(checked)
        );
      }
    };
    const andBack = [
      ...forward,
      [4000, 1800, 4000, 1800, 4000],
      [2500, 1500, 2500],
    ];

    test('rest(), after a takeout that sets another target at its end', async () => {
      const make = graphic((p) => ({
        rest: restF(p),
        takeout: () =>
          timeline()
            .add(plain(), 0)
            .add(set(p.d, { v: 5 }), 400),
      }));
      const [shown] = await liveAt(make, twoStops, [4000]);
      expect(shown).toBe('d7@3400 f4@3400 lsetup, last f');
      await asLive(make, twoStops, andBack);
    });

    // Each step's binds end at once, so every draw is a step's own.
    const settled: [
      name: string,
      hooks: (p: Named) => ReturnType<Hooks>,
      schedules: Step[][],
      orders?: number[][],
    ][] = [
      [
        'rest(), after a takeout of a plain object',
        (p) => ({ rest: restF(p), takeout: plain, update: nothing }),
        [...stops, updates],
        andBack,
      ],
      [
        'rest(), after a zero-length takeout of the same target',
        (p) => ({
          rest: restF(p),
          takeout: () => set(p.f, { v: 6 }),
          update: nothing,
        }),
        [...stops, updates],
        andBack,
      ],
      [
        'a zero-length take and takeout, with a reset() hook',
        (p) => ({
          reset: nothing,
          take: () => set(p.d, { v: 5 }),
          takeout: () => set(p.f, { v: 6 }),
          update: nothing,
        }),
        [...stops, updates],
      ],
      [
        'a take and its loop',
        (p) => ({
          take: () => set(p.d, { v: 5 }),
          whileOnAir: () => set(p.l, { v: 5 }),
          takeout: () => set(p.f, { v: 6 }),
          update: nothing,
        }),
        [...stops, updates],
      ],
      [
        'a skipped take, its loop and the rest state',
        (p) => ({
          rest: restF(p),
          take: () => lin(p.d, 0, 6),
          whileOnAir: () => set(p.l, { v: 5 }),
          takeout: () => lin(p.d, 1, 5),
        }),
        [skipped],
      ],
      [
        'a skipped take without a loop',
        (p) => ({ take: () => lin(p.d, 0, 6), takeout: plain }),
        [skipped],
      ],
      [
        'the halves of an update in place, its loop and its onAir()',
        (p) => ({
          take: () => set(p.d, { v: 5 }),
          whileOnAir: () => set(p.l, { v: 5 }),
          update: (_prev, next) => ({
            out: () => set(p.f, { v: next.text === 'a' ? 1 : 2 }),
            onAir: () => set(p.l, { v: 8 }),
            in: () => set(p.d, { v: next.text === 'a' ? 8 : 9 }),
          }),
        }),
        [updates.slice(0, -1)],
      ],
      [
        'a custom action',
        (p) => ({
          take: plain,
          actions: { flash: () => set(p.d, { v: 5 }), nothing },
          takeout: plain,
        }),
        [actions],
      ],
    ];
    test.each(settled)(
      '%s',
      async (_name, hooks, schedules, orders = forward) => {
        for (const steps of schedules)
          await asLive(graphic(hooks), steps, orders);
      }
    );

    // The second step starts from another value and ends where the first left
    // the target: live writes both, so the target is drawn again.
    test.each<[string, (p: Named) => ReturnType<Hooks>, Step[]]>([
      [
        'updates in place',
        (p) => ({ update: () => ({ in: () => lin(p.f, 1, 6) }) }),
        updates.slice(0, -1).map(skip),
      ],
      [
        'updates in place beside a loop',
        (p) => ({
          whileOnAir: () => endless(p.l),
          update: () => ({ whileOnAir: 'keep', in: () => lin(p.f, 1, 6) }),
        }),
        updates.slice(0, -1).map(skip),
      ],
      [
        'custom actions',
        (p) => ({ actions: { flash: () => lin(p.f, 1, 6), nothing } }),
        actionTwice.map(skip),
      ],
    ])('two skipped %s to the same value', async (_name, hooks, steps) => {
      const make = graphic(hooks);
      const [shown] = await liveAt(make, steps, [2100]);
      expect(shown).toContain('f6@2000');
      await asLive(make, steps, [[1500], [2100], [1500, 2100, 2600]]);
    });

    test('targets that draw on each write', async () => {
      const each = { each: true };
      const make = graphic(settled[0]![1], { d: each, f: each, l: each });
      await asLive(make, withUpdate, forward);
    });

    test('a frame before the step keeps the picture from setup', async () => {
      const make = graphic((p) => ({
        take: plain,
        takeout: () => set(p.d, { v: 5 }),
      }));
      const [shown] = await liveAt(make, twoStops, [300]);
      expect(shown).toBe('dsetup fsetup lsetup, last setup');
      await asLive(make, twoStops, [[300], [300, 900, 1020]]);
    });

    // A loop comes back to its first value. Written at its start, that value
    // would be old when the frame has it again, and wouldn't be drawn.
    test.each([0, 300])(
      'a loop delayed %i ms, sought where an iteration starts',
      async (delay) => {
        const make = graphic((p) => ({
          take: () => set(p.d, { v: 5 }),
          whileOnAir: () => timeline().add(endless(p.l), delay),
          takeout: plain,
        }));
        const time = 2000 + delay + 400;
        const [shown] = await liveAt(make, twoStops, [time]);
        expect(shown).toBe(`d5@2000 fsetup l2@${time}, last l`);
        await asLive(make, twoStops, [[time]]);
        await asLive(make, twoStops.map(skip), [[time]]);
      }
    );

    // An animation that ended before the next step, or the frame, with no
    // frame in it: its target is told its end, as live's last frame of it is.
    describe('an animation that ended before the next step', () => {
      const frames = async (
        make: Make,
        steps: Step[],
        orders: number[][],
        part = /.+/
      ) => {
        const only = (shown?: string) => part.exec(shown!)?.[0];
        for (const times of orders) {
          const live = await liveAt(make, steps, times);
          expect(
            (await seeks(make, steps, characteristics, times)).map(
              ([t, status, shown]) => [t, status, only(shown)]
            ),
            `${times}`
          ).toEqual(times.map((t, k) => [t, 200, only(live[k])]));
        }
      };
      const take = (p: Named) => ({
        take: () => lin(p.f, 0, 6),
        takeout: () =>
          timeline()
            .add(lin(p.d, 0, 4), 0)
            .add(to(p.l, { v: 2, duration: 200, ease: 'linear' }), 100),
        update: nothing,
      });

      test('a take, before a stop', async () => {
        const make = graphic(take);
        const [shown] = await liveAt(make, twoStops, [3060]);
        expect(shown).toContain('f6@2400');
        await frames(make, twoStops, [
          [3060],
          [3400, 3060],
          [2400, 4000, 3060],
          // Back, after a frame inside the take.
          [2100, 4000, 3060],
          // Forward, with the whole take between two frames.
          [1900, 3100, 3200],
        ]);
      });

      test('a take, before a custom action', async () => {
        const make = graphic((p) => ({
          take: () => lin(p.f, 0, 6),
          actions: { flash: () => set(p.d, { v: 5 }), nothing },
        }));
        const [shown] = await liveAt(make, actionTwice, [1500]);
        expect(shown).toBe('d5@1000 f6@400 lsetup, last d');
        await frames(make, actionTwice, [[1500], [2500]]);
        await frames(make, actionTwice, [[600]], /f\S+/);
      });

      // 'check' builds from the load and writes the last frame again on the
      // way. That frame comes before the take's end: it drew `f` at its end.
      test('a frame sought back in it, before a stop', async () => {
        const make = graphic((p) => ({
          take: () =>
            timeline()
              .add(lin(p.f, 3, 5, { duration: 200 }), 0)
              .add(to({ v: 0 }, { v: 8, duration: 600 }), 0),
          takeout: () => lin(p.l, 1, 3),
        }));
        const times = [900, 100, 200, 1040];
        const live = await liveAt(make, twoStops, times);
        expect(live[3]).toBe('dsetup f5@200 l1.2@1040, last l');
        const drawn = await seeks(make, twoStops, characteristics, times);
        // The first seek skips `f`'s end, before the take's.
        expect(drawn.slice(1).map(([, , shown]) => shown)).toEqual(
          live.slice(1)
        );
      });

      test('rest(), before a play', async () => {
        const make = graphic((p) => ({
          rest: () => lin(p.f, 1, 4),
          take: () => set(p.d, { v: 5 }),
          takeout: plain,
        }));
        const [shown] = await liveAt(make, twoStops, [2100]);
        expect(shown).toContain('f4@1800');
        await asLive(make, twoStops, [[1900], [2100]]);
      });

      // The load's own time is internal. No target is told an end counted
      // from it: the first frame, or the play, draws what rest() left.
      test('rest() at the load', async () => {
        const make = graphic((p) => ({
          rest: () => lin(p.f, 1, 5, { duration: 200 }),
          take: () => set(p.d, { v: 5 }),
          takeout: plain,
        }));
        const every = Array.from({ length: 31 }, (_, k) => 20 * k);
        for (const start of [0, 400])
          for (const times of [[600], [500, 440], every]) {
            const got = await seeks(
              make,
              [[start, 'playAction']],
              characteristics,
              times
            );
            for (const [t, status, shown] of got) {
              const first = Math.min(times[0]!, start);
              const told = planning === 'check' && t >= start ? start : first;
              expect([t, status, /f\S+/.exec(shown)?.[0]]).toEqual([
                t,
                200,
                `f5@${told}`,
              ]);
            }
          }
      });

      // The write is of the whole program. One iteration after it, a loop has
      // the value it had there, and wouldn't be drawn.
      test.each<[string, Step[], number[], (p: Named) => ReturnType<Hooks>]>([
        [
          'the loop',
          actionTwice,
          [1700, 2700],
          (p) => ({ whileOnAir: () => endless(p.l) }),
        ],
        [
          'an onAir() that plays on',
          [[0, 'playAction'], update(400, 'a'), custom(1000, 'flash')],
          [1700, 2100],
          (p) => ({ update: () => ({ onAir: () => endless(p.l) }) }),
        ],
        [
          "rest()'s animation",
          [[0, 'playAction'], [1000, 'stopAction'], custom(2000, 'flash')],
          [2700, 3100],
          (p) => ({ takeout: plain, rest: () => endless(p.l) }),
        ],
      ])('a loop beside it: %s', async (_name, steps, times, hooks) => {
        const make = graphic((p) => ({
          ...hooks(p),
          actions: { flash: () => lin(p.f, 0, 6, { duration: 300 }), nothing },
        }));
        const orders = times.map((t) => [t]);
        await frames(make, steps, orders, /l[\d.]+@\d+/);
      });

      // The action finishes the take, so nothing plays on beside it.
      test('an action, after a take that never ends', async () => {
        const make = graphic((p) => ({
          take: () => endless(p.l),
          actions: { flash: () => lin(p.f, 0, 6, { duration: 300 }), nothing },
        }));
        const [shown] = await liveAt(make, actionTwice, [1700]);
        expect(shown).toBe('dsetup f6@1300 l3.5@1000, last f');
        await frames(make, actionTwice, [[1700]]);
      });

      test("a loop beside it on a target that doesn't draw itself", async () => {
        const make = graphic((p) => ({
          whileOnAir: () =>
            to({ x: 0 }, { x: 1, duration: 400, iterations: Infinity }),
          actions: { flash: () => lin(p.f, 0, 6, { duration: 300 }), nothing },
        }));
        const [shown] = await liveAt(make, actionTwice, [1700]);
        expect(shown).toBe('dsetup f6@1300 lsetup, last f');
        await frames(make, actionTwice, [[1700]]);
      });

      // The loop's value at the end of the action at 1000, 2.75, is one no
      // other write has.
      test.each<[string, 'f' | 'plain', number]>([
        ['no target that draws itself', 'plain', 1650],
        ['an end the seek comes before', 'f', 1150],
      ])('nothing is written for %s', async (_name, played, at) => {
        const written: number[] = [];
        const make = graphic((p) => {
          let v = 0;
          const loop = {
            get v() {
              return v;
            },
            set v(next: number) {
              written.push((v = next));
            },
          };
          const target = played === 'f' ? p.f : { v: 0 };
          return {
            whileOnAir: () => endless(loop),
            actions: {
              flash: () => lin(target, 0, 6, { duration: 300 }),
              nothing,
            },
          };
        });
        await seeks(make, actionTwice, characteristics, [at]);
        expect(written).toContain(3.5);
        expect(written).not.toContain(2.75);
      });

      // The take ends between two frames, at 2410. The first frame after it
      // draws its end, and no later build tells the target another time.
      test('a forward export with frames in it', async () => {
        const make = graphic((p) => ({
          ...take(p),
          take: () => lin(p.f, 0, 6, { duration: 410 }),
        }));
        const every = Array.from({ length: 35 }, (_, k) => 2300 + 20 * k);
        const drawn = await seeks(make, twoStops, characteristics, every);
        expect(
          drawn
            .filter(([t]) => t > 2400)
            .map(([t, status, shown]) => [t, status, /f\S+/.exec(shown!)?.[0]])
        ).toEqual(
          every.filter((t) => t > 2400).map((t) => [t, 200, 'f6@2420'])
        );
      });
    });

    // The counts from before item 424: the write is only for a step the frame
    // has come to, outside the load, and only where a draw can tell its time.
    test.each<
      [
        string,
        number,
        Step[],
        (d: Drawer, f: Drawer) => ReturnType<Hooks>,
        boolean,
        string,
      ]
    >([
      [
        'a step after the frame',
        300,
        [[0, 'playAction'], custom(1000, 'flash')],
        (d) => ({
          take: plain,
          actions: { flash: () => set(d, { v: 6 }), nothing },
        }),
        true,
        '0 draws, 0 writes',
      ],
      [
        'the load',
        300,
        [[1000, 'playAction'], custom(2000, 'flash')],
        (d, f) => ({
          rest: () => to(f, { v: 4, duration: 0 }),
          take: plain,
          takeout: () => set(d, { v: 6 }),
          actions: { flash: nothing, nothing },
        }),
        true,
        planning === 'whole' ? '5 draws, 5 writes' : '3 draws, 3 writes',
      ],
      [
        'a graphic without drawers',
        1000,
        [[0, 'playAction'], custom(1000, 'flash')],
        (d, f) => ({
          rest: () => to(f, { v: 4, duration: 0 }),
          take: () => set(d, { v: 5 }),
          takeout: plain,
          actions: { flash: () => set(d, { v: 6 }), nothing },
        }),
        false,
        '0 draws, 9 writes',
      ],
    ])(
      'no more writes for %s',
      async (_name, time, steps, hooks, drawn, expected) => {
        let draws = 0;
        let writes = 0;
        const target = (v: number) => ({
          get v() {
            return v;
          },
          set v(next: number) {
            writes++;
            v = next;
          },
          ...(drawn && { [drawTarget]: () => void draws++ }),
        });
        const make: Make = () => {
          const d = target(7) as Drawer;
          const f = target(3) as Drawer;
          return { hooks: () => hooks(d, f), picture: () => '' };
        };
        const seek = await exported(make, steps, characteristics);
        expect((await seek(time))[1]).toBe(200);
        expect(`${draws} draws, ${writes} writes`).toBe(expected);
      }
    );

    test('an update off the air renders over the rest state', async () => {
      const read: string[] = [];
      let runs = 0;
      const make: Make = () => {
        const p = page();
        return {
          hooks: () => ({
            render: ({ text }) => void read.push(`${text} ${p.f.v}`),
            rest: () => (runs++, restF(p)()),
            takeout: plain,
          }),
          picture: p.picture,
        };
      };
      const [shown] = await liveAt(make, withUpdate, [4000]);
      expect(read.at(-1)).toBe('New 4');
      const seek = await exported(make, withUpdate, characteristics);
      read.length = 0;
      expect(await seek(4000)).toEqual([4000, 200, shown]);
      expect(read.at(-1)).toBe('New 4');
      runs = 0;
      expect(await seek(4000)).toEqual([4000, 200, shown]);
      expect(runs).toBe(0);
    });

    test.each([
      ['a setter', { bad: 6 }],
      ['a draw', { badDraw: 6 }],
    ])(
      '%s that throws at what an action sets: the frames before it answer',
      async (_name, own) => {
        const make = graphic(
          (p) => ({
            take: plain,
            actions: { flash: () => set(p.f, { v: 6 }), nothing },
          }),
          { f: own }
        );
        const seek = await exported(make, flashes, characteristics);
        // Whole planning has drawn for the stop, which comes after the action.
        const before = planning === 'whole' && 'badDraw' in own ? 500 : 200;
        for (const t of [300, 1080]) expect((await seek(t))[1]).toBe(before);
        for (const t of [1200, 2000]) expect((await seek(t))[1]).toBe(500);
        expect((await seek(300))[1]).toBe(before);
      }
    );
  }
);

// Item 447. At a takeout's end live lets go of the loop, writes, and then
// resets: a target the take or the takeout animated is changed again by the
// reset, and is drawn after the loop's. A build that goes back to before the
// end performs both in one write, and draws the targets the reset left alone first.
describe.each(plannings)(
  '%s planning: an end performed again draws first the targets its reset left alone',
  (planning, characteristics) => {
    type Names = Record<'d' | 'e' | 'f' | 'k' | 'l' | 'q' | 'r', Drawer>;
    interface Trouble {
      /** What a target reports as its last draw's failure. */
      failures: Record<string, Error>;
      /** The targets whose draw throws. */
      broken: Set<string>;
    }
    /** A graphic whose targets share a canvas, and the order they lie in. */
    const graphic =
      (
        hooks: (n: Names, trouble: Trouble) => ReturnType<Hooks>,
        own: Partial<Record<keyof Names, number>> = { e: 8, f: 3, r: 1 }
      ): Make =>
      () => {
        const shown: Record<string, string> = {};
        const failures: Trouble['failures'] = {};
        const broken: Trouble['broken'] = new Set();
        const order = new Set<string>();
        const named = Object.entries(own).map(([name, v]) => {
          shown[name] = 'setup';
          const target = {
            v,
            [drawTarget]({ time }: DrawInfo) {
              if (broken.has(name)) throw new RangeError('draw');
              delete failures[name];
              shown[name] = `${+target.v.toFixed(4)}@${time}`;
              order.delete(name);
              order.add(name);
            },
            get [drawFailure]() {
              return failures[name];
            },
          };
          return [name, target];
        });
        const n = Object.fromEntries(named) as Names;
        return {
          hooks: () => hooks(n, { failures, broken }),
          picture: () =>
            `${Object.entries(shown)
              .map(([name, what]) => name + what)
              .join(' ')}, order ${[...order].join('')}`,
        };
      };
    const L = { ease: 'linear' as const };
    const endless = (d: Drawer) =>
      lin(d, 0, 6, { duration: 600, iterations: Infinity });
    const take = ({ e, f }: Names) =>
      timeline()
        .add(lin(e, 0, 3), 0)
        .add(to(f, { v: 5, duration: 100, ...L }), 0);
    const base = (n: Names): ReturnType<Hooks> => ({
      update: nothing,
      take: () => take(n),
      whileOnAir: () => endless(n.r),
      takeout: () => lin(n.e, 1, 5),
    });
    const loop = graphic(base);

    const stops = (...plays: number[]) =>
      plays.flatMap((t): Step[] => [
        [t, 'playAction'],
        [t + 1000, 'stopAction'],
      ]);
    const three = stops(0, 2000, 4000);

    /** The frames at `checked`, by default all, are as live. */
    const asLive = async (
      make: Make,
      steps: Step[],
      times: number[],
      checked = times
    ) => {
      const live = await liveAt(make, steps, times);
      const at = ([t]: Seek) => checked.includes(t);
      expect(
        (await seeks(make, steps, characteristics, times)).filter(at),
        `${times}`
      ).toEqual(times.map((t, k): Seek => [t, 200, live[k]!]).filter(at));
    };

    test('a loop let go of at the end', async () => {
      const [shown] = await liveAt(loop, three, [1800]);
      expect(shown).toBe('e8@1400 f3@1400 r1@1400, order ref');
      await asLive(loop, three, [3700, 1800]);
      await asLive(loop, three, [2700, 4700, 3800, 1800, 2700], [1800]);
      await asLive(loop, three, [5600, 3800, 1800, 5600]);
    });

    test('going back and forth', async () => {
      const times = [3700, 1800, 3700, 1800, 1420, 3700, 1800, 3700];
      await asLive(loop, three, times);
      // Back into the takeout: its end is ahead again.
      await asLive(loop, three, [3700, 1300, 1800, 1300, 1800], [3700, 1800]);
    });

    test('at the end exactly, and at the frames around it', async () => {
      await asLive(loop, three, [3700, 1400, 1420]);
      await asLive(loop, three, [3700, 1380, 1400, 1380, 1420], [1400, 1420]);
      await asLive(loop, three, [3400, 1400, 3400, 1400]);
    });

    test('an onAir() of an update let go of at the end', async () => {
      const make = graphic((n) => ({
        ...base(n),
        whileOnAir: undefined,
        update: () => ({ onAir: () => endless(n.r) }),
      }));
      const steps: Step[] = [
        [0, 'playAction'],
        update(600, 'b'),
        [1000, 'stopAction'],
        ...stops(2000, 4000),
      ];
      const [shown] = await liveAt(make, steps, [1800]);
      expect(shown).toBe('e8@1400 f3@1400 r1@1400, order ref');
      // Back to after the update: no render since, so the build goes on.
      await asLive(make, steps, [1800, 900, 1440, 980, 1400], [1440, 1400]);
      await asLive(make, steps, [3700, 1800, 3700, 1800, 5600, 1800]);
    });

    test.each<[string, 'e' | 'f']>([
      ['the takeout', 'e'],
      ['the take', 'f'],
    ])('a loop on the target of %s', async (_, name) => {
      const make = graphic((n) => ({
        ...base(n),
        whileOnAir: () => endless(n[name]),
      }));
      await asLive(make, three, [3700, 1800, 3700, 1800]);
    });

    // The reset changes the loop's target too, and the write that performs
    // both draws it where live does. The first time does not (open).
    test('a loop on a target the takeout animates with another', async () => {
      const make = graphic(
        ({ d, f, r }) => ({
          update: nothing,
          take: () =>
            timeline()
              .add(to(d, { v: 1, duration: 400, ...L }), 100)
              .add(to(r, { v: 8, duration: 400, ...L }), 0)
              .add(to(f, { v: 7, duration: 400, ...L }), 100),
          whileOnAir: () =>
            lin(f, 2, 5, { duration: 300, iterations: Infinity }),
          takeout: () =>
            timeline()
              .add(to(f, { v: 1, duration: 100, ...L }), 100)
              .add(lin(d, 2, 8), 0),
        }),
        { d: 8, r: 3, f: 7 }
      );
      const steps: Step[] = [
        [0, 'playAction'],
        [600, 'stopAction'],
        [1000, 'playAction'],
        [2000, 'stopAction'],
      ];
      await asLive(make, steps, [2460, 2060, 2520, 1840, 2480], [2480]);
    });

    test('no loop', async () => {
      const make = graphic((n) => ({ ...base(n), whileOnAir: undefined }));
      await asLive(make, three, [3700, 1800, 3700, 1800]);
    });

    // With a target drawn after every write, the loop is let go of in a write
    // of its own though the takeout gives no animation to record it for.
    test('a takeout() that gives nothing, and a target drawn after every write', async () => {
      const make: Make = () => {
        const c = canvas();
        const r = c.drawer('r', { own: 1 });
        const e = c.drawer('e', { own: 8, each: true });
        return {
          hooks: () => ({
            update: nothing,
            take: () => lin(e, 0, 3),
            takeout: nothing,
            whileOnAir: () => endless(r),
          }),
          picture: () => c.shown,
        };
      };
      await asLive(make, stops(0, 2000), [1800, 2700, 1800, 3700, 1800]);
    });

    // rest() and the next take are bound at the time of the reset, and the
    // write that performs the end again shows them too.
    test('rest() and a play at the end', async () => {
      const resting = graphic((n) => ({
        ...base(n),
        rest: () => to(n.r, { v: 4, duration: 0 }),
      }));
      await asLive(resting, three, [3700, 1800, 3700, 1800]);
      const steps = [...stops(0), ...stops(1400), ...stops(3000)];
      await asLive(loop, steps, [4700, 1400, 4700, 1400], [1400]);
    });

    // It leaves the order of the other targets alone.
    test('a rest() on a target of its own', async () => {
      const make = graphic(
        (n) => ({ ...base(n), rest: () => set(n.q, { v: 9 }) }),
        { e: 8, f: 3, r: 1, q: 4 }
      );
      const [shown] = await liveAt(make, three, [1800]);
      expect(shown).toBe('e8@1400 f3@1400 r1@1400 q9@1400, order refq');
      await asLive(make, three, [3700, 1800, 3700, 1800]);
      await asLive(make, three, [1800, 1300, 1800], [1800]);
    });

    // The next take has no length, so its loop too starts at the time of the
    // reset: the targets let go of are changed again there, and stay last.
    test('a play at the end that starts the loop again', async () => {
      const make = graphic(
        ({ d, e, f, l, r }) => ({
          update: nothing,
          take: () => set(e, { v: 2 }),
          whileOnAir: () => timeline().add(endless(r), 0).add(endless(l), 0),
          takeout: () => to(f, { v: 5, duration: 400, ...L }),
          rest: () => set(d, { v: 4 }),
        }),
        { f: 7, d: 7, e: 7, l: 3, r: 1 }
      );
      const steps: Step[] = [
        [200, 'playAction'],
        [700, 'stopAction'],
        ...stops(1100),
        [3100, 'playAction'],
      ];
      const [shown] = await liveAt(make, steps, [1100]);
      expect(shown).toBe(
        'f7@1100 d4@1100 e2@1100 l0@1100 r0@1100, order fderl'
      );
      await asLive(make, steps, [3480, 1100, 3480, 1100], [1100]);
    });

    // A rest() writes again after the reset, whether or not it animates.
    test('a rest() that gives nothing', async () => {
      const make = graphic((n) => ({ ...base(n), rest: nothing }));
      await asLive(make, three, [3700, 1800, 3700, 1800]);
    });

    test('a retake', async () => {
      const make = graphic((n) => ({ ...base(n), update: undefined }));
      const steps: Step[] = [
        [0, 'playAction'],
        update(1000, 'b'),
        [2400, 'stopAction'],
        [4000, 'playAction'],
      ];
      await asLive(make, steps, [4600, 1400, 4600, 1400, 3200], [1400]);
    });

    test('a reset() of its own', async () => {
      const make = graphic((n) => ({ ...base(n), reset: nothing }));
      await asLive(make, three, [3700, 1800, 3700, 1800]);
    });

    test('after a draw that failed', async () => {
      const pages: Trouble[] = [];
      const make = graphic((n, trouble) => (pages.push(trouble), base(n)));
      const [live] = await liveAt(make, three, [1800]);
      const seek = await exported(make, three, characteristics);
      const { failures, broken } = pages.at(-1)!;
      await seek(3700);
      for (const name of ['r', 'e', 'f'] as const) {
        // It says so after the draw, and is drawn again for the next frame.
        expect(await seek(1800)).toEqual([1800, 200, live]);
        failures[name] = new Error('context lost');
        expect((await seek(1800))[1]).toBe(200);
        delete failures[name];
        await seek(3700);
        expect(await seek(1800)).toEqual([1800, 200, live]);
        // It throws as the end is performed again.
        await seek(3700);
        broken.add(name);
        expect((await seek(1800))[1]).toBe(500);
        broken.clear();
        expect(await seek(1800)).toEqual([1800, 200, live]);
        await seek(3700);
      }
    });

    test('a drawer that a render closes', async () => {
      let closed = 0;
      const make: Make = () => {
        let b = { v: 8, open: true };
        let shown = '';
        let text: string | undefined;
        const inner = graphic((n) => ({
          ...base(n),
          render: (data) => {
            if (data.text === text) return;
            text = data.text;
            b.open = false;
            const own = {
              v: 8,
              open: true,
              [drawTarget]({ time }: DrawInfo) {
                if (!own.open) {
                  closed++;
                  throw new Error('closed');
                }
                shown = `${text} ${own.v}@${time}`;
              },
            };
            b = own;
          },
          takeout: () =>
            timeline()
              .add(lin(n.e, 1, 5), 0)
              .add(lin(b, 1, 5), 0),
        }))();
        return { ...inner, picture: () => `${inner.picture()} ${shown}` };
      };
      const between = [...stops(0), update(1900, 'b'), ...stops(2000)];
      await asLive(make, between, [3700, 1800, 3700, 1800]);
      await asLive(make, between, [3700, 2800, 1800, 3700], [3700, 1800]);
      expect(closed).toBe(0);
    });

    // Item 441: going back within the last takeout. Starting over there for
    // an end already performed moves these frames.
    test('no end is performed again within a takeout', async () => {
      const own = { d: 7, f: 3, l: 1, k: 9 };
      const late = graphic(
        ({ d, f, k, l }) => ({
          update: nothing,
          take: () => to(k, { v: 6, duration: 400, ...L }),
          takeout: () =>
            timeline()
              .add(to(d, { v: 2, duration: 200, ...L }), 0)
              .add(to(f, { v: 5, duration: 400, ...L }), 100)
              .add(to(l, { v: 3, duration: 400, ...L }), 300),
        }),
        own
      );
      expect(
        await seeks(late, stops(0, 2000), characteristics, [3200, 3300, 3280])
      ).toEqual([
        [3200, 200, 'd2@3200 f3.5@3200 l1@1700 k6@2400, order lkdf'],
        [3300, 200, 'd2@3200 f4@3300 l1@3300 k6@2400, order kdfl'],
        // Open: live shows l1@1700, with f on top.
        [3280, 200, 'd2@3200 f3.9@3280 l1@3280 k6@2400, order kdfl'],
      ]);
      const onD = (d: Drawer, duration: number, more = {}) =>
        fromTo(d, { v: 1 }, { v: 2, duration, ...L, ...more });
      const looped = graphic(
        ({ d, f, k, l }) => ({
          update: nothing,
          take: () =>
            timeline()
              .add(onD(d, 400), 0)
              .add(to(k, { v: 2, duration: 600, ...L }), 100)
              .add(to(k, { v: 2, duration: 200, iterations: 2, ...L }), 0),
          whileOnAir: () => onD(d, 600, { iterations: Infinity }),
          takeout: () =>
            timeline()
              .add(to(d, { v: 8, duration: 200, ...L }), 200)
              .add(to(f, { v: 2, duration: 400, ...L }), 100)
              .add(to(l, { v: 8, duration: 100, ...L }), 0),
        }),
        own
      );
      const steps: Step[] = [
        [0, 'playAction'],
        [300, 'stopAction'],
        [1300, 'playAction', { skipAnimation: true }],
        [1800, 'stopAction'],
        ...stops(2000),
      ];
      expect(await seeks(looped, steps, characteristics, [3220, 3140])).toEqual(
        [
          // Open: live shows l8@3100 k2@2700, with f on top, at both.
          [3220, 200, 'd1.7@3220 f2.7@3220 l8@3220 k2@3000, order kdfl'],
          [3140, 200, 'd1.9@3140 f2.9@3140 l8@3220 k2@3000, order kldf'],
        ]
      );
    });
  }
);
