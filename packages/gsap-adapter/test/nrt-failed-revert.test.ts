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
  type GsapHooks,
  type GsapRestState,
} from '../src/gsap.ts';

/**
 * What export leaves on GSAP when a setter of the graphic's throws: nothing
 * it made renders between seeks.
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
const onRoot = () => gsap.globalTimeline.getChildren(false).length;

let errors: MockInstance;
beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errors.mockRestore();
  document.body.replaceChildren();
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
/** A graphic in export; `seek` answers what goToTime() answers. */
async function exported(hooks: Hooks, schedule = [play, stop]) {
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
  await element.load({
    renderType: 'non-realtime',
    renderCharacteristics: {},
  });
  await element.setActionsSchedule!({ schedule });
  return (timestamp: number) => element.goToTime!({ timestamp });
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
  test.each(keyframes)('keyframes are left out: %s', (_name, vars) => {
    const [without, beside] = [scored(), scored()];
    const root = onRoot();
    const { reset } = gsapAnimator({
      renderType: 'non-realtime',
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
  });

  test('in real time, a delay does', () => {
    expect(written('realtime', { delay: 0.1 })).toEqual({
      now: [10, 10, 10],
      left: 1,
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
