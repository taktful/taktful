// The test mode's checks of the adapter's own bugs (ONAIR.md; §7), each
// reached by a fault injected from outside, since the real planner and the
// real planning walk never break them: the planner taking back a data change
// that is not an update's own; a checking render after a stretch while marks
// are held; a rewind after one; the planning walk's mark and places against
// the build's. Each check throws an AdapterBugError (or, for the walk against
// the build, an Error naming both) in the test mode, which fails the seek;
// outside it, a checking render while marks are held is counted
// (`checkTaint`).
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { DataChange, PlanOptions, ScheduledAction } from '@taktful/core';
import type { Planner } from '@taktful/core/animator';
// Core's internals, patched from outside the package; the counts assert the
// patch took.
import { Schedule } from '../../core/src/schedule.ts';
import { type TempoProbe } from '../src/tempo.ts';
import { hosts, makeGraphic } from './support/harness.ts';

vi.setConfig({ testTimeout: 60_000 });

/** The faults the mocked planner injects, set per test. */
const faults = vi.hoisted(() => ({
  /** Takes back the first data change outside a segment, one step later. */
  takeBack: false,
  /** How often it did. */
  tookBack: 0,
}));

// Core's planner, patched from outside the package; `tookBack` asserts the
// patch took.
vi.mock('../../core/src/plan.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../core/src/plan.ts')>();
  return {
    ...real,
    createPlanner<T>(options: PlanOptions<T>): Planner<T> {
      const planner = real.createPlanner(options);
      if (!faults.takeBack) return planner;
      const step = planner.step;
      let victim: DataChange<T> | undefined;
      let done = false;
      planner.step = () => {
        const more = step();
        const changes = planner.dataChanges;
        if (victim && !done) {
          // A step after the walk passed it: gone, against cut()'s
          // invariant (plan.ts) that only an update's own change is.
          changes.splice(changes.indexOf(victim), 1);
          faults.tookBack++;
          done = true;
        } else if (!victim) {
          victim = changes.find((c) => !c.inSegment);
        }
        return more;
      };
      return planner;
    },
  };
});

afterEach(() => {
  faults.takeBack = false;
  faults.tookBack = 0;
});

const at = (
  timestamp: number,
  type: string,
  params: object = {}
): ScheduledAction => ({ timestamp, action: { type, params } }) as never;

/** Updates in place every 500 ms from 1005, after a take at 55. */
const onAir = (n: number, from = 1005) => {
  const s = [at(55, 'playAction')];
  for (let i = 0; i < n; i++) {
    s.push(at(from + 500 * i, 'updateAction', { data: { text: `U${i}` } }));
  }
  return s;
};

type Mode = 'check' | 'watch' | undefined;

/** A non-real-time graphic, its probe reports kept. */
const graphicOf = async (mode: Mode, extra?: (p: TempoProbe) => void) => {
  let taint = 0;
  const entered: NonNullable<TempoProbe['entered']>[] = [];
  const g = makeGraphic({
    renderType: 'non-realtime',
    characteristics: {
      v_tempoCheckpoints: mode,
      v_tempoProbe: (p: TempoProbe) => {
        if (p.checkTaint !== undefined) taint = p.checkTaint;
        if (p.entered) entered.push(p.entered);
        extra?.(p);
      },
    },
    hooks: () => ({ hold: () => undefined }) as never,
  });
  hosts.push(g.host);
  expect(await g.loaded).toEqual({ statusCode: 200 });
  return {
    ...g,
    entered,
    get taint() {
      return taint;
    },
    seek: (timestamp: number) => g.graphic.goToTime({ timestamp }),
  };
};

/**
 * `planning.rendered()` doing nothing while `on()`: the walk's renders no
 * longer count as their data's check, so #prepareFor renders that data
 * again after the stretch, while the walk's marks are held.
 */
const uncheckedWalk = (on: () => boolean) => {
  const descriptor = Object.getOwnPropertyDescriptor(
    Schedule.prototype,
    'planning'
  )!;
  Object.defineProperty(Schedule.prototype, 'planning', {
    configurable: true,
    get(this: Schedule<unknown>) {
      const planning = descriptor.get!.call(this) as object;
      return new Proxy(planning, {
        get: (target, key) =>
          key === 'rendered' && on()
            ? () => {}
            : Reflect.get(target, key, target),
      });
    },
  });
  return () =>
    Object.defineProperty(Schedule.prototype, 'planning', descriptor);
};

describe("the planner's invariant: only an update's own data change is taken back (passData)", () => {
  // Off air (before the take), an update is a data change outside any
  // segment.
  const schedule = [
    at(300, 'updateAction', { data: { text: 'B' } }),
    at(800, 'playAction'),
    ...onAir(4, 1505).slice(1),
  ];
  test('the test mode: an AdapterBugError fails the seek', async () => {
    faults.takeBack = true;
    const g = await graphicOf('check');
    await g.graphic.setActionsSchedule({ schedule });
    const answer = await g.seek(2600);
    expect(faults.tookBack).toBe(1);
    expect(answer.statusCode).toBe(500);
    expect(answer.statusMessage).toMatch(
      /^tempo: the planner took back a data change of "tempo-test" \(seq \d+\) that was not an update's own/
    );
  });
  test('outside it: not checked, the seek answers', async () => {
    faults.takeBack = true;
    const g = await graphicOf('watch');
    await g.graphic.setActionsSchedule({ schedule });
    expect(await g.seek(2600)).toEqual({ statusCode: 200 });
    expect(faults.tookBack).toBe(1);
  });
});

describe('a checking render after a stretch while marks are held (settle)', () => {
  for (const mode of ['check', 'watch', undefined] as const) {
    test(`${mode ?? 'export'}: ${mode === 'check' ? 'an AdapterBugError fails the seek' : 'counted in checkTaint, the seek answers'}`, async () => {
      const restore = uncheckedWalk(() => true);
      try {
        const g = await graphicOf(mode);
        await g.graphic.setActionsSchedule({ schedule: onAir(6) });
        const answer = await g.seek(2300);
        if (mode === 'check') {
          expect(answer.statusCode).toBe(500);
          expect(answer.statusMessage).toMatch(
            /^tempo: a checking render of "tempo-test" ran after a stretch of planning while marks were held/
          );
        } else {
          expect(answer).toEqual({ statusCode: 200 });
          expect(g.taint).toBeGreaterThan(0);
        }
      } finally {
        restore();
      }
    });
  }
});

describe('a rewind after a checking render that ran while its mark was held (rewindTo)', () => {
  test('the test mode, switched on after a stretch outside it tainted the marks: an AdapterBugError fails the seek', async () => {
    let faulty = true;
    const restore = uncheckedWalk(() => faulty);
    try {
      const g = await graphicOf('watch');
      await g.graphic.setActionsSchedule({ schedule: onAir(12) });
      // The stretch taints its marks; the seek's build rewinds into one,
      // which leaves the taint (only a forget clears it).
      expect(await g.seek(2300)).toEqual({ statusCode: 200 });
      expect(g.taint).toBeGreaterThan(0);
      expect(g.entered.at(-1)?.how).toBe('rewind');
      // The test mode from here, with the walk sound again: the next seek
      // builds forward from the cursor (no start from the load, which
      // forgets), and its first rewind is the test mode's own.
      faulty = false;
      (
        g.graphic.renderCharacteristics as { v_tempoCheckpoints?: string }
      ).v_tempoCheckpoints = 'check';
      const answer = await g.seek(4300);
      expect(answer.statusCode).toBe(500);
      expect(answer.statusMessage).toMatch(
        /^tempo: a rewind of "tempo-test" to the update in place at \d+ ms after a checking render that ran while its mark was held/
      );
    } finally {
      restore();
    }
  });
});

describe("the planning walk's marks against the build's (the test mode)", () => {
  /**
   * The program's calls in the first seek's planning walk changed by
   * `fault`, until the probe reports the stretch planned.
   */
  const walkFault = (
    fault: (program: NonNullable<TempoProbe['program']>) => () => void
  ) => {
    let undo: (() => void) | undefined;
    return (p: TempoProbe) => {
      if (p.program) undo = fault(p.program);
      if (p.planned) {
        undo?.();
        undo = undefined;
      }
    };
  };
  test("a walk's mark one entry off: the build names the planning walk's mark", async () => {
    const g = await graphicOf(
      'check',
      walkFault((program) => {
        const mark = program.mark;
        program.mark = () => {
          const m = mark.call(program);
          return { ...m, entries: m.entries + 1 } as typeof m;
        };
        return () => {
          program.mark = mark;
        };
      })
    );
    await g.graphic.setActionsSchedule({ schedule: onAir(6) });
    const answer = await g.seek(2300);
    expect(answer.statusCode).toBe(500);
    expect(answer.statusMessage).toMatch(
      /^tempo: at the update in place at \d+ ms of "tempo-test", the planning walk's mark \(\d+ entries since the reset, out of the page: none\) is not the build's/
    );
  });
  test("the walk's bound targets in another order: the build names where they stand", async () => {
    const g = await graphicOf(
      'check',
      walkFault((program) => {
        const targets = program.targets;
        program.targets = () => [...targets.call(program)].reverse();
        return () => {
          program.targets = targets;
        };
      })
    );
    await g.graphic.setActionsSchedule({ schedule: onAir(6) });
    const answer = await g.seek(2300);
    expect(answer.statusCode).toBe(500);
    expect(answer.statusMessage).toMatch(
      /^tempo: after the update in place at \d+ ms of "tempo-test", the bound targets stand elsewhere in the planning walk than in the build/
    );
  });
});
