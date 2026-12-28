import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, expect, test, vi } from 'vitest';
import { replay, type ReplayParts } from '../src/animator.ts';
import { GraphicController, type Animator } from '../src/controller.ts';
import type { AnimationHandle } from '../src/queue.ts';

// Animator.guardHook(): around each call the controller makes into the graphic
// in export, outside the animator's own seek().

const descriptor = defineGraphic({
  id: 'guard',
  name: 'Guard',
  stepCount: 1,
  supportsNonRealTime: true,
  schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
});
const nonRealtime = {
  renderType: 'non-realtime' as const,
  renderCharacteristics: {},
};
const realtime = { renderType: 'realtime' as const, renderCharacteristics: {} };
const schedule = [
  { timestamp: 0, action: { type: 'playAction', params: {} } },
  {
    timestamp: 1000,
    action: { type: 'updateAction', params: { data: { text: 'B' } } },
  },
] as never;

afterEach(() => document.body.replaceChildren());

type Hooks = Record<string, (...args: any[]) => unknown>;

/**
 * A controller that logs its guard's calls, `(` to `)`, and each hook inside,
 * with an animator that replays. `throws()`: what keeps a guard from being
 * set up, if anything. It throws that instead of calling the hook, or tells it
 * and calls the hook where it is given `failed`, unless it `ignores` that.
 */
function make(
  own: Hooks = {},
  { guard = true, throws = (): unknown => undefined, ignores = false } = {}
) {
  const log: string[] = [];
  const host = document.body.appendChild(document.createElement('div'));
  let depth = 0;
  const said = (name: string, hook?: (...args: any[]) => unknown) =>
    function (this: unknown, ...args: unknown[]) {
      log.push(name);
      return hook?.apply(this, args);
    };
  const all: Hooks = {
    build: () => undefined,
    prepare: () => undefined,
    render: () => undefined,
    take: () => ({}),
    takeout: () => ({}),
    teardown: () => undefined,
    ...own,
  };
  const hooks = Object.fromEntries(
    Object.entries(all).map(([name, hook]) => [name, said(name, hook)])
  );
  const setup = vi.fn(said('setup', () => hooks));
  const parts: ReplayParts<object, object> = {
    build: (returned) => returned,
    length: () => 100,
    place() {},
    toEnd() {},
    revert() {},
    around(run) {
      log.push('[');
      try {
        return run();
      } finally {
        log.push(']');
      }
    },
  };
  const graphic = new GraphicController(host, descriptor, {
    url: 'https://x/guard.mjs',
    setup: setup as never,
    animator: (g): Animator<AnimationHandle> =>
      ({
        toHandle: () => ({ finished: Promise.resolve(), finish() {} }),
        reset: said('rest'),
        ...(guard && {
          guardHook<T>(run: () => T, failed?: (error: unknown) => void): T {
            const error = throws();
            if (error) {
              if (!failed || ignores) throw error;
              failed(error);
            }
            log.push(failed ? '(!' : '(');
            expect(++depth).toBe(1);
            try {
              return run();
            } finally {
              depth--;
              log.push(')');
            }
          },
        }),
        ...replay(g, parts as never),
      }) as never,
  });
  /** What was logged since the last call. */
  const since = () => log.splice(0).join(' ');
  return { graphic, hooks, setup, since };
}

test('export: each hook the controller calls is inside one guard, and none of a replay is', async () => {
  const { graphic, since } = make();
  expect(await graphic.load(nonRealtime)).toMatchObject({ statusCode: 200 });
  expect(since()).toBe(
    '( setup ) ( rest ) ( build ) ( prepare ) ( render ) ( rest )'
  );
  await graphic.setActionsSchedule({ schedule });
  // A is prepared already.
  expect(since()).toBe('( prepare )');
  expect(await graphic.goToTime({ timestamp: 1500 })).toMatchObject({
    statusCode: 200,
  });
  const seek = since();
  // Out of the replay's passes, only the checks of A and B.
  expect(seek.replace(/\[[^\]]*\] ?/g, '').trim()).toBe(
    '( render ) ( render )'
  );
  expect(seek).toMatch(/\[[^\]]*take/);
  for (const [pass] of seek.matchAll(/\[[^\]]*\]/g)) {
    expect(pass).not.toContain('(');
  }
  await graphic.dispose();
  // Alone in being told that it runs whatever happens.
  expect(since()).toMatch(/\(! teardown \)$/);
});

test("export: the graphic's own reset() and seek()", async () => {
  const { graphic, since } = make({ reset() {}, seek() {} });
  await graphic.load(nonRealtime);
  expect(since()).toBe(
    '( setup ) ( reset ) ( build ) ( prepare ) ( render ) ( reset )'
  );
  await graphic.goToTime({ timestamp: 100 });
  expect(since()).toBe('( seek )');
  await graphic.dispose();
});

test('export: what a hook is called with, on and returns is as without a guard', async () => {
  const seen = async (guard: boolean) => {
    const calls: unknown[] = [];
    const see = (name: string, returned?: unknown) =>
      function (this: unknown, ...args: unknown[]) {
        calls.push([
          name,
          this === made.hooks,
          args.map((arg) => (arg instanceof AbortSignal ? 'signal' : arg)),
        ]);
        return returned;
      };
    const made = make(
      {
        build: see('build', Promise.resolve()),
        prepare: see('prepare', Promise.resolve('made')),
        render: see('render'),
        reset: see('reset'),
        seek: see('seek', Promise.resolve()),
        teardown: see('teardown', Promise.resolve()),
      },
      { guard }
    );
    const { graphic } = made;
    await graphic.load({ ...nonRealtime, data: { text: 'C' } });
    await graphic.goToTime({ timestamp: 100 });
    await graphic.dispose();
    return calls;
  };
  const calls = await seen(true);
  expect(calls).toEqual(await seen(false));
  expect(calls).toContainEqual(['render', true, [{ text: 'C' }, 'made']]);
});

test('real time never calls it', async () => {
  const { graphic, since } = make({ reset() {} });
  await graphic.load(realtime);
  await graphic.playAction({ skipAnimation: true });
  await graphic.dispose();
  const log = since();
  expect(log).toContain('teardown');
  expect(log).not.toContain('(');
});

test('real time: disposing undoes nothing of a replay', async () => {
  const { graphic, since } = make();
  await graphic.load(realtime);
  since();
  await graphic.dispose();
  expect(since()).toBe('teardown');
});

test('one that throws before setup(): the element may be loaded again', async () => {
  let error: Error | undefined = new Error('guard');
  const { graphic, setup, since } = make({}, { throws: () => error });
  expect(await graphic.load(nonRealtime)).toMatchObject({
    statusCode: 500,
    statusMessage: 'guard',
  });
  expect(setup).not.toHaveBeenCalled();
  error = undefined;
  // In real time too, which gets no schedule from the load before.
  expect(await graphic.load(realtime)).toMatchObject({ statusCode: 200 });
  expect(setup).toHaveBeenCalledOnce();
  const lengths = { take: 1 } as never;
  expect(graphic.planned(lengths)).toBe(graphic.planned({} as never));
  expect(since()).not.toContain('(');
  await graphic.dispose();
});

test('one that throws after setup() ran fails the load for good', async () => {
  let calls = 0;
  const { graphic, setup } = make(
    {},
    { throws: () => (++calls === 2 ? new Error('guard') : undefined) }
  );
  expect(await graphic.load(nonRealtime)).toMatchObject({ statusCode: 500 });
  expect(await graphic.load(nonRealtime)).not.toMatchObject({
    statusCode: 200,
  });
  expect(setup).toHaveBeenCalledOnce();
});

test.each(
  [false, true].flatMap((ignores) =>
    [false, true].map((both) => ({ ignores, both }))
  )
)(
  "one that can't be set up at dispose(): teardown() runs once, the error is the answer, and the stage is emptied; it throws all the same: $ignores, teardown() throws too: $both",
  async ({ ignores, both }) => {
    let error: Error | undefined;
    const teardown = vi.fn(() => {
      if (both) throw new Error('teardown');
    });
    const { graphic, since } = make(
      { teardown },
      { throws: () => error, ignores }
    );
    await graphic.load(nonRealtime);
    graphic.stage.append('here');
    since();
    error = new Error('guard');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await graphic.dispose()).toMatchObject({
      statusCode: 500,
      statusMessage: 'guard',
    });
    vi.restoreAllMocks();
    expect(teardown).toHaveBeenCalledOnce();
    expect(since()).toBe(ignores ? 'teardown' : '(! teardown )');
    expect(graphic.stage.childNodes).toHaveLength(0);
  }
);

test('a teardown() that throws in the guard is not run again', async () => {
  const teardown = vi.fn(() => {
    throw new Error('teardown');
  });
  const { graphic } = make({ teardown });
  await graphic.load(nonRealtime);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await graphic.dispose()).toMatchObject({
    statusMessage: 'teardown',
  });
  vi.restoreAllMocks();
  expect(teardown).toHaveBeenCalledOnce();
});

test.each(
  [realtime, nonRealtime].flatMap((params) =>
    [false, true].map((rejects) => ({ ...params, rejects }))
  )
)(
  'an async setup() fails the load, $renderType, rejects: $rejects',
  async ({ rejects, ...params }) => {
    const { graphic, setup } = make();
    setup.mockImplementation(async () => {
      if (rejects) throw new Error('late');
      return {};
    });
    expect(await graphic.load(params)).toMatchObject({
      statusCode: 500,
      statusMessage: expect.stringContaining(
        'setup() of "guard" returned a Promise: hooks are synchronous'
      ),
    });
    expect(await graphic.load(params)).not.toMatchObject({ statusCode: 200 });
    expect(setup).toHaveBeenCalledOnce();
  }
);
