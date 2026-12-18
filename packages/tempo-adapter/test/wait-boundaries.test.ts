import { fromTo, type Clock } from '@taktful/tempo';
import { UnsupportedError } from '@taktful/core';
import { expect, test, vi } from 'vitest';
import { flush, hosts, makeGraphic } from './support/harness.ts';
import { at, liveEqualsExport, type O } from './support/probes.ts';

test('calls on a frame precede its one paint, even with late timers', async () => {
  const { frames } = await liveEqualsExport(
    [
      [100, (g) => g.updateAction({ data: { text: 'B' } })],
      [100, (g) => g.playAction({})],
      [200, (g) => g.stopAction({})],
    ],
    1020,
    { whileAnimating: 'wait', lateTimers: true }
  );
  const at = new Map(frames);
  expect(frames.map(([t]) => t)).toEqual(
    Array.from({ length: 51 }, (_, i) => (i + 1) * 20)
  );
  expect(at.get(100)).toBe('div[]{opacity: 0}|span[]{-}B');
  expect(at.get(600)).toContain('opacity: 1');
  expect(at.get(1000)).toBe('div[]{-}|span[]{-}B');
}, 30_000);

async function waiting(options: O = {}) {
  const live = makeGraphic({ ...options, whileAnimating: 'wait' });
  hosts.push(live.host);
  expect(await live.loaded).toEqual({ statusCode: 200 });
  return live;
}

test('each clock read advances time, yet a step, a stop and another take meet exactly', async () => {
  let now = 10;
  const ends: number[] = [];
  const builds: string[] = [];
  const timers = new Map<number, () => void>();
  const clock: Clock = {
    now: () => now++,
    frame: () => () => {},
    afterFrame: () => {},
    timeout(at, run) {
      timers.set(at, run);
      ends.push(at);
      return () => {
        timers.delete(at);
      };
    },
  };
  const { graphic } = await waiting({
    stepCount: 3,
    characteristics: { v_clock: clock },
    hooks: (box, g) => ({
      reset: () => {
        builds.push('reset');
      },
      take: () => {
        builds.push('take');
        return fromTo(box, { opacity: 0 }, { opacity: 1, duration: 500 });
      },
      step: (to, from) => {
        builds.push('step ' + from + '-' + to);
        now += 60;
        return fromTo(box, { y: 0 }, { y: 20, duration: 150 });
      },
      takeout: () => {
        builds.push('exit ' + g.currentStep);
        return fromTo(box, { opacity: 1 }, { opacity: 0, duration: 400 });
      },
    }),
  });
  builds.length = 0;
  const first = graphic.playAction({});
  await flush();
  const end = ends.at(-1)!;
  const calls = [
    first,
    graphic.playAction({}),
    graphic.stopAction({}),
    graphic.playAction({}),
  ];
  for (const at of [end, end + 150, end + 550, end + 1050]) {
    now = at + 30;
    expect(timers.has(at), JSON.stringify(ends)).toBe(true);
    timers.get(at)!();
    // The next timer is already set before any promise tail runs.
  }
  expect(builds).toEqual(['take', 'step 0-1', 'exit 1', 'reset', 'take']);
  expect(await Promise.all(calls)).toEqual([
    { statusCode: 200, currentStep: 0 },
    { statusCode: 200, currentStep: 1 },
    { statusCode: 200 },
    { statusCode: 200, currentStep: 0 },
  ]);
  expect(graphic.onAir).toBe(true);
  expect(graphic.currentStep).toBe(0);
});

test.each([false, true])(
  'slow prepare delays the update and the stop waiting behind it (late %s)',
  async (lateTimers) => {
    let release!: () => void;
    const live = await waiting({
      lateTimers,
      hooks: () => ({
        prepare: (data) =>
          data.text === 'B'
            ? new Promise<void>((resolve) => {
                release = resolve;
              })
            : undefined,
      }),
    });
    const exported = await waiting({
      renderType: 'non-realtime',
      hooks: () => ({ prepare: async () => {} }),
    });
    const schedule = [
      at(10, 'playAction'),
      at(310, 'updateAction', { data: { text: 'B' } }),
      at(405, 'stopAction'),
    ];
    await exported.graphic.setActionsSchedule({ schedule });
    await live.clock.advance(10);
    const play = live.graphic.playAction({});
    await live.clock.advance(310);
    const update = live.graphic.updateAction({ data: { text: 'B' } });
    await live.clock.advance(405);
    const stop = live.graphic.stopAction({});
    await live.clock.advance(1210);
    expect(live.label.textContent).toBe('Hello');
    release();
    await flush();
    expect(live.label.textContent).toBe('B');
    for (const t of [1320, 1620]) {
      await live.clock.advance(t);
      await exported.graphic.goToTime({ timestamp: t });
      expect(live.styles()).not.toBe(exported.styles());
      // Prepared 500 ms after the planned end of out(). Both the in()
      // and the following takeout move by exactly that much.
      await exported.graphic.goToTime({ timestamp: t - 500 });
      expect(live.styles()).toBe(exported.styles());
    }
    await live.clock.advance(2000);
    expect(
      (await Promise.all([play, update, stop])).map((a) => a.statusCode)
    ).toEqual([200, 200, 200]);
  }
);

test('the old tail cannot clear a result slot, roll back a refusal twice or lose the next endless watch', async () => {
  const live = await waiting({
    hooks: (box, g) => ({
      update: (_, next) => {
        if (next.text === 'X') throw new UnsupportedError('no X');
        return {
          out: () => fromTo(box, { y: 0 }, { y: 10, duration: 200 }),
          in: () => {
            g.setResult(next.text);
            return fromTo(
              box,
              { rotate: 0 },
              { rotate: 90, duration: 1000, iterations: Infinity }
            );
          },
        };
      },
    }),
  });
  const { graphic: g, clock } = live;
  const first = g.playAction({});
  await clock.advance(310);
  const refused = g.updateAction({ data: { text: 'X' } });
  const barrier = g.customAction({ id: 'nothing', payload: null });
  const next = g.updateAction({ data: { text: 'C' } });
  await clock.advance(800);
  expect((await refused).statusCode).toBe(400);
  expect(g.data.text).toBe('C');
  expect(g.onAir).toBe(true);
  const stop = g.stopAction({});
  await clock.advance(1300);
  expect(await next).toEqual({ statusCode: 200, result: 'C' });
  await Promise.all([first, barrier, stop]);
  expect(g.onAir).toBe(false);
});

test('the refused replay restores the queued deadline, refused once, before the next update', async () => {
  const exits: string[] = [];
  const live = await waiting({
    lateTimers: true,
    stepCount: 0,
    hooks: () => ({
      takeout(data) {
        exits.push(data.text);
        throw new UnsupportedError('no exit');
      },
    }),
  });
  const { graphic: g, clock } = live;
  await clock.advance(10);
  const first = g.playAction({});
  await clock.advance(1405);
  const x = g.updateAction({ data: { text: 'X' } });
  await clock.advance(1450);
  const replay = g.playAction({});
  await clock.advance(1600);
  const next = g.updateAction({ data: { text: 'D' } });
  await clock.advance(2700);
  expect(
    (await Promise.all([first, x, replay, next])).map((r) => r.statusCode)
  ).toEqual([200, 200, 400, 200]);
  expect(exits).toEqual(['X', 'X']);
  expect(g.data.text).toBe('D');
  expect(g.onAir).toBe(true);
});

test('dispose during a pinned build cancels the waiting turns and their hooks', async () => {
  const updates: string[] = [];
  let dispose: Promise<unknown> | undefined;
  const live = await waiting({
    stepCount: 3,
    hooks: () => ({
      step: () => {
        dispose = live.graphic.dispose();
        return undefined;
      },
      update: (_, next) => {
        updates.push(next.text);
        return undefined;
      },
    }),
  });
  const { graphic: g, clock } = live;
  const first = g.playAction({});
  await clock.advance(310);
  const step = g.playAction({});
  const rest = [g.updateAction({ data: { text: 'B' } }), g.stopAction({})];
  await clock.advance(550);
  await Promise.all([first, step, dispose]);
  expect((await Promise.all(rest)).map((r) => r.statusCode)).toEqual([
    409, 409,
  ]);
  expect(updates).toEqual([]);
  expect(g.data.text).toBe('Hello');
});

test('a failed build recovers before the waiting update and play run', async () => {
  const log: string[] = [];
  const live = await waiting({
    hooks: () => ({
      update: () => {
        throw new Error('failed update');
      },
      recover: () => {
        log.push('recover');
      },
      render: (data) => {
        log.push(data.text);
      },
    }),
  });
  const { graphic: g, clock } = live;
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const first = g.playAction({});
    await clock.advance(310);
    const failed = g.updateAction({ data: { text: 'B' } });
    const stop = g.stopAction({});
    const update = g.updateAction({ data: { text: 'C' } });
    const play = g.playAction({});
    await clock.advance(1500);
    expect(
      (await Promise.all([first, failed, stop, update, play])).map(
        (r) => r.statusCode
      )
    ).toEqual([200, 500, 200, 200, 200]);
    expect(log).toEqual(['Hello', 'Hello', 'recover', 'C']);
    expect(g.onAir).toBe(true);
    expect(g.data.text).toBe('C');
  } finally {
    error.mockRestore();
  }
});

test('a refused step answers with its own step before the next step takes over', async () => {
  const live = await waiting({
    stepCount: 3,
    hooks: () => ({
      step: (to) => {
        if (to === 1) throw new UnsupportedError('no step 1');
        return undefined;
      },
    }),
  });
  const first = live.graphic.playAction({});
  await live.clock.advance(310);
  const refused = live.graphic.playAction({});
  const last = live.graphic.playAction({ goto: 2 });
  await live.clock.advance(550);
  expect(await first).toMatchObject({ currentStep: 0 });
  expect(await refused).toMatchObject({ statusCode: 400, currentStep: 0 });
  expect(await last).toMatchObject({ statusCode: 200, currentStep: 2 });
  expect(live.graphic.currentStep).toBe(2);
});

test('the final data is prepared even when the first patch alone would refuse', async () => {
  for (const whole of [false, true]) {
    const values: string[] = [];
    const nrt = await waiting({
      renderType: 'non-realtime',
      characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
      hooks: (box) => ({
        prepare(data) {
          values.push(data.text + '/' + data.hold);
          if (data.text === 'X' && data.hold !== 7)
            throw new UnsupportedError('not alone');
          return data.text + '/' + data.hold;
        },
        render(_, prepared) {
          box.firstElementChild!.textContent = String(prepared);
        },
      }),
    });
    const schedule = [
      at(10, 'playAction'),
      at(310, 'updateAction', { data: { text: 'X' } }),
      at(350, 'updateAction', { data: { hold: 7 } }),
    ];
    const response = await nrt.graphic.setActionsSchedule({ schedule });
    expect(response?.v_problems).toEqual([
      'At 310 ms: not alone; left out unless merged with a later update',
    ]);
    for (const timestamp of [760, 509, 710, 709, 1000]) {
      expect(await nrt.graphic.goToTime({ timestamp })).toEqual({
        statusCode: 200,
      });
      expect(nrt.label.textContent).toBe(
        timestamp < 710 ? 'Hello/1000' : 'X/7'
      );
    }
    expect(values.filter((v) => v === 'X/7')).toHaveLength(1);
  }
});

test('a retired take cannot start the third action while its successor plays', async () => {
  const log: string[] = [];
  const { graphic, clock } = await waiting({
    hooks: (box) => ({
      takeout: () => {
        log.push('stop');
        return fromTo(box, { opacity: 1 }, { opacity: 0, duration: 400 });
      },
      reset: () => {
        log.push('reset');
      },
      render: (data) => {
        log.push(data.text);
      },
    }),
  });
  const first = graphic.playAction({});
  await clock.advance(310);
  log.length = 0;
  const stop = graphic.stopAction({});
  const update = graphic.updateAction({ data: { text: 'B' } });
  await clock.advance(600);
  expect(await first).toMatchObject({ statusCode: 200 });
  expect(log).toEqual(['stop']);
  expect(graphic.data.text).toBe('Hello');
  await clock.advance(950);
  expect(log).toEqual(['stop', 'reset', 'B']);
  await Promise.all([stop, update]);
});

test('a refused stop cannot restore the hold again after the next stop cancelled it', async () => {
  const exits: string[] = [];
  const { graphic, clock } = await waiting({
    stepCount: 0,
    hooks: (box) => ({
      takeout(data) {
        exits.push(data.text);
        if (data.text === 'Hello') throw new UnsupportedError('not yet');
        return fromTo(box, { opacity: 1 }, { opacity: 0, duration: 400 });
      },
      update: () => ({}),
    }),
  });
  await clock.advance(10);
  const take = graphic.playAction({});
  await clock.advance(310);
  const refused = graphic.stopAction({});
  await clock.advance(325);
  const update = graphic.updateAction({ data: { text: 'B' } });
  await clock.advance(335);
  const stop = graphic.stopAction({});
  // At 510 the refusal restores the 1510 deadline. The update has no
  // animation, so the second stop cancels it in the same pinned call.
  await clock.advance(2000);
  expect(
    (await Promise.all([take, refused, update, stop])).map((r) => r.statusCode)
  ).toEqual([200, 400, 200, 200]);
  expect(exits).toEqual(['Hello', 'B']);
  expect(graphic.onAir).toBe(false);
});

test.each(['take', 'refused custom action'])(
  'a skipping update can still ask before cutting the successor after the %s answers',
  async (ahead) => {
    const { graphic, clock, styles } = await waiting({
      hooks: (box) => ({
        actions: {
          flash() {
            throw new UnsupportedError('not now');
          },
          nothing: () => undefined,
        },
        update: (_, next) => {
          if (next.text === 'X') throw new UnsupportedError('no X');
          return {
            in: () =>
              fromTo(
                box,
                { rotate: 0 },
                { rotate: 90, duration: 1000, ease: 'linear' }
              ),
          };
        },
      }),
    });
    const first = graphic.playAction({});
    await clock.advance(310);
    const refused =
      ahead === 'refused custom action'
        ? graphic.customAction({ id: 'flash', payload: null })
        : undefined;
    if (refused) await clock.advance(325);
    const next = graphic.updateAction({ data: { text: 'B' } });
    await clock.advance(600);
    await first;
    if (refused) expect((await refused).statusCode).toBe(400);
    expect(
      (await graphic.updateAction({ data: { text: 'X' }, skipAnimation: true }))
        .statusCode
    ).toBe(400);
    await clock.advance(800);
    expect(styles()).toContain('rotate: 27deg');
    await clock.advance(1600);
    expect(await next).toEqual({ statusCode: 200 });
  }
);
