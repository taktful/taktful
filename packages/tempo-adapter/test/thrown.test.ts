import { TempoError } from '@taktful/tempo';
import { expect, test, vi } from 'vitest';
import { refusal } from '../src/common.ts';
import { at, exportOf } from './support/probes.ts';

const reason = new Proxy(
  {},
  {
    getPrototypeOf() {
      throw new Error('reading the prototype');
    },
  }
);

test('checking for a bind refusal preserves an unreadable error', () => {
  expect(refusal(reason)).toBe(reason);
});

test('checking for a bind refusal preserves an error whose code getter throws', () => {
  const error = Object.defineProperty(
    new TempoError('bind', 'bad target'),
    'code',
    {
      get() {
        throw new Error('reading the code');
      },
    }
  );
  expect(refusal(error)).toBe(error);
});

test.each(['update', 'take', 'whileOnAir'] as const)(
  'export preserves an unreadable error from %s',
  async (hook) => {
    // During the take, update() is asked before the cut. The planner
    // checks ownsError then, and asks the hook again after the cut.
    let calls = 0;
    const fail = () => {
      calls++;
      throw reason;
    };
    const { nrt } = await exportOf(
      { hooks: () => ({ [hook]: fail }) },
      [at(10, 'playAction'), at(210, 'updateAction', { data: { text: 'B' } })],
      undefined
    );
    const timestamp = hook === 'update' ? 210 : 10;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await nrt.graphic.goToTime({ timestamp: timestamp - 1 })).toEqual({
        statusCode: 200,
      });
      expect(await nrt.graphic.goToTime({ timestamp })).toEqual({
        statusCode: 500,
        statusMessage: 'a thrown object whose message cannot be read',
      });
      expect(logged.mock.calls[0]?.[0]).toBe(reason);
      if (hook === 'update') expect(calls).toBe(2);
    } finally {
      logged.mockRestore();
    }
  }
);
