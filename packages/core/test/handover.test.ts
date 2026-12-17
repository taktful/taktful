import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, expect, test, vi } from 'vitest';
import {
  GraphicController,
  type Animator,
  type GraphicHooks,
} from '../src/controller.ts';
import { UnsupportedError } from '../src/protocol.ts';
import { WaitingQueue, type AnimationHandle } from '../src/queue.ts';

const descriptor = defineGraphic({
  id: 'handover',
  name: 'Handover',
  schema: gdd.object({ text: gdd.singleLine({ default: 'A' }) }),
  stepCount: 3,
});
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

// The animator delivers after() callbacks in end(), before promise reactions.
// A handle can be played again, with a new finished promise each time.
function animation() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  let ended = false;
  const callbacks: (() => void)[] = [];
  function start() {
    ended = false;
    return new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    });
  }
  function end() {
    if (ended) return;
    ended = true;
    resolve();
    for (const run of callbacks.splice(0)) run();
  }
  return {
    finished: start(),
    finish: vi.fn(end),
    cancel: vi.fn(end),
    end,
    fail: (error: Error) => reject(error),
    replay() {
      this.finished = start();
      return this;
    },
    after(run: () => void) {
      if (ended) run();
      else callbacks.push(run);
    },
  };
}

async function loaded(
  hooks: GraphicHooks<typeof descriptor, AnimationHandle>,
  frame?: { open?: Promise<void> }
) {
  const animator = (): Animator<AnimationHandle> => ({
    toHandle: (handle) => handle,
    async after(first, next) {
      if (frame?.open) await frame.open;
      if (typeof first !== 'object') return next(0);
      return new Promise((resolve, reject) => {
        (first as ReturnType<typeof animation>).after(() => {
          try {
            resolve(next(0));
          } catch (error) {
            reject(error);
          }
        });
      });
    },
  });
  const options = {
    url: 'https://x/w.mjs',
    whileAnimating: 'wait' as const,
    animator,
    setup: () => hooks,
  };
  const host = document.body.appendChild(document.createElement('div'));
  const g = new GraphicController(host, descriptor, options);
  expect(
    await g.load({ renderType: 'realtime', renderCharacteristics: {} })
  ).toEqual({ statusCode: 200 });
  return g;
}

test('recovery cancels a handle reused by the successor after the take answers', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const handle = animation();
  let fail!: (error: Error) => void;
  const g = await loaded({
    take: () => handle,
    update: () => ({ out: () => handle.replay() }),
    prepare(data) {
      if (data.text === 'B')
        return new Promise((_, reject) => {
          fail = reject;
        });
    },
  });
  const take = g.playAction({});
  const update = g.updateAction({ data: { text: 'B' } });
  await flush();
  handle.end();
  await take;
  fail(new Error('prepare failed'));
  expect(await update).toMatchObject({ statusCode: 500 });
  expect(handle.cancel).toHaveBeenCalledOnce();
});

test('a refusal in the next render cannot cancel the take that just ended', async () => {
  const handle = animation();
  const g = await loaded({
    take: () => handle,
    update: () => ({}),
    render(data) {
      if (data.text === 'B') throw new UnsupportedError('no B');
    },
  });
  const take = g.playAction({});
  const update = g.updateAction({ data: { text: 'B' } });
  await flush();
  handle.end();
  await take;
  expect(await update).toMatchObject({ statusCode: 400 });
  expect(handle.cancel).not.toHaveBeenCalled();
});

test('a skip cannot finish an already ended take again after handover', async () => {
  const handle = animation();
  handle.end();
  const g = await loaded({ take: () => handle });
  expect(await g.playAction({ skipAnimation: true })).toMatchObject({
    statusCode: 200,
  });
  expect(handle.finish).not.toHaveBeenCalled();
});

test('a skipping stop retires the endless take before the next update arrives', async () => {
  const take = Object.assign(animation(), { ends: () => false });
  const exit = animation();
  const g = await loaded({
    take: () => take,
    takeout: () => exit,
    update() {
      throw new UnsupportedError('on air');
    },
  });
  const play = g.playAction({});
  await flush();
  const stop = g.stopAction({ skipAnimation: true });
  const change = g.updateAction({ data: { text: 'B' } });
  expect(
    (await Promise.all([play, stop, change])).map((r) => r.statusCode)
  ).toEqual([200, 200, 200]);
  expect(g.data.text).toBe('B');
});

test('an exit refused after registering its end cannot reset the next step', async () => {
  const exit = Object.assign(animation(), {
    ends() {
      throw new UnsupportedError('refused');
    },
  });
  const reset = vi.fn();
  const g = await loaded({ takeout: () => exit, reset });
  await g.playAction({});
  reset.mockClear();
  const stop = g.stopAction({});
  const step = g.playAction({});
  exit.end();
  expect(await stop).toMatchObject({ statusCode: 400 });
  expect(await step).toMatchObject({ currentStep: 1 });
  expect(reset).not.toHaveBeenCalled();
});

test.each([new Error('failed'), new UnsupportedError('refused')])(
  'an update that reports %s after handing over leaves the next step on air',
  async (error) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const into = animation();
    into.finish.mockImplementation(() => {
      into.end();
      throw error;
    });
    const recover = vi.fn();
    const g = await loaded({ update: () => ({ in: () => into }), recover });
    await g.playAction({});
    const update = g.updateAction({ data: { text: 'B' }, skipAnimation: true });
    const step = g.playAction({});
    expect(await update).toMatchObject({
      statusCode: error instanceof UnsupportedError ? 400 : 500,
    });
    expect(await step).toMatchObject({ currentStep: 1 });
    expect(g.data.text).toBe('B');
    expect(g.currentStep).toBe(1);
    expect(g.onAir).toBe(true);
    expect(recover).not.toHaveBeenCalled();
  }
);

test('a rejected take cannot hand over while its failure is reaching the controller', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const take = animation();
  const recover = vi.fn();
  const g = await loaded({ take: () => take, recover });
  const play = g.playAction({});
  await flush();
  take.fail(new Error('failed'));
  queueMicrotask(take.end);
  expect(await play).toMatchObject({ statusCode: 500 });
  expect(recover).toHaveBeenCalledOnce();
  expect(g.onAir).toBe(false);
});

test('cancelling a failed first half cannot hand over through the second half', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const out = animation();
  const into = animation();
  out.finish.mockImplementation(() => {
    out.end();
    throw new Error('finish failed');
  });
  // Both halves share a timeline. Cancelling it delivers the pending end.
  out.cancel.mockImplementation(into.end);
  const recover = vi.fn();
  const g = await loaded({
    update: () => ({ out: () => out, in: () => into }),
    recover,
  });
  await g.playAction({});
  const update = g.updateAction({ data: { text: 'B' }, skipAnimation: true });
  expect(await update).toMatchObject({ statusCode: 500 });
  expect(out.cancel).toHaveBeenCalledOnce();
  expect(recover).toHaveBeenCalledOnce();
  expect(g.onAir).toBe(false);
});

test('a stop built after the frame cannot watch its released takeout on the next play', async () => {
  const frame: { open?: Promise<void> } = {};
  const exit = Object.assign(animation(), {
    ends() {
      throw new Error('takeout already released');
    },
  });
  exit.end();
  const take = animation();
  const g = await loaded(
    {
      take: () => take.replay(),
      takeout: () => exit,
      update: () => ({}),
      async prepare(data) {
        if (data.text === 'B') throw new UnsupportedError('no B');
      },
    },
    frame
  );
  const first = g.playAction({});
  await flush();
  take.end();
  await first;
  const change = g.updateAction({ data: { text: 'B' } });
  const stop = g.stopAction({});
  const play = g.playAction({});
  // The refusal reaches the queue in a frame. The stop's build must
  // wait for the window to close, then hands over in the build itself.
  let close!: () => void;
  frame.open = new Promise<void>((resolve) => {
    close = resolve;
  });
  expect(await change).toMatchObject({ statusCode: 400 });
  frame.open = undefined;
  close();
  await flush();
  take.end();
  expect(await stop).toEqual({ statusCode: 200 });
  expect(await play).toMatchObject({ statusCode: 200 });
});

test('a throw in the handover callback is reported', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  const error = new Error('handover failed');
  vi.spyOn(WaitingQueue.prototype, 'handover').mockImplementationOnce(() => {
    throw error;
  });
  const take = animation();
  const g = await loaded({ take: () => take });
  const play = g.playAction({});
  await flush();
  take.end();
  await play;
  expect(report).toHaveBeenCalledWith(error);
});
