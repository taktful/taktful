import { defineGraphic, gdd } from '@taktful/schema';
import { gsap } from 'gsap';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type Graphic,
  type GraphicController,
  elementOf,
  ografElement,
  type OgrafElementConstructor,
  type OgrafGraphic,
  type Segment,
  UnsupportedError,
  type ScheduledAction,
} from '@taktful/core';
import { planSchedule } from '@taktful/core/plan';
import { createGsapGraphic, gsapElement, type GsapHooks } from '../src/gsap.ts';

/** Updates in non-real-time schedules animate as they do in real time. */

const play = (timestamp: number, params = {}): ScheduledAction => ({
  timestamp,
  action: { type: 'playAction', params },
});
const stop = (timestamp: number, params = {}): ScheduledAction => ({
  timestamp,
  action: { type: 'stopAction', params },
});
const update = (
  timestamp: number,
  data: object,
  params = {}
): ScheduledAction => ({
  timestamp,
  action: { type: 'updateAction', params: { data, ...params } },
});

const schema = gdd.object({
  text: gdd.singleLine({ default: 'A' }),
  share: gdd.number({ default: 0.2 }),
});
type Data = { text: string; share: number };
const nonRealTime = {
  renderType: 'non-realtime',
  renderCharacteristics: {},
} as const;

afterEach(() => {
  document.body.replaceChildren();
  // GSAP's flag is the whole page's: one left set by a revert that threw
  // would be set for every test after it.
  const core = gsap.core as unknown as { reverting(): unknown };
  expect(!!core.reverting()).toBe(false);
});

let count = 0;
function create<D extends Parameters<typeof gsapElement>[0]>(
  Element: OgrafElementConstructor<D>
): OgrafGraphic<D> {
  const tag = `nrt-update-${++count}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<D>;
  document.body.append(element);
  return element;
}

/**
 * A GSAP graphic on a plain object: `v` shows it (take 0.5 s, takeout
 * 0.4 s), `text` is rendered, `score` is animated only by updates (in
 * neither rest() nor take, as the scoreboard's score), and `bar` grows to
 * the share render() sets, from where it is.
 */
function graphic(
  hooks: (model: Model) => Partial<GsapHooks<any>> = () => ({}),
  options: { stepCount?: number } = {}
) {
  const descriptor = defineGraphic({
    id: 'nrt-update',
    name: 'NRT update',
    schema,
    stepCount: options.stepCount ?? 1,
    supportsNonRealTime: true,
  });
  const model: Model = {
    v: 0,
    text: '',
    score: 1,
    bar: 0,
    target: 0,
    updates: 0,
  };
  // The controller itself, as an element of your own holds it: setup()
  // gets only the Graphic, and the tests read the plan.
  let controller!: GraphicController<typeof descriptor, gsap.core.Timeline>;
  const element = create(
    elementOf(
      descriptor,
      (host) =>
        (controller = createGsapGraphic(host, descriptor, {
          url: 'https://x/u.mjs',
          setup: () => {
            return {
              render(data: Data) {
                model.text = data.text;
                model.target = data.share;
              },
              rest: () => [[model, { v: 0, bar: 0 }]],
              take: () =>
                gsap
                  .timeline()
                  .to(model, { v: 1, duration: 0.5, ease: 'none' })
                  .to(model, { bar: () => model.target, duration: 0.5 }, 0),
              takeout: () =>
                gsap
                  .timeline()
                  .to(model, { v: 0, duration: 0.4, ease: 'none' }),
              // In place: the score fades out and in, the bar moves on.
              update() {
                model.updates++;
                return {
                  out: () =>
                    gsap
                      .timeline()
                      .to(model, { score: 0, duration: 0.2, ease: 'none' }),
                  in: () =>
                    gsap
                      .timeline()
                      .fromTo(
                        model,
                        { score: 0 },
                        { score: 1, duration: 0.2, ease: 'none' }
                      )
                      .to(
                        model,
                        {
                          bar: () => model.target,
                          duration: 0.2,
                          ease: 'none',
                        },
                        0
                      ),
                };
              },
              ...hooks(model),
            } as GsapHooks<typeof descriptor>;
          },
        }))
    )
  );
  const at = async (ms: number) => {
    await element.goToTime!({ timestamp: ms });
    const { v, text, score, bar } = model;
    return { v, text, score, bar };
  };
  const schedule = async (entries: ScheduledAction[]) => {
    await element.load(nonRealTime);
    return element.setActionsSchedule!({ schedule: entries });
  };
  return { element, model, at, schedule, controller: () => controller };
}

interface Model {
  v: number;
  text: string;
  score: number;
  bar: number;
  target: number;
  updates: number;
}

/** The same length for every kind of segment. */
const everyKind = (ms: number) => ({
  take: ms,
  takeout: ms,
  step: ms,
  custom: ms,
  updateOut: ms,
  updateIn: ms,
});

const close = (value: number, expected: number) =>
  expect(value).toBeCloseTo(expected, 3);

describe('in place', () => {
  test('out, the new data, in, at the times the animations take', async () => {
    const g = graphic();
    await g.schedule([play(0), update(1000, { text: 'B', share: 0.6 })]);
    const before = await g.at(900);
    expect(before).toMatchObject({ text: 'A', score: 1 });
    close(before.bar, 0.2);
    // Out 1000-1200: the old text fades.
    const out = await g.at(1100);
    expect(out.text).toBe('A');
    close(out.score, 0.5);
    // In 1200-1400: the new text, and the bar moves on from 0.2 to 0.6.
    const into = await g.at(1300);
    expect(into.text).toBe('B');
    close(into.score, 0.5);
    expect(into.bar).toBeGreaterThan(0.2);
    expect(into.bar).toBeLessThan(0.6);
    const after = await g.at(2000);
    expect(after).toMatchObject({ text: 'B', score: 1 });
    close(after.bar, 0.6);
  });

  test('an in built with fromTo does not show its start before the update', async () => {
    const g = graphic();
    await g.schedule([play(0), update(2000, { text: 'B' })]);
    // The score is in neither rest() nor take: untouched until the update.
    expect((await g.at(0)).score).toBe(1);
    expect((await g.at(1000)).score).toBe(1);
    close((await g.at(2100)).score, 0.5);
  });

  test('skipped, it shows the new data at its time and nothing before', async () => {
    const g = graphic();
    await g.schedule([
      play(0),
      update(2000, { text: 'B' }, { skipAnimation: true }),
    ]);
    expect(await g.at(1000)).toMatchObject({ text: 'A', score: 1 });
    expect(await g.at(2000)).toMatchObject({ text: 'B', score: 1 });
  });

  test('both halves of an update come from one update() call', async () => {
    const calls: string[] = [];
    let call = 0;
    const g = graphic((model) => ({
      update() {
        const id = ++call;
        return {
          out: () => {
            calls.push(`out ${id}`);
            return gsap.timeline().to(model, { score: 0, duration: 0.2 });
          },
          in: () => {
            calls.push(`in ${id}`);
            return gsap.timeline().to(model, { score: 1, duration: 0.2 });
          },
        };
      },
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    // The first frame plans the schedule, building every part once.
    await g.at(0);
    calls.length = 0;
    // Out built at 1100, in at 1300: forwards, in two seeks.
    await g.at(1100);
    await g.at(1300);
    // Backwards: replayed from the start, with a new call.
    await g.at(1250);
    const pairs = calls.map((c) => c.split(' ')[1]);
    expect(calls.map((c) => c.split(' ')[0])).toEqual([
      'out',
      'in',
      'out',
      'in',
    ]);
    expect(pairs[0]).toBe(pairs[1]);
    expect(pairs[2]).toBe(pairs[3]);
    expect(pairs[2]).not.toBe(pairs[0]);
  });

  test('an in that refuses takes the graphic off air with the old data', async () => {
    const g = graphic((model) => ({
      update: () => ({
        out: () =>
          gsap.timeline().to(model, { score: 0, duration: 0.2, ease: 'none' }),
        in() {
          throw new UnsupportedError('No');
        },
      }),
    }));
    await g.schedule([play(0), update(1000, { text: 'B' }), play(3000)]);
    close((await g.at(1100)).score, 0.5);
    const after = await g.at(1500);
    expect(after.v).toBe(0);
    expect(after.text).toBe('A');
    // Played again, it takes in with the old data.
    expect(await g.at(4000)).toMatchObject({ v: 1, text: 'A' });
  });

  test('frames are the same forwards, backwards and shuffled', async () => {
    const g = graphic();
    await g.schedule([
      play(0),
      update(1000, { text: 'B', share: 0.6 }),
      update(1050, { text: 'C', share: 0.9 }),
      stop(3000),
      play(4000),
      update(4100, { text: 'D' }, { skipAnimation: true }),
    ]);
    const times = [
      0, 250, 900, 1100, 1300, 1450, 2000, 3200, 3600, 4100, 4300, 6000,
    ];
    const forward = [];
    for (const t of times) forward.push(await g.at(t));
    for (const [i, t] of [...times.entries()].reverse()) {
      expect(await g.at(t), `${t} ms backwards`).toEqual(forward[i]);
    }
    for (const i of [7, 2, 11, 0, 5, 9, 1, 10, 4, 8, 3, 6]) {
      expect(await g.at(times[i]!), `${times[i]} ms shuffled`).toEqual(
        forward[i]
      );
    }
  });
});

describe('retake', () => {
  test('without update(): takeout with the old data, take with the new', async () => {
    const g = graphic(() => ({ update: undefined }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    // Takeout 1000-1400, take 1400-1900.
    const out = await g.at(1200);
    expect(out.text).toBe('A');
    close(out.v, 0.5);
    const into = await g.at(1650);
    expect(into.text).toBe('B');
    close(into.v, 0.5);
  });

  test('keeps the auto-out deadline and the time on air', () => {
    const plan = planSchedule({
      entries: [play(0), update(200, { text: 'B' })],
      initial: { text: 'A' },
      stepCount: 0,
      merge: (data, patch) => ({ ...data, ...(patch as object) }),
      hold: () => 1000,
      update: () => 'retake',
      duration: (segment) =>
        ({ take: 100, takeout: 100 })[segment.kind as 'take'] ?? 0,
    });
    expect(plan.segments.map((s) => [s.kind, s.start])).toEqual([
      ['take', 0],
      ['takeout', 200],
      ['take', 300],
      // 100 + 1000 after the first take, not after the retake.
      ['takeout', 1100],
    ]);
    expect(plan.stateAt(350)).toMatchObject({
      phase: 'in',
      onAirSince: 0,
      update: { prev: { text: 'A' }, next: { text: 'B' } },
    });
  });
});

describe('planner', () => {
  const lengths = { take: 400, takeout: 300, updateOut: 200, updateIn: 200 };
  const planned = (entries: ScheduledAction[]) =>
    planSchedule({
      entries,
      initial: { text: 'A' },
      stepCount: 1,
      merge: (data, patch) => ({ ...data, ...(patch as object) }),
      hold: () => 0,
      update: () => 'in-place',
      duration: (segment: Segment<{ text: string }>) =>
        lengths[segment.kind as keyof typeof lengths] ?? 0,
    });

  test('the data never changes inside an animation: an update during a takeout waits', () => {
    const plan = planned([play(0), stop(1000), update(1100, { text: 'B' })]);
    // Off air once the takeout (1000-1300) ends.
    expect(plan.dataChanges.map((c) => [c.at, c.requested])).toEqual([
      [1300, 1100],
    ]);
    expect(plan.dataAt(1200).text).toBe('A');
    expect(plan.dataAt(1300).text).toBe('B');
  });

  test('a burst of updates during an animation is merged, the newest wins', () => {
    const entries = [play(0)];
    for (let i = 0; i < 10; i++)
      entries.push(update(100 + i * 30, { text: `${i}` }));
    const plan = planned(entries);
    // All arrive during the take (0-400): one update, at its end.
    expect(plan.segments.map((s) => s.kind)).toEqual([
      'take',
      'updateOut',
      'updateIn',
    ]);
    expect(plan.dataAt(1000).text).toBe('9');
  });

  test('phases and the update for a graphic that draws its own frames', () => {
    const plan = planned([play(0), update(1000, { text: 'B' })]);
    expect(plan.stateAt(1100)).toMatchObject({
      phase: 'updateOut',
      progress: 0.5,
      data: { text: 'A' },
      update: { prev: { text: 'A' }, next: { text: 'B' } },
    });
    expect(plan.stateAt(1300)).toMatchObject({
      phase: 'updateIn',
      data: { text: 'B' },
    });
    expect(plan.stateAt(1500)).toMatchObject({
      phase: 'on',
      update: undefined,
    });
  });

  test('a refused update changes nothing', () => {
    const plan = planSchedule({
      entries: [play(0), update(1000, { text: 'B' })],
      initial: { text: 'A' },
      stepCount: 1,
      merge: (data, patch) => ({ ...data, ...(patch as object) }),
      hold: () => 0,
      update: () => null,
      duration: () => 100,
    });
    expect(plan.segments.map((s) => s.kind)).toEqual(['take']);
    expect(plan.dataChanges).toEqual([]);
  });
});

describe('controller', () => {
  test('lengths per kind may be functions of the segment', async () => {
    const descriptor = defineGraphic({
      id: 'lengths',
      name: 'L',
      schema,
      supportsNonRealTime: true,
    });
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/l.mjs',
        setup(g) {
          graphic = g;
          return { seek() {}, update: () => ({}) };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({
      schedule: [
        play(0),
        update(1000, { text: 'B' }),
        update(2000, { share: 1 }),
      ],
    });
    const lengths = {
      take: 100,
      // Only a new text animates.
      updateOut: (s: Segment<Data>) =>
        s.update!.prev.text !== s.update!.next.text ? 200 : 0,
    };
    const plan = graphic.planned(lengths);
    expect(
      plan.segments.filter((s) => s.kind === 'updateOut').map((s) => s.duration)
    ).toEqual([200, 0]);
  });

  test('an update refused, then another: the data after it is prepared too', async () => {
    const prepared: string[] = [];
    const g = graphic(() => ({
      prepare(data: Data) {
        prepared.push(`${data.text}/${data.share}`);
        return data.text;
      },
      update(prev: Data, next: Data) {
        if (next.text === 'no') throw new UnsupportedError('No');
        return {};
      },
    }));
    await g.schedule([
      play(0),
      update(1000, { text: 'no' }),
      update(2000, { share: 0.9 }),
    ]);
    await g.at(3000);
    // From the entries: A, no, no+0.9. From the plan: A+0.9, the data the
    // graphic shows after the refused update.
    expect(prepared).toContain('A/0.9');
    expect((await g.at(3000)).text).toBe('A');
  });
});

describe('review: moot 2, round 1', () => {
  test('an update off air shows its data from its time on', async () => {
    const g = graphic();
    await g.schedule([play(0), stop(1000), update(2000, { text: 'B' })]);
    expect((await g.at(2500)).text).toBe('B');
    expect(g.controller().data.text).toBe('B');
    expect((await g.at(1500)).text).toBe('A');
    expect((await g.at(3000)).text).toBe('B');
  });

  test('merged updates take the newest skipAnimation', () => {
    const plan = planSchedule({
      entries: [
        play(0),
        update(100, { text: 'B' }),
        update(200, { text: 'C' }, { skipAnimation: true }),
      ],
      initial: { text: 'A' },
      stepCount: 1,
      merge: (data, patch) => ({ ...data, ...(patch as object) }),
      hold: () => 0,
      update: () => 'in-place',
      duration: (segment) =>
        ({ take: 1000, updateOut: 200, updateIn: 200 })[
          segment.kind as 'take'
        ] ?? 0,
    });
    expect(plan.segments.map((s) => [s.kind, s.duration, s.skip])).toEqual([
      ['take', 1000, false],
      ['updateOut', 0, true],
      ['updateIn', 0, true],
    ]);
    expect(plan.dataAt(1000).text).toBe('C');
  });

  test('a negative hold takes out at once, in a schedule as in real time', () => {
    const plan = planSchedule({
      entries: [play(0)],
      initial: { text: 'A' },
      stepCount: 0,
      merge: (data) => data,
      hold: () => -1,
      duration: () => 100,
    });
    expect(plan.segments.map((s) => [s.kind, s.start])).toEqual([
      ['take', 0],
      ['takeout', 100],
    ]);
  });

  test('data whose prepare refuses keeps its update out of the plan', async () => {
    const g = graphic(() => ({
      prepare(data: Data) {
        // Only the data the plan derives after the refused update: the
        // entries alone give no/0.9, which is fine.
        if (data.text === 'A' && data.share === 0.9) {
          throw new UnsupportedError('No such share');
        }
        return data.text;
      },
      update(_prev: Data, next: Data) {
        if (next.text === 'no') throw new UnsupportedError('No');
        return {};
      },
    }));
    await g.schedule([
      play(0),
      update(1000, { text: 'no' }),
      // On its own it would be A/0.9, which prepare refuses.
      update(2000, { share: 0.9 }),
    ]);
    await g.at(3000);
    expect(g.model.target).toBe(0.2);
    expect(g.controller().data).toEqual({ text: 'A', share: 0.2 });
  });
});

describe('review: moot 2, round 2', () => {
  test.each([true, false])(
    'after a refused in(), the recovery renders unprepared (requires preparation %s)',
    async (strict) => {
      const unprepared: string[] = [];
      const g = graphic((model) => ({
        prepare: (data: Data) => ({ for: `${data.text}/${data.share}` }),
        render(data: Data, prepared: { for: string } | undefined) {
          // Only the recovery may lack preparation. The later update
          // derives A/0.9 from the old data and needs its own preparation.
          if (!strict && prepared === undefined) {
            unprepared.push(`${data.text}/${data.share}`);
          } else if (prepared?.for !== `${data.text}/${data.share}`) {
            throw new Error(`unprepared ${data.text}/${data.share}`);
          }
          model.text = data.text;
          model.target = data.share;
        },
        update: (_prev: Data, next: Data) => ({
          in() {
            if (next.text === 'B') throw new UnsupportedError('No B');
            return undefined;
          },
        }),
      }));
      await g.schedule([
        play(0),
        update(1000, { text: 'B' }),
        update(2000, { share: 0.9 }),
        play(3000),
      ]);
      if (strict) {
        expect(await g.element.goToTime!({ timestamp: 4000 })).toEqual({
          statusCode: 500,
          statusMessage: 'unprepared A/0.2',
        });
        return;
      }
      // Past the refused update, which the seek answers (item 82).
      expect(await g.element.goToTime!({ timestamp: 4000 })).toEqual({
        statusCode: 400,
        statusMessage: 'No B',
      });
      expect(unprepared).toContain('A/0.2');
      expect(unprepared).not.toContain('A/0.9');
      expect(g.model.target).toBe(0.9);
    }
  );

  test('two updates with the same data each get their own update() call', async () => {
    const live: { o: number }[] = [];
    const g = graphic((model) => ({
      render(data: Data) {
        model.text = data.text;
        // A new element for every render, as a template does.
        live.push({ o: 1 });
      },
      update: () => {
        const target = live.at(-1)!;
        return {
          out: () =>
            gsap.timeline().to(target, { o: 0, duration: 0.2, ease: 'none' }),
        };
      },
    }));
    await g.schedule([
      play(0),
      update(1000, { text: 'B' }),
      update(2000, { text: 'A' }),
      update(3000, { text: 'B' }),
    ]);
    await g.at(3100);
    // The element on screen during the third update's out is the one fading.
    expect(live.at(-1)!.o).toBeCloseTo(0.5, 3);
  });

  test('a render that refuses off-air data leaves that update out', async () => {
    const g = graphic((model) => ({
      render(data: Data) {
        if (data.text === 'bad') throw new UnsupportedError('Bad text');
        model.text = data.text;
      },
    }));
    const result = await g.schedule([update(10, { text: 'bad' }), play(100)]);
    expect(result).toBeUndefined();
    expect((await g.at(50)).text).toBe('A');
    expect(await g.at(1000)).toMatchObject({ text: 'A', v: 1 });
  });

  test('a refused prepare merged with a later update is shown as merged', async () => {
    const g = graphic(() => ({
      prepare(data: Data) {
        if (data.share === 0.5) throw new UnsupportedError('Not 0.5');
        return data.text;
      },
    }));
    // Both arrive during the take (0-500): merged into one, which is fine.
    const result = (await g.schedule([
      play(0),
      update(100, { text: 'C', share: 0.5 }),
      update(200, { share: 0.7 }),
    ])) as { v_problems?: string[] };
    expect(result.v_problems).toEqual([
      'At 100 ms: Not 0.5; left out unless merged with a later update',
    ]);
    await g.at(2000);
    expect(g.controller().data).toEqual({ text: 'C', share: 0.7 });
  });

  test('planSchedule() takes entries without params', () => {
    const plan = planSchedule({
      entries: [{ timestamp: 0, action: { type: 'playAction' } }] as never,
      initial: { text: 'A' },
      stepCount: 1,
      merge: (data) => data,
      hold: () => 0,
      duration: () => 100,
    });
    expect(plan.segments.map((s) => s.kind)).toEqual(['take']);
  });
});

describe('review: moot 2, round 3', () => {
  test('hooks see onAir and currentStep as the schedule has them', async () => {
    const seen: string[] = [];
    const g = graphic((model) => ({
      takeout: () => {
        seen.push(`takeout onAir=${g.controller().onAir}`);
        return gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' });
      },
    }));
    await g.schedule([play(0), stop(1000)]);
    await g.at(1200);
    expect(seen.at(-1)).toBe('takeout onAir=true');
    expect(g.controller().onAir).toBe(true);
    // The step stays shown until the takeout ends, as in real time.
    expect(g.controller().currentStep).toBe(0);
    await g.at(500);
    expect(g.controller().currentStep).toBe(0);
    await g.at(3000);
    expect(g.controller().onAir).toBe(false);
  });

  test('update() decides each update in the state it happens in', () => {
    const plan = planSchedule({
      entries: [
        play(0),
        update(1000, { text: 'B' }),
        play(2000, { goto: 1 }),
        update(3000, { text: 'C' }),
      ],
      initial: { text: 'A' },
      stepCount: 2,
      merge: (data, patch) => ({ ...data, ...(patch as object) }),
      hold: () => 0,
      // In place at step 0, a retake at step 1.
      update: (_prev, _next, state) =>
        state.step === 0 ? 'in-place' : 'retake',
      duration: () => 100,
    });
    expect(plan.segments.map((s) => s.kind)).toEqual([
      'take',
      'updateOut',
      'updateIn',
      'step',
      'takeout',
      'take',
    ]);
  });

  test('a refused prepare on air: the out plays, then off air, as in real time', () => {
    const planned = (outLength: number | undefined) =>
      planSchedule({
        entries: [play(0), update(1000, { text: 'bad' })],
        initial: { text: 'A' },
        stepCount: 1,
        merge: (data, patch) => ({ ...data, ...(patch as object) }),
        hold: () => 0,
        update: () => 'in-place',
        refused: (data) => data.text === 'bad',
        duration: (segment) => (segment.kind === 'updateOut' ? outLength : 100),
      });
    const withOut = planned(200);
    expect(withOut.segments.map((s) => [s.kind, s.start])).toEqual([
      ['take', 0],
      ['updateOut', 1000],
      ['cut', 1200],
    ]);
    expect(withOut.stateAt(1500).onAir).toBe(false);
    expect(withOut.dataAt(2000).text).toBe('A');
    // No out animation: nothing changes.
    const without = planned(undefined);
    expect(without.segments.map((s) => s.kind)).toEqual(['take']);
    expect(without.stateAt(1500).onAir).toBe(true);
  });

  test('an entry asked for before the deadline but waiting runs before the take-out', () => {
    const plan = planSchedule({
      entries: [
        play(0),
        {
          timestamp: 900,
          action: { type: 'customAction', params: { id: 'a', payload: null } },
        },
        {
          timestamp: 950,
          action: { type: 'customAction', params: { id: 'b', payload: null } },
        },
      ],
      initial: { text: 'A' },
      stepCount: 0,
      merge: (data) => data,
      // Deadline at 1000 (take 0-100, hold 900).
      hold: () => 900,
      duration: (segment) => (segment.kind === 'custom' ? 300 : 100),
    });
    expect(plan.segments.map((s) => [s.kind, s.id ?? '', s.start])).toEqual([
      ['take', '', 0],
      ['custom', 'a', 900],
      ['custom', 'b', 1200],
      ['takeout', '', 1500],
    ]);
  });

  test('the controller asks update() with currentStep as the plan has it', async () => {
    const g = graphic(
      () => ({
        // In place at step 0, a retake at step 1.
        update: () => (g.controller().currentStep === 0 ? {} : undefined),
      }),
      { stepCount: 2 }
    );
    await g.schedule([
      play(0),
      update(1000, { text: 'B' }),
      play(2000, { goto: 1 }),
      update(3000, { text: 'C' }),
    ]);
    const plan = g.controller().planned(everyKind(100));
    expect(plan.segments.map((s) => s.kind)).toEqual([
      'take',
      'updateOut',
      'updateIn',
      'step',
      'takeout',
      'take',
    ]);
  });

  test('a prepare that fails once is tried again by the next seek', async () => {
    let failures = 1;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const rendered: unknown[] = [];
    const g = graphic((model) => ({
      prepare(data: Data) {
        // Data the plan derives after the refused update.
        if (data.text === 'A' && data.share === 0.9 && failures-- > 0) {
          throw new Error('network');
        }
        return `${data.text}/${data.share}`;
      },
      render(data: Data, prepared: unknown) {
        rendered.push(prepared);
        model.text = data.text;
      },
      update(_prev: Data, next: Data) {
        if (next.text === 'no') throw new UnsupportedError('No');
        return {};
      },
    }));
    await g.schedule([
      play(0),
      update(1000, { text: 'no' }),
      update(2000, { share: 0.9 }),
    ]);
    expect((await g.element.goToTime!({ timestamp: 3000 }))?.statusCode).toBe(
      500
    );
    // Drawn now, past the refused update, which the seek answers (item 82).
    expect(await g.element.goToTime!({ timestamp: 3000 })).toEqual({
      statusCode: 400,
      statusMessage: 'No',
    });
    expect(rendered.at(-1)).toBe('A/0.9');
    errors.mockRestore();
  });
});

describe('review: moot 2, round 4', () => {
  test('update() sees the new data in graphic.data, as in real time', async () => {
    const g = graphic((model) => ({
      // In place, with a fading out, only when graphic.data is already the
      // new data: when planned, and when replayed.
      update: (_prev: Data, next: Data) =>
        g.controller().data.text === next.text
          ? {
              out: () =>
                gsap
                  .timeline()
                  .to(model, { score: 0, duration: 0.2, ease: 'none' }),
            }
          : undefined,
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    const plan = g.controller().planned(everyKind(100));
    expect(plan.segments.map((s) => s.kind)).toEqual([
      'take',
      'updateOut',
      'updateIn',
    ]);
    expect((await g.at(1100)).score).toBeCloseTo(0.5, 3);
    expect((await g.at(2000)).text).toBe('B');
  });

  test("an update's out and a retake's takeout see the new data in graphic.data", async () => {
    // Real time sets the new data before either is built.
    const target = (g: { controller: () => { data: Data } }) =>
      g.controller().data.text === 'B' ? 0 : 0.5;
    const inPlace = graphic((model) => ({
      update: () => ({
        out: () =>
          gsap.timeline().to(model, {
            score: target(inPlace),
            duration: 0.2,
            ease: 'none',
          }),
      }),
    }));
    await inPlace.schedule([play(0), update(1000, { text: 'B' })]);
    expect((await inPlace.at(1100)).score).toBeCloseTo(0.5, 3);

    const retake = graphic((model) => ({
      update: () => undefined,
      takeout: () =>
        gsap.timeline().to(model, {
          v: target(retake),
          duration: 0.4,
          ease: 'none',
        }),
    }));
    await retake.schedule([play(0), update(1000, { text: 'B' })]);
    expect((await retake.at(1200)).v).toBeCloseTo(0.5, 3);
    // The old data is still what is rendered during the first half.
    expect((await retake.at(1200)).text).toBe('A');
  });

  test('render() checked ahead of a frame sees that data in graphic.data', async () => {
    const g = graphic(() => ({
      render(data: Data) {
        if (g.controller().data.text === '') {
          throw new UnsupportedError('No text');
        }
        g.model.text = data.text;
      },
    }));
    await g.schedule([update(100, { text: '' }), play(200)]);
    // Refused off air, as in real time: the old data stays, and the seek
    // answers the refusal (item 82).
    expect(await g.element.goToTime!({ timestamp: 1000 })).toEqual({
      statusCode: 400,
      statusMessage: 'No text',
    });
    expect(g.model.text).toBe('A');
    expect(g.controller().data.text).toBe('A');
  });

  test('a refused prepare with no out animation, skipped, changes nothing', () => {
    const plan = planSchedule({
      entries: [
        play(0),
        update(1000, { text: 'bad' }, { skipAnimation: true }),
      ],
      initial: { text: 'A' },
      stepCount: 1,
      merge: (data, patch) => ({ ...data, ...(patch as object) }),
      hold: () => 0,
      update: () => 'in-place',
      refused: (data) => (data.text === 'bad' ? 'prepare' : undefined),
      // update() returns {}: no out, no in.
      duration: (segment) => (segment.kind === 'take' ? 100 : undefined),
    });
    expect(plan.segments.map((s) => s.kind)).toEqual(['take']);
    expect(plan.stateAt(2000).onAir).toBe(true);
  });

  test('a render refusal on air goes off air even with no out animation', () => {
    const plan = planSchedule({
      entries: [play(0), update(1000, { text: 'bad' })],
      initial: { text: 'A' },
      stepCount: 1,
      merge: (data, patch) => ({ ...data, ...(patch as object) }),
      hold: () => 0,
      update: () => 'in-place',
      refused: (data) => (data.text === 'bad' ? 'render' : undefined),
      duration: (segment) => (segment.kind === 'take' ? 100 : undefined),
    });
    expect(plan.segments.map((s) => s.kind)).toEqual([
      'take',
      'updateOut',
      'cut',
    ]);
    expect(plan.stateAt(2000).onAir).toBe(false);
    expect(plan.dataAt(2000).text).toBe('A');
  });
});

describe('review: moot 2, rounds 5 to 10', () => {
  const custom = (timestamp: number, id: string): ScheduledAction => ({
    timestamp,
    action: { type: 'customAction', params: { id, payload: null } },
  });

  test('a skipped out animation with a refused prepare still goes off air', async () => {
    // Decided by whether the out animated, not by its length.
    const g = graphic((model) => ({
      prepare(data: Data) {
        if (data.share === 0.8) throw new UnsupportedError('No');
      },
      update: () => ({
        out: () => gsap.timeline().to(model, { score: 0, duration: 0.2 }),
      }),
    }));
    await g.schedule([
      play(0),
      update(1000, { share: 0.8 }, { skipAnimation: true }),
    ]);
    await g.at(2000);
    expect(g.controller().onAir).toBe(false);
  });

  test('render() refusing on air with no out animation goes off air (GSAP)', async () => {
    const g = graphic((model) => ({
      render(data: Data) {
        if (data.share === 0.6) throw new UnsupportedError('No');
        model.text = data.text;
      },
      update: () => ({}),
    }));
    await g.schedule([play(0), update(1000, { share: 0.6 })]);
    await g.at(2000);
    expect(g.controller().onAir).toBe(false);
  });

  test('a seek that fails part way leaves nothing built for the next', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const descriptor = defineGraphic({
      id: 'failing-seek',
      name: 'Failing seek',
      schema,
      supportsNonRealTime: true,
      customActions: [{ id: 'bump', name: 'Bump', schema: null }],
    });
    const model = { v: 0, c: 0 };
    // Broken for one seek: hooks run again for every plan, so a count of
    // calls would say nothing about which seek breaks.
    let broken = false;
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/f.mjs',
        setup: () => ({
          rest: () => [[model, { v: 0 }]],
          take: () =>
            gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' }),
          actions: {
            bump: () => {
              if (broken) throw new Error('Broken');
              return gsap
                .timeline()
                .to(model, { c: 1, duration: 0.2, ease: 'none' });
            },
          },
        }),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({
      schedule: [play(0), custom(1000, 'bump')],
    });
    const seek = (timestamp: number) => element.goToTime!({ timestamp });
    expect((await seek(100))?.statusCode).toBe(200);
    expect(model.v).toBeCloseTo(0.2, 5);
    broken = true;
    expect((await seek(1100))?.statusCode).toBe(500);
    broken = false;
    expect((await seek(300))?.statusCode).toBe(200);
    expect(model.v).toBeCloseTo(0.6, 5);
    errors.mockRestore();
  });

  test('prepare() sees the data it prepares in graphic.data', async () => {
    // As in real time, where the update has set it by then.
    const g = graphic((model) => ({
      prepare: async () => g.controller().data.text,
      render(_data: Data, prepared: unknown) {
        model.text = String(prepared);
      },
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    expect((await g.at(500)).text).toBe('A');
    expect((await g.at(2000)).text).toBe('B');
  });

  test("a retake's take starts from what render() set, as in real time", async () => {
    // Real time: takeout, rest state, render the new data, take. The rest
    // state is not applied again over what render() set.
    const g = graphic((model) => ({
      render(data: Data) {
        model.text = data.text;
        model.bar = data.share;
      },
      update: () => undefined,
      take: () =>
        gsap.timeline().to(model, { bar: 1, duration: 0.5, ease: 'none' }),
    }));
    await g.schedule([play(0), update(1000, { share: 0.6 })]);
    // The first take starts from the rest state the load left: 0.
    expect((await g.at(250)).bar).toBeCloseTo(0.5, 3);
    // Takeout 1000-1400, then the take from 0.6 to 1.
    expect((await g.at(1650)).bar).toBeCloseTo(0.8, 3);
  });

  test('the planning pass applies the rest state after a cut, as replay does', async () => {
    // A take that reads the screen: long from on screen, short from rest.
    const g = graphic((model) => ({
      update: () => ({
        in: () => {
          throw new UnsupportedError('No');
        },
      }),
      take: () =>
        gsap.timeline().to(model, {
          v: 1,
          duration: model.v > 0.5 ? 2 : 0.5,
          ease: 'none',
        }),
    }));
    await g.schedule([
      play(0),
      update(1000, { text: 'B' }),
      play(3000),
      stop(3600),
    ]);
    // Cut at 1000; the take from rest ends at 3500, so the stop plays at
    // 3600 and is a quarter through at 3700.
    expect((await g.at(3700)).v).toBeCloseTo(0.75, 3);
  });

  test('the planning pass starts from the load data at rest, as replay does', async () => {
    // render() sets what the rest state sets too; the take reads it.
    const g = graphic((model) => ({
      render(data: Data) {
        model.text = data.text;
        model.bar = data.share;
      },
      take: () =>
        gsap.timeline().to(model, {
          bar: 1,
          duration: 1 - model.bar,
          ease: 'none',
        }),
    }));
    await g.schedule([play(0), stop(1500)]);
    // From rest (0): one second.
    expect((await g.at(900)).bar).toBeCloseTo(0.9, 3);
  });

  test('a retake takeout the planner drops leaves no rest state behind', async () => {
    // The data refused, the takeout not animated: nothing changes, as in
    // real time, so the step after it starts from on screen.
    const g = graphic(
      (model) => ({
        prepare(data: Data) {
          if (data.text === 'bad') throw new UnsupportedError('No');
        },
        update: () => undefined,
        takeout: () => undefined,
        step: () =>
          gsap.timeline().to(model, {
            score: 5,
            duration: model.v > 0.5 ? 2 : 0.5,
            ease: 'none',
          }),
      }),
      { stepCount: 2 }
    );
    await g.schedule([play(0), update(1000, { text: 'bad' }), play(2000)]);
    // Two seconds from on screen: half way at 3000.
    expect((await g.at(3000)).score).toBeCloseTo(3, 3);
  });

  test("a retake's take starts from the rest state its takeout gives way to", async () => {
    // Real time: takeout, rest state, render, take.
    const g = graphic((model) => ({
      update: () => undefined,
      takeout: () =>
        gsap.timeline().to(model, { v: 0.5, duration: 0.4, ease: 'none' }),
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    // Takeout 1000-1400 to 0.5; the take from rest (0) to 1, half way.
    expect((await g.at(1650)).v).toBeCloseTo(0.5, 3);
  });

  test('render() is checked in the state the plan shows the data in', async () => {
    // Refuses B off air only; the update shows it on air, as in real time.
    const g = graphic((model) => ({
      render(data: Data) {
        if (data.text === 'B' && !g.controller().onAir) {
          throw new UnsupportedError('Not off air');
        }
        model.text = data.text;
      },
      update: () => ({}),
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    expect((await g.at(1500)).text).toBe('B');
    expect(g.controller().onAir).toBe(true);
  });

  test('a killed timeline is done at once, as in real time', async () => {
    const g = graphic((model) => ({
      take: () => {
        const timeline = gsap
          .timeline()
          .to(model, { v: 1, duration: 1, ease: 'none' });
        timeline.kill();
        return timeline;
      },
    }));
    await g.schedule([play(0), stop(100)]);
    // Nothing animates, and the stop is not held up by a second of take:
    // it runs from 100, off screen by 500.
    expect((await g.at(50)).v).toBe(0);
    expect((await g.at(1200)).v).toBe(0);
  });

  test('seeking back renders the load data off air, whatever the last frame was', async () => {
    // Accepts A only off air, as the load and the take render it.
    const g = graphic((model) => ({
      render(data: Data) {
        if (data.text === 'A' && g.controller().onAir) {
          throw new UnsupportedError('Not on air');
        }
        model.text = data.text;
      },
      update: () => ({}),
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    expect((await g.at(1500)).text).toBe('B');
    expect(await g.element.goToTime!({ timestamp: 500 })).toEqual({
      statusCode: 200,
    });
    expect(g.model.text).toBe('A');
    // A new schedule plans from the load data off air too, though the frame
    // drawn last (and redrawn) is on air.
    await g.at(1500);
    expect(
      await g.element.setActionsSchedule!({
        schedule: [play(0), update(1000, { text: 'B' })],
      })
    ).toBeUndefined();
    expect(g.model.text).toBe('B');
  });

  test('prepare() runs off air in non-real time, whatever the last frame was', async () => {
    const g = graphic((model) => ({
      prepare: () => String(g.controller().onAir),
      render(_data: Data, prepared: unknown) {
        model.text = String(prepared);
      },
    }));
    const entries = [play(0), update(1000, { text: 'B' })];
    await g.schedule(entries);
    expect((await g.at(1500)).text).toBe('false');
    // Set again while the frame drawn last is on air: the same answer.
    await g.element.setActionsSchedule!({ schedule: entries });
    expect((await g.at(1500)).text).toBe('false');
  });

  test('render() is checked in the state a refused take leaves, not the one assumed', async () => {
    // The take refuses A; B is accepted off air only. Real time: the first
    // play is refused, B is rendered off air, the second play takes B.
    const g = graphic((model) => ({
      render(data: Data) {
        if (data.text === 'B' && g.controller().onAir) {
          throw new UnsupportedError('Not on air');
        }
        model.text = data.text;
      },
      take: (_step: number, data: Data) => {
        if (data.text === 'A') throw new UnsupportedError('Not A');
        return gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' });
      },
    }));
    await g.schedule([play(0), update(100, { text: 'B' }), play(200)]);
    expect((await g.at(1000)).text).toBe('B');
    expect(g.controller().onAir).toBe(true);
  });

  test('a kind left out of fixed lengths is no animation', async () => {
    const descriptor = defineGraphic({
      id: 'by-hand',
      name: 'By hand',
      schema,
      supportsNonRealTime: true,
    });
    let controller!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/h.mjs',
        setup: (g) => {
          controller = g;
          return {
            prepare(data: Data) {
              if (data.share === 0.8) throw new UnsupportedError('No');
            },
            seek() {},
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({
      schedule: [play(0), update(1000, { share: 0.8 })],
    });
    // No takeout length: the retake's takeout does not animate, so the
    // refused prepare changes nothing.
    expect(controller.stateAt(2000, { take: 500 }).onAir).toBe(true);
    // A takeout of length 0 is an animation: the graphic goes off air.
    expect(controller.stateAt(2000, { take: 500, takeout: 0 }).onAir).toBe(
      false
    );
  });
});

describe('review: core moot, round 1', () => {
  test('a hold() that refuses leaves its play out, as in real time', async () => {
    const g = graphic(
      () => ({
        hold(data: Data) {
          if (data.text === 'bad') throw new UnsupportedError('No hold');
          return 2000;
        },
      }),
      { stepCount: 0 }
    );
    await g.schedule([
      update(10, { text: 'bad' }),
      play(100),
      update(1000, { text: 'ok' }),
      play(1100),
    ]);
    // The first play refused: nothing on screen, no failure; the seek
    // answers the refusal (item 82).
    expect(await g.element.goToTime!({ timestamp: 300 })).toEqual({
      statusCode: 400,
      statusMessage: 'No hold',
    });
    close((await g.at(300)).v, 0);
    // The second plays, and takes itself out after its hold.
    close((await g.at(1700)).v, 1);
    close((await g.at(5000)).v, 0);
  });

  test('a schedule that fails leaves the one before on screen, as it was', async () => {
    const g = graphic(() => ({
      take: (_step: number, data: Data) => {
        if (data.text === 'boom') throw new Error('take fails');
        return gsap
          .timeline()
          .to(g.model, { v: 1, duration: 0.5, ease: 'none' });
      },
    }));
    await g.schedule([play(0)]);
    close((await g.at(250)).v, 0.5);
    await expect(
      g.element.setActionsSchedule!({
        schedule: [update(10, { text: 'boom' }), play(100)],
      })
    ).rejects.toThrow('take fails');
    // Drawn again at 250 ms, under the schedule still in effect.
    close(g.model.v, 0.5);
    expect(g.controller().onAir).toBe(true);
  });
});

describe('review: core moot, round 1 (planning cost)', () => {
  test('a schedule of many updates is planned in a few passes, not one per update', async () => {
    const g = graphic();
    const updates = Array.from({ length: 60 }, (_, i) =>
      update(1000 + i * 1000, { text: `T${i}` })
    );
    await g.schedule([play(0), ...updates]);
    await g.at(62_000);
    // update() is asked three times per update: deciding how it shows and
    // building it in one pass, and once more in the replay; where one pass
    // per newly checked data value asked it thousands of times (3,900 here).
    expect(g.model.updates).toBeLessThanOrEqual(60 * 3);
    expect((await g.at(62_000)).text).toBe('T59');
  });
});

describe('review: core moot, round 2', () => {
  /** A GSAP graphic of its own, for hooks that read `graphic`. */
  async function own(
    setup: (
      graphic: Graphic<any>,
      model: { v: number; text: string }
    ) => Partial<GsapHooks<any>>,
    options: { stepCount?: number } = {}
  ) {
    const descriptor = defineGraphic({
      id: 'nrt-own',
      name: 'Own',
      schema,
      stepCount: options.stepCount ?? 1,
      supportsNonRealTime: true,
    });
    const model = { v: 0, text: '' };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/o.mjs',
        setup: (graphic) => ({
          render(data: Data) {
            model.text = data.text;
          },
          rest: () => [[model, { v: 0 }]],
          take: () =>
            gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' }),
          takeout: () =>
            gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' }),
          ...(setup(graphic, model) as GsapHooks<typeof descriptor>),
        }),
      })
    );
    await element.load(nonRealTime);
    const at = async (ms: number) => {
      const result = await element.goToTime!({ timestamp: ms });
      return { ...model, statusCode: result?.statusCode };
    };
    return { element, model, at };
  }

  test('a kept timeline played in and reversed out draws its frames', async () => {
    let kept: gsap.core.Timeline | undefined;
    const g = await own((_graphic, model) => {
      const timeline = () =>
        (kept ??= gsap
          .timeline({ paused: true })
          .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' }));
      return {
        take: () => timeline().play(),
        takeout: () => timeline().reverse(),
      };
    });
    await g.element.setActionsSchedule!({ schedule: [play(0), stop(1000)] });
    close((await g.at(200)).v, 0.5);
    close((await g.at(900)).v, 1);
    close((await g.at(1200)).v, 0.5);
    close((await g.at(1500)).v, 0);
  });

  test('a timeline returned completed ends at once, as in real time', async () => {
    const g = await own((_graphic, model) => ({
      take: () =>
        gsap
          .timeline({ paused: true })
          .to(model, { v: 1, duration: 0.4, ease: 'none' })
          .totalProgress(1),
    }));
    await g.element.setActionsSchedule!({ schedule: [play(0), stop(100)] });
    // The takeout starts at 100, not after 400 ms of a take done already.
    close((await g.at(300)).v, 0.5);
  });

  test('a render() refused in a planning pass leaves the data before rendered for what follows', async () => {
    const g = await own((_graphic, model) => ({
      render(data: Data) {
        model.text = data.text;
        if (data.text === 'BAD') throw new UnsupportedError('Bad');
      },
      // As long as the text it finds on screen says.
      take: () =>
        gsap.timeline().to(model, {
          v: 1,
          duration: model.text === 'BAD' ? 10 : 0.5,
          ease: 'none',
        }),
      update: () => ({}),
    }));
    await g.element.setActionsSchedule!({
      schedule: [
        play(0),
        update(1000, { text: 'BAD' }),
        play(3000),
        stop(3600),
      ],
    });
    // Off air after the refused update; the take at 3000 finds 'A'.
    close((await g.at(3250)).v, 0.5);
    close((await g.at(5200)).v, 0);
  });

  test('hold() is asked with graphic.data the data played, off air', async () => {
    const seen: string[] = [];
    const g = await own(
      (graphic) => ({
        hold: (data: Data) => {
          const shown = (graphic.data as Data).text;
          seen.push(`${data.text}/${shown}/${graphic.onAir}`);
          return shown === 'B' ? 1000 : 100;
        },
      }),
      { stepCount: 0 }
    );
    await g.element.setActionsSchedule!({
      schedule: [update(10, { text: 'B' }), play(100)],
    });
    // On air 100-600, held 1000 ms, out 1600-2000.
    close((await g.at(1200)).v, 1);
    close((await g.at(2500)).v, 0);
    expect(new Set(seen)).toEqual(new Set(['B/B/false']));
  });

  test('render() is checked where the data first shows, in time order', async () => {
    const g = await own((graphic, model) => ({
      render(data: Data) {
        // B only on air.
        if (data.text === 'B' && !graphic.onAir) {
          throw new UnsupportedError('B only on air');
        }
        model.text = data.text;
      },
      update: () => ({}),
    }));
    await g.element.setActionsSchedule!({
      schedule: [
        update(0, { text: 'B' }),
        update(100, { text: 'C' }),
        play(200),
        update(1000, { text: 'B' }),
      ],
    });
    // The update to B off air is refused, and left out: A still shows, and
    // the seek answers the refusal (item 82).
    expect(await g.at(50)).toMatchObject({ statusCode: 400, text: 'A' });
  });

  test('dispose() while a schedule is set stops it, unprepared', async () => {
    let release!: () => void;
    let renders = 0;
    const descriptor = defineGraphic({
      id: 'nrt-dispose',
      name: 'Dispose',
      schema,
      supportsNonRealTime: true,
    });
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/d.mjs',
        setup: () => ({
          render: () => void renders++,
          prepare: (data: Data) =>
            data.text === 'slow'
              ? new Promise<void>((resolve) => (release = () => resolve()))
              : undefined,
        }),
      })
    );
    await element.load(nonRealTime);
    const setting = element.setActionsSchedule!({
      schedule: [update(10, { text: 'slow' }), play(100)],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const before = renders;
    const disposed = element.dispose({});
    release();
    await expect(setting).rejects.toThrow(/Disposed/);
    await disposed;
    expect(renders).toBe(before);
  });
});

describe('review: core moot, round 3', () => {
  test('a kept timeline returned as it is draws its frames, sought in any order', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-kept-as-is',
      name: 'Kept as is',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/k.mjs',
        setup: () => {
          // Made once, returned paused, never played by the hooks.
          const take = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' });
          const takeout = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 1 }, { v: 0, duration: 0.4, ease: 'none' });
          return {
            rest: () => [[model, { v: 0 }]],
            take: () => take,
            takeout: () => takeout,
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(0), stop(1000)] });
    const at = async (ms: number) => {
      await element.goToTime!({ timestamp: ms });
      return model.v;
    };
    const frames = [200, 900, 1200, 1500];
    const expected = [0.5, 1, 0.5, 0];
    for (const [i, ms] of frames.entries()) close(await at(ms), expected[i]!);
    for (const [i, ms] of [...frames.entries()].reverse()) {
      close(await at(ms), expected[i]!);
    }
  });

  test('planned() with one lengths object, changed, plans again', async () => {
    const g = graphic();
    await g.schedule([play(0)]);
    const lengths = { take: 100 };
    expect(g.controller().stateAt(150, lengths).phase).toBe('on');
    lengths.take = 200;
    expect(g.controller().stateAt(150, lengths)).toMatchObject({
      phase: 'in',
      progress: 0.75,
    });
  });
});

describe('planned(), as a graphic reads it', () => {
  test('a plain object: keys, a spread and JSON give its parts, without the again changes', async () => {
    // An update off air whose render refuses: the plan renders A again.
    const g = graphic((model) => ({
      render(data: Data) {
        if (data.text === 'R') throw new UnsupportedError('No R');
        model.text = data.text;
      },
    }));
    await g.schedule([
      update(1000, { text: 'R' }),
      update(2000, { text: 'B' }),
    ]);
    await g.at(2500);
    const plan = g.controller().planned({});
    expect(Object.keys(plan)).toEqual(
      expect.arrayContaining(['segments', 'dataChanges', 'dataAt', 'stateAt'])
    );
    expect(plan.dataChanges.map((c) => c.next.text)).toEqual(['B']);
    const spread = { ...plan };
    expect(spread.dataChanges).toEqual(plan.dataChanges);
    expect(spread.segments).toEqual(plan.segments);
    const json = JSON.parse(JSON.stringify(plan)) as typeof plan;
    expect(json.dataChanges.map((c) => c.next.text)).toEqual(['B']);
    expect(json.segments).toEqual(plan.segments);
    expect(plan.dataAt(2500).text).toBe('B');
    expect(plan.stateAt(2500).data.text).toBe('B');
  });
});

describe('review: core moot, round 4', () => {
  for (const [name, refuse] of [
    ['update()', 'update'],
    ["an update's out()", 'out'],
  ] as const) {
    test(`a schedule with one update ${name} refuses is planned in a few passes`, async () => {
      const g = graphic((model) => ({
        update(_prev: Data, next: Data) {
          model.updates++;
          if (refuse === 'update' && next.text === 'BAD') {
            throw new UnsupportedError('No update');
          }
          return {
            out: () => {
              if (refuse === 'out' && next.text === 'BAD') {
                throw new UnsupportedError('No out');
              }
              return undefined;
            },
          };
        },
      }));
      const shares = Array.from({ length: 60 }, (_, i) =>
        update(2000 + i * 1000, { share: (i + 1) / 100 })
      );
      await g.schedule([play(0), update(1000, { text: 'BAD' }), ...shares]);
      await g.at(70_000);
      // A few passes: every later update's data differs from what setting
      // the schedule prepared (the refused one left out), and was found one
      // per pass, thousands of update() calls.
      expect(g.model.updates).toBeLessThanOrEqual(61 * 5);
    });
  }

  test('a kept timeline the takeout reverses plays forwards in the first take too', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-kept-reversed-out',
      name: 'Kept reversed out',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/r.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' });
          return {
            rest: () => [[model, { v: 0 }]],
            take: () => kept,
            takeout: () => kept.reverse(),
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(0), stop(1000)] });
    const frames: [ms: number, v: number][] = [
      [200, 0.5],
      [900, 1],
      [1200, 0.5],
      [1500, 0],
    ];
    for (const [ms, v] of frames) {
      await element.goToTime!({ timestamp: ms });
      close(model.v, v);
    }
  });

  test('a kept timeline returned restarted plays without its delay, as restart() has it', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-kept-restart',
      name: 'Kept restart',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/r.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true, delay: 0.3 })
            .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' });
          return {
            rest: () => [[model, { v: 0 }]],
            take: () => kept.restart(),
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(0)] });
    await element.goToTime!({ timestamp: 200 });
    close(model.v, 0.5);
  });

  test('a refusal learned while seeking reaches stateAt() asked before', async () => {
    const g = graphic(() => ({
      prepare(data: Data) {
        if (data.text === 'X') throw new UnsupportedError('No X');
        return data.text;
      },
    }));
    // Both during the take, merged into one update at 500 whose data no
    // entry gives: prepared, and refused, only when a seek plans it.
    await g.schedule([
      play(0),
      update(100, { text: 'X' }),
      update(200, { share: 0.5 }),
    ]);
    const lengths = { take: 500 };
    expect(g.controller().stateAt(1000, lengths).data.text).toBe('X');
    await g.at(1000);
    expect(g.controller().stateAt(1000, lengths).data).toEqual({
      text: 'A',
      share: 0.2,
    });
  });

  test('a kept timeline the graphic kills after a planning pass counts as killed', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-kept-killed',
      name: 'Kept killed',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/k.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' });
          return {
            rest: () => [[model, { v: 0 }]],
            take: (_step: number, data: Data) => {
              kept.restart();
              if (data.text === 'kill') kept.kill();
              return kept;
            },
            takeout: () =>
              gsap.timeline().to(model, { v: 0, duration: 0.4, ease: 'none' }),
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({
      schedule: [
        play(0),
        stop(1000),
        update(1500, { text: 'kill' }),
        play(2000),
      ],
    });
    await element.goToTime!({ timestamp: 200 });
    close(model.v, 0.5);
    // Killed by the take: done at once, nothing played, as in real time.
    await element.goToTime!({ timestamp: 2200 });
    close(model.v, 0);
  });
});

describe('review: core moot, round 5', () => {
  /** A graphic whose take is `take(model)`, its frames read at `ms`. */
  async function takeOf(
    take: (model: { v: number }) => gsap.core.Timeline,
    build?: () => Promise<void>
  ) {
    const descriptor = defineGraphic({
      id: 'nrt-take-of',
      name: 'Take of',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/t.mjs',
        setup: () => {
          const timeline = take(model);
          return {
            ...(build ? { build } : {}),
            take: () => timeline,
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(0)] });
    return async (ms: number) => {
      await element.goToTime!({ timestamp: ms });
      return model.v;
    };
  }
  const tween = (model: { v: number }, vars: gsap.TimelineVars = {}) =>
    gsap
      .timeline({ paused: true, ...vars })
      .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' });

  test('a kept timeline left part way plays on from there', async () => {
    const at = await takeOf((model) => tween(model).totalTime(0.2));
    close(await at(100), 0.75);
    close(await at(50), 0.625);
  });

  test('a kept timeline reversed from its end plays back from there', async () => {
    const at = await takeOf((model) =>
      tween(model).totalTime(0.4).reversed(true)
    );
    close(await at(100), 0.75);
  });

  test('a start the graphic moved later is waited for', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-moved-start',
      name: 'Moved start',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/m.mjs',
        setup: () => ({
          take: () => {
            const timeline = gsap
              .timeline()
              .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' });
            return timeline.startTime(timeline.startTime() + 0.3);
          },
        }),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(0)] });
    await element.goToTime!({ timestamp: 200 });
    close(model.v, 0);
    await element.goToTime!({ timestamp: 500 });
    close(model.v, 0.5);
  });

  test('a kept timeline returned played waits its delay, as play() does', async () => {
    let kept: gsap.core.Timeline | undefined;
    const descriptor = defineGraphic({
      id: 'nrt-kept-play-delay',
      name: 'Kept play delay',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/p.mjs',
        setup: () => ({
          take: () => (kept ??= tween(model, { delay: 0.3 })).play(),
        }),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(0)] });
    await element.goToTime!({ timestamp: 200 });
    close(model.v, 0);
    await element.goToTime!({ timestamp: 500 });
    close(model.v, 0.5);
  });

  test('a kept paused timeline waits its delay, sought long after load()', async () => {
    const at = await takeOf((model) => tween(model, { delay: 0.3 }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    close(await at(500), 0.5);
    close(await at(650), 0.875);
  });

  test('a later entry does not turn a render() refusal into a prepare() one', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-render-refusal-kept',
      name: 'Render refusal kept',
      schema,
      stepCount: 2,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/r.mjs',
        setup: (graphic) => ({
          render(data: Data) {
            if (data.share === 0.5) throw new UnsupportedError('No 0.5');
          },
          rest: () => [[model, { v: 0 }]],
          take: () =>
            gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' }),
          update(_prev: Data, next: Data) {
            if (next.text === 'BAD') throw new UnsupportedError('No BAD');
            void graphic;
            return undefined;
          },
        }),
      })
    );
    await element.load(nonRealTime);
    const frame = async (schedule: ScheduledAction[]) => {
      await element.setActionsSchedule!({ schedule });
      await element.goToTime!({ timestamp: 2500 });
      return { v: model.v };
    };
    const without = await frame([
      play(0),
      update(1000, { text: 'BAD' }),
      update(2000, { share: 0.5 }),
    ]);
    const withLater = await frame([
      play(0),
      update(1000, { text: 'BAD' }),
      update(2000, { share: 0.5 }),
      play(3000),
    ]);
    expect(withLater).toEqual(without);
  });

  test('a paused timeline waits its delay however long load() took', async () => {
    const at = await takeOf(
      (model) =>
        gsap
          .timeline({ paused: true, delay: 0.03 })
          .fromTo(model, { v: 0 }, { v: 1, duration: 0.04, ease: 'none' }),
      () => new Promise((resolve) => setTimeout(resolve, 100))
    );
    close(await at(40), 0.25);
  });
});

describe('review: core moot, round 6', () => {
  test('a paused timeline with a speed waits its delay at that speed', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-paused-speed',
      name: 'Paused speed',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/s.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true, delay: 0.3 })
            .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' })
            .timeScale(2);
          return { take: () => kept };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(0)] });
    // Waits 0.15 s, then 0.2 s at double speed: half way at 250 ms.
    await element.goToTime!({ timestamp: 250 });
    close(model.v, 0.5);
  });

  /** A take at 1000 ms made by `take(model)` in its hook; no rest state. */
  async function lateTake(take: (model: { v: number }) => gsap.core.Timeline) {
    const descriptor = defineGraphic({
      id: 'nrt-late-take',
      name: 'Late take',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/l.mjs',
        setup: () => ({ take: () => take(model) }),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(1000)] });
    return async (ms: number) => {
      await element.goToTime!({ timestamp: ms });
      return model.v;
    };
  }

  test('a timeline made part way in its hook does not show before its take', async () => {
    const at = await lateTake((model) =>
      gsap
        .timeline({ paused: true })
        .to(model, { v: 1, duration: 1, ease: 'none' })
        .totalTime(0.5)
    );
    for (let i = 0; i < 3; i++) {
      close(await at(0), 0);
      close(await at(1100), 0.6);
    }
  });

  test('a timeline made reversed in its hook does not show before its take', async () => {
    const at = await lateTake((model) =>
      gsap
        .timeline()
        .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' })
        .reverse(0)
    );
    close(await at(0), 0);
    close(await at(1100), 0.75);
    close(await at(0), 0);
  });

  test.each<[string, (t: gsap.core.Timeline) => gsap.core.Timeline]>([
    ['play(0)', (t) => t.play(0)],
    ['seek(0)', (t) => t.seek(0)],
    ['pause(0)', (t) => t.pause(0)],
    ['progress(0).play()', (t) => t.progress(0).play()],
  ])(
    'a delayed kept timeline sought to 0 by %s skips its delay, as in real time',
    async (_, rewind) => {
      const descriptor = defineGraphic({
        id: 'nrt-kept-sought',
        name: 'Kept sought',
        schema,
        supportsNonRealTime: true,
      });
      const model = { v: 0 };
      const element = create(
        gsapElement(descriptor, {
          url: 'https://x/k.mjs',
          setup: () => {
            const kept = gsap
              .timeline({ paused: true, delay: 0.3 })
              .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' });
            return { take: () => rewind(kept) };
          },
        })
      );
      await element.load(nonRealTime);
      await element.setActionsSchedule!({ schedule: [play(0)] });
      for (const [ms, v] of [
        [100, 0.25],
        [300, 0.75],
        [100, 0.25],
        [500, 1],
      ] as const) {
        await element.goToTime!({ timestamp: ms });
        close(model.v, v);
      }
    }
  );
});

describe('review: core moot, round 7', () => {
  /**
   * A kept timeline positioned half way in setup() and returned as it is
   * by the take, with `others` as the other hooks; the frames at `times`
   * on the schedule as first set and after it is set again.
   */
  async function partWay(
    others: (kept: gsap.core.Timeline) => Record<string, () => unknown>,
    schedule: ScheduledAction[],
    times: number[],
    stepCount = 1
  ) {
    const descriptor = defineGraphic({
      id: 'nrt-kept-part-way',
      name: 'Kept part way',
      schema,
      stepCount,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/p.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 1, duration: 1, ease: 'none' })
            .totalTime(0.5);
          return { take: () => kept, ...others(kept) };
        },
      })
    );
    await element.load(nonRealTime);
    const frames = async () => {
      const values: number[] = [];
      for (const timestamp of times) {
        await element.goToTime!({ timestamp });
        values.push(model.v);
      }
      return values;
    };
    await element.setActionsSchedule!({ schedule });
    const first = await frames();
    await element.setActionsSchedule!({ schedule: [] });
    await element.setActionsSchedule!({ schedule });
    return [first, await frames()];
  }

  test('a completed kept timeline returned again ends at once, after a replan too', async () => {
    const runs = await partWay(
      (kept) => ({ step: () => kept }),
      [play(0), play(2000)],
      [2100, 2300],
      2
    );
    for (const values of runs) for (const v of values) close(v, 1);
  });

  test('a kept timeline a takeout reversed to 0 ends at once when taken as it is, after a replan too', async () => {
    const runs = await partWay(
      (kept) => ({ takeout: () => kept.reverse() }),
      [play(0), stop(2000), play(4000)],
      [4100, 4300]
    );
    for (const values of runs) for (const v of values) close(v, 0);
  });

  /** An element whose hooks `hooks(model)` makes, on `schedule`. */
  async function rig(
    hooks: (model: { v: number; called: boolean }) => Partial<GsapHooks<any>>,
    schedule: ScheduledAction[]
  ) {
    const descriptor = defineGraphic({
      id: 'nrt-round-7',
      name: 'Round 7',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0, called: false };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/r.mjs',
        setup: () => hooks(model),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule });
    return async (timestamp: number) => {
      await element.goToTime!({ timestamp });
      return model;
    };
  }

  test('a paused timeline of no length does not run its callbacks in a planning pass', async () => {
    const at = await rig(
      (model) => ({
        take: () =>
          gsap
            .timeline({ paused: true })
            .set(model, { v: 1 })
            .call(() => void (model.called = true)),
      }),
      [play(1000)]
    );
    const before = await at(0);
    close(before.v, 0);
    expect(before.called).toBe(false);
    close((await at(1100)).v, 1);
  });

  test('a delayed timeline of no length shows after its delay', async () => {
    const at = await rig(
      (model) => ({
        take: () => gsap.timeline({ delay: 0.3 }).set(model, { v: 1 }),
      }),
      [play(0)]
    );
    close((await at(100)).v, 0);
    close((await at(400)).v, 1);
    close((await at(100)).v, 0);
  });

  test('a speed a takeout gave a kept timeline is not left on it for the next pass', async () => {
    const at = await rig(
      (model) => {
        const kept = gsap
          .timeline({ paused: true })
          .fromTo(model, { v: 0 }, { v: 1, duration: 0.4, ease: 'none' });
        return {
          take: () => kept.play(),
          takeout: () => kept.timeScale(2).reverse(),
        };
      },
      [play(0), stop(1000), play(2000)]
    );
    // The second take plays at double speed, as in real time: play() keeps it.
    for (const [ms, v] of [
      [100, 0.25],
      [1100, 0.5],
      [2100, 0.5],
      [100, 0.25],
    ] as const) {
      close((await at(ms)).v, v);
    }
  });
});

describe('review: core moot, round 8', () => {
  test('a completed kept timeline of no length returned again does not wait its delay again', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-kept-set-again',
      name: 'Kept set again',
      schema,
      stepCount: 3,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/s.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true, delay: 0.1 })
            .set(model, { v: 1 });
          return {
            take: () => kept,
            step: (to: number) =>
              to === 1
                ? kept
                : gsap
                    .timeline()
                    .to(model, { v: 2, duration: 0.1, ease: 'none' }),
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({
      schedule: [play(0), play(1000), play(1000)],
    });
    for (const [ms, v] of [
      [50, 0],
      [150, 1],
      [1050, 1.5],
      [50, 0],
    ] as const) {
      await element.goToTime!({ timestamp: ms });
      close(model.v, v);
    }
  });

  test('a delay a takeout gave a kept timeline is not left on it for the first take', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-kept-delay',
      name: 'Kept delay',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/d.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 1, duration: 1, ease: 'none' });
          return {
            take: () => kept,
            takeout: () => kept.delay(0.5).reverse(),
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(0), stop(2000)] });
    for (const ms of [100, 3000, 100]) {
      await element.goToTime!({ timestamp: ms });
      if (ms === 100) close(model.v, 0.1);
    }
  });

  test.each(['auto', true] as const)(
    'tweens with overwrite %s in fresh timelines revert across passes',
    async (overwrite) => {
      const descriptor = defineGraphic({
        id: 'nrt-overwrite',
        name: 'Overwrite',
        schema,
        supportsNonRealTime: true,
      });
      const model = { v: 0, x: 0 };
      const element = create(
        gsapElement(descriptor, {
          url: 'https://x/o.mjs',
          setup: () => ({
            rest: () => [[model, { v: 0 }]],
            take: () =>
              gsap.timeline().to(model, {
                v: 1,
                x: 100,
                duration: 0.5,
                ease: 'none',
                overwrite,
              }),
            takeout: () =>
              gsap.timeline().to(model, {
                v: 0,
                x: 0,
                duration: 0.3,
                ease: 'none',
                overwrite,
              }),
          }),
        })
      );
      await element.load(nonRealTime);
      await element.setActionsSchedule!({ schedule: [play(0), stop(2000)] });
      for (const [ms, x] of [
        [250, 50],
        [2150, 50],
        [250, 50],
      ] as const) {
        await element.goToTime!({ timestamp: ms });
        close(model.x, x);
      }
    }
  );
});

describe('review: core moot, round 9', () => {
  test.each([true, 'auto'] as const)(
    'render() with overwrite %s off air leaves earlier parts to revert',
    async (overwrite) => {
      const descriptor = defineGraphic({
        id: 'nrt-render-overwrite',
        name: 'Render overwrite',
        schema,
        supportsNonRealTime: true,
      });
      const model = { v: 0, x: 0, text: '' };
      const element = create(
        gsapElement(descriptor, {
          url: 'https://x/r.mjs',
          setup: () => ({
            render: (data: { text: string }) =>
              void gsap.set(model, { text: data.text, overwrite }),
            rest: () => [[model, { v: 0 }]],
            take: () =>
              gsap
                .timeline()
                .to(model, { v: 1, x: 100, duration: 0.5, ease: 'none' }),
            takeout: () =>
              gsap.timeline().to(model, { v: 0, duration: 0.3, ease: 'none' }),
          }),
        })
      );
      await element.load(nonRealTime);
      await element.setActionsSchedule!({
        schedule: [play(0), stop(1000), update(2000, { text: 'B' })],
      });
      for (const [ms, x] of [
        [250, 50],
        [2500, 100],
        [250, 50],
      ] as const) {
        await element.goToTime!({ timestamp: ms });
        close(model.x, x);
      }
    }
  );

  test('a timeline with a negative delay, made in its hook, does not show before its take', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-negative-delay',
      name: 'Negative delay',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/n.mjs',
        setup: () => ({
          take: () =>
            gsap
              .timeline({ delay: -0.2 })
              .fromTo(model, { v: 0 }, { v: 1, duration: 1, ease: 'none' }),
        }),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(1000)] });
    for (const ms of [0, 500, 0]) {
      await element.goToTime!({ timestamp: ms });
      close(model.v, 0);
    }
  });

  test.each(['in the hook', 'in setup()'] as const)(
    'a speed ramp over a from() timeline made %s puts the screen back',
    async (where) => {
      const descriptor = defineGraphic({
        id: 'nrt-ramp-from',
        name: 'Ramp from',
        schema,
        supportsNonRealTime: true,
      });
      const model = { v: 100 };
      const element = create(
        gsapElement(descriptor, {
          url: 'https://x/f.mjs',
          setup: () => {
            const make = () =>
              gsap
                .timeline({ paused: true })
                .from(model, { v: 0, duration: 1, ease: 'none' });
            const kept = where === 'in setup()' ? make() : undefined;
            return {
              take: () => {
                const inner = kept ?? make();
                return gsap.timeline().to(inner.pause(0), {
                  time: inner.duration(),
                  duration: 1.5,
                  ease: 'none',
                });
              },
            };
          },
        })
      );
      await element.load(nonRealTime);
      await element.setActionsSchedule!({ schedule: [play(1000)] });
      for (const [ms, v] of [
        [1750, 50],
        [2600, 100],
        [1750, 50],
        [2600, 100],
      ] as const) {
        await element.goToTime!({ timestamp: ms });
        close(model.v, v);
      }
    }
  );

  test.each(['set', 'from'] as const)(
    'an unreached %s() with overwrite auto does not kill an earlier part as it is reverted',
    async (kind) => {
      const descriptor = defineGraphic({
        id: 'nrt-revert-overwrite',
        name: 'Revert overwrite',
        schema,
        supportsNonRealTime: true,
      });
      const model = { v: 0, x: 0 };
      const element = create(
        gsapElement(descriptor, {
          url: 'https://x/u.mjs',
          setup: () => ({
            rest: () => [[model, { v: 0 }]],
            take: () =>
              gsap
                .timeline()
                .to(model, { v: 1, x: 100, duration: 0.5, ease: 'none' }),
            takeout: () => {
              const timeline = gsap
                .timeline()
                .to(model, { v: 0, duration: 0.3, ease: 'none' });
              return kind === 'set'
                ? timeline.set(model, { x: 0, overwrite: 'auto' }, 0.3)
                : timeline.from(
                    model,
                    { x: 300, duration: 0.2, ease: 'none', overwrite: 'auto' },
                    0.3
                  );
            },
          }),
        })
      );
      await element.load(nonRealTime);
      await element.setActionsSchedule!({ schedule: [play(0), stop(2000)] });
      // 'auto' compares starts on GSAP's clock: let it run between seeks.
      for (const ms of [250, 2150, 250]) {
        await element.goToTime!({ timestamp: ms });
        if (ms === 250) close(model.x, 50);
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    }
  );
});

describe('review: core moot, round 10', () => {
  test('a kept timeline a speed ramp drives and a later hook returns paused plays', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-ramp-kept-step',
      name: 'Ramp kept step',
      schema,
      stepCount: 2,
      supportsNonRealTime: true,
    });
    const model = { v: 100 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/k.mjs',
        setup: () => {
          const inner = gsap
            .timeline({ paused: true })
            .from(model, { v: 0, duration: 1, ease: 'none' });
          return {
            take: () =>
              gsap
                .timeline()
                .to(inner.pause(0), { time: 1, duration: 1.5, ease: 'none' }),
            step: () => inner.pause(0),
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(1000), play(3000)] });
    for (const [ms, v] of [
      [3500, 50],
      [1750, 50],
      [3500, 50],
      [4500, 100],
    ] as const) {
      await element.goToTime!({ timestamp: ms });
      close(model.v, v);
    }
  });

  test('a timeline with a negative delay, made in its hook, starts that far in', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-negative-delay-take',
      name: 'Negative delay take',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/n.mjs',
        setup: () => ({
          take: () =>
            gsap
              .timeline({ delay: -0.2 })
              .fromTo(model, { v: 0 }, { v: 1, duration: 1, ease: 'none' }),
        }),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(1000)] });
    for (const [ms, v] of [
      [1000, 0.2],
      [1500, 0.7],
      [1800, 1],
      [1000, 0.2],
    ] as const) {
      await element.goToTime!({ timestamp: ms });
      close(model.v, v);
    }
  });

  /** A kept timeline the take ramps half way and the takeout returns paused. */
  async function rampThenReturn() {
    const descriptor = defineGraphic({
      id: 'nrt-ramp-then-return',
      name: 'Ramp then return',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/t.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 100, duration: 1, ease: 'none' });
          return {
            take: () =>
              gsap
                .timeline()
                .to(kept.pause(0), { time: 0.5, duration: 0.5, ease: 'none' }),
            takeout: () => kept,
          };
        },
      })
    );
    await element.load(nonRealTime);
    return { element, model };
  }

  test('a kept timeline the take ramps plays when the takeout returns it paused', async () => {
    const { element, model } = await rampThenReturn();
    await element.setActionsSchedule!({ schedule: [play(0), stop(2000)] });
    for (const [ms, v] of [
      [2250, 75],
      [2600, 100],
      [250, 25],
      [2250, 75],
    ] as const) {
      await element.goToTime!({ timestamp: ms });
      close(model.v, v);
    }
  });

  test('a kept timeline only ramped under one schedule plays when a later one returns it', async () => {
    const { element, model } = await rampThenReturn();
    await element.setActionsSchedule!({ schedule: [play(0)] });
    await element.goToTime!({ timestamp: 250 });
    close(model.v, 25);
    await element.setActionsSchedule!({ schedule: [play(0), stop(2000)] });
    await element.goToTime!({ timestamp: 2250 });
    close(model.v, 75);
  });

  test('a tween that moves its own timeline is replayed', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-self-tween',
      name: 'Self tween',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/s.mjs',
        setup: () => ({
          take: () => {
            const timeline = gsap
              .timeline()
              .to(model, { v: 100, duration: 1, ease: 'none' });
            return timeline.to(timeline, { timeScale: 1, duration: 0.2 }, 0);
          },
        }),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(1000)] });
    for (const [ms, v] of [
      [500, 0],
      [1500, 50],
      [500, 0],
    ] as const) {
      expect((await element.goToTime!({ timestamp: ms }))?.statusCode).toBe(
        200
      );
      close(model.v, v);
    }
  });
});

describe('review: core moot, round 11', () => {
  test('a negative delay longer than the timeline ends it at once', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-negative-delay-past-end',
      name: 'Negative delay past end',
      schema,
      stepCount: 2,
      supportsNonRealTime: true,
    });
    const model = { x: 0, step: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/p.mjs',
        setup: () => ({
          take: () =>
            gsap
              .timeline({ delay: -2 })
              .to(model, { x: 1, duration: 1, ease: 'none' }),
          step: () => gsap.timeline().set(model, { step: 1 }),
        }),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(1000), play(1100)] });
    await element.goToTime!({ timestamp: 1050 });
    close(model.x, 1);
    await element.goToTime!({ timestamp: 1500 });
    expect(model.step).toBe(1);
  });

  test('inner timelines a speed ramp made in its hook are not left on the root', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-ramp-release',
      name: 'Ramp release',
      schema,
      supportsNonRealTime: true,
    });
    const model = { v: 0 };
    const inners: gsap.core.Timeline[] = [];
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/l.mjs',
        setup: () => ({
          take: () => {
            const inner = gsap
              .timeline({ paused: true })
              .fromTo(model, { v: 0 }, { v: 1, duration: 1, ease: 'none' });
            inners.push(inner);
            return gsap
              .timeline()
              .to(inner, { time: 1, duration: 1, ease: 'none' });
          },
        }),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(1000)] });
    for (let i = 0; i < 3; i++) {
      await element.goToTime!({ timestamp: 1500 });
      close(model.v, 0.5);
      await element.goToTime!({ timestamp: 0 });
    }
    // The one the last seek built is live; every earlier one is released.
    await element.goToTime!({ timestamp: 1500 });
    expect(
      inners.filter((inner) => inner.parent === gsap.globalTimeline).length
    ).toBeLessThanOrEqual(1);
  });

  test('non-real-time calls queued before dispose() are refused, not run after it', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-queued-dispose',
      name: 'Queued dispose',
      schema,
      supportsNonRealTime: true,
    });
    let takes = 0;
    const model = { v: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/q.mjs',
        setup: () => ({
          take: () => {
            takes++;
            return gsap.timeline().to(model, { v: 1, duration: 1 });
          },
        }),
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(0)] });
    const before = takes;
    const seeks = [
      element.goToTime!({ timestamp: 500 }),
      element.goToTime!({ timestamp: 250 }),
    ];
    const disposed = element.dispose!({});
    const results = await Promise.all(seeks);
    await disposed;
    expect(results.map((result) => result?.statusCode)).toEqual([409, 409]);
    expect(takes).toBe(before);
  });
});

describe('review: core moot, round 12', () => {
  test('a released inner timeline the graphic kills reads as killed', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-kill-released',
      name: 'Kill released',
      schema,
      stepCount: 3,
      supportsNonRealTime: true,
    });
    const model = { v: 0, x: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/k.mjs',
        setup: () => {
          const inner = gsap
            .timeline({ paused: true })
            .to(model, { v: 1, duration: 1, ease: 'none' });
          return {
            take: () =>
              gsap
                .timeline()
                .to(inner.pause(), { time: 0.5, duration: 1, ease: 'none' }),
            step: (to: number) => {
              if (to === 1) {
                inner.kill();
                return inner;
              }
              return gsap
                .timeline()
                .to(model, { x: 1, duration: 0.1, ease: 'none' });
            },
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({ schedule: [play(0)] });
    await element.goToTime!({ timestamp: 1000 });
    await element.setActionsSchedule!({
      schedule: [play(0), play(2000), play(2100)],
    });
    // Killed, step 1 ends at once: step 2 has run by 2300 ms.
    await element.goToTime!({ timestamp: 2300 });
    close(model.x, 1);
  });

  test('a kept timeline only ramped under one schedule starts on time when a later take returns it', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-released-on-time',
      name: 'Released on time',
      schema,
      stepCount: 2,
      supportsNonRealTime: true,
      customActions: [{ id: 'ramp', name: 'Ramp', schema: null }],
    });
    const model = { v: 0, s: 0 };
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/o.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 100, duration: 1, ease: 'none' });
          return {
            take: () => kept,
            step: () =>
              gsap
                .timeline()
                .fromTo(model, { s: 0 }, { s: 100, duration: 1, ease: 'none' }),
            actions: {
              ramp: () =>
                gsap
                  .timeline()
                  .to(kept.pause(), { time: 1, duration: 1, ease: 'none' }),
            },
          };
        },
      })
    );
    await element.load(nonRealTime);
    await element.setActionsSchedule!({
      schedule: [
        {
          timestamp: 0,
          action: {
            type: 'customAction',
            params: { id: 'ramp', payload: null },
          },
        },
      ],
    });
    await element.goToTime!({ timestamp: 500 });
    // The step waits for the take, which ends at 2000 ms.
    await element.setActionsSchedule!({ schedule: [play(1000), play(1500)] });
    for (const [ms, s] of [
      [2005, 0.5],
      [2500, 50],
    ] as const) {
      await element.goToTime!({ timestamp: ms });
      close(model.s, s);
    }
  });
});

describe('review: core moot, round 13', () => {
  test.each<[string, (t: gsap.core.Timeline) => gsap.core.Timeline]>([
    ['as it is', (t) => t],
    ['play(0)', (t) => t.play(0)],
    ['seek(0)', (t) => t.seek(0)],
    ['pause(0)', (t) => t.pause(0)],
    ['restart(true)', (t) => t.restart(true)],
  ])(
    'a delayed kept timeline ramped under an earlier schedule, returned %s, plays as a fresh one',
    async (_, handover) => {
      const make = async () => {
        const descriptor = defineGraphic({
          id: 'nrt-released-handover',
          name: 'Released handover',
          schema,
          stepCount: 2,
          supportsNonRealTime: true,
          customActions: [{ id: 'ramp', name: 'Ramp', schema: null }],
        });
        const model = { v: 0, s: 0 };
        const element = create(
          gsapElement(descriptor, {
            url: 'https://x/h.mjs',
            setup: () => {
              const kept = gsap
                .timeline({ paused: true, delay: 0.3 })
                .fromTo(model, { v: 0 }, { v: 100, duration: 1, ease: 'none' });
              return {
                take: () => handover(kept),
                step: () =>
                  gsap
                    .timeline()
                    .fromTo(
                      model,
                      { s: 0 },
                      { s: 100, duration: 1, ease: 'none' }
                    ),
                actions: {
                  ramp: () =>
                    gsap
                      .timeline()
                      .to(kept.pause(), { time: 1, duration: 1, ease: 'none' }),
                },
              };
            },
          })
        );
        await element.load(nonRealTime);
        return { element, model };
      };
      const fresh = await make();
      const ramped = await make();
      await ramped.element.setActionsSchedule!({
        schedule: [
          {
            timestamp: 0,
            action: {
              type: 'customAction',
              params: { id: 'ramp', payload: null },
            },
          },
        ],
      });
      await ramped.element.goToTime!({ timestamp: 500 });
      const schedule = [play(1000), play(1500)];
      await fresh.element.setActionsSchedule!({ schedule });
      await ramped.element.setActionsSchedule!({ schedule });
      for (const timestamp of [1200, 2005, 2500, 3500, 1200, 2005]) {
        await fresh.element.goToTime!({ timestamp });
        await ramped.element.goToTime!({ timestamp });
        close(ramped.model.v, fresh.model.v);
        close(ramped.model.s, fresh.model.s);
      }
    }
  );

  test('a kept timeline played again after it ended does not run between frames', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-play-ended',
      name: 'Play ended',
      schema,
      supportsNonRealTime: true,
      customActions: [{ id: 'show', name: 'Show', schema: null }],
    });
    const model = { v: 0 };
    let tag!: gsap.core.Timeline;
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/e.mjs',
        setup: () => {
          tag = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 100, duration: 0.4, ease: 'none' });
          return { actions: { show: () => tag.play() } };
        },
      })
    );
    await element.load(nonRealTime);
    const show = (timestamp: number): ScheduledAction => ({
      timestamp,
      action: { type: 'customAction', params: { id: 'show', payload: null } },
    });
    await element.setActionsSchedule!({ schedule: [show(1000), show(3000)] });
    await element.goToTime!({ timestamp: 0 });
    expect(tag.paused()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await element.goToTime!({ timestamp: 1100 });
    close(model.v, 25);
  });
});

describe('review: core moot, round 14', () => {
  test('a position a hook gives a kept timeline is kept under a later schedule', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-hook-position',
      name: 'Hook position',
      schema,
      supportsNonRealTime: true,
      customActions: [{ id: 'show', name: 'Show', schema: null }],
    });
    const model = { v: 0 };
    let start = 0.5;
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/p.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 100, duration: 1, ease: 'none' });
          return { actions: { show: () => kept.pause(start) } };
        },
      })
    );
    await element.load(nonRealTime);
    const show: ScheduledAction = {
      timestamp: 1000,
      action: { type: 'customAction', params: { id: 'show', payload: null } },
    };
    await element.setActionsSchedule!({ schedule: [show] });
    await element.goToTime!({ timestamp: 1250 });
    close(model.v, 75);
    start = 0.2;
    await element.setActionsSchedule!({ schedule: [{ ...show }] });
    await element.goToTime!({ timestamp: 1250 });
    close(model.v, 45);
  });
});

describe('review: core moot, round 15', () => {
  test('a kept timeline a hook starts from 0, after it first came part way, starts at once', async () => {
    const descriptor = defineGraphic({
      id: 'nrt-hook-play0',
      name: 'Hook play(0)',
      schema,
      supportsNonRealTime: true,
      customActions: [{ id: 'show', name: 'Show', schema: null }],
    });
    const model = { v: 0 };
    let start = 0.5;
    const element = create(
      gsapElement(descriptor, {
        url: 'https://x/z.mjs',
        setup: () => {
          const kept = gsap
            .timeline({ paused: true })
            .fromTo(model, { v: 0 }, { v: 100, duration: 1, ease: 'none' });
          return { actions: { show: () => kept.play(start) } };
        },
      })
    );
    await element.load(nonRealTime);
    const show: ScheduledAction = {
      timestamp: 1000,
      action: { type: 'customAction', params: { id: 'show', payload: null } },
    };
    await element.setActionsSchedule!({ schedule: [show] });
    await element.goToTime!({ timestamp: 1250 });
    close(model.v, 75);
    start = 0;
    await element.setActionsSchedule!({ schedule: [{ ...show }] });
    for (const [ms, v] of [
      [1005, 0.5],
      [1250, 25],
      [1995, 99.5],
    ] as const) {
      await element.goToTime!({ timestamp: ms });
      close(model.v, v);
    }
  });
});

describe('prepare results kept across schedules', () => {
  /** A graphic whose prepare notes each data value and refuses 'no'. */
  const counting = (fail?: (text: string) => boolean) => {
    const prepared: string[] = [];
    const g = graphic((model) => ({
      prepare(data: Data) {
        prepared.push(data.text);
        if (data.text === 'no') throw new UnsupportedError('Not that one');
        if (fail?.(data.text)) throw new Error(`${data.text} fails`);
        return `made for ${data.text}`;
      },
      render(_data: Data, made: unknown) {
        model.text = String(made);
      },
    }));
    return { g, prepared };
  };

  test('a second schedule prepares only the data the one before did not', async () => {
    const { g, prepared } = counting();
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    // The load data was prepared by load().
    expect(prepared).toEqual(['A', 'B']);
    prepared.length = 0;
    await g.element.setActionsSchedule!({
      schedule: [
        play(0),
        update(1000, { text: 'B' }),
        update(2000, { text: 'C' }),
      ],
    });
    expect(prepared).toEqual(['C']);
    // What the first schedule's prepare made is what renders.
    expect((await g.at(1500)).text).toBe('made for B');
    expect((await g.at(2500)).text).toBe('made for C');
  });

  test('a refusal kept from the schedule before is still a refusal', async () => {
    const { g, prepared } = counting();
    const entries = [play(0), update(1000, { text: 'no' })];
    const message =
      'At 1000 ms: Not that one; left out unless merged with a later update';
    expect(await g.schedule(entries)).toEqual({ v_problems: [message] });
    prepared.length = 0;
    expect(
      await g.element.setActionsSchedule!({ schedule: [...entries] })
    ).toEqual({ v_problems: [message] });
    expect(prepared).toEqual([]);
    // The out played: the cut shows the load data unprepared (item 285).
    expect((await g.at(2000)).text).toBe('undefined');
  });

  test('seeks before the first segment keep only the refused occurrence unprepared', async () => {
    const g = graphic((model) => ({
      prepare: (data: Data) => data.text,
      render(data: Data, made: unknown) {
        if (data.text === 'R') throw new UnsupportedError('no R');
        model.text = data.text + ':' + String(made);
      },
    }));
    await g.schedule([
      update(100, { text: 'B' }),
      update(200, { text: 'R' }),
      update(300, { text: 'C' }),
      update(400, { text: 'B' }),
    ]);
    for (const ms of [200, 250, 450, 150, 250, 450]) {
      expect((await g.at(ms)).text).toBe(
        ms >= 200 && ms < 300 ? 'B:undefined' : 'B:B'
      );
    }
  });

  test('data the new schedule does not show is let go, and prepared again', async () => {
    const { g, prepared } = counting();
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    await g.element.setActionsSchedule!({ schedule: [play(0)] });
    prepared.length = 0;
    await g.element.setActionsSchedule!({
      schedule: [play(0), update(1000, { text: 'B' })],
    });
    expect(prepared).toEqual(['B']);
  });

  test('a prepare that failed is not kept: the next schedule tries it again', async () => {
    let broken = true;
    const { g, prepared } = counting((text) => text === 'B' && broken);
    await g.schedule([play(0)]);
    const entries = [play(0), update(1000, { text: 'B' })];
    await expect(
      g.element.setActionsSchedule!({ schedule: entries })
    ).rejects.toThrow('B fails');
    broken = false;
    prepared.length = 0;
    await g.element.setActionsSchedule!({ schedule: [...entries] });
    expect(prepared).toEqual(['B']);
    expect((await g.at(1500)).text).toBe('made for B');
  });
});

describe('prepares run together', () => {
  const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
  const text = (data: Data) => `${data.text}/${data.share}`;
  /** A graphic whose prepare is `prepare`, but returns at once for the load data. */
  const preparing = (prepare: (data: Data, signal: AbortSignal) => unknown) => {
    const g = graphic((model) => ({
      prepare: (data: Data, signal: AbortSignal) =>
        data.text === 'A' && data.share === 0.2
          ? `made for ${text(data)}`
          : prepare(data, signal),
      render(_data: Data, made: unknown) {
        model.text = String(made);
      },
    }));
    return g;
  };

  test("the data values' prepares overlap in time", async () => {
    const started: string[] = [];
    const seen: string[] = [];
    const release = new Map<string, () => void>();
    const g = preparing((data) => {
      started.push(data.text);
      // `graphic.data` is the data prepared when the hook is called.
      seen.push(g.controller().data.text);
      return new Promise((resolve) =>
        release.set(data.text, () => resolve(`made for ${text(data)}`))
      );
    });
    await g.element.load(nonRealTime);
    const setting = g.element.setActionsSchedule!({
      schedule: [
        play(0),
        update(1000, { text: 'B' }),
        update(2000, { text: 'C' }),
      ],
    });
    await tick();
    // Both started before either resolved.
    expect(started).toEqual(['B', 'C']);
    expect(seen).toEqual(['B', 'C']);
    release.get('C')!();
    release.get('B')!();
    await setting;
    expect((await g.at(1500)).text).toBe('made for B/0.2');
    expect((await g.at(2500)).text).toBe('made for C/0.2');
  });

  test("the first failure aborts the other prepares' signals", async () => {
    const signals = new Map<string, AbortSignal>();
    const g = preparing((data, signal) => {
      signals.set(data.text, signal);
      if (data.text === 'B') {
        return tick().then(() => Promise.reject(new Error('B fails')));
      }
      // Never settles: not waited for once its signal aborts.
      return new Promise(() => undefined);
    });
    await g.schedule([play(0)]);
    await expect(
      g.element.setActionsSchedule!({
        schedule: [
          play(0),
          update(1000, { text: 'B' }),
          update(2000, { text: 'C' }),
        ],
      })
    ).rejects.toThrow('B fails');
    expect(signals.get('C')?.aborted).toBe(true);
    // The schedule before stays.
    expect(g.controller().scheduled).toHaveLength(1);
  });

  test('the failure is the first in schedule order, not the first in time', async () => {
    const g = preparing(async (data) => {
      await tick(data.text === 'B' ? 20 : 0);
      throw new Error(`${data.text} fails`);
    });
    await g.schedule([play(0)]);
    await expect(
      g.element.setActionsSchedule!({
        schedule: [update(1000, { text: 'B' }), update(2000, { text: 'C' })],
      })
    ).rejects.toThrow('B fails');
  });

  test('a failure in data that only follows a refused update fails nothing', async () => {
    // 'no' refuses, so the update after it gives A/0.9, not no/0.9, which
    // was taken as accepted and prepared alongside it.
    const g = preparing((data) => {
      if (data.text === 'no' && data.share === 0.2) {
        throw new UnsupportedError('Not that one');
      }
      if (data.text === 'no') throw new Error('never shown');
      return `made for ${text(data)}`;
    });
    await g.element.load(nonRealTime);
    expect(
      await g.element.setActionsSchedule!({
        schedule: [
          play(0),
          update(1000, { text: 'no' }),
          update(2000, { share: 0.9 }),
        ],
      })
    ).toEqual({
      v_problems: [
        'At 1000 ms: Not that one; left out unless merged with a later update',
      ],
    });
    expect((await g.at(2500)).text).toBe('made for A/0.9');
  });

  test('a prepare of data a refusal made unreachable is aborted, not waited for', async () => {
    // 'no' refuses, so no/0.9, taken as accepted, is never shown: its
    // prepare, which never settles, is aborted, and A/0.9 is prepared.
    const signals = new Map<string, AbortSignal>();
    const g = preparing((data, signal) => {
      signals.set(text(data), signal);
      if (data.text === 'no' && data.share === 0.2) {
        return tick().then(() =>
          Promise.reject(new UnsupportedError('Not that one'))
        );
      }
      if (data.text === 'no') return new Promise(() => undefined);
      return `made for ${text(data)}`;
    });
    await g.element.load(nonRealTime);
    const setting = g.element.setActionsSchedule!({
      schedule: [
        play(0),
        update(1000, { text: 'no' }),
        update(2000, { share: 0.9 }),
      ],
    });
    const settled = await Promise.race([
      setting.then(() => true),
      tick(200).then(() => false),
    ]);
    expect(settled).toBe(true);
    expect(signals.get('no/0.9')?.aborted).toBe(true);
    expect(await setting).toEqual({
      v_problems: [
        'At 1000 ms: Not that one; left out unless merged with a later update',
      ],
    });
    expect((await g.at(2500)).text).toBe('made for A/0.9');
  });

  test('a value prepared as a guess that the plan shows is not prepared again', async () => {
    // Both updates come during the take: the planner merges the refused
    // one with the next, into no/0.9, which set() prepared as a guess.
    const prepared: string[] = [];
    const g = preparing((data) => {
      prepared.push(text(data));
      if (data.text === 'no' && data.share === 0.2) {
        throw new UnsupportedError('Not that one');
      }
      return `made for ${text(data)}`;
    });
    await g.element.load(nonRealTime);
    await g.element.setActionsSchedule!({
      schedule: [
        play(0),
        update(100, { text: 'no' }),
        update(200, { share: 0.9 }),
      ],
    });
    expect((await g.at(2000)).text).toBe('made for no/0.9');
    expect(prepared.filter((key) => key === 'no/0.9')).toHaveLength(1);
  });

  test('the same schedule set again keeps the value the plan shows by merging', async () => {
    const prepared: string[] = [];
    const g = preparing((data) => {
      prepared.push(text(data));
      if (data.text === 'no' && data.share === 0.2) {
        throw new UnsupportedError('Not that one');
      }
      return `made for ${text(data)}`;
    });
    await g.element.load(nonRealTime);
    const schedule = [
      play(0),
      update(100, { text: 'no' }),
      update(200, { share: 0.9 }),
    ];
    await g.element.setActionsSchedule!({ schedule });
    expect((await g.at(2000)).text).toBe('made for no/0.9');
    // Carried from the schedule before, which a set() knowing nothing
    // would prepare as a guess: kept.
    await g.element.setActionsSchedule!({ schedule: [...schedule] });
    expect((await g.at(2000)).text).toBe('made for no/0.9');
    expect(prepared.filter((key) => key === 'no/0.9')).toHaveLength(1);
    // A schedule that never shows it lets it go.
    await g.element.setActionsSchedule!({ schedule: [play(0)] });
    await g.element.setActionsSchedule!({ schedule: [...schedule] });
    expect((await g.at(2000)).text).toBe('made for no/0.9');
    expect(prepared.filter((key) => key === 'no/0.9')).toHaveLength(2);
  });

  // A limit (B8, issue #1): a value the plan shows only by merging updates
  // around two refusals or more is not among the values set() walks, so
  // the same schedule set again prepares it again.
  // Here no/0.2 and bad/0.4 refuse: the first two updates merge during the
  // take into no/0.4, bad refuses, and the last update gives no/0.9.
  test.fails(
    'the same schedule set again keeps a value the plan shows by merging around two refusals: a limit',
    async () => {
      const prepared: string[] = [];
      const g = preparing((data) => {
        const key = text(data);
        prepared.push(key);
        if (key === 'no/0.2' || key === 'bad/0.4') {
          throw new UnsupportedError('Refused');
        }
        return `made for ${key}`;
      });
      await g.element.load(nonRealTime);
      const schedule = [
        play(0),
        update(100, { text: 'no' }),
        update(200, { share: 0.4 }),
        update(2000, { text: 'bad' }),
        update(4000, { share: 0.9 }),
      ];
      try {
        await g.element.setActionsSchedule!({ schedule });
        expect((await g.at(4500)).text).toBe('made for no/0.9');
        expect(prepared.filter((key) => key === 'no/0.9')).toHaveLength(1);
        await g.element.setActionsSchedule!({ schedule: [...schedule] });
        expect((await g.at(4500)).text).toBe('made for no/0.9');
        expect(prepared.filter((key) => key === 'no/0.9')).toHaveLength(1);
      } finally {
        await g.element.dispose({});
      }
    }
  );

  /**
   * no/0.2 refuses after a tick, which makes no/0.9 a guess no one shows
   * as one after another would meet it; `guess` prepares no/0.9.
   */
  const guessing = (
    guess: (data: Data, signal: AbortSignal) => unknown,
    prepared: string[]
  ) =>
    preparing((data, signal) => {
      prepared.push(text(data));
      if (data.text === 'no' && data.share === 0.2) {
        return tick().then(() =>
          Promise.reject(new UnsupportedError('Not that one'))
        );
      }
      if (data.text !== 'no') return `made for ${text(data)}`;
      return guess(data, signal);
    });
  /** Slow, and gives up when its signal aborts, as an image load does. */
  const givingUp = (data: Data, signal: AbortSignal) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(`made for ${text(data)}`), 50);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve('GAVE UP');
      });
    });

  for (const [how, wrap] of [
    ['returned as is', (p: Promise<unknown>) => p],
    ['through an async function', async (p: Promise<unknown>) => await p],
  ] as const) {
    test(`a dropped prepare that settles in its own abort listener (${how}) is not kept`, async () => {
      const prepared: string[] = [];
      const g = guessing(
        (data, signal) => wrap(givingUp(data, signal)),
        prepared
      );
      await g.element.load(nonRealTime);
      await g.element.setActionsSchedule!({
        schedule: [
          play(0),
          update(100, { text: 'no' }),
          update(200, { share: 0.9 }),
        ],
      });
      expect((await g.at(2000)).text).toBe('made for no/0.9');
      expect(prepared.filter((key) => key === 'no/0.9')).toHaveLength(2);
    });
  }

  test('nor carried to the next schedule, which shows the value outright', async () => {
    const prepared: string[] = [];
    const g = guessing(givingUp, prepared);
    await g.element.load(nonRealTime);
    await g.element.setActionsSchedule!({
      schedule: [
        play(0),
        update(1000, { text: 'no' }),
        update(2000, { share: 0.9 }),
      ],
    });
    expect((await g.at(2500)).text).toBe('made for A/0.9');
    await g.element.setActionsSchedule!({
      schedule: [play(0), update(1000, { text: 'no', share: 0.9 })],
    });
    expect((await g.at(2500)).text).toBe('made for no/0.9');
  });

  test('a dropped prepare whose promise settled before the abort is kept', async () => {
    const prepared: string[] = [];
    const g = guessing(
      (data) => Promise.resolve(`made for ${text(data)}`),
      prepared
    );
    await g.element.load(nonRealTime);
    await g.element.setActionsSchedule!({
      schedule: [
        play(0),
        update(100, { text: 'no' }),
        update(200, { share: 0.9 }),
      ],
    });
    expect((await g.at(2000)).text).toBe('made for no/0.9');
    expect(prepared.filter((key) => key === 'no/0.9')).toHaveLength(1);
  });

  test('records, refusals and messages match one prepare after another', async () => {
    const entries = [
      play(0),
      update(1000, { text: 'B' }),
      update(2000, { text: 'no' }),
      update(3000, { share: 0.9 }),
      update(4000, { text: 'C', share: 'lots' }),
    ];
    const run = async (together: boolean) => {
      let running = 0;
      let most = 0;
      let started = 0;
      const g = preparing(async (data) => {
        running++;
        most = Math.max(most, running);
        // Together: the ones started first resolve last.
        if (together) await tick(20 - 5 * started++);
        running--;
        if (data.text === 'no') throw new UnsupportedError(`No ${text(data)}`);
        return `made for ${text(data)}`;
      });
      await g.element.load(nonRealTime);
      const result = await g.element.setActionsSchedule!({
        schedule: entries,
      });
      const frames: string[] = [];
      for (const ms of [500, 1500, 2500, 3500, 4500]) {
        frames.push((await g.at(ms)).text);
      }
      return { result, frames, most };
    };
    const one = await run(false);
    const together = await run(true);
    // B, no, no/0.9 and C/0.9 at once; then B/0.9, after no refused.
    expect(together.most).toBe(4);
    expect(together.result).toEqual(one.result);
    expect(together.frames).toEqual(one.frames);
    expect(one.result).toEqual({
      v_problems: [
        'At 2000 ms: No no/0.2; left out unless merged with a later update',
        'At 4000 ms: share must be number, kept 0.9',
      ],
    });
  });
});

// Issue 1, item 82: a seek at or after a scheduled action the graphic
// refused answers the refusal, as live answers the action, with the frame
// drawn without it; a seek before it answers 200.
describe('a seek past a refused action', () => {
  const answers = async (
    g: ReturnType<typeof graphic>,
    refusedAt: number,
    refusal: object,
    times: number[]
  ) => {
    const frames: { v: number; text: string }[] = [];
    for (const timestamp of times) {
      expect(
        await g.element.goToTime!({ timestamp }),
        `goToTime(${timestamp})`
      ).toEqual(timestamp < refusedAt ? { statusCode: 200 } : refusal);
      frames.push({ v: g.model.v, text: g.model.text });
    }
    return frames;
  };

  test('a take that refuses (the issue’s case)', async () => {
    const g = graphic(() => ({
      take: () => {
        throw new UnsupportedError('not now');
      },
    }));
    expect(await g.schedule([play(1000)])).toBeUndefined();
    const frames = await answers(
      g,
      1000,
      { statusCode: 400, statusMessage: 'not now' },
      [500, 1000, 2600, 500, 2600]
    );
    // Drawn without the take.
    expect(frames.map(({ v }) => v)).toEqual([0, 0, 0, 0, 0]);
  });

  test('an update whose data prepare() refuses', async () => {
    const g = graphic(() => ({
      prepare: (data: Data) => {
        if (data.text === 'no') throw new UnsupportedError('No no', 422);
      },
    }));
    expect(await g.schedule([play(0), update(1000, { text: 'no' })])).toEqual({
      v_problems: [
        'At 1000 ms: No no; left out unless merged with a later update',
      ],
    });
    // Refused once its out() has run (200 ms), where live answers it and
    // takes the graphic off air with the old data.
    const frames = await answers(
      g,
      1200,
      { statusCode: 422, statusMessage: 'No no' },
      [900, 1100, 1200, 2000, 900]
    );
    expect(frames).toEqual([
      { v: 1, text: 'A' },
      { v: 1, text: 'A' },
      { v: 0, text: 'A' },
      { v: 0, text: 'A' },
      { v: 1, text: 'A' },
    ]);
  });

  test('an update update() refuses', async () => {
    const g = graphic(() => ({
      update: () => {
        throw new UnsupportedError('no update');
      },
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    await answers(
      g,
      1000,
      { statusCode: 400, statusMessage: 'no update' },
      [900, 1000, 2000]
    );
  });
});

// Issue 1, item 161: a step that fails as live fails its action (a hook or
// a render that throws) ends the measured plan there. A seek before it
// answers 200 with live's frame; a seek at or after it answers live's 500
// and drops the plan, so the next seek measures again from the load.
describe('a seek before a step that fails', () => {
  const seeks = async (
    g: ReturnType<typeof graphic>,
    failsAt: number,
    message: string,
    times: number[]
  ) => {
    const frames: { v: number; text: string }[] = [];
    for (const timestamp of times) {
      expect(
        await g.element.goToTime!({ timestamp }),
        `goToTime(${timestamp})`
      ).toEqual(
        timestamp < failsAt
          ? { statusCode: 200 }
          : { statusCode: 500, statusMessage: message }
      );
      if (timestamp < failsAt)
        frames.push({ v: g.model.v, text: g.model.text });
    }
    return frames;
  };
  test('a take that throws at 1000 ms (the issue’s case)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let takes = 0;
    const g = graphic((model) => ({
      take: (_step: number, data: Data) => {
        takes++;
        if (data.text === 'B') throw new Error('No take of B');
        return gsap.timeline().to(model, { v: 1, duration: 0.5, ease: 'none' });
      },
    }));
    expect(
      await g.schedule([
        play(10),
        stop(400),
        update(900, { text: 'B' }),
        play(1000),
      ])
    ).toBeUndefined();
    const frames = await seeks(g, 1000, 'No take of B', [300]);
    close(frames[0]!.v, 0.58);
    // Planned up to the failing take (both takes called), then the first
    // drawn.
    expect(takes).toBe(2 + 1);
    await seeks(g, 1000, 'No take of B', [1000, 1500, 950, 300]);
    expect(g.model).toMatchObject({ text: 'A' });
    close(g.model.v, 0.58);
    // 1000 answered from the plan and dropped it, so 1500 and 950 each
    // measured it again from the load (950 drew the first take too); 300
    // kept that plan and drew the first take again.
    expect(takes).toBe(3 + 0 + 2 + 3 + 1);
    errors.mockRestore();
  });

  test('an update() that throws', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = graphic(() => ({
      update: () => {
        throw new Error('No update');
      },
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    const frames = await seeks(g, 1000, 'No update', [900, 1000, 2000, 500]);
    expect(frames).toEqual([
      { v: 1, text: 'A' },
      { v: 1, text: 'A' },
    ]);
    errors.mockRestore();
  });

  test('an update’s in() that throws, after its out()', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = graphic((model) => ({
      update: () => ({
        out: () =>
          gsap.timeline().to(model, { score: 0, duration: 0.2, ease: 'none' }),
        in: () => {
          throw new Error('No in');
        },
      }),
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    await seeks(g, 1200, 'No in', [900, 1100, 1200, 2000, 1100]);
    // During the out(), as live draws it.
    close(g.model.score, 0.5);
    errors.mockRestore();
  });

  test('a render that throws for an update off air', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = graphic((model) => ({
      render(data: Data) {
        if (data.text === 'B') throw new Error('No B');
        model.text = data.text;
        model.target = data.share;
      },
    }));
    await g.schedule([update(500, { text: 'B' }), play(1000)]);
    const frames = await seeks(g, 500, 'No B', [300, 500, 1200, 300]);
    expect(frames).toEqual([
      { v: 0, text: 'A' },
      { v: 0, text: 'A' },
    ]);
    errors.mockRestore();
  });

  test('a render that throws for an update on air', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = graphic((model) => ({
      render(data: Data) {
        if (data.text === 'B') throw new Error('No B');
        model.text = data.text;
        model.target = data.share;
      },
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    // Rendered once the update's out() has run (200 ms).
    await seeks(g, 1200, 'No B', [900, 1100, 1200, 2000, 900]);
    expect(g.model).toMatchObject({ v: 1, text: 'A' });
    errors.mockRestore();
  });

  test.each([false, true])(
    'an update with onAir fails export from its second half (skipAnimation: %s, item 163)',
    async (skipAnimation) => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const onAir = vi.fn(() => undefined);
      const into = vi.fn(() => undefined);
      const g = graphic((model) => ({
        update: (_prev: Data, next: Data) => ({
          out: () =>
            gsap
              .timeline()
              .to(model, { score: 0, duration: 0.2, ease: 'none' }),
          ...(next.text === 'B'
            ? {
                in: () =>
                  gsap.timeline().to(model, { score: 1, duration: 0.2 }),
              }
            : { onAir, in: into }),
        }),
      }));
      await g.schedule([
        play(0),
        update(1000, { text: 'B' }),
        update(2000, { text: 'C' }, { skipAnimation }),
      ]);
      const failsAt = skipAnimation ? 2000 : 2200;
      const message =
        '"nrt-update": this animator can\'t export update().onAir(). Export fails from the update\'s second half whenever onAir is given, without calling it: leave it out for export, or use tempo, whose export draws it.';
      // Seek straight past it, then back into the last frame that draws.
      await seeks(g, failsAt, message, [3000, failsAt - 1, failsAt, 1500]);
      expect(g.model).toMatchObject({ text: 'B', score: 1 });
      await seeks(g, failsAt, message, [2300, failsAt - 100]);
      expect(g.model.text).toBe('B');
      close(g.model.score, skipAnimation ? 1 : 0.5);
      expect(onAir).not.toHaveBeenCalled();
      expect(into).not.toHaveBeenCalled();
      errors.mockRestore();
    }
  );

  test('an update whose onAir is undefined exports as one without it (item 163)', async () => {
    const into = vi.fn(() => undefined);
    const g = graphic((model) => ({
      update: () => ({
        out: () =>
          gsap.timeline().to(model, { score: 0, duration: 0.2, ease: 'none' }),
        onAir: undefined,
        in: into,
      }),
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    expect(await g.element.goToTime!({ timestamp: 1300 })).toEqual({
      statusCode: 200,
    });
    expect(g.model.text).toBe('B');
    expect(into).toHaveBeenCalled();
  });

  test('an inherited onAir fails export too (item 163)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onAir = vi.fn(() => undefined);
    const g = graphic((model) => ({
      update: () =>
        Object.assign(Object.create({ onAir }), {
          out: () =>
            gsap
              .timeline()
              .to(model, { score: 0, duration: 0.2, ease: 'none' }),
        }),
    }));
    await g.schedule([play(0), update(1000, { text: 'B' })]);
    expect(await g.element.goToTime!({ timestamp: 1100 })).toEqual({
      statusCode: 200,
    });
    expect(await g.element.goToTime!({ timestamp: 1200 })).toMatchObject({
      statusCode: 500,
    });
    expect(onAir).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  test.each(['prepare', 'render'])(
    '%s refusing the update comes before its onAir (item 163)',
    async (hook) => {
      const onAir = vi.fn(() => undefined);
      const g = graphic((model) => ({
        [hook](data: Data) {
          if (data.text === 'B') throw new UnsupportedError('No B', 422);
        },
        update: () => ({
          out: () => gsap.timeline().to(model, { score: 0, duration: 0.2 }),
          onAir,
        }),
      }));
      await g.schedule([play(0), update(1000, { text: 'B' })]);
      expect(await g.element.goToTime!({ timestamp: 1200 })).toEqual({
        statusCode: 422,
        statusMessage: 'No B',
      });
      expect(onAir).not.toHaveBeenCalled();
    }
  );

  // Issue 1, item 173: data no entry gives, which only a planning pass
  // reaches (updates merged after a refused one), whose prepare() or
  // render() throws. The failure is tied to the time of the action that
  // shows it, as live fails that action: an update's prepare() at its start
  // (live prepares alongside the first half, and fails at once), its
  // render() where it renders.
  /** prepare() refuses X with share 0.2, and throws for X otherwise. */
  const failingX = (prepares: string[] = []) => ({
    prepare(data: Data) {
      prepares.push(`${data.text}/${data.share}`);
      if (data.text !== 'X') return data.text;
      if (data.share === 0.2) throw new UnsupportedError('No X');
      throw new Error('No X at 0.5');
    },
  });

  test('merged data whose prepare() throws, on air (item 173)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const prepares: string[] = [];
    const g = graphic(() => failingX(prepares));
    // Both during the take (0-500): merged into one update at 500, of data
    // no entry gives (X/0.5).
    expect(
      await g.schedule([
        play(0),
        update(100, { text: 'X' }),
        update(200, { share: 0.5 }),
      ])
    ).toEqual({
      v_problems: [
        'At 100 ms: No X; left out unless merged with a later update',
      ],
    });
    const frames = await seeks(
      g,
      500,
      'No X at 0.5',
      [300, 500, 800, 2000, 300]
    );
    expect(frames.map(({ text }) => text)).toEqual(['A', 'A']);
    close(frames[0]!.v, 0.6);
    close(frames[1]!.v, 0.6);
    // Once by the schedule (which took X as accepted at first, and fails
    // nothing for it), then by each seek that measures the plan again: the
    // first, each after the one that dropped it, and the last.
    expect(prepares.filter((data) => data === 'X/0.5')).toHaveLength(1 + 4);
    errors.mockRestore();
  });

  // Item 351: off air they are two updates. X is refused, as live when the
  // calls come in separate tasks, and no seek prepares the merged X/0.5. This
  // test pinned export's old rule before: 500 "No X at 0.5" from 1400.
  test('the same two off air are not merged', async () => {
    const prepares: string[] = [];
    const g = graphic(() => failingX(prepares));
    // Both during the takeout (1000-1400): two updates at 1400.
    await g.schedule([
      play(0),
      stop(1000),
      update(1100, { text: 'X' }),
      update(1200, { share: 0.5 }),
      play(2000),
    ]);
    // Setting the schedule tries X/0.5 once, before it knows X is refused.
    const tried = ['A/0.2', 'X/0.2', 'X/0.5', 'A/0.5'];
    expect(prepares).toEqual(tried);
    for (const [timestamp, target, v] of [
      [1300, 0.2, 0.25],
      [1400, 0.5, 0],
      [2500, 0.5, 1],
      [1300, 0.2, 0.25],
    ] as const) {
      expect(await g.element.goToTime!({ timestamp })).toEqual(
        timestamp < 1400
          ? { statusCode: 200 }
          : { statusCode: 400, statusMessage: 'No X' }
      );
      expect(g.model, `frame at ${timestamp}`).toMatchObject({
        text: 'A',
        target,
      });
      close(g.model.v, v);
    }
    // The seeks prepare nothing again.
    expect(prepares).toEqual(tried);
  });

  test('merged data whose render() throws, on air (item 173)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = graphic((model) => ({
      // Slow for X/0.5, so the schedule drops it once X/0.2 refuses: only
      // the planning pass prepares it, and checks its render.
      prepare(data: Data) {
        if (data.text !== 'X') return undefined;
        if (data.share === 0.2) throw new UnsupportedError('No X');
        return new Promise((resolve) => setTimeout(resolve, 10));
      },
      render(data: Data) {
        if (data.text === 'X') throw new Error('No render of X');
        model.text = data.text;
        model.target = data.share;
      },
    }));
    await g.schedule([
      play(0),
      update(100, { text: 'X' }),
      update(200, { share: 0.5 }),
    ]);
    // Rendered once the merged update's out() has run (500-700).
    const frames = await seeks(
      g,
      700,
      'No render of X',
      [300, 600, 700, 2000, 600]
    );
    expect(frames.map(({ text }) => text)).toEqual(['A', 'A', 'A']);
    // The last seek, 600: during the out().
    close(g.model.score, 0.5);
    errors.mockRestore();
  });
});

// Item 348. Off air, an accepted update's data can be data no entry gives (an
// update after a refused one) and be replaced before anything plays. A
// planning pass prepares it before it renders it, and what goes wrong with it
// is its own update's.
describe('data no entry gives, replaced off air', () => {
  test.each(['ok', 'prepare', 'render', 'throw'])('%s', async (mode) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unprepared: string[] = [];
    const g = graphic((model) => ({
      prepare({ text, share }: Data) {
        const key = `${text}/${share}`;
        if (mode === 'prepare' && key === 'A/0.9')
          throw new UnsupportedError('No A/0.9');
        return key;
      },
      render({ text, share }: Data, made: unknown) {
        const key = `${text}/${share}`;
        if (key === 'A/0.9') {
          if (made !== key) unprepared.push(key);
          if (mode === 'render') throw new UnsupportedError('No A/0.9');
          if (mode === 'throw') throw new Error('broken');
        }
        if (text === 'R') throw new UnsupportedError('No R');
        model.text = key;
      },
    }));
    await g.schedule([
      update(1000, { text: 'R' }),
      update(2000, { share: 0.9 }),
      update(3000, { text: 'C', share: 0.3 }),
      play(4000),
    ]);
    const refused = { statusCode: 400, statusMessage: 'No R' };
    const seek = (timestamp: number) => g.element.goToTime!({ timestamp });
    expect(await seek(1999)).toEqual(refused);
    expect(g.model.text).toBe('A/0.2');
    if (mode === 'throw') {
      for (const timestamp of [2000, 4500, 2000])
        expect(await seek(timestamp)).toMatchObject({
          statusCode: 500,
          statusMessage: 'broken',
        });
    } else {
      expect(await seek(2000)).toEqual(refused);
      expect(g.model.text).toBe(mode === 'ok' ? 'A/0.9' : 'A/0.2');
      expect(await seek(4500)).toEqual(refused);
      expect(g.model.text).toBe('C/0.3');
      close(g.model.v, 1);
    }
    expect(unprepared).toEqual([]);
    errors.mockRestore();
  });
});

// Item 348. Planning reverts its timelines after the last update. A revert
// that throws leaves the take's end on the page, so the first seek fails and
// draws nothing; the next one plans again.
test('a revert that fails after planning fails the seek', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  let score = 1;
  let broken = true;
  const target = {
    get score() {
      return score;
    },
    set score(value: number) {
      if (broken && score === 10 && value === 1) throw new Error('stuck');
      score = value;
    },
  };
  const g = graphic(() => ({
    take: () => gsap.timeline().to(target, { score: 10, duration: 0.1 }),
  }));
  await g.schedule([play(1000), stop(2000), update(3000, { text: 'B' })]);
  expect(await g.element.goToTime!({ timestamp: 0 })).toMatchObject({
    statusCode: 500,
    statusMessage: 'stuck',
  });
  broken = false;
  score = 1;
  expect(await g.element.goToTime!({ timestamp: 3000 })).toEqual({
    statusCode: 200,
  });
  expect(g.model.text).toBe('B');
  errors.mockRestore();
});

// The takeout's target throws when it is undone. The take, built before it, is
// undone all the same, so a later seek draws it from its start.
test.each(['planning', 'a seek back', 'a frame that fails'])(
  'after a revert that fails after %s, the other parts are still undone',
  async (when) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const taken = { x: 0 };
    let score = 1;
    let broken = when === 'planning';
    let failing = false;
    const target = {
      get score() {
        return score;
      },
      set score(value: number) {
        if (broken && value === 1) throw new Error('stuck');
        score = value;
      },
    };
    const g = graphic((model) => ({
      render(data: Data) {
        if (failing && data.text === 'B') throw new Error('render');
        model.text = data.text;
      },
      take: () =>
        gsap.timeline().to(taken, { x: 10, duration: 0.5, ease: 'none' }),
      takeout: () => gsap.timeline().to(target, { score: 10, duration: 0.1 }),
    }));
    const seek = (timestamp: number) => g.element.goToTime!({ timestamp });
    await g.schedule([play(0), stop(1000), update(2000, { text: 'B' })]);
    if (when !== 'planning') {
      expect(await seek(1500)).toEqual({ statusCode: 200 });
      expect([taken.x, score]).toEqual([10, 10]);
      broken = true;
      failing = when === 'a frame that fails';
    }
    // The revert's error, also over the render's.
    expect(await seek(failing ? 2500 : 0)).toMatchObject({
      statusCode: 500,
      statusMessage: 'stuck',
    });
    expect(taken.x).toBe(0);
    broken = false;
    failing = false;
    expect(await seek(250)).toEqual({ statusCode: 200 });
    close(taken.x, 5);
    errors.mockRestore();
  }
);

// Item 352. A retry doesn't undo what a failed revert left, but the rest state
// is written before it plans again.
test('a value in rest() is put back after a failed revert', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  let score = 1;
  let broken = true;
  const target = {
    get score() {
      return score;
    },
    set score(value: number) {
      if (broken && score === 10 && value === 1) throw new Error('stuck');
      score = value;
    },
  };
  const g = graphic((model) => ({
    rest: () => [
      [model, { v: 0, bar: 0 }],
      [target, { score: 1 }],
    ],
    take: () => gsap.timeline().to(target, { score: 10, duration: 0.1 }),
  }));
  await g.schedule([play(1000), stop(2000)]);
  const seek = () => g.element.goToTime!({ timestamp: 0 });
  expect(await seek()).toMatchObject({ statusCode: 500 });
  broken = false;
  expect(await seek()).toEqual({ statusCode: 200 });
  expect(score).toBe(1);
  errors.mockRestore();
});
