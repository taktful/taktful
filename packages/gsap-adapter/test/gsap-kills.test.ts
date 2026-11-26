// GSAP replay: kills by hooks in kept timelines against real time (nested timelines, recent(), timelines a pass does not build, kills in frames).
import { defineGraphic, gdd } from '@taktful/schema';
import { gsap } from 'gsap';
import { describe, expect, test } from 'vitest';
import { gsapElement } from '../src/gsap.ts';
import type { ScheduledAction } from '@taktful/core';

const play = (timestamp: number, params = {}): ScheduledAction => ({
  timestamp,
  action: { type: 'playAction', params },
});
const stop = (timestamp: number, params = {}): ScheduledAction => ({
  timestamp,
  action: { type: 'stopAction', params },
});
const custom = (timestamp: number): ScheduledAction => ({
  timestamp,
  action: { type: 'customAction', params: { id: 'flash', payload: null } },
});

type Model = { v: number; y: number; z: number; w: number };
type Made = {
  kept: gsap.core.Timeline;
  out: gsap.core.Timeline;
  nested?: gsap.core.Timeline;
};
type El = {
  playAction(p: object): Promise<unknown>;
  stopAction(p: object): Promise<unknown>;
  customAction(p: object): Promise<unknown>;
  goToTime(p: { timestamp: number }): Promise<unknown>;
  setActionsSchedule(p: { schedule: ScheduledAction[] }): Promise<unknown>;
};

let n = 0;
async function graphic(
  renderType: 'realtime' | 'non-realtime',
  make: (model: Model) => Made,
  flash: (model: Model, made: Made) => void,
  drive: (element: El, model: Model, made: Made) => Promise<void>,
  outAsIs = false
) {
  const descriptor = defineGraphic({
    id: `probe-r4-${n++}`,
    name: 'probe',
    stepCount: 1,
    supportsNonRealTime: true,
    schema: gdd.object({ hold: gdd.durationMs({ default: 0 }) }),
    customActions: [{ id: 'flash', name: 'Flash', schema: null }],
  });
  const model: Model = { v: 0, y: 0, z: 0, w: 0 };
  const made = make(model);
  const Element = gsapElement(descriptor, {
    url: 'https://renderer.example/probe.mjs',
    setup: () => ({
      render() {},
      rest: () => [[model, { v: 0, y: 0, z: 0, w: 0 }]],
      take: () => made.kept.restart(),
      takeout: () => (outAsIs ? made.out : made.out.restart()),
      actions: {
        flash() {
          flash(model, made);
          return gsap.timeline();
        },
      },
    }),
  });
  const tag = `probe-r4-${Math.random().toString(36).slice(2)}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as unknown as El & {
    load(p: object): Promise<unknown>;
    dispose(p: object): Promise<unknown>;
  };
  document.body.append(element as unknown as Node);
  await element.load({ renderType, renderCharacteristics: {} });
  await drive(element, model, made);
  const result = { ...model };
  await element.dispose({});
  return result;
}

const plain = (model: Model): Made => ({
  kept: gsap
    .timeline({ paused: true })
    .to(model, { y: 10, duration: 1, ease: 'none' }),
  out: gsap
    .timeline({ paused: true })
    .to(model, { z: 10, duration: 1, ease: 'none' }),
});

describe('recent() inside one pass after a kill', () => {
  test('two flashes each kill kept.recent(): same picks live and in export', async () => {
    const make = (model: Model): Made => ({
      kept: gsap
        .timeline({ paused: true })
        .to(model, { y: 10, duration: 1, ease: 'none' }, 1)
        .to(model, { w: 10, duration: 1, ease: 'none' }, 0),
      out: gsap.timeline({ paused: true }),
    });
    const picks: Record<string, string[]> = { live: [], nrt: [] };
    let key = 'live';
    const flash = (_: Model, made: Made) => {
      const tween = made.kept.recent() as gsap.core.Tween;
      picks[key]!.push(Object.keys(tween.vars).includes('w') ? 'w' : 'y');
      tween.kill();
    };
    await graphic('realtime', make, flash, async (el) => {
      await el.playAction({ skipAnimation: true });
      await el.customAction({ id: 'flash', payload: null });
      await el.customAction({ id: 'flash', payload: null });
    });
    key = 'nrt';
    await graphic('non-realtime', make, flash, async (el) => {
      await el.setActionsSchedule({
        schedule: [play(0), custom(2100), custom(2200)],
      });
      await el.goToTime({ timestamp: 2500 });
    });
    // Every pass (planning, then the frame) picks as live does.
    expect(picks.nrt!.length % 2).toBe(0);
    for (let i = 0; i < picks.nrt!.length; i += 2) {
      expect(picks.nrt!.slice(i, i + 2)).toEqual(picks.live);
    }
  });
});

describe('a nested timeline of a kept timeline, killed by a hook', () => {
  const make = (model: Model): Made => {
    const nested = gsap
      .timeline()
      .to(model, { y: 10, duration: 1, ease: 'none' });
    const kept = gsap
      .timeline({ paused: true })
      .to(model, { w: 10, duration: 1, ease: 'none' }, 0)
      .add(nested, 0);
    return { kept, out: gsap.timeline({ paused: true }), nested };
  };
  const flash = (_: Model, made: Made) => void made.nested!.kill();

  test('the take before the kill still draws it (500 ms)', async () => {
    const noKill = await graphic(
      'non-realtime',
      make,
      () => {},
      async (el) => {
        await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
        await el.goToTime({ timestamp: 500 });
      }
    );
    expect(noKill.y).toBeCloseTo(5, 5);
    const killed = await graphic('non-realtime', make, flash, async (el) => {
      await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
      await el.goToTime({ timestamp: 500 });
    });
    expect(killed.w).toBeCloseTo(5, 5);
    expect(killed.y).toBeCloseTo(5, 5);
  });

  test('live: the take draws it, the kill comes after', async () => {
    const live = await graphic('realtime', make, flash, async (el, model) => {
      await el.playAction({ skipAnimation: true });
      expect(model.y).toBe(10);
      await el.customAction({ id: 'flash', payload: null });
    });
    expect(live.y).toBe(10);
  });
});

describe('both kill kinds on a kept timeline the pass does not build', () => {
  const played = [play(0), stop(2000)];
  const flashed = [play(0), custom(1000)];
  const cases: [string, (m: Model, made: Made) => void, boolean][] = [
    [
      'tween then timeline',
      (_, { out }) => {
        out.getChildren()[0]!.kill();
        out.kill();
      },
      false,
    ],
    [
      'timeline then tween',
      (_, { out }) => {
        out.kill();
        out.getChildren()[0]?.kill();
      },
      false,
    ],
    [
      'tween then timeline, as is',
      (_, { out }) => {
        out.getChildren()[0]!.kill();
        out.kill();
      },
      true,
    ],
    [
      'timeline then tween, as is',
      (_, { out }) => {
        out.kill();
        out.getChildren()[0]?.kill();
      },
      true,
    ],
  ];
  test.each(cases)('%s', async (_n, flash, asIs) => {
    const fresh = await graphic(
      'non-realtime',
      plain,
      flash,
      async (el) => {
        await el.setActionsSchedule({ schedule: played });
        await el.goToTime({ timestamp: 2500 });
      },
      asIs
    );
    expect(fresh.z).toBeCloseTo(5, 5);
    for (const seek of [1500, undefined]) {
      const after = await graphic(
        'non-realtime',
        plain,
        flash,
        async (el) => {
          await el.setActionsSchedule({ schedule: played });
          await el.goToTime({ timestamp: 2500 });
          await el.setActionsSchedule({ schedule: flashed });
          if (seek !== undefined) await el.goToTime({ timestamp: seek });
          await el.setActionsSchedule({ schedule: played });
          await el.goToTime({ timestamp: 2500 });
        },
        asIs
      );
      expect(after.z).toBeCloseTo(fresh.z, 5);
    }
  });
});

describe('a kill in a frame, then the same schedule plays the timeline', () => {
  // The flash kills out's tween; the takeout after it plays out without it,
  // as live; then back to a frame before, and forwards again.
  test('forwards, back, forwards', async () => {
    const flash = (_: Model, { out }: Made) =>
      void out.getChildren()[0]?.kill();
    const schedule = [
      play(0),
      stop(2000),
      play(4000),
      custom(5500),
      stop(6000),
    ];
    const live = await graphic('realtime', plain, flash, async (el, model) => {
      await el.playAction({ skipAnimation: true });
      await el.stopAction({ skipAnimation: true });
      await el.playAction({ skipAnimation: true });
      await el.customAction({ id: 'flash', payload: null });
      model.z = 3;
      await el.stopAction({ skipAnimation: true });
    });
    // rest puts z back to 0 after the takeout either way
    expect(live.z).toBe(0);
    const seen: number[] = [];
    await graphic('non-realtime', plain, flash, async (el, model) => {
      await el.setActionsSchedule({ schedule });
      for (const ms of [2500, 6500, 2500, 6500, 2500]) {
        await el.goToTime({ timestamp: ms });
        seen.push(model.z);
      }
    });
    expect(seen[0]).toBeCloseTo(5, 5);
    expect(seen[2]).toBeCloseTo(5, 5);
    expect(seen[4]).toBeCloseTo(5, 5);
    // 6500: the second takeout, its tween killed: nothing moves z (rest: 0)
    expect(seen[1]).toBe(0);
    expect(seen[3]).toBe(0);
  });
});

describe('a kept timeline first returned part way (parked after a revert), killed in a schedule that does not play it', () => {
  const partWay = (model: Model): Made => {
    const made = plain(model);
    made.out.progress(0.5).pause();
    return made;
  };
  const played = [play(0), stop(2000)];
  const flashed = [play(0), custom(1000)];
  const cases: [string, (m: Model, made: Made) => void][] = [
    ['timeline kill', (_, { out }) => void out.kill()],
    ['tween kill', (_, { out }) => void out.getChildren()[0]?.kill()],
  ];
  test.each(cases)('%s', async (_n, flash) => {
    const fresh = await graphic(
      'non-realtime',
      partWay,
      flash,
      async (el) => {
        await el.setActionsSchedule({ schedule: played });
        await el.goToTime({ timestamp: 2250 });
      },
      true
    );
    expect(fresh.z).toBeCloseTo(7.5, 5);
    for (const seek of [1500, undefined]) {
      const after = await graphic(
        'non-realtime',
        partWay,
        flash,
        async (el) => {
          await el.setActionsSchedule({ schedule: played });
          await el.goToTime({ timestamp: 2250 });
          await el.setActionsSchedule({ schedule: flashed });
          if (seek !== undefined) await el.goToTime({ timestamp: seek });
          await el.setActionsSchedule({ schedule: played });
          await el.goToTime({ timestamp: 2250 });
        },
        true
      );
      expect(after.z).toBeCloseTo(fresh.z, 5);
    }
  });
});

describe('a hook that kills and then throws', () => {
  test('the failed schedule leaves the next as on a fresh load', async () => {
    const played = [play(0), stop(2000)];
    const flashed = [play(0), custom(1000)];
    for (const kill of [
      (out: gsap.core.Timeline) => void out.getChildren()[0]?.kill(),
      (out: gsap.core.Timeline) => void out.kill(),
    ]) {
      let throwing = false;
      const flash = (_: Model, { out }: Made) => {
        kill(out);
        if (throwing) throw new Error('boom');
      };
      const after = await graphic('non-realtime', plain, flash, async (el) => {
        await el.setActionsSchedule({ schedule: played });
        await el.goToTime({ timestamp: 2500 });
        throwing = true;
        await el.setActionsSchedule({ schedule: flashed }).catch(() => {});
        await el.goToTime({ timestamp: 1500 }).catch(() => {});
        throwing = false;
        await el.setActionsSchedule({ schedule: played });
        await el.goToTime({ timestamp: 2500 });
      });
      expect(after.z).toBeCloseTo(5, 5);
    }
  });
});

describe('a tween in a nested timeline of a kept timeline, killed whole', () => {
  test('the take before the kill still draws it', async () => {
    const make = (model: Model): Made => {
      const nested = gsap
        .timeline()
        .to(model, { y: 10, duration: 1, ease: 'none' });
      const kept = gsap
        .timeline({ paused: true })
        .to(model, { w: 10, duration: 2, ease: 'none' }, 0)
        .add(nested, 0);
      return { kept, out: gsap.timeline({ paused: true }), nested };
    };
    // The flash at 2100 kills the nested timeline's tween with its own kill().
    const whole = (_: Model, made: Made) =>
      void made.nested!.getChildren()[0]!.kill();
    const seen: number[] = [];
    await graphic('non-realtime', make, whole, async (el, model) => {
      await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
      for (const ms of [500, 2500, 500]) {
        await el.goToTime({ timestamp: ms });
        seen.push(model.y);
      }
    });
    // Before the kill, after it (the tween ended at 1000 and stays at its
    // end, as live), and before it again.
    expect(seen[0]).toBeCloseTo(5, 5);
    expect(seen[1]).toBeCloseTo(10, 5);
    expect(seen[2]).toBeCloseTo(5, 5);
  });
});

describe('nested timeline kill across schedules', () => {
  test('a second schedule after one whose flash killed the nested timeline', async () => {
    const make = (model: Model): Made => {
      const nested = gsap
        .timeline()
        .to(model, { y: 10, duration: 1, ease: 'none' });
      const kept = gsap
        .timeline({ paused: true })
        .to(model, { w: 10, duration: 1, ease: 'none' }, 0)
        .add(nested, 0);
      return { kept, out: gsap.timeline({ paused: true }), nested };
    };
    const flash = (_: Model, made: Made) => void made.nested!.kill();
    const after = await graphic('non-realtime', make, flash, async (el) => {
      await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
      await el.goToTime({ timestamp: 2500 });
      await el.setActionsSchedule({ schedule: [play(0)] });
      await el.goToTime({ timestamp: 500 });
    });
    expect(after.w).toBeCloseTo(5, 5);
    expect(after.y).toBeCloseTo(5, 5);
  });
});
