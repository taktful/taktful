import { describe, expect, test } from 'vitest';
import { createPlanner, type PlanOptions } from '../src/plan.ts';
import type { ScheduledAction } from '../src/protocol.ts';

const call = (timestamp: number, type: string, params: object = {}) =>
  ({ timestamp, action: { type, params } }) as ScheduledAction;
const play = (t: number) => call(t, 'playAction');
const stop = (t: number, skipAnimation = false) =>
  call(t, 'stopAction', { skipAnimation });
const update = (t: number, text: string, skipAnimation = false) =>
  call(t, 'updateAction', { data: { text }, skipAnimation });
const lengths = {
  take: 500,
  takeout: 400,
  updateOut: 200,
  updateIn: 300,
  step: 150,
  custom: 100,
  cut: 0,
};
type Data = { text: string };

function plan(
  entries: ScheduledAction[],
  options: Partial<PlanOptions<Data>> = {}
) {
  const planner = createPlanner<Data>({
    entries: [play(10), ...entries],
    initial: { text: 'A' },
    stepCount: 3,
    merge: (data, patch) => ({ ...data, ...(patch as object) }),
    hold: () => 1000,
    duration: (s) => lengths[s.kind],
    update: (_, next) => (next.text === 'X' ? null : 'in-place'),
    supersede: true,
    asksUpdateFirst: true,
    waits: true,
    ...options,
  });
  while (planner.step());
  return {
    ...planner,
    times: planner.segments.map((s) => [s.kind, s.start, s.duration]),
    changes: planner.dataChanges.map((c) => [c.at, c.next.text, c.onAir]),
  };
}

describe('planning actions that wait', () => {
  test('update then stop takes the new data out', () => {
    const p = plan([update(310, 'B'), stop(410)]);
    expect(p.times).toEqual([
      ['take', 10, 500],
      ['updateOut', 510, 200],
      ['updateIn', 710, 300],
      ['takeout', 1010, 400],
    ]);
    expect(p.changes).toEqual([[710, 'B', true]]);
    expect(p.segments.at(-1)?.data.text).toBe('B');
  });

  test('stop then update renders off air', () => {
    const p = plan([stop(310), update(410, 'B')]);
    expect(p.times).toEqual([
      ['take', 10, 500],
      ['takeout', 510, 400],
    ]);
    expect(p.changes).toEqual([[910, 'B', false]]);
  });

  test('updates merge up to the start, excluding a call at the end of the take', () => {
    const p = plan([
      update(310, 'X'),
      update(350, 'C'),
      update(510, 'D'),
      stop(530),
    ]);
    expect(p.refusals).toEqual([]);
    expect(p.changes).toEqual([
      [710, 'C', true],
      [1210, 'D', true],
    ]);
    expect(p.times.at(-1)).toEqual(['takeout', 1510, 400]);
  });

  test('plays during a take advance in order and a custom action separates updates', () => {
    const p = plan([
      play(215),
      play(330),
      update(350, 'B'),
      call(370, 'customAction', { id: 'flash' }),
      update(390, 'C'),
    ]);
    expect(p.times.slice(1, 3)).toEqual([
      ['step', 510, 150],
      ['step', 660, 150],
    ]);
    expect(p.segments.slice(1, 3).map((s) => s.step)).toEqual([1, 2]);
    expect(p.changes).toEqual([
      [1010, 'B', true],
      [1610, 'C', true],
    ]);
  });

  test('a skip finishes the take, drains one merged group and runs separately', () => {
    const p = plan([
      update(310, 'B'),
      update(350, 'C'),
      update(450, 'D', true),
    ]);
    expect(p.times).toEqual([
      ['take', 10, 440],
      ['updateOut', 450, 0],
      ['updateIn', 450, 0],
      ['updateOut', 450, 0],
      ['updateIn', 450, 0],
    ]);
    expect(p.changes).toEqual([
      [450, 'C', true],
      [450, 'D', true],
    ]);
    expect(p.segments.map((s) => s.skipAnimation)).toEqual([
      undefined,
      undefined,
      undefined,
      true,
      true,
    ]);
  });

  test.each(['X', 'B'])(
    'an update at the skip time stays separate from the waiting update to %s',
    (first) => {
      const p = plan([update(310, first), update(450, 'C'), stop(450, true)]);
      expect(p.refusals).toMatchObject(
        first === 'X' ? [{ requested: 310, at: 450 }] : []
      );
      expect(
        p.dataChanges.map((c) => [c.requested, c.at, c.prev.text, c.next.text])
      ).toEqual(
        first === 'X'
          ? [[450, 450, 'A', 'C']]
          : [
              [310, 450, 'A', 'B'],
              [450, 450, 'B', 'C'],
            ]
      );
      expect(p.times.at(-1)).toEqual(['takeout', 450, 0]);
    }
  );

  test('a skip during the first half cuts it and skips the second', () => {
    const p = plan([update(310, 'B'), stop(615, true)]);
    expect(p.times.slice(1)).toEqual([
      ['updateOut', 510, 105],
      ['updateIn', 615, 0],
      ['takeout', 615, 0],
    ]);
    expect(p.segments[1]?.superseded).toBe(true);
  });
});

describe('the hold ends at 1510', () => {
  const held = { stepCount: 0 };
  test('a call at the deadline comes after the take-out', () => {
    const p = plan([update(1510, 'D')], held);
    expect(p.times.at(-1)).toEqual(['takeout', 1510, 400]);
    expect(p.changes).toEqual([[1910, 'D', false]]);
  });

  test('the deadline separates calls waiting on either side, even at an animation end', () => {
    const p = plan(
      [update(1010, 'B'), update(1410, 'C'), update(1510, 'D')],
      held
    );
    expect(p.changes).toEqual([
      [1210, 'B', true],
      [1710, 'C', true],
      [2410, 'D', false],
    ]);
    expect(p.times.at(-1)).toEqual(['takeout', 2010, 400]);
  });

  test.each([play, stop])(
    'moving the deadline removes the old barrier (%#)',
    (move) => {
      const p = plan(
        [update(1405, 'B'), move(1450), update(1460, 'C'), update(1605, 'D')],
        held
      );
      expect(p.changes).toEqual([
        [1605, 'B', true],
        move === play ? [3005, 'D', true] : [2305, 'D', false],
      ]);
      expect(p.times.at(-1)).toEqual([
        'takeout',
        move === play ? 3805 : 1905,
        400,
      ]);
    }
  );

  test.each([play, stop])(
    'refusal restores the barrier and a refused automatic take-out is spent (%#)',
    (move) => {
      const attempts: string[] = [];
      const p = plan(
        [update(1405, 'B'), move(1450), update(1460, 'C'), update(1605, 'D')],
        {
          ...held,
          duration(s) {
            if (s.kind !== 'takeout') return lengths[s.kind];
            attempts.push(s.data.text);
            return null;
          },
        }
      );
      expect(attempts).toEqual(['B', 'C']);
      expect(p.refusals).toMatchObject([{ requested: 1450, at: 1905 }]);
      expect(p.changes).toEqual([
        [1605, 'B', true],
        [2105, 'C', true],
        [2605, 'D', true],
      ]);
    }
  );
});

describe('an animation that never ends', () => {
  const endlessIn: Partial<PlanOptions<Data>> = {
    duration: (s) =>
      s.kind === 'updateIn' && s.data.text === 'B' ? Infinity : lengths[s.kind],
  };
  test('a refused update leaves an endless take playing to the next call', () => {
    const p = plan([update(310, 'X'), stop(905)], {
      duration: (s) => (s.kind === 'take' ? Infinity : lengths[s.kind]),
    });
    expect(p.refusals).toMatchObject([{ at: 310 }]);
    expect(p.times).toEqual([
      ['take', 10, 895],
      ['takeout', 905, 400],
    ]);
  });

  test.each([705, 810, 905])(
    'a refusal at %i leaves the endless in playing until the stop',
    (t) => {
      const p = plan([update(610, 'B'), update(t, 'X'), stop(1505)], endlessIn);
      expect(p.refusals).toMatchObject([
        { requested: t, at: Math.max(t, 810) },
      ]);
      expect(p.times[2]).toEqual(['updateIn', 810, 695]);
      expect(p.stateAt(1405).phase).toBe('updateIn');
    }
  );

  test('the whole waiting group is asked before the cut, excluding an update at the start', () => {
    const p = plan(
      [update(610, 'B'), update(705, 'X'), update(755, 'C'), update(810, 'D')],
      endlessIn
    );
    expect(p.refusals).toEqual([]);
    expect(p.changes).toEqual([
      [810, 'B', true],
      [1010, 'C', true],
      [1510, 'D', true],
    ]);
    expect(p.times[2]).toEqual(['updateIn', 810, 0]);
  });

  test('a stop waiting behind a refused group cuts at the endless start', () => {
    const p = plan(
      [update(610, 'B'), update(705, 'C'), update(730, 'X'), stop(755)],
      endlessIn
    );
    expect(p.refusals).toMatchObject([{ requested: 705, at: 810 }]);
    expect(p.times.at(-1)).toEqual(['takeout', 810, 400]);
    expect(p.changes).toEqual([[810, 'B', true]]);
  });

  test('the deadline cuts after a refused group, even with no later calls', () => {
    const p = plan([update(610, 'B'), update(705, 'X')], {
      ...endlessIn,
      stepCount: 0,
    });
    expect(p.times.at(-1)).toEqual(['takeout', 1510, 400]);
  });

  test('a play to the current step cuts the endless take without placing a step', () => {
    const p = plan([call(310, 'playAction', { goto: 0 })], {
      duration: () => Infinity,
    });
    expect(p.times).toEqual([['take', 10, 300]]);
    expect(p.segments[0]?.superseded).toBe(true);
  });

  test('an endless take never reaches its hold deadline', () => {
    const p = plan([], {
      stepCount: 0,
      duration: (s) => (s.kind === 'take' ? Infinity : lengths[s.kind]),
    });
    expect(p.times).toEqual([['take', 10, Infinity]]);
  });

  test('cutting a replay during its endless takeout finishes the new take too', () => {
    const p = plan([play(610), stop(905)], {
      stepCount: 0,
      duration: (s) => (s.kind === 'takeout' ? Infinity : lengths[s.kind]),
    });
    expect(p.times).toEqual([
      ['take', 10, 500],
      ['takeout', 610, 295],
      ['take', 905, 0],
      ['takeout', 905, Infinity],
    ]);
  });

  test('after a render refusal at the cut, apply the patch to the restored data', () => {
    const p = plan(
      [update(610, 'bad'), call(705, 'updateAction', { data: { count: 7 } })],
      {
        duration: (s) => (s.kind === 'updateOut' ? Infinity : lengths[s.kind]),
        refused: (next) => (next.text === 'bad' ? 'render' : undefined),
      }
    );
    expect(p.refusals).toMatchObject([{ requested: 610, at: 705 }]);
    expect(p.dataChanges).toMatchObject([
      { at: 705, onAir: false, next: { text: 'A', count: 7 } },
    ]);
  });

  test('an endless first half stays on screen after a refused update', () => {
    const options = {
      duration: (s: { kind: keyof typeof lengths }) =>
        s.kind === 'updateOut' ? Infinity : lengths[s.kind],
    };
    const calls = [update(210, 'B'), update(650, 'X')];
    const p = plan(calls, options);
    expect(p.refusals).toMatchObject([{ requested: 650, at: 650 }]);
    expect(p.times.slice(1)).toEqual([['updateOut', 510, Infinity]]);
    expect(p.changes).toEqual([]);
    const cut = plan([...calls, stop(905)], options);
    expect(cut.times.slice(1)).toEqual([
      ['updateOut', 510, 395],
      ['updateIn', 905, 0],
      ['takeout', 905, 400],
    ]);
  });

  test('an endless first half is cut with its whole action', () => {
    const p = plan([update(610, 'B'), stop(905)], {
      duration: (s) => (s.kind === 'updateOut' ? Infinity : lengths[s.kind]),
    });
    expect(p.times.slice(1)).toEqual([
      ['updateOut', 610, 295],
      ['updateIn', 905, 0],
      ['takeout', 905, 400],
    ]);
    expect(p.changes).toEqual([[905, 'B', true]]);
  });
});
