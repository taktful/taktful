import { gsap } from 'gsap';
import { UnsupportedError, type OgrafGraphic } from '@taktful/core';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { timelineParts, type GsapHooks } from '../src/gsap.ts';
import { element, loadExport, scored } from './failed-load.ts';

/**
 * Export, when a hook or a setter in its timeline catches an error GSAP threw
 * (item 377): the next hook starts with GSAP whole, so a later hook's frame is
 * the same whichever frames were drawn before it. Without that, a hook in the
 * same pass found GSAP as the error left it, and one in a later pass whole.
 * How often GSAP is put back is in nrt-caught-cold.test.ts; hooks that throw
 * are in nrt-failed-hooks.test.ts and nrt-failed-revert.test.ts.
 */

/** GSAP's clock, moved on by hand: its own frames never come. */
const { idle, tick } = vi.hoisted(() => {
  let now = Date.now();
  Date.now = () => now;
  vi.stubGlobal('requestAnimationFrame', () => 0);
  const idle = (ms = 16) => void (now += ms);
  const tick = () => {
    idle();
    gsap.ticker.tick();
  };
  return { idle, tick };
});
const { ticker, globalTimeline: root } = gsap;
const reverting = () =>
  !!(gsap.core as unknown as { reverting(): unknown }).reverting();
const listeners = () =>
  (ticker as unknown as { _listeners: unknown[] })._listeners.length;
/** What of GSAP's page state is set: `R`everting, a `C`ontext. */
const state = () => `${reverting() ? 'R' : '-'}${gsap.context() ? 'C' : '-'}`;
/** Clears what a real-time graphic left. An export clears it as it loads. */
const clear = () => timelineParts.around!(() => {});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  ticker.wake();
  tick();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  expect(state()).toBe('--');
});

const caught = (run: () => unknown) => {
  try {
    run();
  } catch {
    return;
  }
  throw new Error('nothing was thrown');
};
/** A setter that throws out of a from() tween's draw, at every call. */
const setter = () => {
  gsap
    .timeline({ paused: true })
    .from(scored('setter'), { score: 10, duration: 0.2, lazy: false })
    .progress(0.5);
};
/** Ways a hook leaves GSAP broken, by the state it leaves. */
const ways = {
  'a setter': { act: () => caught(setter), leaves: 'R-' },
  'a setter in a context': {
    act: () => caught(() => gsap.context(setter)),
    leaves: 'RC',
  },
  // Its scope has no .box in it: a selector finds nothing there.
  'a function in a context': {
    act: () =>
      caught(() =>
        gsap.context(() => {
          throw new Error('in it');
        }, document.createElement('section'))
      ),
    leaves: '-C',
  },
};
type Way = keyof typeof ways;
const names = Object.keys(ways) as Way[];
test.each(names)('%s leaves GSAP broken, at every call', (way) => {
  for (let i = 0; i < 2; i++) {
    ways[way].act();
    expect(state()).toBe(ways[way].leaves);
    clear();
  }
});

const play = (timestamp: number) => ({
  timestamp,
  action: { type: 'playAction' as const, params: {} },
});
const stop = (timestamp: number) => ({
  timestamp,
  action: { type: 'stopAction' as const, params: {} },
});
const update = (text: string, timestamp: number) => ({
  timestamp,
  action: { type: 'updateAction' as const, params: { data: { text } } },
});
const flash = (timestamp: number) => ({
  timestamp,
  action: {
    type: 'customAction' as const,
    params: { id: 'flash', payload: null },
  },
});

const makeBox = () => {
  document.querySelector('.box')?.remove();
  const box = document.body.appendChild(document.createElement('div'));
  box.className = 'box';
  box.style.opacity = '0.5';
  return box;
};
const seek = async (graphic: OgrafGraphic<any>, timestamp: number) => {
  const { statusCode = 200, statusMessage } = ((await graphic.goToTime!({
    timestamp,
  })) ?? {}) as { statusCode?: number; statusMessage?: string };
  const box = document.querySelector<HTMLElement>('.box')!;
  const opacity = Math.round(Number(box.style.opacity) * 100) / 100;
  return statusCode === 200 ? opacity : `${statusCode} ${statusMessage}`;
};
type Descriptor = Parameters<typeof element>[1];
/** An export of a new graphic, ready to seek. */
const exported = async (
  setup: () => GsapHooks<any, any>,
  schedule: unknown[],
  some?: Descriptor
) => {
  makeBox();
  const graphic = element(setup, some);
  expect((await loadExport(graphic))?.statusCode ?? 200).toBe(200);
  await graphic.setActionsSchedule!({ schedule } as never);
  return graphic;
};
/** The frames at `times`, by the way they are come to. */
const drawnBy = async (
  setup: () => GsapHooks<any, any>,
  schedule: unknown[],
  times: number[],
  some?: Descriptor
) => {
  const along = async (order: number[]) => {
    const graphic = await exported(setup, schedule, some);
    const drawn = new Map<number, unknown>();
    for (const time of order) drawn.set(time, await seek(graphic, time));
    await graphic.dispose({});
    return times.map((time) => drawn.get(time));
  };
  const direct: unknown[] = [];
  for (const time of times) {
    const graphic = await exported(setup, schedule, some);
    direct.push(await seek(graphic, time));
    await graphic.dispose({});
  }
  return {
    direct,
    forward: await along(times),
    back: await along([...times].reverse()),
    again: await along([...times, ...times]),
  };
};
const same = (frames: unknown[]) => ({
  direct: frames,
  forward: frames,
  back: frames,
  again: frames,
});

/** By a selector, so that a context left with a scope shows too. */
const write = (opacity: number) => {
  starts.push(state());
  gsap.set('.box', { opacity });
};
/** GSAP's state at each write(): as a hook starts, before it breaks it. */
const starts: string[] = [];
const still = () => gsap.timeline().to({}, { duration: 0.1 });

/** `run`, then `act`. */
const last =
  <T>(run: () => T, act: () => void) =>
  () => {
    const returned = run();
    act();
    return returned;
  };

/** A target whose setter runs `act`, at every value but 0. */
const setting = (act: () => void) => {
  let value = 0;
  return {
    get value() {
      return value;
    },
    set value(now: number) {
      value = now;
      if (now) act();
    },
  };
};
/** A timeline whose setter catches, from its first moved draw on. */
const catching = (act: () => void) =>
  gsap.timeline().to(setting(act), { value: 1, duration: 0.1 });

describe('render() catches: every hook after it starts whole', () => {
  const shapes = {
    'an update on air': [play(0), update('B', 1000)],
    'a take after an update off air': [update('B', 0), play(1000)],
    'a retake': [play(0), update('B', 1000)],
  };
  type Shape = keyof typeof shapes;
  test.each(
    names.flatMap((way) =>
      (Object.keys(shapes) as Shape[]).flatMap((shape) =>
        ['every data', 'B only'].map((when) => ({ way, shape, when }))
      )
    )
  )('$way, $shape, $when', async ({ way, shape, when }) => {
    const seen: string[] = [];
    const note = (hook: string) => seen.push(`${hook} ${state()}`);
    const animate = (hook: string, opacity: number) => () => {
      note(hook);
      write(opacity);
      return still();
    };
    const setup = (): GsapHooks<any, any> => ({
      render({ text }: { text: string }) {
        note('render');
        if (when === 'every data' || text === 'B') ways[way].act();
      },
      rest() {
        note('rest');
        return [['.box', { opacity: 0.2 }]];
      },
      take: animate('take', 0.7),
      takeout: animate('takeout', 0.4),
      ...(shape === 'an update on air'
        ? { update: () => ({ in: animate('in', 0.9) }) }
        : {}),
    });
    const frames =
      shape === 'an update on air'
        ? [0.7, 0.9]
        : shape === 'a retake'
          ? [0.7, 0.7]
          : [0.2, 0.7];
    expect(await drawnBy(setup, shapes[shape], [500, 1900])).toEqual(
      same(frames)
    );
    expect(seen.filter((hook) => !hook.endsWith(' --'))).toEqual([]);
    // Those of the pass that measures the plan, and of the frame.
    const drawn = shape === 'an update on air' ? 'in --' : 'take --';
    const graphic = await exported(setup, shapes[shape]);
    seen.length = 0;
    await seek(graphic, 1900);
    expect(seen.filter((hook) => hook === drawn).length).toBeGreaterThan(1);
  });
});

describe('another call into the graphic catches', () => {
  /** Hooks that each show in a frame; `act` in the one a case names. */
  const base = (): GsapHooks<any, any> => ({
    render() {},
    reset: () => write(0.2),
    take: () => (write(0.7), still()),
    update: () => ({
      out: () => (write(0.6), still()),
      in: () => (write(0.9), still()),
    }),
    actions: { flash: () => (write(0.3), still()) },
    takeout: () => (write(0.4), still()),
  });
  const times = [50, 500, 1050, 1500, 2500, 3050, 3500];
  const schedule = [play(100), update('B', 1000), flash(2000), stop(3000)];
  const flashes = {
    customActions: [{ id: 'flash', name: 'Flash', schema: null }],
  };
  const right = [0.2, 0.7, 0.6, 0.9, 0.3, 0.4, 0.2];
  const cases: Record<string, (act: () => void) => GsapHooks<any, any>> = {
    'render()': (act) => ({ render: act }),
    'take()': (act) => ({ take: last(base().take as never, act) }),
    'takeout()': (act) => ({ takeout: last(base().takeout as never, act) }),
    'update()': (act) => ({
      update: () => {
        act();
        return base().update!({} as never, {} as never);
      },
    }),
    'out()': (act) => ({
      update: () => ({
        ...base().update!({} as never, {} as never)!,
        out: () => (write(0.6), act(), still()),
      }),
    }),
    'in()': (act) => ({
      update: () => ({
        ...base().update!({} as never, {} as never)!,
        in: () => (write(0.9), act(), still()),
      }),
    }),
    'an action': (act) => ({
      actions: { flash: () => (write(0.3), act(), still()) },
    }),
    'reset()': (act) => ({ reset: () => (write(0.2), act()) }),
    'rest(), its own values too': (act) => ({
      reset: undefined,
      rest: () => {
        act();
        return [['.box', { opacity: 0.2 }]];
      },
    }),
    'a setter of the timeline returned': (act) => ({
      take: () => (write(0.7), catching(act)),
    }),
    // The reset after it is the graphic's own, with no hook between.
    'a setter of the takeout, then reset()': (act) => ({
      takeout: () => (write(0.4), catching(act)),
    }),
    // Each value is written as a hook is called: from GSAP whole.
    'a setter of a value of rest()': (act) => ({
      reset: undefined,
      rest: () => [
        [setting(act), { value: 1 }],
        ['.box', { opacity: 0.2 }],
      ],
    }),
    'a setter drawn as the timeline is handed over': (act) => ({
      take: () => {
        write(0.7);
        const timeline = catching(act).delay(-0.05);
        return timeline;
      },
    }),
  };
  const table = Object.keys(cases).flatMap((name) =>
    names.map((way) => ({ name, way }))
  );
  test('no call does: the frames as they should be', async () => {
    expect(await drawnBy(base, schedule, times, flashes)).toEqual(same(right));
  });
  test.each(table)('$name: $way', async ({ name, way }) => {
    const act = vi.fn(ways[way].act);
    const setup = () => ({ ...base(), ...cases[name]!(act) });
    starts.length = 0;
    expect(await drawnBy(setup, schedule, times, flashes)).toEqual(same(right));
    expect(act).toHaveBeenCalled();
    expect(new Set(starts)).toEqual(new Set(['--']));
  });

  // The frames between the start and the end of a draw that catches.
  test.each(names)('a setter, and a tween drawn after it: %s', async (way) => {
    const setup = () => ({
      ...base(),
      take: () => catching(ways[way].act),
      update: () => ({
        in: () =>
          gsap
            .timeline()
            .fromTo(
              document.querySelector('.box'),
              { opacity: 0 },
              { opacity: 1, duration: 1, ease: 'none' }
            ),
      }),
    });
    expect(
      await drawnBy(setup, [play(0), update('B', 1000)], [50, 1500, 1900])
    ).toEqual(same([0.2, 0.5, 0.9]));
  });

  // Only the plan asks these. Each is asked with GSAP whole, as a hook is.
  test.each(
    names.flatMap((way) => [
      { asked: 'hold()', stepCount: 0, way },
      { asked: 'stepCount()', stepCount: -1, way },
    ])
  )('$asked: $way', async ({ stepCount, way }) => {
    const act = vi.fn(ways[way].act);
    const setup = (): GsapHooks<any, any> => ({
      ...base(),
      hold: () => (act(), 10_000),
      stepCount: () => (act(), 1),
    });
    starts.length = 0;
    expect(
      await drawnBy(
        setup,
        [play(100), update('B', 1000), stop(3000)],
        [50, 500, 1050, 1500, 3050, 3500],
        { stepCount }
      )
    ).toEqual(same([0.2, 0.7, 0.6, 0.9, 0.4, 0.2]));
    expect(act).toHaveBeenCalled();
    expect(new Set(starts)).toEqual(new Set(['--']));
  });

  test.each(names)('step(): %s', async (way) => {
    const act = vi.fn(ways[way].act);
    const setup = (): GsapHooks<any, any> => ({
      ...base(),
      step: (to) => (write(to / 10), act(), still()),
    });
    starts.length = 0;
    expect(
      await drawnBy(
        setup,
        [play(0), play(500), play(1000), stop(1500)],
        [300, 700, 1200, 1900],
        { stepCount: 3 }
      )
    ).toEqual(same([0.7, 0.1, 0.2, 0.2]));
    expect(act).toHaveBeenCalled();
    expect(new Set(starts)).toEqual(new Set(['--']));
  });

  // Written by the timeline itself, so that its own draw shows whether GSAP
  // was put back after the hook, and not only before the next one.
  const written = (opacity: number, act: () => void) => () => {
    const box = document.querySelector('.box');
    const timeline = gsap.timeline().set(box, { opacity }).add(still());
    act();
    return timeline;
  };
  const drawing: Record<
    string,
    {
      hooks: (act: () => void) => GsapHooks<any, any>;
      frames: Record<number, number>;
    }
  > = {
    'out()': {
      hooks: (act) => ({
        ...base(),
        update: () => ({ out: written(0.6, act), in: still }),
      }),
      frames: { 500: 0.7, 1050: 0.6, 1900: 0.6 },
    },
    "a retake's takeout()": {
      hooks: (act) => ({
        ...base(),
        update: undefined,
        takeout: written(0.4, act),
      }),
      frames: { 500: 0.7, 1050: 0.4, 1900: 0.7 },
    },
    'take(), in(), an action and takeout()': {
      hooks: (act) => ({
        ...base(),
        take: written(0.7, act),
        update: () => ({ in: written(0.9, act) }),
        actions: { flash: written(0.3, act) },
        takeout: written(0.4, act),
      }),
      frames: { 500: 0.7, 1500: 0.9, 2500: 0.3, 3050: 0.4, 3500: 0.2 },
    },
  };
  test.each(
    Object.keys(drawing).flatMap((name) => names.map((way) => ({ name, way })))
  )('$name, its timeline writes: $way', async ({ name, way }) => {
    const { hooks, frames } = drawing[name]!;
    const act = vi.fn(ways[way].act);
    expect(
      await drawnBy(
        () => hooks(act),
        schedule,
        Object.keys(frames).map(Number),
        flashes
      )
    ).toEqual(same(Object.values(frames)));
    expect(act).toHaveBeenCalled();
  });

  test('a context render() keeps and reverts', async () => {
    const setup = (): GsapHooks<any, any> => {
      let kept: gsap.Context | undefined;
      return {
        ...base(),
        render({ text }: { text: string }) {
          kept?.revert();
          kept = gsap.context(() => {});
          if (text === 'B')
            caught(() =>
              kept!.add(() => {
                throw new Error('in it');
              })
            );
        },
        take: () =>
          gsap
            .timeline()
            .to('.box', { opacity: 0.7, duration: 0.1, ease: 'none' }),
        update: () => ({ in: still }),
      };
    };
    expect(
      await drawnBy(
        setup,
        [update('B', 0), play(500), update('C', 1200)],
        [100, 900, 1300, 1900]
      )
    ).toEqual(same([0.2, 0.7, 0.7, 0.7]));
  });
});

// The planner asks these after a timeline is drawn to its end, or after
// another question, with no hook called between. A wrong answer would stay in
// the plan, so every frame after it would be wrong.
describe('a question of the planner after a catch', () => {
  const again = { type: 'playAction' as const, params: { goto: 0 } };
  const kinds = {
    'update()': {
      stepCount: 1,
      schedule: [play(0), update('B', 1000)],
      frame: 0.9,
    },
    'stepCount()': {
      stepCount: -1,
      schedule: [play(0), play(1000)],
      frame: 0.9,
    },
    'hold()': { stepCount: 0, schedule: [play(0), play(1000)], frame: 0.7 },
    'stepCount() after stepCount()': {
      stepCount: -1,
      schedule: [play(0), { timestamp: 500, action: again }, play(1000)],
      frame: 0.9,
    },
  };
  type Kind = keyof typeof kinds;
  test.each(
    (Object.keys(kinds) as Kind[]).flatMap((kind) =>
      ['nothing', ...names].map((way) => ({ kind, way }))
    )
  )('$kind after $way', async ({ kind, way }) => {
    const { stepCount, schedule, frame } = kinds[kind];
    const act = way === 'nothing' ? () => {} : ways[way as Way].act;
    const found: number[] = [];
    const asked: string[] = [];
    const finds = () => {
      asked.push(state());
      found.push(gsap.utils.toArray('.box').length);
      return found.at(-1)! > 0;
    };
    const shows = (opacity: number, breaks: boolean) => () => {
      write(opacity);
      return breaks ? catching(act) : still();
    };
    const setup = (): GsapHooks<any, any> => ({
      render() {},
      rest: () => [['.box', { opacity: 0.2 }]],
      take: shows(0.7, kind === 'update()' || kind === 'stepCount()'),
      takeout: shows(0.4, kind === 'hold()'),
      step: shows(0.9, false),
      hold: () => (finds() ? 10_000 : 1),
      stepCount: () => {
        const count = finds() ? 2 : 1;
        if (kind === 'stepCount() after stepCount()') act();
        return count;
      },
      update: () => (finds() ? { in: shows(0.9, false) } : undefined),
    });
    // Distinct times, so the seek orders cross the actions.
    expect(
      await drawnBy(setup, schedule, [50, 750, 1800, 2500], { stepCount })
    ).toEqual(same([0.7, 0.7, frame, frame]));
    expect(new Set(found)).toEqual(new Set([1]));
    expect(new Set(asked)).toEqual(new Set(['--']));
  });
});

test("a getter of the graphic's reset, after a setter of the takeout caught", async () => {
  // Core reads the reset before userHook(): a getter that finds its target
  // with a selector must not run in the scope the takeout's catch left.
  const setup = (): GsapHooks<any, any> => {
    const box = makeBox();
    const target = {
      value: 0,
      set to(now: number) {
        this.value = now;
        if (now) ways['a function in a context'].act();
      },
      get to() {
        return this.value;
      },
    };
    return {
      render() {},
      get reset() {
        const found = gsap.utils.toArray('.box').length;
        return () => gsap.set(box, { opacity: found ? 0.2 : 0.8 });
      },
      take: () => {
        gsap.set(box, { opacity: 0.7 });
        return gsap.timeline().to({}, { duration: 0.1 });
      },
      takeout: () =>
        gsap
          .timeline()
          .to(target, { to: 1, duration: 0.1 })
          .to({}, { duration: 0.3 }),
    };
  };
  const drawn = await drawnBy(setup, [play(0), stop(1000)], [1200, 1600, 2000]);
  expect(drawn).toEqual(same(drawn.direct));
  expect(drawn.direct.slice(1)).toEqual([0.2, 0.2]);
});

// What the docs tell: only the end of the hook puts GSAP back.
test('the same hook, after its own catch, writes nothing', async () => {
  const setup = (): GsapHooks<any, any> => ({
    render() {},
    rest: () => [['.box', { opacity: 0.2 }]],
    take: () => {
      ways['a setter'].act();
      write(0.7);
      return still();
    },
    takeout: still,
  });
  expect(await drawnBy(setup, [play(0)], [500])).toEqual(same([0.2]));
});

test.each(names)('rest() catches at load: %s', async (way) => {
  const box = makeBox();
  const graphic = element(() => ({
    render() {},
    rest: () => {
      ways[way].act();
      return [[box, { opacity: 0.2 }]];
    },
    takeout: still,
  }));
  expect((await loadExport(graphic))?.statusCode ?? 200).toBe(200);
  expect(box.style.opacity).toBe('0.2');
});

describe('answers', () => {
  const failing = (error: () => Error) => () => ({
    render() {},
    rest: () => [['.box', { opacity: 0.2 }]] as never,
    take: () => (write(0.7), still()),
    update: () => ({
      in: () => {
        ways['a setter in a context'].act();
        throw error();
      },
    }),
    takeout: still,
  });
  const schedule = [play(0), update('B', 1000)];

  test('a refusal after a catch is still a refusal', async () => {
    const setup = failing(() => new UnsupportedError('no'));
    expect(await drawnBy(setup, schedule, [500, 1900])).toEqual(
      same([0.7, '400 no'])
    );
  });

  test('an error after a catch still fails the frame', async () => {
    const graphic = await exported(
      failing(() => new Error('late')),
      schedule
    );
    for (const time of [1900, 500, 1900]) {
      const drawn = await seek(graphic, time);
      if (time === 500) expect(drawn).toBe(0.7);
      else expect(drawn).toBe('500 late');
      expect(state()).toBe('--');
    }
  });
});

describe('what a call finds is put back after it', () => {
  const { around, hook } = timelineParts;
  const throws = () => {
    ways['a setter in a context'].act();
    throw new Error('out of it');
  };

  test('a pass inside a context of the host, inside another call', () => {
    const outer = gsap.context(() => {});
    const seen: unknown[] = [];
    const now = () => seen.push([reverting(), gsap.context()]);
    around!(() => {
      outer.add(() => {
        around!(() => {
          hook!(now);
          hook!(ways['a setter in a context'].act);
          now();
          caught(() => hook!(throws));
          now();
          hook!(() => void now());
        });
        now();
      });
    });
    expect(seen).toEqual(Array(5).fill([false, outer]));
  });

  // GSAP keeps the config of a revert() as its flag, and reads it.
  test('the config of a revert() of the host it is called in', () => {
    const flag = () =>
      (gsap.core as unknown as { reverting(): unknown }).reverting();
    const config = { kill: false };
    const seen: unknown[] = [];
    let armed = false;
    const target = {
      get value() {
        return 0;
      },
      set value(_: number) {
        if (!armed) return;
        armed = false;
        seen.push(flag());
        hook!(() => {
          ways['a setter'].act();
          seen.push(flag());
        });
        seen.push(flag());
      },
    };
    const tween = gsap.to(target, { value: 1, duration: 1, paused: true });
    tween.progress(0.5);
    armed = true;
    tween.revert(config as never);
    const [before, left, after] = seen;
    expect(before).toBe(config);
    expect(left).toBeTruthy();
    expect(left).not.toBe(config);
    expect(after).toBe(config);
  });

  test('the pass around another goes on with its own', () => {
    const outer = gsap.context(() => {});
    around!(() => {
      outer.add(() => around!(() => hook!(() => {})));
      ways['a setter in a context'].act();
      hook!(() => expect(state()).toBe('--'));
      expect(state()).toBe('--');
    });
  });
});

describe('GSAP runs no frame for it', () => {
  // Tweens: a gsap.set() of a graphic's own waits while the root is paused.
  const to = (opacity: number) =>
    gsap.timeline().to('.box', { opacity, duration: 0.1 });
  const setup = (act: () => void) => (): GsapHooks<any, any> => ({
    render: act,
    rest: () => (act(), [['.box', { opacity: 0.2 }]]),
    take: last(() => to(0.7), act),
    update: () => ({ in: last(() => to(0.9), act) }),
    takeout: () => (act(), still()),
  });
  const schedule = [play(0), update('B', 1000), stop(2000)];
  const seeks = [1500, 500, 1500, 2500, 1500];
  const pages: Record<string, () => void> = {
    awake: () => {},
    asleep: () => {
      ticker.sleep();
      idle();
    },
    'with the root paused': () => void root.pause(),
  };
  afterEach(() => void root.resume());

  test.each(Object.keys(pages))('on a page %s', async (page) => {
    const count = async (act: () => void) => {
      const graphic = await exported(setup(act), schedule);
      const counted: unknown[] = [];
      const add = vi.spyOn(ticker, 'add');
      for (const time of seeks) {
        ticker.wake();
        tick();
        pages[page]!();
        add.mockClear();
        const before = { frame: ticker.frame, listeners: listeners() };
        const drawn = await seek(graphic, time);
        counted.push([
          drawn,
          ticker.frame - before.frame,
          listeners() - before.listeners,
          add.mock.calls.length,
        ]);
      }
      add.mockRestore();
      await graphic.dispose({});
      root.resume();
      return counted;
    };
    const whole = await count(() => {});
    expect(await count(ways['a setter in a context'].act)).toEqual(whole);
    // The frame drawn, the frames GSAP ran and the listeners left. Asleep,
    // the first call the graphic makes of GSAP wakes it, which runs one.
    const frames = page === 'asleep' ? 1 : 0;
    expect(whole.map((seen) => (seen as unknown[]).slice(0, 3))).toEqual(
      [0.9, 0.7, 0.9, 0.2, 0.9].map((drawn) => [drawn, frames, 0])
    );
  });

  test.each(Object.keys(pages))('nor by hook() alone, %s', (page) => {
    const { around, hook } = timelineParts;
    const act = ways['a setter in a context'].act;
    pages[page]!();
    around!(() => {
      const add = vi.spyOn(ticker, 'add');
      const wake = vi.spyOn(ticker, 'wake');
      const request = vi.fn(() => 0);
      vi.stubGlobal('requestAnimationFrame', request);
      const before = { frame: ticker.frame, listeners: listeners() };
      try {
        for (let i = 0; i < 5; i++) hook!(act);
        hook!(() => {});
      } finally {
        vi.stubGlobal('requestAnimationFrame', () => 0);
      }
      expect(state()).toBe('--');
      expect({
        added: add.mock.calls.length,
        woken: wake.mock.calls.length,
        requested: request.mock.calls.length,
        frames: ticker.frame - before.frame,
        listeners: listeners() - before.listeners,
      }).toEqual({ added: 0, woken: 0, requested: 0, frames: 0, listeners: 0 });
    });
  });
});

// Item 381: real time has no repair. Its hooks are called as they are.
test('real time: a hook finds what the one before left', async () => {
  makeBox();
  const seen: string[] = [];
  const graphic = element(() => ({
    render() {
      seen.push(`render ${state()}`);
      ways['a setter'].act();
    },
    reset: () => void seen.push(`reset ${state()}`),
    takeout: still,
  }));
  await graphic.load({ renderType: 'realtime', renderCharacteristics: {} });
  expect(seen).toEqual(['reset --', 'render --', 'reset R-']);
  await graphic.dispose({});
  clear();
});
