import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { GraphicController, type Animator } from '../src/controller.ts';
import { UnsupportedError, type ReturnPayload } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

const load = { renderType: 'realtime', renderCharacteristics: {} } as const;
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const schema = gdd.object({
  text: gdd.singleLine({ default: 'A' }),
  count: gdd.integer({ default: 0 }),
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

// Plain handles. The test chooses when each animation ends and when the
// hold expires. No timer or frame clock decides the order of the calls.
function make(
  options: {
    whileAnimating?: 'wait' | 'supersede' | 'default';
    plain?: boolean;
    endless?: string;
    hold?: boolean;
    refuseExit?: string;
    onAsk?: () => void;
    onBuild?: (name: string) => void;
    failFinish?: string;
    endBeforeThrow?: boolean;
    logReset?: boolean;
    endOnCancel?: boolean;
    failEnds?: string;
    prepare?: (text: string, signal: AbortSignal) => unknown;
    loop?: boolean;
  } = {}
) {
  const descriptor = defineGraphic({
    id: 'wait',
    name: 'Wait',
    schema,
    stepCount: options.hold ? 0 : 3,
    customActions: [{ id: 'flash', name: 'Flash', schema: null }],
  });
  const host = document.body.appendChild(document.createElement('div'));
  const log: string[] = [];
  const finishes: string[] = [];
  const handles: { name: string; end(): void }[] = [];
  let now = 10;
  const deadlines = new Map<number, () => void>();
  const animator = (): Animator<AnimationHandle> => ({
    toHandle: (handle) => handle,
    async after(first, next) {
      if (typeof first === 'number') {
        return new Promise((resolve) =>
          deadlines.set(first, () => resolve(next(first)))
        );
      }
      if (first) await first.finished;
      return next(now);
    },
  });
  function animation(name: string): AnimationHandle {
    log.push(name);
    options.onBuild?.(name);
    let end!: () => void;
    const finished = new Promise<void>((resolve) => (end = resolve));
    handles.push({ name, end });
    return {
      finished,
      finish() {
        finishes.push(name);
        if (name === options.failFinish) {
          if (options.endBeforeThrow) end();
          throw new Error('finish failed');
        }
        end();
      },
      cancel: options.endOnCancel ? end : undefined,
      ends() {
        if (name === options.failEnds) throw new Error('ends failed');
        return name !== options.endless;
      },
    };
  }
  const { whileAnimating = 'wait' } = options;
  const controller = new GraphicController<typeof descriptor, AnimationHandle>(
    host,
    descriptor,
    {
      url: 'https://x/w.mjs',
      ...(whileAnimating === 'default' ? {} : { whileAnimating }),
      animator: options.plain ? undefined : animator,
      setup(g) {
        return {
          prepare(data, signal) {
            log.push('prepare ' + data.text);
            return options.prepare?.(data.text, signal);
          },
          render(data) {
            log.push('render ' + data.text);
            if (data.text === 'bad') throw new UnsupportedError('bad render');
          },
          take: (_, data) => animation('take ' + data.text),
          step: (to, from) => animation('step ' + from + '-' + to),
          takeout(data) {
            if (data.text === options.refuseExit) {
              log.push('refuse exit ' + data.text);
              throw new UnsupportedError('no exit');
            }
            return animation('exit ' + data.text);
          },
          hold: () => 1000,
          whileOnAir: () => (options.loop ? animation('loop') : undefined),
          actions: { flash: () => animation('flash') },
          update(prev, next) {
            log.push('ask ' + prev.text + '-' + next.text + ' ' + next.count);
            options.onAsk?.();
            g.setResult(next.text);
            if (next.text === 'X')
              throw new UnsupportedError('no X', 400, 'refused');
            if (next.text === 'fail') throw new Error('failed');
            return {
              out: () => animation('out ' + next.text),
              in: () => animation('in ' + next.text),
            };
          },
          reset() {
            if (options.logReset) log.push('reset');
          },
          recover: () => void log.push('recover'),
        };
      },
    }
  );
  const end = async (name: string, at?: number) => {
    await flush();
    now = at ?? now + 1;
    const handle = handles.find((h) => h.name === name);
    expect(handle, log.join(', ')).toBeDefined();
    handles.splice(handles.indexOf(handle!), 1);
    handle!.end();
    await flush();
  };
  const deadline = () => {
    now = 1510;
    expect(deadlines.has(now)).toBe(true);
    deadlines.get(now)!();
  };
  return {
    controller,
    log,
    finishes,
    end,
    deadline,
    at: (ms: number) => {
      now = ms;
    },
    play: () => controller.playAction({}),
    stop: (skipAnimation = false) => controller.stopAction({ skipAnimation }),
    update: (text: string, extras: object = {}, skipAnimation = false) =>
      controller.updateAction(
        Object.freeze({ data: { text, ...extras }, skipAnimation })
      ),
  };
}

async function loaded(options?: Parameters<typeof make>[0]) {
  const f = make(options);
  expect(await f.controller.load(load)).toMatchObject({ statusCode: 200 });
  f.log.length = 0;
  return f;
}

test('whileAnimating is validated at construction and wait needs after() at load', async () => {
  for (const whileAnimating of [null, false, 'later']) {
    // @ts-expect-error Invalid values can still come from JavaScript.
    expect(() => make({ whileAnimating })).toThrow(/whileAnimating/);
  }
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { controller } = make({ plain: true });
  expect(await controller.load(load)).toMatchObject({
    statusCode: 500,
    statusMessage: expect.stringMatching(/whileAnimating.*after/),
  });
  expect(errors.mock.calls[0]?.[0]).toBeInstanceOf(Error);
  await loaded({ plain: true, whileAnimating: 'supersede' });
});

describe('the waiting queue', () => {
  test('a waiting play keeps its own result after retrying the data of a refused render', async () => {
    let retrying = false;
    const f = await loaded({
      whileAnimating: 'wait',
      prepare(text, signal) {
        if (retrying && text === 'A') f.controller.setResult('retry', signal);
      },
      onBuild(name) {
        if (retrying && name === 'take A') f.controller.setResult('play');
      },
    });
    const first = f.play();
    const refused = f.update('bad');
    const next = f.play();
    await f.end('take A', 510);
    retrying = true;
    await f.end('out bad', 710);
    await f.end('take A', 1210);
    expect(await first).not.toHaveProperty('result');
    expect(await refused).toMatchObject({ statusCode: 400 });
    expect(f.log.slice(-3)).toEqual(['prepare A', 'render A', 'take A']);
    expect(await next).toMatchObject({ statusCode: 200, result: 'play' });
  });

  test('a waiting stop observes an early finish failure without trying to finish the take twice', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = await loaded({
      whileAnimating: 'wait',
      endless: 'take A',
      failFinish: 'take A',
      // Give recovery its own cancel so it needn't fall back to finish.
      endOnCancel: true,
    });
    const play = f.play();
    const stop = f.stop();
    expect(await play).toMatchObject({
      statusCode: 500,
      statusMessage: 'finish failed',
    });
    expect(await stop).toEqual({ statusCode: 200 });
    expect(f.finishes).toEqual(['take A']);
  });

  test('one turn and one preparation, separate problems, shared result, then the stop', async () => {
    const { controller, play, update, stop, log, end, finishes, at } =
      await loaded();
    const answers: string[] = [];
    function watch(name: string, p: Promise<ReturnPayload>) {
      return p.then((answer) => {
        answers.push(name);
        return answer;
      });
    }
    const p = watch('play', play());
    await flush();
    at(310);
    const b = watch('B', update('X', { count: '7', typo: 1 }));
    const c = watch('C', update('C', { count: 'wrong' }));
    const s = watch('stop', stop());
    await flush();
    expect(log).toEqual(['take A']);
    expect(answers).toEqual([]);
    expect(controller.data.text).toBe('A');
    await end('take A');
    expect(await p).toEqual({ statusCode: 200, currentStep: 0 });
    expect(answers).toEqual(['play']);
    expect(log).toEqual(['take A', 'ask A-C 7', 'out C', 'prepare C']);
    await end('out C');
    expect(answers).toEqual(['play']);
    await end('in C');
    expect(answers).toEqual(['play', 'B', 'C']);
    expect(await b).toEqual({
      statusCode: 200,
      statusMessage: 'typo: unknown, ignored',
      result: 'C',
    });
    expect(await c).toEqual({
      statusCode: 200,
      statusMessage: expect.stringMatching(/count.*kept 7/),
      result: 'C',
    });
    expect(log.slice(-3)).toEqual(['render C', 'in C', 'exit C']);
    await end('exit C');
    expect(await s).toEqual({ statusCode: 200 });
    expect(answers.at(-1)).toBe('stop');
    expect(finishes).toEqual([]);
  });

  test('stop before update renders off air and an on-air loop never holds the stop', async () => {
    const { play, stop, update, end, log, controller } = await loaded({
      loop: true,
    });
    const calls = [play(), stop(), update('B')];
    await end('take A');
    await end('exit A');
    await Promise.all(calls);
    expect(log).toEqual(['take A', 'loop', 'exit A', 'prepare B', 'render B']);
    expect(controller.onAir).toBe(false);
  });

  test('plays keep their steps, custom actions separate updates, bad ids answer at the call', async () => {
    const { play, update, end, controller, log } = await loaded();
    const plays = [play(), play(), play()];
    const b = update('B');
    const custom = controller.customAction({ id: 'flash', payload: null });
    const c = update('C');
    expect(
      (await controller.customAction({ id: 'missing', payload: null }))
        .statusCode
    ).toBe(400);
    for (const name of [
      'take A',
      'step 0-1',
      'step 1-2',
      'out B',
      'in B',
      'flash',
      'out C',
      'in C',
    ])
      await end(name);
    expect((await Promise.all(plays)).map((p) => p.currentStep)).toEqual([
      0, 1, 2,
    ]);
    await Promise.all([b, custom, c]);
    expect(log.filter((s) => s.startsWith('ask'))).toEqual([
      'ask A-B 0',
      'ask B-C 0',
    ]);
  });

  test('one refusal at the turn answers the group, leaving the old data for the stop', async () => {
    const { play, update, stop, log, end } = await loaded();
    const p = play();
    const updates = [update('B'), update('X')];
    const s = stop();
    await flush();
    expect(log).toEqual(['take A']);
    await end('take A');
    const refusal = {
      statusCode: 400,
      statusMessage: 'no X',
      result: 'refused',
    };
    expect(await Promise.all(updates)).toEqual([refusal, refusal]);
    expect(log).toEqual(['take A', 'ask A-X 0', 'exit A']);
    await end('exit A');
    await Promise.all([p, s]);
  });

  test.each(['bad', 'fail'])(
    'after %s the next play starts from recovery',
    async (text) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { play, update, log, end, controller } = await loaded();
      const p = play();
      const updates = [update('B'), update(text)];
      const again = play();
      await end('take A');
      if (text === 'bad') await end('out bad');
      const code = text === 'bad' ? 400 : 500;
      expect((await Promise.all(updates)).map((p) => p.statusCode)).toEqual([
        code,
        code,
      ]);
      if (text === 'fail') expect(log).toContain('recover');
      expect(log.slice(-3)).toEqual(['prepare A', 'render A', 'take A']);
      await end('take A');
      await Promise.all([p, again]);
      expect(controller.data.text).toBe('A');
    }
  );

  test.each([undefined, 'take A'])(
    'skip drains the merged update and stop in order before its own update (endless %s)',
    async (endless) => {
      const { play, update, stop, log, finishes, controller, at } =
        await loaded({ endless });
      const calls: Promise<ReturnPayload>[] = [
        play(),
        update('B'),
        update('C'),
        stop(),
      ];
      at(450);
      calls.push(update('D', {}, true));
      expect((await Promise.all(calls)).map((p) => p.statusCode)).toEqual([
        200, 200, 200, 200, 200,
      ]);
      expect(log).toEqual([
        'take A',
        'ask A-C 0',
        'out C',
        'render C',
        'in C',
        'exit C',
        'prepare D',
        'render D',
      ]);
      expect(finishes).toEqual(['take A', 'out C', 'in C', 'exit C']);
      expect(controller.data.text).toBe('D');
    }
  );

  test.each(['X', 'B'])(
    'an update at the skip time stays separate from the waiting update to %s',
    async (first) => {
      const f = await loaded();
      const p = f.play();
      await flush();
      f.at(310);
      const b = f.update(first);
      f.at(450);
      const c = f.update('C');
      const s = f.stop(true);
      // The turn can drain later. The skip still sets its start at 450.
      f.at(470);
      const answers = await Promise.all([p, b, c, s]);
      expect(answers.map((r) => r.statusCode)).toEqual([
        200,
        first === 'X' ? 400 : 200,
        200,
        200,
      ]);
      expect(f.log.filter((s) => s.startsWith('ask'))).toEqual(
        first === 'X' ? ['ask A-X 0', 'ask A-C 0'] : ['ask A-B 0', 'ask B-C 0']
      );
      expect(f.log.at(-1)).toBe('exit C');
    }
  );

  test('an update at the end of a take waits behind the group starting there', async () => {
    const f = await loaded();
    const p = f.play();
    f.at(310);
    const x = f.update('X');
    f.at(510);
    const c = f.update('C');
    await f.end('take A', 510);
    expect(f.log.filter((s) => s.startsWith('ask'))).toEqual([
      'ask A-X 0',
      'ask A-C 0',
    ]);
    await f.end('out C');
    await f.end('in C');
    expect((await Promise.all([p, x, c])).map((r) => r.statusCode)).toEqual([
      200, 400, 200,
    ]);
  });

  test('skip aborts a slow prepare and finishes both halves before stopping', async () => {
    let signal: AbortSignal | undefined;
    const f = await loaded({
      prepare(text, preparing) {
        if (text !== 'B') return;
        signal = preparing;
        return new Promise(() => {});
      },
    });
    const p = f.play();
    await f.end('take A');
    const b = f.update('B');
    await flush();
    expect(signal?.aborted).toBe(false);
    const stopped = f.stop(true);
    await Promise.all([p, b, stopped]);
    expect(signal?.aborted).toBe(true);
    expect(f.finishes).toEqual(['out B', 'in B', 'exit B']);
  });

  test('dispose drops every waiting call without hooks or data', async () => {
    const { play, update, stop, log, controller } = await loaded();
    const p = play();
    const calls = [update('B'), update('C'), stop(), play()];
    await flush();
    await controller.dispose();
    await p;
    for (const result of await Promise.all(calls))
      expect(result).toMatchObject({
        statusCode: 409,
        statusMessage: 'Disposed',
      });
    expect(log).toEqual(['take A']);
    expect(controller.data.text).toBe('A');
  });

  test('dispose aborts a prepare that ignores its signal and cancels what waits', async () => {
    let preparing: AbortSignal | undefined;
    const { play, update, stop, end, controller, log } = await loaded({
      prepare(text, signal) {
        if (text !== 'B') return;
        preparing = signal;
        return new Promise(() => {});
      },
    });
    const p = play();
    await end('take A');
    await p;
    const b = update('B');
    const calls = [stop(), update('C')];
    await flush();
    expect(preparing?.aborted).toBe(false);
    await controller.dispose();
    expect(preparing?.aborted).toBe(true);
    await b;
    expect((await Promise.all(calls)).map((p) => p.statusCode)).toEqual([
      409, 409,
    ]);
    expect(log).not.toContain('render C');
  });
});

describe('the take-out queued at the deadline', () => {
  async function held(refuseExit?: string) {
    const f = await loaded({ hold: true, refuseExit });
    const p = f.play();
    await f.end('take A', 510);
    await p;
    f.log.length = 0;
    return f;
  }

  test('the deadline follows earlier updates and separates later ones', async () => {
    const { update, deadline, end, log, controller } = await held();
    const calls = [update('B'), update('C')];
    deadline();
    calls.push(update('D'));
    for (const name of ['out B', 'in B', 'out C', 'in C', 'exit C'])
      await end(name);
    await Promise.all(calls);
    expect(log.slice(-3)).toEqual(['exit C', 'prepare D', 'render D']);
    expect(controller.onAir).toBe(false);
  });

  test.each(['play', 'stop'] as const)(
    'a %s ahead of the deadline removes the barrier',
    async (move) => {
      const f = await held();
      const calls = [f.update('B'), f[move](), f.update('C')];
      f.deadline();
      calls.push(f.update('D'));
      for (const name of ['out B', 'in B', 'exit B']) await f.end(name);
      if (move === 'play') {
        for (const name of ['take B', 'out D', 'in D']) await f.end(name);
      }
      await Promise.all(calls);
      expect(f.log).not.toContain('prepare C');
      expect(f.log.filter((name) => name.startsWith('exit'))).toEqual([
        'exit B',
      ]);
      expect(f.controller.data.text).toBe('D');
    }
  );

  test.each(['play', 'stop'] as const)(
    'a refused %s puts the deadline back between updates',
    async (move) => {
      const f = await held('B');
      const calls = [f.update('B'), f[move](), f.update('C')];
      f.deadline();
      calls.push(f.update('D'));
      for (const name of ['out B', 'in B', 'out C', 'in C', 'exit C'])
        await f.end(name);
      expect((await Promise.all(calls)).map((r) => r.statusCode)).toEqual([
        200, 400, 200, 200,
      ]);
      expect(f.log.slice(-3)).toEqual(['exit C', 'prepare D', 'render D']);
      expect(f.controller.onAir).toBe(false);
    }
  );

  test('a refused play and the refused queued take-out are each tried once', async () => {
    const f = await held('B');
    const calls = [f.update('B'), f.play()];
    f.deadline();
    calls.push(f.update('D'));
    for (const name of ['out B', 'in B', 'out D', 'in D']) await f.end(name);
    await Promise.all(calls);
    expect(f.log.filter((s) => s.includes('exit'))).toEqual([
      'refuse exit B',
      'refuse exit B',
    ]);
    expect(f.controller.onAir).toBe(true);
  });
});

describe('a throwing finish in the default queue', () => {
  test.each([
    ['out B', 'never'],
    ['out B', 'late'],
    ['exit A', 'never'],
    ['exit A', 'late'],
    ['skipped exit A', 'late'],
  ])('%s fails even if completion comes %s', async (name, completion) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const skip = name === 'skipped exit A';
    const handle = skip ? 'exit A' : name;
    const f = await loaded({
      whileAnimating: 'default',
      failFinish: handle,
      endBeforeThrow: completion === 'before the throw',
      logReset: true,
    });
    const play = f.play();
    await f.end('take A');
    await play;
    const cut = name === 'out B' ? f.update('B') : f.stop(skip);
    await flush();
    expect(f.log).toContain(handle);
    const next = f.update('C');

    // Neither answer depends on the animator delivering the end.
    const answers = Promise.all([cut, next]);
    expect(await Promise.race([answers, flush()])).toMatchObject([
      { statusCode: 500, statusMessage: 'finish failed' },
      { statusCode: 200 },
    ]);
    expect(f.log).toContain('recover');
    expect(f.log.at(-1)).toBe('render C');
    expect(f.controller.data.text).toBe('C');
    expect(f.controller.onAir).toBe(false);

    // No second half or takeout reset over the successor's render.
    if (completion === 'late') {
      const before = [...f.log];
      await f.end(handle);
      expect(f.log).toEqual(before);
    }
    await f.controller.dispose();
  });

  test('an automatic takeout can fail after starting outside the queue', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = await loaded({
      whileAnimating: 'default',
      hold: true,
      failFinish: 'exit A',
      logReset: true,
    });
    const play = f.play();
    await f.end('take A', 510);
    await play;
    f.deadline();
    await flush();
    expect(f.log).toContain('exit A');
    expect(await Promise.race([f.update('C'), flush()])).toMatchObject({
      statusCode: 200,
    });
    expect(f.log).toContain('recover');
    const before = [...f.log];
    await f.end('exit A');
    expect(f.log).toEqual(before);
    await f.controller.dispose();
  });

  // finished resolved first, so the cut ended as cuts do, as on a plain
  // handle: no 500, no recovery.
  test.each(['out B', 'exit A'])(
    '%s ends normally when completion comes before the throw',
    async (handle) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const f = await loaded({
        whileAnimating: 'default',
        failFinish: handle,
        endBeforeThrow: true,
        logReset: true,
      });
      const play = f.play();
      await f.end('take A');
      await play;
      const cut = handle === 'out B' ? f.update('B') : f.stop();
      await flush();
      expect(f.log).toContain(handle);
      const next = f.update('C');
      for (const h of ['in B', 'out C', 'in C', 'exit A', 'out B']) {
        try {
          await f.end(h);
        } catch {
          // Not built.
        }
      }
      const answers = await Promise.all([cut, next]);
      expect(answers.map((a) => a?.statusCode)).toEqual([200, 200]);
      expect(f.log).not.toContain('recover');
      // The second half, or the reset after the takeout, as after any cut.
      expect(f.log).toContain(handle === 'out B' ? 'in B' : 'reset');
      expect(f.controller.data.text).toBe('C');
      await f.controller.dispose();
    }
  );
});

describe('late completion after a failure', () => {
  test('cancelling a failed handle can deliver its completion before recovery', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = await loaded({ failFinish: 'out B', endOnCancel: true });
    const play = f.play();
    await f.end('take A');
    await play;
    const b = f.update('B');
    await flush();
    const stop = f.stop(true);
    expect((await b).statusCode).toBe(500);
    expect((await stop).statusCode).toBe(200);
    expect(f.log).toContain('recover');
    expect(f.log).not.toContain('render B');
    await f.controller.dispose();
  });

  test('a takeout can fail after registering its reset but before playing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = await loaded({ failEnds: 'exit A', logReset: true });
    const play = f.play();
    await f.end('take A');
    await play;
    expect(await f.stop()).toMatchObject({
      statusCode: 500,
      statusMessage: 'ends failed',
    });
    expect(f.log).toContain('recover');
    const before = [...f.log];
    await f.end('exit A');
    expect(f.log).toEqual(before);
    await f.controller.dispose();
  });

  test.each(['finite', 'endless'])(
    'a failed %s first half cannot render over a later update',
    async (duration) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const f = await loaded({
        failFinish: 'out B',
        endless: duration === 'endless' ? 'out B' : undefined,
      });
      const play = f.play();
      await f.end('take A');
      await play;
      const b = f.update('B');
      await flush();
      // C itself cuts an endless first half. A finite one needs a skip.
      const stop = duration === 'finite' ? f.stop(true) : undefined;
      const c = f.update('C');
      expect(await b).toMatchObject({
        statusCode: 500,
        statusMessage: 'finish failed',
      });
      if (stop) expect((await stop).statusCode).toBe(200);
      expect((await c).statusCode).toBe(200);
      expect(f.log).toContain('recover');
      expect(f.controller.data.text).toBe('C');

      const before = [...f.log];
      await f.end('out B');
      expect(f.log).toEqual(before);
      await f.controller.dispose();
    }
  );

  test.each(['stop', 'replay'])(
    'a failed %s cannot reset or take again after its successor',
    async (action) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const f = await loaded({
        hold: action === 'replay',
        failFinish: 'exit A',
        logReset: true,
      });
      const play = f.play();
      await f.end('take A');
      await play;
      const exit = action === 'stop' ? f.stop() : f.play();
      await flush();
      const stop = f.stop(true);
      const update = action === 'replay' ? f.update('C') : undefined;
      expect(await exit).toMatchObject({
        statusCode: 500,
        statusMessage: 'finish failed',
      });
      expect((await stop).statusCode).toBe(200);
      expect(f.log).toContain('recover');
      if (update) {
        expect((await update).statusCode).toBe(200);
        expect(f.controller.data.text).toBe('C');
      } else {
        const next = f.play();
        await f.end('take A');
        expect((await next).statusCode).toBe(200);
        expect(f.controller.onAir).toBe(true);
      }

      const before = [...f.log];
      await f.end('exit A');
      expect(f.log).toEqual(before);
      await f.controller.dispose();
    }
  );
});

describe('cutting the whole action when its handle never ends', () => {
  test('a refused update at the build time leaves the endless take playing until a stop', async () => {
    const { play, update, stop, end, finishes } = await loaded({
      endless: 'take A',
    });
    const p = play();
    await flush();
    expect((await update('X')).statusCode).toBe(400);
    expect(finishes).toEqual([]);
    const s = stop();
    await end('exit A');
    await Promise.all([p, s]);
    expect(finishes).toEqual(['take A']);
  });

  test('dispose answers a turn already accepted at the endless cut', async () => {
    const f = await loaded({ endless: 'take A' });
    const p = f.play();
    await flush();
    const b = f.update('B');
    expect(f.finishes).toEqual(['take A']);
    await f.controller.dispose();
    expect(await b).toMatchObject({
      statusCode: 409,
      statusMessage: 'Disposed',
    });
    await p;
    expect(f.log).toEqual(['take A', 'ask A-B 0']);
    expect(f.controller.data.text).toBe('A');
  });

  test('a finish that throws before the play awaits its handle fails the play and answers the stop', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let stop: Promise<ReturnPayload> | undefined;
    const f = await loaded({
      endless: 'take A',
      failFinish: 'take A',
      onBuild: () =>
        queueMicrotask(() => {
          stop = f.stop();
        }),
    });
    const p = f.play();
    await flush();
    expect(await stop).toEqual({ statusCode: 200 });
    expect(await p).toMatchObject({
      statusCode: 500,
      statusMessage: 'finish failed',
    });
    expect(f.log).toContain('recover');
  });

  test.each(['exit A', 'out B'])(
    'a failed finish of %s does not wait forever for after()',
    async (name) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const f = await loaded({ endless: name, failFinish: name });
      const p = f.play();
      await f.end('take A');
      const action = name === 'exit A' ? f.stop() : f.update('B');
      await flush();
      const stop = f.stop();
      expect(await action).toMatchObject({
        statusCode: 500,
        statusMessage: 'finish failed',
      });
      expect(await stop).toEqual({ statusCode: 200 });
      await p;
    }
  );

  test.each(['B', 'X'])(
    'an update to %s behind an endless stop runs off air without an ask',
    async (text) => {
      const f = await loaded({ endless: 'exit A' });
      const calls = [f.play(), f.stop(), f.update(text)];
      await f.end('take A', 510);
      expect(f.finishes).toEqual(['exit A']);
      expect((await Promise.all(calls)).map((r) => r.statusCode)).toEqual([
        200, 200, 200,
      ]);
      expect(f.log).toEqual([
        'take A',
        'exit A',
        'prepare ' + text,
        'render ' + text,
      ]);
      expect(f.controller.onAir).toBe(false);
    }
  );

  test('a stop cuts the endless replay take without finishing its ended takeout again', async () => {
    const f = await loaded({ hold: true, endless: 'take B' });
    const calls = [f.play(), f.update('B'), f.play(), f.stop()];
    for (const name of ['take A', 'out B', 'in B', 'exit B']) await f.end(name);
    expect(f.finishes).toEqual(['take B']);
    await f.end('exit B');
    expect((await Promise.all(calls)).map((r) => r.statusCode)).toEqual([
      200, 200, 200, 200,
    ]);
  });

  test('dispose during the early ask also answers the group being decided', async () => {
    let disposing: Promise<ReturnPayload> | undefined;
    const f = await loaded({
      endless: 'take A',
      onAsk: () => {
        disposing = f.controller.dispose();
      },
    });
    const p = f.play();
    await flush();
    const result = await f.update('C');
    expect(result).toMatchObject({ statusCode: 409 });
    await Promise.all([p, disposing]);
    expect(f.controller.data.text).toBe('A');
    expect(f.log).not.toContain('prepare C');
  });

  test('a skipping update refused at the endless start also cuts nothing', async () => {
    const f = await loaded({ endless: 'take A' });
    const p = f.play();
    await flush();
    expect((await f.update('X', {}, true)).statusCode).toBe(400);
    expect(f.finishes).toEqual([]);
    const s = f.stop();
    await f.end('exit A');
    await Promise.all([p, s]);
  });

  test('a refused update leaves an endless first half playing, then a stop cuts both halves', async () => {
    let atBuild: string[] = [];
    const { play, update, stop, end, finishes, log } = await loaded({
      endless: 'out B',
      onBuild(name) {
        if (name === 'in B')
          queueMicrotask(() => {
            atBuild = [...finishes];
          });
      },
    });
    const p = play();
    await end('take A');
    const b = update('B');
    await flush();
    expect((await update('X')).statusCode).toBe(400);
    expect(finishes).toEqual([]);
    const s = stop();
    await end('exit B');
    await Promise.all([p, b, s]);
    expect(log.slice(-3)).toEqual(['render B', 'in B', 'exit B']);
    expect(atBuild).toEqual(['out B', 'in B']);
    expect(finishes).toEqual(['out B', 'in B']);
  });

  async function duringOut() {
    const f = await loaded({ endless: 'in B' });
    const p = f.play();
    await f.end('take A', 510);
    await p;
    const b = f.update('B');
    await flush();
    return { ...f, b };
  }

  test('two waiting patches get one decision on merged data before the endless cut', async () => {
    const { update, end, log, finishes, b } = await duringOut();
    const calls = [update('X', { count: 7 }), update('C')];
    await end('out B', 810);
    expect(finishes).toEqual(['in B']);
    expect(log).not.toContain('ask B-X 7');
    expect(log.find((s) => s.startsWith('ask B-'))).toBe('ask B-C 7');
    await end('out C');
    await end('in C');
    expect((await Promise.all([b, ...calls])).map((r) => r.statusCode)).toEqual(
      [200, 200, 200]
    );
    expect(log.filter((s) => s === 'prepare C')).toHaveLength(1);
  });

  test.each([true, false])(
    'a refused group leaves the endless in for a stop (already waiting %s)',
    async (waiting) => {
      const { update, stop, end, b, finishes, log } = await duringOut();
      const calls = [update('C'), update('X')];
      const queued = waiting ? stop() : undefined;
      await end('out B', 810);
      expect((await Promise.all(calls)).map((r) => r.statusCode)).toEqual([
        400, 400,
      ]);
      expect(log).not.toContain('prepare C');
      expect(finishes).toEqual(waiting ? ['in B'] : []);
      const s = queued ?? stop();
      await end('exit B');
      await Promise.all([b, s]);
      expect(finishes).toEqual(['in B']);
    }
  );
});
