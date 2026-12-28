import { UnsupportedError } from '@taktful/core';
import { TempoError, to } from '@taktful/tempo';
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

async function expectFailure(
  { nrt }: Awaited<ReturnType<typeof exportOf>>,
  timestamp: number,
  before?: number
) {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    if (before !== undefined)
      expect(await nrt.graphic.goToTime({ timestamp: before })).toEqual({
        statusCode: 200,
      });
    expect(await nrt.graphic.goToTime({ timestamp })).toEqual({
      statusCode: 500,
      statusMessage: 'a thrown object whose message cannot be read',
    });
    // Not always the first: export also logs a takeout() animation that
    // didn't start, as after a take that returns none.
    expect(logged.mock.calls.some(([first]) => first === reason)).toBe(true);
  } finally {
    logged.mockRestore();
  }
}

const update = (ms: number, text: string) =>
  at(ms, 'updateAction', { data: { text } });

test.each(['update', 'take', 'whileOnAir', 'bind'] as const)(
  'export preserves an unreadable error from %s',
  async (hook) => {
    // During the take, update() is asked before the cut. The planner
    // checks ownsError then, and asks the hook again after the cut.
    let calls = 0;
    const fail = () => {
      calls++;
      throw reason;
    };
    const seek = await exportOf(
      {
        hooks: (box) =>
          hook === 'bind'
            ? { take: () => to(box, { opacity: fail, duration: 100 }) }
            : { [hook]: fail },
      },
      [at(10, 'playAction'), update(210, 'B')],
      undefined
    );
    const timestamp = hook === 'update' ? 210 : 10;
    await expectFailure(seek, timestamp, timestamp - 1);
    if (hook === 'update') expect(calls).toBe(2);
  }
);

// On air, B renders at the start of the update's second half, after
// the 200 ms out animation. Off air it renders at the data change.
test.each([
  ['on air', [at(10, 'playAction'), update(210, 'B')], 410],
  ['off air', [update(210, 'B')], 210],
] as const)(
  'export preserves an unreadable error from render() %s',
  async (_, schedule, timestamp) => {
    const seek = await exportOf(
      {
        hooks: () => ({
          render(data) {
            if (data.text === 'B') throw reason;
          },
        }),
      },
      [...schedule],
      undefined
    );
    await expectFailure(seek, timestamp, timestamp - 1);
  }
);

test('a build that fails at a checkpoint reports the original error and retries from the load', async () => {
  let fail = false;
  const drops: { error: unknown }[] = [];
  const seek = await exportOf(
    {
      hooks: () => ({
        render(data) {
          if (data.text === 'B' && fail) {
            fail = false;
            throw reason;
          }
        },
      }),
    },
    [
      at(100, 'playAction'),
      at(300, 'stopAction'),
      update(1000, 'B'),
      at(1100, 'playAction'),
      at(1300, 'stopAction'),
    ],
    undefined,
    drops
  );
  await seek(1400);
  await seek(200);
  fail = true;
  await seek(1200);
  expect(drops).toHaveLength(1);
  expect(drops[0]!.error).toBe(reason);
});

// Fail only the next read, so a later check cannot hide a lost error.
function failNextFlagRead(hooks: object) {
  Object.defineProperty(hooks, 'checkpoints', {
    configurable: true,
    get() {
      Reflect.deleteProperty(hooks, 'checkpoints');
      throw reason;
    },
  });
}

test('an unreadable error checking the flag after a failed render survives', async () => {
  const seek = await exportOf(
    {
      hooks: (_box, _graphic, own) => ({
        render(data) {
          if (data.text !== 'B') return;
          failNextFlagRead(own!);
          throw new Error('render failed');
        },
      }),
    },
    [update(100, 'B')],
    undefined
  );
  await expectFailure(seek, 100);
});

// The first seek plans up to C. The next plans on from that checkpoint.
// A throw during the take or the flag check at the end of the stretch
// sends the walk back to the load, where it meets the same error.
test.each(['take', 'flag check'])(
  'a resumed walk keeps the error from the %s',
  async (where) => {
    const drops: unknown[] = [];
    const seek = await exportOf(
      {
        hooks: (_box, _graphic, own) => ({
          take(_step, data) {
            if (data.text !== 'C') return;
            if (where === 'take') throw reason;
            failNextFlagRead(own!);
          },
        }),
      },
      [
        update(100, 'B'),
        at(200, 'playAction'),
        at(600, 'stopAction'),
        update(1000, 'C'),
        at(1100, 'playAction'),
      ],
      undefined,
      drops
    );
    await expectFailure(seek, 1200, 150);
    expect(drops).toEqual([]);
  }
);

test('a build keeps an error rendering the old data again after a refusal', async () => {
  let fail = false;
  const seek = await exportOf(
    {
      hooks: () => ({
        render(data) {
          if (data.text === 'B') throw new UnsupportedError('no B');
          if (fail) throw reason;
        },
      }),
    },
    [update(100, 'B')],
    'load'
  );
  await seek(100);
  await seek(0);
  fail = true;
  await expectFailure(seek, 100);
});

// Check mode rewinds from C to B, then replays C.
function throwOnRewind(atText: 'B' | 'C') {
  let rewound = false;
  let previous = '';
  return exportOf(
    {
      hooks: () => ({
        render(data) {
          if (previous === 'C' && data.text === 'B') rewound = true;
          if (rewound && data.text === atText) throw reason;
          previous = data.text;
        },
      }),
    },
    [at(10, 'playAction'), update(1000, 'B'), update(2000, 'C')],
    'check'
  );
}

test('the rewind diagnostic includes the text of a throw rendering B', async () => {
  const seek = await throwOnRewind('B');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const answer = await seek.nrt.graphic.goToTime({ timestamp: 3000 });
    expect(answer.statusCode).toBe(500);
    expect(answer.statusMessage).toContain('it threw: [object Object]');
  } finally {
    logged.mockRestore();
  }
});

test('replaying C after a rewind preserves the error from render()', async () => {
  const seek = await throwOnRewind('C');
  await expectFailure(seek, 3000);
});

test('a throw rendering the data before hold() keeps its error', async () => {
  let refused = false;
  let restores = 0;
  const seek = await exportOf(
    {
      stepCount: 0,
      hooks: () => ({
        render(data) {
          if (data.text === 'B') {
            refused = true;
            throw new UnsupportedError('no B');
          }
          if (!refused) return;
          // The walk starts again from the load. Refuse the old data
          // at the update, then fail when the play needs it for hold().
          if (++restores === 2) throw new UnsupportedError('not now');
          if (restores === 3) throw reason;
        },
      }),
    },
    [update(100, 'B'), at(200, 'playAction')],
    undefined
  );
  await expectFailure(seek, 200);
});
