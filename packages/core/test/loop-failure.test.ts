import { defineGraphic, gdd } from '@taktful/schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Graphic } from '../src/controller.ts';
import { ografElement } from '../src/create.ts';
import type { OgrafElementConstructor, OgrafGraphic } from '../src/element.ts';
import { UnsupportedError } from '../src/protocol.ts';
import type { AnimationHandle } from '../src/queue.ts';

/**
 * A `whileOnAir()` loop whose promise rejects: a failure, recovered behind
 * the action running, unless the controller stopped or replaced it.
 */

const schema = gdd.object({ text: gdd.singleLine({ default: 'Hello' }) });
const load = { renderType: 'realtime', renderCharacteristics: {} } as const;

let count = 0;
function create<D extends Parameters<typeof ografElement>[0]>(
  Element: OgrafElementConstructor<D>
): OgrafGraphic<D> {
  const tag = `loop-failure-${++count}`;
  customElements.define(
    tag,
    class extends (Element as unknown as CustomElementConstructor) {}
  );
  const element = document.createElement(tag) as OgrafGraphic<D>;
  document.body.append(element);
  return element;
}

/** An animation that ends when the test calls `end`. */
interface Gate {
  handle: AnimationHandle;
  end: () => void;
}
const gate = (): Gate => {
  let end!: () => void;
  const finished = new Promise<void>((resolve) => (end = resolve));
  return { handle: { finished, finish: end }, end };
};

/**
 * A loop that never ends by itself: `fail` rejects it, and its cancel
 * rejects it with an AbortError, as a Web Animation's promise does.
 */
interface Loop extends AnimationHandle {
  fail: (error: Error) => void;
  cancelled: boolean;
}
const loop = (): Loop => {
  let reject!: (error: Error) => void;
  const finished = new Promise<void>((_, r) => (reject = r));
  const made: Loop = {
    finished,
    finish() {},
    cancel() {
      made.cancelled = true;
      reject(new DOMException('Cancelled', 'AbortError'));
    },
    fail: (error) => reject(error),
    cancelled: false,
  };
  return made;
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** A graphic whose loops are in `loops`, and whose hooks log to `log`. */
function graphicWithLoops(id: string) {
  const descriptor = defineGraphic({ id, name: id, schema });
  const log: string[] = [];
  const loops: Loop[] = [];
  const gates: Record<string, Gate> = {};
  let graphic!: Graphic<typeof descriptor>;
  const element = create(
    ografElement(descriptor, {
      url: 'https://x/l.mjs',
      setup: (g) => {
        graphic = g;
        return {
          take: () => void log.push('take'),
          takeout: () => {
            log.push('takeout');
            return gates.takeout?.handle;
          },
          // In place unless the text is "retake".
          update: (_prev, next) =>
            next.text === 'retake'
              ? undefined
              : {
                  out: () => {
                    log.push('out');
                    return gates.out?.handle;
                  },
                },
          whileOnAir: () => {
            const made = loop();
            loops.push(made);
            return made;
          },
          recover: () => void log.push('recover'),
        };
      },
    })
  );
  return { element, log, loops, gates, graphic: () => graphic };
}
type Element = ReturnType<typeof graphicWithLoops>['element'];

describe('a loop that rejects', () => {
  test('on air: the graphic recovers and goes off air, and the error is reported', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, log, loops, graphic } = graphicWithLoops('lf-on-air');
    await element.load(load);
    await element.playAction({});
    loops[0]!.fail(new Error('loop broke'));
    await settle();
    expect(log).toEqual(['take', 'recover']);
    expect(graphic().onAir).toBe(false);
    expect(errors).toHaveBeenCalledWith(new Error('loop broke'));
    // The next play takes it in from the start, with a new loop.
    expect(await element.playAction({})).toMatchObject({ statusCode: 200 });
    expect(log).toEqual(['take', 'recover', 'take']);
    expect(loops).toHaveLength(2);
    expect(loops[1]!.cancelled).toBe(false);
  });

  test('on air with an UnsupportedError: a failure too, not a refusal', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, log, loops, graphic } = graphicWithLoops('lf-unsupported');
    await element.load(load);
    await element.playAction({});
    const refusal = new UnsupportedError('loop refused');
    loops[0]!.fail(refusal);
    await settle();
    expect(log).toEqual(['take', 'recover']);
    expect(graphic().onAir).toBe(false);
    const reported = errors.mock.calls.flat();
    expect(reported).toContainEqual(
      expect.objectContaining({
        message: 'whileOnAir() refused: loop refused',
        cause: refusal,
      })
    );
    expect(await element.playAction({})).toMatchObject({ statusCode: 200 });
    expect(loops).toHaveLength(2);
  });

  test('a refusal with an unreadable message is still the cause of the failure', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, loops } = graphicWithLoops('lf-unreadable');
    await element.load(load);
    await element.playAction({});
    const refusal = Object.defineProperty(
      new UnsupportedError('refused'),
      'message',
      {
        get() {
          throw new Error('reading the message');
        },
      }
    );
    loops[0]!.fail(refusal);
    await settle();
    const reported = errors.mock.calls[0]?.[0] as Error;
    expect(reported.message).toBe(
      'whileOnAir() refused: a thrown object whose message cannot be read'
    );
    expect(reported.cause).toBe(refusal);
  });

  test.each([
    ['a stop', (e: Element) => e.stopAction({})],
    [
      'an in-place update',
      (e: Element) => e.updateAction({ data: { text: 'new' } }),
    ],
    ['a retake', (e: Element) => e.updateAction({ data: { text: 'retake' } })],
    ['a dispose', (e: Element) => e.dispose({})],
  ])('cancelled by %s: no failure', async (_name, action) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, log, loops } = graphicWithLoops('lf-cancelled');
    await element.load(load);
    await element.playAction({});
    expect(await action(element)).toMatchObject({ statusCode: 200 });
    await settle();
    expect(loops[0]!.cancelled).toBe(true);
    expect(log).not.toContain('recover');
    expect(errors).not.toHaveBeenCalled();
  });

  test('once dispose() has begun, before it stops the loop: reported, not recovered', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { element, log, loops } = graphicWithLoops('lf-disposing');
    await element.load(load);
    await element.playAction({});
    const disposed = element.dispose({});
    loops[0]!.fail(new Error('loop broke'));
    expect(await disposed).toMatchObject({ statusCode: 200 });
    await settle();
    expect(log).not.toContain('recover');
    expect(errors).toHaveBeenCalledWith(new Error('loop broke'));
  });

  test('a stale loop rejecting after a new one started does not touch it', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const descriptor = defineGraphic({ id: 'lf-stale', name: 'Stale', schema });
    const log: string[] = [];
    const fails: ((error: Error) => void)[] = [];
    const loops: AnimationHandle[] = [];
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/l.mjs',
        setup: (g) => {
          graphic = g;
          return {
            take: () => void log.push('take'),
            update: () => ({}),
            // A loop whose cancel does not settle it: it rejects later.
            whileOnAir: () => {
              const made: AnimationHandle & { cancelled?: boolean } = {
                finished: new Promise<void>((_, reject) => fails.push(reject)),
                finish() {},
                cancel: () => void (made.cancelled = true),
              };
              loops.push(made);
              return made;
            },
            recover: () => void log.push('recover'),
          };
        },
      })
    );
    await element.load(load);
    await element.playAction({});
    await element.updateAction({ data: { text: 'new' } });
    expect(loops).toHaveLength(2);
    fails[0]!(new Error('old loop broke'));
    await settle();
    expect(log).toEqual(['take']);
    expect(graphic.onAir).toBe(true);
    expect((loops[1] as { cancelled?: boolean }).cancelled).toBeUndefined();
    expect(errors).not.toHaveBeenCalled();
  });
});

describe('a loop that rejects while an action runs', () => {
  test('one that leaves the loop: recovered once the action has ended', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const descriptor = defineGraphic({
      id: 'lf-during-custom',
      name: 'During custom',
      schema,
      customActions: [{ id: 'pulse', name: 'Pulse', schema: gdd.object({}) }],
    });
    const log: string[] = [];
    const loops: Loop[] = [];
    const pulse = gate();
    let graphic!: Graphic<typeof descriptor>;
    const element = create(
      ografElement(descriptor, {
        url: 'https://x/l.mjs',
        setup: (g) => {
          graphic = g;
          return {
            take: () => void log.push('take'),
            whileOnAir: () => {
              const made = loop();
              loops.push(made);
              return made;
            },
            actions: {
              pulse: () => (log.push('pulse'), pulse.handle),
            },
            recover: () => void log.push('recover'),
          };
        },
      })
    );
    await element.load(load);
    await element.playAction({});
    const pulsing = element.customAction({ id: 'pulse', payload: {} });
    await settle();
    loops[0]!.fail(new Error('loop broke'));
    await settle();
    // Not cut short: still on air while the action runs.
    expect(log).toEqual(['take', 'pulse']);
    expect(graphic.onAir).toBe(true);
    pulse.end();
    expect(await pulsing).toMatchObject({ statusCode: 200 });
    await settle();
    expect(log).toEqual(['take', 'pulse', 'recover']);
    expect(graphic.onAir).toBe(false);
    expect(errors).toHaveBeenCalledWith(new Error('loop broke'));
  });

  test.each([
    ['a stop', 'takeout', (e: Element) => e.stopAction({}), false],
    [
      'an in-place update',
      'out',
      (e: Element) => e.updateAction({ data: { text: 'new' } }),
      true,
    ],
    [
      'a retake',
      'takeout',
      (e: Element) => e.updateAction({ data: { text: 'retake' } }),
      true,
    ],
  ])(
    'one that stops or replaces the loop (%s): its outcome stands, and the error is reported',
    async (_name, gated, action, onAir) => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { element, log, loops, gates, graphic } =
        graphicWithLoops('lf-during');
      await element.load(load);
      await element.playAction({});
      gates[gated] = gate();
      const running = action(element);
      await settle();
      expect(log).toContain(gated);
      loops[0]!.fail(new Error('loop broke'));
      await settle();
      gates[gated]!.end();
      expect(await running).toMatchObject({ statusCode: 200 });
      await settle();
      expect(log).not.toContain('recover');
      expect(graphic().onAir).toBe(onAir);
      // A loop the action started is left running.
      if (onAir) expect(loops.at(-1)!.cancelled).toBe(false);
      expect(errors).toHaveBeenCalledWith(new Error('loop broke'));
      expect(errors).toHaveBeenCalledTimes(1);
    }
  );
});
