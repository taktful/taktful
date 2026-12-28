// taktful#148 item 362. A disposed graphic that the host still holds keeps
// none of the errors its takeouts threw while tempo bound them.
import { UnsupportedError } from '@taktful/core';
import { to } from '@taktful/tempo';
import { describe, expect, test, vi } from 'vitest';
import { alive } from './support/gc.ts';
import { hosts, makeGraphic } from './support/harness.ts';
import { at } from './support/probes.ts';

vi.setConfig({ testTimeout: 60_000 });

type Hooks = NonNullable<
  NonNullable<Parameters<typeof makeGraphic>[0]>['hooks']
>;

/** The animation of an element out of the document, which doesn't bind. */
const nowhere = () =>
  to(document.createElement('i'), { opacity: 0, duration: 300 });

/** Two takeouts that can't start, at 1000 and 2000 ms. */
const twice = [
  at(10, 'playAction'),
  at(1000, 'stopAction'),
  at(1500, 'playAction'),
  at(2000, 'stopAction'),
];

describe.each([
  ['default', {}],
  ['whole', { v_tempoPlanning: 'whole' }],
])('%s planning', (_planning, characteristics) => {
  /**
   * Seeks 3500 ms, disposes, and checks that each error logged until then
   * (`count`) is let go of. Returns what the two calls answered.
   */
  const letGo = async (
    schedule: ReturnType<typeof at>[],
    hooks: Hooks,
    count: number,
    beforeDispose?: () => void
  ) => {
    const errors: WeakRef<object>[] = [];
    // No spy, which would keep the errors itself.
    const real = console.error;
    console.error = (_message: unknown, error?: unknown) => {
      if (error) errors.push(new WeakRef(error));
    };
    try {
      const { graphic, host, loaded } = makeGraphic({
        renderType: 'non-realtime',
        characteristics,
        hooks,
      });
      hosts.push(host);
      await loaded;
      await graphic.setActionsSchedule({ schedule });
      const seek = await graphic.goToTime({ timestamp: 3500 });
      expect(errors).toHaveLength(count);
      beforeDispose?.();
      const disposed = await graphic.dispose();
      expect(await alive(errors)).toBe(0);
      // Held until here, as a host may.
      expect(graphic.descriptor.id).toBe('tempo-test');
      return { seek, disposed };
    } finally {
      console.error = real;
    }
  };

  test('a seek past them', async () => {
    const { seek } = await letGo(
      [...twice, at(3000, 'playAction')],
      () => ({ takeout: nowhere }),
      2
    );
    expect(seek.statusCode).toBe(200);
  });

  test('a seek that fails after them', async () => {
    const { seek } = await letGo(
      [
        ...twice,
        at(2500, 'updateAction', { data: { text: 'B' } }),
        at(3000, 'playAction'),
      ],
      () => ({
        takeout: nowhere,
        whileOnAir(data) {
          if (data.text === 'B') throw new Error('later');
          return undefined;
        },
      }),
      2
    );
    expect(seek.statusCode).toBe(500);
  });

  // Held by the controller, not the export: the refusal the last seek answers.
  test('a seek that answers a later takeout the hook refuses', async () => {
    const { seek } = await letGo(
      [
        ...twice,
        at(2500, 'updateAction', { data: { text: 'B' } }),
        at(3000, 'playAction'),
        at(3200, 'stopAction'),
      ],
      () => ({
        takeout(data) {
          if (data.text === 'B') throw new UnsupportedError('not now', 409);
          return nowhere();
        },
      }),
      2
    );
    expect(seek.statusCode).toBe(409);
  });

  test("a seek that answers the refusal of the old data's render", async () => {
    const { seek } = await letGo(
      [at(10, 'playAction'), at(1000, 'stopAction')],
      () => ({
        takeout: nowhere,
        prepare: (data) => data.text,
        render(_data, prepared) {
          if (prepared === undefined)
            throw new UnsupportedError('not prepared', 422);
        },
      }),
      1
    );
    expect(seek.statusCode).toBe(422);
  });

  test('a dispose() that fails as it puts the baselines back', async () => {
    let broken = false;
    const target = {
      get x() {
        return 0;
      },
      set x(_value: number) {
        if (broken) throw new Error('broken');
      },
    };
    const { seek, disposed } = await letGo(
      [...twice, at(3000, 'playAction')],
      () => ({
        take: () => to(target, { x: 1, duration: 300 }),
        takeout: nowhere,
      }),
      2,
      () => (broken = true)
    );
    expect(seek.statusCode).toBe(200);
    expect(disposed).toMatchObject({
      statusCode: 500,
      statusMessage: 'broken',
    });
  });
});
