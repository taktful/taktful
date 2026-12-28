import { defineGraphic, gdd } from '@taktful/schema';
import { gsap } from 'gsap';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGsapGraphic,
  gsapAnimator,
  gsapElement,
  gsapSetup,
  timelineHandle,
  timelineParts,
} from '../src/gsap.ts';
import { UnsupportedError, type ScheduledAction } from '@taktful/core';

/**
 * `Date.now`, which can be held at one moment: GSAP keeps the `Date.now` it
 * finds when it loads as its clock, and vi.hoisted() runs before the imports,
 * so GSAP, the adapter and the tests all read this one. Unheld it is the
 * real clock. Held around reads that must see one moment (a manual tick and
 * the offset read from it, a time and the handover read with it), a loaded
 * machine stopping the process between them moves none of them (issue 1,
 * item 138).
 */
const now = vi.hoisted(() => {
  const real = Date.now.bind(Date);
  let held: number | null = null;
  Date.now = () => held ?? real();
  return {
    /** Runs `f` with Date.now() at one moment, now. */
    held<T>(f: () => T): T {
      held = real();
      try {
        return f();
      } finally {
        held = null;
      }
    },
  };
});

/**
 * A GSAP graphic whose hooks tween a plain object instead of the DOM, so the
 * timelines can be checked exactly: `v` is 0 off screen and 1 on, the take
 * lasts 0.5 s and the takeout 0.4 s.
 */
function makeGraphic(
  options: {
    stepCount?: number;
    paused?: boolean;
    killed?: boolean;
  } = {}
) {
  const descriptor = defineGraphic({
    id: 'gsap-test',
    name: 'GSAP test',
    stepCount: options.stepCount ?? 1,
    supportsNonRealTime: true,
    schema: gdd.object({
      text: gdd.singleLine({ default: 'Hello' }),
      hold: gdd.durationMs({ default: 1000 }),
    }),
    customActions: [{ id: 'flash', name: 'Flash', schema: null }],
  });
  /**
   * `x` rests at 0 but starts the take at 150, as content that slides in
   * does, so a take's start state left in place shows.
   */
  const model = { v: 0, x: 0, flash: 0, text: '' };

  const Element = gsapElement(descriptor, {
    url: 'https://renderer.example/gsap-test.mjs',
    setup: () => ({
      render(data) {
        model.text = data.text;
      },
      // No `as const`: the hooks are typed, so these are tuples.
      rest: () => [[model, { v: 0, x: 0, flash: 0 }]],
      take(_step, data) {
        if (data.text === '') throw new UnsupportedError('No text to show');
        const timeline = gsap
          .timeline()
          .fromTo(model, { v: 0 }, { v: 1, duration: 0.5, ease: 'none' })
          .fromTo(model, { x: 150 }, { x: 0, duration: 0.5 }, 0);
        if (options.paused) timeline.pause();
        if (options.killed) timeline.kill();
        return timeline;
      },
      takeout(data) {
        if (data.text === 'stay') throw new UnsupportedError('Stays on');
        return gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' });
      },
      hold: (data) => data.hold,
      // In place, with nothing to animate: the data changes at once.
      update: () => ({}),
      actions: {
        flash: () =>
          gsap
            .timeline()
            .to(model, { flash: 1, duration: 0.2 })
            .to(model, { flash: 0, duration: 0.2 }),
      },
    }),
  });

  const tag = `gsap-test-${Math.random().toString(36).slice(2)}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as InstanceType<typeof Element>;
  document.body.append(element);
  return { element, model };
}

const play = (timestamp: number, params = {}): ScheduledAction => ({
  timestamp,
  action: { type: 'playAction', params },
});
const stop = (timestamp: number, params = {}): ScheduledAction => ({
  timestamp,
  action: { type: 'stopAction', params },
});
const update = (timestamp: number, data: object): ScheduledAction => ({
  timestamp,
  action: { type: 'updateAction', params: { data } },
});
const custom = (timestamp: number): ScheduledAction => ({
  timestamp,
  action: { type: 'customAction', params: { id: 'flash', payload: null } },
});

async function nonRealTime(
  options: Parameters<typeof makeGraphic>[0],
  schedule: ScheduledAction[]
) {
  const { element, model } = makeGraphic(options);
  await element.load({ renderType: 'non-realtime', renderCharacteristics: {} });
  await element.setActionsSchedule({ schedule });
  const at = async (ms: number) => {
    await element.goToTime({ timestamp: ms });
    return { ...model };
  };
  return { element, model, at };
}

const close = (value: number, expected: number) =>
  expect(value).toBeCloseTo(expected, 3);

afterEach(() => document.body.replaceChildren());

describe('gsapElement non-real-time', () => {
  test('frames depend only on the time, with a second take after a takeout', async () => {
    // Take at 200, out by itself at 1700 (take 0.5 s + hold 1 s), take again
    // at 5000.
    const { at } = await nonRealTime({ stepCount: 0 }, [play(200), play(5000)]);
    const times = [0, 450, 1000, 1900, 2200, 4000, 5250, 6000, 7000];
    const forward = [];
    for (const t of times) forward.push(await at(t));
    close(forward[2]!.v, 1);
    // Before the first play, the rest state, not the take's first frame.
    close(forward[0]!.x, 0);
    close(forward[5]!.v, 0);
    close(forward[5]!.x, 0);
    close(forward[6]!.v, 0.5);
    // Backwards and shuffled give the same frames.
    for (const [i, t] of [...times.entries()].reverse()) {
      expect(await at(t), `${t} ms backwards`).toEqual(forward[i]);
    }
    for (const i of [7, 1, 5, 3, 8, 0, 6, 2, 4]) {
      expect(await at(times[i]!), `${times[i]} ms shuffled`).toEqual(
        forward[i]
      );
    }
  });

  test('skipAnimation jumps to the end at once', async () => {
    const { at } = await nonRealTime({}, [play(1000, { skipAnimation: true })]);
    close((await at(999)).v, 0);
    close((await at(1001)).v, 1);
  });

  test('an action during another one waits for it to end', async () => {
    // The takeout runs 2000-2400; the play at 2100 starts at 2400.
    const { at } = await nonRealTime({}, [play(0), stop(2000), play(2100)]);
    close((await at(2200)).v, 0.5);
    close((await at(2400)).v, 0);
    close((await at(2650)).v, 0.5);
    close((await at(3000)).v, 1);
  });

  test('a custom action or an update does not cancel the take-out of a stepCount 0 graphic', async () => {
    // Out by itself at 1500 (take 0.5 + hold 1), done at 1900.
    const { at } = await nonRealTime({ stepCount: 0 }, [
      play(0),
      custom(1000),
      update(1200, { text: 'New' }),
    ]);
    close((await at(1450)).v, 1);
    close((await at(1700)).v, 0.5);
    close((await at(2000)).v, 0);
    expect((await at(2000)).text).toBe('New');
  });

  test('a stop cancels the take-out, a play moves it', async () => {
    const stopped = await nonRealTime({ stepCount: 0 }, [play(0), stop(800)]);
    close((await stopped.at(1100)).v, 0.25);
    close((await stopped.at(1500)).v, 0);
    const replayed = await nonRealTime({ stepCount: 0 }, [play(0), play(1000)]);
    // Played again at 1000: out 1000-1400, in 1400-1900, out at 2900.
    close((await replayed.at(1650)).v, 0.5);
    close((await replayed.at(2800)).v, 1);
    close((await replayed.at(3400)).v, 0);
  });

  test('a new schedule redraws the frame at the time last sought', async () => {
    const { element, model, at } = await nonRealTime({}, [play(200)]);
    close((await at(1000)).v, 1);
    await element.setActionsSchedule({ schedule: [] });
    close(model.v, 0);
  });

  test('updates in the schedule show their data from their time on', async () => {
    const { at } = await nonRealTime({}, [
      play(0),
      update(1000, { text: 'B' }),
    ]);
    expect((await at(900)).text).toBe('Hello');
    expect((await at(1100)).text).toBe('B');
    expect((await at(900)).text).toBe('Hello');
  });

  test('a takeout that refuses stays out of the schedule, on air', async () => {
    const { at } = await nonRealTime({}, [
      play(0),
      update(1000, { text: 'stay' }),
      stop(1100),
      update(2000, { text: 'go' }),
      stop(2100),
    ]);
    close((await at(1300)).v, 1);
    close((await at(2300)).v, 0.5);
    close((await at(3000)).v, 0);
  });

  test('a take that refuses stays out of the schedule', async () => {
    // Refused at 0 (no text); the update at 1000 gives it text; the play at
    // 2000 takes, and its takeout is not pushed back by the refused one.
    const { at } = await nonRealTime({}, [
      update(-1, { text: '' }),
      play(0),
      update(1000, { text: 'B' }),
      play(2000),
    ]);
    close((await at(400)).v, 0);
    close((await at(2250)).v, 0.5);
    close((await at(3000)).v, 1);
  });
});

describe('gsapElement real-time', () => {
  const load = { renderType: 'realtime', renderCharacteristics: {} } as const;

  test('a paused timeline from a builder is played', async () => {
    const { element, model } = makeGraphic({ paused: true });
    await element.load(load);
    const result = await Promise.race([
      element.playAction({}),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 2000)),
    ]);
    expect(result).toEqual({ statusCode: 200, currentStep: 0 });
    close(model.v, 1);
  });

  test('a killed timeline from a builder counts as finished', async () => {
    const { element } = makeGraphic({ killed: true });
    await element.load(load);
    const result = await Promise.race([
      element.playAction({}),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 2000)),
    ]);
    expect(result).toEqual({ statusCode: 200, currentStep: 0 });
  });
});

describe('gsapElement with from() takes', () => {
  /**
   * Takes written with from(), which animate to what is on screen: the rest
   * state leaves `v` at its natural value and hides a container (`h`).
   */
  async function fromTakes(schedule: ScheduledAction[]) {
    const descriptor = defineGraphic({
      id: 'from-takes',
      name: 'From takes',
      schema: gdd.object({}),
      supportsNonRealTime: true,
    });
    const model = { v: 1, h: 1 };
    const Element = gsapElement(descriptor, {
      url: 'https://x/f.mjs',
      setup: () => ({
        rest: () => [[model, { v: 1, h: 0 }]],
        take: () =>
          gsap
            .timeline()
            .set(model, { h: 1 })
            .from(model, { v: 0, duration: 0.5, ease: 'none' }),
        takeout: () =>
          gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' }),
      }),
    });
    const tag = `from-takes-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    document.body.append(element);
    await element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await element.setActionsSchedule({ schedule });
    return async (ms: number) => {
      await element.goToTime({ timestamp: ms });
      return { ...model };
    };
  }

  test('every take in a schedule animates, not only the first', async () => {
    const at = await fromTakes([play(0), stop(1000), play(2000)]);
    close((await at(250)).v, 0.5);
    expect((await at(1800)).h).toBe(0);
    close((await at(2250)).v, 0.5);
    close((await at(3000)).v, 1);
    // And backwards.
    close((await at(250)).v, 0.5);
  });
});

describe('gsapSetup', () => {
  test('types a setup on its own, for an element and a class of your own', async () => {
    const descriptor = defineGraphic({
      id: 'shared',
      name: 'Shared',
      supportsNonRealTime: true,
      schema: gdd.object({ text: gdd.singleLine({ default: 'Hello' }) }),
    });
    const model = { v: 0, text: '' };
    // Typed for the descriptor without making an element: data.text is a
    // string here, and rest() takes tuples.
    const setup = gsapSetup(descriptor, () => ({
      render(data) {
        model.text = data.text.toUpperCase();
      },
      rest: () => [[model, { v: 0 }]],
      take: () => gsap.timeline().to(model, { v: 1, duration: 0.1 }),
    }));

    const Element = gsapElement(descriptor, { url: 'https://x/s.mjs', setup });
    const tag = `gsap-setup-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    document.body.append(element);
    const load = { renderType: 'realtime', renderCharacteristics: {} } as const;
    expect((await element.load(load))?.statusCode).toBe(200);
    expect(await element.playAction({ skipAnimation: true })).toMatchObject({
      statusCode: 200,
    });
    expect(model).toMatchObject({ v: 1, text: 'HELLO' });

    const controller = createGsapGraphic(
      document.createElement('div'),
      descriptor,
      { url: 'https://x/s.mjs', setup }
    );
    expect((await controller.load(load)).statusCode).toBe(200);
    await controller.updateAction({ data: { text: 'again' } });
    expect(model.text).toBe('AGAIN');
  });
});

describe('timelineHandle', () => {
  const frames = (n: number) =>
    new Promise((resolve) => setTimeout(resolve, n * 20));
  const children = () =>
    gsap.globalTimeline.getChildren(false, true, true).length;

  /**
   * GSAP's clock, as GSAP reads it: Date.now() in s since its start, which
   * lag smoothing, turned off, leaves alone. A manual tick() first, so the
   * last frame is now and what is made next starts at the root's time now;
   * the clock held across it and the read of its offset.
   * `seen` is what `read()` gives at every frame from here on, after GSAP
   * renders, with the frame's time: a test that checks those, and where a
   * timeline sits on the root, holds whenever the frames come, where one
   * that waits for wall time and looks fails when a loaded machine runs a
   * frame late.
   */
  function watch<T>(read: () => T) {
    const { tick, offset } = now.held(() => {
      gsap.ticker.tick();
      const tick = gsap.ticker.time;
      return { tick, offset: Date.now() - tick * 1000 };
    });
    const root = gsap.globalTimeline.time();
    const seen: Array<[time: number, value: T]> = [];
    const listener = (time: number) => void seen.push([time, read()]);
    gsap.ticker.add(listener);
    return {
      seen,
      /** GSAP's time now, between frames as well. */
      now: () => (Date.now() - offset) / 1000,
      /** The root timeline's time at GSAP's time `time`. */
      rootAt: (time: number) =>
        root + (time - tick) * gsap.globalTimeline.timeScale(),
      stop: () => gsap.ticker.remove(listener),
    };
  }
  /** From 0 at `from` to 1 at `from + length`, in s on GSAP's clock. */
  const ramp = (from: number, length: number) => (time: number) =>
    Math.min(1, Math.max(0, (time - from) / length));
  /**
   * How far off GSAP's clock a start or a frame may be, in s. The test and
   * timelineHandle read Date.now() a few statements apart (when it was
   * made, and the time timelineHandle moves the start from, read again
   * after the frame's), in whole ms, so up to 3 ms off; but a loaded
   * machine can stop the process between two reads until its next turn,
   * seen 6 to 10 ms with three processes to a core, and once 55 ms at a
   * load average of 8. 30 ms is room for three short waits; a fault is off
   * by a stall, a delay, or a speed, 125 ms or more. The stall tests hold
   * the clock across those reads (now.held()), so a wait moves nothing
   * there.
   */
  const slack = 0.03;
  /** A start where it should be on the root, within `slack`. */
  const expectNear = (actual: number, expected: number) =>
    expect(
      Math.abs(actual - expected),
      `${actual} for ${expected}`
    ).toBeLessThanOrEqual(slack);
  /** Every frame showed `curve` at its time, within `slack`; GSAP rounds. */
  const expectCurve = (
    seen: Array<[number, number]>,
    curve: (time: number) => number
  ) => {
    const rounding = 1e-6;
    for (const [time, v] of seen) {
      expect(v, `v at ${time}`).toBeGreaterThanOrEqual(
        curve(time - slack) - rounding
      );
      expect(v, `v at ${time}`).toBeLessThanOrEqual(
        curve(time + slack) + rounding
      );
    }
  };

  test('a timeline finished at once leaves nothing in GSAP', async () => {
    await frames(2);
    const before = children();
    for (let i = 0; i < 50; i++) {
      const timeline = gsap.timeline().to({ v: 0 }, { v: 1, duration: 1 });
      timelineHandle(timeline).finish();
    }
    await frames(3);
    expect(children()).toBe(before);
  });

  test('a timeline the graphic pauses stays paused', async () => {
    const timeline = gsap.timeline().to({ v: 0 }, { v: 1, duration: 1 });
    timelineHandle(timeline);
    timeline.pause();
    await frames(3);
    expect(timeline.paused()).toBe(true);
    timeline.kill();
  });

  test("a timeline's own delay is kept", async () => {
    const model = { v: 0 };
    const clock = watch(() => model.v);
    const made = clock.now();
    const timeline = gsap
      .timeline({ delay: 0.3 })
      .to(model, { v: 1, duration: 0.2, ease: 'none' });
    try {
      await timelineHandle(timeline).finished;
    } finally {
      clock.stop();
    }
    // Starts 0.3 s after it was made; 0 until then, 1 from 0.5 s.
    expectNear(timeline.startTime(), clock.rootAt(made) + 0.3);
    expectCurve(clock.seen, ramp(made + 0.3, 0.2));
    expect(model.v).toBe(1);
  });

  test('a start the graphic moves after the handover stays moved', async () => {
    const model = { v: 0 };
    const clock = watch(() => model.v);
    const made = clock.now();
    const timeline = gsap
      .timeline()
      .to(model, { v: 1, duration: 0.1, ease: 'none' });
    const handle = timelineHandle(timeline);
    timeline.startTime(timeline.startTime() + 0.4);
    // As GSAP keeps it, rounded.
    const start = timeline.startTime();
    try {
      await handle.finished;
    } finally {
      clock.stop();
    }
    // Not moved again on the frame after: 0 until 0.4 s.
    expect(timeline.startTime()).toBe(start);
    expectCurve(clock.seen, ramp(made + 0.4, 0.1));
  });

  test("GSAP's own speed is kept", async () => {
    const model = { v: 0 };
    gsap.globalTimeline.timeScale(0.5);
    // Settled first: GSAP realigns its root on the frame the speed changes.
    await frames(3);
    const clock = watch(() => model.v);
    try {
      const made = clock.now();
      const timeline = gsap
        .timeline()
        .to(model, { v: 1, duration: 0.2, ease: 'none' });
      await timelineHandle(timeline).finished;
      // 0.2 s at half speed: 0.4 s on GSAP's clock.
      expectCurve(clock.seen, ramp(made, 0.4));
      // And seen on the way, which a frame every few ms in 0.4 s is.
      expect(
        clock.seen.some(([time]) => time > made + 0.01 && time < made + 0.39)
      ).toBe(true);
    } finally {
      clock.stop();
      gsap.globalTimeline.timeScale(1);
    }
  });

  test('a loop made after the take, in the same task, starts where the take does (issue 1, item 109)', async () => {
    const clock = watch(() => 0);
    const animator = gsapAnimator({} as never);
    const take = gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.5 });
    const handle = animator.toHandle(take);
    // whileOnAir() takes 100 ms to build the loop.
    const until = Date.now() + 100;
    while (Date.now() < until);
    const loop = gsap
      .timeline({ repeat: -1 })
      .to({ v: 0 }, { v: 1, duration: 0.5 });
    animator.toHandle(loop, 'loop', handle);
    try {
      await frames(2);
    } finally {
      clock.stop();
      loop.kill();
    }
    expectNear(loop.startTime(), take.startTime());
    take.kill();
  });

  test("an in-place update's loop and in() start where the update renders, however long whileOnAir() takes (issue 1, item 126)", async () => {
    const descriptor = defineGraphic({
      id: 'update-loop',
      name: 'Update loop',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    });
    const clock = watch(() => 0);
    let rendered = NaN;
    let loop: gsap.core.Timeline | undefined;
    let into: gsap.core.Timeline | undefined;
    const controller = createGsapGraphic(
      document.createElement('div'),
      descriptor,
      {
        url: 'https://x/update-loop.mjs',
        setup: () => ({
          render(data) {
            if (data.text === 'B') rendered = clock.rootAt(clock.now());
          },
          whileOnAir(data) {
            loop?.kill();
            // On the update, whileOnAir() takes 100 ms to build the loop.
            if (data.text === 'B') {
              const until = Date.now() + 100;
              while (Date.now() < until);
            }
            loop = gsap
              .timeline({ repeat: -1 })
              .to({ v: 0 }, { v: 1, duration: 0.5 });
            return loop;
          },
          update: () => ({
            in: () => {
              into = gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.5 });
              return into;
            },
          }),
        }),
      }
    );
    try {
      await controller.load({
        renderType: 'realtime',
        renderCharacteristics: {},
      });
      await controller.playAction({});
      await controller.updateAction({ data: { text: 'B' } });
      await frames(2);
    } finally {
      clock.stop();
      loop?.kill();
      into?.kill();
    }
    expectNear(loop!.startTime(), rendered);
    expectNear(into!.startTime(), rendered);
  });

  test("several updates' onAir() timelines at once, with the loop kept: each starts where its update renders however long it takes to build, none cut by a later update, an endless one not finished by a skip, all killed at the takeout's end (issue 1, items 43 and 149)", async () => {
    const descriptor = defineGraphic({
      id: 'update-own',
      name: 'Update own',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    });
    const clock = watch(() => 0);
    const rendered: number[] = [];
    let loops = 0;
    let loop: gsap.core.Timeline | undefined;
    const own: gsap.core.Timeline[] = [];
    const into: gsap.core.Timeline[] = [];
    const controller = createGsapGraphic(
      document.createElement('div'),
      descriptor,
      {
        url: 'https://x/update-own.mjs',
        setup: () => ({
          render(data) {
            if (data.text !== 'A') rendered.push(clock.rootAt(clock.now()));
          },
          whileOnAir() {
            loops++;
            loop = gsap
              .timeline({ repeat: -1 })
              .to({ v: 0 }, { v: 1, duration: 0.5 });
            return loop;
          },
          takeout: () => gsap.timeline().to({ v: 1 }, { v: 0, duration: 0.2 }),
          update: () => ({
            whileOnAir: 'keep',
            onAir: () => {
              // The first update's onAir() takes 100 ms to build: it still
              // starts at the update's mark.
              if (own.length === 0) {
                const until = Date.now() + 100;
                while (Date.now() < until);
              }
              // The third, D's, skipped, repeats for ever: a skip leaves it
              // running (item 149).
              const made = gsap
                .timeline({ repeat: own.length === 2 ? -1 : 0 })
                .to({ v: 0 }, { v: 1, duration: 5, ease: 'none' });
              own.push(made);
              return made;
            },
            in: () => {
              const made = gsap
                .timeline()
                .to({ v: 0 }, { v: 1, duration: 0.1 });
              into.push(made);
              return made;
            },
          }),
        }),
      }
    );
    try {
      await controller.load({
        renderType: 'realtime',
        renderCharacteristics: {},
      });
      await controller.playAction({ skipAnimation: true });
      await controller.updateAction({ data: { text: 'B' } });
      await controller.updateAction({ data: { text: 'C' } });
      await controller.updateAction({
        data: { text: 'D' },
        skipAnimation: true,
      });
      await frames(2);
      expect(loops).toBe(1);
      expect(loop!.isActive()).toBe(true);
      expect(own).toHaveLength(3);
      own.forEach((made, i) => {
        expect(made.isActive(), `onAir ${i}`).toBe(true);
        expect(made.progress(), `onAir ${i}`).toBeLessThan(1);
        expectNear(made.startTime(), rendered[i]!);
      });
      // The in()s of the updates not skipped start there too (a skipped
      // one is finished, which moves it).
      expectNear(into[0]!.startTime(), rendered[0]!);
      expectNear(into[1]!.startTime(), rendered[1]!);
      await controller.stopAction({ skipAnimation: true });
      // Killed: off the root, and stopped where they were.
      const children = gsap.globalTimeline.getChildren(false, false, true);
      for (const made of [loop!, ...own]) {
        expect(children).not.toContain(made);
        expect(made.progress()).toBeLessThan(1);
      }
    } finally {
      clock.stop();
      loop?.kill();
      for (const made of [...own, ...into]) made.kill();
    }
  });

  // Issue 1, item 149: a skip finishes an update's onAir() that ends, as
  // it finishes in().
  test("skipAnimation draws a finite onAir() at its end right after the update answers, and the takeout's end still kills it", async () => {
    const descriptor = defineGraphic({
      id: 'update-own-skip',
      name: 'Update own, skipped',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    });
    const model = { glow: 0 };
    let own: gsap.core.Timeline | undefined;
    const controller = createGsapGraphic(
      document.createElement('div'),
      descriptor,
      {
        url: 'https://x/update-own-skip.mjs',
        setup: () => ({
          takeout: () => gsap.timeline().to({ v: 1 }, { v: 0, duration: 0.2 }),
          update: () => ({
            onAir: () =>
              (own = gsap
                .timeline()
                .to(model, { glow: 1, duration: 0.5, ease: 'none' })),
            in: () => gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.1 }),
          }),
        }),
      }
    );
    try {
      await controller.load({
        renderType: 'realtime',
        renderCharacteristics: {},
      });
      await controller.playAction({ skipAnimation: true });
      expect(
        await controller.updateAction({
          data: { text: 'B' },
          skipAnimation: true,
        })
      ).toEqual({ statusCode: 200 });
      expect(model.glow).toBe(1);
      expect(own!.progress()).toBe(1);
      await controller.stopAction({ skipAnimation: true });
      expect(gsap.globalTimeline.getChildren(false, false, true)).not.toContain(
        own
      );
    } finally {
      own?.kill();
    }
  });

  // Opus, round 1: a repeating child sped up is still endless.
  test('skipAnimation leaves an onAir() running whose repeating child is sped up', async () => {
    const descriptor = defineGraphic({
      id: 'update-own-skip-fast',
      name: 'Update own, skipped, sped up',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    });
    const model = { glow: 0 };
    let own: gsap.core.Timeline | undefined;
    const controller = createGsapGraphic(
      document.createElement('div'),
      descriptor,
      {
        url: 'https://x/update-own-skip-fast.mjs',
        setup: () => ({
          takeout: () => gsap.timeline().to({ v: 1 }, { v: 0, duration: 0.2 }),
          update: () => ({
            onAir: () =>
              (own = gsap.timeline().add(
                gsap
                  .to(model, {
                    glow: 1,
                    duration: 0.5,
                    repeat: -1,
                    yoyo: true,
                  })
                  .timeScale(2)
              )),
            in: () => gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.1 }),
          }),
        }),
      }
    );
    try {
      await controller.load({
        renderType: 'realtime',
        renderCharacteristics: {},
      });
      await controller.playAction({ skipAnimation: true });
      expect(
        await controller.updateAction({
          data: { text: 'B' },
          skipAnimation: true,
        })
      ).toEqual({ statusCode: 200 });
      expect(own!.totalProgress()).toBeLessThan(1);
      // Still moving.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(own!.isActive()).toBe(true);
      expect(model.glow).toBeGreaterThan(0);
      await controller.stopAction({ skipAnimation: true });
    } finally {
      own?.kill();
    }
  });

  test('a skip reads the onAir() timeline without its paused parent (issue 1, item 165)', () => {
    const model = { glow: 0 };
    const parent = gsap.timeline({ paused: true });
    const own = gsap.timeline().to(model, { glow: 1, duration: 1 });
    parent.add(own);
    try {
      const handle = timelineHandle(own);
      expect(handle.ends!()).toBe(true);
      handle.finish();
      expect(model.glow).toBe(1);
    } finally {
      parent.kill();
    }
  });

  test('a skip can reach the end before a callback speeds up a child (issue 1, item 165)', () => {
    const draw = (skip: boolean) => {
      const model = { glow: 0 };
      const child = gsap.to(model, { glow: 1, duration: 0.5 }).timeScale(0);
      const own = gsap
        .timeline()
        .to({ v: 0 }, { v: 1, duration: 1 })
        .add(child, 0)
        .call(
          () => {
            child.timeScale(1);
          },
          [],
          0.1
        );
      try {
        const handle = timelineHandle(own);
        if (skip) handle.finish();
        else {
          own.totalTime(0.1);
          own.totalTime(1);
        }
        return model.glow;
      } finally {
        own.kill();
      }
    };
    expect(draw(false)).toBe(1);
    expect(draw(true)).toBe(0);
  });

  // Opus, rounds 4 and 5: a timeline paused itself is resumed by its
  // handle and plays, so a skip draws its end, as it gets there without
  // one; with a child paused, the timeline still reaches its end and the
  // child stays where it is, so a skip draws that.
  for (const paused of ['a child', 'the timeline'] as const) {
    test(`skipAnimation and an onAir() with ${paused} paused`, async () => {
      const descriptor = defineGraphic({
        id: 'update-own-skip-paused',
        name: 'Update own, skipped, paused',
        schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
      });
      const model = { glow: 0 };
      let own: gsap.core.Timeline | undefined;
      const controller = createGsapGraphic(
        document.createElement('div'),
        descriptor,
        {
          url: 'https://x/update-own-skip-paused.mjs',
          setup: () => ({
            takeout: () =>
              gsap.timeline().to({ v: 1 }, { v: 0, duration: 0.2 }),
            update: () => ({
              onAir: () => {
                const tween = gsap.to(model, { glow: 1, duration: 0.5 });
                own = gsap.timeline().add(tween);
                if (paused === 'a child') tween.pause();
                else own.pause();
                return own;
              },
              in: () => gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.1 }),
            }),
          }),
        }
      );
      try {
        await controller.load({
          renderType: 'realtime',
          renderCharacteristics: {},
        });
        await controller.playAction({ skipAnimation: true });
        expect(
          await controller.updateAction({
            data: { text: 'B' },
            skipAnimation: true,
          })
        ).toEqual({ statusCode: 200 });
        // At its end; a child paused stays where it was.
        expect(own!.totalProgress()).toBe(1);
        expect(model.glow).toBe(paused === 'a child' ? 0 : 1);
        await controller.stopAction({ skipAnimation: true });
      } finally {
        own?.kill();
      }
    });
  }

  // Opus, rounds 3 and 5: a timeline held at timeScale(0) doesn't end by
  // itself, so a skip leaves it held; one with a child held so still
  // reaches its end, the child where it was, so a skip draws that.
  for (const held of ['the timeline', 'a child'] as const) {
    test(`skipAnimation and an onAir() held at timeScale(0) (${held})`, async () => {
      const descriptor = defineGraphic({
        id: 'update-own-skip-held',
        name: 'Update own, skipped, held',
        schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
      });
      const model = { glow: 0 };
      let own: gsap.core.Timeline | undefined;
      const controller = createGsapGraphic(
        document.createElement('div'),
        descriptor,
        {
          url: 'https://x/update-own-skip-held.mjs',
          setup: () => ({
            takeout: () =>
              gsap.timeline().to({ v: 1 }, { v: 0, duration: 0.2 }),
            update: () => ({
              onAir: () => {
                const tween = gsap.to(model, { glow: 1, duration: 0.5 });
                own = gsap.timeline().add(tween);
                if (held === 'the timeline') own.timeScale(0);
                else tween.timeScale(0);
                return own;
              },
              in: () => gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.1 }),
            }),
          }),
        }
      );
      try {
        await controller.load({
          renderType: 'realtime',
          renderCharacteristics: {},
        });
        await controller.playAction({ skipAnimation: true });
        expect(
          await controller.updateAction({
            data: { text: 'B' },
            skipAnimation: true,
          })
        ).toEqual({ statusCode: 200 });
        expect(own!.totalProgress()).toBe(held === 'the timeline' ? 0 : 1);
        expect(model.glow).toBe(0);
        await controller.stopAction({ skipAnimation: true });
      } finally {
        own?.kill();
      }
    });
  }

  /**
   * As watch(), with no ticker listener, which would keep GSAP's ticker
   * from going to sleep: the root's time at GSAP's time now, read from
   * Date.now() and a manual tick (which leaves a sleeping ticker asleep).
   */
  /**
   * Two GSAP frames from now, however late they come on a loaded machine:
   * the first moves a start handed over between frames (handleOf()).
   */
  const gsapFrames = async () => {
    const frame = gsap.ticker.frame;
    await expect
      .poll(() => gsap.ticker.frame, { interval: 10, timeout: 5000 })
      .toBeGreaterThanOrEqual(frame + 2);
  };
  const rootClock = () => {
    gsap.ticker.tick();
    const tick = gsap.ticker.time;
    const offset = Date.now() - tick * 1000;
    const root = gsap.globalTimeline.time();
    return () =>
      root +
      ((Date.now() - offset) / 1000 - tick) * gsap.globalTimeline.timeScale();
  };

  test('a mark made while the ticker sleeps: the loop and in() built after it start there (issue 1, item 126)', async () => {
    const rootNow = rootClock();
    gsap.ticker.sleep();
    const animator = gsapAnimator({} as never);
    const marked = rootNow();
    const mark = animator.startMark!();
    // whileOnAir() takes 120 ms.
    const until = Date.now() + 120;
    while (Date.now() < until);
    const loop = gsap
      .timeline({ repeat: -1 })
      .to({ v: 0 }, { v: 1, duration: 1 });
    animator.toHandle(loop, 'loop', mark);
    const into = gsap.timeline().to({ v: 0 }, { v: 1, duration: 1 });
    animator.toHandle(into, undefined, mark);
    try {
      await gsapFrames();
    } finally {
      loop.kill();
      into.kill();
    }
    expectNear(loop.startTime(), marked);
    expectNear(into.startTime(), marked);
  });

  test("an in-place update that adds a loop after GSAP's ticker went to sleep starts it and in() where the update renders (issue 1, item 126)", async () => {
    gsap.config({ autoSleep: 1 });
    // The next check for sleep was booked up to 120 frames ahead, which can
    // take seconds on a slow ticker: manual ticks pass it, and every frame
    // checks from then on. fps() puts the next frame's deadline back, which
    // the ticks moved over a second ahead: until then an awake ticker draws
    // no frame either.
    for (let i = 0; i < 300; i++) gsap.ticker.tick();
    gsap.ticker.fps(240);
    const requests = vi.spyOn(globalThis, 'requestAnimationFrame');
    const rootNow = rootClock();
    const descriptor = defineGraphic({
      id: 'update-asleep',
      name: 'Update asleep',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    });
    let rendered = NaN;
    let loop: gsap.core.Timeline | undefined;
    let into: gsap.core.Timeline | undefined;
    const controller = createGsapGraphic(
      document.createElement('div'),
      descriptor,
      {
        url: 'https://x/update-asleep.mjs',
        setup: () => ({
          render(data) {
            if (data.text === 'B') rendered = rootNow();
          },
          // No take, and a loop only for B, so nothing keeps the ticker
          // awake before the update.
          whileOnAir(data) {
            if (data.text !== 'B') return undefined;
            const until = Date.now() + 120;
            while (Date.now() < until);
            loop = gsap
              .timeline({ repeat: -1 })
              .to({ v: 0 }, { v: 1, duration: 1 });
            return loop;
          },
          update: () => ({
            in: () => {
              into = gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.5 });
              return into;
            },
          }),
        }),
      }
    );
    try {
      await controller.load({
        renderType: 'realtime',
        renderCharacteristics: {},
      });
      await controller.playAction({});
      // Asleep, by itself: no new frame in 15 reads in a row. Reads, not a
      // time: after a stall a timer can run before the frame that is due.
      let idle = NaN;
      let still = 0;
      await expect
        .poll(
          () => {
            still = gsap.ticker.frame === idle ? still + 1 : 0;
            idle = gsap.ticker.frame;
            return still;
          },
          { interval: 10, timeout: 5000 }
        )
        .toBeGreaterThanOrEqual(15);
      // And it stays so, with no frame requested: an awake ticker requests
      // one after another, also while none is due.
      expect(requests).toHaveBeenCalled();
      requests.mockClear();
      await new Promise((r) => setTimeout(r, 150));
      expect(gsap.ticker.frame).toBe(idle);
      expect(requests).not.toHaveBeenCalled();
      await controller.updateAction({ data: { text: 'B' } });
      await gsapFrames();
    } finally {
      await controller.dispose();
      loop?.kill();
      into?.kill();
      requests.mockRestore();
      gsap.config({ autoSleep: 120 });
    }
    expectNear(loop!.startTime(), rendered);
    expectNear(into!.startTime(), rendered);
  });

  test('a take made while the ticker sleeps wakes it, and the loop after it starts where it does (issue 1, item 109)', async () => {
    const rootNow = rootClock();
    gsap.ticker.sleep();
    const animator = gsapAnimator({} as never);
    const made = rootNow();
    const take = gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.5 });
    const handle = animator.toHandle(take);
    const until = Date.now() + 100;
    while (Date.now() < until);
    const loop = gsap
      .timeline({ repeat: -1 })
      .to({ v: 0 }, { v: 1, duration: 0.5 });
    animator.toHandle(loop, 'loop', handle);
    try {
      await gsapFrames();
    } finally {
      loop.kill();
      take.kill();
    }
    expectNear(take.startTime(), made);
    expectNear(loop.startTime(), take.startTime());
  });

  test('a mark holds when building the loop would wake a sleeping ticker twice (issue 1, item 126)', async () => {
    const busy = (ms: number) => {
      const until = Date.now() + ms;
      while (Date.now() < until);
    };
    gsap.config({ autoSleep: 1 });
    // A frame that checks for sleep comes every frame then; manual ticks
    // reach the next one, and fps() puts the next frame's deadline back.
    for (let i = 0; i < 300; i++) gsap.ticker.tick();
    gsap.ticker.fps(240);
    gsap.ticker.sleep();
    const animator = gsapAnimator({} as never);
    const marked = gsap.globalTimeline.time();
    const mark = animator.startMark!();
    busy(120);
    // Without the ticker kept awake from the mark: building the timeline
    // wakes it, before the timeline is on the root, and that frame finds
    // the root empty and puts it to sleep again; its first tween, 20 ms
    // later, wakes it once more, and that frame draws the timeline part
    // way before its handle is made.
    const loop = gsap.timeline({ repeat: -1 });
    busy(20);
    loop.to({ v: 0 }, { v: 1, duration: 1, ease: 'none' });
    animator.toHandle(loop, 'loop', mark);
    const into = gsap.timeline().to({ v: 0 }, { v: 1, duration: 1 });
    animator.toHandle(into, undefined, mark);
    try {
      await gsapFrames();
    } finally {
      loop.kill();
      into.kill();
      gsap.config({ autoSleep: 120 });
      gsap.ticker.fps(240);
    }
    expectNear(loop.startTime(), marked);
    expectNear(into.startTime(), marked);
  });

  /**
   * Issue 1, item 137: GSAP's ticker asleep (`autoSleep: 1`, the setup of
   * item 126's "a mark holds" test) for 120 ms, so a wake runs a frame at
   * once. A take hook builds a repeating timeline, which wakes it, then
   * adds the first tween 20 ms later, which wakes it again; that frame
   * drew the take 20 ms in before its handle was made, so it was not
   * moved, and the loop, placed at that frame's time, started 20 ms after
   * the take. A plain timeline was never drawn part way: the control.
   * The animator is woken before the take is built (beforeBuild()), so no
   * frame runs while it is built.
   */
  const asleep = () => {
    gsap.config({ autoSleep: 1 });
    for (let i = 0; i < 300; i++) gsap.ticker.tick();
    gsap.ticker.fps(240);
    gsap.ticker.sleep();
    busy137(120);
  };
  const busy137 = (ms: number) => {
    const until = Date.now() + ms;
    while (Date.now() < until);
  };
  for (const repeating of [true, false]) {
    test(`a ${repeating ? 'repeating' : 'plain'} take built while the ticker sleeps is handed over at its start, and the loop starts with it (issue 1, item 137)`, async () => {
      asleep();
      const animator = gsapAnimator({} as never);
      animator.beforeBuild?.();
      const frame = gsap.ticker.frame;
      const take = gsap.timeline(repeating ? { repeat: -1 } : {});
      busy137(20);
      take.to({ v: 0 }, { v: 1, duration: 1, ease: 'none' });
      const frames = gsap.ticker.frame - frame;
      const handedAt = take.totalTime();
      const handle = animator.toHandle(take);
      busy137(100);
      const loop = gsap
        .timeline({ repeat: -1 })
        .to({ v: 0 }, { v: 1, duration: 1, ease: 'none' });
      animator.toHandle(loop, 'loop', handle);
      try {
        await gsapFrames();
      } finally {
        take.kill();
        loop.kill();
        gsap.config({ autoSleep: 120 });
        gsap.ticker.fps(240);
      }
      // The control: a plain take wakes the ticker twice too, but neither
      // frame draws it, on 3e1f6b1 as well.
      if (repeating) {
        expect(frames, 'frames while the take was built').toBe(0);
      }
      expect(handedAt).toBe(0);
      expect(Math.abs(loop.startTime() - take.startTime())).toBeLessThan(0.005);
    });
  }

  test('a repeating take built while the ticker sleeps, through the controller: handed over at its start, the loop with it (issue 1, item 137)', async () => {
    const descriptor = defineGraphic({
      id: 'take-asleep',
      name: 'Take asleep',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    });
    let take: gsap.core.Timeline | undefined;
    let loop: gsap.core.Timeline | undefined;
    let handedAt = NaN;
    let frames = NaN;
    let starts = [NaN, NaN];
    const controller = createGsapGraphic(
      document.createElement('div'),
      descriptor,
      {
        url: 'https://x/take-asleep.mjs',
        setup: () => ({
          render() {},
          take: () => {
            const frame = gsap.ticker.frame;
            take = gsap.timeline({ repeat: -1 });
            busy137(20);
            take.to({ v: 0 }, { v: 1, duration: 1, ease: 'none' });
            frames = gsap.ticker.frame - frame;
            handedAt = take.totalTime();
            return take;
          },
          whileOnAir: () => {
            busy137(100);
            loop = gsap
              .timeline({ repeat: -1 })
              .to({ v: 0 }, { v: 1, duration: 1, ease: 'none' });
            return loop;
          },
        }),
      }
    );
    try {
      await controller.load({
        renderType: 'realtime',
        renderCharacteristics: {},
      });
      asleep();
      void controller.playAction({});
      await gsapFrames();
      // Read before dispose() kills them.
      starts = [take!.startTime(), loop!.startTime()];
    } finally {
      await controller.dispose();
      take?.kill();
      loop?.kill();
      gsap.config({ autoSleep: 120 });
      gsap.ticker.fps(240);
    }
    expect(frames, 'frames while the take was built').toBe(0);
    expect(handedAt).toBe(0);
    expect(Math.abs(starts[1]! - starts[0]!)).toBeLessThan(0.005);
  });

  /**
   * Issue 1, item 137, round 2 (Opus): the same cut for every other hook
   * that builds an animation the action plays, with the ticker asleep
   * after a play: a step, a stop's takeout, a custom action, an in-place
   * update's out(), and a retake's take (an update with no update hook).
   * Each builds a repeating timeline over 20 ms, as the take above.
   */
  type Built137 = { frames: number; handedAt: number; tl: gsap.core.Timeline };
  const repeating137 = (into: Built137[]) => {
    const frame = gsap.ticker.frame;
    const tl = gsap.timeline({ repeat: -1 });
    busy137(20);
    tl.to({ v: 0 }, { v: 1, duration: 1, ease: 'none' });
    into.push({
      frames: gsap.ticker.frame - frame,
      handedAt: tl.totalTime(),
      tl,
    });
    return tl;
  };
  const short137 = () => gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.05 });
  for (const which of [
    'a step',
    'a takeout',
    'a custom action',
    "an update's out()",
    "a retake's take",
    "a retake's takeout",
  ] as const) {
    test(`${which} built while the ticker sleeps is handed over at its start (issue 1, item 137)`, async () => {
      const built: Built137[] = [];
      const descriptor = defineGraphic({
        id: 'build-asleep',
        name: 'Build asleep',
        stepCount: which === 'a step' ? 2 : 1,
        schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
        ...(which === 'a custom action'
          ? { customActions: [{ id: 'go', name: 'Go', schema: null }] }
          : {}),
      });
      // The take built at the play is a short one, except for the retake,
      // whose second take is the one checked.
      let takes = 0;
      const controller = createGsapGraphic(
        document.createElement('div'),
        descriptor,
        {
          url: 'https://x/build-asleep.mjs',
          setup: () => ({
            render() {},
            take: () =>
              which === "a retake's take" && takes++ > 0
                ? repeating137(built)
                : short137(),
            ...(which === 'a step' ? { step: () => repeating137(built) } : {}),
            ...(which === 'a takeout' || which === "a retake's takeout"
              ? { takeout: () => repeating137(built) }
              : {}),
            ...(which === 'a custom action'
              ? { actions: { go: () => repeating137(built) } }
              : {}),
            ...(which === "an update's out()"
              ? {
                  update: () => ({
                    out: () => repeating137(built),
                    in: () => short137(),
                  }),
                }
              : {}),
          }),
        }
      );
      try {
        await controller.load({
          renderType: 'realtime',
          renderCharacteristics: {},
        });
        await controller.playAction({ skipAnimation: true });
        asleep();
        if (which === 'a step') void controller.playAction({});
        else if (which === 'a takeout') void controller.stopAction({});
        else if (which === 'a custom action') {
          void controller.customAction({ id: 'go', payload: null } as never);
        } else void controller.updateAction({ data: { text: 'B' } });
        await gsapFrames();
      } finally {
        await controller.dispose();
        for (const b of built) b.tl.kill();
        gsap.config({ autoSleep: 120 });
        gsap.ticker.fps(240);
      }
      expect(built.length).toBe(1);
      expect(built[0]!.frames, 'frames while it was built').toBe(0);
      expect(built[0]!.handedAt).toBe(0);
    });
  }

  /**
   * Issue 1, item 137, round 3 (Sol): a play, or a retake after the old
   * loop ended, with no take hook (or one that builds nothing) and a
   * whileOnAir() loop: the loop is the first thing the action builds, and
   * is woken for. A graphic with neither adds no wake.
   */
  for (const retake of [false, true]) {
    for (const emptyTake of [false, true]) {
      test(`a loop built while the ticker sleeps, on a ${retake ? 'retake' : 'play'} with ${emptyTake ? 'a take hook that builds nothing' : 'no take hook'}, is handed over at its start (issue 1, item 137)`, async () => {
        const built: Built137[] = [];
        let loops = 0;
        const descriptor = defineGraphic({
          id: 'loop-asleep',
          name: 'Loop asleep',
          schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
        });
        const controller = createGsapGraphic(
          document.createElement('div'),
          descriptor,
          {
            url: 'https://x/loop-asleep.mjs',
            setup: () => ({
              render() {},
              ...(emptyTake ? { take: () => undefined } : {}),
              whileOnAir: () =>
                retake && loops++ === 0
                  ? gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.01 })
                  : repeating137(built),
            }),
          }
        );
        try {
          await controller.load({
            renderType: 'realtime',
            renderCharacteristics: {},
          });
          if (retake) {
            await controller.playAction({});
            // The old loop of 10 ms ends.
            await new Promise((resolve) => setTimeout(resolve, 80));
          }
          asleep();
          const action = retake
            ? controller.updateAction({ data: { text: 'B' } })
            : controller.playAction({});
          expect(await action).toMatchObject({ statusCode: 200 });
        } finally {
          await controller.dispose();
          for (const b of built) b.tl.kill();
          gsap.config({ autoSleep: 120 });
          gsap.ticker.fps(240);
        }
        expect(built.length).toBe(1);
        expect(built[0]!.frames, 'frames while it was built').toBe(0);
        expect(built[0]!.handedAt).toBe(0);
      });
    }
  }

  test('a play with no take and no loop adds no wake (issue 1, item 137)', async () => {
    const descriptor = defineGraphic({
      id: 'nothing-asleep',
      name: 'Nothing asleep',
      schema: gdd.object({}),
    });
    const controller = createGsapGraphic(
      document.createElement('div'),
      descriptor,
      { url: 'https://x/nothing-asleep.mjs', setup: () => ({ render() {} }) }
    );
    let frames = NaN;
    try {
      await controller.load({
        renderType: 'realtime',
        renderCharacteristics: {},
      });
      asleep();
      const frame = gsap.ticker.frame;
      await controller.playAction({});
      frames = gsap.ticker.frame - frame;
    } finally {
      await controller.dispose();
      gsap.config({ autoSleep: 120 });
      gsap.ticker.fps(240);
    }
    expect(frames).toBe(0);
  });

  test('a loop made after a take handed over part way starts where the take went on from (issue 1, item 109)', async () => {
    const animator = gsapAnimator({} as never);
    // Kept paused part way, as a hook may hand back a timeline it made
    // before.
    const take = gsap
      .timeline({ paused: true })
      .to({ v: 0 }, { v: 1, duration: 1, ease: 'none' })
      .totalTime(0.25);
    const clock = watch(() => 0);
    // The take hook takes 100 ms after the last frame, and whileOnAir()
    // 100 ms more to build the loop.
    let until = Date.now() + 100;
    while (Date.now() < until);
    const handle = animator.toHandle(take);
    until = Date.now() + 100;
    while (Date.now() < until);
    const loop = gsap
      .timeline({ repeat: -1 })
      .to({ v: 0 }, { v: 1, duration: 1, ease: 'none' });
    animator.toHandle(loop, 'loop', handle);
    try {
      await frames(2);
    } finally {
      clock.stop();
      loop.kill();
      take.kill();
    }
    // Where the take went on from, 0.25 s into it; read from the take, as
    // GSAP moves every start on its root when one would go below 0.
    expectNear(loop.startTime(), take.startTime() + 0.25);
  });

  test('a handover from a ticker listener does not run it twice', async () => {
    let calls = 0;
    let first = true;
    const listener = () => {
      calls++;
      if (!first) return;
      first = false;
      timelineHandle(gsap.timeline().to({ v: 0 }, { v: 1, duration: 0.1 }));
    };
    // Read first: adding to a sleeping ticker wakes it and ticks once.
    const frame0 = gsap.ticker.frame;
    gsap.ticker.add(listener);
    await frames(5);
    gsap.ticker.remove(listener);
    expect(calls).toBe(gsap.ticker.frame - frame0);
  });

  describe('after a stall', () => {
    // GSAP's ticker kept awake (a sleeping one wakes with a fresh clock),
    // then the main thread blocked, as a busy renderer's can be, before the
    // handover. Plain GSAP would cut the 250 ms from the timeline. The
    // stall is real time, as it is the point; what follows is read from
    // GSAP's clock (see watch()), as a frame a loaded machine runs late
    // would push an end timed in wall time out of any window. The timeline
    // is made and handed over at one moment, and the frame that moves its
    // start is ticked by hand at another (now.held()), so a loaded machine
    // stopping the process between two reads of the clock moves nothing
    // (issue 1, item 138).
    const stalled = async (
      vars: gsap.TimelineVars,
      duration: number,
      stall: { before: number; after: number }
    ) => {
      const awake = gsap.to({ v: 0 }, { v: 1, duration: 100 });
      await frames(5);
      const model = { v: 0 };
      const clock = watch(() => model.v);
      const busy = (ms: number) => {
        const until = Date.now() + ms;
        while (Date.now() < until) {
          // Busy.
        }
      };
      busy(stall.before);
      const { made, timeline, handle } = now.held(() => {
        const made = clock.now();
        const timeline = gsap
          .timeline(vars)
          .to(model, { v: 1, duration, ease: 'none' });
        return { made, timeline, handle: timelineHandle(timeline) };
      });
      try {
        busy(stall.after);
        // The adapter adds its listener from a microtask; then the next
        // frame, by hand: GSAP's time and the adapter's Date.now() agree.
        await Promise.resolve();
        now.held(() => gsap.ticker.tick());
        await handle.finished;
      } finally {
        awake.kill();
        clock.stop();
      }
      return { made, timeline, clock };
    };

    test('the stall is not cut from the timeline', async () => {
      const { made, timeline, clock } = await stalled({}, 0.3, {
        before: 250,
        after: 0,
      });
      // Starts when it was made, not at the frame 250 ms before.
      expectNear(timeline.startTime(), clock.rootAt(made));
      expectCurve(clock.seen, ramp(made, 0.3));
    });

    test('nor from its delay', async () => {
      const { made, timeline, clock } = await stalled({ delay: 0.3 }, 0.2, {
        before: 250,
        after: 0,
      });
      expectNear(timeline.startTime(), clock.rootAt(made) + 0.3);
      expectCurve(clock.seen, ramp(made + 0.3, 0.2));
    });

    test('a stall after the handover is not added', async () => {
      // The correction counts from when the timeline was made, so time
      // spent after it, before the next frame, is not added on top.
      const { made, timeline, clock } = await stalled({}, 0.3, {
        before: 0,
        after: 300,
      });
      // With the stall added, it would start 0.3 s later.
      expectNear(timeline.startTime(), clock.rootAt(made));
      expectCurve(clock.seen, ramp(made, 0.3));
    });

    test('never moves a start earlier, with lag smoothing turned back on', async () => {
      // With lag smoothing, GSAP's clock moves 33 ms after a long stall, so
      // the difference goes below 0; clamped, the start stays.
      const awake = gsap.to({ v: 0 }, { v: 1, duration: 100 });
      gsap.ticker.lagSmoothing(500, 33);
      try {
        await frames(5);
        const model = { v: 0 };
        timelineHandle(
          gsap.timeline().to(model, { v: 1, duration: 1, ease: 'none' })
        );
        await Promise.resolve();
        const until = Date.now() + 700;
        while (Date.now() < until) {
          // Busy, past lag smoothing's threshold.
        }
        await frames(2);
        expect(model.v).toBeLessThan(0.3);
      } finally {
        gsap.ticker.lagSmoothing(0);
        awake.kill();
      }
    });

    test('at the speed GSAP runs at', async () => {
      gsap.globalTimeline.timeScale(0.5);
      try {
        await frames(3);
        const { made, timeline, clock } = await stalled({}, 0.2, {
          before: 250,
          after: 0,
        });
        // The stall moved the start at the root's speed too: 0.2 s at half
        // speed, from when it was made.
        expectNear(timeline.startTime(), clock.rootAt(made));
        expectCurve(clock.seen, ramp(made, 0.4));
      } finally {
        gsap.globalTimeline.timeScale(1);
      }
    });

    test('none while GSAP is paused, whose clock stands still', async () => {
      // gsap.globalTimeline.pause() leaves its timeScale() at 1: a stall
      // added at that speed would start the timeline that much late once
      // GSAP resumes. Its clock did not move, so it starts where it stood.
      const awake = gsap.to({ v: 0 }, { v: 1, duration: 100 });
      await frames(5);
      const model = { v: 0 };
      gsap.globalTimeline.pause();
      try {
        const until = Date.now() + 250;
        while (Date.now() < until) {
          // Busy.
        }
        const root = gsap.globalTimeline.time();
        const timeline = gsap
          .timeline()
          .to(model, { v: 1, duration: 0.3, ease: 'none' });
        timelineHandle(timeline);
        await frames(3);
        expectNear(timeline.startTime(), root);
      } finally {
        gsap.globalTimeline.resume();
        awake.kill();
      }
    });
  });

  test('a cancelled timeline stays cancelled', async () => {
    const model = { v: 0 };
    const timeline = gsap.timeline().to(model, { v: 1, duration: 0.2 });
    timelineHandle(timeline).cancel!();
    await frames(5);
    expect(timeline.parent).toBeFalsy();
    expect(model.v).toBe(0);
  });
});

describe("an update's onAir() timeline is kept until the takeout's end (issue 1, item 43)", () => {
  test('no handle has holds(), one returned killed or completed included: the controller keeps them all, and its cancel kills', () => {
    const live = gsap.timeline().to({ v: 0 }, { v: 1, duration: 10 });
    const killed = gsap.timeline().to({ v: 0 }, { v: 1, duration: 10 });
    killed.kill();
    const completed = gsap
      .timeline()
      .to({ v: 0 }, { v: 1, duration: 10 })
      .totalProgress(1);
    for (const timeline of [live, killed, completed]) {
      const handle = timelineHandle(timeline);
      expect(handle.holds).toBeUndefined();
      const kills = vi.spyOn(timeline, 'kill');
      handle.cancel!();
      expect(kills).toHaveBeenCalledTimes(1);
    }
  });

  /**
   * A graphic whose first update's onAir() returns a 30 ms timeline that
   * `played` may play again later, and whose second update (if any) only
   * plays it again. The rest state puts `model.x` at 0.
   */
  async function playedAgain(
    played: (own: gsap.core.Timeline) => void,
    second: boolean
  ) {
    const descriptor = defineGraphic({
      id: 'own-again',
      name: 'Own again',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    });
    const model = { x: 0 };
    let own!: gsap.core.Timeline;
    const controller = createGsapGraphic(
      document.createElement('div'),
      descriptor,
      {
        url: 'https://x/own-again.mjs',
        setup: () => ({
          rest: () => [[model, { x: 0 }]],
          update: (_prev, next) => ({
            whileOnAir: 'keep',
            onAir: () => {
              if (next.text !== 'first') {
                own.duration(10).restart();
                return undefined;
              }
              own = gsap
                .timeline()
                .to(model, { x: 100, duration: 0.03, ease: 'none' });
              played(own);
              return own;
            },
          }),
        }),
      }
    );
    try {
      await controller.load({
        renderType: 'realtime',
        renderCharacteristics: {},
      });
      await controller.playAction({});
      await controller.updateAction({ data: { text: 'first' } });
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (second) await controller.updateAction({ data: { text: 'second' } });
      // Playing again (slowed down, by duration(10)) before the takeout:
      // the graphic's own code resumes it a while after its end, and after
      // a stall the wait above can be over before the frame that ends it.
      await expect
        .poll(() => own.timeScale(), { interval: 10, timeout: 5000 })
        .toBeLessThan(1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const kills = vi.spyOn(own, 'kill');
      await controller.stopAction({ skipAnimation: true });
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { kills: kills.mock.calls.length, x: model.x };
    } finally {
      own?.kill();
      await controller.dispose();
    }
  }

  test('one paused at its end and resumed later by its own code is killed at the takeout’s end, and moves nothing after', async () => {
    const result = await playedAgain((own) => {
      void own.then(() => {
        own.pause(0.01);
        setTimeout(() => own.duration(10).resume(), 20);
      });
    }, false);
    expect(result).toEqual({ kills: 1, x: 0 });
  });

  test('one returned completed and restarted by a later update is killed at the takeout’s end, and moves nothing after', async () => {
    const result = await playedAgain((own) => void own.totalProgress(1), true);
    expect(result).toEqual({ kills: 1, x: 0 });
  });

  test('one returned killed and restarted by a later update is killed at the takeout’s end, and moves nothing after', async () => {
    const result = await playedAgain((own) => void own.kill(), true);
    expect(result).toEqual({ kills: 1, x: 0 });
  });

  test('one ended and restarted by a later update is killed at the takeout’s end, and moves nothing after', async () => {
    const result = await playedAgain(() => {}, true);
    expect(result).toEqual({ kills: 1, x: 0 });
  });
});

describe('a reversed timeline', () => {
  /** A take that plays `v` from 1 back to 0, as `reverse()` from its end. */
  async function reversed(renderType: 'realtime' | 'non-realtime') {
    const descriptor = defineGraphic({
      id: 'gsap-reversed',
      name: 'Reversed',
      schema: gdd.object({}),
      supportsNonRealTime: true,
    });
    const model = { v: 0.5 };
    const Element = gsapElement(descriptor, {
      url: 'https://x/r.mjs',
      setup: () => ({
        rest: () => [[model, { v: 0.5 }]],
        take: () =>
          gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' })
            .reverse(0),
      }),
    });
    const tag = `gsap-reversed-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    document.body.append(element);
    await element.load({ renderType, renderCharacteristics: {} });
    return { element, model };
  }

  test('skipAnimation ends it at its start, where it ends live', async () => {
    const { element, model } = await reversed('realtime');
    await element.playAction({ skipAnimation: true });
    close(model.v, 0);
  });

  test('non-real time plays it back, for its length', async () => {
    const { element, model } = await reversed('non-realtime');
    await element.setActionsSchedule({ schedule: [play(0)] });
    await element.goToTime({ timestamp: 100 });
    close(model.v, 0.75);
    await element.goToTime({ timestamp: 300 });
    close(model.v, 0.25);
    await element.goToTime({ timestamp: 1000 });
    close(model.v, 0);
  });
});

test('a function-based value reads the frame of its first draw (issue 1, item 175)', () => {
  const draw = (first: number) => {
    const model = { value: 0, copy: 0 };
    const part = timelineParts.build(
      gsap
        .timeline()
        .to(model, { value: 1, duration: 0.5, ease: 'none' })
        .to(model, { copy: () => model.value, duration: 0.25 }, 0.25)
    );
    try {
      timelineParts.place(part, first);
      timelineParts.place(part, 500);
      return model.copy;
    } finally {
      timelineParts.revert(part);
    }
  };
  expect(draw(500)).toBe(1);
  expect(draw(400)).toBe(0.8);
});

describe('the replay of a kept timeline of no length', () => {
  test('returned paused again after a revert, it is not read as killed, and draws as before', () => {
    const model = { v: 0 };
    const kept = gsap.timeline({ paused: true }).set(model, { v: 1 });
    expect(timelineParts.build(kept)).toBe(kept);
    timelineParts.toEnd(kept);
    expect(model.v).toBe(1);
    // The planning pass ends: revert() kills it, and it leaves the root.
    timelineParts.revert(kept);
    expect(model.v).toBe(0);
    expect(kept.parent).toBeNull();
    // The next pass's hook returns it as it is: it stays paused, of no
    // length, so off the root.
    expect(timelineParts.build(kept)).toBe(kept);
    timelineParts.toEnd(kept);
    expect(model.v).toBe(1);
    expect(kept.parent).toBeNull();
    // A later part moves what it set; a later hook returns it again. It has
    // ended, and the graphic did not kill it: the part itself, at once,
    // drawing nothing more, as an empty timeline would.
    model.v = 0.5;
    expect(timelineParts.build(kept)).toBe(kept);
    expect(timelineParts.length(kept)).toBe(0);
    timelineParts.place(kept, 0);
    timelineParts.toEnd(kept);
    expect(model.v).toBe(0.5);
  });
});

describe('gsapElement, the rest state at load', () => {
  test.each(['realtime', 'non-realtime'] as const)(
    'build() and prepare() see the elements at rest (%s)',
    async (renderType) => {
      const descriptor = defineGraphic({
        id: 'gsap-rest',
        name: 'GSAP rest',
        supportsNonRealTime: true,
        schema: gdd.object({}),
      });
      const seen: string[] = [];
      const Element = gsapElement(descriptor, {
        url: 'https://renderer.example/gsap-rest.mjs',
        setup(graphic) {
          // Shown, as the stylesheet would show it, until rest() applies.
          const box = document.createElement('div');
          box.style.opacity = '1';
          graphic.stage.append(box);
          return {
            rest: () => [[box, { opacity: 0 }]],
            build: () => void seen.push(`build ${box.style.opacity}`),
            prepare: () => void seen.push(`prepare ${box.style.opacity}`),
            take: () => gsap.timeline().to(box, { opacity: 1, duration: 0.5 }),
          };
        },
      });
      const tag = `gsap-rest-${Math.random().toString(36).slice(2)}`;
      customElements.define(
        tag,
        class extends (Element as unknown as CustomElementConstructor) {}
      );
      const element = document.createElement(tag) as InstanceType<
        typeof Element
      >;
      document.body.append(element);
      try {
        await element.load({ renderType, renderCharacteristics: {} });
        expect(seen).toEqual(['build 0', 'prepare 0']);
      } finally {
        await element.dispose({});
      }
    }
  );
});

describe('gsapElement, the rest state after an update off air', () => {
  test.each(['realtime', 'non-realtime'] as const)(
    'an element render() makes anew gets its rest styles (%s)',
    async (renderType) => {
      const descriptor = defineGraphic({
        id: 'gsap-rest-update',
        name: 'GSAP rest after an update',
        supportsNonRealTime: true,
        schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
      });
      let stage!: HTMLElement;
      const Element = gsapElement(descriptor, {
        url: 'https://renderer.example/gsap-rest-update.mjs',
        setup(graphic) {
          stage = graphic.stage;
          const dots = () => graphic.stage.querySelectorAll('.dot');
          return {
            rest: () => [[dots(), { opacity: 0 }]],
            // A new element for every render.
            render(data) {
              graphic.stage.innerHTML = `<span class="dot">${data.text}</span>`;
            },
            take: () =>
              gsap.timeline().to(dots(), { opacity: 1, duration: 0.5 }),
          };
        },
      });
      const tag = `gsap-rest-update-${Math.random().toString(36).slice(2)}`;
      customElements.define(
        tag,
        class extends (Element as unknown as CustomElementConstructor) {}
      );
      const element = document.createElement(tag) as InstanceType<
        typeof Element
      >;
      document.body.append(element);
      const dot = () => stage.querySelector<HTMLElement>('.dot')!;
      try {
        await element.load({ renderType, renderCharacteristics: {} });
        if (renderType === 'realtime') {
          await element.updateAction({ data: { text: 'B' } });
        } else {
          await element.setActionsSchedule({
            schedule: [update(1000, { text: 'B' })],
          });
          await element.goToTime({ timestamp: 1500 });
        }
        expect(dot().textContent).toBe('B');
        expect(dot().style.opacity).toBe('0');
      } finally {
        await element.dispose({});
      }
    }
  );
});

describe('gsapElement, rest() naming what render() makes', () => {
  // rest() first runs right after setup(), before any render: what it names
  // is not there yet, and is skipped without GSAP's warning.
  test.each([
    ['one element', (stage: HTMLElement) => stage.querySelector('.title')],
    ['a list', (stage: HTMLElement) => stage.querySelectorAll('.title')],
    ['an array', (stage: HTMLElement) => [stage.querySelector('.title')]],
  ] as const)('%s: no warning at load', async (_name, pick) => {
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const descriptor = defineGraphic({
      id: 'gsap-rest-later',
      name: 'GSAP rest later',
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    });
    let stage!: HTMLElement;
    const Element = gsapElement(descriptor, {
      url: 'https://renderer.example/gsap-rest-later.mjs',
      setup: (g) => {
        stage = g.stage;
        return {
          render(data) {
            g.stage.innerHTML = `<p class="title">${data.text}</p>`;
          },
          rest: () => [[pick(g.stage), { opacity: 0 }]],
        };
      },
    });
    const tag = `gsap-rest-later-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    document.body.append(element);
    try {
      expect(
        await element.load({
          renderType: 'realtime',
          renderCharacteristics: {},
        })
      ).toMatchObject({ statusCode: 200 });
      expect(warnings).not.toHaveBeenCalled();
      // At rest after the load's render, which made it.
      expect(stage.querySelector<HTMLElement>('.title')!.style.opacity).toBe(
        '0'
      );
    } finally {
      await element.dispose({});
      warnings.mockRestore();
    }
  });
});

describe('gsapElement, the rest state after an update off air, over a custom action', () => {
  // The rest state writes over what an off-air custom action left on what
  // it names (Animator.restAfterOffAirRender): off air is at rest.
  for (const own of [false, true]) {
    test.each(['realtime', 'non-realtime'] as const)(
      `${own ? 'a reset() hook' : 'rest()'} writes over it (%s)`,
      async (renderType) => {
        const descriptor = defineGraphic({
          id: 'gsap-rest-custom',
          name: 'GSAP rest over a custom action',
          supportsNonRealTime: true,
          schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
          customActions: [{ id: 'glow', name: 'Glow', schema: null }],
        });
        const model = { glow: 0, text: '' };
        const Element = gsapElement(descriptor, {
          url: 'https://renderer.example/gsap-rest-custom.mjs',
          setup: () => ({
            render(data) {
              model.text = data.text;
            },
            ...(own
              ? { reset: () => void gsap.set(model, { glow: 0 }) }
              : { rest: () => [[model, { glow: 0 }]] as const }),
            actions: {
              glow: () =>
                gsap
                  .timeline()
                  .to(model, { glow: 1, duration: 0.2, ease: 'none' }),
            },
          }),
        });
        const tag = `gsap-rest-custom-${Math.random().toString(36).slice(2)}`;
        customElements.define(
          tag,
          class extends (Element as unknown as CustomElementConstructor) {}
        );
        const element = document.createElement(tag) as InstanceType<
          typeof Element
        >;
        document.body.append(element);
        try {
          await element.load({ renderType, renderCharacteristics: {} });
          if (renderType === 'realtime') {
            await element.customAction({
              id: 'glow',
              payload: null,
              skipAnimation: true,
            });
            expect(model.glow).toBe(1);
            await element.updateAction({ data: { text: 'B' } });
          } else {
            await element.setActionsSchedule({
              schedule: [
                {
                  timestamp: 1000,
                  action: {
                    type: 'customAction',
                    params: { id: 'glow', payload: null },
                  },
                },
                update(2000, { text: 'B' }),
              ],
            });
            await element.goToTime({ timestamp: 1500 });
            expect(model.glow).toBe(1);
            await element.goToTime({ timestamp: 2500 });
          }
          expect(model.text).toBe('B');
          expect(model.glow).toBe(0);
        } finally {
          await element.dispose({});
        }
      }
    );
  }
});

describe('gsapElement, the cut after a refused retake', () => {
  /**
   * The `reset()` calls after the retake's takeout is built, in real time
   * after an update whose take (or render) refuses `B`, in non-real time
   * in a frame after it.
   */
  async function resetsAfterTakeout(
    renderType: 'realtime' | 'non-realtime',
    refuse: 'take' | 'render'
  ) {
    const descriptor = defineGraphic({
      id: 'gsap-retake-cut',
      name: 'GSAP retake cut',
      supportsNonRealTime: true,
      schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
    });
    const model = { v: 0, text: '' };
    let resets = 0;
    const Element = gsapElement(descriptor, {
      url: 'https://renderer.example/gsap-retake-cut.mjs',
      setup: () => ({
        render(data) {
          if (refuse === 'render' && data.text === 'B')
            throw new UnsupportedError('No B');
          model.text = data.text;
        },
        reset() {
          model.v = 0;
          resets++;
        },
        take(_step, data) {
          if (refuse === 'take' && data.text === 'B')
            throw new UnsupportedError('No B');
          return gsap.timeline().to(model, { v: 1, duration: 0.5 });
        },
        takeout() {
          // Counted from the last takeout built: the replay's own.
          resets = 0;
          return gsap.timeline().to(model, { v: 0, duration: 0.4 });
        },
      }),
    });
    const tag = `gsap-retake-cut-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    document.body.append(element);
    try {
      await element.load({ renderType, renderCharacteristics: {} });
      if (renderType === 'realtime') {
        await element.playAction({ skipAnimation: true });
        // Without update(): a retake.
        expect(
          await element.updateAction({
            data: { text: 'B' },
            skipAnimation: true,
          })
        ).toMatchObject({ statusCode: 400 });
      } else {
        await element.setActionsSchedule({
          schedule: [play(0), update(1000, { text: 'B' })],
        });
        await element.goToTime({ timestamp: 3000 });
      }
      expect(model.text).toBe('A');
      return resets;
    } finally {
      await element.dispose({});
    }
  }

  test.each(['take', 'render'] as const)(
    'resets before it renders the old data, as real time (%s refused)',
    async (refuse) => {
      // The retake's reset before the refused take's render, then the
      // cut's own.
      const live = await resetsAfterTakeout('realtime', refuse);
      expect(live).toBe(2);
      expect(await resetsAfterTakeout('non-realtime', refuse)).toBe(live);
    }
  );
});

describe('the replay of a timeline a hook kills after it drew', () => {
  /**
   * Take at 0 (0.5 s), the flash at 1000, out at 2000. `kept` is made once,
   * paused, and tweens `y` 0 to 10 over 1 s; `y` and `z` are not in the
   * rest state, so what a killed timeline drew and the replay did not
   * revert shows in earlier frames, and adds up pass by pass.
   */
  type Model = { v: number; y: number; z: number };
  type Hooks = (
    model: Model,
    kept: gsap.core.Timeline
  ) => {
    take?: () => gsap.core.Timeline;
    flash?: () => gsap.core.Timeline;
    takeout?: () => gsap.core.Timeline;
  };

  async function killing(hooksOf: Hooks) {
    const descriptor = defineGraphic({
      id: 'gsap-killing',
      name: 'GSAP killing',
      stepCount: 1,
      supportsNonRealTime: true,
      schema: gdd.object({ hold: gdd.durationMs({ default: 0 }) }),
      customActions: [{ id: 'flash', name: 'Flash', schema: null }],
    });
    const model: Model = { v: 0, y: 0, z: 0 };
    const kept = gsap
      .timeline({ paused: true })
      .to(model, { y: 10, duration: 1, ease: 'none' });
    const hooks = hooksOf(model, kept);
    const Element = gsapElement(descriptor, {
      url: 'https://renderer.example/gsap-killing.mjs',
      setup: () => ({
        render() {},
        rest: () => [[model, { v: 0 }]],
        take: () =>
          hooks.take?.() ??
          gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' }),
        takeout: () =>
          hooks.takeout?.() ??
          gsap.timeline().to(model, { v: 0, duration: 0.5, ease: 'none' }),
        actions: {
          flash: () => hooks.flash?.() ?? gsap.timeline(),
        },
      }),
    });
    const tag = `gsap-killing-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    document.body.append(element);
    await element.load({
      renderType: 'non-realtime',
      renderCharacteristics: {},
    });
    await element.setActionsSchedule({
      schedule: [play(0), custom(1000), stop(2000)],
    });
    return async (ms: number) => {
      await element.goToTime({ timestamp: ms });
      return { y: model.y, z: model.z };
    };
  }

  /** Seeks back before the kill, across it, and from a fresh mount. */
  const orders = [
    [500],
    [1500],
    [1500, 500],
    [2500, 500],
    [2500, 1500, 500],
    [1500, 2500, 1200, 900, 300, 1600],
    [500, 1500, 500, 2500, 0],
  ];

  const cases: [string, Hooks, (ms: number) => { y: number; z: number }][] = [
    [
      'a tween moved part way, then killed',
      (model) => ({
        flash() {
          const timeline = gsap
            .timeline()
            .to(model, { y: 10, duration: 1, ease: 'none' })
            .progress(0.5);
          timeline.kill();
          return timeline;
        },
      }),
      (ms) => ({ y: ms < 1000 ? 0 : 5, z: 0 }),
    ],
    [
      'moved to its end, then killed',
      (model) => ({
        flash() {
          const timeline = gsap
            .timeline()
            .to(model, { y: 10, duration: 1, ease: 'none' })
            .progress(1);
          timeline.kill();
          return timeline;
        },
      }),
      (ms) => ({ y: ms < 1000 ? 0 : 10, z: 0 }),
    ],
    [
      'a set() at 0 rendered, then killed',
      (model) => ({
        flash() {
          const timeline = gsap
            .timeline()
            .set(model, { y: 7 })
            .to(model, { z: 1, duration: 1, ease: 'none' })
            .progress(0.25);
          timeline.kill();
          return timeline;
        },
      }),
      (ms) => (ms < 1000 ? { y: 0, z: 0 } : { y: 7, z: 0.25 }),
    ],
    [
      'a from() rendered at once, then killed',
      (model) => ({
        flash() {
          const timeline = gsap.timeline().from(model, { y: 4, duration: 1 });
          timeline.kill();
          return timeline;
        },
      }),
      (ms) => ({ y: ms < 1000 ? 0 : 4, z: 0 }),
    ],
    [
      'a kept timeline moved part way, then killed',
      (_model, kept) => ({
        flash() {
          kept.progress(0.5);
          kept.kill();
          return kept;
        },
      }),
      (ms) => ({ y: ms < 1000 ? 0 : 5, z: 0 }),
    ],
    [
      'a kept timeline the take played, moved and killed by the flash',
      (_model, kept) => ({
        take: () => kept.restart(),
        flash() {
          kept.progress(0.3);
          kept.kill();
          return kept;
        },
      }),
      (ms) => ({ y: ms < 1000 ? ms / 100 : 3, z: 0 }),
    ],
    [
      'a kept timeline the take played, killed by the takeout',
      (model, kept) => ({
        take: () => kept.restart(),
        takeout() {
          kept.kill();
          return gsap.timeline().to(model, { v: 0, duration: 0.5 });
        },
      }),
      (ms) => ({ y: Math.min(10, ms / 100), z: 0 }),
    ],
    [
      'killTweensOf() on a kept timeline the take played, after it ended',
      (model, kept) => ({
        take: () => kept.restart(),
        flash() {
          gsap.killTweensOf(model);
          return gsap.timeline();
        },
      }),
      (ms) => ({ y: Math.min(10, ms / 100), z: 0 }),
    ],
    [
      // GSAP's actions queue: the flash waits for the take, until 2000.
      'killTweensOf() on a kept timeline the take played, the flash queued behind it',
      (model) => {
        const slow = gsap
          .timeline({ paused: true })
          .to(model, { y: 10, duration: 2, ease: 'none' });
        return {
          take: () => slow.restart(),
          flash() {
            gsap.killTweensOf(model);
            return gsap.timeline();
          },
        };
      },
      (ms) => ({ y: Math.min(10, ms / 200), z: 0 }),
    ],
    [
      "a tween's own kill() in a kept timeline the take played",
      (_model, kept) => ({
        take: () => kept.restart(),
        flash() {
          kept.getChildren()[0]!.kill();
          return gsap.timeline();
        },
      }),
      (ms) => ({ y: Math.min(10, ms / 100), z: 0 }),
    ],
    [
      'killTweensOf() of both targets of a tween in a kept timeline',
      (model) => {
        const other = { y: 0 };
        const both = gsap
          .timeline({ paused: true })
          .to([model, other], { y: 10, duration: 1, ease: 'none' });
        return {
          take: () => both.restart(),
          flash() {
            gsap.killTweensOf([model, other]);
            return gsap.timeline();
          },
        };
      },
      (ms) => ({ y: Math.min(10, ms / 100), z: 0 }),
    ],
    [
      'killTweensOf() on a kept timeline the take played, by the takeout',
      (model, kept) => ({
        take: () => kept.restart(),
        takeout() {
          gsap.killTweensOf(model);
          return gsap.timeline().to(model, { v: 0, duration: 0.5 });
        },
      }),
      (ms) => ({ y: Math.min(10, ms / 100), z: 0 }),
    ],
    [
      // The takeout's kill finds it killed already, as GSAP's own does.
      'a tween in a kept timeline killed twice in one pass, by the flash and the takeout',
      (model, kept) => {
        const tween = kept.getChildren()[0]!;
        return {
          take: () => kept.restart(),
          flash() {
            tween.kill();
            return gsap.timeline();
          },
          takeout() {
            tween.kill();
            return gsap.timeline().to(model, { v: 0, duration: 0.5 });
          },
        };
      },
      (ms) => ({ y: Math.min(10, ms / 100), z: 0 }),
    ],
    [
      // Put back at its start: add() adds its delay to where it is put.
      'a delayed tween in a kept timeline the take played, killed by the flash',
      (model) => {
        const delayed = gsap
          .timeline({ paused: true })
          .to(model, { y: 10, duration: 1, delay: 0.25, ease: 'none' }, 0);
        return {
          take: () => delayed.restart(),
          flash() {
            delayed.getChildren()[0]!.kill();
            return gsap.timeline();
          },
        };
      },
      (ms) => ({ y: Math.min(10, Math.max(0, (ms - 250) / 100)), z: 0 }),
    ],
    [
      // Put back before the tween that started with it, which wins.
      'the first of two tweens of y that start together in a kept timeline, killed by the flash',
      (model) => {
        const both = gsap
          .timeline({ paused: true })
          .fromTo(
            model,
            { y: 0 },
            { y: 10, duration: 1, ease: 'none', immediateRender: false },
            0
          )
          .fromTo(
            model,
            { y: 0 },
            { y: 20, duration: 1, ease: 'none', immediateRender: false },
            0
          );
        return {
          take: () => both.restart(),
          flash() {
            both.getChildren()[0]!.kill();
            return gsap.timeline();
          },
        };
      },
      (ms) => ({ y: Math.min(20, ms / 50), z: 0 }),
    ],
  ];

  test.each(cases)(
    '%s: earlier frames do not show what it drew, as in real time',
    async (_name, hooks, expected) => {
      for (const order of orders) {
        const at = await killing(hooks);
        for (const ms of order) {
          const { y, z } = await at(ms);
          const want = expected(ms);
          close(y, want.y);
          close(z, want.z);
        }
      }
    }
  );

  describe('a tween killed whole in a pass, put back by revert()', () => {
    test('at its start, its delay added once', () => {
      const model = { x: 0 };
      const kept = gsap
        .timeline({ paused: true })
        .to(model, { x: 10, duration: 1, delay: 0.25, ease: 'none' }, 0);
      const tween = kept.getChildren()[0]!;
      for (let pass = 0; pass < 3; pass++) {
        const part = timelineParts.build(kept.restart());
        timelineParts.around!(() => {
          timelineParts.toEnd(part);
          tween.kill();
        });
        timelineParts.revert(part);
        expect(tween.startTime()).toBe(0.25);
        expect(kept.totalDuration()).toBe(1.25);
      }
      const part = timelineParts.build(kept.restart());
      timelineParts.place(part, 750);
      close(model.x, 5);
      timelineParts.revert(part);
    });

    test('before the siblings that started with it, in their order', () => {
      const model = { x: 0 };
      const to = (x: number) =>
        [
          model,
          { x: 0 },
          { x, duration: 1, ease: 'none', immediateRender: false },
          0,
        ] as const;
      const kept = gsap
        .timeline({ paused: true })
        .fromTo(...to(10))
        .fromTo(...to(20))
        .fromTo(...to(30))
        .fromTo(...to(40));
      const before = kept.getChildren();
      const part = timelineParts.build(kept.restart());
      timelineParts.around!(() => {
        timelineParts.toEnd(part);
        before[2]!.kill();
        before[0]!.kill();
      });
      expect(kept.getChildren()).toEqual([before[1], before[3]]);
      timelineParts.revert(part);
      expect(kept.getChildren()).toEqual(before);
      const again = timelineParts.build(kept.restart());
      timelineParts.place(again, 500);
      // The last one wins.
      close(model.x, 20);
      timelineParts.revert(again);
    });

    // recent() is the child added last, not the last by start: putting the
    // siblings back must not make another one recent(), which a later hook
    // may pick, or place after with '<' or '>'.
    test('with recent() as before the kills', () => {
      const model = { early: 0, late: 0, other: 0 };
      const kept = gsap
        .timeline({ paused: true })
        .to(model, { late: 10, duration: 1, ease: 'none' }, 1)
        .to(model, { other: 10, duration: 1, ease: 'none' }, 0.5)
        .to(model, { early: 20, duration: 1, ease: 'none' }, 0);
      const before = kept.getChildren();
      const recent = kept.recent();
      expect(recent).toBe(before[0]);
      for (const kills of [[0], [1], [0, 2], [2, 0, 1]]) {
        const part = timelineParts.build(kept.restart());
        timelineParts.around!(() => {
          timelineParts.toEnd(part);
          for (const kill of kills) before[kill]!.kill();
        });
        timelineParts.revert(part);
        expect(kept.getChildren()).toEqual(before);
        expect(kept.recent()).toBe(recent);
      }
    });

    // GSAP's private field behind recent(), which revert() sets back: a
    // rename leaves it alone, and this fails, so an upgrade notices.
    test("GSAP keeps recent() in a timeline's _recent", () => {
      const kept = gsap
        .timeline({ paused: true })
        .to({ x: 0 }, { x: 1, duration: 1 }, 1)
        .to({ x: 0 }, { x: 1, duration: 1 }, 0);
      const fields = kept as unknown as { _recent?: unknown };
      expect(Object.hasOwn(fields, '_recent')).toBe(true);
      expect(fields._recent).toBe(kept.recent());
      const first = kept.getChildren()[0];
      fields._recent = first;
      expect(kept.recent()).toBe(first);
    });

    test('a flash that kills the recent() tween of a kept timeline picks the same one live and in export', async () => {
      const descriptor = defineGraphic({
        id: 'gsap-recent',
        name: 'GSAP recent',
        stepCount: 1,
        supportsNonRealTime: true,
        schema: gdd.object({}),
        customActions: [{ id: 'flash', name: 'Flash', schema: null }],
      });
      const draw = async (renderType: 'realtime' | 'non-realtime') => {
        const model = { early: 0, late: 0, picked: 0 };
        // Added last, starts first.
        const kept = gsap
          .timeline({ paused: true })
          .to(model, { late: 10, duration: 1, ease: 'none' }, 1)
          .to(model, { early: 10, duration: 1, ease: 'none' }, 0);
        const host = document.createElement('div');
        document.body.append(host);
        const graphic = createGsapGraphic(host, descriptor, {
          url: 'https://renderer.example/gsap-recent.mjs',
          setup: () => ({
            render() {},
            rest: () => [[model, { early: 0, late: 0, picked: 0 }]],
            take: () => kept.restart(),
            actions: {
              flash() {
                const tween = kept.recent() as gsap.core.Tween;
                tween.kill();
                const picked = Object.keys(tween.vars).includes('early')
                  ? 1
                  : 2;
                return gsap.timeline().set(model, { picked });
              },
            },
          }),
        });
        await graphic.load({ renderType, renderCharacteristics: {} });
        if (renderType === 'realtime') {
          await graphic.playAction({ skipAnimation: true });
          await graphic.customAction({ id: 'flash', payload: null });
        } else {
          await graphic.setActionsSchedule({
            schedule: [play(0), custom(2100)],
          });
          await graphic.goToTime({ timestamp: 2500 });
        }
        const { picked } = model;
        await graphic.dispose();
        host.remove();
        return picked;
      };
      const live = await draw('realtime');
      expect(live).toBe(1);
      expect(await draw('non-realtime')).toBe(live);
    });

    test('before the timelines its tweens move are found, which are reverted', () => {
      const model = { x: 100 };
      const inner = gsap
        .timeline({ paused: true })
        .from(model, { x: 0, duration: 1, ease: 'none' });
      const innerRevert = vi.spyOn(inner, 'revert');
      const outer = gsap
        .timeline({ paused: true })
        .to(inner, { time: 1, duration: 1, ease: 'none' });
      const ramp = outer.getChildren()[0]!;
      const part = timelineParts.build(outer);
      timelineParts.around!(() => {
        timelineParts.toEnd(part);
        ramp.kill();
      });
      timelineParts.revert(part);
      expect(innerRevert).toHaveBeenCalled();
      expect(model.x).toBe(100);
      expect(inner.parent).not.toBe(gsap.globalTimeline);
      expect(outer.getChildren()).toEqual([ramp]);
    });

    test('its onInterrupt called as GSAP calls it, when it had not ended', () => {
      const interrupted: string[] = [];
      const timeline = (name: string) =>
        gsap.timeline({ paused: true }).to(
          { x: 0 },
          {
            x: 10,
            duration: 1,
            ease: 'none',
            onInterrupt: (n: string) => interrupted.push(n),
            onInterruptParams: [name],
          }
        );
      // GSAP's own kill, outside a pass.
      const live = timeline('live part way').progress(0.5);
      live.getChildren()[0]!.kill();
      timeline('live ended').progress(1).getChildren()[0]!.kill();
      for (const [name, at] of [
        ['part way', 500],
        ['ended', 1000],
      ] as const) {
        const kept = timeline(name);
        const part = timelineParts.build(kept);
        const tween = kept.getChildren()[0]!;
        timelineParts.around!(() => {
          timelineParts.place(part, at);
          tween.kill();
          // Killed already: not again.
          tween.kill();
        });
        timelineParts.revert(part);
      }
      expect(interrupted).toEqual(['live part way', 'part way']);
    });

    // GSAP runs it with the gsap.context() the tween was made in current
    // (its private _ctx), so what it makes is the context's; and only
    // that one: one current around the kill does not take the tween's in.
    test('its onInterrupt run in the context the tween was made in, as GSAP runs it', () => {
      const made: Record<string, boolean[]> = {};
      const run = (key: string) => {
        const model = { x: 0, y: 0 };
        made[key] = [];
        const ctx = gsap.context(() => {});
        const kept = ctx.add(() =>
          gsap.timeline({ paused: true }).to(model, {
            x: 10,
            duration: 1,
            ease: 'none',
            onInterrupt() {
              const tween = gsap.to(model, { y: 1, duration: 1, paused: true });
              made[key]!.push(ctx.getTweens().includes(tween));
            },
          })
        ) as unknown as gsap.core.Timeline;
        // GSAP's private field: a rename would leave the wrapper's call
        // outside the context.
        expect(
          (kept.getChildren()[0] as unknown as { _ctx: unknown })._ctx
        ).toBe(ctx);
        const outer = gsap.context(() => {});
        return { kept, ctx, outer };
      };
      const live = run('live');
      live.kept.progress(0.5);
      live.outer.add(() => live.kept.getChildren()[0]!.kill());
      const pass = run('pass');
      const part = timelineParts.build(pass.kept);
      pass.outer.add(() =>
        timelineParts.around!(() => {
          timelineParts.place(part, 500);
          pass.kept.getChildren()[0]!.kill();
        })
      );
      timelineParts.revert(part);
      expect(made).toEqual({ live: [true], pass: [true] });
      for (const { ctx, outer } of [live, pass]) {
        expect(outer.data).not.toContain(ctx);
      }
    });

    // As GSAP's own: a kill of a tween with no parent changes nothing.
    test('a partial kill after the whole kill in one pass changes nothing', () => {
      const model = { x: 0 };
      const kept = gsap
        .timeline({ paused: true })
        .to(model, { x: 10, duration: 1, ease: 'none' });
      const tween = kept.getChildren()[0]! as gsap.core.Tween;
      for (const partial of [
        () => tween.kill(model, 'x'),
        () => tween.kill(model),
      ]) {
        const part = timelineParts.build(kept.restart());
        timelineParts.around!(() => {
          timelineParts.toEnd(part);
          tween.kill();
          partial();
        });
        timelineParts.revert(part);
        expect(model.x).toBe(0);
        const again = timelineParts.build(kept.restart());
        timelineParts.place(again, 500);
        close(model.x, 5);
        timelineParts.revert(again);
      }
    });
  });

  // A kill of some of a tween's properties (or of some of its targets) is
  // GSAP's own: it drops what the tween recorded for them, which GSAP's
  // public API cannot put back, so the planning pass's kill stays, and
  // seeking into the take shows y at 10. docs/pages/gsap.html, "Kills",
  // says so, with the way round it: kill the tween whole.
  test.fails(
    "a tween's own kill() of one property, in a kept timeline the take played: a limit",
    async () => {
      const hooks: Hooks = (model, kept) => ({
        take: () => kept.restart(),
        flash() {
          kept.getChildren()[0]!.kill(model, 'y');
          return gsap.timeline();
        },
      });
      for (const order of orders) {
        const at = await killing(hooks);
        for (const ms of order) close((await at(ms)).y, Math.min(10, ms / 100));
      }
    }
  );

  /**
   * A graphic whose take plays `kept` (y 0 to 10 over 1 s) and whose
   * takeout plays `out` (z 0 to 10 over 1 s), both made once, paused; y
   * and z rest at 0, put back after the takeout; the flash runs `flash`
   * with `out`. Gives y and z after `drive`. `outAsIs`: the takeout
   * returns `out` as it is, not restarted.
   */
  async function keptPair(
    renderType: 'realtime' | 'non-realtime',
    flash: (model: Model, out: gsap.core.Timeline) => void,
    drive: (
      element: OgrafElement,
      setSchedule: (schedule: ScheduledAction[], ms?: number) => Promise<void>
    ) => Promise<void>,
    outAsIs = false
  ) {
    const descriptor = defineGraphic({
      id: 'gsap-kept-pair',
      name: 'GSAP kept pair',
      stepCount: 1,
      supportsNonRealTime: true,
      schema: gdd.object({ hold: gdd.durationMs({ default: 0 }) }),
      customActions: [{ id: 'flash', name: 'Flash', schema: null }],
    });
    const model: Model = { v: 0, y: 0, z: 0 };
    const kept = gsap
      .timeline({ paused: true })
      .to(model, { y: 10, duration: 1, ease: 'none' });
    const out = gsap
      .timeline({ paused: true })
      .to(model, { z: 10, duration: 1, ease: 'none' });
    const Element = gsapElement(descriptor, {
      url: 'https://renderer.example/gsap-kept-pair.mjs',
      setup: () => ({
        render() {},
        rest: () => [[model, { v: 0, y: 0, z: 0 }]],
        take: () => kept.restart(),
        takeout: () => (outAsIs ? out : out.restart()),
        actions: {
          flash() {
            flash(model, out);
            return gsap.timeline();
          },
        },
      }),
    });
    const tag = `gsap-kept-pair-${Math.random().toString(36).slice(2)}`;
    customElements.define(
      tag,
      class extends (Element as unknown as CustomElementConstructor) {}
    );
    const element = document.createElement(tag) as InstanceType<typeof Element>;
    document.body.append(element);
    await element.load({ renderType, renderCharacteristics: {} });
    await drive(element, async (schedule, ms) => {
      await element.setActionsSchedule({ schedule });
      if (ms !== undefined) await element.goToTime({ timestamp: ms });
    });
    const { y, z } = model;
    await element.dispose({});
    return { y, z };
  }
  type OgrafElement = {
    playAction(p: object): Promise<unknown>;
    stopAction(p: object): Promise<unknown>;
    customAction(p: object): Promise<unknown>;
    goToTime(p: { timestamp: number }): Promise<unknown>;
  };

  // Real time has a timeline that ended off GSAP's root, so the kill does
  // not find it, and the second take plays it as before.
  test('killTweensOf() after a kept timeline ended, then a second take, as in real time', async () => {
    const flash = (model: Model) => void gsap.killTweensOf(model);
    const live = await keptPair('realtime', flash, async (element) => {
      await element.playAction({ skipAnimation: true });
      await element.customAction({ id: 'flash', payload: null });
      await element.stopAction({ skipAnimation: true });
      await element.playAction({ skipAnimation: true });
    });
    const exported = await keptPair('non-realtime', flash, (_, set) =>
      set([play(0), custom(1500), stop(2000), play(4000)], 5500)
    );
    expect(live.y).toBe(10);
    close(exported.y, live.y);
  });

  // A limit: the replay reverts a kept timeline off GSAP's root, where a
  // graphic just loaded has it on the root, paused. So once a schedule has
  // played the takeout's timeline, killTweensOf() in a later schedule's
  // flash no longer finds it, and the takeout draws z where a fresh load
  // draws nothing. Putting it back on the root would need to know it was
  // made before the pass (a timeline a hook makes would pile up there).
  // docs/pages/gsap.html, "Kills", says so: reach the tween through the
  // timeline (getChildren()) and kill it, which the replay finds.
  test.fails(
    'killTweensOf() of a kept timeline not played yet, after a schedule played it: a limit',
    async () => {
      const flashed = [play(0), custom(1000), stop(2000)];
      const flash = (model: Model) => void gsap.killTweensOf(model);
      const fresh = await keptPair('non-realtime', flash, (_, set) =>
        set(flashed, 2250)
      );
      const after = await keptPair('non-realtime', flash, async (_, set) => {
        await set([play(0), stop(2000)], 2250);
        await set(flashed, 2250);
      });
      expect(fresh.z).toBe(0);
      close(after.z, fresh.z);
    }
  );

  test("a tween's own kill() of a kept timeline not played yet, after a schedule played it, as on a fresh load", async () => {
    const flashed = [play(0), custom(1000), stop(2000)];
    const flash = (_: Model, out: gsap.core.Timeline) =>
      void out.getChildren()[0]!.kill();
    const fresh = await keptPair('non-realtime', flash, (_, set) =>
      set(flashed, 2250)
    );
    const after = await keptPair('non-realtime', flash, async (_, set) => {
      await set([play(0), stop(2000)], 2250);
      await set(flashed, 2250);
    });
    expect(fresh.z).toBe(0);
    close(after.z, fresh.z);
  });

  // The flash's schedule never builds `out`, so no revert() of it puts back
  // what the flash killed: the replay undoes the kills of its passes and
  // frames when it undoes them, whatever they built.
  const unplayedKills: [
    string,
    (model: Model, out: gsap.core.Timeline) => void,
    boolean,
  ][] = [
    [
      "a tween's own kill() in a kept timeline",
      (_, out) => void out.getChildren()[0]!.kill(),
      false,
    ],
    ['a kill() of a kept timeline', (_, out) => void out.kill(), true],
  ];
  test.each(unplayedKills)(
    '%s, in a schedule that does not play it, leaves the next schedule as on a fresh load',
    async (_name, flash, outAsIs) => {
      const played = [play(0), stop(2000)];
      const flashed = [play(0), custom(1000)];
      const fresh = await keptPair(
        'non-realtime',
        flash,
        (_, set) => set(played, 2500),
        outAsIs
      );
      close(fresh.z, 5);
      for (const seekFlashed of [1500, undefined]) {
        const after = await keptPair(
          'non-realtime',
          flash,
          async (_, set) => {
            await set(played, 2500);
            await set(flashed, seekFlashed);
            await set(played, 2500);
          },
          outAsIs
        );
        close(after.z, fresh.z);
      }
    }
  );

  // Each replay undoes its own kills: another graphic's seeks and dispose
  // leave what the flash killed taken off while this one's frames go on,
  // where the next flash finds the timeline empty, as in real time.
  test("another graphic's replay leaves a kill in a frame of this one", async () => {
    const found: number[] = [];
    const flash = (_: Model, out: gsap.core.Timeline) => {
      found.push(out.getChildren().length);
      out.getChildren()[0]?.kill();
    };
    const twice = [play(0), custom(1000), custom(1500), stop(2000)];
    await keptPair('realtime', flash, async (element) => {
      await element.playAction({ skipAnimation: true });
      await element.customAction({ id: 'flash', payload: null });
      await element.customAction({ id: 'flash', payload: null });
    });
    expect(found).toEqual([1, 0]);
    await keptPair('non-realtime', flash, async (element, set) => {
      await set([play(0), stop(2000)], 2500);
      await set(twice, 1200);
      await keptPair(
        'non-realtime',
        () => {},
        async (_, other) => {
          await other([play(0), stop(2000)], 2500);
          await other([play(0), stop(2000)], 500);
        }
      );
      found.length = 0;
      await element.goToTime({ timestamp: 1700 });
    });
    expect(found).toEqual([0]);
  });
});
