import { expect, test, vi } from 'vitest';
import { type ReturnPayload, UnsupportedError } from '@taktful/core';
import { hosts, makeGraphic } from './support/harness.ts';
import { at, type O } from './support/probes.ts';

// Item 279. The take ends at 510. The first patch gives X/1000, the
// second changes only the hold, so a merge must keep the X.
const first = { data: { text: 'X' } };
const last = { data: { hold: 7 } };
const schedule = (second: number) => [
  at(10, 'playAction'),
  at(310, 'updateAction', first),
  at(second, 'updateAction', last),
];

async function graphic(
  options: O,
  fails: (value: string) => boolean,
  refuseY = false
) {
  const prepared: string[] = [];
  const rendered: string[] = [];
  const g = makeGraphic({
    ...options,
    hooks: (box, g, own) => ({
      ...options.hooks?.(box, g, own),
      prepare(data) {
        const value = data.text + '/' + data.hold;
        prepared.push(value);
        if (fails(value)) throw new Error('failed ' + value);
        return value;
      },
      render(data, made) {
        if (refuseY && data.text === 'Y') throw new UnsupportedError('no Y');
        rendered.push(String(made));
        box.firstElementChild!.textContent = String(made);
      },
    }),
  });
  hosts.push(g.host);
  expect(await g.loaded).toEqual({ statusCode: 200 });
  return { ...g, prepared, rendered };
}

const wait = { whileAnimating: 'wait' } as const;
const nrt = { renderType: 'non-realtime' } as const;
const alone = (value: string) => value === 'X/1000';

async function run(
  live: Awaited<ReturnType<typeof graphic>>,
  second: number,
  sameTask = false
) {
  const { graphic: g, clock } = live;
  await clock.advance(10);
  const play = g.playAction({});
  await clock.advance(310);
  const a = g.updateAction(first);
  if (!sameTask) await clock.advance(second);
  const b = g.updateAction(last);
  await clock.advance(1200);
  return (await Promise.all([play, a, b])).map((r) => r.statusCode);
}

test('waiting updates merge before live prepares, and a throw on the first patch alone fails no frame', async () => {
  const live = await graphic(wait, alone);
  expect(await run(live, 350)).toEqual([200, 200, 200]);
  expect(live.prepared).toEqual(['Hello/1000', 'X/7']);
  for (const whole of [false, true]) {
    const exported = await graphic(
      {
        ...nrt,
        ...wait,
        characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
      },
      alone
    );
    const g = exported.graphic;
    expect(
      await g.setActionsSchedule({ schedule: schedule(350) })
    ).toBeUndefined();
    expect(exported.prepared).toEqual(['Hello/1000', 'X/1000', 'X/7']);
    for (const timestamp of [1200, 509, 710, 709, 1200]) {
      expect(await g.goToTime({ timestamp })).toEqual({ statusCode: 200 });
      expect(exported.label.textContent).toBe(
        timestamp < 710 ? 'Hello/1000' : 'X/7'
      );
    }
    expect(exported.styles()).toBe(live.styles());
  }
});

test('an update at the waiting turn does not merge, so the first failure counts from that turn', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const live = await graphic(wait, alone);
    expect(await run(live, 510)).toEqual([200, 500, 200]);
    const exported = await graphic({ ...wait, ...nrt }, alone);
    const g = exported.graphic;
    await g.setActionsSchedule({ schedule: schedule(510) });
    expect(await g.goToTime({ timestamp: 509 })).toEqual({ statusCode: 200 });
    expect(await g.goToTime({ timestamp: 510 })).toMatchObject({
      statusCode: 500,
      statusMessage: 'failed X/1000',
    });
    expect(exported.prepared.filter(alone)).toHaveLength(1);
  } finally {
    errors.mockRestore();
  }
});

test('a throw on the final merged value still fails the schedule', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const fails = (value: string) => value.startsWith('X/');
    const live = await graphic(wait, fails);
    expect(await run(live, 350)).toEqual([200, 500, 500]);
    expect(live.prepared).toEqual(['Hello/1000', 'X/7']);
    const exported = await graphic({ ...wait, ...nrt }, fails);
    await expect(
      exported.graphic.setActionsSchedule({ schedule: schedule(350) })
    ).rejects.toThrow('failed X/7');
  } finally {
    errors.mockRestore();
  }
});

test('by default two updates in one task skip the first prepare live, but the planner renders both at a tie', async () => {
  const live = await graphic({}, alone);
  expect(await run(live, 310, true)).toEqual([200, 200, 200]);
  expect(live.prepared).not.toContain('X/1000');
  const separate = await graphic({}, () => false);
  expect(await run(separate, 310)).toEqual([200, 200, 200]);
  expect(separate.prepared).toContain('X/1000');
  const control = await graphic(nrt, () => false);
  await control.graphic.setActionsSchedule({ schedule: schedule(310) });
  expect(await control.graphic.goToTime({ timestamp: 1200 })).toEqual({
    statusCode: 200,
  });
  expect(control.rendered).toContain('X/1000');
  expect(control.label.textContent).toBe('X/7');
  const exported = await graphic(nrt, alone);
  await expect(
    exported.graphic.setActionsSchedule({ schedule: schedule(310) })
  ).rejects.toThrow('failed X/1000');
});

test('a refusal keeps its line but the merge replaces the failing fallback', async () => {
  const fails = (value: string) => {
    if (alone(value)) throw new UnsupportedError('not alone');
    return value === 'Hello/7';
  };
  const live = await graphic(wait, fails);
  expect(await run(live, 350)).toEqual([200, 200, 200]);
  expect(live.prepared).toEqual(['Hello/1000', 'X/7']);
  for (const whole of [false, true]) {
    const exported = await graphic(
      {
        ...nrt,
        ...wait,
        characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
      },
      fails
    );
    const g = exported.graphic;
    const response = await g.setActionsSchedule({ schedule: schedule(350) });
    expect(response?.v_problems).toEqual([
      'At 310 ms: not alone; left out unless merged with a later update',
    ]);
    expect(exported.prepared).toContain('Hello/7');
    for (const timestamp of [1200, 509, 710, 709, 1200]) {
      expect(await g.goToTime({ timestamp })).toEqual({ statusCode: 200 });
      expect(exported.label.textContent).toBe(
        timestamp < 710 ? 'Hello/1000' : 'X/7'
      );
    }
    expect(exported.styles()).toBe(live.styles());
  }
});

for (const skip of ['update', 'stop', 'stop after merge'] as const) {
  test(`a skipping ${skip} drains waiting data without preparing it`, async () => {
    const group = skip === 'stop after merge';
    const fails = group ? (value: string) => value === 'X/7' : alone;
    const live = await graphic(wait, fails);
    const { graphic: g, clock } = live;
    await clock.advance(10);
    const calls: Promise<ReturnPayload>[] = [g.playAction({})];
    await clock.advance(310);
    calls.push(g.updateAction(first));
    const entries = schedule(350);
    await clock.advance(350);
    if (group) {
      calls.push(g.updateAction(last));
      await clock.advance(450);
    } else entries.pop();
    const time = group ? 450 : 350;
    if (skip === 'update') {
      const params = { ...last, skipAnimation: true };
      calls.push(g.updateAction(params));
      entries.push(at(time, 'updateAction', params));
    } else {
      calls.push(g.stopAction({ skipAnimation: true }));
      entries.push(at(time, 'stopAction', { skipAnimation: true }));
    }
    await clock.advance(1200);
    expect((await Promise.all(calls)).map((r) => r.statusCode)).toEqual(
      entries.map(() => 200)
    );
    expect(live.prepared).toEqual(
      skip === 'update' ? ['Hello/1000', 'X/7'] : ['Hello/1000']
    );
    expect(live.rendered).toContain('undefined');
    for (const whole of [false, true]) {
      const exported = await graphic(
        {
          ...nrt,
          ...wait,
          characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
        },
        fails
      );
      const n = exported.graphic;
      expect(await n.setActionsSchedule({ schedule: entries })).toBeUndefined();
      for (const timestamp of [time - 1, time, 1200, 0, time]) {
        expect(await n.goToTime({ timestamp })).toEqual({ statusCode: 200 });
        if (timestamp >= time) expect(exported.styles()).toBe(live.styles());
      }
      expect(exported.prepared.filter(fails)).toHaveLength(1);
    }
  });
}

test('an own seek keeps the immediate schedule failure even when live merges', async () => {
  const live = await graphic(wait, alone);
  expect(await run(live, 350)).toEqual([200, 200, 200]);
  const exported = await graphic(
    { ...wait, ...nrt, hooks: () => ({ seek() {} }) },
    alone
  );
  await expect(
    exported.graphic.setActionsSchedule({ schedule: schedule(350) })
  ).rejects.toThrow('failed X/1000');
});

test('a play after a skipping stop needs the cancelled preparation again', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const live = await graphic(wait, alone);
    const { graphic: g, clock } = live;
    await clock.advance(10);
    const play = g.playAction({});
    await clock.advance(310);
    const update = g.updateAction(first);
    await clock.advance(350);
    const stop = g.stopAction({ skipAnimation: true });
    await clock.advance(600);
    const retry = g.playAction({});
    await clock.advance(1200);
    expect(
      (await Promise.all([play, update, stop, retry])).map((r) => r.statusCode)
    ).toEqual([200, 200, 200, 500]);
    expect(live.prepared).toEqual(['Hello/1000', 'X/1000']);
    const exported = await graphic({ ...wait, ...nrt }, alone);
    const n = exported.graphic;
    await n.setActionsSchedule({
      schedule: [
        at(10, 'playAction'),
        at(310, 'updateAction', first),
        at(350, 'stopAction', { skipAnimation: true }),
        at(600, 'playAction'),
      ],
    });
    expect(await n.goToTime({ timestamp: 599 })).toEqual({ statusCode: 200 });
    expect(await n.goToTime({ timestamp: 600 })).toMatchObject({
      statusCode: 500,
      statusMessage: 'failed X/1000',
    });
  } finally {
    errors.mockRestore();
  }
});

for (const { name, patch, replay, refuse } of [
  { name: 'same data', patch: first },
  { name: 'empty patch', patch: { data: {} } },
  { name: 'same data then play', patch: first, replay: true },
  { name: 'same data after a refused stop', patch: first, refuse: true },
]) {
  test(`an unchanged update after a skipping stop: ${name}`, async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const options: O = {
        ...wait,
        ...(refuse && {
          hooks: () => ({
            takeout() {
              throw new UnsupportedError('staying');
            },
          }),
        }),
      };
      const live = await graphic(options, alone);
      const { graphic: g, clock } = live;
      await clock.advance(10);
      const calls: Promise<ReturnPayload>[] = [g.playAction({})];
      await clock.advance(310);
      calls.push(g.updateAction(first));
      await clock.advance(350);
      calls.push(g.stopAction({ skipAnimation: true }));
      await clock.advance(600);
      calls.push(g.updateAction(patch));
      const entries = [
        at(10, 'playAction'),
        at(310, 'updateAction', first),
        at(350, 'stopAction', { skipAnimation: true }),
        at(600, 'updateAction', patch),
      ];
      if (replay) {
        await clock.advance(800);
        calls.push(g.playAction({}));
        entries.push(at(800, 'playAction'));
      }
      await clock.advance(1200);
      expect((await Promise.all(calls)).map((r) => r.statusCode)).toEqual([
        200,
        200,
        refuse ? 400 : 200,
        refuse ? 500 : 200,
        ...(replay ? [500] : []),
      ]);
      expect(live.prepared).toEqual(
        replay || refuse ? ['Hello/1000', 'X/1000'] : ['Hello/1000']
      );
      for (const whole of [false, true]) {
        const exported = await graphic(
          {
            ...options,
            ...nrt,
            characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
          },
          alone
        );
        const n = exported.graphic;
        expect(
          await n.setActionsSchedule({ schedule: entries })
        ).toBeUndefined();
        for (const timestamp of [349, 350, 599, 600, 799, 800, 1200]) {
          const answer = await n.goToTime({ timestamp });
          if ((replay && timestamp >= 800) || (refuse && timestamp >= 600))
            expect(answer).toMatchObject({
              statusCode: 500,
              statusMessage: 'failed X/1000',
            });
          else if (refuse && timestamp >= 350)
            expect(answer).toMatchObject({
              statusCode: 400,
              statusMessage: 'staying',
            });
          else expect(answer).toEqual({ statusCode: 200 });
        }
      }
    } finally {
      errors.mockRestore();
    }
  });
}

test('a custom action drained by the same skip does not retry preparation', async () => {
  const live = await graphic(wait, alone);
  const { graphic: g, clock } = live;
  const flash = { id: 'flash', payload: null } as const;
  await clock.advance(10);
  const play = g.playAction({});
  await clock.advance(310);
  const update = g.updateAction(first);
  await clock.advance(330);
  const custom = g.customAction(flash);
  await clock.advance(350);
  const stop = g.stopAction({ skipAnimation: true });
  await clock.advance(1200);
  expect(
    (await Promise.all([play, update, custom, stop])).map((r) => r.statusCode)
  ).toEqual([200, 200, 200, 200]);
  expect(live.prepared).toEqual(['Hello/1000']);
  const exported = await graphic({ ...wait, ...nrt }, alone);
  const n = exported.graphic;
  await n.setActionsSchedule({
    schedule: [
      at(10, 'playAction'),
      at(310, 'updateAction', first),
      at(330, 'customAction', flash),
      at(350, 'stopAction', { skipAnimation: true }),
    ],
  });
  for (const timestamp of [349, 350, 1200])
    expect(await n.goToTime({ timestamp })).toEqual({ statusCode: 200 });
  expect(exported.styles()).toBe(live.styles());
});

// A skip can leave X current without ever preparing it. After a merge
// into Z, X was never current. A later X can therefore be a no-op, a
// retry, or a fresh change whose failure must reject the schedule.
const x = (time: number) => at(time, 'updateAction', first);
const skipped = [
  at(10, 'playAction'),
  x(310),
  at(350, 'stopAction', { skipAnimation: true }),
];
const y = at(400, 'updateAction', { data: { text: 'Y' } });
const staying = () => {
  throw new UnsupportedError('staying');
};
const flash = { id: 'flash', payload: null };
const failed = 'failed X/1000';

async function repeat(
  entries: ReturnType<typeof at>[],
  statuses: number[],
  prepared: string[],
  seeks?: [number, string?][],
  options: O = {},
  refuse?: 'prepare' | 'render'
) {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const build = (extra: O = {}) =>
    graphic(
      { ...wait, ...options, ...extra },
      (value) => {
        if (refuse === 'prepare' && value === 'Y/1000')
          throw new UnsupportedError('no Y');
        return alone(value);
      },
      refuse === 'render'
    );
  try {
    const live = await build();
    const calls: Promise<ReturnPayload>[] = [];
    for (const { timestamp, action } of entries) {
      await live.clock.advance(timestamp);
      calls.push(live.graphic[action.type](action.params as never));
    }
    await live.clock.advance(entries.at(-1)!.timestamp + 1100);
    expect((await Promise.all(calls)).map((r) => r.statusCode)).toEqual(
      statuses
    );
    expect(live.prepared).toEqual(['Hello/1000', ...prepared]);
    if (seeks) expect(live.graphic.data.text).toBe('X');
    for (const whole of [false, true]) {
      const { graphic: g, label } = await build({
        ...nrt,
        characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
      });
      const set = g.setActionsSchedule({ schedule: entries });
      if (!seeks) {
        await expect(set).rejects.toThrow(failed);
        expect(label.textContent).toBe('Hello/1000');
        continue;
      }
      const response = await set;
      expect(response?.v_problems).toEqual(
        refuse === 'prepare'
          ? ['At 400 ms: no Y; left out unless merged with a later update']
          : undefined
      );
      expect(label.textContent).toBe('Hello/1000');
      for (const [timestamp, message] of seeks) {
        const answer = await g.goToTime({ timestamp });
        expect(answer).toMatchObject(
          message
            ? {
                statusCode: message === failed ? 500 : 400,
                statusMessage: message,
              }
            : { statusCode: 200 }
        );
      }
    }
  } finally {
    errors.mockRestore();
  }
}

for (const by of ['prepare', 'render'] as const) {
  test(`after a skip, Y refused by ${by} leaves X current off air`, () =>
    repeat(
      [...skipped, y, x(600)],
      [200, 200, 200, 400, 200],
      ['Y/1000'],
      [[399], [400, 'no Y'], [600, 'no Y'], [1200, 'no Y'], [349]],
      {},
      by
    ));

  test(`after a refused skip, Y refused by ${by} takes X off air`, () =>
    repeat(
      [...skipped, y, x(600)],
      [200, 200, 400, 400, 200],
      ['Y/1000'],
      [[349], [350, 'staying'], [600, 'staying'], [1200, 'staying']],
      { hooks: () => ({ takeout: staying }) },
      by
    ));
}

test('Y refused by update leaves X on air to retry at 600', () =>
  repeat(
    [...skipped, y, x(600)],
    [200, 200, 400, 400, 500],
    ['X/1000'],
    [[349], [350, 'staying'], [599, 'staying'], [600, failed]],
    {
      hooks: () => ({
        takeout: staying,
        update(_, next) {
          if (next.text === 'Y') throw new UnsupportedError('no Y');
          return {};
        },
      }),
    }
  ));

test('accepted Y makes X a fresh update off air', () =>
  repeat(
    [...skipped, y, x(600)],
    [200, 200, 200, 200, 500],
    ['Y/1000', 'X/1000']
  ));

test('accepted Y makes X a fresh update on air', () =>
  repeat(
    [...skipped, y, x(600)],
    [200, 200, 400, 200, 500],
    ['Y/1000', 'X/1000'],
    undefined,
    { hooks: () => ({ takeout: staying }) }
  ));

test('a rejected change back to X restores the last frame of the old schedule', async () => {
  for (const whole of [false, true]) {
    const { graphic: g, label } = await graphic(
      {
        ...wait,
        ...nrt,
        characteristics: whole ? { v_tempoPlanning: 'whole' } : {},
      },
      alone
    );
    await g.setActionsSchedule({ schedule: [at(100, 'updateAction', last)] });
    expect(await g.goToTime({ timestamp: 700 })).toEqual({ statusCode: 200 });
    expect(label.textContent).toBe('Hello/7');
    await expect(
      g.setActionsSchedule({ schedule: [...skipped, y, x(600)] })
    ).rejects.toThrow(failed);
    expect(label.textContent).toBe('Hello/7');
    expect(await g.goToTime({ timestamp: 99 })).toEqual({ statusCode: 200 });
    expect(label.textContent).toBe('Hello/1000');
  }
});

test('the skipping update itself needs X even with an empty patch', () =>
  repeat(
    [
      ...skipped.slice(0, 2),
      at(350, 'updateAction', { data: {}, skipAnimation: true }),
    ],
    [200, 200, 500],
    ['X/1000']
  ));

for (const action of ['stopAction', 'playAction', 'customAction'] as const) {
  test(`${action} after a refused render only retries X if it needs it`, () => {
    const stop = action === 'stopAction';
    return repeat(
      [
        ...skipped,
        y,
        at(450, action, action === 'customAction' ? flash : {}),
        x(600),
      ],
      [200, 200, 200, 400, stop ? 200 : 500, 200],
      stop ? ['Y/1000'] : ['Y/1000', 'X/1000'],
      [
        [399],
        [449, 'no Y'],
        [450, stop ? 'no Y' : failed],
        [600, stop ? 'no Y' : failed],
      ],
      {},
      'render'
    );
  });
}

test('a second skip after a refused render leaves X current', () =>
  repeat(
    [...skipped, y, at(450, 'stopAction', { skipAnimation: true }), x(600)],
    [200, 200, 200, 400, 200, 200],
    ['Y/1000'],
    [[399], [600, 'no Y']],
    {},
    'render'
  ));

for (const refused of [false, true]) {
  const result = refused ? 'a refused' : 'an accepted';
  const merged = [
    ...skipped.slice(0, 2),
    at(350, 'updateAction', { data: { text: 'Z' } }),
  ];
  for (const action of ['playAction', 'stopAction', 'customAction'] as const) {
    test(`after a merge and ${result} ${action}, X is a fresh update`, () =>
      repeat(
        [
          ...merged,
          at(1500, action, action === 'customAction' ? flash : {}),
          x(2200),
        ],
        [200, 200, 200, refused ? 400 : 200, 500],
        ['Z/1000', 'X/1000'],
        undefined,
        refused
          ? {
              hooks: () => ({
                takeout: staying,
                actions: { flash: staying, nothing: () => undefined },
              }),
            }
          : {}
      ));
  }
  test(`after a merge and ${result} automatic take-out, X is a fresh update`, () =>
    repeat(
      [...merged, x(2200)],
      [200, 200, 200, 500],
      ['Z/1000', 'X/1000'],
      undefined,
      { stepCount: 0, ...(refused && { hooks: () => ({ takeout: staying }) }) }
    ));
}
