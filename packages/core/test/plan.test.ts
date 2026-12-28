import { describe, expect, test } from 'vitest';
import { UnsupportedError, type ScheduledAction } from '../src/protocol.ts';
import { createPlanner, planSchedule, type Segment } from '../src/plan.ts';

const at = (timestamp: number, type: string, params: object = {}) =>
  ({ timestamp, action: { type, params } }) as ScheduledAction;

const lengths = { take: 400, takeout: 300, step: 200, custom: 100 };

const plan = (entries: ScheduledAction[], stepCount = 1, hold = 1000) =>
  planSchedule({
    entries,
    initial: { label: 'a' },
    stepCount,
    merge: (data, patch) => ({ ...data, ...(patch as object) }),
    hold: () => hold,
    duration: (segment: Segment<{ label: string }>) =>
      lengths[segment.kind as keyof typeof lengths] ?? 0,
  });

describe('planSchedule', () => {
  test('phases of a take, a rest on air and a takeout', () => {
    const { stateAt } = plan([at(1000, 'playAction'), at(3000, 'stopAction')]);
    expect(stateAt(500)).toMatchObject({ phase: 'off', onAir: false });
    expect(stateAt(1200)).toMatchObject({
      phase: 'in',
      progress: 0.5,
      onAir: true,
      step: 0,
      onAirSince: 1000,
    });
    expect(stateAt(2000)).toMatchObject({ phase: 'on', progress: 1 });
    expect(stateAt(3150)).toMatchObject({
      phase: 'out',
      progress: 0.5,
      onAir: true,
    });
    expect(stateAt(3500)).toMatchObject({
      phase: 'off',
      onAir: false,
      onAirSince: undefined,
    });
  });

  test('an action during an animation waits for it', () => {
    const { segments } = plan([
      at(0, 'playAction'),
      at(1000, 'stopAction'),
      at(1100, 'playAction'),
    ]);
    expect(segments.map((s) => [s.kind, s.start])).toEqual([
      ['take', 0],
      ['takeout', 1000],
      ['take', 1300],
    ]);
  });

  test('skipAnimation takes no time', () => {
    const { stateAt } = plan([at(1000, 'playAction', { skipAnimation: true })]);
    expect(stateAt(1000)).toMatchObject({ phase: 'on', onAir: true });
  });

  test('steps and the end', () => {
    const { segments, stateAt } = plan(
      [at(0, 'playAction'), at(1000, 'playAction'), at(2000, 'playAction')],
      2
    );
    expect(segments.map((s) => s.kind)).toEqual(['take', 'step', 'takeout']);
    expect(stateAt(1100)).toMatchObject({ phase: 'step', step: 1 });
    expect(stateAt(1500)).toMatchObject({ phase: 'on', step: 1 });
  });

  test('stepCount 0 takes itself out after the hold, kept through updates', () => {
    const { segments, stateAt } = plan(
      [at(0, 'playAction'), at(600, 'updateAction', { data: { label: 'b' } })],
      0
    );
    // Take 0-400, hold 1000, out at 1400.
    expect(segments.map((s) => [s.kind, s.start])).toEqual([
      ['take', 0],
      ['takeout', 1400],
    ]);
    expect(stateAt(1000)).toMatchObject({ step: undefined, onAir: true });
    expect(stateAt(1000).data).toEqual({ label: 'b' });
  });

  test('an update after the auto-out deadline is not merged into one before it', () => {
    // Take 0-400, out at 1400. The custom action holds the update at 1360
    // until 1450; the one at 1420 comes after the deadline, so the
    // take-out goes between them, as it is queued between them in real time.
    const { segments, stateAt } = plan(
      [
        at(0, 'playAction'),
        at(1350, 'customAction', { id: 'flash', payload: null }),
        at(1360, 'updateAction', { data: { label: 'b' } }),
        at(1420, 'updateAction', { data: { label: 'c' } }),
      ],
      0
    );
    expect(segments.map((s) => [s.kind, s.start])).toEqual([
      ['take', 0],
      ['custom', 1350],
      ['takeout', 1450],
    ]);
    expect(stateAt(1500).data).toEqual({ label: 'b' });
    expect(stateAt(1800)).toMatchObject({ onAir: false, data: { label: 'c' } });
  });

  test('an entry before 0 plays at its own time', () => {
    const { segments, stateAt } = plan([at(-1000, 'playAction')]);
    expect(segments.map((s) => [s.kind, s.start])).toEqual([['take', -1000]]);
    expect(stateAt(0)).toMatchObject({ phase: 'on', onAir: true });
  });

  test('entries without a finite timestamp or an action are left out', () => {
    const { segments } = plan([
      at(1000, 'stopAction'),
      at(Number.NaN, 'stopAction'),
      { timestamp: 500 } as ScheduledAction,
      { timestamp: 0, action: { type: 'playAction' } } as ScheduledAction,
    ]);
    expect(segments.map((s) => [s.kind, s.start])).toEqual([
      ['take', 0],
      ['takeout', 1000],
    ]);
  });

  test('custom actions run alongside the state', () => {
    const { stateAt } = plan([
      at(0, 'playAction', { skipAnimation: true }),
      at(500, 'customAction', { id: 'flash', payload: null }),
    ]);
    expect(stateAt(550)).toMatchObject({
      phase: 'on',
      custom: { id: 'flash', progress: 0.5 },
    });
    expect(stateAt(700).custom).toBeUndefined();
  });

  test('data changes are recorded once per real change', () => {
    const { dataChanges, dataAt } = plan([
      at(100, 'updateAction', { data: { label: 'b' } }),
      at(200, 'updateAction', { data: { label: 'b' } }),
      at(300, 'updateAction', { data: { label: 'c' } }),
    ]);
    expect(dataChanges.map((c) => [c.at, c.next.label])).toEqual([
      [100, 'b'],
      [300, 'c'],
    ]);
    expect(dataAt(250)).toEqual({ label: 'b' });
  });

  test('hold() of NaN or Infinity means no auto-out, as in real time', () => {
    for (const hold of [NaN, Infinity, 2 ** 31]) {
      const { segments, stateAt } = plan([at(0, 'playAction')], 0, hold);
      expect(segments.map((s) => s.kind)).toEqual(['take']);
      expect(stateAt(100_000).onAir).toBe(true);
    }
  });

  test('a stop whose takeout refuses keeps the auto-out deadline', () => {
    let refuse = true;
    const { segments } = planSchedule({
      entries: [
        at(0, 'playAction'),
        at(500, 'stopAction'),
        at(700, 'updateAction', { data: { label: 'b' } }),
        at(5000, 'updateAction', { data: { label: 'c' } }),
      ],
      initial: { label: 'a' },
      stepCount: 0,
      merge: (data, patch) => ({ ...data, ...(patch as object) }),
      hold: () => 1000,
      duration(segment) {
        if (segment.kind !== 'takeout') return 100;
        // Refused until the data changes at 700.
        if (segment.data.label === 'a') return null;
        refuse = false;
        return 100;
      },
    });
    expect(refuse).toBe(false);
    // The take-out after the hold (100 + 1000), not lost with the stop.
    expect(segments.map((s) => [s.kind, s.start])).toEqual([
      ['take', 0],
      ['takeout', 1100],
    ]);
  });

  describe('supersede, as the live queue plays', () => {
    const live = (
      entries: ScheduledAction[],
      {
        stepCount = 1,
        hold = 1000,
        update,
      }: {
        stepCount?: number;
        hold?: number;
        update?: 'in-place' | 'retake';
      } = {}
    ) => {
      const cuts: [string, number][] = [];
      const result = planSchedule({
        entries,
        initial: { label: 'a' },
        stepCount,
        merge: (data, patch) => ({ ...data, ...(patch as object) }),
        hold: () => hold,
        update: update && (() => update),
        duration: (segment: Segment<{ label: string }>) =>
          ({ ...lengths, updateOut: 200, updateIn: 300 })[
            segment.kind as keyof typeof lengths
          ] ?? 0,
        supersede: true,
        superseded: (segment, cutAt) => cuts.push([segment.kind, cutAt]),
      });
      return { ...result, cuts };
    };
    const shape = (segments: ReturnType<typeof live>['segments']) =>
      segments.map((s) => [
        s.kind,
        s.start,
        s.duration,
        Boolean(s.superseded),
        s.skip,
      ]);

    test('an action during an animation finishes it and starts at once', () => {
      const { segments, cuts } = live([
        at(0, 'playAction'),
        at(100, 'stopAction'),
        at(1100, 'playAction'),
      ]);
      expect(shape(segments)).toEqual([
        ['take', 0, 100, true, false],
        ['takeout', 100, 300, false, false],
        ['take', 1100, 400, false, false],
      ]);
      expect(cuts).toEqual([['take', 100]]);
    });

    test('the rest of a superseded update runs at once, at the cut', () => {
      const { segments, dataChanges } = live(
        [
          at(0, 'playAction', { skipAnimation: true }),
          at(1000, 'updateAction', { data: { label: 'b' } }),
          at(1100, 'updateAction', { data: { label: 'c' } }),
        ],
        { update: 'in-place' }
      );
      expect(shape(segments)).toEqual([
        ['take', 0, 0, false, true],
        ['updateOut', 1000, 100, true, false],
        ['updateIn', 1100, 0, false, true],
        ['updateOut', 1100, 200, false, false],
        ['updateIn', 1300, 300, false, false],
      ]);
      // Not merged: each update shows its own data, as live.
      expect(dataChanges.map((c) => [c.at, c.next.label])).toEqual([
        [1100, 'b'],
        [1300, 'c'],
      ]);
    });

    test('updates at one time are not merged: the first runs at once', () => {
      const { segments } = live(
        [
          at(0, 'playAction', { skipAnimation: true }),
          at(1000, 'updateAction', { data: { label: 'b' } }),
          at(1000, 'updateAction', { data: { label: 'c' } }),
        ],
        { update: 'retake' }
      );
      expect(shape(segments).slice(1)).toEqual([
        ['takeout', 1000, 0, false, true],
        ['take', 1000, 0, false, true],
        ['takeout', 1000, 300, false, false],
        ['take', 1300, 400, false, false],
      ]);
    });

    test('an update off air during a takeout cuts it and changes the data then', () => {
      const { segments, dataChanges } = live([
        at(0, 'playAction', { skipAnimation: true }),
        at(1000, 'stopAction'),
        at(1100, 'updateAction', { data: { label: 'b' } }),
      ]);
      expect(shape(segments).at(-1)).toEqual([
        'takeout',
        1000,
        100,
        true,
        false,
      ]);
      expect(dataChanges.map((c) => c.at)).toEqual([1100]);
    });

    test('the take-out after the hold waits for a running animation, not cut by it', () => {
      const { segments } = live(
        [
          at(0, 'playAction'),
          // Runs past the deadline (400 + 1000): the take-out comes at its end.
          at(1300, 'customAction', { id: 'x' }),
        ],
        { stepCount: 0 }
      );
      expect(shape(segments)).toEqual([
        ['take', 0, 400, false, false],
        ['custom', 1300, 100, false, false],
        ['takeout', 1400, 300, false, false],
      ]);
    });

    test('a take-out after the hold that an action cuts short', () => {
      const { segments } = live(
        [at(0, 'playAction'), at(1500, 'customAction', { id: 'x' })],
        { stepCount: 0 }
      );
      expect(shape(segments)).toEqual([
        ['take', 0, 400, false, false],
        ['takeout', 1400, 100, true, false],
        ['custom', 1500, 100, false, false],
      ]);
    });

    test('at one time, segments, finishes and data changes keep the order the actions made them in', () => {
      const { segments, dataChanges } = live(
        [
          at(1000, 'updateAction', { data: { label: 'b' } }),
          at(1000, 'updateAction', { data: { label: 'c' } }),
          at(1000, 'playAction'),
          at(1200, 'stopAction'),
          at(1200, 'updateAction', { data: { label: 'd' } }),
        ],
        { update: 'retake' }
      );
      const [take, takeout] = segments;
      // Off air, both data changes come before the take at their time.
      expect(dataChanges.map((c) => [c.at, c.next.label])).toEqual([
        [1000, 'b'],
        [1000, 'c'],
        [1200, 'd'],
      ]);
      expect(dataChanges[1]!.seq).toBeLessThan(take!.seq);
      // The stop cuts the take short, then takes out; the update off air
      // comes after both, at the same time.
      expect(take!.finishSeq).toBeLessThan(takeout!.seq);
      expect(takeout!.seq).toBeLessThan(dataChanges[2]!.seq);
      expect(dataChanges.some((c) => c.inSegment)).toBe(false);
    });

    test("an update's data change on air is rendered by its second half", () => {
      for (const update of ['in-place', 'retake'] as const) {
        const { segments, dataChanges } = live(
          [
            at(0, 'playAction', { skipAnimation: true }),
            at(1000, 'updateAction', { data: { label: 'b' } }),
          ],
          { update }
        );
        const second = segments.at(-1)!;
        expect(dataChanges).toMatchObject([
          { at: second.start, inSegment: true },
        ]);
        expect(dataChanges[0]!.seq).toBeLessThan(second.seq);
      }
    });

    test('a take cut short: the deadline is the hold from where it was cut, as live', () => {
      for (const entry of [
        at(1200, 'customAction', { id: 'x' }),
        at(1200, 'updateAction', { data: { label: 'b' } }),
      ]) {
        const { segments } = live([at(1000, 'playAction'), entry], {
          stepCount: 0,
          update: 'in-place',
        });
        // Take 1000 → 1400, cut at 1200: out at 1200 + 1000, not 2400.
        expect(shape(segments)[0]).toEqual(['take', 1000, 200, true, false]);
        expect(shape(segments).at(-1)).toEqual([
          'takeout',
          2200,
          300,
          false,
          false,
        ]);
      }
    });

    test('past the deadline, an action cut short by the next entry: the take-out waits for that entry', () => {
      const { segments } = live(
        [
          at(0, 'playAction'),
          // Deadline 1400. Out 1300 → 1500; the in half, cut before it
          // starts, runs at once at 1450.
          at(1300, 'updateAction', { data: { label: 'b' } }),
          at(1450, 'updateAction', { data: { label: 'c' } }),
        ],
        { stepCount: 0, update: 'in-place' }
      );
      expect(shape(segments)).toEqual([
        ['take', 0, 400, false, false],
        ['updateOut', 1300, 150, true, false],
        ['updateIn', 1450, 0, false, true],
        ['updateOut', 1450, 200, false, false],
        ['updateIn', 1650, 300, false, false],
        ['takeout', 1950, 300, false, false],
      ]);
    });

    test('past the deadline, an action that ended by itself at the next entry: the take-out first', () => {
      const { segments, dataChanges } = live(
        [
          at(0, 'playAction'),
          at(1350, 'customAction', { id: 'x' }),
          at(1450, 'updateAction', { data: { label: 'b' } }),
        ],
        { stepCount: 0, update: 'in-place' }
      );
      expect(shape(segments)).toEqual([
        ['take', 0, 400, false, false],
        ['custom', 1350, 100, false, false],
        // Superseded at once by the update, as live.
        ['takeout', 1450, 0, false, true],
      ]);
      // Off air by then: the data changes without an animation.
      expect(dataChanges.map((c) => c.at)).toEqual([1450]);
    });

    test("a stepCount 0 graphic played again on air: the take at the takeout's end", () => {
      const { segments } = live([at(0, 'playAction'), at(500, 'playAction')], {
        stepCount: 0,
      });
      expect(shape(segments)).toEqual([
        ['take', 0, 400, false, false],
        ['takeout', 500, 300, false, false],
        ['take', 800, 400, false, false],
        ['takeout', 2200, 300, false, false],
      ]);
    });

    test('reach() comes before every hold() and update(), after the cut at that time', () => {
      const log: string[] = [];
      planSchedule({
        entries: [
          at(0, 'playAction'),
          at(600, 'updateAction', { data: { label: 'b' } }),
          at(700, 'playAction'),
          at(900, 'updateAction', { data: { label: 'c' } }),
        ],
        initial: { label: 'a' },
        stepCount: 0,
        merge: (data, patch) => ({ ...data, ...(patch as object) }),
        hold: () => (log.push('hold'), 1000),
        update: () => (log.push('update'), 'in-place'),
        duration: (segment: Segment<{ label: string }>) => {
          log.push(`${segment.kind}@${segment.start}`);
          return { take: 400, takeout: 300, updateOut: 200, updateIn: 300 }[
            segment.kind as 'take'
          ];
        },
        supersede: true,
        superseded: (segment, cutAt) =>
          log.push(`cut ${segment.kind}@${cutAt}`),
        reach: (time) => log.push(`reach ${time}`),
      });
      expect(log).toEqual([
        'reach 0',
        'hold',
        'take@0',
        'reach 600',
        'update',
        'updateOut@600',
        // The rest of the update, at once at the cut.
        'cut updateOut@700',
        'updateIn@700',
        'takeout@700',
        // The take of the play again at the takeout's end, which the
        // update at 900 cuts short: the cut first, then hold() at 900.
        'cut takeout@900',
        'reach 900',
        'hold',
        'take@900',
        'reach 900',
        'update',
        'updateOut@900',
        'updateIn@1100',
        'takeout@1900',
      ]);
    });

    // Issue 1, item 348.
    test('changed() comes at every accepted update off air, before the next question', () => {
      const log: string[] = [];
      planSchedule({
        entries: [
          at(100, 'updateAction', { data: { label: 'b' } }),
          at(200, 'updateAction', { data: { label: 'refused' } }),
          at(300, 'updateAction', { data: { label: 'c' } }),
          at(400, 'playAction'),
          // On air: its own segments show it.
          at(1000, 'updateAction', { data: { label: 'd' } }),
          at(2000, 'stopAction'),
          // Both wait for the takeout, and each is an update of its own. This
          // test pinned export's old rule before item 351: one update, f.
          at(2100, 'updateAction', { data: { label: 'e' } }),
          at(2200, 'updateAction', { data: { label: 'f' } }),
        ],
        initial: { label: 'a' },
        stepCount: 0,
        merge: (data, patch) => ({ ...data, ...(patch as object) }),
        hold: () => (log.push('hold'), Infinity),
        update: () => 'in-place',
        refused: ({ label }) => (label === 'refused' ? 'render' : undefined),
        duration: ({ kind }: Segment<{ label: string }>) => (
          log.push(kind),
          { take: 400, takeout: 300 }[kind as 'take']
        ),
        changed: (time, { label }, { onAir }, { dataChanges }) => {
          expect(dataChanges.at(-1)).toMatchObject({
            at: time,
            next: { label },
            onAir,
          });
          log.push(`${label}@${time} ${onAir ? 'on' : 'off'}`);
        },
      });
      expect(log).toEqual([
        'b@100 off',
        'c@300 off',
        'hold',
        'take',
        'updateOut',
        'updateIn',
        'takeout',
        'e@2300 off',
        'f@2300 off',
      ]);
    });

    test('changed() leaves out an update on air that has no animation', () => {
      const times: number[] = [];
      const { dataChanges } = planSchedule({
        entries: [
          at(0, 'playAction'),
          at(500, 'updateAction', { data: { label: 'b' } }),
        ],
        initial: { label: 'a' },
        stepCount: 1,
        merge: (data, patch) => ({ ...data, ...(patch as object) }),
        hold: () => Infinity,
        duration: () => 100,
        changed: (time) => times.push(time),
      });
      expect(dataChanges.map((c) => c.at)).toEqual([500]);
      expect(times).toEqual([]);
    });

    test('an update refused while the last animation runs is asked first and cuts nothing short', () => {
      const log: string[] = [];
      let thrown = false;
      const { segments, dataChanges } = planSchedule({
        entries: [
          at(0, 'playAction'),
          at(200, 'updateAction', { data: { label: 'nope' } }),
          at(300, 'updateAction', { data: { label: 'b' } }),
          at(500, 'updateAction', { data: { label: 'nope' } }),
          at(600, 'updateAction', { data: { label: 'c' } }),
          at(900, 'updateAction', { data: { label: 'nope' } }),
        ],
        initial: { label: 'a' },
        stepCount: 1,
        merge: (data, patch) => ({ ...data, ...(patch as object) }),
        hold: () => 1000,
        update: (_prev, next) => {
          log.push(`update ${next.label}`);
          if (next.label === 'nope') return null;
          if (next.label === 'b' && !thrown) {
            thrown = true;
            throw new Error('the first ask only');
          }
          return 'in-place';
        },
        duration: (segment: Segment<{ label: string }>) =>
          ({ take: 400, updateOut: 200, updateIn: 300 })[
            segment.kind as 'take'
          ],
        supersede: true,
        asksUpdateFirst: true,
        superseded: (segment, cutAt) =>
          log.push(`cut ${segment.kind}@${cutAt}`),
        reach: (time) => log.push(`reach ${time}`),
      });
      expect(log).toEqual([
        // Refused before the cut: the take plays on.
        'reach 200',
        'update nope',
        // An error, not a refusal, before the cut: asked again after it.
        'reach 300',
        'update b',
        'cut take@300',
        'reach 300',
        'update b',
        // The in starts at the update's time (placed skipped): not asked
        // first, refused once the update runs.
        'reach 500',
        'update nope',
        // Nothing runs: asked once.
        'reach 600',
        'update c',
        // Refused during the in: it plays on.
        'reach 900',
        'update nope',
      ]);
      expect(
        segments.map((s) => [s.kind, s.start, s.duration, s.skip])
      ).toEqual([
        ['take', 0, 300, false],
        ['updateOut', 300, 200, false],
        ['updateIn', 500, 0, true],
        ['updateOut', 600, 200, false],
        ['updateIn', 800, 300, false],
      ]);
      expect(dataChanges.map((c) => [c.at, c.next.label])).toEqual([
        [500, 'b'],
        [800, 'c'],
      ]);
    });

    test('a data change records the state it happens in, not the state after later actions at its time', () => {
      const { dataChanges, stateAt } = live([
        at(500, 'updateAction', { data: { label: 'b' } }),
        at(500, 'playAction'),
      ]);
      expect(dataChanges).toMatchObject([
        { at: 500, onAir: false, step: undefined },
      ]);
      expect(stateAt(500)).toMatchObject({ onAir: true, step: 0 });
    });

    for (const update of ['in-place', 'retake'] as const) {
      for (const by of ['prepare', 'render'] as const) {
        test(`an update refused (${by}, ${update}) cut short in its first half: off air where the next action comes`, () => {
          const cuts: [string, number][] = [];
          const { segments, dataChanges } = planSchedule({
            entries: [
              at(10, 'playAction'),
              at(715, 'updateAction', { data: { label: 'nope' } }),
              at(815, 'updateAction', { data: { label: 'c' } }),
            ],
            initial: { label: 'a' },
            stepCount: 1,
            merge: (data, patch) => ({ ...data, ...(patch as object) }),
            hold: () => 1000,
            update: () => update,
            refused: (data) => (data.label === 'nope' ? by : undefined),
            duration: (segment: Segment<{ label: string }>) =>
              ({ take: 500, takeout: 400, updateOut: 200 })[
                segment.kind as 'take'
              ],
            supersede: true,
            superseded: (segment, cutAt) => cuts.push([segment.kind, cutAt]),
          });
          const first = update === 'in-place' ? 'updateOut' : 'takeout';
          expect(
            segments.map((s) => [s.kind, s.start, s.duration, !!s.superseded])
          ).toEqual([
            ['take', 10, 500, false],
            [first, 715, 100, true],
            ['cut', 815, 0, false],
          ]);
          expect(cuts).toEqual([[first, 815]]);
          // Off air with the old data, so the next update changes it at once.
          expect(dataChanges).toMatchObject([
            { at: 815, next: { label: 'c' }, onAir: false },
          ]);
        });
      }
    }
  });

  describe('the cut after a refused retake resets first (afterReset)', () => {
    const run = (
      update: 'in-place' | 'retake',
      how: 'take' | 'render' | 'prepare' | 'known render'
    ) =>
      planSchedule({
        entries: [
          at(0, 'playAction'),
          at(1000, 'updateAction', { data: { label: 'nope' } }),
        ],
        initial: { label: 'a' },
        stepCount: 1,
        merge: (data, patch) => ({ ...data, ...(patch as object) }),
        hold: () => 1000,
        update: () => update,
        refused: (data) =>
          data.label !== 'nope'
            ? undefined
            : how === 'prepare'
              ? 'prepare'
              : how === 'known render'
                ? 'render'
                : undefined,
        // The second half (a retake's take, an update's in) refused by its
        // hook or its render.
        duration: (segment: Segment<{ label: string }>) =>
          (how === 'take' || how === 'render') &&
          segment.update &&
          (segment.kind === 'take' || segment.kind === 'updateIn')
            ? null
            : (lengths[segment.kind as keyof typeof lengths] ?? 200),
      }).segments.map((s) => [s.kind, s.start, s.afterReset === true]);

    for (const how of ['take', 'render'] as const)
      test(`a retake whose ${how} refuses: the cut is marked, as live resets before that render`, () => {
        expect(run('retake', how)).toEqual([
          ['take', 0, false],
          ['takeout', 1000, false],
          ['cut', 1300, true],
        ]);
      });

    test('a retake to data whose render refusal the plan knows: the cut is marked', () => {
      expect(run('retake', 'known render')).toEqual([
        ['take', 0, false],
        ['takeout', 1000, false],
        ['cut', 1300, true],
      ]);
    });

    test("a retake whose prepare refuses: not marked, since live's prepare refuses before the reset", () => {
      expect(run('retake', 'prepare')).toEqual([
        ['take', 0, false],
        ['takeout', 1000, false],
        ['cut', 1300, false],
      ]);
    });

    for (const how of ['take', 'known render', 'prepare'] as const)
      test(`an update in place refused (${how}): not marked`, () => {
        expect(run('in-place', how).every(([, , a]) => a === false)).toBe(true);
      });
  });

  describe("a takeout that fails ('cut'): off air at once, a cut in its place", () => {
    const failing = (
      entries: ScheduledAction[],
      { stepCount = 1, supersede = false } = {}
    ) =>
      planSchedule({
        entries,
        initial: { label: 'a' },
        stepCount,
        merge: (data, patch) => ({ ...data, ...(patch as object) }),
        hold: () => 1000,
        update: () => 'retake',
        duration: (segment: Segment<{ label: string }>) =>
          segment.kind === 'takeout'
            ? 'cut'
            : lengths[segment.kind as keyof typeof lengths],
        supersede,
      });
    const shape = (segments: ReturnType<typeof failing>['segments']) =>
      segments.map((s) => [s.kind, s.start, s.duration, s.data.label]);

    for (const supersede of [false, true]) {
      test(`a stop, then a play${supersede ? ' (supersede)' : ''}`, () => {
        const { segments, stateAt } = failing(
          [at(0, 'playAction'), at(200, 'stopAction'), at(1000, 'playAction')],
          { supersede }
        );
        expect(shape(segments)).toEqual([
          ['take', 0, supersede ? 200 : 400, 'a'],
          ['cut', supersede ? 200 : 400, 0, 'a'],
          ['take', 1000, 400, 'a'],
        ]);
        expect(stateAt(supersede ? 200 : 400)).toMatchObject({
          onAir: false,
          phase: 'off',
          step: undefined,
        });
      });
    }

    test('a retake: off air with the old data, the update dropped', () => {
      const { segments, dataChanges, stateAt } = failing([
        at(0, 'playAction'),
        at(1000, 'updateAction', { data: { label: 'b' } }),
      ]);
      expect(shape(segments)).toEqual([
        ['take', 0, 400, 'a'],
        ['cut', 1000, 0, 'a'],
      ]);
      expect(dataChanges).toEqual([]);
      expect(stateAt(1000)).toMatchObject({
        onAir: false,
        data: { label: 'a' },
      });
    });

    test('stepCount 0: the auto-out, and a play again on air with no take', () => {
      const { segments } = failing(
        [
          at(0, 'playAction'),
          at(2000, 'playAction'),
          at(2500, 'playAction'),
          at(2600, 'playAction'),
        ],
        { stepCount: 0 }
      );
      expect(shape(segments)).toEqual([
        ['take', 0, 400, 'a'],
        ['cut', 1400, 0, 'a'],
        ['take', 2000, 400, 'a'],
        ['cut', 2500, 0, 'a'],
        ['take', 2600, 400, 'a'],
        ['cut', 4000, 0, 'a'],
      ]);
    });

    // Item 354: live answers the action with the refusal of the old data's
    // render at the cut, from the cut on, not from the call.
    describe('the refusal at the cut', () => {
      const old = new Error('the old data');
      const refusals = (
        entries: ScheduledAction[],
        {
          stepCount = 1,
          mode = 'default' as 'default' | 'supersede' | 'wait',
          refuses = true,
        } = {}
      ) => {
        const planner = createPlanner({
          entries,
          initial: { label: 'a' },
          stepCount,
          merge: (data, patch) => ({ ...data, ...(patch as object) }),
          hold: () => 1000,
          update: () => 'retake',
          duration: (segment: Segment<{ label: string }>) => {
            if (segment.kind === 'cut' && refuses) segment.refusal = old;
            return segment.kind === 'takeout'
              ? 'cut'
              : lengths[segment.kind as keyof typeof lengths];
          },
          supersede: mode !== 'default',
          waits: mode === 'wait',
        });
        while (planner.step());
        const cut = planner.segments.find((s) => s.kind === 'cut');
        return { refusals: planner.refusals, cut: cut?.start };
      };
      const play = at(0, 'playAction');
      const actions = {
        stop: at(200, 'stopAction'),
        replay: at(200, 'playAction'),
        retake: at(200, 'updateAction', { data: { label: 'b' } }),
      };
      const cuts = { default: 400, supersede: 200, wait: 400 };

      for (const mode of ['default', 'supersede', 'wait'] as const) {
        for (const name of ['stop', 'replay', 'retake'] as const) {
          const options = { mode, stepCount: name === 'replay' ? 0 : 1 };
          test(`${mode}: answers the ${name}, from the cut`, () => {
            expect(refusals([play, actions[name]], options)).toEqual({
              refusals: [{ at: cuts[mode], requested: 200, error: old }],
              cut: cuts[mode],
            });
          });
          test(`${mode}: no refusal at the ${name}'s cut, none in the plan`, () => {
            expect(
              refusals([play, actions[name]], {
                ...options,
                refuses: false,
              })
            ).toEqual({ refusals: [], cut: cuts[mode] });
          });
        }
        test(`${mode}: the auto-out's answers no action`, () => {
          const options = { mode, stepCount: 0 };
          const alone = { refusals: [], cut: 1400 };
          expect(refusals([play], options)).toEqual(alone);
          // Due before an entry, and planned with it.
          expect(
            refusals(
              [play, at(2000, 'updateAction', { data: { label: 'b' } })],
              options
            )
          ).toEqual(alone);
        });
      }
    });
  });
});

// Item 351. Live renders and answers an update off air on its own when its
// call is answered before the next comes, also during a takeout or a custom
// action. So does the plan: each takes effect at the time it can start, in
// schedule order. On air an update has an animation, which an export can't
// cut, so those that wait, or come at one time, stay one update.
describe('consecutive updates', () => {
  type Data = { label: string; share: number };
  const run = (entries: ScheduledAction[], hold = Infinity) => {
    const { dataChanges, refusals, segments, stateAt } = planSchedule<Data>({
      entries,
      initial: { label: 'a', share: 0.2 },
      stepCount: 0,
      merge: (data, patch) => ({ ...data, ...(patch as object) }),
      hold: () => hold,
      update: () => 'in-place',
      refused: ({ label }) => label === 'R',
      refusal: () => new UnsupportedError('No R'),
      duration: ({ kind }) =>
        ({ ...lengths, updateOut: 200, updateIn: 300 })[kind as 'take'] ?? 0,
    });
    return {
      changes: dataChanges.map(({ at, next }) => [at, next.label, next.share]),
      refused: refusals!.map(({ at }) => at),
      segments: segments.map(({ kind, start }) => [kind, start]),
      last: stateAt(9000).data,
    };
  };
  const update = (timestamp: number, data: Partial<Data>, skip = false) =>
    at(timestamp, 'updateAction', { data, skipAnimation: skip });
  const play = at(0, 'playAction');
  // The takeout is from 1000 to 1300, the custom action from 1000 to 1100.
  const takeout = [play, at(1000, 'stopAction')];
  const custom = [at(1000, 'customAction', { id: 'pulse', payload: null })];

  describe.each<[string, ScheduledAction[], number, number, number, number?]>([
    ['at one time, before anything', [], 0, 0, 0],
    ['at one time, after a takeout', takeout, 2000, 2000, 2000],
    ['at one time, as the takeout ends', takeout, 1300, 1300, 1300],
    ['during the takeout', takeout, 1100, 1200, 1300],
    ['during the takeout and as it ends', takeout, 1100, 1300, 1300],
    ['at one time, during the takeout', takeout, 1100, 1100, 1300],
    // The take ends at 400, and the takeout after the hold is from 1400.
    ['during the takeout after the hold', [play], 1500, 1600, 1700, 1000],
    ['during a custom action off air', custom, 1020, 1080, 1100],
    [
      'a skipped stop, then both at its time',
      [play, at(1000, 'stopAction', { skipAnimation: true })],
      1000,
      1000,
      1000,
    ],
  ])('off air, %s', (_, before, first, second, start, hold) => {
    test('both accepted', () => {
      const got = run(
        [
          ...before,
          update(first, { label: 'b' }),
          update(second, { label: 'c' }),
        ],
        hold
      );
      expect(got.changes).toEqual([
        [start, 'b', 0.2],
        [start, 'c', 0.2],
      ]);
      // They take no time.
      expect(got.segments).toEqual(run(before, hold).segments);
    });
    test('back to the data shown before', () => {
      expect(
        run(
          [
            ...before,
            update(first, { label: 'b' }),
            update(second, { label: 'a' }),
          ],
          hold
        ).changes
      ).toEqual([
        [start, 'b', 0.2],
        [start, 'a', 0.2],
      ]);
    });
    test('the first keeps its data when the second is refused', () => {
      const got = run(
        [
          ...before,
          update(first, { share: 0.9 }),
          update(second, { label: 'R' }),
        ],
        hold
      );
      expect(got.changes).toEqual([[start, 'a', 0.9]]);
      expect(got.refused).toEqual([start]);
      expect(got.last).toEqual({ label: 'a', share: 0.9 });
    });
    test('the second gets nothing from the first, which is refused', () => {
      const got = run(
        [
          ...before,
          update(first, { label: 'R', share: 0.9 }),
          update(second, { label: 'c' }),
        ],
        hold
      );
      expect(got.changes).toEqual([[start, 'c', 0.2]]);
      expect(got.refused).toEqual([start]);
    });
  });

  test('off air, one that changes nothing is no change', () => {
    expect(
      run([
        update(0, { label: 'b' }),
        update(0, { label: 'b' }, true),
        update(0, { label: 'c' }),
      ]).changes
    ).toEqual([
      [0, 'b', 0.2],
      [0, 'c', 0.2],
    ]);
  });

  test.each<[string, ScheduledAction[], number, number, number]>([
    ['at one time', [play], 1000, 1000, 1000],
    ['during the take', [play], 100, 300, 400],
    ['during the take and as it ends', [play], 100, 400, 400],
    ['during a custom action', [play, ...custom], 1020, 1080, 1100],
  ])('on air, %s: one update', (_, before, first, second, start) => {
    const got = run([
      ...before,
      update(first, { label: 'b', share: 0.9 }),
      update(second, { label: 'c' }),
    ]);
    // The new data is shown once the first half has played.
    expect(got.changes).toEqual([[start + 200, 'c', 0.9]]);
    expect(got.segments.slice(-2)).toEqual([
      ['updateOut', start],
      ['updateIn', start + 200],
    ]);
  });
});
