import { gsap } from 'gsap';
import { defineGraphic, gdd } from '@taktful/schema';
import type { OgrafGraphic, RenderType, ScheduledAction } from '@taktful/core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type MockInstance,
} from 'vitest';
import {
  gsapAnimator,
  gsapElement,
  timelineParts,
  type GsapHooks,
  type GsapRestState,
} from '../src/gsap.ts';
import { withoutRepair } from './failed-load.ts';

withoutRepair();

/**
 * What export leaves on GSAP when a setter of the graphic's throws: nothing
 * it made renders between seeks, and GSAP works as before.
 */

/**
 * GSAP keeps the Date.now it finds when it loads: this one, which a frame
 * moves on 16 ms. Its own frames never come.
 */
const tick = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  return () => {
    now += 16;
    gsap.ticker.tick();
  };
});
/** What `count` frames of GSAP's clock throw, each caught on its own. */
const frames = (count = 15) => {
  const thrown: unknown[] = [];
  for (let i = 0; i < count; i++) {
    try {
      tick();
    } catch (error) {
      thrown.push(error);
    }
  }
  return thrown;
};
const reverting = () =>
  !!(gsap.core as unknown as { reverting(): unknown }).reverting();
const onRoot = () => gsap.globalTimeline.getChildren(false).length;

let errors: MockInstance;
beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errors.mockRestore();
  document.body.replaceChildren();
  expect(reverting()).toBe(false);
});

const ok = { statusCode: 200 };
const failed = (statusMessage: string) => ({ statusCode: 500, statusMessage });
const at = (timestamp: number, type: string, params = {}) =>
  ({ timestamp, action: { type, params } }) as ScheduledAction;
const play = at(1000, 'playAction');
const stop = at(2000, 'stopAction');

/**
 * An object whose `score` throws `broken` when it is put back from 10 to 1
 * (not when the rest state is first written, at 1), and the writes to it.
 */
const scored = () => {
  let score = 1;
  const it = {
    broken: undefined as { error: unknown } | undefined,
    writes: [] as number[],
    get score() {
      return score;
    },
    set score(value: number) {
      it.writes.push(value);
      if (it.broken && score === 10 && value === 1) throw it.broken.error;
      score = value;
    },
  };
  return it;
};
const broken = (message: string) => ({ error: new Error(message) });

let count = 0;
type Hooks = Partial<GsapHooks<any, any>>;
/** A graphic loaded for export, and what load() answered. */
async function loaded(hooks: Hooks) {
  const Element = gsapElement(
    defineGraphic({
      id: 'failed-revert',
      name: 'Failed revert',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
      stepCount: 1,
      supportsNonRealTime: true,
    }),
    {
      url: 'https://x/failed-revert.mjs',
      setup: () =>
        ({ render() {}, takeout: () => gsap.timeline(), ...hooks }) as any,
    }
  );
  const tag = `failed-revert-${++count}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<any>;
  document.body.append(element);
  const answer = await element.load({
    renderType: 'non-realtime',
    renderCharacteristics: {},
  });
  return { element, answer };
}
/** A graphic in export; `seek` answers what goToTime() answers. */
async function exported(hooks: Hooks, schedule = [play, stop]) {
  const { element } = await loaded(hooks);
  await element.setActionsSchedule!({ schedule });
  return (timestamp: number) => element.goToTime!({ timestamp });
}

/** Another graphic; checks that it and the host's own animations work. */
async function others() {
  const make = () => {
    const element = document.createElement('div');
    document.body.append(element);
    element.style.opacity = '0.5';
    element.setAttribute('width', '4');
    return element;
  };
  const [host, box] = [make(), make()];
  const seek = await exported({
    rest: () => [[box, { opacity: 0.2, attr: { width: 2 } }]],
    take: () => gsap.timeline(),
  });
  return async () => {
    const onComplete = vi.fn();
    const called = vi.fn();
    gsap.set(host, { opacity: 0.3, attr: { width: 3 }, onComplete });
    gsap.delayedCall(0.01, called);
    expect(frames()).toEqual([]);
    expect(host.style.opacity).toBe('0.3');
    expect(host.getAttribute('width')).toBe('3');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(called).toHaveBeenCalledTimes(1);
    expect(await seek(500)).toEqual(ok);
    expect(box.style.opacity).toBe('0.2');
    expect(box.getAttribute('width')).toBe('2');
  };
}

/** The seeks up to a frame at `t`, as export-rerender.test.ts has them. */
const routes: [string, (t: number) => number[]][] = [
  ['straight past', () => []],
  ['stepped', (t) => [...Array(Math.ceil(t / 100)).keys()].map((i) => i * 100)],
  ['by way of later frames', () => [2000, 2500, 2600]],
  ['backward', () => [9000]],
  ['backward, then on', () => [9000, 2500]],
  ['by way of a later action', () => [5100]],
  ['repeated', (t) => [t, t]],
];

describe.each([false, true])('prepare(): %s', (prepare) => {
  describe.each(['a seek back', 'planning', 'a frame that fails'])(
    'a revert that throws in %s',
    (when) => {
      test.each(routes)(
        'nothing renders between seeks: %s',
        async (_route, before) => {
          const target = scored();
          let rendering: Error | undefined;
          const root = onRoot();
          const seek = await exported(
            {
              ...(prepare && { prepare: async () => 'made' }),
              render() {
                if (rendering) throw rendering;
              },
              rest: () => [[target, { score: 1 }]],
              take: () =>
                gsap
                  .timeline()
                  .to(target, { score: 10, duration: 0.1, ease: 'none' }),
            },
            [play, stop, at(3000, 'updateAction', { data: { text: 'B' } })]
          );
          if (when !== 'planning') {
            for (const timestamp of [...before(1500), 1500]) {
              expect(await seek(timestamp)).toEqual(ok);
            }
            expect(target.score).toBe(10);
          }
          target.broken = broken('revert');
          if (when === 'a frame that fails') rendering = new Error('render');
          // The revert's error, also over the frame's own.
          expect(await seek(rendering ? 3500 : 500)).toEqual(failed('revert'));
          rendering = undefined;
          target.writes.length = 0;
          expect(frames()).toEqual([]);
          // The rest state's own write throws, every time it is tried.
          for (const message of ['rest', 'rest again']) {
            target.broken = broken(message);
            expect(await seek(500)).toEqual(failed(message));
            target.writes.length = 0;
            expect(frames()).toEqual([]);
            expect(target.writes).toEqual([]);
          }
          expect(onRoot()).toBe(root);
          target.broken = undefined;
          expect(frames()).toEqual([]);
          expect(target.writes).toEqual([]);
          for (const timestamp of [...before(1500), 1500, 1500]) {
            expect(await seek(timestamp)).toEqual(ok);
            const { score } = target;
            target.writes.length = 0;
            expect(frames(3)).toEqual([]);
            expect(target.writes).toEqual([]);
            expect(target.score).toBe(score);
          }
          expect(target.score).toBe(10);
          expect(onRoot()).toBe(root);
          expect(await seek(500)).toEqual(ok);
          expect(target.score).toBe(1);
        }
      );
    }
  );

  // One failed revert, and no rest write that failed.
  test.each([
    ['in rest()', true],
    ['not in rest()', false],
  ])('one failed revert of a value %s', async (_name, resting) => {
    const target = scored();
    const root = onRoot();
    const seek = await exported({
      ...(prepare && { prepare: async () => 'made' }),
      ...(resting && { rest: () => [[target, { score: 1 }]] }),
      take: () =>
        gsap.timeline().to(target, { score: 10, duration: 0.1, ease: 'none' }),
    });
    expect(await seek(1500)).toEqual(ok);
    target.broken = broken('revert');
    expect(await seek(500)).toEqual(failed('revert'));
    expect(reverting()).toBe(false);
    target.broken = undefined;
    target.writes.length = 0;
    expect(frames()).toEqual([]);
    expect(target.writes).toEqual([]);
    expect(onRoot()).toBe(root);
    expect(await seek(1500)).toEqual(ok);
    expect(target.score).toBe(10);
    expect(onRoot()).toBe(root);
  });
});

describe('the rest state in export', () => {
  /** What reset() writes of `vars` to three targets at 10, and after it. */
  const written = (renderType: RenderType, vars: gsap.TweenVars) => {
    const targets = [{ v: 10 }, { v: 10 }, { v: 10 }];
    const values = () => targets.map(({ v }) => v);
    const root = onRoot();
    gsapAnimator({
      renderType,
      hooks: { rest: () => [[targets, { v: 1, ...vars }]] },
    } as unknown as Parameters<typeof gsapAnimator>[0]).reset!();
    const now = values();
    const left = onRoot() - root;
    expect(frames(30)).toEqual([]);
    return { now, left, later: values() };
  };
  const all = [1, 1, 1];
  const timing: [string, gsap.TweenVars][] = [
    ['a delay', { delay: 0.1 }],
    ['a delay per target', { delay: (i: number) => 0.1 + i * 0.1 }],
    ['immediateRender: false', { immediateRender: false }],
    ['a stagger', { stagger: 0.1 }],
    ['paused', { paused: true }],
    ['reversed', { reversed: true }],
    ['reversed, with a stagger', { reversed: true, stagger: 0.1 }],
  ];

  test.each(timing)('%s does not defer it', (_name, vars) => {
    expect(written('non-realtime', vars)).toEqual({
      now: all,
      left: 0,
      later: all,
    });
  });

  test('lazy: true does not, in a frame GSAP has not rendered in yet', () => {
    const target = { v: 10 };
    const { reset } = gsapAnimator({
      renderType: 'non-realtime',
      hooks: { rest: () => [[target, { v: 1, lazy: true }]] },
    } as unknown as Parameters<typeof gsapAnimator>[0]);
    const seen: number[] = [];
    // First in the frame, before GSAP's own render.
    const seek = () => {
      reset!();
      seen.push(target.v);
    };
    gsap.ticker.add(seek, true, true);
    expect(frames(1)).toEqual([]);
    expect(seen).toEqual([1]);
  });

  // GSAP writes the values of keyframes as it makes them.
  const keyframes: [string, gsap.TweenVars][] = [
    [
      'a list',
      {
        keyframes: [
          { score: 5, duration: 0.1 },
          { score: 2, duration: 0.1 },
        ],
      },
    ],
    [
      'a list with no duration',
      { keyframes: [{ score: 5, duration: 0 }], duration: 0 },
    ],
    ['an object', { keyframes: { score: [5, 2] } }],
    [
      'percentages',
      { keyframes: { '0%': { score: 5 }, '100%': { score: 2 } } },
    ],
    [
      'a list, reversed',
      { reversed: true, keyframes: [{ score: 5, duration: 0.1 }] },
    ],
    // What is left of the first one, put in GSAP's lazy queue.
    [
      'a list, begun before',
      {
        delay: -0.05,
        keyframes: [
          { score: 5, duration: 0.1 },
          { score: 2, duration: 0.1 },
        ],
      },
    ],
  ];
  const eachKeyframes = keyframes.flatMap(([name, vars]) =>
    (['non-realtime', 'realtime'] as const).map(
      (renderType) => [renderType, name, vars] as const
    )
  );
  test.each(eachKeyframes)(
    '%s: keyframes are left out: %s',
    (renderType, _name, vars) => {
      const [without, beside] = [scored(), scored()];
      const root = onRoot();
      const { reset } = gsapAnimator({
        renderType,
        hooks: {
          rest: () => [
            [without, vars],
            [beside, { ...vars, score: 3 }],
          ],
        },
      } as unknown as Parameters<typeof gsapAnimator>[0]);
      reset!();
      expect(without.writes).toEqual([]);
      expect(new Set(beside.writes)).toEqual(new Set([3]));
      // And first in a frame, before GSAP's own render.
      gsap.ticker.add(() => reset!(), true, true);
      expect(frames(30)).toEqual([]);
      expect(without.writes).toEqual([]);
      expect(new Set(beside.writes)).toEqual(new Set([3]));
      expect(onRoot()).toBe(root);
    }
  );

  // The GSAP page says so. The values are the same in each.
  const callbacks: [string, gsap.TweenVars, string[]][] = [
    ['no timing vars', {}, ['update', 'complete']],
    ['a delay', { delay: 0.1 }, ['update', 'complete']],
    ['paused', { paused: true }, ['update', 'complete']],
    ['immediateRender', { immediateRender: false }, ['update', 'complete']],
    ['a repeat', { repeat: 2 }, ['update', 'complete']],
    ['a delay function of 0', { delay: () => 0 }, ['update', 'complete']],
    ['a delay function', { delay: () => 0.1 }, ['update']],
    ['a stagger', { stagger: 0.1 }, ['update']],
    ['a repeatDelay', { repeat: 2, repeatDelay: 0.1 }, ['update']],
  ];
  test.each(
    callbacks.flatMap(([name, vars, runs]) =>
      (['non-realtime', 'realtime'] as const).map(
        (renderType) => [renderType, name, runs, vars] as const
      )
    )
  )(
    '%s: with %s, the callbacks that run: %j',
    (renderType, _name, runs, vars) => {
      const log: string[] = [];
      const { now, later } = written(renderType, {
        ...vars,
        onStart: () => void log.push('start'),
        onUpdate: () => void log.push('update'),
        onComplete: () => void log.push('complete'),
      });
      expect([now, later]).toEqual([all, all]);
      expect([...new Set(log)]).toEqual(runs);
    }
  );

  test.each(timing)('nor in real time: %s', (_name, vars) => {
    expect(written('realtime', vars)).toEqual({
      now: all,
      left: 0,
      later: all,
    });
  });

  test('a delayed rest state is in the frame the seek answers', async () => {
    const target = scored();
    target.score = 5;
    const seek = await exported({
      rest: () => [[target, { score: 1, delay: 0.1 }]],
      take: () => gsap.timeline().to(target, { score: 10, duration: 0.1 }),
    });
    expect(await seek(500)).toEqual(ok);
    expect(target.score).toBe(1);
    target.writes.length = 0;
    expect(frames()).toEqual([]);
    expect(target.writes).toEqual([]);
  });

  test('the entries are written in order, and the vars are not written into', () => {
    const target = scored();
    const vars = Object.freeze({ score: 3 });
    const rest: GsapRestState = [
      [target, { score: 2 }],
      [null, { score: 9 }],
      [target, vars],
      [[undefined, target], { score: 4 }],
    ];
    gsapAnimator({
      renderType: 'non-realtime',
      hooks: { rest: () => rest },
    } as unknown as Parameters<typeof gsapAnimator>[0]).reset!();
    expect(target.writes).toEqual([2, 3, 4]);
    expect(vars).toEqual({ score: 3 });
  });

  // load() resets outside a pass or a frame. Drawn past its start, a from()
  // tween has GSAP revert it.
  test.each([{ progress: 0.5, paused: true }, { progress: 0.5 }])(
    'one that moves a timeline whose setter throws, as it loads: %o',
    async (vars) => {
      const work = await others();
      const target = scored();
      const timeline = gsap
        .timeline({ paused: true })
        .from(target, { score: 10, duration: 0.2 });
      const root = onRoot();
      target.broken = broken('start');
      const { answer } = await loaded({
        rest: () => [[timeline, vars]],
        take: () => timeline,
      });
      expect(answer).toEqual(failed('start'));
      expect(reverting()).toBe(false);
      expect(onRoot()).toBe(root);
      target.writes.length = 0;
      expect(frames()).toEqual([]);
      expect(target.writes).toEqual([]);
      await work();
      timeline.kill();
    }
  );

  test('a callback that keeps the set() holds one on no timeline', () => {
    const target = { v: 10 };
    let kept: gsap.core.Tween | undefined;
    gsapAnimator({
      renderType: 'non-realtime',
      hooks: {
        rest: () => [
          [
            target,
            {
              v: 1,
              onUpdate(this: gsap.core.Tween) {
                kept = this;
              },
            },
          ],
        ],
      },
    } as unknown as Parameters<typeof gsapAnimator>[0]).reset!();
    expect(target.v).toBe(1);
    expect(kept).toBeDefined();
    expect(kept!.parent).toBeNull();
  });

  test.each([new Error('rest'), undefined, 0, 'text'])(
    'what a setter throws is thrown as it is: %s',
    (error) => {
      const target = scored();
      target.score = 10;
      target.broken = { error };
      const root = onRoot();
      const { reset } = gsapAnimator({
        renderType: 'non-realtime',
        hooks: { rest: () => [[target, { score: 1 }]] },
      } as unknown as Parameters<typeof gsapAnimator>[0]);
      const thrown: unknown[] = [];
      try {
        reset!();
      } catch (caught) {
        thrown.push(caught);
      }
      expect(thrown).toHaveLength(1);
      expect(thrown[0]).toBe(error);
      expect(onRoot()).toBe(root);
      expect(gsap.getTweensOf(target)).toEqual([]);
    }
  );
});

// GSAP's reverting flag is the whole page's: see guarded().
describe('after a failed revert, with no other seek', () => {
  /** A graphic whose take was put back once, and threw. */
  const failOnce = async (hooks: (target: object) => Hooks = () => ({})) => {
    const target = scored();
    const seek = await exported({
      take: () => gsap.timeline().to(target, { score: 10, duration: 0.1 }),
      ...hooks(target),
    });
    expect(await seek(1500)).toEqual(ok);
    target.broken = broken('revert');
    expect(await seek(500)).toEqual(failed('revert'));
    target.broken = undefined;
    return seek;
  };
  const make = (name: 'div' | 'i') => {
    const element = document.createElement(name);
    document.body.append(element);
    return element;
  };

  test("the host's own set(), attr tween and delayedCall() work", async () => {
    await failOnce();
    const div = make('div');
    div.style.opacity = '0.3';
    div.setAttribute('width', '0');
    gsap.set(div, { opacity: 1 });
    expect(div.style.opacity).toBe('1');
    const called = vi.fn();
    gsap.delayedCall(0.05, called);
    const completed = vi.fn();
    gsap.to(div, {
      attr: { width: 100 },
      duration: 0.05,
      onComplete: completed,
    });
    expect(frames()).toEqual([]);
    expect(div.getAttribute('width')).toBe('100');
    expect(called).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledTimes(1);
  });

  test('the rest state of an element is written, and attr tweens are drawn part way', async () => {
    const box = make('div');
    const bar = make('i');
    bar.setAttribute('width', '0');
    const seek = await failOnce((target) => ({
      rest: () => [
        [box, { opacity: 0 }],
        [bar, { attr: { width: 0 } }],
      ],
      take: () =>
        gsap
          .timeline()
          .to(box, { opacity: 1, duration: 0.1 })
          .to(bar, { attr: { width: 100 }, duration: 1, ease: 'none' }, 0)
          .to(target, { score: 10, duration: 0.1 }, 0),
    }));
    expect(await seek(500)).toEqual(ok);
    expect(box.style.opacity).toBe('0');
    expect(bar.getAttribute('width')).toBe('0');
    expect(await seek(1500)).toEqual(ok);
    expect(Number(bar.getAttribute('width'))).toBeCloseTo(50, 5);
  });

  test('another graphic is drawn as before', async () => {
    const box = make('div');
    const bar = make('i');
    bar.setAttribute('width', '0');
    const other = await exported({
      rest: () => [[box, { opacity: 0 }]],
      take: () =>
        gsap
          .timeline()
          .to(bar, { attr: { width: 100 }, duration: 1, ease: 'none' })
          .to(box, { opacity: 1, duration: 0.1 }, 0),
    });
    await failOnce();
    expect(await other(500)).toEqual(ok);
    expect(box.style.opacity).toBe('0');
    expect(await other(1500)).toEqual(ok);
    expect(Number(bar.getAttribute('width'))).toBeCloseTo(50, 5);
    expect(box.style.opacity).toBe('1');
  });
});

/**
 * GSAP calls its own revert() in a forward draw: a from() or fromTo() tween
 * reverts its start the first time it is drawn past it.
 */
describe.each([false, true])(
  'a start that throws as the take is drawn, prepare(): %s',
  (prepare) => {
    const takes: [string, (target: object) => gsap.core.Timeline][] = [
      [
        'from()',
        (target) =>
          gsap
            .timeline()
            .from(target, { score: 10, duration: 1, ease: 'none' }),
      ],
      [
        'fromTo()',
        (target) =>
          gsap
            .timeline()
            .fromTo(
              target,
              { score: 10 },
              { score: 1, duration: 1, ease: 'none' }
            ),
      ],
      [
        'from() with a stagger',
        (target) =>
          gsap.timeline().from([target, { score: 1 }], {
            score: 10,
            duration: 1,
            stagger: 0.1,
            ease: 'none',
          }),
      ],
    ];
    test.each(takes)('%s', async (_name, take) => {
      const make = () => {
        const element = document.createElement('div');
        document.body.append(element);
        element.style.opacity = '0.3';
        element.setAttribute('width', '3');
        return element;
      };
      const [host, box, own] = [make(), make(), make()];
      const target = scored();
      const seek = await exported({
        ...(prepare && { prepare: async () => 'made' }),
        rest: () => [
          [own, { opacity: 0, attr: { width: 0 } }],
          [target, { score: 1 }],
        ],
        take: () =>
          take(target)
            .to(own, { opacity: 1, duration: 1, ease: 'none' }, 0)
            .to(own, { attr: { width: 100 }, duration: 1, ease: 'none' }, 0),
      });
      const other = await exported({
        rest: () => [[box, { opacity: 0, attr: { width: 0 } }]],
        take: () =>
          gsap
            .timeline()
            .to(box, { attr: { width: 100 }, duration: 1, ease: 'none' }),
      });
      const root = onRoot();
      target.broken = broken('start');
      expect(await seek(1500)).toEqual(failed('start'));
      expect(reverting()).toBe(false);

      // The host's own animations.
      gsap.set(host, { opacity: 1 });
      expect(host.style.opacity).toBe('1');
      const called = vi.fn();
      gsap.delayedCall(0.05, called);
      const onComplete = vi.fn();
      gsap.to(host, { attr: { width: 100 }, duration: 0.05, onComplete });
      target.writes.length = 0;
      expect(frames()).toEqual([]);
      expect(target.writes).toEqual([]);
      expect(host.getAttribute('width')).toBe('100');
      expect(called).toHaveBeenCalledTimes(1);
      expect(onComplete).toHaveBeenCalledTimes(1);
      expect(onRoot()).toBe(root);

      // Another graphic.
      expect(await other(500)).toEqual(ok);
      expect(box.style.opacity).toBe('0');
      expect(box.getAttribute('width')).toBe('0');
      expect(await other(1500)).toEqual(ok);
      expect(Number(box.getAttribute('width'))).toBeCloseTo(50, 5);

      // This one, mended.
      target.broken = undefined;
      expect(await seek(500)).toEqual(ok);
      expect(target.score).toBe(1);
      expect(own.style.opacity).toBe('0');
      expect(own.getAttribute('width')).toBe('0');
      expect(await seek(1500)).toEqual(ok);
      expect(target.score).toBeCloseTo(5.5, 5);
      expect(Number(own.style.opacity)).toBeCloseTo(0.5, 5);
      expect(Number(own.getAttribute('width'))).toBeCloseTo(50, 5);
    });
  }
);

/**
 * A timeline a hook returned is resumed as it is handed over, before the
 * replay has it as a part. One with a negative delay is drawn part way there.
 */
describe.each([false, true])(
  'a returned timeline that throws as it is resumed, prepare(): %s',
  (prepare) => {
    const linear = { duration: 0.2, ease: 'none' };
    const kinds: [string, (tl: gsap.core.Timeline, target: object) => void][] =
      [
        [
          'from()',
          (tl, target) => tl.from(target, { score: 10, ...linear }, 0),
        ],
        [
          'fromTo()',
          (tl, target) =>
            tl.fromTo(target, { score: 10 }, { score: 1, ...linear }, 0),
        ],
        ['to()', (tl, target) => tl.to(target, { score: 10, ...linear }, 0)],
        ['set()', (tl, target) => tl.set(target, { score: 10 }, 0)],
      ];
    describe.each(kinds)('%s', (kind, add) => {
      test.each(['made anew', 'kept', 'kept, and drawn before'])(
        '%s',
        async (how) => {
          const work = await others();
          const model = { v: 0 };
          let score = 1;
          let armed = false;
          const writes: number[] = [];
          const target = {
            get score() {
              return score;
            },
            set score(value: number) {
              writes.push(value);
              // A from()'s start undone, which GSAP does the first time
              // only, or any value but its ends.
              const start = kind.startsWith('from');
              const throws = start
                ? value !== 10 && (value !== 1 || score === 10)
                : value > 1;
              if (armed && throws) throw new Error('resumed');
              score = value;
            },
          };
          let last: gsap.core.Timeline | undefined;
          const make = () => {
            const timeline = gsap
              .timeline({ paused: true, delay: -0.05 })
              .to(model, { v: 10, duration: 1, ease: 'none' });
            add(timeline, target);
            return timeline;
          };
          const root = onRoot();
          const seek = await exported({
            ...(prepare && { prepare: async () => 'made' }),
            rest: () => [
              [target, { score: 1 }],
              [model, { v: 0 }],
            ],
            take: () =>
              (last = (how === 'made anew' ? undefined : last) ?? make()),
          });
          const drawn = async (timestamp: number) => {
            expect(await seek(timestamp)).toEqual(ok);
            return [model.v, score];
          };
          if (how === 'kept, and drawn before') {
            await drawn(1200);
            await drawn(500);
          }
          armed = true;
          for (const _again of [1, 2]) {
            expect(await seek(1200)).toEqual(failed('resumed'));
            expect(reverting()).toBe(false);
            expect(last!.paused()).toBe(true);
            expect(last!.parent).toBeNull();
            expect(onRoot()).toBe(root);
            const { v } = model;
            writes.length = 0;
            expect(frames(3)).toEqual([]);
            // Mended before GSAP's next frame, too.
            armed = false;
            expect(frames()).toEqual([]);
            expect(writes).toEqual([]);
            expect(model.v).toBe(v);
            armed = true;
          }
          await work();
          armed = false;

          // 50 ms in as it starts, also a kept one.
          const at0 = { 'from()': 7.75, 'fromTo()': 7.75, 'to()': 3.25 }[kind];
          const past = kind.startsWith('from') ? 1 : 10;
          expect(await drawn(500)).toEqual([0, 1]);
          for (const _again of [1, 2]) {
            const [v, now] = await drawn(1000);
            expect(v).toBeCloseTo(0.5, 5);
            expect(now).toBeCloseTo(at0 ?? 10, 5);
            const [later, then] = await drawn(1200);
            expect(later).toBeCloseTo(2.5, 5);
            expect(then).toBeCloseTo(past, 5);
          }
          expect(await drawn(500)).toEqual([0, 1]);
        }
      );
    });
  }
);

test('an error of undoing a timeline that threw as it was handed over is the one thrown, and kills are still noted', () => {
  let score = 1;
  let thrown = 0;
  const target = {
    get score() {
      return score;
    },
    set score(value: number) {
      if (score === 10 && value === 1) throw new Error(`throw ${++thrown}`);
      score = value;
    },
  };
  const [model, other] = [{ v: 0 }, { v: 0 }];
  const kept = gsap.timeline().to(model, { v: 1, duration: 0.1 });
  timelineParts.revert(timelineParts.build(kept));
  const failing = gsap
    .timeline({ paused: true, delay: -0.05 })
    .from(target, { score: 10, duration: 0.2 })
    .to(other, { v: 1, duration: 0.1 }, 0);
  timelineParts.around!(() => {
    expect(() => timelineParts.build(failing)).toThrow('throw 2');
    expect(reverting()).toBe(false);
    // A hook's kill after it is still undone with the pass.
    kept.getChildren()[0]!.kill();
    expect(kept.getChildren()).toHaveLength(0);
  });
  timelineParts.revertUnbuilt!();
  expect(kept.getChildren()).toHaveLength(1);
  expect(failing.parent).toBeNull();
  expect(frames()).toEqual([]);
});

/**
 * GSAP doesn't draw a tween at the time it already has, and a revert that
 * throws doesn't reach the tweens before the one that threw.
 */
describe('a kept timeline whose revert threw, mended', () => {
  const linear = { duration: 0.4, ease: 'none' };
  const late = { score: 10, duration: 0.2, ease: 'none' };
  type Kept = (
    a: object,
    c: object,
    target: object,
    later: object
  ) => gsap.core.Timeline;
  const paused = { paused: true };
  const kinds: [string, Kept][] = [
    [
      'two tweens',
      (a, c, target) =>
        gsap
          .timeline(paused)
          .to([a], { v: 10, ...linear })
          .to([c], { v: 10, ...linear }, 0)
          .to(target, late, 0.1),
    ],
    [
      'a stagger',
      (a, c, target) =>
        gsap
          .timeline(paused)
          .to([a, c], { v: 10, ...linear, stagger: 0.1 })
          .to(target, late, 0.1),
    ],
    [
      // Reverted on its own, after `later` threw.
      'a stagger that throws, before another that does',
      (a, c, target, later) =>
        gsap
          .timeline(paused)
          .to([a, target], { v: 10, ...late, stagger: 0.05 }, 0)
          .to(c, { v: 10, ...linear }, 0)
          .to(later, late, 0),
    ],
    [
      'timelines in it',
      (a, c, target) =>
        gsap
          .timeline(paused)
          .add(gsap.timeline().to(a, { v: 10, ...linear }))
          .add(
            gsap
              .timeline()
              .to(c, { v: 10, ...linear })
              .to(target, late, 0.1),
            0
          ),
    ],
    [
      'smoothChildTiming',
      (a, c, target) =>
        gsap
          .timeline({ ...paused, smoothChildTiming: true })
          .to([a, c], { v: 10, ...linear })
          .to(target, late, 0.1),
    ],
  ];
  test.each(kinds)('%s', async (name, make) => {
    const [target, later] = [scored(), scored()];
    Object.assign(target, { v: 0 });
    const [a, c] = [{ v: 0, score: 1 }, { v: 0 }];
    let kept: gsap.core.Timeline | undefined;
    const seek = await exported({
      rest: () => [
        [[a, c], { v: 0 }],
        [[target, later], { score: 1 }],
      ],
      take: () => (kept ??= make(a, c, target, later)).restart(),
      takeout: () => kept!.reverse(),
    });
    const drawn = () => [a.v, c.v, target.score];
    expect(await seek(1300)).toEqual(ok);
    const before = drawn();
    expect(before).toEqual([
      name.startsWith('a stagger that') ? 10 : 7.5,
      name === 'a stagger' ? 5 : 7.5,
      10,
    ]);
    const starts = kept!.getChildren().map((child) => child.startTime());
    target.broken = later.broken = broken('revert');
    expect(await seek(500)).toEqual(failed('revert'));
    target.broken = later.broken = undefined;
    expect(await seek(500)).toEqual(ok);
    expect(drawn()).toEqual([0, 0, 1]);
    for (const _again of [1, 2]) {
      expect(await seek(1300)).toEqual(ok);
      expect(drawn()).toEqual(before);
    }
    expect(kept!.getChildren().map((child) => child.startTime())).toEqual(
      starts
    );
    expect(kept!.smoothChildTiming).toBe(name === 'smoothChildTiming');
  });
});

// The revert draws the second tween, which the draw that threw never reached:
// it records its start then, from the page as the throw left it.
describe('two tweens of a property, whose first draw threw, mended', () => {
  const drawn = async (keep: boolean) => {
    let v = 0;
    let armed = false;
    const target = {
      get v() {
        return v;
      },
      set v(value: number) {
        if (armed && value === 10) {
          armed = false;
          throw new Error('drawn');
        }
        v = value;
      },
    };
    let kept: gsap.core.Timeline | undefined;
    const make = () =>
      gsap
        .timeline({ paused: true })
        .to(target, { v: 10, duration: 0.2, ease: 'none' })
        .to(target, { v: 4, duration: 0.2, ease: 'none' });
    const seek = await exported({
      rest: () => [[target, { v: 0 }]],
      take: () => (keep ? (kept ??= make()) : make()),
    });
    armed = true;
    const statuses = [];
    const values = [];
    for (const timestamp of [1100, 1300, 1200]) {
      statuses.push((await seek(timestamp))?.statusCode);
      values.push(Number(v.toFixed(5)));
    }
    return { statuses, values: values.slice(1) };
  };
  const statuses = [500, 200, 200];

  test('made anew', async () => {
    expect(await drawn(false)).toEqual({ statuses, values: [7, 10] });
  });
  test('kept: the seeks', async () => {
    expect((await drawn(true)).statuses).toEqual(statuses);
  });
  test('kept: the values', async () => {
    expect((await drawn(true)).values).toEqual([7, 10]);
  });
});

describe('a kept timeline whose first draw threw, mended', () => {
  type Target = { v: number; w: number };
  const e = { duration: 0.2, ease: 'none' };
  const timeline = (vars?: gsap.TimelineVars) =>
    gsap.timeline({ paused: true, ...vars });

  /** An object whose write number n since arm(...) throws, if n is in them. */
  const fused = () => {
    let v = 0;
    let writes = 0;
    let fuses = (_n: number) => false;
    return {
      w: 0,
      arm(...at: number[]) {
        writes = 0;
        fuses = (n) => at.includes(n);
      },
      breakAt(first: number) {
        writes = 0;
        fuses = (n) => n >= first;
      },
      get v() {
        return v;
      },
      set v(value: number) {
        if (fuses(++writes)) throw new Error('fuse');
        v = value;
      },
    };
  };

  /** What a kept (or remade) timeline draws of `target` and `other`. */
  const graphic = async (
    make: (target: Target, other: Target) => gsap.core.Timeline,
    keep = true
  ) => {
    const target = fused();
    const other = { v: 0, w: 0 };
    let kept: gsap.core.Timeline | undefined;
    const seek = await exported({
      rest: () => [[[target, other], { v: 0 }]],
      take: () => (keep ? (kept ??= make(target, other)) : make(target, other)),
    });
    const drawnAt = async (timestamp: number) => {
      expect(await seek(timestamp)).toEqual(ok);
      return [target.v, other.v].map((v) => Number(v.toFixed(5)));
    };
    /** Forward, back, the same frame twice, and after the stop. */
    const drawn = async () => {
      const values: number[][] = [];
      for (const timestamp of [
        1050, 1100, 1150, 1250, 1300, 1350, 1450, 1300, 1300, 1100, 2500, 1250,
      ]) {
        values.push(await drawnAt(timestamp));
      }
      return values;
    };
    return { target, seek, drawnAt, drawn };
  };

  /** `made`, with `target` (or only `property` of it) killed in it. */
  const killed = (
    made: gsap.core.Timeline,
    target: Target,
    property?: string
  ) => {
    made.killTweensOf(target, property);
    return made;
  };
  const tenth = { ...e, duration: 0.1 };
  const yoyo = { repeat: 1, yoyo: true };

  // Each with a frame, and what it draws there.
  const shapes: [
    string,
    (target: Target, other: Target) => gsap.core.Timeline,
    number,
    [number, number],
  ][] = [
    [
      'two to()',
      (a) =>
        timeline()
          .to(a, { v: 4, ...e })
          .to(a, { v: 10, ...e }),
      1300,
      [7, 0],
    ],
    [
      'a fromTo() with immediateRender: false',
      (a) =>
        timeline().fromTo(
          a,
          { v: 2 },
          { v: 10, duration: 0.4, ease: 'none', immediateRender: false }
        ),
      1200,
      [6, 0],
    ],
    [
      'a fromTo() with immediateRender: false between two to()',
      (a) =>
        timeline()
          .to(a, { v: 5, ...e })
          .fromTo(a, { v: 2 }, { v: 10, ...e, immediateRender: false })
          .to(a, { v: 4, ...e }),
      1500,
      [7, 0],
    ],
    [
      'a fromTo()',
      (a) =>
        timeline()
          .to(a, { v: 5, ...e })
          .fromTo(a, { v: 2 }, { v: 10, ...e }),
      1300,
      [6, 0],
    ],
    [
      'a from()',
      (a) =>
        timeline()
          .to(a, { v: 5, ...e })
          .from(a, { v: 10, ...e }),
      1300,
      [5, 0],
    ],
    [
      'a from() with immediateRender: false',
      (a) =>
        timeline()
          .to(a, { v: 5, ...e })
          .from(a, { v: 10, ...e, immediateRender: false }),
      1300,
      [7.5, 0],
    ],
    [
      'startAt',
      (a) =>
        timeline()
          .to(a, { v: 5, ...e })
          .to(a, { startAt: { v: 4 }, v: 10, ...e }),
      1300,
      [7, 0],
    ],
    [
      'a set()',
      (a) =>
        timeline()
          .to(a, { v: 7, ...e })
          .set(a, { v: 3 })
          .to(a, { v: 4, ...e }),
      1300,
      [3.5, 0],
    ],
    [
      'keyframes',
      (a) =>
        timeline().to(a, {
          keyframes: [
            { v: 10, ...e },
            { v: 4, ...e },
          ],
        }),
      1300,
      [7, 0],
    ],
    [
      'keyframes by percent, after a to()',
      (a) =>
        timeline()
          .to(a, { v: 7, ...e })
          .to(a, {
            keyframes: { '0%': { v: 3 }, '50%': { v: 10 }, '100%': { v: 4 } },
            duration: 0.2,
          }),
      1300,
      [10, 0],
    ],
    [
      'staggers',
      (a, b) =>
        timeline()
          .to([a, b], { v: 6, ...e, stagger: 0.1 })
          .to([a, b], { v: (i: number) => [10, 4][i]!, ...e, stagger: 0.1 }),
      1400,
      [8, 6],
    ],
    [
      'a stagger of keyframes',
      (a, b) =>
        timeline().to([a, b], {
          keyframes: [
            { v: 10, ...e },
            { v: 4, ...e },
          ],
          stagger: 0.1,
        }),
      1300,
      [7, 10],
    ],
    [
      'nested timelines',
      (a, b) =>
        timeline()
          .add(
            gsap
              .timeline()
              .to(a, { v: 10, ...e })
              .to(b, { v: 2, ...e }, 0)
          )
          .add(
            gsap
              .timeline()
              .to(a, { v: 4, ...e })
              .to(b, { v: 8, ...e }, 0)
          ),
      1300,
      [7, 5],
    ],
    [
      'a timeline a tween moves',
      (a) =>
        timeline().to(
          timeline()
            .to(a, { v: 10, ...e })
            .to(a, { v: 4, ...e }),
          { totalTime: 0.4, duration: 0.4, ease: 'none' }
        ),
      1300,
      [7, 0],
    ],
    [
      'keyframes in a timeline a tween moves',
      (a) =>
        timeline().to(
          timeline().to(a, {
            keyframes: [
              { v: 10, ...e },
              { v: 4, ...e },
            ],
          }),
          { totalTime: 0.4, duration: 0.4, ease: 'none' }
        ),
      1300,
      [7, 0],
    ],
    [
      'a startAt in a timeline a tween moves',
      (a) =>
        timeline().to(
          timeline()
            .to(a, { v: 5, ...e })
            .to(a, { startAt: { v: 4 }, v: 10, ...e }),
          { totalTime: 0.4, duration: 0.4, ease: 'none' }
        ),
      1500,
      [10, 0],
    ],
    // Drawn 0.05 s in as it is built, and then past its first tween.
    [
      'a negative delay',
      (a) =>
        timeline({ delay: -0.05 })
          .to(a, { v: 10, ...e })
          .to(a, { v: 4, ...e }),
      1250,
      [7, 0],
    ],
    [
      'a negative delay past the first tween',
      (a) =>
        timeline({ delay: -0.25 })
          .to(a, { v: 10, ...e })
          .to(a, { startAt: { v: 2 }, v: 4, ...e }),
      1050,
      [3, 0],
    ],
    // It ends where it starts, so planning's draw of its end reaches none of
    // its tweens.
    [
      'a yoyo timeline',
      (a) =>
        timeline({ repeat: 1, yoyo: true })
          .to(a, { v: 5, ...e, duration: 0.1 })
          .to(a, { v: 9, ...e, duration: 0.1 }),
      1150,
      [7, 0],
    ],
    [
      'a yoyo timeline in another',
      (a, b) =>
        timeline()
          .add(
            gsap
              .timeline({ repeat: 1, yoyo: true })
              .to(a, { v: 5, ...e, duration: 0.1 })
              .to(a, { v: 9, ...e, duration: 0.1 })
          )
          .to(b, { v: 3, ...e }),
      1150,
      [7, 0],
    ],
    // What the graphic killed of a tween stays killed: `other` stays at 0.
    ...[undefined, yoyo].flatMap((vars): typeof shapes => {
      const name = vars ? 'a yoyo timeline' : 'a timeline';
      return [
        [
          `${name}, one of two targets killed`,
          (a, b) => {
            const made = timeline(vars)
              .to(a, { v: 5, ...tenth })
              .to([a, b], { v: 9, ...tenth });
            (made.getChildren()[1] as gsap.core.Tween).kill(b);
            return made;
          },
          1150,
          [7, 0],
        ],
        [
          `${name}, a property killed`,
          (a, b) =>
            killed(
              timeline(vars)
                .to(a, { v: 5, ...tenth })
                .to([a, b], { v: 9, w: 6, ...tenth }),
              b,
              'v'
            ),
          1150,
          [7, 0],
        ],
        [
          `${name}, a target of keyframes killed`,
          (a, b) =>
            killed(
              timeline(vars)
                .to(a, { v: 5, ...tenth })
                .to([a, b], {
                  keyframes: [
                    { v: 9, ...tenth },
                    { v: 4, ...tenth },
                  ],
                }),
              b
            ),
          1150,
          [7, 0],
        ],
        [
          `${name}, a property of a stagger killed`,
          (a, b) =>
            killed(
              timeline(vars)
                .to(a, { v: 5, ...tenth })
                .to([a, b], { v: 9, w: 6, ...tenth, stagger: 0.05 }),
              b,
              'v'
            ),
          1150,
          [7, 0],
        ],
        // GSAP recorded the start of the step as it was made.
        [
          `${name}, a step of keyframes with immediateRender`,
          (a) =>
            timeline(vars)
              .to(a, { v: 5, ...tenth })
              .to(a, {
                keyframes: [
                  { v: 9, immediateRender: true, ...tenth },
                  { v: 4, ...tenth },
                ],
              }),
          1150,
          [4.5, 0],
        ],
        [
          `${name}, a property beside such keyframes`,
          (a, b) =>
            timeline(vars)
              .to([a, b], { v: 5, ...tenth })
              .to(b, {
                v: 9,
                keyframes: [
                  { w: 9, immediateRender: true, ...tenth },
                  { w: 4, ...tenth },
                ],
              }),
          1200,
          [5, 7],
        ],
      ];
    }),
    // The data GSAP gives the tween that draws a startAt.
    [
      "a nested timeline with data: 'isStart'",
      (a) =>
        timeline().add(
          gsap
            .timeline({ data: 'isStart' })
            .to(a, { v: 4, ...e })
            .to(a, { v: 10, ...e })
        ),
      1300,
      [7, 0],
    ],
  ];

  describe.each(shapes)('%s', (_name, make, time, value) => {
    /** What a graphic draws whose timeline is made anew in each pass. */
    const right = async () => (await graphic(make, false)).drawn();

    test('drawn without a throw', async () => {
      const kept = await graphic(make);
      expect(await kept.drawnAt(time)).toEqual(value);
      expect(await kept.drawn()).toEqual(await right());
    });

    // The writes of the first seek: the rest state's, the draw's, and those
    // of the reverts after it, each of which can be the one that throws.
    test.each([
      ['one write', (n: number) => [n]],
      ['two writes in a row', (n: number) => [n, n + 1]],
    ])('%s of the first seek, whichever, threw', async (_which, at) => {
      const expected = await right();
      let n = 0;
      for (;;) {
        const kept = await graphic(make);
        kept.target.arm(...at(++n));
        const first = await kept.seek(1150);
        kept.target.arm();
        if (first!.statusCode === 200) break;
        expect(first).toEqual(failed('fuse'));
        expect([n, await kept.drawnAt(time)]).toEqual([n, value]);
        expect([n, await kept.drawn()]).toEqual([n, expected]);
      }
      expect(n).toBeGreaterThan(4);
    });

    test('a setter that stays broken over two seeks', async () => {
      const expected = await right();
      for (const n of [1, 2, 3, 4]) {
        const kept = await graphic(make);
        kept.target.breakAt(n);
        expect(await kept.seek(1150)).toEqual(failed('fuse'));
        expect(await kept.seek(1150)).toEqual(failed('fuse'));
        kept.target.arm();
        expect([n, await kept.drawn()]).toEqual([n, expected]);
      }
    });

    test('a second first draw that threw at another write', async () => {
      const expected = await right();
      for (const [first, second] of [
        [2, 3],
        [3, 2],
        [2, 2],
        [3, 3],
      ] as const) {
        const kept = await graphic(make);
        for (const n of [first, second]) {
          kept.target.arm(n);
          expect(await kept.seek(1150)).toEqual(failed('fuse'));
        }
        kept.target.arm();
        expect(await kept.drawn()).toEqual(expected);
      }
    });
  });

  // A draw at its start reaches none of its tweens. The revert draws none of
  // them either: without a rest state, a setter that threw there would leave
  // the value on the page, and later passes would start from it.
  describe('one returned reversed, which draws nothing', () => {
    const undrawn: [
      string,
      (target: Target, other: Target) => gsap.core.Timeline,
    ][] = [
      [
        'a fromTo() with immediateRender: false',
        (a) =>
          timeline().fromTo(
            a,
            { v: 2 },
            { v: 10, duration: 0.4, ease: 'none', immediateRender: false }
          ),
      ],
      [
        'keyframes',
        (a) =>
          timeline().to(a, {
            keyframes: [
              { v: 10, ...e },
              { v: 4, ...e },
            ],
          }),
      ],
      [
        'a target killed',
        (a, b) =>
          killed(
            timeline()
              .to(a, { v: 5, ...e })
              .fromTo([a, b], { v: 2 }, { v: 9, ...e, immediateRender: false }),
            b
          ),
      ],
    ];
    test.each(undrawn)('%s', async (_name, make) => {
      for (const rest of [false, true]) {
        const [target, other] = [fused(), fused()];
        let kept: gsap.core.Timeline | undefined;
        const seek = await exported({
          ...(rest && { rest: () => [[[target, other], { v: 0 }]] }),
          take: () => (kept ??= make(target, other)).reversed(true),
        });
        // Without a rest state nothing is written.
        if (!rest) for (const each of [target, other]) each.breakAt(1);
        for (const timestamp of [1150, 1000, 1150, 500, 1150]) {
          expect(await seek(timestamp)).toEqual(ok);
          expect([target.v, other.v]).toEqual([0, 0]);
        }
      }
    });
  });

  // Not right without a rest state: a revert whose setter throws too leaves
  // the value the draw got to, and nothing else puts it back.
  describe('one whose revert threw too', () => {
    /** The first seeks fail at `arm`; what the ones at `then` draw. */
    const later = async (
      make: (target: Target) => gsap.core.Timeline,
      arm: (target: ReturnType<typeof fused>) => void,
      seeks: number,
      rest: boolean,
      then = [1000, 1150, 1000, 1150]
    ) => {
      const target = fused();
      let kept: gsap.core.Timeline | undefined;
      const seek = await exported({
        ...(rest && { rest: () => [[target, { v: 0 }]] }),
        take: () => (kept ??= make(target)),
      });
      arm(target);
      for (let n = 0; n < seeks; n++) {
        expect(await seek(1150)).toEqual(failed('fuse'));
      }
      target.arm();
      const values: number[] = [];
      for (const timestamp of then) {
        expect(await seek(timestamp)).toEqual(ok);
        values.push(Number(target.v.toFixed(5)));
      }
      return values;
    };

    test('the next frame can show the value it left', async () => {
      const drawn = (first: number, rest: boolean) =>
        later(
          (a) =>
            timeline(yoyo)
              .to(a, { v: 10, ...tenth })
              .to(a, { v: 4, ...tenth }),
          (target) => target.breakAt(first),
          2,
          rest
        );
      expect(await drawn(4, false)).toEqual([10, 7, 0, 7]);
      for (const first of [1, 2, 3, 4, 5, 6]) {
        expect(await drawn(first, true)).toEqual([0, 7, 0, 7]);
      }
    });

    // Not right with a rest state either (#148): 5 for 2.5 at 1050, once.
    test('a yoyo from() with immediateRender: false can draw one wrong frame', async () => {
      const drawn = (first: number, seeks: number) =>
        later(
          (a) =>
            timeline(yoyo)
              .to(a, { v: 5, ...tenth })
              .from(a, { v: 9, immediateRender: false, ...tenth }),
          (target) => target.breakAt(first),
          seeks,
          true,
          [1000, 1050, 1150, 1050]
        );
      for (const seeks of [1, 2]) {
        expect(await drawn(11, seeks)).toEqual([0, 5, 7, 2.5]);
        for (const first of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
          expect(await drawn(first, seeks)).toEqual([0, 2.5, 7, 2.5]);
        }
      }
    });
  });

  // GSAP draws a startAt before it reads the tween's own values. A throw
  // there leaves a tween that isn't initialised, but whose startAt is on the
  // page. Without a rest state only the revert undoes it.
  test('a startAt drawn before a value that threw is undone', async () => {
    const target = fused();
    let broken = true;
    const value = () => {
      if (broken) throw new Error('fuse');
      return 10;
    };
    let kept: gsap.core.Timeline | undefined;
    const seek = await exported({
      take: () =>
        (kept ??= timeline().to(target, {
          startAt: { v: 2 },
          v: value,
          ...e,
        })),
    });
    expect(await seek(1100)).toEqual(failed('fuse'));
    broken = false;
    expect(target.v).toBe(0);
    for (const [timestamp, drawn] of [
      [500, 0],
      [1100, 6],
      [500, 0],
    ] as const) {
      expect(await seek(timestamp)).toEqual(ok);
      expect(target.v).toBeCloseTo(drawn);
    }
  });

  // invalidate() has a tween record its start anew, but leaves it at the time
  // it was drawn at. The next pass must not go on from that. No setter throws.
  describe('one a hook invalidated after it was drawn', () => {
    const drawn = async (
      make: (target: Target, other: Target) => gsap.core.Timeline,
      hooks: (kept: () => gsap.core.Timeline) => object,
      schedule: ScheduledAction[],
      seeks: number[],
      keep: boolean
    ) => {
      const [target, other] = [fused(), fused()];
      let kept: gsap.core.Timeline | undefined;
      const seek = await exported(
        {
          rest: () => [[[target, other], { v: 0 }]],
          take: () => (kept = (keep && kept) || make(target, other)),
          ...hooks(() => kept!),
        },
        schedule
      );
      const values: number[][] = [];
      for (const timestamp of seeks) {
        expect(await seek(timestamp)).toEqual(ok);
        values.push([target.v, other.v].map((v) => Number(v.toFixed(3))));
      }
      return values;
    };

    test.each([false, true])('in a takeout, kept: %s', async (keep) => {
      expect(
        await drawn(
          (a) =>
            timeline().to(a, {
              v: 5,
              duration: 0.2,
              ease: 'power2.in',
              easeReverse: 'power4.out',
            }),
          (kept) => ({
            takeout: () => (kept().invalidate(), gsap.timeline()),
          }),
          [play, at(1500, 'stopAction')],
          [1050, 1150, 1500, 1050, 1150, 1050],
          keep
        )
      ).toEqual([
        [0.078, 0],
        [2.109, 0],
        [0, 0],
        [0.078, 0],
        [2.109, 0],
        [0.078, 0],
      ]);
    });

    test.each([false, true])('in an update, kept: %s', async (keep) => {
      const values = await drawn(
        (a, b) =>
          timeline()
            .to(a, { v: 5, ...tenth })
            .to([a, b], { v: 9, stagger: 0.05, ...tenth }),
        (kept) => ({
          update: () => ({ in: () => kept().invalidate().play() }),
        }),
        [play, at(1150, 'updateAction', { data: { text: 'B' } })],
        [1250, 1050, 1250],
        keep
      );
      expect(values).toEqual([
        [9, 9],
        [2.5, 0],
        [9, 9],
      ]);
    });
  });

  // The rest state the first draw started from is another one later: a kept
  // timeline goes on from what it recorded, also after a throw.
  test('one drawn before the throw keeps its start values', async () => {
    const target = fused();
    let from = 0;
    let kept: gsap.core.Timeline | undefined;
    const seek = await exported({
      rest: () => [[target, { v: from }]],
      take: () =>
        (kept ??= timeline()
          .to(target, { v: 10, ...e })
          .to(target, {
            v: 4,
            ...e,
          })),
    });
    const drawnAt = async (timestamp: number) => {
      expect(await seek(timestamp)).toEqual(ok);
      return Number(target.v.toFixed(5));
    };
    expect(await drawnAt(1100)).toBe(5);
    from = 6;
    expect(await drawnAt(500)).toBe(6);
    expect(await drawnAt(1100)).toBe(5);
    expect(await drawnAt(500)).toBe(6);
    target.arm(1);
    expect(await seek(1100)).toEqual(failed('fuse'));
    target.arm();
    expect(await drawnAt(1100)).toBe(5);
    expect(await drawnAt(1300)).toBe(7);
  });

  // Not in the shapes: GSAP draws a tween with this data its own way, also
  // without a throw.
  test("a tween of the graphic's with data: 'isStart' stays", async () => {
    let n = 0;
    for (;;) {
      let kept!: gsap.core.Timeline;
      const { target, seek, drawnAt } = await graphic(
        (a) =>
          (kept = timeline()
            .to(a, { v: 4, ...e })
            .to(a, { v: 10, ...e, data: 'isStart' }))
      );
      target.arm(++n);
      const first = await seek(1450);
      target.arm();
      if (first!.statusCode === 200) break;
      expect(first).toEqual(failed('fuse'));
      expect([n, await drawnAt(1450)]).toEqual([n, [10, 0]]);
      expect([n, kept.getChildren().length]).toEqual([n, 2]);
    }
    expect(n).toBeGreaterThan(4);
  });

  // The first schedule only draws it at its start, which reaches none of its
  // tweens; nothing throws.
  test('one returned reversed, played forwards in a later schedule', async () => {
    const target = { v: 0 };
    let kept: gsap.core.Timeline | undefined;
    const { element } = await loaded({
      rest: () => [[target, { v: 0 }]],
      take: () =>
        (kept ??= timeline()
          .to(target, { v: 5, ...e, duration: 0.1 })
          .to(target, { v: 6, ...e, duration: 0.1 })
          .reversed(true)),
      update: () => ({ in: () => kept!.play() }),
    });
    const drawnAt = async (timestamp: number) => {
      expect(await element.goToTime!({ timestamp })).toEqual(ok);
      return Number(target.v.toFixed(5));
    };
    await element.setActionsSchedule!({ schedule: [play] });
    expect(await drawnAt(1050)).toBe(0);
    const update = at(1100, 'updateAction', { data: { text: 'B' } });
    await element.setActionsSchedule!({ schedule: [play, update] });
    expect(await drawnAt(1050)).toBe(0);
    expect(await drawnAt(1150)).toBe(2.5);
    expect(await drawnAt(1250)).toBe(5.5);
  });

  test('one returned reversed, with a target killed, played forwards', async () => {
    const [target, other] = [
      { v: 0, w: 0 },
      { v: 0, w: 0 },
    ];
    let kept: gsap.core.Timeline | undefined;
    const { element } = await loaded({
      rest: () => [[[target, other], { v: 0 }]],
      take: () =>
        (kept ??= killed(
          timeline()
            .to(target, { v: 5, ...tenth })
            .to([target, other], { v: 6, ...tenth }),
          other
        ).reversed(true)),
      update: () => ({ in: () => kept!.play() }),
    });
    const drawnAt = async (timestamp: number) => {
      expect(await element.goToTime!({ timestamp })).toEqual(ok);
      return [target.v, other.v].map((v) => Number(v.toFixed(5)));
    };
    await element.setActionsSchedule!({ schedule: [play] });
    expect(await drawnAt(1050)).toEqual([0, 0]);
    const update = at(1100, 'updateAction', { data: { text: 'B' } });
    await element.setActionsSchedule!({ schedule: [play, update] });
    expect(await drawnAt(1250)).toEqual([5.5, 0]);
    expect(await drawnAt(1350)).toEqual([6, 0]);
  });

  // Made before any hook runs, as in setup(): in a hook of an export the
  // adapter turns overwriting off.
  test('one whose last tween overwrote a target of the one before', async () => {
    const [target, other] = [
      { v: 0, w: 0 },
      { v: 0, w: 0 },
    ];
    const kept = timeline(yoyo)
      .to(target, { v: 5, ...tenth })
      .to([target, other], { v: 9, ...tenth })
      .to(other, { v: 2, overwrite: true, ...tenth });
    const seek = await exported({
      rest: () => [[[target, other], { v: 0 }]],
      take: () => kept,
    });
    const drawnAt = async (timestamp: number) => {
      expect(await seek(timestamp)).toEqual(ok);
      return [target.v, other.v].map((v) => Number(v.toFixed(5)));
    };
    expect(await drawnAt(1150)).toEqual([7, 0]);
    expect(await drawnAt(1250)).toEqual([9, 1]);
    expect(await drawnAt(1150)).toEqual([7, 0]);
  });

  // The hook's own draw throws, before the timeline is a part.
  describe('one the hook draws', () => {
    const draws: [string, (kept: gsap.core.Timeline) => gsap.core.Timeline][] =
      [
        ['with progress()', (kept) => kept.progress(0.75)],
        [
          'with restart() and a negative delay',
          (kept) => kept.delay(-0.25).restart(true),
        ],
        [
          'with restart() and a shorter negative delay',
          (kept) => kept.delay(-0.05).restart(true),
        ],
      ];
    const starts: [string, (target: Target) => gsap.core.Timeline][] = [
      [
        'startAt, made with a delay',
        (target) =>
          timeline({ delay: -0.25 })
            .to(target, { v: 5, ...e })
            .to(target, { startAt: { v: 2 }, v: 10, ...e }),
      ],
      [
        'startAt',
        (target) =>
          timeline()
            .to(target, { v: 5, ...e })
            .to(target, { startAt: { v: 2 }, v: 10, ...e }),
      ],
      [
        'a fromTo() with immediateRender: false',
        (target) =>
          timeline()
            .to(target, { v: 5, ...e })
            .fromTo(target, { v: 2 }, { v: 10, ...e, immediateRender: false }),
      ],
    ];
    describe.each(draws)('%s', (_how, draw) => {
      test.each(starts)('%s', async (_name, make) => {
        const graphicOf = async () => {
          const target = fused();
          let kept: gsap.core.Timeline | undefined;
          let out: gsap.core.Timeline | undefined;
          const seek = await exported({
            rest: () => [[target, { v: 0 }]],
            take: () => draw((kept ??= make(target))),
            // Starts from what planning has drawn of the one before.
            takeout: () => (out ??= timeline().to(target, { v: 0, ...e })),
          });
          const drawn = async () => {
            const values: number[] = [];
            for (const timestamp of [1050, 1150, 1300, 1900, 2100, 1050]) {
              expect(await seek(timestamp)).toEqual(ok);
              values.push(Number(target.v.toFixed(5)));
            }
            return values;
          };
          return { target, seek, drawn };
        };
        const right = await (await graphicOf()).drawn();
        expect(right.slice(3, 5)).toEqual([10, 5]);
        let n = 0;
        for (;;) {
          const { target, seek, drawn } = await graphicOf();
          target.arm(++n);
          const first = await seek(1150);
          target.arm();
          if (first!.statusCode === 200) break;
          expect(first).toEqual(failed('fuse'));
          expect([n, await drawn()]).toEqual([n, right]);
        }
        expect(n).toBeGreaterThan(4);
      });
    });
  });

  // Planning draws a part to its end before a frame places it, unless a hook
  // returns another timeline to the frame than to the plan.
  test('one first drawn part way', () => {
    const target = fused();
    const kept = timeline()
      .to(target, { v: 10, ...e })
      .to(target, {
        v: 4,
        ...e,
      });
    target.arm(1);
    const part = timelineParts.build(kept);
    expect(() => timelineParts.place(part, 100)).toThrow('fuse');
    target.arm();
    timelineParts.revert(part);
    expect(target.v).toBe(0);
    timelineParts.place(timelineParts.build(kept), 300);
    expect(target.v).toBeCloseTo(7);
    timelineParts.revert(part);
  });

  // Of GSAP's own, which the revert goes by.
  describe('what GSAP leaves of a draw that threw', () => {
    const made = (animation: gsap.core.Animation) =>
      !!(animation as unknown as { _initted: unknown })._initted;

    test('_initted: whether a tween has recorded its start', () => {
      const target = fused();
      const drawn = timeline()
        .to(target, { v: 10, ...e })
        .to(target, {
          v: 4,
          ...e,
        });
      const tweens = drawn.getChildren();
      expect(tweens.map(made)).toEqual([false, false]);
      expect(tweens.every((tween) => '_initted' in tween)).toBe(true);
      target.arm(1);
      expect(() => drawn.totalTime(0.4, true)).toThrow('fuse');
      target.arm();
      expect(tweens.map(made)).toEqual([true, false]);
      drawn.totalTime(0.3, true);
      expect(tweens.map(made)).toEqual([true, true]);
      tweens[1]!.invalidate();
      expect(tweens.map(made)).toEqual([true, false]);
      drawn.kill();
    });

    test('_op: what a kill took out of a tween not drawn yet', () => {
      type State = { _op?: unknown };
      const [target, other] = [
        { v: 0, w: 0 },
        { v: 0, w: 0 },
      ];
      const tween = gsap.to([target, other], {
        v: 10,
        w: 5,
        ...e,
        paused: true,
      });
      const state = tween as unknown as State;
      expect('_op' in tween).toBe(true);
      expect(state._op).toBeFalsy();
      tween.kill(other, 'v');
      const { _op } = state;
      expect(_op).toBeTruthy();
      tween.invalidate();
      expect(state._op).toBeFalsy();
      state._op = _op;
      tween.totalTime(0.1, true);
      expect([target.v, target.w, other.v, other.w]).toEqual([5, 2.5, 0, 2.5]);
      tween.kill();
    });

    test('the tween that draws a startAt, in the timeline, by its data and startAt', () => {
      const target = fused();
      const drawn = timeline()
        .to(target, { startAt: { v: 2 }, v: 10, ...e })
        .to(target, { v: 4, ...e, data: 'isStart' });
      target.arm(1);
      expect(() => drawn.totalTime(0.1, true)).toThrow('fuse');
      expect(
        drawn.getChildren().map(({ data, vars }) => [data, vars.startAt])
      ).toEqual([
        [undefined, { v: 2 }],
        ['isStart', undefined],
        ['isStart', null],
      ]);
      drawn.kill();
    });
  });
});

describe('the steps of a revert after one that throws', () => {
  test('a kept timeline a hook played again does not run between seeks', async () => {
    const target = scored();
    const model = { v: 0 };
    let kept: gsap.core.Timeline | undefined;
    const root = onRoot();
    const seek = await exported({
      take: () =>
        (kept = gsap
          .timeline()
          .to(target, { score: 10, duration: 0.1 })
          .to(model, { v: 1, duration: 0.1 }, 0)),
      takeout() {
        // Not returned: on the clock, until the revert takes it back.
        kept!.restart();
        target.broken = broken('revert');
        return gsap.timeline();
      },
    });
    expect(await seek(2500)).toEqual(failed('revert'));
    target.writes.length = 0;
    const { v } = model;
    expect(frames()).toEqual([]);
    expect(target.writes).toEqual([]);
    expect(model.v).toBe(v);
    expect(onRoot()).toBe(root);
  });

  /** A part drawn to its end, as the replay does. */
  const built = (timeline: gsap.core.Timeline) => {
    const part = timelineParts.build(timeline);
    timelineParts.toEnd(part);
    return part;
  };
  const thrownBy = (run: () => void) => {
    const thrown: unknown[] = [];
    try {
      run();
    } catch (error) {
      thrown.push(error);
    }
    return thrown;
  };

  test.each([new Error('first'), undefined, 0, null, 'text'])(
    'the first error is the one thrown, as it is: %s',
    (error) => {
      // GSAP undoes the last tween first, so the outer one's error is the
      // first; the timeline the part moves, reverted after it, throws too.
      const [outer, inner] = [scored(), scored()];
      const ramp = gsap.timeline().to(inner, { score: 10, duration: 0.1 });
      const part = built(
        gsap
          .timeline()
          .to(ramp, { totalTime: 0.1, duration: 0.1 })
          .to(outer, { score: 10, duration: 0.1 }, 0)
      );
      outer.broken = { error };
      inner.broken = broken('later');
      inner.writes.length = 0;
      const thrown = thrownBy(() => timelineParts.revert(part));
      expect(inner.writes).toContain(1);
      expect(thrown).toHaveLength(1);
      expect(thrown[0]).toBe(error);
      expect(reverting()).toBe(false);
      expect(frames()).toEqual([]);
    }
  );

  test("a timeline the part's tweens move is reverted too", () => {
    const [outer, inner] = [scored(), scored()];
    const ramp = gsap.timeline().to(inner, { score: 10, duration: 0.1 });
    const part = built(
      gsap
        .timeline()
        .to(outer, { score: 10, duration: 0.1 })
        .to(ramp, { totalTime: 0.1, duration: 0.1 }, 0)
    );
    expect([outer.score, inner.score]).toEqual([10, 10]);
    outer.broken = broken('outer');
    const thrown = thrownBy(() => timelineParts.revert(part));
    expect(thrown).toEqual([new Error('outer')]);
    expect(inner.score).toBe(1);
    expect(ramp.parent).toBeNull();
    inner.writes.length = 0;
    expect(frames()).toEqual([]);
    expect(inner.writes).toEqual([]);
  });

  test('a paused timeline in it stays where it is, as in a revert that does not throw', () => {
    const [target, model] = [scored(), { v: 0 }];
    const inner = gsap
      .timeline({ paused: true })
      .to(model, { v: 1, duration: 1, ease: 'none' });
    inner.totalTime(0.5, true);
    const part = built(
      gsap.timeline().add(inner).to(target, { score: 10, duration: 0.1 }, 0)
    );
    for (const thrown of [[], [new Error('revert')]]) {
      target.broken = thrown[0] && { error: thrown[0] };
      expect(thrownBy(() => timelineParts.revert(part))).toEqual(thrown);
      expect([inner.totalTime(), model.v]).toEqual([0.5, 0.5]);
      target.broken = undefined;
      timelineParts.build(part);
      timelineParts.toEnd(part);
    }
    timelineParts.revert(part);
  });

  test('a kept timeline is left the way it first came', () => {
    const target = scored();
    const timeline = gsap
      .timeline({ delay: 0.2 })
      .to(target, { score: 10, duration: 0.1 });
    const part = built(timeline);
    // A takeout runs it back, faster.
    timeline.timeScale(2).delay(0).reversed(true);
    target.broken = broken('revert');
    expect(thrownBy(() => timelineParts.revert(part))).toEqual([
      new Error('revert'),
    ]);
    expect(timeline.timeScale()).toBe(1);
    expect(timeline.delay()).toBe(0.2);
    expect(timeline.reversed()).toBe(false);
    // Mended, the next pass draws it from its start.
    target.broken = undefined;
    timelineParts.build(timeline);
    expect(timelineParts.length(part)).toBeCloseTo(300);
    timelineParts.place(part, 250);
    expect(target.score).toBeGreaterThan(1);
    expect(target.score).toBeLessThan(10);
    timelineParts.revert(part);
    expect(target.score).toBe(1);
  });

  // The tween is put back first, which renders it: before GSAP's revert.
  test('a killed tween that throws as it is put back does not stop the revert', () => {
    let failing = false;
    let score = 1;
    const target = {
      get score() {
        return score;
      },
      set score(value: number) {
        if (failing) throw new Error('put back');
        score = value;
      },
    };
    const model = { v: 0 };
    const timeline = gsap
      .timeline()
      .to(model, { v: 1, duration: 0.1 })
      .set(target, { score: 10 }, 0);
    const set = timeline
      .getChildren(false, true, false)
      .find((tween) => (tween as gsap.core.Tween).targets()[0] === target)!;
    const part = built(timeline);
    timelineParts.around!(() => {
      set.kill();
      timeline.restart();
    });
    failing = true;
    expect(thrownBy(() => timelineParts.revert(part))).toEqual([
      new Error('put back'),
    ]);
    expect(model.v).toBe(0);
    expect(part.paused()).toBe(true);
    expect(part.parent).toBeNull();
    expect(frames()).toEqual([]);
    expect(model.v).toBe(0);
  });

  // Put back, a from() tween is drawn past its start, and GSAP reverts its
  // start there.
  test.each([
    ['revert()', (part: gsap.core.Timeline) => timelineParts.revert(part)],
    ['revertUnbuilt()', () => timelineParts.revertUnbuilt!()],
  ])(
    'the flag is clear after a killed from() throws as %s puts it back',
    (_name, revert) => {
      const target = scored();
      const timeline = gsap
        .timeline()
        .to({ v: 0 }, { v: 1, duration: 0.1 })
        .from(target, { score: 10, duration: 0.1 }, 0);
      const part = timelineParts.build(timeline);
      // Before it was drawn past its start, and the part drawn on.
      timelineParts.around!(() => gsap.killTweensOf(target));
      timelineParts.toEnd(part);
      expect(target.score).toBe(10);
      target.broken = broken('put back');
      expect(thrownBy(() => revert(part))).toEqual([new Error('put back')]);
      expect(reverting()).toBe(false);
      target.broken = undefined;
      timeline.kill();
      expect(frames()).toEqual([]);
    }
  );

  test('the flag is as the revert found it, inside another revert', () => {
    const target = scored();
    const part = built(
      gsap.timeline().to(target, { score: 10, duration: 0.1 })
    );
    target.broken = broken('inner');
    const flag = () =>
      (gsap.core as unknown as { reverting(): unknown }).reverting();
    const config = { suppressEvents: true };
    const seen: unknown[] = [];
    const model = {
      get v() {
        return 0;
      },
      set v(_value: number) {
        if (!reverting() || seen.length > 0) return;
        seen.push(...thrownBy(() => timelineParts.revert(part)), flag());
      },
    };
    const other = gsap
      .timeline({ paused: true })
      .to(model, { v: 1, duration: 0.1 });
    other.totalTime(0.1, true);
    // With a config of its own: the flag is the config, and the part's
    // revert has GSAP's default.
    other.revert(config);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toEqual(new Error('inner'));
    expect(seen[1]).toBe(config);
    expect(reverting()).toBe(false);
  });
});

/**
 * GSAP renders with state of the whole page's, and puts it back after with
 * no `finally`. See guarded(), which keeps each of these from outliving a
 * throw; the reverting flag has its own tests above and below.
 */
describe('what else a throw could leave in GSAP', () => {
  const animator = (rest: () => GsapRestState) =>
    gsapAnimator({
      renderType: 'non-realtime',
      hooks: { rest },
    } as unknown as Parameters<typeof gsapAnimator>[0]);
  /** `run` first in GSAP's next frame, before its own render. */
  const firstInFrame = (run: () => void) => {
    gsap.ticker.add(run, true, true);
    expect(frames(1)).toEqual([]);
  };
  const thrownBy = (run: () => void) => {
    try {
      run();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  // A tween before the one that throws, whose first draw GSAP puts off until
  // the seek ends, in a frame it hasn't rendered yet.
  const siblings: [string, string, (target: object) => gsap.core.Timeline][] = [
    [
      'a tween',
      'first',
      (target) =>
        gsap
          .timeline({ paused: true })
          .to(target, { score: 10, duration: 0.2, ease: 'none' }),
    ],
    [
      'one that moves a timeline whose setter throws too',
      // Drawn as it is sought, before the other.
      'second',
      (target) =>
        gsap
          .timeline({ paused: true })
          .to(
            gsap
              .timeline({ paused: true })
              .from(target, { score: 10, duration: 0.2, lazy: false }),
            { progress: 1, duration: 0.2, ease: 'none' }
          ),
    ],
  ];
  const failing = (sibling: (target: object) => gsap.core.Timeline) => {
    const [first, second] = [scored(), scored()];
    const timeline = sibling(second).from(
      first,
      { score: 10, duration: 0.2, lazy: false },
      0
    );
    first.broken = broken('first');
    second.broken = broken('second');
    const still = () => {
      for (const target of [first, second]) target.writes.length = 0;
      expect(frames()).toEqual([]);
      expect([first.writes, second.writes]).toEqual([[], []]);
      expect(reverting()).toBe(false);
    };
    return { first, second, timeline, still };
  };

  describe.each(siblings)(
    'a first draw put off: %s',
    (_name, message, sibling) => {
      test('a rest state that fails before GSAP renders the frame', async () => {
        const work = await others();
        const { timeline, first, second, still } = failing(sibling);
        const { reset } = animator(() => [
          [timeline, { progress: 0.5, paused: true }],
        ]);
        let thrown: unknown;
        firstInFrame(() => {
          thrown = thrownBy(reset!);
          for (const target of [first, second]) target.writes.length = 0;
        });
        expect(thrown).toEqual(new Error(message));
        // In GSAP's own render of the same frame.
        expect([first.writes, second.writes]).toEqual([[], []]);
        still();
        await work();
        timeline.kill();
      });

      // GSAP renders no frame then, so every first draw is put off.
      test("a rest state that fails while the host has GSAP's root paused", async () => {
        const work = await others();
        const { timeline, first, second, still } = failing(sibling);
        const root = gsap.globalTimeline;
        root.pause();
        try {
          expect(frames(1)).toEqual([]);
          const time = root.time();
          const { reset } = animator(() => [
            [timeline, { progress: 0.5, paused: true }],
          ]);
          expect(thrownBy(reset!)).toEqual(new Error(message));
          expect([root.paused(), root.time()]).toEqual([true, time]);
          expect((root as unknown as { _ts: number })._ts).toBe(0);
          for (const target of [first, second]) target.writes.length = 0;
        } finally {
          root.resume();
        }
        // In resume(), which renders the root.
        expect([first.writes, second.writes]).toEqual([[], []]);
        still();
        await work();
        timeline.kill();
      });
    }
  );

  test("the host's own first draws stay put off, and its animations where they are", () => {
    const [waiting, moving, target] = [{ v: 0 }, { v: 0 }, { v: 5 }];
    const root = gsap.globalTimeline;
    const tween = gsap.to(moving, { v: 1, duration: 10, ease: 'none' });
    frames(2);
    const { reset } = animator(() => [[target, { v: 1 }]]);
    const seen: unknown[] = [];
    firstInFrame(() => {
      gsap.from(waiting, { v: 5, duration: 0.1 });
      const before = [waiting.v, moving.v];
      reset!();
      expect([waiting.v, moving.v]).toEqual(before);
      seen.push(target.v, waiting.v);
    });
    expect(seen).toEqual([1, 0]);
    expect(waiting.v).toBeGreaterThan(0);
    expect(Object.hasOwn(root, 'render')).toBe(false);
    expect(root.paused()).toBe(false);
    tween.kill();
    frames();
  });

  describe('the current context', () => {
    /** What a context left current would do to the host. */
    const separate = (context: gsap.Context) => {
      expect(gsap.context()).toBeFalsy();
      const host = { v: 0 };
      const tween = gsap.to(host, { v: 1, duration: 0.05 });
      frames();
      context.revert();
      expect(host.v).toBe(1);
      tween.kill();
    };

    test('a callback that throws as the rest state is written, at load', async () => {
      const work = await others();
      let armed = true;
      let timeline: gsap.core.Timeline;
      const context = gsap.context(() => {
        timeline = gsap
          .timeline({
            paused: true,
            onUpdate() {
              if (armed) throw new Error('callback');
            },
          })
          .to({ v: 0 }, { v: 1, duration: 0.2 });
      });
      const { answer } = await loaded({
        rest: () => [[timeline!, { progress: 0.5 }]],
      });
      expect(answer).toEqual(failed('callback'));
      armed = false;
      separate(context);
      await work();
    });

    test.each([true, false])(
      'a hook whose context throws, caught by the hook: %s',
      async (caught) => {
        const work = await others();
        const context = gsap.context(() => {});
        const seek = await exported({
          take: () => {
            const thrown = thrownBy(() =>
              context.add(() => {
                throw new Error('in it');
              })
            );
            if (!caught) throw thrown;
            return gsap.timeline();
          },
        });
        expect((await seek(1500))?.statusCode).toBe(caught ? 200 : 500);
        separate(context);
        await work();
      }
    );

    test('the one that was current is current again, as it was, inside another call', () => {
      const inner = gsap.context(() => {});
      const outer = gsap.context(() => {});
      const { data } = inner as unknown as { data: unknown[] };
      const throwIn = () =>
        thrownBy(() =>
          timelineParts.around!(() =>
            inner.add(() => {
              throw new Error('in it');
            })
          )
        );
      timelineParts.around!(() => {
        outer.add(() => {
          const { last } = outer as unknown as { last: unknown };
          expect(throwIn()).toEqual(new Error('in it'));
          expect(gsap.context()).toBe(outer);
          expect((outer as unknown as { last: unknown }).last).toBe(last);
          expect(data).toEqual([]);
          // And none, when none was.
          outer.ignore(() => {
            throwIn();
            expect(gsap.context()).toBeFalsy();
          });
        });
      });
      expect(gsap.context()).toBeFalsy();
    });

    // The replay starts in a job of its own: what is set then, an error left.
    test('one that an error left is gone before the call, and after it', () => {
      const left = gsap.context(() => {});
      thrownBy(() =>
        left.add(() => {
          throw new Error('left');
        })
      );
      expect(gsap.context()).toBe(left);
      timelineParts.around!(() => expect(gsap.context()).toBeFalsy());
      expect(gsap.context()).toBeFalsy();
      separate(left);
    });
  });
});

// In real time the hook's kill takes the kept tween, and it is undone with
// the pass here.
test("a tween that an onInterrupt kills as a timeline's handover fails is back for the next seek", async () => {
  let v = 1;
  let armed = false;
  const target = {
    get v() {
      return v;
    },
    set v(value: number) {
      if (armed && value > 1) throw new Error('handover');
      v = value;
    },
  };
  const model = { v: 0 };
  const kept = gsap
    .timeline({ paused: true })
    .to(model, { v: 10, duration: 0.4, ease: 'none' });
  const seek = await exported(
    {
      rest: () => [
        [model, { v: 0 }],
        [target, { v: 1 }],
      ],
      take: () => kept,
      update: () => ({
        in: () =>
          gsap
            .timeline({
              paused: true,
              delay: -0.05,
              onInterrupt() {
                if (armed) kept.getChildren()[0]?.kill();
              },
            })
            .to(target, { v: 10, duration: 0.4 }),
      }),
    },
    [
      play,
      at(1500, 'updateAction', { data: { text: 'B' } }),
      at(3000, 'stopAction'),
    ]
  );
  const drawn = async () => {
    const values: number[] = [];
    for (const timestamp of [500, 1200, 1700, 500]) {
      expect(await seek(timestamp)).toEqual(ok);
      values.push(model.v, v);
    }
    return values;
  };
  const before = await drawn();
  armed = true;
  expect(await seek(1700)).toEqual(failed('handover'));
  armed = false;
  expect(kept.getChildren()).toHaveLength(1);
  expect(await drawn()).toEqual(before);
});

// What guarded() is there for, and what it uses. If the first test
// fails after a GSAP upgrade, look at which half: when a failed revert()
// leaves the flag clear, guarded() can go; when the second call leaves
// it set, guarded() needs another way.
describe('GSAP, without the repair of revert()', () => {
  const failing = () => {
    const target = scored();
    const timeline = gsap
      .timeline({ paused: true })
      .to(target, { score: 10, duration: 0.1 });
    timeline.totalTime(0.1, true);
    target.broken = broken('revert');
    return timeline;
  };

  test('a revert() that throws leaves the flag set; one on an object that throws when read puts it to its config', () => {
    const timeline = failing();
    const { revert } = gsap.core.Animation.prototype;
    const unreadable = {
      get _initted() {
        throw new Error('unreadable');
      },
    } as unknown as gsap.core.Animation;
    expect(() => timeline.revert()).toThrow('revert');
    const left = reverting();
    expect(() => revert.call(unreadable, 0 as unknown as object)).toThrow(
      'unreadable'
    );
    expect(left).toBe(true);
    expect(reverting()).toBe(false);
    timeline.kill();
  });

  test('a GSAP that puts the flag back itself is left alone', () => {
    const { prototype } = gsap.core.Animation;
    const { revert } = prototype;
    const clear = () => {
      const unreadable = {
        get _initted() {
          throw new Error('unreadable');
        },
      } as unknown as gsap.core.Animation;
      try {
        revert.call(unreadable, 0 as unknown as object);
      } catch {}
    };
    const target = scored();
    const part = timelineParts.build(
      gsap.timeline().to(target, { score: 10, duration: 0.1 })
    );
    timelineParts.toEnd(part);
    target.broken = broken('revert');
    // The flag as this GSAP's own `finally` has it.
    clear();
    const reverted: unknown[] = [];
    prototype.revert = function (this: gsap.core.Animation, config?: object) {
      reverted.push(this);
      try {
        return revert.call(this, config);
      } catch (error) {
        clear();
        throw error;
      }
    } as typeof revert;
    try {
      expect(() => timelineParts.revert(part)).toThrow('revert');
    } finally {
      prototype.revert = revert;
    }
    // Only animations: no object that throws when read.
    expect(reverted[0]).toBe(part);
    for (const each of reverted) {
      expect(each).toBeInstanceOf(gsap.core.Animation);
    }
    expect(reverting()).toBe(false);
  });

  // If one of the next two fails after a GSAP upgrade: when the state is as
  // before after the throw, that part of guarded() can go; otherwise it needs
  // another way.
  test("a first draw waits in GSAP's queue in a frame it has not rendered; updateRoot() in a revert, with a root that draws nothing, ends that and draws nothing", () => {
    const root = gsap.globalTimeline as unknown as { render?: () => unknown };
    const make = () => {
      const target = scored();
      const { writes } = target;
      return { writes, tween: gsap.from(target, { score: 10, duration: 1 }) };
    };
    let seen: unknown[] = [];
    const listener = () => {
      const waiting = make();
      const before = [...waiting.writes];
      root.render = () => root;
      const nothing = {
        data: 'nested',
        get _initted() {
          gsap.updateRoot(gsap.ticker.time);
          return false;
        },
      } as unknown as gsap.core.Animation;
      try {
        gsap.core.Animation.prototype.revert.call(nothing, {});
      } finally {
        delete root.render;
      }
      const left = reverting();
      const next = make();
      seen = [before, [...waiting.writes], left, [...next.writes]];
      waiting.tween.kill();
      next.tween.kill();
    };
    gsap.ticker.add(listener, true, true);
    expect(frames(1)).toEqual([]);
    expect(seen).toEqual([[], [], false, [10]]);
  });

  test('a throw in a context leaves it current; one in ignore() leaves none', () => {
    const stop = () => {
      throw new Error('stop');
    };
    const context = gsap.context(() => {});
    expect(gsap.context()).toBeFalsy();
    expect(() => context.add(stop)).toThrow('stop');
    const left = gsap.context();
    expect(() => context.ignore(stop)).toThrow('stop');
    expect(left).toBe(context);
    expect(gsap.context()).toBeFalsy();
  });
});
