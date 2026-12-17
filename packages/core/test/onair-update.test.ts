import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { InPlaceUpdate } from '../src/protocol.ts';
import { ografElement } from '../src/create.ts';
import type { OgrafElementConstructor, OgrafGraphic } from '../src/element.ts';
import { UnsupportedError } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

/**
 * Item 43: an in-place update's result keeps the loop (`whileOnAir:
 * 'keep'`) or adds its own animation (`onAir()`), which a later update
 * doesn't cut and which goes with the loop when the graphic leaves the air.
 */

const schema = gdd.object({ text: gdd.singleLine({ default: 'Hello' }) });
const load = { renderType: 'realtime', renderCharacteristics: {} } as const;

let count = 0;
function create<D extends Parameters<typeof ografElement>[0]>(
  Element: OgrafElementConstructor<D>
): OgrafGraphic<D> {
  const tag = `onair-update-${++count}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<D>;
  document.body.append(element);
  return element;
}

/** A handle that logs what is done to it, and ends or fails on request. */
interface Logged extends AnimationHandle {
  name: string;
  end: () => void;
  fail: (error: unknown) => void;
}
const logged = (
  name: string,
  log: string[],
  holds?: () => boolean,
  ends?: () => boolean
): Logged => {
  let end!: () => void;
  let fail!: (error: unknown) => void;
  const finished = new Promise<void>((resolve, reject) => {
    end = resolve;
    fail = reject;
  });
  // A rejection nobody waits for is not unhandled.
  finished.catch(() => undefined);
  return {
    name,
    finished,
    finish() {
      log.push(`finish ${name}`);
      end();
    },
    cancel() {
      log.push(`cancel ${name}`);
      end();
    },
    ...(holds && { holds }),
    ...(ends && { ends }),
    end,
    fail,
  };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/**
 * A graphic whose update() answers what `answer(text)` gives, with logged
 * handles: `loop N` for the N-th whileOnAir(), `own <text>` for an
 * update's onAir(), `in <text>` for its in(). Its handles end on `end()`.
 */
function graphicWith(
  id: string,
  answer: (
    text: string,
    log: string[]
  ) => Partial<InPlaceUpdate<AnimationHandle>> | undefined,
  holds?: (name: string) => boolean,
  ends?: (name: string) => boolean
) {
  const descriptor = defineGraphic({ id, name: id, schema });
  const log: string[] = [];
  const handles = new Map<string, Logged>();
  const make = (name: string) => {
    const h = logged(
      name,
      log,
      holds && (() => holds(name)),
      ends && (() => ends(name))
    );
    handles.set(name, h);
    return h;
  };
  let loops = 0;
  const element = create(
    ografElement(descriptor, {
      url: 'https://x/o.mjs',
      setup: () => ({
        take: () => void log.push('take'),
        takeout: () => void log.push('takeout'),
        update: (_prev, next) => {
          const a = answer(next.text, log);
          if (!a) return undefined;
          return {
            ...a,
            in: () => {
              log.push(`in ${next.text}`);
              return make(`in ${next.text}`);
            },
            ...(a.onAir && {
              onAir: () => {
                log.push(`onAir ${next.text}`);
                a.onAir!();
                return make(`own ${next.text}`);
              },
            }),
          };
        },
        whileOnAir: () => {
          log.push('whileOnAir');
          return make(`loop ${++loops}`);
        },
        recover: () => void log.push('recover'),
      }),
    })
  );
  return { element, log, handles };
}

/** Text starting with K keeps the loop; every update has an onAir(). */
const keepsOnK = (text: string): Partial<InPlaceUpdate<AnimationHandle>> => ({
  whileOnAir: text.startsWith('K') ? 'keep' : 'restart',
  onAir: () => undefined,
});

describe("whileOnAir: 'keep'", () => {
  test('a keeping update leaves the loop running and does not call whileOnAir(); a restarting one does', async () => {
    const { element, log, handles } = graphicWith('keep-1', (text) => ({
      whileOnAir: text.startsWith('K') ? 'keep' : undefined,
    }));
    await element.load(load);
    await element.playAction({});
    for (const text of ['K1', 'K2']) {
      const updating = element.updateAction({ data: { text } });
      handles.get(`in ${text}`)?.end();
      await settle();
      handles.get(`in ${text}`)!.end();
      expect(await updating).toEqual({ statusCode: 200 });
    }
    const restarting = element.updateAction({ data: { text: 'R' } });
    await settle();
    handles.get('in R')!.end();
    expect(await restarting).toEqual({ statusCode: 200 });
    expect(log).toEqual([
      'take',
      'whileOnAir',
      'in K1',
      'in K2',
      'cancel loop 1',
      'whileOnAir',
      'in R',
    ]);
  });
});

test("whileOnAir: 'stop' cancels only the loop, before onAir() and in(), without calling the hook", async () => {
  const { element, log } = graphicWith('stop-loop', (text) => ({
    whileOnAir: text === 'stop' ? 'stop' : 'keep',
    onAir: () => undefined,
  }));
  await element.load(load);
  await element.playAction({});
  for (const text of ['first', 'stop', 'keep']) {
    expect(
      await element.updateAction({ data: { text }, skipAnimation: true })
    ).toEqual({ statusCode: 200 });
  }
  expect(await element.stopAction({})).toEqual({ statusCode: 200 });
  expect(log).toEqual([
    'take',
    'whileOnAir',
    'onAir first',
    'in first',
    'finish in first',
    'cancel loop 1',
    'onAir stop',
    'in stop',
    'finish in stop',
    'onAir keep',
    'in keep',
    'finish in keep',
    'takeout',
    'cancel own first',
    'cancel own stop',
    'cancel own keep',
  ]);
});

describe('onAir()', () => {
  test('built after the loop and before in(); no later update cuts it, keeping or restarting; let go of with the loop at the takeout’s end', async () => {
    const { element, log, handles } = graphicWith('own-1', keepsOnK);
    await element.load(load);
    await element.playAction({});
    for (const text of ['K1', 'R2', 'K3']) {
      const updating = element.updateAction({ data: { text } });
      await settle();
      handles.get(`in ${text}`)!.end();
      expect(await updating).toEqual({ statusCode: 200 });
    }
    expect(await element.stopAction({})).toEqual({ statusCode: 200 });
    expect(log).toEqual([
      'take',
      'whileOnAir',
      'onAir K1',
      'in K1',
      // The restart lets go of the hook's loop only.
      'cancel loop 1',
      'whileOnAir',
      'onAir R2',
      'in R2',
      'onAir K3',
      'in K3',
      'takeout',
      'cancel loop 2',
      'cancel own K1',
      'cancel own R2',
      'cancel own K3',
    ]);
  });

  test('not waited for: the update answers when in() ends', async () => {
    const { element, handles } = graphicWith('own-2', keepsOnK);
    await element.load(load);
    await element.playAction({});
    const updating = element.updateAction({ data: { text: 'K1' } });
    await settle();
    handles.get('in K1')!.end();
    expect(await updating).toEqual({ statusCode: 200 });
    // Built, and still running: its promise has not settled.
    const own = handles.get('own K1')!;
    let settled = false;
    void own.finished.then(() => (settled = true));
    await settle();
    expect(settled).toBe(false);
  });

  test('skipAnimation finishes in() and leaves the loop and onAir() running', async () => {
    const { element, log } = graphicWith('own-3', keepsOnK);
    await element.load(load);
    await element.playAction({});
    expect(
      await element.updateAction({
        data: { text: 'K1' },
        skipAnimation: true,
      })
    ).toEqual({ statusCode: 200 });
    expect(log).toEqual([
      'take',
      'whileOnAir',
      'onAir K1',
      'in K1',
      'finish in K1',
    ]);
  });

  // Issue 1, item 149: a skip finishes an onAir() that ends by itself, as
  // it does in(); one that repeats for ever plays on, as does one whose
  // handle can't say (above).
  test('skipAnimation finishes an onAir() whose handle ends(), before in(); not one that never ends', async () => {
    const { element, log } = graphicWith(
      'own-ends',
      keepsOnK,
      undefined,
      (name) => !name.includes('endless')
    );
    await element.load(load);
    await element.playAction({});
    for (const text of ['K1', 'K endless']) {
      expect(
        await element.updateAction({ data: { text }, skipAnimation: true })
      ).toEqual({ statusCode: 200 });
    }
    expect(log).toEqual([
      'take',
      'whileOnAir',
      'onAir K1',
      'in K1',
      'finish own K1',
      'finish in K1',
      'onAir K endless',
      'in K endless',
      'finish in K endless',
    ]);
  });

  test('without a skip, an onAir() that ends() is not finished', async () => {
    const { element, log, handles } = graphicWith(
      'own-ends-2',
      keepsOnK,
      undefined,
      () => true
    );
    await element.load(load);
    await element.playAction({});
    const updating = element.updateAction({ data: { text: 'K1' } });
    await settle();
    handles.get('in K1')!.end();
    expect(await updating).toEqual({ statusCode: 200 });
    expect(log).not.toContain('finish own K1');
  });

  test('let go of at a retake, and by a failure’s recovery', async () => {
    const { element, log, handles } = graphicWith('own-4', (text) =>
      text === 'retake' ? undefined : keepsOnK(text)
    );
    await element.load(load);
    await element.playAction({});
    const updating = element.updateAction({ data: { text: 'K1' } });
    await settle();
    handles.get('in K1')!.end();
    await updating;
    expect(await element.updateAction({ data: { text: 'retake' } })).toEqual({
      statusCode: 200,
    });
    expect(log.slice(4)).toEqual([
      'takeout',
      'cancel loop 1',
      'cancel own K1',
      'take',
      'whileOnAir',
    ]);
  });

  test('one that ended holding nothing is dropped; one that holds, or cannot say, is let go of at the takeout’s end', async () => {
    const { element, log, handles } = graphicWith(
      'own-5',
      keepsOnK,
      (name) => name !== 'own K1'
    );
    await element.load(load);
    await element.playAction({});
    for (const text of ['K1', 'K2']) {
      const updating = element.updateAction({ data: { text } });
      await settle();
      handles.get(`in ${text}`)!.end();
      await updating;
      handles.get(`own ${text}`)!.end();
      await settle();
    }
    await element.stopAction({});
    expect(log.slice(-3)).toEqual([
      'takeout',
      'cancel loop 1',
      'cancel own K2',
    ]);
  });

  test('a cancel() that throws leaves the others let go of too, and fails the action', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, log, handles } = graphicWith('own-9', keepsOnK);
    await element.load(load);
    await element.playAction({});
    for (const text of ['K1', 'K2']) {
      const updating = element.updateAction({ data: { text } });
      await settle();
      handles.get(`in ${text}`)!.end();
      await updating;
    }
    const first = handles.get('own K1')!;
    const cancel = first.cancel!.bind(first);
    first.cancel = () => {
      cancel();
      throw new Error('cancel failed');
    };
    expect(await element.stopAction({})).toMatchObject({
      statusCode: 500,
      statusMessage: 'cancel failed',
    });
    expect(log).toContain('cancel own K2');
    errors.mockRestore();
  });

  test("when the loop's cancel() and an onAir()'s both throw: the loop's error is the action's, the other is logged, and every onAir() is let go of", async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, log, handles } = graphicWith('own-10', keepsOnK);
    await element.load(load);
    await element.playAction({});
    for (const text of ['K1', 'K2']) {
      const updating = element.updateAction({ data: { text } });
      await settle();
      handles.get(`in ${text}`)!.end();
      await updating;
    }
    const throwing = (name: string, message: string) => {
      const handle = handles.get(name)!;
      const cancel = handle.cancel!.bind(handle);
      handle.cancel = () => {
        cancel();
        throw new Error(message);
      };
    };
    throwing('loop 1', 'loop cancel failed');
    throwing('own K1', 'own cancel failed');
    expect(await element.stopAction({})).toMatchObject({
      statusCode: 500,
      statusMessage: 'loop cancel failed',
    });
    expect(log).toEqual(
      expect.arrayContaining([
        'cancel loop 1',
        'cancel own K1',
        'cancel own K2',
      ])
    );
    expect(errors).toHaveBeenCalledWith(new Error('own cancel failed'));
    errors.mockRestore();
  });

  test("when the loop's cancel() throws a refusal, which no recovery follows, the onAir()s are let go of all the same", async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, log, handles } = graphicWith('own-11', keepsOnK);
    await element.load(load);
    await element.playAction({});
    const updating = element.updateAction({ data: { text: 'K1' } });
    await settle();
    handles.get('in K1')!.end();
    await updating;
    const loop = handles.get('loop 1')!;
    const cancel = loop.cancel!.bind(loop);
    loop.cancel = () => {
      cancel();
      throw new UnsupportedError('loop will not stop');
    };
    await element.stopAction({});
    expect(log).not.toContain('recover');
    expect(log).toContain('cancel own K1');
    errors.mockRestore();
  });

  test('a handle without holds() stays until it is let go of', async () => {
    const { element, log, handles } = graphicWith('own-6', keepsOnK);
    await element.load(load);
    await element.playAction({});
    const updating = element.updateAction({ data: { text: 'K1' } });
    await settle();
    handles.get('in K1')!.end();
    await updating;
    handles.get('own K1')!.end();
    await settle();
    await element.stopAction({});
    expect(log.slice(-3)).toEqual([
      'takeout',
      'cancel loop 1',
      'cancel own K1',
    ]);
  });

  test('one whose promise rejects fails as the loop does: recovered off air, reported', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, log, handles } = graphicWith('own-7', keepsOnK);
    await element.load(load);
    await element.playAction({});
    const updating = element.updateAction({ data: { text: 'K1' } });
    await settle();
    handles.get('in K1')!.end();
    await updating;
    handles.get('own K1')!.fail(new Error('own failed'));
    await settle();
    expect(log.slice(-3)).toEqual([
      'cancel loop 1',
      'cancel own K1',
      'recover',
    ]);
    expect(errors).toHaveBeenCalledWith(new Error('own failed'));
    // Off air: a play takes it in again.
    expect(await element.playAction({})).toMatchObject({ statusCode: 200 });
  });

  test('one whose build throws or refuses fails the update (500), recovered', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, log } = graphicWith('own-8', (text) => ({
      whileOnAir: 'keep',
      onAir: () => {
        if (text === 'refuse') throw new UnsupportedError('not now');
        throw new Error('no onAir');
      },
    }));
    await element.load(load);
    await element.playAction({});
    expect(await element.updateAction({ data: { text: 'throw' } })).toEqual({
      statusCode: 500,
      statusMessage: 'no onAir',
    });
    expect(log.slice(-3)).toEqual(['onAir throw', 'cancel loop 1', 'recover']);
    await element.playAction({});
    expect(await element.updateAction({ data: { text: 'refuse' } })).toEqual({
      statusCode: 500,
      statusMessage: 'update().onAir() refused: not now',
    });
    errors.mockRestore();
  });
});

describe('the update result', () => {
  test('an invalid whileOnAir fails the update (500) before out()', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, log } = graphicWith(
      'bad-1',
      () =>
        ({
          whileOnAir: true,
          out: () => void log.push('out'),
        }) as never
    );
    await element.load(load);
    await element.playAction({});
    expect(await element.updateAction({ data: { text: 'B' } })).toEqual({
      statusCode: 500,
      statusMessage: `update() of "bad-1" returned whileOnAir: true; it is 'restart', 'keep', 'stop' or left out`,
    });
    expect(log).not.toContain('out');
    errors.mockRestore();
  });

  test('asked twice for one update (the early ask), the second answer’s whileOnAir and onAir count', async () => {
    let asks = 0;
    const { element, log, handles } = graphicWith('twice-1', () =>
      ++asks === 1
        ? { whileOnAir: 'restart' }
        : { whileOnAir: 'keep', onAir: () => undefined }
    );
    await element.load(load);
    await element.playAction({});
    const updating = element.updateAction({ data: { text: 'B' } });
    await settle();
    handles.get('in B')!.end();
    expect(await updating).toEqual({ statusCode: 200 });
    expect(asks).toBe(2);
    // Kept, with the second answer's onAir().
    expect(log).toEqual(['take', 'whileOnAir', 'onAir B', 'in B']);
  });
});
