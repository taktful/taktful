import { defineGraphic, gdd, type GraphicDescriptor } from '@taktful/schema';
import {
  fromTo,
  set,
  timeline,
  to,
  type Animation,
  type Clock,
  type Program,
  TempoError,
} from '@taktful/tempo';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import {
  type Graphic,
  type GraphicController,
  UnsupportedError,
  type ScheduledAction,
} from '@taktful/core';
import {
  createTempoGraphic as createCounting,
  getCounts,
  resetCounts,
} from './support/onair.ts';
import {
  type TempoHooks,
  type TempoOptions,
  type TempoProbe,
} from '../src/tempo.ts';
import { seekAnswers } from './support/answers.ts';

/** Every graphic a test made, disposed after it. */
const graphics: GraphicController<any, any>[] = [];
/** The counting createTempoGraphic, with the graphic kept in `graphics`. */
function createTempoGraphic<
  D extends GraphicDescriptor,
  P = undefined,
  H = unknown,
>(
  host: HTMLElement,
  descriptor: D,
  options: TempoOptions<D, P, H>
): GraphicController<D, Animation> {
  const graphic = createCounting(host, descriptor, options);
  graphics.push(graphic);
  return graphic;
}

// A live-equals-export test draws every live frame four ways in non-real
// time, each time on a fresh graphic once. The tests that take this limit
// (the fuzzes set their own) take up to 4 s each alone at a load average of
// 6 to 7, yet one ran past 30 s in a full run at 10 to 20, when a worker can
// stall for seconds. The limit only catches a hang, so it leaves room.
vi.setConfig({ testTimeout: 120_000 });

/** Lets promise continuations and posted work run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A clock the test moves: frames on a 20 ms grid, timers at their own
 * times (before a frame at the same time), the window ended right after
 * each frame, and promise continuations run between.
 *
 * With `lateTimers`, a timer runs as setTimeout may: after the frame that
 * covers its time, not at it. `advance(to, painted, { holdWindow: true })`
 * leaves the window of the last frame open (as a page whose task after the
 * paint has not run yet), so an action can be delivered inside it;
 * `endWindow()` ends it.
 */
/**
 * Per clock manualClock() made, a function that moves it on by `ms` at
 * once, with no frame or timer: as a task that long would.
 */
const stalls = new WeakMap<Clock, (ms: number) => void>();

function manualClock({ lateTimers = false } = {}) {
  let now = 0;
  const frames = new Set<(t: number) => void>();
  let timers: { at: number; cb: () => void }[] = [];
  let afterFrame: (() => void)[] = [];
  const clock: Clock = {
    now: () => now,
    frame(cb) {
      frames.add(cb);
      return () => frames.delete(cb);
    },
    timeout(at, cb) {
      const timer = { at, cb };
      timers.push(timer);
      return () => {
        timers = timers.filter((t) => t !== timer);
      };
    },
    afterFrame(cb) {
      afterFrame.push(cb);
    },
  };
  stalls.set(clock, (ms) => (now += ms));
  const endWindow = () => {
    const ends = afterFrame;
    afterFrame = [];
    for (const cb of ends) cb();
  };
  const runTimers = async () => {
    const due = timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at);
    timers = timers.filter((t) => t.at > now);
    for (const t of due) {
      t.cb();
      await flush();
    }
  };
  return {
    clock,
    get now() {
      return now;
    },
    endWindow,
    /** Move to `to`, calling `painted(t)` after each frame, as it is painted. */
    async advance(
      to: number,
      painted?: (t: number) => void,
      { holdWindow = false } = {}
    ) {
      // What was called before runs at the time it was called.
      await flush();
      let held = false;
      for (;;) {
        const frame = Math.floor(now / 20) * 20 + 20;
        const timer = Math.min(...timers.map((t) => t.at));
        const next = lateTimers ? frame : Math.min(frame, Math.max(timer, now));
        if (next > to) break;
        now = next;
        if (!lateTimers) await runTimers();
        if (now === frame) {
          for (const cb of [...frames]) cb(now);
          // A hook may have advanced the wall clock in this frame's
          // drain. The frame still shows the time given to its callback.
          painted?.(frame);
          const last = Math.floor(now / 20) * 20 + 20 > to;
          if (holdWindow && last) held = true;
          else endWindow();
        }
        await flush();
        if (lateTimers && !held) await runTimers();
      }
      now = to;
      await flush();
    },
  };
}

const descriptorOf = (stepCount: number) =>
  defineGraphic({
    id: 'tempo-test',
    name: 'tempo test',
    stepCount,
    supportsNonRealTime: true,
    schema: gdd.object({
      text: gdd.singleLine({ default: 'Hello' }),
      mode: gdd.singleLine({ default: 'a' }),
      hold: gdd.durationMs({ default: 1000 }),
    }),
    customActions: [
      { id: 'flash', name: 'Flash', schema: null },
      { id: 'nothing', name: 'Nothing', schema: null },
    ],
  });

/**
 * A graphic of a box and a label: the take fades the box in over 500 ms,
 * the takeout out over 400 ms (from wherever it is), a new text swaps the
 * label in place (out 200, in 300), a new mode retakes, and `flash` scales.
 */
function makeGraphic(
  options: {
    whileAnimating?: 'wait';
    stepCount?: number;
    loop?: boolean;
    renderType?: 'realtime' | 'non-realtime';
    lateTimers?: boolean;
    /** More render characteristics (`v_tempoCheckpoints`, `v_tempoProbe`). */
    characteristics?: Record<string, unknown>;
    hooks?: (
      box: HTMLDivElement,
      graphic: Graphic<ReturnType<typeof descriptorOf>>
    ) => Partial<TempoHooks<ReturnType<typeof descriptorOf>>>;
  } = {}
) {
  const host = document.createElement('div');
  document.body.append(host);
  const clock = manualClock({ lateTimers: options.lateTimers });
  let box!: HTMLDivElement;
  let label!: HTMLSpanElement;
  const markers: string[] = [];
  const graphic: GraphicController<
    ReturnType<typeof descriptorOf>,
    any
  > = createTempoGraphic(host, descriptorOf(options.stepCount ?? 1), {
    ...{ whileAnimating: options.whileAnimating },
    url: 'https://renderer.example/tempo-test.mjs',
    setup(g) {
      box = document.createElement('div');
      label = document.createElement('span');
      box.append(label);
      g.stage.append(box);
      return {
        render(data) {
          label.textContent = data.text;
        },
        take(_step, data) {
          if (!data.text) throw new UnsupportedError('No text to show');
          return timeline()
            .fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 500, ease: 'linear' }
            )
            .marker('in');
        },
        takeout: () =>
          timeline().to(box, { opacity: 0, duration: 400, ease: 'linear' }),
        update: (prev, next) =>
          prev.mode === next.mode
            ? {
                // From values given: happy-dom computes no opacity in
                // a shadow root, so there is nothing to capture.
                out: () =>
                  fromTo(
                    label,
                    { opacity: 1 },
                    { opacity: 0, duration: 200, ease: 'linear' }
                  ),
                in: () =>
                  fromTo(
                    label,
                    { opacity: 0 },
                    { opacity: 1, duration: 300, ease: 'linear' }
                  ),
              }
            : undefined,
        hold: (data) => data.hold,
        whileOnAir: options.loop
          ? () =>
              to(box, {
                x: 100,
                duration: 1000,
                ease: 'linear',
                iterations: Infinity,
              })
          : undefined,
        marker: (m) => void markers.push(`${m.name}@${m.time}`),
        actions: {
          flash: () => to(box, { scale: 2, duration: 100, ease: 'linear' }),
          nothing: () => undefined,
        },
        ...options.hooks?.(box, g),
      };
    },
  });
  const loaded = graphic.load({
    renderType: options.renderType ?? 'realtime',
    renderCharacteristics: {
      v_clock: clock.clock,
      ...options.characteristics,
    } as never,
  });
  // Every element on the stage: its attributes, inline declarations as a
  // sorted set (their order follows the write history), and text.
  const styles = () =>
    [...graphic.stage.querySelectorAll('*')]
      .map((el) => {
        const attributes = [...el.attributes]
          .filter((a) => a.name !== 'style')
          .map((a) => `${a.name}=${a.value}`)
          .sort()
          .join(' ');
        const style = el.hasAttribute('style')
          ? (el.getAttribute('style') ?? '')
              .split(';')
              .map((d) => d.trim())
              .filter(Boolean)
              .sort()
              .join('; ')
          : '-';
        const text = el.children.length ? '' : el.textContent;
        return `${el.tagName.toLowerCase()}[${attributes}]{${style}}${text}`;
      })
      .join('|');
  return {
    graphic,
    clock,
    loaded,
    markers,
    styles,
    get box() {
      return box;
    },
    get label() {
      return label;
    },
    host,
  };
}

const hosts: HTMLElement[] = [];
// A limit with room, as the harness's copy of this hook has: it ran past the
// default 10 s in full runs at a load average of 30 and more, though a
// dispose that hangs is let go after a second.
afterEach(async () => {
  // Disposed, so the stage watch's MutationObserver is disconnected:
  // happy-dom keeps every connected observer on its window, and with it the
  // graphic. A dispose that waits on a clock no one moves is let go.
  await Promise.all(
    graphics
      .splice(0)
      .map((g) =>
        Promise.race([
          g.dispose().catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 1000)),
        ])
      )
  );
  for (const host of hosts.splice(0)) host.remove();
  // A task of its own: V8 keeps the target of every WeakRef made or
  // dereferenced until the task ends (happy-dom's query caches, at each
  // styles(), and its computed styles), and a non-real-time test may run
  // on promises alone, so without this the fuzz tests one after another
  // keep every stage they made: the file needed more than 1536 MB.
  await new Promise((resolve) => setTimeout(resolve, 0));
}, 60_000);

type Action = [
  at: number,
  call: (g: GraphicController<any, any>) => unknown,
  /** Delivered inside the window of the frame before `at`, left open. */
  options?: { inWindow?: boolean },
];

/**
 * Live, then the same actions as a schedule: frames must be equal. Each
 * action must answer 200 unless `statuses` says otherwise (a refusal live
 * is compared with export too). Non-real time draws the times forward,
 * backward and shuffled, each order on a graphic of its own, and each time
 * as the first seek of a fresh graphic.
 */
async function liveEqualsExport(
  actions: Action[],
  end: number,
  options: Parameters<typeof makeGraphic>[0] & { statuses?: number[] } = {}
) {
  const { statuses, ...graphicOptions } = options;
  const live = makeGraphic(graphicOptions);
  hosts.push(live.host);
  await live.loaded;
  const frames: [number, string][] = [];
  const painted = (t: number) => frames.push([t, live.styles()]);
  const schedule: ScheduledAction[] = [];
  const calls: Promise<unknown>[] = [];
  for (const [at, call, { inWindow = false } = {}] of actions) {
    await live.clock.advance(at, painted, { holdWindow: inWindow });
    const before = schedule.length;
    const recorder = new Proxy(live.graphic, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        return (params: object = {}) => {
          if (typeof key === 'string' && key.endsWith('Action')) {
            schedule.push({
              timestamp: at,
              action: { type: key, params },
            } as ScheduledAction);
          }
          return value.call(target, params);
        };
      },
    });
    calls.push(Promise.resolve(call(recorder)));
    expect(schedule.length).toBe(before + 1);
    // Microtasks only while the window is open, then it ends.
    if (inWindow) {
      for (let i = 0; i < 50; i++) await Promise.resolve();
      live.clock.endWindow();
    }
    await flush();
  }
  await live.clock.advance(end, painted);
  const results = await Promise.all(calls);
  // As expected: a refusal in both where none was meant would compare
  // nothing.
  expect(
    results.map((result) => (result as { statusCode: number }).statusCode)
  ).toEqual(statuses ?? actions.map(() => 200));
  const answers = seekAnswers(results, schedule);

  // Every export graphic hands its drops here; none is expected.
  const drops: unknown[] = [];
  /** The candidates after the load in the plan, as the probe has them. */
  let candidates = 0;
  const exported = async (checkpoints?: 'check') => {
    const nrt = makeGraphic({
      ...graphicOptions,
      renderType: 'non-realtime',
      characteristics: {
        ...graphicOptions.characteristics,
        ...(checkpoints && { v_tempoCheckpoints: checkpoints }),
        v_tempoProbe: (made: TempoProbe) => {
          if (made.dropped) drops.push(made.dropped);
          if (made.candidates !== undefined) candidates = made.candidates;
        },
      },
    });
    hosts.push(nrt.host);
    await nrt.loaded;
    await nrt.graphic.setActionsSchedule({ schedule });
    return async (t: number) => {
      const answer = await nrt.graphic.goToTime({ timestamp: t });
      expect(answer, `goToTime(${t})`).toEqual(answers(t, answer));
      return nrt.styles();
    };
  };
  const orders: [string, [number, string][]][] = [
    ['forward', frames],
    ['backward', [...frames].reverse()],
    [
      'shuffled',
      frames
        .map((f, i) => [f, (i * 7919) % 31] as const)
        .sort((a, b) => a[1] - b[1])
        .map(([f]) => f),
    ],
  ];
  for (const [order, list] of orders) {
    const frameAt = await exported();
    for (const [t, expected] of list) {
      expect(await frameAt(t), `${t} ${order}`).toBe(expected);
    }
  }
  // The test mode: built from the load, the candidates checked as the
  // build passes them, the stage watched.
  const checked = await exported('check');
  for (const [t, expected] of orders[2]![1]) {
    expect(await checked(t), `${t} shuffled, checking`).toBe(expected);
  }
  for (const [t, expected] of frames) {
    const frameAt = await exported();
    expect(await frameAt(t), `${t}, the first seek`).toBe(expected);
    hosts.pop()!.remove();
  }
  expect(drops, 'drops').toEqual([]);
  return { live, frames, results, candidates };
}

describe('tempo, real time', () => {
  test('a take, and the rest state exactly at the takeout end', async () => {
    const g = makeGraphic();
    hosts.push(g.host);
    await g.loaded;
    const play = g.graphic.playAction({});
    // The page shows the last frame, at 240.
    await g.clock.advance(250);
    expect(Number(g.box.style.opacity)).toBeCloseTo(0.48, 5);
    await g.clock.advance(1010);
    expect(await play).toEqual({ statusCode: 200, currentStep: 0 });
    const stop = g.graphic.stopAction({});
    // The takeout from 1010 to 1410: at 1400 still going, after it reset.
    await g.clock.advance(1400);
    expect(Number(g.box.style.opacity)).toBeCloseTo(0.025, 5);
    await g.clock.advance(1420);
    expect(g.box.getAttribute('style')).toBe(null);
    expect(await stop).toEqual({ statusCode: 200 });
  });

  test('a newer action finishes the running take at its own time', async () => {
    const g = makeGraphic();
    hosts.push(g.host);
    await g.loaded;
    const play = g.graphic.playAction({});
    await g.clock.advance(110);
    const stop = g.graphic.stopAction({});
    // The take finished at 110 (opacity 1), the takeout from there: at
    // the frame at 300, 190 ms into it.
    await g.clock.advance(310);
    expect(Number(g.box.style.opacity)).toBeCloseTo(0.525, 5);
    expect(await play).toMatchObject({ statusCode: 200 });
    await g.clock.advance(600);
    expect(await stop).toEqual({ statusCode: 200 });
  });

  test("an update's second half starts exactly at the first half's end", async () => {
    const g = makeGraphic();
    hosts.push(g.host);
    await g.loaded;
    await g.graphic.playAction({ skipAnimation: true });
    const update = g.graphic.updateAction({ data: { text: 'New' } });
    // Out 0 → 200, then the render and `in` over 300 from exactly 200.
    await g.clock.advance(100);
    expect(g.label.textContent).toBe('Hello');
    expect(Number(g.label.style.opacity)).toBeCloseTo(0.5, 5);
    await g.clock.advance(260);
    expect(g.label.textContent).toBe('New');
    expect(Number(g.label.style.opacity)).toBeCloseTo(0.2, 5);
    await g.clock.advance(600);
    expect(await update).toEqual({ statusCode: 200 });
  });

  test('a retake: the take at the takeout end, after the reset', async () => {
    const g = makeGraphic();
    hosts.push(g.host);
    await g.loaded;
    await g.graphic.playAction({ skipAnimation: true });
    const update = g.graphic.updateAction({ data: { mode: 'b', text: 'B' } });
    await g.clock.advance(380);
    expect(g.label.textContent).toBe('Hello');
    // Takeout 0 → 400, then the take from 400: at 500, 0.2.
    await g.clock.advance(500);
    expect(g.label.textContent).toBe('B');
    expect(Number(g.box.style.opacity)).toBeCloseTo(0.2, 5);
    await g.clock.advance(1000);
    expect(await update).toEqual({ statusCode: 200 });
  });

  test('a bind error refuses the action and changes nothing', async () => {
    const g = makeGraphic({
      hooks: () => ({ take: () => to(null, { opacity: 1 }) }),
    });
    hosts.push(g.host);
    await g.loaded;
    const result = (await g.graphic.playAction({})) as { statusCode: number };
    expect(result.statusCode).toBe(400);
    expect(g.graphic.onAir).toBe(false);
    expect(g.box.getAttribute('style')).toBe(null);
  });

  test('a render that writes an animated channel is put back', async () => {
    const g = makeGraphic({
      hooks: (box) => ({
        render() {
          box.style.setProperty('opacity', '0.3');
        },
      }),
    });
    hosts.push(g.host);
    await g.loaded;
    await g.graphic.playAction({ skipAnimation: true });
    // Rendered again with the box on air: update() puts its opacity back.
    await g.graphic.updateAction({ data: { mode: 'b' }, skipAnimation: true });
    expect(g.box.style.opacity).toBe('1');
  });

  test('the loop: placed at the take, released at the takeout end, placed again after an in-place render', async () => {
    const g = makeGraphic({ loop: true });
    hosts.push(g.host);
    await g.loaded;
    void g.graphic.playAction({});
    await g.clock.advance(500);
    expect(g.box.style.translate).toBe('50px 0px');
    void g.graphic.updateAction({ data: { text: 'New' } });
    // The render at 700 places the loop again from 0.
    await g.clock.advance(800);
    expect(g.box.style.translate).toBe('10px 0px');
    void g.graphic.stopAction({});
    await g.clock.advance(1300);
    expect(g.box.getAttribute('style')).toBe(null);
  });

  test('markers are dispatched live', async () => {
    const g = makeGraphic();
    hosts.push(g.host);
    await g.loaded;
    void g.graphic.playAction({});
    await g.clock.advance(600);
    expect(g.markers).toEqual(['in@500']);
  });

  test('a prepare that resolves after the first half: the second half at the command time', async () => {
    let release!: () => void;
    const g = makeGraphic({
      hooks: () => ({
        prepare: (data) =>
          data.text === 'Slow'
            ? new Promise<void>((resolve) => (release = resolve))
            : undefined,
      }),
    });
    hosts.push(g.host);
    await g.loaded;
    await g.graphic.playAction({ skipAnimation: true });
    const update = g.graphic.updateAction({ data: { text: 'Slow' } });
    await g.clock.advance(510);
    expect(g.label.textContent).toBe('Hello');
    release();
    await flush();
    await g.clock.advance(660);
    expect(g.label.textContent).toBe('Slow');
    expect(Number(g.label.style.opacity)).toBeCloseTo(0.5, 5);
    await g.clock.advance(900);
    expect(await update).toEqual({ statusCode: 200 });
  });

  describe('stepCount 0', () => {
    test('out by itself at the deadline: the take end plus the hold', async () => {
      const g = makeGraphic({ stepCount: 0 });
      hosts.push(g.host);
      await g.loaded;
      void g.graphic.playAction({});
      // Take 0 → 500, deadline 1500, takeout 1500 → 1900.
      await g.clock.advance(1500);
      expect(g.box.style.opacity).toBe('1');
      await g.clock.advance(1700);
      expect(Number(g.box.style.opacity)).toBeCloseTo(0.5, 5);
      await g.clock.advance(1920);
      expect(g.box.getAttribute('style')).toBe(null);
      expect(g.graphic.onAir).toBe(false);
    });

    test('an update running past the deadline: out at its end, never before', async () => {
      const g = makeGraphic({ stepCount: 0 });
      hosts.push(g.host);
      await g.loaded;
      void g.graphic.playAction({});
      await g.clock.advance(1300);
      void g.graphic.updateAction({ data: { text: 'New' } });
      // The update runs 1300 → 1800; the takeout from 1800.
      await g.clock.advance(1800);
      expect(g.box.style.opacity).toBe('1');
      await g.clock.advance(2000);
      expect(Number(g.box.style.opacity)).toBeCloseTo(0.5, 5);
    });

    test('played again on air: the take exactly at the takeout end', async () => {
      const g = makeGraphic({ stepCount: 0 });
      hosts.push(g.host);
      await g.loaded;
      await g.graphic.playAction({ skipAnimation: true });
      void g.graphic.playAction({});
      // Takeout 0 → 400, take 400 → 900.
      await g.clock.advance(300);
      expect(Number(g.box.style.opacity)).toBeCloseTo(0.25, 5);
      await g.clock.advance(500);
      expect(Number(g.box.style.opacity)).toBeCloseTo(0.2, 5);
    });
  });
});

describe('tempo, live equals export', () => {
  test('take, update in place, a superseded update, a retake, takeout, a superseded takeout', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [1730, (g) => g.updateAction({ data: { text: 'Two' } })],
        [1850, (g) => g.updateAction({ data: { text: 'Three' } })],
        [2610, (g) => g.updateAction({ data: { mode: 'b', text: 'Four' } })],
        [3990, (g) => g.customAction({ id: 'flash', payload: null })],
        [4510, (g) => g.stopAction({})],
        [4710, (g) => g.playAction({})],
        [5530, (g) => g.stopAction({ skipAnimation: true })],
        [5810, (g) => g.updateAction({ data: { text: 'Off air' } })],
      ],
      6500
    );
  });

  test('the loop, placed again by an in-place render and released at the takeout end', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2350, (g) => g.updateAction({ data: { text: 'Two' } })],
        [3330, (g) => g.stopAction({})],
      ],
      4000,
      { loop: true }
    );
  });

  test('stepCount 0: the auto-out, one waiting for an update, and a play again on air', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [3010, (g) => g.playAction({})],
        [4710, (g) => g.updateAction({ data: { text: 'Two' } })],
        [6810, (g) => g.playAction({})],
        [7010, (g) => g.playAction({})],
      ],
      10_000,
      { stepCount: 0 }
    );
  });
});

describe('tempo, live equals export: a takeout from a captured keyword (issue 1, item 24)', () => {
  test('a to() takeout over clip-path none starts from its stand-in, stopped at rest and during the take', async () => {
    // The take wipes in and lets go at its end, so clip-path is back to
    // none at rest; the takeout's to() captures none and starts from its
    // stand-in. A stop during the take finishes the take first, so that
    // takeout starts from none too.
    const hooks = (box: HTMLDivElement) => {
      box.style.clipPath = 'none';
      return {
        take: () =>
          fromTo(
            box,
            { clipPath: 'inset(0% 100% 0% 0%)' },
            {
              clipPath: 'inset(0% 0% 0% 0%)',
              duration: 500,
              ease: 'linear',
              fill: 'backwards',
            }
          ),
        takeout: () =>
          to(box, {
            clipPath: {
              to: 'inset(0% 0% 0% 100%)',
              captured: { none: 'inset(0% 0% 0% 0%)' },
            },
            duration: 400,
            ease: 'linear',
          }),
      };
    };
    // The off-air update gives the retake new data, so the export replays
    // the retake from a checkpoint.
    const { frames, candidates } = await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2010, (g) => g.stopAction({})],
        [2610, (g) => g.updateAction({ data: { text: 'Two' } })],
        [3010, (g) => g.playAction({})],
        [3210, (g) => g.stopAction({})],
      ],
      4000,
      { hooks }
    );
    expect(candidates).toBeGreaterThan(0);
    const at = (t: number) => frames.find(([f]) => f === t)![1];
    // At rest between the take and the stop: the baseline.
    expect(at(1800)).toContain('clip-path: none');
    // 210 ms into each takeout, from the stand-in.
    expect(at(2220)).toContain('clip-path: inset(0% 0% 0% 52.5%)');
    expect(at(3420)).toContain('clip-path: inset(0% 0% 0% 52.5%)');
  });
});

describe('tempo, live equals export: every entry point outside the window', () => {
  test('a stop delivered inside a frame window starts its takeout at its own time', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [710, (g) => g.stopAction({}), { inWindow: true }],
      ],
      1200
    );
  });

  test('a custom action delivered inside a frame window starts at its own time', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({ skipAnimation: true })],
        [
          25,
          (g) => g.customAction({ id: 'flash', payload: null }),
          {
            inWindow: true,
          },
        ],
      ],
      300
    );
  });

  test('an update and a retake delivered inside frame windows', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [
          1210,
          (g) => g.updateAction({ data: { text: 'Two' } }),
          {
            inWindow: true,
          },
        ],
        [
          1310,
          (g) => g.updateAction({ data: { mode: 'b' } }),
          {
            inWindow: true,
          },
        ],
        [2010, (g) => g.playAction({}), { inWindow: true }],
      ],
      3000,
      { loop: true }
    );
  });
});

describe('tempo, live equals export: a hook reads the page at its own time', () => {
  /** A custom action whose end depends on the box's opacity when built. */
  const readsOpacity = (box: HTMLDivElement) => ({
    actions: {
      flash: () =>
        fromTo(
          box,
          { x: 0 },
          { x: Number(box.style.opacity) * 100, duration: 100, ease: 'linear' }
        ),
      nothing: () => undefined,
    },
  });

  test('a custom action between frames', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [250, (g) => g.customAction({ id: 'flash', payload: null })],
      ],
      700,
      { hooks: readsOpacity }
    );
  });

  test('a custom action long after the take (and a first seek past it)', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [750, (g) => g.customAction({ id: 'flash', payload: null })],
      ],
      1000,
      { hooks: readsOpacity }
    );
  });

  test("a custom action reading a loop's translation", async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [715, (g) => g.customAction({ id: 'flash', payload: null })],
      ],
      1000,
      {
        loop: true,
        hooks: (box) => ({
          actions: {
            flash: () =>
              fromTo(
                box,
                {
                  opacity: (Number.parseFloat(box.style.translate) || 0) / 100,
                },
                { opacity: 1, duration: 100, ease: 'linear' }
              ),
            nothing: () => undefined,
          },
        }),
      }
    );
  });

  test('whileOnAir() reading what the take wrote', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [1010, (g) => g.stopAction({})],
      ],
      1600,
      {
        hooks: (box) => ({
          take: () =>
            fromTo(
              box,
              { opacity: 0.5 },
              { opacity: 1, duration: 500, ease: 'linear' }
            ),
          whileOnAir: () =>
            to(box, {
              x: Number(box.style.opacity) * 100,
              duration: 1000,
              ease: 'linear',
              iterations: Infinity,
            }),
        }),
      }
    );
  });
});

// Issue 1: a stop during a whileOnAir animation that starts after the take,
// a 550 ms takeout, frames past its end.
describe('tempo, live equals export: a stop during a whileOnAir that starts after the take', () => {
  test('the swap stopped as it runs, the takeout to its end and past it', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [1110, (g) => g.stopAction({})],
      ],
      1800,
      { hooks: swapHooks }
    );
  });
});

describe('tempo, live equals export: actions at one time keep their order', () => {
  test('off air, two updates and a play at one time, with a render that replaces the animated element', async () => {
    await liveEqualsExport(
      [
        [710, (g) => g.updateAction({ data: { text: 'Two' } })],
        [710, (g) => g.updateAction({ data: { text: 'Three' } })],
        [710, (g) => g.playAction({})],
      ],
      1400,
      {
        hooks: (box) => ({
          render(data) {
            box.innerHTML = `<span>${data.text}</span>`;
          },
          take: () =>
            fromTo(
              box.firstElementChild!,
              { opacity: 0 },
              { opacity: 1, duration: 500, ease: 'linear' }
            ),
        }),
      }
    );
  });

  test("a retake renders its data once, after the takeout's rest state", async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [1010, (g) => g.updateAction({ data: { mode: 'b', text: 'B' } })],
      ],
      2200,
      {
        hooks: (box) => ({
          render(data) {
            box.firstElementChild!.textContent = data.text;
            box.dataset.opacity = box.style.opacity || 'none';
          },
        }),
      }
    );
  });
});

test('the take and an update mark the content until the takeout ends, also on a rewind (issue 1, items 55, 185 and 166)', async () => {
  const exported = await scheduled(
    [
      at(10, 'playAction'),
      at(100, 'updateAction', { data: { text: 'B' } }),
      at(200, 'stopAction'),
      at(700, 'playAction'),
    ],
    {
      hooks: (box) => ({
        take: (_, data) => set(box, { 'attr:data-source': data.text }),
        takeout: () =>
          fromTo(box, { opacity: 1 }, { opacity: 0, duration: 400 }),
        update: (_, next) => ({
          in: () => set(box, { 'attr:data-source': next.text }),
        }),
      }),
    }
  );
  const source = async (timestamp: number) => {
    expect(await exported.graphic.goToTime({ timestamp })).toMatchObject({
      statusCode: 200,
    });
    return exported.box.dataset.source;
  };
  expect(await source(50)).toBe('Hello');
  expect(await source(150)).toBe('B');
  expect(await source(590)).toBe('B');
  expect(await source(600)).toBeUndefined();
  expect(await source(710)).toBe('B');
  expect(await source(50)).toBe('Hello');
});

describe('tempo, live equals export: the loop', () => {
  test('a finite whileOnAir() is let go of when an update places it again', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [750, (g) => g.updateAction({ data: { text: 'New' } })],
      ],
      1400,
      {
        hooks: (box) => ({
          whileOnAir: () => to(box, { y: 100, duration: 1000, ease: 'linear' }),
        }),
      }
    );
  });
});

describe('tempo, live equals export: a loop that takes long to build (issue 1, item 109)', () => {
  // whileOnAir() takes 100 ms live: the loop starts at the take's time all
  // the same, as export draws it, not 100 ms later.
  const slowLoop: NonNullable<Parameters<typeof makeGraphic>[0]>['hooks'] = (
    box,
    g
  ) => ({
    whileOnAir: () => {
      const stall = stalls.get(g.renderCharacteristics.v_clock as Clock);
      if (g.renderType === 'realtime') stall!(100);
      return to(box, {
        x: 100,
        duration: 1000,
        ease: 'linear',
        iterations: Infinity,
      });
    },
  });

  test('a take, a loop built in 100 ms, a takeout', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2350, (g) => g.stopAction({})],
      ],
      3000,
      { hooks: slowLoop }
    );
  });

  test('a retake in place of the take', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [1730, (g) => g.updateAction({ data: { mode: 'b', text: 'B' } })],
      ],
      3000,
      { hooks: slowLoop }
    );
  });
});

describe('tempo, live equals export: an in-place update with a loop that takes long to build (issue 1, item 126)', () => {
  // whileOnAir() takes 100 ms live: the update's loop and in() start where
  // its render is, as export draws them, not 100 ms later.
  const slowLoop =
    (out: boolean): NonNullable<Parameters<typeof makeGraphic>[0]>['hooks'] =>
    (box, g) => ({
      whileOnAir: () => {
        const stall = stalls.get(g.renderCharacteristics.v_clock as Clock);
        if (g.renderType === 'realtime') stall!(100);
        return to(box, {
          x: 100,
          duration: 1000,
          ease: 'linear',
          iterations: Infinity,
        });
      },
      update: (prev, next) =>
        prev.mode === next.mode
          ? {
              out: out
                ? () =>
                    fromTo(
                      box,
                      { scale: 1 },
                      { scale: 0.5, duration: 200, ease: 'linear' }
                    )
                : undefined,
              in: () =>
                fromTo(
                  box,
                  { scale: 0.5 },
                  { scale: 1, duration: 300, ease: 'linear' }
                ),
            }
          : undefined,
    });

  test.each([true, false])(
    'a waiting update (out %s) starts at the take end',
    async (out) => {
      for (const lateTimers of [false, true]) {
        await liveEqualsExport(
          [
            [1010, (g) => g.playAction({})],
            [1250, (g) => g.updateAction({ data: { text: 'B' } })],
            [1310, (g) => g.stopAction({})],
          ],
          2700,
          { whileAnimating: 'wait', lateTimers, hooks: slowLoop(out) }
        );
      }
    }
  );

  test('a stop that cuts out() waits for the new loop to build live (issue 1, item 135)', async () => {
    const live = makeGraphic({ hooks: slowLoop(true) });
    hosts.push(live.host);
    await live.loaded;
    await live.graphic.playAction({ skipAnimation: true });
    await live.clock.advance(500);
    const update = live.graphic.updateAction({ data: { text: 'B' } });
    await live.clock.advance(610);
    const stop = live.graphic.stopAction({});
    await live.clock.advance(720);
    // Only 10 ms into the 400 ms takeout. Export starts it at 610 ms.
    expect(live.box.style.opacity).toBe('0.975');
    await live.clock.advance(1200);
    await Promise.all([update, stop]);

    const exported = await scheduled(
      [
        at(0, 'playAction', { skipAnimation: true }),
        at(500, 'updateAction', { data: { text: 'B' } }),
        at(610, 'stopAction'),
      ],
      { hooks: slowLoop(true) }
    );
    expect(await exported.graphic.goToTime({ timestamp: 720 })).toEqual({
      statusCode: 200,
    });
    expect(exported.box.style.opacity).toBe('0.725');
  });

  test('an update with in() only', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [1730, (g) => g.updateAction({ data: { text: 'B' } })],
        [2350, (g) => g.stopAction({})],
      ],
      3000,
      { hooks: slowLoop(false) }
    );
  });

  test('an update with out() and in()', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [1730, (g) => g.updateAction({ data: { text: 'B' } })],
        [2350, (g) => g.stopAction({})],
      ],
      3000,
      { hooks: slowLoop(true) }
    );
  });
});

describe("tempo, live equals export: an update's onAir() that takes long to build (issue 1, item 43)", () => {
  // onAir() takes 100 ms live: it starts at the update's mark, with in(),
  // as export draws them, not 100 ms later; so does the loop it keeps or
  // restarts.
  const slowOwn =
    (keep: boolean): NonNullable<Parameters<typeof makeGraphic>[0]>['hooks'] =>
    (box, g) => ({
      whileOnAir: () =>
        to(box, {
          x: 100,
          duration: 1000,
          ease: 'linear',
          iterations: Infinity,
        }),
      update: (prev, next) =>
        prev.mode === next.mode
          ? {
              whileOnAir: keep ? 'keep' : 'restart',
              onAir: () => {
                const stall = stalls.get(
                  g.renderCharacteristics.v_clock as Clock
                );
                if (g.renderType === 'realtime') stall!(100);
                return fromTo(
                  box,
                  { rotate: 0 },
                  { rotate: 90, duration: 1000, ease: 'linear' }
                );
              },
              in: () =>
                fromTo(
                  box,
                  { scale: 0.5 },
                  { scale: 1, duration: 300, ease: 'linear' }
                ),
            }
          : undefined,
    });

  test.each([true, false])(
    'a waiting update (keep %s) starts at the take end',
    async (keep) => {
      for (const lateTimers of [false, true]) {
        await liveEqualsExport(
          [
            [1010, (g) => g.playAction({})],
            [1250, (g) => g.updateAction({ data: { text: 'B' } })],
            [1310, (g) => g.stopAction({})],
          ],
          2700,
          { whileAnimating: 'wait', lateTimers, hooks: slowOwn(keep) }
        );
      }
    }
  );

  for (const keep of [true, false]) {
    test(`with the loop ${keep ? 'kept' : 'restarted'}`, async () => {
      await liveEqualsExport(
        [
          [1010, (g) => g.playAction({})],
          [1730, (g) => g.updateAction({ data: { text: 'B' } })],
          [2350, (g) => g.stopAction({})],
        ],
        3000,
        { hooks: slowOwn(keep) }
      );
    });
  }
});

describe('tempo, live equals export: stepCount 0 deadlines', () => {
  test('a take cut short by a custom action: the deadline from where it was cut', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [1210, (g) => g.customAction({ id: 'flash', payload: null })],
      ],
      4000,
      { stepCount: 0 }
    );
  });

  test('a take cut short by an update: the deadline from where it was cut', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [1210, (g) => g.updateAction({ data: { text: 'Two' } })],
      ],
      4000,
      { stepCount: 0 }
    );
  });

  test('past the deadline, an update cut short by another: out at the end of the second', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2410, (g) => g.updateAction({ data: { text: 'Two' } })],
        [2550, (g) => g.updateAction({ data: { text: 'Three' } })],
      ],
      4500,
      { stepCount: 0 }
    );
  });

  test('timers that run late: an update ending just before the deadline', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2005, (g) => g.updateAction({ data: { text: 'Two' } })],
      ],
      4000,
      { stepCount: 0, lateTimers: true }
    );
  });
});

describe('tempo, live equals export: rest()', () => {
  test('takes from a rest state rest() sets: a retake, a stop and a play', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [1310, (g) => g.updateAction({ data: { mode: 'b' } })],
        [2510, (g) => g.stopAction({})],
        [2710, (g) => g.playAction({})],
        [3510, (g) => g.stopAction({})],
      ],
      4500,
      {
        hooks: (box) => ({
          rest: () => set(box, { x: -40, opacity: 0 }),
          take: () =>
            to(box, { x: 0, opacity: 1, duration: 500, ease: 'linear' }),
          takeout: () =>
            to(box, { x: 40, opacity: 0, duration: 400, ease: 'linear' }),
        }),
      }
    );
  });
});

describe('tempo, live equals export: the auto-out after an update that ends in one drain', () => {
  // Late timers: one frame's drain reaches the first half's end and the
  // second half's, past the deadline (the take 10 → 510, hold 1000).
  const outThen = (second: (box: HTMLDivElement) => Animation | undefined) => ({
    stepCount: 0,
    lateTimers: true,
    hooks: (box: HTMLDivElement) => ({
      update: () => ({
        out: () =>
          fromTo(
            box,
            { opacity: 1 },
            { opacity: 0.5, duration: 100, ease: 'linear' }
          ),
        in: () => second(box),
      }),
    }),
  });

  test.each([
    ['no second half', () => undefined],
    [
      'a zero-length second half',
      (box: HTMLDivElement) => set(box, { opacity: 0.5 }),
    ],
    [
      'a 1 ms second half',
      (box: HTMLDivElement) =>
        fromTo(
          box,
          { opacity: 0.5 },
          { opacity: 0.6, duration: 1, ease: 'linear' }
        ),
    ],
    [
      'a 100 ms second half',
      (box: HTMLDivElement) =>
        fromTo(
          box,
          { opacity: 0.5 },
          { opacity: 1, duration: 100, ease: 'linear' }
        ),
    ],
  ])('%s, past the deadline', async (_name, second) => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [1495, (g) => g.updateAction({ data: { text: 'New' } })],
      ],
      2400,
      outThen(second)
    );
  });

  test('a 200 ms first half and a 1 ms second half ending past the deadline', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2405, (g) => g.updateAction({ data: { text: 'Two' } })],
      ],
      3300,
      {
        stepCount: 0,
        lateTimers: true,
        hooks: (box) => ({
          update: () => ({
            out: () =>
              fromTo(
                box.firstElementChild!,
                { opacity: 1 },
                { opacity: 0, duration: 200, ease: 'linear' }
              ),
            in: () =>
              fromTo(
                box.firstElementChild!,
                { opacity: 0 },
                { opacity: 1, duration: 1, ease: 'linear' }
              ),
          }),
        }),
      }
    );
  });
});

describe('tempo, live equals export: the planner asks the graphic at its own time', () => {
  /** Away and back by 100 px, in place. */
  const inPlace = (box: HTMLDivElement) => ({
    out: () => fromTo(box, { x: 0 }, { x: 100, duration: 100, ease: 'linear' }),
    in: () => fromTo(box, { x: 100 }, { x: 0, duration: 100, ease: 'linear' }),
  });

  test("update() deciding from the box's opacity", async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [750, (g) => g.updateAction({ data: { text: 'New' } })],
      ],
      1600,
      {
        hooks: (box) => ({
          update: () =>
            Number(box.style.opacity) > 0.5 ? inPlace(box) : undefined,
        }),
      }
    );
  });

  test("update() deciding from a loop's translation", async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [715, (g) => g.updateAction({ data: { text: 'Two' } })],
      ],
      1500,
      {
        loop: true,
        hooks: (box) => ({
          update: () =>
            Number.parseFloat(box.style.translate) > 50
              ? {
                  out: () =>
                    fromTo(
                      box,
                      { opacity: 1 },
                      { opacity: 0.5, duration: 100, ease: 'linear' }
                    ),
                  in: () =>
                    fromTo(
                      box,
                      { opacity: 0.5 },
                      { opacity: 1, duration: 100, ease: 'linear' }
                    ),
                }
              : undefined,
        }),
      }
    );
  });

  test("hold() of a stepCount 0 graphic played again, reading the loop after the takeout's reset", async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [715, (g) => g.playAction({})],
      ],
      2800,
      {
        stepCount: 0,
        loop: true,
        hooks: (box) => ({
          hold: () =>
            Number.parseFloat(box.style.translate) > 50 ? 100 : 1000,
        }),
      }
    );
  });

  test('hold() of a stepCount 0 graphic played again, cut short in its takeout', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [715, (g) => g.playAction({})],
        [815, (g) => g.updateAction({ data: { text: 'Two' } })],
      ],
      2800,
      {
        stepCount: 0,
        loop: true,
        hooks: (box) => ({
          hold: () =>
            Number.parseFloat(box.style.translate) > 50 ? 100 : 1000,
        }),
      }
    );
  });
});

describe('tempo, live equals export: a data change renders in the state of its own time', () => {
  test('off air, an update and a play at one time, with a render that reads onAir', async () => {
    await liveEqualsExport(
      [
        [710, (g) => g.updateAction({ data: { text: 'Two' } })],
        [710, (g) => g.playAction({})],
      ],
      1400,
      {
        hooks: (box, graphic) => ({
          render(data) {
            box.firstElementChild!.textContent = `${data.text}:${graphic.onAir}`;
          },
        }),
      }
    );
  });
});

describe('tempo, live equals export: an action just after the deadline, before its timer ran', () => {
  // stepCount 0: the take 1010 → 1510, the deadline 2510; frames at 2500
  // and 2520, and with late timers the deadline's timer after 2520.
  for (const [name, call] of [
    ['a stop', (g: GraphicController<any, any>) => g.stopAction({})],
    [
      'an update',
      (g: GraphicController<any, any>) =>
        g.updateAction({ data: { text: 'Two' } }),
    ],
    ['a play', (g: GraphicController<any, any>) => g.playAction({})],
  ] as const) {
    test(`${name} 5 ms after the deadline`, async () => {
      await liveEqualsExport(
        [
          [1010, (g) => g.playAction({})],
          [2515, call],
        ],
        4500,
        { stepCount: 0, lateTimers: true }
      );
    });

    test(`${name} 5 ms after the deadline, inside the window of the frame before`, async () => {
      await liveEqualsExport(
        [
          [1010, (g) => g.playAction({})],
          [2515, call, { inWindow: true }],
        ],
        4500,
        { stepCount: 0, lateTimers: true }
      );
    });
  }

  test('a stop 5 ms after an update that ended past the deadline', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2205, (g) => g.updateAction({ data: { text: 'Two' } })],
        [2710, (g) => g.stopAction({})],
      ],
      4500,
      { stepCount: 0, lateTimers: true }
    );
  });

  test('a stop 5 ms after an update that ended past the deadline, inside a window', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2205, (g) => g.updateAction({ data: { text: 'Two' } })],
        [2710, (g) => g.stopAction({}), { inWindow: true }],
      ],
      4500,
      { stepCount: 0, lateTimers: true }
    );
  });
});

describe('tempo, live equals export: whileOnAir() at a take that does not animate', () => {
  /** A loop that starts from where the box's opacity puts it. */
  const readsOpacity = (box: HTMLDivElement) => ({
    whileOnAir: () =>
      fromTo(
        box,
        { x: Number(box.style.opacity || 0) * 50 },
        { x: 100, duration: 1000, ease: 'linear', iterations: Infinity }
      ),
  });

  test('a skipped play', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({ skipAnimation: true })],
        [2010, (g) => g.stopAction({})],
      ],
      3000,
      { hooks: readsOpacity }
    );
  });

  test('a retake cut short in its takeout, so its take is skipped', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2010, (g) => g.updateAction({ data: { mode: 'b' } })],
        [2110, (g) => g.updateAction({ data: { text: 'Two' } })],
      ],
      3500,
      { hooks: readsOpacity }
    );
  });
});

describe('tempo, live equals export: a prepare that refuses an update on air', () => {
  const refusesNope = () => ({
    prepare: async (data: { text: string }) => {
      await Promise.resolve();
      if (data.text === 'nope') throw new UnsupportedError('nope');
      return data.text;
    },
  });

  test('in place: off air at the end of the first half', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2010, (g) => g.updateAction({ data: { text: 'nope' } })],
        [3010, (g) => g.playAction({})],
      ],
      4000,
      { hooks: refusesNope, statuses: [200, 400, 200] }
    );
  });

  test('a retake: off air at the end of its takeout', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2010, (g) => g.updateAction({ data: { text: 'nope', mode: 'b' } })],
        [3010, (g) => g.playAction({})],
      ],
      4000,
      { hooks: refusesNope, loop: true, statuses: [200, 400, 200] }
    );
  });
});

describe('tempo, live equals export: hold() and update() read data an earlier change rendered', () => {
  /** stepCount 0: on air for 100 ms per letter of the label. */
  const holdFromText = (box: HTMLDivElement) => ({
    hold: () => (box.firstElementChild!.textContent ?? '').length * 100,
  });
  const long = { data: { text: 'A much longer text' } };

  test('an update off air, then a play: hold() reads the new text', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.updateAction({ data: { text: 'New' } })],
        [105, (g) => g.playAction({})],
      ],
      2100,
      {
        stepCount: 0,
        hooks: (box) => ({
          hold: () => (box.textContent === 'New' ? 100 : 1000),
        }),
      }
    );
  });

  test('an update off air, then a play: hold() refuses on the old text', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.updateAction({ data: { text: 'New' } })],
        [105, (g) => g.playAction({})],
      ],
      1500,
      {
        stepCount: 0,
        hooks: (box) => ({
          hold: () => {
            if (box.textContent !== 'New') {
              throw new UnsupportedError('Wrong text');
            }
            return 100;
          },
        }),
      }
    );
  });

  test('an update off air 100 ms before a play', async () => {
    await liveEqualsExport(
      [
        [110, (g) => g.updateAction({ data: { text: 'Two' } })],
        [210, (g) => g.playAction({})],
      ],
      2200,
      {
        stepCount: 0,
        hooks: (box) => ({
          hold: () =>
            box.firstElementChild!.textContent === 'Two' ? 100 : 1000,
        }),
      }
    );
  });

  test('hold() from the text: an update off air, then a play', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.updateAction(long)],
        [1510, (g) => g.playAction({})],
      ],
      5000,
      { stepCount: 0, hooks: holdFromText }
    );
  });

  test('hold() from the text: an update on air, then played again', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [1610, (g) => g.updateAction(long)],
        [1710, (g) => g.playAction({})],
      ],
      6000,
      { stepCount: 0, hooks: holdFromText }
    );
  });

  test('hold() from the text: the auto-out, an update off air, then a play', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2510, (g) => g.updateAction(long)],
        [2610, (g) => g.playAction({})],
      ],
      7000,
      { stepCount: 0, hooks: holdFromText }
    );
  });

  test('hold() from the text: an update off air and a play at one time', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.updateAction(long)],
        [1010, (g) => g.playAction({})],
      ],
      5000,
      { stepCount: 0, hooks: holdFromText }
    );
  });
});

describe('tempo, live equals export: a refused update cut short in its first half', () => {
  const refuses = (text: string) => () => ({
    prepare: async (data: { text: string }) => {
      await Promise.resolve();
      if (data.text === text) throw new UnsupportedError(text);
      return data.text;
    },
  });

  test('in place, then an update off air', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({ skipAnimation: true })],
        [1210, (g) => g.updateAction({ data: { text: 'nope' } })],
        [1305, (g) => g.updateAction({ data: { text: 'ok' } })],
      ],
      2500,
      { hooks: refuses('nope'), statuses: [200, 400, 200] }
    );
  });

  test('a retake, then an update off air', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({ skipAnimation: true })],
        [1210, (g) => g.updateAction({ data: { text: 'nope', mode: 'b' } })],
        [1305, (g) => g.updateAction({ data: { text: 'ok' } })],
      ],
      2500,
      { hooks: refuses('nope'), statuses: [200, 400, 200] }
    );
  });

  for (const mode of ['a', 'b']) {
    test(`${mode === 'a' ? 'in place' : 'a retake'}, then an update off air and a play`, async () => {
      await liveEqualsExport(
        [
          [10, (g) => g.playAction({})],
          [715, (g) => g.updateAction({ data: { text: 'Nope', mode } })],
          [815, (g) => g.updateAction({ data: { text: 'Three' } })],
          [1115, (g) => g.playAction({})],
        ],
        1800,
        { hooks: refuses('Nope'), statuses: [200, 400, 200, 200] }
      );
    });
  }

  /** By prepare (`nope`) or by render (`bad`). */
  const refusesBoth = (box: HTMLDivElement) => ({
    ...refuses('nope')(),
    render(data: { text: string }) {
      if (data.text === 'bad') throw new UnsupportedError('bad text');
      box.firstElementChild!.textContent = data.text;
    },
  });
  for (const bad of ['nope', 'bad']) {
    test(`${bad}: then an update off air`, async () => {
      await liveEqualsExport(
        [
          [1010, (g) => g.playAction({})],
          [2010, (g) => g.updateAction({ data: { text: bad } })],
          [2110, (g) => g.updateAction({ data: { text: 'Two' } })],
        ],
        3500,
        { hooks: refusesBoth, statuses: [200, 400, 200] }
      );
    });

    test(`${bad}: then a play, an update and a custom action inside the first half's length`, async () => {
      await liveEqualsExport(
        [
          [1010, (g) => g.playAction({})],
          [2010, (g) => g.updateAction({ data: { text: bad } })],
          [2110, (g) => g.updateAction({ data: { text: 'Two' } })],
          [2130, (g) => g.playAction({})],
          [2150, (g) => g.updateAction({ data: { text: 'Three' } })],
          [2170, (g) => g.customAction({ id: 'nothing', payload: null })],
        ],
        4000,
        { hooks: refusesBoth, statuses: [200, 400, 200, 200, 200, 200] }
      );
    });

    test(`${bad}: control, the refused update not cut short`, async () => {
      await liveEqualsExport(
        [
          [1010, (g) => g.playAction({})],
          [2010, (g) => g.updateAction({ data: { text: bad } })],
          [2310, (g) => g.updateAction({ data: { text: 'Two' } })],
          [2330, (g) => g.playAction({})],
          [2350, (g) => g.updateAction({ data: { text: 'Three' } })],
          [2370, (g) => g.customAction({ id: 'nothing', payload: null })],
        ],
        4000,
        { hooks: refusesBoth, statuses: [200, 400, 200, 200, 200, 200] }
      );
    });

    test(`${bad}: a retake cut short in its takeout, updates and a play after`, async () => {
      await liveEqualsExport(
        [
          [1010, (g) => g.playAction({})],
          [2010, (g) => g.updateAction({ data: { text: bad, mode: 'b' } })],
          [2110, (g) => g.updateAction({ data: { text: 'Two', mode: 'a' } })],
          [2130, (g) => g.playAction({})],
          [2150, (g) => g.updateAction({ data: { text: 'Three' } })],
          [2170, (g) => g.stopAction({})],
        ],
        4000,
        { hooks: refusesBoth, statuses: [200, 400, 200, 200, 200, 200] }
      );
    });
  }
  test('a render() refusal the schedule knows already (shown off air first), cut short', async () => {
    await liveEqualsExport(
      [
        [510, (g) => g.updateAction({ data: { text: 'bad' } })],
        [1010, (g) => g.playAction({})],
        [2010, (g) => g.updateAction({ data: { text: 'bad' } })],
        [2110, (g) => g.updateAction({ data: { text: 'Two' } })],
      ],
      3500,
      { hooks: refusesBoth, statuses: [400, 200, 400, 200] }
    );
  });
});

describe('tempo, live equals export: the render after a refusal', () => {
  test('the old data rendered again off air, though it is the data shown', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.playAction({})],
        [715, (g) => g.updateAction({ data: { text: 'Two' } })],
        [1315, (g) => g.updateAction({ data: { text: 'Nope' } })],
        [1815, (g) => g.playAction({})],
      ],
      2500,
      {
        statuses: [200, 200, 400, 200],
        hooks: (box, graphic) => ({
          render(data) {
            box.firstElementChild!.textContent = `${data.text}:${graphic.onAir}`;
          },
          prepare: async (data) => {
            if (data.text === 'Nope') throw new UnsupportedError('Nope');
          },
        }),
      }
    );
  });
});

describe('tempo: a takeout whose animation does not bind goes off air', () => {
  /** A takeout of an element on no page: a bind error, the author's bug. */
  const noBind = () => ({
    takeout: () =>
      to(document.createElement('i'), { opacity: 0, duration: 400 }),
  });

  test('a stop: off air at once, the bind error logged, answered 500', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const g = makeGraphic({ hooks: noBind });
      hosts.push(g.host);
      await g.loaded;
      const play = g.graphic.playAction({});
      await g.clock.advance(1000);
      expect(await play).toMatchObject({ statusCode: 200 });
      const stop = g.graphic.stopAction({});
      await g.clock.advance(1010);
      expect(await stop).toMatchObject({ statusCode: 500 });
      expect(g.graphic.onAir).toBe(false);
      expect(g.box.getAttribute('style')).toBe(null);
      expect(logged).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'bind' })
      );
    } finally {
      logged.mockRestore();
    }
  });

  test('a takeout hook that throws an UnsupportedError still refuses: on air, 400', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2010, (g) => g.stopAction({})],
        [2510, (g) => g.updateAction({ data: { text: 'Two' } })],
      ],
      3500,
      {
        statuses: [200, 400, 200],
        hooks: () => ({
          takeout: () => {
            throw new UnsupportedError('Not now');
          },
        }),
      }
    );
  });

  describe('live equals export', () => {
    const quiet = () => {
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      return () => logged.mockRestore();
    };

    test('a stop', async () => {
      const restore = quiet();
      try {
        await liveEqualsExport(
          [
            [1010, (g) => g.playAction({})],
            [2010, (g) => g.stopAction({})],
            [2510, (g) => g.playAction({})],
          ],
          3500,
          { loop: true, hooks: noBind, statuses: [200, 500, 200] }
        );
      } finally {
        restore();
      }
    });

    test('a stop that cuts the take short', async () => {
      const restore = quiet();
      try {
        await liveEqualsExport(
          [
            [1010, (g) => g.playAction({})],
            [1210, (g) => g.stopAction({})],
          ],
          2500,
          { hooks: noBind, statuses: [200, 500] }
        );
      } finally {
        restore();
      }
    });

    test('a retake: off air with the old data', async () => {
      const restore = quiet();
      try {
        await liveEqualsExport(
          [
            [1010, (g) => g.playAction({})],
            [2010, (g) => g.updateAction({ data: { text: 'Two', mode: 'b' } })],
            [2510, (g) => g.playAction({})],
          ],
          3500,
          { loop: true, hooks: noBind, statuses: [200, 500, 200] }
        );
      } finally {
        restore();
      }
    });

    test('stepCount 0: the auto-out, then a play and a stop', async () => {
      const restore = quiet();
      try {
        await liveEqualsExport(
          [
            [1010, (g) => g.playAction({})],
            [4010, (g) => g.playAction({})],
            [5010, (g) => g.stopAction({})],
          ],
          7000,
          { stepCount: 0, hooks: noBind, statuses: [200, 200, 500] }
        );
      } finally {
        restore();
      }
    });

    test('stepCount 0: the auto-out with late timers', async () => {
      const restore = quiet();
      try {
        await liveEqualsExport(
          [
            [1010, (g) => g.playAction({})],
            [2915, (g) => g.updateAction({ data: { text: 'Two' } })],
          ],
          4000,
          { stepCount: 0, lateTimers: true, hooks: noBind }
        );
      } finally {
        restore();
      }
    });

    test('stepCount 0: played again on air, so no take', async () => {
      const restore = quiet();
      try {
        await liveEqualsExport(
          [
            [1010, (g) => g.playAction({})],
            [1710, (g) => g.playAction({})],
            [2210, (g) => g.playAction({})],
          ],
          4500,
          { stepCount: 0, hooks: noBind, statuses: [200, 500, 200] }
        );
      } finally {
        restore();
      }
    });
  });
});

describe('tempo, live equals export: a render() refusal before the planner asks the graphic', () => {
  test('an update off air whose render() removes the label and refuses, then a play: hold() reads the old label', async () => {
    await liveEqualsExport(
      [
        [10, (g) => g.updateAction({ data: { text: 'Bad' } })],
        [105, (g) => g.playAction({})],
      ],
      1800,
      {
        stepCount: 0,
        statuses: [400, 200],
        hooks: (box) => ({
          render(data) {
            if (data.text === 'Bad') {
              box.replaceChildren();
              throw new UnsupportedError('Bad text');
            }
            if (!box.firstElementChild) {
              box.append(document.createElement('span'));
            }
            box.firstElementChild!.textContent = data.text;
          },
          hold: () => box.firstElementChild!.textContent!.length * 100,
        }),
      }
    );
  });
});

describe('tempo: a timeline built in setup() and extended in a hook', () => {
  /** The take adds to a timeline setup() built once: frozen once placed. */
  const extended = (clone: boolean) => (box: HTMLDivElement) => {
    const base = timeline().fromTo(
      box,
      { opacity: 0 },
      { opacity: 1, duration: 500, ease: 'linear' }
    );
    return {
      take: () => (clone ? base.clone() : base).marker('in'),
    };
  };
  const quiet = () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    return () => logged.mockRestore();
  };

  test('live: the second take is a build error, answered 500', async () => {
    const restore = quiet();
    try {
      const g = makeGraphic({ hooks: extended(false) });
      hosts.push(g.host);
      await g.loaded;
      const first = g.graphic.playAction({});
      await g.clock.advance(1000);
      expect(await first).toMatchObject({ statusCode: 200 });
      const stop = g.graphic.stopAction({});
      await g.clock.advance(2000);
      expect(await stop).toMatchObject({ statusCode: 200 });
      const second = g.graphic.playAction({});
      await g.clock.advance(2500);
      expect(await second).toMatchObject({
        statusCode: 500,
        statusMessage: expect.stringMatching(/cannot change.*clone\(\)/),
      });
      expect(g.graphic.onAir).toBe(false);
    } finally {
      restore();
    }
  });

  test('export: the forward build after the walk is a build error, answered 500', async () => {
    const restore = quiet();
    try {
      const g = makeGraphic({
        hooks: extended(false),
        renderType: 'non-realtime',
      });
      hosts.push(g.host);
      await g.loaded;
      await g.graphic.setActionsSchedule({
        schedule: [
          { timestamp: 1010, action: { type: 'playAction', params: {} } },
        ],
      });
      expect(await g.graphic.goToTime({ timestamp: 1500 })).toMatchObject({
        statusCode: 500,
        statusMessage: expect.stringMatching(/cannot change.*clone\(\)/),
      });
    } finally {
      restore();
    }
  });

  test('clone() in the hook: live equals export', async () => {
    await liveEqualsExport(
      [
        [1010, (g) => g.playAction({})],
        [2010, (g) => g.stopAction({})],
        [3010, (g) => g.playAction({})],
      ],
      4000,
      { hooks: extended(true) }
    );
  });
});

describe('v_tempoProbe', () => {
  /** A graphic that fades a box in, loaded with a probe. */
  const probed = async (renderType: 'realtime' | 'non-realtime') => {
    const host = document.createElement('div');
    document.body.append(host);
    hosts.push(host);
    const made: TempoProbe[] = [];
    const graphic = createTempoGraphic(host, descriptorOf(1), {
      url: 'https://renderer.example/tempo-test.mjs',
      setup(g) {
        const box = document.createElement('div');
        g.stage.append(box);
        return {
          take: () =>
            fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 500, ease: 'linear' }
            ),
          actions: { flash: () => undefined, nothing: () => undefined },
        };
      },
    });
    const clock = manualClock();
    await graphic.load({
      renderType,
      renderCharacteristics: {
        v_clock: clock.clock,
        v_tempoProbe: (m: TempoProbe) => made.push(m),
      },
    } as never);
    return { graphic, clock, made };
  };

  test('real time: hands the soak harness the player, once', async () => {
    const { graphic, clock, made } = await probed('realtime');
    const playing = graphic.playAction({});
    await clock.advance(600);
    await playing;
    await graphic.playAction({ goto: 0 });
    expect(made).toHaveLength(1);
    expect(made[0]!.program).toBeUndefined();
    expect(made[0]!.player!.core.entries.length).toBeGreaterThan(0);
  });

  test('non-real time: hands the soak harness the program, once', async () => {
    const { graphic, made } = await probed('non-realtime');
    await graphic.setActionsSchedule({
      schedule: [{ timestamp: 10, action: { type: 'playAction', params: {} } }],
    });
    await graphic.goToTime({ timestamp: 100 });
    await graphic.goToTime({ timestamp: 50 });
    // The probe is also handed { candidates } at every planning.
    const programs = made.filter((m) => m.program);
    expect(programs).toHaveLength(1);
    expect(programs[0]!.player).toBeUndefined();
    expect(programs[0]!.program!.core.entries.length).toBeGreaterThan(0);
    expect(made.filter((m) => 'candidates' in m)).toEqual([{ candidates: 0 }]);
  });
});

/** A non-real-time graphic of makeGraphic's, with `schedule` set. */
const scheduled = async (
  schedule: ScheduledAction[],
  options: Parameters<typeof makeGraphic>[0] = {}
) => {
  const nrt = makeGraphic({ ...options, renderType: 'non-realtime' });
  hosts.push(nrt.host);
  await nrt.loaded;
  await nrt.graphic.setActionsSchedule({ schedule });
  return nrt;
};

/** The frames a fresh non-real-time graphic draws at `seeks`, in order. */
const framesAt = async (
  schedule: ScheduledAction[],
  seeks: number[],
  options: Parameters<typeof makeGraphic>[0] = {},
  /** A refused action: the seeks at or after `at` answer it (item 82). */
  refused?: { at: number; statusCode: number; statusMessage: string }
) => {
  const nrt = await scheduled(schedule, options);
  const out: string[] = [];
  for (const t of seeks) {
    expect(await nrt.graphic.goToTime({ timestamp: t }), `${t}`).toEqual(
      refused && t >= refused.at
        ? {
            statusCode: refused.statusCode,
            statusMessage: refused.statusMessage,
          }
        : { statusCode: 200 }
    );
    out.push(nrt.styles());
  }
  return out;
};

const at = (
  timestamp: number,
  type: ScheduledAction['action']['type'],
  params: object = {}
) => ({ timestamp, action: { type, params } }) as ScheduledAction;

describe('tempo, non-real time: bugs on main the checkpoint review found', () => {
  test('a reset() hook counts as a render performed: a seek back across its write builds again', async () => {
    const options = {
      hooks: (box: HTMLDivElement) => ({
        reset() {
          box.dataset.rest = 'rest';
        },
        render(data: { text: string }) {
          box.firstElementChild!.textContent = data.text;
          box.dataset.rest = 'rendered';
        },
      }),
    };
    const schedule = [
      at(0, 'updateAction', { data: { text: 'A' } }),
      at(100, 'playAction'),
      at(1000, 'stopAction'),
    ];
    const [forward] = await framesAt(schedule, [1200], options);
    expect(forward).toContain('data-rest=rendered');
    const back = await framesAt(schedule, [1500, 1200], options);
    expect(back[0]).toContain('data-rest=rest');
    expect(back[1]).toBe(forward);
  });

  test("the rest state reads its takeout's on-air state and step: a reset() hook", async () => {
    const options = {
      hooks: (
        box: HTMLDivElement,
        g: Graphic<ReturnType<typeof descriptorOf>>
      ) => ({
        reset() {
          box.dataset.rest = `${g.onAir}:${g.currentStep}`;
        },
      }),
    };
    const schedule = [at(100, 'playAction'), at(1000, 'stopAction')];
    const [a] = await framesAt(schedule, [1500], options);
    expect(a).toContain('data-rest=true:0');
    expect((await framesAt(schedule, [1200, 1500], options))[1]).toBe(a);
    expect((await framesAt(schedule, [1200, 50, 1500], options))[2]).toBe(a);
  });

  test("the rest state reads its takeout's on-air state and step: a rest() hook", async () => {
    const options = {
      hooks: (
        box: HTMLDivElement,
        g: Graphic<ReturnType<typeof descriptorOf>>
      ) => ({
        rest: () => set(box, { scale: g.currentStep === 0 ? 0.5 : 0.25 }),
      }),
    };
    const schedule = [at(100, 'playAction'), at(1000, 'stopAction')];
    const [a] = await framesAt(schedule, [1500], options);
    expect(a).toContain('scale: 0.5');
    expect((await framesAt(schedule, [1200, 1500], options))[1]).toBe(a);
    expect((await framesAt(schedule, [1200, 50, 1500], options))[2]).toBe(a);
  });
});

describe('tempo, non-real time: fuzzed schedules with checkpoints', () => {
  const rng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  type Options = Parameters<typeof makeGraphic>[0];
  type Data = { text: string; mode: string };
  const first = (box: HTMLElement) => box.firstElementChild as HTMLElement;
  const variants: [string, Options][] = [
    ['plain, with a loop', { loop: true }],
    [
      'a render that re-creates the label and reads program state',
      {
        loop: true,
        hooks: (box) => ({
          render(data: Data) {
            let label = first(box);
            if (data.mode === 'b') {
              label = document.createElement('span');
              box.replaceChildren(label);
            }
            label.textContent = data.text;
            box.dataset.seen = `${box.style.opacity || 'none'}/${box.style.translate || 'none'}`;
            box.dataset.mode = data.mode;
          },
          takeout: () =>
            timeline()
              .to(box, { opacity: 0, duration: 400, ease: 'linear' })
              .fromTo(
                first(box),
                { letterSpacing: '1px' },
                { letterSpacing: '4px', duration: 200, ease: 'linear' },
                0
              ),
          // The label the page has at the hook's time, not the one setup()
          // made, which a render of mode b replaces: a hook that animated
          // that one would depend on whether such a render came before,
          // which planning in stretches shows (§7).
          update: (prev: Data, next: Data) =>
            prev.mode === next.mode
              ? {
                  out: () =>
                    fromTo(
                      first(box),
                      { opacity: 1 },
                      { opacity: 0, duration: 200, ease: 'linear' }
                    ),
                  in: () =>
                    fromTo(
                      first(box),
                      { opacity: 0 },
                      { opacity: 1, duration: 300, ease: 'linear' }
                    ),
                }
              : undefined,
        }),
      },
    ],
    ['stepCount 0, with a loop', { loop: true, stepCount: 0 }],
    ['two steps', { stepCount: 2 }],
    [
      'a rest() hook (only the load)',
      {
        loop: true,
        hooks: (box) => ({ rest: () => set(box, { scale: 0.5 }) }),
      },
    ],
    [
      'a reset() hook that reads the state and the page (only the load)',
      {
        stepCount: 2,
        hooks: (box, g) => ({
          reset() {
            box.dataset.rest = `${g.onAir}:${g.currentStep}:${first(box).textContent}`;
          },
          render(data: Data) {
            first(box).textContent = data.text;
            box.dataset.rest = 'rendered';
          },
        }),
      },
    ],
    [
      'a take that places nothing, an update with only in()',
      {
        hooks: (box) => ({
          take: () => undefined,
          update: (prev: Data, next: Data) =>
            prev.mode === next.mode
              ? {
                  in: () =>
                    fromTo(
                      first(box),
                      { opacity: 0 },
                      { opacity: 1, duration: 300, ease: 'linear' }
                    ),
                }
              : undefined,
        }),
      },
    ],
  ];
  const scheduleOf = (random: () => number) => {
    const pick = <X>(xs: X[]) => xs[Math.floor(random() * xs.length)]!;
    const schedule: ScheduledAction[] = [];
    let t = Math.floor(random() * 300);
    const n = 10 + Math.floor(random() * 14);
    for (let i = 0; i < n; i++) {
      t += pick([0, 0, 3, 50, 150, 400, 700, 1200, 2500]);
      const skip = random() < 0.15 ? { skipAnimation: true } : {};
      const r = random();
      if (r < 0.4) {
        const data: Record<string, unknown> = {};
        if (random() < 0.7) data.text = pick(['A', 'B', 'C', 'D', '']);
        if (random() < 0.4) data.mode = pick(['a', 'b']);
        if (random() < 0.15) data.hold = pick([300, 900, 2000]);
        schedule.push(at(t, 'updateAction', { data, ...skip }));
      } else if (r < 0.65) schedule.push(at(t, 'playAction', skip));
      else if (r < 0.88) schedule.push(at(t, 'stopAction', skip));
      else {
        schedule.push(
          at(t, 'customAction', {
            id: pick(['flash', 'nothing']),
            payload: null,
            ...skip,
          })
        );
      }
    }
    return { schedule, end: t + 2500 };
  };

  for (const [name, options] of variants) {
    test(`${name}: every frame as the build from the load, and no drop`, async () => {
      let candidates = 0;
      const drops: unknown[] = [];
      const frameFn = async (
        schedule: ScheduledAction[],
        mode: 'check' | 'watch'
      ) => {
        const nrt = makeGraphic({
          ...options,
          renderType: 'non-realtime',
          characteristics: {
            v_tempoCheckpoints: mode,
            v_tempoProbe: (made: TempoProbe) => {
              if (made.dropped) drops.push(made.dropped);
              if (mode === 'watch') candidates += made.candidates ?? 0;
            },
          },
        });
        hosts.push(nrt.host);
        expect(await nrt.loaded, `${mode}: load`).toEqual({ statusCode: 200 });
        await nrt.graphic.setActionsSchedule({ schedule });
        // Each seek draws: a failure in both modes would compare equal. Past
        // a refused action it answers the refusal (issue 1, item 82), which
        // is compared with the frame.
        return async (t: number) => {
          const answer = (await nrt.graphic.goToTime({ timestamp: t })) as {
            statusCode: number;
          };
          expect(
            answer.statusCode === 200 ||
              (answer.statusCode >= 400 && answer.statusCode < 500),
            `${mode}: goToTime(${t}) ${JSON.stringify(answer)}`
          ).toBe(true);
          return `${JSON.stringify(answer)} ${nrt.styles()}`;
        };
      };
      for (let seed = 1; seed <= 8; seed++) {
        const random = rng(seed * 7919 + name.length);
        const { schedule, end } = scheduleOf(random);
        const times = new Set<number>();
        for (const e of schedule) {
          for (const d of [-1, 0, 1, 250, 499, 501]) times.add(e.timestamp + d);
        }
        for (let i = 0; i < 12; i++) times.add(Math.floor(random() * end));
        const sorted = [...times].sort((a, b) => a - b);
        // The test mode: from the load, the candidates checked as passed.
        const ref = await frameFn(schedule, 'check');
        const expected = new Map<number, string>();
        for (const t of sorted) expected.set(t, await ref(t));
        const shuffled = sorted
          .map((t) => [t, random()] as const)
          .sort((a, b) => a[1] - b[1])
          .map(([t]) => t);
        const g = await frameFn(schedule, 'watch');
        for (const t of [...shuffled, ...[...sorted].reverse()]) {
          expect(await g(t), `seed ${seed} at ${t}`).toBe(expected.get(t));
        }
        for (const t of shuffled.slice(0, 4)) {
          const fresh = await frameFn(schedule, 'watch');
          expect(await fresh(t), `seed ${seed}, a first seek at ${t}`).toBe(
            expected.get(t)
          );
        }
        for (const host of hosts.splice(0)) host.remove();
      }
      expect(drops).toEqual([]);
      if (!name.includes('only the load')) {
        expect(candidates).toBeGreaterThan(0);
      } else expect(candidates).toBe(0);
    }, 120_000);
  }
});

/**
 * A non-real-time graphic with a probe: the drops, the candidate count and
 * the program it hands over, and a seek that answers the status, the
 * message and the frame.
 */
const probedExport = async (
  schedule: ScheduledAction[],
  options: Parameters<typeof makeGraphic>[0] = {},
  checkpoints?: 'check' | 'watch',
  characteristics: Record<string, unknown> = {}
) => {
  const drops: NonNullable<TempoProbe['dropped']>[] = [];
  const made: { candidates?: number; program?: TempoProbe['program'] } = {};
  const nrt = makeGraphic({
    ...options,
    renderType: 'non-realtime',
    characteristics: {
      ...(checkpoints && { v_tempoCheckpoints: checkpoints }),
      ...characteristics,
      v_tempoProbe: (m: TempoProbe) => {
        if (m.dropped) drops.push(m.dropped);
        if (m.candidates !== undefined) made.candidates = m.candidates;
        if (m.program) made.program = m.program;
      },
    },
  });
  hosts.push(nrt.host);
  await nrt.loaded;
  const set = await nrt.graphic.setActionsSchedule({ schedule }).then(
    () => undefined,
    (error: unknown) => error
  );
  const seek = async (t: number) => {
    const r = (await nrt.graphic.goToTime({ timestamp: t })) as {
      statusCode: number;
      statusMessage?: string;
    };
    return {
      status: r.statusCode,
      message: r.statusMessage,
      frame: nrt.styles(),
    };
  };
  /** The earliest time of an entry in the program: where the build started. */
  const earliest = () =>
    Math.min(...(made.program?.core.entries ?? []).map((e) => e.at));
  return { nrt, drops, made, seek, set, earliest };
};

/**
 * Issue 1: a take of 500 ms, a whileOnAir swap that starts 500 ms after
 * the take's end (the label out, moved, back in), a takeout of 550 ms.
 */
const swapHooks: NonNullable<Parameters<typeof makeGraphic>[0]>['hooks'] = (
  box
) => {
  const label = box.querySelector('span')!;
  return {
    take: () =>
      fromTo(
        box,
        { opacity: 0 },
        { opacity: 1, duration: 500, ease: 'linear' }
      ),
    whileOnAir: () =>
      timeline()
        .fromTo(
          label,
          { opacity: 1 },
          { opacity: 0, duration: 200, ease: 'linear' },
          500
        )
        .set(label, { x: 10 })
        .fromTo(
          label,
          { opacity: 0 },
          { opacity: 1, duration: 200, ease: 'linear' }
        ),
    takeout: () => to(box, { opacity: 0, duration: 550, ease: 'linear' }),
  };
};

/** Frames live draws at `times`, from `actions` played on a manual clock. */
const liveAt = async (
  actions: Action[],
  times: number[],
  options: Parameters<typeof makeGraphic>[0] = {}
) => {
  const live = makeGraphic(options);
  hosts.push(live.host);
  await live.loaded;
  const frames = new Map<number, string>();
  const painted = (t: number) => frames.set(t, live.styles());
  for (const [t, call] of actions) {
    await live.clock.advance(t, painted);
    void call(live.graphic);
    await flush();
  }
  await live.clock.advance(Math.max(...times), painted);
  return times.map((t) => frames.get(t));
};

describe('tempo, non-real time with checkpoints: directed cases (§7)', () => {
  test('an update whose out() leaves state for in()', async () => {
    const { candidates } = await liveEqualsExport(
      [
        [110, (g) => g.playAction({})],
        [1010, (g) => g.updateAction({ data: { text: 'B' } })],
        [2010, (g) => g.stopAction({})],
        [2610, (g) => g.updateAction({ data: { text: 'C' } })],
        [3010, (g) => g.playAction({})],
        [4010, (g) => g.updateAction({ data: { text: 'D' } })],
      ],
      5000,
      {
        hooks: (box) => ({
          update: () => {
            let from = 0;
            return {
              out: () => {
                from = 0.25;
                return fromTo(
                  box,
                  { opacity: 1 },
                  { opacity: from, duration: 200, ease: 'linear' }
                );
              },
              in: () =>
                fromTo(
                  box,
                  { opacity: from },
                  { opacity: 1, duration: 300, ease: 'linear' }
                ),
            };
          },
        }),
      }
    );
    // Prototype: the two updates in place are on-air candidates.
    expect(candidates).toBe(3);
  });

  for (const [name, hooks] of [
    [
      'a reset() hook',
      (box: HTMLDivElement, g: Graphic<ReturnType<typeof descriptorOf>>) => ({
        reset() {
          box.dataset.rest = `${g.onAir}:${g.currentStep}`;
        },
      }),
    ],
    [
      'a rest() hook',
      (box: HTMLDivElement, g: Graphic<ReturnType<typeof descriptorOf>>) => ({
        rest: () => set(box, { scale: g.currentStep === 0 ? 0.5 : 0.25 }),
      }),
    ],
  ] as const) {
    test(`the rest state in its takeout's state, live: ${name}`, async () => {
      const actions: Action[] = [
        [110, (g) => g.playAction({})],
        [1010, (g) => g.stopAction({})],
      ];
      await liveEqualsExport(actions, 1600, { hooks });
      const [want] = await liveAt(actions, [1500], { hooks });
      const schedule = [at(110, 'playAction'), at(1010, 'stopAction')];
      for (const seeks of [[1500], [1200, 1500], [1200, 50, 1500]]) {
        const frames = await framesAt(schedule, seeks, { hooks });
        expect(frames.at(-1), seeks.join(', ')).toBe(want);
      }
    });
  }

  test('a retake with a whileOnAir() loop let go of and started again', async () => {
    const { candidates } = await liveEqualsExport(
      [
        [110, (g) => g.playAction({})],
        [1510, (g) => g.updateAction({ data: { text: 'B', mode: 'b' } })],
        [3010, (g) => g.updateAction({ data: { text: 'C', mode: 'a' } })],
      ],
      4500,
      { loop: true }
    );
    expect(candidates).toBe(2);
  });

  test('the same data taken again: no candidate', async () => {
    const { candidates } = await liveEqualsExport(
      [
        [110, (g) => g.playAction({})],
        [1010, (g) => g.stopAction({})],
        [2010, (g) => g.playAction({})],
        [3010, (g) => g.stopAction({})],
      ],
      3600
    );
    expect(candidates).toBe(0);
  });

  test('a reset, a data change and a take at one time, and retakes superseded at one time', async () => {
    const { candidates } = await liveEqualsExport(
      [
        [110, (g) => g.playAction({})],
        [1010, (g) => g.stopAction({})],
        [1410, (g) => g.updateAction({ data: { text: 'B' } })],
        [1410, (g) => g.playAction({})],
        [2510, (g) => g.updateAction({ data: { text: 'C', mode: 'b' } })],
        [2510, (g) => g.updateAction({ data: { text: 'D', mode: 'a' } })],
      ],
      4000
    );
    expect(candidates).toBeGreaterThanOrEqual(2);
  });

  test('a cut followed by a data change off air', async () => {
    const hooks = (box: HTMLDivElement) => ({
      render(data: { text: string }) {
        if (data.text === 'X') throw new UnsupportedError('No X');
        box.firstElementChild!.textContent = data.text;
      },
    });
    const { candidates } = await liveEqualsExport(
      [
        [110, (g) => g.playAction({})],
        [1010, (g) => g.updateAction({ data: { text: 'X' } })],
        [2010, (g) => g.updateAction({ data: { text: 'B' } })],
        [2510, (g) => g.playAction({})],
      ],
      3500,
      { hooks, statuses: [200, 400, 200, 200] }
    );
    expect(candidates).toBe(1);
  });

  test('a custom action off air between a rest state and a data change: not a candidate', async () => {
    const actions: Action[] = [
      [110, (g) => g.playAction({})],
      [1010, (g) => g.stopAction({})],
      [1610, (g) => g.customAction({ id: 'flash', payload: null })],
      [2010, (g) => g.updateAction({ data: { text: 'B' } })],
      [2510, (g) => g.playAction({})],
    ];
    const { candidates } = await liveEqualsExport(actions, 3500);
    expect(candidates).toBe(0);
    const { candidates: without } = await liveEqualsExport(
      actions.filter(([t]) => t !== 1610),
      3500
    );
    expect(without).toBe(1);
  });

  describe('a hook that fails over a flag a skipped render set: one drop', () => {
    /** Seed sets the flag; the load data's render clears it. */
    const flagged = (kind: 'throw' | 'refuse' | 'loop') => ({
      loop: kind === 'loop',
      hooks: (box: HTMLDivElement) => {
        let seen = false;
        const good = () =>
          fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 50, ease: 'linear' }
          );
        return {
          render(data: { text: string }) {
            box.firstElementChild!.textContent = data.text;
            if (data.text === 'Hello') {
              seen = false;
              box.querySelector('i')?.remove();
            }
            if (data.text === 'Seed') {
              seen = true;
              if (!box.querySelector('i'))
                box.append(document.createElement('i'));
            }
          },
          take() {
            if (!seen && kind === 'throw') throw new Error('skipped Seed');
            if (!seen && kind === 'refuse') {
              throw new UnsupportedError('skipped Seed');
            }
            return good();
          },
          ...(kind === 'loop' && {
            whileOnAir: () =>
              to(box.querySelector('i'), {
                x: 10,
                duration: 1000,
                ease: 'linear',
                iterations: Infinity,
              }),
          }),
        };
      },
    });
    const schedule = [
      at(100, 'updateAction', { data: { text: 'Seed' } }),
      at(120, 'playAction'),
      at(200, 'stopAction'),
      at(800, 'updateAction', { data: { text: 'B' } }),
      at(900, 'playAction'),
    ];
    for (const kind of ['throw', 'refuse', 'loop'] as const) {
      test(
        kind === 'loop'
          ? 'a whileOnAir() that binds only to what the skipped render left'
          : `a take that ${kind === 'throw' ? 'throws' : 'refuses'}`,
        async () => {
          const options = flagged(kind);
          const reference = await probedExport(schedule, options, 'check');
          const x = await probedExport(schedule, options);
          // The load first, which clears the flag; then a start-over at B.
          // Planned to the end first: with planning in stretches, a seek
          // that plans on brings the build to the last planned step by
          // starting over at Seed, which sets the flag, so the seek to 1000
          // after 50 would not drop.
          for (const t of [2000, 50, 1000, 1000, 1100, 150, 1000]) {
            const want = await reference.seek(t);
            expect(await x.seek(t), `${t}`).toEqual(want);
            expect(want.status).toBe(200);
          }
          expect(x.drops.map((d) => [d.at, d.loadThrew])).toEqual([
            [1000, false],
          ]);
          expect(reference.drops).toEqual([]);
          const live = await liveAt(
            schedule.map((e) => [
              e.timestamp,
              (g) =>
                (g as never as Record<string, (p: object) => unknown>)[
                  e.action.type
                ]!(e.action.params ?? {}),
            ]),
            [1000],
            options
          );
          expect((await x.seek(1000)).frame).toBe(live[0]);
        }
      );
    }
  });

  test('the D1/D2 counter: seeks 2600, 500, 2600 draw 20, 10, 20 with one drop', async () => {
    const options = {
      hooks: (box: HTMLDivElement) => {
        let seen = false;
        let counter = 0;
        return {
          render(data: { text: string }) {
            box.firstElementChild!.textContent = data.text;
            if (data.text === 'Hello') {
              seen = false;
              counter = 0;
            }
          },
          take(_step: number, data: { text: string }) {
            if (data.text === 'D2' && !seen) throw new Error('D2 needs D1');
            // D2's take clears the flag (on-air review, round 4, fix A: the
            // walk's renders are their own checks, so no checking render of the
            // load data clears it after planning any more).
            seen = data.text === 'D1';
            return fromTo(
              box,
              { x: 0 },
              { x: 10 * ++counter, duration: 50, ease: 'linear' }
            );
          },
          takeout: () =>
            fromTo(box, { x: 5 }, { x: 0, duration: 100, ease: 'linear' }),
        };
      },
    };
    const schedule = [
      at(100, 'updateAction', { data: { text: 'D1' } }),
      at(200, 'playAction'),
      at(1000, 'stopAction'),
      at(2000, 'updateAction', { data: { text: 'D2' } }),
      at(2100, 'playAction'),
    ];
    for (const seeks of [
      [2600, 500, 2600],
      [2050, 2600, 500, 2600],
    ]) {
      const x = await probedExport(schedule, options);
      const frames: string[] = [];
      for (const t of seeks) {
        const { status } = await x.seek(t);
        expect(status).toBe(200);
        frames.push(x.nrt.box.style.translate);
      }
      expect(frames.slice(-3)).toEqual(['20px 0px', '10px 0px', '20px 0px']);
      expect(x.drops.map((d) => d.at)).toEqual([2600]);
    }
  });

  test('the stage watch: a take that writes the stage only after a start-over fails the seek, naming the take, with no drop', async () => {
    const options = {
      hooks: (box: HTMLDivElement) => {
        let seen = false;
        return {
          render(data: { text: string }) {
            box.firstElementChild!.textContent = data.text;
            if (data.text === 'Hello') seen = false;
            if (data.text === 'Seed') seen = true;
          },
          take() {
            if (!seen) {
              // Measure and put back: a write all the same.
              box.style.width = 'auto';
              box.style.removeProperty('width');
            }
            return fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 50, ease: 'linear' }
            );
          },
        };
      },
    };
    const schedule = [
      at(100, 'updateAction', { data: { text: 'Seed' } }),
      at(120, 'playAction'),
      at(200, 'stopAction'),
      at(800, 'updateAction', { data: { text: 'B' } }),
      at(900, 'playAction'),
    ];
    const x = await probedExport(schedule, options, 'watch');
    // Planned to the end first (a seek that plans on would start over at
    // Seed, which sets the flag).
    expect((await x.seek(2000)).status).toBe(200);
    expect((await x.seek(50)).status).toBe(200);
    const failed = await x.seek(1000);
    expect(failed.status).toBe(500);
    expect(failed.message).toContain(
      'take() of "tempo-test" changed the stage'
    );
    expect(failed.message).toContain('render()');
    expect(x.drops).toEqual([]);
  });

  test('the first seek after planning and after a replaced schedule start over from the latest candidate of their plan', async () => {
    const schedule = [
      at(100, 'playAction'),
      at(1000, 'stopAction'),
      at(2000, 'updateAction', { data: { text: 'B' } }),
      at(2500, 'playAction'),
    ];
    // After planning: from B at 2000, not from the load.
    const x = await probedExport(schedule);
    expect(x.made.candidates).toBeUndefined();
    expect((await x.seek(3000)).status).toBe(200);
    expect(x.made.candidates).toBe(1);
    expect(x.earliest()).toBe(2500);
    // From the load, when that is the latest at or before the time.
    const y = await probedExport(schedule);
    await y.seek(1200);
    expect(y.earliest()).toBeLessThan(1000);
    // A replaced schedule: the controller's redraw starts over from the
    // new plan's latest candidate (C at 2200) at the last time sought.
    await x.nrt.graphic.setActionsSchedule({
      schedule: [
        ...schedule.slice(0, 2),
        at(2200, 'updateAction', { data: { text: 'C' } }),
        at(2700, 'playAction'),
      ],
    });
    expect(x.earliest()).toBe(2700);
    expect(x.nrt.label.textContent).toBe('C');
    // And from the load when the new plan has no candidate before it.
    await x.nrt.graphic.setActionsSchedule({ schedule: schedule.slice(0, 2) });
    expect(x.earliest()).toBeLessThan(1000);
  });

  describe('checkpoints: false on the counter graphic of §6.17', () => {
    const counted = (checkpoints?: false) => ({
      hooks: (box: HTMLDivElement) => {
        let count = 0;
        return {
          ...(checkpoints === false && { checkpoints }),
          render(data: { text: string }) {
            box.firstElementChild!.textContent = data.text;
            if (data.text === 'Hello') count = 0;
          },
          take: () =>
            fromTo(
              box,
              { x: 0 },
              { x: 10 * ++count, duration: 50, ease: 'linear' }
            ),
          takeout: () =>
            fromTo(box, { x: 10 }, { x: 0, duration: 100, ease: 'linear' }),
        };
      },
    });
    const actions: Action[] = [
      [110, (g) => g.playAction({})],
      [1010, (g) => g.stopAction({})],
      [1510, (g) => g.updateAction({ data: { text: 'B' } })],
      [2010, (g) => g.playAction({})],
    ];
    test('off: export builds from the load and draws what live draws', async () => {
      const { candidates, frames } = await liveEqualsExport(
        actions,
        2600,
        counted(false)
      );
      expect(candidates).toBe(0);
      expect(frames.at(-1)![1]).toContain('translate: 20px');
    });
    test('on: a first seek at 2500 starts over from B and draws x = 30, the count the planning walk left, with no drop (it documents the contract)', async () => {
      const x = await probedExport(
        actions.map(([t], i) =>
          at(
            t,
            (
              [
                'playAction',
                'stopAction',
                'updateAction',
                'playAction',
              ] as const
            )[i]!,
            i === 2 ? { data: { text: 'B' } } : {}
          )
        ),
        counted()
      );
      // Before the on-air review's round 4 the checking renders after the walk
      // rendered the load data again and reset the count: x = 10.
      expect((await x.seek(2500)).frame).toContain('translate: 30px');
      expect(x.drops).toEqual([]);
    });
  });
});

describe('the checkpoints flag: false or left out, nothing else', () => {
  const bad: [unknown, string][] = [
    [true, 'true'],
    [0, '0'],
    [null, 'null'],
    ['false', '"false"'],
    [{}, 'an object'],
  ];
  const message = (shown: string) =>
    `tempo: "tempo-test": checkpoints must be false or left out, not ${shown}`;
  for (const renderType of ['realtime', 'non-realtime'] as const) {
    for (const [value, shown] of bad) {
      test(`${renderType}: checkpoints: ${shown} from setup() fails the load`, async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const g = makeGraphic({
          renderType,
          hooks: () => ({ checkpoints: value }) as never,
        });
        hosts.push(g.host);
        expect(await g.loaded).toEqual({
          statusCode: 500,
          statusMessage: message(shown),
        });
      });
    }
    test(`${renderType}: checkpoints: 0 beside a rest() hook fails the load`, async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const g = makeGraphic({
        renderType,
        hooks: (box) =>
          ({
            checkpoints: 0,
            rest: () => set(box, { opacity: 0 }),
          }) as never,
      });
      hosts.push(g.host);
      expect(await g.loaded).toEqual({
        statusCode: 500,
        statusMessage: message('0'),
      });
    });
    test(`${renderType}: checkpoints: 0 a render sets for some data fails that render`, async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      // Its own graphic: makeGraphic spreads the hooks into a new object,
      // which a render here must change.
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const clock = manualClock();
      const graphic = createTempoGraphic(host, descriptorOf(1), {
        url: 'https://renderer.example/flag-from-render.mjs',
        setup(g) {
          const label = document.createElement('span');
          g.stage.append(label);
          const h: Record<string, unknown> = {
            render(data: { text: string }) {
              label.textContent = data.text;
              if (data.text === 'B') h.checkpoints = 0;
              else delete h.checkpoints;
            },
            actions: { flash: () => undefined, nothing: () => undefined },
          };
          return h as never;
        },
      });
      const g = {
        graphic,
        loaded: graphic.load({
          renderType,
          renderCharacteristics: { v_clock: clock.clock } as never,
        }),
      };
      expect(await g.loaded).toEqual({ statusCode: 200 });
      if (renderType === 'realtime') {
        const pending = g.graphic.updateAction({ data: { text: 'B' } });
        await clock.advance(100);
        expect(await pending).toMatchObject({
          statusCode: 500,
          statusMessage: message('0'),
        });
        return;
      }
      await g.graphic.setActionsSchedule({
        schedule: [at(500, 'updateAction', { data: { text: 'B' } })],
      });
      // The planning walk renders B, so the seek fails there.
      expect(await g.graphic.goToTime({ timestamp: 600 })).toEqual({
        statusCode: 500,
        statusMessage: message('0'),
      });
    });
    for (const withReset of [false, true]) {
      test(`${renderType}: checkpoints: 0 from setup() fails the load before any other hook${withReset ? ', with a reset() hook' : ''}, though the render deletes it`, async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        // Sol's reproduction (review round 1): the render deleted the flag
        // before the after-render checks read it, so the load passed.
        const host = document.createElement('div');
        document.body.append(host);
        hosts.push(host);
        const calls: string[] = [];
        const graphic = createTempoGraphic(host, descriptorOf(1), {
          url: 'https://renderer.example/flag-from-setup.mjs',
          setup() {
            const h: Record<string, unknown> = {
              checkpoints: 0,
              build() {
                calls.push('build');
              },
              prepare() {
                calls.push('prepare');
                return undefined;
              },
              render() {
                calls.push('render');
                delete h.checkpoints;
              },
              // Pins the order inside the rest state: the check comes
              // before rest() plays (Fable, review round 2).
              rest() {
                calls.push('rest');
              },
              actions: { flash: () => undefined, nothing: () => undefined },
            };
            if (withReset) {
              h.reset = () => {
                calls.push('reset');
              };
            }
            return h as never;
          },
        });
        expect(
          await graphic.load({
            renderType,
            renderCharacteristics: { v_clock: manualClock().clock } as never,
          })
        ).toEqual({ statusCode: 500, statusMessage: message('0') });
        expect(calls).toEqual([]);
      });
    }
    test(`${renderType}: a render that sets checkpoints: 0 and throws reports its own error`, async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const clock = manualClock();
      const graphic = createTempoGraphic(host, descriptorOf(1), {
        url: 'https://renderer.example/flag-and-throw.mjs',
        setup(g) {
          const label = document.createElement('span');
          g.stage.append(label);
          const h: Record<string, unknown> = {
            render(data: { text: string }) {
              label.textContent = data.text;
              if (data.text !== 'B') return;
              h.checkpoints = 0;
              throw new Error('render broke');
            },
            actions: { flash: () => undefined, nothing: () => undefined },
          };
          return h as never;
        },
      });
      expect(
        await graphic.load({
          renderType,
          renderCharacteristics: { v_clock: clock.clock } as never,
        })
      ).toEqual({ statusCode: 200 });
      if (renderType === 'realtime') {
        const pending = graphic.updateAction({ data: { text: 'B' } });
        await clock.advance(100);
        expect(await pending).toMatchObject({
          statusCode: 500,
          statusMessage: 'render broke',
        });
        return;
      }
      await graphic.setActionsSchedule({
        schedule: [at(500, 'updateAction', { data: { text: 'B' } })],
      });
      expect(await graphic.goToTime({ timestamp: 600 })).toEqual({
        statusCode: 500,
        statusMessage: 'render broke',
      });
    });
  }
  test('left out, undefined and false load as before: candidates with the first two, none with false', async () => {
    const schedule = [
      at(100, 'playAction'),
      at(500, 'stopAction'),
      at(1000, 'updateAction', { data: { text: 'B' } }),
      at(1100, 'playAction'),
    ];
    const candidates: (number | undefined)[] = [];
    for (const extra of [
      {},
      { checkpoints: undefined },
      { checkpoints: false },
    ]) {
      const live = makeGraphic({ hooks: () => extra as never });
      hosts.push(live.host);
      expect(await live.loaded).toEqual({ statusCode: 200 });
      const x = await probedExport(schedule, { hooks: () => extra as never });
      expect(await x.nrt.loaded).toEqual({ statusCode: 200 });
      expect((await x.seek(1200)).status).toBe(200);
      expect(x.drops).toEqual([]);
      candidates.push(x.made.candidates);
    }
    expect(candidates[0]).toBeGreaterThan(0);
    expect(candidates[1]).toBe(candidates[0]);
    expect(candidates[2]).toBe(0);
  });
});

describe('the checkpoints flag after a render that throws or refuses', () => {
  const flagError =
    'tempo: "tempo-test": checkpoints must be false or left out, not 0';
  /**
   * A graphic whose render of `T` sets `checkpoints: 0` and throws, of `R`
   * sets it and refuses (a bind error), and of anything else leaves the
   * flag (`keep`) or removes it (`clear`).
   */
  const flagged = (
    renderType: 'realtime' | 'non-realtime',
    prev: 'keep' | 'clear'
  ) => {
    const host = document.createElement('div');
    document.body.append(host);
    hosts.push(host);
    const clock = manualClock();
    const graphic = createTempoGraphic(host, descriptorOf(1), {
      url: 'https://renderer.example/flag-after-throw.mjs',
      setup(g) {
        const label = document.createElement('span');
        g.stage.append(label);
        const h: Record<string, unknown> = {
          render(data: { text: string }) {
            label.textContent = data.text;
            if (data.text === 'T' || data.text === 'R') {
              h.checkpoints = 0;
              if (data.text === 'T') throw new Error('render broke');
              throw new TempoError('bind', 'render refused');
            }
            if (prev === 'clear') delete h.checkpoints;
          },
          actions: { flash: () => undefined, nothing: () => undefined },
        };
        return h as never;
      },
    });
    const loaded = graphic.load({
      renderType,
      renderCharacteristics: { v_clock: clock.clock } as never,
    });
    return { graphic, clock, loaded };
  };
  const status = (r: { statusCode: number; statusMessage?: string }) =>
    r.statusCode === 200 ? 200 : `${r.statusCode} ${r.statusMessage}`;
  // [what the render does, what other data's render does with the flag,
  // the mode, the update or seek with it and the next one].
  const cases: [
    'T' | 'R',
    'keep' | 'clear',
    'realtime' | 'non-realtime',
    unknown[],
  ][] = [
    // Live: an error that is not a refusal is the update's; the recovery
    // render reads the flag but sends its error to the console, and the
    // next render (C) fails on it.
    ['T', 'keep', 'realtime', ['500 render broke', `500 ${flagError}`]],
    ['T', 'clear', 'realtime', ['500 render broke', 200]],
    // After a refusal the previous data is rendered again in the same
    // update: a flag still there fails it, one it removes leaves the
    // refusal.
    ['R', 'keep', 'realtime', [`500 ${flagError}`, `500 ${flagError}`]],
    ['R', 'clear', 'realtime', ['400 render refused', 200]],
    // Export: the seek fails with the render's error, and the next seek
    // reads the flag at its first render, the load data's.
    ['T', 'keep', 'non-realtime', ['500 render broke', `500 ${flagError}`]],
    ['T', 'clear', 'non-realtime', ['500 render broke', '500 render broke']],
    // After a refusal the planning walk starts again from the load, in the
    // same seek: the load data's render decides. Drawn, each seek past the
    // refused update answers its refusal (item 82).
    ['R', 'keep', 'non-realtime', [`500 ${flagError}`, `500 ${flagError}`]],
    [
      'R',
      'clear',
      'non-realtime',
      ['400 render refused', '400 render refused'],
    ],
  ];
  for (const [kind, prev, renderType, expected] of cases) {
    test(`${renderType}: a render that sets checkpoints: 0 and ${kind === 'T' ? 'throws' : 'refuses'}, other data's render ${prev === 'keep' ? 'keeping' : 'removing'} the flag`, async () => {
      const logged = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      onTestFinished(() => logged.mockRestore());
      const { graphic, clock, loaded } = flagged(renderType, prev);
      expect(await loaded).toEqual({ statusCode: 200 });
      const got: unknown[] = [];
      if (renderType === 'realtime') {
        for (const text of [kind, 'C']) {
          const pending = graphic.updateAction({ data: { text } });
          await clock.advance(clock.now + 100);
          got.push(status(await pending));
          if (text === 'T') {
            // The recovery render's read, after the render's own error.
            expect(
              logged.mock.calls.some(
                ([e]) => (e as Error)?.message === flagError
              )
            ).toBe(prev === 'keep');
          }
        }
      } else {
        await graphic.setActionsSchedule({
          schedule: [at(500, 'updateAction', { data: { text: kind } })],
        });
        for (const timestamp of [600, 700]) {
          got.push(status(await graphic.goToTime({ timestamp })));
        }
      }
      expect(got).toEqual(expected);
    });
  }
});

describe('the checkpoints flag and the write after a render', () => {
  for (const renderType of ['realtime', 'non-realtime'] as const) {
    for (const clears of [true, false]) {
      test(`${renderType}: a flag a render sets ${clears ? "passes when a tween's format removes it in the write after the render" : 'fails the render when the format leaves it'}`, async () => {
        const logged = vi
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);
        onTestFinished(() => logged.mockRestore());
        const host = document.createElement('div');
        document.body.append(host);
        hosts.push(host);
        const clock = manualClock();
        const graphic = createTempoGraphic(host, descriptorOf(1), {
          url: 'https://renderer.example/flag-and-format.mjs',
          setup(g) {
            const counter = document.createElement('span');
            g.stage.append(counter);
            const h: Record<string, unknown> = {
              render(data: { text: string }) {
                if (data.text !== 'B') return;
                h.checkpoints = 0;
                // Moves the counter's text, so the write after the render
                // writes it again, through format.
                counter.textContent = 'B';
              },
              take: () =>
                to(counter, {
                  text: {
                    from: 0,
                    to: 100,
                    format: (n: number) => {
                      if (clears) delete h.checkpoints;
                      return String(Math.round(n));
                    },
                  },
                  duration: 10_000,
                  ease: 'linear',
                }),
              update: () => ({}),
              actions: { flash: () => undefined, nothing: () => undefined },
            };
            return h as never;
          },
        });
        expect(
          await graphic.load({
            renderType,
            renderCharacteristics: { v_clock: clock.clock } as never,
          })
        ).toEqual({ statusCode: 200 });
        const expected = clears
          ? { statusCode: 200 }
          : {
              statusCode: 500,
              statusMessage:
                'tempo: "tempo-test": checkpoints must be false or left out, not 0',
            };
        if (renderType === 'realtime') {
          // The take runs on: its counter is written after the render.
          void graphic.playAction({});
          await clock.advance(200);
          const pending = graphic.updateAction({ data: { text: 'B' } });
          await clock.advance(400);
          expect(await pending).toMatchObject(expected);
          return;
        }
        await graphic.setActionsSchedule({
          schedule: [
            at(100, 'playAction'),
            at(500, 'updateAction', { data: { text: 'B' } }),
          ],
        });
        expect(await graphic.goToTime({ timestamp: 600 })).toEqual(expected);
      });
    }
  }
});

describe('the checkpoints flag: where the read after a failed render falls', () => {
  const flagError =
    'tempo: "tempo-test": checkpoints must be false or left out, not 0';
  const status = (r: { statusCode: number; statusMessage?: string }) =>
    r.statusCode === 200
      ? 200
      : `${r.statusCode} ${r.statusMessage === flagError ? 'flag' : r.statusMessage}`;
  type Hooks = Record<string, unknown>;
  /**
   * A graphic whose render logs `r:<text>` in `log` and then calls
   * `render`; `more` adds hooks. `logged` holds the console's errors, by
   * message, the flag's as `flag`.
   */
  const flagged = (
    renderType: 'realtime' | 'non-realtime',
    render: (text: string, h: Hooks) => void,
    more: (h: Hooks) => Hooks = () => ({})
  ) => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((e) => {
      const message = (e as Error)?.message;
      logged.push(message === flagError ? 'flag' : message);
    });
    onTestFinished(() => spy.mockRestore());
    const host = document.createElement('div');
    document.body.append(host);
    hosts.push(host);
    const clock = manualClock();
    const log: string[] = [];
    const graphic = createTempoGraphic(host, descriptorOf(1), {
      url: 'https://renderer.example/flag-read.mjs',
      setup(g) {
        const label = document.createElement('span');
        g.stage.append(label);
        const h: Hooks = {
          render(data: { text: string }) {
            log.push(`r:${data.text}`);
            label.textContent = data.text;
            render(data.text, h);
          },
          take: () =>
            fromTo(
              label,
              { opacity: 0 },
              { opacity: 1, duration: 100, ease: 'linear' }
            ),
          takeout: () =>
            to(label, { opacity: 0, duration: 100, ease: 'linear' }),
          actions: { flash: () => undefined, nothing: () => undefined },
        };
        Object.assign(h, more(h));
        return h as never;
      },
    });
    const loaded = graphic.load({
      renderType,
      renderCharacteristics: { v_clock: clock.clock } as never,
    });
    /** Live: the action, with the clock moved on, as its status. */
    const live = async (action: Promise<{ statusCode: number }>) => {
      await clock.advance(clock.now + 300);
      return status(await action);
    };
    /** Export: each seek's status, `seek <t>` logged before it. */
    const seeks = async (...timestamps: number[]) => {
      const got = [];
      for (const timestamp of timestamps) {
        log.push(`seek ${timestamp}`);
        got.push(status(await graphic.goToTime({ timestamp })));
      }
      return got;
    };
    return { graphic, loaded, log, logged, live, seeks };
  };
  /** `checkpoints: 0` as a getter that logs `read` at each read. */
  const recording = (h: Hooks, log: string[]) =>
    Object.defineProperty(h, 'checkpoints', {
      configurable: true,
      enumerable: true,
      get: () => (log.push('read'), 0),
    });

  // Item 151: earlier data's renders clear the flag, so a seek before the
  // render that throws answers 200, as live does, and notes the failure.
  // The seek past it answers the render's error from that note, rendering
  // nothing, and drops the plan, as a walk that throws does: the next seek
  // plans again from the load, so T's render runs (and throws) again.
  test('non-realtime: a seek before the render that throws answers 200; the seek past it drops the plan, and the next one plans again', async () => {
    const g = flagged('non-realtime', (text, h) => {
      if (text !== 'T') return void delete h.checkpoints;
      recording(h, g.log);
      throw new Error('render broke');
    });
    expect(await g.loaded).toEqual({ statusCode: 200 });
    await g.graphic.setActionsSchedule({
      schedule: [at(500, 'updateAction', { data: { text: 'T' } })],
    });
    expect(await g.seeks(300, 600, 700)).toEqual([
      200,
      '500 render broke',
      '500 render broke',
    ]);
    const during = (t: number) => {
      const from = g.log.indexOf(`seek ${t}`);
      const next = g.log.findIndex((e, i) => i > from && e.startsWith('seek '));
      return g.log.slice(from + 1, next < 0 ? undefined : next);
    };
    expect(during(300)).toContain('r:T');
    expect(during(600)).toEqual([]);
    expect(during(700)).toContain('r:T');
  });

  for (const renderType of ['realtime', 'non-realtime'] as const) {
    test(`${renderType}: the render that throws is read ${renderType === 'realtime' ? 'not at all' : 'at once, its error dropped'}`, async () => {
      // T installs a getter and throws; any other render removes it.
      const g = flagged(renderType, (text, h) => {
        if (text !== 'T') return void delete h.checkpoints;
        recording(h, g.log);
        throw new Error('render broke');
      });
      expect(await g.loaded).toEqual({ statusCode: 200 });
      if (renderType === 'realtime') {
        g.log.length = 0;
        expect(
          await g.live(g.graphic.updateAction({ data: { text: 'T' } }))
        ).toBe('500 render broke');
        // The recovery render removes the getter before any read.
        expect(g.log).toEqual(['r:T', 'r:Hello']);
        return;
      }
      await g.graphic.setActionsSchedule({
        schedule: [at(500, 'updateAction', { data: { text: 'T' } })],
      });
      expect(await g.seeks(600)).toEqual(['500 render broke']);
      expect(g.log.slice(g.log.indexOf('r:T'))).toEqual(['r:T', 'read']);
    });
  }

  test('non-realtime: a walk that planned on from a candidate plans again from the load in the same seek, which reads the flag', async () => {
    // Fable's case: T sets the flag and throws. Planned on from a
    // candidate (after the seek to 1200), the walk goes back to the load,
    // whose render reads the flag. Planned from the load, T's error stands.
    for (const prev of ['keep', 'clear'] as const) {
      for (const first of [[1200], []]) {
        const g = flagged('non-realtime', (text, h) => {
          if (text === 'T') {
            h.checkpoints = 0;
            throw new Error('render broke');
          }
          if (prev === 'clear') delete h.checkpoints;
        });
        expect(await g.loaded).toEqual({ statusCode: 200 });
        await g.graphic.setActionsSchedule({
          schedule: [
            at(100, 'playAction'),
            at(300, 'stopAction'),
            at(1000, 'updateAction', { data: { text: 'B' } }),
            at(1100, 'playAction'),
            at(1300, 'stopAction'),
            at(1800, 'updateAction', { data: { text: 'D' } }),
            at(1900, 'playAction'),
            at(2100, 'stopAction'),
            at(3000, 'updateAction', { data: { text: 'T' } }),
            at(3500, 'playAction'),
          ],
        });
        const got = await g.seeks(...first, 3100, 3200);
        const broke = '500 render broke';
        expect([prev, first, got]).toEqual([
          prev,
          first,
          [
            ...first.map(() => 200),
            ...(prev === 'clear'
              ? [broke, broke]
              : first.length > 0
                ? ['500 flag', '500 flag']
                : [broke, '500 flag']),
          ],
        ]);
      }
    }
  });

  test('non-realtime: a build from a candidate whose render throws starts again from the load in the same seek', async () => {
    for (const prev of ['keep', 'clear'] as const) {
      let breakB = false;
      const g = flagged('non-realtime', (text, h) => {
        if (text === 'B' && breakB) {
          breakB = false;
          h.checkpoints = 0;
          throw new Error('render broke');
        }
        if (prev === 'clear') delete h.checkpoints;
      });
      expect(await g.loaded).toEqual({ statusCode: 200 });
      await g.graphic.setActionsSchedule({
        schedule: [
          at(100, 'playAction'),
          at(300, 'stopAction'),
          at(1000, 'updateAction', { data: { text: 'B' } }),
          at(1100, 'playAction'),
          at(1300, 'stopAction'),
        ],
      });
      expect(await g.seeks(1400, 200)).toEqual([200, 200]);
      breakB = true;
      g.log.length = 0;
      expect(await g.seeks(1200)).toEqual([prev === 'keep' ? '500 flag' : 200]);
      // From the candidate at B, then from the load.
      expect(g.log.slice(0, 3)).toEqual(['seek 1200', 'r:B', 'r:Hello']);
    }
  });

  test('non-realtime: after a refusal on air the walk renders the previous data, whose read decides', async () => {
    for (const prev of ['keep', 'clear'] as const) {
      const g = flagged('non-realtime', (text, h) => {
        if (text === 'R') {
          recording(h, g.log);
          throw new TempoError('bind', 'render refused');
        }
        if (text === 'B' && prev === 'clear') delete h.checkpoints;
      });
      expect(await g.loaded).toEqual({ statusCode: 200 });
      await g.graphic.setActionsSchedule({
        schedule: [
          at(100, 'playAction'),
          at(500, 'updateAction', { data: { text: 'B' } }),
          at(1000, 'updateAction', { data: { text: 'R' } }),
        ],
      });
      // Drawn, past the refused update: its refusal (item 82).
      expect(await g.seeks(1300)).toEqual([
        prev === 'keep' ? '500 flag' : '400 render refused',
      ]);
      const r = g.log.indexOf('r:R');
      expect(g.log.slice(r, r + 3)).toEqual(['r:R', 'read', 'r:B']);
    }
  });

  test('realtime: off air, when the previous data refuses as well, the update returns that refusal with no read', async () => {
    let refuseP = false;
    const g = flagged('realtime', (text, h) => {
      if (text === 'R') {
        recording(h, g.log);
        refuseP = true;
        throw new TempoError('bind', 'render refused');
      }
      if (text === 'P' && refuseP) {
        throw new TempoError('bind', 'old data refused');
      }
    });
    expect(await g.loaded).toEqual({ statusCode: 200 });
    expect(await g.live(g.graphic.updateAction({ data: { text: 'P' } }))).toBe(
      200
    );
    g.log.length = 0;
    expect(await g.live(g.graphic.updateAction({ data: { text: 'R' } }))).toBe(
      '400 old data refused'
    );
    expect(g.log).toEqual(['r:R', 'r:P']);
    // Still there: the next render that completes reads it.
    expect(await g.live(g.graphic.updateAction({ data: { text: 'C' } }))).toBe(
      '500 flag'
    );
  });

  test('realtime: a recovery render that throws before the read leaves the update its own error, and the flag to the next render', async () => {
    // The failed render's partial write breaks the recovery render; the
    // reset after it repairs it (Astra).
    let broken = false;
    const g = flagged(
      'realtime',
      (text, h) => {
        if (broken) throw new Error('recovery broke');
        if (text !== 'T') return;
        recording(h, g.log);
        broken = true;
        throw new Error('render broke');
      },
      () => ({
        reset() {
          broken = false;
        },
      })
    );
    expect(await g.loaded).toEqual({ statusCode: 200 });
    g.log.length = 0;
    expect(await g.live(g.graphic.updateAction({ data: { text: 'T' } }))).toBe(
      '500 render broke'
    );
    expect(g.log).toEqual(['r:T', 'r:Hello']);
    expect(g.logged).toContain('recovery broke');
    expect(g.logged).not.toContain('flag');
    expect(await g.live(g.graphic.updateAction({ data: { text: 'C' } }))).toBe(
      '500 flag'
    );
  });

  for (const action of ['updateAction', 'stopAction'] as const) {
    test(`realtime: a takeout that sets the flag and does not bind fails the ${action} with the flag's error at the off-air render`, async () => {
      // Opus's case.
      const g = flagged(
        'realtime',
        () => undefined,
        (h) => ({
          takeout: () => {
            h.checkpoints = 0;
            return to(document.createElement('i'), {
              opacity: 0,
              duration: 100,
            });
          },
          update: () => undefined,
        })
      );
      expect(await g.loaded).toEqual({ statusCode: 200 });
      expect(await g.live(g.graphic.playAction({}))).toBe(200);
      const pending =
        action === 'updateAction'
          ? g.graphic.updateAction({ data: { text: 'B' } })
          : g.graphic.stopAction({});
      expect(await g.live(pending)).toBe('500 flag');
      expect(g.graphic.onAir).toBe(false);
      // The bind error is not reported.
      expect(g.logged).toContain('flag');
      expect(g.logged.every((m) => m === 'flag')).toBe(true);
    });
  }

  test('realtime: a refusal on air goes off air, and the off-air render reads the flag', async () => {
    for (const prev of ['keep', 'clear'] as const) {
      const g = flagged(
        'realtime',
        (text, h) => {
          if (text === 'R') {
            h.checkpoints = 0;
            throw new TempoError('bind', 'render refused');
          }
          if (prev === 'clear') delete h.checkpoints;
        },
        () => ({ update: () => ({}) })
      );
      expect(await g.loaded).toEqual({ statusCode: 200 });
      expect(await g.live(g.graphic.playAction({}))).toBe(200);
      const got = [];
      for (const text of ['R', 'C']) {
        got.push(await g.live(g.graphic.updateAction({ data: { text } })));
      }
      expect([prev, got, g.graphic.onAir]).toEqual([
        prev,
        prev === 'keep'
          ? ['500 flag', '500 flag']
          : ['400 render refused', 200],
        false,
      ]);
    }
  });

  for (const renderType of ['realtime', 'non-realtime'] as const) {
    test(`${renderType}: the first read comes after the controller looks up reset`, async () => {
      // Sol's case: a reset getter that removes the flag from setup()
      // runs before the first read, so the load passes.
      const log: string[] = [];
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const graphic = createTempoGraphic(host, descriptorOf(1), {
        url: 'https://renderer.example/flag-reset-getter.mjs',
        setup() {
          const h: Hooks = {
            checkpoints: 0,
            render: () => void log.push('render'),
            actions: { flash: () => undefined, nothing: () => undefined },
          };
          Object.defineProperty(h, 'reset', {
            enumerable: true,
            configurable: true,
            get() {
              log.push('get reset');
              delete h.checkpoints;
              return () => void log.push('reset()');
            },
          });
          return h as never;
        },
      });
      expect(
        await graphic.load({
          renderType,
          renderCharacteristics: { v_clock: manualClock().clock } as never,
        })
      ).toEqual({ statusCode: 200 });
      expect(log.slice(0, 2)).toEqual(['get reset', 'reset()']);
    });
  }

  // Export: a read that finds the flag in a build or a walk from a
  // candidate throws there, and core makes that a drop or the fallback, as
  // other errors there: the seek starts again from the load, and fails with
  // the flag's error only if a read there finds the flag. "clear": the load
  // data's render removes it. Each render sets the flag once, by a getter
  // that logs its reads.
  const resumedWalk = (last: string) => [
    at(100, 'playAction'),
    at(300, 'stopAction'),
    at(1000, 'updateAction', { data: { text: 'B' } }),
    at(1100, 'playAction'),
    at(1300, 'stopAction'),
    at(1800, 'updateAction', { data: { text: 'D' } }),
    at(1900, 'playAction'),
    at(2100, 'stopAction'),
    at(3000, 'updateAction', { data: { text: last } }),
    at(3500, 'playAction'),
  ];

  test('non-realtime: a build from a candidate whose render sets the flag and completes is a drop, and the same seek builds from the load', async () => {
    // Opus and Fable's case, on the schedule of the build from a candidate
    // above.
    for (const prev of ['keep', 'clear'] as const) {
      let arm = false;
      const g = flagged('non-realtime', (text, h) => {
        if (text === 'B' && arm) {
          arm = false;
          recording(h, g.log);
        } else if (text === 'Hello' && prev === 'clear') delete h.checkpoints;
      });
      expect(await g.loaded).toEqual({ statusCode: 200 });
      await g.graphic.setActionsSchedule({
        schedule: [
          at(100, 'playAction'),
          at(300, 'stopAction'),
          at(1000, 'updateAction', { data: { text: 'B' } }),
          at(1100, 'playAction'),
          at(1300, 'stopAction'),
        ],
      });
      expect(await g.seeks(1400, 200)).toEqual([200, 200]);
      arm = true;
      g.log.length = 0;
      const got = await g.seeks(1200);
      expect([prev, got, g.log]).toEqual([
        prev,
        [prev === 'keep' ? '500 flag' : 200],
        prev === 'keep'
          ? ['seek 1200', 'r:B', 'read', 'r:Hello', 'read']
          : ['seek 1200', 'r:B', 'read', 'r:Hello', 'r:B'],
      ]);
    }
  });

  test('non-realtime: a walk that planned on from a candidate, whose render sets the flag and completes, falls back to the load in the same seek', async () => {
    // Fable's resumed walk, T setting the flag once and completing.
    for (const prev of ['keep', 'clear'] as const) {
      let once = true;
      const g = flagged('non-realtime', (text, h) => {
        if (text === 'T' && once) {
          once = false;
          recording(h, g.log);
        } else if (text === 'Hello' && prev === 'clear') delete h.checkpoints;
      });
      expect(await g.loaded).toEqual({ statusCode: 200 });
      await g.graphic.setActionsSchedule({ schedule: resumedWalk('T') });
      const got = await g.seeks(1200, 3100, 3200);
      const from = g.log.indexOf('seek 3100');
      expect([prev, got, g.log.slice(from, from + 6)]).toEqual([
        prev,
        prev === 'keep' ? [200, '500 flag', '500 flag'] : [200, 200, 200],
        prev === 'keep'
          ? ['seek 3100', 'r:D', 'r:T', 'read', 'r:Hello', 'read']
          : ['seek 3100', 'r:D', 'r:T', 'read', 'r:Hello', 'r:B'],
      ]);
    }
  });

  test("non-realtime: after a refusal in a walk that planned on from a candidate, the previous data's read throws and the walk falls back to the load", async () => {
    // Astra's trace: R, on air, sets the flag and refuses once; D, the
    // previous data, renders and its read throws; the fallback renders
    // the load data.
    for (const prev of ['keep', 'clear'] as const) {
      let once = true;
      const g = flagged('non-realtime', (text, h) => {
        if (text === 'R' && once) {
          once = false;
          recording(h, g.log);
          throw new TempoError('bind', 'render refused');
        }
        if (text === 'Hello' && prev === 'clear') delete h.checkpoints;
      });
      expect(await g.loaded).toEqual({ statusCode: 200 });
      await g.graphic.setActionsSchedule({
        schedule: resumedWalk('R').filter((e) => e.timestamp !== 2100),
      });
      const got = await g.seeks(1200, 3100);
      const r = g.log.indexOf('r:R');
      expect([prev, got, g.log.slice(r, r + 5)]).toEqual([
        prev,
        [200, prev === 'keep' ? '500 flag' : 200],
        ['r:R', 'read', 'r:D', 'read', 'r:Hello'],
      ]);
    }
  });

  test("realtime: a reset() that throws after the recovery render replaces the flag's error there", async () => {
    // Sol and Astra's case: the recovery render reads the flag, then
    // reset() throws; the flag's error is never reported.
    let broken = false;
    const g = flagged(
      'realtime',
      (text, h) => {
        if (text !== 'T') return;
        recording(h, g.log);
        broken = true;
        throw new Error('render broke');
      },
      () => ({
        reset() {
          if (broken) throw new Error('reset broke');
        },
      })
    );
    expect(await g.loaded).toEqual({ statusCode: 200 });
    g.log.length = 0;
    expect(await g.live(g.graphic.updateAction({ data: { text: 'T' } }))).toBe(
      '500 render broke'
    );
    // The recovery render read the flag, and reset() replaced its error.
    expect(g.log).toEqual(['r:T', 'r:Hello', 'read']);
    expect(g.logged).toEqual(['reset broke', 'render broke']);
  });
});

describe('tempo, non-real time with checkpoints: directed cases that document the contract (§7)', () => {
  // What export draws here is not a behaviour to keep: each graphic breaks
  // the render contract or what taktful asks besides it.
  type G = Graphic<ReturnType<typeof descriptorOf>>;
  type Data = { text: string };
  const label = (box: HTMLElement) => box.firstElementChild as HTMLElement;
  const actionsOf = (schedule: ScheduledAction[]): Action[] =>
    schedule.map((e) => [
      e.timestamp,
      (g) =>
        (g as never as Record<string, (p: object) => unknown>)[e.action.type]!(
          e.action.params ?? {}
        ),
    ]);

  test('a take whose hook adds an on-air class: a seek back that is a single write keeps it; the test mode names the take', async () => {
    const hooks = (box: HTMLDivElement) => ({
      take() {
        box.classList.add('on-air');
        return fromTo(
          box,
          { opacity: 0 },
          { opacity: 1, duration: 300, ease: 'linear' }
        );
      },
    });
    const schedule = [at(1010, 'playAction')];
    const [live] = await liveAt(actionsOf(schedule), [900], { hooks });
    expect(live).not.toContain('on-air');
    for (const options of [
      { hooks },
      {
        hooks: (b: HTMLDivElement) => ({
          ...hooks(b),
          checkpoints: false as const,
        }),
      },
    ]) {
      const x = await probedExport(schedule, options);
      expect((await x.seek(1500)).status).toBe(200);
      expect((await x.seek(900)).frame).toContain('class=on-air');
      // A first seek shows it too: the planning walk called the take.
      const first = await probedExport(schedule, options);
      expect((await first.seek(900)).frame).toContain('class=on-air');
    }
    const checked = await probedExport(schedule, { hooks }, 'check');
    const failed = await checked.seek(1500);
    expect(failed.status).toBe(500);
    expect(failed.message).toContain(
      'take() of "tempo-test" changed the stage'
    );
  });

  test('a hold() that counts in a closure the take reads: live 0.1, export 0; the test mode throws at no call', async () => {
    const options = {
      stepCount: 0,
      hooks: (box: HTMLDivElement) => {
        let counter = 0;
        return {
          render(data: Data) {
            label(box).textContent = data.text;
            if (data.text === 'Hello') counter = 0;
          },
          hold: () => {
            counter++;
            return 2000;
          },
          take: () =>
            fromTo(
              box,
              { opacity: 0 },
              { opacity: counter / 10, duration: 100, ease: 'linear' }
            ),
        };
      },
    };
    const schedule = [at(110, 'playAction')];
    const [live] = await liveAt(actionsOf(schedule), [500], options);
    expect(live).toContain('opacity: 0.1');
    for (const mode of [undefined, 'check'] as const) {
      const x = await probedExport(schedule, options, mode);
      const { status, frame } = await x.seek(500);
      expect(status).toBe(200);
      expect(frame).toMatch(/opacity: 0[;}]/);
    }
    const off = await probedExport(schedule, {
      ...options,
      hooks: (box: HTMLDivElement) => ({
        ...options.hooks(box),
        checkpoints: false as const,
      }),
    });
    expect((await off.seek(500)).frame).toMatch(/opacity: 0[;}]/);
  });

  test('a hold() that sets data-held on the stage: the test mode throws at the hold() call in planning', async () => {
    const options = {
      stepCount: 0,
      hooks: (_box: HTMLDivElement, g: G) => ({
        hold: () => {
          g.stage.dataset.held = '1';
          return 1000;
        },
      }),
    };
    const x = await probedExport([at(110, 'playAction')], options, 'check');
    const failed = await x.seek(500);
    expect(failed.status).toBe(500);
    expect(failed.message).toContain(
      'hold() of "tempo-test" changed the stage'
    );
  });

  describe('takes that write the stage element: the test mode throws at each', () => {
    const fade = (box: HTMLElement) =>
      fromTo(
        box,
        { opacity: 0 },
        { opacity: 1, duration: 300, ease: 'linear' }
      );
    const cases: [string, (box: HTMLDivElement, g: G) => void][] = [
      [
        'appends a child to the stage',
        (_b, g) => void g.stage.append(document.createElement('i')),
      ],
      ['clears the stage children', (_b, g) => g.stage.replaceChildren()],
      [
        "changes the stage's style and puts it back",
        (_b, g) => {
          g.stage.style.outline = '1px solid red';
          g.stage.style.removeProperty('outline');
        },
      ],
    ];
    for (const [name, write] of cases) {
      test(`a take that ${name}`, async () => {
        const options = {
          hooks: (box: HTMLDivElement, g: G) => ({
            take() {
              write(box, g);
              return fade(box);
            },
          }),
        };
        const x = await probedExport([at(110, 'playAction')], options, 'check');
        const failed = await x.seek(500);
        expect(failed.status).toBe(500);
        expect(failed.message).toContain(
          'take() of "tempo-test" changed the stage'
        );
      });
    }

    test("a host resize between seeks, which fit() answers by writing the stage's style: no error", async () => {
      for (const mode of ['check', 'watch'] as const) {
        const x = await probedExport([at(110, 'playAction')], {}, mode);
        expect((await x.seek(300)).status).toBe(200);
        // What fit() in stage.ts writes when the host resizes.
        x.nrt.graphic.stage.style.transform = 'translate(1px, 2px) scale(0.5)';
        expect((await x.seek(600)).status).toBe(200);
        // Any other write on the stage between seeks counts.
        x.nrt.graphic.stage.dataset.late = '1';
        const failed = await x.seek(700);
        expect(failed.status).toBe(500);
        expect(failed.message).toContain(
          'changed between calls into the graphic'
        );
      }
    });
  });

  // Issue 1: taktful/testing's mount() watches the hooks only
  // (v_tempoStageWatch: 'hooks'), so a test may write the stage between
  // seeks, as a motion test sets a value before a screenshot and puts it
  // back. The swap stopped as it runs, the takeout's frames past its end.
  describe("the stage watch kept to the hooks (v_tempoStageWatch: 'hooks')", () => {
    const hooksOnly = { v_tempoStageWatch: 'hooks' };
    const schedule = [at(10, 'playAction'), at(1110, 'stopAction')];
    /** Sets the label's opacity and puts it back, as a test between seeks. */
    const normalise = (nrt: { graphic: { stage: HTMLElement } }) => {
      const label = nrt.graphic.stage.querySelector('span')!;
      const was = label.style.getPropertyValue('opacity');
      label.style.setProperty('opacity', '0.5');
      if (was) label.style.setProperty('opacity', was);
      else label.style.removeProperty('opacity');
    };
    const seeks = [
      ...Array.from({ length: 27 }, (_, k) => 10 + k * 20),
      1110,
      1130,
      1150,
      1670,
      1700,
    ];

    test('a write between seeks is not checked: each frame as built from the load, as with no watch', async () => {
      for (const mode of ['watch', 'check'] as const) {
        const x = await probedExport(
          schedule,
          { hooks: swapHooks },
          mode,
          hooksOnly
        );
        const off = await probedExport(schedule, {
          hooks: (box, g) => ({ ...swapHooks!(box, g), checkpoints: false }),
        });
        for (const t of seeks) {
          const got = await x.seek(t);
          expect(got.status, `${mode} ${t}: ${got.message}`).toBe(200);
          expect(got.frame, `${mode} ${t}`).toBe((await off.seek(t)).frame);
          normalise(x.nrt);
        }
        // Past the takeout's end the graphic is gone.
        expect((await x.seek(1700)).frame).toBe(
          (await (await probedExport([], { hooks: swapHooks })).seek(0)).frame
        );
        expect(x.drops).toEqual([]);
      }
    });

    test('a hook that writes the stage still fails its seek', async () => {
      const x = await probedExport(
        [at(110, 'playAction')],
        {
          hooks: (box, g) => ({
            take() {
              g.stage.dataset.taken = '1';
              return fromTo(
                box,
                { opacity: 0 },
                { opacity: 1, duration: 300, ease: 'linear' }
              );
            },
          }),
        },
        'watch',
        hooksOnly
      );
      const failed = await x.seek(500);
      expect(failed.status).toBe(500);
      expect(failed.message).toContain(
        'take() of "tempo-test" changed the stage'
      );
    });

    // Its stated cost: a write a hook defers is not caught, as the watch
    // cannot tell it from a write by the test. The full watch catches it.
    for (const defer of ['a microtask', 'a timer'] as const) {
      test(`a take() that writes the stage from ${defer}: not caught, though the full watch catches it`, async () => {
        const options: Parameters<typeof makeGraphic>[0] = {
          hooks: (box, g) => ({
            take() {
              const write = () => void (g.stage.dataset.taken = '1');
              if (defer === 'a microtask') queueMicrotask(write);
              else setTimeout(write, 0);
              return fromTo(
                box,
                { opacity: 0 },
                { opacity: 1, duration: 300, ease: 'linear' }
              );
            },
          }),
        };
        const answers = [];
        for (const characteristics of [hooksOnly, {}]) {
          const x = await probedExport(
            [at(110, 'playAction')],
            options,
            'watch',
            characteristics
          );
          expect((await x.seek(500)).status).toBe(200);
          await new Promise((resolve) => setTimeout(resolve, 0));
          answers.push((await x.seek(600)).status);
        }
        expect(answers).toEqual([200, 500]);
      });
    }

    /** What failed: the schedule's set, or else the seek at `t`; or 'nothing'. */
    const failureAt = async (
      x: Awaited<ReturnType<typeof probedExport>>,
      t: number
    ) => {
      if (x.set instanceof Error) return x.set.message;
      const got = await x.seek(t);
      return got.status === 200 ? 'nothing' : String(got.message);
    };

    // prepare() writes the stage synchronously for new data. A schedule's
    // prepares run outside a seek, where the watch kept to the hooks drops
    // what lands: watched as a hook, it fails the schedule's set, naming
    // prepare(), in either watch.
    test('a prepare() that writes the stage synchronously fails as with the full watch', async () => {
      const options: Parameters<typeof makeGraphic>[0] = {
        hooks: (box) => ({
          prepare(data: { text: string }) {
            box.dataset.prepared = data.text;
            return Promise.resolve(data.text);
          },
        }),
      };
      const schedule = [
        at(10, 'updateAction', { data: { text: 'B' } }),
        at(20, 'playAction'),
      ];
      for (const characteristics of [hooksOnly, {}]) {
        const x = await probedExport(
          schedule,
          options,
          'watch',
          characteristics
        );
        const failure = await failureAt(x, 100);
        expect(failure, JSON.stringify(characteristics)).toContain(
          'prepare() of "tempo-test" changed the stage (data-prepared on div)'
        );
        // A hook that plans: not told to return an animation.
        expect(failure).toContain(
          'It is called to plan and writes nothing: write the page in render()'
        );
      }
    });

    // stepCount() runs in planning, whose writes the full watch drops too.
    test('a stepCount() that writes the stage fails, with the full watch too', async () => {
      const options: Parameters<typeof makeGraphic>[0] = {
        stepCount: -1,
        hooks: (box) => ({
          stepCount() {
            box.dataset.counted = '1';
            return 2;
          },
        }),
      };
      const schedule = [at(10, 'playAction'), at(600, 'playAction')];
      for (const characteristics of [hooksOnly, {}]) {
        const x = await probedExport(
          schedule,
          options,
          'watch',
          characteristics
        );
        expect(
          await failureAt(x, 700),
          JSON.stringify(characteristics)
        ).toContain(
          'stepCount() of "tempo-test" changed the stage (data-counted on div)'
        );
      }
    });

    // An async prepare() that writes the stage before its first await and
    // rejects after it: the watch's error replaces the promise, whose
    // rejection is handled, not left unhandled.
    test('an async prepare() that writes the stage, then rejects: the watch fails the schedule, and nothing is left unhandled', async () => {
      const node = (
        globalThis as unknown as {
          process: {
            on(event: 'unhandledRejection', f: (r: unknown) => void): void;
            off(event: 'unhandledRejection', f: (r: unknown) => void): void;
          };
        }
      ).process;
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => void unhandled.push(reason);
      node.on('unhandledRejection', onUnhandled);
      try {
        const options: Parameters<typeof makeGraphic>[0] = {
          hooks: (box) => ({
            async prepare(data: { text: string }) {
              if (data.text !== 'B') return data.text;
              box.dataset.prepared = data.text;
              await Promise.resolve();
              throw new Error('prepare() failed after its await');
            },
          }),
        };
        const schedule = [at(10, 'updateAction', { data: { text: 'B' } })];
        for (const characteristics of [hooksOnly, {}]) {
          const x = await probedExport(
            schedule,
            options,
            'watch',
            characteristics
          );
          expect(
            await failureAt(x, 100),
            JSON.stringify(characteristics)
          ).toContain(
            'prepare() of "tempo-test" changed the stage (data-prepared on div)'
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      } finally {
        node.off('unhandledRejection', onUnhandled);
      }
      expect(unhandled).toEqual([]);
    });

    // A schedule's prepares are calls into the graphic made outside a seek.
    // The full watch checks a write that came before such a call, as a seek
    // does, and the schedule fails; kept to the hooks, the watch drops it.
    /** What a schedule set after a seek, then a seek at `t`, failed with. */
    const resetAndSeek = async (
      x: Awaited<ReturnType<typeof probedExport>>,
      schedule: ScheduledAction[],
      t: number
    ) => {
      const set = await x.nrt.graphic.setActionsSchedule({ schedule }).then(
        () => undefined,
        (error: unknown) => error
      );
      if (set instanceof Error) return set.message;
      const got = await x.seek(t);
      return got.status === 200 ? 'nothing' : String(got.message);
    };
    const prepares = {
      prepare: (data: { text: string }) => Promise.resolve(data.text),
    };

    test('a take() that writes the stage from a timer, then a schedule with an update: the full watch fails it', async () => {
      const options: Parameters<typeof makeGraphic>[0] = {
        hooks: (box, g) => ({
          ...prepares,
          take() {
            setTimeout(() => void (g.stage.dataset.late = '1'), 0);
            return fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 300, ease: 'linear' }
            );
          },
        }),
      };
      const got = [];
      for (const characteristics of [hooksOnly, {}]) {
        const x = await probedExport(
          [at(110, 'playAction')],
          options,
          'watch',
          characteristics
        );
        expect((await x.seek(500)).status).toBe(200);
        await new Promise((resolve) => setTimeout(resolve, 0));
        got.push(
          await resetAndSeek(
            x,
            [
              at(110, 'playAction'),
              at(800, 'updateAction', { data: { text: 'B' } }),
            ],
            600
          )
        );
      }
      expect(got[0]).toBe('nothing');
      expect(got[1]).toContain(
        'changed between calls into the graphic (data-late on'
      );
    });

    test('a test that writes the stage between a seek and a schedule with an update: the full watch fails it', async () => {
      const options: Parameters<typeof makeGraphic>[0] = {
        hooks: () => prepares,
      };
      const got = [];
      for (const characteristics of [hooksOnly, {}]) {
        const x = await probedExport(
          [at(10, 'playAction')],
          options,
          'watch',
          characteristics
        );
        expect((await x.seek(100)).status).toBe(200);
        x.nrt.graphic.stage.dataset.test = '1';
        got.push(
          await resetAndSeek(
            x,
            [
              at(10, 'playAction'),
              at(110, 'updateAction', { data: { text: 'B' } }),
            ],
            120
          )
        );
      }
      expect(got[0]).toBe('nothing');
      expect(got[1]).toContain(
        'changed between calls into the graphic (data-test on'
      );
    });

    test("a graphic with its own seek(ms), which writes the stage, then a schedule with an update to new data: no error, in 'watch' and 'check'", async () => {
      // Its seek replaces the adapter's, whose check never ran for it; the
      // writes its seek makes aren't checked between calls either.
      const options: Parameters<typeof makeGraphic>[0] = {
        hooks: (box) => ({
          ...prepares,
          seek(ms: number) {
            box.dataset.ms = String(ms);
          },
        }),
      };
      for (const mode of ['watch', 'check'] as const) {
        const x = await probedExport([at(10, 'playAction')], options, mode, {});
        expect((await x.seek(600)).status).toBe(200);
        // New data, so the schedule calls prepare() again.
        expect(
          await resetAndSeek(
            x,
            [
              at(10, 'playAction'),
              at(700, 'updateAction', { data: { text: 'Z' } }),
            ],
            650
          )
        ).toBe('nothing');
      }
    });

    test("without it, 'watch' fails the seek after the write, naming a write from outside the graphic", async () => {
      const x = await probedExport(schedule, { hooks: swapHooks }, 'watch');
      const before = await x.seek(1130);
      expect(before.status).toBe(200);
      normalise(x.nrt);
      const failed = await x.seek(1670);
      expect(failed.status).toBe(500);
      expect(failed.message).toContain(
        'changed between calls into the graphic (style on span)'
      );
      expect(failed.message).toContain('a write from outside the graphic');
      // The seek drew nothing: the stage shows the frame before, on air.
      expect(failed.frame).toBe(before.frame);
      // The next seek draws.
      expect((await x.seek(1670)).status).toBe(200);
    });
  });

  test("a take that sets an input's value: the test mode does not throw (the watch's documented gap)", async () => {
    const options = {
      hooks: (box: HTMLDivElement) => {
        const input = document.createElement('input');
        box.append(input);
        return {
          take() {
            input.value = 'taken';
            return fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 300, ease: 'linear' }
            );
          },
        };
      },
    };
    const x = await probedExport([at(110, 'playAction')], options, 'check');
    expect((await x.seek(500)).status).toBe(200);
  });

  test('a reset() hook that toggles a class no render writes', async () => {
    const options = {
      hooks: (box: HTMLDivElement) => ({
        reset() {
          box.classList.toggle('t');
        },
      }),
    };
    const schedule = [at(110, 'playAction'), at(1010, 'stopAction')];
    const [l500, l1500] = await liveAt(
      actionsOf(schedule),
      [500, 1500],
      options
    );
    // load() calls reset() twice, right after setup() and after its
    // render, live and in export alike: the class is off at load, on after
    // the takeout's reset.
    expect(l500).not.toContain('class=t');
    expect(l1500).toContain('class=t');
    expect((await framesAt(schedule, [500], options))[0]).toContain('class=t');
    expect((await framesAt(schedule, [1500], options))[0]).not.toContain(
      'class=t'
    );
    // The seek back to 500 crosses the rest state's reset() call, a render
    // performed, so it builds again from the load, whose one reset() call
    // toggles the class on (§5.6, §7). Export draws it; live does not.
    expect((await framesAt(schedule, [1500, 500], options))[1]).toContain(
      'class=t'
    );
  });

  test("the planner's refusal out of order: a render that refuses C over B", async () => {
    const options = {
      hooks: (box: HTMLDivElement) => ({
        render(data: Data) {
          if (data.text === 'C' && label(box).textContent === 'B') {
            throw new UnsupportedError('No C over B');
          }
          label(box).textContent = data.text;
        },
      }),
    };
    const schedule = [
      at(110, 'updateAction', { data: { text: 'B' } }),
      at(210, 'updateAction', { data: { text: 'Hello' } }),
      at(310, 'updateAction', { data: { text: 'C' } }),
    ];
    const [live] = await liveAt(actionsOf(schedule), [400], options);
    expect(live).toContain('C');
    // The walk performs B, Hello and C off air at their own times, as a
    // build and live do (on-air review, round 6), so C renders over "Hello" and
    // is accepted. Until round 5 a first seek checked B and then C in one
    // #prepareFor, C over B refused, and the plan left C out ("Hello"); a
    // forward export dropped once at 220.
    expect((await framesAt(schedule, [400], options))[0]).toContain('C');
    const forward = await probedExport(schedule, options);
    let frame = '';
    for (let t = 0; t <= 400; t += 20) {
      const r = await forward.seek(t);
      expect(r.status, `${t}`).toBe(200);
      frame = r.frame;
    }
    expect(frame).toContain('C');
    expect(forward.drops).toEqual([]);
  });

  test('a render that refuses B only off air: live shows B on air, export C', async () => {
    const options = {
      hooks: (box: HTMLDivElement, g: G) => ({
        render(data: Data) {
          if (data.text === 'B' && !g.onAir)
            throw new UnsupportedError('B on air only');
          label(box).textContent = data.text;
        },
        update: () => ({}),
      }),
    };
    const schedule = [
      at(110, 'updateAction', { data: { text: 'B' } }),
      at(210, 'playAction'),
      at(410, 'updateAction', { data: { text: 'C' } }),
      at(610, 'updateAction', { data: { text: 'B' } }),
      at(810, 'stopAction'),
    ];
    const [live] = await liveAt(actionsOf(schedule), [660], options);
    expect(live).toMatch(/\}B$/);
    // The update to B off air at 110 is refused, live and in export: the
    // seeks past it answer that refusal (item 82).
    const refused = {
      at: 110,
      statusCode: 400,
      statusMessage: 'B on air only',
    };
    for (const seeks of [[660], [100, 300, 500, 660], [660, 160, 660]]) {
      expect(
        (await framesAt(schedule, seeks, options, refused)).at(-1)
      ).toMatch(/\}C$/);
    }
  });

  test('a render that refuses X only off air: planning meets the refusal off air and refuses X by its data, so export shows Hello where live shows X on air, with checkpoints on and off', async () => {
    const hooks = (box: HTMLDivElement, g: G) => ({
      render(data: Data) {
        if (data.text === 'X' && !g.onAir)
          throw new UnsupportedError('X on air only');
        label(box).textContent = data.text;
      },
      update: () => ({}),
    });
    const schedule = [
      at(110, 'playAction'),
      at(1010, 'updateAction', { data: { text: 'X' } }),
      at(2010, 'updateAction', { data: { text: 'Hello' } }),
      at(3010, 'stopAction'),
      at(4010, 'updateAction', { data: { text: 'X' } }),
    ];
    const [live] = await liveAt(actionsOf(schedule), [4500], { hooks });
    expect(live).toMatch(/\}Hello$/);
    const [live1500] = await liveAt(actionsOf(schedule), [1500], { hooks });
    expect(live1500).toMatch(/\}X$/);
    // The walk performs X off air at 4010, where it refuses: the round
    // starts again with X refused, by its data, so the update to X at 1010
    // is refused on air too (on-air review, round 6). Until round 5 the walk
    // skipped X off air (checked on air), the build met the refusal, and
    // every seek from 4000 answered 400 after a drop.
    // Refused at 1010 too, by its data, where live took it on air: a seek
    // past it answers that refusal (item 82).
    const on = await probedExport(schedule, { hooks });
    for (const t of [4500, 4100, 1500]) {
      const r = await on.seek(t);
      expect(r.status, `${t}`).toBe(400);
      expect(r.frame, `${t}`).toMatch(/\}Hello$/);
    }
    expect(on.drops).toEqual([]);
    const off = await probedExport(schedule, {
      hooks: (b: HTMLDivElement, g: G) => ({
        ...hooks(b, g),
        checkpoints: false as const,
      }),
    });
    for (const t of [4500, 1500]) {
      const r = await off.seek(t);
      expect(r.status, `${t}`).toBe(400);
      expect(r.frame, `${t}`).toMatch(/\}Hello$/);
    }
    expect(off.drops).toEqual([]);
  });

  test('a replaced schedule after a drop: the candidates are on again, and the redraw starts over from one', async () => {
    const options = {
      hooks: (box: HTMLDivElement) => {
        let seen = false;
        return {
          render(data: Data) {
            label(box).textContent = data.text;
            if (data.text === 'Hello') seen = false;
            if (data.text === 'Seed') seen = true;
          },
          take() {
            if (!seen) throw new Error('skipped Seed');
            return fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 50, ease: 'linear' }
            );
          },
        };
      },
    };
    const x = await probedExport(
      [
        at(100, 'updateAction', { data: { text: 'Seed' } }),
        at(120, 'playAction'),
        at(200, 'stopAction'),
        at(800, 'updateAction', { data: { text: 'B' } }),
        at(900, 'playAction'),
      ],
      options
    );
    // Planned to the end first (a seek that plans on would start over at
    // Seed, which sets the flag).
    await x.seek(2000);
    await x.seek(50);
    expect((await x.seek(1000)).status).toBe(200);
    expect(x.drops).toHaveLength(1);
    expect(x.earliest()).toBeLessThan(200);
    await x.nrt.graphic.setActionsSchedule({
      schedule: [
        at(100, 'updateAction', { data: { text: 'B' } }),
        at(300, 'updateAction', { data: { text: 'Seed' } }),
        at(320, 'playAction'),
      ],
    });
    expect(x.made.candidates).toBe(2);
    // The redraw at 1000 started over at Seed: nothing before its take.
    expect(x.earliest()).toBe(320);
    expect(x.drops).toHaveLength(1);
  });

  test('a take that sets data-tried and then refuses B: the test mode names the take in planning', async () => {
    const options = {
      hooks: (box: HTMLDivElement) => ({
        take(_step: number, data: Data) {
          box.dataset.tried = '1';
          if (data.text === 'B') throw new UnsupportedError('No B');
          return fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 50, ease: 'linear' }
          );
        },
      }),
    };
    const x = await probedExport(
      [at(110, 'updateAction', { data: { text: 'B' } }), at(210, 'playAction')],
      options,
      'check'
    );
    const failed = await x.seek(500);
    expect(failed.status).toBe(500);
    expect(failed.message).toContain(
      'take() of "tempo-test" changed the stage'
    );
  });

  // Round 4 drew opacity 0 in export: only a checking render rendered Seed,
  // after the walk. The walk now renders the off-air values it would skip
  // before the take (on-air review, round 5), as a build does, so the take
  // finds the flag and export draws what live draws; the graphic still breaks
  // §7.
  test('a render of "Seed" sets the flag a take needs: live opacity 1, and export too, with checkpoints on and off', async () => {
    const hooks = (box: HTMLDivElement) => {
      let seed = false;
      return {
        render(data: Data) {
          label(box).textContent = data.text;
          if (data.text === 'Hello') seed = false;
          if (data.text === 'Seed') seed = true;
        },
        take() {
          if (!seed) throw new UnsupportedError('No seed');
          return fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 50, ease: 'linear' }
          );
        },
      };
    };
    const schedule = [
      at(110, 'updateAction', { data: { text: 'Seed' } }),
      at(210, 'updateAction', { data: { text: 'B' } }),
      at(410, 'playAction'),
    ];
    const [live] = await liveAt(actionsOf(schedule), [600], { hooks });
    expect(live).toContain('opacity: 1');
    for (const options of [
      { hooks },
      {
        hooks: (b: HTMLDivElement) => ({
          ...hooks(b),
          checkpoints: false as const,
        }),
      },
    ]) {
      expect((await framesAt(schedule, [600], options))[0]).toContain(
        'opacity: 1'
      );
    }
  });

  test('a reset() hook that sets data-b when the data shown is B: export draws it at 500 in every order', async () => {
    const options = {
      hooks: (box: HTMLDivElement, g: G) => ({
        reset() {
          if (g.data.text === 'B') box.dataset.b = '1';
        },
      }),
    };
    const schedule = [
      at(110, 'playAction'),
      at(1010, 'stopAction'),
      at(2010, 'updateAction', { data: { text: 'B' } }),
      at(2110, 'playAction'),
      at(3010, 'stopAction'),
    ];
    const [l500, l2500, l3500] = await liveAt(
      actionsOf(schedule),
      [500, 2500, 3500],
      options
    );
    expect(l500).not.toContain('data-b');
    expect(l2500).not.toContain('data-b');
    expect(l3500).toContain('data-b');
    for (const seeks of [[500], [3500, 500], [1500, 500]]) {
      expect((await framesAt(schedule, seeks, options)).at(-1)).toContain(
        'data-b=1'
      );
    }
  });

  test("a prepare() that returns the label's text: live C<B, export C<Hello", async () => {
    const options = {
      hooks: (box: HTMLDivElement) => ({
        prepare: () => label(box).textContent,
        render(data: Data, prepared: unknown) {
          label(box).textContent = data.text;
          box.dataset.before = String(prepared);
        },
      }),
    };
    const schedule = [
      at(110, 'updateAction', { data: { text: 'B' } }),
      at(210, 'updateAction', { data: { text: 'C' } }),
    ];
    const [live] = await liveAt(actionsOf(schedule), [300], options);
    expect(live).toContain('data-before=B');
    expect((await framesAt(schedule, [300], options))[0]).toContain(
      'data-before=Hello'
    );
  });

  test('a render that refuses B unless it replaces "Hello", with B at 100 and C at 200: the seek to 150 builds from the load, one drop', async () => {
    const options = {
      hooks: (box: HTMLDivElement) => ({
        render(data: Data) {
          if (data.text === 'B' && label(box).textContent !== 'Hello') {
            throw new UnsupportedError('B only over Hello');
          }
          label(box).textContent = data.text;
        },
      }),
    };
    const schedule = [
      at(110, 'updateAction', { data: { text: 'B' } }),
      at(210, 'updateAction', { data: { text: 'C' } }),
    ];
    const [live] = await liveAt(actionsOf(schedule), [160], options);
    const x = await probedExport(schedule, options);
    expect((await x.seek(250)).status).toBe(200);
    const back = await x.seek(150);
    expect(back.status).toBe(200);
    expect(back.frame).toBe(live);
    expect(x.drops.map((d) => d.at)).toEqual([150]);
  });

  test('B refuses unless it replaces "Hello", C leaves "Hello" and writes C otherwise: a first seek at 250 drops once, and later seeks build from the load', async () => {
    const options = {
      hooks: (box: HTMLDivElement) => ({
        render(data: Data) {
          const shown = label(box).textContent;
          if (data.text === 'B' && shown !== 'Hello') {
            throw new UnsupportedError('B only over Hello');
          }
          if (data.text === 'C' && shown === 'Hello') return;
          label(box).textContent = data.text;
        },
      }),
    };
    const schedule = [
      at(110, 'updateAction', { data: { text: 'C' } }),
      at(210, 'updateAction', { data: { text: 'B' } }),
    ];
    const [live] = await liveAt(actionsOf(schedule), [260], options);
    const x = await probedExport(schedule, options);
    const first = await x.seek(250);
    expect(first.status).toBe(200);
    expect(first.frame).toBe(live);
    expect(x.drops.map((d) => [d.at, d.loadThrew])).toEqual([[250, false]]);
    for (const t of [300, 150, 400]) expect((await x.seek(t)).status).toBe(200);
    expect(x.drops).toHaveLength(1);
  });
});

test('tempo, non-real time: outside tests, a drop warns on the console once per plan', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const nrt = makeGraphic({
      renderType: 'non-realtime',
      characteristics: { v_tempoProbe: null },
      hooks: (box) => {
        let seen = false;
        return {
          render(data: { text: string }) {
            box.firstElementChild!.textContent = data.text;
            if (data.text === 'Hello') seen = false;
            if (data.text === 'Seed') seen = true;
          },
          take() {
            if (!seen) throw new Error('skipped Seed');
            return fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 50, ease: 'linear' }
            );
          },
        };
      },
    });
    hosts.push(nrt.host);
    await nrt.loaded;
    await nrt.graphic.setActionsSchedule({
      schedule: [
        at(100, 'updateAction', { data: { text: 'Seed' } }),
        at(120, 'playAction'),
        at(200, 'stopAction'),
        at(800, 'updateAction', { data: { text: 'B' } }),
        at(900, 'playAction'),
      ],
    });
    // Planned to the end first (a seek that plans on would start over at
    // Seed, which sets the flag).
    for (const t of [2000, 50, 1000, 150, 1000]) {
      expect(await nrt.graphic.goToTime({ timestamp: t })).toEqual({
        statusCode: 200,
      });
    }
    const drops = warn.mock.calls.filter((c) =>
      String(c[0]).includes(
        'broke the render contract after a start-over at 1000 ms'
      )
    );
    expect(drops).toHaveLength(1);
  } finally {
    warn.mockRestore();
  }
});

describe('tempo, non-real time: a drop whose build from the load throws', () => {
  type Data = { text: string };
  const label = (box: HTMLElement) => box.firstElementChild as HTMLElement;

  test('the load render refusing over "C" after C refused over "C": the first seek drops once, with loadThrew, and fails; later seeks build from the load', async () => {
    const options = {
      hooks: (box: HTMLDivElement) => {
        let armed = false;
        return {
          render(data: Data) {
            const shown = label(box).textContent;
            if (data.text === 'C' && shown === 'C') {
              armed = true;
              throw new UnsupportedError('C over C');
            }
            if (data.text === 'Hello' && shown === 'C' && armed) {
              armed = false;
              throw new UnsupportedError('Hello over C');
            }
            label(box).textContent = data.text;
          },
        };
      },
    };
    const schedule = [
      at(100, 'updateAction', { data: { text: 'B' } }),
      at(200, 'playAction'),
      at(1000, 'stopAction'),
      at(2000, 'updateAction', { data: { text: 'C' } }),
      at(2100, 'playAction'),
    ];
    const x = await probedExport(schedule, options);
    const seeks = [];
    for (const t of [2500, 2500, 500, 2500]) {
      const r = await x.seek(t);
      seeks.push([t, r.status, r.message]);
    }
    expect(seeks).toEqual([
      [2500, 400, 'Hello over C'],
      [2500, 200, undefined],
      [500, 200, undefined],
      [2500, 200, undefined],
    ]);
    expect(x.drops.map((d) => [d.at, d.loadThrew, d.error])).toEqual([
      [2500, true, expect.any(UnsupportedError)],
    ]);
    expect((x.drops[0]!.error as Error).message).toBe('C over C');
  });

  const seeded = (box: HTMLDivElement) => {
    let seen = false;
    let poisoned = false;
    return {
      render(data: Data) {
        if (data.text === 'Hello') {
          if (poisoned) throw new Error('load failed after drop');
          seen = false;
        }
        if (data.text === 'Seed') seen = true;
        label(box).textContent = data.text;
      },
      take() {
        if (!seen) {
          poisoned = true;
          throw new Error('candidate skipped Seed');
        }
        return fromTo(
          box,
          { opacity: 0 },
          { opacity: 1, duration: 50, ease: 'linear' }
        );
      },
    };
  };
  const seedSchedule = [
    at(100, 'updateAction', { data: { text: 'Seed' } }),
    at(120, 'playAction'),
    at(200, 'stopAction'),
    at(800, 'updateAction', { data: { text: 'B' } }),
    at(900, 'playAction'),
  ];

  test('the load render throwing after a take dropped: reported once, with loadThrew, and later seeks report none', async () => {
    const x = await probedExport(seedSchedule, { hooks: seeded });
    // Planned to the end first (a seek that plans on would start over at
    // Seed, which sets the flag).
    expect((await x.seek(2000)).status).toBe(200);
    expect((await x.seek(50)).status).toBe(200);
    const failed = await x.seek(1000);
    expect(failed.status).toBe(500);
    expect(failed.message).toContain('load failed after drop');
    expect(x.drops.map((d) => [d.at, d.loadThrew, String(d.error)])).toEqual([
      [1000, true, 'Error: candidate skipped Seed'],
    ]);
    for (const t of [1000, 50]) expect((await x.seek(t)).status).toBe(500);
    expect(x.drops).toHaveLength(1);
  });

  test('outside tests, the same drop warns on the console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const nrt = await scheduled(seedSchedule, {
        hooks: seeded,
        characteristics: { v_tempoProbe: null },
      });
      expect(await nrt.graphic.goToTime({ timestamp: 2000 })).toEqual({
        statusCode: 200,
      });
      expect(await nrt.graphic.goToTime({ timestamp: 50 })).toEqual({
        statusCode: 200,
      });
      expect((await nrt.graphic.goToTime({ timestamp: 1000 })).statusCode).toBe(
        500
      );
      const drops = warn.mock.calls.filter((c) =>
        String(c[0]).includes(
          'broke the render contract after a start-over at 1000 ms'
        )
      );
      expect(drops).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('tempo, non-real time: the stage watch keeps hooks as setup() returned them', () => {
  type Data = { text: string; mode: string; hold: number };
  /** In-place halves as a class instance: methods on the prototype. */
  class Halves {
    #label: HTMLElement;
    constructor(label: HTMLElement) {
      this.#label = label;
    }
    out() {
      return fromTo(
        this.#label,
        { opacity: 1 },
        { opacity: 0, duration: 200, ease: 'linear' }
      );
    }
    in() {
      return fromTo(
        this.#label,
        { opacity: 0 },
        { opacity: 1, duration: 300, ease: 'linear' }
      );
    }
  }
  /** Hooks as a class instance: inherited methods that read private fields. */
  class Hooks {
    #box: HTMLElement;
    #label: HTMLElement;
    actions = { flash: () => undefined, nothing: () => undefined };
    constructor(box: HTMLElement, label: HTMLElement) {
      this.#box = box;
      this.#label = label;
    }
    render(data: Data) {
      this.#label.textContent = data.text;
    }
    take() {
      return fromTo(
        this.#box,
        { opacity: 0 },
        { opacity: 1, duration: 100, ease: 'linear' }
      );
    }
    takeout() {
      return to(this.#box, { opacity: 0, duration: 100, ease: 'linear' });
    }
    hold(data: Data) {
      return this.#label.isConnected ? data.hold : 0;
    }
    update(prev: Data, next: Data) {
      return prev.mode === next.mode ? new Halves(this.#label) : undefined;
    }
  }
  class WithReset extends Hooks {
    reset() {
      // Reads the page through `this`, writes nothing new.
      this.render({ text: 'Hello', mode: 'a', hold: 1000 });
    }
  }
  /** Frozen hooks, frozen halves and frozen actions (round 2). */
  class Frozen extends Hooks {
    constructor(box: HTMLElement, label: HTMLElement) {
      super(box, label);
      return Object.freeze({
        render: (data: Data) => {
          label.textContent = data.text;
        },
        take: () =>
          fromTo(
            box,
            { opacity: 0 },
            { opacity: 1, duration: 100, ease: 'linear' }
          ),
        takeout: () => to(box, { opacity: 0, duration: 100, ease: 'linear' }),
        hold: (data: Data) => (label.isConnected ? data.hold : 0),
        update: (prev: Data, next: Data) =>
          prev.mode === next.mode
            ? Object.freeze({
                out: () =>
                  fromTo(
                    label,
                    { opacity: 1 },
                    { opacity: 0, duration: 200, ease: 'linear' }
                  ),
                in: () =>
                  fromTo(
                    label,
                    { opacity: 0 },
                    { opacity: 1, duration: 300, ease: 'linear' }
                  ),
              })
            : undefined,
        actions: Object.freeze({
          flash: () => undefined,
          nothing: () => undefined,
        }),
      }) as never;
    }
  }
  /**
   * A render that builds the take again from its data, on the hooks object
   * (round 2): the watch must call the take the hooks hold now.
   */
  class Rebuilt extends Hooks {
    constructor(box: HTMLElement, label: HTMLElement) {
      super(box, label);
      const self = this as unknown as Record<string, unknown>;
      self.render = (data: Data) => {
        label.textContent = data.text;
        self.take = () =>
          fromTo(
            box,
            { opacity: 0 },
            {
              opacity: data.text === 'B' ? 0.5 : 1,
              duration: 100,
              ease: 'linear',
            }
          );
      };
    }
  }
  const classGraphic = (
    Kind: typeof Hooks,
    renderType: 'realtime' | 'non-realtime',
    mode?: 'watch' | 'check'
  ) => {
    const host = document.createElement('div');
    document.body.append(host);
    hosts.push(host);
    const clock = manualClock();
    let candidates: number | undefined;
    const graphic = createTempoGraphic(host, descriptorOf(1), {
      url: 'https://renderer.example/class-hooks.mjs',
      setup(g) {
        const box = document.createElement('div');
        const label = document.createElement('span');
        box.append(label);
        g.stage.append(box);
        return new Kind(box, label) as never;
      },
    });
    const loaded = graphic.load({
      renderType,
      renderCharacteristics: {
        v_clock: clock.clock,
        ...(mode && { v_tempoCheckpoints: mode }),
        v_tempoProbe: (m: TempoProbe) => {
          if (m.candidates !== undefined) candidates = m.candidates;
        },
      },
    } as never);
    const frame = () =>
      [...graphic.stage.querySelectorAll('*')]
        .map(
          (el) =>
            `${el.tagName}{${(el.getAttribute('style') ?? '')
              .split(';')
              .map((d) => d.trim())
              .filter(Boolean)
              .sort()
              .join('; ')}}${el.children.length ? '' : el.textContent}`
        )
        .join('|');
    return { graphic, clock, loaded, frame, candidates: () => candidates };
  };
  const schedule = [
    at(100, 'updateAction', { data: { text: 'B' } }),
    at(200, 'playAction'),
    at(800, 'updateAction', { data: { text: 'C' } }),
    at(1500, 'stopAction'),
    at(2000, 'updateAction', { data: { text: 'D' } }),
  ];
  const times = [160, 260, 400, 900, 1100, 1300, 1560, 1700, 2100];
  const liveFrames = async (Kind: typeof Hooks) => {
    const live = classGraphic(Kind, 'realtime');
    expect((await live.loaded).statusCode).toBe(200);
    const frames = new Map<number, string>();
    const calls: Promise<{ statusCode: number }>[] = [];
    for (const e of schedule) {
      await live.clock.advance(e.timestamp, (t) => frames.set(t, live.frame()));
      calls.push(
        (
          live.graphic as never as Record<
            string,
            (p: object) => Promise<{ statusCode: number }>
          >
        )[e.action.type]!(e.action.params ?? {})
      );
      await flush();
    }
    await live.clock.advance(Math.max(...times), (t) =>
      frames.set(t, live.frame())
    );
    const statuses = (await Promise.all(calls)).map((r) => r.statusCode);
    return { statuses, frames: times.map((t) => frames.get(t)) };
  };
  const exportFrames = async (Kind: typeof Hooks, mode?: 'watch' | 'check') => {
    const nrt = classGraphic(Kind, 'non-realtime', mode);
    expect((await nrt.loaded).statusCode).toBe(200);
    await nrt.graphic.setActionsSchedule({ schedule });
    const out: [number, string][] = [];
    for (const t of [...times, ...[...times].reverse()]) {
      const r = await nrt.graphic.goToTime({ timestamp: t });
      out.push([r.statusCode, nrt.frame()]);
    }
    return { frames: out, candidates: nrt.candidates() };
  };

  for (const Kind of [Hooks, WithReset, Frozen, Rebuilt]) {
    test(`${Kind.name}: the same statuses and frames live and in export, with and without the watch`, async () => {
      const live = await liveFrames(Kind);
      expect(live.statuses).toEqual(schedule.map(() => 200));
      const expected = [...live.frames, ...[...live.frames].reverse()].map(
        (f) => [200, f]
      );
      const plain = await exportFrames(Kind);
      expect(plain.frames).toEqual(expected);
      for (const mode of ['watch', 'check'] as const) {
        const watched = await exportFrames(Kind, mode);
        expect(watched.frames, mode).toEqual(expected);
        if (mode === 'watch') {
          expect(watched.candidates, mode).toBe(plain.candidates);
        }
      }
      expect(plain.candidates).toBe(Kind === WithReset ? 0 : 3);
    });
  }
});

describe('tempo, non-real time: the stage watch and a hook a render adds', () => {
  for (const mode of ['watch', 'check'] as const) {
    test(`${mode}: a take that is not there at load and writes the stage fails, naming the take`, async () => {
      const x = await probedExport(
        [
          at(100, 'updateAction', { data: { text: 'B' } }),
          at(200, 'playAction'),
        ],
        {
          hooks: (box) =>
            ({
              // Sets the take on the hooks object the graphic uses (this).
              render(this: Record<string, unknown>, data: { text: string }) {
                box.textContent = data.text;
                // Not at load: only a later render adds the take.
                if (data.text !== 'B') return;
                this.take = () => {
                  box.dataset.bad = 'written in take';
                  return fromTo(
                    box,
                    { opacity: 0 },
                    { opacity: 1, duration: 50, ease: 'linear' }
                  );
                };
              },
            }) as never,
        },
        mode
      );
      const r = await x.seek(500);
      expect(r.status).toBe(500);
      expect(r.message).toContain('take() of "tempo-test" changed the stage');
    });
  }
});

describe('tempo, non-real time: the stage watch and calls nested in a hook', () => {
  for (const mode of ['watch', 'check'] as const) {
    test(`${mode}: a take that writes the stage and then asks planned() fails, naming the take`, async () => {
      const x = await probedExport(
        [at(100, 'playAction')],
        {
          stepCount: 0,
          hooks: (box, g) => ({
            hold: () => 1000,
            take() {
              box.dataset.bad = 'written in take';
              g.planned({ take: () => 50, takeout: 400 });
              return fromTo(
                box,
                { opacity: 0 },
                { opacity: 1, duration: 50, ease: 'linear' }
              );
            },
          }),
        },
        mode
      );
      const r = await x.seek(500);
      expect(r.status).toBe(500);
      expect(r.message).toContain('take() of "tempo-test" changed the stage');
      expect(r.message).toContain('data-bad');
    });
  }

  test('a hold() that writes, asked by planned() inside a take that does not: the error names hold()', async () => {
    const x = await probedExport(
      [at(100, 'playAction')],
      {
        stepCount: 0,
        hooks: (box, g) => ({
          hold() {
            box.dataset.held = 'yes';
            return 1000;
          },
          take() {
            g.planned({ take: () => 50, takeout: 400 });
            return fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 50, ease: 'linear' }
            );
          },
        }),
      },
      'watch'
    );
    const r = await x.seek(500);
    expect(r.status).toBe(500);
    expect(r.message).toContain('hold() of "tempo-test" changed the stage');
  });
});

describe('tempo, non-real time: an async update() fails as without the watch', () => {
  for (const mode of [undefined, 'watch', 'check'] as const) {
    test(`${mode ?? 'no test mode'}: "returned a Promise"`, async () => {
      const x = await probedExport(
        [
          at(100, 'playAction'),
          at(800, 'updateAction', { data: { text: 'B' } }),
        ],
        { hooks: () => ({ update: (async () => undefined) as never }) },
        mode
      );
      const r = await x.seek(1000);
      expect(r.status).toBe(500);
      expect(r.message).toContain('returned a Promise');
    });
  }
});

test('tempo, non-real time: a render counts as performed once it starts, so a seek back before a render that threw starts over', async () => {
  let armed = false;
  const options = {
    hooks: (box: HTMLDivElement) => ({
      checkpoints: false as const,
      render(data: { text: string }) {
        box.firstElementChild!.textContent = data.text;
        if (armed && data.text === 'C') {
          box.firstElementChild!.textContent = 'half';
          throw new UnsupportedError('C refused after writing half of it');
        }
      },
    }),
  };
  const schedule = [
    at(200, 'playAction'),
    at(1000, 'updateAction', { data: { text: 'C' } }),
  ];
  const [expected] = await framesAt(schedule, [1100], options);
  const x = await probedExport(schedule, options);
  expect((await x.seek(100)).status).toBe(200);
  armed = true;
  // The update's second half, at 1200, renders C, which refuses after
  // writing "half": left out in this build from the load.
  const past = await x.seek(1500);
  expect(past.status).toBe(200);
  expect(past.frame).toContain('half');
  const back = await x.seek(1100);
  expect(back.status).toBe(200);
  expect(back.frame).toBe(expected);
});

describe('tempo, non-real time: the stage watch calls the hook the hooks hold now, on what holds it', () => {
  for (const mode of ['live', undefined, 'watch', 'check'] as const) {
    test(`replaced actions preserve their current receiver: ${mode}`, async () => {
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const clock = manualClock();
      let box!: HTMLElement;
      const drops: unknown[] = [];
      const g = createTempoGraphic(host, descriptorOf(1), {
        url: 'https://renderer.example/receiver.mjs',
        setup(graphic) {
          box = document.createElement('div');
          graphic.stage.append(box);
          function flash(this: { distance: number }) {
            return fromTo(
              box,
              { x: 0 },
              { x: this.distance, duration: 50, ease: 'linear' }
            );
          }
          const h = {
            actions: { distance: 100, flash, nothing: () => undefined },
            render(data: { text: string }) {
              box.textContent = data.text;
              h.actions = {
                distance: data.text === 'B' ? 200 : 100,
                flash,
                nothing: () => undefined,
              };
            },
          };
          return h;
        },
      });
      expect(
        (
          await g.load({
            renderType: mode === 'live' ? 'realtime' : 'non-realtime',
            renderCharacteristics: {
              v_clock: clock.clock,
              v_tempoCheckpoints: mode,
              v_tempoProbe: (m: TempoProbe) => {
                if (m.dropped) drops.push(m.dropped);
              },
            } as never,
          })
        ).statusCode
      ).toBe(200);
      const schedule = [
        at(100, 'customAction', { id: 'flash', payload: null }),
        at(200, 'updateAction', { data: { text: 'B' } }),
        at(300, 'customAction', { id: 'flash', payload: null }),
      ];
      if (mode === 'live') {
        await clock.advance(100);
        const first = g.customAction({ id: 'flash', payload: null });
        await clock.advance(200);
        expect((await first).statusCode).toBe(200);
        expect((await g.updateAction({ data: { text: 'B' } })).statusCode).toBe(
          200
        );
        await clock.advance(300);
        const second = g.customAction({ id: 'flash', payload: null });
        await clock.advance(400);
        expect((await second).statusCode).toBe(200);
      } else {
        await g.setActionsSchedule({ schedule });
        expect(await g.goToTime({ timestamp: 400 })).toEqual({
          statusCode: 200,
        });
      }
      expect(drops).toEqual([]);
      expect(box.style.translate).toBe('200px 0px');
    });
  }

  for (const mode of ['watch', 'check'] as const) {
    test(`aliased actions report the current name: ${mode}`, async () => {
      const x = await probedExport(
        [
          at(100, 'customAction', { id: 'flash', payload: false }),
          at(200, 'customAction', { id: 'nothing', payload: true }),
        ],
        {
          hooks: (box) => {
            const common = (write: boolean) => {
              if (write) box.dataset.bad = 'changed';
              return undefined;
            };
            return { actions: { flash: common, nothing: common } } as never;
          },
        },
        mode
      );
      const r = await x.seek(400);
      expect(r.status).toBe(500);
      expect(r.message).toContain('the "nothing" action');
    });
  }

  for (const mode of [undefined, 'watch', 'check'] as const) {
    test(`callable action record: ${mode}`, async () => {
      const x = await probedExport(
        [at(100, 'customAction', { id: 'flash', payload: null })],
        {
          hooks: (box) => ({
            actions: Object.assign(function actions() {}, {
              flash: () =>
                fromTo(box, { x: 0 }, { x: 100, duration: 50, ease: 'linear' }),
              nothing: () => undefined,
            }),
          }),
        },
        mode
      );
      expect((await x.nrt.loaded).statusCode).toBe(200);
      expect(x.set).toBeUndefined();
      expect((await x.seek(300)).status).toBe(200);
      expect(x.drops).toEqual([]);
      expect(x.nrt.box.style.translate).toBe('100px 0px');
    });
  }

  for (const mode of ['watch', 'check'] as const) {
    test(`callable update halves are watched: ${mode}`, async () => {
      const x = await probedExport(
        [
          at(100, 'playAction'),
          at(800, 'updateAction', { data: { text: 'B' } }),
        ],
        {
          hooks: (box) => ({
            update: () =>
              Object.assign(function halves() {}, {
                out: () => {
                  box.dataset.bad = 'written in out';
                  return undefined;
                },
                in: () => undefined,
              }),
          }),
        },
        mode
      );
      const r = await x.seek(1100);
      expect(r.status).toBe(500);
      expect(r.message).toContain('update().out()');
    });
  }
});

describe('tempo, non-real time: a rest() hook a render takes away', () => {
  // The render sets rest() for "Hello" and takes it away for "B": the
  // graphic had a rest() hook, so its plan has no candidate after the load
  // (§7), whatever the hooks hold when the plan is made.
  for (const mode of [
    'live',
    undefined,
    'watch',
    'check',
    'off',
    'off-watch',
    'off-check',
  ] as const) {
    test(`${mode ?? 'normal'}: the rest animation shows after the takeout, and no candidate`, async () => {
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const clock = manualClock();
      const drops: unknown[] = [];
      let candidates: number | undefined;
      const graphic = createTempoGraphic(host, descriptorOf(1), {
        url: 'https://renderer.example/rest-taken-away.mjs',
        setup(g) {
          const label = document.createElement('span');
          g.stage.append(label);
          const hooks = {
            ...(mode?.startsWith('off') ? { checkpoints: false as const } : {}),
            actions: { flash: () => undefined, nothing: () => undefined },
            render(data: { text: string }) {
              label.textContent = data.text;
              hooks.rest =
                data.text === 'Hello'
                  ? () => set(label, { opacity: 0.25 })
                  : undefined;
            },
            rest: undefined as (() => ReturnType<typeof set>) | undefined,
            take: () =>
              fromTo(
                label,
                { opacity: 0 },
                { opacity: 1, duration: 100, ease: 'linear' }
              ),
            takeout: () =>
              fromTo(
                label,
                { opacity: 1 },
                { opacity: 0, duration: 100, ease: 'linear' }
              ),
          };
          return hooks as never;
        },
      });
      expect(
        await graphic.load({
          renderType: mode === 'live' ? 'realtime' : 'non-realtime',
          renderCharacteristics: {
            v_clock: clock.clock,
            v_tempoCheckpoints:
              mode === 'off-watch'
                ? 'watch'
                : mode === 'off-check'
                  ? 'check'
                  : mode === 'off'
                    ? undefined
                    : mode === 'live'
                      ? undefined
                      : mode,
            v_tempoProbe: (p: TempoProbe) => {
              if (p.dropped) drops.push(p.dropped);
              if (p.candidates !== undefined) candidates = p.candidates;
            },
          },
        } as never)
      ).toEqual({ statusCode: 200 });
      if (mode === 'live') {
        await clock.advance(100);
        const play = graphic.playAction({});
        await clock.advance(1000);
        expect((await play).statusCode).toBe(200);
        const stop = graphic.stopAction({});
        await clock.advance(1500);
        expect((await stop).statusCode).toBe(200);
        expect(
          (await graphic.updateAction({ data: { text: 'B' } } as never))
            .statusCode
        ).toBe(200);
        await clock.advance(1600);
      } else {
        await graphic.setActionsSchedule({
          schedule: [
            at(100, 'playAction'),
            at(1000, 'stopAction'),
            at(1500, 'updateAction', { data: { text: 'B' } }),
          ],
        });
        expect(await graphic.goToTime({ timestamp: 1600 })).toEqual({
          statusCode: 200,
        });
        expect(candidates).toBe(0);
      }
      expect(drops).toEqual([]);
      expect(graphic.stage.querySelector('span')!.style.opacity).toBe('0.25');
    });
  }
});

describe('tempo, non-real time: the stage watch keeps the receiver a hook is called with', () => {
  // The controller calls prepare() with no receiver; under the watch it
  // must still get none, while a method called on the hooks gets them.
  for (const mode of ['live', undefined, 'watch', 'check'] as const) {
    test(`prepare() is called with no receiver: ${mode ?? 'normal'}`, async () => {
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const graphic = createTempoGraphic(host, descriptorOf(1), {
        url: 'https://renderer.example/prepare-receiver.mjs',
        setup(g) {
          const box = document.createElement('div');
          g.stage.append(box);
          return {
            actions: { flash: () => undefined, nothing: () => undefined },
            prepare(this: void, data: { text: string }) {
              if (this !== undefined) {
                throw new Error('prepare() must be called with no receiver');
              }
              return data.text.toLowerCase();
            },
            render(_data: unknown, prepared: unknown) {
              box.textContent = String(prepared);
            },
          } as never;
        },
      });
      expect(
        await graphic.load({
          renderType: mode === 'live' ? 'realtime' : 'non-realtime',
          renderCharacteristics: {
            v_clock: manualClock().clock,
            v_tempoCheckpoints: mode === 'live' ? undefined : mode,
          },
        } as never)
      ).toEqual({ statusCode: 200 });
      if (mode === 'live') {
        expect(
          (await graphic.updateAction({ data: { text: 'B' } } as never))
            .statusCode
        ).toBe(200);
      } else {
        await graphic.setActionsSchedule({
          schedule: [at(100, 'updateAction', { data: { text: 'B' } })],
        });
        expect(await graphic.goToTime({ timestamp: 200 })).toEqual({
          statusCode: 200,
        });
      }
      expect(graphic.stage.textContent).toBe('b');
    });
  }
});

describe('tempo, non-real time: a rest() hook that is there only at times', () => {
  // A getter that gives rest() only on air, and a render that sets it only
  // off air: the graphic has a rest() hook (§7), so its plan has no
  // candidate after the load, though no render or plan sees it set.
  for (const mode of [
    'live',
    undefined,
    'watch',
    'check',
    'off',
    'off-watch',
    'off-check',
  ] as const) {
    test(`a rest getter that depends on the on-air state: ${mode ?? 'normal'}`, async () => {
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const clock = manualClock();
      const drops: unknown[] = [];
      let candidates: number | undefined;
      const graphic = createTempoGraphic(host, descriptorOf(1), {
        url: 'https://renderer.example/rest-getter.mjs',
        setup(g) {
          const label = document.createElement('span');
          g.stage.append(label);
          return {
            ...(mode?.startsWith('off') ? { checkpoints: false as const } : {}),
            actions: { flash: () => undefined, nothing: () => undefined },
            render(data: { text: string }) {
              label.textContent = data.text;
            },
            get rest() {
              return g.onAir ? () => set(label, { opacity: 0.25 }) : undefined;
            },
            take: () =>
              fromTo(
                label,
                { opacity: 0 },
                { opacity: 1, duration: 100, ease: 'linear' }
              ),
            takeout: () =>
              fromTo(
                label,
                { opacity: 1 },
                { opacity: 0, duration: 100, ease: 'linear' }
              ),
          } as never;
        },
      });
      expect(
        await graphic.load({
          renderType: mode === 'live' ? 'realtime' : 'non-realtime',
          renderCharacteristics: {
            v_clock: clock.clock,
            v_tempoCheckpoints:
              mode === 'off-watch'
                ? 'watch'
                : mode === 'off-check'
                  ? 'check'
                  : mode === 'off' || mode === 'live'
                    ? undefined
                    : mode,
            v_tempoProbe: (p: TempoProbe) => {
              if (p.dropped) drops.push(p.dropped);
              if (p.candidates !== undefined) candidates = p.candidates;
            },
          },
        } as never)
      ).toEqual({ statusCode: 200 });
      if (mode === 'live') {
        await clock.advance(100);
        const play = graphic.playAction({});
        await clock.advance(1000);
        expect((await play).statusCode).toBe(200);
        const stop = graphic.stopAction({});
        await clock.advance(1500);
        expect((await stop).statusCode).toBe(200);
        expect(
          (await graphic.updateAction({ data: { text: 'B' } } as never))
            .statusCode
        ).toBe(200);
        await clock.advance(1600);
      } else {
        await graphic.setActionsSchedule({
          schedule: [
            at(100, 'playAction'),
            at(1000, 'stopAction'),
            at(1500, 'updateAction', { data: { text: 'B' } }),
            at(2000, 'playAction'),
          ],
        });
        expect(await graphic.goToTime({ timestamp: 1600 })).toEqual({
          statusCode: 200,
        });
        expect(candidates).toBe(0);
      }
      expect(drops).toEqual([]);
      expect(graphic.stage.querySelector('span')!.style.opacity).toBe('0.25');
    });
  }

  for (const mode of [undefined, 'watch', 'check'] as const) {
    test(`a render that sets rest() only off air, seen first on air: ${mode ?? 'normal'}`, async () => {
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const renders: string[] = [];
      let candidates: number | undefined;
      const graphic = createTempoGraphic(host, descriptorOf(1), {
        url: 'https://renderer.example/rest-off-air.mjs',
        setup(g) {
          const box = document.createElement('div');
          g.stage.append(box);
          const h: Record<string, unknown> = {
            actions: { flash: () => undefined, nothing: () => undefined },
            render(data: { text: string }) {
              box.textContent = data.text;
              h.rest =
                data.text === 'B' && !g.onAir
                  ? () => set(box, { opacity: 0.25 })
                  : undefined;
              renders.push(data.text);
            },
            take: () =>
              fromTo(box, { opacity: 0 }, { opacity: 1, duration: 100 }),
            takeout: () =>
              fromTo(box, { opacity: 1 }, { opacity: 0, duration: 100 }),
          };
          return h as never;
        },
      });
      expect(
        await graphic.load({
          renderType: 'non-realtime',
          renderCharacteristics: {
            v_clock: manualClock().clock,
            v_tempoCheckpoints: mode,
            v_tempoProbe: (p: TempoProbe) => {
              if (p.candidates !== undefined) candidates = p.candidates;
            },
          },
        } as never)
      ).toEqual({ statusCode: 200 });
      await graphic.setActionsSchedule({
        schedule: [
          at(100, 'playAction'),
          at(400, 'updateAction', { data: { text: 'B' } }),
          at(800, 'stopAction'),
          at(1000, 'updateAction', { data: { text: 'C' } }),
          at(1200, 'updateAction', { data: { text: 'B' } }),
          at(1400, 'updateAction', { data: { text: 'D' } }),
          at(1600, 'playAction'),
        ],
      });
      for (const t of [1100, 1250, 1800]) {
        expect(await graphic.goToTime({ timestamp: t })).toEqual({
          statusCode: 200,
        });
      }
      // Planned at the first seek: no candidate after the load.
      expect(candidates).toBe(0);
      renders.length = 0;
      expect(await graphic.goToTime({ timestamp: 600 })).toEqual({
        statusCode: 200,
      });
      expect(renders[0]).toBe('Hello');
    });
  }
});

describe('tempo, non-real time: hooks a render sets that turn candidates off', () => {
  const exportOf = async (
    setup: (g: never, label: HTMLElement) => Record<string, unknown>,
    schedule: ScheduledAction[],
    seeks: number[]
  ) => {
    const host = document.createElement('div');
    document.body.append(host);
    hosts.push(host);
    const drops: unknown[] = [];
    let candidates: number | undefined;
    const graphic = createTempoGraphic(host, descriptorOf(1), {
      url: 'https://renderer.example/hooks-a-render-sets.mjs',
      setup(g) {
        const label = document.createElement('span');
        g.stage.append(label);
        // The object setup() returns is the one a render assigns to.
        const hooks = setup(g as never, label);
        hooks.actions = { flash: () => undefined, nothing: () => undefined };
        return hooks as never;
      },
    });
    expect(
      await graphic.load({
        renderType: 'non-realtime',
        renderCharacteristics: {
          v_clock: manualClock().clock,
          v_tempoProbe: (p: TempoProbe) => {
            if (p.dropped) drops.push(p.dropped);
            if (p.candidates !== undefined) candidates = p.candidates;
          },
        },
      } as never)
    ).toEqual({ statusCode: 200 });
    await graphic.setActionsSchedule({ schedule });
    const frames: string[] = [];
    for (const t of seeks) {
      expect(await graphic.goToTime({ timestamp: t })).toEqual({
        statusCode: 200,
      });
      frames.push(graphic.stage.innerHTML);
    }
    return { frames, drops, candidates };
  };
  const upd = (t: number, text: string) =>
    at(t, 'updateAction', { data: { text } });

  test('a rest() an off-air render sets, which planning never renders off air', async () => {
    // The render keeps the key (undefined at other times), so the graphic
    // has a rest() hook from the load.
    const setup =
      (off: boolean) => (g: { onAir: boolean }, label: HTMLElement) => {
        const hooks: Record<string, unknown> = {
          ...(off ? { checkpoints: false } : {}),
          render(data: { text: string }) {
            label.textContent = data.text;
            hooks.rest =
              !g.onAir && data.text === 'X'
                ? () => set(label, { opacity: 0.25 })
                : undefined;
          },
          rest: undefined,
          update: () => ({}),
          take: () =>
            fromTo(
              label,
              { opacity: 0 },
              { opacity: 1, duration: 100, ease: 'linear' }
            ),
          takeout: () =>
            fromTo(
              label,
              { opacity: 1 },
              { opacity: 0.5, duration: 100, ease: 'linear' }
            ),
        };
        return hooks;
      };
    const schedule = [
      at(100, 'playAction'),
      upd(500, 'X'),
      at(1000, 'stopAction'),
      upd(1500, 'Y'),
      upd(1600, 'X'),
      at(2000, 'playAction'),
      at(2500, 'stopAction'),
      upd(3000, 'Z'),
    ];
    const fromLoad = await exportOf(setup(true), schedule, [3050]);
    expect(fromLoad.frames[0]).toBe('<span style="opacity: 0.25;">Z</span>');
    for (const seeks of [[3050], [1700, 3050]]) {
      const x = await exportOf(setup(false), schedule, seeks);
      expect(x.candidates).toBe(0);
      expect(x.drops).toEqual([]);
      expect(x.frames.at(-1)).toBe(fromLoad.frames[0]);
    }
  });

  test('a reset() hook a render sets for some data', async () => {
    const x = await exportOf(
      (_g, label) => {
        const hooks: Record<string, unknown> = {
          render(data: { text: string }) {
            label.textContent = data.text;
            hooks.reset = data.text === 'B' ? () => undefined : undefined;
          },
          take: () =>
            fromTo(label, { opacity: 0 }, { opacity: 1, duration: 100 }),
          takeout: () =>
            fromTo(label, { opacity: 1 }, { opacity: 0, duration: 100 }),
        };
        return hooks;
      },
      [
        at(100, 'playAction'),
        at(500, 'stopAction'),
        upd(1000, 'B'),
        at(1100, 'playAction'),
      ],
      [1200]
    );
    expect(x.candidates).toBe(0);
    expect(x.drops).toEqual([]);
  });

  test('checkpoints: false a render sets for some data', async () => {
    const x = await exportOf(
      (_g, label) => {
        const hooks: Record<string, unknown> = {
          render(data: { text: string }) {
            label.textContent = data.text;
            // Deleted for other data, so the key depends on the data alone
            // (§7). Round 4's version never deleted it, a break the order
            // of its checking renders hid (on-air review, round 5).
            if (data.text === 'B') hooks.checkpoints = false;
            else delete hooks.checkpoints;
          },
          take: () =>
            fromTo(label, { opacity: 0 }, { opacity: 1, duration: 100 }),
          takeout: () =>
            fromTo(label, { opacity: 1 }, { opacity: 0, duration: 100 }),
        };
        return hooks;
      },
      [
        at(100, 'playAction'),
        at(500, 'stopAction'),
        upd(1000, 'C'),
        upd(1500, 'B'),
        at(1600, 'playAction'),
      ],
      [1700]
    );
    // The key counts from B's first step (§7): C off air at 1000 is a
    // candidate before it. Round 4 counted none: the checking render of C
    // ran after the walk's render of B had set the key, so the key was
    // charged to C; the walk now renders C itself, before B (on-air review,
    // round 5).
    expect(x.candidates).toBe(1);
    expect(x.drops).toEqual([]);
  });
});

describe('tempo, non-real time: a rest() hook a take sets (documents §7)', () => {
  // Every render takes rest() away and the take sets it, so no render sees
  // it; the rest state uses it. Noted when the reset comes (clear()), where
  // it turns candidates off from the stretch's first step. Only setup() and
  // renders set such a key (§7): the test mode names the take.
  for (const mode of [undefined, 'watch', 'check'] as const) {
    test(`the rest animation shows after the takeout, and no candidate; the test mode names the take: ${mode ?? 'normal'}`, async () => {
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const drops: unknown[] = [];
      let candidates: number | undefined;
      const graphic = createTempoGraphic(host, descriptorOf(1), {
        url: 'https://renderer.example/rest-from-take.mjs',
        setup(g) {
          const label = document.createElement('span');
          g.stage.append(label);
          const hooks: Record<string, unknown> = {
            actions: { flash: () => undefined, nothing: () => undefined },
            render(data: { text: string }) {
              label.textContent = data.text;
              delete hooks.rest;
            },
            take() {
              hooks.rest = () => set(label, { opacity: 0.25 });
              return fromTo(
                label,
                { opacity: 0 },
                { opacity: 1, duration: 100, ease: 'linear' }
              );
            },
            takeout: () =>
              fromTo(
                label,
                { opacity: 1 },
                { opacity: 0, duration: 100, ease: 'linear' }
              ),
          };
          return hooks as never;
        },
      });
      expect(
        await graphic.load({
          renderType: 'non-realtime',
          renderCharacteristics: {
            v_clock: manualClock().clock,
            v_tempoCheckpoints: mode,
            v_tempoProbe: (p: TempoProbe) => {
              if (p.dropped) drops.push(p.dropped);
              if (p.candidates !== undefined) candidates = p.candidates;
            },
          },
        } as never)
      ).toEqual({ statusCode: 200 });
      await graphic.setActionsSchedule({
        schedule: [
          at(100, 'playAction'),
          at(1000, 'stopAction'),
          at(1500, 'updateAction', { data: { text: 'B' } }),
        ],
      });
      const result = await graphic.goToTime({ timestamp: 1600 });
      expect(drops).toEqual([]);
      if (mode === 'check') {
        expect(result).toMatchObject({ statusCode: 500 });
        expect((result as { statusMessage: string }).statusMessage).toContain(
          'take() of "tempo-test" added a rest() or reset() hook'
        );
        return;
      }
      expect(result).toEqual({ statusCode: 200 });
      expect(candidates).toBe(0);
      expect(graphic.stage.querySelector('span')!.style.opacity).toBe('0.25');
    });
  }
});

describe('tempo, non-real time: a rest() key that depends on more than the data (documents §7)', () => {
  // §7: whether the hooks have a rest() key depends only on the data. The
  // render below sets rest() for X only off air and deletes it otherwise;
  // the plan shows X on air first, so no render planning performs sets it.
  const graphicOf = (
    key: 'state' | 'data',
    mode?: 'watch' | 'check',
    off = false
  ) => {
    const host = document.createElement('div');
    document.body.append(host);
    hosts.push(host);
    const graphic = createTempoGraphic(host, descriptorOf(1), {
      url: 'https://renderer.example/rest-by-state.mjs',
      setup(g) {
        const label = document.createElement('span');
        g.stage.append(label);
        const h: Record<string, unknown> = {
          ...(off ? { checkpoints: false } : {}),
          actions: { flash: () => undefined, nothing: () => undefined },
          render(data: { text: string }) {
            label.textContent = data.text;
            const wants =
              key === 'state'
                ? !g.onAir && data.text === 'X'
                : data.text === 'Y';
            if (wants) h.rest = () => set(label, { opacity: 0.25 });
            else delete h.rest;
          },
          update: () => ({}),
          take: () =>
            fromTo(
              label,
              { opacity: 0 },
              { opacity: 1, duration: 100, ease: 'linear' }
            ),
          takeout: () =>
            fromTo(
              label,
              { opacity: 1 },
              { opacity: 0.5, duration: 100, ease: 'linear' }
            ),
        };
        return h as never;
      },
    });
    const loaded = graphic.load({
      renderType: 'non-realtime',
      renderCharacteristics: {
        v_clock: manualClock().clock,
        v_tempoCheckpoints: mode,
      },
    } as never);
    return { graphic, loaded };
  };
  const upd = (t: number, text: string) =>
    at(t, 'updateAction', { data: { text } });
  const schedule = [
    at(100, 'playAction'),
    upd(500, 'X'),
    at(1000, 'stopAction'),
    upd(1500, 'Y'),
    upd(1600, 'X'),
    at(2000, 'playAction'),
    at(2500, 'stopAction'),
    upd(3000, 'Z'),
  ];
  // Y shown on air first, so it is checked there. Until round 5 the walk
  // rendered only the off-air values not yet checked, so only a build
  // rendered Y and then X off air and set the key; the walk now performs
  // both at their own times (on-air review, round 6).
  const seen = [at(100, 'playAction'), upd(300, 'Y'), ...schedule.slice(1)];
  const seek = async (
    key: 'state' | 'data',
    mode?: 'watch' | 'check',
    off = false,
    which: ScheduledAction[] = seen
  ) => {
    const { graphic, loaded } = graphicOf(key, mode, off);
    expect((await loaded).statusCode).toBe(200);
    await graphic.setActionsSchedule({ schedule: which });
    const r = (await graphic.goToTime({ timestamp: 3050 })) as {
      statusCode: number;
      statusMessage?: string;
    };
    return {
      status: r.statusCode,
      message: r.statusMessage,
      frame: graphic.stage.innerHTML,
    };
  };

  test('by state, Y first shown on air: the walk renders Y and X off air at their own times, so planning sees the key and export draws what the load draws (round 5: without the rest animation, which the test mode reported)', async () => {
    const fromLoad = await seek('state', undefined, true);
    expect(fromLoad.frame).toBe('<span style="opacity: 0.25;">Z</span>');
    for (const mode of [undefined, 'check'] as const) {
      const x = await seek('state', mode);
      expect(x.status, mode).toBe(200);
      expect(x.frame, mode).toBe(fromLoad.frame);
    }
  });

  test('by state, Y first set off air: the walk renders Y and X off air before the take, as a build does, so planning sees the key and export draws what the load draws', async () => {
    const fromLoad = await seek('state', undefined, true, schedule);
    expect(fromLoad.frame).toBe('<span style="opacity: 0.25;">Z</span>');
    for (const mode of [undefined, 'check'] as const) {
      const x = await seek('state', mode, false, schedule);
      expect(x.status, mode).toBe(200);
      expect(x.frame, mode).toBe(fromLoad.frame);
    }
  });

  test('by data alone: export draws what a build from the load draws', async () => {
    const fromLoad = await seek('data', undefined, true);
    for (const mode of [undefined, 'watch', 'check'] as const) {
      const x = await seek('data', mode);
      expect(x.status, mode).toBe(200);
      expect(x.frame, mode).toBe(fromLoad.frame);
    }
  });
});

describe('tempo, non-real time: a reset() key that first appears in a build', () => {
  // A render that counts its calls and adds reset() after a number of
  // them (it breaks §7): the key first appears in a later build.
  const upd = (t: number, text: string) =>
    at(t, 'updateAction', { data: { text } });
  const schedule = [
    at(100, 'playAction'),
    at(500, 'stopAction'),
    upd(1000, 'B'),
    at(1100, 'playAction'),
    at(1500, 'stopAction'),
    upd(2000, 'C'),
    at(2100, 'playAction'),
  ];
  const run = async (limit: number, seeks: number[]) => {
    const host = document.createElement('div');
    document.body.append(host);
    hosts.push(host);
    let renders = 0;
    const log: string[] = [];
    const drops: NonNullable<TempoProbe['dropped']>[] = [];
    const graphic = createTempoGraphic(host, descriptorOf(1), {
      url: 'https://renderer.example/reset-appears.mjs',
      setup(g) {
        const label = document.createElement('span');
        g.stage.append(label);
        const hooks: Record<string, unknown> = {
          actions: { flash: () => undefined, nothing: () => undefined },
          render(data: { text: string }) {
            label.textContent = data.text;
            renders++;
            log.push(data.text);
            if (renders > limit) hooks.reset = () => undefined;
          },
          take: () =>
            fromTo(
              label,
              { opacity: 0 },
              { opacity: 1, duration: 100, ease: 'linear' }
            ),
          takeout: () =>
            fromTo(
              label,
              { opacity: 1 },
              { opacity: 0.5, duration: 100, ease: 'linear' }
            ),
        };
        return hooks as never;
      },
    });
    await graphic.load({
      renderType: 'non-realtime',
      renderCharacteristics: {
        v_clock: manualClock().clock,
        v_tempoProbe: (p: TempoProbe) => {
          if (p.dropped) drops.push(p.dropped);
        },
      },
    } as never);
    await graphic.setActionsSchedule({ schedule });
    const lastRenders: string[][] = [];
    for (const t of seeks) {
      const before = log.length;
      expect(await graphic.goToTime({ timestamp: t })).toEqual({
        statusCode: 200,
      });
      lastRenders.push(log.slice(before));
    }
    return { renders: () => renders, drops, lastRenders };
  };

  test('in a build from a candidate: a drop, and the seek still answers 200', async () => {
    // The renders the load, the plan and a first seek at 2150 perform.
    const base = await run(Infinity, [2150]);
    const x = await run(base.renders(), [2150, 1200, 2150]);
    expect(x.drops).toHaveLength(1);
    expect(String((x.drops[0]!.error as Error).message)).toContain(
      'that was not there when the plan was made'
    );
  });

  test('in a build from the load: the plan uses no candidate after it', async () => {
    // The key appears in the build from the load at 50; the next seek, to
    // 2150, builds from the load again (B then C), not from C's candidate.
    // Five renders before it: the load's, the walk's three (its own checks,
    // on-air review, round 4) and C's at the first seek's start-over.
    const x = await run(5, [2150, 50, 2150]);
    expect(x.drops).toEqual([]);
    expect(x.lastRenders.at(-1)).toEqual(['B', 'C']);
  });
});

describe('tempo, non-real time: a hook key set by state, which planning sees', () => {
  // A render that sets reset() for X only off air (breaks §7's data-only
  // rule). Until round 5 the walk did not render X off air (checked on air
  // first), so the key first appeared in a build and 'check' answered 500
  // naming it. The walk now performs every off-air change at its own time
  // and in its own state, as a build does (on-air review, round 6), so planning
  // sees the key there; a key that first appears in a build (a render that
  // counts its calls) is the next describe's.
  const upd = (t: number, text: string) =>
    at(t, 'updateAction', { data: { text } });
  const schedule = [
    at(100, 'playAction'),
    upd(500, 'X'),
    at(1000, 'stopAction'),
    upd(1500, 'Y'),
    upd(1600, 'X'),
    at(2000, 'playAction'),
    at(2500, 'stopAction'),
    upd(3000, 'Z'),
  ];
  // Y shown on air first: the walk renders Y and X off air all the same.
  schedule.splice(1, 0, upd(300, 'Y'));
  // Round 7: the test mode compares the walk's samples after each update in
  // place with the build's. A reset() write that no render removes (it
  // breaks §5.6's reset rule too) is left by the walk for the build from the
  // load, and the test mode names it there; one the render removes passes.
  for (const removes of [true, false]) {
    test(`a reset() set by state: planning sees the key, and check answers ${removes ? '200' : '500 naming the write no render removes'}`, async () => {
      const host = document.createElement('div');
      document.body.append(host);
      hosts.push(host);
      const graphic = createTempoGraphic(host, descriptorOf(1), {
        url: 'https://renderer.example/reset-by-state.mjs',
        setup(g) {
          const label = document.createElement('span');
          g.stage.append(label);
          const h: Record<string, unknown> = {
            actions: { flash: () => undefined, nothing: () => undefined },
            render(data: { text: string }) {
              label.textContent = data.text;
              if (removes && data.text !== 'X') delete label.dataset.r;
              if (!g.onAir && data.text === 'X') {
                h.reset = () => {
                  label.dataset.r = '1';
                };
              } else delete h.reset;
            },
            update: () => ({}),
            take: () =>
              fromTo(
                label,
                { opacity: 0 },
                { opacity: 1, duration: 100, ease: 'linear' }
              ),
            takeout: () =>
              fromTo(
                label,
                { opacity: 1 },
                { opacity: 0.5, duration: 100, ease: 'linear' }
              ),
          };
          return h as never;
        },
      });
      expect(
        (
          await graphic.load({
            renderType: 'non-realtime',
            renderCharacteristics: {
              v_clock: manualClock().clock,
              v_tempoCheckpoints: 'check',
            },
          } as never)
        ).statusCode
      ).toBe(200);
      await graphic.setActionsSchedule({ schedule });
      const r = (await graphic.goToTime({ timestamp: 3050 })) as {
        statusCode: number;
        statusMessage?: string;
      };
      if (removes) expect(r.statusCode).toBe(200);
      else {
        expect(r.statusCode).toBe(500);
        expect(r.statusMessage).toMatch(
          /the planning walk's page differs from the build's/
        );
        expect(r.statusMessage).not.toMatch(/was not there when the plan/);
      }
    });
  }
});

// Prototype: on-air checkpoints, entered by a rewind. Schedules
// that stay on air, with updates in place, steps, actions and loops, over
// graphics shaped like the song-contest scoreboard (keyed rows a render
// makes, which the take and the updates animate), the sports scoreboard
// (updates that fill forwards) and the ticker (a loop measured in the page,
// placed again at each update). Every frame, in shuffled and reversed seek
// orders, on fresh graphics and in forward export with seeks back, equals
// the build from the load (the test mode), with no drop.
describe('on-air checkpoints, fuzzed (§7)', () => {
  const rng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  type Options = Parameters<typeof makeGraphic>[0];
  type Data = { text: string; mode: string };
  /** Keyed rows, one per letter of the text, kept while the letter stays. */
  const rowsGraphic =
    (keep: 'drop' | 'forever' | number): NonNullable<Options>['hooks'] =>
    (box) => {
      const rows = new Map<string, HTMLElement>();
      const cached: string[] = [];
      const order = (data: Data) => [...new Set(data.text.split(''))].sort();
      const at = (data: Data, letter: string) =>
        data.text.split('').filter((c) => c < letter).length;
      return {
        render(data: Data) {
          const letters = order(data);
          // By key, so which of two rows detached together is the older
          // one is the data's, not the Map's order.
          for (const [k, el] of [...rows].sort((a, b) =>
            a[0] < b[0] ? -1 : 1
          )) {
            if (!letters.includes(k)) {
              el.remove();
              if (keep === 'drop') rows.delete(k);
              else if (typeof keep === 'number' && !cached.includes(k))
                cached.push(k);
            }
          }
          for (const k of letters) {
            const i = cached.indexOf(k);
            if (i >= 0) cached.splice(i, 1);
          }
          if (typeof keep === 'number')
            while (cached.length > keep) rows.delete(cached.shift()!);
          for (const k of letters) {
            let el = rows.get(k);
            if (!el) {
              el = document.createElement('i');
              el.dataset.k = k;
              rows.set(k, el);
            }
            el.textContent = `${k}${at(data, k)}`;
            el.style.setProperty('--line', String(letters.indexOf(k)));
          }
          box.replaceChildren(...letters.map((k) => rows.get(k)!));
        },
        take: (_step: number, data: Data) =>
          timeline()
            .fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 300, ease: 'linear' }
            )
            .fromTo(
              order(data).map((k) => rows.get(k)!),
              { opacity: 0, x: -40 },
              { opacity: 1, x: 0, duration: 200, stagger: 40, ease: 'linear' },
              100
            ),
        update: (prev: Data, next: Data) =>
          prev.mode === next.mode
            ? {
                out: () =>
                  fromTo(
                    order(prev)
                      .map((k) => rows.get(k)!)
                      .filter(Boolean),
                    { y: 0 },
                    { y: -10, duration: 150, ease: 'linear', fill: 'none' }
                  ),
                in: () => {
                  const tl = timeline({ defaults: { fill: 'backwards' } });
                  for (const k of order(next)) {
                    const el = rows.get(k)!;
                    const from = order(prev).indexOf(k);
                    tl.fromTo(
                      el,
                      {
                        x:
                          from < 0 ? -40 : 10 * (from - order(next).indexOf(k)),
                      },
                      { x: 0, duration: 250, ease: 'linear' },
                      0
                    );
                  }
                  return tl;
                },
              }
            : undefined,
      };
    };
  const variants: [string, Options][] = [
    ['plain, with a loop', { loop: true }],
    ['two steps, with a loop', { loop: true, stepCount: 2 }],
    [
      'updates that fill forwards (as the sports scoreboard)',
      {
        stepCount: 2,
        hooks: (box) => ({
          update: (prev: Data, next: Data) =>
            prev.mode === next.mode
              ? {
                  // fromTo: happy-dom computes no opacity to capture.
                  out: () =>
                    fromTo(
                      box.firstElementChild!,
                      { opacity: 1, y: 0 },
                      { opacity: 0, y: -30, duration: 200, ease: 'linear' }
                    ),
                  in: () =>
                    fromTo(
                      box.firstElementChild!,
                      { opacity: 0, y: 30 },
                      { opacity: 1, y: 0, duration: 250, ease: 'linear' }
                    ),
                }
              : undefined,
        }),
      },
    ],
    [
      'a loop measured in the page, placed again at each update (as the ticker)',
      {
        hooks: (box) => ({
          render(data: Data) {
            box.replaceChildren(
              ...[...data.text, ...data.text].map((c) => {
                const s = document.createElement('b');
                s.textContent = c;
                return s;
              })
            );
            box.style.setProperty('--n', String(data.text.length));
          },
          whileOnAir: (data: Data) =>
            fromTo(
              box,
              { x: 0 },
              {
                x: -10 * Math.max(1, data.text.length),
                duration: 100 * Math.max(1, data.text.length),
                ease: 'linear',
                iterations: Infinity,
              }
            ),
          update: () => ({
            out: () =>
              to(box, { opacity: 0.25, duration: 100, ease: 'linear' }),
            in: () => to(box, { opacity: 1, duration: 100, ease: 'linear' }),
          }),
        }),
      },
    ],
    [
      'keyed rows that all stay, which the take animates (as the song-contest scoreboard)',
      {
        hooks: rowsGraphic('drop'),
        texts: ['ABCD', 'ABCDD', 'AABCD', 'ABBCD', 'ABCCD'],
      } as Options,
    ],
    [
      'keyed rows put back when their letter returns',
      { hooks: rowsGraphic('forever') },
    ],
    [
      'fable r2: keyed rows, the last detached one kept',
      { hooks: rowsGraphic(1) },
    ],
    [
      'fable r2: keyed rows, the last two detached kept',
      { hooks: rowsGraphic(2) },
    ],
    [
      'keyed rows dropped when their letter goes (a render removes bound targets)',
      { hooks: rowsGraphic('drop') },
    ],
    [
      'an update whose out() leaves state for in(), and a render that reads program state',
      {
        loop: true,
        hooks: (box) => ({
          render(data: Data) {
            (box.firstElementChild as HTMLElement).textContent = data.text;
            box.dataset.seen = `${box.style.opacity || 'none'}/${box.style.translate || 'none'}`;
          },
          update: (prev: Data, next: Data) => {
            if (prev.mode !== next.mode) return undefined;
            let from = 0;
            return {
              out: () => {
                from = 0.25;
                return fromTo(
                  box,
                  { opacity: 1 },
                  { opacity: from, duration: 200, ease: 'linear' }
                );
              },
              in: () =>
                fromTo(
                  box,
                  { opacity: from },
                  { opacity: 1, duration: 300, ease: 'linear' }
                ),
            };
          },
        }),
      },
    ],
  ];
  const texts = ['ABC', 'ABD', 'BCD', 'AC', 'ABCD', 'D', 'BD', 'ACD'];
  const scheduleOf = (
    random: () => number,
    stepCount: number,
    texts: string[]
  ) => {
    const pick = <X>(xs: X[]) => xs[Math.floor(random() * xs.length)]!;
    const schedule: ScheduledAction[] = [at(50, 'playAction', {})];
    let t = 50;
    const n = 20 + Math.floor(random() * 20);
    for (let i = 0; i < n; i++) {
      t += pick([0, 3, 50, 150, 220, 400, 700, 1200]);
      const skip = random() < 0.1 ? { skipAnimation: true } : {};
      const r = random();
      if (r < 0.65) {
        const data: Record<string, unknown> = { text: pick(texts) };
        if (random() < 0.05) data.mode = pick(['a', 'b']);
        schedule.push(at(t, 'updateAction', { data, ...skip }));
      } else if (r < 0.8) {
        schedule.push(
          at(
            t,
            'playAction',
            stepCount > 1 ? { delta: pick([1, -1]), ...skip } : skip
          )
        );
      } else if (r < 0.95) {
        schedule.push(
          at(t, 'customAction', {
            id: pick(['flash', 'nothing']),
            payload: null,
            ...skip,
          })
        );
      } else {
        schedule.push(at(t, 'stopAction', skip));
        schedule.push(at(t + 600, 'playAction', {}));
        t += 600;
      }
    }
    return { schedule, end: t + 1500 };
  };

  for (const [name, options] of variants) {
    test(`${name}: every frame as the build from the load, and no drop`, async () => {
      const drops: unknown[] = [];
      let candidates = 0;
      let compared = 0;
      let charged = 0;
      const frameFn = async (
        schedule: ScheduledAction[],
        mode: 'check' | 'watch' | 'load'
      ) => {
        let chargedHere = 0;
        const hooks = options?.hooks;
        const nrt = makeGraphic({
          ...options,
          // 'load': checkpoints off, every seek back from the load (the
          // reference, independent of the test mode's detours).
          hooks:
            mode === 'load' && hooks
              ? (box, g) => ({ ...hooks(box, g), checkpoints: false })
              : mode === 'load'
                ? () => ({ checkpoints: false })
                : hooks,
          renderType: 'non-realtime',
          characteristics: {
            ...(mode === 'load' ? {} : { v_tempoCheckpoints: mode }),
            v_tempoProbe: (made: TempoProbe) => {
              if (made.dropped) drops.push(made.dropped);
              if (mode === 'watch' && made.candidates !== undefined)
                candidates = Math.max(candidates, made.candidates);
              // The test mode's charge so far on this graphic, summed.
              if (made.testMode) {
                charged += made.testMode.charged - chargedHere;
                chargedHere = made.testMode.charged;
              }
            },
          },
        });
        hosts.push(nrt.host);
        expect(await nrt.loaded).toEqual({ statusCode: 200 });
        await nrt.graphic.setActionsSchedule({ schedule });
        return async (t: number) => {
          expect(
            await nrt.graphic.goToTime({ timestamp: t }),
            `${mode}: goToTime(${t})`
          ).toEqual({
            statusCode: 200,
          });
          return nrt.styles();
        };
      };
      for (let seed = 1; seed <= 12; seed++) {
        const random = rng(seed * 6007 + name.length);
        const { schedule, end } = scheduleOf(
          random,
          options?.stepCount ?? 1,
          (options as { texts?: string[] }).texts ?? texts
        );
        const times = new Set<number>();
        for (const e of schedule)
          for (const d of [-1, 0, 1, 120, 151, 251, 349])
            times.add(e.timestamp + d);
        for (let i = 0; i < 12; i++) times.add(Math.floor(random() * end));
        const sorted = [...times].filter((t) => t >= 0).sort((a, b) => a - b);
        const ref = await frameFn(schedule, 'load');
        const expected = new Map<number, string>();
        for (const t of sorted) expected.set(t, await ref(t));
        // The test mode, forward: its detours rewind at every on-air
        // candidate and find nothing to name.
        const checked = await frameFn(schedule, 'check');
        for (const t of sorted) {
          expect(await checked(t), `seed ${seed}, the test mode at ${t}`).toBe(
            expected.get(t)
          );
          compared++;
        }
        const shuffled = sorted
          .map((t) => [t, random()] as const)
          .sort((a, b) => a[1] - b[1])
          .map(([t]) => t);
        const g = await frameFn(schedule, 'watch');
        for (const t of [...shuffled, ...[...sorted].reverse()]) {
          expect(await g(t), `seed ${seed} at ${t}`).toBe(expected.get(t));
          compared++;
        }
        // Forward export, with a seek back now and then.
        const f = await frameFn(schedule, 'watch');
        for (const t of sorted) {
          expect(await f(t), `seed ${seed}, forward at ${t}`).toBe(
            expected.get(t)
          );
          compared++;
          if (random() < 0.1) {
            const back = sorted[Math.floor(random() * sorted.length)]!;
            expect(await f(back), `seed ${seed}, back to ${back}`).toBe(
              expected.get(back)
            );
            compared++;
          }
        }
        for (const t of shuffled.slice(0, 4)) {
          const fresh = await frameFn(schedule, 'watch');
          expect(await fresh(t), `seed ${seed}, a first seek at ${t}`).toBe(
            expected.get(t)
          );
          compared++;
        }
        for (const host of hosts.splice(0)) host.remove();
      }
      const C = { ...getCounts() };
      resetCounts();
      console.log(
        `onair ${name}: ${JSON.stringify({ compared, candidates, ...C, charged })}`
      );
      expect(drops).toEqual([]);
      expect(candidates).toBeGreaterThan(0);
      // Marks usable in every variant: export rewinds into them, and the
      // test mode's own rewinds run (their charge, over its graphics).
      expect(C.rewind, 'rewinds').toBeGreaterThan(0);
      expect(charged, "the test mode's charge").toBeGreaterThan(0);
      // No checking render while marks are held (§7): the walk renders
      // every value a stretch shows.
      expect(C.checkTaint ?? 0, 'checkTaint').toBe(0);
    }, 300_000);
  }
});

// ---------------------------------------------------------------------
// Fable, round 4: the on-air fuzz with updates off air and stops (a
// regression test for findings 1 and 2, on-air review, round 5).
describe('on-air checkpoints, fuzzed with updates off air and stops (Fable, round 4)', () => {
  const rng = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  type Options = Parameters<typeof makeGraphic>[0];
  type Data = { text: string; mode: string };
  /** Keyed rows, one per letter of the text, kept while the letter stays. */
  const rowsGraphic =
    (keep: 'drop' | 'forever' | number): NonNullable<Options>['hooks'] =>
    (box) => {
      const rows = new Map<string, HTMLElement>();
      const cached: string[] = [];
      const order = (data: Data) => [...new Set(data.text.split(''))].sort();
      const at = (data: Data, letter: string) =>
        data.text.split('').filter((c) => c < letter).length;
      return {
        render(data: Data) {
          const letters = order(data);
          // By key, so which of two rows detached together is the older
          // one is the data's, not the Map's order.
          for (const [k, el] of [...rows].sort((a, b) =>
            a[0] < b[0] ? -1 : 1
          )) {
            if (!letters.includes(k)) {
              el.remove();
              if (keep === 'drop') rows.delete(k);
              else if (typeof keep === 'number' && !cached.includes(k))
                cached.push(k);
            }
          }
          for (const k of letters) {
            const i = cached.indexOf(k);
            if (i >= 0) cached.splice(i, 1);
          }
          if (typeof keep === 'number')
            while (cached.length > keep) rows.delete(cached.shift()!);
          for (const k of letters) {
            let el = rows.get(k);
            if (!el) {
              el = document.createElement('i');
              el.dataset.k = k;
              rows.set(k, el);
            }
            el.textContent = `${k}${at(data, k)}`;
            el.style.setProperty('--line', String(letters.indexOf(k)));
          }
          box.replaceChildren(...letters.map((k) => rows.get(k)!));
        },
        take: (_step: number, data: Data) =>
          timeline()
            .fromTo(
              box,
              { opacity: 0 },
              { opacity: 1, duration: 300, ease: 'linear' }
            )
            .fromTo(
              order(data).map((k) => rows.get(k)!),
              { opacity: 0, x: -40 },
              { opacity: 1, x: 0, duration: 200, stagger: 40, ease: 'linear' },
              100
            ),
        update: (prev: Data, next: Data) =>
          prev.mode === next.mode
            ? {
                out: () =>
                  fromTo(
                    order(prev)
                      .map((k) => rows.get(k)!)
                      .filter(Boolean),
                    { y: 0 },
                    { y: -10, duration: 150, ease: 'linear', fill: 'none' }
                  ),
                in: () => {
                  const tl = timeline({ defaults: { fill: 'backwards' } });
                  for (const k of order(next)) {
                    const el = rows.get(k)!;
                    const from = order(prev).indexOf(k);
                    tl.fromTo(
                      el,
                      {
                        x:
                          from < 0 ? -40 : 10 * (from - order(next).indexOf(k)),
                      },
                      { x: 0, duration: 250, ease: 'linear' },
                      0
                    );
                  }
                  return tl;
                },
              }
            : undefined,
      };
    };
  const variants: [string, Options][] = [
    ['plain, with a loop', { loop: true }],
    ['two steps, with a loop', { loop: true, stepCount: 2 }],
    [
      'updates that fill forwards (as the sports scoreboard)',
      {
        stepCount: 2,
        hooks: (box) => ({
          update: (prev: Data, next: Data) =>
            prev.mode === next.mode
              ? {
                  // fromTo: happy-dom computes no opacity to capture.
                  out: () =>
                    fromTo(
                      box.firstElementChild!,
                      { opacity: 1, y: 0 },
                      { opacity: 0, y: -30, duration: 200, ease: 'linear' }
                    ),
                  in: () =>
                    fromTo(
                      box.firstElementChild!,
                      { opacity: 0, y: 30 },
                      { opacity: 1, y: 0, duration: 250, ease: 'linear' }
                    ),
                }
              : undefined,
        }),
      },
    ],
    [
      'a loop measured in the page, placed again at each update (as the ticker)',
      {
        hooks: (box) => ({
          render(data: Data) {
            box.replaceChildren(
              ...[...data.text, ...data.text].map((c) => {
                const s = document.createElement('b');
                s.textContent = c;
                return s;
              })
            );
            box.style.setProperty('--n', String(data.text.length));
          },
          whileOnAir: (data: Data) =>
            fromTo(
              box,
              { x: 0 },
              {
                x: -10 * Math.max(1, data.text.length),
                duration: 100 * Math.max(1, data.text.length),
                ease: 'linear',
                iterations: Infinity,
              }
            ),
          update: () => ({
            out: () =>
              to(box, { opacity: 0.25, duration: 100, ease: 'linear' }),
            in: () => to(box, { opacity: 1, duration: 100, ease: 'linear' }),
          }),
        }),
      },
    ],
    [
      'keyed rows that all stay, which the take animates (as the song-contest scoreboard)',
      {
        hooks: rowsGraphic('drop'),
        texts: ['ABCD', 'ABCDD', 'AABCD', 'ABBCD', 'ABCCD'],
      } as Options,
    ],
    [
      'keyed rows put back when their letter returns',
      { hooks: rowsGraphic('forever') },
    ],
    [
      'fable r2: keyed rows, the last detached one kept',
      { hooks: rowsGraphic(1) },
    ],
    [
      'fable r2: keyed rows, the last two detached kept',
      { hooks: rowsGraphic(2) },
    ],
    [
      'keyed rows dropped when their letter goes (a render removes bound targets)',
      { hooks: rowsGraphic('drop') },
    ],
    [
      'an update whose out() leaves state for in(), and a render that reads program state',
      {
        loop: true,
        hooks: (box) => ({
          render(data: Data) {
            (box.firstElementChild as HTMLElement).textContent = data.text;
            box.dataset.seen = `${box.style.opacity || 'none'}/${box.style.translate || 'none'}`;
          },
          update: (prev: Data, next: Data) => {
            if (prev.mode !== next.mode) return undefined;
            let from = 0;
            return {
              out: () => {
                from = 0.25;
                return fromTo(
                  box,
                  { opacity: 1 },
                  { opacity: from, duration: 200, ease: 'linear' }
                );
              },
              in: () =>
                fromTo(
                  box,
                  { opacity: from },
                  { opacity: 1, duration: 300, ease: 'linear' }
                ),
            };
          },
        }),
      },
    ],
  ];
  const texts = ['ABC', 'ABD', 'BCD', 'AC', 'ABCD', 'D', 'BD', 'ACD'];
  const scheduleOf = (
    random: () => number,
    stepCount: number,
    texts: string[]
  ) => {
    const pick = <X>(xs: X[]) => xs[Math.floor(random() * xs.length)]!;
    const schedule: ScheduledAction[] = [];
    let t = 5;
    // fable r4: 0 to 3 updates off air before the first take, and 0 to 2
    // between each stop and the next play; half the schedules end off air.
    const offAir = (n: number) => {
      for (let i = 0; i < n; i++) {
        schedule.push(at(t, 'updateAction', { data: { text: pick(texts) } }));
        t += pick([3, 20, 60, 250]);
      }
    };
    offAir(Math.floor(random() * 4));
    schedule.push(at(t, 'playAction', {}));
    const n = 20 + Math.floor(random() * 20);
    for (let i = 0; i < n; i++) {
      t += pick([0, 3, 50, 150, 220, 400, 700, 1200]);
      const skip = random() < 0.1 ? { skipAnimation: true } : {};
      const r = random();
      if (r < 0.6) {
        const data: Record<string, unknown> = { text: pick(texts) };
        if (random() < 0.05) data.mode = pick(['a', 'b']);
        schedule.push(at(t, 'updateAction', { data, ...skip }));
      } else if (r < 0.72) {
        schedule.push(
          at(
            t,
            'playAction',
            stepCount > 1 ? { delta: pick([1, -1]), ...skip } : skip
          )
        );
      } else if (r < 0.86) {
        schedule.push(
          at(t, 'customAction', {
            id: pick(['flash', 'nothing']),
            payload: null,
            ...skip,
          })
        );
      } else {
        schedule.push(at(t, 'stopAction', skip));
        t += 600;
        offAir(Math.floor(random() * 3));
        schedule.push(at(t, 'playAction', {}));
      }
    }
    if (random() < 0.5) {
      t += pick([300, 900]);
      schedule.push(at(t, 'stopAction', {}));
    }
    return { schedule, end: t + 1500 };
  };

  for (const [name, options] of variants) {
    test(`${name}: every frame as the build from the load, and no drop`, async () => {
      const drops: unknown[] = [];
      let candidates = 0;
      let compared = 0;
      let charged = 0;
      const frameFn = async (
        schedule: ScheduledAction[],
        mode: 'check' | 'watch' | 'load'
      ) => {
        let chargedHere = 0;
        const hooks = options?.hooks;
        const nrt = makeGraphic({
          ...options,
          // 'load': checkpoints off, every seek back from the load (the
          // reference, independent of the test mode's detours).
          hooks:
            mode === 'load' && hooks
              ? (box, g) => ({ ...hooks(box, g), checkpoints: false })
              : mode === 'load'
                ? () => ({ checkpoints: false })
                : hooks,
          renderType: 'non-realtime',
          characteristics: {
            ...(mode === 'load' ? {} : { v_tempoCheckpoints: mode }),
            v_tempoProbe: (made: TempoProbe) => {
              if (made.dropped) drops.push(made.dropped);
              if (mode === 'watch' && made.candidates !== undefined)
                candidates = Math.max(candidates, made.candidates);
              // The test mode's charge so far on this graphic, summed.
              if (made.testMode) {
                charged += made.testMode.charged - chargedHere;
                chargedHere = made.testMode.charged;
              }
            },
          },
        });
        hosts.push(nrt.host);
        expect(await nrt.loaded).toEqual({ statusCode: 200 });
        await nrt.graphic.setActionsSchedule({ schedule });
        return async (t: number) => {
          expect(
            await nrt.graphic.goToTime({ timestamp: t }),
            `${mode}: goToTime(${t})`
          ).toEqual({
            statusCode: 200,
          });
          return nrt.styles();
        };
      };
      for (let seed = 1; seed <= 8; seed++) {
        const random = rng(seed * 7919 + 13 * name.length);
        const { schedule, end } = scheduleOf(
          random,
          options?.stepCount ?? 1,
          (options as { texts?: string[] }).texts ?? texts
        );
        const times = new Set<number>();
        for (const e of schedule)
          for (const d of [-1, 0, 1, 120, 151, 251, 349])
            times.add(e.timestamp + d);
        for (let i = 0; i < 12; i++) times.add(Math.floor(random() * end));
        const sorted = [...times].filter((t) => t >= 0).sort((a, b) => a - b);
        const ref = await frameFn(schedule, 'load');
        const expected = new Map<number, string>();
        for (const t of sorted) expected.set(t, await ref(t));
        // The test mode, forward: its detours rewind at every on-air
        // candidate and find nothing to name.
        const checked = await frameFn(schedule, 'check');
        for (const t of sorted) {
          expect(await checked(t), `seed ${seed}, the test mode at ${t}`).toBe(
            expected.get(t)
          );
          compared++;
        }
        const shuffled = sorted
          .map((t) => [t, random()] as const)
          .sort((a, b) => a[1] - b[1])
          .map(([t]) => t);
        const g = await frameFn(schedule, 'watch');
        for (const t of [...shuffled, ...[...sorted].reverse()]) {
          expect(await g(t), `seed ${seed} at ${t}`).toBe(expected.get(t));
          compared++;
        }
        // Forward export, with a seek back now and then.
        const f = await frameFn(schedule, 'watch');
        for (const t of sorted) {
          expect(await f(t), `seed ${seed}, forward at ${t}`).toBe(
            expected.get(t)
          );
          compared++;
          if (random() < 0.1) {
            const back = sorted[Math.floor(random() * sorted.length)]!;
            expect(await f(back), `seed ${seed}, back to ${back}`).toBe(
              expected.get(back)
            );
            compared++;
          }
        }
        for (const t of shuffled.slice(0, 4)) {
          const fresh = await frameFn(schedule, 'watch');
          expect(await fresh(t), `seed ${seed}, a first seek at ${t}`).toBe(
            expected.get(t)
          );
          compared++;
        }
        for (const host of hosts.splice(0)) host.remove();
      }
      const C = { ...getCounts() };
      resetCounts();
      console.log(
        `fable-r4 ${name}: ${JSON.stringify({ compared, candidates, ...C, charged })}`
      );
      expect(drops).toEqual([]);
      expect(candidates).toBeGreaterThan(0);
      // Marks usable in every variant: export rewinds into them, and the
      // test mode's own rewinds run (their charge, over its graphics).
      expect(C.rewind, 'rewinds').toBeGreaterThan(0);
      expect(charged, "the test mode's charge").toBeGreaterThan(0);
      // No checking render while marks are held (§7): the walk renders
      // every value a stretch shows.
      expect(C.checkTaint ?? 0, 'checkTaint').toBe(0);
    }, 300_000);
  }
});

describe('on-air checkpoints: round 8 of the review (§7)', () => {
  type Data = { text: string; mode?: string };
  const counts = getCounts;
  /** A non-real-time graphic with a probe of where each build entered. */
  const probed = async (
    hooks: Parameters<typeof makeGraphic>[0] extends infer O
      ? O extends { hooks?: infer H }
        ? H
        : never
      : never,
    schedule: ScheduledAction[],
    checkpoints: boolean,
    extra?: (m: TempoProbe) => void
  ) => {
    const entered: NonNullable<TempoProbe['entered']>[] = [];
    const drops: unknown[] = [];
    const nrt = makeGraphic({
      renderType: 'non-realtime',
      hooks: checkpoints
        ? hooks
        : (box, g) => ({ ...hooks!(box, g), checkpoints: false }),
      characteristics: {
        v_tempoProbe: (m: TempoProbe) => {
          if (m.entered) entered.push(m.entered);
          if (m.dropped) drops.push(m.dropped);
          extra?.(m);
        },
      },
    });
    hosts.push(nrt.host);
    await nrt.loaded;
    await nrt.graphic.setActionsSchedule({ schedule });
    // Drawn: 200, or past a refused action its refusal (item 82), which is
    // part of what the seek gives.
    const seek = async (t: number) => {
      const answer = (await nrt.graphic.goToTime({ timestamp: t })) as {
        statusCode: number;
      };
      if (answer.statusCode === 200) return nrt.styles();
      expect(answer.statusCode, `${t} ${JSON.stringify(answer)}`).toBe(400);
      return `${JSON.stringify(answer)} ${nrt.styles()}`;
    };
    return { seek, entered, drops };
  };

  test("3200 updates in place whose render makes the bound row again (dead candidates): the first seek at the end makes as many of tempo's isConnected reads as with checkpoints: false, within one, the adapter's own about N²/2 more, and draws the same frame (§7, round 8)", async () => {
    const hooks: NonNullable<Parameters<typeof makeGraphic>[0]>['hooks'] = (
      box
    ) => {
      let row: HTMLElement | undefined;
      const ensure = () => {
        if (!row || !row.isConnected) {
          row = document.createElement('i');
          box.append(row);
        }
        return row;
      };
      return {
        render(data: Data) {
          box.querySelector('span')!.textContent = data.text;
          if (row) {
            row.remove();
            row = undefined;
          }
          ensure().textContent = data.text;
        },
        take: () => fromTo(box, { opacity: 0 }, { opacity: 1, duration: 300 }),
        hold: () => undefined,
        update: () => ({
          in: () =>
            fromTo(
              ensure(),
              { y: 5 },
              { y: 0, duration: 200, ease: 'linear', fill: 'none' }
            ),
        }),
      } as never;
    };
    const N = 3200;
    const s: ScheduledAction[] = [at(55, 'playAction')];
    let t = 1005;
    for (let i = 0; i < N; i++) {
      s.push(at(t, 'updateAction', { data: { text: `Z${i}` } }));
      t += 500;
    }
    // Tempo's reads: isConnected on a row, read inside a call of the
    // export program (the adapter's own reads come outside them).
    const getter = Object.getOwnPropertyDescriptor(
      Node.prototype,
      'isConnected'
    )!;
    // The adapter's reads too: those outside the program's calls.
    let depth = 0;
    let reads = 0;
    let adapterReads = 0;
    Object.defineProperty(Node.prototype, 'isConnected', {
      configurable: true,
      get(this: Node) {
        if ((this as Element).tagName === 'I') {
          if (depth > 0) reads++;
          else adapterReads++;
        }
        return getter.get!.call(this);
      },
    });
    const inTempo = (program: Program) => {
      for (const name of [
        'update',
        'place',
        'write',
        'finish',
        'cancel',
        'release',
        'reset',
        'restore',
        'rewind',
        'truncate',
        'dropBefore',
      ] as const) {
        const real = (program[name] as (...a: unknown[]) => unknown).bind(
          program
        );
        (program as unknown as Record<string, unknown>)[name] = (
          ...a: unknown[]
        ) => {
          depth++;
          try {
            return real(...a);
          } finally {
            depth--;
          }
        };
      }
    };
    const run = async (checkpoints: boolean) => {
      let planned: (() => { candidates: number[] }) | undefined;
      const g = await probed(hooks, s, checkpoints, (m) => {
        if (m.program) inTempo(m.program);
        if (m.planned) planned = m.planned;
      });
      reads = 0;
      adapterReads = 0;
      const t0 = performance.now();
      const frame = await g.seek(t + 500);
      const ms = performance.now() - t0;
      for (const host of hosts.splice(0)) host.remove();
      return {
        ms,
        frame,
        reads,
        adapterReads,
        candidates: planned!().candidates.length,
        rewinds: g.entered.filter((e) => e.how === 'rewind').length,
      };
    };
    try {
      const off = await run(false);
      const on = await run(true);
      console.log(
        `dead candidates, N=${N}: a first seek at the end ${on.ms.toFixed(0)} ms, ${on.reads} of tempo's isConnected reads and ${on.adapterReads} of the adapter's, ${on.candidates} candidates; with checkpoints: false ${off.ms.toFixed(0)} ms, ${off.reads} and ${off.adapterReads}`
      );
      expect(on.frame).toBe(off.frame);
      // Z0's mark is usable (no row made again yet); every later one is dead.
      expect(on.rewinds).toBeLessThanOrEqual(1);
      expect(on.candidates).toBeLessThanOrEqual(1);
      expect(off.reads).toBeGreaterThan(N);
      expect(Math.abs(on.reads - off.reads)).toBeLessThanOrEqual(1);
      // The adapter's: a dead candidate costs one pass over the bound
      // targets before its step (the walk's mark), and after it a pass up to
      // the first target out of the page (§7, "Memory"): about N²/2 in all.
      // A build that took marks at dead candidates, or a walk that read
      // every place after the step, would pay that again.
      expect(on.adapterReads - off.adapterReads).toBeLessThanOrEqual(
        (N * (N + 1)) / 2 + 4 * N
      );
    } finally {
      Object.defineProperty(Node.prototype, 'isConnected', getter);
    }
  }, 600_000);

  test('a retake whose take refuses after 40 updates in place: the seek after it rewinds to a mark before the retake, and every seek draws the frame of a build from the load (round 8, finding 4)', async () => {
    const hooks: NonNullable<Parameters<typeof makeGraphic>[0]>['hooks'] = (
      box
    ) => {
      const label = () => box.querySelector('span')!;
      return {
        render(data: Data) {
          label().textContent = data.text;
        },
        take: (_s: number, data: Data) => {
          if (data.text.includes('T')) throw new UnsupportedError('no T');
          return fromTo(box, { opacity: 0 }, { opacity: 1, duration: 300 });
        },
        hold: () => undefined,
        update: (prev: Data, next: Data) =>
          (prev.mode ?? 'a') === (next.mode ?? 'a')
            ? {
                in: () => fromTo(label(), { y: 5 }, { y: 0, duration: 200 }),
              }
            : undefined,
      } as never;
    };
    const s: ScheduledAction[] = [at(55, 'playAction')];
    let t = 1005;
    for (let i = 0; i < 40; i++) {
      s.push(at(t, 'updateAction', { data: { text: `u${i}` } }));
      t += 500;
    }
    const retake = t;
    s.push(at(retake, 'updateAction', { data: { text: 'T', mode: 'b' } }));
    const end = retake + 2000;
    const g = await probed(hooks, s, true);
    resetCounts();
    const a = await g.seek(end);
    const steps = counts().step;
    const b = await g.seek(retake - 2500);
    const refA = await (await probed(hooks, s, false)).seek(end);
    const refB = await (await probed(hooks, s, false)).seek(retake - 2500);
    expect(a).toBe(refA);
    expect(b).toBe(refB);
    expect(g.drops).toEqual([]);
    // Round 8 emptied the walk before the refused take, and this build
    // started from the load: 83 steps.
    console.log(
      'round 8, finding 4:',
      JSON.stringify(g.entered),
      steps,
      JSON.stringify(counts())
    );
    expect(g.entered[0]!.how).toBe('rewind');
    expect(steps).toBeLessThan(10);
  }, 120_000);

  test('a refused in() the plan placed, in a build from the load (a contract break): its mark goes after the step, and the walk that plans on from that build does not keep its program across the 40 periods after the stop (round 8, finding 5)', async () => {
    let calls = 0;
    const hooks: NonNullable<Parameters<typeof makeGraphic>[0]>['hooks'] = (
      box
    ) => {
      const label = () => box.querySelector('span')!;
      return {
        render(data: Data) {
          label().textContent = data.text;
        },
        take: () => fromTo(box, { opacity: 0 }, { opacity: 1, duration: 300 }),
        hold: () => undefined,
        update: () => ({
          in: () => {
            // The walk's call binds; every later one refuses: a hook that
            // depends on how often it ran (docs/pages/tempo-graphics.html,
            // "The render contract").
            if (calls++ > 0) throw new UnsupportedError('again');
            return fromTo(label(), { y: 5 }, { y: 0, duration: 200 });
          },
        }),
      } as never;
    };
    const s: ScheduledAction[] = [
      at(55, 'playAction'),
      at(1005, 'updateAction', { data: { text: 'B' } }),
      at(2005, 'stopAction'),
    ];
    for (let i = 0; i < 40; i++) {
      s.push(at(3005 + 2000 * i, 'playAction'));
      s.push(at(4005 + 2000 * i, 'stopAction'));
    }
    // The most entries the export program held after any place or reset.
    let peak = 0;
    const g = await probed(hooks, s, true, (m) => {
      const program = m.program;
      if (!program) return;
      for (const name of ['place', 'reset'] as const) {
        const real = (program[name] as (...a: unknown[]) => unknown).bind(
          program
        );
        (program as unknown as Record<string, unknown>)[name] = (
          ...a: unknown[]
        ) => {
          const r = real(...a);
          peak = Math.max(peak, program.core.entries.length);
          return r;
        };
      }
    });
    // Before B, then on past the stop: the build goes forward from the load
    // through B, whose in() refuses there, and the walk plans on from that
    // build to the end. seek() asserts each answers 200.
    for (const t of [600, 2600, 1500]) await g.seek(t);
    // The mark B's refused step took goes after the step: it holds no
    // places, and kept it would count as held at each reset after it, so
    // the walk that plans on from the build would keep every period (124
    // entries where 4). No rewind uses it, and in a build from the load a
    // refused event is left out, not a drop.
    expect(peak).toBeLessThan(10);
    expect(g.entered.some((e) => e.how === 'rewind')).toBe(false);
    expect(g.drops).toEqual([]);
  }, 60_000);
});

describe('tempo, the rest state at load', () => {
  for (const renderType of ['realtime', 'non-realtime'] as const) {
    test(`${renderType}: build() and prepare() see the rest animation applied, the load's render the stylesheet`, async () => {
      const seen: string[] = [];
      const read = (hook: string, box: HTMLDivElement) =>
        void seen.push(`${hook} ${box.style.opacity || '-'}`);
      const g = makeGraphic({
        renderType,
        hooks: (box) => ({
          rest: () => set(box, { opacity: 0 }),
          build: () => read('build', box),
          prepare: () => read('prepare', box),
          render: () => read('render', box),
        }),
      });
      hosts.push(g.host);
      expect((await g.loaded).statusCode).toBe(200);
      // Put back before the load's render, which reads the stylesheet as
      // export plans it (§7), then placed again after it.
      expect(seen).toEqual(['build 0', 'prepare 0', 'render -']);
      if (renderType === 'realtime') expect(g.box.style.opacity).toBe('0');
      await g.graphic.dispose();
    });

    test(`${renderType}: a load whose build() throws before its render puts the rest animation back at dispose()`, async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const model = { value: 42 };
      const g = makeGraphic({
        renderType,
        hooks: () => ({
          rest: () => set(model, { value: 0 }),
          build() {
            throw new Error('build failed before the first render');
          },
        }),
      });
      hosts.push(g.host);
      expect((await g.loaded).statusCode).toBe(500);
      expect(model.value).toBe(0);
      await g.graphic.dispose();
      expect(model.value).toBe(42);
    });
  }
});
