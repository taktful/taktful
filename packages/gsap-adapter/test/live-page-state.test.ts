import { gsap } from 'gsap';
import { GraphicController, type OgrafGraphic } from '@taktful/core';
import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { gsapAnimator, timelineParts, type GsapHooks } from '../src/gsap.ts';
import { element, failing, loadExport, scored } from './failed-load.ts';

/**
 * When a setter throws in GSAP (item 381): the reverting flag, which GSAP
 * keeps for the whole page, is put back as revert() throws, so the other
 * graphics on the page, and the host, go on drawing. In real time a current
 * gsap.context() that an error left stays (item 387): see "what stays". The
 * nrt-* files have export's guards, tested without the repair of revert().
 */

/** GSAP's clock, moved on by hand: its own frames never come. */
const { tick } = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  const tick = () => {
    now += 20;
    gsap.ticker.tick();
  };
  return { tick };
});
const { ticker } = gsap;
const flag = () =>
  (gsap.core as unknown as { reverting(): unknown }).reverting();
const listeners = () =>
  (ticker as unknown as { _listeners: unknown[] })._listeners.length;
/** What of GSAP's page state is set: `R`everting, a `C`ontext. */
const state = () => `${flag() ? 'R' : '-'}${gsap.context() ? 'C' : '-'}`;
const clear = () => timelineParts.around!(() => {});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  ticker.wake();
  tick();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  gsap.globalTimeline.clear().resume();
  clear();
});

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
/** `count` frames of GSAP's, and what they threw. */
const frames = async (count: number) => {
  const thrown: string[] = [];
  for (let i = 0; i < count; i++) {
    try {
      tick();
    } catch (error) {
      thrown.push((error as Error).message);
    }
    await settle();
  }
  return thrown;
};
/** What `call` answers after `count` frames: `pending` when it hasn't. */
const answer = async (call: Promise<unknown>, count = 0) => {
  let answered: unknown = 'pending';
  void call.then((got) => {
    const { statusCode = 200, statusMessage } = (got ?? {}) as {
      statusCode?: number;
      statusMessage?: string;
    };
    answered = statusCode === 200 ? 200 : `${statusCode} ${statusMessage}`;
  });
  await settle();
  await frames(count);
  return answered;
};
const live = (graphic: OgrafGraphic<any>) =>
  graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
const still = () => gsap.timeline();
const hooks = (some: GsapHooks<any, any> = {}): GsapHooks<any, any> => ({
  render() {},
  takeout: still,
  ...some,
});
const caught = (run: () => unknown) => {
  try {
    run();
  } catch {
    return;
  }
  throw new Error('nothing was thrown');
};
const thrower = () => {
  throw new Error('callback');
};
/** A setter that throws out of a from() tween's draw, at every call. */
const setter = () => {
  gsap
    .timeline({ paused: true })
    .from(scored('setter'), { score: 10, duration: 0.2, lazy: false })
    .progress(0.5);
};

const makeBox = (name: string) => {
  const box = document.body.appendChild(document.createElement('div'));
  box.className = name;
  box.style.opacity = '0.5';
  box.setAttribute('width', '4');
  return box;
};
const shown = (box: HTMLElement) => [
  Number(box.style.opacity),
  Number(box.getAttribute('width')),
];
/**
 * A graphic without a fault, by selector: sets, `attr` tweens and callbacks,
 * which a left flag stops (a to() of a style isn't).
 */
const graphicOf = (name: string) => {
  const box = makeBox(name);
  const called = vi.fn();
  const to = (opacity: number, width: number) =>
    gsap
      .timeline()
      .to(`.${name}`, { attr: { width }, duration: 0.05 })
      .set(`.${name}`, { opacity })
      .call(called);
  const graphic = element(() =>
    hooks({
      rest: () => [[`.${name}`, { opacity: 0.2, attr: { width: 2 } }]],
      take: () => to(0.7, 7),
      update: () => ({ in: () => to(0.9, 9) }),
    })
  );
  return {
    graphic,
    called,
    shown: () => [...shown(box), called.mock.calls.length],
  };
};
/** Loads a new graphic and plays it: right in every value. */
const loadsAndPlays = async (name: string) => {
  const made = graphicOf(name);
  expect(await answer(live(made.graphic))).toBe(200);
  expect(made.shown()).toEqual([0.2, 2, 0]);
  expect(await answer(made.graphic.playAction({}), 8)).toBe(200);
  expect(made.shown()).toEqual([0.7, 7, 1]);
  return made;
};
/** The host's own GSAP. */
const hostDraws = () => {
  const box = makeBox('host');
  const called = vi.fn();
  gsap.set('.host', {
    opacity: 0.3,
    attr: { width: 3 },
    onComplete: called,
  });
  box.remove();
  return [...shown(box), called.mock.calls.length];
};

interface Fault {
  /** A graphic, given an element that has no other graphic in it. */
  setup(scope: Element): GsapHooks<any, any>;
  /** What load() answers, the play after it (6 frames on), and the end. */
  answers: [load: unknown, play?: unknown];
  skip?: true;
}
/** Each breaks GSAP once. */
const flags: Record<string, Fault> = {
  'render() at load, uncaught': {
    setup: () => hooks({ render: setter }),
    answers: ['500 setter'],
  },
  'render() at load, caught': {
    setup: () => hooks({ render: () => caught(setter) }),
    answers: [200, 200],
  },
  'take(), uncaught': {
    setup: () => hooks({ take: () => (setter(), still()) }),
    answers: [200, '500 setter'],
  },
  'take(), caught': {
    setup: () => hooks({ take: () => (caught(setter), still()) }),
    answers: [200, 200],
  },
  "a frame of GSAP's": {
    setup: () =>
      hooks({
        take: () =>
          gsap
            .timeline()
            .to({}, { duration: 0.02 })
            .from(scored('frame'), { score: 10, duration: 0.2 }),
      }),
    // Its timeline never ends: see below.
    answers: [200, 'pending'],
  },
  "a frame of GSAP's, caught by a setter in it": {
    setup: () => {
      let once = () => {
        once = () => {};
        caught(setter);
      };
      const model = {
        get v() {
          return 0;
        },
        set v(value: number) {
          if (value > 0) once();
        },
      };
      return hooks({
        take: () => gsap.timeline().to(model, { v: 1, duration: 0.05 }),
      });
    },
    answers: [200, 200],
  },
  'a play with skipAnimation': {
    setup: () =>
      hooks({
        take: () =>
          gsap.timeline().from(scored('skip'), { score: 10, duration: 0.2 }),
      }),
    answers: [200, '500 skip'],
    skip: true,
  },
};
/** A timeline made in a context, with a callback that throws. */
const calling = (scope: Element, at: number) => {
  let made!: gsap.core.Timeline;
  gsap.context(() => {
    made = gsap
      .timeline()
      .to({ v: 0 }, { v: 1, duration: 0.05 })
      .call(thrower, [], at);
  }, scope);
  return made;
};
const contexts: Record<string, Fault> = {
  'a function in a context, in take()': {
    setup: (scope) =>
      hooks({
        take: () => (caught(() => gsap.context(thrower, scope)), still()),
      }),
    answers: [200, 200],
  },
  'a callback, sought in take()': {
    setup: (scope) =>
      hooks({
        take: () => {
          const made = calling(scope, 0.01).pause();
          caught(() => made.totalTime(0.04, false));
          made.kill();
          return still();
        },
      }),
    answers: [200, 200],
  },
  "a callback in a frame of GSAP's": {
    setup: (scope) => hooks({ take: () => calling(scope, 0.03) }),
    answers: [200, 200],
  },
};

/** A graphic with the fault, broken. */
const broken = async ({ setup, answers, skip }: Fault, scope: Element) => {
  const graphic = element(() => setup(scope));
  const [load, played] = answers;
  expect(await answer(live(graphic))).toBe(load);
  if (played !== undefined) {
    const call = graphic.playAction({ skipAnimation: skip ?? false });
    expect(await answer(call, 6)).toBe(played);
  }
  return graphic;
};

describe('the reverting flag: a setter throws', () => {
  test.each(Object.keys(flags))(
    '%s: the page draws on, before and after dispose()',
    async (name) => {
      const first = await loadsAndPlays('first');
      const graphic = await broken(flags[name]!, makeBox('scope'));
      expect(state()).toBe('--');
      expect(hostDraws()).toEqual([0.3, 3, 1]);
      const update = first.graphic.updateAction({ data: { text: 'B' } });
      expect(await answer(update, 8)).toBe(200);
      expect(first.shown()).toEqual([0.9, 9, 2]);
      await loadsAndPlays('second');
      await answer(graphic.dispose({}));
      expect(state()).toBe('--');
      await loadsAndPlays('third');
    }
  );

  test('the error comes out as it was thrown, and no context stays', () => {
    const error = new Error('mine');
    const context = gsap.context(() => {});
    let armed = false;
    const target = {
      get v() {
        return 0;
      },
      set v(_: number) {
        if (!armed) return;
        context.add(() => {
          throw error;
        });
      },
    };
    const tween = gsap.to(target, { v: 1, duration: 1, paused: true });
    tween.progress(0.5);
    armed = true;
    let thrown: unknown;
    try {
      tween.revert();
    } catch (got) {
      thrown = got;
    }
    expect(thrown).toBe(error);
    expect(state()).toBe('--');
  });

  test("inside a revert() of the host's, its config and context stay", () => {
    const config = { kill: false };
    const outer = gsap.context(() => {});
    const seen: unknown[] = [];
    let armed = false;
    const target = {
      get v() {
        return 0;
      },
      set v(_: number) {
        if (!armed) return;
        armed = false;
        outer.add(() => {
          seen.push(flag(), gsap.context());
          caught(setter);
          seen.push(flag(), gsap.context());
        });
      },
    };
    const tween = gsap.to(target, { v: 1, duration: 1, paused: true });
    tween.progress(0.5);
    armed = true;
    expect(tween.revert(config as never)).toBe(tween);
    expect(seen).toHaveLength(4);
    for (const i of [0, 2]) expect(seen[i]).toBe(config);
    for (const i of [1, 3]) expect(seen[i]).toBe(outer);
    expect(state()).toBe('--');
  });

  test('two copies of this module repair it once, each with its guards', async () => {
    const { prototype } = gsap.core.Animation;
    const { revert } = prototype;
    vi.resetModules();
    // The copy's import of GSAP, as a host that shares one has it.
    vi.doMock('gsap', () => ({ gsap, default: gsap }));
    const copy = await import('../src/gsap.ts');
    vi.doUnmock('gsap');
    expect(copy.timelineParts).not.toBe(timelineParts);
    expect(prototype.revert).toBe(revert);
    for (const { around } of [timelineParts, copy.timelineParts]) {
      // Left as the guards of either copy leave it: not by an animation.
      caught(() =>
        revert.call(
          {
            get _initted() {
              return thrower();
            },
          } as unknown as gsap.core.Animation,
          { kill: false }
        )
      );
      expect(state()).toBe('R-');
      around!(() => expect(state()).toBe('--'));
      expect(state()).toBe('--');
      caught(setter);
      expect(state()).toBe('--');
    }
  });
});

// A current context is the host's as often as one that an error left. So the
// adapter clears none in real time.
describe("the host's own gsap.context() stays current", () => {
  test('after a revert() that returns', () => {
    const tween = gsap.to({ v: 0 }, { v: 1, duration: 1, paused: true });
    tween.progress(0.5);
    let after: unknown;
    const host = gsap.context(() => {
      tween.revert();
      after = gsap.context();
    });
    expect(after).toBe(host);
  });

  // Both run in the host's call when load() is given no import to wait for.
  test('around a load', async () => {
    const box = makeBox('box');
    const seen: unknown[] = [];
    const graphic = element(() => {
      seen.push(gsap.context());
      return hooks({
        rest: () => {
          seen.push(gsap.context());
          return [[box, { opacity: 0.2 }]];
        },
      });
    });
    let loading!: Promise<unknown>;
    let after: unknown;
    const host = gsap.context(() => {
      loading = live(graphic);
      after = gsap.context();
    });
    expect(seen).toHaveLength(2);
    for (const each of [...seen, after]) expect(each).toBe(host);
    expect(await answer(loading)).toBe(200);
    expect(seen).toHaveLength(3);
    expect(seen[2]).toBeFalsy();
  });

  test('around a render() of the animator, composed by the host', async () => {
    const outside = makeBox('box');
    const scope = makeBox('scope');
    const inside = scope.appendChild(makeBox('box'));
    const seen: unknown[] = [];
    let host!: gsap.Context;
    const graphic = new GraphicController(
      makeBox('graphic'),
      defineGraphic({
        id: 'composed',
        name: 'Composed',
        schema: gdd.object({}),
      }),
      {
        url: 'https://x/composed.mjs',
        setup: () =>
          hooks({
            render() {
              seen.push(gsap.context());
              gsap.set('.box', { opacity: 0.2 });
            },
          }),
        animator(controller) {
          const inner = gsapAnimator(controller);
          return {
            ...inner,
            render(render, data) {
              gsap.context((self) => {
                host = self;
                inner.render!(render, data);
                seen.push(gsap.context());
              }, scope);
            },
          };
        },
      }
    );
    const loaded = graphic.load({
      renderType: 'realtime',
      renderCharacteristics: {},
    });
    expect(await answer(loaded)).toBe(200);
    expect(seen).toHaveLength(2);
    for (const each of seen) expect(each).toBe(host);
    expect(shown(outside)[0]).toBe(0.5);
    expect(shown(inside)[0]).toBe(0.2);
    expect(host.getTweens()).toHaveLength(1);
    await graphic.dispose();
  });

  test("around the animator's methods, in a revert() of the host's", () => {
    const { render, userHook, reset, beforeBuild } = gsapAnimator({
      renderType: 'realtime',
      hooks: {},
    } as unknown as Parameters<typeof gsapAnimator>[0]);
    const config = { kill: false };
    const outer = gsap.context(() => {});
    const seen: unknown[] = [];
    const at = () => void seen.push(flag(), gsap.context());
    let armed = false;
    const target = {
      get v() {
        return 0;
      },
      set v(_: number) {
        if (!armed) return;
        armed = false;
        outer.add(() => {
          render!(at, {});
          at();
          userHook!(at);
          reset!();
          beforeBuild!();
          at();
        });
      },
    };
    const tween = gsap.to(target, { v: 1, duration: 1, paused: true });
    tween.progress(0.5);
    armed = true;
    tween.revert(config as never);
    expect(seen).toHaveLength(8);
    for (const i of [0, 2, 4, 6]) expect(seen[i]).toBe(config);
    for (const i of [1, 3, 5, 7]) expect(seen[i]).toBe(outer);
    expect(state()).toBe('--');
  });
});

describe('GSAP runs no frame for it', () => {
  test('in a load, a play, an update and a stop', async () => {
    const count = async (act: () => void) => {
      const graphic = element(() =>
        hooks({
          render: act,
          rest: () => (act(), []),
          take: () => (act(), still()),
          update: () => ({ in: () => (act(), still()) }),
          takeout: () => (act(), still()),
        })
      );
      const add = vi.spyOn(ticker, 'add');
      const wake = vi.spyOn(ticker, 'wake');
      const before = { frame: ticker.frame, listeners: listeners() };
      for (const call of [
        () => live(graphic),
        () => graphic.playAction({}),
        () => graphic.updateAction({ data: { text: 'B' } }),
        () => graphic.stopAction({}),
      ]) {
        expect(await answer(call() as Promise<unknown>, 3)).toBe(200);
      }
      const counted = {
        added: add.mock.calls.length,
        woken: wake.mock.calls.length,
        frames: ticker.frame - before.frame,
        listeners: listeners() - before.listeners,
      };
      add.mockRestore();
      wake.mockRestore();
      return counted;
    };
    const whole = await count(() => {});
    // The counts are those from before the repair.
    expect(whole).toEqual({ added: 6, woken: 0, frames: 12, listeners: 0 });
    expect(await count(() => caught(setter))).toEqual(whole);
  });

  test('in a revert() that throws', () => {
    const target = scored('setter');
    const tween = gsap.from(target, { score: 10, duration: 1, paused: true });
    target.armed = false;
    tween.progress(0.5);
    target.armed = true;
    target.score = 10;
    const add = vi.spyOn(ticker, 'add');
    const request = vi.fn(() => 0);
    vi.stubGlobal('requestAnimationFrame', request);
    const before = { frame: ticker.frame, listeners: listeners() };
    expect(() => tween.revert()).toThrow('setter');
    vi.stubGlobal('requestAnimationFrame', () => 0);
    expect(state()).toBe('--');
    expect(add).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect({ frame: ticker.frame, listeners: listeners() }).toEqual(before);
  });
});

// Export's guards put GSAP's flag back at the end of a hook; the repair does as
// the setter throws, so what the same call draws after its catch is drawn.
describe.each(['realtime', 'non-realtime'] as const)('%s', (type) => {
  const drawn = async (take: (box: HTMLElement) => gsap.core.Timeline) => {
    const box = makeBox('box');
    const graphic = element(() =>
      hooks({ rest: () => [[box, { opacity: 0.2 }]], take: () => take(box) })
    );
    if (type === 'realtime') {
      await live(graphic);
      expect(await answer(graphic.playAction({}), 20)).toBe(200);
    } else {
      await loadExport(graphic);
      await graphic.setActionsSchedule!({
        schedule: [
          { timestamp: 0, action: { type: 'playAction', params: {} } },
        ],
      });
      expect(await answer(graphic.goToTime!({ timestamp: 400 }))).toBe(200);
    }
    return shown(box)[0];
  };

  test('a hook that caught an error draws on', async () => {
    expect(
      await drawn((box) => {
        caught(setter);
        gsap.set(box, { opacity: 0.7 });
        return still();
      })
    ).toBe(0.7);
  });

  test('a timeline whose setter caught one draws on', async () => {
    const model = {
      get v() {
        return 0;
      },
      set v(value: number) {
        if (value > 0) caught(setter);
      },
    };
    expect(
      await drawn((box) =>
        gsap
          .timeline()
          .to(model, { v: 1, duration: 0.1 })
          .set(box, { opacity: 0.7 })
          .to({}, { duration: 0.1 })
      )
    ).toBe(0.7);
  });
});

// The nrt-* files test these without the repair.
describe('non-realtime: what the host draws after', () => {
  const root = gsap.globalTimeline;

  // No guard of export's is around that draw: only the repair puts GSAP back.
  test('a first draw put off after an await, that throws', async () => {
    const { timelines, targets } = failing();
    tick();
    root.pause();
    const graphic = element(() =>
      hooks({
        async build() {
          await settle();
          // A frame in which GSAP hasn't drawn its root.
          tick();
          timelines[1].progress(0.5);
        },
      })
    );
    const answered = await loadExport(graphic);
    expect(answered?.statusMessage).toBe('second');
    expect(state()).toBe('--');
    expect(() => {
      root.resume();
      tick();
    }).toThrow('moved');
    expect(state()).toBe('--');
    expect(hostDraws()).toEqual([0.3, 3, 1]);
    for (const target of targets) target.armed = false;
    await loadsAndPlays('other');
  });

  // Export's guards put GSAP back here, with the repair as without it.
  test('a setter that throws as a seek back undoes the take', async () => {
    let armed = false;
    let score = 1;
    const target = {
      get score() {
        return score;
      },
      set score(value: number) {
        if (armed && value < score) throw new Error('undo');
        score = value;
      },
    };
    const box = makeBox('box');
    const graphic = element(() =>
      hooks({
        rest: () => [[box, { opacity: 0.2 }]],
        take: () =>
          gsap
            .timeline()
            .to(target, { score: 10, duration: 0.2 })
            .to(box, { opacity: 0.7, duration: 0.2 }, 0),
      })
    );
    await loadExport(graphic);
    await graphic.setActionsSchedule!({
      schedule: [
        { timestamp: 100, action: { type: 'playAction', params: {} } },
      ],
    });
    const at = (timestamp: number) => answer(graphic.goToTime!({ timestamp }));
    expect(await at(400)).toBe(200);
    expect([score, shown(box)[0]]).toEqual([10, 0.7]);
    armed = true;
    expect(await at(0)).toBe('500 undo');
    expect(state()).toBe('--');
    expect(hostDraws()).toEqual([0.3, 3, 1]);
    armed = false;
    expect(await at(0)).toBe(200);
    expect(shown(box)[0]).toBe(0.2);
    await loadsAndPlays('other');
  });
});

// What the repair leaves, most of it in the docs. Each fails when it is no
// longer so.
describe('what stays', () => {
  // Item 387.
  describe('a current context that an error left', () => {
    test.each(Object.keys(contexts))(
      '%s: selectors look in it, also after dispose()',
      async (name) => {
        const first = await loadsAndPlays('first');
        const graphic = await broken(contexts[name]!, makeBox('scope'));
        expect(state()).toBe('-C');
        expect(hostDraws()).toEqual([0.5, 4, 1]);
        const update = first.graphic.updateAction({ data: { text: 'B' } });
        expect(await answer(update, 8)).toBe(200);
        expect(first.shown()).toEqual([0.7, 7, 2]);
        await answer(graphic.dispose({}));
        expect(state()).toBe('-C');
        const second = graphicOf('second');
        expect(await answer(live(second.graphic))).toBe(200);
        expect(await answer(second.graphic.playAction({}), 8)).toBe(200);
        expect(second.shown()).toEqual([0.5, 4, 1]);
      }
    );

    test("takes in another graphic's animations, and reverts them", async () => {
      const box = makeBox('box');
      let context!: gsap.Context;
      const failed = element(() =>
        hooks({
          take: () => {
            caught(() =>
              gsap.context((self) => {
                context = self;
                thrower();
              })
            );
            return still();
          },
          teardown: () => context.revert(),
        })
      );
      await live(failed);
      expect(await answer(failed.playAction({}), 2)).toBe(200);
      const other = element(() =>
        hooks({
          rest: () => [[box, { opacity: 0.2 }]],
          take: () => gsap.timeline().to(box, { opacity: 1, duration: 0.1 }),
        })
      );
      expect(await answer(live(other))).toBe(200);
      expect(shown(box)[0]).toBe(0.2);
      expect(await answer(other.playAction({}), 8)).toBe(200);
      expect(shown(box)[0]).toBe(1);
      expect(await answer(failed.dispose({}))).toBe(200);
      expect(shown(box)[0]).toBe(0.5);
    });

    test('every hook runs in it, until an export call of a graphic', async () => {
      const seen: string[] = [];
      const at = (name: string) => void seen.push(`${name} ${state()}`);
      const all = () => {
        at('setup');
        return hooks({
          reset: () => at('reset'),
          build: () => at('build'),
          prepare: () => at('prepare'),
          render: () => at('render'),
          take: () => (at('take'), still()),
          update: () => ({ in: () => (at('in'), still()) }),
          takeout: () => (at('takeout'), still()),
          teardown: () => at('teardown'),
        });
      };
      caught(() => gsap.context(thrower, makeBox('scope')));
      const graphic = element(all);
      await live(graphic);
      await answer(graphic.playAction({}), 2);
      await answer(graphic.updateAction({ data: { text: 'B' } }), 4);
      await answer(graphic.stopAction({}), 4);
      await answer(graphic.dispose({}));
      const names = new Set(seen.map((each) => each.split(' ')[0]));
      expect([...names].sort()).toEqual(
        [
          'setup',
          'reset',
          'build',
          'prepare',
          'render',
          'take',
          'in',
          'takeout',
          'teardown',
        ].sort()
      );
      expect(seen.filter((each) => !each.endsWith(' -C'))).toEqual([]);
      expect(state()).toBe('-C');
      seen.length = 0;
      await loadExport(element(all));
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.filter((each) => !each.endsWith(' --'))).toEqual([]);
      expect(state()).toBe('--');
    });

    test('so a later hook draws in export what it leaves out live', async () => {
      const setup = () =>
        hooks({
          take: () => (
            caught(() => gsap.context(thrower, makeBox('scope'))),
            still()
          ),
          update: () => ({
            in: () => gsap.timeline().to('.box', { opacity: 1, duration: 0.1 }),
          }),
        });
      const box = makeBox('box');
      const graphic = element(setup);
      await live(graphic);
      expect(await answer(graphic.playAction({}), 2)).toBe(200);
      const update = graphic.updateAction({ data: { text: 'B' } });
      expect(await answer(update, 8)).toBe(200);
      expect(shown(box)[0]).toBe(0.5);
      const exported = element(setup);
      await loadExport(exported);
      await exported.setActionsSchedule!({
        schedule: [
          { timestamp: 0, action: { type: 'playAction', params: {} } },
          {
            timestamp: 100,
            action: { type: 'updateAction', params: { data: { text: 'B' } } },
          },
        ],
      });
      const seek = exported.goToTime!({ timestamp: 400 });
      expect(await answer(seek)).toBe(200);
      expect(shown(box)[0]).toBe(1);
    });
  });

  // Item 387: the host's own context, too.
  test("the first rest state of a load in the host's context is that context's", async () => {
    const box = makeBox('box');
    const graphic = element(() =>
      hooks({ rest: () => [[box, { opacity: 0.2 }]] })
    );
    let loading!: Promise<unknown>;
    const host = gsap.context(() => {
      loading = live(graphic);
    });
    expect(await answer(loading)).toBe(200);
    expect(shown(box)[0]).toBe(0.2);
    host.revert();
    expect(shown(box)[0]).toBe(0.5);
  });

  // Item 388: what settles it is the graphic's next action, or its dispose().
  const ends: Record<string, (graphic: OgrafGraphic<any>) => unknown> = {
    'a stop': (graphic) => graphic.stopAction({}),
    'an update': (graphic) => graphic.updateAction({ data: { text: 'B' } }),
    'dispose()': (graphic) => graphic.dispose({}),
  };
  test.each(Object.keys(ends))(
    'a play whose timeline ends in a callback that throws, until %s',
    async (name) => {
      const graphic = element(() =>
        hooks({
          take: () => gsap.timeline().to({}, { duration: 0.05 }).call(thrower),
          // Without one, an update plays take() again: see below.
          update: () => ({ in: still }),
        })
      );
      await live(graphic);
      let played: unknown = 'pending';
      void Promise.resolve(graphic.playAction({})).then(
        (got) => void (played = got?.statusCode ?? 200)
      );
      expect(await frames(50)).toEqual(['callback']);
      expect(played).toBe('pending');
      expect(await answer(ends[name]!(graphic) as Promise<unknown>, 4)).toBe(
        200
      );
      expect(played).toBe(200);
      expect(await frames(10)).toEqual([]);
    }
  );

  test.each<[string, GsapHooks<any, any>['update']]>([
    ['without update()', undefined],
    ['whose update() returns nothing', () => undefined],
  ])(
    'an update of a graphic %s answers that play, and throws in turn',
    async (_name, update) => {
      for (const skipAnimation of [false, true]) {
        const take = vi.fn(() =>
          gsap.timeline().to({}, { duration: 0.05 }).call(thrower)
        );
        const graphic = element(() =>
          hooks({ take, ...(update && { update }) })
        );
        await live(graphic);
        const played = vi.fn();
        void Promise.resolve(graphic.playAction({})).then(played);
        expect(await frames(50)).toEqual(['callback']);
        expect(played).not.toHaveBeenCalled();
        const updated = vi.fn();
        const data = { text: 'B' };
        void Promise.resolve(
          graphic.updateAction({ data, skipAnimation })
        ).then(updated);
        expect(await frames(50)).toEqual(skipAnimation ? [] : ['callback']);
        expect(take).toHaveBeenCalledTimes(2);
        expect(played).toHaveBeenCalledOnce();
        if (skipAnimation) {
          expect(updated.mock.calls[0]![0]).toMatchObject({ statusCode: 500 });
        } else {
          expect(updated).not.toHaveBeenCalled();
          expect(await answer(graphic.stopAction({}), 4)).toBe(200);
          expect(updated).toHaveBeenCalledOnce();
        }
      }
    }
  );

  // Item 384, and the play of such a timeline.
  test.each(Object.keys(ends))(
    'a tween that throws in every frame holds up those after it, and its play, until %s',
    async (name) => {
      const failed = element(() =>
        hooks({
          take: () =>
            gsap
              .timeline({ onUpdate: thrower })
              .to({ v: 0 }, { v: 1, repeat: -1 }),
        })
      );
      await live(failed);
      const pending = vi.fn();
      void Promise.resolve(failed.playAction({})).then(pending);
      await frames(2);
      const { graphic, shown } = graphicOf('box');
      expect(await answer(live(graphic))).toBe(200);
      const played = vi.fn();
      void Promise.resolve(graphic.playAction({})).then(played);
      expect(await frames(50)).toEqual(Array(50).fill('callback'));
      expect(shown()).toEqual([0.2, 2, 0]);
      expect(pending).not.toHaveBeenCalled();
      expect(played).not.toHaveBeenCalled();
      expect(await answer(ends[name]!(failed) as Promise<unknown>)).toBe(200);
      expect(pending).toHaveBeenCalledOnce();
      expect(await frames(8)).toEqual([]);
      expect(played).toHaveBeenCalledOnce();
      expect(shown()).toEqual([0.7, 7, 1]);
    }
  );

  // Item 384: the graphic's own takeout, or out(), comes after its loop.
  const loopEnds: Record<
    string,
    {
      end(graphic: OgrafGraphic<any>): unknown;
      update?: GsapHooks<any, any>['update'];
      /** Ends it without a stop that waits first. */
      alone?: true;
    }
  > = {
    'a stop with skipAnimation': {
      end: (graphic) => graphic.stopAction({ skipAnimation: true }),
    },
    'a second stop': { end: (graphic) => graphic.stopAction({}) },
    'dispose()': { end: (graphic) => graphic.dispose({}) },
    "an update with whileOnAir: 'stop'": {
      end: (graphic) => graphic.updateAction({ data: { text: 'B' } }),
      update: () => ({ whileOnAir: 'stop', in: still }),
      alone: true,
    },
  };
  /** On air with a loop that throws, and another graphic's play behind it. */
  const looping = async (update?: GsapHooks<any, any>['update']) => {
    const failed = element(
      () =>
        hooks({
          take: still,
          whileOnAir: () =>
            gsap
              .timeline({ onUpdate: thrower })
              .to({ v: 0 }, { v: 1, repeat: -1 }),
          takeout: () => gsap.timeline().to({}, { duration: 0.1 }),
          ...(update && { update }),
        }),
      { supportsNonRealTime: false }
    );
    expect(await answer(live(failed))).toBe(200);
    expect(await answer(failed.playAction({}), 2)).toBe(200);
    const { graphic, shown } = graphicOf('box');
    expect(await answer(live(graphic))).toBe(200);
    const played = vi.fn();
    void Promise.resolve(graphic.playAction({})).then(played);
    const waits = async () => {
      expect(await frames(50)).toEqual(Array(50).fill('callback'));
      expect(shown()).toEqual([0.2, 2, 0]);
      expect(played).not.toHaveBeenCalled();
    };
    return { failed, shown, played, waits };
  };
  test.each(Object.keys(loopEnds))(
    'a whileOnAir() that throws in every frame holds up its own stop too, until %s',
    async (name) => {
      const { end, update, alone } = loopEnds[name]!;
      const { failed, shown, played, waits } = await looping(update);
      const stopped = vi.fn();
      if (!alone) void Promise.resolve(failed.stopAction({})).then(stopped);
      await waits();
      expect(stopped).not.toHaveBeenCalled();
      const ended = vi.fn();
      void Promise.resolve(end(failed)).then(ended);
      // At most the frame it is let go of in.
      expect((await frames(12)).length).toBeLessThan(2);
      expect(ended).toHaveBeenCalledOnce();
      expect(stopped).toHaveBeenCalledTimes(alone ? 0 : 1);
      expect(played).toHaveBeenCalledOnce();
      expect(shown()).toEqual([0.7, 7, 1]);
      expect(await frames(10)).toEqual([]);
    }
  );

  test("but not until an update with whileOnAir: 'stop' whose out() waits", async () => {
    const { failed, waits } = await looping(() => ({
      whileOnAir: 'stop',
      out: () => gsap.timeline().to({}, { duration: 0.1 }),
      in: still,
    }));
    const updated = vi.fn();
    const data = { text: 'B' };
    void Promise.resolve(failed.updateAction({ data })).then(updated);
    await waits();
    expect(updated).not.toHaveBeenCalled();
    await answer(failed.dispose({}));
  });
});
