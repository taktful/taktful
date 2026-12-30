// taktful#148 item 401. A build runs the hooks of the plan's steps again. One
// that answers otherwise than when export planned, as a hook that chooses from
// what a canvas shows can, fails the seek: the plan's times and loops are for
// the other answer.
import { UnsupportedError } from '@taktful/core';
import { drawTarget, fromTo, type Animation } from '@taktful/tempo';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flush, hosts, makeGraphic } from './support/harness.ts';
import { at, type O, type Step } from './support/probes.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('reportError', () => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Hooks = ReturnType<NonNullable<O['hooks']>>;
type Update = NonNullable<ReturnType<NonNullable<Hooks['update']>>>;

const plannings: [name: string, characteristics: Record<string, unknown>][] = [
  ['default', {}],
  ['whole', { v_tempoPlanning: 'whole' }],
  ['check', { v_tempoCheckpoints: 'check' }],
];

const update = (t: number, text: string): Step => [
  t,
  'updateAction',
  { data: { text } },
];

const load = async (
  hooks: O['hooks'],
  steps: Step[],
  characteristics: Record<string, unknown>
) => {
  const g = makeGraphic({
    renderType: 'non-realtime',
    characteristics,
    hooks,
    stepCount: 2,
  });
  hosts.push(g.host);
  await g.loaded;
  await g.graphic.setActionsSchedule({
    schedule: steps.map(([t, type, params]) => at(t, type, params)),
  });
  return async (timestamp: number) => {
    const r = (await g.graphic.goToTime({ timestamp }))!;
    return [r.statusCode, r.statusMessage] as const;
  };
};

/** What live shows at each frame up to `until`. */
const liveFrames = async (
  { hooks, picture }: { hooks: O['hooks']; picture: () => string },
  steps: Step[],
  until: number
) => {
  const g = makeGraphic({ hooks });
  hosts.push(g.host);
  await g.loaded;
  const frames = new Map<number, string>();
  const shot = (t: number) => frames.set(t, picture());
  for (const [t, type, params] of steps) {
    await g.clock.advance(t, shot, { holdFrame: true });
    void (g.graphic as any)[type](params ?? {});
    await flush();
  }
  await g.clock.advance(until, shot);
  return frames;
};

const a = { v: 0 };
const anim = (
  more: { duration?: number; iterations?: number } = {}
): Animation => fromTo(a, { v: 1 }, { v: 5, duration: 400, ...more });
const loop = () => anim({ iterations: Infinity });

describe.each(plannings)('%s planning', (planning, characteristics) => {
  const steps: Step[] = [
    update(70, 'a'),
    [100, 'playAction'],
    update(500, 'b'),
  ];
  const playing = steps.slice(0, 2);
  const stepping: Step[] = [
    update(70, 'a'),
    [100, 'playAction'],
    [500, 'playAction'],
  ];
  const acting: Step[] = [
    update(70, 'a'),
    [100, 'playAction'],
    [500, 'customAction', { id: 'flash' }],
  ];
  const stopping: Step[] = [
    update(70, 'a'),
    [100, 'playAction'],
    [500, 'stopAction'],
  ];
  const updating = (u: Update | undefined): Hooks => ({
    whileOnAir: loop,
    update: () => u,
  });

  /**
   * Plans and builds with `first`, then seeks back to before the first data,
   * and on with hooks that answer `second`: their steps are built again.
   */
  const changed = async (first: Hooks, second: Hooks, schedule: Step[]) => {
    let now = first;
    const seek = await load(
      () => ({
        take: (step, d) => now.take?.(step, d),
        takeout: (d) => now.takeout?.(d),
        step: (step, from, d) => now.step?.(step, from, d),
        whileOnAir: (d) => now.whileOnAir?.(d),
        update: (prev, next) => now.update?.(prev, next),
        actions: {
          flash: (p, d) => now.actions?.flash?.(p, d),
          nothing: () => undefined,
        },
      }),
      schedule,
      characteristics
    );
    expect(await seek(1000)).toEqual([200, undefined]);
    now = second;
    expect(await seek(50)).toEqual([200, undefined]);
    const answers = [];
    for (const t of [700, 700, 1200, 700]) answers.push(await seek(t));
    // The plan's answers again: the plan still stands.
    now = first;
    expect(await seek(700)).toEqual([200, undefined]);
    return answers;
  };

  const fields: [
    what: string,
    first: Hooks,
    second: Hooks,
    answers: [string, string],
    schedule: Step[],
    at: number,
  ][] = [
    [
      'take()',
      { take: () => anim() },
      {},
      ['an animation', 'no animation'],
      playing,
      100,
    ],
    [
      'whileOnAir()',
      { whileOnAir: loop },
      {},
      ['an animation', 'no animation'],
      playing,
      100,
    ],
    [
      'step()',
      { step: () => anim() },
      {},
      ['an animation', 'no animation'],
      stepping,
      500,
    ],
    [
      'actions.flash()',
      { actions: { flash: () => anim(), nothing: () => undefined } },
      {},
      ['an animation', 'no animation'],
      acting,
      500,
    ],
    [
      'takeout()',
      { takeout: () => anim() },
      {},
      ['an animation', 'no animation'],
      stopping,
      500,
    ],
    ...(['out', 'in', 'onAir'] as const).map(
      (half): (typeof fields)[number] => [
        `update().${half}()`,
        updating({ [half]: () => anim() }),
        updating({}),
        ['an animation', 'no animation'],
        steps,
        500,
      ]
    ),
    ...(
      [
        ['restart', 'keep'],
        ['restart', 'stop'],
        ['keep', 'stop'],
      ] as const
    ).map(([one, other]): (typeof fields)[number] => [
      'whileOnAir of update()',
      updating({ whileOnAir: one }),
      updating({ whileOnAir: other }),
      [`'${one}'`, `'${other}'`],
      steps,
      500,
    ]),
  ];
  const both = fields.flatMap(
    ([what, first, second, [one, other], schedule, t]) =>
      [
        [what, one, other, first, second, schedule, t],
        [what, other, one, second, first, schedule, t],
      ] as const
  );
  test.each(both)(
    '%s returned %s when planned, %s when built: 500, at each seek',
    async (what, one, other, first, second, schedule, t) => {
      const failed = [
        500,
        `tempo: ${what} of "tempo-test" at ${t} ms returned ${other}, but ${one} when export planned the schedule; what a hook returns must depend on its data alone`,
      ];
      expect(await changed(first, second, schedule)).toEqual([
        failed,
        failed,
        failed,
        failed,
      ]);
    }
  );

  test('an update planned in place that update() no longer answers: 500', async () => {
    const answers = await changed(
      updating({ in: () => anim() }),
      updating(undefined),
      steps
    );
    for (const [status, message] of answers) {
      expect(status).toBe(500);
      expect(message).toContain(
        'update() of "tempo-test" at 500 ms returned no update in place, but an update in place when'
      );
    }
  });

  // The bind asks an animation's functions for their values. One that refuses
  // there must not hide that the plan has no animation: the frame would be
  // that of a hook that refused.
  const refusing = (): [Animation, calls: () => number] => {
    let calls = 0;
    const v = () => {
      calls++;
      throw new UnsupportedError('no value');
    };
    return [fromTo(a, { v: 1 }, { v, duration: 400 }), () => calls];
  };
  const unplanned: [
    what: string,
    second: (anim: Animation) => Hooks,
    schedule: Step[],
    at: number,
  ][] = [
    ['take()', (anim) => ({ take: () => anim }), playing, 100],
    ['whileOnAir()', (anim) => ({ whileOnAir: () => anim }), playing, 100],
    ['takeout()', (anim) => ({ takeout: () => anim }), stopping, 500],
    [
      'actions.flash()',
      (anim) => ({ actions: { flash: () => anim, nothing: () => undefined } }),
      acting,
      500,
    ],
    ['update().in()', (anim) => updating({ in: () => anim }), steps, 500],
    ['update().out()', (anim) => updating({ out: () => anim }), steps, 500],
    ['update().onAir()', (anim) => updating({ onAir: () => anim }), steps, 500],
  ];
  test.each(unplanned)(
    '%s returned an animation it cannot bind, none when planned: 500, unbound',
    async (what, second, schedule, t) => {
      const [anim, calls] = refusing();
      const failed = [
        500,
        `tempo: ${what} of "tempo-test" at ${t} ms returned an animation, but no animation when export planned the schedule; what a hook returns must depend on its data alone`,
      ];
      const first = what.startsWith('update()') ? updating({}) : {};
      expect(await changed(first, second(anim), schedule)).toEqual([
        failed,
        failed,
        failed,
        failed,
      ]);
      expect(calls()).toBe(0);
    }
  );

  // A rewind enters the update from a page live doesn't have there. The replay
  // asks the hook again, and its answer counts.
  test('a rewind whose hook answers otherwise: built again from an earlier start', async () => {
    let answers: boolean[] = [];
    const seek = await load(
      (box) => ({
        update: () => ({
          in: () =>
            (answers.shift() ?? true)
              ? fromTo(box, { x: 1 }, { x: 5, duration: 400 })
              : undefined,
        }),
      }),
      [...steps, update(900, 'c')],
      characteristics
    );
    expect(await seek(1200)).toEqual([200, undefined]);
    // 'check' builds from the load, so nothing is asked twice.
    const rewinds = planning !== 'check';
    answers = [false, true, true];
    expect((await seek(600))[0]).toBe(rewinds ? 200 : 500);
    expect(answers.length).toBe(rewinds ? 1 : 2);
  });

  // A start-over is a page live has: the first other answer counts.
  test('a build from a start-over whose hook answers otherwise once: 500', async () => {
    let answers: boolean[] = [];
    const seek = await load(
      () => ({
        update: () => ({
          in: () => ((answers.shift() ?? true) ? anim() : undefined),
        }),
      }),
      steps,
      characteristics
    );
    expect(await seek(1200)).toEqual([200, undefined]);
    expect(await seek(50)).toEqual([200, undefined]);
    answers = [false, true, true];
    expect((await seek(600))[0]).toBe(500);
    expect(answers.length).toBe(2);
  });

  const ok = Array.from({ length: 4 }, () => [200, undefined]);
  const same: [string, Hooks, Hooks, Step[]?][] = [
    // Its takeout and take are built; update() isn't asked again.
    [
      'an update planned as a retake',
      updating(undefined),
      updating({ in: () => anim() }),
    ],
    [
      'another length',
      updating({ in: () => anim() }),
      updating({ in: () => anim({ duration: 100 }) }),
    ],
    [
      'an animation of no length',
      updating({ in: () => anim() }),
      updating({ in: () => anim({ duration: 0 }) }),
    ],
    [
      'other values',
      updating({ in: () => anim() }),
      updating({ in: () => fromTo(a, { v: 2 }, { v: 3, duration: 400 }) }),
    ],
    [
      'a half left out where one returned nothing',
      updating({
        out: () => undefined,
        in: () => undefined,
        onAir: () => undefined,
      }),
      updating({}),
    ],
    [
      "whileOnAir left out where it was 'restart'",
      updating({ whileOnAir: 'restart' }),
      updating({}),
    ],
    [
      'the same answers, the update skipped',
      updating({ out: () => anim(), in: () => anim(), onAir: loop }),
      updating({ out: () => anim(), in: () => anim(), onAir: loop }),
      [
        update(70, 'a'),
        [100, 'playAction'],
        [500, 'updateAction', { data: { text: 'b' }, skipAnimation: true }],
      ],
    ],
    [
      'the same answers, cut short by the next update',
      updating({ out: () => anim(), in: () => anim() }),
      updating({ out: () => anim(), in: () => anim() }),
      [...steps, update(600, 'c')],
    ],
  ];
  test.each(same)('%s: 200', async (_name, first, second, schedule = steps) => {
    expect(await changed(first, second, schedule)).toEqual(ok);
  });
});

// The case reported: the update draws a canvas it chooses its answer from, so
// after a seek past it the hook finds a canvas live doesn't show there.
describe.each(plannings)(
  'a hook that chooses from what a canvas shows, %s planning',
  (planning, characteristics) => {
    const steps: Step[] = [
      [0, 'playAction'],
      update(500, 'a'),
      update(1100, 'b'),
    ];
    const make = () => {
      let shown = 'setup';
      const d = {
        v: 7,
        [drawTarget]() {
          shown = String(this.v);
        },
      };
      const hooks: O['hooks'] = () => ({
        update: (_, next) =>
          next.text === 'a' && shown === 'setup'
            ? {
                in: () =>
                  fromTo(d, { v: 1 }, { v: 5, duration: 400, ease: 'linear' }),
              }
            : {},
      });
      return { hooks, picture: () => shown };
    };

    test('the frames are live’s, or the seek fails until a new load', async () => {
      const frames = await liveFrames(make(), steps, 2000);
      expect([600, 700, 2000].map((t) => frames.get(t))).toEqual([
        '2',
        '3',
        '5',
      ]);

      const run = async (times: number[]) => {
        const { hooks, picture } = make();
        const seek = await load(hooks, steps, characteristics);
        const got = [];
        for (const t of times) {
          const [status] = await seek(t);
          got.push(status === 200 ? picture() : status);
        }
        return got;
      };
      // The test modes run the hooks again for the first frame already: whole
      // planning after later ones have drawn, 'check' to compare its builds.
      const first = planning === 'default';
      expect(await run([600, 700])).toEqual(first ? ['2', '3'] : [500, 500]);
      expect(await run([2000, 600, 600, 700, 2000])).toEqual([
        first ? '5' : 500,
        500,
        500,
        500,
        500,
      ]);
      // A new load, as any first seek.
      expect(await run([600])).toEqual([first ? '2' : 500]);
    });

    // Each answer keeps to the update's data in all but the canvas. Export
    // can't tell a change that shows from one that doesn't.
    const told = (animates: boolean, answered: string, was: string) =>
      `tempo: update${animates ? '().in()' : '()'} of "tempo-test" at 500 ms returned ${answered}, but ${was} when export planned the schedule; what a hook returns must depend on its data alone`;
    test('fails the seek even where the frame would have been live’s', async () => {
      const make = () => {
        let shown = 'setup';
        const d = {
          v: 7,
          [drawTarget]() {
            shown = String(this.v);
          },
        };
        const hooks: O['hooks'] = () => ({
          update: (_, next) =>
            next.text === 'a' && shown === 'setup'
              ? { in: () => fromTo(d, { v: 7 }, { v: 7, duration: 400 }) }
              : {},
        });
        return { hooks, picture: () => shown };
      };
      const frames = await liveFrames(make(), steps, 2000);
      expect([600, 2000].map((t) => frames.get(t))).toEqual(['7', '7']);

      const seek = await load(make().hooks, steps, characteristics);
      const failed = [500, told(true, 'no animation', 'an animation')];
      expect([await seek(2000), await seek(600)]).toEqual([
        planning === 'default' ? [200, undefined] : failed,
        failed,
      ]);
    });

    test('an update in place that is a retake when run again: 500', async () => {
      let shown = 'setup';
      const d = {
        v: 7,
        [drawTarget]() {
          shown = String(this.v);
        },
      };
      const hooks: O['hooks'] = () => ({
        update: (_, next) =>
          next.text === 'b'
            ? {}
            : shown === 'setup'
              ? { in: () => fromTo(d, { v: 1 }, { v: 5, duration: 400 }) }
              : undefined,
      });
      const seek = await load(hooks, steps, characteristics);
      const failed = [
        500,
        told(false, 'no update in place', 'an update in place'),
      ];
      expect([await seek(2000), await seek(600), await seek(600)]).toEqual([
        planning === 'default' ? [200, undefined] : failed,
        failed,
        failed,
      ]);
    });

    // The policy is known from update() on, before out() plays. Compared only
    // at the second half, a wrong out() would show until then.
    test('another whileOnAir: 500 from the update on, not only once out() ends', async () => {
      const make = (chooses: 'both' | 'policy') => {
        let shown = 'setup';
        const d = {
          v: 7,
          [drawTarget]() {
            shown = String(this.v);
          },
        };
        const hooks: O['hooks'] = () => ({
          whileOnAir: loop,
          update: () => {
            const first = shown === 'setup';
            const v = first || chooses === 'policy' ? 5 : 9;
            return {
              whileOnAir: first ? 'stop' : 'restart',
              out: () =>
                fromTo(d, { v: 1 }, { v, duration: 400, ease: 'linear' }),
            };
          },
        });
        return { hooks, picture: () => shown };
      };
      const steps: Step[] = [
        update(70, 'a'),
        [100, 'playAction'],
        update(1000, 'b'),
      ];
      const frames = await liveFrames(make('both'), steps, 1400);
      expect([1100, 1400].map((t) => frames.get(t))).toEqual(['2', '5']);

      for (const chooses of ['both', 'policy'] as const) {
        const seek = await load(make(chooses).hooks, steps, characteristics);
        await seek(2000);
        await seek(40);
        const failed = [
          500,
          "tempo: whileOnAir of update() of \"tempo-test\" at 1000 ms returned 'restart', but 'stop' when export planned the schedule; what a hook returns must depend on its data alone",
        ];
        for (const t of [1100, 1100, 1400])
          expect(await seek(t)).toEqual(failed);
      }
    });
  }
);
