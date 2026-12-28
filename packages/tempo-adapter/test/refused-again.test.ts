// taktful#148 item 347. The guard in core's `refuseRender`: when the plan
// shows data it already knows `render()` refuses, planning stops there instead
// of starting over for ever. No known schedule reaches it, so core's planner is
// patched to keep showing the refused data. Each of the adapter's two calls
// must pass the time it stopped at.
import { type PlanOptions, UnsupportedError } from '@taktful/core';
import { expect, test, vi } from 'vitest';
import { hosts, makeGraphic } from './support/harness.ts';
import { at } from './support/probes.ts';

vi.mock('../../core/src/plan.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../core/src/plan.ts')>();
  return {
    ...real,
    createPlanner: <T>(options: PlanOptions<T>) =>
      real.createPlanner({
        ...options,
        // An update's data stays in the plan once refused, and the page a play
        // asks for before hold() shows it.
        refused: () => undefined,
        reach: (time, data, state, plan) =>
          options.reach?.(time, { ...data, text: 'X' }, state, plan),
      }),
  };
});

test.each([
  [
    'a data change',
    undefined,
    [at(731, 'updateAction', { data: { text: 'X' } })],
  ],
  [
    'a data change',
    'whole',
    [at(731, 'updateAction', { data: { text: 'X' } })],
  ],
  ['the page before hold()', undefined, [at(731, 'playAction')]],
  ['the page before hold()', 'whole', [at(731, 'playAction')]],
])(
  '%s refused again stops planning at its time (planning: %s)',
  async (_site, v_tempoPlanning, schedule) => {
    let refusals = 0;
    const g = makeGraphic({
      stepCount: 0,
      renderType: 'non-realtime',
      characteristics: { v_tempoPlanning },
      hooks: (box) => ({
        render(data) {
          if (data.text === 'X') {
            // Planning that starts over for ever never yields: an error that
            // is no refusal ends it.
            if (++refusals > 8) throw new Error('refused for ever');
            throw new UnsupportedError('no X', 422);
          }
          box.firstElementChild!.textContent = data.text;
        },
      }),
    });
    hosts.push(g.host);
    await g.loaded;
    await g.graphic.setActionsSchedule({ schedule });
    const seek = (timestamp: number) => g.graphic.goToTime({ timestamp });
    for (const t of [730, 731, 899, 730]) {
      expect(await seek(t), `goToTime(${t})`).toEqual(
        t < 731
          ? { statusCode: 200 }
          : {
              statusCode: 422,
              statusMessage: expect.stringContaining(
                'no X (planning stopped at 731 ms:'
              ) as string,
            }
      );
    }
    expect(g.label.textContent).toBe('Hello');
  }
);
