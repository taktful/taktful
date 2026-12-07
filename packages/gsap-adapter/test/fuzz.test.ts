/**
 * Property tests on random schedules and call sequences, from the fuzzers
 * the AI moot reviewers wrote (rounds 5, 8 and 9). Seeds are fixed, so a
 * failure names the seed that reproduces it. FUZZ_SCALE=10 runs ten times
 * as many cases.
 */
import { defineGraphic, gdd } from '@taktful/schema';
import { gsap } from 'gsap';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type Graphic,
  ografElement,
  UnsupportedError,
  type ReturnPayload,
  type ScheduledAction,
} from '@taktful/core';
import { createGsapGraphic } from '../src/gsap.ts';

declare const process: {
  env: Record<string, string | undefined>;
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
  off(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
};

const SCALE = Number(process.env.FUZZ_SCALE ?? 1);
const cases = (n: number) => Math.max(1, Math.round(n * SCALE));

/** A seeded generator of numbers in [0, 1). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}
const pickFrom =
  (r: () => number) =>
  <T>(items: readonly T[]): T =>
    items[Math.floor(r() * items.length)]!;

/** Numbers rounded and GSAP's bookkeeping left out, to compare models. */
const show = (value: unknown) =>
  JSON.stringify(value, (key, v: unknown) =>
    key === '_gsap'
      ? undefined
      : typeof v === 'number'
        ? Math.round(v * 1e6) / 1e6
        : v
  );

afterEach(() => document.body.replaceChildren());

// ------------------------------------------------- a GSAP graphic to fuzz

/**
 * A GSAP graphic on a plain object, whose hooks refuse some data: prepare
 * refuses text "P", render "R", take "T", takeout "O", update "U"; an
 * update to n 13 refuses in its `in`; flash refuses k 9. An update keeping
 * the text is in place (odd n animated, even n without animations), a new
 * text retakes. `hold` is the data's, or endless with `endless`.
 */
function gsapGraphic(stepCount: number, { endless = false } = {}) {
  const descriptor = defineGraphic({
    id: 'fuzz',
    name: 'Fuzz',
    stepCount,
    supportsNonRealTime: true,
    schema: gdd.object({
      text: gdd.singleLine({ default: 'a' }),
      n: gdd.integer({ default: 0 }),
      hold: gdd.durationMs({ default: 700 }),
    }),
    customActions: [
      {
        id: 'flash',
        name: 'Flash',
        schema: gdd.object({ k: gdd.integer({ default: 1 }) }),
      },
    ],
  });
  const model = {
    v: 0,
    x: 0,
    y: 0,
    flash: 0,
    s: -1,
    text: '',
    n: 0,
    prepared: '',
  };
  const host = document.createElement('div');
  document.body.append(host);
  const controller = createGsapGraphic(host, descriptor, {
    url: 'https://x/fuzz.mjs',
    setup: () => ({
      async prepare(data) {
        await Promise.resolve();
        if (data.text === 'P') throw new UnsupportedError('prepare refuses P');
        return `p:${data.text}${data.n}`;
      },
      render(data, prepared) {
        if (data.text === 'R') throw new UnsupportedError('render refuses R');
        model.text = data.text;
        model.n = data.n;
        model.prepared = String(prepared);
      },
      rest: () => [[model, { v: 0, x: 0, y: 0, flash: 0, s: -1 }]],
      take(step, data) {
        if (data.text === 'T') throw new UnsupportedError('take refuses T');
        return gsap
          .timeline()
          .fromTo(model, { v: 0 }, { v: 1, duration: 0.5, ease: 'none' })
          .from(model, { x: 100 + data.n, duration: 0.3 }, 0)
          .set(model, { s: step }, 0);
      },
      takeout(data) {
        if (data.text === 'O') throw new UnsupportedError('takeout refuses O');
        return gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' });
      },
      step: (to) =>
        gsap.timeline().to(model, { s: to, duration: 0.25, ease: 'none' }),
      hold: (data) => (endless ? Infinity : data.hold),
      update(prev, next) {
        if (next.text === 'U') throw new UnsupportedError('update refuses U');
        if (prev.text !== next.text) return undefined;
        if (next.n === 13) {
          return {
            out: () => gsap.timeline().to(model, { y: 5, duration: 0.2 }),
            in: () => {
              throw new UnsupportedError('in refuses 13');
            },
          };
        }
        if (next.n % 2 === 0) return {};
        return {
          out: () =>
            gsap.timeline().to(model, { y: 10, duration: 0.2, ease: 'none' }),
          in: () =>
            gsap
              .timeline()
              .from(model, { y: -10, duration: 0.2, ease: 'none' })
              .to(model, { y: 0, duration: 0.1 }),
        };
      },
      actions: {
        flash: (payload) => {
          if (payload.k === 9) throw new UnsupportedError('no 9');
          return payload.k === 0
            ? undefined
            : gsap
                .timeline()
                .to(model, { flash: payload.k, duration: 0.2 })
                .to(model, { flash: 0, duration: 0.2 });
        },
      },
    }),
  });
  /**
   * What the graphic shows and what the controller says, as one string;
   * without what `prepare` made when `prepared` is false.
   */
  const state = ({ prepared = true } = {}) =>
    show({ ...model, prepared: prepared ? model.prepared : undefined }) +
    JSON.stringify([controller.onAir, controller.currentStep, controller.data]);
  return { controller, state };
}

const TEXTS = ['a', 'b', 'a', 'b', 'c', 'P', 'R', 'T', 'O', 'U'];

/** A random entry of each kind, with refusals among the data. */
function entry(
  r: () => number,
  stepCount: number,
  timestamp: number,
  skipAnimation?: boolean
): ScheduledAction {
  const pick = pickFrom(r);
  const k = r();
  if (k < 0.3) {
    const params: Record<string, unknown> = { skipAnimation };
    if (stepCount !== 0 && r() < 0.4) {
      if (r() < 0.5) params.goto = Math.floor(r() * 4);
      else params.delta = Math.floor(r() * 4) - 1;
    }
    return { timestamp, action: { type: 'playAction', params } };
  }
  if (k < 0.45) {
    return {
      timestamp,
      action: { type: 'stopAction', params: { skipAnimation } },
    };
  }
  if (k < 0.85) {
    const data: Record<string, unknown> = {};
    if (r() < 0.5) data.text = pick(TEXTS);
    if (r() < 0.7) data.n = pick([0, 1, 2, 3, 13]);
    if (r() < 0.2) data.hold = pick([0, 300, 2000]);
    return {
      timestamp,
      action: { type: 'updateAction', params: { data, skipAnimation } },
    };
  }
  return {
    timestamp,
    action: {
      type: 'customAction',
      params: {
        id: 'flash',
        payload: { k: pick([0, 1, 2, 9]) },
        skipAnimation,
      },
    },
  };
}

const nonRealTime = {
  renderType: 'non-realtime',
  renderCharacteristics: {},
} as const;
const realTime = { renderType: 'realtime', renderCharacteristics: {} } as const;
const statusOf = (result: unknown) =>
  (result as ReturnPayload | undefined)?.statusCode;

describe('fuzz', () => {
  test('a non-real-time frame depends only on its time, not on the seeks before', async () => {
    const fails: string[] = [];
    for (let seed = 1; seed <= cases(160); seed++) {
      const r = rng(seed);
      const pick = pickFrom(r);
      const stepCount = [0, 1, 3, -1][seed % 4]!;
      const schedule = Array.from({ length: 2 + Math.floor(r() * 9) }, () =>
        entry(
          r,
          stepCount,
          Math.floor(r() * 40) * 100 - 300,
          r() < 0.2 ? true : undefined
        )
      );
      const data = r() < 0.3 ? { text: pick(['a', 'T', 'O']) } : undefined;
      // Random times, then before the start and after the end.
      const times = Array.from(
        { length: 10 },
        () => Math.floor(r() * 6000) - 500
      ).concat([-1000, 9000]);
      const seen = gsapGraphic(stepCount);
      await seen.controller.load({ ...nonRealTime, data });
      await seen.controller.setActionsSchedule({ schedule });
      const history: string[] = [];
      for (const timestamp of times) {
        const result = await seen.controller.goToTime({ timestamp });
        // A seek past a refused action answers its refusal, a 4xx, with the
        // frame drawn (issue 1, item 82): the answer is part of the frame.
        const status = statusOf(result);
        if (status === undefined || status >= 500) {
          fails.push(
            `seed ${seed}: goToTime(${timestamp}) ${JSON.stringify(result)}`
          );
          break;
        }
        history.push(`${JSON.stringify(result)} ${seen.state()}`);
      }
      if (history.length < times.length) continue;
      for (const [i, timestamp] of times.entries()) {
        const fresh = gsapGraphic(stepCount);
        await fresh.controller.load({ ...nonRealTime, data });
        await fresh.controller.setActionsSchedule({ schedule });
        const result = await fresh.controller.goToTime({ timestamp });
        const got = `${JSON.stringify(result)} ${fresh.state()}`;
        if (got !== history[i]) {
          fails.push(
            `seed ${seed} stepCount ${stepCount} at ${timestamp} after ${times.slice(0, i)}:\n  sought ${history[i]}\n  fresh  ${got}\n  ${JSON.stringify(schedule)}`
          );
          break;
        }
      }
    }
    expect(fails.slice(0, 3), `${fails.length} failed`).toEqual([]);
  }, 120_000);

  test('real time, one entry at a time, matches the schedule settled after each', async () => {
    const fails: string[] = [];
    for (let seed = 1; seed <= cases(300); seed++) {
      const r = rng(seed * 7 + 3);
      const pick = pickFrom(r);
      const stepCount = [1, 3, -1, 0][seed % 4]!;
      // Far apart, so each entry has settled before the next.
      const schedule = Array.from(
        { length: 2 + Math.floor(r() * 10) },
        (_, i) => entry(r, stepCount, i * 10_000)
      );
      const data = r() < 0.3 ? { text: pick(['a', 'T', 'O']) } : undefined;
      // Real time is checked right after each call, before a stepCount 0
      // graphic's hold could end, so the hold is endless here.
      const live = gsapGraphic(stepCount, { endless: true });
      const scheduled = gsapGraphic(stepCount, { endless: true });
      await live.controller.load({ ...realTime, data });
      await scheduled.controller.load({ ...nonRealTime, data });
      await scheduled.controller.setActionsSchedule({ schedule });
      for (const [i, { timestamp, action }] of schedule.entries()) {
        const call = live.controller[action.type as 'playAction'].bind(
          live.controller
        ) as (params: unknown) => Promise<unknown>;
        const result = await call({
          ...(action.params as object),
          skipAnimation: true,
        });
        await scheduled.controller.goToTime({ timestamp: timestamp + 9000 });
        // Real time shows the old data again without what prepare made,
        // after a refusal partway or a failure (docs/pages/loading.html,
        // "When an update is superseded"); the schedule shows it with. So
        // that is left out.
        const a = live.state({ prepared: false });
        const b = scheduled.state({ prepared: false });
        if (a !== b) {
          fails.push(
            `seed ${seed} stepCount ${stepCount} after #${i} ${JSON.stringify(action)} -> ${JSON.stringify(result)}\n  real time ${a}\n  schedule  ${b}\n  load ${JSON.stringify(data)} ${JSON.stringify(schedule.slice(0, i + 1).map((e) => e.action))}`
          );
          break;
        }
      }
    }
    expect(fails.slice(0, 3), `${fails.length} failed`).toEqual([]);
  }, 120_000);

  test('overlapping real-time calls all resolve and leave the graphic consistent', async () => {
    // Refusals and failures are logged; they are expected here.
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => void unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const fails: string[] = [];
    try {
      const total = cases(400);
      for (let base = 1; base <= total; base += 40) {
        const seeds = Array.from(
          { length: Math.min(40, total - base + 1) },
          (_, i) => base + i
        );
        await Promise.all(seeds.map((seed) => overlapping(seed, fails)));
        document.body.replaceChildren();
      }
      await sleep(50);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      errors.mockRestore();
      warnings.mockRestore();
    }
    expect(unhandled, 'unhandled rejections').toEqual([]);
    expect(fails.slice(0, 3), `${fails.length} failed`).toEqual([]);
  }, 120_000);
});

// ------------------------------- overlapping calls, with timed animations

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let tags = 0;

/**
 * One random sequence of overlapping calls on a graphic whose animations
 * end on timers, and whose hooks refuse by the flags. Once every call has
 * resolved and the graphic has settled: what is drawn matches the data, it
 * is visible exactly when on air, no animation runs, the whileOnAir loop
 * runs exactly while on air, and a stepCount 0 graphic has taken itself
 * out. Data shown without what `prepare` makes, after a newer action
 * superseded an update, is allowed: docs/pages/loading.html, "When an
 * update is superseded", says so.
 */
async function overlapping(seed: number, fails: string[]): Promise<void> {
  const r = rng(seed * 13 + 1);
  const stepCount = [1, 1, 0, 2][Math.floor(r() * 4)]!;
  const flags: Record<string, boolean> = {};
  for (const flag of ['prepare', 'render', 'take', 'in', 'noOut']) {
    flags[flag] = r() < 0.3;
  }
  const descriptor = defineGraphic({
    id: 'overlap',
    name: 'Overlap',
    stepCount,
    schema: gdd.object({
      text: gdd.singleLine({ default: 'A' }),
      share: gdd.number({ default: 0.2 }),
    }),
    customActions: [{ id: 'bump', name: 'Bump', schema: null }],
  });
  const model = { v: 0, text: '', share: 0, loop: 0, bumps: 0, live: 0 };
  const animation = (ms: number, end: () => void) => {
    let done = false;
    let resolve!: () => void;
    model.live++;
    const finished = new Promise<void>((r2) => (resolve = r2));
    const finish = () => {
      if (done) return;
      done = true;
      model.live--;
      end();
      resolve();
    };
    setTimeout(finish, ms);
    return { finished, finish };
  };
  const refuse = (message: string): never => {
    throw new UnsupportedError(message);
  };
  let graphic!: Graphic<typeof descriptor>;
  const Element = ografElement(descriptor, {
    url: 'https://x/overlap.mjs',
    setup: (g) => {
      graphic = g;
      return {
        async prepare(data) {
          await sleep(Math.floor(r() * 7));
          if (flags.prepare && data.share === 0.8) refuse('prepare');
          return `p:${data.text}:${data.share}`;
        },
        render(data) {
          if (flags.render && data.share === 0.6) refuse('render');
          model.text = data.text;
          model.share = data.share;
        },
        reset() {
          model.v = 0;
        },
        take: (_step, data) => {
          if (flags.take && data.text === 'C') refuse('take');
          return animation(6, () => (model.v = 1));
        },
        takeout: () => animation(5, () => (model.v = 0)),
        hold: () => 12,
        whileOnAir: () => {
          model.loop++;
          let cancelled = false;
          return {
            finished: new Promise<void>(() => {}),
            finish() {},
            cancel() {
              if (cancelled) return;
              cancelled = true;
              model.loop--;
            },
          };
        },
        update: (prev, next) =>
          prev.text !== next.text
            ? undefined
            : {
                out: flags.noOut ? undefined : () => animation(4, () => {}),
                in: () => {
                  if (flags.in && next.share === 0) refuse('in');
                  return animation(4, () => {});
                },
              },
        actions: { bump: () => animation(5, () => model.bumps++) },
      };
    },
  });
  const tag = `fuzz-overlap-${++tags}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as unknown as Record<
    string,
    (params: unknown) => Promise<unknown>
  >;
  document.body.append(element as unknown as HTMLElement);
  await element.load!(realTime);

  const calls: Promise<unknown>[] = [];
  const log: string[] = [];
  for (let i = 0, n = 3 + Math.floor(r() * 9); i < n; i++) {
    const k = r();
    const params: Record<string, unknown> = {};
    if (r() < 0.2) params.skipAnimation = true;
    let method: string;
    if (k < 0.35) {
      method = 'playAction';
      if (stepCount > 1 && r() < 0.3) params.goto = Math.floor(r() * 3);
    } else if (k < 0.5) {
      method = 'stopAction';
    } else if (k < 0.88) {
      method = 'updateAction';
      params.data =
        r() < 0.6
          ? { share: Math.floor(r() * 6) / 5 }
          : { text: 'ABC'[Math.floor(r() * 3)] };
    } else {
      method = 'customAction';
      params.id = 'bump';
      params.payload = null;
    }
    log.push(`${method}(${JSON.stringify(params)})`);
    calls.push(
      element[method]!(params).then((result) => {
        log.push(`  ${method} -> ${JSON.stringify(result)}`);
        return result;
      })
    );
    if (r() < 0.6) await sleep(Math.floor(r() * 9));
  }
  const resolved = await Promise.race([
    Promise.all(calls).then(() => true),
    sleep(1500).then(() => false),
  ]);
  const say = (what: string) =>
    fails.push(
      `seed ${seed} stepCount ${stepCount} flags ${Object.keys(flags).filter((f) => flags[f])}: ${what}\n  model ${JSON.stringify(model)} onAir ${graphic.onAir} step ${graphic.currentStep} data ${JSON.stringify(graphic.data)}\n  ${log.join('\n  ')}`
    );
  if (!resolved) return void say('a call did not resolve');
  // Past the last animation, and a stepCount 0 graphic's hold. Waited for
  // rather than slept: with 40 sequences at once on a loaded machine, a
  // fixed time can end before the timers do. Checked below either way.
  const settled = () => model.live === 0 && !(stepCount === 0 && graphic.onAir);
  for (const start = Date.now(); !settled() && Date.now() - start < 1500;) {
    await sleep(5);
  }
  await sleep(15);
  if (model.text !== graphic.data.text || model.share !== graphic.data.share) {
    say('what is drawn differs from the data');
  } else if (graphic.onAir && model.v !== 1) {
    say('on air but not shown');
  } else if (!graphic.onAir && model.v !== 0) {
    say('off air but shown');
  } else if (model.live !== 0) {
    say('animations left running');
  } else if (model.loop !== (graphic.onAir ? 1 : 0)) {
    say('the whileOnAir loop does not run exactly while on air');
  } else if (stepCount === 0 && graphic.onAir) {
    say('stepCount 0 still on air after its hold');
  }
  await element.dispose!({});
}
