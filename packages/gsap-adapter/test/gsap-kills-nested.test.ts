// GSAP replay: kills inside a nested timeline of a kept timeline, after the
// nested timeline itself was killed, and the getChildren() pattern of
// docs/pages/gsap.html, "Kills".
import { defineGraphic, gdd } from '@taktful/schema';
import { gsap } from 'gsap';
import { describe, expect, test } from 'vitest';
import { gsapElement } from '../src/gsap.ts';
import type { ScheduledAction } from '@taktful/core';

const play = (timestamp: number, params = {}): ScheduledAction => ({
  timestamp,
  action: { type: 'playAction', params },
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
  drive: (element: El, model: Model, made: Made) => Promise<void>
) {
  const descriptor = defineGraphic({
    id: `probe-r5-${n++}`,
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
      takeout: () => made.out.restart(),
      actions: {
        flash() {
          flash(model, made);
          return gsap.timeline();
        },
      },
    }),
  });
  const tag = `probe-r5-${Math.random().toString(36).slice(2)}`;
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

const nestedMake = (model: Model): Made => {
  const nested = gsap
    .timeline()
    .to(model, { y: 10, duration: 1, ease: 'none' });
  const kept = gsap
    .timeline({ paused: true })
    .to(model, { w: 10, duration: 1, ease: 'none' }, 0)
    .add(nested, 0);
  return { kept, out: gsap.timeline({ paused: true }), nested };
};
const doubleMake = (model: Model): Made => {
  const inner = gsap.timeline().to(model, { y: 10, duration: 1, ease: 'none' });
  const nested = gsap.timeline().add(inner, 0);
  const kept = gsap
    .timeline({ paused: true })
    .to(model, { w: 10, duration: 1, ease: 'none' }, 0)
    .add(nested, 0);
  return { kept, out: gsap.timeline({ paused: true }), nested };
};

const twoSchedules = async (
  make: (m: Model) => Made,
  flash: (m: Model, made: Made) => void
) =>
  graphic('non-realtime', make, flash, async (el) => {
    await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
    await el.goToTime({ timestamp: 2500 });
    await el.setActionsSchedule({ schedule: [play(0)] });
    await el.goToTime({ timestamp: 500 });
  });

describe('kills inside a nested timeline a kill took off', () => {
  test('control: nested.kill() only', async () => {
    const r = await twoSchedules(nestedMake, (_, m) => void m.nested!.kill());
    expect([r.w, r.y]).toEqual([5, 5]);
  });
  test('getChildren() pattern: kept.getChildren().forEach(kill)', async () => {
    const r = await twoSchedules(nestedMake, (_, m) =>
      m.kept.getChildren().forEach((c) => c.kill())
    );
    expect([r.w, r.y]).toEqual([5, 5]);
  });
  test('nested.kill() then its tween kill()', async () => {
    const r = await twoSchedules(nestedMake, (_, m) => {
      const [t] = m.nested!.getChildren();
      m.nested!.kill();
      t!.kill();
    });
    expect([r.w, r.y]).toEqual([5, 5]);
  });
  test('outer nested.kill() then inner timeline kill()', async () => {
    const r = await twoSchedules(doubleMake, (_, m) => {
      const [inner] = m.nested!.getChildren();
      m.nested!.kill();
      inner!.kill();
    });
    expect([r.w, r.y]).toEqual([5, 5]);
  });
  test('reverse order: tween kill() then nested.kill()', async () => {
    const r = await twoSchedules(nestedMake, (_, m) => {
      const [t] = m.nested!.getChildren();
      t!.kill();
      m.nested!.kill();
    });
    expect([r.w, r.y]).toEqual([5, 5]);
  });
});

describe('kills inside a nested timeline a kill took off, in the other orders and the same schedule', () => {
  test('inner timeline kill() then outer nested.kill()', async () => {
    const r = await twoSchedules(doubleMake, (_, m) => {
      const [inner] = m.nested!.getChildren();
      inner!.kill();
      m.nested!.kill();
    });
    expect([r.w, r.y]).toEqual([5, 5]);
  });
  test('same schedule, seek back before the kill (getChildren() pattern)', async () => {
    const r = await graphic(
      'non-realtime',
      nestedMake,
      (_, m) => m.kept.getChildren().forEach((c) => c.kill()),
      async (el) => {
        await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
        await el.goToTime({ timestamp: 2500 });
        await el.goToTime({ timestamp: 500 });
      }
    );
    expect([r.w, r.y]).toEqual([5, 5]);
  });
  test('same schedule, frame at 500 only (getChildren() pattern)', async () => {
    const r = await graphic(
      'non-realtime',
      nestedMake,
      (_, m) => m.kept.getChildren().forEach((c) => c.kill()),
      async (el) => {
        await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
        await el.goToTime({ timestamp: 500 });
      }
    );
    expect([r.w, r.y]).toEqual([5, 5]);
  });
  test('live getChildren() pattern', async () => {
    const r = await graphic(
      'realtime',
      nestedMake,
      (_, m) => m.kept.getChildren().forEach((c) => c.kill()),
      async (el, model) => {
        await el.playAction({ skipAnimation: true });
        expect([model.w, model.y]).toEqual([10, 10]);
        await el.customAction({ id: 'flash', payload: null });
      }
    );
    expect([r.w, r.y]).toEqual([10, 10]);
  });
});

describe('a child killed, added back with add() and killed again in one pass', () => {
  // GSAP's second kill finds a parent again and takes the child off it; the
  // replay's must too, and the pass must still undo whole.
  const tweenMake = (model: Model): Made => {
    const kept = gsap
      .timeline({ paused: true })
      .to(model, { w: 10, duration: 1, ease: 'none' }, 0)
      .to(model, { y: 10, duration: 1, ease: 'none' }, 0);
    return { kept, out: gsap.timeline({ paused: true }) };
  };
  const readdTween = (_: Model, m: Made) => {
    const [, t] = m.kept.getChildren();
    t!.kill();
    m.kept.add(t!, 0);
    t!.kill();
    m.kept.seek(0.5);
  };
  const readdNested = (_: Model, m: Made) => {
    m.nested!.kill();
    m.kept.add(m.nested!, 0);
    m.nested!.kill();
    m.kept.seek(0.5);
  };
  const live = (make: (m: Model) => Made, flash: typeof readdTween) =>
    graphic('realtime', make, flash, async (el) => {
      await el.playAction({ skipAnimation: true });
      await el.customAction({ id: 'flash', payload: null });
    });
  const exported = (make: (m: Model) => Made, flash: typeof readdTween) =>
    graphic('non-realtime', make, flash, async (el) => {
      await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
      await el.goToTime({ timestamp: 2500 });
    });

  test('tween: live and export leave y where the kill left it', async () => {
    const l = await live(tweenMake, readdTween);
    const e = await exported(tweenMake, readdTween);
    // w alone moves on in real time after the seek.
    expect([l.y, e.w, e.y]).toEqual([10, 5, 10]);
  });
  test('nested timeline: live and export leave y where the kill left it', async () => {
    const l = await live(nestedMake, readdNested);
    const e = await exported(nestedMake, readdNested);
    // w alone moves on in real time after the seek.
    expect([l.y, e.w, e.y]).toEqual([10, 5, 10]);
  });
  test('the pass undoes whole: a seek back before the kill moves both', async () => {
    for (const [make, flash] of [
      [tweenMake, readdTween],
      [nestedMake, readdNested],
    ] as const) {
      const r = await graphic('non-realtime', make, flash, async (el) => {
        await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
        await el.goToTime({ timestamp: 2500 });
        await el.goToTime({ timestamp: 500 });
      });
      expect([r.w, r.y]).toEqual([5, 5]);
    }
  });
  test('the pass undoes whole: another schedule moves both', async () => {
    const r1 = await twoSchedules(tweenMake, readdTween);
    const r2 = await twoSchedules(nestedMake, readdNested);
    expect([r1.w, r1.y, r2.w, r2.y]).toEqual([5, 5, 5, 5]);
  });
  test('added back at another start or to another timeline: the undo puts it back where it was', async () => {
    const elsewhere =
      (where: 'later' | 'out', which: 'tween' | 'nested') =>
      (_: Model, m: Made) => {
        const child = which === 'nested' ? m.nested! : m.kept.getChildren()[1]!;
        child.kill();
        (where === 'out' ? m.out : m.kept).add(child, 0.25);
        child.kill();
        m.kept.seek(0.5);
      };
    for (const [make, which] of [
      [tweenMake, 'tween'],
      [nestedMake, 'nested'],
    ] as const) {
      for (const where of ['later', 'out'] as const) {
        const flash = elsewhere(where, which);
        const l = await live(make, flash);
        const e = await exported(make, flash);
        let outChildren = -1;
        const r = await graphic(
          'non-realtime',
          make,
          flash,
          async (el, _, m) => {
            await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
            await el.goToTime({ timestamp: 2500 });
            await el.setActionsSchedule({ schedule: [play(0)] });
            await el.goToTime({ timestamp: 500 });
            outChildren = m.out.getChildren().length;
          }
        );
        expect([which, where, l.y, e.y, r.w, r.y, outChildren]).toEqual([
          which,
          where,
          10,
          10,
          5,
          5,
          0,
        ]);
      }
    }
  });
  test('the undo puts back the order and recent() of the kept timeline', async () => {
    // Three children at 0: the killed one in the middle. GSAP's add() puts it
    // after the third, and recent() at it.
    const threeMake = (model: Model): Made => {
      const kept = gsap
        .timeline({ paused: true })
        .to(model, { w: 10, duration: 1, ease: 'none' }, 0)
        .to(model, { y: 10, duration: 1, ease: 'none' }, 0)
        .to(model, { z: 10, duration: 1, ease: 'none' }, 0);
      return { kept, out: gsap.timeline({ paused: true }) };
    };
    let before: unknown[] = [];
    let recentBefore: unknown;
    let after: unknown[] = [];
    let recentAfter: unknown;
    await graphic('non-realtime', threeMake, readdTween, async (el, _, m) => {
      before = m.kept.getChildren();
      recentBefore = m.kept.recent();
      await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
      await el.goToTime({ timestamp: 2500 });
      await el.setActionsSchedule({ schedule: [play(0)] });
      await el.goToTime({ timestamp: 500 });
      after = m.kept.getChildren();
      recentAfter = m.kept.recent();
    });
    expect(after).toEqual(before);
    expect(recentAfter).toBe(recentBefore);
  });
  test('the second kill calls onInterrupt, live and in export', async () => {
    // Paused children, so they have not ended whenever the flash kills them.
    const pausedTweenMake = (model: Model): Made => {
      const kept = gsap
        .timeline({ paused: true })
        .to(model, { w: 10, duration: 1, ease: 'none' }, 0)
        .add(gsap.to(model, { y: 10, duration: 1, paused: true }), 0);
      return { kept, out: gsap.timeline({ paused: true }) };
    };
    const pausedNestedMake = (model: Model): Made => {
      const nested = gsap
        .timeline({ paused: true })
        .to(model, { y: 10, duration: 1, ease: 'none' });
      const kept = gsap
        .timeline({ paused: true })
        .to(model, { w: 10, duration: 1, ease: 'none' }, 0)
        .add(nested, 0);
      return { kept, out: gsap.timeline({ paused: true }), nested };
    };
    const counting =
      (counts: number[], flash: typeof readdTween, which: 'tween' | 'nested') =>
      (model: Model, m: Made) => {
        let calls = 0;
        const target =
          which === 'nested' ? m.nested! : m.kept.getChildren()[1]!;
        target.eventCallback('onInterrupt', () => void calls++);
        flash(model, m);
        counts.push(calls);
      };
    for (const [make, flash, which] of [
      [pausedTweenMake, readdTween, 'tween'],
      [pausedNestedMake, readdNested, 'nested'],
    ] as const) {
      const l: number[] = [];
      const e: number[] = [];
      await live(make, counting(l, flash, which));
      await exported(make, counting(e, flash, which));
      expect(l).toEqual([2]);
      expect(e.length).toBeGreaterThan(0);
      expect(new Set(e)).toEqual(new Set([2]));
    }
  });
});

describe('onInterrupt of a nested timeline killed twice', () => {
  // GSAP's kill of a timeline calls onInterrupt at every call while it has
  // not ended, parent or none; the replay's second kill must too.
  const longMake = (model: Model): Made => {
    // Paused, so it has not ended whenever the flash kills it.
    const nested = gsap
      .timeline({ paused: true })
      .to(model, { y: 10, duration: 1, ease: 'none' });
    const kept = gsap
      .timeline({ paused: true })
      .to(model, { w: 10, duration: 1, ease: 'none' }, 0)
      .add(nested, 0);
    return { kept, out: gsap.timeline({ paused: true }), nested };
  };
  const twice = (counts: number[]) => (_: Model, m: Made) => {
    let calls = 0;
    m.nested!.eventCallback('onInterrupt', () => void calls++);
    m.nested!.kill();
    m.nested!.kill();
    counts.push(calls);
  };
  test('live and every replay pass call it twice', async () => {
    const live: number[] = [];
    await graphic('realtime', longMake, twice(live), async (el) => {
      await el.playAction({ skipAnimation: true });
      await el.customAction({ id: 'flash', payload: null });
    });
    const exported: number[] = [];
    await graphic('non-realtime', longMake, twice(exported), async (el) => {
      await el.setActionsSchedule({ schedule: [play(0), custom(2100)] });
      await el.goToTime({ timestamp: 2500 });
    });
    expect(live).toEqual([2]);
    expect(exported.length).toBeGreaterThan(0);
    expect(new Set(exported)).toEqual(new Set([2]));
  });
});
