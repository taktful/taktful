// taktful#148 item 367. Targets that share canvases, and draws that fail. Each
// graphic is exported three times, with the same seeks:
//
// - healthy: no draw fails.
// - faulty: some draws throw, before they paint or with half of it painted.
// - its twin: the same draws throw, once they have painted in full.
//
// The twin always shows what the program drew last, and tempo can't tell it
// from the faulty one. So a 200 of the faulty one must show the twin's
// picture; before the first 500, the healthy one's.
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
import { hosts, makeGraphic } from './support/harness.ts';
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
type Role = 'healthy' | 'faulty' | 'twin';

const plannings: [string, Characteristics][] = [
  ['default planning', {}],
  ['whole planning', { v_tempoPlanning: 'whole' }],
  ['the test mode', { v_tempoCheckpoints: 'check' }],
];

interface Drawer {
  v: number;
}
interface Traits {
  /** The value it holds outside its animations. Default: 7. */
  own?: number;
  /** Paints over what its canvas shows. Default: it clears that first. */
  layer?: boolean;
  /** Which canvas it paints. Default: the first. */
  canvas?: number;
  each?: boolean;
  /** Its `drawFailure` gives the error of its last draw. */
  signals?: boolean;
  /** Paints the time too. */
  timed?: boolean;
  /** Throws before it paints. Default: with half of it painted. */
  early?: boolean;
  /** Whether this draw fails. Never asked in the healthy graphic. */
  fails?: (v: number, time: number) => boolean;
}
type Make = (name: string, traits?: Traits) => Drawer;

/** The canvases of one graphic, and the drawers that paint them. */
const stage = (role: Role) => {
  const canvases: string[][] = [];
  const seen = { failures: 0 };
  const make: Make = (name, traits = {}) => {
    const { own = 7, layer, canvas = 0, each, signals, timed } = traits;
    const paint = (what: string) => {
      const under = layer ? (canvases[canvas] ?? []) : [];
      canvases[canvas] = [
        ...under.filter((l) => !l.startsWith(`${name}:`)),
        `${name}:${what}`,
      ];
    };
    let failure: Error | undefined;
    const d = {
      v: own,
      [drawTarget]({ time }: DrawInfo) {
        const what = `${d.v}${timed ? `@${time}` : ''}`;
        failure = undefined;
        if (role === 'healthy' || !traits.fails?.(d.v, time)) {
          paint(what);
          return;
        }
        seen.failures++;
        if (role === 'twin') paint(what);
        else if (!traits.early) paint('half');
        failure = new Error(name);
        throw failure;
      },
      ...(each && { [drawEachWrite]: true as const }),
    };
    if (signals) Object.defineProperty(d, drawFailure, { get: () => failure });
    return d;
  };
  const picture = () =>
    Array.from(canvases, (c) => (c ?? ['setup']).join(' + ')).join(' | ');
  return { make, picture, seen };
};

/** Seeks the three graphics. The statuses, and what was wrong. */
const compare = async (
  graphic: (make: Make) => Hooks,
  steps: Step[],
  seeks: number[],
  characteristics: Characteristics
) => {
  const exported = async (role: Role) => {
    const { make, picture, seen } = stage(role);
    const g = makeGraphic({
      renderType: 'non-realtime',
      characteristics,
      hooks: graphic(make),
    });
    hosts.push(g.host);
    await g.loaded;
    await g.graphic.setActionsSchedule({
      schedule: steps.map(([t, type, params]) => at(t, type, params)),
    });
    const seek = async (timestamp: number) =>
      (await g.graphic.goToTime({ timestamp }))!.statusCode as number;
    return { seek, picture, seen, done: () => g.host.remove() };
  };
  const healthy = await exported('healthy');
  const faulty = await exported('faulty');
  const twin = await exported('twin');
  const statuses: number[] = [];
  const wrong: string[] = [];
  let shown = 0;
  for (const t of seeks) {
    const status = await faulty.seek(t);
    statuses.push(status);
    const its = await twin.seek(t);
    if (its !== status) wrong.push(`${t}: ${status}, the twin ${its}`);
    const well = await healthy.seek(t);
    if (well !== 200) wrong.push(`${t}: ${well} when healthy`);
    if (status !== 200) continue;
    if (faulty.seen.failures > 0) shown++;
    const oracle = statuses.includes(500) ? twin : healthy;
    for (const other of [twin, oracle]) {
      if (faulty.picture() === other.picture()) continue;
      wrong.push(`${t}: ${faulty.picture()}, not ${other.picture()}`);
    }
  }
  for (const g of [healthy, faulty, twin]) g.done();
  // `shown`: the 200s after a draw had failed.
  return { statuses, wrong, shown, failures: faulty.seen.failures };
};

const linear = (d: Drawer, v: number, duration = 400) =>
  to(d, { v, duration, ease: 'linear' });
const lin = (d: Drawer, from: number, v: number, more = {}) =>
  fromTo(d, { v: from }, { v, duration: 400, ease: 'linear', ...more });
const update = (t: number, text: string): Step => [
  t,
  'updateAction',
  { data: { text } },
];
const flash = (t: number): Step => [t, 'customAction', { id: 'flash' }];
const nothing: Step = [1000, 'customAction', { id: 'nothing' }];
const actions = { flash: () => undefined, nothing: () => undefined };

describe.each(plannings)('%s', (_, characteristics) => {
  /** Nothing is wrong, and some draw failed. */
  const statusesOf = async (
    graphic: (make: Make) => Hooks,
    steps: Step[],
    seeks: number[]
  ) => {
    const got = await compare(graphic, steps, seeks, characteristics);
    expect(got.wrong).toEqual([]);
    expect(got.failures).toBeGreaterThan(0);
    return got.statuses;
  };

  /** Whether this is the `nth` draw of the drawer's own value. */
  const nthOwn = (nth: number, own = 7) => {
    let draws = 0;
    return (v: number) => v === own && ++draws === nth;
  };

  // Drawn once more at a later write, the drawer that failed would paint
  // over the one that shows.
  test.each([1, 2])(
    'draw %i of an own value fails once, and another shows over it',
    async (nth) => {
      const graphic = (make: Make): Hooks => {
        const taken = make('taken', { own: 0, fails: nthOwn(nth, 0) });
        const updated = make('updated', { own: 20 });
        return () => ({
          take: () =>
            to(taken, { v: 10, duration: 400, delay: 300, ease: 'linear' }),
          update: () => ({ in: () => linear(updated, 30) }),
        });
      };
      const steps: Step[] = [
        [0, 'playAction'],
        update(500, 'New'),
        [2000, 'stopAction'],
        [2600, 'playAction'],
      ];
      expect(await statusesOf(graphic, steps, [2700, 1500, 2400])).toEqual([
        200, 200, 200,
      ]);
      expect(
        await statusesOf(graphic, steps, [1500, 2100, 2700, 2700])
      ).toEqual([200, 200, 200, 200]);
    }
  );

  // It clears the canvas before it throws: the text is painted again too.
  test.each([1, 2])(
    'draw %i of the own value of a background fails once: its text shows',
    async (nth) => {
      const graphic = (make: Make): Hooks => {
        const background = make('background', { fails: nthOwn(nth) });
        const text = make('text', { layer: true });
        return () => ({
          update: () => ({
            in: () =>
              timeline()
                .add(linear(background, 5, 200), 0)
                .add(linear(text, 5, 200), 0),
          }),
        });
      };
      const steps: Step[] = [
        [0, 'playAction'],
        update(500, 'New'),
        [2000, 'stopAction'],
        [2600, 'playAction'],
      ];
      for (const seeks of [
        [2700, 2700, 3000],
        [1500, 450, 450, 300],
      ]) {
        expect(await statusesOf(graphic, steps, seeks)).toEqual(
          seeks.map(() => 200)
        );
      }
    }
  );

  // The background has a turn that succeeds after another canvas's drawer
  // fails: that one's failure stands.
  test('a drawer on a canvas of its own that cannot be put back', async () => {
    const graphic = (make: Make): Hooks => {
      const background = make('background', { own: 0 });
      const text = make('text', { own: 0, layer: true });
      const other = make('other', { own: 0, canvas: 1, fails: (v) => v === 0 });
      return () => ({
        take: () => timeline().add(linear(background, 0, 200), 200),
        update: () => ({
          in: () =>
            timeline()
              .add(linear(background, 10, 200), 0)
              .add(linear(text, 10, 200), 0)
              .add(linear(other, 10, 200), 0),
        }),
      });
    };
    expect(
      await statusesOf(
        graphic,
        [
          [0, 'playAction'],
          update(500, 'New'),
          [2000, 'stopAction'],
          [2600, 'playAction'],
        ],
        [1500, 900, 2700, 2700]
      )
    ).toEqual([200, 200, 500, 500]);
  });

  test('a new drawer for each update, drawn after every write, fails once', async () => {
    const graphic = (make: Make): Hooks => {
      let failures = 1;
      const fails = (v: number) => v === 32 && failures-- > 0;
      return () => ({
        actions,
        update: (_, next) => ({
          in: () =>
            lin(
              make('drawer', { each: true, fails }),
              1,
              next.text === 'first' ? 31 : 32
            ),
        }),
      });
    };
    expect(
      await statusesOf(
        graphic,
        [
          [0, 'playAction'],
          update(500, 'first'),
          update(1000, 'second'),
          [1450, 'customAction', { id: 'nothing' }],
          [2000, 'stopAction'],
        ],
        [1500, 1550, 1550]
      )
    ).toEqual([200, 200, 200]);
  });

  describe('an overlay over a loop, that fails at the step at 1000', () => {
    const steps: Step[] = [[0, 'playAction'], nothing, [3000, 'stopAction']];
    const graphic =
      (each: boolean, two = false) =>
      (make: Make): Hooks => {
        const under = make('under', { own: 0 });
        const second = make('second', { own: 0, each: true });
        const over = make('over', { each, fails: (_, time) => time === 1000 });
        return () => ({
          take: () =>
            two
              ? timeline()
                  .add(lin(second, 1, 5), 0)
                  .add(lin(over, 1, 5), 0)
              : lin(over, 1, 5),
          whileOnAir: () => lin(under, 10, 20, { iterations: Infinity }),
          actions,
        });
      };

    // The seek to 1200 draws it after the loop, in its turn.
    test.each([
      ['drawn after every write', false],
      ['after another drawn after every write', true],
    ])('%s: only that frame fails', async (_, two) => {
      const its = graphic(true, two);
      expect(await statusesOf(its, steps, [1200])).toEqual([200]);
      expect(await statusesOf(its, steps, [900, 1000, 1040, 1200])).toEqual([
        200, 500, 200, 200,
      ]);
      expect(await statusesOf(its, steps, [1200, 900, 1200])).toEqual([
        200, 200, 200,
      ]);
    });
  });

  // Its value doesn't change after 1000. Its drawFailure has it drawn, over
  // the text, where a graphic whose draws succeed wouldn't draw it.
  test('a background that fails at a step, as its drawFailure says', async () => {
    const graphic = (make: Make): Hooks => {
      const background = make('background', {
        signals: true,
        fails: (_, time) => time === 1000,
      });
      const text = make('text', { layer: true });
      return () => ({
        take: () =>
          timeline()
            .add(lin(text, 1, 2), 0)
            .add(lin(background, 1, 5, { duration: 1000 }), 0),
        whileOnAir: () => lin(text, 10, 20, { iterations: Infinity }),
        actions,
      });
    };
    expect(
      await statusesOf(
        graphic,
        [[0, 'playAction'], nothing, [3000, 'stopAction']],
        [1200, 1300, 500, 700]
      )
    ).toEqual([500, 500, 200, 200]);
  });
});

/** Repeatable random numbers from 0 to 1. */
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

type When = 'take' | 'takeout' | 'update' | 'loop' | 'flash';
const whens: When[] = ['take', 'takeout', 'update', 'loop', 'flash'];
const seekable = [
  300, 440, 560, 700, 760, 900, 1040, 1100, 1200, 1440, 1500, 1700, 1900, 2040,
  2200, 2400, 2700, 2860, 3000, 3100, 3300,
];
const schedule: Step[] = [
  [0, 'playAction'],
  update(500, 'first'),
  flash(700),
  update(1000, 'second'),
  flash(1400),
  [2000, 'stopAction'],
  [2600, 'playAction'],
  update(2800, 'first'),
  flash(3000),
];

/**
 * One to three canvases, with one to three drawers each. Each hook animates
 * some of them, after a delay or not, from a value or from what shows, in an
 * order that may change with the text. The drawers are made in setup, for
 * each hook, text or run.
 */
const random = (seed: number) => {
  const next = rng(seed);
  const chance = (p: number) => next() < p;
  const pick = <T>(list: readonly T[]) =>
    list[Math.floor(next() * list.length)]!;

  const canvases = pick([1, 2, 3]);
  const until = pick([600, 1050, 1500, 2100]);
  const kinds = Array.from({ length: canvases * pick([1, 2, 3]) }, (_, i) => ({
    canvas: i % canvases,
    layer: chance(0.5),
    each: chance(0.15),
    signals: chance(0.4),
    timed: chance(0.2),
    early: chance(0.3),
    fault: pick([
      'never',
      'always',
      'own value',
      'own value until',
      'some values',
      'first draw',
      'first draw of its own value',
      'at random',
      'at random',
    ] as const),
  }));
  type Kind = (typeof kinds)[number];
  const fails = ({ fault }: Kind, own: number, dice: () => number) => {
    let first = true;
    return (v: number, time: number) => {
      const wasFirst = first;
      first = false;
      switch (fault) {
        case 'never':
          return false;
        case 'always':
          return true;
        case 'own value':
          return v === own;
        case 'own value until':
          return v === own && time < until;
        case 'some values':
          return v > 2 && v < 3;
        case 'first draw':
          return wasFirst;
        case 'first draw of its own value':
          return wasFirst && v === own;
        case 'at random':
          return dice() < 0.35;
      }
    };
  };

  const animated = new Map(
    whens
      .filter(() => chance(0.55))
      .map((when) => [
        when,
        kinds
          .map((kind, n) => ({
            kind,
            n,
            delay: pick([0, 0, 100, 150, 300]),
            from: chance(0.6),
            duration: pick([200, 400]),
            made: pick(['run', 'run', 'hook', 'text', 'setup'] as const),
          }))
          .filter(() => chance(0.5)),
      ])
  );
  const ownByHook = chance(0.5);
  const reorders = chance(0.5);

  const graphic = (make: Make): Hooks => {
    // The same faults in the twin, as it makes the same draws.
    const dice = rng(seed * 7 + 1);
    const made = new Map<string, Drawer>();
    let text = '';
    const animate = (when: When, more = {}): Animation | undefined => {
      const list = [...(animated.get(when) ?? [])];
      if (list.length === 0) return undefined;
      if (reorders && text === 'second') list.reverse();
      const all = timeline();
      for (const { kind, n, delay, from, duration, made: once } of list) {
        const own = ownByHook ? 20 + whens.indexOf(when) : 7;
        const its = () =>
          make(`${n}`, { ...kind, own, fails: fails(kind, own, dice) });
        const key = {
          run: '',
          hook: when,
          text: `${when} ${text}`,
          setup: '*',
        }[once];
        let d = key ? made.get(`${key} ${n}`) : undefined;
        d ??= its();
        if (key) made.set(`${key} ${n}`, d);
        const vars = { v: 5, duration, ease: 'linear' as const, ...more };
        all.add(from ? fromTo(d, { v: 1 }, vars) : to(d, vars), delay);
      }
      return all;
    };
    return () => ({
      render: (data) => void (text = data.text),
      take: () => animate('take'),
      takeout: () => animate('takeout'),
      whileOnAir: () => animate('loop', { iterations: Infinity }),
      update: () => ({ in: () => animate('update') }),
      actions: { flash: () => animate('flash'), nothing: () => undefined },
    });
  };
  const seeks = Array.from({ length: 6 }, () => pick(seekable));
  return { graphic, seeks };
};

describe('random graphics', () => {
  test.each(plannings)('%s', async (_, characteristics) => {
    const wrong: string[] = [];
    let shown = 0;
    let refused = 0;
    for (let seed = 0; seed < 60; seed++) {
      const { graphic, seeks } = random(seed);
      const got = await compare(graphic, schedule, seeks, characteristics);
      wrong.push(...got.wrong.map((w) => `seed ${seed}, ${seeks}: ${w}`));
      shown += got.shown;
      refused += got.statuses.filter((s) => s === 500).length;
    }
    expect(wrong).toEqual([]);
    // It means something only with enough of both.
    expect(shown).toBeGreaterThan(40);
    expect(refused).toBeGreaterThan(40);
  });
});
